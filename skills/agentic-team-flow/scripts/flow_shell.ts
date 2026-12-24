import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, normalize, posix, resolve } from "node:path";
import { getSystemErrorMessage, type ParseArgsOptionsConfig, parseArgs } from "node:util";
import { readSmallFile } from "./atomic_file.ts";
import {
  AGENT_DOCS,
  type BookHeader,
  branchOfWorkOrder,
  checkBook,
  checkedAddition,
  DEFAULT_WORKTREES,
  type Entry,
  EXIT_OK,
  EXIT_USAGE,
  fieldValue,
  GIT_MANAGER,
  type LandedRecord,
  type LandMode,
  landedRecordOf,
  NOTHING_LANDED,
  newTaskBranchProblems,
  numberDraft,
  parseBook,
  parseHeader,
  problemsAt,
  type Rules,
  referenceTokens,
  reservedAuthorProblems,
  scratchName,
  UsageError,
} from "./book_core.ts";
import { BookUnreadable, loadBook, type ShownLine } from "./book_files.ts";
import {
  BookLockTimeout,
  BookLockUnavailable,
  BookNotFound,
  LOCK_WAIT_LIMIT_MS,
  withBookLock,
} from "./book_lock.ts";
import {
  appendWithStatus,
  BookSwapped,
  type BookWork,
  loadRules,
  standingStopLines,
} from "./book_shell.ts";
import { type CliIo, processIo, wantsHelp } from "./cli.ts";
import {
  branchOf,
  type Closure,
  closureOf,
  commitIdOf,
  configIncludes,
  depsLinks,
  EXIT_OWNER_ACTION,
  evidenceTipProblem,
  type Flow,
  FlowError,
  fileIdentity,
  flowFor,
  gitlinkPaths,
  homeExpanded,
  includeTarget,
  integrationName,
  type LandSite,
  landVerdict,
  namedProject,
  OWN_COMMITS_READ_LIMIT,
  openedWorkOrders,
  openRef,
  plannedTasks,
  planOfRecordName,
  type RepoJoin,
  reachesWritableRoot,
  repoJoin,
  repoLinks,
  requiresCommits,
  routeOf,
  SHARED_BRANCHES,
  squashProblem,
  trialWhy,
  unrecordedOwnShas,
  type Workspace,
  workOrderId,
  worktreeOf,
} from "./flow_core.ts";
import { contained, isSystemError, isWithin, resolvePath } from "./paths.ts";
import {
  baselineProblems,
  type Plan,
  parsePlan,
  planNameOf,
  planProblems,
  prdNameOf,
} from "./plan_core.ts";
import {
  failureDraft,
  followUps,
  landedDraft,
  landedWhyRoom,
  trialCommands,
  type WorktreeSite,
} from "./route_core.ts";
import { stampOf } from "./stamp.ts";
import { runTestCommands } from "./test_runner.ts";
import { decodeUtf8 } from "./text.ts";

export const GIT_TIMEOUT_MS = 20_000;
export const TEST_RUN_LIMIT_MS = 420_000;
export const APPEND_DEADLINE_MS = 540_000;
export const LOCKED_RESERVE_MS = 90_000;
export const MAX_OPENED_PER_APPEND = 5;

export interface LandLimits {
  readonly testRunLimitMs: number;
  readonly appendDeadlineMs: number;
  readonly maxOpened: number;
}

export type LandOutcome =
  | { readonly kind: "landed"; readonly mode: LandMode; readonly shas: readonly string[] }
  | { readonly kind: "conflict"; readonly reason: string };

const DEFAULT_LAND_LIMITS: LandLimits = {
  testRunLimitMs: TEST_RUN_LIMIT_MS,
  appendDeadlineMs: APPEND_DEADLINE_MS,
  maxOpened: MAX_OPENED_PER_APPEND,
};
const LOCK_HOLD_RESERVE_MS = LOCKED_RESERVE_MS - LOCK_WAIT_LIMIT_MS;
const NO_DEADLINE = Number.POSITIVE_INFINITY;
const TRIAL_BASE = "HEAD";
const SINGLE_REPO_TRIAL = "main";
const LOGS_DIR = "logs";
const HEX8_BYTES = 4;
const FORCED: readonly string[] = ["--force"];
const ENTRY_SEPARATOR = "\n\n";
const APPEND_DEADLINE_SPENT = "append deadline";
const GIT_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const FLOW_DOCUMENT_MAX_BYTES = 1_048_576;
const HOOKS_DISABLED: readonly string[] = ["-c", "core.hooksPath=/dev/null"];
const LFS_SMUDGE_SKIPPED: GitEnv = { GIT_LFS_SKIP_SMUDGE: "1" };
const GIT_ENTRY = ".git";
const IGNORE_FILE = ".gitignore";
const IGNORE_EVERYTHING = "*\n";
const SHARED_TEMP_DIR = "/tmp";
const ABSENT_PATH_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);
const COMMANDS: ReadonlySet<string> = new Set(["append", "open", "land", "clean"]);
const USAGE = "usage: flow.ts {append,open,land,clean} BOOK [TARGET] [--in-session]";
const OPTIONS = {
  "in-session": { type: "boolean" },
} as const satisfies ParseArgsOptionsConfig;
const REMOVED_FLAG = "--outside-sandbox";
const PARSE_ARGS_ERROR_PREFIX = "ERR_PARSE_ARGS_";
const EQUIVALENT_COMMIT_MARK = "=";
const UNTESTED_WHY: Readonly<Record<LandSite, string>> = {
  "outside-sandbox": "outside sandbox, tests none",
  session: "in session, tests none",
};

type Command = "append" | "open" | "land" | "clean";
type GitEnv = Readonly<Record<string, string>>;

interface GitResult {
  readonly status: number | null;
  readonly stdout: Buffer;
  readonly stderr: string;
}

interface Git {
  readonly cwd: string;
  run(...args: string[]): GitResult;
  output(...args: string[]): string;
  recover(...args: string[]): string;
}

class GitTimeout extends FlowError {
  constructor(args: readonly string[], reason: string) {
    super(`git ${args.join(" ")}: ${reason}`);
    this.name = "GitTimeout";
  }
}

class GitOutputNotUtf8 extends Error {
  constructor(args: readonly string[]) {
    super(`git ${args.join(" ")}: output is not valid UTF-8`);
    this.name = "GitOutputNotUtf8";
  }
}

function runGit(cwd: string, args: readonly string[], deadlineAt: number, env: GitEnv): GitResult {
  const timeoutMs = Math.floor(Math.min(GIT_TIMEOUT_MS, deadlineAt - performance.now()));
  if (timeoutMs <= 0) throw new GitTimeout(args, "deadline reached before the call");
  const { error, status, stdout, stderr } = spawnSync("git", ["-C", cwd, ...args], {
    env: { ...process.env, ...env },
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: timeoutMs,
    maxBuffer: GIT_MAX_OUTPUT_BYTES,
  });
  if (error !== undefined) {
    const code = isSystemError(error) ? error.code : undefined;
    if (code === "ETIMEDOUT") throw new GitTimeout(args, `timed out after ${timeoutMs} ms`);
    if (code === "ENOBUFS") throw new FlowError(`git ${args.join(" ")}: output over 64 MiB`);
    if (code === "ENOENT") throw new FlowError("git not found");
    throw error;
  }
  return { status, stdout, stderr: stderr.toString("utf8") };
}

