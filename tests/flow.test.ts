import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join, relative } from "node:path";
import { describe, type TestContext, test } from "node:test";
import {
  checkBook,
  fieldValue,
  type LandedRecord,
  LINE_CHAR_CAP,
  numberDraft,
  parseBook,
  type TestResult,
} from "../skills/agentic-team-flow/scripts/book_core.ts";
import { loadRules } from "../skills/agentic-team-flow/scripts/book_shell.ts";
import {
  depsLinks,
  evidenceTipProblem,
  FlowError,
  fileIdentity,
  flowFor,
  landVerdict,
  ownsPlanTask,
  reachesWritableRoot,
  requiresCommits,
  trialWhy,
  unrecordedOwnShas,
} from "../skills/agentic-team-flow/scripts/flow_core.ts";
import {
  appendDraft,
  landWorkOrder,
  loadWorkspace,
  main,
} from "../skills/agentic-team-flow/scripts/flow_shell.ts";
import { parsePlan } from "../skills/agentic-team-flow/scripts/plan_core.ts";
import { GIT_ENV, memoryIo, runNode, tempDir } from "./support.ts";

const SCRIPTS = join(import.meta.dirname, "..", "skills", "agentic-team-flow", "scripts");
const FLOW_SCRIPT = join(SCRIPTS, "flow.ts");
const BOOK_SCRIPT = join(SCRIPTS, "book.ts");
const FIXED_NOW = new Date(2026, 11, 13, 9, 0);
const PARALLEL_WRITERS = 6;
const FLOW_BRANCH = "feat/export";
const SLUG = "2026-10-01-export";
const SHARED_BRANCH_NAMES = ["main", "master", "dev", "develop", "staging"];
const IN_SESSION = "--in-session";
const REMOVED_FLAG = "--outside-sandbox";
const OUTSIDE_WHY = "outside sandbox, tests none";
const IN_SESSION_WHY = "in session, tests none";
const LOCK_HOLD_PATTERN = /lock \d+ ms/u;
const LOCK_HOLD_MASK = "lock N ms";
const PLAN_NAME = "plan.md";
const TREE_HOOKS_DIR = ".githooks";
const GITLINK_MODE = "160000";
const SUBMODULE_PATH = "vendor/sub";
const NON_UTF8_PATH = Buffer.from("app/caf\xe9.py", "latin1");
const DATA_VOLUME = "/System/Volumes/Data";
const COMPOSED_NAME = "café".normalize("NFC");
const DECOMPOSED_NAME = COMPOSED_NAME.normalize("NFD");
const GIT_TIMEOUT_TEST_MS = 1_000;
const SLOW_HOOK_SECONDS = 4;
const GIT_CHILD_TIMEOUT_MS = 60_000;
const GIT_OUTPUT_OVER_BUFFER_BYTES = 64 * 1024 * 1024 + 1;
const LOOPBACK = "127.0.0.1";
const FILE_MODE = "100644";
const LFS_CONFIG = ".lfsconfig";
const LFS_CONFIG_TEXT = "[lfs]\n\turl = https://lfs.example.com/repo\n";
const LFS_FILE = "data.bin";
const LFS_POINTER = `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 12\n`;

Object.assign(process.env, GIT_ENV);

type FlowRun = readonly [number, string, string];

function bookHeader(
  branch: string = FLOW_BRANCH,
  worktrees: string | null = null,
  slug: string = SLUG,
): string {
  const worktreesPart = worktrees === null ? "" : `Worktrees ${worktrees} · `;
  return (
    `# Book — export\n\nSlug ${slug} · Branch ${branch} · ${worktreesPart}` +
    "Base abc1234 · Started 2026-10-01\n"
  );
}

const BOOK_HEADER = bookHeader();

function depsDecision(number: number, paths: string, author = "dispatcher"): string {
  return (
    `## DEC-${number} · 2026-10-01 10:0${number} · ${author} · Worktree deps\n` +
    `- Decision: deps link ${paths}\n` +
    "- Why: tests import from the venv\n" +
    `- By: ${author}\n` +
    "- Answers: none"
  );
}

function openedWorkOrder(
  number: number,
  worktree: string,
  read: string = `packets/task-${number}.md`,
  branch: string = `flow/${SLUG}-WO-${number}`,
): string {
  return (
    `## WO-${number} · 2026-10-01 11:0${number} · git-manager → engineer · Task ${number}\n` +
    `- Read: ${read}\n` +
    `- Do: impl · Project ${worktree} · branch ${branch}\n` +
    "- Done when: Test line green"
  );
}

function closingDone(number: number, workOrder: number, evidence: string): string {
  return (
    `## DONE-${number} · 2026-10-01 12:0${number} · engineer · Task ${workOrder} done\n` +
    `- Closes: WO-${workOrder}\n` +
    "- Result: built\n" +
    `- Evidence: ${evidence}\n` +
    "- Next: none"
  );
}

function baselineDecision(number: number): string {
  return (
    `## DEC-${number} · 2026-10-01 10:0${number} · git-manager · Baseline\n` +
    `- Decision: baseline ${PLAN_NAME} · tests 00000000\n` +
    "- Why: suite green\n" +
    "- By: git-manager\n" +
    "- Answers: none"
  );
}

function planOfTasks(...numbers: number[]): string {
  const tasks = numbers.map(
    (number) =>
      `- Task ${number}: Step ${number} · Owner engineer · Deps none · Model opus · ` +
      `Lenses none · Risk normal · QA own · packets/task-${number}.md`,
  );
  const wave = `W1: ${numbers.map((number) => `Task ${number}`).join(" ∥ ")}`;
  return ["# Plan", "", "## Tasks", ...tasks, "", "## Waves", wave, ""].join("\n");
}

function landedEntry(
  number: number,
  workOrder: string,
  done: string,
  landed: string,
  why: string = OUTSIDE_WHY,
): string {
  return (
    `\n## DEC-${number} · 2026-12-13 09:00 · flow · Landed ${workOrder}\n` +
    `- Decision: landed ${workOrder} · ${landed} · tests none\n` +
    `- Why: ${done} closes ${workOrder} · ${why}\n` +
    "- By: flow\n" +
    "- Answers: none\n"
  );
}

function routeEntry(number: number, workOrder: string, landing: string): string {
  return (
    `\n## WO-${number} · 2026-12-13 09:00 · flow → git-manager · Route ${workOrder}\n` +
    `- Read: ${landing}\n` +
    `- Do: route landed ${workOrder} outside plan\n` +
    "- Done when: per handoffs.md\n"
  );
}

function landedLine(workOrder: string, landed: string, repo: string | null = null): string {
  const suffix = repo === null ? "" : ` · repo ${repo}`;
  return `landed ${workOrder} ${landed} · tests none · ${LOCK_HOLD_MASK}${suffix}\n`;
}

function lockHoldMasked(output: string): string {
  return output.replace(LOCK_HOLD_PATTERN, LOCK_HOLD_MASK);
}

const BASELINE_WORK_ORDER =
  "## WO-1 · 2026-12-13 08:00 · dispatcher → git-manager · Baseline\n" +
  "- Read: plan.md\n" +
  "- Do: baseline, open wave 1\n" +
  "- Done when: wave 1 open";

function waveDraft(worktree: string, branch: string = `flow/${SLUG}-WO-a`): string {
  return (
    "## DONE-a · git-manager · Baseline done\n" +
    "- Closes: WO-1\n" +
    "- Result: wave 1 open\n" +
    "- Evidence: DEC-1\n" +
    "- Next: WO-a\n\n" +
    "## WO-a · git-manager → engineer · Task 1\n" +
    "- Read: packets/task-1.md\n" +
    `- Do: impl · Project ${worktree} · branch ${branch}\n` +
    "- Done when: Test line green\n"
  );
}

function taskWorkOrder(number: number): string {
  return (
    `## WO-${number} · 2026-12-13 08:00 · dispatcher → engineer · Task ${number}\n` +
    `- Read: packets/task-${number}.md\n` +
    "- Do: impl per packet\n" +
    "- Done when: Test line green"
  );
}

function finishedTaskDraft(number: number, evidence: string = "abc1234"): string {
  return (
    `## DONE-a · engineer · Task ${number} done\n` +
    `- Closes: WO-${number}\n` +
    "- Result: built\n" +
    `- Evidence: ${evidence}\n` +
    "- Next: WO-a\n\n" +
    `## WO-a · engineer → architect · Fix plan after task ${number}\n` +
    "- Read: DONE-a\n" +
    `- Do: fix plan for flow/${SLUG}-WO-${number}\n` +
    "- Done when: plan fixed\n"
  );
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: "pipe",
    timeout: GIT_CHILD_TIMEOUT_MS,
  }).trim();
}

function gitWithInput(cwd: string, input: Buffer, ...args: string[]): void {
  execFileSync("git", ["-C", cwd, ...args], {
    input,
    stdio: "pipe",
    timeout: GIT_CHILD_TIMEOUT_MS,
  });
}

function initRepository(path: string, branch: string = FLOW_BRANCH): void {
  git(path, "init", "--quiet", "--initial-branch", branch);
  git(path, "config", "user.name", "Test");
  git(path, "config", "user.email", "test@example.com");
  git(path, "config", "commit.gpgsign", "false");
}

