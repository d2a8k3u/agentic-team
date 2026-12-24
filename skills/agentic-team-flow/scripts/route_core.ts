import {
  causeOf,
  type Entry,
  FLOW,
  GIT_MANAGER,
  isWithdrawal,
  type LandedRecord,
  LINE_CHAR_CAP,
  landedDecision,
  landedRecordOf,
  NO_REFERENCE,
  PACKETS_DIR_NAME,
  referenceTokens,
  resolvers,
  type TestResult,
  taskBranch,
  tasksOf,
  unfinishedWorkIds,
  VERDICT_ROLES,
  type Verdict,
  verdictsOf,
  worktreeName,
} from "./book_core.ts";
import {
  baselineProblems,
  type Plan,
  type PlanTask,
  packetTest,
  planNameOf,
  prdNameOf,
} from "./plan_core.ts";

export const MAX_FOLLOW_UPS = 20;

export interface WorktreeSite {
  readonly worktreeRoot: string;
  readonly slug: string;
}

export interface Landing {
  readonly record: LandedRecord;
  readonly closedBy: string;
  readonly why: string;
}

export interface LandFailure {
  readonly workOrder: string;
  readonly closedBy: string;
  readonly kind: "conflict" | "error";
  readonly reason: string;
  readonly tasks: readonly number[];
  readonly branch: string;
}

export type TrialPlan =
  | {
      readonly kind: "run";
      readonly commands: readonly string[];
      readonly skipped: readonly number[];
    }
  | { readonly kind: "stale"; readonly baseline: string };

const QA_VERIFIER = "qa-verifier";
const COMPLIANCE_AUDITOR = "compliance-auditor";
const DRAFT_LABELS = "abcdefghijklmnopqrstuvwxyz";
const REASON_CHAR_CAP = 80;
const TITLE_CHAR_CAP = 100;
const READ_GROUP_SEPARATOR = "; ";
const READ_LIST_SEPARATOR = ", ";
const SHA_SEPARATOR = ",";
const DRAFT_SEPARATOR = "\n\n";
const WHY_SEPARATOR = " · ";
const WHITESPACE_RUN = /\s+/gu;
const OWNER_DONE_WHEN = "packet Test line green, lint / types 0 new · DONE Next: none";
const ROUTED_DONE_WHEN = "per handoffs.md";
const VERDICT_DONE_WHEN_SUFFIX = " · DONE Next: none";
const PRD_MILESTONE_PATTERN = /^prd(?:-(?<milestone>M\d+))?\.md$/u;
const PRD_PREFIX = "prd";
const DESIGN_PREFIX = "technical-design";
const UNNAMED_MILESTONE = FLOW;

interface Placed {
  readonly id: string;
  readonly index: number;
}

interface Landed extends Placed {
  readonly record: LandedRecord;
}

interface Judgement {
  readonly id: string;
  readonly index: number;
  readonly verdict: Verdict;
  readonly role: string;
  readonly workOrder: string;
}

interface TaskHistory {
  readonly workOrders: Entry[];
  readonly ownerLandings: Landed[];
  readonly verificationLandings: Landed[];
  readonly judgements: Judgement[];
}

interface Ledger {
  readonly histories: ReadonlyMap<number, TaskHistory>;
  readonly landings: readonly Landed[];
  readonly fullSuites: readonly Placed[];
  readonly openedKeys: ReadonlySet<string>;
  readonly answers: ReadonlyMap<string, readonly string[]>;
  readonly unfinished: ReadonlySet<string>;
}

interface Draft {
  readonly assignee: string;
  readonly title: string;
  readonly cause: string;
  readonly tasks: readonly number[];
  readonly read: string;
  readonly work: string;
  readonly project: { readonly repo: string | null } | null;
  readonly doneWhen: string;
  readonly model: string | null;
}

type Step =
  | { readonly kind: "wait" }
  | { readonly kind: "open"; readonly drafts: readonly Draft[] }
  | { readonly kind: "qa"; readonly landing: Landed }
  | { readonly kind: "verified" };

const WAIT: Step = { kind: "wait" };
const VERIFIED: Step = { kind: "verified" };