function outputOf(result: GitResult, args: readonly string[]): string {
  if (result.status !== 0) {
    const reason = result.stderr.trim().split("\n").at(-1) || "no output";
    throw new FlowError(`git ${args.join(" ")}: ${reason}`);
  }
  try {
    return decodeUtf8(result.stdout, "keep").trim();
  } catch (error) {
    if (error instanceof TypeError) throw new GitOutputNotUtf8(args);
    throw error;
  }
}

function gitAt(
  cwd: string,
  config: readonly string[] = [],
  deadlineAt: number = NO_DEADLINE,
  env: GitEnv = {},
): Git {
  const outputBy = (args: readonly string[], limitAt: number): string =>
    outputOf(runGit(cwd, [...config, ...args], limitAt, env), [...config, ...args]);
  return {
    cwd,
    run: (...args) => runGit(cwd, [...config, ...args], deadlineAt, env),
    output: (...args) => outputBy(args, deadlineAt),
    recover: (...args) => outputBy(args, NO_DEADLINE),
  };
}

function landGit(root: string, site: LandSite, deadlineAt: number = NO_DEADLINE): Git {
  if (site === "outside-sandbox") {
    return gitAt(root, HOOKS_DISABLED, deadlineAt, LFS_SMUDGE_SKIPPED);
  }
  return gitAt(root, [], deadlineAt);
}

function isSymlink(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
}

function exists(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false }) !== undefined;
}