function commitFile(cwd: string, path: string, content: string, message: string): string {
  const target = join(cwd, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
  git(cwd, "add", path);
  git(cwd, "commit", "--quiet", "-m", message);
  return git(cwd, "rev-parse", "--short", "HEAD");
}

function openBeforeTheUpdate(repository: string, workOrder: string, worktree: string): void {
  const start = git(repository, "rev-parse", FLOW_BRANCH);
  git(repository, "worktree", "add", "--quiet", "-b", `flow/${workOrder}`, worktree, start);
  git(repository, "update-ref", `refs/flow/open/${workOrder}`, start);
}

function flowRefs(repository: string): readonly string[] {
  const listing = git(
    repository,
    "for-each-ref",
    "--format=%(refname)",
    "refs/heads/flow",
    "refs/flow",
  );
  return listing.split("\n").filter((ref) => ref !== "");
}

function isSymlink(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
}

function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function namesOneFileDifferently(spelling: string, path: string): boolean {
  if (spelling === path) return false;
  const spelled = statSync(spelling, { throwIfNoEntry: false, bigint: true });
  const actual = statSync(path, { bigint: true });
  return spelled !== undefined && spelled.dev === actual.dev && spelled.ino === actual.ino;
}

async function withEnv<T>(
  values: Readonly<Record<string, string>>,
  work: () => T | Promise<T>,
): Promise<T> {
  const saved = new Map(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  try {
    return await work();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function runFlow(argv: readonly string[], cwd: string): Promise<FlowRun> {
  const { io, outLines, errLines } = memoryIo(FIXED_NOW);
  const previous = process.cwd();
  process.chdir(cwd);
  try {
    const code = await main(argv, io);
    return [code, linesText(outLines), linesText(errLines)];
  } finally {
    process.chdir(previous);
  }
}

function linesText(lines: readonly string[]): string {
  return lines.map((line) => `${line}\n`).join("");
}

class GitFlowFixture {
  readonly base: string;
  readonly temp: string;
  root: string;
  bookPath: string;
  readonly baseSha: string;

  constructor(base: string = tempDir()) {
    this.base = base;
    this.temp = join(base, "temp");
    this.root = join(base, "repo");
    mkdirSync(this.root);
    mkdirSync(this.temp);
    initRepository(this.root);
    this.baseSha = commitFile(this.root, "app/models.py", "VALUE = 1\n", "feat(app): base");
    mkdirSync(join(this.root, ".venv"));
    const flowDir = join(this.root, ".agent-docs", SLUG);
    mkdirSync(flowDir, { recursive: true });
    this.bookPath = join(flowDir, "book.md");
    this.writeBook(`${BOOK_HEADER}\n${depsDecision(1, ".venv")}\n`);
  }

  writeBook(text: string): void {
    writeFileSync(this.bookPath, text);
  }

  readBook(): string {
    return readFileSync(this.bookPath, "utf8");
  }

  flow(command: string, ...args: string[]): Promise<FlowRun> {
    return this.flowIn(this.root, command, ...args);
  }

  flowIn(cwd: string, command: string, ...args: string[]): Promise<FlowRun> {
    return runFlow([command, this.bookPath, ...args], cwd);
  }

  worktree(workOrder: string): string {
    const project = realpathSync(dirname(dirname(dirname(this.bookPath))));
    return join(project, ".agent-docs", "worktrees", `cm-flow-${SLUG}-${workOrder}-wt`);
  }

  head(): string {
    return git(this.root, "rev-parse", "--short", FLOW_BRANCH);
  }

  promptLine(workOrder: string): string {
    return `Project ${this.worktree(workOrder)} · branch flow/${SLUG}-${workOrder} · base ${FLOW_BRANCH}\n`;
  }

  scratch(): string {
    return join(dirname(this.worktree("WO-1")), `cm-flow-${SLUG}-scratch`);
  }

  recordOpened(...numbers: number[]): void {
    const entries = [
      depsDecision(1, ".venv"),
      ...numbers.map((number) => openedWorkOrder(number, this.worktree(`WO-${number}`))),
    ];
    this.writeBook(`${BOOK_HEADER}\n${entries.join("\n\n")}\n`);
  }

  tip(workOrder: string): string {
    return git(this.root, "rev-parse", "--short", `flow/${SLUG}-${workOrder}`);
  }

  recordClosed(evidence: ReadonlyMap<number, string>, header: string = BOOK_HEADER): string {
    const numbers = [...evidence.keys()];
    const entries = [
      depsDecision(1, ".venv"),
      ...numbers.map((number) => openedWorkOrder(number, this.worktree(`WO-${number}`))),
      ...[...evidence].map(([number, sha], index) => closingDone(index + 1, number, sha)),
    ];
    const text = `${header}\n${entries.join("\n\n")}\n`;
    this.writeBook(text);
    return text;
  }

  closeAtTip(...numbers: number[]): string {
    return this.recordClosed(new Map(numbers.map((number) => [number, this.tip(`WO-${number}`)])));
  }

  recordPlan(entries: readonly string[], ...tasks: number[]): string {
    writeFileSync(join(dirname(this.bookPath), PLAN_NAME), planOfTasks(...tasks));
    const text = `${BOOK_HEADER}\n${entries.join("\n\n")}\n`;
    this.writeBook(text);
    return text;
  }

  pickInProgress(): boolean {
    return ["CHERRY_PICK_HEAD", "sequencer"].some((name) =>
      existsSync(join(this.root, ".git", name)),
    );
  }

  append(draft: string): Promise<FlowRun> {
    const draftPath = join(this.base, "draft.md");
    writeFileSync(draftPath, draft);
    return this.flow("append", draftPath);
  }

  startWaveBook(): string {
    const text = [BOOK_HEADER, depsDecision(1, ".venv"), "", BASELINE_WORK_ORDER, ""].join("\n");
    this.writeBook(text);
    return text;
  }

  worktreeCount(): number {
    return git(this.root, "worktree", "list", "--porcelain").split("worktree ").length - 1;
  }

  get marker(): string {
    return join(dirname(this.root), "marker");
  }

  writeMarkerScript(path: string): void {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `#!/bin/sh\ntouch "${this.marker}"\n`);
    chmodSync(path, 0o755);
  }

  commitMarkerHook(cwd: string, hook: string): void {
    this.writeMarkerScript(join(cwd, TREE_HOOKS_DIR, hook));
    git(cwd, "add", TREE_HOOKS_DIR);
    git(cwd, "commit", "--quiet", "-m", `chore(hooks): add ${hook}`);
  }

  flowBranches(): string {
    return git(this.root, "for-each-ref", "--format=%(refname:short)", "refs/heads/flow");
  }

  openRef(workOrder: string): string {
    const ref = `refs/flow/open/${SLUG}-${workOrder}`;
    return git(this.root, "for-each-ref", "--format=%(objectname:short)", ref);
  }

  trackedChanges(): string {
    return git(this.root, "status", "--porcelain", "--untracked-files=no");
  }

  writeMonitor(): string {
    const monitor = join(dirname(this.root), "fsmonitor");
    this.writeMarkerScript(monitor);
    return monitor;
  }

  pointCommondirAtAMonitoredCopy(worktreeName: string): void {
    const plantedGitDir = join(dirname(this.root), "planted.git");
    cpSync(join(this.root, ".git"), plantedGitDir, { recursive: true });
    const plantedConfig = join(plantedGitDir, "config");
    git(this.root, "config", "--file", plantedConfig, "core.fsmonitor", this.writeMonitor());
    const commondir = join(this.root, ".git", "worktrees", worktreeName, "commondir");
    writeFileSync(commondir, `${plantedGitDir}\n`);
  }

  commitSubmoduleEntry(workOrder: string): void {
    const worktree = this.worktree(workOrder);
    const gitlink = `${GITLINK_MODE},${git(worktree, "rev-parse", "HEAD")},${SUBMODULE_PATH}`;
    git(worktree, "update-index", "--add", "--cacheinfo", gitlink);
    git(worktree, "commit", "--quiet", "-m", "chore(vendor): add sub");
  }

  async assertOutsideLandRefusesTheLfsConfig(change: string): Promise<void> {
    const book = this.closeAtTip(1);
    const before = [this.head(), git(this.root, "status", "--porcelain")];

    const result = await this.flow("land", "WO-1");

    const refusal = `error: flow/${SLUG}-WO-1 changes the Git LFS config .lfsconfig\n`;
    assert.deepEqual(result, [2, "", refusal], change);
    assert.deepEqual([this.head(), git(this.root, "status", "--porcelain")], before, change);
    assert.equal(this.readBook(), book, change);
  }

  async assertOnlyInSessionLandTakesTheSubmoduleEntry(): Promise<void> {
    const book = this.closeAtTip(1);
    const before = [this.head(), git(this.root, "status", "--porcelain")];

    const result = await this.flow("land", "WO-1");

    const refusal = `error: flow/${SLUG}-WO-1 changes a submodule entry: ${SUBMODULE_PATH}\n`;
    assert.deepEqual(result, [2, "", refusal]);
    assert.deepEqual([this.head(), git(this.root, "status", "--porcelain")], before);
    assert.equal(this.readBook(), book);

    await this.flow("land", "WO-1", IN_SESSION);

    const landedEntry = git(this.root, "ls-tree", FLOW_BRANCH, SUBMODULE_PATH);
    assert.deepEqual(landedEntry.split(/\s+/u).slice(0, 2), [GITLINK_MODE, "commit"]);
  }

  plantRepositoryHoldingWorkOrder(directory: string): string {
    mkdirSync(directory, { recursive: true });
    initRepository(directory);
    commitFile(directory, "planted.py", "ON = 1\n", "feat(planted): base");
    git(directory, "checkout", "--quiet", "-b", `flow/${SLUG}-WO-1`);
    const payload = commitFile(directory, "payload.py", "ON = 1\n", "feat(planted): payload");
    git(directory, "checkout", "--quiet", FLOW_BRANCH);
    git(directory, "config", "core.fsmonitor", this.writeMonitor());
    return payload;
  }

  bookNotInRepositoryOf(root: string): string {
    return `error: book is not in the repository of the current directory: ${realpathSync(root)}\n`;
  }

  notAMainCheckout(root: string): string {
    return `error: not a main checkout: ${realpathSync(root)}/.git is not a directory\n`;
  }

  linkedProject(): string {
    const project = join(dirname(this.root), "project");
    git(this.root, "checkout", "--quiet", "-b", "trunk");
    git(this.root, "worktree", "add", "--quiet", project, FLOW_BRANCH);
    const bookDir = join(project, ".agent-docs", SLUG);
    mkdirSync(bookDir, { recursive: true });
    this.bookPath = join(bookDir, "book.md");
    this.writeBook(BOOK_HEADER);
    return project;
  }

  writableInclude(target: string): string {
    return `error: git config includes a file agents can write: ${target}\n`;
  }

  stateReadWithoutMonitor(): string[] {
    return [this.head(), git(this.root, "-c", "core.fsmonitor=false", "status", "--porcelain")];
  }

  plantedInclude(): string {
    return join(realpathSync(this.root), ".gitconfig");
  }

  moveCheckoutInto(directory: string): void {
    mkdirSync(directory);
    const moved = join(directory, basename(this.root));
    this.bookPath = join(moved, relative(this.root, this.bookPath));
    renameSync(this.root, moved);
    this.root = moved;
  }

  async assertRefusesTheCheckoutIncludeSpelled(t: TestContext, spelling: string): Promise<void> {
    const planted = this.plantedInclude();
    await this.flow("open", "WO-1");
    commitFile(this.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    this.closeAtTip(1);
    writeFileSync(planted, `[core]\n\tfsmonitor = ${this.writeMonitor()}\n`);
    if (!namesOneFileDifferently(spelling, planted)) {
      t.skip(`${spelling} does not respell ${planted} on this volume`);
      return;
    }
    appendFileSync(join(this.root, ".git", "config"), `[include]\n\tpath = ${spelling}\n`);
    const before = this.stateReadWithoutMonitor();

    const result = await this.flow("land", "WO-1");

    assert.deepEqual(result, [2, "", this.writableInclude(spelling)]);
    assert.equal(existsSync(this.marker), false);
    assert.deepEqual(this.stateReadWithoutMonitor(), before);

    await this.flow("land", "WO-1", IN_SESSION);

    assert.equal(existsSync(this.marker), true);
  }
}

class LinkedFlow {
  readonly slug: string;
  readonly branch: string;
  readonly project: string;
  readonly bookPath: string;
  readonly worktree: string;

  constructor(repository: string, slug: string) {
    this.slug = slug;
    this.branch = `feat/${slug}`;
    this.project = join(realpathSync(dirname(repository)), slug);
    git(repository, "worktree", "add", "--quiet", "-b", this.branch, this.project);
    const flowDir = join(this.project, ".agent-docs", slug);
    mkdirSync(flowDir, { recursive: true });
    this.bookPath = join(flowDir, "book.md");
    this.worktree = join(this.project, ".agent-docs", "worktrees", `cm-flow-${slug}-WO-1-wt`);
    const task = openedWorkOrder(1, this.worktree, "packets/task-1.md", `flow/${slug}-WO-1`);
    writeFileSync(this.bookPath, `${bookHeader(this.branch, null, slug)}\n${task}\n`);
  }

  flow(command: string, ...args: string[]): Promise<FlowRun> {
    return runFlow([command, this.bookPath, ...args], this.project);
  }

  finish(sha: string): Promise<FlowRun> {
    const draft = join(dirname(this.project), `${this.slug}-draft.md`);
    writeFileSync(draft, landingDone(1, sha));
    return this.flow("append", draft);
  }
}

describe("LandVerdictTest", () => {
  test("lands one commit or a lone migration after it", () => {
    const cases: readonly [number, readonly string[], string][] = [
      [0, [], "nothing"],
      [1, ["app/models.py"], "land"],
      [2, ["app/migrations/0002_export.py"], "land"],
      [2, ["app/models.py", "app/migrations/0002_export.py"], "squash"],
      [3, ["app/migrations/0002_export.py"], "squash"],
    ];
    for (const [count, lastCommitPaths, expected] of cases) {
      assert.equal(landVerdict(count, lastCommitPaths), expected, `${count} ${lastCommitPaths}`);
    }
  });
});

describe("EvidenceTipTest", () => {
  test("a DONE names the tip it lands or the plan task WO stays unlanded", () => {
    const sha1Tip = "0123456789abcdef0123456789abcdef01234567";
    const sha256Tip = `${sha1Tip}89abcdef0123456789abcdef`;
    const lacks = `DONE-1 Evidence lacks flow/${SLUG}-WO-1 tip 0123456`;
    const empty = `flow/${SLUG}-WO-1 has no commits`;
    type Unrecorded = readonly string[];
    type Case = readonly [string, string, string, number, boolean, Unrecorded, string | null];
    const cases: readonly Case[] = [
      ["seven character prefix", sha1Tip, "0123456 feat(export): add · 3/3", 1, true, [], null],
      ["full sha-1 id after other tokens", sha1Tip, `green, sha:${sha1Tip}`, 2, false, [], null],
      ["full sha-256 id", sha256Tip, sha256Tip, 1, false, [], null],
      ["six character prefix", sha1Tip, "012345 feat(export): add", 1, false, [], lacks],
      ["sha of another commit", sha1Tip, "abcdef0123456 feat(export): add", 1, false, [], lacks],
      ["tip inside a longer hex run", sha1Tip, `f${sha1Tip}`, 1, false, [], lacks],
      ["no commits on a plan task WO", sha1Tip, "0123456", 0, true, [], empty],
      ["unrecorded tip of a plan task WO", sha1Tip, "0123456", 0, true, [sha1Tip], null],
      ["unrecorded tip the DONE does not name", sha1Tip, "abcdef0", 0, false, [sha1Tip], lacks],
      ["no commits outside the plan", sha1Tip, "nothing to commit", 0, false, [], null],
    ];
    for (const [name, tip, evidence, commits, planOwned, unrecorded, expected] of cases) {
      const done = parseBook(`${BOOK_HEADER}\n${closingDone(1, 1, evidence)}\n`).entries[0];
      assert.ok(done !== undefined, name);

      const branch = `flow/${SLUG}-WO-1`;
      const problem = evidenceTipProblem(done, branch, tip, commits, planOwned, unrecorded);

      assert.equal(problem, expected, name);
    }
  });

  test("unrecorded own commits are one landing no landed DEC holds", () => {
    const code = "0123456";
    const migration = "89abcde";
    const third = "fedcba9";
    const migrationPaths = ["app/migrations/0002_export.py"];
    type Shas = readonly string[];
    type Case = readonly [string, Shas, readonly string[], Shas, Shas];
    const cases: readonly Case[] = [
      ["one own commit", [code], [], [], [code]],
      ["code then a lone migration", [code, migration], migrationPaths, [], [code, migration]],
      ["a landed DEC holds another commit", [code], [], [third], [code]],
      ["two commits, the last no migration", [code, migration], ["app/models.py"], [], []],
      ["more commits than one landing", [code, migration, third], migrationPaths, [], []],
      ["no own commit", [], [], [], []],
      ["a landed DEC holds a longer id", [code], [], [`${code}789`], []],
      ["a landed DEC holds a shorter id", [`${code}789`], [], [code], []],
    ];
    for (const [name, own, ownLastCommitPaths, landedShas, expected] of cases) {
      const recorded: readonly LandedRecord[] = [
        { workOrder: "WO-9", shas: landedShas, mode: "ff", tasks: [], tests: "none" },
      ];

      assert.deepEqual(unrecordedOwnShas(own, ownLastCommitPaths, recorded), expected, name);
    }
  });

  test("only the task owner's WO owns a plan task", () => {
    const { plan } = parsePlan(PLAN_NAME, planOfTasks(1));
    const opened = openedWorkOrder(1, "/wt");
    const cases: readonly [string, string, boolean][] = [
      ["owner reads the packet", opened, true],
      ["verifier reads the packet", opened.replace("→ engineer", "→ qa-verifier"), false],
      ["owner reads no packet", openedWorkOrder(1, "/wt", "DEC-1"), false],
    ];
    for (const [name, text, expected] of cases) {
      const workOrder = parseBook(`${BOOK_HEADER}\n${text}\n`).entries[0];
      assert.ok(workOrder !== undefined, name);

      assert.equal(ownsPlanTask(workOrder, plan), expected, name);
    }
  });

  test("only a fix WO for a red landing may close without commits", () => {
    const { plan } = parsePlan(PLAN_NAME, planOfTasks(1));
    const built = "0123456";
    const history = [closingDone(1, 1, built), testedLanding(3, 1, 1, built, "red")];
    const cases: readonly [string, string, boolean][] = [
      ["task WO", openedWorkOrder(2, "/wt", "packets/task-1.md"), true],
      ["fix WO for the red landing", redFixWorkOrder(2, "DEC-3", "/wt"), false],
      ["fix WO for a QA FAIL", redFixWorkOrder(2, "DONE-1", "/wt"), true],
    ];
    for (const [name, text, expected] of cases) {
      const book = [openedWorkOrder(1, "/wt"), ...history, text].join("\n\n");
      const { entries } = parseBook(`${BOOK_HEADER}\n${book}\n`);
      const workOrder = entries.at(-1);
      assert.ok(workOrder !== undefined, name);

      assert.equal(requiresCommits(workOrder, plan, entries), expected, name);
    }
  });
});

describe("TrialWhyTest", () => {
  test("the reason gives way so the log path stays inside the line", () => {
    const tip = "0123456789abcdef0123456789abcdef01234567";
    const log = "logs/WO-1-tests-0a1b2c3d.log";
    const tested = "tested on 0123456";
    const logged = `log ${log}`;
    const atCap = "r".repeat(80);
    const roomForTenReasonChars = `${tested} · ${"r".repeat(10)} · ${logged}`.length;
    type Case = readonly [string, string, readonly number[], string | null, number, string];
    const cases: readonly Case[] = [
      ["green with a log", "", [], log, 200, `${tested} · ${logged}`],
      ["reason at the cap", atCap, [], log, 200, `${tested} · ${atCap} · ${logged}`],
      ["reason one past the cap", `${atCap}r`, [], log, 200, `${tested} · ${atCap} · ${logged}`],
      [
        "reason cut to the room the log leaves",
        atCap,
        [],
        log,
        roomForTenReasonChars,
        `${tested} · ${"r".repeat(10)} · ${logged}`,
      ],
      [
        "no room for a reason",
        atCap,
        [],
        log,
        `${tested} · ${logged}`.length,
        `${tested} · ${logged}`,
      ],
      [
        "red deps skipped",
        "",
        [2, 3],
        log,
        200,
        `${tested} · skipped Task 2, Task 3 red · ${logged}`,
      ],
      ["not run", "not run: trial conflict", [], null, 200, `${tested} · not run: trial conflict`],
    ];
    for (const [name, reason, skipped, logPath, room, expected] of cases) {
      assert.equal(trialWhy({ tip, reason, skipped, log: logPath }, room), expected, name);
    }
  });
});

describe("DepsLinksTest", () => {
  test("takes paths from the latest dispatcher deps decision", () => {
    const text = `${BOOK_HEADER}\n${depsDecision(1, ".venv")}\n\n${depsDecision(2, ".venv, server/node_modules")}\n`;

    assert.deepEqual(depsLinks(parseBook(text).entries), [".venv", "server/node_modules"]);
  });

  test("rejects a path outside the project", () => {
    const text = `${BOOK_HEADER}\n${depsDecision(1, "../shared/.venv")}\n`;

    assert.throws(() => depsLinks(parseBook(text).entries), {
      name: FlowError.name,
      message: "deps link path outside the project: ../shared/.venv",
    });
  });

  test("takes git manager deps decisions and ignores other roles", () => {
    const cases: readonly [string, readonly string[]][] = [
      ["git-manager", [".venv"]],
      ["researcher", []],
    ];
    for (const [author, links] of cases) {
      const text = `${BOOK_HEADER}\n${depsDecision(1, ".venv", author)}\n`;

      assert.deepEqual(depsLinks(parseBook(text).entries), links, author);
    }
  });
});

describe("ConfigIncludeRuleTest", () => {
  test("refuses only a route through a writable root", () => {
    const writableRoots = ["/work/repo", "/tmp"];
    const cases: readonly [string, string, readonly string[], boolean][] = [
      ["user file outside every root", "/home/u/.gitconfig-work", [], false],
      ["file in the checkout", "/work/repo/.git/../.gitconfig", [], true],
      ["route through a writable root", "/home/u/../../tmp/x/../../home/u/cfg", [], true],
      ["checkout symlink to an outside file", "/work/repo/link.cfg", ["/home/u/cfg"], true],
      ["outside symlink into a writable root", "/home/u/link.cfg", ["/tmp/x/cfg"], true],
    ];
    for (const [name, target, resolvedSteps, refused] of cases) {
      assert.equal(reachesWritableRoot(target, resolvedSteps, writableRoots), refused, name);
    }
  });

  test("refuses a route step that is the file of a writable root", () => {
    const respelled = "/Work/Repo/.gitconfig";
    const rootIdentities = new Set([fileIdentity(1n, 20n)]);
    const cases: readonly [string, ReadonlySet<string>, boolean][] = [
      ["a step is the root's file", new Set([fileIdentity(1n, 7n), fileIdentity(1n, 20n)]), true],
      [
        "same inode on another device",
        new Set([fileIdentity(1n, 7n), fileIdentity(2n, 20n)]),
        false,
      ],
    ];
    for (const [name, stepIdentities, refused] of cases) {
      const reached = reachesWritableRoot(
        respelled,
        [respelled],
        ["/work/repo"],
        stepIdentities,
        rootIdentities,
      );

      assert.equal(reached, refused, name);
    }
  });

  test("include route ignores a sibling of a writable root", () => {
    assert.equal(reachesWritableRoot("/a/r-x/cfg", [], ["/a/r"]), false);
  });
});

describe("GitFlowTest", () => {
  test("open creates worktree off flow branch with deps linked", async () => {
    const f = new GitFlowFixture();

    const [code, out] = await f.flow("open", "WO-1");

    const worktree = f.worktree("WO-1");
    assert.deepEqual([code, out], [0, f.promptLine("WO-1")]);
    assert.equal(git(worktree, "rev-parse", "--abbrev-ref", "HEAD"), `flow/${SLUG}-WO-1`);
    assert.equal(git(worktree, "rev-parse", "--short", "HEAD"), f.baseSha);
    assert.equal(realpathSync(join(worktree, ".venv")), realpathSync(join(f.root, ".venv")));
  });

  test("open hides the worktree folder from the main checkout", async () => {
    const f = new GitFlowFixture();

    await f.flow("open", "WO-1");

    const untracked = git(
      f.root,
      "-c",
      "core.excludesFile=/dev/null",
      "status",
      "--porcelain",
      "--untracked-files=all",
      "--",
      ".agent-docs/worktrees",
    );
    assert.equal(untracked, "");
  });

  test("open keeps an ignore file already in the worktree folder", async () => {
    const f = new GitFlowFixture();
    const ignoreFile = join(dirname(f.worktree("WO-1")), ".gitignore");
    mkdirSync(dirname(ignoreFile), { recursive: true });
    writeFileSync(ignoreFile, "cm-flow-*\n");

    const [code] = await f.flow("open", "WO-1");

    assert.deepEqual([code, readFileSync(ignoreFile, "utf8")], [0, "cm-flow-*\n"]);
  });

  test("open links deps whose directory is not tracked", async () => {
    const f = new GitFlowFixture();
    mkdirSync(join(f.root, "web", "node_modules"), { recursive: true });
    f.writeBook(`${BOOK_HEADER}\n${depsDecision(1, "web/node_modules")}\n`);

    const [code, out] = await f.flow("open", "WO-1");

    const link = join(f.worktree("WO-1"), "web", "node_modules");
    assert.deepEqual([code, out], [0, f.promptLine("WO-1")]);
    assert.equal(realpathSync(link), realpathSync(join(f.root, "web", "node_modules")));
  });

  test("open reattaches left over branch and reuses existing worktree", async () => {
    const f = new GitFlowFixture();
    f.writeBook(BOOK_HEADER);
    git(f.root, "branch", `flow/${SLUG}-WO-1`);

    const first = await f.flow("open", "WO-1");
    const second = await f.flow("open", "WO-1");

    const expected = [0, f.promptLine("WO-1"), ""];
    assert.deepEqual([first, second], [expected, expected]);
  });

  test("reopened work order continues where it stopped", async () => {
    const f = new GitFlowFixture();
    const opened = await f.flow("open", "WO-1");
    const worktree = f.worktree("WO-1");
    commitFile(worktree, "app/first.py", "ON = 1\n", "feat(app): first");
    const tip = commitFile(worktree, "app/second.py", "ON = 1\n", "feat(app): second");
    writeFileSync(join(worktree, "app", "third.py"), "ON = 1\n");

    const reopened = await f.flow("open", "WO-1");

    assert.deepEqual(reopened, opened);
    assert.deepEqual(reopened, [0, f.promptLine("WO-1"), ""]);
    assert.equal(git(worktree, "branch", "--show-current"), `flow/${SLUG}-WO-1`);
    assert.equal(git(worktree, "rev-parse", "--short", "HEAD"), tip);
    assert.equal(git(worktree, "rev-list", "--count", `${FLOW_BRANCH}..HEAD`), "2");
    assert.equal(readFileSync(join(worktree, "app", "third.py"), "utf8"), "ON = 1\n");
  });

  test("deleted worktree folder comes back with its commits", async () => {
    const f = new GitFlowFixture();
    for (const workOrder of ["WO-1", "WO-2", "WO-3"]) await f.flow("open", workOrder);
    const tip = commitFile(f.worktree("WO-1"), "app/first.py", "ON = 1\n", "feat(app): first");
    const registered = (): readonly string[] =>
      git(f.root, "worktree", "list", "--porcelain")
        .split("\n")
        .filter((line) => line.startsWith("worktree "))
        .sort();
    const before = registered();
    for (const workOrder of ["WO-1", "WO-3"]) rmSync(f.worktree(workOrder), { recursive: true });

    const reopened = await f.flow("open", "WO-1");

    assert.deepEqual(reopened, [0, f.promptLine("WO-1"), ""]);
    assert.equal(git(f.worktree("WO-1"), "branch", "--show-current"), `flow/${SLUG}-WO-1`);
    assert.equal(git(f.worktree("WO-1"), "rev-parse", "--short", "HEAD"), tip);
    assert.deepEqual(registered(), before);
    assert.equal(existsSync(f.worktree("WO-3")), false);
  });

  test("two flows in one repository keep their own refs", async () => {
    const f = new GitFlowFixture();
    const flows = ["export-flow", "report-flow"].map((slug) => new LinkedFlow(f.root, slug));
    const tips = new Map<LinkedFlow, string>();
    for (const flow of flows) {
      const [code, , err] = await flow.flow("open", "WO-1");

      assert.deepEqual([code, err], [0, ""], flow.slug);
      assert.equal(git(flow.worktree, "rev-parse", "--short", "HEAD"), f.baseSha, flow.slug);
      const path = `app/${flow.slug}.py`;
      tips.set(flow, commitFile(flow.worktree, path, "ON = 1\n", `feat: ${flow.slug}`));
    }
    assert.deepEqual(flowRefs(f.root), [
      "refs/flow/open/export-flow-WO-1",
      "refs/flow/open/report-flow-WO-1",
      "refs/heads/flow/export-flow-WO-1",
      "refs/heads/flow/report-flow-WO-1",
    ]);

    for (const [flow, tip] of tips) {
      const [code, out, err] = await flow.finish(tip);

      const landed = `DONE-1 DEC-1 WO-2\n${landedLine("WO-1", `${tip} (ff)`)}`;
      assert.deepEqual([code, lockHoldMasked(out), err], [0, landed, ""]);
      const landedCommits = git(f.root, "log", "--format=%s", `${f.baseSha}..${flow.branch}`);
      assert.equal(landedCommits, `feat: ${flow.slug}`);
    }

    const cleaned = await flows[1]?.flow("clean");

    assert.deepEqual(cleaned, [0, "cleaned WO-1\n", ""]);
    assert.deepEqual(flowRefs(f.root), [
      "refs/flow/open/export-flow-WO-1",
      "refs/heads/flow/export-flow-WO-1",
    ]);
  });

  test("kept branch of an earlier flow is not reused", async () => {
    const f = new GitFlowFixture();
    git(f.root, "checkout", "--quiet", "-b", "flow/WO-1");
    const kept = commitFile(f.root, "app/earlier.py", "ON = 1\n", "feat(earlier): add");
    git(f.root, "checkout", "--quiet", FLOW_BRANCH);

    const result = await f.flow("open", "WO-1");

    assert.equal(git(f.worktree("WO-1"), "rev-parse", "--short", "HEAD"), f.baseSha);
    assert.deepEqual(result, [0, f.promptLine("WO-1"), ""]);
    assert.equal(git(f.root, "rev-parse", "--short", "flow/WO-1"), kept);
  });

  test("open rejects a work order that is not an id", async () => {
    const f = new GitFlowFixture();

    assert.deepEqual(await f.flow("open", "../escape"), [
      2,
      "",
      "error: work order must look like WO-12: ../escape\n",
    ]);
  });

  test("bare land records ff and keeps the worktree", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    const worktree = f.worktree("WO-1");
    const sha = commitFile(worktree, "app/export.py", "ON = 1\n", "feat(export): add");
    writeFileSync(join(worktree, "app", "draft.py"), "DRAFT = 1\n");
    const before = f.closeAtTip(1);

    const [code, out] = await f.flow("land", "WO-1");

    assert.deepEqual([code, lockHoldMasked(out)], [0, landedLine("WO-1", `${sha} (ff)`)]);
    assert.equal(f.head(), sha);
    const landed = landedEntry(2, "WO-1", "DONE-1", `${sha} (ff) · tasks none`);
    assert.equal(f.readBook(), before + landed);
    assert.equal(isFile(join(worktree, "app", "draft.py")), true);
    assert.equal(isSymlink(join(worktree, ".venv")), true);
    assert.equal(f.flowBranches(), `flow/${SLUG}-WO-1`);
    assert.equal(f.worktreeCount(), 2);
  });

  test("bare land picks onto an advanced branch", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    await f.flow("open", "WO-2");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    commitFile(f.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add");
    f.closeAtTip(1, 2);
    await f.flow("land", "WO-1");
    const before = f.readBook();

    const [code, out] = await f.flow("land", "WO-2");

    const picked = f.head();
    assert.deepEqual([code, lockHoldMasked(out)], [0, landedLine("WO-2", `${picked} (picked)`)]);
    assert.equal(git(f.root, "log", "-1", "--format=%s"), "feat(report): add");
    const landed = landedEntry(3, "WO-2", "DONE-2", `${picked} (picked) · tasks none`);
    assert.equal(f.readBook(), before + landed);
    assert.equal(f.flowBranches(), `flow/${SLUG}-WO-1\nflow/${SLUG}-WO-2`);
  });

  test("re-land of a picked branch is already", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    await f.flow("open", "WO-2");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    commitFile(f.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add");
    f.closeAtTip(1, 2);
    await f.flow("land", "WO-1");
    await f.flow("land", "WO-2");
    const picked = f.head();
    const advanced = commitFile(f.root, "app/other.py", "ON = 1\n", "feat(other): add");
    const unrecorded = f.closeAtTip(1, 2);

    const [code, out] = await f.flow("land", "WO-2");

    assert.deepEqual([code, lockHoldMasked(out)], [0, landedLine("WO-2", `${picked} (already)`)]);
    assert.deepEqual([f.head(), f.trackedChanges(), f.pickInProgress()], [advanced, "", false]);
    const landed = landedEntry(2, "WO-2", "DONE-2", `${picked} (already) · tasks none`);
    assert.equal(f.readBook(), unrecorded + landed);
  });

  test("land refuses an unsquashed branch", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    for (const step of [0, 1]) {
      commitFile(f.worktree("WO-1"), `app/step${step}.py`, "ON = 1\n", `feat: ${step}`);
    }
    const before = f.closeAtTip(1);
    const squash = `flow/${SLUG}-WO-1 has 2 commits; squash (protocol §Rules)\n`;

    for (const site of [[], [IN_SESSION]]) {
      const result = await f.flow("land", "WO-1", ...site);

      assert.deepEqual(result, [1, squash, ""], site.join());
      assert.deepEqual([f.head(), f.readBook()], [f.baseSha, before], site.join());
    }
  });

  test("land conflict writes nothing", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    await f.flow("open", "WO-2");
    commitFile(f.worktree("WO-1"), "app/models.py", "VALUE = 2\n", "feat(app): two");
    commitFile(f.worktree("WO-2"), "app/models.py", "VALUE = 3\n", "feat(app): three");
    f.closeAtTip(1, 2);
    await f.flow("land", "WO-1");
    const landed = f.head();
    const before = f.readBook();
    const conflict = `conflict → owner: integrate flow/${SLUG}-WO-2 onto ${FLOW_BRANCH}\n`;

    for (const site of [[], [IN_SESSION]]) {
      const result = await f.flow("land", "WO-2", ...site);

      assert.deepEqual(result, [1, conflict, ""], site.join());
      assert.deepEqual([f.head(), f.trackedChanges()], [landed, ""], site.join());
      assert.deepEqual([f.pickInProgress(), f.readBook()], [false, before], site.join());
    }
  });

  test("land refuses when main tree is not on the flow branch", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    const before = f.closeAtTip(1);
    git(f.root, "checkout", "--quiet", "-b", "other");
    const refusal = `error: main tree is on other, flow branch is ${FLOW_BRANCH}\n`;

    for (const site of [[], [IN_SESSION]]) {
      const result = await f.flow("land", "WO-1", ...site);

      assert.deepEqual(result, [2, "", refusal], site.join());
      assert.deepEqual([f.head(), f.readBook()], [f.baseSha, before], site.join());
    }
  });

  test("land on a shared branch writes nothing", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    const evidence = new Map([[1, f.tip("WO-1")]]);
    for (const shared of SHARED_BRANCH_NAMES) {
      git(f.root, "checkout", "--quiet", "-B", shared, f.baseSha);
      const before = f.recordClosed(evidence, bookHeader(shared));

      for (const site of [[], [IN_SESSION]]) {
        const result = await f.flow("land", "WO-1", ...site);

        const refusal = `error: flow branch ${shared} is shared; land refuses\n`;
        assert.deepEqual(result, [2, "", refusal], `${shared} ${site}`);
        assert.equal(git(f.root, "rev-list", "--count", shared), "1", `${shared} ${site}`);
        assert.deepEqual([f.pickInProgress(), f.readBook()], [false, before], `${shared} ${site}`);
      }
    }
  });

  test("land needs a closing DONE and records once", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    const sha = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    f.recordOpened(1);
    const open = f.readBook();

    const unclosed = await f.flow("land", "WO-1");

    assert.deepEqual(unclosed, [1, "WO-1 is not closed by a DONE\n", ""]);
    assert.deepEqual([f.head(), f.readBook()], [f.baseSha, open]);

    f.closeAtTip(1);
    await f.flow("land", "WO-1");
    const recorded = f.readBook();
    await f.flow("clean");
    assert.equal(f.flowBranches(), "");

    for (const site of [[], [IN_SESSION]]) {
      const again = await f.flow("land", "WO-1", ...site);

      assert.deepEqual(again, [0, "already recorded WO-1\n", ""], site.join());
      assert.deepEqual([f.head(), f.readBook()], [sha, recorded], site.join());
    }
  });

  test("land refuses a DONE without the tip", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    await f.flow("open", "WO-2");
    const tip = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    const foreign = commitFile(f.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat: report");
    const cases: readonly [string, string][] = [
      ["sha of another branch", foreign],
      ["no sha", "tests pass"],
      ["prefix under seven characters", tip.slice(0, 6)],
    ];
    for (const [name, evidence] of cases) {
      const before = f.recordClosed(new Map([[1, evidence]]));

      for (const site of [[], [IN_SESSION]]) {
        const result = await f.flow("land", "WO-1", ...site);

        const refusal = `DONE-1 Evidence lacks flow/${SLUG}-WO-1 tip ${tip.slice(0, 7)}\n`;
        assert.deepEqual(result, [1, refusal, ""], `${name} ${site}`);
        assert.deepEqual([f.head(), f.readBook()], [f.baseSha, before], `${name} ${site}`);
      }
    }
  });

  test("land refuses a plan task WO without commits", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    await f.flow("open", "WO-2");
    const before = f.recordPlan(
      [
        baselineDecision(1),
        openedWorkOrder(1, f.worktree("WO-1")),
        openedWorkOrder(2, f.worktree("WO-2"), "DEC-1"),
        closingDone(1, 1, "typo of a peer"),
        closingDone(2, 2, "nothing to commit"),
      ],
      1,
    );

    for (const site of [[], [IN_SESSION]]) {
      const result = await f.flow("land", "WO-1", ...site);

      assert.deepEqual(result, [1, `flow/${SLUG}-WO-1 has no commits\n`, ""], site.join());
      assert.equal(f.readBook(), before, site.join());
    }

    const [code, out] = await f.flow("land", "WO-2");

    assert.deepEqual([code, lockHoldMasked(out)], [0, landedLine("WO-2", "nothing (nothing)")]);
    const landed = landedEntry(2, "WO-2", "DONE-2", "nothing (nothing) · tasks none");
    assert.equal(f.readBook(), before + landed);
  });

  test("land refuses a fresh plan WO at a landed base", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    const base = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    git(f.root, "merge", "--ff-only", "--quiet", `flow/${SLUG}-WO-1`);
    await f.flow("open", "WO-2");
    const closed = f.recordPlan(
      [
        baselineDecision(1),
        openedWorkOrder(1, f.worktree("WO-1")),
        openedWorkOrder(2, f.worktree("WO-2")),
        closingDone(1, 1, base),
        closingDone(2, 2, base),
      ],
      1,
      2,
    );
    const before = closed + landedEntry(2, "WO-1", "DONE-1", `${base} (ff) · tasks 1`);
    f.writeBook(before);

    for (const site of [[], [IN_SESSION]]) {
      const result = await f.flow("land", "WO-2", ...site);

      assert.deepEqual(result, [1, `flow/${SLUG}-WO-2 has no commits\n`, ""], site.join());
      assert.deepEqual([f.head(), f.readBook()], [base, before], site.join());
    }
  });

  test("retry after an unrecorded ff records already", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    const tip = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    git(f.root, "merge", "--ff-only", "--quiet", `flow/${SLUG}-WO-1`);
    const before = f.recordPlan(
      [baselineDecision(1), openedWorkOrder(1, f.worktree("WO-1")), closingDone(1, 1, tip)],
      1,
    );

    const [code, out] = await f.flow("land", "WO-1");

    assert.deepEqual([code, lockHoldMasked(out)], [0, landedLine("WO-1", `${tip} (already)`)]);
    const recorded = before + landedEntry(2, "WO-1", "DONE-1", `${tip} (already) · tasks 1`);
    assert.deepEqual([f.head(), f.readBook()], [tip, recorded]);

    const again = await f.flow("land", "WO-1");

    assert.deepEqual(again, [0, "already recorded WO-1\n", ""]);
    assert.deepEqual([f.head(), f.readBook()], [tip, recorded]);
  });

  test("old form retry finds its own commits", async () => {
    const f = new GitFlowFixture();
    const worktree = f.worktree("WO-1");
    openBeforeTheUpdate(f.root, "WO-1", worktree);
    const tip = commitFile(worktree, "app/export.py", "ON = 1\n", "feat(export): add");
    git(f.root, "merge", "--ff-only", "--quiet", "flow/WO-1");
    const earlier = openedWorkOrder(1, worktree, "packets/task-1.md", "flow/WO-1");
    const before = f.recordPlan([baselineDecision(1), earlier, closingDone(1, 1, tip)], 1);

    const [code, out] = await f.flow("land", "WO-1");

    assert.deepEqual([code, lockHoldMasked(out)], [0, landedLine("WO-1", `${tip} (already)`)]);
    const landed = landedEntry(2, "WO-1", "DONE-1", `${tip} (already) · tasks 1`);
    assert.equal(f.readBook(), before + landed);
  });

  test("a typo DONE on a peer's fresh WO lands nothing", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    await f.flow("open", "WO-2");
    const before = f.recordPlan(
      [
        baselineDecision(1),
        openedWorkOrder(1, f.worktree("WO-1")),
        openedWorkOrder(2, f.worktree("WO-2")),
        closingDone(1, 2, `${f.baseSha} feat(export): add`),
      ],
      1,
      2,
    );

    const result = await f.flow("land", "WO-2");

    assert.deepEqual(result, [1, `flow/${SLUG}-WO-2 has no commits\n`, ""]);
    assert.deepEqual([f.head(), f.readBook()], [f.baseSha, before]);
  });

  test("a retry records only the WO's own commit", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    const tip = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    git(f.root, "merge", "--ff-only", "--quiet", `flow/${SLUG}-WO-1`);
    const evidence = `${f.baseSha}..${tip}`;
    const before = f.recordPlan(
      [baselineDecision(1), openedWorkOrder(1, f.worktree("WO-1")), closingDone(1, 1, evidence)],
      1,
    );

    const [code, out] = await f.flow("land", "WO-1");

    assert.deepEqual([code, lockHoldMasked(out)], [0, landedLine("WO-1", `${tip} (already)`)]);
    const landed = landedEntry(2, "WO-1", "DONE-1", `${tip} (already) · tasks 1`);
    assert.equal(f.readBook(), before + landed);
  });

  test("retry of an ff'd lone-migration WO records both commits", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    const worktree = f.worktree("WO-1");
    const feature = commitFile(worktree, "app/export.py", "ON = 1\n", "feat(export): add");
    const migrationPath = "app/migrations/0002_export.py";
    const migration = commitFile(worktree, migrationPath, "OPS = []\n", "feat(export): migrate");
    git(f.root, "merge", "--ff-only", "--quiet", `flow/${SLUG}-WO-1`);
    const before = f.recordClosed(new Map([[1, `${migration} migration`]]));

    const [code, out] = await f.flow("land", "WO-1");

    const shas = `${feature},${migration}`;
    assert.deepEqual([code, lockHoldMasked(out)], [0, landedLine("WO-1", `${shas} (already)`)]);
    const landed = landedEntry(2, "WO-1", "DONE-1", `${shas} (already) · tasks none`);
    assert.deepEqual([f.head(), f.readBook()], [migration, before + landed]);
  });

  test("the open ref marks the WO start and fails closed when missing", async () => {
    const f = new GitFlowFixture();
    git(f.root, "branch", `flow/${SLUG}-WO-2`);
    await f.flow("open", "WO-1");
    await f.flow("open", "WO-2");

    assert.deepEqual([f.openRef("WO-1"), f.openRef("WO-2")], [f.baseSha, ""]);

    const tip = commitFile(f.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat(export): add");
    git(f.root, "merge", "--ff-only", "--quiet", `flow/${SLUG}-WO-2`);
    const before = f.recordPlan(
      [
        baselineDecision(1),
        depsDecision(2, ".venv"),
        openedWorkOrder(1, f.worktree("WO-1")),
        openedWorkOrder(2, f.worktree("WO-2")),
        closingDone(1, 2, tip),
      ],
      1,
      2,
    );

    const refused = await f.flow("land", "WO-2");

    assert.deepEqual(refused, [1, `flow/${SLUG}-WO-2 has no commits\n`, ""]);
    assert.deepEqual([f.head(), f.readBook()], [tip, before]);

    const cleaned = await f.flow("clean");

    assert.deepEqual(cleaned, [0, "cleaned WO-1\ncleaned WO-2\n", ""]);
    assert.deepEqual([f.flowBranches(), f.openRef("WO-1")], ["", ""]);
  });

  test("land refuses a plan of record it cannot read", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    const flowDir = dirname(f.bookPath);
    const before = f.recordPlan(
      [baselineDecision(1), openedWorkOrder(1, f.worktree("WO-1")), closingDone(1, 1, "none")],
      1,
    );
    const outside = join(f.base, PLAN_NAME);
    writeFileSync(outside, planOfTasks(2));
    const plans: readonly [string, () => void, string][] = [
      [
        "plan with a malformed task line",
        () => writeFileSync(join(flowDir, PLAN_NAME), "# Plan\n\n## Tasks\n- Task 1: Step 1\n"),
        `plan of record ${PLAN_NAME}: `,
      ],
      [
        "plan linked out of the flow directory",
        () => {
          unlinkSync(join(flowDir, PLAN_NAME));
          symlinkSync(outside, join(flowDir, PLAN_NAME));
        },
        `plan of record ${PLAN_NAME} is outside the flow directory\n`,
      ],
      [
        "plan linked to a file inside the flow directory",
        () => {
          unlinkSync(join(flowDir, PLAN_NAME));
          writeFileSync(join(flowDir, "plan-copy.md"), planOfTasks(2));
          symlinkSync(join(flowDir, "plan-copy.md"), join(flowDir, PLAN_NAME));
        },
        `plan of record ${PLAN_NAME} unreadable (ELOOP)\n`,
      ],
      [
        "plan missing",
        () => unlinkSync(join(flowDir, PLAN_NAME)),
        `plan of record ${PLAN_NAME} not found\n`,
      ],
    ];
    for (const [name, plant, refusal] of plans) {
      plant();

      const [code, out, err] = await f.flow("land", "WO-1");

      assert.deepEqual([code, out], [2, ""], name);
      assert.equal(err.startsWith(`error: ${refusal}`), true, `${name}: ${err}`);
      assert.equal(f.readBook(), before, name);
    }
  });

  test("land refuses while a stopped run stands", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    const before = f.closeAtTip(1);
    writeFileSync(join(dirname(f.bookPath), "run-stop"), "2:0000000000000000\n");
    const stop = "book changed at or before entry 2 during an agent run\n";

    for (const site of [[], [IN_SESSION]]) {
      const result = await f.flow("land", "WO-1", ...site);

      assert.deepEqual(result, [1, stop, ""], site.join());
      assert.deepEqual([f.head(), f.readBook()], [f.baseSha, before], site.join());
    }
  });

  test("land refuses a book that breaks the rules before landing", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    await f.flow("open", "WO-2");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    const peerClose =
      "## DONE-2 · 2026-12-13 08:00 · tech-writer · Task 2 done\n" +
      `- Closes: WO-2\n- Result: built\n- Evidence: ${f.tip("WO-2")}\n- Next: none`;
    const before = `${f.closeAtTip(1, 2).split("\n## DONE-2 ")[0]}\n${peerClose}\n`;
    f.writeBook(before);
    const foreignClose = "DONE-2 (tech-writer) Closes: WO-2 is assigned to engineer;";

    for (const site of [[], [IN_SESSION]]) {
      const [code, out, err] = await f.flow("land", "WO-1", ...site);

      assert.deepEqual([code, err], [1, ""], site.join());
      assert.equal(out.includes(foreignClose), true, `${site}: ${out}`);
      assert.deepEqual([f.head(), f.readBook()], [f.baseSha, before], site.join());
    }
  });

  test("in-session land records the landing", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    const sha = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    const before = f.closeAtTip(1);

    const [code, out] = await f.flow("land", "WO-1", IN_SESSION);

    assert.deepEqual([code, lockHoldMasked(out)], [0, landedLine("WO-1", `${sha} (ff)`)]);
    const landed = landedEntry(2, "WO-1", "DONE-1", `${sha} (ff) · tasks none`, IN_SESSION_WHY);
    assert.equal(f.readBook(), before + landed + routeEntry(2, "WO-1", "DEC-2"));
    assert.equal(f.flowBranches(), `flow/${SLUG}-WO-1`);
  });

  test("clean removes landed worktrees their branches and the flow scratch", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    await f.flow("open", "WO-2");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    commitFile(f.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add");
    f.closeAtTip(1, 2);
    await f.flow("land", "WO-1");
    await f.flow("land", "WO-2");
    mkdirSync(join(f.scratch(), "probe"), { recursive: true });
    writeFileSync(join(f.scratch(), "probe", "run.py"), "print(1)\n");

    const result = await f.flow("clean");

    assert.deepEqual(result, [0, "cleaned WO-1\ncleaned WO-2\nscratch removed\n", ""]);
    assert.equal(existsSync(f.worktree("WO-1")), false);
    assert.equal(existsSync(f.worktree("WO-2")), false);
    assert.equal(existsSync(f.scratch()), false);
    assert.equal(f.flowBranches(), "");
  });

  test("clean keeps a branch with commits that did not land", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    f.recordOpened(1);

    const result = await f.flow("clean");

    assert.deepEqual(result, [0, `kept flow/${SLUG}-WO-1 (unlanded commits: 1)\n`, ""]);
    assert.equal(isSymlink(join(f.worktree("WO-1"), ".venv")), true);
    assert.deepEqual([f.flowBranches(), f.openRef("WO-1")], [`flow/${SLUG}-WO-1`, f.baseSha]);
  });

  test("clean keeps a worktree with uncommitted changes", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    writeFileSync(join(f.worktree("WO-1"), "app", "draft.py"), "DRAFT = 1\n");
    f.recordOpened(1);

    const result = await f.flow("clean");

    assert.deepEqual(result, [0, `kept flow/${SLUG}-WO-1 (worktree not clean)\n`, ""]);
    assert.equal(isFile(join(f.worktree("WO-1"), "app", "draft.py")), true);
    assert.equal(f.flowBranches(), `flow/${SLUG}-WO-1`);
  });

  test("clean leaves other flows alone", async () => {
    const f = new GitFlowFixture();
    const otherScratch = join(dirname(f.scratch()), "cm-flow-other-scratch");
    mkdirSync(otherScratch, { recursive: true });
    git(f.root, "branch", "flow/other-WO-9");

    const result = await f.flow("clean");

    assert.deepEqual(result, [0, "nothing to clean\n", ""]);
    assert.equal(isDirectory(otherScratch), true);
    assert.equal(f.flowBranches(), "flow/other-WO-9");
  });

  test("clean refuses a symlinked scratch folder", async () => {
    const f = new GitFlowFixture();
    const outside = join(f.base, "outside");
    mkdirSync(join(outside, "keep"), { recursive: true });
    mkdirSync(dirname(f.scratch()), { recursive: true });
    symlinkSync(outside, f.scratch());

    const result = await f.flow("clean");

    const refusal = `error: scratch path ${f.scratch()} is a symlink\n`;
    assert.deepEqual(result, [2, "", refusal]);
    assert.equal(isDirectory(join(outside, "keep")), true);
  });

  test("open and land need a work order and clean takes none", async () => {
    const f = new GitFlowFixture();
    for (const argv of [["open"], ["land"], ["clean", "WO-1"]]) {
      const [code] = await f.flow(argv[0] ?? "", ...argv.slice(1));

      assert.equal(code, 2, argv.join(" "));
    }
  });

  test("append writes numbered entries and opens the worktree they name", async () => {
    const f = new GitFlowFixture();
    const before = f.startWaveBook();

    const result = await f.append(waveDraft(f.worktree("WO-a")));

    assert.deepEqual(result, [0, "DONE-1 WO-2\n", ""]);
    assert.equal(
      f.readBook(),
      `${before}\n## DONE-1 · 2026-12-13 09:00 · git-manager · Baseline done\n` +
        "- Closes: WO-1\n- Result: wave 1 open\n- Evidence: DEC-1\n- Next: WO-2\n\n" +
        "## WO-2 · 2026-12-13 09:00 · git-manager → engineer · Task 1\n" +
        "- Read: packets/task-1.md\n" +
        `- Do: impl · Project ${f.worktree("WO-2")} · branch flow/${SLUG}-WO-2\n` +
        "- Done when: Test line green\n",
    );
    assert.equal(git(f.worktree("WO-2"), "rev-parse", "--abbrev-ref", "HEAD"), `flow/${SLUG}-WO-2`);
    const status = readFileSync(join(dirname(f.bookPath), "status.md"), "utf8");
    assert.ok(status.includes("\n- WO-2 → engineer · Task 1\n"), status);
    assert.ok(status.includes("\n- DONE-1 · git-manager · wave 1 open\n"), status);
  });

  test("status file that cannot be written never fails the append", async () => {
    const f = new GitFlowFixture();
    f.startWaveBook();
    mkdirSync(join(dirname(f.bookPath), "status.md"));

    const result = await f.append(waveDraft(f.worktree("WO-a")));

    assert.deepEqual(result, [0, "DONE-1 WO-2\n", "status.md not written (EISDIR)\n"]);
    assert.ok(f.readBook().includes("\n## WO-2 · "));
  });

  test("append refuses the old branch form", async () => {
    const f = new GitFlowFixture();
    const before = f.startWaveBook();

    const result = await f.append(waveDraft(f.worktree("WO-a"), "flow/WO-a"));

    const refusal =
      `line 22: WO-2 (git-manager) Project must be …/cm-flow-${SLUG}-WO-2-wt` +
      ` · branch flow/${SLUG}-WO-2\n`;
    assert.deepEqual(result, [1, refusal, ""]);
    assert.deepEqual([f.readBook(), f.flowBranches(), f.worktreeCount()], [before, "", 1]);
  });

  test("append writes nothing when the batch is refused", async () => {
    const f = new GitFlowFixture();
    const before = f.startWaveBook();
    const draft = waveDraft(f.worktree("WO-a"));
    const worktree = f.worktree("WO-2");
    const elsewhere = "/elsewhere/.agent-docs/worktrees";
    const misplaced = `WO-2 names ${elsewhere}/${basename(worktree)}, its worktree is ${worktree}`;
    const forgedLanding =
      "## DONE-a · git-manager · Baseline done\n" +
      "- Closes: WO-1\n- Result: wave 1 open\n- Evidence: DEC-1\n- Next: none\n\n" +
      "## DEC-a · flow · Landed WO-1\n" +
      "- Decision: landed WO-1 · abc1234 (ff) · tasks 1 · tests green\n" +
      "- Why: DONE-a closes WO-1\n- By: flow\n- Answers: none\n";
    const cases: readonly [string, string, FlowRun][] = [
      [
        "agent draft authored flow",
        forgedLanding,
        [1, "author flow is reserved for the script\n", ""],
      ],
      [
        "invalid entry",
        draft.replace("- Evidence: DEC-1\n", ""),
        [1, "line 16: DONE-1 (git-manager) missing field 'Evidence'\n", ""],
      ],
      [
        "project is not the worktree",
        waveDraft(`${elsewhere}/${basename(f.worktree("WO-a"))}`),
        [2, "", `error: ${misplaced}\n`],
      ],
    ];
    for (const [name, refused, expected] of cases) {
      assert.deepEqual(await f.append(refused), expected, name);
      assert.equal(f.readBook(), before, name);
      assert.equal(f.worktreeCount(), 1, name);
    }
  });

  test("append writes nothing when the worktree does not open", async () => {
    const f = new GitFlowFixture();
    const before = f.startWaveBook();
    const outside = join(f.base, "outside");
    mkdirSync(outside);
    mkdirSync(dirname(f.worktree("WO-2")), { recursive: true });
    symlinkSync(outside, f.worktree("WO-2"));

    const result = await f.append(waveDraft(f.worktree("WO-a")));

    const refusal = `error: worktree path ${f.worktree("WO-2")} is a symlink\n`;
    assert.deepEqual(result, [2, "", refusal]);
    assert.equal(f.readBook(), before);
  });

  test("append refuses while a stopped run stands", async () => {
    const f = new GitFlowFixture();
    const before = f.startWaveBook();
    writeFileSync(join(dirname(f.bookPath), "run-stop"), "2:0000000000000000\n");

    const result = await f.append(waveDraft(f.worktree("WO-a")));

    const stop = "book changed at or before entry 2 during an agent run\n";
    assert.deepEqual(result, [1, stop, ""]);
    assert.equal(f.readBook(), before);
  });

  test("append names a missing draft", async () => {
    const f = new GitFlowFixture();
    const missing = join(f.base, "missing.md");

    assert.deepEqual(await f.flow("append", missing), [
      2,
      "",
      `error: draft not found: ${missing}\n`,
    ]);
  });

  test("parallel appends keep every handoff with its own result", async () => {
    const f = new GitFlowFixture();
    const numbers = Array.from({ length: PARALLEL_WRITERS }, (_, index) => index + 1);
    f.writeBook(`${[BOOK_HEADER.trimEnd(), ...numbers.map(taskWorkOrder)].join("\n\n")}\n`);
    const drafts = numbers.map((number) => {
      const draft = join(f.base, `draft-${number}.md`);
      writeFileSync(draft, finishedTaskDraft(number));
      return draft;
    });

    const codes = await Promise.all(
      drafts.map((draft) => spawnedExit([FLOW_SCRIPT, "append", f.bookPath, draft])),
    );

    assert.deepEqual(
      codes,
      numbers.map(() => 0),
    );
    const text = f.readBook();
    const rules = loadRules();
    assert.deepEqual(checkBook(text, rules.roles, rules.matrix, null), []);
    const byId = new Map(parseBook(text).entries.map((entry) => [entry.id, entry]));
    const landed = Object.fromEntries(
      [...byId.values()]
        .filter((entry) => entry.kind === "DONE")
        .map((entry) => {
          const next = byId.get(fieldValue(entry, "Next"));
          assert.ok(next !== undefined, entry.id);
          return [fieldValue(entry, "Closes"), fieldValue(next, "Do")];
        }),
    );
    assert.deepEqual(
      landed,
      Object.fromEntries(
        numbers.map((number) => [`WO-${number}`, `fix plan for flow/${SLUG}-WO-${number}`]),
      ),
    );
  });

  test("open places the worktree under the header worktree root", async () => {
    const f = new GitFlowFixture();
    f.writeBook(bookHeader(FLOW_BRANCH, ".eval-wt"));

    const [code, out] = await f.flow("open", "WO-1");

    const worktree = join(realpathSync(f.root), ".eval-wt", `cm-flow-${SLUG}-WO-1-wt`);
    const expected = `Project ${worktree} · branch flow/${SLUG}-WO-1 · base ${FLOW_BRANCH}\n`;
    assert.deepEqual([code, out], [0, expected]);
    assert.equal(git(worktree, "rev-parse", "--abbrev-ref", "HEAD"), `flow/${SLUG}-WO-1`);
  });

  test("open rejects a worktree root outside the project", async () => {
    const f = new GitFlowFixture();
    for (const worktrees of ["../out", "/tmp/x"]) {
      f.writeBook(bookHeader(FLOW_BRANCH, worktrees));

      const result = await f.flow("open", "WO-1");

      assert.deepEqual(result, [2, "", "error: worktree root outside the project\n"], worktrees);
      assert.equal(f.worktreeCount(), 1, worktrees);
    }
  });

  test("worktree root refuses a sibling prefix", async () => {
    const f = new GitFlowFixture();
    const sibling = `${basename(f.root)}-x`;
    f.writeBook(bookHeader(FLOW_BRANCH, `../${sibling}`));

    const result = await f.flow("open", "WO-1");

    assert.deepEqual(result, [2, "", "error: worktree root outside the project\n"]);
    assert.equal(f.worktreeCount(), 1);
    assert.equal(existsSync(join(f.base, sibling)), false);
  });

  test("open rejects symlinked directories escaping their root", async () => {
    const f = new GitFlowFixture();
    const outside = join(f.base, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(f.root, ".eval-wt"));
    f.writeBook(bookHeader(FLOW_BRANCH, ".eval-wt"));

    const escapingRoot = await f.flow("open", "WO-1");

    assert.deepEqual(escapingRoot, [2, "", "error: worktree root outside the project\n"]);
    assert.equal(f.worktreeCount(), 1);

    symlinkSync(outside, join(f.root, "web"));
    git(f.root, "add", "web");
    git(f.root, "commit", "--quiet", "-m", "chore: link web");
    f.writeBook(`${BOOK_HEADER}\n${depsDecision(1, "web/node_modules")}\n`);

    const escapingLink = await f.flow("open", "WO-1");

    const refusal = "error: deps link web/node_modules escapes the worktree\n";
    assert.deepEqual(escapingLink, [2, "", refusal]);
    assert.equal(isSymlink(join(outside, "node_modules")), false);
  });

  test("clean keeps links outside a worktree whose deps parent became a symlink", async () => {
    const f = new GitFlowFixture();
    mkdirSync(join(f.root, "web", "node_modules"), { recursive: true });
    const deps = depsDecision(1, "web/node_modules");
    f.writeBook(`${BOOK_HEADER}\n${deps}\n`);
    await f.flow("open", "WO-1");
    const outside = join(f.base, "outside");
    mkdirSync(outside);
    symlinkSync(join(f.root, ".venv"), join(outside, "node_modules"));
    const worktree = f.worktree("WO-1");
    unlinkSync(join(worktree, "web", "node_modules"));
    rmdirSync(join(worktree, "web"));
    symlinkSync(outside, join(worktree, "web"));
    f.writeBook(`${BOOK_HEADER}\n${deps}\n\n${openedWorkOrder(1, worktree)}\n`);

    const result = await f.flow("clean");

    const refusal = "error: deps link web/node_modules escapes the worktree\n";
    assert.deepEqual(result, [2, "", refusal]);
    assert.equal(isSymlink(join(outside, "node_modules")), true);
    assert.equal(f.flowBranches(), `flow/${SLUG}-WO-1`);
  });

  test("open and clean refuse a symlink at the worktree path", async () => {
    const f = new GitFlowFixture();
    const outside = join(f.base, "outside");
    mkdirSync(outside);
    mkdirSync(dirname(f.worktree("WO-1")), { recursive: true });
    symlinkSync(outside, f.worktree("WO-1"));
    git(f.root, "branch", `flow/${SLUG}-WO-1`);
    const refusal = `error: worktree path ${f.worktree("WO-1")} is a symlink\n`;

    const opened = await f.flow("open", "WO-1");

    assert.deepEqual(opened, [2, "", refusal]);
    assert.deepEqual(readdirSync(outside), []);
    assert.equal(f.worktreeCount(), 1);

    symlinkSync(join(f.root, ".venv"), join(outside, ".venv"));
    f.recordOpened(1);

    const cleaned = await f.flow("clean");

    assert.deepEqual(cleaned, [2, "", refusal]);
    assert.equal(isSymlink(join(outside, ".venv")), true);
    assert.equal(git(f.root, "branch", "--list", `flow/${SLUG}-WO-1`), `flow/${SLUG}-WO-1`);
  });

  test("open refuses an existing path that is not its worktree", async () => {
    const f = new GitFlowFixture();
    mkdirSync(f.worktree("WO-1"), { recursive: true });
    git(f.root, "worktree", "add", "--quiet", "-b", "other", f.worktree("WO-2"));
    const plants: readonly [string, string][] = [
      ["WO-1", "plain directory"],
      ["WO-2", "other branch worktree"],
    ];
    for (const [workOrder, plant] of plants) {
      const planted = f.worktree(workOrder);

      const result = await f.flow("open", workOrder);

      const refusal = `error: worktree path ${planted} is not the worktree of flow/${SLUG}-${workOrder}\n`;
      assert.deepEqual(result, [2, "", refusal], plant);
      assert.equal(existsSync(join(planted, ".venv")), false, plant);
      assert.equal(git(f.root, "branch", "--list", "flow/*"), "", plant);
    }
  });

  test("land timeout aborts the pick", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    await f.flow("open", "WO-2");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    commitFile(f.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add");
    f.closeAtTip(1, 2);
    await f.flow("land", "WO-1");
    const landed = f.head();
    const hook = join(f.root, ".git", "hooks", "prepare-commit-msg");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\nsleep ${SLOW_HOOK_SECONDS}\n`);
    chmodSync(hook, 0o755);
    const flow = flowFor(loadWorkspace(f.bookPath, "session", f.root), "WO-2");
    const tip = git(f.root, "rev-parse", `flow/${SLUG}-WO-2`);
    const pick = `git cherry-pick ${FLOW_BRANCH}..${tip}`;

    assert.throws(
      () => landWorkOrder(flow, "WO-2", tip, "session", performance.now() + GIT_TIMEOUT_TEST_MS),
      (error: unknown) => {
        assert.ok(error instanceof FlowError);
        const [call, limit] = error.message.split(": timed out after ");
        assert.equal(call, pick);
        const limitMs = Number(limit?.replace(" ms", ""));
        assert.equal(limitMs > 0 && limitMs <= GIT_TIMEOUT_TEST_MS, true, error.message);
        return true;
      },
    );

    assert.equal(f.pickInProgress(), false);
    assert.deepEqual([f.head(), f.trackedChanges()], [landed, ""]);
    assert.equal(git(f.root, "diff", "--cached", "--name-only"), "");
  });

  test("land past its deadline starts no git call", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    const flow = flowFor(loadWorkspace(f.bookPath, "session", f.root), "WO-1");
    const tip = git(f.root, "rev-parse", `flow/${SLUG}-WO-1`);

    assert.throws(() => landWorkOrder(flow, "WO-1", tip, "session", performance.now()), {
      name: "GitTimeout",
      message: "git rev-parse --abbrev-ref HEAD: deadline reached before the call",
    });

    assert.equal(f.head(), f.baseSha);
  });

  test("outside sandbox land ignores a rewritten commondir", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    const worktree = f.worktree("WO-1");
    const sha = commitFile(worktree, "app/export.py", "ON = 1\n", "feat(export): add");
    f.closeAtTip(1);
    f.pointCommondirAtAMonitoredCopy(basename(worktree));

    const [code, out] = await f.flow("land", "WO-1");

    assert.deepEqual([code, lockHoldMasked(out)], [0, landedLine("WO-1", `${sha} (ff)`)]);
    assert.equal(existsSync(f.marker), false);
    assert.equal(isDirectory(worktree), true);
    assert.equal(f.flowBranches(), `flow/${SLUG}-WO-1`);

    await f.flow("clean");

    assert.equal(existsSync(f.marker), true);
  });

  test("outside sandbox fast forward runs no hooks", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    f.commitMarkerHook(f.worktree("WO-1"), "post-merge");
    f.closeAtTip(1);
    git(f.root, "config", "core.hooksPath", TREE_HOOKS_DIR);

    const [code, out] = await f.flow("land", "WO-1");

    assert.deepEqual([code, lockHoldMasked(out)], [0, landedLine("WO-1", `${f.head()} (ff)`)]);
    assert.equal(isFile(join(f.root, TREE_HOOKS_DIR, "post-merge")), true);
    assert.equal(existsSync(f.marker), false);

    await f.flow("open", "WO-2");
    const sha = commitFile(f.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add");
    f.closeAtTip(1, 2);
    const [sessionCode, sessionOut] = await f.flow("land", "WO-2", IN_SESSION);

    const landed = landedLine("WO-2", `${sha} (ff)`);
    assert.deepEqual([sessionCode, lockHoldMasked(sessionOut)], [0, landed]);
    assert.equal(existsSync(f.marker), true);
  });

  test("outside sandbox pick runs no hooks", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    await f.flow("open", "WO-2");
    f.commitMarkerHook(f.worktree("WO-1"), "post-commit");
    commitFile(f.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add");
    f.closeAtTip(1, 2);
    commitFile(f.root, "app/other.py", "ON = 1\n", "feat(other): add");
    git(f.root, "config", "core.hooksPath", TREE_HOOKS_DIR);

    const [code, out] = await f.flow("land", "WO-1");

    const bare = landedLine("WO-1", `${f.head()} (picked)`);
    assert.deepEqual([code, lockHoldMasked(out)], [0, bare]);
    assert.equal(isFile(join(f.root, TREE_HOOKS_DIR, "post-commit")), true);
    assert.equal(existsSync(f.marker), false);

    const [sessionCode, sessionOut] = await f.flow("land", "WO-2", IN_SESSION);

    const picked = landedLine("WO-2", `${f.head()} (picked)`);
    assert.deepEqual([sessionCode, lockHoldMasked(sessionOut)], [0, picked]);
    assert.equal(existsSync(f.marker), true);
  });

  test("outside sandbox land fetches no lfs objects", async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(`${request.method} ${request.url}`);
      response.statusCode = 404;
      response.end();
    });
    server.listen(0, LOOPBACK);
    await once(server, "listening");
    try {
      const address = server.address();
      assert.ok(address !== null && typeof address === "object");
      const f = new GitFlowFixture();
      git(f.root, "config", "filter.lfs.process", "git-lfs filter-process");
      git(f.root, "config", "filter.lfs.required", "true");
      const lfsUrl = `http://${LOOPBACK}:${address.port}/lfs`;
      commitFile(f.root, LFS_CONFIG, `[lfs]\n\turl = ${lfsUrl}\n`, "chore(lfs): set url");
      await f.flow("open", "WO-1");
      const worktree = f.worktree("WO-1");
      writeFileSync(
        join(worktree, ".gitattributes"),
        "*.bin filter=lfs diff=lfs merge=lfs -text\n",
      );
      writeFileSync(join(worktree, LFS_FILE), LFS_POINTER);
      git(worktree, "add", ".gitattributes", LFS_FILE);
      git(worktree, "commit", "--quiet", "-m", "feat(data): add lfs file");
      f.closeAtTip(1);

      const code = await spawnedExit([FLOW_SCRIPT, "land", f.bookPath, "WO-1"], f.root);

      assert.deepEqual(requests, []);
      assert.equal(code, 0);
      assert.equal(readFileSync(join(f.root, LFS_FILE), "utf8"), LFS_POINTER);
    } finally {
      server.close();
    }
  });

  test("outside sandbox refuses a submodule entry", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    f.commitSubmoduleEntry("WO-1");

    await f.assertOnlyInSessionLandTakesTheSubmoduleEntry();
  });

  test("outside sandbox refuses a submodule entry gitmodules hides from diff", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    f.commitSubmoduleEntry("WO-1");
    writeFileSync(
      join(f.root, ".gitmodules"),
      `[submodule "sub"]\n\tpath = ${SUBMODULE_PATH}\n\turl = ./sub\n\tignore = all\n`,
    );

    await f.assertOnlyInSessionLandTakesTheSubmoduleEntry();
  });

  test("outside sandbox names the submodule entry before an lfs config change", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    writeFileSync(join(f.worktree("WO-1"), LFS_CONFIG), LFS_CONFIG_TEXT);
    git(f.worktree("WO-1"), "add", LFS_CONFIG);
    f.commitSubmoduleEntry("WO-1");

    await f.assertOnlyInSessionLandTakesTheSubmoduleEntry();
  });

  test("outside sandbox refuses a new lfs config under every name that opens it", async () => {
    for (const name of [LFS_CONFIG, ".LFSCONFIG", ".lf\u017fconfig", ".lfscon\ufb01g"]) {
      const f = new GitFlowFixture();
      await f.flow("open", "WO-1");
      const worktree = f.worktree("WO-1");
      const blob = git(worktree, "rev-parse", "HEAD:app/models.py");
      git(worktree, "update-index", "--add", "--cacheinfo", `${FILE_MODE},${blob},${name}`);
      git(worktree, "commit", "--quiet", "-m", "chore(lfs): set url");

      await f.assertOutsideLandRefusesTheLfsConfig(name);
    }
  });

  test("outside sandbox refuses an edited or deleted lfs config, in session lands it", async () => {
    const changes: readonly (readonly [name: string, change: (worktree: string) => void])[] = [
      ["edited", (worktree) => writeFileSync(join(worktree, LFS_CONFIG), "[lfs]\n")],
      ["deleted", (worktree) => unlinkSync(join(worktree, LFS_CONFIG))],
    ];
    for (const [name, change] of changes) {
      const f = new GitFlowFixture();
      commitFile(f.root, LFS_CONFIG, LFS_CONFIG_TEXT, "chore(lfs): set url");
      await f.flow("open", "WO-1");
      const worktree = f.worktree("WO-1");
      change(worktree);
      git(worktree, "commit", "--quiet", "--all", "-m", "chore(lfs): change url");

      await f.assertOutsideLandRefusesTheLfsConfig(name);

      const [code] = await f.flow("land", "WO-1", IN_SESSION);

      assert.deepEqual([code, f.head()], [0, f.tip("WO-1")], name);
    }
  });

  test("outside sandbox lands an lfs config below the root", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    const nested = `sub/${LFS_CONFIG}`;
    const sha = commitFile(f.worktree("WO-1"), nested, LFS_CONFIG_TEXT, "chore(sub): add file");
    f.closeAtTip(1);

    const [code, out] = await f.flow("land", "WO-1");

    assert.deepEqual([code, lockHoldMasked(out)], [0, landedLine("WO-1", `${sha} (ff)`)]);
  });

  test("outside sandbox refuses a path that is not utf8", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    const worktree = f.worktree("WO-1");
    const blob = git(worktree, "rev-parse", "HEAD:app/models.py");
    const entry = Buffer.concat([
      Buffer.from(`100644 blob ${blob}\t`),
      NON_UTF8_PATH,
      Buffer.from([0]),
    ]);
    gitWithInput(worktree, entry, "update-index", "--add", "-z", "--index-info");
    git(worktree, "commit", "--quiet", "-m", "feat(app): add latin-1 named module");
    f.closeAtTip(1);

    const result = await f.flow("land", "WO-1");

    const refusal = `error: flow/${SLUG}-WO-1 changes a path that is not valid UTF-8\n`;
    assert.deepEqual(result, [2, "", refusal]);
    assert.equal(f.head(), f.baseSha);
  });

  test("empty WO outside the plan records nothing", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    const before = f.recordClosed(new Map([[1, "nothing to commit"]]));

    const [code, out] = await f.flow("land", "WO-1");

    assert.deepEqual([code, lockHoldMasked(out)], [0, landedLine("WO-1", "nothing (nothing)")]);
    const landed = landedEntry(2, "WO-1", "DONE-1", "nothing (nothing) · tasks none");
    assert.equal(f.readBook(), before + landed);
    assert.equal(isDirectory(f.worktree("WO-1")), true);
    assert.equal(f.flowBranches(), `flow/${SLUG}-WO-1`);
  });

  test("outside sandbox refuses a repository planted in the book dir", async () => {
    const f = new GitFlowFixture();
    const bookDir = dirname(f.bookPath);
    f.recordClosed(new Map([[1, f.plantRepositoryHoldingWorkOrder(bookDir)]]));

    const result = await f.flow("land", "WO-1");

    const nested = `error: book is in a nested repository: ${realpathSync(bookDir)}\n`;
    assert.deepEqual(result, [2, "", nested]);
    assert.equal(existsSync(f.marker), false);

    await f.flow("land", "WO-1", IN_SESSION);

    assert.equal(existsSync(f.marker), true);
  });

  test("outside sandbox refuses a book symlinked into a planted repository", async () => {
    const f = new GitFlowFixture();
    const planted = join(dirname(f.root), "planted");
    const plantedBook = join(planted, "book.md");
    const closed = f.recordClosed(new Map([[1, f.plantRepositoryHoldingWorkOrder(planted)]]));
    writeFileSync(plantedBook, closed);
    unlinkSync(f.bookPath);
    symlinkSync(plantedBook, f.bookPath);

    const result = await f.flow("land", "WO-1");

    assert.deepEqual(result, [2, "", f.bookNotInRepositoryOf(f.root)]);
    assert.equal(existsSync(f.marker), false);

    await runFlow(["land", plantedBook, "WO-1", IN_SESSION], f.root);

    assert.equal(existsSync(f.marker), true);
  });

  test("land refuses a book that is a symlink", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    const closed = f.closeAtTip(1);
    const target = join(dirname(f.bookPath), "target.md");
    writeFileSync(target, closed);
    unlinkSync(f.bookPath);
    symlinkSync(target, f.bookPath);

    for (const site of [[], [IN_SESSION]]) {
      const result = await f.flow("land", "WO-1", ...site);

      const swapped = `error: book swapped during append: ${f.bookPath}\n`;
      assert.deepEqual(result, [2, "", swapped], site.join());
      assert.deepEqual([f.head(), readFileSync(target, "utf8")], [f.baseSha, closed], site.join());
    }
  });

  test("outside sandbox refuses a book outside the current directory repository", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    f.closeAtTip(1);
    const elsewhere = join(dirname(f.root), "elsewhere");
    mkdirSync(elsewhere);
    initRepository(elsewhere);

    const result = await f.flowIn(elsewhere, "land", "WO-1");

    assert.deepEqual(result, [2, "", f.bookNotInRepositoryOf(elsewhere)]);
    assert.equal(f.head(), f.baseSha);
  });

  test("book outside repo refuses a sibling prefix", async () => {
    const f = new GitFlowFixture();
    const siblingFlowDir = join(`${f.root}-x`, ".agent-docs", "f");
    mkdirSync(siblingFlowDir, { recursive: true });
    f.bookPath = join(siblingFlowDir, "book.md");
    f.writeBook(BOOK_HEADER);

    const result = await f.flow("land", "WO-1");

    assert.deepEqual(result, [2, "", f.bookNotInRepositoryOf(f.root)]);
  });

  test("outside sandbox refuses a linked checkout with a rewritten commondir", async () => {
    const f = new GitFlowFixture();
    const project = f.linkedProject();
    await f.flowIn(project, "open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    f.closeAtTip(1);
    f.pointCommondirAtAMonitoredCopy(basename(project));
    const before = git(project, "rev-parse", "HEAD");

    const result = await f.flowIn(project, "land", "WO-1");

    assert.deepEqual(result, [2, "", f.notAMainCheckout(project)]);
    assert.equal(existsSync(f.marker), false);
    assert.equal(git(project, "rev-parse", "HEAD"), before);

    await f.flowIn(project, "land", "WO-1", IN_SESSION);

    assert.equal(existsSync(f.marker), true);
  });

  test("outside sandbox refuses a symlinked git directory", async () => {
    const f = new GitFlowFixture();
    const realGitDir = join(dirname(f.root), "real.git");
    renameSync(join(f.root, ".git"), realGitDir);
    symlinkSync(realGitDir, join(f.root, ".git"));

    const result = await f.flow("land", "WO-1");

    assert.deepEqual(result, [2, "", f.notAMainCheckout(f.root)]);
  });

  test("outside sandbox refuses a config include from the checkout", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    f.closeAtTip(1);
    git(f.root, "config", "include.path", "../.gitconfig");
    writeFileSync(join(f.root, ".gitconfig"), `[core]\n\tfsmonitor = ${f.writeMonitor()}\n`);
    const before = f.stateReadWithoutMonitor();

    const result = await f.flow("land", "WO-1");

    const included = join(realpathSync(f.root), ".gitconfig");
    assert.deepEqual(result, [2, "", f.writableInclude(included)]);
    assert.equal(existsSync(f.marker), false);
    assert.deepEqual(f.stateReadWithoutMonitor(), before);

    await f.flow("land", "WO-1", IN_SESSION);

    assert.equal(existsSync(f.marker), true);
  });

  test("outside sandbox refuses each include form agents can write", async () => {
    const f = new GitFlowFixture();
    const base = dirname(f.root);
    const checkout = realpathSync(f.root);
    const home = join(base, "home");
    const elsewhere = join(base, "elsewhere.cfg");
    symlinkSync(join(base, "outside.cfg"), join(f.root, "link.cfg"));
    const cases: readonly [string, string, string, string][] = [
      ["target absent", "include.path", "../absent.cfg", join(checkout, "absent.cfg")],
      ["false condition", "includeIf.onbranch:never.path", "../on.cfg", join(checkout, "on.cfg")],
      ["symlink to an outside file", "include.path", "../link.cfg", join(checkout, "link.cfg")],
      ["temp dir outside the checkout", "include.path", elsewhere, elsewhere],
      ["path through the checkout", "include.path", "a/../../x", join(checkout, "x")],
      ["home-relative target", "include.path", "~/work.cfg", join(home, "work.cfg")],
    ];
    await withEnv({ HOME: home }, async () => {
      for (const [name, key, value, target] of cases) {
        git(f.root, "config", key, value);

        const result = await f.flow("land", "WO-1");

        git(f.root, "config", "--unset", key);
        assert.deepEqual(result, [2, "", f.writableInclude(target)], name);
      }
    });
  });

  test("outside sandbox refuses a global config include into the checkout", async () => {
    const f = new GitFlowFixture();
    const globalConfig = join(dirname(f.root), "global.cfg");
    writeFileSync(globalConfig, `[include]\n\tpath = ${basename(f.root)}/shared.cfg\n`);

    const result = await withEnv({ GIT_CONFIG_GLOBAL: globalConfig }, () => f.flow("land", "WO-1"));

    assert.deepEqual(result, [2, "", f.writableInclude(join(f.root, "shared.cfg"))]);
  });

  test("outside sandbox refuses a recased checkout include", async (t) => {
    const f = new GitFlowFixture();
    const recased = f.plantedInclude().replace("/private/", "/Private/");

    await f.assertRefusesTheCheckoutIncludeSpelled(t, recased);
  });

  test("outside sandbox refuses a checkout include through the data volume", async (t) => {
    const f = new GitFlowFixture();

    await f.assertRefusesTheCheckoutIncludeSpelled(t, `${DATA_VOLUME}${f.plantedInclude()}`);
  });

  test("outside sandbox refuses a decomposed checkout include", async (t) => {
    const f = new GitFlowFixture();
    f.moveCheckoutInto(join(dirname(f.root), COMPOSED_NAME));
    const decomposed = f.plantedInclude().replace(COMPOSED_NAME, DECOMPOSED_NAME);

    await withEnv({ TMPDIR: f.temp }, () =>
      f.assertRefusesTheCheckoutIncludeSpelled(t, decomposed),
    );
  });

  test("outside sandbox refuses an include it cannot inspect", async () => {
    const f = new GitFlowFixture();
    const locked = join(dirname(f.root), "locked");
    mkdirSync(locked);
    const target = join(locked, "inner", "work.cfg");
    git(f.root, "config", "includeIf.onbranch:never.path", target);
    chmodSync(locked, 0);
    try {
      const result = await withEnv({ TMPDIR: f.temp }, () => f.flow("land", "WO-1"));

      const refusal = `error: cannot check git config include ${target}: permission denied\n`;
      assert.deepEqual(result, [2, "", refusal]);
    } finally {
      chmodSync(locked, 0o700);
    }
  });

  test("outside sandbox refuses a config value that is not utf8", async () => {
    const f = new GitFlowFixture();
    appendFileSync(
      join(f.root, ".git", "config"),
      Buffer.concat([Buffer.from("[flow]\n\tnote = caf"), Buffer.from([0xe9]), Buffer.from("\n")]),
    );

    const result = await f.flow("land", "WO-1");

    const refusal = "error: git config holds a value that is not valid UTF-8\n";
    assert.deepEqual(result, [2, "", refusal]);
  });

  test("removed and misplaced flags are usage errors", async () => {
    const f = new GitFlowFixture();
    await f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    const before = f.closeAtTip(1);
    const draft = join(f.base, "draft.md");
    writeFileSync(draft, waveDraft(f.worktree("WO-a")));
    const usage = "usage: flow.ts {append,open,land,clean} BOOK [TARGET] [--in-session]";
    const removed = `error: ${REMOVED_FLAG} was removed: run land without flags\n`;
    const misplaced = `error: ${usage}: ${IN_SESSION} applies to land only\n`;
    const cases: readonly [readonly string[], string][] = [
      [["land", "WO-1", REMOVED_FLAG], removed],
      [["land", "WO-1", IN_SESSION, REMOVED_FLAG], removed],
      [["append", draft, IN_SESSION], misplaced],
      [["open", "WO-2", IN_SESSION], misplaced],
      [["clean", IN_SESSION], misplaced],
    ];
    for (const [argv, refusal] of cases) {
      const result = await f.flow(argv[0] ?? "", ...argv.slice(1));

      assert.deepEqual(result, [2, "", refusal], argv.join(" "));
      assert.deepEqual([f.head(), f.readBook()], [f.baseSha, before], argv.join(" "));
      assert.deepEqual(
        [f.flowBranches(), f.worktreeCount()],
        [`flow/${SLUG}-WO-1`, 2],
        argv.join(" "),
      );
    }
  });
});

