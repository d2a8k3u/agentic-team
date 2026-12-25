import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { type Entry, parseBook } from "../skills/agentic-team-flow/scripts/book_core.ts";
import {
  joined,
  SealBroken,
  sealDue,
  sealedParts,
  sealSplit,
} from "../skills/agentic-team-flow/scripts/sealed_core.ts";

const HEADER = "# Book — seal\nSlug seal · Branch main · Base abc1234 · Started 2026-10-01\n\n";
const STAMP = "2026-10-01 10:00";
const DIGEST = "0123456789abcdef";
const DIGEST_HEX_CHARS = 16;

function workOrder(number: number, author: string, assignee: string, read = "brief.md"): string {
  return [
    `## WO-${number} · ${STAMP} · ${author} → ${assignee} · Step ${number}`,
    `- Read: ${read}`,
    "- Do: step",
    "- Done when: step done",
  ].join("\n");
}

function done(number: number, author: string, closes: number): string {
  return [
    `## DONE-${number} · ${STAMP} · ${author} · Step done`,
    `- Closes: WO-${closes}`,
    "- Result: step",
    "- Evidence: abc1234",
    "- Next: none",
  ].join("\n");
}

function decision(number: number, by: string, verdict: string, answers: string): string {
  return [
    `## DEC-${number} · ${STAMP} · dispatcher · Answer ${number}`,
    `- Decision: ${verdict}`,
    "- Why: read",
    `- By: ${by}`,
    `- Answers: ${answers}`,
  ].join("\n");
}

function queueApplied(number: number, last: number): string {
  return [
    `## DEC-${number} · ${STAMP} · flow · Queue applied`,
    `- Decision: queue ${last}-${last} · steer 0 · running`,
    "- Why: queue",
    "- By: flow",
    "- Answers: none",
  ].join("\n");
}

function question(number: number, blocks: number): string {
  return [
    `## Q-${number} · ${STAMP} · engineer → cto · Detail ${number}`,
    `- Blocks: WO-${blocks}`,
    "- Ask: which",
    "- Options: A / B",
    "- Recommend: A",
  ].join("\n");
}

function gate(number: number, milestone: number): string {
  return workOrder(number, "planner", "user", `plan-M${milestone}.md`);
}

function nextDesign(number: number): string {
  return workOrder(number, "compliance-auditor", "architect");
}

function audit(number: number): string {
  return workOrder(number, "flow", "compliance-auditor");
}

function block(...entries: readonly string[]): string {
  return entries.map((entry) => `${entry}\n\n`).join("");
}

const UNTIL_SECOND_DESIGN = block(
  workOrder(1, "dispatcher", "architect"),
  done(1, "architect", 1),
  workOrder(2, "architect", "engineer"),
  question(1, 2),
  queueApplied(1, 1),
  gate(3, 1),
  decision(2, "user", "approved", "WO-3"),
  audit(4),
  done(2, "compliance-auditor", 4),
  nextDesign(5),
);
const UNTIL_THIRD_DESIGN = block(
  done(3, "engineer", 2),
  queueApplied(3, 2),
  done(4, "architect", 5),
  gate(6, 2),
  decision(4, "user", "approved", "WO-6"),
  audit(7),
  done(5, "compliance-auditor", 7),
  nextDesign(8),
);
const UNTIL_FOURTH_DESIGN = block(
  decision(5, "cto", "A", "Q-1"),
  done(6, "architect", 8),
  gate(9, 3),
  decision(6, "user", "approved", "WO-9"),
  audit(10),
  done(7, "compliance-auditor", 10),
  nextDesign(11),
);
const UNTIL_FIFTH_DESIGN = block(
  done(8, "architect", 11),
  gate(12, 4),
  decision(7, "user", "approved", "WO-12"),
  audit(13),
  done(9, "compliance-auditor", 13),
  nextDesign(14),
);
const FOUR_MILESTONES = [
  HEADER + UNTIL_SECOND_DESIGN,
  UNTIL_THIRD_DESIGN,
  UNTIL_FOURTH_DESIGN,
  UNTIL_FIFTH_DESIGN,
];

interface Sealed {
  readonly live: string;
  readonly parts: readonly string[];
}

function entriesOf(text: string): readonly Entry[] {
  const { entries, problems } = parseBook(text);
  assert.deepEqual(problems, []);
  return entries;
}

function idsIn(text: string): readonly string[] {
  return parseBook(text).entries.map((entry) => entry.id);
}

function sealedAfterEach(growth: readonly string[]): readonly Sealed[] {
  const seals: Sealed[] = [];
  let whole = "";
  let live = "";
  let parts: readonly string[] = [];
  for (const [index, grown] of growth.entries()) {
    whole += grown;
    live += grown;
    assert.equal(joined(live, parts), whole);
    const split = sealSplit(live, entriesOf(whole), index + 1);
    live = split.live;
    parts = [...parts, split.part];
    assert.equal(joined(live, parts), whole);
    seals.push({ live, parts });
  }
  return seals;
}

function digestOf(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, DIGEST_HEX_CHARS);
}