function branchExists(root: string, branch: string, deadlineAt: number = NO_DEADLINE): boolean {
  const git = gitAt(root, [], deadlineAt);
  return git.run("rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).status === 0;
}

function refuseSymlinkedWorktree(worktree: string): void {
  if (isSymlink(worktree)) throw new FlowError(`worktree path ${worktree} is a symlink`);
}

function worktreeBranches(
  root: string,
  deadlineAt: number = NO_DEADLINE,
): ReadonlyMap<string, string> {
  const branches = new Map<string, string>();
  const listing = gitAt(root, [], deadlineAt).output("worktree", "list", "--porcelain");
  for (const block of listing.split("\n\n")) {
    const fields = new Map(
      block.split("\n").map((line) => {
        const space = line.indexOf(" ");
        return space === -1 ? [line, ""] : [line.slice(0, space), line.slice(space + 1)];
      }),
    );
    const worktree = fields.get("worktree");
    if (worktree === undefined)
      throw new RangeError(`worktree listing block without path: ${block}`);
    branches.set(resolvePath(worktree), fields.get("branch") ?? "");
  }
  return branches;
}

function refuseForeignWorktree(
  root: string,
  worktree: string,
  branch: string,
  deadlineAt: number,
): void {
  const checkedOut = worktreeBranches(root, deadlineAt).get(resolvePath(worktree));
  if (checkedOut !== `refs/heads/${branch}`) {
    throw new FlowError(`worktree path ${worktree} is not the worktree of ${branch}`);
  }
}

function ignoreInMainCheckout(worktreeRoot: string): void {
  mkdirSync(worktreeRoot, { recursive: true });
  try {
    writeFileSync(`${worktreeRoot}/${IGNORE_FILE}`, IGNORE_EVERYTHING, { flag: "wx" });
  } catch (error) {
    if (!isSystemError(error) || error.code !== "EEXIST") throw error;
  }
}

function isMainCheckout(directory: string): boolean {
  return lstatSync(`${directory}/${GIT_ENTRY}`, { throwIfNoEntry: false })?.isDirectory() ?? false;
}

function childRepository(workspace: string, name: string): string {
  const candidate = `${workspace}/${name}`;
  const isChildName = name !== "." && name !== ".." && !name.includes("/");
  if (!isChildName || resolvePath(candidate) !== candidate || !isMainCheckout(candidate)) {
    throw new FlowError(`repo ${name} is not a repository in ${workspace}`);
  }
  return candidate;
}

function commitOf(repository: string, revision: string): string | null {
  const result = gitAt(repository).run("rev-parse", "--verify", "--quiet", `${revision}^{commit}`);
  return result.status === 0 ? result.stdout.toString("utf8").trim() : null;
}

function sharedTips(repository: string): ReadonlySet<string> {
  return new Set(
    SHARED_BRANCHES.filter((name) => branchExists(repository, name)).map((name) =>
      gitAt(repository).output("rev-parse", `refs/heads/${name}`),
    ),
  );
}

function joinStart(repository: string, branch: string, join: RepoJoin): string | null {
  commitIdOf(join);
  const base = commitOf(repository, join.base);
  if (branchExists(repository, branch)) {
    if (base !== commitOf(repository, `refs/heads/${branch}`)) {
      const tip = gitAt(repository).output("rev-parse", "--short", `refs/heads/${branch}`);
      throw new FlowError(`${branch} in ${join.name} is at ${tip}, not ${join.base}`);
    }
    return null;
  }
  if (base === null || !sharedTips(repository).has(base)) {
    throw new FlowError(`base ${join.base} of ${join.name} is not a shared branch tip`);
  }
  return base;
}

function branchCheckout(
  repository: string,
  branch: string,
  deadlineAt: number = NO_DEADLINE,
): string | null {
  for (const [path, ref] of worktreeBranches(repository, deadlineAt)) {
    if (ref === `refs/heads/${branch}`) return path;
  }
  return null;
}

function ensureCheckout(
  repository: string,
  branch: string,
  integration: string,
  deadlineAt: number = NO_DEADLINE,
): string {
  const existing = branchCheckout(repository, branch, deadlineAt);
  if (existing !== null) return existing;
  refuseSymlinkedWorktree(integration);
  ignoreInMainCheckout(dirname(integration));
  gitAt(repository, [], deadlineAt).output("worktree", "add", "--quiet", integration, branch);
  return integration;
}

function joinRepositories(text: string, book: string, joining: readonly RepoJoin[]): void {
  const header = parseHeader(text);
  const workspace = workspaceRoot(book);
  const worktreeRoot = worktreeRootOf(workspace, header.worktrees);
  const starts = joining.map((join) => {
    const repository = childRepository(workspace, join.name);
    return { join, repository, start: joinStart(repository, header.branch, join) };
  });
  for (const { join, repository, start } of starts) {
    if (start !== null) gitAt(repository).output("branch", header.branch, start);
    const integration = `${worktreeRoot}/${integrationName(header.slug, join.name)}`;
    ensureCheckout(repository, header.branch, integration);
  }
}

export function openWorkOrder(
  flow: Flow,
  workOrder: string,
  worktree: string,
  deadlineAt: number = NO_DEADLINE,
): string {
  const branch = branchOf(flow, workOrder);
  refuseSymlinkedWorktree(worktree);
  if (exists(worktree)) {
    refuseForeignWorktree(flow.root, worktree, branch, deadlineAt);
  } else {
    ignoreInMainCheckout(dirname(worktree));
    const git = gitAt(flow.root, [], deadlineAt);
    if (worktreeBranches(flow.root, deadlineAt).has(resolvePath(worktree))) {
      git.output("worktree", "remove", worktree);
    }
    if (branchExists(flow.root, branch, deadlineAt)) {
      git.output("worktree", "add", "--quiet", worktree, branch);
    } else {
      const start = git.output("rev-parse", "--verify", `${flow.branch}^{commit}`);
      git.output("worktree", "add", "--quiet", "-b", branch, worktree, start);
      git.output("update-ref", openRef(branch), start);
    }
  }
  linkDeps(flow, worktree);
  const repo = flow.repo === null ? "" : ` · repo ${flow.repo}`;
  return `Project ${worktree} · branch ${branch}${repo} · base ${flow.branch}`;
}

function linkDeps(flow: Flow, worktree: string): void {
  const paths = linkPaths(flow, worktree);
  flow.links.forEach((link, index) => {
    const linkPath = paths[index];
    if (linkPath === undefined || isSymlink(linkPath)) return;
    mkdirSync(dirname(linkPath), { recursive: true });
    symlinkSync(`${flow.root}/${link}`, linkPath);
  });
}

function linkPaths(flow: Flow, worktree: string): readonly string[] {
  for (const link of flow.links) {
    if (contained(worktree, posix.dirname(link)) === null) {
      throw new FlowError(`deps link ${link} escapes the worktree`);
    }
  }
  return flow.links.map((link) => `${worktree}/${link}`);
}

function removeWorktree(
  flow: Flow,
  worktree: string,
  links: readonly string[],
  options: readonly string[] = [],
): boolean {
  if (!exists(worktree)) return true;
  for (const linkPath of links) {
    if (isSymlink(linkPath)) unlinkSync(linkPath);
  }
  return gitAt(flow.root).run("worktree", "remove", ...options, worktree).status === 0;
}

function unlandedCommitCount(git: Git, flowBranch: string, head: string): number {
  const listing = git.output("cherry", flowBranch, head);
  return listing.split("\n").filter((line) => line.startsWith("+")).length;
}

function cleanWorkOrder(flow: Flow, workOrder: string): string | null {
  const branch = branchOf(flow, workOrder);
  const worktree = worktreeOf(flow, workOrder);
  refuseSymlinkedWorktree(worktree);
  if (!branchExists(flow.root, branch)) return null;
  const head = gitAt(flow.root).output("rev-parse", `refs/heads/${branch}`);
  const unlanded = unlandedCommitCount(gitAt(flow.root), flow.branch, head);
  if (unlanded > 0) return `kept ${branch} (unlanded commits: ${unlanded})`;
  if (!removeWorktree(flow, worktree, linkPaths(flow, worktree))) {
    return `kept ${branch} (worktree not clean)`;
  }
  gitAt(flow.root).output("update-ref", "-d", `refs/heads/${branch}`, head);
  gitAt(flow.root).output("update-ref", "-d", openRef(branch));
  return `cleaned ${workOrder}`;
}

function removeScratch(scratch: string): void {
  try {
    rmSync(scratch, { recursive: true });
  } catch (error) {
    if (!isSystemError(error)) throw error;
    throw new FlowError(`cannot remove scratch ${scratch}: ${systemMessage(error)}`);
  }
}

function systemMessage(error: NodeJS.ErrnoException): string {
  return error.errno === undefined ? error.message : getSystemErrorMessage(error.errno);
}

function cleanIntegration(flow: Flow): string | null {
  if (flow.repo === null) return null;
  const integration = `${flow.worktreeRoot}/${integrationName(flow.slug, flow.repo)}`;
  if (flow.checkout !== integration || !exists(integration)) return null;
  refuseSymlinkedWorktree(integration);
  if (gitAt(flow.root).run("worktree", "remove", integration).status !== 0) {
    return `kept repo ${flow.repo} (worktree not clean)`;
  }
  return `cleaned repo ${flow.repo}`;
}

export function cleanFlow(workspace: Workspace): string {
  const scratch = workspace.scratch;
  if (isSymlink(scratch)) throw new FlowError(`scratch path ${scratch} is a symlink`);
  const lines = workspace.flows.flatMap((flow) =>
    [...flow.opened.keys()].flatMap((workOrder) => cleanWorkOrder(flow, workOrder) ?? []),
  );
  lines.push(...workspace.flows.flatMap((flow) => cleanIntegration(flow) ?? []));
  if (exists(scratch)) {
    removeScratch(scratch);
    lines.push("scratch removed");
  }
  return lines.join("\n") || "nothing to clean";
}

function changedPaths(git: Git, commit: string): readonly string[] {
  return git.output("diff-tree", "--no-commit-id", "--name-only", "-r", commit).split("\n");
}

function commitIds(revList: string): readonly string[] {
  return revList.split(/\s+/u).filter((line) => line !== "");
}

function listedCommits(git: Git, ...selection: string[]): readonly string[] {
  return commitIds(git.output("rev-list", "--reverse", "--abbrev-commit", ...selection));
}

function equivalentShas(git: Git, flowRef: string, tip: string): readonly string[] {
  return listedCommits(git, "--cherry-mark", "--left-only", `${flowRef}...${tip}`)
    .filter((line) => line.startsWith(EQUIVALENT_COMMIT_MARK))
    .map((line) => line.slice(EQUIVALENT_COMMIT_MARK.length));
}

function refuseSubmoduleEntry(git: Git, flowBranch: string, branch: string, tip: string): void {
  let raw: string;
  try {
    raw = git.output(
      "diff",
      "--raw",
      "--no-renames",
      "-z",
      "--ignore-submodules=none",
      `${flowBranch}...${tip}`,
    );
  } catch (error) {
    if (error instanceof GitOutputNotUtf8) {
      throw new FlowError(`${branch} changes a path that is not valid UTF-8`);
    }
    throw error;
  }
  const [submodule] = gitlinkPaths(raw);
  if (submodule !== undefined) {
    throw new FlowError(`${branch} changes a submodule entry: ${submodule}`);
  }
}

type TipStanding = "nothing" | "already" | "squash" | "unlanded";

interface TipReading {
  readonly commits: number;
  readonly standing: TipStanding;
}

function readTip(git: Git, flowRef: string, tip: string): TipReading {
  const commits = listedCommits(git, `${flowRef}..${tip}`).length;
  if (commits === 0) return { commits, standing: "nothing" };
  if (unlandedCommitCount(git, flowRef, tip) === 0) return { commits, standing: "already" };
  const lastCommitPaths = commits > 1 ? changedPaths(git, tip) : [];
  const squash = landVerdict(commits, lastCommitPaths) === "squash";
  return { commits, standing: squash ? "squash" : "unlanded" };
}

function cherryPick(git: Git, range: string): boolean {
  try {
    return git.run("cherry-pick", range).status === 0;
  } catch (error) {
    if (error instanceof GitTimeout) git.recover("cherry-pick", "--abort");
    throw error;
  }
}

function integrate(git: Git, flowRef: string, tip: string): LandOutcome {
  const { commits, standing } = readTip(git, flowRef, tip);
  if (standing === "nothing") return { kind: "landed", mode: "nothing", shas: [] };
  if (standing === "already") {
    return { kind: "landed", mode: "already", shas: equivalentShas(git, flowRef, tip) };
  }
  if (standing === "squash") {
    throw new FlowError(`${tip} is ${commits} commits ahead of ${flowRef}; squash`);
  }
  const before = git.output("rev-parse", "HEAD");
  if (git.run("merge", "--ff-only", "--quiet", tip).status === 0) {
    return { kind: "landed", mode: "ff", shas: listedCommits(git, `${before}..HEAD`) };
  }
  const range = `${flowRef}..${tip}`;
  if (cherryPick(git, range)) {
    return { kind: "landed", mode: "picked", shas: listedCommits(git, `${before}..HEAD`) };
  }
  git.recover("cherry-pick", "--abort");
  return { kind: "conflict", reason: `cherry-pick ${range} did not apply` };
}

export function landWorkOrder(
  flow: Flow,
  workOrder: string,
  tip: string,
  site: LandSite,
  deadlineAt: number,
): LandOutcome {
  if (SHARED_BRANCHES.includes(flow.branch)) {
    throw new FlowError(`flow branch ${flow.branch} is shared; land refuses`);
  }
  if (flow.repo !== null) ensureCheckout(flow.root, flow.branch, flow.checkout, deadlineAt);
  const git = landGit(flow.checkout, site, deadlineAt);
  const current = git.output("rev-parse", "--abbrev-ref", "HEAD");
  if (current !== flow.branch) {
    throw new FlowError(`main tree is on ${current}, flow branch is ${flow.branch}`);
  }
  if (site === "outside-sandbox") {
    refuseSubmoduleEntry(git, flow.branch, branchOf(flow, workOrder), tip);
  }
  return integrate(git, flow.branch, tip);
}

export type FlowDocuments = (name: string, shown: string) => string | null;

function readFlowDocument(flowDir: string, name: string, shown: string): string | null {
  if (contained(flowDir, name) === null) {
    throw new FlowError(`${shown} is outside the flow directory`);
  }
  const document = readSmallFile(resolve(flowDir, name), FLOW_DOCUMENT_MAX_BYTES);
  if (document.kind === "absent") return null;
  if (document.kind === "refused") throw new FlowError(`${shown} unreadable (${document.code})`);
  return decodeUtf8(document.bytes, "keep");
}

export function flowDocuments(book: string): FlowDocuments {
  const flowDir = dirname(book);
  const texts = new Map<string, string | null>();
  return (name, shown) => {
    const known = texts.get(name);
    if (known !== undefined) return known;
    const text = readFlowDocument(flowDir, name, shown);
    texts.set(name, text);
    return text;
  };
}

export function planOfRecord(entries: readonly Entry[], documents: FlowDocuments): Plan | null {
  const name = planOfRecordName(entries);
  if (name === null) return null;
  const text = documents(name, `plan of record ${name}`);
  if (text === null) throw new FlowError(`plan of record ${name} not found`);
  const { plan, problems } = parsePlan(name, text);
  if (plan === null) throw new FlowError(`plan of record ${problems.join("; ")}`);
  return plan;
}

function packetsOf(plan: Plan, documents: FlowDocuments): ReadonlyMap<number, string | null> {
  return new Map(plan.tasks.map((task) => [task.number, documents(task.packet, task.packet)]));
}

interface OwnCommits {
  readonly own: readonly string[];
  readonly ownLastCommitPaths: readonly string[];
}

interface LandingTip extends TipReading, OwnCommits {
  readonly branch: string;
  readonly sha: string;
}

const NO_OWN_COMMITS: OwnCommits = { own: [], ownLastCommitPaths: [] };

function ownCommits(git: Git, branch: string, tip: string): OwnCommits {
  const opened = git.run("rev-parse", "--verify", "--quiet", `${openRef(branch)}^{commit}`);
  if (opened.status !== 0) return NO_OWN_COMMITS;
  const start = opened.stdout.toString("utf8").trim();
  const readLimit = `--max-count=${OWN_COMMITS_READ_LIMIT}`;
  const own = listedCommits(git, "--first-parent", readLimit, `${start}..${tip}`);
  return { own, ownLastCommitPaths: own.length > 1 ? changedPaths(git, tip) : [] };
}

function landingTip(flow: Flow, workOrder: string, site: LandSite, deadlineAt: number): LandingTip {
  const branch = branchOf(flow, workOrder);
  const git = landGit(flow.root, site, deadlineAt);
  const found = git.run("rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`);
  if (found.status !== 0) throw new FlowError(`${branch} is not a branch of ${flow.root}`);
  const sha = found.stdout.toString("utf8").trim();
  const reading = readTip(git, flow.branch, sha);
  const owned = reading.commits === 0 ? ownCommits(git, branch, sha) : NO_OWN_COMMITS;
  return { branch, sha, ...reading, ...owned };
}

type Refusal = readonly [number, string];

interface Refused {
  readonly kind: "refused";
  readonly refusal: Refusal;
}

interface Accepted<Value> {
  readonly kind: "accepted";
  readonly value: Value;
}

type Refusable<Value> = Refused | Accepted<Value>;

function refusedFor(lines: readonly string[]): Refused {
  return { kind: "refused", refusal: [EXIT_OWNER_ACTION, lines.join("\n")] };
}

function accepted<Value>(value: Value): Accepted<Value> {
  return { kind: "accepted", value };
}

function unrecorded(kind: "open" | "recorded", workOrder: string): Refused {
  if (kind === "recorded") {
    return { kind: "refused", refusal: [EXIT_OK, `already recorded ${workOrder}`] };
  }
  return refusedFor([`${workOrder} is not closed by a DONE`]);
}

function scriptAddition(text: string, numberedEntries: readonly string[], rules: Rules): string {
  const entries = numberedEntries.join(ENTRY_SEPARATOR);
  const { addition, problems } = checkedAddition(text, entries, rules);
  if (problems.length > 0) {
    throw new RangeError(`script entry breaks the book rules: ${problems.join("; ")}`);
  }
  return addition;
}

type ClosedWorkOrder = Extract<Closure, { readonly kind: "closed" }>;

type Landed = Extract<LandOutcome, { readonly kind: "landed" }>;

interface TipCheck {
  readonly problem: string | null;
  readonly unrecordedShas: readonly string[];
}

function tipCheck(
  closing: ClosedWorkOrder,
  plan: Plan | null,
  entries: readonly Entry[],
  tip: LandingTip,
): TipCheck {
  const { branch } = tip;
  const commitsRequired = requiresCommits(closing.workOrder, plan, entries);
  const recorded = entries.flatMap((entry) => landedRecordOf(entry) ?? []);
  const unrecordedShas = unrecordedOwnShas(tip.own, tip.ownLastCommitPaths, recorded);
  const { done } = closing;
  const problem =
    evidenceTipProblem(done, branch, tip.sha, tip.commits, commitsRequired, unrecordedShas) ??
    (tip.standing === "squash" ? squashProblem(branch, tip.commits) : null);
  return { problem, unrecordedShas };
}

function recordedLanding(landed: Landed, unrecordedShas: readonly string[]): Landed {
  const landedUnrecorded = landed.mode === "nothing" && unrecordedShas.length > 0;
  return landedUnrecorded ? { kind: "landed", mode: "already", shas: unrecordedShas } : landed;
}

function worktreeRootOf(root: string, worktrees: string): string {
  const worktreeRoot = contained(root, worktrees);
  if (worktreeRoot === null) throw new FlowError("worktree root outside the project");
  return worktreeRoot;
}

function holdsGitEntry(directory: string): boolean {
  return lstatSync(`${directory}/${GIT_ENTRY}`, { throwIfNoEntry: false }) !== undefined;
}

function refuseBookOutsideRepository(root: string, book: string): void {
  const resolvedRoot = resolvePath(root);
  const resolvedBook = resolvePath(book);
  if (!isWithin(resolvedBook, resolvedRoot)) {
    throw new FlowError(`book is not in the repository of the current directory: ${root}`);
  }
  for (const directory of routeOf(resolvedBook).slice(1)) {
    if (directory === resolvedRoot) return;
    if (holdsGitEntry(directory))
      throw new FlowError(`book is in a nested repository: ${directory}`);
  }
}

function refuseLinkedCheckout(root: string): void {
  if (!isMainCheckout(root)) {
    throw new FlowError(`not a main checkout: ${root}/${GIT_ENTRY} is not a directory`);
  }
}

function writableRoots(root: string): readonly string[] {
  const roots = [root, SHARED_TEMP_DIR, resolve(tmpdir())];
  return [...roots, ...roots.map(resolvePath)];
}

function existingFileIdentities(paths: Iterable<string>): ReadonlySet<string> {
  const identities = new Set<string>();
  for (const path of new Set(paths)) {
    try {
      const status = statSync(path, { bigint: true });
      identities.add(fileIdentity(status.dev, status.ino));
    } catch (error) {
      if (isSystemError(error) && ABSENT_PATH_CODES.has(error.code ?? "")) continue;
      throw error;
    }
  }
  return identities;
}

function refuseAgentWritableConfigInclude(git: Git): void {
  let listing: string;
  try {
    listing = git.output("config", "--list", "--show-origin", "-z");
  } catch (error) {
    if (error instanceof GitOutputNotUtf8) {
      throw new FlowError("git config holds a value that is not valid UTF-8");
    }
    throw error;
  }
  const roots = writableRoots(git.cwd);
  for (const { origin, value } of configIncludes(listing)) {
    const target = includeTarget(origin, homeExpanded(value, homedir()), git.cwd);
    const shownTarget = normalize(target);
    const resolvedSteps = routeOf(target).map(resolvePath);
    let stepIdentities: ReadonlySet<string>;
    let rootIdentities: ReadonlySet<string>;
    try {
      stepIdentities = existingFileIdentities(resolvedSteps.flatMap(routeOf));
      rootIdentities = existingFileIdentities(roots);
    } catch (error) {
      if (!isSystemError(error)) throw error;
      throw new FlowError(
        `cannot check git config include ${shownTarget}: ${systemMessage(error)}`,
      );
    }
    if (reachesWritableRoot(target, resolvedSteps, roots, stepIdentities, rootIdentities)) {
      throw new FlowError(`git config includes a file agents can write: ${shownTarget}`);
    }
  }
}

function workspaceRoot(book: string): string {
  const docs = dirname(dirname(resolvePath(book)));
  if (basename(docs) !== AGENT_DOCS) {
    throw new FlowError(`book is not in ${AGENT_DOCS}/<flow>/: ${book}`);
  }
  return dirname(docs);
}

function flowRoot(book: string, site: LandSite, cwd: string, deadlineAt: number): string {
  if (site === "session") {
    const bookDir = dirname(resolvePath(book));
    return gitAt(bookDir, [], deadlineAt).output("rev-parse", "--show-toplevel");
  }
  const root = landGit(cwd, site, deadlineAt).output("rev-parse", "--show-toplevel");
  refuseBookOutsideRepository(root, book);
  refuseLinkedCheckout(root);
  refuseAgentWritableConfigInclude(landGit(root, site, deadlineAt));
  return root;
}

export function loadWorkspace(book: string, site: LandSite, cwd: string): Workspace {
  return workspaceOf(loadBook(book).text, book, site, cwd);
}

function readDraft(path: string): string {
  try {
    return decodeUtf8(readFileSync(path), "keep");
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") {
      throw new UsageError(`draft not found: ${path}`);
    }
    throw error;
  }
}

function scratchOf(root: string, slug: string): string {
  return `${worktreeRootOf(root, DEFAULT_WORKTREES)}/${scratchName(slug)}`;
}

function workspaceOf(
  text: string,
  book: string,
  site: LandSite,
  cwd: string,
  deadlineAt: number = NO_DEADLINE,
): Workspace {
  const header = parseHeader(text);
  const { entries } = parseBook(text);
  if (header.perRepo) return perRepoWorkspace(header, entries, book, site, deadlineAt);
  const root = flowRoot(book, site, cwd, deadlineAt);
  const flow: Flow = {
    root,
    branch: header.branch,
    links: depsLinks(entries),
    slug: header.slug,
    worktreeRoot: worktreeRootOf(root, header.worktrees),
    opened: openedBranches(openedWorkOrders(entries), header.slug),
    checkout: root,
    repo: null,
  };
  return {
    flows: [flow],
    workOrderRepos: new Map(),
    perRepo: false,
    scratch: scratchOf(root, header.slug),
  };
}

function openedBranches(opened: readonly Entry[], slug: string): ReadonlyMap<string, string> {
  return new Map(opened.map((entry) => [entry.id, branchOfWorkOrder(entry, slug)]));
}

function perRepoWorkspace(
  header: BookHeader,
  entries: readonly Entry[],
  book: string,
  site: LandSite,
  deadlineAt: number,
): Workspace {
  if (site === "outside-sandbox") {
    throw new FlowError("a per-repo book lands from the git-manager session");
  }
  const workspace = workspaceRoot(book);
  const worktreeRoot = worktreeRootOf(workspace, header.worktrees);
  const links = depsLinks(entries);
  const opened = openedWorkOrders(entries);
  const workOrderRepos = new Map(
    opened.flatMap((entry) => {
      const repo = namedProject(entry)?.repo;
      return repo === undefined || repo === null ? [] : [[entry.id, repo] as const];
    }),
  );
  const joined = new Set(entries.flatMap((entry) => repoJoin(entry)?.name ?? []));
  const flows = [...joined].map((repo): Flow => {
    const repository = childRepository(workspace, repo);
    const integration = `${worktreeRoot}/${integrationName(header.slug, repo)}`;
    return {
      root: repository,
      branch: header.branch,
      links: repoLinks(links, repo),
      slug: header.slug,
      worktreeRoot,
      opened: openedBranches(
        opened.filter((entry) => workOrderRepos.get(entry.id) === repo),
        header.slug,
      ),
      checkout: branchCheckout(repository, header.branch, deadlineAt) ?? integration,
      repo,
    };
  });
  return { flows, workOrderRepos, perRepo: true, scratch: scratchOf(workspace, header.slug) };
}

function openNamedWorktrees(
  workspace: Workspace,
  opening: readonly Entry[],
  deadlineAt: number,
): void {
  const flows = new Map(opening.map((entry) => [entry.id, flowFor(workspace, entry.id)]));
  const worktreeFor = (entry: Entry): { flow: Flow; worktree: string } => {
    const flow = flows.get(entry.id);
    if (flow === undefined) throw new RangeError(`${entry.id} has no flow`);
    return { flow, worktree: worktreeOf(flow, entry.id) };
  };
  for (const entry of opening) {
    const named = namedProject(entry)?.path ?? null;
    const { worktree } = worktreeFor(entry);
    if (named === null || `${resolvePath(dirname(named))}/${basename(named)}` !== worktree) {
      throw new FlowError(`${entry.id} names ${named}, its worktree is ${worktree}`);
    }
  }
  for (const entry of opening) {
    const { flow, worktree } = worktreeFor(entry);
    openWorkOrder(flow, entry.id, worktree, deadlineAt);
  }
}

type TrialVerdict =
  | { readonly tests: "none" }
  | {
      readonly tests: "green" | "red";
      readonly reason: string;
      readonly skipped: readonly number[];
      readonly log: string | null;
    };

type LandingTarget =
  | { readonly kind: "draft"; readonly draft: string }
  | { readonly kind: "closed"; readonly workOrder: string };

interface LandingRun {
  readonly book: string;
  readonly target: LandingTarget;
  readonly site: LandSite;
  readonly now: Date;
  readonly cwd: string;
  readonly limits: LandLimits;
  readonly warn: CliIo["err"];
  readonly deadlineAt: number;
  readonly rules: Rules;
  readonly documents: FlowDocuments;
}

interface Trial {
  readonly flow: Flow;
  readonly workOrder: string;
  readonly tip: string;
  readonly scratch: string;
}

interface TestedLanding {
  readonly flow: Flow;
  readonly tip: LandingTip;
  readonly trial: TrialVerdict;
}

interface ReadyLanding {
  readonly closing: ClosedWorkOrder;
  readonly landing: TestedLanding;
  readonly unrecordedShas: readonly string[];
}

type LandAttempt = LandOutcome | { readonly kind: "error"; readonly reason: string };

type LandingOutcome =
  | { readonly kind: "landed"; readonly flow: Flow; readonly record: LandedRecord }
  | {
      readonly kind: "conflict" | "error";
      readonly workOrder: string;
      readonly reason: string;
      readonly routed: string;
    };

interface CheckedBook {
  readonly addition: string;
  readonly ids: readonly string[];
  readonly text: string;
  readonly entries: readonly Entry[];
  readonly added: readonly Entry[];
}

interface Prepared {
  readonly tested: ReadonlyMap<string, TestedLanding>;
  readonly worktrees: WorktreeSite | null;
}

interface Settled {
  readonly ids: readonly string[];
  readonly outcomes: readonly LandingOutcome[];
}

const UNTESTED: TrialVerdict = { tests: "none" };
const NOTHING_TO_LAND: Prepared = { tested: new Map(), worktrees: null };

function unrun(cause: string): TrialVerdict {
  return { tests: "red", reason: `not run: ${cause}`, skipped: [], log: null };
}

function checkedBook(run: LandingRun, text: string, shownLine: ShownLine): Refusable<CheckedBook> {
  if (run.target.kind === "draft") return checkedDraft(run, run.target.draft, text, shownLine);
  const problems = checkBook(text, run.rules.roles, run.rules.matrix, null);
  if (problems.length > 0) return refusedFor(problemsAt(problems, shownLine));
  return accepted({ addition: "", ids: [], text, entries: parseBook(text).entries, added: [] });
}

function checkedDraft(
  run: LandingRun,
  draft: string,
  text: string,
  shownLine: ShownLine,
): Refusable<CheckedBook> {
  const numbered = numberDraft(draft, parseBook(text).entries, stampOf(run.now));
  const reserved = reservedAuthorProblems(parseBook(numbered.text).entries);
  if (reserved.length > 0) return refusedFor(reserved);
  const { addition, problems } = checkedAddition(text, numbered.text, run.rules);
  if (problems.length > 0) return refusedFor(problemsAt(problems, shownLine));
  const extended = text + addition;
  const entries = parseBook(extended).entries;
  const added = entries.filter((entry) => numbered.ids.includes(entry.id));
  const branchProblems = newTaskBranchProblems(extended, added);
  if (branchProblems.length > 0) return refusedFor(problemsAt(branchProblems, shownLine));
  const gateProblems = added.flatMap((entry) => planGateProblems(run, entry));
  if (gateProblems.length > 0) return refusedFor(gateProblems);
  return accepted({ addition, ids: numbered.ids, text: extended, entries, added });
}

function closingsOf(run: LandingRun, book: CheckedBook): Refusable<readonly ClosedWorkOrder[]> {
  if (run.target.kind === "draft") {
    return accepted(closedWorktreeOrders(book.entries, book.added));
  }
  const closure = closureOf(book.entries, run.target.workOrder);
  return closure.kind === "closed"
    ? accepted([closure])
    : unrecorded(closure.kind, run.target.workOrder);
}

function planGateProblems(run: LandingRun, entry: Entry): readonly string[] {
  const name = planNameOf(entry);
  if (name === null) return [];
  const text = run.documents(name, name);
  if (text === null) return [`${name} not found`];
  const { plan, problems } = parsePlan(name, text);
  if (plan === null) return problems;
  const prdName = prdNameOf(name);
  const packets = packetsOf(plan, run.documents);
  const gate = planProblems(plan, run.documents(prdName, prdName), packets, run.rules.roles);
  return entry.kind === "DEC" ? [...gate, ...baselineProblems(entry, plan, packets)] : gate;
}

function closedWorktreeOrders(
  entries: readonly Entry[],
  added: readonly Entry[],
): readonly ClosedWorkOrder[] {
  const opened = new Set(openedWorkOrders(entries).map((entry) => entry.id));
  const closed = added
    .filter((entry) => entry.kind === "DONE")
    .flatMap((entry) => referenceTokens(fieldValue(entry, "Closes")))
    .filter((id) => opened.has(id));
  return [...new Set(closed)].flatMap((id) => {
    const closure = closureOf(entries, id);
    return closure.kind === "closed" ? [closure] : [];
  });
}

function prepareScratch(scratch: string): void {
  if (isSymlink(scratch)) throw new FlowError(`scratch path ${scratch} is a symlink`);
  ignoreInMainCheckout(dirname(scratch));
  mkdirSync(`${scratch}/${LOGS_DIR}`, { recursive: true });
}

async function testedOnTrial(
  run: LandingRun,
  trial: Trial,
  commands: readonly string[],
  skipped: readonly number[],
): Promise<TrialVerdict> {
  const { flow, workOrder, scratch } = trial;
  const hex8 = randomBytes(HEX8_BYTES).toString("hex");
  const logName = `${workOrder}-tests-${hex8}.log`;
  const logPath = `${scratch}/${LOGS_DIR}/${logName}`;
  const worktree = `${scratch}/trial-${flow.repo ?? SINGLE_REPO_TRIAL}-${workOrder}-${hex8}`;
  const links = linkPaths(flow, worktree);
  prepareScratch(scratch);
  const git = gitAt(flow.root, [], run.deadlineAt);
  git.output("worktree", "prune");
  try {
    git.output("worktree", "add", "--quiet", "--detach", worktree, flow.branch);
    linkDeps(flow, worktree);
    const integrated = integrate(gitAt(worktree, [], run.deadlineAt), TRIAL_BASE, trial.tip);
    if (integrated.kind === "conflict") return unrun("trial conflict");
    const tested = await runTestCommands(worktree, commands, testLimitMs(run), logPath);
    const shownLog = `${DEFAULT_WORKTREES}/${basename(scratch)}/${LOGS_DIR}/${logName}`;
    const log = exists(logPath) ? shownLog : null;
    return { tests: tested.result, reason: tested.reason, skipped, log };
  } finally {
    removeWorktree(flow, worktree, links, FORCED);
  }
}

function testLimitMs(run: LandingRun): number {
  const beforeLockedStep = run.deadlineAt - performance.now() - LOCKED_RESERVE_MS;
  return Math.floor(Math.min(run.limits.testRunLimitMs, beforeLockedStep));
}

async function trialVerdict(
  run: LandingRun,
  trial: Trial,
  closing: ClosedWorkOrder,
  plan: Plan | null,
  entries: readonly Entry[],
): Promise<TrialVerdict> {
  const tasks = plannedTasks(closing.workOrder, plan).map((task) => task.number);
  try {
    const packets =
      plan === null ? new Map<number, string | null>() : packetsOf(plan, run.documents);
    const trialPlan = trialCommands(plan, tasks, entries, packets);
    if (trialPlan.kind === "stale") return unrun(`Test lines changed since ${trialPlan.baseline}`);
    if (trialPlan.commands.length === 0) return UNTESTED;
    return await testedOnTrial(run, trial, trialPlan.commands, trialPlan.skipped);
  } catch (error) {
    if (!(error instanceof FlowError)) throw error;
    return unrun(error.message);
  }
}

async function preparedLandings(run: LandingRun, book: CheckedBook): Promise<Refusable<Prepared>> {
  const repositoryFirst = run.target.kind === "closed" ? workspaceIn(run, book.text) : null;
  const closings = closingsOf(run, book);
  if (closings.kind === "refused") return closings;
  if (closings.value.length === 0) return accepted(NOTHING_TO_LAND);
  const workspace = repositoryFirst ?? workspaceIn(run, book.text);
  return testedLandings(run, workspace, book, closings.value);
}

async function testedLandings(
  run: LandingRun,
  workspace: Workspace,
  book: CheckedBook,
  closings: readonly ClosedWorkOrder[],
): Promise<Refusable<Prepared>> {
  const { entries } = book;
  const tested = new Map<string, TestedLanding>();
  const plan = planOfRecord(entries, run.documents);
  const read: (Omit<TestedLanding, "trial"> & { readonly closing: ClosedWorkOrder })[] = [];
  for (const closing of closings) {
    const workOrder = closing.workOrder.id;
    const flow = flowFor(workspace, workOrder);
    const tip = landingTip(flow, workOrder, run.site, run.deadlineAt);
    const { problem } = tipCheck(closing, plan, entries, tip);
    if (problem !== null) return refusedFor([problem]);
    read.push({ closing, flow, tip });
  }
  for (const { closing, flow, tip } of read) {
    const workOrder = closing.workOrder.id;
    const trial = { flow, workOrder, tip: tip.sha, scratch: workspace.scratch };
    const verdict =
      run.site === "session" ? await trialVerdict(run, trial, closing, plan, entries) : UNTESTED;
    tested.set(workOrder, { flow, tip, trial: verdict });
  }
  const worktrees = worktreeSite(workspace, run.book, parseHeader(book.text));
  return accepted({ tested, worktrees });
}

function landedWhy(run: LandingRun, landing: TestedLanding, closing: ClosedWorkOrder): string {
  const { trial, tip } = landing;
  if (trial.tests === "none") return UNTESTED_WHY[run.site];
  const { reason, skipped, log } = trial;
  const room = landedWhyRoom(closing.done.id, closing.workOrder.id);
  return trialWhy({ tip: tip.sha, reason, skipped, log }, room);
}

function entriesWith(text: string, numberedEntries: readonly string[]): readonly Entry[] {
  if (numberedEntries.length === 0) return parseBook(text).entries;
  return parseBook(`${text}${ENTRY_SEPARATOR}${numberedEntries.join(ENTRY_SEPARATOR)}\n`).entries;
}

function readyLandings(
  closings: readonly ClosedWorkOrder[],
  tested: ReadonlyMap<string, TestedLanding>,
  plan: Plan | null,
  entries: readonly Entry[],
): Refusable<readonly ReadyLanding[]> {
  const ready: ReadyLanding[] = [];
  for (const closing of closings) {
    const workOrder = closing.workOrder.id;
    const landing = tested.get(workOrder);
    if (landing === undefined) {
      throw new FlowError(`${workOrder} was closed while its tests ran; run the command again`);
    }
    const { problem, unrecordedShas } = tipCheck(closing, plan, entries, landing.tip);
    if (problem !== null) return refusedFor([problem]);
    ready.push({ closing, landing, unrecordedShas });
  }
  return accepted(ready);
}

function ownerConflict({ flow, tip }: TestedLanding): Refused {
  const repo = flow.repo === null ? "" : ` · repo ${flow.repo}`;
  return refusedFor([`conflict → owner: integrate ${tip.branch} onto ${flow.branch}${repo}`]);
}

function landAttempt(run: LandingRun, landing: TestedLanding, workOrder: string): LandAttempt {
  try {
    return landWorkOrder(landing.flow, workOrder, landing.tip.sha, run.site, run.deadlineAt);
  } catch (error) {
    if (!(error instanceof FlowError) || run.target.kind === "closed") throw error;
    return { kind: "error", reason: error.message };
  }
}

function routedDrafts(
  run: LandingRun,
  plan: Plan | null,
  text: string,
  numberedEntries: readonly string[],
  worktrees: WorktreeSite | null,
): string {
  if (run.site !== "session") return "";
  const entries = entriesWith(text, numberedEntries);
  const nothingLanded = entries.every((entry) => landedRecordOf(entry) === null);
  if (plan === null && nothingLanded) return "";
  const site = worktrees ?? worktreeSite(workspaceIn(run, text), run.book, parseHeader(text));
  return followUps(plan, entries, site, run.limits.maxOpened);
}

function workspaceIn(run: LandingRun, text: string): Workspace {
  return workspaceOf(text, run.book, run.site, run.cwd, run.deadlineAt);
}

function landAndRoute(
  run: LandingRun,
  book: CheckedBook,
  plan: Plan | null,
  ready: readonly ReadyLanding[],
  worktrees: WorktreeSite | null,
): { readonly addition: string; readonly result: Refusable<Settled> } {
  const stamp = stampOf(run.now);
  const scriptEntries: string[] = [];
  const scriptIds: string[] = [];
  const outcomes: LandingOutcome[] = [];
  const numbered = (scriptDraft: string): readonly string[] => {
    const next = numberDraft(scriptDraft, entriesWith(book.text, scriptEntries), stamp);
    scriptEntries.push(next.text);
    scriptIds.push(...next.ids);
    return next.ids;
  };
  for (const { closing, landing, unrecordedShas } of ready) {
    const workOrder = closing.workOrder.id;
    const closedBy = closing.done.id;
    const tasks = plannedTasks(closing.workOrder, plan).map((task) => task.number);
    const attempt = landAttempt(run, landing, workOrder);
    if (attempt.kind !== "landed") {
      if (run.target.kind === "closed") {
        return { addition: "", result: ownerConflict(landing) };
      }
      const { kind, reason } = attempt;
      const { branch } = landing.tip;
      const [routed] = numbered(failureDraft({ workOrder, closedBy, kind, reason, tasks, branch }));
      if (routed === undefined) throw new RangeError(`no work order drafted for ${workOrder}`);
      outcomes.push({ kind, workOrder, reason, routed });
      continue;
    }
    const { shas, mode } = recordedLanding(attempt, unrecordedShas);
    const record: LandedRecord = { workOrder, shas, mode, tasks, tests: landing.trial.tests };
    numbered(landedDraft({ record, closedBy, why: landedWhy(run, landing, closing) }));
    outcomes.push({ kind: "landed", flow: landing.flow, record });
  }
  const routed = routedDrafts(run, plan, book.text, scriptEntries, worktrees);
  if (routed !== "") numbered(routed);
  const script =
    scriptEntries.length === 0 ? "" : scriptAddition(book.text, scriptEntries, run.rules);
  const written = book.text + script;
  const ids = [...book.ids, ...scriptIds];
  const opening = openedWorkOrders(parseBook(written).entries.filter(({ id }) => ids.includes(id)));
  if (opening.length > 0) openNamedWorktrees(workspaceIn(run, written), opening, run.deadlineAt);
  return { addition: book.addition + script, result: accepted({ ids, outcomes }) };
}

function settleUnderLock(
  run: LandingRun,
  tested: ReadonlyMap<string, TestedLanding>,
  worktrees: WorktreeSite | null,
  text: string,
  shownLine: ShownLine,
): { readonly addition: string; readonly result: Refusable<Settled> } {
  const unwritten = (result: Refused) => ({ addition: "", result });
  const stopLines = standingStopLines(run.book, text);
  if (stopLines.length > 0) return unwritten(refusedFor(stopLines));
  const checked = checkedBook(run, text, shownLine);
  if (checked.kind === "refused") return unwritten(checked);
  const book = checked.value;
  const closings = closingsOf(run, book);
  if (closings.kind === "refused") return unwritten(closings);
  const joining = book.added.flatMap((entry) => repoJoin(entry) ?? []);
  if (joining.length > 0 && parseHeader(book.text).perRepo) {
    joinRepositories(book.text, run.book, joining);
  }
  const plan = planOfRecord(book.entries, run.documents);
  const ready = readyLandings(closings.value, tested, plan, book.entries);
  if (ready.kind === "refused") return unwritten(ready);
  return landAndRoute(run, book, plan, ready.value, worktrees);
}

function underBookLock<Result>(run: LandingRun, work: BookWork<Result>): readonly [Result, number] {
  const beforeHold = run.deadlineAt - performance.now() - LOCK_HOLD_RESERVE_MS;
  const waitLimitMs = Math.min(LOCK_WAIT_LIMIT_MS, beforeHold);
  if (waitLimitMs <= 0) throw new FlowError(APPEND_DEADLINE_SPENT);
  const [result, lockedAt] = withBookLock(
    run.book,
    () => {
      const lockedAt = performance.now();
      return [appendWithStatus(run.book, run.now, run.warn, work), lockedAt] as const;
    },
    waitLimitMs,
  );
  return [result, Math.round(performance.now() - lockedAt)];
}

function worktreeSite(workspace: Workspace, book: string, header: BookHeader): WorktreeSite {
  const [flow] = workspace.flows;
  const worktreeRoot = flow?.worktreeRoot ?? worktreeRootOf(workspaceRoot(book), header.worktrees);
  return { worktreeRoot, slug: header.slug };
}

function outcomeLine(outcome: LandingOutcome, heldMs: number): string {
  if (outcome.kind !== "landed") {
    const routed = `${outcome.kind} ${outcome.workOrder} → ${outcome.routed} ${GIT_MANAGER}`;
    return outcome.kind === "conflict" ? routed : `${routed}: ${outcome.reason}`;
  }
  const { record, flow } = outcome;
  const shas = record.shas.join(",") || NOTHING_LANDED;
  const repo = flow.repo === null ? "" : ` · repo ${flow.repo}`;
  const landed = `landed ${record.workOrder} ${shas} (${record.mode})`;
  return `${landed} · tests ${record.tests} · lock ${heldMs} ms${repo}`;
}

interface SettledLines {
  readonly ids: readonly string[];
  readonly landings: readonly string[];
}

async function settle(
  book: string,
  target: LandingTarget,
  site: LandSite,
  now: Date,
  cwd: string,
  limits: LandLimits,
  warn: CliIo["err"],
): Promise<Refusable<SettledLines>> {
  const run: LandingRun = {
    book,
    target,
    site,
    now,
    cwd,
    limits,
    warn,
    deadlineAt: performance.now() + limits.appendDeadlineMs,
    rules: loadRules(),
    documents: flowDocuments(book),
  };
  const { text, shownLine } = loadBook(book);
  const checked = checkedBook(run, text, shownLine);
  if (checked.kind === "refused") return checked;
  const prepared = await preparedLandings(run, checked.value);
  if (prepared.kind === "refused") return prepared;
  const { tested, worktrees } = prepared.value;
  const [settled, heldMs] = underBookLock(run, (fresh, freshShownLine) =>
    settleUnderLock(run, tested, worktrees, fresh, freshShownLine),
  );
  if (settled.kind === "refused") return settled;
  const { ids, outcomes } = settled.value;
  return accepted({ ids, landings: outcomes.map((outcome) => outcomeLine(outcome, heldMs)) });
}

export async function appendDraft(
  book: string,
  draft: string,
  now: Date,
  cwd: string,
  limits: LandLimits = DEFAULT_LAND_LIMITS,
  warn: CliIo["err"] = processIo.err,
): Promise<readonly [number, string]> {
  const settled = await settle(book, { kind: "draft", draft }, "session", now, cwd, limits, warn);
  if (settled.kind === "refused") return settled.refusal;
  const { ids, landings } = settled.value;
  return [EXIT_OK, [ids.join(" "), ...landings].join("\n")];
}

export async function settleWorkOrder(
  book: string,
  workOrder: string,
  site: LandSite,
  now: Date,
  cwd: string,
  limits: LandLimits = DEFAULT_LAND_LIMITS,
  warn: CliIo["err"] = processIo.err,
): Promise<readonly [number, string]> {
  const settled = await settle(book, { kind: "closed", workOrder }, site, now, cwd, limits, warn);
  if (settled.kind === "refused") return settled.refusal;
  return [EXIT_OK, settled.value.landings.join("\n")];
}

interface Invocation {
  readonly command: Command;
  readonly book: string;
  readonly target: string | null;
  readonly site: LandSite;
}

function isCommand(value: string): value is Command {
  return COMMANDS.has(value);
}

function parseInvocation(argv: readonly string[]): Invocation {
  if (argv.includes(REMOVED_FLAG)) {
    throw new UsageError(`${REMOVED_FLAG} was removed: run land without flags`);
  }
  let parsed: ReturnType<typeof parseAll>;
  try {
    parsed = parseAll(argv);
  } catch (error) {
    if (!isParseArgsError(error)) throw error;
    throw new UsageError(`${USAGE}: ${error.message}`);
  }
  const inSession = parsed.values["in-session"] ?? false;
  const [command = "", book, target, ...surplus] = parsed.positionals;
  if (!isCommand(command) || book === undefined || surplus.length > 0) {
    throw new UsageError(USAGE);
  }
  if (inSession && command !== "land") {
    throw new UsageError(`${USAGE}: --in-session applies to land only`);
  }
  if ((command === "clean") !== (target === undefined)) {
    throw new UsageError(
      `${USAGE}: open and land take a work order, append a draft file, clean takes none`,
    );
  }
  const site = command === "land" && !inSession ? "outside-sandbox" : "session";
  return { command, book, target: target ?? null, site };
}

function parseAll(argv: readonly string[]) {
  return parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
}

function isParseArgsError(error: unknown): error is Error {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code.startsWith(PARSE_ARGS_ERROR_PREFIX)
  );
}