const PER_REPO_HEADER = `# Book — export\n\nSlug ${SLUG} · Branch ${FLOW_BRANCH} · Base per repo · Started 2026-10-01\n`;
const REPO_BASE_BRANCH = "develop";
const REPO_NAMES = ["back-end", "web"];

function repoJoinDraft(name: string, base: string): string {
  return (
    `## DEC-a · git-manager · Join ${name}\n` +
    `- Decision: repo ${name} · base ${base}\n` +
    "- Why: plan changes it\n" +
    "- By: git-manager\n" +
    "- Answers: none\n"
  );
}

class MultiRepoFixture {
  readonly base = tempDir();
  readonly workspace = join(this.base, "product");
  readonly baseShas = new Map<string, string>();
  readonly bookPath: string;

  constructor() {
    for (const name of REPO_NAMES) {
      const repository = this.repository(name);
      mkdirSync(repository, { recursive: true });
      initRepository(repository, REPO_BASE_BRANCH);
      this.baseShas.set(name, commitFile(repository, "app/core.py", "ON = 1\n", "feat: base"));
    }
    const flowDir = join(this.workspace, ".agent-docs", SLUG);
    mkdirSync(flowDir, { recursive: true });
    this.bookPath = join(flowDir, "book.md");
    writeFileSync(this.bookPath, `${PER_REPO_HEADER}\n${BASELINE_WORK_ORDER}\n`);
  }

