import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { parseBook } from "../skills/agentic-team-flow/scripts/book_core.ts";
import { MAX_OPENED_PER_APPEND } from "../skills/agentic-team-flow/scripts/flow_shell.ts";
import { GIT_ENV, tempDir } from "./support.ts";

const FLOW_SCRIPT = join(
  import.meta.dirname,
  "..",
  "skills",
  "agentic-team-flow",
  "scripts",
  "flow.ts",
);
const RUNS = 20;
const NEAREST_RANK_P95_INDEX = 18;
const LOCK_HOLD_BASE_MS = 1_500;
const LOCK_HOLD_PER_OPENED_WORKTREE_MS = 1_200;
const APPEND_WALL_P95_BUDGET_MS = 5_000;
const PARALLEL_APPENDS = 5;
const LOCK_WAIT_BUDGET_MS = 60_000;
const CHILD_TIMEOUT_MS = 60_000;
const TEST_TIMEOUT_MS = 120_000;
const SHORT_TEMP_PARENT = "/tmp";
const FLOW_BRANCH = "feat/load";
const SLUG = "2026-12-01-load";
const PLAN = "plan-M9.md";
const PACKETS_DIR = "packets";
const TEST_COMMAND = "true";
const DIGEST_HEX_CHARS = 8;
const LOCK_HOLD_PATTERN = /· lock (?<ms>\d+) ms$/mu;
const LOCK_HOLD_MASK = "· lock N ms";
const CHILD_ENV = { ...process.env, ...GIT_ENV };

type Waves = readonly (readonly number[])[];

interface LoadFlow {
  readonly root: string;
  readonly book: string;
  readonly drafts: string;
}

interface TimedRun {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly wallMs: number;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    env: CHILD_ENV,
    encoding: "utf8",
    stdio: "pipe",
    timeout: CHILD_TIMEOUT_MS,
  }).trim();
}

function commitFile(cwd: string, path: string): string {
  const target = join(cwd, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, "ON = 1\n");
  git(cwd, "add", path);
  git(cwd, "commit", "--quiet", "-m", `feat(load): add ${path}`);
  return git(cwd, "rev-parse", "--short", "HEAD");
}

function taskLine(number: number, deps: readonly number[]): string {
  const depList = deps.length === 0 ? "none" : deps.map((dep) => `Task ${dep}`).join(", ");
  return (
    `- Task ${number}: Step ${number} · Owner engineer · Deps ${depList} · Model opus · ` +
    `Lenses none · Risk normal · QA spot-check · ${PACKETS_DIR}/task-${number}.md`
  );
}

function planText(taskDeps: readonly (readonly number[])[], waves: Waves): string {
  const tasks = taskDeps.map((deps, index) => taskLine(index + 1, deps));
  const waveText = waves
    .map((wave, index) => `W${index + 1}: ${wave.map((task) => `Task ${task}`).join(" ∥ ")}`)
    .join(" → ");
  const coverage = ["## Coverage", "| id | task |", "|---|---|", "| FR-1 | Task 1 |"];
  return ["# Plan", "", "## Tasks", ...tasks, "", ...coverage, "", "## Waves", waveText, ""].join(
    "\n",
  );
}

function baselineDraft(taskCount: number): string {
  const commands = Array.from({ length: taskCount }, () => TEST_COMMAND).join("\n");
  const digest = createHash("sha256").update(commands).digest("hex").slice(0, DIGEST_HEX_CHARS);
  return (
    "## DEC-a · git-manager · Baseline M9\n" +
    `- Decision: baseline ${PLAN} · tests ${digest} · unit: none\n` +
    "- Why: suite green\n- By: git-manager\n- Answers: none\n"
  );
}

function closingDraft(workOrder: number, sha: string): string {
  return (
    "## DONE-a · engineer · Work done\n" +
    `- Closes: WO-${workOrder}\n` +
    "- Result: built\n" +
    `- Evidence: ${sha}\n` +
    "- Next: none\n"
  );
}

