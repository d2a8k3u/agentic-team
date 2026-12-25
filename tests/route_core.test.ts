import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildMatrix,
  checkedAddition,
  type Entry,
  fieldValue,
  type LandedRecord,
  LINE_CHAR_CAP,
  landedRecordOf,
  numberDraft,
  parseBook,
  parseHandoffs,
  type Rules,
  resolvers,
  type TestResult,
  tasksOf,
} from "../skills/agentic-team-flow/scripts/book_core.ts";
import { type Plan, parsePlan, testDigest } from "../skills/agentic-team-flow/scripts/plan_core.ts";
import {
  failureDraft,
  followUps,
  landedDraft,
  MAX_FOLLOW_UPS,
  trialCommands,
  unverifiedWorkOrders,
  type WorktreeSite,
} from "../skills/agentic-team-flow/scripts/route_core.ts";

const PLAN = "plan-M2.md";
const STAMP = "2026-12-23 10:00";
const OPENED = 5;
const UNCAPPED = 30;
const PERF_TASKS = 30;
const PERF_MIN_ENTRIES = 300;
const PERF_BUDGET_MS = 50;
const PERF_RUNS = 20;
const PERF_P95_RANK = Math.ceil(PERF_RUNS * 0.95);
const SITE: WorktreeSite = { worktreeRoot: "/repo/.agent-docs/worktrees", slug: "s" };
const WORKTREES = `${SITE.worktreeRoot}/cm-flow-${SITE.slug}`;
const BOOK_HEADER = "# Book — routing\nSlug s · Branch main · Base abc1234 · Started 2026-12-23\n";
const SECURITY = "security-reviewer";
const PERFORMANCE = "performance-reviewer";
const LENSES = [SECURITY, PERFORMANCE] as const;
const ROLES: ReadonlySet<string> = new Set([
  "planner",
  "cto",
  "engineer",
  "tech-writer",
  "qa-verifier",
  "code-reviewer",
  SECURITY,
  PERFORMANCE,
  "compliance-auditor",
  "git-manager",
]);
const HANDOFFS = [
  "| from | outcome | condition | via | flow → | standalone → |",
  "|---|---|---|---|---|---|",
  "| flow | start | deps landed | WO | engineer / tech-writer | — |",
  "| flow | landed | QA due | WO | qa-verifier | — |",
  `| flow | pass | Risk high | WO | code-reviewer / ${SECURITY} / ${PERFORMANCE} | — |`,
  "| flow | conflict | land failed | WO | git-manager | — |",
  "| flow | clean | full suite | WO | compliance-auditor | — |",
  `| engineer / qa-verifier / code-reviewer / ${SECURITY} / ${PERFORMANCE} / git-manager | done | script lands | — | flow | user |`,
  "| git-manager | done | hands off | WO | engineer | — |",
  "| qa-verifier | question | blocked | Q | cto | — |",
  "| flow | steered | user steering batch | WO | cto | — |",
  "| cto | done | steering applied | — | none | — |",
].join("\n");
const RULES: Rules = { roles: ROLES, matrix: buildMatrix(parseHandoffs(HANDOFFS).rows, ROLES) };

interface TaskSpec {
  readonly deps?: readonly number[];
  readonly lenses?: readonly string[];
  readonly riskHigh?: boolean;
  readonly qa?: string;
}

function taskRefs(tasks: readonly number[]): string {
  return tasks.map((task) => `Task ${task}`).join(", ");
}

function wavesOf(specs: readonly TaskSpec[]): string {
  const waveOf: number[] = [];
  specs.forEach((spec, index) => {
    waveOf[index] = 1 + Math.max(0, ...(spec.deps ?? []).map((dep) => waveOf[dep - 1] ?? 0));
  });
  const waves = new Map<number, number[]>();
  waveOf.forEach((wave, index) => {
    waves.set(wave, [...(waves.get(wave) ?? []), index + 1]);
  });
  return [...waves.entries()]
    .map(([wave, tasks]) => `W${wave}: ${tasks.map((task) => `Task ${task}`).join(" ∥ ")}`)
    .join(" → ");
}