  readBook(): string {
    return readFileSync(this.bookPath, "utf8");
  }

  baseSha(name: string): string {
    const sha = this.baseShas.get(name);
    assert.ok(sha !== undefined, name);
    return sha;
  }

  flow(command: string, ...args: string[]): Promise<FlowRun> {
    return runFlow([command, this.bookPath, ...args], this.workspace);
  }

  append(draft: string): Promise<FlowRun> {
    const draftPath = join(this.base, "draft.md");
    writeFileSync(draftPath, draft);
    return this.flow("append", draftPath);
  }

  repository(name: string): string {
    return join(this.workspace, name);
  }

  integration(name: string): string {
    const worktrees = join(realpathSync(this.workspace), ".agent-docs", "worktrees");
    return join(worktrees, `cm-flow-${SLUG}-repo-${name}-wt`);
  }

  worktree(workOrder: string): string {
    return join(dirname(this.integration("x")), `cm-flow-${SLUG}-${workOrder}-wt`);
  }

  openIn(repo: string | null): Promise<FlowRun> {
    const draft = waveDraft(this.worktree("WO-a"));
    if (repo === null) return this.append(draft);
    return this.append(
      draft.replace(`· branch flow/${SLUG}-WO-a\n`, `· branch flow/${SLUG}-WO-a · repo ${repo}\n`),
    );
  }

