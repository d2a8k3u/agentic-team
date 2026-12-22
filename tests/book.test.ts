import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  bookStatus,
  buildMatrix,
  checkBook,
  handoffProblems,
  loadRoles,
  type Matrix,
  markOf,
  nextAction,
  nextIds,
  numberDraft,
  parseBook,
  parseHandoffs,
  RENAMED_ROLES,
  runProblems,
  worktreeName,
} from "../skills/agentic-team-flow/scripts/book_core.ts";

const REFERENCES = join(import.meta.dirname, "..", "skills", "agentic-team-flow", "references");
const HANDOFFS_PATH = join(REFERENCES, "handoffs.md");
const HANDOFFS_TEXT = readFileSync(HANDOFFS_PATH, "utf8");
const FIXED_STAMP = "2026-10-01 13:00";
const GREP_TIMEOUT_MS = 60_000;
const ROLES: ReadonlySet<string> = new Set([
  "research-lead",
  "researcher",
  "research-synthesizer",
  "product-analyst",
  "architect",
  "planner",
  "cto",
  "designer",
  "engineer",
  "qa-verifier",
  "code-reviewer",
  "security-reviewer",
  "performance-reviewer",
  "compliance-auditor",
  "tech-writer",
  "git-manager",
]);
const MATRIX = buildMatrix(parseHandoffs(HANDOFFS_TEXT).rows, ROLES);

const BOOK_HEADER = "# Book — export\nSlug s · Branch main · Base abc1234 · Started 2026-10-01\n";

function book(...entries: readonly string[]): string {
  return `${BOOK_HEADER}\n${entries.join("\n\n")}\n`;
}

function textAfter(text: string, separator: string): string {
  const start = text.indexOf(separator);
  assert.notEqual(start, -1, `missing ${separator}`);
  return text.slice(start + separator.length);
}

function textBefore(text: string, separator: string): string {
  const end = text.indexOf(separator);
  assert.notEqual(end, -1, `missing ${separator}`);
  return text.slice(0, end);
}

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

const WO_1 =
  "## WO-1 · 2026-10-01 10:00 · dispatcher → researcher · Research export\n" +
  "- Read: brief.md\n" +
  "- Do: research.md\n" +
  "- Done when: research.md has Facts";

const DONE_1 =
  "## DONE-1 · 2026-10-01 11:00 · researcher · Research done\n" +
  "- Closes: WO-1\n" +
  "- Result: research.md, rec B\n" +
  "- Evidence: research.md §Facts 12 items\n" +
  "- Next: none";

const WO_2 =
  "## WO-2 · 2026-10-01 11:00 · researcher → architect · Design export\n" +
  "- Read: research.md §Facts\n" +
  "- Do: technical-design.md\n" +
  "- Done when: TD covers FR-1..3";

const DONE_2 =
  "## DONE-2 · 2026-10-01 11:50 · architect · TD written\n" +
  "- Closes: WO-2\n" +
  "- Result: technical-design.md\n" +
  "- Evidence: TD §1-6\n" +
  "- Next: WO-3";

const WO_3_GATE =
  "## WO-3 · 2026-10-01 11:51 · architect → user · Approve TD\n" +
  "- Read: technical-design.md §Summary\n" +
  "- Do: approve or amend\n" +
  "- Done when: DEC answers WO-3";

const DEC_1_APPROVAL =
  "## DEC-1 · 2026-10-01 12:30 · dispatcher · TD approved\n" +
  "- Decision: TD approved as written\n" +
  "- Why: covers FR-1..3, risks accepted\n" +
  "- By: user\n" +
  "- Answers: WO-3";

const WO_4 =
  "## WO-4 · 2026-10-01 12:31 · dispatcher → architect · Plan export\n" +
  "- Read: technical-design.md; DEC-1\n" +
  "- Do: plan.md, owner + reviewers per task\n" +
  "- Done when: every FR maps to a task";

const PLANNING = [WO_1, DONE_1, WO_2, DONE_2, WO_3_GATE, DEC_1_APPROVAL, WO_4] as const;

const WO_5_PARALLEL = WO_4.replaceAll("WO-4", "WO-5").replaceAll("Plan export", "Export docs");

const Q_1 =
  "## Q-1 · 2026-10-01 12:40 · architect → user · Export rate limit key\n" +
  "- Blocks: WO-4\n" +
  "- Ask: limit per user or per account?\n" +
  "- Options: A per user / B per account\n" +
  "- Recommend: B, exports are account-level";

const DEC_2_ANSWER =
  "## DEC-2 · 2026-10-01 12:45 · dispatcher · Rate limit per account\n" +
  "- Decision: 10 exports/hour per account\n" +
  "- Why: exports are account-level\n" +
  "- By: user\n" +
  "- Answers: Q-1";

