import assert from "node:assert/strict";
import { test } from "node:test";
import { type Entry, parseBook } from "../skills/agentic-team-flow/scripts/book_core.ts";
import { metricLines } from "../skills/agentic-team-flow/scripts/metrics_core.ts";
import type { RestartRead } from "../skills/agentic-team-flow/scripts/restart_core.ts";

const NO_RECORDS: RestartRead = { kind: "unreadable", reason: "no restart records" };

function workOrder(number: number, author: string, assignee: string, read = "brief.md"): string {
  return [
    `## WO-${number} · 2026-10-01 10:00 · ${author} → ${assignee} · Step ${number}`,
    `- Read: ${read}`,
    "- Do: step",
    "- Done when: step done",
  ].join("\n");
}

function approval(number: number, gate: number): string {
  return [
    `## DEC-${number} · 2026-10-01 10:00 · dispatcher · Gate answer ${number}`,
    "- Decision: approved",
    "- Why: gate read",
    "- By: user",
    `- Answers: WO-${gate}`,
  ].join("\n");
}

function done(number: number, author: string, result: string): string {
  return [
    `## DONE-${number} · 2026-10-01 11:00 · ${author} · Step done`,
    "- Closes: WO-1",
    `- Result: ${result}`,
    "- Evidence: abc1234 · 1/1",
    "- Next: none",
  ].join("\n");
}

function audits(...results: readonly string[]): readonly string[] {
  return results.map((result, index) => done(index + 1, "compliance-auditor", result));
}

function qa(...results: readonly string[]): readonly string[] {
  return results.map((result, index) => done(index + 1, "qa-verifier", result));
}

function entriesOf(texts: readonly string[]): readonly Entry[] {
  const { entries, problems } = parseBook(`${texts.join("\n\n")}\n`);
  assert.deepEqual(problems, []);
  return entries;
}

const FIRST_BUILD = [
  workOrder(1, "dispatcher", "architect"),
  workOrder(2, "planner", "user", "plan-M1.md"),
  approval(1, 2),
];
const FIRST_AUDIT = [...FIRST_BUILD, workOrder(3, "flow", "compliance-auditor")];
const SECOND_BUILD = [
  workOrder(4, "compliance-auditor", "architect"),
  workOrder(5, "planner", "user", "plan-M2.md"),
  approval(2, 5),
];
const SECOND_AUDIT = [...SECOND_BUILD, workOrder(6, "flow", "compliance-auditor")];

function linesOf(texts: readonly string[], restarts = NO_RECORDS): readonly string[] {
  return metricLines(entriesOf(texts), restarts);
}

test("gaps are counted once", () => {
  const cleaned = "critical none · moderate none · minor 0";
  const rows = [
    ["none found", [...FIRST_AUDIT, ...audits(cleaned)], 0],
    [
      "closed moderate",
      [...FIRST_AUDIT, ...audits("critical none · moderate G1 · minor 0", cleaned)],
      1,
    ],
    [
      "same id audited again",
      [
        ...FIRST_AUDIT,
        ...audits("critical G1 · moderate G2 · minor 0", "critical none · moderate G1 · minor 0"),
      ],
      2,
    ],
    [
      "same id in two milestones",
      [
        ...FIRST_AUDIT,
        ...audits("critical G1 · moderate none · minor 0"),
        ...SECOND_AUDIT,
        ...audits("critical G1 · moderate none · minor 0"),
      ],
      2,
    ],
    ["minor only", [...FIRST_AUDIT, ...audits("critical none · moderate none · minor 4")], 0],
  ] as const;

  for (const [name, texts, count] of rows) {
    assert.equal(linesOf(texts)[1], `critical + moderate gaps: ${count}`, name);
  }
});

test("second fails are counted per task", () => {
  const rows = [
    ["one fail", [...FIRST_BUILD, ...qa("Task 1 FAIL", "Task 1 PASS")], 0],
    ["two fails", [...FIRST_BUILD, ...qa("Task 1 FAIL", "Task 1 FAIL · AC-2 red")], 1],
    ["three fails", [...FIRST_BUILD, ...qa("Task 1 FAIL", "Task 1 FAIL", "Task 1 FAIL")], 1],
    [
      "batches",
      [...FIRST_BUILD, ...qa("Task 1 FAIL, Task 2 FAIL, Task 3 PASS", "Task 1 FAIL, Task 2 FAIL")],
      2,
    ],
    [
      "same task number in two milestones",
      [...FIRST_AUDIT, ...qa("Task 1 FAIL"), ...SECOND_BUILD, ...qa("Task 1 FAIL")],
      0,
    ],
    ["gap fix", [...FIRST_AUDIT, ...qa("Gap G1 FAIL", "Gap G1 FAIL, Gap G2 FAIL")], 1],
    ["gap and task of one number", [...FIRST_AUDIT, ...qa("Gap G1 FAIL", "Task 1 FAIL")], 0],
    [
      "review verdicts",
      [
        ...FIRST_BUILD,
        ...qa("Task 1 FAIL"),
        done(2, "code-reviewer", "Task 1 FAIL"),
        done(3, "security-reviewer", "Task 1 FAIL"),
      ],
      0,
    ],
  ] as const;

  for (const [name, texts, count] of rows) {
    assert.equal(linesOf(texts)[2], `second QA FAILs: ${count}`, name);
  }
});

test("unknown is never zero", () => {
  const read: RestartRead = {
    kind: "read",
    log: {
      firstEntry: 0,
      pending: null,
      restarts: [
        { cause: "stall", at: 1, entries: 2 },
        { cause: "stall", at: 2, entries: 3 },
      ],
    },
  };
  const startedLate: RestartRead = {
    kind: "read",
    log: { firstEntry: 3, pending: null, restarts: [] },
  };
  const corrupt: RestartRead = {
    kind: "unreadable",
    reason: "restart records unreadable (corrupt)",
  };
  const unparsed = [
    ...FIRST_BUILD,
    done(1, "compliance-auditor", "two gaps left"),
    done(2, "qa-verifier", "looks fine"),
  ];
  const unknown = (relaunches: string, gaps = "no audit yet", fails = "no QA verdict yet") => [
    `relaunches by hand: unknown (${relaunches})`,
    `critical + moderate gaps: unknown (${gaps})`,
    `second QA FAILs: unknown (${fails})`,
  ];

  assert.deepEqual(linesOf([], read), unknown("no design gate approved yet"));
  assert.deepEqual(linesOf(FIRST_BUILD), unknown("no restart records"));
  assert.deepEqual(linesOf(FIRST_BUILD, corrupt), unknown("restart records unreadable (corrupt)"));
  assert.deepEqual(
    linesOf(FIRST_BUILD, startedLate),
    unknown("restart records start after the design gate"),
  );
  assert.deepEqual(
    linesOf(unparsed),
    unknown("no restart records", "DONE-1 unparsable", "DONE-2 unparsable"),
  );
  assert.equal(linesOf(FIRST_BUILD, read)[0], "relaunches by hand: 1");
});