function singleLine(text: string): string {
  return text.replace(WHITESPACE_RUN, " ").trim();
}

function cut(text: string, maxChars: number): string {
  return Array.from(singleLine(text)).slice(0, maxChars).join("").trimEnd();
}

function packetPath(task: number): string {
  return `${PACKETS_DIR_NAME}/task-${task}.md`;
}

function taskList(tasks: readonly number[]): string {
  return tasks.map((task) => `Task ${task}`).join(READ_LIST_SEPARATOR);
}

function verdictDoneWhen(tasks: readonly number[]): string {
  const verdicts = tasks.map((task) => `Task ${task} PASS|FAIL`).join(READ_LIST_SEPARATOR);
  return `Result ${verdicts}${VERDICT_DONE_WHEN_SUFFIX}`;
}

function draftKey(assignee: string, cause: string, tasks: readonly number[]): string {
  return JSON.stringify([assignee, cause, tasks]);
}

function isLens(role: string | null): boolean {
  return role !== null && role !== QA_VERIFIER && VERDICT_ROLES.has(role);
}

function hasCommits(landing: Landed): boolean {
  return landing.record.mode !== "nothing";
}

function byIndex(left: Placed, right: Placed): number {
  return left.index - right.index;
}

function landedWhyLead(closedBy: string, workOrder: string): string {
  return `- Why: ${closedBy} closes ${workOrder}`;
}

export function landedWhyRoom(closedBy: string, workOrder: string): number {
  const lead = `${landedWhyLead(closedBy, workOrder)}${WHY_SEPARATOR}`;
  return LINE_CHAR_CAP - Array.from(lead).length;
}

export function landedDraft(landing: Landing): string {
  const { record } = landing;
  const why = singleLine(landing.why);
  const reason = why === "" ? "" : `${WHY_SEPARATOR}${why}`;
  return [
    `## DEC-a · ${FLOW} · Landed ${record.workOrder}`,
    `- Decision: ${landedDecision(record)}`,
    cut(`${landedWhyLead(landing.closedBy, record.workOrder)}${reason}`, LINE_CHAR_CAP),
    `- By: ${FLOW}`,
    `- Answers: ${NO_REFERENCE}`,
  ].join("\n");
}

export function failureDraft(failure: LandFailure): string {
  const read = [failure.closedBy, ...failure.tasks.map(packetPath)].join(READ_GROUP_SEPARATOR);
  const reason = cut(failure.reason, REASON_CHAR_CAP);
  return [
    `## WO-a · ${FLOW} → ${GIT_MANAGER} · Land ${failure.kind} ${failure.workOrder}`,
    `- Read: ${read}`,
    cut(`- Do: ${failure.kind} ${failure.branch}: ${reason}`, LINE_CHAR_CAP),
    `- Done when: ${ROUTED_DONE_WHEN}`,
  ].join("\n");
}

function isBaselineOf(entry: Entry, plan: Plan): boolean {
  return entry.kind === "DEC" && entry.author === GIT_MANAGER && planNameOf(entry) === plan.name;
}

function epochOf(plan: Plan | null, entries: readonly Entry[]): readonly Entry[] {
  if (plan === null) return entries;
  const start = entries.findIndex((entry) => isBaselineOf(entry, plan));
  if (start === -1) throw new RangeError(`no ${GIT_MANAGER} baseline ${plan.name} in the book`);
  return entries.slice(start);
}

function latestBaseline(plan: Plan, entries: readonly Entry[]): Entry {
  const baseline = entries.findLast((entry) => isBaselineOf(entry, plan));
  if (baseline === undefined) {
    throw new RangeError(`no ${GIT_MANAGER} baseline ${plan.name} in the book`);
  }
  return baseline;
}

function isFullSuiteOf(entry: Entry, plan: Plan): boolean {
  if (entry.kind !== "DEC" || entry.author !== GIT_MANAGER) return false;
  const decision = entry.fields.find((field) => field.key === "Decision")?.value ?? "";
  const pinned = `full suite ${plan.name} · 0 new`;
  return decision === pinned || decision.startsWith(`${pinned} · `);
}