describe("CheckBookTest", () => {
  test("reports malformed entry header with its line", () => {
    const text = book(WO_1, "## WO-2 researcher Research more");

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), ["line 9: malformed header"]);
  });

  test("reports body line that is not a field", () => {
    const text = book(`${WO_1}\nI also looked at the old exporter.`);

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 8: WO-1 (dispatcher) body line is not '- Key: value'",
    ]);
  });

  test("reports author and assignee outside roster", () => {
    const text = book(WO_1.replaceAll("dispatcher → researcher", "oracle → wizard"));

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 4: WO-1 (oracle) unknown author 'oracle'",
      "line 4: WO-1 (oracle) unknown assignee 'wizard'",
    ]);
  });

  test("requires assignee on work orders and forbids it on results", () => {
    const text = book(
      WO_1.replaceAll(" → researcher", ""),
      DONE_1.replaceAll("researcher ·", "researcher → architect ·"),
    );

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 4: WO-1 (dispatcher) WO needs an assignee",
      "line 9: DONE-1 (researcher) DONE takes no assignee",
    ]);
  });

  test("rejects body longer than its kind allows", () => {
    const text = book(`${WO_1}\n- Model: fable\n- Effort: high\n- After: none\n- Model: opus`);

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 4: WO-1 (dispatcher) body has 7 lines, cap 6",
    ]);
  });

  test("accepts work order with every optional field", () => {
    const text = book(`${WO_1}\n- Model: opus\n- Effort: high\n- After: none`, DONE_1);

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), []);
  });

  test("rejects effort the agent runtime does not know", () => {
    const text = book(`${WO_1}\n- Effort: extreme`, DONE_1);

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 8: WO-1 (dispatcher) Effort: extreme is not one of low, medium, high, xhigh, max",
    ]);
  });

  test("after must name existing work orders", () => {
    const text = book(`${WO_1}\n- After: WO-9, DONE-1`, DONE_1);

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 8: WO-1 (dispatcher) After: WO-9 not found",
      "line 8: WO-1 (dispatcher) After: DONE-1 is not WO",
    ]);
  });

  test("after must name an earlier work order", () => {
    for (const waited of ["WO-1", "WO-2"]) {
      const text = book(`${WO_1}\n- After: ${waited}`, DONE_1, WO_2);

      assert.deepEqual(
        checkBook(text, ROLES, MATRIX, null),
        [`line 8: WO-1 (dispatcher) After: ${waited} is not an earlier WO`],
        waited,
      );
    }
  });

  test("rejects field its kind does not define", () => {
    const text = book(`${WO_1}\n- Note: I also looked at the old exporter`);

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 8: WO-1 (dispatcher) unknown field 'Note' for WO",
    ]);
  });

  test("rejects line longer than line cap", () => {
    const text = book(WO_1.replaceAll("- Do: research.md", `- Do: ${"x".repeat(195)}`));

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 6: WO-1 (dispatcher) line has 201 chars, cap 200",
    ]);
  });

  test("reports missing required field", () => {
    const text = book(WO_1, DONE_1.replaceAll("- Evidence: research.md §Facts 12 items\n", ""));

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 9: DONE-1 (researcher) missing field 'Evidence'",
    ]);
  });

  test("requires sequential ids per kind", () => {
    const text = book(WO_1, WO_2.replaceAll("WO-2", "WO-3"));

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 9: WO-3 (researcher) expected WO-2",
    ]);
  });

  test("reports reference to missing entry", () => {
    const text = book(WO_1, DONE_1.replaceAll("Closes: WO-1", "Closes: WO-9"));

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 10: DONE-1 (researcher) Closes: WO-9 not found",
    ]);
  });

  test("reports reference to wrong kind", () => {
    const text = book(WO_1, DONE_1.replaceAll("Closes: WO-1", "Closes: DONE-1"));

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 10: DONE-1 (researcher) Closes: DONE-1 is not WO",
    ]);
  });

  test("rejects none where a reference is required", () => {
    const text = book(WO_1, DONE_1.replaceAll("Closes: WO-1", "Closes: none"));

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 10: DONE-1 (researcher) Closes: none not allowed",
    ]);
  });

  test("reports work order resolved twice", () => {
    const secondClose = DONE_1.replaceAll("DONE-1", "DONE-2");
    const text = book(WO_1, DONE_1, secondClose);

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 15: DONE-2 (researcher) WO-1 already resolved by DONE-1",
    ]);
  });

  test("dispatcher decision may supersede a role work order", () => {
    const supersede =
      "## DEC-1 · 2026-10-01 11:30 · dispatcher · WO-2 re-queued\n" +
      "- Decision: WO-2 superseded, re-queued after amendments\n" +
      "- Why: Qs changed its inputs\n" +
      "- By: dispatcher\n" +
      "- Answers: WO-2";

    assert.deepEqual(checkBook(book(WO_1, DONE_1, WO_2, supersede), ROLES, MATRIX, null), []);
  });

  test("only dispatcher decisions close work orders", () => {
    const roleDecision =
      "## DEC-1 · 2026-10-01 11:30 · architect · Use WAL\n" +
      "- Decision: WAL mode\n" +
      "- Why: concurrent readers\n" +
      "- By: architect\n" +
      "- Answers: WO-2";
    const text = book(WO_1, DONE_1, WO_2, roleDecision);

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 24: DEC-1 (architect) Answers: WO-2 — only dispatcher decisions close work orders",
    ]);
  });

  test("accepts body at its kind cap", () => {
    const text = book(`${WO_1}\n- Model: fable`, DONE_1);

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), []);
  });

  test("done may list findings outside its task", () => {
    const text = book(WO_1, `${DONE_1}\n- Out of scope: export.py:40 retries unbounded`);

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), []);
  });

  test("accepts role names from before the agent rename", () => {
    const oldNames = Object.keys(RENAMED_ROLES).sort();
    const handedTo = [...oldNames.slice(1), ...oldNames.slice(0, 1)];
    const text = book(
      ...oldNames.map((author, index) => {
        const number = index + 1;
        return (
          `## WO-${number} · 2026-10-01 10:${twoDigits(number)} · ${author} → ${handedTo[index]}` +
          ` · Task ${number}\n` +
          "- Read: plan.md\n" +
          "- Do: task\n" +
          "- Done when: task done"
        );
      }),
    );

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), []);
  });
});

function underFlowRules(entry: string): string {
  return entry.replaceAll("2026-10-01", "2026-11-19");
}

const FLOW_WO_1 = underFlowRules(WO_1);
const FLOW_DONE_1 = underFlowRules(DONE_1.replaceAll("Next: none", "Next: WO-2"));
const FLOW_WO_2 = underFlowRules(WO_2);
const FLOW = [
  FLOW_WO_1,
  FLOW_DONE_1,
  FLOW_WO_2,
  underFlowRules(DONE_2),
  underFlowRules(WO_3_GATE),
  underFlowRules(DEC_1_APPROVAL),
] as const;

