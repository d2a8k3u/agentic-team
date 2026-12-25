import { realpathSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
import { readSmallFile, readUpTo, replaceFile } from "./atomic_file.ts";
import {
  AGENT_DOCS,
  type BookHeader,
  BRIEF_NAME,
  checkBook,
  checkedAddition,
  type Entry,
  EXIT_OK,
  EXIT_USAGE,
  FLOW,
  highestNumbers,
  type Mark,
  numberDraft,
  parseBook,
  parseHeader,
  parseMark,
  problemsAt,
  RETRO_MISSING,
  type Rules,
  renderEntry,
  runProblems,
  UsageError,
} from "./book_core.ts";
import { loadBook, type ShownLine, sealBook } from "./book_files.ts";
import { withBookLock } from "./book_lock.ts";
import {
  isParseArgsError,
  loadRules,
  packetsProblems,
  recordRunStop,
  refusalLine,
  standingStopLines,
  withBook,
} from "./book_shell.ts";
import { type CliIo, heredocWord, wantsHelp } from "./cli.ts";
import { FlowError } from "./flow_core.ts";
import { flowDocuments, planOfRecord } from "./flow_shell.ts";
import { isSystemError } from "./paths.ts";
import type { Plan } from "./plan_core.ts";
import {
  applicable,
  applicationDraft,
  appliedLines,
  briefWith,
  heldPosition,
  mismatchedDecision,
  pausedThroughOf,
  pauseKeptDraft,
  pauseKeptLine,
  pendingOf,
  QUEUE_NAME,
  type QueueEntry,
  type QueuePosition,
  queueDecision,
  queuePosition,
  steersOf,
} from "./queue_core.ts";
import { readQueue, writeQueue } from "./queue_shell.ts";
import { recordStep } from "./restart_shell.ts";
import { unverifiedWorkOrders } from "./route_core.ts";
import { nextReport, stageName, stageOf } from "./stage_core.ts";
import { dateOf, stampOf } from "./stamp.ts";
import { refreshStatusOrWarn } from "./status_shell.ts";
import { utf8OrNull } from "./text.ts";
import {
  BOOK_NAME,
  type Decision,
  decide,
  type FlowWork,
  fixLines,
  isNumberingTail,
  type LaunchArgs,
  launchedState,
  livenessOf,
  MARK_LINE_PREFIX,
  type Marker,
  markerOf,
  otherSession,
  parseState,
  pidOf,
  problemsAdded,
  type Returned,
  type RunStop,
  renderMarker,
  renderState,
  retroToClose,
  TICK_STATE_MAX_BYTES,
  TICK_STATE_NAME,
  type TickState,
  tickLines,
  type Verdict,
} from "./tick_core.ts";
import {
  liveUsage,
  parseUsage,
  STATUS_LINE_SHIM,
  USAGE_FILE,
  USAGE_MAX_BYTES,
  type UsageRecord,
} from "./usage_core.ts";

export interface TickIo extends CliIo {
  input(): string;
  readonly sessionPid: number | null;
  readonly sessionId: string | null;
  readonly tickPid: number;
  processExists(pid: number): boolean;
}

type ExistenceProbe = (pid: number, signal: typeof EXISTENCE_SIGNAL) => unknown;

type Host = Pick<TickIo, "err" | "sessionPid" | "sessionId" | "tickPid" | "processExists">;

const OPTIONS = {
  data: { type: "string" },
  since: { type: "string" },
  returned: { type: "string" },
  "take-over": { type: "string" },
  woken: { type: "boolean" },
} as const satisfies ParseArgsOptionsConfig;

const RUN_STOPS: readonly RunStop[] = ["error", "cap", "stage", "user", "idle", "fixed", "queue"];
const USAGE = `usage: tick.ts BOOK [--data DIR] [--since N:HEX16 --returned {${RUN_STOPS.join(",")}}] [--take-over PID] [--woken]`;
const SKILL_DIR = dirname(import.meta.dirname);
const MARKER_NAME = "flow-active";
const FAILURE_TEXT_MAX_BYTES = 1_048_576;
const BRIEF_MAX_BYTES = 1_048_576;
const STDIN_DESCRIPTOR = 0;
const MS_PER_SECOND = 1_000;
const RUN_NOT_VERIFIED = "run not verified · launch mark not passed";
const FAILURE_TOO_LARGE = "run error · failure text over 1 MiB";
const USAGE_PRESENT = "usage present";
const NO_DATA_DIR = "no data dir";
const NO_SUCH_FILE = "ENOENT";
const CORRUPT = "corrupt";
const NOT_UTF8 = "not-utf8";
const RESET_PASSED = "reset passed";
const EXISTENCE_SIGNAL = 0;
const NO_SUCH_PROCESS = "ESRCH";
const SIGNAL_NOT_PERMITTED = "EPERM";

type ReturnedRun =
  | { readonly kind: "none" }
  | { readonly kind: "unmarked" }
  | { readonly kind: "marked"; readonly stop: RunStop; readonly since: Mark };

interface Command {
  readonly book: string;
  readonly dataDir: string | null;
  readonly run: ReturnedRun;
  readonly takeOver: number | null;
  readonly woken: boolean;
}

interface FlowSite {
  readonly book: string;
  readonly root: string;
  readonly statePath: string;
  readonly markerPath: string;
}

interface Step {
  readonly command: Command;
  readonly site: FlowSite;
  readonly host: Host;
  readonly failure: string;
  readonly now: Date;
  readonly usage: UsageRecord | null;
  readonly zone: string;
}

interface BookView {
  readonly entries: readonly Entry[];
  readonly next: string;
  readonly stage: string;
}

interface UsageRead {
  readonly record: UsageRecord | null;
  readonly line: string;
}

interface Enacted {
  readonly verdict: Verdict;
  readonly args: LaunchArgs | null;
}

interface Shown extends Enacted {
  readonly applied: readonly string[];
}

interface ParsedBook {
  readonly text: string;
  readonly entries: readonly Entry[];
}

interface ExtendedBook extends ParsedBook {
  readonly kind: "extended";
}

interface JudgedBook extends ParsedBook {
  readonly kind: "judged";
  readonly problems: readonly string[];
}

interface FlowEntry {
  readonly kind: "WO" | "DEC";
  readonly assignee: string | null;
  readonly title: string;
  readonly fields: readonly string[];
}

interface ChangedBook {
  readonly kind: "changed";
  readonly text: string;
}

interface ViewedBook {
  readonly kind: "viewed";
  readonly view: BookView;
}

type HeldVerdict = Extract<Verdict, { readonly kind: "held" }>;

interface Refused {
  readonly kind: "refused";
  readonly line: string;
}

type Read<Value> = { readonly kind: "read"; readonly value: Value } | Refused;

interface TakenQueue {
  readonly kind: "taken";
  readonly book: JudgedBook;
  readonly applied: readonly string[];
  readonly state: TickState | null;
}

type QueueStep = Refused | ChangedBook | TakenQueue;

export function main(argv: readonly string[], io: TickIo): number {
  if (wantsHelp(argv)) {
    io.out(USAGE);
    return EXIT_OK;
  }
  try {
    const command = parseCommand(argv);
    const site = flowSite(command.book);
    const failure = readsFailure(command.run) ? io.input() : "";
    const lines = withBookLock(site.book, () => tick(command, site, io, failure));
    io.out(lines.join("\n"));
    return EXIT_OK;
  } catch (error) {
    const refusal = refusalLine(error);
    if (refusal === null) throw error;
    io.err(refusal);
    return EXIT_USAGE;
  }
}

export function readFailureText(): string {
  return readUpTo(STDIN_DESCRIPTOR, FAILURE_TEXT_MAX_BYTES + 1).toString("utf8");
}

export function processExists(pid: number, kill: ExistenceProbe = process.kill): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new RangeError(`not a process id: ${pid}`);
  try {
    kill(pid, EXISTENCE_SIGNAL);
    return true;
  } catch (error) {
    if (!isSystemError(error)) throw error;
    if (error.code === NO_SUCH_PROCESS) return false;
    if (error.code === SIGNAL_NOT_PERMITTED) return true;
    throw error;
  }
}