function planOf(name: string, specs: readonly TaskSpec[]): Plan {
  const lines = specs.map((spec, index) => {
    const number = index + 1;
    const deps = spec.deps === undefined ? "none" : taskRefs(spec.deps);
    const lenses = spec.lenses === undefined ? "none" : spec.lenses.join(", ");
    return [
      `- Task ${number}: Step ${number}`,
      "Owner engineer",
      `Deps ${deps}`,
      "Model opus",
      `Lenses ${lenses}`,
      `Risk ${spec.riskHigh === true ? "high (review scope)" : "normal"}`,
      `QA ${spec.qa ?? "own"}`,
      `packets/task-${number}.md`,
    ].join(" · ");
  });
  const text = ["# Plan", "", "## Tasks", ...lines, "", "## Waves", wavesOf(specs), ""].join("\n");
  const { plan, problems } = parsePlan(name, text);
  assert.deepEqual(problems, []);
  assert.ok(plan !== null);
  return plan;
}

function testCommand(task: number): string {
  return `node --test tests/t${task}.test.ts`;
}

function packetText(command: string): string {
  return [
    "# Task",
    "Owner: engineer",
    "",
    "## Test (exact cmd) · Done when",
    `- Test: \`${command}\``,
    "",
  ].join("\n");
}

function packetsOf(plan: Plan, commands: ReadonlyMap<number, string> = new Map()) {
  return new Map(
    plan.tasks.map((task) => [
      task.number,
      packetText(commands.get(task.number) ?? testCommand(task.number)),
    ]),
  );
}

function brief(entries: readonly Entry[]): readonly string[] {
  return entries.map((entry) => `${entry.assignee} · ${entry.title}`);
}

function project(workOrder: string): string {
  return `· Project ${WORKTREES}-${workOrder}-wt · branch flow/s-${workOrder}`;
}

class FlowBook {
  text = BOOK_HEADER;
  plan: Plan | null;
  readonly packets: ReadonlyMap<number, string | null>;
  private commits = 0;

  constructor(plan: Plan | null, packets: ReadonlyMap<number, string | null>) {
    this.plan = plan;
    this.packets = packets;
  }

  static of(specs: readonly TaskSpec[], name = PLAN): FlowBook {
    const plan = planOf(name, specs);
    const book = new FlowBook(plan, packetsOf(plan));
    book.baseline();
    return book;
  }

  get entries(): readonly Entry[] {
    return parseBook(this.text).entries;
  }

  entry(id: string): Entry {
    const found = this.entries.find((entry) => entry.id === id);
    assert.ok(found !== undefined, id);
    return found;
  }

  shasOf(landing: string): readonly string[] {
    const record = landedRecordOf(this.entry(landing));
    assert.ok(record !== null);
    return record.shas;
  }

  append(draft: string): readonly string[] {
    const { ids, text } = numberDraft(draft, this.entries, STAMP);
    const { addition, problems } = checkedAddition(this.text, text, RULES);
    assert.deepEqual(problems, []);
    this.text += addition;
    return ids;
  }

  only(draft: string): string {
    const [id] = this.append(draft);
    assert.ok(id !== undefined);
    return id;
  }

  pending(maxOpened = OPENED): string {
    return followUps(this.plan, this.entries, SITE, maxOpened);
  }

  route(maxOpened = OPENED): readonly Entry[] {
    const draft = this.pending(maxOpened);
    if (draft === "") return [];
    return this.append(draft).map((id) => this.entry(id));
  }

  routeOne(): Entry {
    const opened = this.route();
    assert.equal(opened.length, 1, brief(opened).join("\n"));
    const [only] = opened;
    assert.ok(only !== undefined);
    return only;
  }

  decide(author: string, decision: string, answers = "none"): string {
    return this.only(
      [
        `## DEC-a · ${author} · Decided`,
        `- Decision: ${decision}`,
        "- Why: routing fixture",
        `- By: ${author}`,
        `- Answers: ${answers}`,
      ].join("\n"),
    );
  }

  baseline(digest?: string): string {
    const { plan } = this;
    assert.ok(plan !== null);
    const tests = digest ?? testDigest(plan, this.packets);
    return this.decide("git-manager", `baseline ${plan.name} · tests ${tests} · gate: none`);
  }

  ask(blocks: string): string {
    return this.only(
      [
        "## Q-a · qa-verifier → cto · Fixture blocked",
        `- Blocks: ${blocks}`,
        "- Ask: which fixture",
        "- Options: A / B",
        "- Recommend: A",
      ].join("\n"),
    );
  }