describe("FlowRulesTest", () => {
  test("accepts handoffs through done and gate closed by user", () => {
    assert.deepEqual(checkBook(book(...FLOW), ROLES, MATRIX, null), []);
  });

  test("done closes only work order assigned to its author", () => {
    const dispatcherDone = underFlowRules(DONE_1.replaceAll("researcher ·", "dispatcher ·"));

    assert.deepEqual(checkBook(book(FLOW_WO_1, dispatcherDone), ROLES, MATRIX, null), [
      "line 10: DONE-1 (dispatcher) Closes: WO-1 is assigned to researcher;" +
        " close only your own work order",
    ]);
  });

  test("judges entries from the cutover and leaves history alone", () => {
    const dispatcherDone = DONE_1.replaceAll("researcher ·", "dispatcher ·");
    const cases = [
      ["2026-11-18 23:59", 0],
      ["2026-11-19 00:00", 1],
    ] as const;
    for (const [time, problemCount] of cases) {
      const text = book(WO_1, dispatcherDone.replaceAll("2026-10-01 11:00", time));

      assert.equal(checkBook(text, ROLES, MATRIX, null).length, problemCount, time);
    }
  });

  test("decision is recorded only by whoever made it", () => {
    const cases = [
      ["architect", "architect", []],
      ["architect", "user", ["By: user; only the dispatcher records user decisions"]],
      ["architect", "researcher", ["By: researcher; a role decides only as itself"]],
      [
        "dispatcher",
        "architect",
        ["By: architect; dispatcher decisions are By: dispatcher or By: user"],
      ],
    ] as const;
    for (const [author, by, messages] of cases) {
      const decision =
        `## DEC-1 · 2026-11-19 10:00 · ${author} · Export format\n` +
        "- Decision: CSV\n" +
        "- Why: spreadsheet users\n" +
        `- By: ${by}\n` +
        "- Answers: none";

      assert.deepEqual(
        checkBook(book(FLOW_WO_1, decision), ROLES, MATRIX, null),
        messages.map((message) => `line 12: DEC-1 (${author}) ${message}`),
        `${author} by ${by}`,
      );
    }
  });

  test("only user decision closes a gate", () => {
    const selfApproval = underFlowRules(DEC_1_APPROVAL.replaceAll("By: user", "By: dispatcher"));

    assert.deepEqual(checkBook(book(...FLOW.slice(0, -1), selfApproval), ROLES, MATRIX, null), [
      "line 35: DEC-1 (dispatcher) Answers: WO-3 is a gate; only By: user closes it",
    ]);
  });

  test("only gate owners open a gate", () => {
    const researcherGate = FLOW_WO_2.replaceAll("researcher → architect", "researcher → user");

    assert.deepEqual(checkBook(book(FLOW_WO_1, FLOW_DONE_1, researcherGate), ROLES, MATRIX, null), [
      "line 15: WO-2 (researcher) only architect, planner or tech-writer open a gate",
    ]);
  });

  test("role work order is named in next of its authors done", () => {
    const unannounced = underFlowRules(DONE_1);

    assert.deepEqual(checkBook(book(FLOW_WO_1, unannounced, FLOW_WO_2), ROLES, MATRIX, null), [
      "line 15: WO-2 (researcher) not named in Next of any researcher DONE;" +
        " hand off through your DONE",
    ]);
  });

  test("done next names only work orders its author wrote", () => {
    const dispatcherWorkOrder = FLOW_WO_2.replaceAll("researcher →", "dispatcher →");
    const text = book(FLOW_WO_1, dispatcherWorkOrder, FLOW_DONE_1);

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 18: DONE-1 (researcher) Next: WO-2 was written by dispatcher;" +
        " Next names only work orders you wrote",
    ]);
  });
});

const FLOW_PLANNING = [...FLOW, underFlowRules(WO_4)] as const;
const FLOW_Q_1 = underFlowRules(Q_1);

function answerToQuestion(author: string, by: string): string {
  return underFlowRules(DEC_2_ANSWER)
    .replaceAll("· dispatcher ·", `· ${author} ·`)
    .replaceAll("By: user", `By: ${by}`);
}

describe("UserAnswerTest", () => {
  test("role decision cannot answer question to user", () => {
    const text = book(...FLOW_PLANNING, FLOW_Q_1, answerToQuestion("researcher", "researcher"));

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 52: DEC-2 (researcher) Answers: Q-1 is addressed to user; only By: user answers it",
    ]);
  });

  test("dispatcher own decision cannot answer question to user", () => {
    const text = book(...FLOW_PLANNING, FLOW_Q_1, answerToQuestion("dispatcher", "dispatcher"));

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 52: DEC-2 (dispatcher) Answers: Q-1 is addressed to user; only By: user answers it",
    ]);
  });

  test("user decision answers question to user", () => {
    const text = book(...FLOW_PLANNING, FLOW_Q_1, answerToQuestion("dispatcher", "user"));

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), []);
  });

  test("role decision answers question to a role", () => {
    const questionToRole = FLOW_Q_1.replaceAll("architect → user", "architect → researcher");
    const text = book(
      ...FLOW_PLANNING,
      questionToRole,
      answerToQuestion("researcher", "researcher"),
    );

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), []);
  });
});

const OPEN_GATE = FLOW.slice(0, 5);
const BACK_DATED_GATE_CLOSE =
  "## DONE-3 · 2026-01-01 09:00 · architect · TD approved\n" +
  "- Closes: WO-3\n" +
  "- Result: TD approved\n" +
  "- Evidence: approval given in chat\n" +
  "- Next: none";
const BACK_DATED_USER_DECISION =
  "## DEC-1 · 2026-01-01 09:00 · architect · TD approved\n" +
  "- Decision: TD approved as written\n" +
  "- Why: approval given in chat\n" +
  "- By: user\n" +
  "- Answers: none";