function parseCommand(argv: readonly string[]): Command {
  const { values, positionals } = parsedArgs(argv);
  const [book, ...surplus] = positionals;
  if (book === undefined || surplus.length > 0) throw new UsageError(USAGE);
  const { woken = false } = values;
  if (woken && values.returned !== undefined) {
    throw new UsageError(`${USAGE}: --woken excludes --returned`);
  }
  return {
    book,
    dataDir: values.data ?? null,
    run: returnedRun(values.returned, values.since),
    takeOver: takeOverPid(values["take-over"]),
    woken,
  };
}

function takeOverPid(text: string | undefined): number | null {
  if (text === undefined) return null;
  const pid = pidOf(text);
  if (pid === null) throw new UsageError(`${USAGE}: --take-over needs a process id`);
  return pid;
}

function parsedArgs(argv: readonly string[]) {
  try {
    return parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
  } catch (error) {
    if (!isParseArgsError(error)) throw error;
    throw new UsageError(`${USAGE}: ${error.message}`);
  }
}

function returnedRun(returned: string | undefined, since: string | undefined): ReturnedRun {
  if (returned === undefined) {
    if (since !== undefined) throw new UsageError(`${USAGE}: --since needs --returned`);
    return { kind: "none" };
  }
  const stop = RUN_STOPS.find((candidate) => candidate === returned);
  if (stop === undefined) throw new UsageError(`${USAGE}: unknown run stop ${returned}`);
  return since === undefined
    ? { kind: "unmarked" }
    : { kind: "marked", stop, since: parseMark(since) };
}