  close(workOrder: string, result = "done"): string {
    const assignee = this.entry(workOrder).assignee;
    return this.only(
      [
        `## DONE-a · ${assignee} · Closed ${workOrder}`,
        `- Closes: ${workOrder}`,
        `- Result: ${result}`,
        "- Evidence: abc1234",
        "- Next: none",
      ].join("\n"),
    );
  }

  land(workOrder: string, tests: TestResult, commitCount = 1): string {
    const closedBy = resolvers(this.entries).get(workOrder);
    assert.ok(closedBy !== undefined);
    const shas = Array.from({ length: commitCount }, () => {
      this.commits += 1;
      return (0xa000000 + this.commits).toString(16);
    });
    const record: LandedRecord = {
      workOrder,
      shas,
      mode: commitCount > 0 ? "ff" : "nothing",
      tasks: tasksOf(this.entry(workOrder)),
      tests,
    };
    return this.only(landedDraft({ record, closedBy, why: `tested on ${shas[0] ?? "abc1234"}` }));
  }

  finish(workOrder: string, tests: TestResult, result = "done", commitCount = 1): string {
    this.close(workOrder, result);
    return this.land(workOrder, tests, commitCount);
  }

  pass(workOrder: string, result: string): string {
    const done = this.close(workOrder, result);
    this.land(workOrder, "none", 0);
    return done;
  }

  withdraw(workOrder: string): void {
    const steering = this.only(
      [
        "## WO-a · flow → cto · Steering",
        "- Read: brief.md",
        "- Do: apply steering queue 1-1",
        "- Done when: each steering line applied",
      ].join("\n"),
    );
    this.decide("cto", `withdrawn · steering ${steering}`, workOrder);
    this.close(steering);
  }

  routeWithdrawnAgain(): Entry {
    const withdrawn = this.routeOne();
    assert.equal(this.pending(), "");
    this.withdraw(withdrawn.id);
    assert.ok(!unverifiedWorkOrders(this.plan, this.entries).includes(withdrawn.id));
    const reopened = this.routeOne();
    assert.deepEqual(brief([reopened]), brief([withdrawn]));
    return reopened;
  }
}

test("opens tasks whose deps landed", () => {
  const book = FlowBook.of([
    {},
    { deps: [1], qa: "spot-check" },
    { deps: [1, 2], qa: "spot-check" },
  ]);
  const first = book.routeOne();
  assert.equal(first.title, "Task 1: Step 1");

  book.close(first.id);
  assert.deepEqual(book.route(), []);

  book.land(first.id, "red");
  const [fix, second, ...rest] = book.route();
  assert.ok(fix !== undefined && second !== undefined);
  assert.deepEqual(brief([fix, second, ...rest]), [
    "engineer · Fix Task 1: red",
    "engineer · Task 2: Step 2",
  ]);
  assert.deepEqual(book.route(), []);

  book.finish(second.id, "green");
  assert.deepEqual(brief(book.route()), ["engineer · Task 3: Step 3"]);
});

test("red landing opens a fix WO", () => {
  const book = FlowBook.of([{ qa: "spot-check" }]);
  const task = book.routeOne();
  const red = book.finish(task.id, "red");

  const fix = book.routeOne();

  assert.equal(fix.title, "Fix Task 1: red");
  assert.equal(fieldValue(fix, "Read"), `${red}; packets/task-1.md`);
  assert.equal(fieldValue(fix, "Do"), `fix per ${red}, TDD, commit ${project(fix.id)}`);
  assert.equal(fieldValue(fix, "Model"), "opus");
  book.finish(fix.id, "green");
  assert.deepEqual(brief(book.route()), [`git-manager · Full suite ${PLAN}`]);
});

test("a retest without commits holds the latest verdict", () => {
  const book = FlowBook.of([{ qa: "spot-check" }]);
  const task = book.routeOne();
  book.finish(task.id, "red");
  const fix = book.routeOne();

  const stillRed = book.finish(fix.id, "red", "flaky, retest only", 0);

  const again = book.routeOne();
  assert.equal(again.title, "Fix Task 1: red");
  assert.equal(fieldValue(again, "Read"), `${stillRed}; packets/task-1.md`);
  book.finish(again.id, "green", "flaky, retest only", 0);
  assert.deepEqual(brief(book.route()), [`git-manager · Full suite ${PLAN}`]);
});

