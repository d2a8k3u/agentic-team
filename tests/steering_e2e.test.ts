import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import {
  type Entry,
  highestNumbers,
  type Kind,
  parseBook,
  parseMark,
  resolvers,
} from "../skills/agentic-team-flow/scripts/book_core.ts";
import { stampOf } from "../skills/agentic-team-flow/scripts/stamp.ts";
import { type AgentCall, runDriver } from "./driver_support.ts";
import { agentCall, guard, SESSION_ID } from "./guard_support.ts";
import { gitRepo, runNode, tempDir } from "./support.ts";
import {
  appendEntries,
  at,
  type Call,
  entry,
  type Flow,
  flowWith,
  launchJson,
  markOf,
  returnedFrom,
  runnableLines,
  runTick,
  SKILL_DIR,
  shown,
  type Verdict,
  written,
} from "./tick_support.ts";

const SLUG = "steering-run";
const BRANCH = "feat/e2e";
const HEADER = `# Book — e2e\nSlug ${SLUG} · Branch ${BRANCH} · Base abc1234 · Started 2026-12-01\n`;
const STEER_TEXT = "use postgres\nkeep the old index";
const STEERED_BRIEF =
  /^# Brief\n- \d{4}-\d{2}-\d{2} · queue-1 · use postgres\n {2}keep the old index\n$/u;