function fieldTokens(entry: Entry, key: string): readonly string[] {
  return entry.fields
    .filter((field) => field.key === key)
    .flatMap((field) => referenceTokens(field.value));
}

function answeredBlocks(
  entries: readonly Entry[],
  resolved: ReadonlyMap<string, string>,
): ReadonlyMap<string, readonly string[]> {
  const answers = new Map<string, string[]>();
  for (const question of entries) {
    const answer = question.kind === "Q" ? resolved.get(question.id) : undefined;
    if (answer === undefined) continue;
    for (const blocked of fieldTokens(question, "Blocks")) {
      answers.set(blocked, [...(answers.get(blocked) ?? []), answer]);
    }
  }
  return answers;
}

function emptyHistory(): TaskHistory {
  return { workOrders: [], ownerLandings: [], verificationLandings: [], judgements: [] };
}

function closedLanding(
  entry: Entry,
  record: LandedRecord,
  byId: ReadonlyMap<string, Entry>,
  resolved: ReadonlyMap<string, string>,
): Entry {
  const closer = resolved.get(record.workOrder);
  const workOrder = byId.get(record.workOrder);
  if (closer === undefined || byId.get(closer)?.kind !== "DONE" || workOrder === undefined) {
    throw new RangeError(`${entry.id} records ${record.workOrder} landed without a closing DONE`);
  }
  return workOrder;
}

function ledgerOf(plan: Plan | null, entries: readonly Entry[]): Ledger {
  const epoch = epochOf(plan, entries);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const resolved = resolvers(entries);
  const owners = new Map((plan?.tasks ?? []).map((task) => [task.number, task.owner]));
  const histories = new Map([...owners.keys()].map((task) => [task, emptyHistory()]));
  const landings: Landed[] = [];
  const fullSuites: Placed[] = [];
  const openedKeys = new Set<string>();
  epoch.forEach((entry, index) => {
    if (entry.kind === "WO") {
      if (entry.author !== FLOW && entry.author !== GIT_MANAGER) return;
      const closer = byId.get(resolved.get(entry.id) ?? "");
      if (closer !== undefined && isWithdrawal(closer)) return;
      const tasks = tasksOf(entry);
      for (const task of tasks) histories.get(task)?.workOrders.push(entry);
      if (entry.author === FLOW) {
        openedKeys.add(draftKey(entry.assignee ?? "", causeOf(entry) ?? "", tasks));
      }
      return;
    }
    if (entry.kind === "DONE") {
      const result = entry.fields.find((field) => field.key === "Result")?.value ?? "";
      for (const closed of fieldTokens(entry, "Closes")) {
        const workOrder = byId.get(closed);
        if (workOrder?.author !== FLOW || workOrder.assignee === null) continue;
        if (!VERDICT_ROLES.has(workOrder.assignee)) continue;
        for (const [task, verdict] of verdictsOf(result) ?? []) {
          histories.get(task)?.judgements.push({
            id: entry.id,
            index,
            verdict,
            role: workOrder.assignee,
            workOrder: workOrder.id,
          });
        }
      }
      return;
    }
    if (plan !== null && isFullSuiteOf(entry, plan)) {
      fullSuites.push({ id: entry.id, index });
      return;
    }
    const record = landedRecordOf(entry);
    if (record === null) return;
    const workOrder = closedLanding(entry, record, byId, resolved);
    const landing: Landed = { id: entry.id, index, record };
    landings.push(landing);
    for (const task of record.tasks) {
      const history = histories.get(task);
      if (history === undefined) continue;
      if (workOrder.assignee === owners.get(task)) history.ownerLandings.push(landing);
      else if (workOrder.assignee === QA_VERIFIER) history.verificationLandings.push(landing);
    }
  });
  return {
    histories,
    landings,
    fullSuites,
    openedKeys,
    answers: answeredBlocks(entries, resolved),
    unfinished: unfinishedWorkIds(entries, resolved),
  };
}

function historyOf(ledger: Ledger, task: number): TaskHistory {
  const history = ledger.histories.get(task);
  if (history === undefined) throw new RangeError(`Task ${task} is not in the plan`);
  return history;
}