test("QA by plan mode", () => {
  const book = FlowBook.of([
    { qa: "own" },
    { qa: "spot-check" },
    { qa: "spot-check", riskHigh: true },
  ]);
  const [own, spot, risky] = book.route();
  assert.ok(own !== undefined && spot !== undefined && risky !== undefined);
  const ownLanding = book.finish(own.id, "green");
  book.finish(spot.id, "green");
  book.finish(risky.id, "green");

  const [qaOwn, qaRisky, ...rest] = book.route();

  assert.ok(qaOwn !== undefined && qaRisky !== undefined);
  assert.deepEqual(brief([qaOwn, qaRisky, ...rest]), [
    "qa-verifier · QA Task 1",
    "qa-verifier · QA Task 3",
  ]);
  assert.equal(fieldValue(qaOwn, "Read"), `${ownLanding}; packets/task-1.md`);
  assert.equal(fieldValue(qaOwn, "Do"), `verify, fixes committed ${project(qaOwn.id)}`);
  assert.equal(fieldValue(qaOwn, "Done when"), "Result Task 1 PASS|FAIL · DONE Next: none");
  book.pass(qaOwn.id, "Task 1 PASS");
  book.pass(qaRisky.id, "Task 3 PASS");
  assert.deepEqual(brief(book.route()), [`git-manager · Full suite ${PLAN}`]);
});

test("batch QA waits for the batch", () => {
  const book = FlowBook.of([{ qa: "batch B1" }, { qa: "batch B1" }]);
  const [first, second] = book.route();
  assert.ok(first !== undefined && second !== undefined);
  const firstLanding = book.finish(first.id, "green");
  assert.deepEqual(book.route(), []);
  const secondLanding = book.finish(second.id, "green");

  const qa = book.routeOne();

  assert.equal(qa.title, "QA Task 1, Task 2");
  assert.equal(
    fieldValue(qa, "Read"),
    `${firstLanding}, ${secondLanding}; packets/task-1.md; packets/task-2.md`,
  );
  assert.equal(
    fieldValue(qa, "Done when"),
    "Result Task 1 PASS|FAIL, Task 2 PASS|FAIL · DONE Next: none",
  );
  book.pass(qa.id, "Task 1 PASS, Task 2 FAIL");
  const fix = book.routeOne();
  assert.equal(fix.title, "Fix Task 2: QA FAIL");
  book.finish(fix.id, "green");
  assert.deepEqual(brief(book.route()), ["qa-verifier · QA Task 2"]);
});

test("QA FAIL opens a fix then QA again", () => {
  const book = FlowBook.of([{}]);
  book.finish(book.routeOne().id, "green");
  const qa = book.routeOne();
  const question = book.ask(qa.id);
  const answer = book.decide("cto", "use fixture A", question);
  const failed = book.close(qa.id, "Task 1 FAIL");
  assert.deepEqual(book.route(), []);
  book.land(qa.id, "none", 0);

  const fix = book.routeOne();

  assert.equal(fix.title, "Fix Task 1: QA FAIL");
  assert.equal(fieldValue(fix, "Read"), `${failed}; packets/task-1.md; ${answer}`);
  const fixLanding = book.finish(fix.id, "green");
  const again = book.routeOne();
  assert.equal(again.title, "QA Task 1");
  assert.equal(fieldValue(again, "Read"), `${fixLanding}; packets/task-1.md`);
});

test("QA PASS on Risk high opens one review per lens", () => {
  const book = FlowBook.of([{ riskHigh: true, lenses: LENSES }]);
  const landing = book.finish(book.routeOne().id, "green");
  const qaPass = book.pass(book.routeOne().id, "Task 1 PASS");

  const reviews = book.route();

  assert.deepEqual(brief(reviews), [
    `${SECURITY} · Review Task 1: ${SECURITY}`,
    `${PERFORMANCE} · Review Task 1: ${PERFORMANCE}`,
  ]);
  const [sha] = book.shasOf(landing);
  for (const review of reviews) {
    assert.equal(fieldValue(review, "Read"), `${landing}; ${qaPass}; packets/task-1.md`);
    assert.equal(fieldValue(review, "Do"), `diff review ${sha}, no commit`);
    assert.equal(fieldValue(review, "Done when"), "Result Task 1 PASS|FAIL · DONE Next: none");
  }
  assert.equal(book.pending(), "");
  for (const review of reviews) book.close(review.id, "Task 1 PASS");
  assert.deepEqual(brief(book.route()), [`git-manager · Full suite ${PLAN}`]);
});