describe("BookClockTest", () => {
  test("back dated role done closing gate is judged", () => {
    const text = book(...OPEN_GATE, BACK_DATED_GATE_CLOSE);

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 32: DONE-3 (architect) Closes: WO-3 is assigned to user; close only your own work order",
    ]);
  });

  test("back dated role user decision is judged", () => {
    const text = book(...OPEN_GATE, BACK_DATED_USER_DECISION);

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 34: DEC-1 (architect) By: user; only the dispatcher records user decisions",
    ]);
  });

  test("history before cutover stays exempt", () => {
    const text = book(...PLANNING.slice(0, 5), BACK_DATED_GATE_CLOSE, BACK_DATED_USER_DECISION);

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), []);
  });
});

function nextOf(text: string): string {
  return nextAction(parseBook(text).entries);
}

describe("NextActionTest", () => {
  test("names first open work order and its assignee", () => {
    assert.equal(nextOf(book(WO_1)), "WO-1 → researcher · Research export");
  });

  test("routes role name from before the agent rename to its agent", () => {
    for (const [oldName, role] of Object.entries(RENAMED_ROLES)) {
      const text = book(WO_1.replaceAll("→ researcher", `→ ${oldName}`));

      assert.equal(nextOf(text), `WO-1 → ${role} · Research export`, oldName);
      assert.ok(ROLES.has(role), role);
    }
  });

  test("skips work orders closed by done or decision", () => {
    assert.equal(nextOf(book(...PLANNING)), "WO-4 → architect · Plan export");
  });

  test("open question comes before any work order", () => {
    assert.equal(
      nextOf(book(...PLANNING, Q_1)),
      "Q-1 → user · Export rate limit key · blocks WO-4",
    );
  });

  test("answered question marks its work order for resume", () => {
    assert.equal(
      nextOf(book(...PLANNING, Q_1, DEC_2_ANSWER)),
      "WO-4 → architect · Plan export · resume: Q-1 answered by DEC-2",
    );
  });

  test("resume names every answered question of the work order", () => {
    const secondQuestion = Q_1.replaceAll("Q-1", "Q-2").replaceAll(
      "Export rate limit key",
      "Retry cap",
    );
    const secondAnswer = DEC_2_ANSWER.replaceAll("DEC-2", "DEC-3")
      .replaceAll("Answers: Q-1", "Answers: Q-2")
      .replaceAll("Rate limit per account", "Retry cap 3");
    const text = book(...PLANNING, Q_1, secondQuestion, DEC_2_ANSWER, secondAnswer);

    assert.equal(
      nextOf(text),
      "WO-4 → architect · Plan export · resume: Q-1 answered by DEC-2, Q-2 answered by DEC-3",
    );
  });

  test("next prints model before resume", () => {
    const text = book(...PLANNING.slice(0, -1), `${WO_4}\n- Model: fable`, Q_1, DEC_2_ANSWER);

    assert.equal(
      nextOf(text),
      "WO-4 → architect · Plan export · model fable · resume: Q-1 answered by DEC-2",
    );
  });

  test("next prints effort after model", () => {
    const text = book(...PLANNING.slice(0, -1), `${WO_4}\n- Model: opus\n- Effort: high`);

    assert.equal(nextOf(text), "WO-4 → architect · Plan export · model opus · effort high");
  });

  test("work order waits until every work order it runs after is closed", () => {
    const waiting = `${WO_5_PARALLEL}\n- After: WO-4, WO-6`;
    const sibling = WO_4.replaceAll("WO-4", "WO-6").replaceAll("Plan export", "Export rates");
    const closes4 = DONE_2.replaceAll("DONE-2", "DONE-3")
      .replaceAll("WO-2", "WO-4")
      .replaceAll("Next: WO-3", "Next: none");
    const closes6 = closes4.replaceAll("DONE-3", "DONE-4").replaceAll("WO-4", "WO-6");
    const cases = [
      ["both open", [], "WO-4 → architect · Plan export\nWO-6 → architect · Export rates"],
      ["one closed", [closes4], "WO-6 → architect · Export rates"],
      ["all closed", [closes4, closes6], "WO-5 → architect · Export docs"],
    ] as const;
    for (const [name, closures, expected] of cases) {
      const text = book(...PLANNING, waiting, sibling, ...closures);

      assert.equal(nextOf(text), expected, name);
    }
  });

  test("lists every open work order one per line", () => {
    assert.equal(
      nextOf(book(...PLANNING, WO_5_PARALLEL)),
      "WO-4 → architect · Plan export\nWO-5 → architect · Export docs",
    );
  });

  test("open question hides only the work order it blocks", () => {
    assert.equal(
      nextOf(book(...PLANNING, WO_5_PARALLEL, Q_1)),
      "Q-1 → user · Export rate limit key · blocks WO-4\nWO-5 → architect · Export docs",
    );
  });

  test("lists every open question", () => {
    const secondQuestion = Q_1.replaceAll("Q-1", "Q-2").replaceAll(
      "Export rate limit key",
      "Retry cap",
    );

    assert.equal(
      nextOf(book(...PLANNING, Q_1, secondQuestion)),
      "Q-1 → user · Export rate limit key · blocks WO-4\nQ-2 → user · Retry cap · blocks WO-4",
    );
  });

  test("reports idle when nothing is open", () => {
    assert.equal(nextOf(book(WO_1, DONE_1)), "idle");
  });
});

describe("NextIdsTest", () => {
  test("names next free id of every kind", () => {
    const { entries } = parseBook(book(...PLANNING, Q_1));

    assert.equal(nextIds(entries), "WO-5 Q-2 DEC-2 DONE-3");
  });
});

