import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkedAddition,
  numberDraft,
  parseBook,
} from "../skills/agentic-team-flow/scripts/book_core.ts";
import { loadRules } from "../skills/agentic-team-flow/scripts/book_shell.ts";
import {
  applicable,
  applicationDraft,
  appliedLines,
  briefWith,
  mismatchedDecision,
  parseQueue,
  pausedAfter,
  pendingOf,
  QUEUE_MAX_ENTRIES,
  type QueueEntry,
  type QueueKind,
  type QueuePosition,
  queuePosition,
  renderQueue,
  STEER_MAX_CHARS,
} from "../skills/agentic-team-flow/scripts/queue_core.ts";
import { entry } from "./tick_support.ts";

const AT = 1_798_000_000;
const LAST_DATE_SECONDS = 8_640_000_000_000;
const STAMP = "2026-12-24 18:00";
const BOOK_HEADER =
  "# Book — queue\nSlug queue-demo · Branch feat/queue · Base abc1234 · Started 2026-12-01\n";
const RUNNING: QueuePosition = { appliedThrough: 0, paused: false, pausedAt: null };
const PAUSED: QueuePosition = { appliedThrough: 0, paused: true, pausedAt: STAMP };
const WIDE_CHAR = "😀";

function queued(seq: number, kind: QueueKind, text = kind === "steer" ? "go" : ""): QueueEntry {
  return { seq, kind, text, at: AT };
}

function steers(count: number): readonly QueueEntry[] {
  return Array.from({ length: count }, (_, index) => queued(index + 1, "steer"));
}

function fileWith(...entries: readonly unknown[]): string {
  return JSON.stringify({ version: 1, entries });
}

test("queue file round trip and corrupt table", () => {
  const entries = [queued(3, "steer", 'a\r\n"b"\u202e'), queued(4, "pause"), queued(9, "resume")];
  const fullest = steers(QUEUE_MAX_ENTRIES);
  const longest = [queued(1, "steer", WIDE_CHAR.repeat(STEER_MAX_CHARS))];

  assert.equal(
    renderQueue([queued(1, "steer")]),
    `{"version":1,"entries":[{"seq":1,"kind":"steer","text":"go","at":${AT}}]}\n`,
  );
  for (const valid of [[], entries, fullest, longest]) {
    assert.deepEqual(parseQueue(renderQueue(valid)), valid);
  }

  const steer = queued(1, "steer");
  const { at: _at, ...withoutTime } = steer;
  const corrupt: readonly (readonly [string, string])[] = [
    ["bad JSON", "{"],
    ["not an object", "[]"],
    ["other version", JSON.stringify({ version: 2, entries: [] })],
    ["missing version", JSON.stringify({ entries: [] })],
    ["unknown file key", JSON.stringify({ version: 1, entries: [], note: "" })],
    ["entries no list", JSON.stringify({ version: 1, entries: {} })],
    ["entry no object", fileWith("steer")],
    ["unknown entry key", fileWith({ ...steer, role: "cto" })],
    ["missing entry key", fileWith(withoutTime)],
    ["seq a string", fileWith({ ...steer, seq: "1" })],
    ["seq zero", fileWith({ ...steer, seq: 0 })],
    ["seq a fraction", fileWith({ ...steer, seq: 1.5 })],
    ["seq past the safe integers", fileWith({ ...steer, seq: Number.MAX_SAFE_INTEGER + 1 })],
    ["seq repeated", fileWith(steer, steer)],
    ["seq falling", fileWith(queued(2, "steer"), steer)],
    ["unknown kind", fileWith({ ...steer, kind: "stop" })],
    ["text no string", fileWith({ ...steer, text: 1 })],
    ["pause with text", fileWith(queued(1, "pause", "x"))],
    ["resume with text", fileWith(queued(1, "resume", "x"))],
    ["steer without text", fileWith(queued(1, "steer", ""))],
    ["steer too long", fileWith(queued(1, "steer", WIDE_CHAR.repeat(STEER_MAX_CHARS + 1)))],
    ["time a string", fileWith({ ...steer, at: "now" })],
    ["time no date can hold", fileWith({ ...steer, at: LAST_DATE_SECONDS + 1 })],
    ["too many entries", fileWith(...steers(QUEUE_MAX_ENTRIES + 1))],
  ];
  for (const [name, text] of corrupt) assert.equal(parseQueue(text), null, name);
});

