import { dirname } from "node:path";
import {
  CTO,
  type Entry,
  FLOW,
  IDLE,
  kindOf,
  LINE_CHAR_CAP,
  landedRecordOf,
  MARK_PATTERN,
  openEntries,
  parseMark,
  RETRO_MISSING,
  RETRO_ROLE,
  RETRO_TITLE,
  referenceTokens,
  resolvers,
  USER,
  unfinishedWorkIds,
} from "./book_core.ts";
import { formatInZone, type LimitHit, limitHitOf } from "./reset_core.ts";
import { RETRO_DIR_NAME, retroFileName, retroOrderOf } from "./retro_core.ts";
import { acceptedHandover, STAGE_PATTERN } from "./stage_core.ts";
import {
  fieldsOf,
  hasExactKeys,
  liveUsage,
  parsedJson,
  type UsageRecord,
  type UsageWindow,
} from "./usage_core.ts";

export const FIVE_HOUR_RESERVE_PERCENT = 90;
export const SEVEN_DAY_RESERVE_PERCENT = 95;
export const DEATHS_RELAUNCHED_PER_STAGE = 2;
export const FAR_RESET_SECONDS = 86_400;
export const DIAGNOSTIC_TITLE = "Stalled flow";
export const BOOK_NAME = "book.md";
export const TICK_STATE_NAME = "tick.json";
export const TICK_STATE_MAX_BYTES = 65_536;
export const MARKER_MAX_BYTES = 4_096;
export const HOST_PID_FLOOR = 300;
export const WAKE_COMMAND = "/agentic-team:wake";

const STATE_VERSION = 1;
const NEXT_LINES_START = 2;
const NEXT_LINE_ID = /^((?:Q|WO)-\d+) → /u;
const USER_LINE = new RegExp(`^(?:Q|WO)-\\d+ → ${USER} · `, "u");
const PROBLEM_AUTHOR = /^line \d+: (?:WO|Q|DEC|DONE)-\d+ \(([^()]+)\) /u;
const NUMBERING_PROBLEM = /^line \d+: (WO|Q|DEC|DONE)-\d+ \([^()]+\) expected \1-\d+$/u;
const FAILURE_NOT_PASSED = "run error · failure text not passed";
const FAILURE_HEADER = "run error · failure text:";
const STATE_MISSING = "tick state missing";
const ADDRESSED_KINDS: ReadonlySet<string> = new Set(["WO", "Q"]);
export const MARK_LINE_PREFIX = "mark ";
const NO_IDS = "none";
const IDS_SHOWN_PER_LIST = 6;
const DIAGNOSTIC_MAX_CHARS = 190;
const DIAGNOSTIC_ASK = "name the owner's missing step";
const DIAGNOSTIC_DONE_WHEN = "DONE names the owner's WO or Next none";
const SAY_PREFIX = "say ";
const LINE_BREAKING_CHAR = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const SAY_LINES_MAX = 20;
const FIX_LINES_MAX = 20;
const FAR_STOP = "stop: reset >24 h · worktrees kept";
const WAKE_OFFER = `to wake by itself: type ${WAKE_COMMAND} once in this session and keep it open`;
const HANDOVER_NAME = "handover.md";
const HELD_SEEN = "in another session runs or waits for this flow";
const HELD_UNSEEN = "started this flow; this session cannot see whether it still runs";
const HELD_ADVICE = "continue here only after you close that session";
const TAKE_OVER_PREFIX = "take-over ";
const PAUSED_KEYWORD = "paused";
const QUEUE_STOP: RunStop = "queue";
const PID_TEXT = /^[1-9]\d*$/u;
const PID_MAX = 2_147_483_647;
const SESSION_ID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const PHASES: readonly TickState["phase"][] = ["launched", "waiting", "asked", "stopped", "done"];
const HELD_PHASES: ReadonlySet<TickState["phase"]> = new Set(["launched", "waiting"]);
const STATE_KEYS_ADDED_LATER = ["session", "retro", "pausedThrough"];
const RETRO_KEYS = ["accepted", "runs"];
const RETRO_SOURCES = "book*.md; compliance-audit*.md; td-review*.md";
const DECISION_ID = /^DEC-[1-9]\d*$/u;
const STATE_KEYS = [
  "version",
  "phase",
  "launch",
  "waitUntil",
  "stage",
  "deaths",
  "unknownResets",
  "stall",
  "fixRun",
];
const LAUNCH_KEYS = ["args", "at"];
const ARGS_KEYS = ["book", "root", "branch", "skill", "stage", "next"];
const FIX_KEY = "fix";
const SNAPSHOT_KEYS = ["open", "unfinished", "unverified", "landed"];
const MARKER_KEYS = ["slug", "wakeAt", "since", "root"];
const SESSION_ID_KEY = "sessionId";

