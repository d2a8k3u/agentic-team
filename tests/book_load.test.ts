import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { type TestContext, test } from "node:test";
import { sealBook } from "../skills/agentic-team-flow/scripts/book_files.ts";
import { RECORD_CAP } from "../skills/agentic-team-flow/scripts/deferred_core.ts";
import { recordDeferred } from "../skills/agentic-team-flow/scripts/deferred_shell.ts";
import { QUEUE_NAME } from "../skills/agentic-team-flow/scripts/queue_core.ts";
import { writeQueue } from "../skills/agentic-team-flow/scripts/queue_shell.ts";
import { STATUS_NAME } from "../skills/agentic-team-flow/scripts/status_core.ts";
import { tempDir } from "./support.ts";

const SCRIPTS = join(import.meta.dirname, "..", "skills", "agentic-team-flow", "scripts");
const BOOK_SCRIPT = join(SCRIPTS, "book.ts");
const TICK_SCRIPT = join(SCRIPTS, "tick.ts");
const WORK_ORDER_COUNT = 100;
const ENTRIES_PER_CYCLE = 3;
const TICK_CYCLE_COUNT = 400;
const ENTRY_HEADER = /^## /gmu;
const DIAGNOSTIC_HEADER = /^## WO-\d+ · .* · flow → cto · Stalled flow$/gmu;
const MIN_BOOK_BYTES = 130_000;
const RUNS = 20;
const SEALED_RUNS = 50;
const P95_SHARE = 0.95;
const CYCLES_PER_MILESTONE = 98;
const SEALED_MILESTONES = 4;
const ENTRIES_AROUND_CYCLES = 6;
const SEALED_ENTRY = "WO-3";
const P95_BUDGET_MS = 1_000;
const TIMEOUT_MS = 30_000;
const PAD = "x".repeat(165);
const REASON_PAD = "x".repeat(80);
const PACKET_COUNT = 80;
const PACKET_FACT_LINES = 110;
const DIGEST_HEX_CHARS = 16;
const SLUG = "2026-12-01-load";
const WORKTREES = "/work/repo/.agent-docs/worktrees";
const HEADER = `# Book — load\nSlug ${SLUG} · Branch main · Base abc1234 · Started 2026-12-01\n`;
const ENV_WITH_BLANK_SESSION_PID = { ...process.env, CLAUDE_PID: "" };
const QUEUED_STEERS = 5;
const RECORDED_SECONDS = 1_790_000_000;
const APPLICATION_HEADER =
  /^## (?:DEC-\d+ · .* · flow · Queue applied|WO-\d+ · .* · flow → cto · Steering)$/gmu;
const HANDOVER_WORK = TICK_CYCLE_COUNT + 1;
const HANDOVER_GATE = `WO-${HANDOVER_WORK + 1}`;
const HANDOVER_ENTRIES =
  `## WO-${HANDOVER_WORK} · 2026-12-01 12:00 · flow → tech-writer · Handover\n` +
  "- Read: brief.md\n" +
  "- Do: handover.md\n" +
  "- Done when: handover.md written\n\n" +
  `## DONE-${HANDOVER_WORK} · 2026-12-01 12:10 · tech-writer · Handover written\n` +
  `- Closes: WO-${HANDOVER_WORK}\n` +
  "- Result: handover.md\n" +
  "- Evidence: handover.md §Summary\n" +
  `- Next: ${HANDOVER_GATE}\n\n` +
  `## ${HANDOVER_GATE} · 2026-12-01 12:10 · tech-writer → user · Accept handover\n` +
  "- Read: handover.md\n" +
  "- Do: approve → none · amend → tech-writer\n" +
  "- Done when: handover accepted or amended";

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

interface CycleNumbers {
  readonly task: number;
  readonly workOrder: number;
  readonly done: number;
  readonly decision: number;
  readonly after: number | null;
}

function stampOfTask(task: number): string {
  return `2026-12-01 ${twoDigits(Math.floor(task / 60))}:${twoDigits(task % 60)}`;
}

