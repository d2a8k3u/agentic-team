import assert from "node:assert/strict";
import { test } from "node:test";
import { parseBook } from "../skills/agentic-team-flow/scripts/book_core.ts";
import { type StatusView, statusReport } from "../skills/agentic-team-flow/scripts/status_core.ts";

const HEADER = "# Book — export\nSlug s · Branch main · Base abc1234 · Started 2026-10-01\n";
const WRITTEN_AT = "2026-10-02 12:00";
const NO_COUNTS = { queued: 0, deferred: 0, paused: false } as const;

type Counts = Pick<StatusView, "queued" | "deferred" | "paused">;

interface Shown {
  readonly stage?: string;
  readonly paused?: string;
  readonly queued?: string;
  readonly deferred?: string;
  readonly workOrders?: readonly string[];
  readonly questions?: readonly string[];
  readonly results?: readonly string[];
}

function entry(header: string, ...fields: readonly string[]): string {
  return [`## ${header}`, ...fields.map((field) => `- ${field}`)].join("\n");
}

function workOrder(number: number, title = `Step ${number}`): string {
  return entry(
    `WO-${number} · 2026-10-01 10:00 · planner → engineer · ${title}`,
    "Read: brief.md",
    "Do: step",
    "Done when: step done",
  );
}

function done(number: number, result = `result ${number}`): string {
  return entry(
    `DONE-${number} · 2026-10-01 11:00 · engineer · Step ${number} done`,
    `Closes: WO-${number}`,
    `Result: ${result}`,
    "Evidence: abc1234",
    "Next: none",
  );
}

function question(number: number, blocks: string): string {
  return entry(
    `Q-${number} · 2026-10-01 10:30 · engineer → cto · Which key`,
    `Blocks: ${blocks}`,
    "Ask: which key",
    "Options: A / B",
    "Recommend: B",
  );
}

const QUEUE_PAUSED = entry(
  "DEC-1 · 2026-10-01 11:30 · flow · Queue applied",
  "Decision: queue 1-1 · steer 0 · paused",
  "Why: queue.json, steering verbatim in brief.md",
  "By: flow",
  "Answers: none",
);

function numbersTo(last: number): readonly number[] {
  return Array.from({ length: last }, (_, index) => index + 1);
}

function report(entries: readonly string[], counts: Counts): string {
  const text = `${HEADER}\n${entries.join("\n\n")}\n`;
  return statusReport({ writtenAt: WRITTEN_AT, entries: parseBook(text).entries, ...counts });
}

function expected(shown: Shown): string {
  const lines = [
    "# Status",
    `Written ${WRITTEN_AT}`,
    `Stage ${shown.stage ?? "design-1"}`,
    shown.paused ?? "Not paused",
    `Queued ${shown.queued ?? "0"}`,
    `Deferred ${shown.deferred ?? "0"}`,
    "## Open work orders (open, not proof of running)",
    ...(shown.workOrders ?? ["- none"]),
    "## Open questions",
    ...(shown.questions ?? ["- none"]),
    "## Last results",
    ...(shown.results ?? ["- no results yet"]),
  ];
  return `${lines.join("\n")}\n`;
}

test("status report", () => {
  const rows: readonly (readonly [string, readonly string[], Counts, Shown])[] = [
    ["empty book", [], NO_COUNTS, {}],
    [
      "more open work orders than shown",
      numbersTo(25).map((number) => workOrder(number)),
      NO_COUNTS,
      {
        workOrders: [
          ...numbersTo(20).map((number) => `- WO-${number} → engineer · Step ${number}`),
          "- … +5",
        ],
      },
    ],
    [
      "as many open work orders as shown",
      numbersTo(20).map((number) => workOrder(number)),
      NO_COUNTS,
      { workOrders: numbersTo(20).map((number) => `- WO-${number} → engineer · Step ${number}`) },
    ],
    [
      "newest five results first",
      numbersTo(7).flatMap((number) => [workOrder(number), done(number)]),
      NO_COUNTS,
      {
        results: [7, 6, 5, 4, 3].map((number) => `- DONE-${number} · engineer · result ${number}`),
      },
    ],
    [
      "open question",
      [workOrder(1), question(1, "WO-1")],
      { queued: 2, deferred: 3, paused: false },
      {
        queued: "2",
        deferred: "3",
        workOrders: ["- WO-1 → engineer · Step 1"],
        questions: ["- Q-1 → cto · Which key"],
      },
    ],
    [
      "paused",
      [QUEUE_PAUSED],
      { ...NO_COUNTS, paused: true },
      { paused: "Paused since 2026-10-01 11:30" },
    ],
    [
      "unreadable stores",
      [],
      { queued: null, deferred: null, paused: false },
      { queued: "unreadable", deferred: "unreadable" },
    ],
    [
      "line breaks and control characters in book text",
      [workOrder(1), workOrder(2, "Two\u2028lines \u202e"), done(1, "a\rb\u0085c")],
      NO_COUNTS,
      {
        workOrders: ["- WO-2 → engineer · Two lines \\u202e"],
        results: ["- DONE-1 · engineer · a b c"],
      },
    ],
    [
      "book that breaks the rules",
      [
        entry("WO-1 · 2026-10-01 10:00 · planner · No assignee", "Read: plan.md"),
        entry("DEC-1 · 2026-10-01 10:10 · cto · No fields"),
        entry("DONE-1 · 2026-10-01 10:20 · engineer · No result"),
      ],
      NO_COUNTS,
      { workOrders: ["- WO-1 → — · No assignee"], results: ["- DONE-1 · engineer · —"] },
    ],
  ];

  for (const [name, entries, counts, shown] of rows) {
    assert.equal(report(entries, counts), expected(shown), name);
  }
});
