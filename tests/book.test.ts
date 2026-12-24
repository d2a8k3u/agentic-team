import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { promisify } from "node:util";
import {
  auditGapsOf,
  bookStatus,
  branchOfWorkOrder,
  buildMatrix,
  causeOf,
  checkBook,
  designReviewOf,
  type Entry,
  gapVerdictsOf,
  handoffProblems,
  type LandedRecord,
  landedDecision,
  landedRecordOf,
  loadRoles,
  type Matrix,
  markOf,
  newTaskBranchProblems,
  nextAction,
  nextIds,
  numberDraft,
  parseBook,
  parseHandoffs,
  RENAMED_ROLES,
  runProblems,
  tasksOf,
  verdictsOf,
  worktreeName,
} from "../skills/agentic-team-flow/scripts/book_core.ts";
import { sealBook } from "../skills/agentic-team-flow/scripts/book_files.ts";
import { main, withBookFile } from "../skills/agentic-team-flow/scripts/book_shell.ts";
import { recordKey } from "../skills/agentic-team-flow/scripts/deferred_core.ts";
import { recordDeferred } from "../skills/agentic-team-flow/scripts/deferred_shell.ts";
import { QUEUE_NAME, type QueueEntry } from "../skills/agentic-team-flow/scripts/queue_core.ts";
import { writeQueue } from "../skills/agentic-team-flow/scripts/queue_shell.ts";
import type { RestartLog } from "../skills/agentic-team-flow/scripts/restart_core.ts";
import { writeRestarts } from "../skills/agentic-team-flow/scripts/restart_shell.ts";
import { memoryIo, tempDir } from "./support.ts";

