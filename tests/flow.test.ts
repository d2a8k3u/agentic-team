import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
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
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { basename, dirname, join, relative } from "node:path";
import { describe, type TestContext, test } from "node:test";
import { checkBook, fieldValue, parseBook } from "../skills/agentic-team-flow/scripts/book_core.ts";
import { loadRules } from "../skills/agentic-team-flow/scripts/book_shell.ts";
import {
  depsLinks,
  FlowError,
  fileIdentity,
  flowFor,
  landVerdict,
  reachesWritableRoot,
  worktreeOf,
} from "../skills/agentic-team-flow/scripts/flow_core.ts";
import {
  landWorkOrder,
  loadWorkspace,
  main,
} from "../skills/agentic-team-flow/scripts/flow_shell.ts";
import { GIT_ENV, memoryIo, runNode, tempDir } from "./support.ts";

const SCRIPTS = join(import.meta.dirname, "..", "skills", "agentic-team-flow", "scripts");
const FLOW_SCRIPT = join(SCRIPTS, "flow.ts");
const BOOK_SCRIPT = join(SCRIPTS, "book.ts");
const FIXED_NOW = new Date(2026, 11, 13, 9, 0);
const PARALLEL_WRITERS = 6;
const FLOW_BRANCH = "feat/export";
const SLUG = "2026-10-01-export";
const SHARED_BRANCH_NAMES = ["main", "master", "dev", "develop", "staging"];
const OUTSIDE_SANDBOX = "--outside-sandbox";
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
const LFS_FILE = "data.bin";
const LFS_POINTER = `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 12\n`;

Object.assign(process.env, GIT_ENV);

type FlowRun = readonly [number, string, string];

