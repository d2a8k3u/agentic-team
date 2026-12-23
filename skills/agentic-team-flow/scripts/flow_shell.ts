import { spawnSync } from "node:child_process";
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
import {
  AGENT_DOCS,
  type BookHeader,
  checkBook,
  checkedAddition,
  DEFAULT_WORKTREES,
  type Entry,
  EXIT_OK,
  EXIT_USAGE,
  type LandMode,
  landedRecordOf,
  NOTHING_LANDED,
  numberDraft,
  parseBook,
  parseHeader,
  type Rules,
  reservedAuthorProblems,
  scratchName,
  UsageError,
} from "./book_core.ts";
import { BookLockTimeout, BookLockUnavailable, BookNotFound, withBookLock } from "./book_lock.ts";
import { BookSwapped, loadRules, stampOf, standingStopLines, withBookFile } from "./book_shell.ts";
import { type CliIo, wantsHelp } from "./cli.ts";
import {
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
  ownsPlanTask,
  plannedTasks,
  planOfRecordName,
  type RepoJoin,
  reachesWritableRoot,
  repoJoin,
  repoLinks,
  routeOf,
  SHARED_BRANCHES,
  squashProblem,
  unrecordedOwnShas,
  type Workspace,
  workOrderId,
  worktreeOf,
} from "./flow_core.ts";
import { contained, isSystemError, isWithin, resolvePath } from "./paths.ts";
import { type Plan, parsePlan } from "./plan_core.ts";
import { landedDraft } from "./route_core.ts";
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
const NO_DEADLINE = Number.POSITIVE_INFINITY;
const GIT_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const HOOKS_DISABLED: readonly string[] = ["-c", "core.hooksPath=/dev/null"];
const LFS_SMUDGE_SKIPPED: GitEnv = { GIT_LFS_SKIP_SMUDGE: "1" };
const OPEN_REF_PREFIX = "refs/flow/open/";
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