function readsFailure(run: ReturnedRun): boolean {
  return run.kind === "marked" && run.stop === "error";
}

function flowSite(bookArgument: string): FlowSite {
  const book = resolve(bookArgument);
  const flowDir = dirname(book);
  const docsDir = dirname(flowDir);
  if (basename(book) !== BOOK_NAME || basename(docsDir) !== AGENT_DOCS) {
    throw new UsageError(`book is not {root}/${AGENT_DOCS}/{flow}/${BOOK_NAME}: ${book}`);
  }
  return {
    book,
    root: dirname(docsDir),
    statePath: join(flowDir, TICK_STATE_NAME),
    markerPath: join(flowDir, MARKER_NAME),
  };
}

function tick(command: Command, site: FlowSite, io: TickIo, failure: string): readonly string[] {
  const now = io.now();
  const book = loadBook(site.book);
  const header = parseHeader(book.text);
  const usage = usageRead(command.dataDir, secondsOf(now));
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const step = { command, site, host: io, failure, now, usage: usage.record, zone };
  const asRead = { text: book.text, entries: parseBook(book.text).entries };
  const stored = storedState(site.statePath);
  const { verdict, args, applied } = settled(step, stored, asRead, book.shownLine, header);
  const restartStep = {
    verdict,
    priorPhase: stored.kind === "read" ? (stored.value?.phase ?? null) : null,
    returned: command.run.kind !== "none",
    woken: command.woken,
    entries: asRead.entries.length,
    at: secondsOf(now),
  };
  recordStep(dirname(site.book), restartStep, io.err);
  return tickLines(verdict, args, usage.line, heredocWord(), zone, header.slug, applied);
}