function numberedCycle({ task, workOrder, done, decision, after }: CycleNumbers): string {
  const stamp = stampOfTask(task);
  const worktree = `${WORKTREES}/cm-flow-${SLUG}-WO-${workOrder}-wt`;
  const ordered =
    `## WO-${workOrder} · ${stamp} · flow → engineer · Task ${task}: load\n` +
    `- Read: packets/task-${task}.md; ${PAD}\n` +
    `- Do: impl per packet, TDD, commit · Project ${worktree} · branch flow/${SLUG}-WO-${workOrder}\n` +
    `- Done when: Test line green ${PAD}\n` +
    `- After: ${after === null ? "none" : `WO-${after}`}`;
  const finished =
    `## DONE-${done} · ${stamp} · engineer · Task ${task} done\n` +
    `- Closes: WO-${workOrder}\n` +
    `- Result: task ${task} ${PAD}\n` +
    `- Evidence: abc1234 ${PAD}\n` +
    "- Next: none";
  const landed =
    `## DEC-${decision} · ${stamp} · flow · Landed WO-${workOrder}\n` +
    `- Decision: landed WO-${workOrder} · abc1234 (ff) · tasks ${task} · tests green\n` +
    `- Why: DONE-${done} closes WO-${workOrder} · tested on abc1234 · ${REASON_PAD}\n` +
    "- By: flow\n" +
    "- Answers: none";
  return [ordered, finished, landed].join("\n\n");
}

function cycle(number: number, decisionsBefore: number): string {
  return numberedCycle({
    task: number,
    workOrder: number,
    done: number,
    decision: number + decisionsBefore,
    after: number === 1 ? null : number - 1,
  });
}

function syntheticBook(
  cycleCount: number = WORK_ORDER_COUNT,
  openingDecisions: readonly string[] = [],
): string {
  const cycles = Array.from({ length: cycleCount }, (_, index) =>
    cycle(index + 1, openingDecisions.length),
  );
  return `${HEADER}\n${[...openingDecisions, ...cycles].join("\n\n")}\n`;
}

function wholeBookMark(cycleCount: number = WORK_ORDER_COUNT): string {
  const digest = createHash("sha256").update(syntheticBook(cycleCount), "utf8").digest("hex");
  return `${ENTRIES_PER_CYCLE * cycleCount}:${digest.slice(0, DIGEST_HEX_CHARS)}`;
}

function packet(number: number): string {
  const facts = Array.from({ length: PACKET_FACT_LINES }, (_, line) => `- fact ${line}: ${PAD}`);
  return `# Task ${number}: load\n- Owner: engineer\n- Bars: python, ui\n## Facts\n${facts.join("\n")}\n`;
}

function loadBook(
  flowDir: string = tempDir(),
  cycleCount: number = WORK_ORDER_COUNT,
  openingDecisions: readonly string[] = [],
): string {
  const bookPath = join(flowDir, "book.md");
  writeFileSync(bookPath, syntheticBook(cycleCount, openingDecisions));
  assert.ok(statSync(bookPath).size >= MIN_BOOK_BYTES);
  const packets = join(flowDir, "packets");
  mkdirSync(packets);
  for (let number = 1; number <= PACKET_COUNT; number += 1) {
    writeFileSync(join(packets, `task-${number}.md`), packet(number));
  }
  return bookPath;
}

interface TimedRun {
  readonly script: string;
  readonly args: readonly string[];
  readonly accept: (stdout: string) => void;
}

function p95Of(t: TestContext, preparedRun: () => TimedRun, runs: number = RUNS): number {
  const durations: number[] = [];
  for (let run = 0; run < runs; run += 1) {
    const { script, args, accept } = preparedRun();
    const startedAt = performance.now();
    const { status, stdout, error } = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      timeout: TIMEOUT_MS,
      env: ENV_WITH_BLANK_SESSION_PID,
    });
    durations.push(performance.now() - startedAt);
    if (error) throw error;
    assert.equal(status, 0);
    accept(stdout);
  }
  const nearestRank = Math.ceil(runs * P95_SHARE) - 1;
  const p95 = durations.sort((left, right) => left - right)[nearestRank] ?? Number.NaN;
  t.diagnostic(`p95 ${p95.toFixed(1)} ms`);
  return p95;
}

