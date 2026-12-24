import assert from "node:assert/strict";
import { test } from "node:test";
import { type Entry, parseBook } from "../skills/agentic-team-flow/scripts/book_core.ts";
import {
  acceptedHandover,
  firstDesignApproval,
  gateKind,
  STAGE_PATTERN,
  type Stage,
  stageName,
  stageOf,
  stagesOf,
} from "../skills/agentic-team-flow/scripts/stage_core.ts";

function workOrder(number: number, author: string, assignee: string, read = "brief.md"): string {
  return [
    `## WO-${number} · 2026-10-01 10:00 · ${author} → ${assignee} · Step ${number}`,
    `- Read: ${read}`,
    "- Do: step",
    "- Done when: step done",
  ].join("\n");
}

function decision(number: number, by: string, verdict: string, answers: number): string {
  return [
    `## DEC-${number} · 2026-10-01 10:00 · dispatcher · Gate answer ${number}`,
    `- Decision: ${verdict}`,
    "- Why: gate read",
    `- By: ${by}`,
    `- Answers: WO-${answers}`,
  ].join("\n");
}

function entriesOf(...texts: readonly string[]): readonly Entry[] {
  const { entries, problems } = parseBook(`${texts.join("\n\n")}\n`);
  assert.deepEqual(problems, []);
  return entries;
}

function onlyEntry(text: string): Entry {
  const [entry] = entriesOf(text);
  assert.ok(entry !== undefined);
  return entry;
}

function stageAfter(...texts: readonly string[]): string {
  return stageName(stageOf(entriesOf(...texts)));
}

const MILESTONE_FLOW: readonly (readonly [string, string])[] = [
  [workOrder(1, "dispatcher", "research-lead"), "research"],
  [workOrder(2, "research-lead", "researcher"), "research"],
  [workOrder(3, "research-lead", "research-synthesizer"), "research"],
  [workOrder(4, "research-synthesizer", "architect"), "design-1"],
  [workOrder(5, "planner", "user", "plan-M1.md §Summary; DEC-1"), "design-1"],
  [decision(1, "user", "approved as written", 5), "build-1"],
  [workOrder(6, "flow", "compliance-auditor"), "audit-1"],
  [workOrder(7, "compliance-auditor", "architect", "roadmap.md §M2"), "design-2"],
  [workOrder(8, "planner", "user", "plan-M2.md §Summary"), "design-2"],
  [decision(2, "user", "approved", 8), "build-2"],
];

test("stage per boundary", () => {
  const prefixes = MILESTONE_FLOW.map((_, index) =>
    MILESTONE_FLOW.slice(0, index + 1).map(([text]) => text),
  );

  assert.equal(stageAfter(), "design-1");
  assert.deepEqual(
    prefixes.map((texts) => stageAfter(...texts)),
    MILESTONE_FLOW.map(([, stage]) => stage),
  );
  assert.equal(
    stageAfter(workOrder(1, "dispatcher", "planner"), workOrder(2, "planner", "researcher")),
    "design-1",
  );
  assert.equal(
    stageAfter(
      ...MILESTONE_FLOW.slice(0, 7).map(([text]) => text),
      workOrder(7, "tech-writer", "architect", "technical-design-M1.md"),
    ),
    "audit-1",
  );
});

test("stages per entry", () => {
  const beforeAnyWorkOrder = decision(3, "dispatcher", "baseline none", 9);
  const entries = entriesOf(beforeAnyWorkOrder, ...MILESTONE_FLOW.map(([text]) => text));
  const stages = stagesOf(entries);

  assert.deepEqual(stages.map(stageName), [
    "design-1",
    ...MILESTONE_FLOW.map(([, stage]) => stage),
  ]);
  assert.deepEqual(stageOf(entries), stages.at(-1));
});

test("first design approval", () => {
  const roadmapGate = [
    workOrder(1, "architect", "user", "roadmap.md"),
    decision(1, "user", "approved", 1),
  ];
  const reGate = [
    workOrder(9, "engineer", "user", "plan-M1.md §Summary; DEC-3"),
    decision(3, "user", "approved", 9),
  ];
  const flow = MILESTONE_FLOW.map(([text]) => text);
  const cases = [
    ["no entries", [], null],
    ["gate still open", flow.slice(0, 5), null],
    ["roadmap gate", roadmapGate, null],
    ["first plan", flow, 5],
    ["plan gated again", [...flow.slice(0, 6), ...reGate], 5],
  ] as const;

  for (const [name, texts, index] of cases) {
    assert.equal(firstDesignApproval(entriesOf(...texts)), index, name);
  }
});

