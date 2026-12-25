import { dirname, isAbsolute, normalize, posix } from "node:path";
import {
  causeOf,
  DISPATCHER,
  type Entry,
  GIT_MANAGER,
  type LandedRecord,
  landedRecordOf,
  namedProject,
  resolvers,
  taskBranch,
  tasksOf,
  WORKTREE_OPENERS,
  worktreeName,
} from "./book_core.ts";
import { isWithin } from "./paths.ts";
import { type Plan, type PlanTask, planNameOf } from "./plan_core.ts";

export { type NamedProject, namedProject } from "./book_core.ts";

export const SHARED_BRANCHES: readonly string[] = ["main", "master", "dev", "develop", "staging"];
export const EXIT_OWNER_ACTION = 1;
export const GITLINK_MODE = "160000";

const OPEN_REF_PREFIX = "refs/flow/open/";
const TASK_BRANCH_PREFIX = "flow/";
const SHORT_COMMIT_ID_CHARS = 7;
const TRIAL_REASON_CHAR_CAP = 80;
const WHY_PART_SEPARATOR = " · ";
const SHA256_COMMIT_ID_CHARS = 64;
const COMMIT_ID_TOKEN_PATTERN = new RegExp(
  `\\b[0-9a-f]{${SHORT_COMMIT_ID_CHARS},${SHA256_COMMIT_ID_CHARS}}\\b`,
  "gu",
);
const DEPS_DECIDERS: ReadonlySet<string> = new Set([DISPATCHER, GIT_MANAGER]);
const REPO_JOINERS: ReadonlySet<string> = new Set([GIT_MANAGER]);
const MIGRATION_DIR = "migrations";
const LONE_MIGRATION_COMMIT_COUNT = 2;
export const OWN_COMMITS_READ_LIMIT = LONE_MIGRATION_COMMIT_COUNT + 1;
const DEPS_DECISION_PATTERN = /^deps link (?<paths>\S.*)$/u;
const REPO_DECISION_PATTERN = /^repo (?<name>\S+) · base (?<base>\S+)$/u;
const COMMIT_ID_PATTERN = /^[0-9a-f]{7,40}$/u;
const WORK_ORDER_PATTERN = /^WO-\d+$/u;
const CONFIG_FILE_ORIGIN = "file:";
const CONFIG_INCLUDE_KEY_PATTERN = /^include(?:if\..+)?\.path$/u;
const HOME_PREFIX = "~";
const PATH_SEPARATOR = "/";
const PARENT_SEGMENT = "..";
const CURRENT_SEGMENT = ".";
const LFS_CONFIG = ".lfsconfig";

export type Verdict = "nothing" | "land" | "squash";

export type LandSite = "session" | "outside-sandbox";

export type Closure =
  | { readonly kind: "open" }
  | { readonly kind: "recorded" }
  | { readonly kind: "closed"; readonly workOrder: Entry; readonly done: Entry };

export class FlowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FlowError";
  }
}

export interface RawChange {
  readonly newMode: string;
  readonly path: string;
}

export interface RepoJoin {
  readonly name: string;
  readonly base: string;
}

export interface Flow {
  readonly root: string;
  readonly branch: string;
  readonly links: readonly string[];
  readonly slug: string;
  readonly worktreeRoot: string;
  readonly opened: ReadonlyMap<string, string>;
  readonly checkout: string;
  readonly repo: string | null;
}

export interface Workspace {
  readonly flows: readonly Flow[];
  readonly workOrderRepos: ReadonlyMap<string, string>;
  readonly perRepo: boolean;
  readonly scratch: string;
}

export interface TrialReport {
  readonly tip: string;
  readonly reason: string;
  readonly skipped: readonly number[];
  readonly log: string | null;
}

export interface ConfigInclude {
  readonly origin: string;
  readonly value: string;
}

export function worktreeOf(flow: Flow, workOrder: string): string {
  return `${flow.worktreeRoot}${PATH_SEPARATOR}${worktreeName(flow.slug, workOrder)}`;
}

export function branchOf(flow: Flow, workOrder: string): string {
  return flow.opened.get(workOrder) ?? taskBranch(flow.slug, workOrder);
}

export function openRef(branch: string): string {
  return `${OPEN_REF_PREFIX}${branch.slice(TASK_BRANCH_PREFIX.length)}`;
}

export function flowFor(workspace: Workspace, workOrder: string): Flow {
  const [first] = workspace.flows;
  if (!workspace.perRepo) {
    if (first === undefined) throw new RangeError("a single-repo workspace holds no flow");
    return first;
  }
  const repo = workspace.workOrderRepos.get(workOrder);
  if (repo === undefined) throw new FlowError(`${workOrder} names no repo`);
  const flow = workspace.flows.find((candidate) => candidate.repo === repo);
  if (flow === undefined) {
    throw new FlowError(`${workOrder} names repo ${repo}, which has not joined the flow`);
  }
  return flow;
}

export function landVerdict(commitCount: number, lastCommitPaths: readonly string[]): Verdict {
  if (commitCount === 0) return "nothing";
  if (commitCount === 1) return "land";
  if (commitCount === LONE_MIGRATION_COMMIT_COUNT && onlyMigrations(lastCommitPaths)) return "land";
  return "squash";
}