const execFileAsync = promisify(execFile);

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
      "- Do: impl · Project /repo/cm-flow-s-WO-a-wt · branch flow/s-WO-a\n\n" +
      "## WO-b · git-manager → engineer · Task 2\n" +
      "- Do: impl like WO-and WO-c after WO-a\n";

    const numbered = numberDraft(draft, parseBook(book(...PLANNING)).entries, FIXED_STAMP);

    assert.deepEqual(numbered.ids, ["DONE-3", "WO-5", "WO-6"]);
    assert.equal(
      numbered.text,
      "## DONE-3 · 2026-10-01 13:00 · git-manager · Wave open\n" +
        "- Next: WO-5, WO-6\n\n" +
        "## WO-5 · 2026-10-01 13:00 · git-manager → engineer · Task 1\n" +
        "- Do: impl · Project /repo/cm-flow-s-WO-5-wt · branch flow/s-WO-5\n\n" +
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

    assert.deepEqual([rows.length, [...problems, ...handoffProblems(rows, realRoles())]], [75, []]);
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

  test("matrix takes flow target only via em dash", () => {
    const routed =
      `${MATRIX_FIXTURE}| architect | done | x | — | flow | user |\n` +
      "| flow | landed | x | WO | planner | — |\n";
    const viaWorkOrder = `${MATRIX_FIXTURE}| architect | done | x | WO | flow | user |\n`;
    const matrix = buildMatrix(parseHandoffs(routed).rows, MATRIX_FIXTURE_ROLES);

    assert.deepEqual(matrixProblems(routed, MATRIX_FIXTURE_ROLES), []);
    assert.deepEqual([...matrix.flowRouted], ["architect"]);
    assert.deepEqual(matrixProblems(viaWorkOrder, MATRIX_FIXTURE_ROLES), [
      "line 8: flow needs via —",
    ]);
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
const PROJECT_LINE = `Project ${DEFAULT_WORKTREES}/cm-flow-s-WO-2-wt · branch flow/s-WO-2 · base main`;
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

describe("ProjectPathCapTest", () => {
  test("line cap does not count the Project path or branch", () => {
    const longWorktrees = `/${"deep/".repeat(60)}repo/.agent-docs/worktrees`;
    const cases = [
      [173, []],
      [174, ["line 17: WO-2 (git-manager) line has 201 chars, cap 200"]],
    ] as const;
    for (const slug of ["s", "x".repeat(100)]) {
      const header = BOOK_HEADER.replaceAll("Slug s ", `Slug ${slug} `);
      const project = `Project ${longWorktrees}/cm-flow-${slug}-WO-2-wt · branch flow/${slug}-WO-2`;
      for (const [workChars, problems] of cases) {
        const text = codeHandoff(`${"x".repeat(workChars)} · ${project}`, { header });

        assert.deepEqual(checkBook(text, ROLES, MATRIX, null), problems, `${workChars} ${slug}`);
      }
    }
  });
});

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
      [
        "git-manager → qa-verifier for a landed audit-gap fix",
        codeHandoff(`step 2 · ${PROJECT_LINE}`, { assignee: "qa-verifier" }),
      ],
      [
        "git-manager → compliance-auditor re-audit after every audit-gap fix QA PASS",
        handoff("git-manager", "compliance-auditor", AFTER_HANDOFF_CUTOFF),
      ],
      [
        "engineer → flow",
        extended(codeHandoff(`step 2 · ${PROJECT_LINE}`), closure(2, "engineer", 2)),
      ],
      ["architect → code-reviewer", handoff("architect", "code-reviewer", AFTER_HANDOFF_CUTOFF)],
      ["researcher → user", questionToUser],
      ["planner → user gate", handoff("planner", "user", AFTER_HANDOFF_CUTOFF)],
    ] as const;
    for (const [edge, text] of books) {
      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [], edge);
    }
  });

  test("handoff the script took over is refused", () => {
    const cases = [
      ["engineer", "git-manager", "step 2"],
      ["tech-writer", "git-manager", "step 2"],
      ["qa-verifier", "git-manager", "step 2"],
      ["code-reviewer", "git-manager", "step 2"],
      ["security-reviewer", "git-manager", "step 2"],
      ["performance-reviewer", "git-manager", "step 2"],
      ["git-manager", "code-reviewer", "step 2"],
    ] as const;
    for (const [author, assignee, doValue] of cases) {
      const text = codeHandoff(doValue, { author, assignee });
      const edge = `${author} → ${assignee}`;

      assert.deepEqual(
        checkBook(text, ROLES, MATRIX, null),
        [`line 15: WO-2 (${author}) handoff ${edge} (WO) not in handoffs.md`],
        edge,
      );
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
  "line 15: WO-2 (git-manager) Project must be …/cm-flow-s-WO-2-wt · branch flow/s-WO-2";

describe("ProjectLineTest", () => {
  test("worktree name is owned by the book", () => {
    assert.equal(worktreeName("s", "WO-3"), "cm-flow-s-WO-3-wt");
  });

  test("project line names the flow's task branch", () => {
    const cases = [
      ["slug form", "flow/s-WO-2", []],
      ["earlier form in a standing book", "flow/WO-2", []],
      ["foreign slug", "flow/other-WO-2", [WRONG_PROJECT]],
      ["other id", "flow/s-WO-12", [WRONG_PROJECT]],
    ] as const;
    for (const [name, branch, problems] of cases) {
      const worktree = `${DEFAULT_WORKTREES}/cm-flow-s-WO-2-wt`;
      const text = codeHandoff(`step 2 · Project ${worktree} · branch ${branch}`);

      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), problems, name);
    }
  });

  test("work order branch comes from its entry", () => {
    const cases = [
      ["earlier form", "step 2 · Project /w · branch flow/WO-2", "flow/WO-2"],
      ["slug form", "step 2 · Project /w · branch flow/s-WO-2", "flow/s-WO-2"],
      [
        "foreign slug before the cutoff",
        "step 2 · Project /w · branch flow/other-WO-2",
        "flow/s-WO-2",
      ],
      ["no Project", "step 2", "flow/s-WO-2"],
    ] as const;
    for (const [name, doValue, branch] of cases) {
      const entry = entryOf(codeHandoff(doValue, { day: BEFORE_HANDOFF_CUTOFF }), "WO-2");

      assert.equal(branchOfWorkOrder(entry, "s"), branch, name);
    }
  });

  test("new entry needs the slug form", () => {
    const earlierTask = scriptWorkOrder(1, "engineer", "DEC-4", "flow/WO-1");
    const unknown = (branch: string): string =>
      `line 9: WO-3 (git-manager) integrate ${branch}: no task branch of this book`;
    const cases = [
      ["slug form", SCRIPT_TASK, integrateWorkOrder(3, "flow/s-WO-1"), []],
      ["target in the earlier form", earlierTask, integrateWorkOrder(3, "flow/WO-1"), []],
      [
        "earlier form",
        SCRIPT_TASK,
        integrateWorkOrder(3, "flow/s-WO-1", "flow/WO-3"),
        ["line 9: WO-3 (git-manager) Project must be …/cm-flow-s-WO-3-wt · branch flow/s-WO-3"],
      ],
      [
        "target named by the wrong form",
        SCRIPT_TASK,
        integrateWorkOrder(3, "flow/WO-1"),
        [unknown("flow/WO-1")],
      ],
      [
        "target no work order names",
        SCRIPT_TASK,
        integrateWorkOrder(3, "flow/s-WO-9"),
        [unknown("flow/s-WO-9")],
      ],
    ] as const;
    for (const [name, standing, added, problems] of cases) {
      const text = book(standing, added);

      assert.deepEqual(newTaskBranchProblems(text, [entryOf(text, "WO-3")]), problems, name);
    }
  });

  test("project line printed by flow open passes", () => {
    const cases = [
      [BOOK_HEADER, PROJECT_LINE],
      [
        headerWithWorktrees(".eval-wt"),
        "Project /work/repo/.eval-wt/cm-flow-s-WO-2-wt · branch flow/s-WO-2 · base main",
      ],
      [
        headerWithWorktrees("/srv/wt"),
        "Project /srv/wt/cm-flow-s-WO-2-wt · branch flow/s-WO-2 · base main",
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
        `${DEFAULT_WORKTREES}/cm-flow-s-WO-9-wt · branch flow/s-WO-9`,
      ],
      ["other branch", BOOK_HEADER, `${DEFAULT_WORKTREES}/cm-flow-s-WO-2-wt · branch feat/export`],
      ["repo root", BOOK_HEADER, "/work/repo · branch flow/s-WO-2"],
      ["other root", BOOK_HEADER, "/var/tmp/cm-flow-s-WO-2-wt · branch flow/s-WO-2"],
      ["system temp", BOOK_HEADER, "/tmp/cm-flow-s-WO-2-wt · branch flow/s-WO-2"],
      ["relative path", relative, ".eval-wt/cm-flow-s-WO-2-wt · branch flow/s-WO-2"],
      ["outside Worktrees", relative, "/tmp/cm-flow-s-WO-2-wt · branch flow/s-WO-2"],
      [
        "below absolute Worktrees",
        headerWithWorktrees("/srv/wt"),
        "/x/srv/wt/cm-flow-s-WO-2-wt · branch flow/s-WO-2",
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
      assignee: "architect",
    });

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 15: WO-2 (engineer) only git-manager writes a Project line",
    ]);
  });

  test("code work order without project rejected", () => {
    for (const assignee of ["engineer", "tech-writer", "qa-verifier"]) {
      const text = book(withoutProject(scriptWorkOrder(1, assignee, "DEC-4")));

      assert.deepEqual(
        checkBook(text, ROLES, MATRIX, null),
        ["line 4: WO-1 (flow) code WO needs · Project … · branch flow/s-WO-1"],
        assignee,
      );
    }

    const headerless = codeHandoff("step 2", { header: HEADERLESS });

    assert.deepEqual(checkBook(headerless, ROLES, MATRIX, null), [
      "line 15: WO-2 (git-manager) code WO needs · Project … · branch flow/{slug}-WO-2",
    ]);
  });

  test("reviewer work order without project passes", () => {
    const text = book(withoutProject(scriptWorkOrder(1, "code-reviewer", "DEC-4")));

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), []);
  });

  test("rules start at the cutoff and need the header", () => {
    const wrongLine = "step 2 · Project /tmp/cm-flow-s-WO-9-wt · branch flow/s-WO-9";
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

const UNSCRIPTED_MATRIX = buildMatrix(
  parseHandoffs(HANDOFFS_TEXT).rows.filter(
    (row) => !row.sources.includes("flow") && !row.targets.includes("flow"),
  ),
  ROLES,
);

function closure(number: number, author: string, closed: number, outcome = "step done"): string {
  return (
    `## DONE-${number} · ${AFTER_HANDOFF_CUTOFF} 10:${twoDigits(number)} · ${author} · Closed\n` +
    `- Closes: WO-${closed}\n` +
    `- Result: ${outcome}\n` +
    "- Evidence: abc1234\n" +
    "- Next: none"
  );
}

function extended(text: string, ...entries: readonly string[]): string {
  return `${text}\n${entries.join("\n\n")}\n`;
}

function entryOf(text: string, id: string): Entry {
  const found = parseBook(text).entries.find((entry) => entry.id === id);
  assert.ok(found !== undefined, id);
  return found;
}

function scriptWorkOrder(
  number: number,
  assignee: string,
  read: string,
  branch = `flow/s-WO-${number}`,
): string {
  const worktree = `${DEFAULT_WORKTREES}/cm-flow-s-WO-${number}-wt`;
  return (
    `## WO-${number} · ${AFTER_HANDOFF_CUTOFF} 09:${twoDigits(number)} · flow → ${assignee} · Step ${number}\n` +
    `- Read: ${read}\n` +
    `- Do: step ${number} · Project ${worktree} · branch ${branch}\n` +
    `- Done when: step ${number} done`
  );
}

function integrateWorkOrder(
  number: number,
  integrated: string,
  branch = `flow/s-WO-${number}`,
): string {
  const worktree = `${DEFAULT_WORKTREES}/cm-flow-s-WO-${number}-wt`;
  return (
    `## WO-${number} · ${AFTER_HANDOFF_CUTOFF} 09:${twoDigits(number)} · git-manager → engineer · Integrate\n` +
    "- Read: packets/task-3.md\n" +
    `- Do: integrate ${integrated} · Project ${worktree} · branch ${branch}\n` +
    "- Done when: integrated"
  );
}

function closingDecision(number: number, closed: number): string {
  return (
    `## DEC-${number} · ${AFTER_HANDOFF_CUTOFF} 10:${twoDigits(number)} · ${DISPATCHER_NAME} · WO-${closed} dropped\n` +
    `- Decision: WO-${closed} superseded\n` +
    "- Why: replaced by later work\n" +
    `- By: ${DISPATCHER_NAME}\n` +
    `- Answers: WO-${closed}`
  );
}

function withoutProject(workOrderText: string): string {
  return workOrderText.replace(/ · Project .*$/mu, "");
}

interface LandedFields {
  readonly decision?: string;
  readonly why?: string;
  readonly by?: string;
  readonly answers?: string;
}

function landedEntry(number: number, workOrderNumber: number, fields: LandedFields = {}): string {
  const landedWorkOrder = `WO-${workOrderNumber}`;
  const {
    decision = `landed ${landedWorkOrder} · abc1234 (ff) · tasks 3 · tests green`,
    why = `DONE-1 closes ${landedWorkOrder} · tested on abc1234`,
    by = "flow",
    answers = "none",
  } = fields;
  return (
    `## DEC-${number} · ${AFTER_HANDOFF_CUTOFF} 11:${twoDigits(number)} · flow · Landed ${landedWorkOrder}\n` +
    `- Decision: ${decision}\n` +
    `- Why: ${why}\n` +
    `- By: ${by}\n` +
    `- Answers: ${answers}`
  );
}

const SCRIPT_TASK = scriptWorkOrder(1, "engineer", "packets/task-3.md; DEC-4");
const SCRIPT_TASK_DONE = closure(1, "engineer", 1);

describe("ScriptEntriesTest", () => {
  test("flow author accepted", () => {
    const text = book(SCRIPT_TASK, SCRIPT_TASK_DONE, landedEntry(1, 1));

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), []);
    assert.deepEqual(checkBook(text, ROLES, UNSCRIPTED_MATRIX, null), [
      "line 4: WO-1 (flow) handoff flow → engineer (WO) not in handoffs.md",
      "line 9: DONE-1 (engineer) Next: none — engineer always hands off (handoffs.md)",
    ]);
  });

  test("script opens work for every build role", () => {
    const assignees = [
      "engineer",
      "tech-writer",
      "qa-verifier",
      "code-reviewer",
      "security-reviewer",
      "performance-reviewer",
      "git-manager",
      "compliance-auditor",
    ];
    for (const assignee of assignees) {
      const text = book(scriptWorkOrder(1, assignee, "DEC-4"));

      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [], assignee);
    }
  });

  test("role whose landing the script routes ends with next none", () => {
    const roles = [
      "engineer",
      "tech-writer",
      "qa-verifier",
      "code-reviewer",
      "security-reviewer",
      "performance-reviewer",
    ];
    for (const role of roles) {
      const text = book(
        scriptWorkOrder(1, role, "DEC-4; packets/task-3.md"),
        closure(1, role, 1, "Task 3 PASS"),
      );

      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [], role);
    }
  });

  test("landed decision round trip", () => {
    const records: readonly (readonly [LandedRecord, string])[] = [
      [
        {
          workOrder: "WO-1",
          shas: ["abc1234", "def5678"],
          mode: "ff",
          tasks: [3, 4],
          tests: "red",
        },
        "landed WO-1 · abc1234,def5678 (ff) · tasks 3,4 · tests red",
      ],
      [
        { workOrder: "WO-1", shas: [], mode: "nothing", tasks: [], tests: "none" },
        "landed WO-1 · nothing (nothing) · tasks none · tests none",
      ],
    ];
    for (const [record, decision] of records) {
      const [entry] = parseBook(book(landedEntry(1, 1, { decision }))).entries;
      assert.ok(entry);

      assert.equal(landedDecision(record), decision);
      assert.deepEqual(landedRecordOf(entry), record, decision);
    }

    const openWork = workOrder(2, DISPATCHER_NAME, "engineer", AFTER_HANDOFF_CUTOFF);
    const question =
      `## Q-1 · ${AFTER_HANDOFF_CUTOFF} 10:30 · engineer → cto · Limit\n` +
      "- Blocks: WO-2\n" +
      "- Ask: which limit?\n" +
      "- Options: A 10 / B 20\n" +
      "- Recommend: A, PRD names 10";
    const malformed = [
      [
        { decision: "landed WO-1 · abc1234 (merged) · tasks 3 · tests green" },
        "line 27: DEC-1 (flow) Decision: want 'landed WO-k · {sha[,sha]|nothing}" +
          " ({ff|picked|already|nothing}) · tasks {n[,m]|none} · tests {green|red|none}'",
      ],
      [
        { by: "git-manager" },
        "line 29: DEC-1 (flow) By: git-manager; a role decides only as itself",
      ],
      [{ answers: "Q-1" }, "line 30: DEC-1 (flow) Answers: Q-1; a flow decision answers none"],
      [
        { decision: "queue 1-2 · steer 1 · stopped" },
        "line 27: DEC-1 (flow) Decision: want 'landed WO-k · {sha[,sha]|nothing}" +
          " ({ff|picked|already|nothing}) · tasks {n[,m]|none} · tests {green|red|none}'",
      ],
      [
        { decision: "queue 1-2 · steer 1 · running", answers: "Q-1" },
        "line 30: DEC-1 (flow) Answers: Q-1; a flow decision answers none",
      ],
    ] as const;
    for (const [fields, message] of malformed) {
      const text = book(
        SCRIPT_TASK,
        SCRIPT_TASK_DONE,
        openWork,
        question,
        landedEntry(1, 1, fields),
      );

      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [message]);
    }
  });

  test("second landed DEC for one WO refused", () => {
    const text = book(SCRIPT_TASK, SCRIPT_TASK_DONE, landedEntry(1, 1), landedEntry(2, 1));

    assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [
      "line 21: DEC-2 (flow) WO-1 landed twice",
    ]);
  });

  test("only the flow closes a missing retro", () => {
    const rolesWithRetro = new Set([...ROLES, "retro"]);
    const matrix = buildMatrix(parseHandoffs(HANDOFFS_TEXT).rows, rolesWithRetro);
    const order = (number: number, assignee = "retro", title = "Retro"): string =>
      `## WO-${number} · ${AFTER_HANDOFF_CUTOFF} 09:0${number} · flow → ${assignee} · ${title}\n` +
      "- Read: DEC-1; book*.md\n" +
      "- Do: candidate fixes\n" +
      "- Done when: recorded";
    const missing = (answers: string, author = "flow", verdict = "retro missing"): string =>
      `## DEC-1 · ${AFTER_HANDOFF_CUTOFF} 10:00 · ${author} · Retro missing\n` +
      `- Decision: ${verdict}\n` +
      "- Why: WO-1 has no DONE after its run\n" +
      `- By: ${author}\n` +
      `- Answers: ${answers}`;
    const closes = (line: number, id: string, author = "flow"): string =>
      `line ${line}: DEC-1 (${author}) Answers: ${id} — only dispatcher decisions close work orders`;
    const answersNone = (line: number, id: string): string =>
      `line ${line}: DEC-1 (flow) Answers: ${id}; a flow decision answers none`;
    const wantsLanded = (line: number): string =>
      `line ${line}: DEC-1 (flow) Decision: want 'landed WO-k · {sha[,sha]|nothing}` +
      " ({ff|picked|already|nothing}) · tasks {n[,m]|none} · tests {green|red|none}'";
    const refused = [closes(13, "WO-1"), answersNone(13, "WO-1"), wantsLanded(10)];
    const cases = [
      ["the flow's own decision", [order(1), missing("WO-1")], []],
      ["another title", [order(1, "retro", "Steering"), missing("WO-1")], refused],
      ["another assignee", [order(1, "cto"), missing("WO-1")], refused],
      ["another author", [order(1), missing("WO-1", "cto")], [closes(13, "WO-1", "cto")]],
      ["another text", [order(1), missing("WO-1", "flow", "retro missing · late")], refused],
      [
        "two work orders",
        [order(1), order(2), missing("WO-1, WO-2")],
        [
          closes(18, "WO-1"),
          closes(18, "WO-2"),
          answersNone(18, "WO-1"),
          answersNone(18, "WO-2"),
          wantsLanded(15),
        ],
      ],
      [
        "a later work order",
        [missing("WO-1"), order(1)],
        [closes(8, "WO-1"), answersNone(8, "WO-1"), wantsLanded(5)],
      ],
    ] as const;

    for (const [name, entries, problems] of cases) {
      assert.deepEqual(checkBook(book(...entries), rolesWithRetro, matrix, null), problems, name);
    }
  });

  test("landed Why names an earlier DONE closing that WO", () => {
    const otherTask = scriptWorkOrder(2, "engineer", "packets/task-4.md");
    const closesOther = { why: "DONE-2 closes WO-1 · tested on abc1234" };
    const cases = [
      [
        "DONE closes another work order",
        [SCRIPT_TASK, otherTask, SCRIPT_TASK_DONE, closure(2, "engineer", 2)],
        landedEntry(1, 1, closesOther),
        "line 28: DEC-1 (flow) Why: DONE-2 does not close WO-1 earlier in the book",
      ],
      [
        "DONE is later",
        [SCRIPT_TASK],
        `${landedEntry(1, 1)}\n\n${SCRIPT_TASK_DONE}`,
        "line 11: DEC-1 (flow) Why: DONE-1 does not close WO-1 earlier in the book",
      ],
      [
        "Why names no DONE",
        [SCRIPT_TASK, SCRIPT_TASK_DONE],
        landedEntry(1, 1, { why: "tested on abc1234" }),
        "line 17: DEC-1 (flow) Why: want 'DONE-j closes WO-1[ · …]'",
      ],
    ] as const;
    for (const [name, before, landed, message] of cases) {
      const text = book(...before, landed);

      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), [message], name);
    }
  });

  test("verdict names exactly the WO tasks", () => {
    const oneTask = "DEC-4; packets/task-3.md";
    const twoTasks = "DEC-4; packets/task-3.md; packets/task-4.md";
    const wanted = "Result: want 'Task n PASS|FAIL[, Task m PASS|FAIL][ · …]' naming exactly";
    const cases = [
      ["verdict for its task", oneTask, "Task 3 PASS · ok", []],
      ["verdict per task", twoTasks, "Task 3 PASS, Task 4 FAIL · AC-2 red", []],
      ["another task", oneTask, "Task 4 PASS", [`line 11: DONE-1 (qa-verifier) ${wanted} Task 3`]],
      ["no verdict", oneTask, "ok", [`line 11: DONE-1 (qa-verifier) ${wanted} Task 3`]],
      [
        "task beyond the WO",
        oneTask,
        "Task 3 PASS, Task 4 PASS",
        [`line 11: DONE-1 (qa-verifier) ${wanted} Task 3`],
      ],
      [
        "one task left out",
        twoTasks,
        "Task 3 PASS",
        [`line 11: DONE-1 (qa-verifier) ${wanted} Task 3, Task 4`],
      ],
    ] as const;
    for (const [name, read, outcome, problems] of cases) {
      const text = book(
        scriptWorkOrder(1, "qa-verifier", read),
        closure(1, "qa-verifier", 1, outcome),
      );

      assert.deepEqual(checkBook(text, ROLES, MATRIX, null), problems, name);
    }

    const handWritten = extended(
      handoff("architect", "code-reviewer", AFTER_HANDOFF_CUTOFF),
      closure(2, "code-reviewer", 2, "ok").replace("Next: none", "Next: WO-3"),
      workOrder(3, "code-reviewer", "architect", AFTER_HANDOFF_CUTOFF),
    );

    assert.deepEqual(checkBook(handWritten, ROLES, MATRIX, null), []);
  });

  test("script work order names its cause, tasks and verdicts", () => {
    const [review] = parseBook(
      book(scriptWorkOrder(1, "code-reviewer", "DEC-4, DEC-5; DONE-2; packets/task-3.md")),
    ).entries;
    assert.ok(review);

    assert.deepEqual(
      [causeOf(review), tasksOf(review), verdictsOf("Task 3 PASS, Task 4 FAIL · AC-2 red")],
      [
        "DEC-4",
        [3],
        new Map([
          [3, "PASS"],
          [4, "FAIL"],
        ]),
      ],
    );
    assert.equal(verdictsOf("Task 3 PASS, Task 3 FAIL"), null);
  });

  test("After waits until landed", () => {
    const waiting = `${workOrder(2, DISPATCHER_NAME, "engineer", AFTER_HANDOFF_CUTOFF)}\n- After: WO-1`;
    const plainWork = workOrder(1, DISPATCHER_NAME, "engineer", AFTER_HANDOFF_CUTOFF);
    const released = "WO-2 → engineer · Step 2";
    const integrated = [
      SCRIPT_TASK,
      waiting,
      SCRIPT_TASK_DONE,
      integrateWorkOrder(3, "flow/s-WO-1"),
      closure(2, "engineer", 3),
    ];
    const reintegratedAcrossForms = [
      scriptWorkOrder(1, "engineer", "packets/task-3.md; DEC-4", "flow/WO-1"),
      waiting,
      SCRIPT_TASK_DONE,
      integrateWorkOrder(3, "flow/WO-1"),
      closure(2, "engineer", 3),
      integrateWorkOrder(4, "flow/s-WO-3"),
      closure(3, "engineer", 4),
    ];
    const cases = [
      ["worktree work closed, not landed", [SCRIPT_TASK, waiting, SCRIPT_TASK_DONE], "idle"],
      [
        "worktree work landed",
        [SCRIPT_TASK, waiting, SCRIPT_TASK_DONE, landedEntry(1, 1)],
        released,
      ],
      ["plain work closed", [plainWork, waiting, SCRIPT_TASK_DONE], released],
      ["integrate work closed, not landed", integrated, "idle"],
      [
        "integrate work landed",
        [...integrated, landedEntry(1, 3, { why: "DONE-2 closes WO-3" })],
        released,
      ],
      [
        "integrate chain across branch forms landed",
        [...reintegratedAcrossForms, landedEntry(1, 4, { why: "DONE-3 closes WO-4" })],
        released,
      ],
      [
        "worktree work closed by a decision",
        [SCRIPT_TASK, waiting, closingDecision(1, 1)],
        released,
      ],
    ] as const;
    for (const [name, entries, expected] of cases) {
      assert.equal(nextOf(book(...entries)), expected, name);
    }
  });

  test("next none for flow routed role", () => {
    const alwaysHandsOff = "Next: none — engineer always hands off (handoffs.md)";
    const worktreeWork = extended(
      codeHandoff(`step 2 · ${PROJECT_LINE}`),
      closure(2, "engineer", 2),
    );
    const plainWork = book(
      workOrder(1, DISPATCHER_NAME, "engineer", AFTER_HANDOFF_CUTOFF),
      closure(1, "engineer", 1),
    );

    assert.deepEqual(checkBook(worktreeWork, ROLES, MATRIX, null), []);
    assert.deepEqual(checkBook(worktreeWork, ROLES, UNSCRIPTED_MATRIX, null), [
      `line 20: DONE-2 (engineer) ${alwaysHandsOff}`,
    ]);
    assert.deepEqual(checkBook(plainWork, ROLES, MATRIX, null), [
      `line 9: DONE-1 (engineer) ${alwaysHandsOff}`,
    ]);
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

const SKILL_DIR = join(import.meta.dirname, "..", "skills", "agentic-team-flow");
const BOOK_SCRIPT = join(SKILL_DIR, "scripts", "book.ts");
const FIXED_NOW = new Date(2026, 9, 1, 13, 0);
const PARALLEL_WRITERS = 6;
const BOUNDED_RUN_MS = 5_000;
const DIGEST_HEX_CHARS = 16;
const CHILD_TIMEOUT_MS = 60_000;
const PACKET_LIMIT_BYTES = 1_048_576;
const PACKET_CHECK_LIMIT_MS = 2_000;

type CliRun = readonly [number | null, string, string];

function printed(lines: readonly string[]): string {
  return lines.map((line) => `${line}\n`).join("");
}

function runCli(...args: readonly string[]): CliRun {
  const { io, outLines, errLines } = memoryIo(FIXED_NOW);
  const code = main(args, io);
  return [code, printed(outLines), printed(errLines)];
}

function spawned(script: string, args: readonly string[], timeoutMs?: number): CliRun {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    timeout: timeoutMs ?? CHILD_TIMEOUT_MS,
  });
  if (error) throw error;
  return [status, stdout, stderr];
}