describe("NumberDraftTest", () => {
  test("gives each label the next number everywhere and stamps the time", () => {
    const draft =
      "\n## DONE-a · git-manager · Wave open\n" +
      "- Next: WO-a, WO-b\n\n" +
      "## WO-a · git-manager → engineer · Task 1\n" +
      "- Do: impl · Project /repo/cm-flow-s-WO-a-wt · branch flow/WO-a\n\n" +
      "## WO-b · git-manager → engineer · Task 2\n" +
      "- Do: impl like WO-and WO-c after WO-a\n";

    const numbered = numberDraft(draft, parseBook(book(...PLANNING)).entries, FIXED_STAMP);

    assert.deepEqual(numbered.ids, ["DONE-3", "WO-5", "WO-6"]);
    assert.equal(
      numbered.text,
      "## DONE-3 · 2026-10-01 13:00 · git-manager · Wave open\n" +
        "- Next: WO-5, WO-6\n\n" +
        "## WO-5 · 2026-10-01 13:00 · git-manager → engineer · Task 1\n" +
        "- Do: impl · Project /repo/cm-flow-s-WO-5-wt · branch flow/WO-5\n\n" +
        "## WO-6 · 2026-10-01 13:00 · git-manager → engineer · Task 2\n" +
        "- Do: impl like WO-and WO-c after WO-5",
    );
  });

  test("rejects a draft the script cannot number", () => {
    const shape = "want '## WO-a · {author}[ → {assignee}] · {title}'";
    const cases = [
      ["empty", "\n", `draft header '': ${shape}`],
      ["numbered by hand", "## WO-5 · cto · T", `draft header '## WO-5 · cto · T': ${shape}`],
      [
        "time by hand",
        "## DONE-a · 2026-10-01 13:00 · cto · T",
        `draft header '## DONE-a · 2026-10-01 13:00 · cto · T': ${shape}`,
      ],
      [
        "line before the first header",
        "- Next: none\n## DEC-a · cto · T",
        `draft header '- Next: none': ${shape}`,
      ],
      ["label used twice", "## DEC-a · cto · T\n## DEC-a · cto · U", "draft uses DEC-a twice"],
    ] as const;
    for (const [name, draft, message] of cases) {
      assert.throws(
        () => numberDraft(draft, [], FIXED_STAMP),
        { name: "UsageError", message },
        name,
      );
    }
  });
});

describe("BookStatusTest", () => {
  test("counts work orders and open questions and names last user decision", () => {
    const { entries } = parseBook(book(...PLANNING, WO_5_PARALLEL, Q_1, DEC_2_ANSWER));

    assert.equal(
      bookStatus(entries),
      "WO 3/5 closed · open 2 WO, 0 Q · last user DEC-2: 10 exports/hour per account",
    );
  });
});

describe("LoadRolesTest", () => {
  test("takes role names from charter headings only", () => {
    const charters =
      "# Role Charters\n\nIntro.\n\n## researcher\n\nMission: facts.\n\n" +
      "## qa-verifier\n\nMission: gate.\n### Not a role\n";

    assert.deepEqual(loadRoles(charters), new Set(["researcher", "qa-verifier"]));
  });
});

function realRoles(): ReadonlySet<string> {
  return loadRoles(readFileSync(join(REFERENCES, "roles.md"), "utf8"));
}

function buildMatrixFor(roles: ReadonlySet<string>): Matrix {
  return buildMatrix(parseHandoffs(HANDOFFS_TEXT).rows, roles);
}

describe("DocumentedProtocolTest", () => {
  test("protocol example is a valid book for the real roster", () => {
    const protocol = readFileSync(join(REFERENCES, "protocol.md"), "utf8");
    const example = textBefore(
      textAfter(textAfter(protocol, "## Example"), "```markdown\n"),
      "```",
    );
    const roles = realRoles();

    assert.equal(parseBook(example).entries.length, 5);
    assert.deepEqual(checkBook(example, roles, buildMatrixFor(roles), null), []);
  });
});

const MATRIX_FIXTURE_ROLES: ReadonlySet<string> = new Set(["architect", "planner"]);
const MATRIX_FIXTURE =
  "# Handoff matrix\n" +
  "\n" +
  "| from | outcome | condition | via | flow → | standalone → |\n" +
  "|---|---|---|---|---|---|\n" +
  "| architect | done | TD | WO | planner | user |\n" +
  "| planner | done | plan | gate | user | architect |\n" +
  "| * | question | trade-off | Q | architect | user |\n";

function matrixProblems(text: string, roles: ReadonlySet<string>): string[] {
  const { rows, problems } = parseHandoffs(text);
  return [...problems, ...handoffProblems(rows, roles)];
}