function settled(
  step: Step,
  stored: Read<TickState | null>,
  asRead: ParsedBook,
  shownLine: ShownLine,
  header: BookHeader,
): Shown {
  const { command, site } = step;
  const { text } = asRead;
  if (stored.kind === "refused") {
    return shellAsk(site, askBeforeFacts(step, text) ?? [stored.line], []);
  }
  const held = heldVerdict(step, stored.value);
  if (held !== null) return { verdict: held, args: null, applied: [] };
  const ownState = takenOver(step, stored.value);
  const unsettled = askBeforeFacts(step, text);
  if (unsettled !== null) return shellAsk(site, unsettled, []);
  const rules = loadRules();
  const runLines = runLinesOf(command.run, text);
  const queue: QueueStep =
    runLines.length > 0
      ? { kind: "taken", book: judgedBook(asRead, rules), applied: [], state: ownState }
      : queueStep(step, asRead, ownState, rules);
  if (queue.kind === "refused") return shellAsk(site, [queue.line], []);
  if (queue.kind === "changed") return changedAsk(step, queue.text, []);
  const { state } = queue;
  const problems = [
    ...problemsAt(queue.book.problems, shownLine),
    ...packetsProblems(dirname(site.book), rules.roles),
  ];
  const { pausedAt } = queuePosition(queue.book.entries);
  const planUnused = pausedAt !== null || problems.length > 0;
  const appendable = !planUnused && runLines.length === 0;
  const judged = appendable ? closedRetro(step, queue.book, state, rules) : queue.book;
  if (judged.kind === "changed") return changedAsk(step, judged.text, queue.applied);
  const view = bookView(judged.text, judged.entries);
  const plan = planUnused ? NO_PLAN : planRead(view.entries, site.book);
  if (plan.kind === "refused") return shellAsk(site, [plan.line], queue.applied);
  const decision = decide(
    {
      entries: view.entries,
      next: view.next,
      stage: view.stage,
      problems,
      runLines,
      unverified: unverifiedWorkOrders(plan.value, view.entries),
      usage: step.usage,
      nowSeconds: secondsOf(step.now),
      zone: step.zone,
      slug: header.slug,
      statePresent: state !== null,
      roles: rules.roles,
      pausedAt,
      hooksRun: step.host.sessionId !== null,
    },
    returnedOf(command.run, step.failure),
    state,
  );
  const final = viewAfterOpening(step, decision, judged, view, rules);
  if (final.kind === "changed") return changedAsk(step, final.text, queue.applied);
  if (launchesIdleFlow(decision, command.run, state)) sealBook(site.book, step.host.err);
  const enactedNow = enacted(step, header, rules, decision, { view: final.view, problems });
  return { ...enactedNow, applied: queue.applied };
}

function launchesIdleFlow(decision: Decision, run: ReturnedRun, prior: TickState | null): boolean {
  if (decision.kind !== "launch" || decision.mode !== "fresh" || decision.retro) return false;
  return run.kind === "marked" || prior?.phase !== "launched";
}

const NO_PLAN: Read<Plan | null> = { kind: "read", value: null };

function judgedBook(book: ParsedBook, rules: Rules): JudgedBook {
  const problems = checkBook(book.text, rules.roles, rules.matrix, null);
  return { ...book, kind: "judged", problems };
}

function queueStep(
  step: Step,
  asRead: ParsedBook,
  state: TickState | null,
  rules: Rules,
): QueueStep {
  const flowDir = dirname(step.site.book);
  const stored = readQueue(flowDir);
  if (stored.kind === "refused") return stored;
  const position = queuePosition(asRead.entries);
  const held = heldPosition(position, state?.pausedThrough ?? null, stored.entries);
  const judgedFrom = held ?? position;
  const batch = applicable(pendingOf(stored.entries, judgedFrom), judgedFrom);
  const stale = stored.entries.filter(({ seq }) => seq <= position.appliedThrough);
  const taken = [...stale, ...batch];
  const briefRefusal = steerBrief(join(flowDir, BRIEF_NAME), taken);
  if (briefRefusal !== null) return briefRefusal;
  const mismatched = mismatchedDecision(stale, asRead.entries);
  if (mismatched !== null) return { kind: "refused", line: mismatchLine(mismatched) };
  if (held !== null) return pauseKept(step, asRead, held, state, rules);
  const book =
    batch.length > 0
      ? withApplication(step, asRead, applicationDraft(batch, position), rules)
      : judgedBook(asRead, rules);
  if (book.kind === "changed") return book;
  const recorded = pauseRecorded(step.site, state, book.entries);
  const kept = stored.entries.filter((entry) => !taken.includes(entry));
  if (taken.length > 0) {
    writeQueue(flowDir, kept);
    refreshStatusOrWarn(step.site.book, book.text, step.now, step.host.err);
  }
  return { kind: "taken", book, applied: appliedLines(taken), state: recorded };
}

function pauseKept(
  step: Step,
  asRead: ParsedBook,
  held: QueuePosition,
  state: TickState | null,
  rules: Rules,
): TakenQueue | ChangedBook {
  const liftedBy = queueDecision(asRead.entries)?.id ?? null;
  const draft = pauseKeptDraft(held.appliedThrough, liftedBy);
  const book = withApplication(step, asRead, draft, rules);
  if (book.kind === "changed") return book;
  const recorded = pauseRecorded(step.site, state, book.entries);
  refreshStatusOrWarn(step.site.book, book.text, step.now, step.host.err);
  return { kind: "taken", book, applied: [pauseKeptLine(liftedBy)], state: recorded };
}

