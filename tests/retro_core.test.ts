import assert from "node:assert/strict";
import { test } from "node:test";
import { candidateCount, retroProblems } from "../skills/agentic-team-flow/scripts/retro_core.ts";

const KNOWN_IDS: ReadonlySet<string> = new Set(["WO-3", "DONE-7", "DEC-2", "Q-1"]);
const CANDIDATE_CAP = 20;
const WRONG_FIELDS = "candidate wants Evidence, Observed, Expected, Fix once each, in that order";
const NOT_A_CANDIDATE_LINE = "not a candidate line";
const ESCAPE = "\u001b";
const LONG_TASK_NAME = `task-2-${"a".repeat(40)}`;

function candidate(number: number, fields: Readonly<Record<string, string>> = {}): string {
  const lines = {
    Evidence: "WO-3, DONE-7",
    Observed: "the fix order ran twice",
    Expected: "one run",
    Fix: "packets/task-2.md → name the test command",
    ...fields,
  };
  return [
    `## Candidate ${number}: Second run of the fix order`,
    ...Object.entries(lines).map(([key, value]) => `- ${key}: ${value}`),
  ].join("\n");
}

function candidates(count: number): string {
  return `${Array.from({ length: count }, (_, index) => candidate(index + 1)).join("\n\n")}\n`;
}

function withoutLine(text: string, prefix: string): string {
  return text
    .split("\n")
    .filter((line) => !line.startsWith(prefix))
    .join("\n");
}

test("candidates follow the format", () => {
  const rows: readonly (readonly [name: string, text: string, problems: readonly string[]])[] = [
    ["one candidate", candidates(1), []],
    ["blank lines between the fields", candidates(1).replaceAll("\n", "\n\n"), []],
    ["the cap", candidates(CANDIDATE_CAP), []],
    [
      "one over the cap",
      candidates(CANDIDATE_CAP + 1),
      [`line ${CANDIDATE_CAP * 6 + 1}: over ${CANDIDATE_CAP} candidates`],
    ],
    ["gap in the numbers", `${candidate(1)}\n${candidate(3)}\n`, ["line 6: want candidate 2"]],
    ["numbers from two", candidate(2), ["line 1: want candidate 1"]],
    ["missing Fix", withoutLine(candidates(1), "- Fix:"), [`line 1: ${WRONG_FIELDS}`]],
    [
      "fields out of order",
      `## Candidate 1: Title\n- Observed: a\n- Evidence: WO-3\n- Expected: b\n- Fix: f → c\n`,
      [`line 1: ${WRONG_FIELDS}`],
    ],
    [
      "Fix without a change",
      candidate(1, { Fix: "packets/task-2.md" }),
      ["line 5: want '- Fix: {file} → {change}'"],
    ],
    [
      "unknown id",
      candidate(1, { Evidence: "WO-3, WO-99" }),
      ["line 2: Evidence names an id the book does not hold"],
    ],
    [
      "evidence without an id",
      candidate(1, { Evidence: "the third run" }),
      ["line 2: Evidence names no book id"],
    ],
    ["no candidates", "No candidates: every work order closed on its first run\n", []],
    [
      "no candidates beside a candidate",
      `No candidates: none\n${candidate(1)}\n`,
      [`line 1: ${NOT_A_CANDIDATE_LINE}`],
    ],
    ["no candidates without a reason", "No candidates:\n", [`line 1: ${NOT_A_CANDIDATE_LINE}`]],
    ["empty", "", ["line 1: no candidate and no 'No candidates: {reason}' line"]],
    ["only blank lines", "\n\n", ["line 1: no candidate and no 'No candidates: {reason}' line"]],
    ["prose line", `${candidate(1)}\nThat is all I found.\n`, [`line 6: ${NOT_A_CANDIDATE_LINE}`]],
  ];

  for (const [name, text, problems] of rows) {
    assert.deepEqual(retroProblems(text, KNOWN_IDS), problems, name);
  }
});

test("candidates are counted", () => {
  assert.deepEqual(
    [candidateCount(candidates(3)), candidateCount("No candidates: none\n")],
    [3, 0],
  );
});

test("secrets and control characters are refused by line", () => {
  const letters = (count: number): string => "a".repeat(count);
  const refused: readonly (readonly [name: string, secret: string, what: string])[] = [
    ["e-mail address", "someone@example.com", "e-mail address"],
    ["PEM header", `-----BEGIN ${"PRIVATE"} KEY-----`, "private key header"],
    ["escape sequence", `${ESCAPE}[2J`, "control character"],
    ["carriage return", "one\rtwo", "control character"],
    ["model key", `sk-${letters(20)}`, "access token"],
    ["model key behind an assignment", `KEY=sk-${letters(20)}`, "access token"],
    ["host token", `ghp_${letters(36)}`, "access token"],
    ["host server token", `ghs_${letters(36)}`, "access token"],
    ["fine-grained host token", `github_pat_${letters(20)}`, "access token"],
    ["second host token", `glpat-${letters(20)}`, "access token"],
    ["chat token", `xoxb-${letters(10)}`, "access token"],
    ["cloud key id", `AKIA${"A".repeat(16)}`, "access token"],
  ];
  const passing = [
    "packets/task-2.md",
    `risk-${letters(30)}`,
    LONG_TASK_NAME,
    `sk-${letters(19)}`,
    `ghp_${letters(35)}`,
    `xoxb-${letters(9)}`,
    `AKIA${"A".repeat(15)}`,
    "@scope/package and package@1.2.3",
  ];

  for (const [name, secret, what] of refused) {
    const problems = retroProblems(
      candidate(1, { Observed: `saw ${secret} in the log` }),
      KNOWN_IDS,
    );

    assert.deepEqual(problems, [`line 3: ${what} refused`], name);
  }
  for (const text of passing) {
    const problems = retroProblems(candidate(1, { Observed: `saw ${text} in the log` }), KNOWN_IDS);

    assert.deepEqual(problems, [], text);
  }
});