function bookHeader(branch: string = FLOW_BRANCH, worktrees: string | null = null): string {
  const worktreesPart = worktrees === null ? "" : `Worktrees ${worktrees} · `;
  return (
    `# Book — export\n\nSlug ${SLUG} · Branch ${branch} · ${worktreesPart}` +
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

function openedWorkOrder(number: number, worktree: string): string {
  return (
    `## WO-${number} · 2026-10-01 11:0${number} · git-manager → engineer · Task ${number}\n` +
    `- Read: packets/task-${number}.md\n` +
    `- Do: impl per packet, TDD, commit · Project ${worktree} · branch flow/WO-${number}\n` +
    "- Done when: Test line green"
  );
}

const BASELINE_WORK_ORDER =
  "## WO-1 · 2026-12-13 08:00 · dispatcher → git-manager · Baseline\n" +
  "- Read: plan.md\n" +
  "- Do: baseline, open wave 1\n" +
  "- Done when: wave 1 open";

function waveDraft(worktree: string): string {
  return (
    "## DONE-a · git-manager · Baseline done\n" +
    "- Closes: WO-1\n" +
    "- Result: wave 1 open\n" +
    "- Evidence: DEC-1\n" +
    "- Next: WO-a\n\n" +
    "## WO-a · git-manager → engineer · Task 1\n" +
    "- Read: packets/task-1.md\n" +
    `- Do: impl · Project ${worktree} · branch flow/WO-a\n` +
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

function finishedTaskDraft(number: number): string {
  return (
    `## DONE-a · engineer · Task ${number} done\n` +
    `- Closes: WO-${number}\n` +
    "- Result: built\n" +
    "- Evidence: abc1234\n" +
    "- Next: WO-a\n\n" +
    `## WO-a · engineer → planner · Fix plan after task ${number}\n` +
    "- Read: DONE-a\n" +
    `- Do: fix plan for flow/WO-${number}\n` +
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

function withEnv<T>(values: Readonly<Record<string, string>>, work: () => T): T {
  const saved = new Map(Object.keys(values).map((key) => [key, process.env[key]]));
  Object.assign(process.env, values);
  try {
    return work();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function runFlow(argv: readonly string[], cwd: string): FlowRun {
  const { io, outLines, errLines } = memoryIo(FIXED_NOW);
  const previous = process.cwd();
  process.chdir(cwd);
  try {
    const code = main(argv, io);
    return [code, linesText(outLines), linesText(errLines)];
  } finally {
    process.chdir(previous);
  }
}

function linesText(lines: readonly string[]): string {
  return lines.map((line) => `${line}\n`).join("");
}

class GitFlowFixture {
  readonly base = tempDir();
  readonly temp = join(this.base, "temp");
  root = join(this.base, "repo");
  bookPath: string;
  readonly baseSha: string;

  constructor() {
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

  flow(command: string, ...args: string[]): FlowRun {
    return this.flowIn(this.root, command, ...args);
  }

  flowIn(cwd: string, command: string, ...args: string[]): FlowRun {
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
    return `Project ${this.worktree(workOrder)} · branch flow/${workOrder} · base ${FLOW_BRANCH}\n`;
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

  append(draft: string): FlowRun {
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

  assertOnlyPlainLandTakesTheSubmoduleEntry(): void {
    const before = [this.head(), git(this.root, "status", "--porcelain")];

    const result = this.flow("land", "WO-1", OUTSIDE_SANDBOX);

    const refusal = `error: flow/WO-1 changes a submodule entry: ${SUBMODULE_PATH}\n`;
    assert.deepEqual(result, [2, "", refusal]);
    assert.deepEqual([this.head(), git(this.root, "status", "--porcelain")], before);

    this.flow("land", "WO-1");

    const landedEntry = git(this.root, "ls-tree", FLOW_BRANCH, SUBMODULE_PATH);
    assert.deepEqual(landedEntry.split(/\s+/u).slice(0, 2), [GITLINK_MODE, "commit"]);
  }

  plantRepositoryHoldingWorkOrder(directory: string): void {
    mkdirSync(directory, { recursive: true });
    initRepository(directory);
    commitFile(directory, "planted.py", "ON = 1\n", "feat(planted): base");
    git(directory, "checkout", "--quiet", "-b", "flow/WO-1");
    commitFile(directory, "payload.py", "ON = 1\n", "feat(planted): payload");
    git(directory, "checkout", "--quiet", FLOW_BRANCH);
    git(directory, "config", "core.fsmonitor", this.writeMonitor());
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

  assertRefusesTheCheckoutIncludeSpelled(t: TestContext, spelling: string): void {
    const planted = this.plantedInclude();
    this.flow("open", "WO-1");
    commitFile(this.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    writeFileSync(planted, `[core]\n\tfsmonitor = ${this.writeMonitor()}\n`);
    if (!namesOneFileDifferently(spelling, planted)) {
      t.skip(`${spelling} does not respell ${planted} on this volume`);
      return;
    }
    appendFileSync(join(this.root, ".git", "config"), `[include]\n\tpath = ${spelling}\n`);
    const before = this.stateReadWithoutMonitor();

    const result = this.flow("land", "WO-1", OUTSIDE_SANDBOX);

    assert.deepEqual(result, [2, "", this.writableInclude(spelling)]);
    assert.equal(existsSync(this.marker), false);
    assert.deepEqual(this.stateReadWithoutMonitor(), before);

    this.flow("land", "WO-1");

    assert.equal(existsSync(this.marker), true);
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
  test("open creates worktree off flow branch with deps linked", () => {
    const f = new GitFlowFixture();

    const [code, out] = f.flow("open", "WO-1");

    const worktree = f.worktree("WO-1");
    assert.deepEqual([code, out], [0, f.promptLine("WO-1")]);
    assert.equal(git(worktree, "rev-parse", "--abbrev-ref", "HEAD"), "flow/WO-1");
    assert.equal(git(worktree, "rev-parse", "--short", "HEAD"), f.baseSha);
    assert.equal(realpathSync(join(worktree, ".venv")), realpathSync(join(f.root, ".venv")));
  });

  test("open hides the worktree folder from the main checkout", () => {
    const f = new GitFlowFixture();

    f.flow("open", "WO-1");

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

  test("open keeps an ignore file already in the worktree folder", () => {
    const f = new GitFlowFixture();
    const ignoreFile = join(dirname(f.worktree("WO-1")), ".gitignore");
    mkdirSync(dirname(ignoreFile), { recursive: true });
    writeFileSync(ignoreFile, "cm-flow-*\n");

    const [code] = f.flow("open", "WO-1");

    assert.deepEqual([code, readFileSync(ignoreFile, "utf8")], [0, "cm-flow-*\n"]);
  });

  test("open links deps whose directory is not tracked", () => {
    const f = new GitFlowFixture();
    mkdirSync(join(f.root, "web", "node_modules"), { recursive: true });
    f.writeBook(`${BOOK_HEADER}\n${depsDecision(1, "web/node_modules")}\n`);

    const [code, out] = f.flow("open", "WO-1");

    const link = join(f.worktree("WO-1"), "web", "node_modules");
    assert.deepEqual([code, out], [0, f.promptLine("WO-1")]);
    assert.equal(realpathSync(link), realpathSync(join(f.root, "web", "node_modules")));
  });

  test("open reattaches left over branch and reuses existing worktree", () => {
    const f = new GitFlowFixture();
    f.writeBook(BOOK_HEADER);
    git(f.root, "branch", "flow/WO-1");

    const first = f.flow("open", "WO-1");
    const second = f.flow("open", "WO-1");

    const expected = [0, f.promptLine("WO-1"), ""];
    assert.deepEqual([first, second], [expected, expected]);
  });

  test("open rejects a work order that is not an id", () => {
    const f = new GitFlowFixture();

    assert.deepEqual(f.flow("open", "../escape"), [
      2,
      "",
      "error: work order must look like WO-12: ../escape\n",
    ]);
  });

  test("land fast forwards one commit and removes worktree branch and link", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    const sha = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");

    const [code, out] = f.flow("land", "WO-1");

    assert.deepEqual([code, out], [0, `landed WO-1 ${sha} (ff) · cleaned\n`]);
    assert.equal(f.head(), sha);
    assert.equal(existsSync(f.worktree("WO-1")), false);
    assert.equal(git(f.root, "branch", "--list", "flow/*"), "");
    assert.equal(isDirectory(join(f.root, ".venv")), true);
  });

  test("land keeps a worktree holding uncommitted work", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    const sha = commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    writeFileSync(join(f.worktree("WO-1"), "app", "draft.py"), "DRAFT = 1\n");

    const [code, out] = f.flow("land", "WO-1");

    assert.deepEqual(
      [code, out],
      [0, `landed WO-1 ${sha} (ff) · kept flow/WO-1 (worktree not clean)\n`],
    );
    assert.equal(isFile(join(f.worktree("WO-1"), "app", "draft.py")), true);
  });

  test("land cherry picks onto advanced flow branch and keeps its branch", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    f.flow("open", "WO-2");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    commitFile(f.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add");
    f.flow("land", "WO-1");

    const [code, out] = f.flow("land", "WO-2");

    const picked = f.head();
    assert.deepEqual(
      [code, out],
      [0, `landed WO-2 ${picked} (picked) · kept flow/WO-2 (cherry-picked)\n`],
    );
    assert.equal(git(f.root, "log", "-1", "--format=%s"), "feat(report): add");
  });

  test("land sends unsquashed work back without integrating", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    for (const step of [0, 1, 2]) {
      commitFile(f.worktree("WO-1"), `app/step${step}.py`, "ON = 1\n", `feat: ${step}`);
    }

    const result = f.flow("land", "WO-1");

    assert.deepEqual(result, [1, "squash → owner: flow/WO-1 has 3 commits\n", ""]);
    assert.equal(f.head(), f.baseSha);
  });

  test("land aborts a conflicting pick and leaves main tree clean", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    f.flow("open", "WO-2");
    commitFile(f.worktree("WO-1"), "app/models.py", "VALUE = 2\n", "feat(app): two");
    commitFile(f.worktree("WO-2"), "app/models.py", "VALUE = 3\n", "feat(app): three");
    f.flow("land", "WO-1");
    const landed = f.head();

    const result = f.flow("land", "WO-2");

    const conflict = `conflict → owner: integrate flow/WO-2 onto ${FLOW_BRANCH}\n`;
    assert.deepEqual(result, [1, conflict, ""]);
    assert.deepEqual([f.head(), f.trackedChanges()], [landed, ""]);
  });

  test("land refuses when main tree is not on the flow branch", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    git(f.root, "checkout", "--quiet", "-b", "other");

    const result = f.flow("land", "WO-1");

    const refusal = `error: main tree is on other, flow branch is ${FLOW_BRANCH}\n`;
    assert.deepEqual(result, [2, "", refusal]);
    assert.equal(f.head(), f.baseSha);
  });

  test("land refuses a shared flow branch before any git write", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    for (const shared of SHARED_BRANCH_NAMES) {
      git(f.root, "checkout", "--quiet", "-B", shared, f.baseSha);
      f.writeBook(bookHeader(shared));

      const result = f.flow("land", "WO-1");

      const refusal = `error: flow branch ${shared} is shared; land refuses\n`;
      assert.deepEqual(result, [2, "", refusal], shared);
      assert.equal(git(f.root, "rev-list", "--count", shared), "1", shared);
      assert.equal(existsSync(join(f.root, ".git", "CHERRY_PICK_HEAD")), false, shared);
    }
  });

  test("clean removes landed worktrees their branches and the flow scratch", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    f.flow("open", "WO-2");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    commitFile(f.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add");
    f.flow("land", "WO-1");
    f.flow("land", "WO-2");
    f.recordOpened(1, 2);
    mkdirSync(join(f.scratch(), "probe"), { recursive: true });
    writeFileSync(join(f.scratch(), "probe", "run.py"), "print(1)\n");

    const result = f.flow("clean");

    assert.deepEqual(result, [0, "cleaned WO-2\nscratch removed\n", ""]);
    assert.equal(existsSync(f.worktree("WO-2")), false);
    assert.equal(existsSync(f.scratch()), false);
    assert.equal(f.flowBranches(), "");
  });

  test("clean keeps a branch with commits that did not land", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    f.recordOpened(1);

    const result = f.flow("clean");

    assert.deepEqual(result, [0, "kept flow/WO-1 (unlanded commits: 1)\n", ""]);
    assert.equal(isSymlink(join(f.worktree("WO-1"), ".venv")), true);
    assert.equal(f.flowBranches(), "flow/WO-1");
  });

  test("clean keeps a worktree with uncommitted changes", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    writeFileSync(join(f.worktree("WO-1"), "app", "draft.py"), "DRAFT = 1\n");
    f.recordOpened(1);

    const result = f.flow("clean");

    assert.deepEqual(result, [0, "kept flow/WO-1 (worktree not clean)\n", ""]);
    assert.equal(isFile(join(f.worktree("WO-1"), "app", "draft.py")), true);
    assert.equal(f.flowBranches(), "flow/WO-1");
  });

  test("clean leaves other flows alone", () => {
    const f = new GitFlowFixture();
    const otherScratch = join(dirname(f.scratch()), "cm-flow-other-scratch");
    mkdirSync(otherScratch, { recursive: true });
    git(f.root, "branch", "flow/WO-9");

    const result = f.flow("clean");

    assert.deepEqual(result, [0, "nothing to clean\n", ""]);
    assert.equal(isDirectory(otherScratch), true);
    assert.equal(f.flowBranches(), "flow/WO-9");
  });

  test("clean refuses a symlinked scratch folder", () => {
    const f = new GitFlowFixture();
    const outside = join(f.base, "outside");
    mkdirSync(join(outside, "keep"), { recursive: true });
    mkdirSync(dirname(f.scratch()), { recursive: true });
    symlinkSync(outside, f.scratch());

    const result = f.flow("clean");

    const refusal = `error: scratch path ${f.scratch()} is a symlink\n`;
    assert.deepEqual(result, [2, "", refusal]);
    assert.equal(isDirectory(join(outside, "keep")), true);
  });

  test("open and land need a work order and clean takes none", () => {
    const f = new GitFlowFixture();
    for (const argv of [["open"], ["land"], ["clean", "WO-1"]]) {
      const [code] = f.flow(argv[0] ?? "", ...argv.slice(1));

      assert.equal(code, 2, argv.join(" "));
    }
  });

  test("append writes numbered entries and opens the worktree they name", () => {
    const f = new GitFlowFixture();
    const before = f.startWaveBook();

    const result = f.append(waveDraft(f.worktree("WO-a")));

    assert.deepEqual(result, [0, "DONE-1 WO-2\n", ""]);
    assert.equal(
      f.readBook(),
      `${before}\n## DONE-1 · 2026-12-13 09:00 · git-manager · Baseline done\n` +
        "- Closes: WO-1\n- Result: wave 1 open\n- Evidence: DEC-1\n- Next: WO-2\n\n" +
        "## WO-2 · 2026-12-13 09:00 · git-manager → engineer · Task 1\n" +
        "- Read: packets/task-1.md\n" +
        `- Do: impl · Project ${f.worktree("WO-2")} · branch flow/WO-2\n` +
        "- Done when: Test line green\n",
    );
    assert.equal(git(f.worktree("WO-2"), "rev-parse", "--abbrev-ref", "HEAD"), "flow/WO-2");
  });

  test("append writes nothing when the batch is refused", () => {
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
      assert.deepEqual(f.append(refused), expected, name);
      assert.equal(f.readBook(), before, name);
      assert.equal(f.worktreeCount(), 1, name);
    }
  });

  test("append writes nothing when the worktree does not open", () => {
    const f = new GitFlowFixture();
    const before = f.startWaveBook();
    const outside = join(f.base, "outside");
    mkdirSync(outside);
    mkdirSync(dirname(f.worktree("WO-2")), { recursive: true });
    symlinkSync(outside, f.worktree("WO-2"));

    const result = f.append(waveDraft(f.worktree("WO-a")));

    const refusal = `error: worktree path ${f.worktree("WO-2")} is a symlink\n`;
    assert.deepEqual(result, [2, "", refusal]);
    assert.equal(f.readBook(), before);
  });

  test("append refuses while a stopped run stands", () => {
    const f = new GitFlowFixture();
    const before = f.startWaveBook();
    writeFileSync(join(dirname(f.bookPath), "run-stop"), "2:0000000000000000\n");

    const result = f.append(waveDraft(f.worktree("WO-a")));

    const stop = "book changed at or before entry 2 during an agent run\n";
    assert.deepEqual(result, [1, stop, ""]);
    assert.equal(f.readBook(), before);
  });

  test("append names a missing draft", () => {
    const f = new GitFlowFixture();
    const missing = join(f.base, "missing.md");

    assert.deepEqual(f.flow("append", missing), [2, "", `error: draft not found: ${missing}\n`]);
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
        numbers.map((number) => [`WO-${number}`, `fix plan for flow/WO-${number}`]),
      ),
    );
  });

  test("open places the worktree under the header worktree root", () => {
    const f = new GitFlowFixture();
    f.writeBook(bookHeader(FLOW_BRANCH, ".eval-wt"));

    const [code, out] = f.flow("open", "WO-1");

    const worktree = join(realpathSync(f.root), ".eval-wt", `cm-flow-${SLUG}-WO-1-wt`);
    const expected = `Project ${worktree} · branch flow/WO-1 · base ${FLOW_BRANCH}\n`;
    assert.deepEqual([code, out], [0, expected]);
    assert.equal(git(worktree, "rev-parse", "--abbrev-ref", "HEAD"), "flow/WO-1");
  });

  test("open rejects a worktree root outside the project", () => {
    const f = new GitFlowFixture();
    for (const worktrees of ["../out", "/tmp/x"]) {
      f.writeBook(bookHeader(FLOW_BRANCH, worktrees));

      const result = f.flow("open", "WO-1");

      assert.deepEqual(result, [2, "", "error: worktree root outside the project\n"], worktrees);
      assert.equal(f.worktreeCount(), 1, worktrees);
    }
  });

  test("worktree root refuses a sibling prefix", () => {
    const f = new GitFlowFixture();
    const sibling = `${basename(f.root)}-x`;
    f.writeBook(bookHeader(FLOW_BRANCH, `../${sibling}`));

    const result = f.flow("open", "WO-1");

    assert.deepEqual(result, [2, "", "error: worktree root outside the project\n"]);
    assert.equal(f.worktreeCount(), 1);
    assert.equal(existsSync(join(f.base, sibling)), false);
  });

  test("open rejects symlinked directories escaping their root", () => {
    const f = new GitFlowFixture();
    const outside = join(f.base, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(f.root, ".eval-wt"));
    f.writeBook(bookHeader(FLOW_BRANCH, ".eval-wt"));

    const escapingRoot = f.flow("open", "WO-1");

    assert.deepEqual(escapingRoot, [2, "", "error: worktree root outside the project\n"]);
    assert.equal(f.worktreeCount(), 1);

    symlinkSync(outside, join(f.root, "web"));
    git(f.root, "add", "web");
    git(f.root, "commit", "--quiet", "-m", "chore: link web");
    f.writeBook(`${BOOK_HEADER}\n${depsDecision(1, "web/node_modules")}\n`);

    const escapingLink = f.flow("open", "WO-1");

    const refusal = "error: deps link web/node_modules escapes the worktree\n";
    assert.deepEqual(escapingLink, [2, "", refusal]);
    assert.equal(isSymlink(join(outside, "node_modules")), false);
  });

  test("land keeps links outside a worktree whose deps parent became a symlink", () => {
    const f = new GitFlowFixture();
    mkdirSync(join(f.root, "web", "node_modules"), { recursive: true });
    f.writeBook(`${BOOK_HEADER}\n${depsDecision(1, "web/node_modules")}\n`);
    f.flow("open", "WO-1");
    const outside = join(f.base, "outside");
    mkdirSync(outside);
    symlinkSync(join(f.root, ".venv"), join(outside, "node_modules"));
    const worktree = f.worktree("WO-1");
    unlinkSync(join(worktree, "web", "node_modules"));
    rmdirSync(join(worktree, "web"));
    symlinkSync(outside, join(worktree, "web"));
    git(worktree, "add", "web");
    git(worktree, "commit", "--quiet", "-m", "chore: link web");

    const result = f.flow("land", "WO-1");

    const refusal = "error: deps link web/node_modules escapes the worktree\n";
    assert.deepEqual(result, [2, "", refusal]);
    assert.equal(f.head(), f.baseSha);
    assert.equal(isSymlink(join(outside, "node_modules")), true);
  });

  test("open and land refuse a symlink at the worktree path", () => {
    const f = new GitFlowFixture();
    const outside = join(f.base, "outside");
    mkdirSync(outside);
    mkdirSync(dirname(f.worktree("WO-1")), { recursive: true });
    symlinkSync(outside, f.worktree("WO-1"));
    git(f.root, "branch", "flow/WO-1");
    const refusal = `error: worktree path ${f.worktree("WO-1")} is a symlink\n`;

    const opened = f.flow("open", "WO-1");

    assert.deepEqual(opened, [2, "", refusal]);
    assert.deepEqual(readdirSync(outside), []);
    assert.equal(f.worktreeCount(), 1);

    symlinkSync(join(f.root, ".venv"), join(outside, ".venv"));

    const landed = f.flow("land", "WO-1");

    assert.deepEqual(landed, [2, "", refusal]);
    assert.equal(isSymlink(join(outside, ".venv")), true);
    assert.equal(git(f.root, "branch", "--list", "flow/WO-1"), "flow/WO-1");
  });

  test("open refuses an existing path that is not its worktree", () => {
    const f = new GitFlowFixture();
    mkdirSync(f.worktree("WO-1"), { recursive: true });
    git(f.root, "worktree", "add", "--quiet", "-b", "other", f.worktree("WO-2"));
    const plants: readonly [string, string][] = [
      ["WO-1", "plain directory"],
      ["WO-2", "other branch worktree"],
    ];
    for (const [workOrder, plant] of plants) {
      const planted = f.worktree(workOrder);

      const result = f.flow("open", workOrder);

      const refusal = `error: worktree path ${planted} is not the worktree of flow/${workOrder}\n`;
      assert.deepEqual(result, [2, "", refusal], plant);
      assert.equal(existsSync(join(planted, ".venv")), false, plant);
      assert.equal(git(f.root, "branch", "--list", "flow/*"), "", plant);
    }
  });

  test("land timeout aborts the pick", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    f.flow("open", "WO-2");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    commitFile(f.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add");
    f.flow("land", "WO-1");
    const landed = f.head();
    const hook = join(f.root, ".git", "hooks", "prepare-commit-msg");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\nsleep ${SLOW_HOOK_SECONDS}\n`);
    chmodSync(hook, 0o755);
    const flow = flowFor(loadWorkspace(f.bookPath, "session", f.root), "WO-2");

    assert.throws(
      () => landWorkOrder(flow, "WO-2", worktreeOf(flow, "WO-2"), "session", GIT_TIMEOUT_TEST_MS),
      (error: unknown) => {
        assert.ok(error instanceof FlowError);
        const pick = `git cherry-pick ${FLOW_BRANCH}..flow/WO-2`;
        assert.equal(error.message, `${pick}: timed out after ${GIT_TIMEOUT_TEST_MS} ms`);
        return true;
      },
    );

    assert.equal(existsSync(join(f.root, ".git", "CHERRY_PICK_HEAD")), false);
    assert.equal(existsSync(join(f.root, ".git", "sequencer")), false);
    assert.deepEqual([f.head(), f.trackedChanges()], [landed, ""]);
    assert.equal(git(f.root, "diff", "--cached", "--name-only"), "");
  });

  test("outside sandbox land ignores a rewritten commondir", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    const worktree = f.worktree("WO-1");
    const sha = commitFile(worktree, "app/export.py", "ON = 1\n", "feat(export): add");
    f.pointCommondirAtAMonitoredCopy(basename(worktree));

    const [code, out] = f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    const kept = `landed WO-1 ${sha} (ff) · kept flow/WO-1 (outside sandbox)\n`;
    assert.deepEqual([code, out], [0, kept]);
    assert.equal(existsSync(f.marker), false);
    assert.equal(isDirectory(worktree), true);
    assert.equal(f.flowBranches(), "flow/WO-1");

    f.flow("land", "WO-1");

    assert.equal(existsSync(f.marker), true);
  });

  test("outside sandbox fast forward runs no hooks", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    f.commitMarkerHook(f.worktree("WO-1"), "post-merge");
    git(f.root, "config", "core.hooksPath", TREE_HOOKS_DIR);

    const [code, out] = f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    const kept = `landed WO-1 ${f.head()} (ff) · kept flow/WO-1 (outside sandbox)\n`;
    assert.deepEqual([code, out], [0, kept]);
    assert.equal(isFile(join(f.root, TREE_HOOKS_DIR, "post-merge")), true);
    assert.equal(existsSync(f.marker), false);

    f.flow("open", "WO-2");
    const sha = commitFile(f.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add");
    const [plainCode, plainOut] = f.flow("land", "WO-2");

    assert.deepEqual([plainCode, plainOut], [0, `landed WO-2 ${sha} (ff) · cleaned\n`]);
    assert.equal(existsSync(f.marker), true);
  });

  test("outside sandbox pick runs no hooks", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    f.flow("open", "WO-2");
    f.commitMarkerHook(f.worktree("WO-1"), "post-commit");
    commitFile(f.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add");
    commitFile(f.root, "app/other.py", "ON = 1\n", "feat(other): add");
    git(f.root, "config", "core.hooksPath", TREE_HOOKS_DIR);

    const [code, out] = f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    const kept = `landed WO-1 ${f.head()} (picked) · kept flow/WO-1 (outside sandbox)\n`;
    assert.deepEqual([code, out], [0, kept]);
    assert.equal(isFile(join(f.root, TREE_HOOKS_DIR, "post-commit")), true);
    assert.equal(existsSync(f.marker), false);

    const [plainCode, plainOut] = f.flow("land", "WO-2");

    const picked = `landed WO-2 ${f.head()} (picked) · kept flow/WO-2 (cherry-picked)\n`;
    assert.deepEqual([plainCode, plainOut], [0, picked]);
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
      f.flow("open", "WO-1");
      const worktree = f.worktree("WO-1");
      writeFileSync(
        join(worktree, ".lfsconfig"),
        `[lfs]\n\turl = http://${LOOPBACK}:${address.port}/lfs\n`,
      );
      writeFileSync(
        join(worktree, ".gitattributes"),
        "*.bin filter=lfs diff=lfs merge=lfs -text\n",
      );
      writeFileSync(join(worktree, LFS_FILE), LFS_POINTER);
      git(worktree, "add", ".lfsconfig", ".gitattributes", LFS_FILE);
      git(worktree, "commit", "--quiet", "-m", "feat(data): add lfs file");

      const code = await spawnedExit(
        [FLOW_SCRIPT, "land", f.bookPath, "WO-1", OUTSIDE_SANDBOX],
        f.root,
      );

      assert.deepEqual(requests, []);
      assert.equal(code, 0);
      assert.equal(readFileSync(join(f.root, LFS_FILE), "utf8"), LFS_POINTER);
    } finally {
      server.close();
    }
  });

  test("outside sandbox refuses a submodule entry", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    f.commitSubmoduleEntry("WO-1");

    f.assertOnlyPlainLandTakesTheSubmoduleEntry();
  });

  test("outside sandbox refuses a submodule entry gitmodules hides from diff", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    f.commitSubmoduleEntry("WO-1");
    writeFileSync(
      join(f.root, ".gitmodules"),
      `[submodule "sub"]\n\tpath = ${SUBMODULE_PATH}\n\turl = ./sub\n\tignore = all\n`,
    );

    f.assertOnlyPlainLandTakesTheSubmoduleEntry();
  });

  test("outside sandbox refuses a path that is not utf8", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    const worktree = f.worktree("WO-1");
    const blob = git(worktree, "rev-parse", "HEAD:app/models.py");
    const entry = Buffer.concat([
      Buffer.from(`100644 blob ${blob}\t`),
      NON_UTF8_PATH,
      Buffer.from([0]),
    ]);
    gitWithInput(worktree, entry, "update-index", "--add", "-z", "--index-info");
    git(worktree, "commit", "--quiet", "-m", "feat(app): add latin-1 named module");

    const result = f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    const refusal = "error: flow/WO-1 changes a path that is not valid UTF-8\n";
    assert.deepEqual(result, [2, "", refusal]);
    assert.equal(f.head(), f.baseSha);
  });

  test("outside sandbox nothing to land keeps worktree and branch", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");

    const result = f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    const kept = "nothing to land for WO-1 · kept flow/WO-1 (outside sandbox)\n";
    assert.deepEqual(result, [0, kept, ""]);
    assert.equal(isDirectory(f.worktree("WO-1")), true);
    assert.equal(f.flowBranches(), "flow/WO-1");
  });

  test("plain land after outside sandbox land cleans", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    const result = f.flow("land", "WO-1");

    assert.deepEqual(result, [0, "nothing to land for WO-1 · cleaned\n", ""]);
    assert.equal(existsSync(f.worktree("WO-1")), false);
    assert.equal(f.flowBranches(), "");
  });

  test("outside sandbox keeps deps links", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");

    f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    assert.equal(isSymlink(join(f.worktree("WO-1"), ".venv")), true);
  });

  test("outside sandbox keeps refusals", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    for (const step of [0, 1]) {
      commitFile(f.worktree("WO-1"), `app/step${step}.py`, "ON = 1\n", `feat: ${step}`);
    }

    const unsquashed = f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    assert.deepEqual(unsquashed, [1, "squash → owner: flow/WO-1 has 2 commits\n", ""]);
    assert.equal(f.head(), f.baseSha);

    git(f.root, "checkout", "--quiet", "-b", "other");

    const offBranch = f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    const offRefusal = `error: main tree is on other, flow branch is ${FLOW_BRANCH}\n`;
    assert.deepEqual(offBranch, [2, "", offRefusal]);
    assert.equal(f.head(), f.baseSha);

    git(f.root, "checkout", "--quiet", "-B", "main", f.baseSha);
    f.writeBook(bookHeader("main"));

    const shared = f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    assert.deepEqual(shared, [2, "", "error: flow branch main is shared; land refuses\n"]);
    assert.equal(git(f.root, "rev-list", "--count", "main"), "1");
  });

  test("outside sandbox conflict aborts cleanly", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    f.flow("open", "WO-2");
    commitFile(f.worktree("WO-1"), "app/models.py", "VALUE = 2\n", "feat(app): two");
    commitFile(f.worktree("WO-2"), "app/models.py", "VALUE = 3\n", "feat(app): three");
    f.flow("land", "WO-1");
    const landed = f.head();

    const result = f.flow("land", "WO-2", OUTSIDE_SANDBOX);

    const conflict = `conflict → owner: integrate flow/WO-2 onto ${FLOW_BRANCH}\n`;
    assert.deepEqual(result, [1, conflict, ""]);
    assert.deepEqual([f.head(), f.trackedChanges()], [landed, ""]);
  });

  test("outside sandbox refuses a repository planted in the book dir", () => {
    const f = new GitFlowFixture();
    const bookDir = dirname(f.bookPath);
    f.plantRepositoryHoldingWorkOrder(bookDir);

    const result = f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    const nested = `error: book is in a nested repository: ${realpathSync(bookDir)}\n`;
    assert.deepEqual(result, [2, "", nested]);
    assert.equal(existsSync(f.marker), false);

    f.flow("land", "WO-1");

    assert.equal(existsSync(f.marker), true);
  });

  test("outside sandbox refuses a book symlinked into a planted repository", () => {
    const f = new GitFlowFixture();
    const planted = join(dirname(f.root), "planted");
    f.plantRepositoryHoldingWorkOrder(planted);
    writeFileSync(join(planted, "book.md"), BOOK_HEADER);
    unlinkSync(f.bookPath);
    symlinkSync(join(planted, "book.md"), f.bookPath);

    const result = f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    assert.deepEqual(result, [2, "", f.bookNotInRepositoryOf(f.root)]);
    assert.equal(existsSync(f.marker), false);

    f.flow("land", "WO-1");

    assert.equal(existsSync(f.marker), true);
  });

  test("outside sandbox refuses a book outside the current directory repository", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    const elsewhere = join(dirname(f.root), "elsewhere");
    mkdirSync(elsewhere);
    initRepository(elsewhere);

    const result = f.flowIn(elsewhere, "land", "WO-1", OUTSIDE_SANDBOX);

    assert.deepEqual(result, [2, "", f.bookNotInRepositoryOf(elsewhere)]);
    assert.equal(f.head(), f.baseSha);
  });

  test("book outside repo refuses a sibling prefix", () => {
    const f = new GitFlowFixture();
    const siblingFlowDir = join(`${f.root}-x`, ".agent-docs", "f");
    mkdirSync(siblingFlowDir, { recursive: true });
    f.bookPath = join(siblingFlowDir, "book.md");
    f.writeBook(BOOK_HEADER);

    const result = f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    assert.deepEqual(result, [2, "", f.bookNotInRepositoryOf(f.root)]);
  });

  test("outside sandbox refuses a linked checkout with a rewritten commondir", () => {
    const f = new GitFlowFixture();
    const project = f.linkedProject();
    f.flowIn(project, "open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    f.pointCommondirAtAMonitoredCopy(basename(project));
    const before = git(project, "rev-parse", "HEAD");

    const result = f.flowIn(project, "land", "WO-1", OUTSIDE_SANDBOX);

    assert.deepEqual(result, [2, "", f.notAMainCheckout(project)]);
    assert.equal(existsSync(f.marker), false);
    assert.equal(git(project, "rev-parse", "HEAD"), before);

    f.flowIn(project, "land", "WO-1");

    assert.equal(existsSync(f.marker), true);
  });

  test("outside sandbox refuses a symlinked git directory", () => {
    const f = new GitFlowFixture();
    const realGitDir = join(dirname(f.root), "real.git");
    renameSync(join(f.root, ".git"), realGitDir);
    symlinkSync(realGitDir, join(f.root, ".git"));

    const result = f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    assert.deepEqual(result, [2, "", f.notAMainCheckout(f.root)]);
  });

  test("outside sandbox refuses a config include from the checkout", () => {
    const f = new GitFlowFixture();
    f.flow("open", "WO-1");
    commitFile(f.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add");
    git(f.root, "config", "include.path", "../.gitconfig");
    writeFileSync(join(f.root, ".gitconfig"), `[core]\n\tfsmonitor = ${f.writeMonitor()}\n`);
    const before = f.stateReadWithoutMonitor();

    const result = f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    const included = join(realpathSync(f.root), ".gitconfig");
    assert.deepEqual(result, [2, "", f.writableInclude(included)]);
    assert.equal(existsSync(f.marker), false);
    assert.deepEqual(f.stateReadWithoutMonitor(), before);

    f.flow("land", "WO-1");

    assert.equal(existsSync(f.marker), true);
  });

  test("outside sandbox refuses each include form agents can write", () => {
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
    withEnv({ HOME: home }, () => {
      for (const [name, key, value, target] of cases) {
        git(f.root, "config", key, value);

        const result = f.flow("land", "WO-1", OUTSIDE_SANDBOX);

        git(f.root, "config", "--unset", key);
        assert.deepEqual(result, [2, "", f.writableInclude(target)], name);
      }
    });
  });

  test("outside sandbox refuses a global config include into the checkout", () => {
    const f = new GitFlowFixture();
    const globalConfig = join(dirname(f.root), "global.cfg");
    writeFileSync(globalConfig, `[include]\n\tpath = ${basename(f.root)}/shared.cfg\n`);

    const result = withEnv({ GIT_CONFIG_GLOBAL: globalConfig }, () =>
      f.flow("land", "WO-1", OUTSIDE_SANDBOX),
    );

    assert.deepEqual(result, [2, "", f.writableInclude(join(f.root, "shared.cfg"))]);
  });

  test("outside sandbox refuses a recased checkout include", (t) => {
    const f = new GitFlowFixture();
    const recased = f.plantedInclude().replace("/private/", "/Private/");

    f.assertRefusesTheCheckoutIncludeSpelled(t, recased);
  });

  test("outside sandbox refuses a checkout include through the data volume", (t) => {
    const f = new GitFlowFixture();

    f.assertRefusesTheCheckoutIncludeSpelled(t, `${DATA_VOLUME}${f.plantedInclude()}`);
  });

  test("outside sandbox refuses a decomposed checkout include", (t) => {
    const f = new GitFlowFixture();
    f.moveCheckoutInto(join(dirname(f.root), COMPOSED_NAME));
    const decomposed = f.plantedInclude().replace(COMPOSED_NAME, DECOMPOSED_NAME);

    withEnv({ TMPDIR: f.temp }, () => f.assertRefusesTheCheckoutIncludeSpelled(t, decomposed));
  });

  test("outside sandbox refuses an include it cannot inspect", () => {
    const f = new GitFlowFixture();
    const locked = join(dirname(f.root), "locked");
    mkdirSync(locked);
    const target = join(locked, "inner", "work.cfg");
    git(f.root, "config", "includeIf.onbranch:never.path", target);
    chmodSync(locked, 0);
    try {
      const result = withEnv({ TMPDIR: f.temp }, () => f.flow("land", "WO-1", OUTSIDE_SANDBOX));

      const refusal = `error: cannot check git config include ${target}: permission denied\n`;
      assert.deepEqual(result, [2, "", refusal]);
    } finally {
      chmodSync(locked, 0o700);
    }
  });

  test("outside sandbox refuses a config value that is not utf8", () => {
    const f = new GitFlowFixture();
    appendFileSync(
      join(f.root, ".git", "config"),
      Buffer.concat([Buffer.from("[flow]\n\tnote = caf"), Buffer.from([0xe9]), Buffer.from("\n")]),
    );

    const result = f.flow("land", "WO-1", OUTSIDE_SANDBOX);

    const refusal = "error: git config holds a value that is not valid UTF-8\n";
    assert.deepEqual(result, [2, "", refusal]);
  });

  test("open rejects the outside sandbox flag", () => {
    const f = new GitFlowFixture();

    const [code] = f.flow("open", "WO-1", OUTSIDE_SANDBOX);

    assert.equal(code, 2);
    assert.equal(existsSync(f.worktree("WO-1")), false);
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

  flow(command: string, ...args: string[]): FlowRun {
    return runFlow([command, this.bookPath, ...args], this.workspace);
  }

  append(draft: string): FlowRun {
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

  openIn(repo: string | null): FlowRun {
    const draft = waveDraft(this.worktree("WO-a"));
    if (repo === null) return this.append(draft);
    return this.append(
      draft.replace("· branch flow/WO-a\n", `· branch flow/WO-a · repo ${repo}\n`),
    );
  }

  join(...names: string[]): void {
    for (const name of names) {
      assert.equal(this.append(repoJoinDraft(name, this.baseSha(name)))[0], 0, name);
    }
  }
}

describe("MultiRepoFlowTest", () => {
  test("join creates the ticket branch at the base and its integration worktree", () => {
    const f = new MultiRepoFixture();

    const result = f.append(repoJoinDraft("back-end", f.baseSha("back-end")));

    const integration = f.integration("back-end");
    assert.deepEqual(result, [0, "DEC-1\n", ""]);
    assert.equal(git(integration, "rev-parse", "--abbrev-ref", "HEAD"), FLOW_BRANCH);
    assert.equal(git(integration, "rev-parse", "--short", "HEAD"), f.baseSha("back-end"));
    const backEnd = f.repository("back-end");
    assert.equal(git(backEnd, "rev-parse", "--abbrev-ref", "HEAD"), REPO_BASE_BRANCH);
    assert.equal(git(f.repository("web"), "branch", "--list", FLOW_BRANCH), "");
  });

  test("join refuses what would put the ticket branch on a wrong base", () => {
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
      const result = f.append(repoJoinDraft(repository, base));

      assert.deepEqual(result, [2, "", `error: ${refusal}\n`], name);
      assert.equal(f.readBook(), before, name);
    }
    assert.equal(git(web, "branch", "--list", FLOW_BRANCH), "");
    assert.equal(existsSync(f.integration("back-end")), false);
  });

  test("append opens a work order worktree from the repository it names", () => {
    const f = new MultiRepoFixture();
    f.join("back-end");

    const result = f.openIn("back-end");

    const worktree = f.worktree("WO-2");
    assert.deepEqual(result, [0, "DONE-1 WO-2\n", ""]);
    assert.equal(git(worktree, "rev-parse", "--abbrev-ref", "HEAD"), "flow/WO-2");
    assert.equal(git(worktree, "rev-parse", "--short", "HEAD"), f.baseSha("back-end"));
    const common = git(worktree, "rev-parse", "--path-format=absolute", "--git-common-dir");
    assert.equal(common, realpathSync(join(f.repository("back-end"), ".git")));
  });

  test("append refuses a work order whose repository has not joined", () => {
    const f = new MultiRepoFixture();
    f.join("back-end");
    const before = f.readBook();
    const cases: readonly [string, string | null, string][] = [
      ["no repo", null, "WO-2 names no repo"],
      ["repo not joined", "web", "WO-2 names repo web, which has not joined the flow"],
    ];
    for (const [name, repo, refusal] of cases) {
      const result = f.openIn(repo);

      assert.deepEqual(result, [2, "", `error: ${refusal}\n`], name);
      assert.equal(f.readBook(), before, name);
      assert.equal(existsSync(f.worktree("WO-2")), false, name);
    }
  });

  test("land lands on the ticket branch and leaves the checkout alone", () => {
    const f = new MultiRepoFixture();
    f.join("back-end");
    f.openIn("back-end");
    const landed = commitFile(f.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat: export");

    const result = f.flow("land", "WO-2");

    const backEnd = f.repository("back-end");
    assert.deepEqual(result, [0, `landed WO-2 ${landed} (ff) · cleaned · repo back-end\n`, ""]);
    assert.equal(git(backEnd, "rev-parse", "--short", FLOW_BRANCH), landed);
    assert.equal(git(backEnd, "rev-parse", "--abbrev-ref", "HEAD"), REPO_BASE_BRANCH);
    assert.equal(git(backEnd, "rev-parse", "--short", "HEAD"), f.baseSha("back-end"));
    assert.equal(git(backEnd, "branch", "--list", "flow/*"), "");
  });

  test("land conflict names the repository and lands nothing", () => {
    const f = new MultiRepoFixture();
    f.join("back-end");
    f.openIn("back-end");
    commitFile(f.worktree("WO-2"), "app/core.py", "ON = 2\n", "feat: two");
    const tip = commitFile(f.integration("back-end"), "app/core.py", "ON = 3\n", "feat: three");

    const result = f.flow("land", "WO-2");

    const conflict = `conflict → owner: integrate flow/WO-2 onto ${FLOW_BRANCH} · repo back-end\n`;
    assert.deepEqual(result, [1, conflict, ""]);
    const integration = f.integration("back-end");
    assert.equal(git(integration, "rev-parse", "--short", "HEAD"), tip);
    assert.equal(git(integration, "status", "--porcelain"), "");
  });

  test("clean works per repository and keeps every ticket branch", () => {
    const f = new MultiRepoFixture();
    f.join("back-end", "web");
    f.openIn("web");
    commitFile(f.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat: export");
    writeFileSync(join(f.integration("back-end"), "draft.py"), "DRAFT = 1\n");

    const result = f.flow("clean");

    const cleaned =
      "kept flow/WO-2 (unlanded commits: 1)\n" +
      "kept repo back-end (worktree not clean)\ncleaned repo web\n";
    assert.deepEqual(result, [0, cleaned, ""]);
    assert.equal(isFile(join(f.integration("back-end"), "draft.py")), true);
    assert.equal(existsSync(f.integration("web")), false);
    for (const name of REPO_NAMES) {
      git(f.repository(name), "rev-parse", "--verify", `refs/heads/${FLOW_BRANCH}`);
    }
  });

  test("open links only the deps of the work order repository", () => {
    const f = new MultiRepoFixture();
    for (const name of REPO_NAMES) mkdirSync(join(f.repository(name), ".venv"));
    writeFileSync(
      f.bookPath,
      `${PER_REPO_HEADER}\n${depsDecision(1, "back-end/.venv, web/.venv")}\n\n${BASELINE_WORK_ORDER}\n`,
    );
    f.join("back-end");

    f.openIn("back-end");

    const link = join(f.worktree("WO-2"), ".venv");
    assert.equal(realpathSync(link), realpathSync(join(f.repository("back-end"), ".venv")));
  });

  test("join reuses a ticket branch checked out in the repository and lands there", () => {
    const f = new MultiRepoFixture();
    const backEnd = f.repository("back-end");
    git(backEnd, "switch", "--quiet", "-c", FLOW_BRANCH);
    f.join("back-end");
    f.openIn("back-end");
    const landed = commitFile(f.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat: export");

    const result = f.flow("land", "WO-2");

    assert.deepEqual(result, [0, `landed WO-2 ${landed} (ff) · cleaned · repo back-end\n`, ""]);
    assert.equal(git(backEnd, "rev-parse", "--short", "HEAD"), landed);
    assert.equal(existsSync(f.integration("back-end")), false);
  });

  test("outside sandbox land refuses a per repo book", () => {
    const f = new MultiRepoFixture();
    f.join("back-end");
    f.openIn("back-end");
    commitFile(f.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat: export");

    const result = f.flow("land", "WO-2", OUTSIDE_SANDBOX);

    const refusal =
      "error: a per-repo book lands inside the sandbox: run land without --outside-sandbox\n";
    assert.deepEqual(result, [2, "", refusal]);
    const integration = f.integration("back-end");
    assert.equal(git(integration, "rev-parse", "--short", "HEAD"), f.baseSha("back-end"));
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
  test("end to end", () => {
    const f = new GitFlowFixture();
    openWaveThroughNode(f);
    const sha = commitFile(f.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat(export): add");
    const finished = writeDraft(f, "finished.md", finishedTaskDraft(2));

    const appended = nodeFlow(f, "append", f.bookPath, finished);
    const landed = nodeFlow(f, "land", f.bookPath, "WO-2");

    assert.deepEqual(appended, [0, "DONE-2 WO-3\n", ""]);
    assert.deepEqual(landed, [0, `landed WO-2 ${sha} (ff) · cleaned\n`, ""]);
    assert.equal(f.head(), sha);
    const [nextCode, nextOut] = nodeBook(f, "next", f.bookPath);
    assert.deepEqual([nextCode, nextOut.split(" ")[0]], [0, "WO-3"]);
    assert.deepEqual(nodeBook(f, "check", f.bookPath), [0, "ok\n", ""]);
  });

  test("end to end conflict leg", () => {
    const f = new GitFlowFixture();
    openWaveThroughNode(f);
    commitFile(f.worktree("WO-2"), "app/models.py", "VALUE = 2\n", "feat(app): two");
    const tip = commitFile(f.root, "app/models.py", "VALUE = 3\n", "feat(app): three");

    const result = nodeFlow(f, "land", f.bookPath, "WO-2");

    const conflict = `conflict → owner: integrate flow/WO-2 onto ${FLOW_BRANCH}\n`;
    assert.deepEqual(result, [1, conflict, ""]);
    assert.deepEqual([f.head(), f.trackedChanges()], [tip, ""]);
  });
});

describe("cli", () => {
  test("exit codes", () => {
    const f = new GitFlowFixture();
    openWaveThroughNode(f);
    commitFile(f.worktree("WO-2"), "app/models.py", "VALUE = 2\n", "feat(app): two");
    commitFile(f.root, "app/models.py", "VALUE = 3\n", "feat(app): three");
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

  test("git output over the buffer exits 2", () => {
    const f = new GitFlowFixture();
    const floodBin = join(f.base, "flood-bin");
    mkdirSync(floodBin);
    writeFileSync(
      join(floodBin, "git"),
      `#!/bin/sh\nexec head -c ${GIT_OUTPUT_OVER_BUFFER_BYTES} /dev/zero\n`,
    );
    chmodSync(join(floodBin, "git"), 0o755);

    const flooded = withEnv({ PATH: `${floodBin}:/usr/bin:/bin` }, () => f.flow("open", "WO-1"));

    const refusal = "error: git rev-parse --show-toplevel: output over 64 MiB\n";
    assert.deepEqual(flooded, [2, "", refusal]);
  });
});