function p95Ms(
  t: TestContext,
  args: readonly string[],
  expectedStdout: string,
  runs: number = RUNS,
): number {
  const accept = (stdout: string): void => assert.equal(stdout, expectedStdout);
  return p95Of(t, () => ({ script: BOOK_SCRIPT, args, accept }), runs);
}

test("check on 300 entry book meets p95 budget", (t) => {
  assert.ok(p95Ms(t, ["check", loadBook()], "ok\n") <= P95_BUDGET_MS);
});

test("check since mark on 300 entry book meets p95 budget", (t) => {
  const args = ["check", loadBook(), `--since=${wholeBookMark()}`];

  assert.ok(p95Ms(t, args, "ok\n") <= P95_BUDGET_MS);
});

test("next mark on 300 entry book meets p95 budget", (t) => {
  const routed = `mark ${wholeBookMark()}\nstage design-1\nidle\n`;

  assert.ok(p95Ms(t, ["next", loadBook(), "--mark"], routed) <= P95_BUDGET_MS);
});

function largeBook(): string {
  return loadBook(tempDir(), TICK_CYCLE_COUNT);
}

function queueSteers(flowDir: string): void {
  writeQueue(
    flowDir,
    Array.from({ length: QUEUED_STEERS }, (_, index) => ({
      seq: index + 1,
      kind: "steer",
      text: `steer ${index + 1} ${PAD}`,
      at: RECORDED_SECONDS,
    })),
  );
}

function deferCommands(flowDir: string): void {
  for (let number = 1; number <= RECORD_CAP; number += 1) {
    recordDeferred(flowDir, {
      command: `rm -rf build-${number} ${PAD}`,
      cwd: flowDir,
      role: "engineer",
      workOrder: `WO-${number}`,
      at: RECORDED_SECONDS,
    });
  }
}

for (const option of [[], ["--start"]] as const) {
  test(`${["check", ...option].join(" ")} on 1 200 entry book meets p95 budget`, (t) => {
    assert.ok(p95Ms(t, ["check", largeBook(), ...option], "ok\n") <= P95_BUDGET_MS);
  });
}

test("next mark with a queue on 1 200 entry book meets p95 budget", (t) => {
  const bookPath = largeBook();
  queueSteers(dirname(bookPath));
  const mark = wholeBookMark(TICK_CYCLE_COUNT);
  const held = `mark ${mark}\nstage design-1\nhold · queue ${QUEUED_STEERS} waiting\nidle\n`;

  assert.ok(p95Ms(t, ["next", bookPath, "--mark"], held) <= P95_BUDGET_MS);
});

test("status with full stores on 1 200 entry book meets p95 budget", (t) => {
  const bookPath = largeBook();
  queueSteers(dirname(bookPath));
  deferCommands(dirname(bookPath));
  const closed = `WO ${TICK_CYCLE_COUNT}/${TICK_CYCLE_COUNT} closed · open 0 WO, 0 Q`;
  const counts = `queued ${QUEUED_STEERS} · deferred ${RECORD_CAP}`;
  const line = `${closed} · no user decision yet · ${counts}\n`;

  assert.ok(p95Ms(t, ["status", bookPath], line) <= P95_BUDGET_MS);
});

test("metrics on 1 200 entry book meets p95 budget", (t) => {
  const lines =
    "relaunches by hand: unknown (no design gate approved yet)\n" +
    "critical + moderate gaps: unknown (no audit yet)\n" +
    "second QA FAILs: unknown (no QA verdict yet)\n";

  assert.ok(p95Ms(t, ["metrics", largeBook()], lines, SEALED_RUNS) <= P95_BUDGET_MS);
});