export function squashProblem(branch: string, commitCount: number): string {
  return `${branch} has ${commitCount} commits; squash (protocol §Rules)`;
}

export function evidenceTipProblem(
  done: Entry,
  branch: string,
  tip: string,
  commits: number,
  commitsRequired: boolean,
  unrecorded: readonly string[],
): string | null {
  if (commits === 0 && unrecorded.length === 0) {
    return commitsRequired ? `${branch} has no commits` : null;
  }
  if (evidenceNames(done, tip)) return null;
  return `${done.id} Evidence lacks ${branch} tip ${tip.slice(0, SHORT_COMMIT_ID_CHARS)}`;
}

export function trialWhy(report: TrialReport, roomChars: number): string {
  const tested = `tested on ${report.tip.slice(0, SHORT_COMMIT_ID_CHARS)}`;
  const skippedTasks = report.skipped.map((task) => `Task ${task}`).join(", ");
  const closing = [
    ...(report.skipped.length === 0 ? [] : [`skipped ${skippedTasks} red`]),
    ...(report.log === null ? [] : [`log ${report.log}`]),
  ];
  const kept = [tested, ...closing].join(WHY_PART_SEPARATOR);
  const reasonRoom = roomChars - Array.from(kept).length - WHY_PART_SEPARATOR.length;
  const reasonChars = Math.max(0, Math.min(TRIAL_REASON_CHAR_CAP, reasonRoom));
  const reason = Array.from(report.reason).slice(0, reasonChars).join("").trimEnd();
  return [tested, ...(reason === "" ? [] : [reason]), ...closing].join(WHY_PART_SEPARATOR);
}

export function unrecordedOwnShas(
  own: readonly string[],
  ownLastCommitPaths: readonly string[],
  recorded: readonly LandedRecord[],
): readonly string[] {
  if (landVerdict(own.length, ownLastCommitPaths) !== "land") return [];
  const recordedShas = recorded.flatMap((record) => record.shas);
  const held = own.some((sha) => recordedShas.some((landed) => namesSameCommit(sha, landed)));
  return held ? [] : own;
}

function namesSameCommit(sha: string, other: string): boolean {
  return sha.startsWith(other) || other.startsWith(sha);
}

function evidenceNames(done: Entry, sha: string): boolean {
  return done.fields
    .filter((field) => field.key === "Evidence")
    .flatMap((field) => field.value.match(COMMIT_ID_TOKEN_PATTERN) ?? [])
    .some((token) => sha.startsWith(token));
}

export function closureOf(entries: readonly Entry[], workOrder: string): Closure {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const closed = byId.get(workOrder);
  const closerId = resolvers(entries).get(workOrder);
  const done = closerId === undefined ? undefined : byId.get(closerId);
  if (closed?.kind !== "WO" || done?.kind !== "DONE") return { kind: "open" };
  const recorded = entries.some((entry) => landedRecordOf(entry)?.workOrder === workOrder);
  return recorded ? { kind: "recorded" } : { kind: "closed", workOrder: closed, done };
}

export function plannedTasks(workOrder: Entry, plan: Plan | null): readonly PlanTask[] {
  const named = new Set(tasksOf(workOrder));
  return (plan?.tasks ?? []).filter((task) => named.has(task.number));
}

export function ownsPlanTask(workOrder: Entry, plan: Plan | null): boolean {
  return plannedTasks(workOrder, plan).some((task) => task.owner === workOrder.assignee);
}

export function requiresCommits(
  workOrder: Entry,
  plan: Plan | null,
  entries: readonly Entry[],
): boolean {
  return ownsPlanTask(workOrder, plan) && !retestsRedLanding(workOrder, entries);
}

function retestsRedLanding(workOrder: Entry, entries: readonly Entry[]): boolean {
  const cause = causeOf(workOrder);
  const landing = entries.find((entry) => entry.id === cause);
  return landing !== undefined && landedRecordOf(landing)?.tests === "red";
}

export function planOfRecordName(entries: readonly Entry[]): string | null {
  const baseline = entries.findLast((entry) => entry.kind === "DEC" && planNameOf(entry) !== null);
  return baseline === undefined ? null : planNameOf(baseline);
}

function onlyMigrations(paths: readonly string[]): boolean {
  return (
    paths.length > 0 &&
    paths.every((path) => posixSegments(path).slice(0, -1).includes(MIGRATION_DIR))
  );
}

function posixSegments(path: string): string[] {
  return path
    .split(PATH_SEPARATOR)
    .filter((segment) => segment !== "" && segment !== CURRENT_SEGMENT);
}

function decision(entry: Entry, deciders: ReadonlySet<string>): string {
  if (entry.kind !== "DEC" || !deciders.has(entry.author)) return "";
  return entry.fields.find((field) => field.key === "Decision")?.value ?? "";
}

export function repoJoin(entry: Entry): RepoJoin | null {
  const groups = REPO_DECISION_PATTERN.exec(decision(entry, REPO_JOINERS))?.groups;
  if (groups?.name === undefined || groups.base === undefined) return null;
  return { name: groups.name, base: groups.base };
}