function pauseRecorded(
  site: FlowSite,
  state: TickState | null,
  entries: readonly Entry[],
): TickState | null {
  const pausedThrough = pausedThroughOf(queuePosition(entries));
  if (state === null || state.pausedThrough === pausedThrough) return state;
  const recorded = { ...state, pausedThrough };
  replaceFile(site.statePath, renderState(recorded));
  return recorded;
}

function mismatchLine(decisionId: string): string {
  return `${decisionId} does not match the entries waiting in ${QUEUE_NAME}: remove ${decisionId} to apply them`;
}

function steerBrief(briefPath: string, batch: readonly QueueEntry[]): Refused | null {
  if (steersOf(batch).length === 0) return null;
  const brief = briefRead(briefPath);
  if (brief.kind === "refused") return brief;
  const steered = briefWith(brief.value, batch, briefDate);
  if (steered === brief.value) return null;
  if (Buffer.byteLength(steered, "utf8") > BRIEF_MAX_BYTES) {
    const line = `brief too large for the waiting steering: ${briefPath} (over ${BRIEF_MAX_BYTES} bytes)`;
    return { kind: "refused", line };
  }
  replaceFile(briefPath, steered);
  return null;
}

function briefDate(atSeconds: number): string {
  return dateOf(new Date(atSeconds * MS_PER_SECOND));
}

function briefRead(briefPath: string): Read<string> {
  const file = readSmallFile(briefPath, BRIEF_MAX_BYTES);
  if (file.kind === "absent") return briefUnreadable(briefPath, NO_SUCH_FILE);
  if (file.kind === "refused") return briefUnreadable(briefPath, file.code);
  const brief = utf8OrNull(file.bytes);
  return brief === null ? briefUnreadable(briefPath, NOT_UTF8) : { kind: "read", value: brief };
}

function briefUnreadable(briefPath: string, code: string): Read<string> {
  return { kind: "refused", line: `brief unreadable: ${briefPath} (${code})` };
}

function withApplication(
  step: Step,
  judged: ParsedBook,
  application: string,
  rules: Rules,
): JudgedBook | ChangedBook {
  const { text, entries } = judged;
  const draft = numberDraft(application, entries, stampOf(step.now));
  const { addition, problems } = checkedAddition(text, draft.text, rules);
  const before = checkBook(text, rules.roles, rules.matrix, null);
  const added = problemsAdded(before, problems).filter((line) => !isNumberingTail(line, before));
  if (added.length > 0) {
    throw new RangeError(`queue application rejected: ${added.join("; ")}`);
  }
  const extended = appendToJudged(step.site.book, text, addition);
  return extended.kind === "changed" ? extended : { ...extended, kind: "judged", problems };
}

function appendToJudged(
  book: string,
  judgedText: string,
  addition: string,
): ExtendedBook | ChangedBook {
  const found = withBook(book, (text) => ({
    addition: text === judgedText ? addition : "",
    result: text,
  }));
  if (found !== judgedText) return { kind: "changed", text: found };
  const text = judgedText + addition;
  return { kind: "extended", text, entries: parseBook(text).entries };
}

function heldVerdict(step: Step, state: TickState | null): HeldVerdict | null {
  const { sessionPid, tickPid, processExists } = step.host;
  const pid = otherSession(state, sessionPid, step.command.takeOver);
  if (pid === null) return null;
  const ownExists = sessionPid !== null && processExists(sessionPid);
  const liveness = livenessOf(processExists(pid), ownExists, tickPid);
  return liveness === "gone" ? null : { kind: "held", pid, seen: liveness === "alive" };
}

function takenOver(step: Step, state: TickState | null): TickState | null {
  const { sessionPid } = step.host;
  const { takeOver } = step.command;
  if (state === null || takeOver === null) return state;
  if (otherSession(state, sessionPid, null) !== takeOver) return state;
  const moved = { ...state, session: sessionPid };
  replaceFile(step.site.statePath, renderState(moved));
  return moved;
}