describe("HandoffMatrixTest", () => {
  test("real matrix parses clean", () => {
    const { rows, problems } = parseHandoffs(HANDOFFS_TEXT);

    assert.deepEqual([rows.length, [...problems, ...handoffProblems(rows, realRoles())]], [59, []]);
  });

  test("matrix defects reported", () => {
    const cases = [
      ["| oracle | done | x | WO | planner | user |", [], "line 8: unknown source oracle"],
      [
        "| architect | finished | x | WO | planner | user |",
        [],
        "line 8: unknown outcome finished",
      ],
      ["| architect | done | x | mail | planner | user |", [], "line 8: unknown via mail"],
      ["| architect | done | x | WO | oracle | user |", [], "line 8: unknown target oracle"],
      ["| architect | done | x | WO | planner | oracle |", [], "line 8: unknown standalone oracle"],
      [
        "| architect | done | x | gate | planner | user |",
        [],
        "line 8: via gate needs target user",
      ],
      ["| architect | waiting | x | WO | none | user |", [], "line 8: none needs via —"],
      ["| architect | fail | x | Q | cto | user |", ["cto"], "role cto is never a source"],
      ["| cto | escalated | x | Q | user | user |", ["cto"], "role cto is never a flow target"],
      ["| architect | question | trade-off | Q | planner | user |", [], "line 8: duplicate row"],
      ["| architect | done | x | WO | planner |", [], "line 8: wrong cell count 5"],
    ] as const;
    assert.deepEqual(matrixProblems(MATRIX_FIXTURE, MATRIX_FIXTURE_ROLES), []);
    for (const [row, extraRoles, message] of cases) {
      const roles = new Set([...MATRIX_FIXTURE_ROLES, ...extraRoles]);

      assert.deepEqual(matrixProblems(`${MATRIX_FIXTURE}${row}\n`, roles), [message], row);
    }
  });

  test("grep command finds own rows", () => {
    const starRows = HANDOFFS_TEXT.split("\n").filter((line) => line.startsWith("| * "));
    for (const role of [...realRoles()].sort()) {
      const pattern = `^\\| (\\* |([a-z-]+ / )*${role}( / [a-z-]+)* )\\|`;
      const found = execFileSync("grep", ["-E", pattern, HANDOFFS_PATH], {
        encoding: "utf8",
        timeout: GREP_TIMEOUT_MS,
      })
        .split("\n")
        .filter((line) => line !== "");
      const own = found.filter((line) => !line.startsWith("| * "));

      assert.deepEqual(
        [found.filter((line) => line.startsWith("| * ")), own.length > 0],
        [starRows, true],
        role,
      );
    }
  });
});

const AFTER_HANDOFF_CUTOFF = "2026-12-08";
const BEFORE_HANDOFF_CUTOFF = "2026-12-06";
const DISPATCHER_NAME = "dispatcher";

function workOrder(number: number, author: string, assignee: string, day: string): string {
  return (
    `## WO-${number} · ${day} 09:${twoDigits(number)} · ${author} → ${assignee} · Step ${number}\n` +
    "- Read: plan.md\n" +
    `- Do: step ${number}\n` +
    `- Done when: step ${number} done`
  );
}

function result(author: string, handedTo: string, day: string): string {
  return (
    `## DONE-1 · ${day} 10:00 · ${author} · Step 1 done\n` +
    "- Closes: WO-1\n" +
    "- Result: step 1\n" +
    "- Evidence: abc1234\n" +
    `- Next: ${handedTo}`
  );
}

function handoff(author: string, assignee: string, day: string): string {
  return book(
    workOrder(1, DISPATCHER_NAME, author, day),
    result(author, "WO-2", day),
    workOrder(2, author, assignee, day),
  );
}

const DEFAULT_WORKTREES = "/work/repo/.agent-docs/worktrees";
const PROJECT_LINE = `Project ${DEFAULT_WORKTREES}/cm-flow-s-WO-2-wt · branch flow/WO-2 · base main`;
const HEADERLESS = "# Book — export\n\n";

function codeHandoff(
  doValue: string,
  {
    author = "git-manager",
    assignee = "engineer",
    day = AFTER_HANDOFF_CUTOFF,
    header = BOOK_HEADER,
  }: { author?: string; assignee?: string; day?: string; header?: string } = {},
): string {
  const text = handoff(author, assignee, day).replaceAll("- Do: step 2", `- Do: ${doValue}`);
  return text.replaceAll(BOOK_HEADER, header);
}

function headerWithWorktrees(worktrees: string): string {
  return BOOK_HEADER.replaceAll("Branch main · ", `Branch main · Worktrees ${worktrees} · `);
}

