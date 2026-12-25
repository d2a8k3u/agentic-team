import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { type Entry, parseBook } from "../skills/agentic-team-flow/scripts/book_core.ts";
import {
  baselineProblems,
  type Plan,
  packetTest,
  parsePlan,
  planNameOf,
  planProblems,
  prdNameOf,
  testDigest,
} from "../skills/agentic-team-flow/scripts/plan_core.ts";

const PLAN = "plan-M2.md";
const FIRST_TASK_LINE = 4;
const ROLES: ReadonlySet<string> = new Set([
  "engineer",
  "tech-writer",
  "architect",
  "planner",
  "git-manager",
  "code-reviewer",
  "security-reviewer",
  "performance-reviewer",
]);

interface TaskSpec {
  readonly owner?: string;
  readonly repo?: string;
  readonly deps?: string;
  readonly lenses?: string;
  readonly qa?: string;
  readonly packet?: string;
}

function taskLine(number: number, spec: TaskSpec = {}): string {
  const repo = spec.repo === undefined ? "" : ` · Repo ${spec.repo}`;
  return [
    `- Task ${number}: Step ${number}`,
    `Owner ${spec.owner ?? "engineer"}${repo}`,
    `Deps ${spec.deps ?? "none"}`,
    "Model opus",
    `Lenses ${spec.lenses ?? "none"}`,
    "Risk normal",
    `QA ${spec.qa ?? "own"}`,
    spec.packet ?? `packets/task-${number}.md`,
  ].join(" · ");
}

function planText(
  tasks: readonly string[],
  waves: readonly string[],
  coverage: readonly string[] = [],
): string {
  return [
    "# Plan",
    "",
    "## Tasks",
    ...tasks,
    "",
    "## Coverage (FR / NFR / TD component → Task n)",
    "| Item | Task |",
    "|---|---|",
    ...coverage,
    "",
    "## Waves",
    ...waves,
    "",
  ].join("\n");
}

function problemsOf(text: string): readonly string[] {
  return parsePlan(PLAN, text).problems;
}

function validPlan(text: string): Plan {
  const { plan, problems } = parsePlan(PLAN, text);
  assert.deepEqual(problems, []);
  assert.ok(plan !== null);
  return plan;
}

function packet(owner: string, tests: readonly string[] = ["`npm test`"]): string {
  return [
    "# Task",
    `Owner: ${owner}`,
    "",
    "## Test (exact cmd) · Done when (0 new vs baseline)",
    ...tests.map((command) => `- Test: ${command}`),
    "- Done when: green",
    "",
  ].join("\n");
}

function packetsFor(plan: Plan): ReadonlyMap<number, string | null> {
  return new Map(plan.tasks.map((task) => [task.number, packet(task.owner)]));
}

function onlyEntry(...lines: readonly string[]): Entry {
  const { entries, problems } = parseBook(`${lines.join("\n")}\n`);
  assert.deepEqual(problems, []);
  const [entry] = entries;
  assert.ok(entry !== undefined);
  return entry;
}

function baselineDec(author: string, decision: string): Entry {
  return onlyEntry(
    `## DEC-1 · 2026-12-23 12:00 · ${author} · baseline`,
    `- Decision: ${decision}`,
    "- Why: wave start",
    `- By: ${author}`,
    "- Answers: none",
  );
}

function sha256Prefix(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 8);
}

test("parses a full task line", () => {
  const plan = validPlan(
    planText(
      [
        taskLine(1),
        taskLine(2),
        "- Task 3: Ship it · Owner engineer · Repo api · Deps Task 1, Task 2 · Model fable · Lenses security-reviewer, performance-reviewer · Risk high (x) · QA batch B1 · packets/task-3.md",
      ],
      ["W1: Task 1 ∥ Task 2 → W2: Task 3"],
    ),
  );
  assert.deepEqual(plan.tasks[2], {
    number: 3,
    title: "Ship it",
    owner: "engineer",
    repo: "api",
    deps: [1, 2],
    model: "fable",
    lenses: ["security-reviewer", "performance-reviewer"],
    riskHigh: true,
    qa: { kind: "batch", batch: "B1" },
    packet: "packets/task-3.md",
  });
});

test("refuses a line without Deps", () => {
  const text = planText(
    [
      "- Task 1: Inventory · Owner engineer · Model opus · Lenses none · Risk normal · QA own · packets/task-1.md",
    ],
    [],
  );
  assert.deepEqual(parsePlan(PLAN, text), {
    plan: null,
    problems: [`${PLAN}: line ${FIRST_TASK_LINE}: bad task line`],
  });
});