const STEER_APPLIED = "applied queue-1 · steer · use postgres\\nkeep the old index";
const APPLIES_LATER = "applies when the next agent finishes";
const HOLD = "hold · queue 1 waiting";
const QUEUE_EMPTY = '{"version":1,"entries":[]}\n';
const BOOK_CALL = /`node \S+\/book\.ts ([^`]+)`/gu;
const LINES_BEFORE_WORK = 2;
const QUEUE_RANGE = /^queue (?<first>\d+)-(?<last>\d+) · /u;
const DEFERRED_LINE = /^deferred (?<key>[0-9a-f]{32}) · /u;
const RECORD_NAME = /^[0-9a-f]{32}\.json$/u;
const BOOK_TIME = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/gu;
const BASH_TIMEOUT_MS = 60_000;
const MS_PER_SECOND = 1_000;
const OVER_RESERVE_PERCENT = 95;
const STEERED_STEP = 2;
const PAUSED_STEP = 3;
const RESET_STEP = 4;
const AFTER_RESET_STEP = 5;
const FIRST_TO_FINISH = "WO-4";
const STEERING_LINE = "WO-12 → cto · Steering";
const GATE = "WO-18";

interface ScriptRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

interface CrewRun {
  readonly stop: string;
  readonly items: readonly string[];
  readonly started: readonly string[];
  readonly nextAfter: ReadonlyMap<string, readonly string[]>;
  readonly dispatcherEntries: number;
}

type Work = (workOrders: readonly string[]) => Promise<string> | string;
type Crew = Readonly<Record<string, Work>>;

function buildOrder(flow: Flow, id: string, title: string, ...extraFields: string[]): string {
  return entry(
    written(0, id, "git-manager → engineer", title),
    "Read: brief.md",
    `Do: impl, TDD, commit · ${projectOf(flow, id)}`,
    "Done when: tests green",
    ...extraFields,
  );
}

function worktreeOf(flow: Flow, workOrder: string): string {
  return join(flow.root, ".agent-docs", "worktrees", `cm-flow-${SLUG}-${workOrder}-wt`);
}

function projectOf(flow: Flow, workOrder: string): string {
  return `Project ${worktreeOf(flow, workOrder)} · branch flow/${SLUG}-${workOrder}`;
}

const APPROVED_PLAN = [
  entry(
    written(0, "WO-1", "dispatcher → planner", "Plan export"),
    "Read: brief.md",
    "Do: plan + packets",
    "Done when: plan gate open",
  ),
  entry(
    written(0, "DONE-1", "planner", "Plan written"),
    "Closes: WO-1",
    "Result: plan.md + packets",
    "Evidence: plan.md:1",
    "Next: WO-2",
  ),
  entry(
    written(0, "WO-2", "planner → user", "Plan gate"),
    "Read: plan.md",
    "Do: approve → git-manager · amend → planner",
    "Done when: plan approved or amended",
  ),
  entry(
    written(0, "DEC-1", "dispatcher", "Plan gate"),
    "Decision: approved",
    "Why: chose recommended",
    "By: user",
    "Answers: WO-2",
  ),
  entry(
    written(0, "WO-3", "dispatcher → git-manager", "Build start"),
    "Read: plan.md; DEC-1",
    "Do: open the build work orders",
    "Done when: build work orders open",
  ),
  entry(
    written(0, "DONE-2", "git-manager", "Build started"),
    "Closes: WO-3",
    "Result: build work orders open",
    "Evidence: DEC-1",
    "Next: WO-4, WO-5, WO-6, WO-7, WO-8",
  ),
];

function steeringFlow(): Flow {
  const flow = flowWith(HEADER, APPROVED_PLAN);
  appendEntries(
    flow,
    buildOrder(flow, "WO-4", "Export reader"),
    buildOrder(flow, "WO-5", "Export writer"),
    buildOrder(flow, "WO-6", "Export format"),
    buildOrder(flow, "WO-7", "Export cache in redis", "After: WO-4"),
    buildOrder(flow, "WO-8", "Export index", "After: WO-4"),
  );
  writeFileSync(briefOf(flow), "# Brief\n");
  const git = gitRepo(flow.root);
  git("commit", "--quiet", "--allow-empty", "--message", "chore: base");
  git("switch", "--quiet", "--create", BRANCH);
  return flow;
}

function briefOf(flow: Flow): string {
  return join(flow.dir, "brief.md");
}

function queueOf(flow: Flow): string {
  return join(flow.dir, "queue.json");
}

function textOf(path: string): string | null {
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

function userFiles(flow: Flow): readonly (string | null)[] {
  return [flow.book, briefOf(flow), queueOf(flow)].map(textOf);
}

function entriesOf(flow: Flow): readonly Entry[] {
  return parseBook(readFileSync(flow.book, "utf8")).entries;
}

function script(name: string, args: readonly string[], input = ""): ScriptRun {
  return runNode(join(SKILL_DIR, "scripts", name), args, { input });
}

function printed(name: string, args: readonly string[], input?: string): readonly string[] {
  const { status, stdout, stderr } = script(name, args, input);
  assert.deepEqual({ status, stderr }, { status: 0, stderr: "" }, `${name} ${args[0]}: ${stdout}`);
  return stdout.trimEnd().split("\n");
}

function assertHealthy(flow: Flow): void {
  assert.deepEqual(printed("book.ts", ["check", flow.book]), ["ok"]);
  assert.equal(existsSync(flow.runStop), false);
}

function tickAt(flow: Flow, step: number, call: Partial<Call> = {}): Verdict {
  return runTick(flow, { now: at(step), sessionId: SESSION_ID, ...call });
}

function appliedLines(verdict: Verdict): readonly string[] {
  return shown(verdict).filter((line) => line.startsWith("applied "));
}

function meetingOf(size: number): () => Promise<void> {
  let arrived = 0;
  let open = () => {};
  const everyoneArrived = new Promise<void>((resolve) => {
    open = resolve;
  });
  return () => {
    arrived += 1;
    if (arrived === size) open();
    return everyoneArrived;
  };
}

async function agentResult({ prompt, options }: AgentCall, crew: Crew) {
  const [role = "", ...ids] = options.label.split(/,? /u);
  const work = crew[role];
  assert.ok(work !== undefined, `agent nobody expected: ${options.label}`);
  const [start = [], finish = [], next = []] = [...prompt.matchAll(BOOK_CALL)].map(
    ([, args = ""]) => args.split(" "),
  );
  assert.deepEqual(printed("book.ts", start), ["ok"], options.label);
  const handedTo = await work(ids);
  return {
    reply: ids.map((id) => `${id} done → ${handedTo}`).join("\n"),
    check: printed("book.ts", finish).join("\n"),
    next: printed("book.ts", next).join("\n"),
  };
}

async function crewRun(flow: Flow, launched: Verdict, crew: Crew): Promise<CrewRun> {
  const nextAfter = new Map<string, readonly string[]>();
  const args: Record<string, string> = JSON.parse(launchJson(launched));
  let failRun = (_error: unknown) => {};
  const failedAgent = new Promise<never>((_resolve, reject) => {
    failRun = reject;
  });
  const driven = runDriver(args, async (call) => {
    try {
      const returned = await agentResult(call, crew);
      nextAfter.set(call.options.label, returned.next.split("\n").slice(LINES_BEFORE_WORK));
      return returned;
    } catch (error) {
      failRun(error);
      throw error;
    }
  });
  const { result, calls } = await Promise.race([driven, failedAgent]);
  const writtenDuringRun = entriesOf(flow).slice(parseMark(markOf(launched)).entries);
  return {
    stop: result.stop,
    items: result.items,
    started: calls.map((call) => call.options.label),
    nextAfter,
    dispatcherEntries: writtenDuringRun.filter(({ author }) => author === "dispatcher").length,
  };
}

function nextIdOf(flow: Flow, kind: Kind): string {
  return `${kind}-${(highestNumbers(entriesOf(flow)).get(kind) ?? 0) + 1}`;
}

function plantDone(flow: Flow, role: string, workOrder: string, next: string): void {
  appendEntries(
    flow,
    entry(
      `${nextIdOf(flow, "DONE")} · ${stampOf(new Date())} · ${role} · ${workOrder} finished`,
      `Closes: ${workOrder}`,
      "Result: finished",
      "Evidence: abc1234 · 3/3",
      `Next: ${next}`,
    ),
  );
}

function plantLanding(flow: Flow, workOrder: string): void {
  const stamp = stampOf(new Date());
  const decision = nextIdOf(flow, "DEC");
  const done = resolvers(entriesOf(flow)).get(workOrder);
  appendEntries(
    flow,
    entry(
      `${decision} · ${stamp} · flow · Landed ${workOrder}`,
      `Decision: landed ${workOrder} · abc1234 (ff) · tasks none · tests none`,
      `Why: ${done} closes ${workOrder}`,
      "By: flow",
      "Answers: none",
    ),
    entry(
      `${nextIdOf(flow, "WO")} · ${stamp} · flow → git-manager · Route ${workOrder}`,
      `Read: ${decision}`,
      `Do: route landed ${workOrder} outside plan`,
      "Done when: per handoffs.md",
    ),
  );
}

function build(flow: Flow, workOrder: string): string {
  plantDone(flow, "engineer", workOrder, "none");
  plantLanding(flow, workOrder);
  return "none";
}

function append(flow: Flow, ...entries: readonly string[]): void {
  const draft = join(flow.root, "draft.md");
  writeFileSync(draft, entries.join("\n\n"));
  printed("flow.ts", ["append", flow.book, draft]);
}

function applySteering(flow: Flow, steering: string): string {
  append(
    flow,
    entry(
      "DEC-a · cto · Redis cache superseded",
      `Decision: withdrawn · steering ${steering}`,
      "Why: queue-1 asks for postgres",
      "By: cto",
      "Answers: WO-7",
    ),
    entry(
      "DONE-a · cto · Steering applied",
      `Closes: ${steering}`,
      "Result: WO-7 withdrawn, cache reissued on postgres",
      "Evidence: brief.md §User directives queue-1",
      "Next: WO-a",
    ),
    entry(
      "WO-a · cto → git-manager · Reissue the cache on postgres",
      "Read: DEC-a; brief.md",
      "Do: open the cache work order on postgres, then the handover docs",
      "Done when: both work orders open",
    ),
  );
  return "WO-13";
}

function reissueCache(flow: Flow, workOrders: readonly string[]): string {
  append(
    flow,
    entry(
      "DONE-a · git-manager · Landings routed, cache reissued",
      `Closes: ${workOrders.join(", ")}`,
      "Result: cache and handover work orders open",
      "Evidence: brief.md §User directives queue-1",
      "Next: WO-a, WO-b",
    ),
    entry(
      "WO-a · git-manager → engineer · Export cache in postgres",
      "Read: brief.md",
      `Do: impl, TDD, commit · ${projectOf(flow, "WO-a")}`,
      "Done when: tests green",
    ),
    entry(
      "WO-b · git-manager → tech-writer · Handover docs",
      "Read: brief.md",
      `Do: handover.md · ${projectOf(flow, "WO-b")}`,
      "Done when: handover gate open",
      "After: WO-a",
    ),
  );
  return "WO-15, WO-16";
}

function routeLandings(flow: Flow, workOrders: readonly string[]): string {
  append(
    flow,
    entry(
      "DONE-a · git-manager · Landings routed",
      `Closes: ${workOrders.join(", ")}`,
      "Result: nothing left to route",
      "Evidence: book.md",
      "Next: none",
    ),
  );
  return "none";
}

function buildDirectoryOf(flow: Flow): string {
  return join(worktreeOf(flow, FIRST_TO_FINISH), "build");
}

function deleteOf(flow: Flow): string {
  return `rm -rf ${buildDirectoryOf(flow)}`;
}

function recordNames(flow: Flow): readonly string[] {
  return readdirSync(join(flow.dir, "deferred")).filter((name) => RECORD_NAME.test(name));
}

function askWhileAgentsRun(flow: Flow): void {
  const before = userFiles(flow);

  const [status = ""] = printed("book.ts", ["status", flow.book]);
  const [shownHeader] = printed("book.ts", ["show", flow.book, "WO-4"]);

  assert.match(status, /^WO 3\/8 closed · open 5 WO, 0 Q · /u);
  assert.equal(shownHeader, `## ${written(0, "WO-4", "git-manager → engineer", "Export reader")}`);
  assert.deepEqual(userFiles(flow), before);
  assertHealthy(flow);
}