function spawnedBook(...args: readonly string[]): CliRun {
  return spawned(BOOK_SCRIPT, args);
}

function newBookPath(): string {
  return join(tempDir(), "book.md");
}

function digestOf(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, DIGEST_HEX_CHARS);
}

const GATE_5 =
  "## WO-5 · 2026-10-01 12:50 · architect → user · Approve design\n" +
  "- Read: prd.md; DEC-1; Q-1\n" +
  "- Do: approve → planner · amend → architect\n" +
  "- Done when: DEC answers WO-5";

const HANDOVER_GATE_1 =
  "## WO-1 · 2026-10-01 10:00 · tech-writer → user · Accept handover\n" +
  "- Read: handover.md\n" +
  "- Do: approve → none · amend → tech-writer\n" +
  "- Done when: handover accepted or amended";

const UNKNOWN_METRICS =
  "relaunches by hand: unknown (no design gate approved yet)\n" +
  "critical + moderate gaps: unknown (no audit yet)\n" +
  "second QA FAILs: unknown (no QA verdict yet)\n";

const PLANNING_ROUTE = "WO-4 → architect · Plan export\n";

describe("CommandLineTest", () => {
  test("next refuses to route from an invalid book", () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(WO_1.replace("- Do: research.md\n", "")));

    assert.deepEqual(runCli("next", bookPath).slice(0, 2), [
      1,
      "line 4: WO-1 (dispatcher) missing field 'Do'\n",
    ]);
  });

  test("next prints the next action for a valid book", () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(...PLANNING));

    assert.deepEqual(runCli("next", bookPath).slice(0, 2), [0, PLANNING_ROUTE]);
  });

  test("next mark prints the stage line", () => {
    const fixtures = [
      [book(...PLANNING), "7", "design-1"],
      [book(WO_1.replace("→ researcher", "→ research-lead")), "1", "research"],
    ] as const;
    for (const [text, entries, stage] of fixtures) {
      const bookPath = newBookPath();
      writeFileSync(bookPath, text);
      const [, plain] = runCli("next", bookPath);

      assert.deepEqual(
        runCli("next", bookPath, "--mark").slice(0, 2),
        [0, `mark ${entries}:${digestOf(text)}\nstage ${stage}\n${plain}`],
        stage,
      );
    }
  });

  test("bad since token is usage error", () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(...PLANNING));
    const tokens = [
      "7",
      "7:XYZ",
      "-1:0123456789abcdef",
      "7:0123456789abcde",
      "7:0123456789abcdef0",
      `${"9".repeat(5000)}:0123456789abcdef`,
    ];
    for (const token of tokens) {
      assert.deepEqual(
        runCli("check", bookPath, `--since=${token}`),
        [2, "", `bad --since token ${token}: want N:16-hex\n`],
        token.slice(0, 20),
      );
    }
  });

  test("check confirms a valid book", () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(...PLANNING));

    assert.deepEqual(runCli("check", bookPath).slice(0, 2), [0, "ok\n"]);
  });

  test("check reports packet owner and bars outside roster and bars", () => {
    const bookPath = newBookPath();
    const packets = join(dirname(bookPath), "packets");
    mkdirSync(packets);
    writeFileSync(join(packets, "task-1.md"), "# Task 1\n- Owner: nobody\n- Bars: none\n");
    writeFileSync(join(packets, "task-2.md"), "# Task 2\nOwner: engineer\nBars: python, cobol\n");
    writeFileSync(join(packets, "task-3.md"), "# Task 3\n- Owner: analyst\n- Bars: none\n");
    writeFileSync(bookPath, book(...PLANNING));

    assert.deepEqual(runCli("check", bookPath).slice(0, 2), [
      1,
      "packets/task-1.md: unknown owner nobody\npackets/task-2.md: unknown bar cobol\n",
    ]);
  });

  test("eighty packets load", () => {
    const bookPath = newBookPath();
    const packets = join(dirname(bookPath), "packets");
    mkdirSync(packets);
    for (let number = 1; number <= 80; number += 1) {
      writeFileSync(join(packets, `task-${number}.md`), "- Owner: engineer\n- Bars: none\n");
    }
    writeFileSync(bookPath, book(...PLANNING));

    assert.deepEqual(runCli("check", bookPath), [0, "ok\n", ""]);
    assert.equal(runCli("next", bookPath, "--mark")[0], 0);
    assert.equal(runCli("status", bookPath)[0], 0);
  });

  test("packet that is no plain file is a problem", () => {
    const bookPath = newBookPath();
    const packets = join(dirname(bookPath), "packets");
    const outside = join(dirname(bookPath), "outside.md");
    mkdirSync(packets);
    writeFileSync(outside, "- Owner: engineer\n- Bars: none\n");
    symlinkSync(outside, join(packets, "task-1.md"));
    execFileSync("mkfifo", [join(packets, "task-2.md")]);
    writeFileSync(join(packets, "task-3.md"), "x".repeat(PACKET_LIMIT_BYTES + 1));
    writeFileSync(join(packets, "task-4.md"), "x".repeat(PACKET_LIMIT_BYTES));
    writeFileSync(join(packets, "task-5.md"), Buffer.from([0xff, 0xfe]));
    writeFileSync(join(packets, "task-6.md"), "- Owner: nobody\n- Bars: none\n");
    writeFileSync(bookPath, book(...PLANNING));

    assert.deepEqual(spawned(BOOK_SCRIPT, ["check", bookPath], PACKET_CHECK_LIMIT_MS), [
      1,
      "packets/task-1.md: unreadable (ELOOP)\n" +
        "packets/task-2.md: unreadable (not-regular)\n" +
        "packets/task-3.md: unreadable (too-large)\n" +
        "packets/task-5.md: unreadable (not-utf8)\n" +
        "packets/task-6.md: unknown owner nobody\n",
      "",
    ]);
    assert.deepEqual(spawned(BOOK_SCRIPT, ["next", bookPath], PACKET_CHECK_LIMIT_MS), [
      0,
      PLANNING_ROUTE,
      "",
    ]);
  });

  test("broken matrix is plugin defect", () => {
    const copy = join(tempDir(), "agentic-team-flow");
    cpSync(SKILL_DIR, copy, { recursive: true });
    const handoverRow = "| user | approve | handover gate | — | none | — |";
    const handoffsPath = join(copy, "references", "handoffs.md");
    writeFileSync(
      handoffsPath,
      readFileSync(handoffsPath, "utf8").replace(handoverRow, handoverRow.slice(0, -4)),
    );
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(...PLANNING));

    assert.deepEqual(spawned(join(copy, "scripts", "book.ts"), ["check", bookPath]), [
      2,
      "",
      "handoffs.md: line 33: wrong cell count 5\n",
    ]);
  });

  test("ids works while an agent is mid write", () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(WO_1, DONE_1.replace("Next: none", "Next: WO-2")));

    assert.deepEqual(runCli("ids", bookPath).slice(0, 2), [0, "WO-2 Q-1 DEC-1 DONE-2\n"]);
  });

  test("show expands a gate into summaries decisions and questions", () => {
    const bookPath = newBookPath();
    writeFileSync(
      join(dirname(bookPath), "prd.md"),
      "# PRD\n\n## Summary\n\nFR-1 export CSV\nFR-2 rate limit\n\n## Stories\nUS-1 long\n",
    );
    writeFileSync(bookPath, book(...PLANNING, GATE_5, Q_1));

    const expansion = "prd.md:\nFR-1 export CSV\nFR-2 rate limit\nDEC-1: TD approved as written\n";
    assert.deepEqual(runCli("show", bookPath, "WO-5").slice(0, 2), [
      0,
      `${GATE_5}\n${expansion}${Q_1}\n`,
    ]);
  });

  test("show names gate references it cannot show", () => {
    const bookPath = newBookPath();
    writeFileSync(join(dirname(bookPath), "plan.md"), "# Plan\n## Tasks\n- Task 1\n");
    const gate = GATE_5.replace("prd.md; DEC-1; Q-1", "plan.md, td.md; DEC-9");
    writeFileSync(bookPath, book(...PLANNING, gate));

    const problems = "plan.md: no ## Summary\ntd.md: missing\nDEC-9: not in book\n";
    assert.deepEqual(runCli("show", bookPath, "WO-5").slice(0, 2), [1, `${gate}\n${problems}`]);
  });

  test("show lists deferred commands last on a handover gate", () => {
    const bookPath = newBookPath();
    const flowDir = dirname(bookPath);
    writeFileSync(join(flowDir, "handover.md"), "# Handover\n\n## Summary\n\nDocs done\n");
    writeFileSync(bookPath, book(HANDOVER_GATE_1));
    const gate = `${HANDOVER_GATE_1}\nhandover.md:\nDocs done\n${UNKNOWN_METRICS}`;

    assert.deepEqual(runCli("show", bookPath, "WO-1"), [0, `${gate}deferred: none\n`, ""]);

    const at = Math.floor(FIXED_NOW.getTime() / 1_000);
    const commands = ["git clean -fd", "rm -rf build"];
    for (const command of commands) {
      recordDeferred(flowDir, { command, cwd: flowDir, role: "engineer", workOrder: "WO-7", at });
    }
    const entries = commands
      .map(
        (command) =>
          `deferred ${recordKey(command, flowDir)} · ${JSON.stringify(command)}` +
          ` · in ${JSON.stringify(flowDir)} · engineer · WO-7 · ${FIXED_STAMP}\n`,
      )
      .sort()
      .join("");
    assert.deepEqual(runCli("show", bookPath, "WO-1"), [
      0,
      `${gate}deferred: 2 entries\n${entries}`,
      "",
    ]);
  });

  test("show keeps its exit code and problems ahead of the deferred lines", () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(HANDOVER_GATE_1));

    assert.deepEqual(runCli("show", bookPath, "WO-1"), [
      1,
      `${HANDOVER_GATE_1}\nhandover.md: missing\n${UNKNOWN_METRICS}deferred: none\n`,
      "",
    ]);
  });

  test("show rejects an id the book does not have", () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(...PLANNING));

    assert.deepEqual(runCli("show", bookPath, "WO-9"), [2, "", "WO-9 not in book\n"]);
  });

  test("add appends entry with next id and current time", () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(...PLANNING));

    const [code, out] = runCli(
      "add",
      bookPath,
      "WO",
      "--author",
      "dispatcher",
      "--to",
      "architect",
      "--title",
      "Export docs",
      "--field",
      "Read: technical-design.md",
      "--field",
      "Do: docs",
      "--field",
      "Done when: README covers export",
    );

    const added =
      "## WO-5 · 2026-10-01 13:00 · dispatcher → architect · Export docs\n" +
      "- Read: technical-design.md\n" +
      "- Do: docs\n" +
      "- Done when: README covers export";
    assert.deepEqual(
      [code, out, readFileSync(bookPath, "utf8")],
      [0, "WO-5\n", book(...PLANNING, added)],
    );
  });

  test("add leaves book untouched when the entry is invalid", () => {
    const bookPath = newBookPath();
    const original = book(...PLANNING);
    writeFileSync(bookPath, original);

    const [code, out] = runCli(
      "add",
      bookPath,
      "DEC",
      "--author",
      "dispatcher",
      "--title",
      "Baseline",
      "--field",
      "Decision: baseline none",
    );

    assert.deepEqual([code, readFileSync(bookPath, "utf8")], [1, original]);
    assert.ok(out.includes("DEC-2 (dispatcher) missing field 'Why'"), out);
  });

  test("book add authored flow refused", () => {
    const bookPath = newBookPath();
    const original = book(...PLANNING);
    writeFileSync(bookPath, original);

    const landing = [
      "Decision: landed WO-1 · abc1234 (ff) · tasks 1 · tests green",
      "Why: DONE-1 closes WO-1",
      "By: flow",
      "Answers: none",
    ];
    const smuggledEntry =
      `Done when: README covers export\n\n## DEC-2 · ${FIXED_STAMP} · flow · Landed WO-1\n` +
      landing.map((field) => `- ${field}`).join("\n");
    const cases = [
      [
        "author option",
        ["DEC", "--author", "flow", "--title", "Landed WO-1"],
        landing.flatMap((field) => ["--field", field]),
      ],
      [
        "entry smuggled in a field",
        ["WO", "--author", "dispatcher", "--to", "architect", "--title", "Export docs"],
        ["--field", "Read: technical-design.md", "--field", "Do: docs", "--field", smuggledEntry],
      ],
    ] as const;
    for (const [name, entry, fields] of cases) {
      const result = runCli("add", bookPath, ...entry, ...fields);

      assert.deepEqual(
        [result, readFileSync(bookPath, "utf8")],
        [[1, "author flow is reserved for the script\n", ""], original],
        name,
      );
    }
  });

  test("parallel adds each get their own number", async () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(...PLANNING));
    const decision = [
      ...["--author", "cto", "--title", "Parallel"],
      ...["--field", "Decision: x", "--field", "Why: y"],
      ...["--field", "By: cto", "--field", "Answers: none"],
    ];

    const writers = Array.from({ length: PARALLEL_WRITERS }, () =>
      execFileAsync(process.execPath, [BOOK_SCRIPT, "add", bookPath, "DEC", ...decision], {
        encoding: "utf8",
        timeout: CHILD_TIMEOUT_MS,
      }),
    );
    const printedIds = new Set((await Promise.all(writers)).map(({ stdout }) => stdout));

    assert.deepEqual(
      printedIds,
      new Set(Array.from({ length: PARALLEL_WRITERS }, (_, index) => `DEC-${index + 2}\n`)),
    );
    assert.deepEqual(runCli("check", bookPath).slice(0, 2), [0, "ok\n"]);
  });

  test("directive appends the answer verbatim to the brief", () => {
    const bookPath = newBookPath();
    const brief = join(dirname(bookPath), "brief.md");
    const briefText =
      "# Brief — export\n## Request (2026-10-01, verbatim)\nExport CSV\n" +
      "## User directives (appended verbatim: {date} · {Q or WO id} · {answer})\n\n" +
      "- 2026-10-01 · intake · one plan\n";
    writeFileSync(brief, briefText);
    writeFileSync(bookPath, book(...PLANNING));

    const [code, out] = runCli("directive", bookPath, "Q-1", "B, per workspace");

    assert.deepEqual(
      [code, out, readFileSync(brief, "utf8")],
      [0, "ok\n", `${briefText}- 2026-10-01 · Q-1 · B, per workspace\n`],
    );
  });

  test("missing book is a usage error not a crash", () => {
    const bookPath = newBookPath();

    assert.deepEqual(runCli("next", bookPath), [2, "", `book not found: ${bookPath}\n`]);
  });

  test("runs as a script", () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(...PLANNING));

    assert.deepEqual(spawnedBook("next", bookPath).slice(0, 2), [0, PLANNING_ROUTE]);
  });
});