describe("HandoffRulesTest", () => {
  test("edge outside matrix rejected from the cutoff minute", () => {
    const outsideMatrix = [
      "line 15: WO-2 (researcher) handoff researcher → engineer (WO) not in handoffs.md",
    ];
    const cases = [
      ["2026-12-06 23:59", []],
      ["2026-12-07 00:00", outsideMatrix],
    ] as const;
    for (const [when, problems] of cases) {
      const text = handoff("researcher", "engineer", BEFORE_HANDOFF_CUTOFF).replaceAll(
        `${BEFORE_HANDOFF_CUTOFF} 09:02`,
        when,
      );

      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), problems, when);
    }
  });

  test("matrix edges accepted", () => {
    const questionToUser = book(
      workOrder(1, DISPATCHER_NAME, "researcher", AFTER_HANDOFF_CUTOFF),
      `## Q-1 · ${AFTER_HANDOFF_CUTOFF} 09:30 · researcher → user · Scope\n` +
        "- Blocks: WO-1\n" +
        "- Ask: include archived exports?\n" +
        "- Options: A yes / B no\n" +
        "- Recommend: B, brief names live exports",
    );
    const books = [
      ["git-manager → engineer", codeHandoff(`step 2 · ${PROJECT_LINE}`)],
      ["engineer → git-manager", handoff("engineer", "git-manager", AFTER_HANDOFF_CUTOFF)],
      ["architect → code-reviewer", handoff("architect", "code-reviewer", AFTER_HANDOFF_CUTOFF)],
      ["researcher → user", questionToUser],
      ["planner → user gate", handoff("planner", "user", AFTER_HANDOFF_CUTOFF)],
    ] as const;
    for (const [edge, text] of books) {
      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [], edge);
    }
  });

  test("research fans out to slices and synthesis waits for them", () => {
    const roles = realRoles();
    const lead = "research-lead";
    const sliceOrder = `${workOrder(2, lead, "researcher", AFTER_HANDOFF_CUTOFF)}\n- Effort: medium`;
    const planned = book(
      workOrder(1, DISPATCHER_NAME, lead, AFTER_HANDOFF_CUTOFF),
      result(lead, "WO-2, WO-3, WO-4", AFTER_HANDOFF_CUTOFF),
      sliceOrder,
      workOrder(3, lead, "researcher", AFTER_HANDOFF_CUTOFF),
      `${workOrder(4, lead, "research-synthesizer", AFTER_HANDOFF_CUTOFF)}\n- After: WO-2, WO-3`,
    );
    const sliceResults = [2, 3].map(
      (number) =>
        `## DONE-${number} · ${AFTER_HANDOFF_CUTOFF} 11:0${number} · researcher · Slice\n` +
        `- Closes: WO-${number}\n` +
        "- Result: research/code.md\n" +
        "- Evidence: 12 facts path:line\n" +
        "- Next: none",
    );
    const slicesDone = `${planned}\n${sliceResults.join("\n\n")}\n`;

    assert.deepEqual(checkBook(planned, roles, buildMatrixFor(roles), null), []);
    assert.equal(
      nextOf(planned),
      "WO-2 → researcher · Step 2 · effort medium\nWO-3 → researcher · Step 3",
    );
    assert.deepEqual(checkBook(slicesDone, roles, buildMatrixFor(roles), null), []);
    assert.equal(nextOf(slicesDone), "WO-4 → research-synthesizer · Step 4");
  });

  test("next none only for none roles", () => {
    const cases = [
      [
        "research-synthesizer",
        [
          "line 9: DONE-1 (research-synthesizer)" +
            " Next: none — research-synthesizer always hands off (handoffs.md)",
        ],
      ],
      ["researcher", []],
      ["git-manager", []],
    ] as const;
    for (const [author, problems] of cases) {
      const text = book(
        workOrder(1, DISPATCHER_NAME, author, AFTER_HANDOFF_CUTOFF),
        result(author, "none", AFTER_HANDOFF_CUTOFF),
      );

      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), problems, author);
    }
  });

  test("git manager decisions", () => {
    function decision(number: number, summary: string, by: string): string {
      return (
        `## DEC-${number} · ${AFTER_HANDOFF_CUTOFF} 09:0${number} · git-manager · ${summary}\n` +
        `- Decision: ${summary}\n` +
        "- Why: wave 1 landed\n" +
        `- By: ${by}\n` +
        "- Answers: none"
      );
    }

    const cases = [
      ["git-manager", []],
      [
        "user",
        [
          [7, 1],
          [13, 2],
        ].map(
          ([line, number]) =>
            `line ${line}: DEC-${number} (git-manager) By: user;` +
            " only the dispatcher records user decisions",
        ),
      ],
    ] as const;
    for (const [by, problems] of cases) {
      const text = book(
        decision(1, "baseline none", by),
        decision(2, "spot-check PASS Task 1 abc1234", by),
      );

      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), problems, by);
    }
  });

  test("dispatcher entries exempt from edges", () => {
    const text = book(workOrder(1, DISPATCHER_NAME, "engineer", AFTER_HANDOFF_CUTOFF));

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), []);
  });
});

function questionToUser(
  blocks: string,
  { author = "git-manager", day = AFTER_HANDOFF_CUTOFF }: { author?: string; day?: string } = {},
): string {
  return (
    `## Q-1 · ${day} 09:30 · ${author} → user · Admin greeting\n` +
    `- Blocks: ${blocks}\n` +
    "- Ask: which greeting for admins? packet OPEN\n" +
    "- Options: A distinct greeting / B same as users\n" +
    "- Recommend: A, admins asked for it"
  );
}

function userAnswer(answers: string, day: string = AFTER_HANDOFF_CUTOFF): string {
  return (
    `## DEC-1 · ${day} 09:40 · dispatcher · Admin greeting answered\n` +
    "- Decision: A distinct greeting\n" +
    "- Why: user chose A\n" +
    "- By: user\n" +
    `- Answers: ${answers}`
  );
}

type BlockedPart = "WO" | "Q" | "DEC" | "DONE";

function blockedClosure(order: readonly BlockedPart[], day: string): string {
  const parts: Readonly<Record<BlockedPart, string>> = {
    WO: workOrder(1, DISPATCHER_NAME, "git-manager", day),
    Q: questionToUser("WO-1", { day }),
    DEC: userAnswer("Q-1", day),
    DONE: result("git-manager", "none", day),
  };
  return book(...order.map((kind) => parts[kind]));
}

describe("BlockedClosureTest", () => {
  test("question and closure order", () => {
    const questionAfterClose =
      "line 16: Q-1 (git-manager) Blocks: WO-1 is closed; a question blocks an open work order";
    const cases = [
      [
        "question after close",
        ["WO", "DONE", "Q", "DEC"],
        AFTER_HANDOFF_CUTOFF,
        [questionAfterClose],
      ],
      ["answered then closed", ["WO", "Q", "DEC", "DONE"], AFTER_HANDOFF_CUTOFF, []],
      ["open at close before cutoff", ["WO", "Q", "DONE"], BEFORE_HANDOFF_CUTOFF, []],
      ["question after close before cutoff", ["WO", "DONE", "Q"], BEFORE_HANDOFF_CUTOFF, []],
    ] as const;
    for (const [name, order, day, problems] of cases) {
      assert.deepEqual(checkBook(blockedClosure(order, day), ROLES, MATRIX, null), problems, name);
    }
  });

  test("gate closed by user while its question is open", () => {
    const text = book(
      workOrder(1, DISPATCHER_NAME, "planner", AFTER_HANDOFF_CUTOFF),
      result("planner", "WO-2", AFTER_HANDOFF_CUTOFF),
      workOrder(2, "planner", "user", AFTER_HANDOFF_CUTOFF),
      questionToUser("WO-2", { author: "planner" }),
      userAnswer("WO-2"),
    );

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), []);
  });
});

const WRONG_PROJECT =
  "line 15: WO-2 (git-manager) Project must be …/cm-flow-s-WO-2-wt · branch flow/WO-2";
const MISSING_PROJECT = "line 15: WO-2 (git-manager) code WO needs · Project … · branch flow/WO-2";