test("steering during research keeps the stage", () => {
  const steering = workOrder(3, "flow", "cto", "brief.md §User directives queue-1..queue-1");
  const steered = [...MILESTONE_FLOW.slice(0, 2).map(([text]) => text), steering];
  const applied = [
    "## DONE-1 · 2026-10-01 10:00 · cto · Steering applied",
    "- Closes: WO-3",
    "- Result: brief read",
    "- Evidence: brief.md queue-1",
    "- Next: none",
  ].join("\n");

  assert.equal(stageAfter(...steered), "research");
  assert.equal(stageAfter(...steered, applied), "research");
  assert.equal(
    stageAfter(...steered, applied, workOrder(4, "research-synthesizer", "product-analyst")),
    "design-1",
  );
});

test("approved plan re-gate in build or audit keeps the stage", () => {
  const reGate = [
    workOrder(9, "engineer", "user", "plan-M1.md §Summary; DEC-3"),
    decision(3, "user", "approved", 9),
  ];
  const cases = [
    ["build-1", MILESTONE_FLOW.slice(0, 6)],
    ["audit-1", MILESTONE_FLOW.slice(0, 7)],
  ] as const;

  for (const [stage, flow] of cases) {
    assert.equal(stageAfter(...flow.map(([text]) => text), ...reGate), stage);
  }
});

test("gate amended or other kind keeps the stage", () => {
  const designGate = workOrder(2, "planner", "user", "plan.md");
  const cases = [
    ["amended", designGate, decision(1, "user", "amend: split task 3", 2)],
    [
      "roadmap gate",
      workOrder(2, "product-analyst", "user", "roadmap.md"),
      decision(1, "user", "approved", 2),
    ],
    ["cto approval", designGate, decision(1, "cto", "approved", 2)],
  ] as const;

  for (const [name, gate, answer] of cases) {
    assert.equal(
      stageAfter(workOrder(1, "dispatcher", "architect"), gate, answer),
      "design-1",
      name,
    );
  }
});

test("gate kind", () => {
  const cases = [
    [workOrder(1, "tech-writer", "user", "handover.md §Summary"), "handover"],
    [workOrder(1, "planner", "user", "plan.md"), "design"],
    [workOrder(1, "planner", "user", "DEC-4, plan-M3.md §Summary"), "design"],
    [workOrder(1, "product-analyst", "user", "roadmap.md"), "other"],
    [workOrder(1, "planner", "engineer", "plan.md"), null],
  ] as const;

  assert.deepEqual(
    cases.map(([text]) => gateKind(onlyEntry(text))),
    cases.map(([, kind]) => kind),
  );
});

const HANDOVER_GATE = workOrder(1, "tech-writer", "user", "handover.md");

test("accepted handover table", () => {
  const acceptance = decision(1, "user", "approved", 1);
  const cases = [
    ["no handover gate", [workOrder(1, "planner", "user", "plan.md"), acceptance], null],
    ["gate open", [HANDOVER_GATE], null],
    ["gate amended", [HANDOVER_GATE, decision(1, "user", "amend: add usage", 1)], null],
    [
      "newer gate after acceptance",
      [HANDOVER_GATE, acceptance, workOrder(2, "planner", "user", "plan-M2.md")],
      null,
    ],
    ["accepted", [HANDOVER_GATE, acceptance], "DEC-1"],
  ] as const;

  for (const [name, texts, accepting] of cases) {
    assert.equal(acceptedHandover(entriesOf(...texts))?.id ?? null, accepting, name);
  }
});

test("withdrawn gate is not approved", () => {
  const withdrawn = [
    "## DEC-1 · 2026-10-01 10:00 · cto · Gate withdrawn",
    "- Decision: withdrawn · steering WO-2",
    "- Why: brief.md queue-1",
    "- By: cto",
    "- Answers: WO-1",
  ].join("\n");
  const steering = workOrder(2, "flow", "cto");

  assert.equal(
    stageAfter(workOrder(1, "planner", "user", "plan.md"), steering, withdrawn),
    "design-1",
  );
  assert.equal(acceptedHandover(entriesOf(HANDOVER_GATE, steering, withdrawn)), null);
});

test("stage name", () => {
  const stages: readonly Stage[] = [
    { phase: "research", milestone: 0 },
    { phase: "design", milestone: 1 },
    { phase: "build", milestone: 2 },
    { phase: "audit", milestone: 12 },
  ];
  const names = stages.map(stageName);

  assert.deepEqual(names, ["research", "design-1", "build-2", "audit-12"]);
  assert.deepEqual(
    names.filter((name) => !STAGE_PATTERN.test(name)),
    [],
  );
});