function worktreeOf(flow: LoadFlow, workOrder: number): string {
  return join(flow.root, ".agent-docs", "worktrees", `cm-flow-${SLUG}-WO-${workOrder}-wt`);
}

function writeDraft(flow: LoadFlow, name: string, draft: string): string {
  const path = join(flow.drafts, name);
  writeFileSync(path, draft);
  return path;
}

function appendArgs(flow: LoadFlow, draft: string): readonly string[] {
  return [FLOW_SCRIPT, "append", flow.book, draft];
}

function appendSync(flow: LoadFlow, draft: string): TimedRun {
  const startedAt = performance.now();
  const { status, stdout, stderr, error } = spawnSync(process.execPath, appendArgs(flow, draft), {
    cwd: flow.root,
    env: CHILD_ENV,
    encoding: "utf8",
    timeout: CHILD_TIMEOUT_MS,
  });
  const wallMs = performance.now() - startedAt;
  if (error) throw error;
  return { code: status, stdout, stderr, wallMs };
}

async function appendSpawned(
  flow: LoadFlow,
  draft: string,
  children: ChildProcess[],
): Promise<TimedRun> {
  const startedAt = performance.now();
  const child = spawn(process.execPath, appendArgs(flow, draft), {
    cwd: flow.root,
    env: CHILD_ENV,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: CHILD_TIMEOUT_MS,
  });
  children.push(child);
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const [code] = await once(child, "close");
  const wallMs = performance.now() - startedAt;
  return { code: typeof code === "number" ? code : null, stdout, stderr, wallMs };
}

function killAll(children: readonly ChildProcess[]): void {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}

function baselinedFlow(taskDeps: readonly (readonly number[])[], waves: Waves): LoadFlow {
  const base = tempDir(SHORT_TEMP_PARENT);
  const root = join(base, "repo");
  const drafts = join(base, "drafts");
  mkdirSync(root);
  mkdirSync(drafts);
  git(root, "init", "--quiet", "--initial-branch", FLOW_BRANCH);
  commitFile(root, "app/base.py");
  const flowDir = join(root, ".agent-docs", SLUG);
  mkdirSync(join(flowDir, PACKETS_DIR), { recursive: true });
  writeFileSync(join(flowDir, PLAN), planText(taskDeps, waves));
  taskDeps.forEach((_, index) => {
    const packet = `# Task\nOwner: engineer\n\n## Test (exact cmd) · Done when\n- Test: \`${TEST_COMMAND}\`\n`;
    writeFileSync(join(flowDir, PACKETS_DIR, `task-${index + 1}.md`), packet);
  });
  const book = join(flowDir, "book.md");
  writeFileSync(
    book,
    `# Book — load\n\nSlug ${SLUG} · Branch ${FLOW_BRANCH} · Base abc1234 · Started 2026-12-01\n`,
  );
  const flow = { root, book, drafts };
  const draft = writeDraft(flow, "baseline.md", baselineDraft(taskDeps.length));
  const baseline = appendSync(flow, draft);
  assert.deepEqual([baseline.code, baseline.stderr], [0, ""], baseline.stdout);
  return flow;
}

function nearestRankP95(values: readonly number[]): number {
  return [...values].sort((left, right) => left - right)[NEAREST_RANK_P95_INDEX] ?? Number.NaN;
}

function lockHoldMs(stdout: string): number {
  const held = LOCK_HOLD_PATTERN.exec(stdout)?.groups?.ms;
  assert.ok(held !== undefined, stdout);
  return Number(held);
}

function landedWorkOrders(book: string): readonly string[] {
  return parseBook(readFileSync(book, "utf8"))
    .entries.filter((entry) => entry.kind === "DEC" && entry.author === "flow")
    .map((entry) => entry.title)
    .sort();
}