function landingsWithCommits(history: TaskHistory): readonly Landed[] {
  return [...history.ownerLandings, ...history.verificationLandings]
    .filter(hasCommits)
    .sort(byIndex);
}

function isRetest(landing: Landed): boolean {
  return !hasCommits(landing) && landing.record.tests !== "none";
}

function latestVerdict(history: TaskHistory): Landed | undefined {
  const retests = history.ownerLandings.filter(isRetest);
  return [...landingsWithCommits(history), ...retests].sort(byIndex).at(-1);
}

function qaDue(task: PlanTask): boolean {
  return task.qa.kind !== "spot-check" || task.riskHigh;
}

function answersFor(ledger: Ledger, workOrders: readonly string[]): readonly string[] {
  return [...new Set(workOrders.flatMap((workOrder) => ledger.answers.get(workOrder) ?? []))];
}

function readOf(
  causes: readonly string[],
  context: readonly string[],
  answers: readonly string[],
): string {
  const answerGroup = answers.length > 0 ? [answers.join(READ_LIST_SEPARATOR)] : [];
  return [causes.join(READ_LIST_SEPARATOR), ...context, ...answerGroup].join(READ_GROUP_SEPARATOR);
}

type OwnerWork = Pick<Draft, "title" | "cause" | "read" | "work">;

function ownerDraft(task: PlanTask, work: OwnerWork): Draft {
  return {
    ...work,
    assignee: task.owner,
    tasks: [task.number],
    project: { repo: task.repo },
    doneWhen: OWNER_DONE_WHEN,
    model: task.model,
  };
}

function taskDraft(task: PlanTask, baseline: string): Draft {
  return ownerDraft(task, {
    title: `Task ${task.number}: ${cut(task.title, TITLE_CHAR_CAP)}`,
    cause: task.packet,
    read: readOf([task.packet], [baseline], []),
    work: "impl per packet, TDD, commit",
  });
}

function fixDraft(
  task: PlanTask,
  reason: string,
  causes: readonly [string, ...string[]],
  failing: readonly string[],
  ledger: Ledger,
): Draft {
  const [cause] = causes;
  return ownerDraft(task, {
    title: `Fix Task ${task.number}: ${reason}`,
    cause,
    read: readOf(causes, [task.packet], answersFor(ledger, failing)),
    work: `fix per ${cause}, TDD, commit`,
  });
}

interface QaMember {
  readonly task: PlanTask;
  readonly landing: Landed;
}

function qaDraft(members: readonly [QaMember, ...QaMember[]], ledger: Ledger): Draft {
  const [first] = members;
  const tasks = members.map(({ task }) => task.number);
  const landings = members.map(({ landing }) => landing);
  return {
    assignee: QA_VERIFIER,
    title: `QA ${taskList(tasks)}`,
    cause: first.landing.id,
    tasks,
    read: readOf(
      landings.map(({ id }) => id),
      members.map(({ task }) => task.packet),
      answersFor(
        ledger,
        landings.map(({ record }) => record.workOrder),
      ),
    ),
    work: "verify, fixes committed",
    project: { repo: first.task.repo },
    doneWhen: verdictDoneWhen(tasks),
    model: null,
  };
}

function reviewDraft(
  task: PlanTask,
  lens: string,
  due: readonly [Landed, ...Landed[]],
  qaPass: string,
  ledger: Ledger,
): Draft {
  const shas = due.flatMap(({ record }) => record.shas).join(SHA_SEPARATOR);
  return {
    assignee: lens,
    title: `Review Task ${task.number}: ${lens}`,
    cause: due[0].id,
    tasks: [task.number],
    read: readOf(
      due.map(({ id }) => id),
      [qaPass, task.packet],
      answersFor(
        ledger,
        due.map(({ record }) => record.workOrder),
      ),
    ),
    work: `diff review ${shas}, no commit`,
    project: null,
    doneWhen: verdictDoneWhen([task.number]),
    model: null,
  };
}