function isRefusal(error: unknown): error is Error {
  return (
    error instanceof FlowError ||
    error instanceof UsageError ||
    error instanceof BookNotFound ||
    error instanceof BookLockTimeout ||
    error instanceof BookLockUnavailable ||
    error instanceof BookSwapped ||
    error instanceof BookUnreadable
  );
}

async function run(invocation: Invocation, io: CliIo): Promise<number> {
  const { command, book, target, site } = invocation;
  const cwd = process.cwd();
  if (command === "clean") {
    io.out(cleanFlow(loadWorkspace(book, site, cwd)));
    return EXIT_OK;
  }
  if (target === null) throw new RangeError(`${command} parsed without a target`);
  if (command === "append") {
    const [code, output] = await appendDraft(
      book,
      readDraft(target),
      io.now(),
      cwd,
      DEFAULT_LAND_LIMITS,
      io.err,
    );
    io.out(output);
    return code;
  }
  const workOrder = workOrderId(target);
  if (command === "open") {
    const flow = flowFor(loadWorkspace(book, site, cwd), workOrder);
    io.out(openWorkOrder(flow, workOrder, worktreeOf(flow, workOrder)));
    return EXIT_OK;
  }
  const [code, line] = await settleWorkOrder(
    book,
    workOrder,
    site,
    io.now(),
    cwd,
    DEFAULT_LAND_LIMITS,
    io.err,
  );
  io.out(line);
  return code;
}

export async function main(argv: readonly string[], io: CliIo): Promise<number> {
  if (wantsHelp(argv)) {
    io.out(USAGE);
    return EXIT_OK;
  }
  try {
    return await run(parseInvocation(argv), io);
  } catch (error) {
    if (!isRefusal(error)) throw error;
    io.err(`error: ${error.message}`);
    return EXIT_USAGE;
  }
}