test("duplicate task number", () => {
  assert.deepEqual(problemsOf(planText([taskLine(3), taskLine(3)], ["W1: Task 3"])), [
    `${PLAN}: Task 3 twice`,
  ]);
});

test("deps unknown or self", () => {
  const cases = [
    { deps: "Task 9", problem: `${PLAN}: Task 3 Deps Task 9 unknown` },
    { deps: "Task 3", problem: `${PLAN}: Task 3 depends on itself` },
  ];
  for (const { deps, problem } of cases) {
    assert.deepEqual(problemsOf(planText([taskLine(3, { deps })], ["W1: Task 3"])), [problem]);
  }
});

test("task in no wave or two waves", () => {
  const cases = [
    { waves: "W1: Task 1", problem: `${PLAN}: Task 4 in no wave` },
    { waves: "W1: Task 1 ∥ Task 4 → W2: Task 4", problem: `${PLAN}: Task 4 in 2 waves` },
  ];
  for (const { waves, problem } of cases) {
    assert.deepEqual(problemsOf(planText([taskLine(1), taskLine(4)], [waves])), [problem]);
  }
});

test("dep not in an earlier wave", () => {
  const tasks = [taskLine(1), taskLine(2, { deps: "Task 1" })];
  for (const waves of ["W1: Task 1 ∥ Task 2", "W1: Task 2 → W2: Task 1"]) {
    assert.deepEqual(problemsOf(planText(tasks, [waves])), [
      `${PLAN}: Task 2 Deps Task 1 not in an earlier wave`,
    ]);
  }
});

test("waves join continuation lines and skip amendments", () => {
  const tasks = [taskLine(1), taskLine(2), taskLine(3)];
  const plan = validPlan(
    planText(tasks, [
      "W1: Task 1 ∥",
      "> Amended by DEC-3: Task 3 moved to W2",
      "Task 2 → W2: Task 3",
      "- T3 needs T1",
    ]),
  );
  assert.deepEqual(plan.waves, [[1, 2], [3]]);
  assert.deepEqual(problemsOf(planText(tasks, ["W1: Task 1 ∥ Task 2 → W3: Task 3"])), [
    `${PLAN}: Waves: bad wave 2`,
  ]);
});

test("coverage row names unknown task", () => {
  const firstRowLine = FIRST_TASK_LINE + 5;
  assert.deepEqual(problemsOf(planText([taskLine(1)], ["W1: Task 1"], ["| AC-1 | Task 9 |"])), [
    `${PLAN}: Coverage row names unknown Task 9`,
  ]);
  assert.deepEqual(problemsOf(planText([taskLine(1)], ["W1: Task 1"], ["| AC-1 | T1 (x) |"])), [
    `${PLAN}: line ${firstRowLine}: bad coverage row`,
  ]);
});

test("packet token must be own number inside packets", () => {
  for (const token of ["packets/task-3.md", "../x.md"]) {
    assert.deepEqual(problemsOf(planText([taskLine(4, { packet: token })], ["W1: Task 4"])), [
      `${PLAN}: Task 4 packet must be packets/task-4.md`,
    ]);
  }
});

test("uncovered FR or NFR", () => {
  const plan = validPlan(planText([taskLine(1)], ["W1: Task 1"], ["| FR-1, AC-1 | Task 1 |"]));
  const prd = ["# PRD", "### FR-1 Export", "### FR-2 Import", "- NFR-3 fast", "See FR-4", ""].join(
    "\n",
  );
  assert.deepEqual(planProblems(plan, prd, packetsFor(plan), ROLES), [
    `${PLAN} Coverage: FR-2 has no task`,
    `${PLAN} Coverage: NFR-3 has no task`,
  ]);
  assert.deepEqual(planProblems(plan, null, new Map([[1, null]]), ROLES), [
    "packets/task-1.md missing",
  ]);
});

test("packet checks", () => {
  const plan = validPlan(planText([taskLine(1)], ["W1: Task 1"]));
  const cases: readonly { readonly packet: string | null; readonly problem: string }[] = [
    { packet: null, problem: "packets/task-1.md missing" },
    {
      packet: packet("tech-writer"),
      problem: "packets/task-1.md Owner tech-writer ≠ plan owner engineer",
    },
    { packet: packet("engineer", []), problem: "packets/task-1.md needs exactly one Test line" },
    {
      packet: packet("engineer", ["`npm test`", "`npm run lint`"]),
      problem: "packets/task-1.md needs exactly one Test line",
    },
    {
      packet: packet("engineer", ["`node --test {file}`"]),
      problem: "packets/task-1.md Test cmd holds {",
    },
  ];
  for (const { packet: text, problem } of cases) {
    assert.deepEqual(planProblems(plan, null, new Map([[1, text]]), ROLES), [problem]);
  }
  assert.equal(
    packetTest(packet("engineer", ["`npm run check && npm test`"])),
    "npm run check && npm test",
  );
});

