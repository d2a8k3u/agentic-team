import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { type Entry, parseBook } from "../skills/agentic-team-flow/scripts/book_core.ts";
import {
  approvalDecisions,
  approvedKeys,
  type DeferredRecord,
  deferredLines,
  hasOutcome,
  isRecordable,
  openHandoverGate,
  outcomeDecision,
  parseOutcome,
  parseRecord,
  recordKey,
  runBlock,
  type StoredRecord,
  serializedRecord,
  shellQuoted,
  withoutSettled,
  workOrderIn,
} from "../skills/agentic-team-flow/scripts/deferred_core.ts";
import { tempDir } from "./support.ts";

const ROLES: ReadonlySet<string> = new Set(["engineer", "tech-writer"]);
const COMMAND_MAX_BYTES = 4_096;
const CWD_MAX_BYTES = 4_096;
const RECORDED_AT = new Date(2026, 9, 1, 13, 0);
const RECORDED_STAMP = "2026-10-01 13:00";
const MS_PER_SECOND = 1_000;
const CHILD_TIMEOUT_MS = 60_000;
const CD_FAILED_EXIT = 125;
const KEY_A = "a".repeat(32);
const KEY_B = "b".repeat(32);
const KEY_C = "c".repeat(32);
const KEY_D = "d".repeat(32);
const KEY_E = "e".repeat(32);
const BOOK_HEADER = "# Book — export\nSlug s · Branch main · Base abc1234 · Started 2026-10-01\n";

const RECORD: DeferredRecord = {
  command: "rm -rf build",
  cwd: "/work/project",
  role: "engineer",
  workOrder: "WO-7",
  at: Math.floor(RECORDED_AT.getTime() / MS_PER_SECOND),
};

function entry(header: string, ...fields: readonly string[]): string {
  return [`## ${header}`, ...fields.map((field) => `- ${field}`)].join("\n");
}

function entriesOf(...entries: readonly string[]): readonly Entry[] {
  return parseBook(`${BOOK_HEADER}\n${entries.join("\n\n")}\n`).entries;
}

function handoverGate(number: number): string {
  return entry(
    `WO-${number} · 2026-10-01 10:00 · tech-writer → user · Accept handover`,
    "Read: handover.md",
    "Do: approve → none · amend → tech-writer",
    "Done when: handover accepted or amended",
  );
}

function decision(number: number, author: string, ...fields: readonly string[]): string {
  return entry(`DEC-${number} · 2026-10-01 11:00 · ${author} · Decided`, ...fields);
}

function approval(number: number, keys: string, gate: string): string {
  return decision(
    number,
    "dispatcher",
    `Decision: run deferred ${keys}`,
    `Why: gate ${gate}`,
    "By: user",
    "Answers: none",
  );
}

function outcome(number: number, key: string, gate: string, result: string): string {
  return decision(
    number,
    "dispatcher",
    `Decision: deferred ${key} · gate ${gate} · ${result}`,
    "Why: ran once by the dispatcher",
    "By: dispatcher",
    "Answers: none",
  );
}

function gateOf(entries: readonly Entry[], id: string): Entry {
  const gate = entries.find((candidate) => candidate.id === id);
  assert.ok(gate !== undefined, `${id} missing`);
  return gate;
}

function stored(record: DeferredRecord): string {
  return recordKey(record.command, record.cwd);
}

function runInBash(block: string, cwd: string): number | null {
  const { status, error } = spawnSync("bash", ["-c", block], {
    cwd,
    env: { PATH: process.env.PATH },
    encoding: "utf8",
    timeout: CHILD_TIMEOUT_MS,
  });
  if (error) throw error;
  return status;
}