function routedDraft(
  assignee: string,
  title: string,
  cause: string,
  read: readonly string[],
  work: string,
): Draft {
  return {
    assignee,
    title,
    cause,
    tasks: [],
    read: read.join(READ_GROUP_SEPARATOR),
    work,
    project: null,
    doneWhen: ROUTED_DONE_WHEN,
    model: null,
  };
}

function fullSuiteDraft(plan: Plan, landing: Landed): Draft {
  return routedDraft(
    GIT_MANAGER,
    `Full suite ${plan.name}`,
    landing.id,
    [landing.id, plan.name],
    `full suite, lint, types, format; DEC full suite ${plan.name} · 0 new`,
  );
}

function auditDraft(plan: Plan, fullSuite: Placed): Draft {
  const prd = prdNameOf(plan.name);
  const milestone = PRD_MILESTONE_PATTERN.exec(prd)?.groups?.milestone ?? UNNAMED_MILESTONE;
  const design = `${DESIGN_PREFIX}${prd.slice(PRD_PREFIX.length)}`;
  return routedDraft(
    COMPLIANCE_AUDITOR,
    `Audit ${milestone}`,
    fullSuite.id,
    [fullSuite.id, prd, design, plan.name],
    "audit per roles.md",
  );
}

function routeDraft(landing: Landed): Draft {
  const { workOrder, tasks } = landing.record;
  return {
    ...routedDraft(
      GIT_MANAGER,
      `Route ${workOrder}`,
      landing.id,
      [landing.id, ...tasks.map(packetPath)],
      `route landed ${workOrder} outside plan`,
    ),
    tasks,
  };
}

function opens(...drafts: readonly Draft[]): Step {
  return { kind: "open", drafts };
}

interface RouteContext {
  readonly ledger: Ledger;
  readonly baseline: string;
}

function startStep(task: PlanTask, context: RouteContext): Step {
  const depsLanded = task.deps.every(
    (dep) => historyOf(context.ledger, dep).ownerLandings.length > 0,
  );
  return depsLanded ? opens(taskDraft(task, context.baseline)) : WAIT;
}

function reviewStep(
  task: PlanTask,
  history: TaskHistory,
  since: number,
  qaPass: string,
  ledger: Ledger,
): Step {
  const [firstFail, ...laterFails] = history.judgements.filter(
    (judgement) =>
      judgement.index > since && isLens(judgement.role) && judgement.verdict === "FAIL",
  );
  if (firstFail !== undefined) {
    const fails = [firstFail, ...laterFails];
    return opens(
      fixDraft(
        task,
        `${firstFail.role} FAIL`,
        [firstFail.id, ...laterFails.map(({ id }) => id)],
        fails.map(({ workOrder }) => workOrder),
        ledger,
      ),
    );
  }
  const landings = landingsWithCommits(history);
  const reviews = task.lenses.flatMap((lens) => {
    const reviewed = history.judgements.findLast(({ role }) => role === lens)?.index ?? -1;
    const [first, ...rest] = landings.filter(({ index }) => index > reviewed);
    return first === undefined ? [] : [reviewDraft(task, lens, [first, ...rest], qaPass, ledger)];
  });
  return reviews.length > 0 ? opens(...reviews) : VERIFIED;
}

function ruleStep(task: PlanTask, context: RouteContext): Step {
  const { ledger } = context;
  const history = historyOf(ledger, task.number);
  if (!history.workOrders.some(({ assignee }) => assignee === task.owner)) {
    return startStep(task, context);
  }
  const lastCode = history.ownerLandings.filter(hasCommits).at(-1);
  if (lastCode === undefined) return WAIT;
  const latest = latestVerdict(history) ?? lastCode;
  if (latest.record.tests === "red") {
    return opens(fixDraft(task, "red", [latest.id], [latest.record.workOrder], ledger));
  }
  if (!qaDue(task)) return VERIFIED;
  const checks = history.judgements.filter(
    ({ index, role }) => index > lastCode.index && role === QA_VERIFIER,
  );
  const passed = checks.find(({ verdict }) => verdict === "PASS");
  if (passed === undefined) {
    const failed = checks.find(({ verdict }) => verdict === "FAIL");
    if (failed === undefined) return { kind: "qa", landing: lastCode };
    return opens(fixDraft(task, "QA FAIL", [failed.id], [failed.workOrder], ledger));
  }
  if (!task.riskHigh || task.lenses.length === 0) return VERIFIED;
  return reviewStep(task, history, lastCode.index, passed.id, ledger);
}