function steerWhileAgentsRun(flow: Flow, launched: Verdict): void {
  const bookBefore = textOf(flow.book);

  const queued = printed("queue.ts", ["steer", flow.book], `${STEER_TEXT}\n`);

  assert.deepEqual(queued, [`queued 1 · steer · ${APPLIES_LATER}`, ...STEER_TEXT.split("\n")]);
  assert.equal(textOf(flow.book), bookBefore);
  assert.deepEqual(printed("book.ts", ["check", flow.book, "--since", markOf(launched)]), ["ok"]);
  assertHealthy(flow);
}

function deferTheDelete(flow: Flow): void {
  const { status, stdout, stderr } = guard(
    flow.root,
    JSON.stringify(agentCall(flow.root, deleteOf(flow))),
  );

  assert.deepEqual({ status, stderr }, { status: 0, stderr: "" });
  assert.equal(JSON.parse(stdout).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(recordNames(flow).length, 1);
  assert.equal(existsSync(buildDirectoryOf(flow)), true);
  assertHealthy(flow);
}

function firstRun(flow: Flow, launched: Verdict, whileAgentsRun: () => void): Promise<CrewRun> {
  const everyoneRuns = meetingOf(3);
  return crewRun(flow, launched, {
    engineer: async ([workOrder = ""]) => {
      await everyoneRuns();
      if (workOrder === FIRST_TO_FINISH) whileAgentsRun();
      else await setImmediate();
      return build(flow, workOrder);
    },
  });
}

function steeredRun(flow: Flow, launched: Verdict): Promise<CrewRun> {
  const everyoneRuns = meetingOf(2);
  return crewRun(flow, launched, {
    cto: ([steering = ""]) => applySteering(flow, steering),
    engineer: async ([workOrder = ""]) => {
      await everyoneRuns();
      const queued = printed("queue.ts", ["pause", flow.book]);
      assert.deepEqual(queued, [`queued 2 · pause · ${APPLIES_LATER}`]);
      return build(flow, workOrder);
    },
    "git-manager": async (workOrders) => {
      await everyoneRuns();
      await setImmediate();
      return reissueCache(flow, workOrders);
    },
  });
}

function writeHandover(flow: Flow, workOrder: string): string {
  writeFileSync(join(flow.dir, "handover.md"), "# Handover\n\n## Summary\nExport works\n");
  plantDone(flow, "tech-writer", workOrder, GATE);
  appendEntries(
    flow,
    entry(
      `${GATE} · ${stampOf(new Date())} · tech-writer → user · Handover gate`,
      "Read: handover.md",
      "Do: approve → none · amend → tech-writer",
      "Done when: handover accepted or amended",
    ),
  );
  plantLanding(flow, workOrder);
  return GATE;
}

function lastRun(flow: Flow, launched: Verdict): Promise<CrewRun> {
  return crewRun(flow, launched, {
    engineer: ([workOrder = ""]) => build(flow, workOrder),
    "git-manager": (workOrders) => routeLandings(flow, workOrders),
    "tech-writer": ([workOrder = ""]) => writeHandover(flow, workOrder),
  });
}

function dataDirWithReset(resetStep: number): string {
  const data = tempDir();
  const resetsAt = at(resetStep).getTime() / MS_PER_SECOND;
  const usage = {
    fiveHour: { usedPercent: OVER_RESERVE_PERCENT, resetsAt },
    sevenDay: null,
    writtenAt: at(0).getTime() / MS_PER_SECOND,
  };
  writeFileSync(join(data, "usage.json"), JSON.stringify(usage));
  return data;
}

function approveTheDelete(flow: Flow): string {
  const listed = printed("book.ts", ["show", flow.book, GATE]).slice(-2);
  const key = DEFERRED_LINE.exec(listed[1] ?? "")?.groups?.key ?? "";
  assert.equal(listed[0], "deferred: 1 entries");
  assert.ok(listed[1]?.startsWith(`deferred ${key} · ${JSON.stringify(deleteOf(flow))} · `));
  printed("deferred.ts", ["approve", flow.book, GATE, key]);
  return key;
}

function runClaimedDelete(flow: Flow, key: string): void {
  const target = buildDirectoryOf(flow);
  const block = printed("deferred.ts", ["claim", flow.book, GATE, key]).join("\n");
  assert.equal(block, `(set -u; cd -- '${flow.root}' || exit 125\nrm -rf ${target}\n)`);
  assert.ok(target.startsWith(`${flow.root}/`));

  const { status } = spawnSync("bash", ["-c", block], { timeout: BASH_TIMEOUT_MS });

  assert.equal(status, 0);
  assert.equal(existsSync(target), false);
  printed("deferred.ts", ["outcome", flow.book, GATE, key, "0"]);
}

function assertNoSecondRun(flow: Flow, key: string): void {
  const again = script("deferred.ts", ["claim", flow.book, GATE, key]);
  assert.deepEqual([again.status, again.stdout], [2, ""]);
}

function acceptHandover(flow: Flow): void {
  const fields = ["Decision: approved", "Why: chose recommended", "By: user", `Answers: ${GATE}`];
  printed("book.ts", [
    "add",
    flow.book,
    "DEC",
    ...["--author", "dispatcher", "--title", "Handover gate"],
    ...fields.flatMap((field) => ["--field", field]),
  ]);
}

function decisionsOf(flow: Flow): readonly string[] {
  return entriesOf(flow).flatMap(({ kind, fields }) =>
    kind === "DEC" ? fields.filter(({ key }) => key === "Decision").map(({ value }) => value) : [],
  );
}

function appliedSeqs(flow: Flow): readonly number[] {
  return decisionsOf(flow).flatMap((decision) => {
    const range = QUEUE_RANGE.exec(decision)?.groups;
    if (range === undefined) return [];
    const first = Number(range.first);
    return Array.from({ length: Number(range.last) - first + 1 }, (_, index) => first + index);
  });
}

test("steering, deferral and pause through to an accepted handover", async () => {
  const flow = steeringFlow();
  mkdirSync(buildDirectoryOf(flow), { recursive: true });

  const launched = tickAt(flow, 1);
  assertHealthy(flow);
  const first = await firstRun(flow, launched, () => {
    askWhileAgentsRun(flow);
    steerWhileAgentsRun(flow, launched);
    deferTheDelete(flow);
  });

  assert.deepEqual(first.started, ["engineer WO-4", "engineer WO-5", "engineer WO-6"]);
  assert.deepEqual(first.nextAfter.get("engineer WO-4"), [
    HOLD,
    "WO-5 → engineer · Export writer",
    "WO-6 → engineer · Export format",
    "WO-7 → engineer · Export cache in redis",
    "WO-8 → engineer · Export index",
    "WO-9 → git-manager · Route WO-4",
  ]);
  assert.equal(first.stop, "queue");
  assertHealthy(flow);

  const steered = tickAt(flow, STEERED_STEP, returnedFrom(launched, "queue"));

  assert.deepEqual(runnableLines(steered), [STEERING_LINE]);
  assert.deepEqual(appliedLines(steered), [STEER_APPLIED]);
  assert.match(textOf(briefOf(flow)) ?? "", STEERED_BRIEF);
  assert.equal(decisionsOf(flow).at(-1), "queue 1-1 · steer 1 · running");
  assert.equal(textOf(queueOf(flow)), QUEUE_EMPTY);
  assertHealthy(flow);

  const second = await steeredRun(flow, steered);

  assert.deepEqual(second.nextAfter.get("cto WO-12"), [
    "WO-8 → engineer · Export index",
    "WO-9 → git-manager · Route WO-4",
    "WO-10 → git-manager · Route WO-5",
    "WO-11 → git-manager · Route WO-6",
    "WO-13 → git-manager · Reissue the cache on postgres",
  ]);
  assert.deepEqual(second.started, [
    "cto WO-12",
    "engineer WO-8",
    "git-manager WO-9, WO-10, WO-11, WO-13",
  ]);
  assert.equal(second.stop, "queue");
  assertHealthy(flow);

  const data = dataDirWithReset(RESET_STEP);
  const paused = tickAt(flow, PAUSED_STEP, { ...returnedFrom(steered, "queue"), data });
  const markerWhilePaused = existsSync(flow.marker);
  const pausedAfterReset = tickAt(flow, AFTER_RESET_STEP, { data });

  assert.deepEqual(appliedLines(paused), ["applied queue-2 · pause"]);
  for (const verdict of [paused, pausedAfterReset]) {
    assert.equal(shown(verdict)[0], "ask user");
    assert.ok(shown(verdict).includes("paused"));
  }
  assert.deepEqual([markerWhilePaused, existsSync(flow.marker)], [false, false]);
  assertHealthy(flow);

  const [resumeQueued] = printed("queue.ts", ["resume", flow.book]);
  const resumed = tickAt(flow, AFTER_RESET_STEP);

  assert.equal(resumeQueued, "queued 3 · resume · no run recorded: run tick now");
  assert.deepEqual(runnableLines(resumed), [
    "WO-14 → git-manager · Route WO-8",
    "WO-15 → engineer · Export cache in postgres",
  ]);
  assertHealthy(flow);

  const third = await lastRun(flow, resumed);
  const handover = tickAt(flow, AFTER_RESET_STEP, returnedFrom(resumed, "user"));

  assert.deepEqual([third.stop, third.items], ["user", [`${GATE} → user`]]);
  assert.deepEqual(shown(handover).slice(0, 2), ["ask user", `${GATE} → user · Handover gate`]);
  assertHealthy(flow);

  const key = approveTheDelete(flow);
  runClaimedDelete(flow, key);
  mkdirSync(buildDirectoryOf(flow));
  assertNoSecondRun(flow, key);
  assert.equal(existsSync(buildDirectoryOf(flow)), true);
  assertHealthy(flow);

  acceptHandover(flow);
  const finished = tickAt(flow, AFTER_RESET_STEP);
  const status = readFileSync(join(flow.dir, "status.md"), "utf8").split("\n");

  assert.equal(shown(finished)[0], "done");
  assert.ok(status.includes("Queued 0"));
  assert.ok(status.includes("Deferred 0"));
  assertHealthy(flow);
  assert.deepEqual(appliedSeqs(flow), [1, 2, 3]);
  assert.deepEqual(
    [first, second, third].map(({ dispatcherEntries }) => dispatcherEntries),
    [0, 0, 0],
  );
});

test("killed tick in the middle of step 6", async () => {
  const flow = steeringFlow();
  const launched = tickAt(flow, 1);
  await firstRun(flow, launched, () => steerWhileAgentsRun(flow, launched));
  const kept = [flow.book, queueOf(flow), flow.state, flow.marker];
  const beforeTick = kept.map((path) => readFileSync(path));
  const returned = returnedFrom(launched, "queue");

  tickAt(flow, STEERED_STEP, returned);
  const cleanFiles = userFiles(flow);
  kept.forEach((path, index) => {
    writeFileSync(path, beforeTick[index]!);
  });
  const afterKill = tickAt(flow, STEERED_STEP + 1, returned);

  assert.deepEqual(userFiles(flow).map(withoutTimes), cleanFiles.map(withoutTimes));
  assert.match(textOf(briefOf(flow)) ?? "", STEERED_BRIEF);
  assert.deepEqual(runnableLines(afterKill), [STEERING_LINE]);
  assertHealthy(flow);
});

function withoutTimes(text: string | null): string | null {
  return text?.replace(BOOK_TIME, "TIME") ?? null;
}