describe("DeferredRecordTest", () => {
  test("key is the first 32 hex of sha256 over command NUL cwd", () => {
    assert.equal(recordKey("echo hi", "/work/dir"), "f50fe27010cc9a66c94ac850f7e8fb85");
  });

  test("record fields are checked before write and after read", () => {
    const refused: ReadonlyArray<readonly [string, DeferredRecord]> = [
      ["unknown role", { ...RECORD, role: "oracle" }],
      ["work order x", { ...RECORD, workOrder: "x" }],
      ["relative cwd", { ...RECORD, cwd: "work/project" }],
      ["cwd with newline", { ...RECORD, cwd: "/work/pro\nject" }],
      ["cwd over cap", { ...RECORD, cwd: `/${"d".repeat(CWD_MAX_BYTES)}` }],
      ["command over cap", { ...RECORD, command: "x".repeat(COMMAND_MAX_BYTES + 1) }],
      ["command over cap in bytes", { ...RECORD, command: "é".repeat(COMMAND_MAX_BYTES / 2 + 1) }],
      ["empty command", { ...RECORD, command: "" }],
      ["lone surrogate", { ...RECORD, command: "echo \ud800" }],
      ["command with NUL", { ...RECORD, command: "echo a\0b" }],
      ["negative time", { ...RECORD, at: -1 }],
      ["fractional time", { ...RECORD, at: 1.5 }],
      ["time no date holds", { ...RECORD, at: Number.MAX_SAFE_INTEGER }],
    ];

    for (const [name, record] of refused) {
      assert.equal(isRecordable(record, ROLES), false, name);
      assert.equal(parseRecord(stored(record), JSON.stringify(record), ROLES), null, name);
    }
  });

  test("record at every cap is kept through write and read", () => {
    const atCaps: DeferredRecord = {
      command: "x".repeat(COMMAND_MAX_BYTES),
      cwd: `/${"d".repeat(CWD_MAX_BYTES - 1)}`,
      role: "tech-writer",
      workOrder: null,
      at: 0,
    };

    assert.equal(isRecordable(atCaps, ROLES), true);
    assert.deepEqual(parseRecord(stored(atCaps), serializedRecord(atCaps), ROLES), atCaps);
  });

  test("stored text with a foreign shape is not a record", () => {
    const key = stored(RECORD);
    const shapes: ReadonlyArray<readonly [string, string]> = [
      ["unknown key", JSON.stringify({ ...RECORD, env: "X=1" })],
      ["missing key", JSON.stringify({ ...RECORD, at: undefined })],
      ["command not text", JSON.stringify({ ...RECORD, command: 7 })],
      ["time not a number", JSON.stringify({ ...RECORD, at: "0" })],
      ["list", JSON.stringify([RECORD])],
      ["null", "null"],
      ["not json", "{"],
    ];

    for (const [name, text] of shapes) assert.equal(parseRecord(key, text, ROLES), null, name);
  });

  test("record whose digest differs from its name is not a record", () => {
    const tampered = serializedRecord({ ...RECORD, command: "rm -rf /" });

    assert.equal(parseRecord(stored(RECORD), tampered, ROLES), null);
    assert.equal(
      parseRecord(stored(RECORD), serializedRecord(RECORD), ROLES)?.command,
      "rm -rf build",
    );
  });

  test("work order from the command path", () => {
    const worktrees = "/repo/.agent-docs/worktrees";

    assert.equal(workOrderIn(`git -C ${worktrees}/cm-flow-my.slug-WO-12-wt clean -fd`), "WO-12");
    assert.equal(workOrderIn("git clean -fd"), null);
    assert.equal(workOrderIn(`rm -rf ${worktrees}/cm-flow-s-scratch/WO-9-logs`), null);
    assert.equal(
      workOrderIn(`cp ${worktrees}/cm-flow-s-WO-3-wt/a ${worktrees}/cm-flow-s-WO-4-wt/a`),
      "WO-3",
    );
  });
});

describe("RunBlockTest", () => {
  test("run block is exact", () => {
    assert.equal(shellQuoted("o'brien"), "'o'\\''brien'");
    assert.equal(
      runBlock({ ...RECORD, command: "make clean", cwd: "/work/o'brien" }),
      "(set -u; cd -- '/work/o'\\''brien' || exit 125\nmake clean\n)",
    );
  });

  test("run block runs quotes newlines and heredocs as written", () => {
    const cwd = join(tempDir(), "o'brien");
    mkdirSync(cwd);
    const command = [
      `printf '%s\\n' "it's" 'a "b"' > quoted.txt`,
      "cat > heredoc.txt <<'EOF'",
      "line )",
      "EOF",
    ].join("\n");

    assert.equal(runInBash(runBlock({ ...RECORD, command, cwd }), tempDir()), 0);
    assert.equal(readFileSync(join(cwd, "quoted.txt"), "utf8"), 'it\'s\na "b"\n');
    assert.equal(readFileSync(join(cwd, "heredoc.txt"), "utf8"), "line )\n");
  });

  test("run block runs in a directory whose name holds shell syntax", () => {
    const root = tempDir();
    const cwd = join(root, "x'; touch INJECTED; '");
    mkdirSync(cwd);

    assert.equal(runInBash(runBlock({ ...RECORD, command: "pwd -P > where.txt", cwd }), root), 0);
    assert.equal(readFileSync(join(cwd, "where.txt"), "utf8"), `${cwd}\n`);
    assert.deepEqual(readdirSync(root), ["x'; touch INJECTED; '"]);
    assert.deepEqual(readdirSync(cwd), ["where.txt"]);
  });

  test("run block stops at a variable only the recording shell had", () => {
    const cwd = tempDir();
    mkdirSync(join(cwd, "d"));
    writeFileSync(join(cwd, "d", "keep.txt"), "kept\n");

    const status = runInBash(runBlock({ ...RECORD, command: 'rm -rf "$UNSET_NAME"d', cwd }), cwd);

    assert.notEqual(status, 0);
    assert.equal(existsSync(join(cwd, "d", "keep.txt")), true);
  });

  test("run block runs nothing when its directory is gone", () => {
    const root = tempDir();
    const ranMarker = join(root, "ran");

    const status = runInBash(
      runBlock({ ...RECORD, command: `touch ${ranMarker}`, cwd: join(root, "removed") }),
      root,
    );

    assert.equal(status, CD_FAILED_EXIT);
    assert.equal(existsSync(ranMarker), false);
  });
});