describe("ProjectLineTest", () => {
  test("worktree name is owned by the book", () => {
    assert.equal(worktreeName("s", "WO-3"), "cm-flow-s-WO-3-wt");
  });

  test("project line printed by flow open passes", () => {
    const cases = [
      [BOOK_HEADER, PROJECT_LINE],
      [
        headerWithWorktrees(".eval-wt"),
        "Project /work/repo/.eval-wt/cm-flow-s-WO-2-wt · branch flow/WO-2 · base main",
      ],
      [
        headerWithWorktrees("/srv/wt"),
        "Project /srv/wt/cm-flow-s-WO-2-wt · branch flow/WO-2 · base main",
      ],
    ] as const;
    for (const [header, line] of cases) {
      const text = codeHandoff(`step 2 · ${line}`, { header });

      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [], line);
    }
  });

  test("wrong project lines rejected", () => {
    const relative = headerWithWorktrees(".eval-wt");
    const cases = [
      [
        "other work order",
        BOOK_HEADER,
        `${DEFAULT_WORKTREES}/cm-flow-s-WO-9-wt · branch flow/WO-9`,
      ],
      ["other branch", BOOK_HEADER, `${DEFAULT_WORKTREES}/cm-flow-s-WO-2-wt · branch feat/export`],
      ["repo root", BOOK_HEADER, "/work/repo · branch flow/WO-2"],
      ["other root", BOOK_HEADER, "/var/tmp/cm-flow-s-WO-2-wt · branch flow/WO-2"],
      ["system temp", BOOK_HEADER, "/tmp/cm-flow-s-WO-2-wt · branch flow/WO-2"],
      ["relative path", relative, ".eval-wt/cm-flow-s-WO-2-wt · branch flow/WO-2"],
      ["outside Worktrees", relative, "/tmp/cm-flow-s-WO-2-wt · branch flow/WO-2"],
      [
        "below absolute Worktrees",
        headerWithWorktrees("/srv/wt"),
        "/x/srv/wt/cm-flow-s-WO-2-wt · branch flow/WO-2",
      ],
      [
        "second foreign line",
        BOOK_HEADER,
        `${PROJECT_LINE.slice("Project ".length)}; step 3 · Project /work/repo · branch main`,
      ],
    ] as const;
    for (const [name, header, project] of cases) {
      const text = codeHandoff(`step 2 · Project ${project}`, { header });

      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [WRONG_PROJECT], name);
    }
  });

  test("project line only from git manager", () => {
    const text = codeHandoff(`step 2 · ${PROJECT_LINE}`, {
      author: "engineer",
      assignee: "git-manager",
    });

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 15: WO-2 (engineer) only git-manager writes a Project line",
    ]);
  });

  test("code work order without project rejected", () => {
    for (const assignee of ["engineer", "tech-writer", "qa-verifier"]) {
      const text = codeHandoff("step 2", { assignee });

      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [MISSING_PROJECT], assignee);
    }
  });

  test("reviewer work order without project passes", () => {
    const text = codeHandoff("step 2", { assignee: "code-reviewer" });

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), []);
  });

  test("rules start at the cutoff and need the header", () => {
    const wrongLine = "step 2 · Project /tmp/cm-flow-s-WO-9-wt · branch flow/WO-9";
    for (const doValue of [wrongLine, "step 2"]) {
      const text = codeHandoff(doValue, { day: BEFORE_HANDOFF_CUTOFF });

      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [], doValue);
    }

    const headerless = codeHandoff(`step 2 · ${PROJECT_LINE}`, { header: HEADERLESS });
    const noHeader =
      "line 15: WO-2 (git-manager) Project line needs the" +
      " 'Slug {slug} · Branch {branch} · …' header";

    assert.deepEqual(checkBook(headerless, ROLES, MATRIX, null), [noHeader]);
  });
});

const LINE_SEPARATOR = "\u2028";
const NON_ASCII_WO = WO_1.replaceAll("Research export", "Příliš žluťoučký export").replaceAll(
  "- Do: research.md",
  `- Do: research.md${LINE_SEPARATOR}appendix`,
);

describe("mark", () => {
  test("mark accepts non-ascii and line separator", () => {
    const marked = book(NON_ASCII_WO);
    const mark = markOf(marked, parseBook(marked).entries);
    const current = book(NON_ASCII_WO, DONE_1);

    assert.equal(mark.entries, 1);
    assert.deepEqual(runProblems(current, mark), []);
    assert.deepEqual(checkBook(current, ROLES, MATRIX, mark), []);
  });

  test("mark refuses one changed byte before it", () => {
    const marked = book(NON_ASCII_WO);
    const mark = markOf(marked, parseBook(marked).entries);
    const current = book(NON_ASCII_WO.replaceAll("research.md", "research.mD"), DONE_1);

    assert.deepEqual(runProblems(current, mark), [
      "book changed at or before entry 1 during an agent run",
    ]);
  });

  test("line separator never splits an entry", () => {
    const title = `Research${LINE_SEPARATOR}export`;
    const { entries, problems } = parseBook(book(WO_1.replaceAll("Research export", title)));

    assert.deepEqual(
      [entries.map((entry) => [entry.id, entry.title]), problems],
      [[["WO-1", title]], []],
    );
  });

  test("crlf lines parse as lf", () => {
    const text = book(...PLANNING, Q_1);

    assert.deepEqual(parseBook(text.replaceAll("\n", "\r\n")), parseBook(text));
  });

  test("caps count code points", () => {
    const cases = [
      [194, []],
      [195, ["line 6: WO-1 (dispatcher) line has 201 chars, cap 200"]],
    ] as const;
    for (const [emojiCount, problems] of cases) {
      const text = book(WO_1.replaceAll("- Do: research.md", `- Do: ${"😀".repeat(emojiCount)}`));

      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), problems, String(emojiCount));
    }
  });
});