export type RunStop = "error" | "cap" | "stage" | "user" | "idle" | "fixed" | "queue";

export interface LaunchArgs {
  readonly book: string;
  readonly root: string;
  readonly branch: string;
  readonly skill: string;
  readonly stage: string;
  readonly next: string;
  readonly fix?: string;
}

export interface Snapshot {
  readonly open: readonly string[];
  readonly unfinished: readonly string[];
  readonly unverified: readonly string[];
  readonly landed: number;
}

export interface TickState {
  readonly version: 1;
  readonly phase: "launched" | "waiting" | "asked" | "stopped" | "done";
  readonly launch: { readonly args: LaunchArgs; readonly at: number } | null;
  readonly waitUntil: number | null;
  readonly stage: string;
  readonly deaths: number;
  readonly unknownResets: number;
  readonly stall: Snapshot | null;
  readonly fixRun: boolean;
  readonly session: number | null;
  readonly retro: RetroRun | null;
  readonly pausedThrough: number | null;
}

interface RetroRun {
  readonly accepted: string;
  readonly runs: 0 | 1;
}

interface SettledAcceptance {
  readonly accepted: string;
  readonly ordered: boolean;
  readonly closedBy: string | null;
}

export interface Marker {
  readonly slug: string;
  readonly wakeAt: number | null;
  readonly since: number;
  readonly root: string;
  readonly sessionId: string | null;
}

export type Returned =
  | { readonly kind: "none" }
  | { readonly kind: "run"; readonly stop: RunStop; readonly failure: string };

export interface TickFacts {
  readonly entries: readonly Entry[];
  readonly next: string;
  readonly stage: string;
  readonly problems: readonly string[];
  readonly runLines: readonly string[];
  readonly unverified: readonly string[];
  readonly usage: UsageRecord | null;
  readonly nowSeconds: number;
  readonly zone: string;
  readonly slug: string;
  readonly statePresent: boolean;
  readonly roles: ReadonlySet<string>;
  readonly pausedAt: string | null;
  readonly hooksRun: boolean;
}

export interface FlowWork {
  readonly title: string;
  readonly assignee: string;
  readonly read: string;
  readonly work: string;
  readonly doneWhen: string;
}

export type RetroOutcome = "recorded" | "missing" | "reserve" | "skipped";

type LaunchMode = "fresh" | "fix";

type AskCause = "user" | "stall" | "failure";

export type Decision =
  | {
      readonly kind: "launch";
      readonly mode: LaunchMode;
      readonly opens: FlowWork | null;
      readonly retro: boolean;
      readonly state: TickState;
    }
  | {
      readonly kind: "wait";
      readonly until: number;
      readonly far: boolean;
      readonly wakes: boolean;
      readonly state: TickState;
    }
  | {
      readonly kind: "ask";
      readonly lines: readonly string[];
      readonly runStop: boolean;
      readonly paused: boolean;
      readonly cause: AskCause;
      readonly state: TickState;
    }
  | {
      readonly kind: "done";
      readonly accepted: string;
      readonly retro: RetroOutcome;
      readonly state: TickState;
    };

type WithoutState<Decided> = Decided extends unknown ? Omit<Decided, "state"> : never;

export type Verdict =
  | WithoutState<Decision>
  | { readonly kind: "held"; readonly pid: number; readonly seen: boolean };

export type Liveness = "alive" | "gone" | "unknown";

function isPid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= PID_MAX;
}

export function pidOf(text: string): number | null {
  if (!PID_TEXT.test(text)) return null;
  const pid = Number(text);
  return isPid(pid) ? pid : null;
}

function isSessionId(value: unknown): value is string {
  return typeof value === "string" && SESSION_ID_TEXT.test(value);
}

export function sessionIdOf(text: string | undefined): string | null {
  return isSessionId(text) ? text : null;
}

export function otherSession(
  state: TickState | null,
  ownPid: number | null,
  takeOver: number | null,
): number | null {
  if (state === null || state.session === null || !HELD_PHASES.has(state.phase)) return null;
  if (state.session === ownPid || state.session === takeOver) return null;
  return state.session;
}

export function livenessOf(holderExists: boolean, ownExists: boolean, tickPid: number): Liveness {
  if (holderExists) return "alive";
  return ownExists && tickPid >= HOST_PID_FLOOR ? "gone" : "unknown";
}

function reachedReset(window: UsageWindow | null, reservePercent: number): readonly number[] {
  return window !== null && window.usedPercent >= reservePercent ? [window.resetsAt] : [];
}