function stepOf(task: PlanTask, context: RouteContext): Step {
  const open = historyOf(context.ledger, task.number).workOrders.filter(({ id }) =>
    context.ledger.unfinished.has(id),
  );
  if (open.length === 0) return ruleStep(task, context);
  const onlyReviews = open.every(({ author, assignee }) => author === FLOW && isLens(assignee));
  if (!onlyReviews) return WAIT;
  const step = ruleStep(task, context);
  if (step.kind !== "open") return WAIT;
  return opens(...step.drafts.filter(({ assignee }) => isLens(assignee)));
}

function hasQaWorkOrder(task: PlanTask, ledger: Ledger): boolean {
  return historyOf(ledger, task.number).workOrders.some(({ assignee }) => assignee === QA_VERIFIER);
}

function qaDrafts(
  member: QaMember,
  plan: Plan,
  steps: ReadonlyMap<number, Step>,
  ledger: Ledger,
): readonly Draft[] {
  const { qa } = member.task;
  if (qa.kind !== "batch") return [qaDraft([member], ledger)];
  const batch = plan.tasks.filter((task) => task.qa.kind === "batch" && task.qa.batch === qa.batch);
  if (batch.some((task) => hasQaWorkOrder(task, ledger))) return [qaDraft([member], ledger)];
  const due = batch.flatMap((task) => {
    const step = steps.get(task.number);
    return step?.kind === "qa" ? [{ task, landing: step.landing }] : [];
  });
  const [first, ...rest] = due;
  if (first?.task !== member.task || due.length !== batch.length) return [];
  return [qaDraft([first, ...rest], ledger)];
}

function planDrafts(plan: Plan, ledger: Ledger): readonly Draft[] {
  const last = plan.tasks
    .flatMap((task) => landingsWithCommits(historyOf(ledger, task.number)))
    .sort(byIndex)
    .at(-1);
  if (last === undefined) return [];
  const fullSuite = ledger.fullSuites.findLast(({ index }) => index > last.index);
  return [fullSuite === undefined ? fullSuiteDraft(plan, last) : auditDraft(plan, fullSuite)];
}

function routeDrafts(plan: Plan | null, ledger: Ledger): readonly Draft[] {
  const planned = new Set((plan?.tasks ?? []).map(({ number }) => number));
  return ledger.landings
    .filter(({ record }) => !record.tasks.some((task) => planned.has(task)))
    .map(routeDraft);
}

function routeContext(plan: Plan, entries: readonly Entry[], ledger: Ledger): RouteContext {
  return { ledger, baseline: latestBaseline(plan, entries).id };
}

function planFollowUps(plan: Plan, entries: readonly Entry[], ledger: Ledger): readonly Draft[] {
  const context = routeContext(plan, entries, ledger);
  const steps = new Map(plan.tasks.map((task) => [task.number, stepOf(task, context)]));
  const taskDrafts = plan.tasks.flatMap((task) => {
    const step = steps.get(task.number) ?? WAIT;
    if (step.kind === "open") return step.drafts;
    if (step.kind !== "qa") return [];
    return qaDrafts({ task, landing: step.landing }, plan, steps, ledger);
  });
  const verified = [...steps.values()].every(({ kind }) => kind === "verified");
  return [
    ...taskDrafts,
    ...(verified ? planDrafts(plan, ledger) : []),
    ...routeDrafts(plan, ledger),
  ];
}