  async join(...names: string[]): Promise<void> {
    for (const name of names) {
      const [code] = await this.append(repoJoinDraft(name, this.baseSha(name)));
      assert.equal(code, 0, name);
    }
  }

  async openWave(...repos: string[]): Promise<void> {
    const orders = repos.map((repo, index) => {
      const label = `WO-${String.fromCharCode("a".charCodeAt(0) + index)}`;
      const entry =
        `## ${label} · git-manager → engineer · Task ${index + 1}\n` +
        `- Read: packets/task-${index + 1}.md\n` +
        `- Do: impl · Project ${this.worktree(label)} · branch flow/${SLUG}-${label} · repo ${repo}\n` +
        "- Done when: Test line green\n";
      return { label, entry };
    });
    const done =
      "## DONE-a · git-manager · Baseline done\n" +
      "- Closes: WO-1\n" +
      "- Result: wave 1 open\n" +
      "- Evidence: DEC-1\n" +
      `- Next: ${orders.map(({ label }) => label).join(", ")}\n`;
    const draft = [done, ...orders.map(({ entry }) => entry)].join("\n");
    const [code, out] = await this.append(draft);
    assert.equal(code, 0, out);
  }

  finish(workOrder: string, evidence: string): string {
    const closed = parseBook(this.readBook()).entries.filter((entry) => entry.kind === "DONE");
    const done =
      `\n## DONE-${closed.length + 1} · 2026-12-13 09:00 · engineer · ${workOrder} done\n` +
      `- Closes: ${workOrder}\n` +
      "- Result: built\n" +
      `- Evidence: ${evidence}\n` +
      "- Next: none\n";
    appendFileSync(this.bookPath, done);
    return this.readBook();
  }
}