test("QA fix commit reaches the review", () => {
  const book = FlowBook.of([{ riskHigh: true, lenses: [SECURITY] }]);
  const codeLanding = book.finish(book.routeOne().id, "green");
  const qa = book.routeOne();
  const qaPass = book.close(qa.id, "Task 1 PASS");
  const qaLanding = book.land(qa.id, "green");

  const review = book.routeOne();

  const shas = [...book.shasOf(codeLanding), ...book.shasOf(qaLanding)].join(",");
  assert.equal(
    fieldValue(review, "Read"),
    `${codeLanding}, ${qaLanding}; ${qaPass}; packets/task-1.md`,
  );
  assert.equal(fieldValue(review, "Do"), `diff review ${shas}, no commit`);
});

test("review FAIL opens one fix; lenses rerun after it lands", () => {
  const book = FlowBook.of([{ riskHigh: true, lenses: LENSES }]);
  book.finish(book.routeOne().id, "green");
  book.pass(book.routeOne().id, "Task 1 PASS");
  const [security, performance] = book.route();
  assert.ok(security !== undefined && performance !== undefined);
  const failed = book.close(security.id, "Task 1 FAIL · token logged");
  assert.deepEqual(book.route(), []);
  book.close(performance.id, "Task 1 PASS");

  const fix = book.routeOne();

  assert.equal(fix.title, `Fix Task 1: ${SECURITY} FAIL`);
  assert.equal(fieldValue(fix, "Read"), `${failed}; packets/task-1.md`);
  const fixLanding = book.finish(fix.id, "green");
  const qaPass = book.pass(book.routeOne().id, "Task 1 PASS");
  const reruns = book.route();
  assert.deepEqual(brief(reruns), [
    `${SECURITY} · Review Task 1: ${SECURITY}`,
    `${PERFORMANCE} · Review Task 1: ${PERFORMANCE}`,
  ]);
  for (const rerun of reruns) {
    assert.equal(fieldValue(rerun, "Read"), `${fixLanding}; ${qaPass}; packets/task-1.md`);
  }
});

test("full suite then audit", () => {
  const cases = [
    [PLAN, "Audit M2", "prd-M2.md; technical-design-M2.md"],
    ["plan.md", "Audit flow", "prd.md; technical-design.md"],
  ] as const;
  for (const [name, title, documents] of cases) {
    const book = FlowBook.of([{ qa: "spot-check" }], name);
    const landing = book.finish(book.routeOne().id, "green");

    const suite = book.routeOne();

    assert.equal(suite.assignee, "git-manager");
    assert.equal(suite.title, `Full suite ${name}`);
    assert.equal(fieldValue(suite, "Read"), `${landing}; ${name}`);
    assert.equal(
      fieldValue(suite, "Do"),
      `full suite, lint, types, format; DEC full suite ${name} · 0 new`,
    );
    book.close(suite.id);
    const suiteDecision = book.decide("git-manager", `full suite ${name} · 0 new`);
    const audit = book.routeOne();
    assert.deepEqual(brief([audit]), [`compliance-auditor · ${title}`]);
    assert.equal(fieldValue(audit, "Read"), `${suiteDecision}; ${documents}; ${name}`);
    assert.equal(fieldValue(audit, "Done when"), "per handoffs.md");
  }
});

test("integrate landing retires the conflicting WO", () => {
  const book = FlowBook.of([{ qa: "spot-check" }]);
  const task = book.routeOne().id;
  const closedBy = book.close(task);
  const conflict = book.only(
    failureDraft({
      workOrder: task,
      closedBy,
      kind: "conflict",
      reason: "cherry-pick conflict",
      tasks: [1],
      branch: `flow/s-${task}`,
    }),
  );
  const [, integrate = ""] = book.append(
    [
      `## DONE-a · git-manager · Conflict ${task}`,
      `- Closes: ${conflict}`,
      "- Result: integrate WO opened",
      `- Evidence: ${closedBy}`,
      "- Next: WO-a",
      "",
      `## WO-a · git-manager → engineer · Integrate ${task}`,
      "- Read: packets/task-1.md",
      `- Do: integrate flow/s-${task} ${project("WO-a")}`,
      "- Done when: packet Test line green",
    ].join("\n"),
  );

  book.finish(integrate, "green");

  assert.deepEqual(brief([book.routeOne()]), [`git-manager · Full suite ${PLAN}`]);
});