function landingAppend(flow: LoadFlow, workOrder: number, opened: readonly number[]): TimedRun {
  const sha = commitFile(worktreeOf(flow, workOrder), `app/step_${workOrder}.py`);
  const draft = writeDraft(flow, `done-${workOrder}.md`, closingDraft(workOrder, sha));

  const run = appendSync(flow, draft);

  const ids = [`DONE-${workOrder}`, `DEC-${workOrder + 1}`, ...opened.map((id) => `WO-${id}`)];
  const landed = `landed WO-${workOrder} ${sha} (ff) · tests green ${LOCK_HOLD_MASK}`;
  const masked = run.stdout.replace(LOCK_HOLD_PATTERN, LOCK_HOLD_MASK);
  assert.deepEqual([run.code, masked, run.stderr], [0, `${ids.join(" ")}\n${landed}\n`, ""]);
  return run;
}

function lockHoldBudgetMs(openedWorktrees: number): number {
  return LOCK_HOLD_BASE_MS + LOCK_HOLD_PER_OPENED_WORKTREE_MS * openedWorktrees;
}

test("landing appends hold the lock within budget", { timeout: TEST_TIMEOUT_MS }, (t) => {
  const chain = Array.from({ length: RUNS + 1 }, (_, index) => (index === 0 ? [] : [index]));
  const flow = baselinedFlow(
    chain,
    chain.map((_, index) => [index + 1]),
  );
  const runs = chain
    .slice(1)
    .map((_, index) => landingAppend(flow, index + 1, [index + 2]))
    .map((run) => ({ lockMs: lockHoldMs(run.stdout), wallMs: run.wallMs }));

  const lockP95 = nearestRankP95(runs.map((run) => run.lockMs));
  const wallP95 = nearestRankP95(runs.map((run) => run.wallMs));
  t.diagnostic(`p95 lock ${lockP95} ms, p95 wall ${wallP95.toFixed(0)} ms`);
  assert.ok(lockP95 <= lockHoldBudgetMs(1), `p95 lock ${lockP95} ms`);
  assert.ok(wallP95 <= APPEND_WALL_P95_BUDGET_MS, `p95 wall ${wallP95} ms`);
});

test("landing appends opening five worktrees hold the lock within budget", {
  timeout: TEST_TIMEOUT_MS,
}, (t) => {
  const dependents = Array.from({ length: MAX_OPENED_PER_APPEND }, (_, index) => index + 2);
  const lockMs = Array.from({ length: RUNS }, () => {
    const flow = baselinedFlow([[], ...dependents.map(() => [1])], [[1], dependents]);
    return lockHoldMs(landingAppend(flow, 1, dependents).stdout);
  });

  const lockP95 = nearestRankP95(lockMs);
  t.diagnostic(`p95 lock ${lockP95} ms`);
  assert.ok(lockP95 <= lockHoldBudgetMs(MAX_OPENED_PER_APPEND), `p95 lock ${lockP95} ms`);
});

test("five parallel landing appends lose nothing", { timeout: TEST_TIMEOUT_MS }, async (t) => {
  const workOrders = Array.from({ length: PARALLEL_APPENDS }, (_, index) => index + 1);
  const flow = baselinedFlow(
    workOrders.map(() => []),
    [workOrders],
  );
  const drafts = workOrders.map((workOrder) => {
    const sha = commitFile(worktreeOf(flow, workOrder), `app/part_${workOrder}.py`);
    return writeDraft(flow, `done-${workOrder}.md`, closingDraft(workOrder, sha));
  });
  const children: ChildProcess[] = [];

  let runs: readonly TimedRun[];
  try {
    runs = await Promise.all(drafts.map((draft) => appendSpawned(flow, draft, children)));
  } finally {
    killAll(children);
  }

  const maxWallMs = Math.max(...runs.map((run) => run.wallMs));
  t.diagnostic(`max wall ${maxWallMs.toFixed(0)} ms`);
  assert.deepEqual(
    runs.map((run) => [run.code, run.stderr]),
    workOrders.map(() => [0, ""]),
  );
  assert.deepEqual(
    landedWorkOrders(flow.book),
    workOrders.map((workOrder) => `Landed WO-${workOrder}`),
  );
  const ids = parseBook(readFileSync(flow.book, "utf8")).entries.map((entry) => entry.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(maxWallMs < LOCK_WAIT_BUDGET_MS, `max wall ${maxWallMs} ms`);
});