function selected(
  drafts: readonly Draft[],
  openedKeys: ReadonlySet<string>,
  maxOpened: number,
): readonly Draft[] {
  const keys = new Set(openedKeys);
  const chosen: Draft[] = [];
  let withProject = 0;
  for (const draft of drafts) {
    if (chosen.length >= MAX_FOLLOW_UPS) break;
    const key = draftKey(draft.assignee, draft.cause, draft.tasks);
    if (keys.has(key)) continue;
    if (draft.project !== null) {
      if (withProject >= maxOpened) continue;
      withProject += 1;
    }
    keys.add(key);
    chosen.push(draft);
  }
  return chosen;
}

function projectSuffix(repo: string | null, workOrder: string, site: WorktreeSite): string {
  const repoSuffix = repo === null ? "" : ` · repo ${repo}`;
  const worktree = `${site.worktreeRoot}/${worktreeName(site.slug, workOrder)}`;
  return ` · Project ${worktree} · branch ${taskBranch(site.slug, workOrder)}${repoSuffix}`;
}

function renderDraft(draft: Draft, label: string, site: WorktreeSite): string {
  const workOrder = `WO-${label}`;
  const project = draft.project === null ? "" : projectSuffix(draft.project.repo, workOrder, site);
  return [
    `## ${workOrder} · ${FLOW} → ${draft.assignee} · ${draft.title}`,
    `- Read: ${draft.read}`,
    `- Do: ${draft.work}${project}`,
    `- Done when: ${draft.doneWhen}`,
    ...(draft.model === null ? [] : [`- Model: ${draft.model}`]),
  ].join("\n");
}

export function followUps(
  plan: Plan | null,
  entries: readonly Entry[],
  site: WorktreeSite,
  maxOpened: number,
): string {
  if (!Number.isSafeInteger(maxOpened) || maxOpened < 0) {
    throw new RangeError(`maxOpened ${maxOpened} is not a count`);
  }
  const ledger = ledgerOf(plan, entries);
  const drafts = plan === null ? routeDrafts(null, ledger) : planFollowUps(plan, entries, ledger);
  return selected(drafts, ledger.openedKeys, maxOpened)
    .map((draft, index) => renderDraft(draft, DRAFT_LABELS.charAt(index), site))
    .join(DRAFT_SEPARATOR);
}

export function unverifiedWorkOrders(
  plan: Plan | null,
  entries: readonly Entry[],
): readonly string[] {
  if (plan === null) return [];
  const ledger = ledgerOf(plan, entries);
  const context = routeContext(plan, entries, ledger);
  return plan.tasks.flatMap((task) => {
    const { workOrders } = historyOf(ledger, task.number);
    const latest = workOrders.at(-1);
    if (latest === undefined) return [];
    if (workOrders.some(({ id }) => ledger.unfinished.has(id))) return [];
    return stepOf(task, context).kind === "verified" ? [] : [latest.id];
  });
}

function commandOf(task: PlanTask, packets: ReadonlyMap<number, string | null>): string {
  const packet = packets.get(task.number) ?? null;
  const command = packet === null ? null : packetTest(packet);
  if (command === null) throw new RangeError(`${task.packet} has no Test line`);
  return command;
}

export function trialCommands(
  plan: Plan | null,
  tasks: readonly number[],
  entries: readonly Entry[],
  packets: ReadonlyMap<number, string | null>,
): TrialPlan {
  if (plan === null) return { kind: "run", commands: [], skipped: [] };
  const baseline = latestBaseline(plan, entries);
  if (baselineProblems(baseline, plan, packets).length > 0) {
    return { kind: "stale", baseline: baseline.id };
  }
  const ledger = ledgerOf(plan, entries);
  const own = new Set(tasks);
  const deps = new Set(
    plan.tasks.filter(({ number }) => own.has(number)).flatMap(({ deps }) => deps),
  );
  const dependencyWith = (task: PlanTask, tests: TestResult): boolean =>
    deps.has(task.number) &&
    !own.has(task.number) &&
    latestVerdict(historyOf(ledger, task.number))?.record.tests === tests;
  const run = plan.tasks.filter((task) => own.has(task.number) || dependencyWith(task, "green"));
  return {
    kind: "run",
    commands: [...new Set(run.map((task) => commandOf(task, packets)))],
    skipped: plan.tasks.filter((task) => dependencyWith(task, "red")).map(({ number }) => number),
  };
}