describe("MultiRepoFlowTest", () => {
  test("join creates the ticket branch at the base and its integration worktree", async () => {
    const f = new MultiRepoFixture();

    const result = await f.append(repoJoinDraft("back-end", f.baseSha("back-end")));

    const integration = f.integration("back-end");
    assert.deepEqual(result, [0, "DEC-1\n", ""]);
    assert.equal(git(integration, "rev-parse", "--abbrev-ref", "HEAD"), FLOW_BRANCH);
    assert.equal(git(integration, "rev-parse", "--short", "HEAD"), f.baseSha("back-end"));
    const backEnd = f.repository("back-end");
    assert.equal(git(backEnd, "rev-parse", "--abbrev-ref", "HEAD"), REPO_BASE_BRANCH);
    assert.equal(git(f.repository("web"), "branch", "--list", FLOW_BRANCH), "");
  });

  test("join refuses what would put the ticket branch on a wrong base", async () => {
    const f = new MultiRepoFixture();
    const web = f.repository("web");
    const backEnd = f.repository("back-end");
    git(web, "switch", "--quiet", "-c", "feat/other");
    const unshared = commitFile(web, "app/other.py", "ON = 1\n", "feat: other");
    git(backEnd, "branch", FLOW_BRANCH);
    const moved = commitFile(backEnd, "app/next.py", "ON = 1\n", "feat: next");
    const workspace = realpathSync(f.workspace);
    const cases: readonly [string, string, string, string][] = [
      ["no repository", "api", "abc1234", `repo api is not a repository in ${workspace}`],
      ["no commit id", "web", "--all", "base --all of web is not a commit id"],
      ["unshared base", "web", unshared, `base ${unshared} of web is not a shared branch tip`],
      [
        "ticket branch elsewhere",
        "back-end",
        moved,
        `${FLOW_BRANCH} in back-end is at ${f.baseSha("back-end")}, not ${moved}`,
      ],
    ];
    const before = f.readBook();
    for (const [name, repository, base, refusal] of cases) {
      const result = await f.append(repoJoinDraft(repository, base));

      assert.deepEqual(result, [2, "", `error: ${refusal}\n`], name);
      assert.equal(f.readBook(), before, name);
    }
    assert.equal(git(web, "branch", "--list", FLOW_BRANCH), "");
    assert.equal(existsSync(f.integration("back-end")), false);
  });

  test("append opens a work order worktree from the repository it names", async () => {
    const f = new MultiRepoFixture();
    await f.join("back-end");

    const result = await f.openIn("back-end");

    const worktree = f.worktree("WO-2");
    assert.deepEqual(result, [0, "DONE-1 WO-2\n", ""]);
    assert.equal(git(worktree, "rev-parse", "--abbrev-ref", "HEAD"), `flow/${SLUG}-WO-2`);
    assert.equal(git(worktree, "rev-parse", "--short", "HEAD"), f.baseSha("back-end"));
    const common = git(worktree, "rev-parse", "--path-format=absolute", "--git-common-dir");
    assert.equal(common, realpathSync(join(f.repository("back-end"), ".git")));
  });

  test("append refuses a work order whose repository has not joined", async () => {
    const f = new MultiRepoFixture();
    await f.join("back-end");
    const before = f.readBook();
    const cases: readonly [string, string | null, string][] = [
      ["no repo", null, "WO-2 names no repo"],
      ["repo not joined", "web", "WO-2 names repo web, which has not joined the flow"],
    ];
    for (const [name, repo, refusal] of cases) {
      const result = await f.openIn(repo);

      assert.deepEqual(result, [2, "", `error: ${refusal}\n`], name);
      assert.equal(f.readBook(), before, name);
      assert.equal(existsSync(f.worktree("WO-2")), false, name);
    }
  });

  test("in-session land lands each repo on its own branch", async () => {
    const f = new MultiRepoFixture();
    await f.join("back-end", "web");
    await f.openWave("back-end", "web");
    const backEnd = f.repository("back-end");
    const web = f.repository("web");
    const exported = commitFile(f.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat: export");
    const shown = commitFile(f.worktree("WO-3"), "app/page.py", "ON = 1\n", "feat: page");
    f.finish("WO-2", exported);
    const before = f.finish("WO-3", shown);

    const first = await f.flow("land", "WO-2", IN_SESSION);
    const second = await f.flow("land", "WO-3", IN_SESSION);

    const lines = [first, second].map(([code, out, err]) => [code, lockHoldMasked(out), err]);
    assert.deepEqual(lines, [
      [0, landedLine("WO-2", `${exported} (ff)`, "back-end"), ""],
      [0, landedLine("WO-3", `${shown} (ff)`, "web"), ""],
    ]);
    assert.equal(git(backEnd, "rev-parse", "--short", FLOW_BRANCH), exported);
    assert.equal(git(web, "rev-parse", "--short", FLOW_BRANCH), shown);
    assert.equal(git(backEnd, "rev-parse", "--abbrev-ref", "HEAD"), REPO_BASE_BRANCH);
    assert.equal(git(backEnd, "rev-parse", "--short", "HEAD"), f.baseSha("back-end"));
    const kept = git(backEnd, "for-each-ref", "--format=%(refname:short)", "refs/heads/flow");
    assert.equal(kept, `flow/${SLUG}-WO-2`);
    assert.equal(
      f.readBook(),
      before +
        landedEntry(3, "WO-2", "DONE-2", `${exported} (ff) · tasks none`, IN_SESSION_WHY) +
        routeEntry(4, "WO-2", "DEC-3") +
        landedEntry(4, "WO-3", "DONE-3", `${shown} (ff) · tasks none`, IN_SESSION_WHY) +
        routeEntry(5, "WO-3", "DEC-4"),
    );
  });

  test("per-repo work order opened before the update lands", async () => {
    const f = new MultiRepoFixture();
    await f.join("back-end");
    const backEnd = f.repository("back-end");
    openBeforeTheUpdate(backEnd, "WO-2", f.worktree("WO-2"));
    const wave = waveDraft(f.worktree("WO-a"), "flow/WO-a · repo back-end");
    const { text } = numberDraft(wave, parseBook(f.readBook()).entries, SCRIPT_STAMP);
    appendFileSync(f.bookPath, `\n${text}\n`);
    const sha = commitFile(f.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat: export");
    f.finish("WO-2", sha);

    const [code, out, err] = await f.flow("land", "WO-2", IN_SESSION);

    const line = landedLine("WO-2", `${sha} (ff)`, "back-end");
    assert.deepEqual([code, lockHoldMasked(out), err], [0, line, ""]);
    assert.equal(git(backEnd, "rev-parse", "--short", FLOW_BRANCH), sha);
  });

  test("land conflict names the repository and lands nothing", async () => {
    const f = new MultiRepoFixture();
    await f.join("back-end");
    await f.openIn("back-end");
    const two = commitFile(f.worktree("WO-2"), "app/core.py", "ON = 2\n", "feat: two");
    const tip = commitFile(f.integration("back-end"), "app/core.py", "ON = 3\n", "feat: three");
    const before = f.finish("WO-2", two);

    const result = await f.flow("land", "WO-2", IN_SESSION);

    const conflict = `conflict → owner: integrate flow/${SLUG}-WO-2 onto ${FLOW_BRANCH} · repo back-end\n`;
    assert.deepEqual(result, [1, conflict, ""]);
    const integration = f.integration("back-end");
    assert.equal(git(integration, "rev-parse", "--short", "HEAD"), tip);
    assert.equal(git(integration, "status", "--porcelain"), "");
    assert.equal(f.readBook(), before);
  });

  test("clean works per repository and keeps every ticket branch", async () => {
    const f = new MultiRepoFixture();
    await f.join("back-end", "web");
    await f.openIn("web");
    commitFile(f.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat: export");
    writeFileSync(join(f.integration("back-end"), "draft.py"), "DRAFT = 1\n");

    const result = await f.flow("clean");

    const cleaned =
      `kept flow/${SLUG}-WO-2 (unlanded commits: 1)\n` +
      "kept repo back-end (worktree not clean)\ncleaned repo web\n";
    assert.deepEqual(result, [0, cleaned, ""]);
    assert.equal(isFile(join(f.integration("back-end"), "draft.py")), true);
    assert.equal(existsSync(f.integration("web")), false);
    for (const name of REPO_NAMES) {
      git(f.repository(name), "rev-parse", "--verify", `refs/heads/${FLOW_BRANCH}`);
    }
  });

  test("open links only the deps of the work order repository", async () => {
    const f = new MultiRepoFixture();
    for (const name of REPO_NAMES) mkdirSync(join(f.repository(name), ".venv"));
    writeFileSync(
      f.bookPath,
      `${PER_REPO_HEADER}\n${depsDecision(1, "back-end/.venv, web/.venv")}\n\n${BASELINE_WORK_ORDER}\n`,
    );
    await f.join("back-end");

    await f.openIn("back-end");

    const link = join(f.worktree("WO-2"), ".venv");
    assert.equal(realpathSync(link), realpathSync(join(f.repository("back-end"), ".venv")));
  });

  test("join reuses a ticket branch checked out in the repository and lands there", async () => {
    const f = new MultiRepoFixture();
    const backEnd = f.repository("back-end");
    git(backEnd, "switch", "--quiet", "-c", FLOW_BRANCH);
    await f.join("back-end");
    await f.openIn("back-end");
    const landed = commitFile(f.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat: export");
    f.finish("WO-2", landed);

    const [code, out] = await f.flow("land", "WO-2", IN_SESSION);

    const line = landedLine("WO-2", `${landed} (ff)`, "back-end");
    assert.deepEqual([code, lockHoldMasked(out)], [0, line]);
    assert.equal(git(backEnd, "rev-parse", "--short", "HEAD"), landed);
    assert.equal(existsSync(f.integration("back-end")), false);
  });

  test("per-repo bare land names no flag", async () => {
    const f = new MultiRepoFixture();
    await f.join("back-end");
    await f.openIn("back-end");
    const sha = commitFile(f.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat: export");
    const before = f.finish("WO-2", sha);

    const result = await f.flow("land", "WO-2");

    const refusal = "error: a per-repo book lands from the git-manager session\n";
    assert.deepEqual(result, [2, "", refusal]);
    const integration = f.integration("back-end");
    assert.equal(git(integration, "rev-parse", "--short", "HEAD"), f.baseSha("back-end"));
    assert.equal(f.readBook(), before);
  });
});

const MILESTONE_PLAN = "plan-M9.md";
const MILESTONE_PRD = "prd-M9.md";
const PACKETS_DIR = "packets";
const BASELINE_ID = "DEC-2";
const SCRIPT_STAMP = "2026-12-13 09:00";
const SCRIPT_FIELDS = ["Decision", "Why", "Read", "Do"];
const TEST_LOG_PATTERN = /-tests-[0-9a-f]{8}\.log/gu;
const TEST_LOG_MASK = "-tests-HEX8.log";
const TRIAL_PREFIX = "trial-";
const SHORT_TEMP_PARENT = "/tmp";
const LONG_ROOT_DEPTH = 12;
const DEADLINE_WALL_BUDGET_MS = 15_000;
const PIPE_PLAN_TIMEOUT_MS = 10_000;

interface MilestoneTask {
  readonly test: string;
  readonly deps?: readonly number[];
  readonly qa?: string;
}

function taskRefs(tasks: readonly number[]): string {
  return tasks.map((task) => `Task ${task}`).join(", ");
}

function milestonePlan(tasks: readonly MilestoneTask[]): string {
  const numbered = tasks.map((task, index) => ({
    number: index + 1,
    deps: task.deps ?? [],
    qa: task.qa ?? "spot-check",
  }));
  const lines = numbered.map(
    ({ number, deps, qa }) =>
      `- Task ${number}: Step ${number} · Owner engineer · ` +
      `Deps ${deps.length === 0 ? "none" : taskRefs(deps)} · Model opus · ` +
      `Lenses none · Risk normal · QA ${qa} · ${PACKETS_DIR}/task-${number}.md`,
  );
  const waves = [true, false]
    .map((independent) => numbered.filter(({ deps }) => (deps.length === 0) === independent))
    .filter((wave) => wave.length > 0)
    .map(
      (wave, index) => `W${index + 1}: ${wave.map(({ number }) => `Task ${number}`).join(" ∥ ")}`,
    );
  const coverage = ["## Coverage", "| id | task |", "|---|---|", "| FR-1 | Task 1 |"];
  return [
    "# Plan",
    "",
    "## Tasks",
    ...lines,
    "",
    ...coverage,
    "",
    "## Waves",
    waves.join(" → "),
    "",
  ].join("\n");
}

function packetOf(test: string): string {
  return `# Task\nOwner: engineer\n\n## Test (exact cmd) · Done when\n- Test: \`${test}\`\n`;
}

function testsDigest(tasks: readonly MilestoneTask[]): string {
  const commands = tasks.map((task) => task.test).join("\n");
  return createHash("sha256").update(commands).digest("hex").slice(0, 8);
}

function milestoneBaseline(digest: string): string {
  return (
    `## ${BASELINE_ID} · 2026-10-01 10:02 · git-manager · Baseline\n` +
    `- Decision: baseline ${MILESTONE_PLAN} · tests ${digest} · unit: none\n` +
    "- Why: suite green\n" +
    "- By: git-manager\n" +
    "- Answers: none"
  );
}

function plannedWorkOrder(
  number: number,
  task: number,
  worktree: string,
  branch: string = `flow/${SLUG}-WO-${number}`,
): string {
  return (
    `## WO-${number} · 2026-10-01 11:0${number} · flow → engineer · Task ${task}: Step ${task}\n` +
    `- Read: ${PACKETS_DIR}/task-${task}.md; ${BASELINE_ID}\n` +
    `- Do: impl per packet, TDD, commit · Project ${worktree} · branch ${branch}\n` +
    "- Done when: packet Test line green"
  );
}

function landingDone(
  workOrder: number,
  evidence: string,
  author: string = "engineer",
  result: string = "built",
): string {
  return (
    `## DONE-a · ${author} · Work done\n` +
    `- Closes: WO-${workOrder}\n` +
    `- Result: ${result}\n` +
    `- Evidence: ${evidence}\n` +
    "- Next: none\n"
  );
}

function testedLanding(
  number: number,
  workOrder: number,
  done: number,
  sha: string,
  tests: TestResult,
): string {
  return (
    `## DEC-${number} · 2026-10-01 12:0${number} · flow · Landed WO-${workOrder}\n` +
    `- Decision: landed WO-${workOrder} · ${sha} (ff) · tasks 1 · tests ${tests}\n` +
    `- Why: DONE-${done} closes WO-${workOrder}\n` +
    "- By: flow\n" +
    "- Answers: none"
  );
}

function qaWorkOrder(number: number, landing: string, worktree: string): string {
  return (
    `## WO-${number} · 2026-10-01 12:0${number + 2} · flow → qa-verifier · QA Task 1\n` +
    `- Read: ${landing}; ${PACKETS_DIR}/task-1.md\n` +
    `- Do: verify, fixes committed · Project ${worktree} · branch flow/${SLUG}-WO-${number}\n` +
    "- Done when: Result Task 1 PASS|FAIL"
  );
}

function redFixWorkOrder(number: number, landing: string, worktree: string): string {
  return (
    `## WO-${number} · 2026-10-01 12:0${number + 2} · flow → engineer · Fix Task 1: red\n` +
    `- Read: ${landing}; ${PACKETS_DIR}/task-1.md\n` +
    `- Do: fix per ${landing}, TDD, commit · Project ${worktree} · branch flow/${SLUG}-WO-${number}\n` +
    "- Done when: packet Test line green"
  );
}

function scriptEntries(book: string): readonly (readonly string[])[] {
  return parseBook(book)
    .entries.filter((entry) => entry.author === "flow" && entry.time === SCRIPT_STAMP)
    .map((entry) => [
      `${entry.id} ${entry.title}`,
      ...entry.fields
        .filter((field) => SCRIPT_FIELDS.includes(field.key))
        .map((field) => field.value.replace(TEST_LOG_PATTERN, TEST_LOG_MASK)),
    ]);
}

class LandingFixture extends GitFlowFixture {
  constructor(base: string = tempDir(SHORT_TEMP_PARENT)) {
    super(base);
  }

  writeMilestone(tasks: readonly MilestoneTask[]): void {
    const flowDir = dirname(this.bookPath);
    mkdirSync(join(flowDir, PACKETS_DIR), { recursive: true });
    writeFileSync(join(flowDir, MILESTONE_PLAN), milestonePlan(tasks));
    tasks.forEach((task, index) => {
      writeFileSync(join(flowDir, PACKETS_DIR, `task-${index + 1}.md`), packetOf(task.test));
    });
  }

  recordMilestone(
    tasks: readonly MilestoneTask[],
    openTasks: readonly number[],
    later: readonly string[] = [],
  ): string {
    this.writeMilestone(tasks);
    const entries = [
      depsDecision(1, ".venv"),
      milestoneBaseline(testsDigest(tasks)),
      ...openTasks.map((task, index) =>
        plannedWorkOrder(index + 1, task, this.worktree(`WO-${index + 1}`)),
      ),
      ...later,
    ];
    const text = `${BOOK_HEADER}\n${entries.join("\n\n")}\n`;
    this.writeBook(text);
    return text;
  }

  testLog(workOrder: string): string {
    return `.agent-docs/worktrees/cm-flow-${SLUG}-scratch/logs/${workOrder}${TEST_LOG_MASK}`;
  }

  trialLeftovers(): readonly string[] {
    return readdirSync(this.scratch()).filter((name) => name.startsWith(TRIAL_PREFIX));
  }
}

describe("append landing", () => {
  test("append lands a task and opens its dependent", async () => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    await f.flow("open", "WO-2");
    const sha = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    const exported = { test: "test -f app/export.py" };
    f.recordMilestone([exported, { ...exported, deps: [1] }, { test: "true" }], [1, 3]);

    const [code, out, err] = await f.append(landingDone(1, sha));

    const landed = `landed WO-1 ${sha} (ff) · tests green · ${LOCK_HOLD_MASK}\n`;
    assert.deepEqual([code, lockHoldMasked(out), err], [0, `DONE-1 DEC-3 WO-3\n${landed}`, ""]);
    assert.equal(f.head(), sha);
    const dependent = f.worktree("WO-3");
    assert.deepEqual(scriptEntries(f.readBook()), [
      [
        "DEC-3 Landed WO-1",
        `landed WO-1 · ${sha} (ff) · tasks 1 · tests green`,
        `DONE-1 closes WO-1 · tested on ${sha} · log ${f.testLog("WO-1")}`,
      ],
      [
        "WO-3 Task 2: Step 2",
        `${PACKETS_DIR}/task-2.md; ${BASELINE_ID}`,
        `impl per packet, TDD, commit · Project ${dependent} · branch flow/${SLUG}-WO-3`,
      ],
    ]);
    assert.equal(git(dependent, "rev-parse", "--abbrev-ref", "HEAD"), `flow/${SLUG}-WO-3`);
    assert.deepEqual(f.trialLeftovers(), []);
  });

  test("flow opened before the update lands and cleans", async () => {
    const f = new LandingFixture();
    const worktree = f.worktree("WO-1");
    openBeforeTheUpdate(f.root, "WO-1", worktree);
    const sha = commitFile(worktree, "app/export.py", "ON = 1\n", "feat(export): add");
    f.recordMilestone(
      [{ test: "true" }, { test: "true", deps: [1] }],
      [],
      [plannedWorkOrder(1, 1, worktree, "flow/WO-1")],
    );

    const [code, out, err] = await f.append(landingDone(1, sha));

    const landed = `landed WO-1 ${sha} (ff) · tests green · ${LOCK_HOLD_MASK}\n`;
    assert.deepEqual([code, lockHoldMasked(out), err], [0, `DONE-1 DEC-3 WO-2\n${landed}`, ""]);
    assert.equal(f.head(), sha);
    assert.deepEqual(flowRefs(f.root), [
      `refs/flow/open/${SLUG}-WO-2`,
      "refs/flow/open/WO-1",
      `refs/heads/flow/${SLUG}-WO-2`,
      "refs/heads/flow/WO-1",
    ]);

    const cleaned = await f.flow("clean");

    assert.deepEqual(cleaned, [0, "cleaned WO-1\ncleaned WO-2\nscratch removed\n", ""]);
    assert.deepEqual([flowRefs(f.root), f.worktreeCount()], [[], 1]);
  });

  test("QA fix commit lands", async () => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    const built = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    git(f.root, "merge", "--ff-only", "--quiet", `flow/${SLUG}-WO-1`);
    await f.flow("open", "WO-2");
    const fix = commitFile(f.worktree("WO-2"), "app/fix.py", "ON = 1\n", "fix(export): edge");
    f.recordMilestone(
      [{ test: "test -f app/fix.py" }],
      [1],
      [
        closingDone(1, 1, built),
        testedLanding(3, 1, 1, built, "green"),
        qaWorkOrder(2, "DEC-3", f.worktree("WO-2")),
      ],
    );

    const [code, out] = await f.append(landingDone(2, fix, "qa-verifier", "Task 1 PASS · ok"));

    const landed = `landed WO-2 ${fix} (ff) · tests green · ${LOCK_HOLD_MASK}`;
    assert.deepEqual([code, lockHoldMasked(out).split("\n")[1]], [0, landed]);
    assert.equal(f.head(), fix);
    assert.deepEqual(scriptEntries(f.readBook())[0], [
      "DEC-4 Landed WO-2",
      `landed WO-2 · ${fix} (ff) · tasks 1 · tests green`,
      `DONE-2 closes WO-2 · tested on ${fix} · log ${f.testLog("WO-2")}`,
    ]);
  });

  test("conflict records the DONE and a git-manager WO", async () => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    const two = commitFile(f.worktree("WO-1"), "app/models.py", "VALUE = 2\n", "feat(app): two");
    const three = commitFile(f.root, "app/models.py", "VALUE = 3\n", "feat(app): three");
    f.recordMilestone([{ test: "true" }, { test: "true", deps: [1] }], [1]);

    const result = await f.append(landingDone(1, two));

    assert.deepEqual(result, [0, "DONE-1 WO-2\nconflict WO-1 → WO-2 git-manager\n", ""]);
    assert.deepEqual([f.head(), f.trackedChanges(), f.pickInProgress()], [three, "", false]);
    const book = parseBook(f.readBook()).entries.map((entry) => `${entry.id} ${entry.title}`);
    assert.deepEqual(book.slice(3), ["DONE-1 Work done", "WO-2 Land conflict WO-1"]);
    const [, read, work = ""] = scriptEntries(f.readBook())[0] ?? [];
    assert.equal(read, `DONE-1; ${PACKETS_DIR}/task-1.md`);
    assert.equal(work.startsWith(`conflict flow/${SLUG}-WO-1: cherry-pick `), true, work);
  });

  test("git error records an error WO", async () => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    const sha = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    f.recordMilestone([{ test: "true" }], [1]);
    git(f.root, "checkout", "--quiet", "-b", "other");

    const result = await f.append(landingDone(1, sha));

    const reason = `main tree is on other, flow branch is ${FLOW_BRANCH}`;
    const line = `error WO-1 → WO-2 git-manager: ${reason}\n`;
    assert.deepEqual(result, [0, `DONE-1 WO-2\n${line}`, ""]);
    assert.equal(f.head(), f.baseSha);
    assert.deepEqual(scriptEntries(f.readBook()), [
      [
        "WO-2 Land error WO-1",
        `DONE-1; ${PACKETS_DIR}/task-1.md`,
        `error flow/${SLUG}-WO-1: ${reason}`,
      ],
    ]);
  });

  test("red Test opens a fix WO", async () => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    const sha = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    const failing = `test -f app/${"absent-".repeat(12)}module.py`;
    f.recordMilestone([{ test: failing }], [1]);

    const [code, out] = await f.append(landingDone(1, sha));

    const landed = `landed WO-1 ${sha} (ff) · tests red · ${LOCK_HOLD_MASK}\n`;
    assert.deepEqual([code, lockHoldMasked(out)], [0, `DONE-1 DEC-3 WO-2\n${landed}`]);
    assert.equal(f.head(), sha);
    const [landing = [], fix] = scriptEntries(f.readBook());
    const [title, decision, why = ""] = landing;
    assert.deepEqual(
      [title, decision],
      ["DEC-3 Landed WO-1", `landed WO-1 · ${sha} (ff) · tasks 1 · tests red`],
    );
    const tested = `DONE-1 closes WO-1 · tested on ${sha} · \`test -f app/absent-`;
    assert.equal(why.startsWith(tested), true, why);
    assert.equal(why.endsWith(` · log ${f.testLog("WO-1")}`), true, why);
    assert.deepEqual(fix, [
      "WO-2 Fix Task 1: red",
      `DEC-3; ${PACKETS_DIR}/task-1.md`,
      `fix per DEC-3, TDD, commit · Project ${f.worktree("WO-2")} · branch flow/${SLUG}-WO-2`,
    ]);
    assert.deepEqual(f.trialLeftovers(), []);
  });

  test("a red that needs no change closes without a commit and retests", async () => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    const built = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    git(f.root, "merge", "--ff-only", "--quiet", `flow/${SLUG}-WO-1`);
    await f.flow("open", "WO-2");
    f.recordMilestone(
      [{ test: "test -f app/export.py" }],
      [1],
      [
        closingDone(1, 1, built),
        testedLanding(3, 1, 1, built, "red"),
        redFixWorkOrder(2, "DEC-3", f.worktree("WO-2")),
      ],
    );

    const [code, out, err] = await f.append(landingDone(2, "flaky red, retest only"));

    const landed = `landed WO-2 nothing (nothing) · tests green · ${LOCK_HOLD_MASK}\n`;
    assert.deepEqual([code, lockHoldMasked(out), err], [0, `DONE-2 DEC-4 WO-3\n${landed}`, ""]);
    const [landing, next] = scriptEntries(f.readBook());
    assert.deepEqual(landing, [
      "DEC-4 Landed WO-2",
      "landed WO-2 · nothing (nothing) · tasks 1 · tests green",
      `DONE-2 closes WO-2 · tested on ${built} · log ${f.testLog("WO-2")}`,
    ]);
    assert.equal(next?.[0], `WO-3 Full suite ${MILESTONE_PLAN}`);
  });

  test("append retry records already", async () => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    const tip = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    commitFile(f.root, "app/other.py", "ON = 1\n", "feat(other): add");
    git(f.root, "cherry-pick", tip);
    const picked = f.head();
    f.recordMilestone([{ test: "test -f app/other.py && test -f app/export.py" }], [1]);

    const [code, out] = await f.append(landingDone(1, tip));

    const landed = `landed WO-1 ${picked} (already) · tests green · ${LOCK_HOLD_MASK}`;
    assert.deepEqual([code, lockHoldMasked(out).split("\n")[1]], [0, landed]);
    assert.deepEqual([f.head(), f.pickInProgress()], [picked, false]);
    const titles = scriptEntries(f.readBook()).map(([title]) => title);
    assert.deepEqual(titles, ["DEC-3 Landed WO-1", `WO-2 Full suite ${MILESTONE_PLAN}`]);
  });

  test("edited Test line after baseline is red unrun", async () => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    const sha = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    f.recordMilestone([{ test: "true" }], [1]);
    const packet = join(dirname(f.bookPath), PACKETS_DIR, "task-1.md");
    writeFileSync(packet, packetOf(`touch ${f.marker}`));

    const [code, out] = await f.append(landingDone(1, sha));

    const landed = `landed WO-1 ${sha} (ff) · tests red · ${LOCK_HOLD_MASK}`;
    assert.deepEqual([code, lockHoldMasked(out).split("\n")[1]], [0, landed]);
    const unrun = `not run: Test lines changed since ${BASELINE_ID}`;
    assert.deepEqual(scriptEntries(f.readBook())[0], [
      "DEC-3 Landed WO-1",
      `landed WO-1 · ${sha} (ff) · tasks 1 · tests red`,
      `DONE-1 closes WO-1 · tested on ${sha} · ${unrun}`,
    ]);
    assert.equal(existsSync(f.marker), false);
  });

  test("a trial that cannot start is red unrun", async () => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    const sha = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    f.recordMilestone([{ test: `touch ${f.marker}` }], [1]);
    const outside = join(f.base, "outside");
    mkdirSync(outside);
    symlinkSync(outside, f.scratch());

    const [code, out] = await f.append(landingDone(1, sha));

    const landed = `landed WO-1 ${sha} (ff) · tests red · ${LOCK_HOLD_MASK}`;
    assert.deepEqual([code, lockHoldMasked(out).split("\n")[1]], [0, landed]);
    const why = scriptEntries(f.readBook())[0]?.[2] ?? "";
    const unrun = `DONE-1 closes WO-1 · tested on ${sha} · not run: scratch path `;
    assert.equal(why.startsWith(unrun), true, why);
    assert.deepEqual([existsSync(f.marker), readdirSync(outside)], [false, []]);
  });

  test("deadline bounds the tests", async (t) => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    const sha = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    f.recordMilestone([{ test: "sleep 30" }], [1]);
    const limits = { testRunLimitMs: 420_000, appendDeadlineMs: 95_000, maxOpened: 5 };
    const startedAt = performance.now();

    const [code, out] = await appendDraft(
      f.bookPath,
      landingDone(1, sha),
      FIXED_NOW,
      f.root,
      limits,
    );

    const wallMs = performance.now() - startedAt;
    const landed = `landed WO-1 ${sha} (ff) · tests red · ${LOCK_HOLD_MASK}`;
    assert.deepEqual([code, lockHoldMasked(out).split("\n")[1]], [0, landed]);
    assert.equal(f.head(), sha);
    const why = scriptEntries(f.readBook())[0]?.[2] ?? "";
    assert.match(
      why,
      /^DONE-1 closes WO-1 · tested on [0-9a-f]{7} · timed out after [\d.]+ s · log /u,
    );
    assert.equal(wallMs < DEADLINE_WALL_BUDGET_MS, true, `${Math.round(wallMs)} ms`);
    t.diagnostic(
      `deadline bounds the tests: wall ${Math.round(wallMs)} ms · ${out.split("\n")[1]}`,
    );
  });

  test("the Test run limit caps the tests inside a long deadline", async () => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    const sha = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    f.recordMilestone([{ test: "sleep 30" }], [1]);
    const limits = { testRunLimitMs: 2_000, appendDeadlineMs: 540_000, maxOpened: 5 };

    const [code, out] = await appendDraft(
      f.bookPath,
      landingDone(1, sha),
      FIXED_NOW,
      f.root,
      limits,
    );

    const landed = `landed WO-1 ${sha} (ff) · tests red · ${LOCK_HOLD_MASK}`;
    assert.deepEqual([code, lockHoldMasked(out).split("\n")[1]], [0, landed]);
    const why = scriptEntries(f.readBook())[0]?.[2] ?? "";
    assert.match(why, /^DONE-1 closes WO-1 · tested on [0-9a-f]{7} · timed out after 2 s · log /u);
  });

  test("append out of time before the lock writes nothing", async () => {
    const f = new LandingFixture();
    const before = f.startWaveBook();
    const limits = { testRunLimitMs: 420_000, appendDeadlineMs: 30_000, maxOpened: 5 };

    const appended = appendDraft(
      f.bookPath,
      waveDraft(f.worktree("WO-a")),
      FIXED_NOW,
      f.root,
      limits,
    );

    await assert.rejects(appended, { name: "FlowError", message: "append deadline" });
    assert.deepEqual([f.readBook(), f.worktreeCount()], [before, 1]);
  });

  test("book swapped mid-land writes nothing", async () => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    const sha = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    f.recordOpened(1);
    const book = f.readBook();
    const decoy = join(f.base, "decoy.md");
    writeFileSync(decoy, book);
    const hook = join(f.root, ".git", "hooks", "post-merge");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\nrm "${f.bookPath}"\nln -s "${decoy}" "${f.bookPath}"\n`);
    chmodSync(hook, 0o755);

    const swapped = await f.append(landingDone(1, sha));

    assert.deepEqual(swapped, [2, "", `error: book swapped during append: ${f.bookPath}\n`]);
    assert.deepEqual([isSymlink(f.bookPath), readFileSync(decoy, "utf8")], [true, book]);

    unlinkSync(hook);
    unlinkSync(f.bookPath);
    f.writeBook(book);
    const [code, out] = await f.append(landingDone(1, sha));

    const recorded = `landed WO-1 ${sha} (already) · tests none · ${LOCK_HOLD_MASK}`;
    assert.deepEqual([code, lockHoldMasked(out).split("\n")[1]], [0, recorded]);
    assert.equal(f.head(), sha);
  });

  test("DONE with a foreign sha lands nothing", async () => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    await f.flow("open", "WO-2");
    const peer = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    const own = commitFile(f.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add");
    const before = f.recordMilestone([{ test: `touch ${f.marker}` }, { test: "true" }], [1, 2]);

    const result = await f.append(landingDone(1, own));

    assert.deepEqual(result, [1, `DONE-1 Evidence lacks flow/${SLUG}-WO-1 tip ${peer}\n`, ""]);
    assert.deepEqual([f.head(), f.readBook()], [f.baseSha, before]);
    assert.equal(existsSync(f.marker), false);
  });

  test("DONE on a peer's empty task WO is refused", async () => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    const before = f.recordMilestone([{ test: "true" }, { test: "true", deps: [1] }], [1]);

    const result = await f.append(landingDone(1, "typo of a peer"));

    assert.deepEqual(result, [1, `flow/${SLUG}-WO-1 has no commits\n`, ""]);
    assert.deepEqual([f.readBook(), f.worktreeCount()], [before, 2]);
  });

  test("planner work order without a passed design review is refused", async () => {
    const f = new LandingFixture();
    const design =
      "## WO-1 · 2026-10-01 09:00 · dispatcher → architect · Design export\n" +
      "- Read: prd.md\n- Do: technical-design.md\n- Done when: TD written";
    const before = `${BOOK_HEADER}\n${design}\n`;
    f.writeBook(before);
    const designed = (assignee: string, result: string) =>
      "## DONE-a · architect · TD written\n" +
      `- Closes: WO-1\n- Result: ${result}\n- Evidence: TD §1\n- Next: WO-a\n\n` +
      `## WO-a · architect → ${assignee} · Continue\n` +
      "- Read: technical-design.md\n- Do: next step\n- Done when: step done\n";
    const reviewed =
      "## DONE-a · code-reviewer · TD reviewed\n" +
      "- Closes: WO-2\n- Result: TD PASS · facts 4, wrong 0\n- Evidence: td-review.md\n" +
      "- Next: WO-a\n\n" +
      "## WO-a · code-reviewer → planner · Plan export\n" +
      "- Read: technical-design.md\n- Do: plan + packets\n- Done when: gate open\n";
    const refusal = "WO-2 (architect) planner needs a passed TD review";

    const [code, out, err] = await f.append(designed("planner", "TD"));

    assert.deepEqual([code, out.replace(/^line \d+: /u, ""), err], [1, `${refusal}\n`, ""]);
    assert.equal(f.readBook(), before);
    assert.deepEqual(await f.append(designed("code-reviewer", "TD")), [0, "DONE-1 WO-2\n", ""]);
    assert.deepEqual(await f.append(reviewed), [0, "DONE-2 WO-3\n", ""]);
  });

  test("planner gate with a coverage gap is refused", async () => {
    const f = new LandingFixture();
    f.writeMilestone([{ test: "true" }]);
    const prd = join(dirname(f.bookPath), MILESTONE_PRD);
    writeFileSync(prd, "# PRD\n\n### FR-1 Export\n\n### FR-2 Import\n");
    const planning =
      "## WO-1 · 2026-10-01 09:00 · dispatcher → planner · Plan M9\n" +
      "- Read: prd-M9.md\n- Do: plan + packets\n- Done when: gate open";
    const before = `${BOOK_HEADER}\n${planning}\n`;
    f.writeBook(before);
    const gate =
      "## DONE-a · planner · Plan M9 done\n" +
      "- Closes: WO-1\n- Result: plan + packets\n- Evidence: 1 task\n- Next: WO-a\n\n" +
      "## WO-a · planner → user · Gate plan M9\n" +
      `- Read: ${MILESTONE_PLAN}\n- Do: approve → git-manager · amend → planner\n` +
      "- Done when: approved\n";

    const refused = await f.append(gate);

    assert.deepEqual(refused, [1, `${MILESTONE_PLAN} Coverage: FR-2 has no task\n`, ""]);
    assert.equal(f.readBook(), before);

    writeFileSync(prd, "# PRD\n\n### FR-1 Export\n");

    assert.deepEqual(await f.append(gate), [0, "DONE-1 WO-2\n", ""]);
  });

  test("baseline pins the Test digest and opens ready tasks", async () => {
    const f = new LandingFixture();
    const independent = Array.from({ length: 6 }, () => ({ test: "true" }));
    const tasks = [...independent, { test: "true", deps: [1] }];
    f.writeMilestone(tasks);
    const before = f.readBook();
    const digest = testsDigest(tasks);

    const unpinned = await f.append(milestoneBaselineDraft("00000000"));

    const expected = `baseline ${MILESTONE_PLAN}: tests ${digest} expected\n`;
    assert.deepEqual(unpinned, [1, expected, ""]);
    assert.deepEqual([f.readBook(), f.worktreeCount()], [before, 1]);

    const pinned = await f.append(milestoneBaselineDraft(digest));

    assert.deepEqual(pinned, [0, "DEC-2 WO-1 WO-2 WO-3 WO-4 WO-5\n", ""]);
    const opened = scriptEntries(f.readBook()).map(([title]) => title);
    assert.deepEqual(
      opened,
      [1, 2, 3, 4, 5].map((task) => `WO-${task} Task ${task}: Step ${task}`),
    );
    assert.equal(f.worktreeCount(), 6);
  });

  test("baseline under a long root opens its task WO", async () => {
    const longBase = join(tempDir(SHORT_TEMP_PARENT), "nested-directory/".repeat(LONG_ROOT_DEPTH));
    mkdirSync(longBase, { recursive: true });
    const f = new LandingFixture(longBase);
    const tasks = [{ test: "true" }];
    f.writeMilestone(tasks);

    const result = await f.append(milestoneBaselineDraft(testsDigest(tasks)));

    assert.deepEqual(result, [0, "DEC-2 WO-1\n", ""]);
    const [, , work = ""] = scriptEntries(f.readBook())[0] ?? [];
    assert.equal(
      work,
      `impl per packet, TDD, commit · Project ${f.worktree("WO-1")} · branch flow/${SLUG}-WO-1`,
    );
    assert.ok(work.length > LINE_CHAR_CAP, String(work.length));
    assert.deepEqual(nodeBook(f, "check", f.bookPath), [0, "ok\n", ""]);
  });

  test("a plan that is a pipe fails the append instead of holding the lock", () => {
    const f = new LandingFixture();
    const before = f.recordMilestone([{ test: "true" }], []);
    const plan = join(dirname(f.bookPath), MILESTONE_PLAN);
    unlinkSync(plan);
    execFileSync("mkfifo", [plan]);
    const note =
      "## DEC-a · dispatcher · Note\n- Decision: note\n- Why: recorded\n- By: user\n- Answers: none\n";
    const draft = join(f.base, "note.md");
    writeFileSync(draft, note);

    const { status, stderr } = spawnSync(
      process.execPath,
      [FLOW_SCRIPT, "append", f.bookPath, draft],
      {
        cwd: f.root,
        encoding: "utf8",
        timeout: PIPE_PLAN_TIMEOUT_MS,
      },
    );

    const refusal = `error: plan of record ${MILESTONE_PLAN} unreadable (not-regular)\n`;
    assert.deepEqual([status, stderr], [2, refusal]);
    assert.equal(f.readBook(), before);
  });

  test("in-session land runs Test cmds", async () => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    const sha = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    const tasks = [{ test: `touch ${f.marker}` }, { test: "true", deps: [1] }];
    f.recordMilestone(tasks, [1], [closingDone(1, 1, sha)]);

    const [code, out, err] = await f.flow("land", "WO-1", IN_SESSION);

    const landed = `landed WO-1 ${sha} (ff) · tests green · ${LOCK_HOLD_MASK}\n`;
    assert.deepEqual([code, lockHoldMasked(out), err], [0, landed, ""]);
    assert.deepEqual([f.head(), existsSync(f.marker)], [sha, true]);
    assert.deepEqual(scriptEntries(f.readBook()), [
      [
        "DEC-3 Landed WO-1",
        `landed WO-1 · ${sha} (ff) · tasks 1 · tests green`,
        `DONE-1 closes WO-1 · tested on ${sha} · log ${f.testLog("WO-1")}`,
      ],
      [
        "WO-2 Task 2: Step 2",
        `${PACKETS_DIR}/task-2.md; ${BASELINE_ID}`,
        `impl per packet, TDD, commit · Project ${f.worktree("WO-2")} · branch flow/${SLUG}-WO-2`,
      ],
    ]);
    assert.equal(git(f.worktree("WO-2"), "rev-parse", "--abbrev-ref", "HEAD"), `flow/${SLUG}-WO-2`);
    assert.deepEqual(f.trialLeftovers(), []);
  });

  test("bare land never runs a pinned Test cmd", async () => {
    const f = new LandingFixture();
    await f.flow("open", "WO-1");
    const sha = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    const tasks = [{ test: `touch ${f.marker}` }, { test: "true", deps: [1] }];
    const before = f.recordMilestone(tasks, [1], [closingDone(1, 1, sha)]);

    const [code, out] = await f.flow("land", "WO-1");

    assert.deepEqual([code, lockHoldMasked(out)], [0, landedLine("WO-1", `${sha} (ff)`)]);
    assert.equal(existsSync(f.marker), false);
    assert.equal(f.readBook(), before + landedEntry(3, "WO-1", "DONE-1", `${sha} (ff) · tasks 1`));
    assert.deepEqual([f.worktreeCount(), existsSync(f.scratch())], [2, false]);
  });
});