test("show handover gate with a full store on 1 200 entry book meets p95 budget", (t) => {
  const bookPath = largeBook();
  appendFileSync(bookPath, `\n${HANDOVER_ENTRIES}\n`);
  writeFileSync(join(dirname(bookPath), "handover.md"), "# Handover\n\n## Summary\n\nDocs done\n");
  deferCommands(dirname(bookPath));
  const args = ["show", bookPath, HANDOVER_GATE];
  const accept = (stdout: string): void => {
    const lines = stdout.trimEnd().split("\n");
    assert.equal(lines.at(-1 - RECORD_CAP), `deferred: ${RECORD_CAP} entries`);
  };

  assert.ok(p95Of(t, () => ({ script: BOOK_SCRIPT, args, accept })) <= P95_BUDGET_MS);
});

function packetNumbers(): readonly number[] {
  return Array.from({ length: PACKET_COUNT }, (_, index) => index + 1);
}

function planOverPackets(): string {
  const tasks = packetNumbers().map(
    (number) =>
      `- Task ${number}: load · Owner engineer · Deps none · Model opus · Lenses none · Risk normal · QA own · packets/task-${number}.md`,
  );
  const wave = packetNumbers()
    .map((number) => `Task ${number}`)
    .join(" ∥ ");
  return ["# Plan", "", "## Tasks", ...tasks, "", "## Waves", `W1: ${wave}`, ""].join("\n");
}

const BASELINE =
  "## DEC-1 · 2026-12-01 00:00 · git-manager · Baseline\n" +
  "- Decision: baseline plan.md · tests 00000000\n" +
  "- Why: suite green\n" +
  "- By: git-manager\n" +
  "- Answers: none";

function plannedLoadFlow(flowDir: string): void {
  loadBook(flowDir, TICK_CYCLE_COUNT, [BASELINE]);
  writeFileSync(join(flowDir, "plan.md"), planOverPackets());
}

test("tick apply path on 1 200 entry book meets p95 budget", (t) => {
  const template = join(tempDir(), ".agent-docs", "load");
  mkdirSync(template, { recursive: true });
  plannedLoadFlow(template);
  writeFileSync(join(template, "brief.md"), "# Brief\n");
  queueSteers(template);
  const applyingRun = (): TimedRun => {
    const flowDir = join(tempDir(), ".agent-docs", "load");
    cpSync(template, flowDir, { recursive: true });
    const accept = (stdout: string): void => {
      assert.equal(stdout.split("\n", 1)[0], "relaunch");
      const book = readFileSync(join(flowDir, "book.md"), "utf8");
      const added = book.slice(readFileSync(join(template, "book.md"), "utf8").length);
      assert.equal(added.match(APPLICATION_HEADER)?.length, 2);
      assert.equal(added.match(ENTRY_HEADER)?.length, 2);
      const queue = JSON.parse(readFileSync(join(flowDir, QUEUE_NAME), "utf8"));
      assert.deepEqual(queue.entries, []);
      const status = readFileSync(join(flowDir, STATUS_NAME), "utf8");
      assert.ok(status.includes(`\n- WO-${TICK_CYCLE_COUNT + 1} → cto · Steering\n`), status);
    };
    return { script: TICK_SCRIPT, args: [join(flowDir, "book.md")], accept };
  };

  assert.ok(p95Of(t, applyingRun) <= P95_BUDGET_MS);
});

test("tick stall path on 1 200 entry book meets p95 budget", (t) => {
  const template = join(tempDir(), ".agent-docs", "load");
  mkdirSync(template, { recursive: true });
  plannedLoadFlow(template);
  const landedWithoutQa = packetNumbers().map((number) => `WO-${number}`);
  const stalledRun = (): TimedRun => {
    const flowDir = join(tempDir(), ".agent-docs", "load");
    cpSync(template, flowDir, { recursive: true });
    const book = join(flowDir, "book.md");
    const accept = (stdout: string): void => {
      assert.equal(stdout.split("\n", 1)[0], "relaunch");
      assert.equal(readFileSync(book, "utf8").match(DIAGNOSTIC_HEADER)?.length, 1);
      const state = JSON.parse(readFileSync(join(flowDir, "tick.json"), "utf8"));
      assert.deepEqual(state.stall.unverified, landedWithoutQa);
    };
    return { script: TICK_SCRIPT, args: [book], accept };
  };

  assert.equal(
    readFileSync(join(template, "book.md"), "utf8").match(ENTRY_HEADER)?.length,
    TICK_CYCLE_COUNT * ENTRIES_PER_CYCLE + 1,
  );
  assert.ok(p95Of(t, stalledRun) <= P95_BUDGET_MS);
});