const IDLE_HISTORY = [SCRIPT_TASK, SCRIPT_TASK_DONE, landedEntry(1, 1)] as const;
const STALL_ORDER =
  `## WO-2 · ${AFTER_HANDOFF_CUTOFF} 12:02 · flow → cto · Stalled flow\n` +
  "- Read: DEC-1\n" +
  "- Do: name the missing step\n" +
  "- Done when: owner WO or Next none";
const CHECK_OK: CliRun = [0, "ok\n", ""];

function checkedBook(...entries: readonly string[]): CliRun {
  const bookPath = newBookPath();
  writeFileSync(bookPath, book(...entries));
  return runCli("check", bookPath);
}

describe("StallRoutingTest", () => {
  test("flow diagnostic wo to cto passes the rules", () => {
    assert.deepEqual(checkedBook(...IDLE_HISTORY, STALL_ORDER), CHECK_OK);
  });

  test("cto answers a stalled flow with the owner's wo", () => {
    const answered = closure(2, "cto", 2).replace("Next: none", "Next: WO-3");
    for (const owner of ["engineer", "git-manager"]) {
      const ownerOrder = workOrder(3, "cto", owner, AFTER_HANDOFF_CUTOFF);

      assert.deepEqual(
        checkedBook(...IDLE_HISTORY, STALL_ORDER, answered, ownerOrder),
        CHECK_OK,
        owner,
      );
    }
  });

  test("cto closes a stalled flow with next none", () => {
    const nothingMissing = [...IDLE_HISTORY, STALL_ORDER, closure(2, "cto", 2)];
    const plainWork = [
      workOrder(3, DISPATCHER_NAME, "engineer", AFTER_HANDOFF_CUTOFF),
      closure(3, "engineer", 3),
    ];

    assert.deepEqual(checkedBook(...nothingMissing), CHECK_OK);
    assert.deepEqual(checkedBook(...nothingMissing, ...plainWork).slice(0, 2), [
      1,
      "line 37: DONE-3 (engineer) Next: none — engineer always hands off (handoffs.md)\n",
    ]);
  });

  test("idle and steered are known outcomes", () => {
    const copy = join(tempDir(), "agentic-team-flow");
    cpSync(SKILL_DIR, copy, { recursive: true });
    const handoffsPath = join(copy, "references", "handoffs.md");
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(...PLANNING));
    const checkCopy = () => spawned(join(copy, "scripts", "book.ts"), ["check", bookPath]);

    assert.deepEqual(checkCopy(), CHECK_OK);

    const rows = readFileSync(handoffsPath, "utf8");
    for (const outcome of ["idle", "steered"]) {
      const rowStart = `| flow | ${outcome} |`;
      const rowLine = rows.split("\n").findIndex((row) => row.startsWith(rowStart)) + 1;
      writeFileSync(handoffsPath, rows.replace(rowStart, `| flow | ${outcome}x |`));

      assert.deepEqual(checkCopy(), [
        2,
        "",
        `handoffs.md: line ${rowLine}: unknown outcome ${outcome}x\n`,
      ]);
    }
  });
});

const DESIGN = "technical-design.md";
const PASSING_REVIEW = "TD PASS · facts 12, wrong 0";
const FAILING_REVIEW = "TD FAIL · facts 12, wrong 1 · td-review.md";
const NO_GAPS = "critical none · moderate none · minor 0";
const DESIGN_REVIEW_WANTED = "Result: want 'TD PASS|FAIL · facts {n}, wrong {m}[ · …]'";
const AUDIT_WANTED = "Result: want 'critical {G1,G2|none} · moderate {G3|none} · minor {n}[ · …]'";
const GAP_QA_WANTED = "Result: want 'Gap Gn PASS|FAIL[, Gap Gm PASS|FAIL][ · …]'";

interface Hop {
  readonly to: string;
  readonly by?: string;
  readonly read?: string;
  readonly result?: string;
  readonly staysOpen?: boolean;
}

function routed(number: number, author: string, assignee: string, read = "brief.md"): string {
  return workOrder(number, author, assignee, AFTER_HANDOFF_CUTOFF).replace(
    "- Read: plan.md",
    `- Read: ${read}`,
  );
}

function handed(
  number: number,
  author: string,
  closed: number,
  next: string,
  outcome?: string,
): string {
  return closure(number, author, closed, outcome).replace("Next: none", `Next: ${next}`);
}