function sealedLines(...lines: readonly string[]): string {
  const [title, slug, ...rest] = HEADER.split("\n");
  return [title, slug, ...lines, ...rest].join("\n") + workOrder(1, "dispatcher", "architect");
}

test("split and join give the same bytes", () => {
  const seals = sealedAfterEach(FOUR_MILESTONES);
  const last = seals.at(-1);
  assert.ok(last !== undefined);
  const [firstPart = ""] = last.parts;
  const files = [last.live, ...last.parts];

  assert.deepEqual(
    seals.map(({ live }) => idsIn(live)),
    [
      ["WO-2", "Q-1", "DEC-1", "WO-5"],
      ["Q-1", "DEC-3", "WO-8"],
      ["DEC-3", "WO-11"],
      ["DEC-3", "WO-14"],
    ],
  );
  assert.deepEqual(
    idsIn(FOUR_MILESTONES.join("")).filter(
      (id) => files.filter((file) => idsIn(file).includes(id)).length !== 1,
    ),
    [],
  );
  assert.ok(firstPart.startsWith("# Book — sealed M1\n\n## WO-1 · "), firstPart);
  assert.ok(firstPart.includes("\n\n> kept WO-2\n> kept Q-1\n> kept DEC-1\n## WO-3 · "), firstPart);
  assert.deepEqual(
    sealedParts(last.live),
    last.parts.map((part, index) => ({
      name: `book-M${index + 1}.md`,
      entries: idsIn(part).length,
      digest: digestOf(part),
    })),
  );
  assert.deepEqual(last.live.split("\n").slice(1, 3), [
    "Slug seal · Branch main · Base abc1234 · Started 2026-10-01",
    `Sealed book-M1.md · 6 entries · ${digestOf(firstPart)}`,
  ]);
});

test("split and join keep foreign line ends", () => {
  const rows: readonly (readonly [string, readonly string[]])[] = [
    ["crlf", FOUR_MILESTONES.map((grown) => grown.replaceAll("\n", "\r\n"))],
    ["no final newline", [(HEADER + UNTIL_SECOND_DESIGN).trimEnd()]],
    [
      "no blank line between entries",
      [(HEADER + UNTIL_SECOND_DESIGN).replaceAll("\n\n## ", "\n## ")],
    ],
  ];

  for (const [name, growth] of rows) {
    const last = sealedAfterEach(growth).at(-1);
    assert.deepEqual(sealedParts(last?.live ?? "").length, growth.length, name);
  }
});

test("seal is due once per finished milestone", () => {
  const firstRuns = entriesOf(HEADER + UNTIL_SECOND_DESIGN).slice(0, -1);
  const secondOpened = entriesOf(HEADER + UNTIL_SECOND_DESIGN);
  const thirdOpened = entriesOf(HEADER + UNTIL_SECOND_DESIGN + UNTIL_THIRD_DESIGN);

  assert.deepEqual(
    [
      sealDue(firstRuns, 0),
      sealDue(secondOpened, 0),
      sealDue(secondOpened, 1),
      sealDue(thirdOpened, 0),
      sealDue(thirdOpened, 1),
      sealDue(thirdOpened, 2),
    ],
    [null, 1, null, 1, 2, null],
  );
});

test("broken seal lines are refused", () => {
  const wantFirst = "line 3: want 'Sealed book-M1.md · {n} entries · {hex16}'";
  const rows: readonly (readonly [string, string, string])[] = [
    ["malformed", `Sealed book-M1.md · many entries · ${DIGEST}`, wantFirst],
    ["other name", `Sealed ../x.md · 1 entries · ${DIGEST}`, wantFirst],
    ["order 2-1", `Sealed book-M2.md · 1 entries · ${DIGEST}`, wantFirst],
    [
      "second repeats the first",
      `Sealed book-M1.md · 1 entries · ${DIGEST}\nSealed book-M1.md · 1 entries · ${DIGEST}`,
      "line 4: want 'Sealed book-M2.md · {n} entries · {hex16}'",
    ],
    [
      "blank line above",
      `\nSealed book-M1.md · 1 entries · ${DIGEST}`,
      "line 4: Sealed line is not directly under the Slug line",
    ],
  ];

  for (const [name, lines, message] of rows) {
    assert.throws(
      () => sealedParts(sealedLines(lines)),
      (error) => error instanceof SealBroken && error.message === message,
      name,
    );
  }
  assert.throws(
    () =>
      sealedParts(sealedLines(`Sealed book-M1.md · 1 entries · ${DIGEST}`).replace("Slug ", "")),
    (error) =>
      error instanceof SealBroken &&
      error.message === "line 3: Sealed line is not directly under the Slug line",
  );
  assert.throws(
    () =>
      joined(sealedLines(`Sealed book-M1.md · 0 entries · ${DIGEST}`), [
        "# Book — sealed M1\n\n> kept WO-9",
      ]),
    (error) =>
      error instanceof SealBroken && error.message === "WO-9 kept by book-M1.md is not in the book",
  );
});