function askBeforeFacts(step: Step, text: string): readonly string[] | null {
  const stopLines = standingStopLines(step.site.book, text);
  if (stopLines.length > 0) return stopLines;
  if (step.command.run.kind === "unmarked") return [RUN_NOT_VERIFIED];
  if (Buffer.byteLength(step.failure, "utf8") > FAILURE_TEXT_MAX_BYTES) return [FAILURE_TOO_LARGE];
  return null;
}

function shellAsk(site: FlowSite, lines: readonly string[], applied: readonly string[]): Shown {
  rmSync(site.markerPath, { force: true });
  const verdict = { kind: "ask", lines, runStop: false, paused: false, cause: "failure" } as const;
  return { verdict, args: null, applied };
}

function changedAsk(step: Step, text: string, applied: readonly string[]): Shown {
  const { command, site } = step;
  const runLines = runLinesOf(command.run, text);
  if (runLines.length > 0) recordRunStop(site.book, launchMark(command.run));
  return shellAsk(site, [`book changed during the tick: ${site.book}`, ...runLines], applied);
}

function runLinesOf(run: ReturnedRun, text: string): readonly string[] {
  return run.kind === "marked" ? runProblems(text, run.since) : [];
}

function returnedOf(run: ReturnedRun, failure: string): Returned {
  return run.kind === "marked" ? { kind: "run", stop: run.stop, failure } : { kind: "none" };
}

function viewAfterOpening(
  step: Step,
  decision: Decision,
  judged: ParsedBook,
  view: BookView,
  rules: Rules,
): ViewedBook | ChangedBook {
  if (decision.kind !== "launch" || decision.opens === null) return { kind: "viewed", view };
  const extended = appendFlowWork(step, judged, decision.opens, rules);
  if (extended.kind === "changed") return extended;
  return { kind: "viewed", view: bookView(extended.text, extended.entries) };
}

function enacted(
  step: Step,
  header: BookHeader,
  rules: Rules,
  decision: Decision,
  decidedOn: { readonly view: BookView; readonly problems: readonly string[] },
): Enacted {
  const { command, site } = step;
  const nowSeconds = secondsOf(step.now);
  const fix = fixLines(decidedOn.problems, rules.roles);
  const args = launchArgs(site, header.branch, decidedOn.view, decision, command.run, fix);
  if (decision.kind === "ask" && decision.runStop) {
    recordRunStop(site.book, launchMark(command.run));
  }
  const decided =
    decision.kind === "launch" ? launchedState(decision.state, args, nowSeconds) : decision.state;
  const pausedThrough =
    pausedThroughOf(queuePosition(decidedOn.view.entries)) ?? decided.pausedThrough;
  const state = { ...decided, session: step.host.sessionPid, pausedThrough };
  replaceFile(site.statePath, renderState(state));
  const root = realpathSync(site.root);
  const marker = markerOf(state, header.slug, root, nowSeconds, step.host.sessionId);
  placeMarker(site.markerPath, marker);
  return { verdict: decision, args };
}

function launchArgs(
  site: FlowSite,
  branch: string,
  view: BookView,
  decision: Decision,
  run: ReturnedRun,
  fix: string | null,
): LaunchArgs {
  const fresh = {
    book: site.book,
    root: site.root,
    branch,
    skill: SKILL_DIR,
    stage: view.stage,
    next: view.next,
  };
  if (decision.kind !== "launch" || decision.mode !== "fix") return fresh;
  if (fix === null) throw new RangeError("fix launch without fixable problems");
  const next = run.kind === "marked" ? nextSince(view.next, run.since) : view.next;
  return { ...fresh, next, fix };
}

function nextSince(next: string, mark: Mark): string {
  const [, ...afterMarkLine] = next.split("\n");
  return [`${MARK_LINE_PREFIX}${mark.token}`, ...afterMarkLine].join("\n");
}

function launchMark(run: ReturnedRun): Mark {
  if (run.kind !== "marked") throw new RangeError("run stop without a launch mark");
  return run.since;
}

function placeMarker(markerPath: string, marker: Marker | null): void {
  if (marker === null) {
    rmSync(markerPath, { force: true });
  } else {
    replaceFile(markerPath, renderMarker(marker));
  }
}