function branchExists(root: string, branch: string): boolean {
  return gitAt(root).run("rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).status === 0;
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

function refuseForeignWorktree(root: string, worktree: string, branch: string): void {
  if (worktreeBranches(root).get(resolvePath(worktree)) !== `refs/heads/${branch}`) {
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

function openRefOf(workOrder: string): string {
  return `${OPEN_REF_PREFIX}${workOrder}`;
}

export function openWorkOrder(flow: Flow, workOrder: string, worktree: string): string {
  const branch = `flow/${workOrder}`;
  refuseSymlinkedWorktree(worktree);
  if (exists(worktree)) {
    refuseForeignWorktree(flow.root, worktree, branch);
  } else {
    ignoreInMainCheckout(dirname(worktree));
    const git = gitAt(flow.root);
    if (branchExists(flow.root, branch)) {
      git.output("worktree", "add", "--quiet", worktree, branch);
    } else {
      const start = git.output("rev-parse", "--verify", `${flow.branch}^{commit}`);
      git.output("worktree", "add", "--quiet", "-b", branch, worktree, start);
      git.output("update-ref", openRefOf(workOrder), start);
    }
  }
  const paths = linkPaths(flow, worktree);
  flow.links.forEach((link, index) => {
    const linkPath = paths[index];
    if (linkPath === undefined || isSymlink(linkPath)) return;
    mkdirSync(dirname(linkPath), { recursive: true });
    symlinkSync(`${flow.root}/${link}`, linkPath);
  });
  const repo = flow.repo === null ? "" : ` · repo ${flow.repo}`;
  return `Project ${worktree} · branch ${branch}${repo} · base ${flow.branch}`;
}

function linkPaths(flow: Flow, worktree: string): readonly string[] {
  for (const link of flow.links) {
    if (contained(worktree, posix.dirname(link)) === null) {
      throw new FlowError(`deps link ${link} escapes the worktree`);
    }
  }
  return flow.links.map((link) => `${worktree}/${link}`);
}

function removeWorktree(flow: Flow, worktree: string, links: readonly string[]): boolean {
  if (!exists(worktree)) return true;
  for (const linkPath of links) {
    if (isSymlink(linkPath)) unlinkSync(linkPath);
  }
  return gitAt(flow.root).run("worktree", "remove", worktree).status === 0;
}

function unlandedCommitCount(git: Git, flowBranch: string, head: string): number {
  const listing = git.output("cherry", flowBranch, head);
  return listing.split("\n").filter((line) => line.startsWith("+")).length;
}

function cleanWorkOrder(flow: Flow, workOrder: string): string | null {
  const branch = `flow/${workOrder}`;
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
  gitAt(flow.root).output("update-ref", "-d", openRefOf(workOrder));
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
    flow.opened.flatMap((workOrder) => cleanWorkOrder(flow, workOrder) ?? []),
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
    refuseSubmoduleEntry(git, flow.branch, `flow/${workOrder}`, tip);
  }
  return integrate(git, flow.branch, tip);
}

function planOfRecord(book: string, entries: readonly Entry[]): Plan | null {
  const name = planOfRecordName(entries);
  if (name === null) return null;
  const path = contained(dirname(book), name);
  if (path === null) throw new FlowError(`plan of record ${name} is outside the flow directory`);
  let text: string;
  try {
    text = decodeUtf8(readFileSync(path), "keep");
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") {
      throw new FlowError(`plan of record ${name} not found`);
    }
    throw error;
  }
  const { plan, problems } = parsePlan(name, text);
  if (plan === null) throw new FlowError(`plan of record ${problems.join("; ")}`);
  return plan;
}

interface OwnCommits {
  readonly own: readonly string[];
  readonly ownLastCommitPaths: readonly string[];
}

interface LandingTip extends TipReading, OwnCommits {
  readonly sha: string;
}

const NO_OWN_COMMITS: OwnCommits = { own: [], ownLastCommitPaths: [] };

function ownCommits(git: Git, workOrder: string, tip: string): OwnCommits {
  const opened = git.run("rev-parse", "--verify", "--quiet", `${openRefOf(workOrder)}^{commit}`);
  if (opened.status !== 0) return NO_OWN_COMMITS;
  const start = opened.stdout.toString("utf8").trim();
  const readLimit = `--max-count=${OWN_COMMITS_READ_LIMIT}`;
  const own = listedCommits(git, "--first-parent", readLimit, `${start}..${tip}`);
  return { own, ownLastCommitPaths: own.length > 1 ? changedPaths(git, tip) : [] };
}

function landingTip(flow: Flow, workOrder: string, site: LandSite, deadlineAt: number): LandingTip {
  const branch = `flow/${workOrder}`;
  const git = landGit(flow.root, site, deadlineAt);
  const found = git.run("rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`);
  if (found.status !== 0) throw new FlowError(`${branch} is not a branch of ${flow.root}`);
  const sha = found.stdout.toString("utf8").trim();
  const reading = readTip(git, flow.branch, sha);
  const owned = reading.commits === 0 ? ownCommits(git, workOrder, sha) : NO_OWN_COMMITS;
  return { sha, ...reading, ...owned };
}

type Refusal = readonly [number, string];

type Settlement =
  | { readonly kind: "refused"; readonly refusal: Refusal }
  | { readonly kind: "conflict" }
  | { readonly kind: "landed"; readonly mode: LandMode; readonly shas: readonly string[] };

interface LandRequest {
  readonly book: string;
  readonly workOrder: string;
  readonly flow: Flow;
  readonly tip: LandingTip;
  readonly site: LandSite;
  readonly now: Date;
  readonly deadlineAt: number;
}

interface CheckedBook {
  readonly text: string;
  readonly entries: readonly Entry[];
  readonly rules: Rules;
}

function unrecorded(kind: "open" | "recorded", workOrder: string): Refusal {
  if (kind === "recorded") return [EXIT_OK, `already recorded ${workOrder}`];
  return [EXIT_OWNER_ACTION, `${workOrder} is not closed by a DONE`];
}

function scriptAddition(book: CheckedBook, draft: string, now: Date): string {
  const numbered = numberDraft(draft, book.entries, stampOf(now));
  const { addition, problems } = checkedAddition(book.text, numbered.text, book.rules);
  if (problems.length > 0) {
    throw new RangeError(`script entry breaks the book rules: ${problems.join("; ")}`);
  }
  return addition;
}

function landUnderLock(
  request: LandRequest,
  text: string,
): { readonly addition: string; readonly result: Settlement } {
  const { book, workOrder, flow, tip, site } = request;
  const unwritten = (result: Settlement) => ({ addition: "", result });
  const refused = (exit: number, lines: readonly string[]) =>
    unwritten({ kind: "refused", refusal: [exit, lines.join("\n")] });
  const stopLines = standingStopLines(book, text);
  if (stopLines.length > 0) return refused(EXIT_OWNER_ACTION, stopLines);
  const rules = loadRules();
  const bookProblems = checkBook(text, rules.roles, rules.matrix, null);
  if (bookProblems.length > 0) return refused(EXIT_OWNER_ACTION, bookProblems);
  const { entries } = parseBook(text);
  const closure = closureOf(entries, workOrder);
  if (closure.kind !== "closed") {
    return unwritten({ kind: "refused", refusal: unrecorded(closure.kind, workOrder) });
  }
  const plan = planOfRecord(book, entries);
  const planOwned = ownsPlanTask(closure.workOrder, plan);
  const recorded = entries.flatMap((entry) => landedRecordOf(entry) ?? []);
  const unrecordedShas = unrecordedOwnShas(tip.own, tip.ownLastCommitPaths, recorded);
  const tipProblem =
    evidenceTipProblem(closure.done, workOrder, tip.sha, tip.commits, planOwned, unrecordedShas) ??
    (tip.standing === "squash" ? squashProblem(workOrder, tip.commits) : null);
  if (tipProblem !== null) return refused(EXIT_OWNER_ACTION, [tipProblem]);
  const outcome = landWorkOrder(flow, workOrder, tip.sha, site, request.deadlineAt);
  if (outcome.kind === "conflict") return unwritten({ kind: "conflict" });
  const landedUnrecorded = outcome.mode === "nothing" && unrecordedShas.length > 0;
  const mode: LandMode = landedUnrecorded ? "already" : outcome.mode;
  const shas = landedUnrecorded ? unrecordedShas : outcome.shas;
  const draft = landedDraft({
    record: {
      workOrder,
      shas,
      mode,
      tasks: plannedTasks(closure.workOrder, plan).map((task) => task.number),
      tests: "none",
    },
    closedBy: closure.done.id,
    why: UNTESTED_WHY[site],
  });
  return {
    addition: scriptAddition({ text, entries, rules }, draft, request.now),
    result: { kind: "landed", mode, shas },
  };
}

function settledLine(
  settlement: Settlement,
  workOrder: string,
  flow: Flow,
  heldMs: number,
): readonly [number, string] {
  if (settlement.kind === "refused") return settlement.refusal;
  const repo = flow.repo === null ? "" : ` · repo ${flow.repo}`;
  if (settlement.kind === "conflict") {
    const conflict = `conflict → owner: integrate flow/${workOrder} onto ${flow.branch}`;
    return [EXIT_OWNER_ACTION, `${conflict}${repo}`];
  }
  const shas = settlement.shas.join(",") || NOTHING_LANDED;
  const landed = `landed ${workOrder} ${shas} (${settlement.mode})`;
  return [EXIT_OK, `${landed} · tests none · lock ${heldMs} ms${repo}`];
}

export async function settleWorkOrder(
  book: string,
  workOrder: string,
  site: LandSite,
  now: Date,
  cwd: string,
  limits: LandLimits = DEFAULT_LAND_LIMITS,
): Promise<readonly [number, string]> {
  const deadlineAt = performance.now() + limits.appendDeadlineMs;
  const text = readExisting(book, "book");
  const flow = flowFor(workspaceOf(text, book, site, cwd, deadlineAt), workOrder);
  const closure = closureOf(parseBook(text).entries, workOrder);
  if (closure.kind !== "closed") return unrecorded(closure.kind, workOrder);
  const tip = landingTip(flow, workOrder, site, deadlineAt);
  const request: LandRequest = { book, workOrder, flow, tip, site, now, deadlineAt };
  const [settlement, lockedAt] = withBookLock(book, () => {
    const lockedAt = performance.now();
    return [withBookFile(book, (fresh) => landUnderLock(request, fresh)), lockedAt] as const;
  });
  return settledLine(settlement, workOrder, flow, Math.round(performance.now() - lockedAt));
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
  return workspaceOf(readExisting(book, "book"), book, site, cwd);
}

function readExisting(path: string, what: string): string {
  try {
    return decodeUtf8(readFileSync(path), "keep");
  } catch (error) {
    if (isSystemError(error) && error.code === "ENOENT") {
      throw new UsageError(`${what} not found: ${path}`);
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
    opened: openedWorkOrders(entries).map((entry) => entry.id),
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
  const workOrderRepos = new Map(
    openedWorkOrders(entries).flatMap((entry) => {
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
      opened: [...workOrderRepos].flatMap(([workOrder, named]) =>
        named === repo ? [workOrder] : [],
      ),
      checkout: branchCheckout(repository, header.branch, deadlineAt) ?? integration,
      repo,
    };
  });
  return { flows, workOrderRepos, perRepo: true, scratch: scratchOf(workspace, header.slug) };
}

function openNamedWorktrees(workspace: Workspace, opening: readonly Entry[]): void {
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
    openWorkOrder(flow, entry.id, worktree);
  }
}

export function appendDraft(
  book: string,
  draft: string,
  now: Date,
  cwd: string,
): readonly [number, string] {
  return withBookLock(book, () =>
    withBookFile(book, (text) => {
      const stopLines = standingStopLines(book, text);
      if (stopLines.length > 0) return refusedDraft(stopLines);
      const numbered = numberDraft(draft, parseBook(text).entries, stampOf(now));
      const reserved = reservedAuthorProblems(parseBook(numbered.text).entries);
      if (reserved.length > 0) return refusedDraft(reserved);
      const { addition, problems } = checkedAddition(text, numbered.text, loadRules());
      if (problems.length > 0) return refusedDraft(problems);
      const extended = text + addition;
      const added = parseBook(extended).entries.filter((entry) => numbered.ids.includes(entry.id));
      const joining = added.flatMap((entry) => repoJoin(entry) ?? []);
      if (joining.length > 0 && parseHeader(extended).perRepo) {
        joinRepositories(extended, book, joining);
      }
      const opening = openedWorkOrders(added);
      if (opening.length > 0) {
        openNamedWorktrees(workspaceOf(extended, book, "session", cwd), opening);
      }
      return { addition, result: [EXIT_OK, numbered.ids.join(" ")] as const };
    }),
  );
}

function refusedDraft(lines: readonly string[]): {
  readonly addition: string;
  readonly result: readonly [number, string];
} {
  return { addition: "", result: [EXIT_OWNER_ACTION, lines.join("\n")] };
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
    error instanceof BookSwapped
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
    const [code, output] = appendDraft(book, readExisting(target, "draft"), io.now(), cwd);
    io.out(output);
    return code;
  }
  const workOrder = workOrderId(target);
  if (command === "open") {
    const flow = flowFor(loadWorkspace(book, site, cwd), workOrder);
    io.out(openWorkOrder(flow, workOrder, worktreeOf(flow, workOrder)));
    return EXIT_OK;
  }
  const [code, line] = await settleWorkOrder(book, workOrder, site, io.now(), cwd);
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