function gateAnswer(number: number, gate: number, verdict: string): string {
  return (
    `## DEC-${number} · ${AFTER_HANDOFF_CUTOFF} 10:${twoDigits(number)} · dispatcher · Gate\n` +
    `- Decision: ${verdict}\n` +
    "- Why: gate read\n" +
    "- By: user\n" +
    `- Answers: WO-${gate}`
  );
}

function hopEntries(hops: readonly Hop[]): readonly string[] {
  const entries: string[] = [];
  let results = 0;
  let answers = 0;
  for (const [index, hop] of hops.entries()) {
    const number = index + 1;
    const author = hop.by ?? hops[index - 1]?.to ?? DISPATCHER_NAME;
    const next = hops[index + 1];
    entries.push(routed(number, author, hop.to, hop.read));
    if (next === undefined || hop.staysOpen) continue;
    if (hop.to === "user") {
      answers += 1;
      entries.push(gateAnswer(answers, number, hop.result ?? "approved"));
      continue;
    }
    results += 1;
    const handedOn = next.by === undefined ? `WO-${number + 1}` : "none";
    entries.push(handed(results, hop.to, number, handedOn, hop.result));
  }
  return entries;
}

function problemsOf(entries: readonly string[]): readonly string[] {
  const [code, out] = checkedBook(...entries);
  const problems = out === "ok\n" ? [] : out.trimEnd().split("\n");
  assert.equal(code, problems.length === 0 ? 0 : 1);
  return problems.map((line) => line.replace(/^line \d+: /u, ""));
}

function unreviewed(entry: string): string {
  return `${entry} planner needs a passed TD review`;
}

const TO_ARCHITECT: Hop = { to: "architect" };
const TO_PLANNER: Hop = { to: "planner" };
const REVIEW_PASSED: Hop = { to: "code-reviewer", read: DESIGN, result: PASSING_REVIEW };
const REVIEW_FAILED: Hop = { ...REVIEW_PASSED, result: FAILING_REVIEW };
const PLAN_GATE: Hop = { to: "user", read: "plan.md" };
const STEERED_CTO: Hop = { to: "cto", by: "flow" };
const PLANNED: readonly Hop[] = [TO_ARCHITECT, REVIEW_PASSED, TO_PLANNER, PLAN_GATE];

describe("DesignReviewTest", () => {
  test("planner waits for a passed design review", () => {
    const reReview = { ...REVIEW_PASSED, read: "td-review.md §Changes; technical-design-M2.md" };
    const cases: readonly (readonly [string, readonly Hop[], readonly string[]])[] = [
      ["no review", [TO_ARCHITECT, TO_PLANNER], [unreviewed("WO-2 (architect)")]],
      ["review passed", [TO_ARCHITECT, REVIEW_PASSED, TO_PLANNER], []],
      [
        "review failed",
        [TO_ARCHITECT, REVIEW_FAILED, TO_PLANNER],
        [unreviewed("WO-3 (code-reviewer)")],
      ],
      [
        "fixed design passes its re-review",
        [TO_ARCHITECT, REVIEW_FAILED, TO_ARCHITECT, reReview, TO_PLANNER],
        [],
      ],
      [
        "review withdrawn",
        [TO_ARCHITECT, { ...REVIEW_PASSED, staysOpen: true }, STEERED_CTO, TO_PLANNER],
        [unreviewed("WO-4 (cto)")],
      ],
      ["simplified flow", [TO_PLANNER], []],
      [
        "dispatcher skips the review",
        [
          TO_ARCHITECT,
          { ...REVIEW_PASSED, staysOpen: true },
          { ...TO_PLANNER, by: DISPATCHER_NAME },
        ],
        [unreviewed("WO-3 (dispatcher)")],
      ],
      [
        "next milestone design in one work order",
        [
          ...PLANNED,
          { to: "compliance-auditor", by: "flow", result: NO_GAPS },
          TO_ARCHITECT,
          TO_PLANNER,
        ],
        [unreviewed("WO-7 (architect)")],
      ],
    ];
    for (const [name, hops, problems] of cases) {
      assert.deepEqual(problemsOf(hopEntries(hops)), problems, name);
    }
  });

  test("design review result names its facts", () => {
    const cases = [
      ["no shape", "ok", [`DONE-2 (code-reviewer) ${DESIGN_REVIEW_WANTED}`]],
      ["fail without facts", "TD FAIL · facts 0, wrong 0", []],
      [
        "wrong facts",
        "TD PASS · facts 12, wrong 2",
        ["DONE-2 (code-reviewer) Result: TD PASS needs facts above 0 and wrong 0"],
      ],
      [
        "no facts",
        "TD PASS · facts 0, wrong 0",
        ["DONE-2 (code-reviewer) Result: TD PASS needs facts above 0 and wrong 0"],
      ],
    ] as const;
    for (const [name, outcome, problems] of cases) {
      const hops = [TO_ARCHITECT, { ...REVIEW_PASSED, result: outcome }, TO_ARCHITECT];

      assert.deepEqual(problemsOf(hopEntries(hops)), problems, name);
    }
  });

  test("a rewritten design needs a new review", () => {
    const amendedGate = { ...PLAN_GATE, result: "amend: rework the store" };
    const amended = [
      ...PLANNED.slice(0, 3),
      amendedGate,
      { ...TO_ARCHITECT, by: DISPATCHER_NAME },
    ] as const;
    const cases: readonly (readonly [string, readonly Hop[], readonly string[]])[] = [
      ["gate amended", [...amended, TO_PLANNER], [unreviewed("WO-6 (architect)")]],
      ["gate amended, reviewed again", [...amended, REVIEW_PASSED, TO_PLANNER], []],
      [
        "steering reaches the architect",
        [...PLANNED, STEERED_CTO, TO_ARCHITECT, TO_PLANNER],
        [unreviewed("WO-7 (architect)")],
      ],
      [
        "steering reaches the architect through research",
        [
          ...PLANNED,
          STEERED_CTO,
          { to: "research-lead" },
          { to: "research-synthesizer" },
          TO_ARCHITECT,
          TO_PLANNER,
        ],
        [unreviewed("WO-9 (architect)")],
      ],
      [
        "document defect found while building",
        [...PLANNED, { to: "engineer", by: DISPATCHER_NAME }, TO_ARCHITECT, TO_PLANNER],
        [],
      ],
      [
        "document defect fix fails its review",
        [
          ...PLANNED,
          { to: "engineer", by: DISPATCHER_NAME },
          TO_ARCHITECT,
          REVIEW_FAILED,
          TO_PLANNER,
        ],
        [unreviewed("WO-8 (code-reviewer)")],
      ],
    ];
    for (const [name, hops, problems] of cases) {
      assert.deepEqual(problemsOf(hopEntries(hops)), problems, name);
    }
  });

  test("a review opened before the rewrite clears nothing", () => {
    const rewrittenUnderReview = [
      routed(1, DISPATCHER_NAME, "architect"),
      handed(1, "architect", 1, "WO-2"),
      routed(2, "architect", "code-reviewer", DESIGN),
      routed(3, DISPATCHER_NAME, "architect"),
    ];
    const latePass = [
      handed(2, "code-reviewer", 2, "WO-4", PASSING_REVIEW),
      routed(4, "code-reviewer", "planner"),
    ];
    const newPass = [
      handed(2, "architect", 3, "WO-4"),
      routed(4, "architect", "code-reviewer", DESIGN),
      handed(3, "code-reviewer", 4, "WO-5", PASSING_REVIEW),
      routed(5, "code-reviewer", "planner"),
    ];

    assert.deepEqual(problemsOf([...rewrittenUnderReview, ...latePass]), [
      unreviewed("WO-4 (code-reviewer)"),
    ]);
    assert.deepEqual(problemsOf([...rewrittenUnderReview, ...newPass]), []);
  });

  test("diff review reading the design keeps the task shape", () => {
    for (const read of [`plan-M2.md; ${DESIGN}`, `packets/task-3.md; ${DESIGN}`]) {
      const entries = [
        routed(1, "flow", "cto"),
        handed(1, "cto", 1, "WO-2"),
        routed(2, "cto", "code-reviewer", read),
        handed(2, "code-reviewer", 2, "WO-3", "Task 3 FAIL"),
        routed(3, "code-reviewer", "architect"),
      ];

      assert.deepEqual(problemsOf(entries), [], read);
    }
  });
});

describe("AuditResultTest", () => {
  test("audit result names its gaps", () => {
    const wanted = [`DONE-1 (compliance-auditor) ${AUDIT_WANTED}`];
    const cases = [
      ["gaps", "critical G1,G4 · moderate G2 · minor 3 · compliance-audit.md", []],
      ["no gaps", NO_GAPS, []],
      ["missing part", "critical none · minor 3", wanted],
      ["same gap twice", "critical G1 · moderate G2,G1 · minor 0", wanted],
      ["bare none", "none", wanted],
    ] as const;
    for (const [name, outcome, problems] of cases) {
      const entries = [
        routed(1, DISPATCHER_NAME, "compliance-auditor"),
        handed(1, "compliance-auditor", 1, "WO-2", outcome),
        routed(2, "compliance-auditor", "git-manager"),
      ];

      assert.deepEqual(problemsOf(entries), problems, name);
    }
  });

  test("results parse into counts, gaps and verdicts", () => {
    assert.deepEqual(designReviewOf("TD FAIL · facts 12, wrong 3 · td-review.md"), {
      verdict: "FAIL",
      facts: 12,
      wrong: 3,
    });
    assert.deepEqual(auditGapsOf("critical G1,G4 · moderate none · minor 3"), {
      critical: ["G1", "G4"],
      moderate: [],
      minor: 3,
    });
    assert.deepEqual(
      gapVerdictsOf("Gap G1 PASS, Gap G12 FAIL · AC-2 red"),
      new Map([
        ["G1", "PASS"],
        ["G12", "FAIL"],
      ]),
    );
  });

  test("next milestone waits for closed gaps", () => {
    const cases = [
      ["moderate gap", "product-analyst", "critical none · moderate G2 · minor 0", "G2"],
      ["critical and moderate", "architect", "critical G1 · moderate G2,G3 · minor 0", "G1,G2,G3"],
      ["minor only", "product-analyst", "critical none · moderate none · minor 3", null],
    ] as const;
    for (const [name, owner, outcome, open] of cases) {
      const entries = [
        routed(1, DISPATCHER_NAME, "compliance-auditor"),
        handed(1, "compliance-auditor", 1, "WO-2", outcome),
        routed(2, "compliance-auditor", owner),
      ];
      const problems =
        open === null
          ? []
          : [`WO-2 (compliance-auditor) next milestone while gaps are open: ${open}`];

      assert.deepEqual(problemsOf(entries), problems, name);
    }
  });

  test("gap QA result names its gaps", () => {
    const audit = "DEC-4; compliance-audit-M1.md §Gaps";
    const withPacket = "packets/task-3.md; compliance-audit-M1.md";
    const wanted = [`DONE-2 (qa-verifier) ${GAP_QA_WANTED}`];
    const cases = [
      ["verdict per gap", audit, "Gap G1 PASS, Gap G2 FAIL · AC-2 red", []],
      ["single audit", "compliance-audit.md", "ok", wanted],
      ["no verdict", audit, "ok", wanted],
      ["same gap twice", audit, "Gap G1 PASS, Gap G1 FAIL", wanted],
      ["task packet", withPacket, "Task 3 PASS", []],
    ] as const;
    for (const [name, read, outcome, problems] of cases) {
      const entries = [
        routed(1, DISPATCHER_NAME, "git-manager"),
        handed(1, "git-manager", 1, "WO-2"),
        scriptWorkOrder(2, "qa-verifier", read).replace("· flow →", "· git-manager →"),
        closure(2, "qa-verifier", 2, outcome),
      ];

      assert.deepEqual(problemsOf(entries), problems, name);
    }
  });
});

function steeringOrder(number: number, author = "flow"): string {
  return (
    `## WO-${number} · ${AFTER_HANDOFF_CUTOFF} 09:${twoDigits(number)} · ${author} → cto · Steering\n` +
    "- Read: brief.md §User directives queue-1..queue-1; book.md\n" +
    "- Do: apply steering queue 1-1\n" +
    "- Done when: each steering line applied or answered in DONE"
  );
}

interface WithdrawalFields {
  readonly author?: string;
  readonly by?: string;
  readonly decision?: string;
}