describe("DeferredLinesTest", () => {
  test("empty store prints none", () => {
    assert.deepEqual(deferredLines([]), ["deferred: none"]);
  });

  test("every entry is one line by key under a count of the lines that follow", () => {
    const records: readonly StoredRecord[] = [
      { kind: "foreign", count: 3 },
      { kind: "claimed", key: KEY_C, gate: "WO-9" },
      { kind: "unreadable", key: KEY_B, code: "corrupt" },
      { kind: "pending", key: KEY_A, record: { ...RECORD, workOrder: null } },
      { kind: "pending", key: KEY_C, record: RECORD },
    ];

    assert.deepEqual(deferredLines(records), [
      "deferred: 4 entries",
      `deferred ${KEY_A} · "rm -rf build" · in "/work/project" · engineer · ${RECORDED_STAMP}`,
      `deferred ${KEY_B} unreadable (corrupt) · never run`,
      `deferred ${KEY_C} · "rm -rf build" · in "/work/project" · engineer · WO-7 · ${RECORDED_STAMP}`,
      `deferred ${KEY_C} · gate WO-9 · started, outcome unknown · never rerun`,
      "deferred: 3 foreign files ignored",
    ]);
  });

  test("foreign files alone are counted under none", () => {
    assert.deepEqual(deferredLines([{ kind: "foreign", count: 1 }]), [
      "deferred: none",
      "deferred: 1 foreign files ignored",
    ]);
  });

  test("planted text stays on one line", () => {
    const record = { ...RECORD, command: "echo a\necho \u202eb\u200b", cwd: '/work/"x" y' };

    assert.deepEqual(deferredLines([{ kind: "pending", key: KEY_A, record }]), [
      "deferred: 1 entries",
      `deferred ${KEY_A} · "echo a\\necho \\u202eb\\u200b" · in "/work/\\"x\\" y" · engineer · WO-7 · ${RECORDED_STAMP}`,
    ]);
  });
});