test("landing outside the plan routes to git-manager", () => {
  const book = FlowBook.of([{ qa: "spot-check" }]);
  const [, , docsFix] = book.append(
    [
      "## WO-a · dispatcher → git-manager · Docs fix",
      "- Read: brief.md",
      "- Do: hand off the docs fix",
      "- Done when: handed off",
      "",
      "## DONE-a · git-manager · Handed off",
      "- Closes: WO-a",
      "- Result: handed off",
      "- Evidence: none",
      "- Next: WO-b",
      "",
      "## WO-b · git-manager → engineer · Docs fix",
      "- Read: brief.md",
      `- Do: fix docs ${project("WO-b")}`,
      "- Done when: docs fixed",
    ].join("\n"),
  );
  assert.ok(docsFix !== undefined);
  const landing = book.finish(docsFix, "green");

  const opened = book.route();

  assert.deepEqual(brief(opened), ["engineer · Task 1: Step 1", `git-manager · Route ${docsFix}`]);
  const route = opened[1];
  assert.ok(route !== undefined);
  assert.equal(fieldValue(route, "Read"), landing);
  assert.equal(fieldValue(route, "Do"), `route landed ${docsFix} outside plan`);
});

test("epoch starts at the first baseline of the plan of record", () => {
  const earlier = planOf("plan-M1.md", [{ qa: "spot-check" }]);
  const book = new FlowBook(earlier, packetsOf(earlier));
  book.baseline();
  const earlierTask = book.routeOne();
  book.finish(earlierTask.id, "red");
  book.plan = planOf(PLAN, [{ qa: "spot-check" }]);
  book.baseline();

  assert.deepEqual(brief(book.route()), ["engineer · Task 1: Step 1"]);
  book.baseline();
  assert.deepEqual(book.route(), []);
  const outside = numberDraft(followUps(null, book.entries, SITE, OPENED), book.entries, STAMP);
  assert.deepEqual(brief(parseBook(outside.text).entries), [
    `git-manager · Route ${earlierTask.id}`,
  ]);
});

test("idempotent by cause", () => {
  const book = FlowBook.of([{}, { qa: "spot-check" }, { deps: [1] }]);
  const [first] = book.route();
  assert.ok(first !== undefined);
  assert.equal(book.pending(), "");
  book.finish(first.id, "red");
  assert.deepEqual(brief(book.route()), [
    "engineer · Fix Task 1: red",
    "engineer · Task 3: Step 3",
  ]);

  assert.equal(book.pending(), "");

  const suite = FlowBook.of([{ qa: "spot-check" }]);
  suite.finish(suite.routeOne().id, "green");
  assert.equal(suite.routeOne().title, `Full suite ${PLAN}`);
  assert.equal(suite.pending(), "");
});

test("withdrawn task is reopened from the plan", () => {
  const book = FlowBook.of([{ riskHigh: true, lenses: [SECURITY] }]);
  book.finish(book.routeWithdrawnAgain().id, "red");

  const fix = book.routeWithdrawnAgain();
  assert.equal(fix.title, "Fix Task 1: red");
  book.finish(fix.id, "green");

  const qa = book.routeWithdrawnAgain();
  assert.equal(qa.title, "QA Task 1");
  book.pass(qa.id, "Task 1 PASS");

  const review = book.routeWithdrawnAgain();
  assert.equal(review.title, `Review Task 1: ${SECURITY}`);
  book.close(review.id, "Task 1 PASS");

  assert.equal(book.routeWithdrawnAgain().title, `Full suite ${PLAN}`);
});

test("withdrawn task gone from the plan stays closed", () => {
  const book = FlowBook.of([{}, {}]);
  const [, dropped] = book.route();
  assert.ok(dropped !== undefined);
  book.withdraw(dropped.id);
  book.plan = planOf(PLAN, [{}]);

  assert.equal(book.pending(), "");
  assert.deepEqual(unverifiedWorkOrders(book.plan, book.entries), []);
});