function countingFrom(start: number): () => number {
  let value = start;
  return () => {
    value += 1;
    return value;
  };
}

function designOrder(number: number, author: string, milestone: number, stamp: string): string {
  return (
    `## WO-${number} · ${stamp} · ${author} → architect · Design M${milestone}\n` +
    "- Read: roadmap.md\n" +
    `- Do: technical-design-M${milestone}.md\n` +
    "- Done when: design written"
  );
}

function designGate(done: number, design: number, gate: number, stamp: string): string {
  return (
    `## DONE-${done} · ${stamp} · architect · Design written\n` +
    `- Closes: WO-${design}\n` +
    "- Result: design\n" +
    "- Evidence: technical-design.md §Summary\n" +
    `- Next: WO-${gate}\n\n` +
    `## WO-${gate} · ${stamp} · architect → user · Approve plan\n` +
    "- Read: plan-M1.md\n" +
    "- Do: approve → git-manager · amend → architect\n" +
    "- Done when: plan approved or amended"
  );
}

function approval(decision: number, gate: number, stamp: string): string {
  return (
    `## DEC-${decision} · ${stamp} · dispatcher · Plan approved\n` +
    "- Decision: approved\n" +
    "- Why: gate read\n" +
    "- By: user\n" +
    `- Answers: WO-${gate}`
  );
}

function audit(order: number, done: number, nextDesign: number | null, stamp: string): string {
  return (
    `## WO-${order} · ${stamp} · flow → compliance-auditor · Audit\n` +
    "- Read: prd.md\n" +
    "- Do: audit\n" +
    "- Done when: audit written\n\n" +
    `## DONE-${done} · ${stamp} · compliance-auditor · Audit clean\n` +
    `- Closes: WO-${order}\n` +
    "- Result: critical none · moderate none · minor 0\n" +
    "- Evidence: compliance-audit.md §Summary\n" +
    `- Next: ${nextDesign === null ? "none" : `WO-${nextDesign}`}`
  );
}

function milestonesBook(audited: number, nextOpened: boolean): string {
  const workOrder = countingFrom(0);
  const done = countingFrom(0);
  const decision = countingFrom(1);
  const entries = [BASELINE];
  let task = 0;
  let design = workOrder();
  entries.push(designOrder(design, "dispatcher", 1, stampOfTask(task)));
  for (let milestone = 1; milestone <= audited; milestone += 1) {
    const gate = workOrder();
    entries.push(designGate(done(), design, gate, stampOfTask(task)));
    entries.push(approval(decision(), gate, stampOfTask(task)));
    for (let index = 0; index < CYCLES_PER_MILESTONE; index += 1) {
      task += 1;
      const numbers = { task, workOrder: workOrder(), done: done(), decision: decision() };
      entries.push(numberedCycle({ ...numbers, after: null }));
    }
    const auditOrder = workOrder();
    const opened = milestone < audited || nextOpened;
    if (opened) design = workOrder();
    entries.push(audit(auditOrder, done(), opened ? design : null, stampOfTask(task)));
    if (opened) {
      entries.push(designOrder(design, "compliance-auditor", milestone + 1, stampOfTask(task)));
    }
  }
  return `${HEADER}\n${entries.join("\n\n")}\n`;
}

