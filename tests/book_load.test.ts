import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { type TestContext, test } from "node:test";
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
const NEAREST_RANK_P95_INDEX = 18;
const P95_BUDGET_MS = 1_000;
const TIMEOUT_MS = 30_000;
const PAD = "x".repeat(165);
const REASON_PAD = "x".repeat(80);
const PACKET_COUNT = 64;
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

function cycle(number: number, decisionsBefore: number): string {
  const stamp = `2026-12-01 ${twoDigits(Math.floor(number / 60))}:${twoDigits(number % 60)}`;
  const worktree = `${WORKTREES}/cm-flow-${SLUG}-WO-${number}-wt`;
  const workOrder =
    `## WO-${number} · ${stamp} · flow → engineer · Task ${number}: load\n` +
    `- Read: packets/task-${number}.md; ${PAD}\n` +
    `- Do: impl per packet, TDD, commit · Project ${worktree} · branch flow/${SLUG}-WO-${number}\n` +
    `- Done when: Test line green ${PAD}\n` +
    `- After: ${number === 1 ? "none" : `WO-${number - 1}`}`;
  const done =
    `## DONE-${number} · ${stamp} · engineer · Task ${number} done\n` +
    `- Closes: WO-${number}\n` +
    `- Result: task ${number} ${PAD}\n` +
    `- Evidence: abc1234 ${PAD}\n` +
    "- Next: none";
  const landed =
    `## DEC-${number + decisionsBefore} · ${stamp} · flow · Landed WO-${number}\n` +
    `- Decision: landed WO-${number} · abc1234 (ff) · tasks ${number} · tests green\n` +
    `- Why: DONE-${number} closes WO-${number} · tested on abc1234 · ${REASON_PAD}\n` +
    "- By: flow\n" +
    "- Answers: none";
  return [workOrder, done, landed].join("\n\n");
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

function p95Of(t: TestContext, preparedRun: () => TimedRun): number {
  const durations: number[] = [];
  for (let run = 0; run < RUNS; run += 1) {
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
  const p95 = durations.sort((left, right) => left - right)[NEAREST_RANK_P95_INDEX] ?? Number.NaN;
  t.diagnostic(`p95 ${p95.toFixed(1)} ms`);
  return p95;
}

function p95Ms(t: TestContext, args: readonly string[], expectedStdout: string): number {
  const accept = (stdout: string): void => assert.equal(stdout, expectedStdout);
  return p95Of(t, () => ({ script: BOOK_SCRIPT, args, accept }));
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