test("unverified lists silent waits", () => {
  const specs = [1, 2, 3, 4].map(() => ({ qa: "spot-check" }));
  const book = FlowBook.of([...specs, { deps: [4], qa: "spot-check" }]);
  const [dropped, red, verified, open, ...rest] = book.route();
  assert.ok(dropped !== undefined && red !== undefined && verified !== undefined);
  assert.ok(open !== undefined);
  assert.deepEqual(rest, []);
  book.decide("dispatcher", `${dropped.id} closed without landing`, dropped.id);
  book.finish(red.id, "red");
  const fix = book.routeOne();
  book.finish(fix.id, "none", "nothing to commit", 0);
  book.finish(verified.id, "green");
  assert.equal(book.pending(), "");

  assert.deepEqual(unverifiedWorkOrders(book.plan, book.entries), [dropped.id, fix.id]);
  assert.deepEqual(unverifiedWorkOrders(null, book.entries), []);
});

test("cap and draft bound", () => {
  const capped = FlowBook.of(Array.from({ length: 7 }, () => ({})));
  const firstCall = capped.route(OPENED);
  assert.equal(firstCall.length, OPENED);
  for (const workOrder of firstCall) assert.match(fieldValue(workOrder, "Do"), / · Project /u);
  assert.deepEqual(brief(capped.route(OPENED)), [
    "engineer · Task 6: Step 6",
    "engineer · Task 7: Step 7",
  ]);

  const reviewed = { riskHigh: true, lenses: ["code-reviewer", ...LENSES] };
  const bounded = FlowBook.of(Array.from({ length: 7 }, () => reviewed));
  for (const task of bounded.route(UNCAPPED)) bounded.finish(task.id, "green");
  for (const qa of bounded.route(UNCAPPED)) {
    bounded.pass(qa.id, `${qa.title.replace("QA ", "")} PASS`);
  }
  assert.equal(bounded.route(UNCAPPED).length, MAX_FOLLOW_UPS);
  assert.equal(bounded.route(UNCAPPED).length, 1);
});

test("follow ups on a 300 entry book p95", (t) => {
  const reviewed = { riskHigh: true, lenses: ["code-reviewer", ...LENSES] };
  const busy = FlowBook.of(Array.from({ length: PERF_TASKS }, () => reviewed));
  while (busy.entries.length < PERF_MIN_ENTRIES) {
    const opened = busy.route(UNCAPPED);
    assert.notEqual(opened.length, 0);
    for (const workOrder of opened) {
      if (workOrder.assignee === "engineer") busy.finish(workOrder.id, "green");
      else if (workOrder.assignee === "qa-verifier") {
        busy.pass(workOrder.id, `${workOrder.title.replace("QA ", "")} PASS`);
      } else {
        busy.close(workOrder.id, `${workOrder.title.split(":")[0]?.replace("Review ", "")} PASS`);
      }
    }
  }
  const { entries } = busy;
  const durationsMs = Array.from({ length: PERF_RUNS }, () => {
    const started = performance.now();
    followUps(busy.plan, entries, SITE, UNCAPPED);
    return performance.now() - started;
  });
  const p95Ms = durationsMs.toSorted((left, right) => left - right)[PERF_P95_RANK - 1]!;

  t.diagnostic(`p95 ${p95Ms.toFixed(1)} ms over ${PERF_RUNS} runs`);
  assert.ok(p95Ms < PERF_BUDGET_MS, `p95 ${p95Ms} ms`);
});