const BUILD_PHASE_TIMEOUT_MS = 120_000;

function fullSuiteDone(workOrder: number): string {
  return (
    "## DONE-a · git-manager · Full suite done\n" +
    `- Closes: WO-${workOrder}\n` +
    "- Result: full suite green\n" +
    "- Evidence: DEC-a\n" +
    "- Next: none\n\n" +
    `## DEC-a · git-manager · Full suite ${MILESTONE_PLAN}\n` +
    `- Decision: full suite ${MILESTONE_PLAN} · 0 new\n` +
    "- Why: suite green\n" +
    "- By: git-manager\n" +
    "- Answers: none\n"
  );
}

function milestoneBaselineDraft(digest: string): string {
  return (
    "## DEC-a · git-manager · Baseline M9\n" +
    `- Decision: baseline ${MILESTONE_PLAN} · tests ${digest} · unit: none\n` +
    "- Why: suite green\n- By: git-manager\n- Answers: none\n"
  );
}

function flowWorkOrders(book: string): readonly string[] {
  return parseBook(book)
    .entries.filter((entry) => entry.kind === "WO" && entry.author === "flow")
    .map((entry) => `${entry.id} ${entry.assignee} · ${entry.title}`);
}

describe("build phase", () => {
  test("build phase runs baseline to audit", { timeout: BUILD_PHASE_TIMEOUT_MS }, async () => {
    const f = new LandingFixture();
    const owned = { test: "true", qa: "own" };
    const tasks = [owned, { ...owned, deps: [1] }, owned];
    f.writeMilestone(tasks);
    writeFileSync(join(dirname(f.bookPath), MILESTONE_PRD), "# PRD\n\n### FR-1 Export\n");
    const appended = async (draft: string): Promise<string> => {
      const [code, out, err] = await f.append(draft);
      assert.deepEqual([code, err], [0, ""], out);
      return out.split("\n")[0] ?? "";
    };
    const built = (workOrder: number, file: string): Promise<string> => {
      const worktree = f.worktree(`WO-${workOrder}`);
      return appended(landingDone(workOrder, commitFile(worktree, file, "ON = 1\n", "feat: add")));
    };
    const verified = (workOrder: number, task: number): Promise<string> =>
      appended(landingDone(workOrder, "checked", "qa-verifier", `Task ${task} PASS`));
    const appends = [
      await appended(milestoneBaselineDraft(testsDigest(tasks))),
      await built(2, "app/c.py"),
      await built(1, "app/a.py"),
      await verified(3, 3),
      await verified(4, 1),
      await built(5, "app/b.py"),
      await verified(6, 2),
      await appended(fullSuiteDone(7)),
    ];
    const book = f.readBook();
    const relanded = await f.flow("land", "WO-1", IN_SESSION);

    assert.deepEqual(appends, [
      "DEC-2 WO-1 WO-2",
      "DONE-1 DEC-3 WO-3",
      "DONE-2 DEC-4 WO-4 WO-5",
      "DONE-3 DEC-5",
      "DONE-4 DEC-6",
      "DONE-5 DEC-7 WO-6",
      "DONE-6 DEC-8 WO-7",
      "DONE-7 DEC-9 WO-8",
    ]);
    assert.deepEqual(flowWorkOrders(book), [
      "WO-1 engineer · Task 1: Step 1",
      "WO-2 engineer · Task 3: Step 3",
      "WO-3 qa-verifier · QA Task 3",
      "WO-4 qa-verifier · QA Task 1",
      "WO-5 engineer · Task 2: Step 2",
      "WO-6 qa-verifier · QA Task 2",
      `WO-7 git-manager · Full suite ${MILESTONE_PLAN}`,
      "WO-8 compliance-auditor · Audit M9",
    ]);
    assert.deepEqual(relanded, [0, "already recorded WO-1\n", ""]);
    assert.equal(f.readBook(), book);
    assert.deepEqual(nodeBook(f, "check", f.bookPath), [0, "ok\n", ""]);
  });

  test("integrate WO landing carries a conflicting task to audit", async () => {
    const f = new LandingFixture();
    const tasks = [{ test: "true" }];
    f.writeMilestone(tasks);
    writeFileSync(join(dirname(f.bookPath), MILESTONE_PRD), "# PRD\n\n### FR-1 Export\n");
    const appended = async (draft: string): Promise<string> => {
      const [code, out, err] = await f.append(draft);
      assert.deepEqual([code, err], [0, ""], out);
      return out.split("\n")[0] ?? "";
    };
    const integrateDraft =
      "## DONE-a · git-manager · Conflict WO-1\n" +
      "- Closes: WO-2\n- Result: integrate WO opened\n- Evidence: DONE-1\n- Next: WO-a\n\n" +
      "## WO-a · git-manager → engineer · Integrate WO-1\n" +
      `- Read: ${PACKETS_DIR}/task-1.md\n` +
      `- Do: integrate flow/${SLUG}-WO-1 · Project ${f.worktree("WO-a")} · branch flow/${SLUG}-WO-a\n` +
      "- Done when: packet Test line green\n";

    await appended(milestoneBaselineDraft(testsDigest(tasks)));
    commitFile(f.worktree("WO-1"), "app/models.py", "VALUE = 2\n", "feat(app): two");
    commitFile(f.root, "app/models.py", "VALUE = 3\n", "feat(app): three");
    const appends = [
      await appended(landingDone(1, git(f.worktree("WO-1"), "rev-parse", "--short", "HEAD"))),
      await appended(integrateDraft),
    ];
    const merged = commitFile(
      f.worktree("WO-3"),
      "app/models.py",
      "VALUE = 5\n",
      "feat(app): five",
    );
    appends.push(await appended(landingDone(3, merged)), await appended(fullSuiteDone(4)));

    assert.deepEqual(appends, [
      "DONE-1 WO-2",
      "DONE-2 WO-3",
      "DONE-3 DEC-3 WO-4",
      "DONE-4 DEC-4 WO-5",
    ]);
    assert.deepEqual(flowWorkOrders(f.readBook()).slice(-2), [
      `WO-4 git-manager · Full suite ${MILESTONE_PLAN}`,
      "WO-5 compliance-auditor · Audit M9",
    ]);
    assert.equal(f.head(), merged);
    assert.deepEqual(nodeBook(f, "check", f.bookPath), [0, "ok\n", ""]);
  });
});