describe("DeferredDecisionTest", () => {
  test("approval is per gate and per key", () => {
    const entries = entriesOf(
      handoverGate(1),
      approval(1, `${KEY_A}, ${KEY_B}`, "WO-1"),
      approval(2, KEY_C, "WO-2"),
      approval(3, "none", "WO-1"),
      approval(4, KEY_D, "WO-1"),
    );

    assert.deepEqual([...approvedKeys(entries, gateOf(entries, "WO-1"))], [KEY_A, KEY_B, KEY_D]);
  });

  test("only a dispatcher decision of the user in the exact shape approves", () => {
    const gateApproval = decision(
      1,
      "dispatcher",
      "Decision: approved",
      "Why: chose recommended",
      "By: user",
      "Answers: WO-1",
    );
    const fiveKeys = [KEY_A, KEY_B, KEY_C, KEY_D, KEY_E].join(", ");
    const notApprovals = [
      gateApproval,
      approval(2, KEY_A, "WO-1").replace("By: user", "By: dispatcher"),
      approval(3, KEY_A, "WO-1").replace("dispatcher ·", "tech-writer ·"),
      approval(4, `${KEY_A} and more`, "WO-1"),
      approval(5, fiveKeys, "WO-1"),
      approval(6, KEY_A, "WO-1 and WO-2"),
    ];
    const entries = entriesOf(approval(7, KEY_A, "WO-1"), handoverGate(1), ...notApprovals);

    assert.deepEqual([...approvedKeys(entries, gateOf(entries, "WO-1"))], []);
  });

  test("approval decisions hold four keys each within the line cap", () => {
    const decisions = approvalDecisions("WO-123456", [KEY_A, KEY_B, KEY_C, KEY_D, KEY_E]);

    assert.deepEqual(decisions, [
      [
        `Decision: run deferred ${KEY_A}, ${KEY_B}, ${KEY_C}, ${KEY_D}`,
        "Why: gate WO-123456",
        "By: user",
        "Answers: none",
      ],
      [`Decision: run deferred ${KEY_E}`, "Why: gate WO-123456", "By: user", "Answers: none"],
    ]);
    assert.deepEqual(approvalDecisions("WO-1", []), [
      ["Decision: run deferred none", "Why: gate WO-1", "By: user", "Answers: none"],
    ]);
  });

  test("written approvals are read back as approved", () => {
    const keys = [KEY_A, KEY_B, KEY_C, KEY_D, KEY_E];
    const written = approvalDecisions("WO-1", keys).map((fields, index) =>
      decision(index + 1, "dispatcher", ...fields),
    );
    const entries = entriesOf(handoverGate(1), ...written);

    assert.deepEqual([...approvedKeys(entries, gateOf(entries, "WO-1"))], keys);
  });

  test("outcome argument is an exit status or not-run", () => {
    assert.deepEqual(parseOutcome("0"), { kind: "exit", status: 0 });
    assert.deepEqual(parseOutcome("255"), { kind: "exit", status: 255 });
    assert.deepEqual(parseOutcome("not-run"), { kind: "not-run" });
    for (const refused of ["x", "256", "-1", "01", "1.0", "", "directory-removed"]) {
      assert.equal(parseOutcome(refused), null, refused);
    }
  });

  test("outcome decisions name key gate and result", () => {
    assert.deepEqual(outcomeDecision("WO-1", KEY_A, { kind: "exit", status: 3 }), [
      `Decision: deferred ${KEY_A} · gate WO-1 · exit 3`,
      "Why: ran once by the dispatcher",
      "By: dispatcher",
      "Answers: none",
    ]);
    assert.deepEqual(outcomeDecision("WO-1", KEY_A, { kind: "not-run" }), [
      `Decision: deferred ${KEY_A} · gate WO-1 · not run`,
      "Why: not run",
      "By: dispatcher",
      "Answers: none",
    ]);
    assert.deepEqual(outcomeDecision("WO-1", KEY_A, { kind: "directory-removed" }), [
      `Decision: deferred ${KEY_A} · gate WO-1 · not run: directory removed`,
      "Why: not run",
      "By: dispatcher",
      "Answers: none",
    ]);
  });

  test("outcome settles one gate and key", () => {
    const written = (
      [{ kind: "exit", status: 3 }, { kind: "not-run" }, { kind: "directory-removed" }] as const
    ).map((result, index) =>
      decision(index + 1, "dispatcher", ...outcomeDecision(`WO-${index + 1}`, KEY_A, result)),
    );
    const entries = entriesOf(
      ...written,
      outcome(4, KEY_B, "WO-4", "exit 0").replace("By: dispatcher", "By: user"),
      outcome(5, KEY_B, "WO-5", "exit 0").replace("dispatcher ·", "tech-writer ·"),
      outcome(6, KEY_B, "WO-6", "exit 0 later"),
    );
    const claimed = (key: string, gate: string): StoredRecord => ({ kind: "claimed", key, gate });
    const unsettled = [
      claimed(KEY_A, "WO-4"),
      claimed(KEY_B, "WO-1"),
      claimed(KEY_B, "WO-4"),
      claimed(KEY_B, "WO-5"),
      claimed(KEY_B, "WO-6"),
    ];
    const pending: StoredRecord = { kind: "pending", key: KEY_A, record: RECORD };

    assert.deepEqual(
      withoutSettled(
        [
          claimed(KEY_A, "WO-1"),
          claimed(KEY_A, "WO-2"),
          claimed(KEY_A, "WO-3"),
          pending,
          ...unsettled,
        ],
        entries,
      ),
      [pending, ...unsettled],
    );
    assert.equal(hasOutcome(entries, "WO-1", KEY_A), true);
    assert.equal(hasOutcome(entries, "WO-4", KEY_A), false);
  });

  test("only the newest handover gate is open for deferred commands while unanswered", () => {
    const designGate = handoverGate(3).replace("handover.md", "plan-M1.md");
    const amended = decision(
      1,
      "dispatcher",
      "Decision: amend",
      "Why: docs",
      "By: user",
      "Answers: WO-1",
    );

    assert.equal(openHandoverGate(entriesOf(handoverGate(1)))?.id, "WO-1");
    assert.equal(
      openHandoverGate(entriesOf(handoverGate(1), amended, handoverGate(2)))?.id,
      "WO-2",
    );
    assert.equal(openHandoverGate(entriesOf(handoverGate(1), handoverGate(2)))?.id, "WO-2");
    assert.equal(openHandoverGate(entriesOf(handoverGate(1), amended)), null);
    assert.equal(openHandoverGate(entriesOf(designGate)), null);
  });
});