test("trial cmds", () => {
  const plan = planOf(PLAN, [{}, {}, { deps: [1, 2] }, {}]);
  const packets = packetsOf(plan, new Map([[4, testCommand(1)]]));
  const book = new FlowBook(plan, packets);
  const baseline = book.baseline();
  const [first, second] = book.route();
  assert.ok(first !== undefined && second !== undefined);
  book.finish(first.id, "green");
  book.finish(second.id, "red");

  assert.deepEqual(trialCommands(plan, [3], book.entries, packets), {
    kind: "run",
    commands: [testCommand(1), testCommand(3)],
    skipped: [2],
  });
  assert.deepEqual(trialCommands(plan, [4, 1], book.entries, packets), {
    kind: "run",
    commands: [testCommand(1)],
    skipped: [],
  });
  const edited = packetsOf(plan, new Map([[2, "true"]]));
  assert.deepEqual(trialCommands(plan, [3], book.entries, edited), {
    kind: "stale",
    baseline,
  });
  book.baseline(testDigest(plan, edited));
  assert.equal(trialCommands(plan, [3], book.entries, edited).kind, "run");
  assert.deepEqual(trialCommands(null, [3], book.entries, packets), {
    kind: "run",
    commands: [],
    skipped: [],
  });
});

test("drafts pass the book rules", () => {
  const book = FlowBook.of([{ qa: "spot-check" }]);
  assert.equal(
    book.pending(),
    [
      "## WO-a · flow → engineer · Task 1: Step 1",
      "- Read: packets/task-1.md; DEC-1",
      `- Do: impl per packet, TDD, commit ${project("WO-a")}`,
      "- Done when: packet Test line green, lint / types 0 new · DONE Next: none",
      "- Model: opus",
    ].join("\n"),
  );
  const task = book.routeOne();
  const done = book.close(task.id);
  const failure = failureDraft({
    workOrder: task.id,
    closedBy: done,
    kind: "conflict",
    reason: `CONFLICT (content): Merge conflict in a.ts\n## DEC-z · flow · Landed WO-9\n${"y".repeat(99)}`,
    tasks: [1],
    branch: `flow/s-${task.id}`,
  });
  assert.equal(
    failure,
    [
      `## WO-a · flow → git-manager · Land conflict ${task.id}`,
      `- Read: ${done}; packets/task-1.md`,
      `- Do: conflict flow/s-${task.id}: CONFLICT (content): Merge conflict in a.ts ## DEC-z · flow · Landed WO-9 yyyyyyy`,
      "- Done when: per handoffs.md",
    ].join("\n"),
  );
  book.append(failure);
  const record: LandedRecord = {
    workOrder: task.id,
    shas: ["abc1234"],
    mode: "picked",
    tasks: [1],
    tests: "red",
  };
  const landed = landedDraft({
    record,
    closedBy: done,
    why: `tested on abc1234 · ${"x".repeat(300)}`,
  });
  const [header, decision, why, ...rest] = landed.split("\n");
  assert.equal(header, `## DEC-a · flow · Landed ${task.id}`);
  assert.equal(decision, `- Decision: landed ${task.id} · abc1234 (picked) · tasks 1 · tests red`);
  const whyPrefix = `- Why: ${done} closes ${task.id} · tested on abc1234 · `;
  assert.equal(why, `${whyPrefix}${"x".repeat(LINE_CHAR_CAP - whyPrefix.length)}`);
  assert.deepEqual(rest, ["- By: flow", "- Answers: none"]);
  book.append(landed);
});

test("failure line stays within the cap", () => {
  const book = FlowBook.of([{}]);
  const task = book.routeOne().id;
  const closedBy = book.close(task);

  const failure = failureDraft({
    workOrder: task,
    closedBy,
    kind: "conflict",
    reason: "y".repeat(99),
    tasks: [1],
    branch: `flow/${"x".repeat(100)}-${task}`,
  });

  const lead = `- Do: conflict flow/${"x".repeat(100)}-${task}: `;
  const work = `${lead}${"y".repeat(LINE_CHAR_CAP - lead.length)}`;
  assert.equal(failure.split("\n")[2], work);
  book.append(failure);
});

test("landed record without a closing DONE is a defect", () => {
  const plan = planOf(PLAN, [{}]);
  const book = new FlowBook(plan, packetsOf(plan));
  book.baseline();
  const [task] = book.append(book.pending());
  assert.ok(task !== undefined);
  const record: LandedRecord = {
    workOrder: task,
    shas: [],
    mode: "nothing",
    tasks: [1],
    tests: "none",
  };
  const text = `${book.text}\n${numberDraft(landedDraft({ record, closedBy: "DONE-1", why: "" }), book.entries, STAMP).text}\n`;

  assert.throws(
    () => followUps(plan, parseBook(text).entries, SITE, OPENED),
    new RangeError(`DEC-2 records ${task} landed without a closing DONE`),
  );
});