function sealedFlow(text: string): string {
  const flowDir = join(tempDir(), ".agent-docs", "load");
  mkdirSync(join(flowDir, "packets"), { recursive: true });
  const bookPath = join(flowDir, "book.md");
  writeFileSync(bookPath, text);
  for (let number = 1; number <= PACKET_COUNT; number += 1) {
    writeFileSync(join(flowDir, "packets", `task-${number}.md`), packet(number));
  }
  for (let sealed = 1; sealed <= SEALED_MILESTONES; sealed += 1) {
    sealBook(bookPath, (warning) => assert.fail(warning));
  }
  const headers = (name: string): number =>
    readFileSync(join(flowDir, name), "utf8").match(ENTRY_HEADER)?.length ?? 0;
  const perMilestone = CYCLES_PER_MILESTONE * ENTRIES_PER_CYCLE + ENTRIES_AROUND_CYCLES;
  assert.deepEqual(
    [1, 2, 3, 4].map((milestone) => headers(`book-M${milestone}.md`)),
    [perMilestone + 1, perMilestone, perMilestone, perMilestone],
  );
  assert.ok(headers("book.md") >= perMilestone);
  return flowDir;
}

function answerOf(args: readonly string[]): string {
  const { status, stdout } = spawnSync(process.execPath, [BOOK_SCRIPT, ...args], {
    encoding: "utf8",
    timeout: TIMEOUT_MS,
  });
  assert.equal(status, 0);
  return stdout;
}

const SEALED_ROWS: readonly (readonly [string, (book: string) => readonly string[]])[] = [
  ["check", (book) => ["check", book]],
  ["next mark", (book) => ["next", book, "--mark"]],
  ["status", (book) => ["status", book]],
  ["metrics", (book) => ["metrics", book]],
  ["show of a sealed entry", (book) => ["show", book, SEALED_ENTRY]],
];

for (const [name, argsFor] of SEALED_ROWS) {
  test(`${name} on 300 live and 1 200 sealed entries meets p95 budget`, (t) => {
    const whole = milestonesBook(SEALED_MILESTONES + 1, false);
    const unsealed = join(tempDir(), "book.md");
    writeFileSync(unsealed, whole);
    const sealed = join(sealedFlow(whole), "book.md");

    const p95 = p95Ms(t, argsFor(sealed), answerOf(argsFor(unsealed)), SEALED_RUNS);

    assert.ok(p95 <= P95_BUDGET_MS);
  });
}

test("tick apply path on 300 live and 1 200 sealed entries meets p95 budget", (t) => {
  const template = sealedFlow(milestonesBook(SEALED_MILESTONES + 1, false));
  writeFileSync(join(template, "plan.md"), planOverPackets());
  writeFileSync(join(template, "brief.md"), "# Brief\n");
  queueSteers(template);
  const live = readFileSync(join(template, "book.md"), "utf8");
  const applyingRun = (): TimedRun => {
    const flowDir = join(tempDir(), ".agent-docs", "load");
    cpSync(template, flowDir, { recursive: true });
    const accept = (stdout: string): void => {
      assert.equal(stdout.split("\n", 1)[0], "relaunch");
      const added = readFileSync(join(flowDir, "book.md"), "utf8").slice(live.length);
      assert.equal(added.match(APPLICATION_HEADER)?.length, 2);
      assert.equal(added.match(ENTRY_HEADER)?.length, 2);
      const queue = JSON.parse(readFileSync(join(flowDir, QUEUE_NAME), "utf8"));
      assert.deepEqual(queue.entries, []);
    };
    return { script: TICK_SCRIPT, args: [join(flowDir, "book.md")], accept };
  };

  assert.ok(p95Of(t, applyingRun, SEALED_RUNS) <= P95_BUDGET_MS);
});

test("seal of the fifth milestone meets p95 budget", (t) => {
  const template = sealedFlow(milestonesBook(SEALED_MILESTONES + 1, true));
  writeFileSync(join(template, "plan.md"), planOverPackets());
  const sealingRun = (): TimedRun => {
    const flowDir = join(tempDir(), ".agent-docs", "load");
    cpSync(template, flowDir, { recursive: true });
    const accept = (stdout: string): void => {
      assert.equal(stdout.split("\n", 1)[0], "relaunch");
      assert.ok(existsSync(join(flowDir, `book-M${SEALED_MILESTONES + 1}.md`)));
    };
    return { script: TICK_SCRIPT, args: [join(flowDir, "book.md")], accept };
  };

  assert.ok(p95Of(t, sealingRun) <= P95_BUDGET_MS);
});