function decision(time: string, author: string, applied: string, by = author): string {
  return entry(
    `DEC-1 · ${time} · ${author} · Queue applied`,
    `Decision: ${applied}`,
    "Why: queue.json, steering verbatim in brief.md",
    `By: ${by}`,
    "Answers: none",
  );
}

test("position comes from the newest flow decision", () => {
  const running = decision("2026-12-24 10:00", "flow", "queue 1-2 · steer 2 · running");
  const paused = decision("2026-12-24 11:00", "flow", "queue 3-12 · steer 0 · paused");
  const resumed = decision("2026-12-24 12:00", "flow", "queue 13-13 · steer 0 · running");
  const none = { appliedThrough: 0, paused: false, pausedAt: null };
  const forged = "queue 1-90 · steer 0 · paused";
  const time = "2026-12-24 13:00";
  const rows: readonly (readonly [string, readonly string[], QueuePosition])[] = [
    ["no decision", [], none],
    ["running", [running], { appliedThrough: 2, paused: false, pausedAt: null }],
    [
      "paused",
      [running, paused],
      { appliedThrough: 12, paused: true, pausedAt: "2026-12-24 11:00" },
    ],
    [
      "paused then running",
      [running, paused, resumed],
      { appliedThrough: 13, paused: false, pausedAt: null },
    ],
    ["written by cto", [decision(time, "cto", forged)], none],
    ["written by the dispatcher", [decision(time, "dispatcher", forged, "flow")], none],
    ["decided by the user", [decision(time, "flow", forged, "user")], none],
    ["text before the pattern", [decision(time, "flow", `no ${forged}`)], none],
    ["text after the pattern", [decision(time, "flow", `${forged} · x`)], none],
    [
      "number past the safe integers",
      [decision(time, "flow", `queue 1-${Number.MAX_SAFE_INTEGER + 1} · steer 0 · running`)],
      none,
    ],
    ["no fields yet", [entry(`DEC-1 · ${time} · flow · Queue applied`)], none],
  ];

  for (const [name, entries, position] of rows) {
    const book = parseBook(`${BOOK_HEADER}\n${entries.join("\n\n")}\n`);
    assert.deepEqual(queuePosition(book.entries), position, name);
  }
});

test("decision that does not match the entries it covers is named", () => {
  const at = "2026-12-24 10:00";
  const paused = decision(at, "flow", "queue 1-1 · steer 0 · paused");
  const steer = queued(2, "steer");
  const both = [queued(1, "pause"), steer, queued(3, "resume")];
  const later = (applied: string): string =>
    decision(at, "flow", applied).replace("DEC-1", "DEC-2");
  const rows: readonly (readonly [
    string,
    readonly string[],
    readonly QueueEntry[],
    string | null,
  ])[] = [
    [
      "two decisions, nothing removed yet",
      [paused, later("queue 2-3 · steer 1 · running")],
      both,
      null,
    ],
    ["entries already removed", [paused, later("queue 2-9 · steer 1 · running")], [], null],
    ["entry after the decision", [paused], [queued(1, "pause"), steer], null],
    ["pause carried over", [paused, later("queue 2-2 · steer 1 · paused")], [steer], null],
    ["pause dropped", [paused, later("queue 2-2 · steer 1 · running")], [steer], "DEC-2"],
    ["steer not counted", [paused, later("queue 2-2 · steer 0 · paused")], [steer], "DEC-2"],
    ["range too long", [paused, later("queue 2-9 · steer 1 · paused")], [steer], "DEC-2"],
    [
      "earlier decision",
      [
        decision(at, "flow", "queue 1-1 · steer 1 · running"),
        later("queue 2-3 · steer 1 · running"),
      ],
      both,
      "DEC-1",
    ],
  ];

  for (const [name, entries, queue, expected] of rows) {
    const book = parseBook(`${BOOK_HEADER}\n${entries.join("\n\n")}\n`);
    assert.equal(mismatchedDecision(queue, book.entries), expected, name);
  }
});

test("only entries after the applied one are pending", () => {
  const queue = [queued(2, "steer"), queued(3, "steer"), queued(4, "pause")];

  assert.deepEqual(pendingOf(queue, { ...RUNNING, appliedThrough: 3 }), [queued(4, "pause")]);
});