export function depsLinks(entries: readonly Entry[]): readonly string[] {
  const decisions = entries.flatMap((entry) => {
    const paths = DEPS_DECISION_PATTERN.exec(decision(entry, DEPS_DECIDERS))?.groups?.paths;
    return paths === undefined ? [] : [paths];
  });
  const latest = decisions.at(-1);
  if (latest === undefined) return [];
  const links = latest.split(",").map((path) => path.trim());
  for (const link of links) {
    if (posix.isAbsolute(link) || link.split(PATH_SEPARATOR).includes(PARENT_SEGMENT)) {
      throw new FlowError(`deps link path outside the project: ${link}`);
    }
  }
  return links;
}

export function repoLinks(links: readonly string[], repo: string): readonly string[] {
  return links.flatMap((link) => {
    const [first, ...rest] = posixSegments(link);
    return first === repo && rest.length > 0 ? [rest.join(PATH_SEPARATOR)] : [];
  });
}

export function openedWorkOrders(entries: readonly Entry[]): readonly Entry[] {
  return entries.filter(
    (entry) =>
      entry.kind === "WO" && WORKTREE_OPENERS.has(entry.author) && namedProject(entry) !== null,
  );
}

export function integrationName(slug: string, repo: string): string {
  return `cm-flow-${slug}-repo-${repo}-wt`;
}

export function workOrderId(value: string): string {
  if (!WORK_ORDER_PATTERN.test(value)) {
    throw new FlowError(`work order must look like WO-12: ${value}`);
  }
  return value;
}

export function commitIdOf(join: RepoJoin): string {
  if (!COMMIT_ID_PATTERN.test(join.base)) {
    throw new FlowError(`base ${join.base} of ${join.name} is not a commit id`);
  }
  return join.base;
}

export function rawChanges(rawDiff: string): readonly RawChange[] {
  const fields = rawDiff.split("\0");
  const changes: RawChange[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const newMode = fields[index]?.split(/\s+/u)[1];
    const path = fields[index + 1];
    if (newMode !== undefined && path !== undefined) changes.push({ newMode, path });
  }
  return changes;
}

export function refusedChange(changes: readonly RawChange[]): string | null {
  const submodule = changes.find(({ newMode }) => newMode === GITLINK_MODE);
  if (submodule !== undefined) return `a submodule entry: ${submodule.path}`;
  return changes.some(({ path }) => opensLfsConfig(path))
    ? `the Git LFS config ${LFS_CONFIG}`
    : null;
}

function opensLfsConfig(path: string): boolean {
  return path.normalize("NFKC").toLowerCase() === LFS_CONFIG;
}

export function configIncludes(listing: string): readonly ConfigInclude[] {
  const fields = listing.split("\0");
  const includes: ConfigInclude[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const origin = fields[index] ?? "";
    const entry = fields[index + 1] ?? "";
    const newline = entry.indexOf("\n");
    const key = newline === -1 ? entry : entry.slice(0, newline);
    const value = newline === -1 ? "" : entry.slice(newline + 1);
    if (CONFIG_INCLUDE_KEY_PATTERN.test(key)) includes.push({ origin, value });
  }
  return includes;
}

export function homeExpanded(value: string, home: string): string {
  if (!value.startsWith(HOME_PREFIX)) return value;
  if (value === HOME_PREFIX) return home;
  if (value.startsWith(`${HOME_PREFIX}${PATH_SEPARATOR}`)) return `${home}${value.slice(1)}`;
  throw new FlowError(`cannot check git config include ${value}: home of another user`);
}

export function includeTarget(origin: string, homeExpandedValue: string, root: string): string {
  const originPath = origin.startsWith(CONFIG_FILE_ORIGIN)
    ? origin.slice(CONFIG_FILE_ORIGIN.length)
    : origin;
  const configFile = isAbsolute(originPath) ? originPath : `${root}${PATH_SEPARATOR}${originPath}`;
  if (isAbsolute(homeExpandedValue)) return homeExpandedValue;
  return `${dirname(configFile)}${PATH_SEPARATOR}${homeExpandedValue}`;
}

export function routeOf(target: string): readonly string[] {
  const steps = [target];
  let step = target;
  while (dirname(step) !== step) {
    step = dirname(step);
    steps.push(step);
  }
  return steps;
}

export function fileIdentity(dev: bigint, ino: bigint): string {
  return `${dev}:${ino}`;
}

export function reachesWritableRoot(
  target: string,
  resolvedSteps: readonly string[],
  writableRoots: readonly string[],
  stepIdentities: ReadonlySet<string> = new Set(),
  rootIdentities: ReadonlySet<string> = new Set(),
): boolean {
  const lexicalSteps = routeOf(target).map((step) => normalize(step));
  const namedUnderARoot = [...lexicalSteps, ...resolvedSteps].some((step) =>
    writableRoots.some((root) => isWithin(step, root)),
  );
  return namedUnderARoot || [...stepIdentities].some((identity) => rootIdentities.has(identity));
}