function withdrawal(answers: string, fields: WithdrawalFields = {}): string {
  const { author = "cto", by = author, decision = "withdrawn · steering WO-3" } = fields;
  return (
    `## DEC-1 · ${AFTER_HANDOFF_CUTOFF} 09:50 · ${author} · Superseded work withdrawn\n` +
    `- Decision: ${decision}\n` +
    "- Why: brief.md queue-1\n" +
    `- By: ${by}\n` +
    `- Answers: ${answers}`
  );
}

const SUPERSEDED_WORK = workOrder(1, DISPATCHER_NAME, "researcher", AFTER_HANDOFF_CUTOFF);
const KEPT_WORK = workOrder(2, DISPATCHER_NAME, "engineer", AFTER_HANDOFF_CUTOFF);
const STEERED = [SUPERSEDED_WORK, KEPT_WORK, steeringOrder(3)] as const;

describe("SteeringTest", () => {
  test("open steering runs alone", () => {
    const blocksSteering = questionToUser("WO-3", { author: "cto" });
    const blocksOtherWork = questionToUser("WO-1").replace("## Q-1", "## Q-2");
    const steeringRoute = "WO-3 → cto · Steering";
    const cases = [
      ["steering hides other work", STEERED, steeringRoute],
      [
        "only the question blocking steering",
        [...STEERED, blocksSteering, blocksOtherWork],
        "Q-1 → user · Admin greeting · blocks WO-3",
      ],
      [
        "answered steering resumes",
        [...STEERED, blocksSteering, userAnswer("Q-1")],
        `${steeringRoute} · resume: Q-1 answered by DEC-1`,
      ],
      ["earlier steering first", [...STEERED, steeringOrder(4)], steeringRoute],
      [
        "closed steering releases the list",
        [...STEERED, closure(1, "cto", 3)],
        "WO-1 → researcher · Step 1\nWO-2 → engineer · Step 2",
      ],
    ] as const;
    for (const [name, entries, routed] of cases) {
      assert.equal(nextOf(book(...entries)), routed, name);
    }
  });

  test("cto withdraws superseded work", () => {
    const bookPath = newBookPath();
    writeFileSync(
      bookPath,
      book(
        workOrder(1, DISPATCHER_NAME, "planner", AFTER_HANDOFF_CUTOFF),
        result("planner", "WO-2", AFTER_HANDOFF_CUTOFF),
        workOrder(2, "planner", "user", AFTER_HANDOFF_CUTOFF),
        workOrder(3, DISPATCHER_NAME, "engineer", AFTER_HANDOFF_CUTOFF),
        questionToUser("WO-3", { author: "engineer" }),
        workOrder(4, DISPATCHER_NAME, "engineer", AFTER_HANDOFF_CUTOFF),
        steeringOrder(5),
        withdrawal("WO-2, WO-3, Q-1", { decision: "withdrawn · steering WO-5" }),
        closure(2, "cto", 5),
      ),
    );

    assert.deepEqual(runCli("check", bookPath), CHECK_OK);
    assert.deepEqual(runCli("next", bookPath), [0, "WO-4 → engineer · Step 4\n", ""]);
  });

  test("waiters are released", () => {
    const bookPath = newBookPath();
    const waiter = `${KEPT_WORK}\n- After: WO-1`;
    writeFileSync(
      bookPath,
      book(SUPERSEDED_WORK, waiter, steeringOrder(3), withdrawal("WO-1"), closure(1, "cto", 3)),
    );

    assert.deepEqual(runCli("next", bookPath), [0, "WO-2 → engineer · Step 2\n", ""]);
  });

  test("withdrawal is refused", () => {
    const onlyDispatcherCloses = "Answers: WO-1 — only dispatcher decisions close work orders";
    const notOpenSteering = "Decision: WO-3 is not an open Steering work order of the flow";
    const cases = [
      [
        "author engineer",
        [...STEERED, withdrawal("WO-1", { author: "engineer" })],
        [`line 23: DEC-1 (engineer) ${onlyDispatcherCloses}`],
      ],
      [
        "by another role",
        [...STEERED, withdrawal("WO-1", { by: "architect" })],
        [
          "line 22: DEC-1 (cto) By: architect; a role decides only as itself",
          `line 23: DEC-1 (cto) ${onlyDispatcherCloses}`,
        ],
      ],
      [
        "text after the decision form",
        [...STEERED, withdrawal("WO-1", { decision: "withdrawn · steering WO-3 · partly" })],
        [`line 23: DEC-1 (cto) ${onlyDispatcherCloses}`],
      ],
      [
        "steering closed earlier",
        [...STEERED, closure(1, "cto", 3), withdrawal("WO-1")],
        [`line 26: DEC-1 (cto) ${notOpenSteering}`],
      ],
      [
        "steering title by another author",
        [SUPERSEDED_WORK, KEPT_WORK, steeringOrder(3, DISPATCHER_NAME), withdrawal("WO-1")],
        [`line 20: DEC-1 (cto) ${notOpenSteering}`],
      ],
      [
        "target closed earlier",
        [...STEERED, closure(1, "researcher", 1), withdrawal("WO-1")],
        ["line 25: DEC-1 (cto) WO-1 already resolved by DONE-1"],
      ],
      [
        "another steering as target",
        [...STEERED, steeringOrder(4), withdrawal("WO-4")],
        [
          "line 28: DEC-1 (cto) Answers: WO-4 is a Steering work order; it closes only by its own DONE",
        ],
      ],
      [
        "question that also blocks kept work",
        [...STEERED, questionToUser("WO-1, WO-2"), withdrawal("WO-1, Q-1")],
        ["line 29: DEC-1 (cto) Answers: Q-1 blocks WO-2, which this decision does not withdraw"],
      ],
      [
        "unknown target",
        [...STEERED, withdrawal("WO-9")],
        ["line 23: DEC-1 (cto) Answers: WO-9 not found"],
      ],
      [
        "target written later",
        [
          ...STEERED,
          withdrawal("WO-4"),
          workOrder(4, DISPATCHER_NAME, "engineer", AFTER_HANDOFF_CUTOFF),
        ],
        ["line 23: DEC-1 (cto) Answers: WO-4 is not an earlier entry"],
      ],
      [
        "no target",
        [...STEERED, withdrawal("none")],
        ["line 23: DEC-1 (cto) Answers: none; a withdrawal names the work it withdraws"],
      ],
    ] as const;
    for (const [name, entries, problems] of cases) {
      assert.deepEqual(checkedBook(...entries), [1, printed(problems), ""], name);
    }
  });
});

const PENDING_QUEUE: readonly QueueEntry[] = [
  { seq: 1, kind: "steer", text: "drop the export", at: 1_790_000_000 },
];
const QUEUE_APPLIED = landedEntry(1, 1, {
  decision: "queue 1-1 · steer 1 · running",
  why: "queue.json, steering verbatim in brief.md",
});
const HELD: CliRun = [0, "hold · queue 1 waiting\n", ""];
const BROKEN_BOOK = book(WO_1.replace("- Do: research.md\n", ""));

function queuedBook(text: string): string {
  const bookPath = newBookPath();
  writeFileSync(bookPath, text);
  writeQueue(dirname(bookPath), PENDING_QUEUE);
  return bookPath;
}

function corruptQueueBeside(bookPath: string): void {
  writeFileSync(join(dirname(bookPath), QUEUE_NAME), "garbage");
}

describe("QueueHoldTest", () => {
  test("next mark prints the hold line third", () => {
    const text = book(...PLANNING);
    const head = `mark 7:${digestOf(text)}\nstage design-1\n`;
    const bookPath = queuedBook(text);

    assert.deepEqual(runCli("next", bookPath, "--mark"), [
      0,
      `${head}hold · queue 1 waiting\n${PLANNING_ROUTE}`,
      "",
    ]);
    assert.deepEqual(runCli("next", bookPath), [0, PLANNING_ROUTE, ""]);

    corruptQueueBeside(bookPath);

    assert.deepEqual(runCli("next", bookPath, "--mark"), [
      0,
      `${head}hold · queue unreadable (corrupt)\n${PLANNING_ROUTE}`,
      "",
    ]);
  });

  test("next mark prints no hold line for applied entries", () => {
    const text = book(SUPERSEDED_WORK, QUEUE_APPLIED);

    assert.deepEqual(runCli("next", queuedBook(text), "--mark"), [
      0,
      `mark 2:${digestOf(text)}\nstage design-1\nWO-1 → researcher · Step 1\n`,
      "",
    ]);
  });

  test("check start holds before judging", () => {
    const stoppedPath = queuedBook(book(...PLANNING));
    writeFileSync(join(dirname(stoppedPath), "run-stop"), MALFORMED_RUN_STOP);

    assert.deepEqual(runCli("check", queuedBook(book(...PLANNING)), "--start"), HELD);
    assert.deepEqual(runCli("check", queuedBook(BROKEN_BOOK), "--start"), HELD);
    assert.deepEqual(runCli("check", stoppedPath, "--start"), HELD);
  });

  test("check start without a waiting queue is a plain check", () => {
    for (const text of [book(...PLANNING), BROKEN_BOOK]) {
      const bookPath = newBookPath();
      writeFileSync(bookPath, text);

      assert.deepEqual(runCli("check", bookPath, "--start"), runCli("check", bookPath));
    }
  });

  test("check start keeps the usage errors", () => {
    const bookPath = queuedBook(book(...PLANNING));

    assert.deepEqual(runCli("check", bookPath, "--start", "--stop"), [
      2,
      "",
      "--start and --stop exclude each other\n",
    ]);
    assert.deepEqual(runCli("check", bookPath, "--since=7", "--start"), [
      2,
      "",
      "bad --since token 7: want N:16-hex\n",
    ]);
  });

  test("plain check ignores the queue", () => {
    const text = book(...PLANNING);
    const bookPath = queuedBook(text);
    const since = `--since=7:${digestOf(text)}`;

    assert.deepEqual(runCli("check", bookPath), CHECK_OK);
    assert.deepEqual(runCli("check", bookPath, since), CHECK_OK);

    corruptQueueBeside(bookPath);

    assert.deepEqual(runCli("check", bookPath), CHECK_OK);
  });
});

const DONE_3_PLAN =
  "## DONE-3 · 2026-10-01 12:50 · architect · Plan written\n" +
  "- Closes: WO-4\n" +
  "- Result: plan.md\n" +
  "- Evidence: plan.md §Tasks 6 items\n" +
  "- Next: WO-5";

const WO_5_HANDOFF =
  "## WO-5 · 2026-10-01 12:51 · architect → researcher · Verify plan facts\n" +
  "- Read: plan.md §Tasks\n" +
  "- Do: verify the facts each task builds on\n" +
  "- Done when: every fact has path:line";

function markLine(routed: string): string {
  const [first = ""] = routed.split("\n");
  return first.slice("mark ".length);
}

function checkSinceMark(marked: string, current: string): readonly [number | null, string] {
  const bookPath = newBookPath();
  writeFileSync(bookPath, marked);
  const [, routed] = runCli("next", bookPath, "--mark");
  writeFileSync(bookPath, current);
  const [code, out] = runCli("check", bookPath, `--since=${markLine(routed)}`);
  return [code, out];
}

const DOCS_WORK_ORDER = [
  ...["WO", "--author", "dispatcher", "--to", "architect", "--title", "Export docs"],
  ...["--field", "Read: technical-design.md", "--field", "Do: docs"],
  ...["--field", "Done when: README covers export"],
];

function swappedRefusal(bookPath: string): { name: string; message: string } {
  return { name: "BookSwapped", message: `book swapped during append: ${bookPath}` };
}

describe("BookFileTest", () => {
  test("withBookFile appends through one fd", () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, "first\n");

    const read = withBookFile(bookPath, (text) => ({ addition: "second\n", result: text }));

    assert.deepEqual([read, readFileSync(bookPath, "utf8")], ["first\n", "first\nsecond\n"]);
  });

  test("withBookFile refuses a symlinked book", () => {
    const bookPath = newBookPath();
    const target = join(dirname(bookPath), "elsewhere.md");
    const original = book(...PLANNING);
    writeFileSync(target, original);
    symlinkSync(target, bookPath);
    const textsRead: string[] = [];

    assert.throws(
      () =>
        withBookFile(bookPath, (text) => {
          textsRead.push(text);
          return { addition: "forged\n", result: null };
        }),
      swappedRefusal(bookPath),
    );
    assert.deepEqual(textsRead, []);
    assert.deepEqual(runCli("add", bookPath, ...DOCS_WORK_ORDER), [
      2,
      "",
      `error: book swapped during append: ${bookPath}\n`,
    ]);
    assert.equal(readFileSync(target, "utf8"), original);
  });

  test("withBookFile refuses a book swapped during work", () => {
    const bookPath = newBookPath();
    const moved = join(dirname(bookPath), "moved.md");
    const planted = join(dirname(bookPath), "planted.md");
    writeFileSync(bookPath, "first\n");
    writeFileSync(planted, "planted\n");

    assert.throws(
      () =>
        withBookFile(bookPath, () => {
          renameSync(bookPath, moved);
          symlinkSync(planted, bookPath);
          return { addition: "second\n", result: null };
        }),
      swappedRefusal(bookPath),
    );
    assert.deepEqual(
      [readFileSync(moved, "utf8"), readFileSync(planted, "utf8")],
      ["first\n", "planted\n"],
    );
  });
});