function appendFlowWork(
  step: Step,
  judged: ParsedBook,
  work: FlowWork,
  rules: Rules,
): ExtendedBook | ChangedBook {
  const { title, assignee, read } = work;
  const fields = [`Read: ${read}`, `Do: ${work.work}`, `Done when: ${work.doneWhen}`];
  return appendFlowEntry(step, judged, { kind: "WO", assignee, title, fields }, rules);
}

function closedRetro(
  step: Step,
  judged: JudgedBook,
  state: TickState | null,
  rules: Rules,
): JudgedBook | ExtendedBook | ChangedBook {
  const workOrder = retroToClose(judged.entries, state);
  if (workOrder === null) return judged;
  const fields = [
    `Decision: ${RETRO_MISSING}`,
    `Why: ${workOrder} has no DONE after its run`,
    `By: ${FLOW}`,
    `Answers: ${workOrder}`,
  ];
  const entry = { kind: "DEC", assignee: null, title: "Retro missing", fields } as const;
  return appendFlowEntry(step, judged, entry, rules);
}

function appendFlowEntry(
  step: Step,
  judged: ParsedBook,
  { kind, assignee, title, fields }: FlowEntry,
  rules: Rules,
): ExtendedBook | ChangedBook {
  const number = (highestNumbers(judged.entries).get(kind) ?? 0) + 1;
  const parties = { author: FLOW, assignee };
  const entry = renderEntry(kind, number, stampOf(step.now), parties, title, fields);
  const { addition, problems } = checkedAddition(judged.text, entry, rules);
  if (problems.length > 0) {
    throw new RangeError(`flow entry '${title}' rejected: ${problems.join("; ")}`);
  }
  const extended = appendToJudged(step.site.book, judged.text, addition);
  if (extended.kind === "extended") {
    refreshStatusOrWarn(step.site.book, extended.text, step.now, step.host.err);
  }
  return extended;
}

function bookView(text: string, entries: readonly Entry[]): BookView {
  return { entries, next: nextReport(text, entries, null), stage: stageName(stageOf(entries)) };
}

function planRead(entries: readonly Entry[], book: string): Read<Plan | null> {
  try {
    return { kind: "read", value: planOfRecord(entries, flowDocuments(book)) };
  } catch (error) {
    if (!(error instanceof FlowError)) throw error;
    return { kind: "refused", line: `plan of record: ${error.message}` };
  }
}

function storedState(statePath: string): Read<TickState | null> {
  const file = readSmallFile(statePath, TICK_STATE_MAX_BYTES);
  if (file.kind === "absent") return { kind: "read", value: null };
  if (file.kind === "refused") {
    return { kind: "refused", line: `tick state unreadable: ${statePath} (${file.code})` };
  }
  const text = utf8OrNull(file.bytes);
  const state = text === null ? null : parseState(text);
  if (state === null) {
    return { kind: "refused", line: `tick state corrupt: ${statePath}; delete to restart` };
  }
  return { kind: "read", value: state };
}

function usageRead(dataDir: string | null, nowSeconds: number): UsageRead {
  if (dataDir === null || !isAbsolute(dataDir)) return usageAbsent(NO_DATA_DIR, "");
  const shimHint = ` · status line: node "${join(dataDir, STATUS_LINE_SHIM)}"`;
  const file = readSmallFile(join(dataDir, USAGE_FILE), USAGE_MAX_BYTES);
  if (file.kind === "absent") return usageAbsent(NO_SUCH_FILE, shimHint);
  if (file.kind === "refused") return usageAbsent(file.code, shimHint);
  const text = utf8OrNull(file.bytes);
  const record = text === null ? null : parseUsage(text);
  if (record === null) return usageAbsent(CORRUPT, shimHint);
  return liveUsage(record, nowSeconds) === null
    ? usageAbsent(RESET_PASSED, shimHint)
    : { record, line: USAGE_PRESENT };
}

function usageAbsent(reason: string, shimHint: string): UsageRead {
  return { record: null, line: `usage absent (${reason})${shimHint}` };
}

function secondsOf(date: Date): number {
  return Math.floor(date.getTime() / MS_PER_SECOND);
}