test("owner lens and batch checks", () => {
  const plan = validPlan(
    planText(
      [
        taskLine(1, { owner: "architect" }),
        taskLine(2, { lenses: "planner" }),
        taskLine(3, { repo: "a", qa: "batch B1" }),
        taskLine(4, { repo: "b", qa: "batch B1" }),
        taskLine(5, { repo: "a", qa: "batch B2" }),
      ],
      ["W1: Task 1 ∥ Task 2 ∥ Task 3 ∥ Task 4 ∥ Task 5"],
    ),
  );
  assert.deepEqual(planProblems(plan, null, packetsFor(plan), ROLES), [
    `${PLAN}: Task 1 Owner architect is not engineer or tech-writer`,
    `${PLAN}: Task 2 Lenses planner is not a reviewer`,
    `${PLAN}: batch B1 spans repos a, b`,
  ]);
});

test("plan name of entry", () => {
  assert.equal(
    planNameOf(baselineDec("git-manager", "baseline plan-M2.md · tests 1a2b3c4d · none")),
    "plan-M2.md",
  );
  assert.equal(planNameOf(baselineDec("architect", "baseline plan-M2.md · tests 1a2b3c4d")), null);
  assert.equal(
    planNameOf(baselineDec("git-manager", "baseline ../plan.md · tests 1a2b3c4d")),
    null,
  );
  const gate = onlyEntry(
    "## WO-2 · 2026-12-23 12:00 · planner → user · Plan gate",
    "- Read: plan.md; packets/",
    "- Do: approve → git-manager · amend → planner",
    "- Done when: approved",
  );
  assert.equal(planNameOf(gate), "plan.md");
  const planAfterPrd = onlyEntry(
    "## WO-3 · 2026-12-23 12:00 · planner → user · Plan gate M2",
    "- Read: prd-M2.md, DEC-4; plan-M2.md; packets/",
    "- Do: approve → git-manager · amend → planner",
    "- Done when: approved",
  );
  assert.equal(planNameOf(planAfterPrd), "plan-M2.md");
  assert.equal(prdNameOf("plan-M2.md"), "prd-M2.md");
  assert.equal(prdNameOf("plan.md"), "prd.md");
});

test("test digest pins plan order cmds", () => {
  const plan = validPlan(planText([taskLine(2), taskLine(1)], ["W1: Task 1 ∥ Task 2"]));
  const packets = new Map([
    [1, packet("engineer", ["`npm test`"])],
    [2, packet("engineer", ["`node --test`"])],
  ]);
  assert.equal(testDigest(plan, packets), sha256Prefix("node --test\nnpm test"));
  assert.equal(testDigest(plan, packets), testDigest(plan, new Map(packets)));
  assert.notEqual(
    testDigest(plan, new Map([...packets, [1, packet("engineer", ["`npm run check`"])]])),
    testDigest(plan, packets),
  );
  const withoutTest = testDigest(plan, new Map([...packets, [1, packet("engineer", [])]]));
  assert.equal(withoutTest, sha256Prefix("node --test\n"));
  const withoutTask = validPlan(planText([taskLine(2)], ["W1: Task 2"]));
  assert.notEqual(withoutTest, testDigest(withoutTask, packets));
});

test("baseline digest", () => {
  const plan = validPlan(planText([taskLine(1)], ["W1: Task 1"]));
  const packets = packetsFor(plan);
  const digest = testDigest(plan, packets);
  const expected = [`baseline ${PLAN}: tests ${digest} expected`];
  const wrong = digest === "00000000" ? "11111111" : "00000000";
  assert.deepEqual(
    baselineProblems(baselineDec("git-manager", `baseline ${PLAN} · none`), plan, packets),
    expected,
  );
  assert.deepEqual(
    baselineProblems(
      baselineDec("git-manager", `baseline ${PLAN} · tests ${wrong}`),
      plan,
      packets,
    ),
    expected,
  );
  assert.deepEqual(
    baselineProblems(
      baselineDec("git-manager", `baseline ${PLAN} · tests ${digest} · unit none`),
      plan,
      packets,
    ),
    [],
  );
});