export function reserveResets(usage: UsageRecord | null, nowSeconds: number): readonly number[] {
  const live = liveUsage(usage, nowSeconds);
  if (live === null) return [];
  return [
    ...reachedReset(live.fiveHour, FIVE_HOUR_RESERVE_PERCENT),
    ...reachedReset(live.sevenDay, SEVEN_DAY_RESERVE_PERCENT),
  ];
}

export function reserveWait(usage: UsageRecord | null, nowSeconds: number): number | null {
  const resets = reserveResets(usage, nowSeconds);
  return resets.length === 0 ? null : Math.max(...resets);
}

function freshState(stage: string): TickState {
  return {
    version: STATE_VERSION,
    phase: "stopped",
    launch: null,
    waitUntil: null,
    stage,
    deaths: 0,
    unknownResets: 0,
    stall: null,
    fixRun: false,
    session: null,
    retro: null,
    pausedThrough: null,
  };
}

function wait(facts: TickFacts, state: TickState, until: number): Decision {
  const far = until - facts.nowSeconds > FAR_RESET_SECONDS;
  return {
    kind: "wait",
    until,
    far,
    wakes: !far && facts.hooksRun,
    state: { ...state, phase: far ? "stopped" : "waiting", waitUntil: until },
  };
}

function launch(
  facts: TickFacts,
  state: TickState,
  mode: LaunchMode,
  opens: FlowWork | null,
): Decision {
  const reserveReset = reserveWait(facts.usage, facts.nowSeconds);
  if (reserveReset !== null) return wait(facts, state, reserveReset);
  return {
    kind: "launch",
    mode,
    opens,
    retro: false,
    state: { ...state, phase: "launched", waitUntil: null },
  };
}

function ask(state: TickState, lines: readonly string[], cause: AskCause): Decision {
  const asked = { ...state, phase: "asked" } as const;
  return { kind: "ask", lines, runStop: false, paused: false, cause, state: asked };
}

function runStopAsk(state: TickState, lines: readonly string[]): Decision {
  const asked = { ...state, phase: "asked" } as const;
  return { kind: "ask", lines, runStop: true, paused: false, cause: "failure", state: asked };
}

function pausedAsk(state: TickState, pausedAt: string, slug: string): Decision {
  const lines = [`flow paused since ${pausedAt}`, `say "resume team flow ${slug}" to continue`];
  const asked = { ...state, phase: "asked" } as const;
  return { kind: "ask", lines, runStop: false, paused: true, cause: "user", state: asked };
}

function diagnosticIds(entries: readonly Entry[]): ReadonlySet<string> {
  return new Set(
    entries
      .filter(
        (entry) => entry.kind === "WO" && entry.author === FLOW && entry.title === DIAGNOSTIC_TITLE,
      )
      .map((entry) => entry.id),
  );
}

function nextLines(next: string): readonly string[] {
  return next.split("\n").slice(NEXT_LINES_START);
}

function lineId(line: string): string {
  return NEXT_LINE_ID.exec(line)?.[1] ?? "";
}

function isUserLine(line: string): boolean {
  return USER_LINE.test(line);
}

function idOrder(id: string): readonly [string, number] {
  const separator = id.lastIndexOf("-");
  return [id.slice(0, separator), Number(id.slice(separator + 1))];
}

function compareIds(left: string, right: string): number {
  const [leftKind, leftNumber] = idOrder(left);
  const [rightKind, rightNumber] = idOrder(right);
  if (leftKind !== rightKind) return leftKind < rightKind ? -1 : 1;
  return leftNumber - rightNumber;
}