const STATUS_NAME = "status.md";
const QUEUE_PAUSED = landedEntry(1, 1, {
  decision: "queue 1-1 · steer 0 · paused",
  why: "queue.json, steering verbatim in brief.md",
});
const APPLIED_PAUSE_THEN_TWO_WAITING: readonly QueueEntry[] = [
  { seq: 1, kind: "pause", text: "", at: 1_790_000_000 },
  { seq: 2, kind: "steer", text: "drop the export", at: 1_790_000_000 },
  { seq: 3, kind: "steer", text: "keep the import", at: 1_790_000_000 },
];

function statusOf(bookPath: string): string {
  return readFileSync(join(dirname(bookPath), STATUS_NAME), "utf8");
}

function deferOneCommand(flowDir: string): void {
  const at = Math.floor(FIXED_NOW.getTime() / 1_000);
  const command = "git clean -fd";
  recordDeferred(flowDir, { command, cwd: flowDir, role: "engineer", workOrder: null, at });
}

describe("StatusFileTest", () => {
  test("add and directive refresh the status file", () => {
    const bookPath = queuedBook(book(...PLANNING));
    const flowDir = dirname(bookPath);
    writeFileSync(join(flowDir, "brief.md"), "# Brief\n");
    const head = `# Status\nWritten ${FIXED_STAMP}\nStage design-1\nNot paused\nQueued 1\n`;

    assert.equal(runCli("add", bookPath, ...DOCS_WORK_ORDER)[0], 0);

    const added = statusOf(bookPath);
    assert.ok(added.startsWith(`${head}Deferred 0\n`), added);
    assert.ok(added.includes("\n- WO-5 → architect · Export docs\n"), added);

    deferOneCommand(flowDir);
    assert.equal(runCli("directive", bookPath, "Q-1", "B, per workspace")[0], 0);

    assert.equal(statusOf(bookPath), added.replace("Deferred 0", "Deferred 1"));
  });

  test("status file that cannot be written never fails the add", () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(...PLANNING));
    mkdirSync(join(dirname(bookPath), STATUS_NAME));

    const added = runCli("add", bookPath, ...DOCS_WORK_ORDER);

    assert.deepEqual(added, [0, "WO-5\n", "status.md not written (EISDIR)\n"]);
    assert.ok(readFileSync(bookPath, "utf8").includes("\n## WO-5 · "));
    assert.deepEqual(readdirSync(dirname(bookPath)).sort(), ["book.md", STATUS_NAME]);
  });

  test("status, show and next leave the book alone", () => {
    const bookPath = queuedBook(book(...PLANNING));
    const flowDir = dirname(bookPath);
    writeFileSync(join(flowDir, "brief.md"), "# Brief\n");
    const files = (): readonly (readonly [string, string])[] =>
      readdirSync(flowDir).map((name) => [name, readFileSync(join(flowDir, name), "utf8")]);
    const before = files();

    const exits = [["status"], ["show", "WO-4"], ["next"], ["next", "--mark"]].map(
      ([name = "", ...rest]) => runCli(name, bookPath, ...rest)[0],
    );

    assert.deepEqual(exits, [0, 0, 0, 0]);
    assert.deepEqual(files(), before);
  });

  test("status line counts live", () => {
    const progress = "WO 0/1 closed · open 1 WO, 0 Q · no user decision yet";
    const bookPath = newBookPath();
    const flowDir = dirname(bookPath);
    writeFileSync(bookPath, book(SUPERSEDED_WORK));

    assert.deepEqual(runCli("status", bookPath), [0, `${progress} · queued 0 · deferred 0\n`, ""]);

    writeFileSync(bookPath, book(SUPERSEDED_WORK, QUEUE_PAUSED));
    writeQueue(flowDir, APPLIED_PAUSE_THEN_TWO_WAITING);
    deferOneCommand(flowDir);

    assert.deepEqual(runCli("status", bookPath), [
      0,
      `${progress} · queued 2 · deferred 1 · paused\n`,
      "",
    ]);

    corruptQueueBeside(bookPath);
    writeFileSync(join(flowDir, "deferred", `${"a".repeat(32)}.json`), "garbage");

    assert.deepEqual(runCli("status", bookPath), [
      0,
      `${progress} · queued unreadable · deferred unreadable · paused\n`,
      "",
    ]);

    rmSync(join(flowDir, "deferred"), { recursive: true });
    writeFileSync(join(flowDir, "deferred"), "no folder");

    assert.deepEqual(runCli("status", bookPath), [
      0,
      `${progress} · queued unreadable · deferred unreadable · paused\n`,
      "",
    ]);
  });

  test("refused write leaves status alone", () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(...PLANNING));
    writeFileSync(join(dirname(bookPath), STATUS_NAME), "earlier\n");

    const refused = runCli("add", bookPath, "WO", "--author=dispatcher", "--title=No assignee");

    assert.equal(refused[0], 1);
    assert.equal(statusOf(bookPath), "earlier\n");
  });
});

describe("RunMarkTest", () => {
  test("role entries after mark pass", () => {
    const current = book(...PLANNING, DONE_3_PLAN, WO_5_HANDOFF);

    assert.deepEqual(checkSinceMark(book(...PLANNING), current), [0, "ok\n"]);
  });

  test("minute inversion from parallel agents passes", () => {
    const earlierHandoff = underFlowRules(WO_5_HANDOFF).replace("12:51", "12:49");
    const current = book(...FLOW_PLANNING, underFlowRules(DONE_3_PLAN), earlierHandoff);

    assert.deepEqual(checkSinceMark(book(...FLOW_PLANNING), current), [0, "ok\n"]);
  });

  test("dispatcher entry after mark is flagged", () => {
    const result = checkSinceMark(book(...PLANNING.slice(0, 5)), book(...PLANNING.slice(0, 6)));

    assert.deepEqual(result, [1, "DEC-1: dispatcher entry written during an agent run\n"]);
  });

  test("dispatcher entry before mark passes", () => {
    const result = checkSinceMark(book(...PLANNING.slice(0, 6)), book(...PLANNING.slice(0, 6)));

    assert.deepEqual(result, [0, "ok\n"]);
  });

  test("edited entry before mark is flagged", () => {
    const edited = book(...PLANNING).replace("Answers: WO-3", "Answers: none");

    assert.deepEqual(checkSinceMark(book(...PLANNING), edited), [
      1,
      "book changed at or before entry 7 during an agent run\n",
    ]);
  });

  test("inserted or removed entry before mark is flagged", () => {
    const marked = book(...PLANNING, DONE_3_PLAN, WO_5_HANDOFF);
    const cases = [
      ["inserted", book(...PLANNING, Q_1, DONE_3_PLAN, WO_5_HANDOFF)],
      ["truncated", book(...PLANNING)],
    ] as const;
    for (const [change, current] of cases) {
      assert.deepEqual(
        checkSinceMark(marked, current),
        [1, "book changed at or before entry 9 during an agent run\n"],
        change,
      );
    }
  });
});

const FORGED_APPROVAL_LINES =
  "DEC-1: dispatcher entry written during an agent run\n" +
  "WO-4: dispatcher entry written during an agent run\n";
const BAD_RUN_STOP_RUN: CliRun = [2, "", "bad run-stop token\n"];
const MALFORMED_RUN_STOP = "garbage\n";
const FLAGGING_RUN_STOP = "7:0000000000000000\n";
const OVERSIZED_RUN_STOP_BYTES = 4_097;
const DECOY = "decoy\n";
const GATE_AWAITING_USER = PLANNING.slice(0, 5);

interface RunStopFlow {
  readonly bookPath: string;
  readonly flowDir: string;
  readonly stopPath: string;
  readonly decoyPath: string;
  readonly routedAtGate: string;
  readonly mark: string;
}

function runStopFlow(): RunStopFlow {
  const bookPath = newBookPath();
  const flowDir = dirname(bookPath);
  writeFileSync(bookPath, book(...GATE_AWAITING_USER));
  const [, routedAtGate] = runCli("next", bookPath, "--mark");
  return {
    bookPath,
    flowDir,
    stopPath: join(flowDir, "run-stop"),
    decoyPath: join(flowDir, "decoy"),
    routedAtGate,
    mark: markLine(routedAtGate),
  };
}

function forgeGateApproval(flow: RunStopFlow): void {
  writeFileSync(flow.bookPath, book(...PLANNING));
}

function checkAsMain(flow: RunStopFlow): readonly [number | null, string] {
  const [code, out] = runCli("check", flow.bookPath, `--since=${flow.mark}`, "--stop");
  return [code, out];
}

function flowDirNames(flow: RunStopFlow): string[] {
  return readdirSync(flow.flowDir, { recursive: true, encoding: "utf8" }).sort();
}

function runBounded(...args: readonly string[]): CliRun {
  return spawned(BOOK_SCRIPT, args, BOUNDED_RUN_MS);
}