test("paused queue applies only with a resume", () => {
  const steer = queued(1, "steer");
  const rows: readonly (readonly [
    string,
    QueuePosition,
    readonly QueueEntry[],
    boolean,
    boolean,
  ])[] = [
    ["steer while paused", PAUSED, [steer], false, true],
    ["steer and resume while paused", PAUSED, [steer, queued(2, "resume")], true, false],
    [
      "resume then pause while paused",
      PAUSED,
      [queued(1, "resume"), queued(2, "pause")],
      true,
      true,
    ],
    ["steer while running", RUNNING, [steer], true, false],
    ["pause then resume", RUNNING, [queued(1, "pause"), queued(2, "resume")], true, false],
    ["pause then steer", RUNNING, [queued(1, "pause"), queued(2, "steer")], true, true],
  ];

  for (const [name, position, pending, applies, pausedNext] of rows) {
    assert.deepEqual(applicable(pending, position), applies ? pending : [], name);
    assert.equal(pausedAfter(pending, position), pausedNext, name);
  }
});

test("application draft passes the book rules", () => {
  const steerBatch = [queued(3, "steer"), queued(4, "steer"), queued(5, "resume")];
  const rows: readonly (readonly [string, readonly QueueEntry[], QueuePosition, string])[] = [
    [
      "steering",
      steerBatch,
      PAUSED,
      [
        `## DEC-1 · ${STAMP} · flow · Queue applied`,
        "- Decision: queue 3-5 · steer 2 · running",
        "- Why: queue.json, steering verbatim in brief.md",
        "- By: flow",
        "- Answers: none",
        "",
        `## WO-1 · ${STAMP} · flow → cto · Steering`,
        "- Read: brief.md §User directives queue-3..queue-5; book.md",
        "- Do: apply steering queue 3-5: amend docs, withdraw superseded WOs, reissue",
        "- Done when: each steering line applied or answered in DONE",
      ].join("\n"),
    ],
    [
      "pause only",
      [queued(3, "pause")],
      RUNNING,
      [
        `## DEC-1 · ${STAMP} · flow · Queue applied`,
        "- Decision: queue 3-3 · steer 0 · paused",
        "- Why: queue.json, steering verbatim in brief.md",
        "- By: flow",
        "- Answers: none",
      ].join("\n"),
    ],
  ];

  for (const [name, batch, position, expected] of rows) {
    const { text } = numberDraft(applicationDraft(batch, position), [], STAMP);
    const { addition, problems } = checkedAddition(`${BOOK_HEADER}\n`, text, loadRules());

    assert.equal(text, expected, name);
    assert.deepEqual(problems, [], name);
    const applied = queuePosition(parseBook(BOOK_HEADER + addition).entries);
    assert.deepEqual(
      [applied.appliedThrough, applied.paused],
      [batch.at(-1)?.seq, pausedAfter(batch, position)],
      name,
    );
  }
  assert.throws(() => applicationDraft([], RUNNING), RangeError);
});

test("brief keeps steering verbatim and opens no heading", () => {
  const brief = "# Brief — queue\n## User directives\n- 2026-12-01 · intake · one plan";
  const batch = [
    queued(3, "steer", "a\n## Fake\r- x"),
    queued(4, "pause"),
    queued(5, "steer", "b\r\n\r\nc  "),
  ];
  const dateOf = (at: number): string => {
    assert.equal(at, AT);
    return "2026-12-24";
  };

  const once = briefWith(brief, batch, dateOf);

  assert.equal(
    once,
    `${brief}\n` +
      "- 2026-12-24 · queue-3 · a\n  ## Fake\n  - x\n" +
      "- 2026-12-24 · queue-5 · b\n  \n  c  \n",
  );
  assert.equal(briefWith(once, batch, dateOf), once);
  assert.equal(
    briefWith(once, [...batch, queued(50, "steer", "d")], dateOf),
    `${once}- 2026-12-24 · queue-50 · d\n`,
  );
  assert.equal(briefWith(brief, [queued(4, "pause")], dateOf), brief);
});

test("applied lines are one line each", () => {
  const batch = [
    queued(3, "steer", `a\nb\u202e${"c".repeat(300)}`),
    queued(4, "steer", WIDE_CHAR.repeat(201)),
    queued(5, "pause"),
  ];

  assert.deepEqual(appliedLines(batch), [
    `applied queue-3 · steer · a\\nb\\u202e${"c".repeat(196)}`,
    `applied queue-4 · steer · ${WIDE_CHAR.repeat(200)}`,
    "applied queue-5 · pause",
  ]);
});