function sortedIds(ids: Iterable<string>): readonly string[] {
  return [...ids].sort(compareIds);
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function sameSnapshot(left: Snapshot, right: Snapshot): boolean {
  return (
    left.landed === right.landed &&
    sameIds(left.open, right.open) &&
    sameIds(left.unfinished, right.unfinished) &&
    sameIds(left.unverified, right.unverified)
  );
}

function snapshotOf(
  facts: TickFacts,
  resolved: ReadonlyMap<string, string>,
  diagnostics: ReadonlySet<string>,
): Snapshot {
  const open = facts.entries.filter(
    (entry) =>
      ADDRESSED_KINDS.has(entry.kind) && !resolved.has(entry.id) && !diagnostics.has(entry.id),
  );
  const unfinished = [...unfinishedWorkIds(facts.entries, resolved)].filter(
    (id) => !diagnostics.has(id),
  );
  return {
    open: sortedIds(open.map((entry) => entry.id)),
    unfinished: sortedIds(unfinished),
    unverified: sortedIds(facts.unverified),
    landed: facts.entries.filter((entry) => landedRecordOf(entry) !== null).length,
  };
}

function idList(ids: readonly string[], shownMax: number): string {
  const shown = ids.slice(0, shownMax);
  const hidden = ids.length - shown.length;
  const items = hidden > 0 ? [...shown, `+${hidden}`] : shown;
  return items.length === 0 ? NO_IDS : items.join(", ");
}

function stallLists(snapshot: Snapshot, shownMax: number): string {
  return [
    `open ${idList(snapshot.open, shownMax)}`,
    `unfinished ${idList(snapshot.unfinished, shownMax)}`,
    `unverified ${idList(snapshot.unverified, shownMax)}`,
  ].join(" · ");
}

function diagnosticWork(snapshot: Snapshot): FlowWork {
  return {
    title: DIAGNOSTIC_TITLE,
    assignee: CTO,
    read: BOOK_NAME,
    work: diagnosticText(snapshot),
    doneWhen: DIAGNOSTIC_DONE_WHEN,
  };
}

function diagnosticText(snapshot: Snapshot): string {
  const textWith = (shownMax: number): string =>
    `stalled flow: ${stallLists(snapshot, shownMax)} · landed ${snapshot.landed}; ${DIAGNOSTIC_ASK}`;
  for (let shownMax = IDS_SHOWN_PER_LIST; shownMax > 0; shownMax -= 1) {
    const text = textWith(shownMax);
    if (text.length <= DIAGNOSTIC_MAX_CHARS) return text;
  }
  return textWith(0);
}

function stallDecision(
  facts: TickFacts,
  state: TickState,
  diagnostics: ReadonlySet<string>,
): Decision {
  const resolved = resolvers(facts.entries);
  const snapshot = snapshotOf(facts, resolved, diagnostics);
  if (state.stall !== null && sameSnapshot(state.stall, snapshot)) {
    return ask(state, [`stalled flow: ${stallLists(snapshot, IDS_SHOWN_PER_LIST)}`], "stall");
  }
  const diagnosticOpen = [...diagnostics].some((id) => !resolved.has(id));
  const opens = diagnosticOpen ? null : diagnosticWork(snapshot);
  return launch(facts, { ...state, stall: snapshot }, "fresh", opens);
}

function markTokenOf(next: string): string | null {
  const markLine = next.split("\n", 1)[0] ?? "";
  if (!markLine.startsWith(MARK_LINE_PREFIX)) return null;
  const token = markLine.slice(MARK_LINE_PREFIX.length);
  return MARK_PATTERN.test(token) ? token : null;
}

function launchMarkEntries(launched: LaunchArgs): number {
  const token = markTokenOf(launched.next);
  if (token === null) throw new RangeError("launch args next has no mark line");
  return parseMark(token).entries;
}

function isDiagnosticWork(entry: Entry, diagnostics: ReadonlySet<string>): boolean {
  if (entry.kind === "WO") return diagnostics.has(entry.id);
  if (entry.kind !== "DONE") return false;
  const closes = entry.fields.find((field) => field.key === "Closes")?.value ?? "";
  return referenceTokens(closes).some((id) => diagnostics.has(id));
}

function progressed(facts: TickFacts, state: TickState, diagnostics: ReadonlySet<string>): boolean {
  if (state.launch === null) return true;
  return facts.entries
    .slice(launchMarkEntries(state.launch.args))
    .some((entry) => !isDiagnosticWork(entry, diagnostics));
}

function settledAcceptance(facts: TickFacts): SettledAcceptance | null {
  const { entries, problems, unverified } = facts;
  const accepting = acceptedHandover(entries);
  if (accepting === null || problems.length > 0 || unverified.length > 0) return null;
  const resolved = resolvers(entries);
  if (openEntries(entries, "Q", resolved).length > 0) return null;
  const order = retroOrderOf(entries, accepting.id);
  const unfinished = [...unfinishedWorkIds(entries, resolved)];
  if (unfinished.some((id) => id !== order?.id)) return null;
  const closedBy = order === null ? null : (resolved.get(order.id) ?? null);
  return { accepted: accepting.id, ordered: order !== null, closedBy };
}

function retroWork(accepted: string): FlowWork {
  return {
    title: RETRO_TITLE,
    assignee: RETRO_ROLE,
    read: `${accepted}; ${RETRO_SOURCES}`,
    work: "candidate fixes from what cost restarts, FAILs, gaps, Qs → retro.ts record",
    doneWhen: "retro.ts record printed the DONE id",
  };
}

function retroDecision(facts: TickFacts, state: TickState): Decision | null {
  const settled = settledAcceptance(facts);
  if (settled === null || !facts.statePresent) return null;
  const { accepted, ordered, closedBy } = settled;
  const runs = state.retro?.accepted === accepted ? state.retro.runs : 0;
  const done = (retro: RetroOutcome, runsAfter: RetroRun["runs"] = runs): Decision => ({
    kind: "done",
    accepted,
    retro,
    state: { ...state, phase: "done", retro: { accepted, runs: runsAfter } },
  });
  if (closedBy !== null) return done(kindOf(closedBy) === "DONE" ? "recorded" : "missing");
  if (!facts.hooksRun) return done("skipped");
  if (runs === 1) return done("missing");
  if (reserveWait(facts.usage, facts.nowSeconds) !== null) return done("reserve", 1);
  return {
    kind: "launch",
    mode: "fresh",
    opens: ordered ? null : retroWork(accepted),
    retro: true,
    state: { ...state, phase: "launched", retro: { accepted, runs: 1 } },
  };
}

export function retroToClose(entries: readonly Entry[], state: TickState | null): string | null {
  const retro = state?.retro ?? null;
  if (retro === null || retro.runs === 0) return null;
  const order = retroOrderOf(entries, retro.accepted);
  return order === null || resolvers(entries).has(order.id) ? null : order.id;
}

function bookDecision(facts: TickFacts, returnedRun: boolean, state: TickState): Decision {
  if (!facts.statePresent && settledAcceptance(facts) !== null) {
    return ask(state, [STATE_MISSING], "failure");
  }
  const diagnostics = diagnosticIds(facts.entries);
  const next = nextLines(facts.next);
  if (next.length === 1 && next[0] === IDLE) return stallDecision(facts, state, diagnostics);
  const lines = next.filter((line) => !diagnostics.has(lineId(line)));
  if (lines.length > 0 && lines.every(isUserLine)) return ask(state, lines, "user");
  if (returnedRun && !progressed(facts, state, diagnostics)) {
    return stallDecision(facts, state, diagnostics);
  }
  return launch(facts, { ...state, stall: null }, "fresh", null);
}

export function launchedState(state: TickState, args: LaunchArgs, nowSeconds: number): TickState {
  return { ...state, phase: "launched", launch: { args, at: nowSeconds }, waitUntil: null };
}

export function markerOf(
  state: TickState,
  slug: string,
  root: string,
  nowSeconds: number,
  sessionId: string | null,
): Marker | null {
  const since = state.launch?.at ?? nowSeconds;
  if (state.phase === "launched") return { slug, wakeAt: null, since, root, sessionId };
  if (state.phase !== "waiting") return null;
  if (state.waitUntil === null) throw new RangeError("waiting tick state has no waitUntil");
  return { slug, wakeAt: state.waitUntil, since, root, sessionId };
}

function requiredArgs(args: LaunchArgs | null, kind: Decision["kind"]): LaunchArgs {
  if (args === null) throw new RangeError(`${kind} verdict needs launch args`);
  return args;
}

function cappedLine(line: string): string {
  return Array.from(line).slice(0, LINE_CHAR_CAP).join("");
}

function sayLine(text: string): string {
  return cappedLine(`${SAY_PREFIX}${text}`);
}

function sayLines(texts: readonly string[]): readonly string[] {
  if (texts.length <= SAY_LINES_MAX) return texts.map(sayLine);
  const shown = texts.slice(0, SAY_LINES_MAX - 1);
  return [...shown.map(sayLine), sayLine(`… +${texts.length - shown.length} lines`)];
}

function askLines(lines: readonly string[]): readonly string[] {
  return lines.length > 0 && lines.every(isUserLine) ? lines : sayLines(lines);
}

function retroText(outcome: RetroOutcome, recordedPath: string): string {
  switch (outcome) {
    case "recorded":
      return `retro ${recordedPath}`;
    case "missing":
      return RETRO_MISSING;
    case "reserve":
      return `${RETRO_MISSING} (usage reserve)`;
    case "skipped":
      return "retro skipped: needs Claude Code";
  }
}

function verdictLines(
  verdict: Verdict,
  args: LaunchArgs | null,
  zone: string,
  slug: string,
): readonly string[] {
  switch (verdict.kind) {
    case "launch":
      return ["relaunch", `launch ${JSON.stringify(requiredArgs(args, verdict.kind))}`];
    case "wait": {
      const reset = formatInZone(verdict.until, zone);
      const says = [
        `resume team flow ${slug} after ${reset}`,
        ...(verdict.wakes ? [WAKE_OFFER] : []),
        ...(verdict.far ? [FAR_STOP] : []),
      ];
      return [`wait until ${reset}`, ...sayLines(says)];
    }
    case "ask":
      return ["ask user", ...askLines(verdict.lines), ...(verdict.paused ? [PAUSED_KEYWORD] : [])];
    case "done": {
      const flowDir = dirname(requiredArgs(args, verdict.kind).book);
      const { accepted, retro } = verdict;
      return [
        "done",
        sayLine(`handover ${flowDir}/${HANDOVER_NAME} accepted by ${accepted}`),
        sayLine(retroText(retro, `${flowDir}/${RETRO_DIR_NAME}/${retroFileName(accepted)}`)),
      ];
    }
    case "held": {
      const sighting = verdict.seen ? HELD_SEEN : HELD_UNSEEN;
      return [
        "ask user",
        ...sayLines([`process ${verdict.pid} ${sighting}`, HELD_ADVICE]),
        `${TAKE_OVER_PREFIX}${verdict.pid}`,
      ];
    }
  }
}

export function tickLines(
  verdict: Verdict,
  args: LaunchArgs | null,
  usageLine: string,
  heredoc: string,
  zone: string,
  slug: string,
  applied: readonly string[],
): readonly string[] {
  return [
    ...verdictLines(verdict, args, zone, slug),
    ...applied,
    usageLine,
    `heredoc ${heredoc}`,
  ].map(singleLine);
}

function singleLine(line: string): string {
  return line.replace(LINE_BREAKING_CHAR, " ");
}

function isEpoch(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isQueueNumber(value: unknown): value is number {
  return isCount(value) && value >= 1;
}

function isFilled(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function assertState(state: TickState): void {
  if (state.version !== STATE_VERSION) throw new RangeError(`tick state version ${state.version}`);
  if (!isCount(state.deaths) || !isCount(state.unknownResets)) {
    throw new RangeError(`tick state counters ${state.deaths}, ${state.unknownResets}`);
  }
  if (state.session !== null && !isPid(state.session)) {
    throw new RangeError(`tick state session ${state.session}`);
  }
  if (state.pausedThrough !== null && !isQueueNumber(state.pausedThrough)) {
    throw new RangeError(`tick state paused through ${state.pausedThrough}`);
  }
}

export function renderState(state: TickState): string {
  assertState(state);
  const { version, phase, launch, waitUntil, stage, deaths, unknownResets, stall, fixRun } = state;
  const fields = { version, phase, launch, waitUntil, stage, deaths, unknownResets, stall, fixRun };
  const { session, retro, pausedThrough } = state;
  return `${JSON.stringify({ ...fields, session, retro, pausedThrough })}\n`;
}

function retroFrom(value: unknown): RetroRun | null | undefined {
  if (value === null) return null;
  const fields = fieldsOf(value);
  if (fields === null || !hasExactKeys(fields, RETRO_KEYS)) return undefined;
  const { accepted, runs } = fields;
  if (typeof accepted !== "string" || !DECISION_ID.test(accepted)) return undefined;
  return runs === 0 || runs === 1 ? { accepted, runs } : undefined;
}

function idsFrom(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;
  const items: readonly unknown[] = value;
  const ids = items.filter((item): item is string => typeof item === "string");
  return ids.length === items.length ? ids : null;
}

function snapshotFrom(value: unknown): Snapshot | null | undefined {
  if (value === null) return null;
  const fields = fieldsOf(value);
  if (fields === null || !hasExactKeys(fields, SNAPSHOT_KEYS)) return undefined;
  const open = idsFrom(fields.open);
  const unfinished = idsFrom(fields.unfinished);
  const unverified = idsFrom(fields.unverified);
  const { landed } = fields;
  if (open === null || unfinished === null || unverified === null || !isCount(landed)) {
    return undefined;
  }
  return { open, unfinished, unverified, landed };
}

function argsFrom(value: unknown): LaunchArgs | undefined {
  const fields = fieldsOf(value);
  if (fields === null) return undefined;
  const { book, root, branch, skill, stage, next, fix } = fields;
  const keys = fix === undefined ? ARGS_KEYS : [...ARGS_KEYS, FIX_KEY];
  if (!hasExactKeys(fields, keys)) return undefined;
  if (
    typeof book !== "string" ||
    typeof root !== "string" ||
    typeof branch !== "string" ||
    typeof skill !== "string" ||
    typeof stage !== "string" ||
    typeof next !== "string" ||
    markTokenOf(next) === null
  ) {
    return undefined;
  }
  const args = { book, root, branch, skill, stage, next };
  if (fix === undefined) return args;
  return typeof fix === "string" ? { ...args, fix } : undefined;
}

function launchFrom(value: unknown): TickState["launch"] | undefined {
  if (value === null) return null;
  const fields = fieldsOf(value);
  if (fields === null || !hasExactKeys(fields, LAUNCH_KEYS)) return undefined;
  const args = argsFrom(fields.args);
  const { at } = fields;
  return args === undefined || !isEpoch(at) ? undefined : { args, at };
}

export function parseState(text: string): TickState | null {
  const fields = fieldsOf(parsedJson(text));
  if (fields === null) return null;
  const { session = null, pausedThrough = null } = fields;
  const added = STATE_KEYS_ADDED_LATER.filter((key) => fields[key] !== undefined);
  if (!hasExactKeys(fields, [...STATE_KEYS, ...added])) return null;
  if (!(session === null || isPid(session))) return null;
  if (!(pausedThrough === null || isQueueNumber(pausedThrough))) return null;
  const retro = retroFrom(fields.retro ?? null);
  const { version, waitUntil, stage, deaths, unknownResets, fixRun } = fields;
  const phase = PHASES.find((candidate) => candidate === fields.phase);
  const launch = launchFrom(fields.launch);
  const stall = snapshotFrom(fields.stall);
  if (version !== STATE_VERSION || phase === undefined) return null;
  if (launch === undefined || stall === undefined || retro === undefined) return null;
  if (!(waitUntil === null || isEpoch(waitUntil)) || (phase === "waiting" && waitUntil === null)) {
    return null;
  }
  if (typeof stage !== "string" || !STAGE_PATTERN.test(stage)) return null;
  if (!isCount(deaths) || !isCount(unknownResets) || typeof fixRun !== "boolean") return null;
  return {
    version,
    phase,
    launch,
    waitUntil,
    stage,
    deaths,
    unknownResets,
    stall,
    fixRun,
    session,
    retro,
    pausedThrough,
  };
}

export function renderMarker(marker: Marker): string {
  const { slug, wakeAt, since, root, sessionId } = marker;
  return `${JSON.stringify({ slug, wakeAt, since, root, sessionId })}\n`;
}

export function parseMarker(text: string): Marker | null {
  const fields = fieldsOf(parsedJson(text));
  if (fields === null) return null;
  const keys = fields.sessionId === undefined ? MARKER_KEYS : [...MARKER_KEYS, SESSION_ID_KEY];
  if (!hasExactKeys(fields, keys)) return null;
  const { slug, wakeAt, since, root, sessionId = null } = fields;
  if (!isFilled(slug) || !isFilled(root) || !isEpoch(since)) return null;
  if (!(wakeAt === null || isEpoch(wakeAt))) return null;
  if (!(sessionId === null || isSessionId(sessionId))) return null;
  return { slug, wakeAt, since, root, sessionId };
}

function authorOf(problem: string): string | null {
  return PROBLEM_AUTHOR.exec(problem)?.[1] ?? null;
}

function misnumberedKind(problem: string): string | null {
  return NUMBERING_PROBLEM.exec(problem)?.[1] ?? null;
}

function fixersOf(
  problems: readonly string[],
  roles: ReadonlySet<string>,
): readonly (string | null)[] {
  const lastMisnumberedBy = new Map<string, string>();
  return problems.map((problem) => {
    const author = authorOf(problem);
    const kind = misnumberedKind(problem);
    if (author === FLOW && kind !== null) return lastMisnumberedBy.get(kind) ?? null;
    if (author === null || !roles.has(author)) return null;
    if (kind !== null) lastMisnumberedBy.set(kind, author);
    return author;
  });
}

export function fixLines(problems: readonly string[], roles: ReadonlySet<string>): string | null {
  const fixers = fixersOf(problems, roles);
  if (fixers.length === 0 || fixers.includes(null)) return null;
  return problems
    .slice(0, FIX_LINES_MAX)
    .map((problem, index) => cappedLine(`${fixers[index]}: ${problem}`))
    .join("\n");
}

export function isNumberingTail(problem: string, before: readonly string[]): boolean {
  const kind = misnumberedKind(problem);
  if (kind === null || authorOf(problem) !== FLOW) return false;
  return before.some((earlier) => misnumberedKind(earlier) === kind);
}

export function problemsAdded(
  before: readonly string[],
  after: readonly string[],
): readonly string[] {
  const unmatched = new Map<string, number>();
  for (const line of before) unmatched.set(line, (unmatched.get(line) ?? 0) + 1);
  return after.filter((line) => {
    const left = unmatched.get(line) ?? 0;
    if (left === 0) return true;
    unmatched.set(line, left - 1);
    return false;
  });
}

function finishedFixRun(state: TickState, returned: Returned): boolean {
  return state.fixRun && returned.kind === "run" && returned.stop !== QUEUE_STOP;
}

function problemsDecision(facts: TickFacts, returned: Returned, state: TickState): Decision {
  const fixable = fixLines(facts.problems, facts.roles) !== null;
  const fixing = { ...state, fixRun: true };
  const failure = failureOf(returned);
  const hit = failure === null ? null : failureLimit(facts, failure, state);
  if (fixable && failure !== null && hit !== null) {
    return deathDecision(facts, failure, hit, fixing, "fix");
  }
  if (!fixable || finishedFixRun(state, returned)) return ask(state, facts.problems, "failure");
  return launch(facts, fixing, "fix", null);
}

function failureOf(returned: Returned): string | null {
  return returned.kind === "run" && returned.stop === "error" ? returned.failure : null;
}

function failureLimit(facts: TickFacts, failure: string, state: TickState): LimitHit | null {
  return limitHitOf(failure, earliestDeathSeconds(state, facts.nowSeconds), facts.zone);
}

function failureLines(failure: string): readonly string[] {
  return [FAILURE_HEADER, ...failure.split(/\r?\n/u).filter((line) => line.trim() !== "")];
}

function limitReset(hit: LimitHit, usage: UsageRecord | null, nowSeconds: number): number | null {
  const live = liveUsage(usage, nowSeconds);
  const window =
    hit.window === "five_hour"
      ? live?.fiveHour
      : hit.window === "seven_day"
        ? live?.sevenDay
        : null;
  return window?.resetsAt ?? hit.resetAt;
}

function resetPassed(hit: LimitHit, nowSeconds: number): boolean {
  return hit.resetAt !== null && hit.resetAt <= nowSeconds;
}

function earliestDeathSeconds(state: TickState, nowSeconds: number): number {
  return Math.min(state.launch?.at ?? nowSeconds, nowSeconds);
}

function deathDecision(
  facts: TickFacts,
  failure: string,
  hit: LimitHit,
  state: TickState,
  mode: LaunchMode,
): Decision {
  const died = { ...state, deaths: state.deaths + 1 };
  if (resetPassed(hit, facts.nowSeconds)) return launch(facts, died, mode, null);
  const reset = limitReset(hit, facts.usage, facts.nowSeconds);
  if (reset === null) {
    const unknown = { ...died, unknownResets: died.unknownResets + 1 };
    if (unknown.unknownResets === 1) return launch(facts, unknown, mode, null);
    return ask(unknown, failureLines(failure), "failure");
  }
  const far = reset - facts.nowSeconds > FAR_RESET_SECONDS;
  const exhausted = died.deaths > DEATHS_RELAUNCHED_PER_STAGE;
  if (exhausted || (far && died.deaths >= DEATHS_RELAUNCHED_PER_STAGE)) {
    return wait(facts, died, reset);
  }
  return launch(facts, died, mode, null);
}

function failureDecision(facts: TickFacts, failure: string, state: TickState): Decision {
  if (failure.trim() === "") return ask(state, [FAILURE_NOT_PASSED], "failure");
  const hit = failureLimit(facts, failure, state);
  if (hit === null) return ask(state, failureLines(failure), "failure");
  return deathDecision(facts, failure, hit, state, "fresh");
}

function startState(state: TickState | null, stage: string, returned: Returned): TickState {
  if (state === null) return freshState(stage);
  assertState(state);
  const staged = state.stage === stage ? state : { ...state, stage, deaths: 0, unknownResets: 0 };
  return returned.kind === "none" ? { ...staged, stall: null } : staged;
}

export function decide(facts: TickFacts, returned: Returned, state: TickState | null): Decision {
  const start = startState(state, facts.stage, returned);
  const returnedRun = returned.kind === "run";
  if (returnedRun && facts.runLines.length > 0) {
    return runStopAsk(start, facts.runLines);
  }
  if (facts.pausedAt !== null) {
    return pausedAsk(state ?? freshState(facts.stage), facts.pausedAt, facts.slug);
  }
  const retro = retroDecision(facts, { ...start, fixRun: false, waitUntil: null });
  if (retro !== null) return retro;
  if (facts.problems.length > 0) return problemsDecision(facts, returned, start);
  const settled = { ...start, fixRun: false };
  const failure = failureOf(returned);
  if (failure !== null) return failureDecision(facts, failure, settled);
  if (settled.waitUntil !== null && facts.nowSeconds < settled.waitUntil) {
    return wait(facts, settled, settled.waitUntil);
  }
  return bookDecision(facts, returnedRun, { ...settled, waitUntil: null });
}