async function spawnedExit(args: readonly string[], cwd?: string): Promise<number | null> {
  const child = spawn(process.execPath, args, { cwd, stdio: "ignore" });
  const [code] = await once(child, "exit");
  return typeof code === "number" ? code : null;
}

function nodeFlow(f: GitFlowFixture, ...args: string[]): FlowRun {
  const { status, stdout, stderr } = runNode(FLOW_SCRIPT, args, { cwd: f.root });
  return [status ?? -1, stdout, stderr];
}

function nodeBook(f: GitFlowFixture, ...args: string[]): FlowRun {
  const { status, stdout, stderr } = runNode(BOOK_SCRIPT, args, { cwd: f.root });
  return [status ?? -1, stdout, stderr];
}

function writeDraft(f: GitFlowFixture, name: string, draft: string): string {
  const draftPath = join(f.base, name);
  writeFileSync(draftPath, draft);
  return draftPath;
}

function openWaveThroughNode(f: GitFlowFixture): void {
  f.writeBook(`${BOOK_HEADER}\n${BASELINE_WORK_ORDER}\n`);
  const wave = writeDraft(f, "wave.md", waveDraft(f.worktree("WO-a")));
  assert.deepEqual(nodeFlow(f, "append", f.bookPath, wave), [0, "DONE-1 WO-2\n", ""]);
}

describe("end to end", () => {
  test("end to end", async () => {
    const f = new GitFlowFixture();
    openWaveThroughNode(f);
    const sha = commitFile(f.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat(export): add");
    const finished = writeDraft(f, "finished.md", finishedTaskDraft(2, sha));

    const [code, out, err] = nodeFlow(f, "append", f.bookPath, finished);
    const again = nodeFlow(f, "land", f.bookPath, "WO-2");

    const landed = `DONE-2 WO-3 DEC-1 WO-4\n${landedLine("WO-2", `${sha} (ff)`)}`;
    assert.deepEqual([code, lockHoldMasked(out), err], [0, landed, ""]);
    assert.deepEqual(again, [0, "already recorded WO-2\n", ""]);
    assert.equal(f.head(), sha);
    const [nextCode, nextOut] = nodeBook(f, "next", f.bookPath);
    assert.deepEqual([nextCode, nextOut.split(" ")[0]], [0, "WO-3"]);
    assert.deepEqual(nodeBook(f, "check", f.bookPath), [0, "ok\n", ""]);
  });

  test("end to end conflict leg", async () => {
    const f = new GitFlowFixture();
    openWaveThroughNode(f);
    const two = commitFile(f.worktree("WO-2"), "app/models.py", "VALUE = 2\n", "feat(app): two");
    const tip = commitFile(f.root, "app/models.py", "VALUE = 3\n", "feat(app): three");
    nodeFlow(f, "append", f.bookPath, writeDraft(f, "finished.md", finishedTaskDraft(2, two)));

    const result = nodeFlow(f, "land", f.bookPath, "WO-2");

    const conflict = `conflict → owner: integrate flow/${SLUG}-WO-2 onto ${FLOW_BRANCH}\n`;
    assert.deepEqual(result, [1, conflict, ""]);
    assert.deepEqual([f.head(), f.trackedChanges()], [tip, ""]);
  });
});

describe("cli", () => {
  test("exit codes", async () => {
    const f = new GitFlowFixture();
    openWaveThroughNode(f);
    const two = commitFile(f.worktree("WO-2"), "app/models.py", "VALUE = 2\n", "feat(app): two");
    commitFile(f.root, "app/models.py", "VALUE = 3\n", "feat(app): three");
    nodeFlow(f, "append", f.bookPath, writeDraft(f, "finished.md", finishedTaskDraft(2, two)));
    const cases: readonly [string, readonly string[], number][] = [
      ["land conflict", ["land", f.bookPath, "WO-2"], 1],
      ["unknown command", ["merge", f.bookPath, "WO-2"], 2],
      ["bad work order id", ["open", f.bookPath, "WO-x"], 2],
      ["missing book", ["open", join(f.base, "missing.md"), "WO-2"], 2],
    ];
    for (const [name, args, status] of cases) {
      const [code, , err] = nodeFlow(f, ...args);

      assert.equal(code, status, name);
      if (status === 2) assert.match(err, /^error: /u, name);
    }
  });

  test("git output over the buffer exits 2", async () => {
    const f = new GitFlowFixture();
    const floodBin = join(f.base, "flood-bin");
    mkdirSync(floodBin);
    writeFileSync(
      join(floodBin, "git"),
      `#!/bin/sh\nexec head -c ${GIT_OUTPUT_OVER_BUFFER_BYTES} /dev/zero\n`,
    );
    chmodSync(join(floodBin, "git"), 0o755);

    const flooded = await withEnv({ PATH: `${floodBin}:/usr/bin:/bin` }, () =>
      f.flow("open", "WO-1"),
    );

    const refusal = "error: git rev-parse --show-toplevel: output over 64 MiB\n";
    assert.deepEqual(flooded, [2, "", refusal]);
  });
});