describe("RunStopTest", () => {
  test("run stop survives relaunch and resume", () => {
    const flow = runStopFlow();
    forgeGateApproval(flow);

    assert.deepEqual(checkAsMain(flow), [1, FORGED_APPROVAL_LINES]);
    const forged = readFileSync(flow.bookPath);
    const laterCommands = [
      ["next", flow.bookPath, "--mark"],
      ["next", flow.bookPath],
      ["check", flow.bookPath],
      ["status", flow.bookPath],
      ["show", flow.bookPath, "WO-3"],
      [
        "add",
        flow.bookPath,
        "DONE",
        "--author=architect",
        "--title=Plan written",
        "--field=Closes: WO-4",
        "--field=Result: plan.md",
        "--field=Evidence: plan.md §Tasks",
        "--field=Next: none",
      ],
    ] as const;
    for (const command of laterCommands) {
      assert.deepEqual(
        runCli(...command).slice(0, 2),
        [1, FORGED_APPROVAL_LINES],
        command.join(" "),
      );
    }
    assert.deepEqual(readFileSync(flow.bookPath), forged);
    assert.equal(readFileSync(flow.stopPath, "utf8"), `${flow.mark}\n`);
  });

  test("run stop lifts on repair", () => {
    const flow = runStopFlow();
    forgeGateApproval(flow);
    checkAsMain(flow);
    const stood = existsSync(flow.stopPath);
    writeFileSync(flow.bookPath, book(...GATE_AWAITING_USER));

    const routed = runCli("next", flow.bookPath, "--mark").slice(0, 2);

    assert.deepEqual(routed, [0, flow.routedAtGate]);
    assert.deepEqual([stood, existsSync(flow.stopPath)], [true, false]);
  });

  test("run stop only from main flag", () => {
    const flow = runStopFlow();
    assert.deepEqual(checkAsMain(flow), [0, "ok\n"]);
    assert.equal(existsSync(flow.stopPath), false);
    forgeGateApproval(flow);

    const agentCheck = runCli("check", flow.bookPath, `--since=${flow.mark}`).slice(0, 2);

    assert.deepEqual(agentCheck, [1, FORGED_APPROVAL_LINES]);
    assert.equal(existsSync(flow.stopPath), false);
  });

  test("planted run stop never hides the run mark", () => {
    const flow = runStopFlow();
    const cases = [
      ["malformed token", () => writeFileSync(flow.stopPath, MALFORMED_RUN_STOP)],
      ["flagging token", () => writeFileSync(flow.stopPath, FLAGGING_RUN_STOP)],
      ["symlink to a decoy", () => symlinkSync(flow.decoyPath, flow.stopPath)],
      ["fifo", () => execFileSync("mkfifo", [flow.stopPath])],
    ] as const;
    for (const [planted, plant] of cases) {
      rmSync(flow.stopPath, { force: true });
      writeFileSync(flow.decoyPath, DECOY);
      forgeGateApproval(flow);
      plant();
      const namesWhenPlanted = flowDirNames(flow);

      const checked = runBounded("check", flow.bookPath, `--since=${flow.mark}`, "--stop");

      assert.deepEqual(checked, [1, FORGED_APPROVAL_LINES, ""], planted);
      const kept = lstatSync(flow.stopPath);
      assert.deepEqual([kept.isSymbolicLink(), kept.isFile()], [false, true], planted);
      assert.equal(readFileSync(flow.stopPath, "utf8"), `${flow.mark}\n`, planted);
      assert.equal(readFileSync(flow.decoyPath, "utf8"), DECOY, planted);
      assert.deepEqual(flowDirNames(flow), namesWhenPlanted, planted);
      const relaunched = runBounded("next", flow.bookPath, "--mark");
      assert.deepEqual(relaunched.slice(0, 2), [1, FORGED_APPROVAL_LINES], planted);

      writeFileSync(flow.bookPath, book(...GATE_AWAITING_USER));

      const repaired = runBounded("next", flow.bookPath, "--mark");
      assert.deepEqual(repaired.slice(0, 2), [0, flow.routedAtGate], planted);
      assert.equal(existsSync(flow.stopPath), false, planted);
    }
  });

  test("unreplaceable run stop still names the forged entries", () => {
    const flow = runStopFlow();
    forgeGateApproval(flow);
    mkdirSync(flow.stopPath);
    writeFileSync(join(flow.stopPath, "kept"), DECOY);
    const namesWhenPlanted = flowDirNames(flow);

    const [code, out, err] = runCli("check", flow.bookPath, `--since=${flow.mark}`, "--stop");

    assert.deepEqual([code, out], [1, FORGED_APPROVAL_LINES]);
    assert.match(err, /^run-stop not kept: .+\n$/);
    assert.deepEqual(flowDirNames(flow), namesWhenPlanted);
    assert.equal(readFileSync(join(flow.stopPath, "kept"), "utf8"), DECOY);
    assert.deepEqual(runCli("next", flow.bookPath, "--mark"), BAD_RUN_STOP_RUN);
  });

  test("clean run keeps refusing a bad run stop", () => {
    const flow = runStopFlow();
    writeFileSync(flow.stopPath, MALFORMED_RUN_STOP);

    const checked = runCli("check", flow.bookPath, `--since=${flow.mark}`, "--stop");

    assert.deepEqual(checked, BAD_RUN_STOP_RUN);
  });

  test("damaged run stop is refused without a mark", () => {
    const flow = runStopFlow();
    const damages = [
      ["malformed", Buffer.from("garbage\n")],
      ["not text", Buffer.from([0xff, 0xfe])],
    ] as const;
    for (const [damage, content] of damages) {
      writeFileSync(flow.stopPath, content);

      assert.deepEqual(runCli("next", flow.bookPath, "--mark"), BAD_RUN_STOP_RUN, damage);
    }
  });

  test("unreadable run stop is refused without a mark", () => {
    const flow = runStopFlow();
    mkdirSync(flow.stopPath);

    assert.deepEqual(runCli("next", flow.bookPath, "--mark"), BAD_RUN_STOP_RUN);
  });

  test("fifo run stop is refused without blocking", () => {
    const flow = runStopFlow();
    execFileSync("mkfifo", [flow.stopPath]);

    assert.deepEqual(runBounded("next", flow.bookPath, "--mark"), BAD_RUN_STOP_RUN);
  });

  test("run-stop symlink stops the book", () => {
    const flow = runStopFlow();
    writeFileSync(flow.decoyPath, `${flow.mark}\n`);
    symlinkSync(flow.decoyPath, flow.stopPath);

    assert.deepEqual(runCli("next", flow.bookPath, "--mark"), BAD_RUN_STOP_RUN);
  });

  test("oversized run-stop stops the book", () => {
    const flow = runStopFlow();
    writeFileSync(flow.stopPath, Buffer.alloc(OVERSIZED_RUN_STOP_BYTES, "0"));

    assert.deepEqual(runCli("check", flow.bookPath), BAD_RUN_STOP_RUN);
  });

  test("stop flag without since is usage error", () => {
    const flow = runStopFlow();

    assert.deepEqual(runCli("check", flow.bookPath, "--stop"), [2, "", "--stop needs --since\n"]);
  });
});

const OPEN_QUESTION_AT_CLOSE =
  "line 16: DONE-1 (git-manager) Closes: WO-1 while Q-1 is open;" +
  " a blocked work order stays open until its question is answered";

describe("BlockedClosureCommandLineTest", () => {
  test("answer to a question whose work order was closed is never idle", () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, blockedClosure(["WO", "Q", "DONE", "DEC"], AFTER_HANDOFF_CUTOFF));

    for (const command of ["check", "next"]) {
      assert.deepEqual(
        runCli(command, bookPath).slice(0, 2),
        [1, `${OPEN_QUESTION_AT_CLOSE}\n`],
        command,
      );
    }
  });
});

describe("exit codes", () => {
  test("spawned book exits 0 when valid 1 when invalid 2 on usage", () => {
    const valid = newBookPath();
    writeFileSync(valid, book(...PLANNING));
    const invalid = newBookPath();
    writeFileSync(invalid, book(WO_1.replace("- Do: research.md\n", "")));
    const cases = [
      ["valid book", ["check", valid], 0],
      ["invalid book", ["check", invalid], 1],
      ["no arguments", [], 2],
      ["bad since", ["check", valid, "--since=7"], 2],
      ["missing book", ["check", join(tempDir(), "absent.md")], 2],
    ] as const;
    for (const [name, args, status] of cases) {
      assert.equal(spawnedBook(...args)[0], status, name);
    }
  });
});

function measuredWorkOrder(number: number, parties: string, read: string): string {
  return (
    `## WO-${number} · 2026-10-01 10:00 · ${parties} · Step ${number}\n` +
    `- Read: ${read}\n` +
    "- Do: step\n" +
    "- Done when: step done"
  );
}

function measuredDone(number: number, author: string, closes: number, result: string): string {
  return (
    `## DONE-${number} · 2026-10-01 10:00 · ${author} · Step ${closes} done\n` +
    `- Closes: WO-${closes}\n` +
    `- Result: ${result}\n` +
    "- Evidence: abc1234 · 1/1\n" +
    "- Next: none"
  );
}

const MEASURED_ENTRIES = [
  measuredWorkOrder(1, "dispatcher → architect", "brief.md"),
  measuredDone(1, "architect", 1, "design"),
  measuredWorkOrder(2, "planner → user", "plan-M1.md"),
  "## DEC-1 · 2026-10-01 10:00 · dispatcher · Plan approved\n" +
    "- Decision: approved\n" +
    "- Why: gate read\n" +
    "- By: user\n" +
    "- Answers: WO-2",
  measuredWorkOrder(3, "flow → qa-verifier", "packets/task-1.md"),
  measuredDone(2, "qa-verifier", 3, "Task 1 FAIL"),
  measuredWorkOrder(4, "flow → qa-verifier", "packets/task-1.md"),
  measuredDone(3, "qa-verifier", 4, "Task 1 FAIL · AC-2 red"),
  measuredWorkOrder(5, "flow → compliance-auditor", "prd-M1.md"),
  measuredDone(4, "compliance-auditor", 5, "critical G1 · moderate G2,G3 · minor 1"),
  measuredWorkOrder(6, "git-manager → compliance-auditor", "compliance-audit-M1.md"),
  measuredDone(5, "compliance-auditor", 6, "critical none · moderate G2 · minor 1"),
];
const MEASURED_LINES = "relaunches by hand: 2\ncritical + moderate gaps: 3\nsecond QA FAILs: 1\n";
const MEASURED_RESTARTS: RestartLog = {
  firstEntry: 1,
  pending: "failure",
  restarts: [
    { cause: "stall", at: 1_790_000_000, entries: 3 },
    { cause: "stop", at: 1_790_000_100, entries: 4 },
    { cause: "wait", at: 1_790_000_200, entries: 9 },
  ],
};

function measuredBook(...added: readonly string[]): string {
  const bookPath = newBookPath();
  writeFileSync(bookPath, book(...MEASURED_ENTRIES, ...added));
  writeRestarts(dirname(bookPath), MEASURED_RESTARTS);
  return bookPath;
}

function folderBytes(folder: string): readonly (readonly [string, string])[] {
  return readdirSync(folder)
    .sort()
    .map((name) => [name, readFileSync(join(folder, name), "hex")]);
}

describe("metrics", () => {
  test("metrics reads only", () => {
    const bookPath = measuredBook();
    const flowDir = dirname(bookPath);
    const passedStop = markLine(runCli("next", bookPath, "--mark")[1]);
    writeFileSync(join(flowDir, "run-stop"), `${passedStop}\n`);
    const before = folderBytes(flowDir);

    assert.deepEqual(runCli("metrics", bookPath), [0, MEASURED_LINES, ""]);
    assert.deepEqual(folderBytes(flowDir), before);
  });

  test("restart records that cannot be read are named", () => {
    const bookPath = measuredBook();
    const records = join(dirname(bookPath), "restarts.json");
    const firstLine = () => runCli("metrics", bookPath)[1].split("\n", 1)[0];

    writeFileSync(records, "{");
    const corrupt = firstLine();
    rmSync(records);
    const absent = firstLine();
    symlinkSync(bookPath, records);
    const linked = firstLine();

    assert.deepEqual(
      [corrupt, absent, linked],
      [
        "relaunches by hand: unknown (restart records unreadable (corrupt))",
        "relaunches by hand: unknown (no restart records)",
        "relaunches by hand: unknown (restart records unreadable (ELOOP))",
      ],
    );
  });

  test("metrics refuses a bad book and a standing run stop", () => {
    const bookPath = newBookPath();
    writeFileSync(
      bookPath,
      book(WO_1, DONE_1.replace("- Evidence: research.md §Facts 12 items\n", "")),
    );
    const stopped = runStopFlow();
    forgeGateApproval(stopped);
    checkAsMain(stopped);

    assert.deepEqual(runCli("metrics", bookPath), [
      2,
      "",
      "metrics: line 9: DONE-1 (researcher) missing field 'Evidence'\n",
    ]);
    assert.deepEqual(runCli("metrics", stopped.bookPath), [
      2,
      "",
      "metrics: DEC-1: dispatcher entry written during an agent run · +1 more\n",
    ]);
  });

  test("handover gate shows the numbers", () => {
    const gate = measuredWorkOrder(7, "tech-writer → user", "handover.md");
    const bookPath = measuredBook(gate);
    writeFileSync(join(dirname(bookPath), "handover.md"), "# Handover\n\n## Summary\n\nDocs\n");

    assert.deepEqual(runCli("show", bookPath, "WO-7"), [
      0,
      `${gate}\nhandover.md:\nDocs\n${MEASURED_LINES}deferred: none\n`,
      "",
    ]);
  });

  test("sealing changes no number", () => {
    const bookPath = measuredBook(
      measuredWorkOrder(7, "git-manager → compliance-auditor", "compliance-audit-M1.md"),
      measuredDone(6, "compliance-auditor", 7, "critical none · moderate none · minor 1"),
      measuredWorkOrder(8, "compliance-auditor → architect", "roadmap.md"),
    );
    const unsealed = runCli("metrics", bookPath);

    sealBook(bookPath, (warning) => assert.fail(warning));

    assert.ok(existsSync(join(dirname(bookPath), "book-M1.md")));
    assert.deepEqual(unsealed, [0, MEASURED_LINES, ""]);
    assert.deepEqual(runCli("metrics", bookPath), unsealed);
  });
});

describe("mark round trip", () => {
  test("accepts its own mark", () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(NON_ASCII_WO));
    const [, routed] = spawnedBook("next", bookPath, "--mark");
    writeFileSync(bookPath, book(NON_ASCII_WO, DONE_1));

    assert.deepEqual(spawnedBook("check", bookPath, `--since=${markLine(routed)}`), [
      0,
      "ok\n",
      "",
    ]);
  });

  test("refuses an edited prefix", () => {
    const bookPath = newBookPath();
    writeFileSync(bookPath, book(NON_ASCII_WO));
    const [, routed] = spawnedBook("next", bookPath, "--mark");
    const edited = book(NON_ASCII_WO.replace("Do: research.md", "Do: research.mD"), DONE_1);
    writeFileSync(bookPath, edited);

    assert.deepEqual(spawnedBook("check", bookPath, `--since=${markLine(routed)}`).slice(0, 2), [
      1,
      "book changed at or before entry 1 during an agent run\n",
    ]);
  });
});
