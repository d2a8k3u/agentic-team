import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { promisify } from "node:util";
import { bookMark, parseBook } from "../skills/agentic-team-flow/scripts/book_core.ts";
import { main as bookMain } from "../skills/agentic-team-flow/scripts/book_shell.ts";
import { main } from "../skills/agentic-team-flow/scripts/deferred_cli.ts";
import {
  type DeferredRecord,
  RecordRefused,
  recordKey,
  runBlock,
  serializedRecord,
} from "../skills/agentic-team-flow/scripts/deferred_core.ts";
import {
  deferredGateLines,
  readDeferred,
  recordDeferred,
} from "../skills/agentic-team-flow/scripts/deferred_shell.ts";
import { memoryIo, runNode, tempDir } from "./support.ts";

const execFileAsync = promisify(execFile);

const DEFERRED_SCRIPT = join(
  import.meta.dirname,
  "..",
  "skills",
  "agentic-team-flow",
  "scripts",
  "deferred.ts",
);
const RECORD_FIXTURE = join(import.meta.dirname, "fixtures", "record_deferred.ts");
const BOOK_HEADER = "# Book — export\nSlug s · Branch main · Base abc1234 · Started 2026-10-01\n";
const FIXED_NOW = new Date(2026, 9, 1, 13, 0);
const RECORDED_STAMP = "2026-10-01 13:00";
const RECORDED_SECONDS = Math.floor(FIXED_NOW.getTime() / 1_000);
const ROLE = "engineer";
const CHILD_TIMEOUT_MS = 60_000;
const PARALLEL_RECORDERS = 20;
const RECORD_CAP = 100;
const PENDING_READ_CAP = 104;
const CLAIMED_READ_CAP = 104;
const RECORD_MAX_BYTES = 64 * 1_024;
const LINE_CHAR_CAP = 200;
const PERMISSION_BITS = 0o777;
const OWNER_ONLY_DIR = 0o700;
const OWNER_ONLY_FILE = 0o600;
const READ_ONLY_DIR = 0o500;
const RUNS_AS_ROOT = process.getuid?.() === 0;
const ZSH_IS_INSTALLED = spawnSync("zsh", ["--version"]).error === undefined;
const STORE_REFUSED = "deferred command not recorded: store refused";
const KEY_A = "a".repeat(32);
const KEY_B = "b".repeat(32);
const KEY_C = "c".repeat(32);
const KEY_D = "d".repeat(32);

type CliRun = readonly [number | null, string, string];

interface Flow {
  readonly dir: string;
  readonly book: string;
  readonly store: string;
}

function entry(header: string, ...fields: readonly string[]): string {
  return [`## ${header}`, ...fields.map((field) => `- ${field}`)].join("\n");
}

function handoverGate(number: number): string {
  return entry(
    `WO-${number} · 2026-10-01 10:00 · tech-writer → user · Accept handover`,
    "Read: handover.md",
    "Do: approve → none · amend → tech-writer",
    "Done when: handover accepted or amended",
  );
}

function gateAnswer(number: number, decision: string): string {
  return entry(
    `DEC-${number} · 2026-10-01 11:00 · dispatcher · Handover answered`,
    `Decision: ${decision}`,
    "Why: chose recommended",
    "By: user",
    "Answers: WO-1",
  );
}

function amendedIntoSecondGate(amendNumber: number): readonly string[] {
  return [
    gateAnswer(amendNumber, "amend"),
    entry(
      "WO-2 · 2026-10-01 11:01 · dispatcher → tech-writer · Amend handover",
      `Read: handover.md; DEC-${amendNumber}`,
      "Do: amend handover.md",
      "Done when: handover amended",
    ),
    entry(
      "DONE-1 · 2026-10-01 11:30 · tech-writer · Handover amended",
      "Closes: WO-2",
      "Result: handover.md",
      "Evidence: handover.md §Summary",
      "Next: WO-3",
    ),
    handoverGate(3),
  ];
}

function newFlow(...entries: readonly string[]): Flow {
  const dir = tempDir();
  const book = join(dir, "book.md");
  writeFileSync(book, `${BOOK_HEADER}\n${entries.join("\n\n")}\n`);
  return { dir, book, store: join(dir, "deferred") };
}

function appendEntries(flow: Flow, ...entries: readonly string[]): void {
  appendFileSync(flow.book, `\n${entries.join("\n\n")}\n`);
}

function recordOf(command: string, cwd: string): DeferredRecord {
  return { command, cwd, role: ROLE, workOrder: null, at: RECORDED_SECONDS };
}

function recorded(flow: Flow, command: string, cwd: string = flow.dir): string {
  recordDeferred(flow.dir, recordOf(command, cwd));
  return recordKey(command, cwd);
}

function planted(flow: Flow, name: string, content: string | Uint8Array): void {
  mkdirSync(flow.store, { recursive: true });
  writeFileSync(join(flow.store, name), content);
}

function claimKeys(count: number): readonly string[] {
  return Array.from({ length: count }, (_, index) => index.toString(16).padStart(32, "0"));
}

function plantedClaims(flow: Flow, gate: string, keys: readonly string[]): void {
  const claims = join(flow.store, "ran");
  mkdirSync(claims, { recursive: true });
  for (const key of keys) writeFileSync(join(claims, `${gate}-${key}.json`), "");
}

function settledOutcome(number: number, gate: string, key: string): string {
  return entry(
    `DEC-${number} · 2026-10-01 12:00 · dispatcher · Deferred command outcome`,
    `Decision: deferred ${key} · gate ${gate} · exit 0`,
    "Why: ran once by the dispatcher",
    "By: dispatcher",
    "Answers: none",
  );
}

function printed(lines: readonly string[]): string {
  return lines.map((line) => `${line}\n`).join("");
}

function deferred(...args: readonly string[]): CliRun {
  const { io, outLines, errLines } = memoryIo(FIXED_NOW);
  const code = main(args, io);
  return [code, printed(outLines), printed(errLines)];
}

function bookText(flow: Flow): string {
  return readFileSync(flow.book, "utf8");
}

function listing(flow: Flow): readonly string[] {
  return deferredGateLines(flow.dir, parseBook(bookText(flow)).entries);
}

function pendingLine(key: string, command: string, cwd: string): string {
  return `deferred ${key} · ${JSON.stringify(command)} · in ${JSON.stringify(cwd)} · ${ROLE} · ${RECORDED_STAMP}`;
}

function unknownOutcomeLine(key: string, gate: string): string {
  return `deferred ${key} · gate ${gate} · started, outcome unknown · never rerun`;
}

function modeOf(path: string): number {
  return statSync(path).mode & PERMISSION_BITS;
}

function recordNames(flow: Flow): readonly string[] {
  return readdirSync(flow.store).filter((name) => name.endsWith(".json"));
}

function approvedAndClaimed(flow: Flow, gate: string, key: string): void {
  assert.equal(deferred("approve", flow.book, gate, key)[0], 0);
  assert.equal(deferred("claim", flow.book, gate, key)[0], 0);
}

describe("DeferredStoreTest", () => {
  test("record that is not recordable is refused before any write", () => {
    const flow = newFlow(handoverGate(1));

    const notRecordable: ReadonlyArray<readonly [string, DeferredRecord]> = [
      ["unknown role", { ...recordOf("ls", flow.dir), role: "oracle" }],
      ["command with NUL", recordOf("ls\0-la", flow.dir)],
    ];

    for (const [name, record] of notRecordable) {
      assert.throws(
        () => recordDeferred(flow.dir, record),
        { name: "RecordRefused", message: "deferred command not recorded: not recordable" },
        name,
      );
    }
    assert.equal(existsSync(flow.store), false);
  });

  test("same command and cwd is one record", () => {
    const flow = newFlow(handoverGate(1));
    const elsewhere = tempDir();

    const first = recorded(flow, "git clean -fd");
    recordDeferred(flow.dir, { ...recordOf("git clean -fd", flow.dir), at: RECORDED_SECONDS + 60 });
    assert.deepEqual(recordNames(flow), [`${first}.json`]);

    const second = recorded(flow, "git clean -fd", elsewhere);
    assert.deepEqual(recordNames(flow), [`${first}.json`, `${second}.json`].sort());
    assert.deepEqual(
      readDeferred(flow.dir).map((stored) => (stored.kind === "pending" ? stored.record.at : null)),
      first < second
        ? [RECORDED_SECONDS + 60, RECORDED_SECONDS]
        : [RECORDED_SECONDS, RECORDED_SECONDS + 60],
    );
  });

  test("twenty parallel records", async () => {
    const flow = newFlow(handoverGate(1));
    const commands = Array.from({ length: PARALLEL_RECORDERS }, (_, index) => `echo ${index}`);

    await Promise.all(
      commands.map((command) =>
        execFileAsync(
          process.execPath,
          [RECORD_FIXTURE, flow.dir, command, flow.dir, ROLE, String(RECORDED_SECONDS)],
          { timeout: CHILD_TIMEOUT_MS },
        ),
      ),
    );

    const recordFiles = commands.map((command) => `${recordKey(command, flow.dir)}.json`);
    assert.deepEqual(readdirSync(flow.store).sort(), [".gitignore", "ran", ...recordFiles].sort());
    assert.deepEqual(
      readDeferred(flow.dir)
        .map((stored) => (stored.kind === "pending" ? stored.record.command : stored.kind))
        .sort(),
      [...commands].sort(),
    );
    assert.equal(modeOf(flow.store), OWNER_ONLY_DIR);
    assert.equal(modeOf(join(flow.store, "ran")), OWNER_ONLY_DIR);
    assert.deepEqual(
      recordFiles.map((name) => modeOf(join(flow.store, name))),
      recordFiles.map(() => OWNER_ONLY_FILE),
    );
    assert.equal(readFileSync(join(flow.store, ".gitignore"), "utf8"), "*\n");
  });

  test("store refuses links", () => {
    const linked = newFlow(handoverGate(1));
    const elsewhere = tempDir();
    symlinkSync(elsewhere, linked.store);
    const file = newFlow(handoverGate(1));
    writeFileSync(file.store, "");
    const linkedClaims = newFlow(handoverGate(1));
    mkdirSync(linkedClaims.store);
    symlinkSync(elsewhere, join(linkedClaims.store, "ran"));

    for (const flow of [linked, file, linkedClaims]) {
      assert.throws(() => recordDeferred(flow.dir, recordOf("ls", flow.dir)), {
        name: "RecordRefused",
        message: `${STORE_REFUSED} (not-directory)`,
      });
      assert.deepEqual(listing(flow), [
        "deferred: store unreadable (not-directory) · nothing runs",
      ]);
    }
    assert.deepEqual(readdirSync(elsewhere), []);
    assert.deepEqual(readdirSync(linkedClaims.store), ["ran"]);
  });

  test("store that cannot be written refuses", { skip: RUNS_AS_ROOT }, () => {
    const flow = newFlow(handoverGate(1));
    mkdirSync(flow.store, { mode: READ_ONLY_DIR });

    try {
      assert.throws(() => recordDeferred(flow.dir, recordOf("ls", flow.dir)), {
        name: "RecordRefused",
        message: `${STORE_REFUSED} (EACCES)`,
      });
      assert.deepEqual(readdirSync(flow.store), []);
    } finally {
      chmodSync(flow.store, OWNER_ONLY_DIR);
    }
  });

  test("store refuses overflow and the gate lists every entry", () => {
    const flow = newFlow(handoverGate(1));
    const commands = Array.from({ length: RECORD_CAP }, (_, index) => `echo ${index}`);
    const keys = commands.map((command) => recorded(flow, command));

    assert.throws(() => recorded(flow, "echo one too many"), RecordRefused);
    assert.equal(recordNames(flow).length, RECORD_CAP);
    assert.doesNotThrow(() => recorded(flow, "echo 0"));

    const lines = listing(flow);
    assert.equal(lines[0], `deferred: ${RECORD_CAP} entries`);
    assert.deepEqual(
      lines.slice(1),
      keys.map((key, index) => pendingLine(key, commands[index] ?? "", flow.dir)).sort(),
    );
  });

  test("store holding more pending names than the read cap is unreadable", () => {
    const flow = newFlow(handoverGate(1));
    const names = Array.from(
      { length: PENDING_READ_CAP + 1 },
      (_, index) => `${index.toString(16).padStart(32, "0")}.json`,
    );
    for (const name of names.slice(0, PENDING_READ_CAP)) planted(flow, name, "{}");
    assert.equal(listing(flow)[0], `deferred: ${PENDING_READ_CAP} entries`);

    planted(flow, names[PENDING_READ_CAP] ?? "", "{}");

    assert.deepEqual(listing(flow), ["deferred: store unreadable (too-many) · nothing runs"]);
    assert.deepEqual(deferred("approve", flow.book, "WO-1", KEY_A), [
      2,
      "",
      "deferred store unreadable (too-many)\n",
    ]);
  });

  test("store holding more claimed names than the read cap is unreadable", () => {
    const flow = newFlow(handoverGate(1));
    const keys = claimKeys(CLAIMED_READ_CAP + 1);
    plantedClaims(flow, "WO-1", keys.slice(0, CLAIMED_READ_CAP));
    assert.equal(listing(flow)[0], `deferred: ${CLAIMED_READ_CAP} entries`);

    plantedClaims(flow, "WO-1", keys.slice(CLAIMED_READ_CAP));

    assert.deepEqual(listing(flow), ["deferred: store unreadable (too-many) · nothing runs"]);
    assert.deepEqual(deferred("approve", flow.book, "WO-1", KEY_A), [
      2,
      "",
      "deferred store unreadable (too-many)\n",
    ]);
  });

  test("settled claims never fill the read cap", () => {
    const settledKeys = claimKeys(CLAIMED_READ_CAP);
    const flow = newFlow(
      handoverGate(1),
      ...settledKeys.map((key, index) => settledOutcome(index + 1, "WO-1", key)),
    );
    plantedClaims(flow, "WO-1", settledKeys);
    const key = recorded(flow, "git clean -fd");

    approvedAndClaimed(flow, "WO-1", key);

    assert.deepEqual(deferred("outcome", flow.book, "WO-1", key, "0"), [
      0,
      `DEC-${CLAIMED_READ_CAP + 3}\n`,
      "",
    ]);
    assert.deepEqual(listing(flow), ["deferred: none"]);
    const next = recorded(flow, "rm -rf build");
    approvedAndClaimed(flow, "WO-1", next);
    assert.deepEqual(listing(flow), ["deferred: 1 entries", unknownOutcomeLine(next, "WO-1")]);
  });

  test("claim keeps its line and takes its outcome in a store flooded after it", () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, "git clean -fd");
    approvedAndClaimed(flow, "WO-1", key);
    plantedClaims(flow, "WO-1", claimKeys(CLAIMED_READ_CAP + 1));
    const storeLine = "deferred: store unreadable (too-many) · nothing runs";

    assert.deepEqual(listing(flow), [storeLine, unknownOutcomeLine(key, "WO-1")]);
    assert.deepEqual(deferred("outcome", flow.book, "WO-1", key, "0"), [0, "DEC-3\n", ""]);
    assert.deepEqual(listing(flow), [storeLine]);
  });

  test("handover gate without a store lists none", () => {
    assert.deepEqual(listing(newFlow(handoverGate(1))), ["deferred: none"]);
  });

  test("planted files are counted or listed unreadable and never parsed", () => {
    const flow = newFlow(handoverGate(1));
    const newlineCwd = recordOf("ls", "/work/pro\nject");
    const newlineKey = recordKey(newlineCwd.command, newlineCwd.cwd);
    const whole = recordOf("make clean", flow.dir);
    const wholeKey = recordKey(whole.command, whole.cwd);
    planted(flow, "x\ny.json", serializedRecord(whole));
    planted(flow, `${KEY_A}.json.tmp`, serializedRecord(whole));
    planted(flow, `${newlineKey}.json`, JSON.stringify(newlineCwd));
    planted(flow, `${KEY_A}.json`, serializedRecord(whole).padEnd(RECORD_MAX_BYTES + 1, " "));
    mkdirSync(join(flow.store, `${KEY_B}.json`));
    symlinkSync(join(flow.store, `${wholeKey}.json`), join(flow.store, `${KEY_C}.json`));
    planted(flow, `${KEY_D}.json`, Uint8Array.of(0xff));
    planted(flow, `${wholeKey}.json`, serializedRecord(whole).padEnd(RECORD_MAX_BYTES, " "));
    mkdirSync(join(flow.store, "ran"));
    writeFileSync(join(flow.store, "ran", `WO-1-${KEY_A}.json.bak`), "");

    const entries = [
      `deferred ${KEY_A} unreadable (too-large) · never run`,
      `deferred ${KEY_B} unreadable (not-regular) · never run`,
      `deferred ${KEY_C} unreadable (ELOOP) · never run`,
      `deferred ${KEY_D} unreadable (corrupt) · never run`,
      `deferred ${newlineKey} unreadable (corrupt) · never run`,
      pendingLine(wholeKey, "make clean", flow.dir),
    ].sort();
    assert.deepEqual(listing(flow), [
      "deferred: 6 entries",
      ...entries,
      "deferred: 3 foreign files ignored",
    ]);
  });
});

describe("DeferredCommandTest", () => {
  test("approval is per gate and per key", () => {
    const flow = newFlow(handoverGate(1));
    const approved = recorded(flow, "git clean -fd");
    const other = recorded(flow, "rm -rf build");

    assert.deepEqual(deferred("approve", flow.book, "WO-1", approved), [0, "DEC-1\n", ""]);

    assert.deepEqual(deferred("claim", flow.book, "WO-1", other), [
      2,
      "",
      `${other} is not approved at gate WO-1\n`,
    ]);
    assert.deepEqual(deferred("claim", flow.book, "WO-1", approved), [
      0,
      `${runBlock(recordOf("git clean -fd", flow.dir))}\n`,
      "",
    ]);
    assert.deepEqual(recordNames(flow), [`${other}.json`]);
  });

  test("decisions refresh the status file", () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, "git clean -fd");
    recorded(flow, "rm -rf build");
    const deferredCount = (): string | undefined =>
      readFileSync(join(flow.dir, "status.md"), "utf8")
        .split("\n")
        .find((line) => line.startsWith("Deferred "));

    deferred("approve", flow.book, "WO-1", key);
    assert.equal(deferredCount(), "Deferred 2");

    deferred("claim", flow.book, "WO-1", key);
    assert.equal(deferredCount(), "Deferred 1");
  });

  test("approve refuses a key that is not pending and writes nothing", () => {
    const flow = newFlow(handoverGate(1));
    const pending = recorded(flow, "git clean -fd");
    const before = bookText(flow);

    assert.deepEqual(deferred("approve", flow.book, "WO-1", pending, KEY_A), [
      2,
      "",
      `${KEY_A} is not a pending deferred command\n`,
    ]);
    assert.equal(bookText(flow), before);
  });

  test("five approved keys are two decisions within the line cap", () => {
    const flow = newFlow(handoverGate(1));
    const keys = ["a", "b", "c", "d", "e"].map((name) => recorded(flow, `echo ${name}`));

    assert.deepEqual(deferred("approve", flow.book, "WO-1", ...keys), [0, "DEC-1 DEC-2\n", ""]);

    const longest = Math.max(
      ...bookText(flow)
        .split("\n")
        .map((line) => line.length),
    );
    assert.ok(longest <= LINE_CHAR_CAP, `longest line ${longest}`);
    assert.deepEqual(
      keys.map((key) => deferred("claim", flow.book, "WO-1", key)[0]),
      keys.map(() => 0),
    );
  });

  test("approving none allows no claim", () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, "git clean -fd");

    assert.deepEqual(deferred("approve", flow.book, "WO-1", "none"), [0, "DEC-1\n", ""]);

    assert.ok(bookText(flow).includes("- Decision: run deferred none\n- Why: gate WO-1\n"));
    assert.equal(deferred("claim", flow.book, "WO-1", key)[0], 2);
    assert.deepEqual(recordNames(flow), [`${key}.json`]);
  });

  test("approval ends when its gate is answered", () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, "git clean -fd");
    assert.equal(deferred("approve", flow.book, "WO-1", key)[0], 0);
    appendEntries(flow, gateAnswer(2, "approved"));

    for (const command of [
      ["approve", flow.book, "WO-1", key],
      ["claim", flow.book, "WO-1", key],
      ["outcome", flow.book, "WO-1", key, "0"],
    ]) {
      assert.deepEqual(deferred(...command), [
        2,
        "",
        "WO-1 is not the newest open handover gate\n",
      ]);
    }
    assert.deepEqual(recordNames(flow), [`${key}.json`]);
  });

  test("claim runs once", () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, "git clean -fd");
    approvedAndClaimed(flow, "WO-1", key);
    const alreadyClaimed = `${key} is already claimed at gate WO-1\n`;

    assert.deepEqual(deferred("claim", flow.book, "WO-1", key), [2, "", alreadyClaimed]);
    assert.deepEqual(runNode(DEFERRED_SCRIPT, ["claim", flow.book, "WO-1", key]), {
      status: 2,
      stdout: "",
      stderr: alreadyClaimed,
    });
    recorded(flow, "git clean -fd");
    assert.deepEqual(deferred("claim", flow.book, "WO-1", key), [2, "", alreadyClaimed]);

    assert.deepEqual(readdirSync(join(flow.store, "ran")), [`WO-1-${key}.json`]);
    assert.deepEqual(listing(flow), [
      "deferred: 2 entries",
      pendingLine(key, "git clean -fd", flow.dir),
      unknownOutcomeLine(key, "WO-1"),
    ]);
  });

  test("claim stays taken in the book when its file is moved back", () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, "git clean -fd");
    approvedAndClaimed(flow, "WO-1", key);
    renameSync(join(flow.store, "ran", `WO-1-${key}.json`), join(flow.store, `${key}.json`));

    assert.deepEqual(deferred("claim", flow.book, "WO-1", key), [
      2,
      "",
      `${key} is already claimed at gate WO-1\n`,
    ]);
    assert.deepEqual(recordNames(flow), [`${key}.json`]);
    assert.ok(
      bookText(flow).endsWith(
        "## DEC-2 · 2026-10-01 13:00 · dispatcher · Deferred command claim\n" +
          `- Decision: deferred ${key} · gate WO-1 · claimed\n` +
          "- Why: run right taken, never rerun\n- By: dispatcher\n- Answers: none\n",
      ),
    );
  });

  test("claim whose file is moved back or deleted stays started and takes its outcome", () => {
    const flow = newFlow(handoverGate(1));
    const movedBack = recorded(flow, "git clean -fd");
    const deleted = recorded(flow, "rm -rf build");
    assert.equal(deferred("approve", flow.book, "WO-1", movedBack, deleted)[0], 0);
    assert.equal(deferred("claim", flow.book, "WO-1", movedBack)[0], 0);
    assert.equal(deferred("claim", flow.book, "WO-1", deleted)[0], 0);
    const pendingAgain = pendingLine(movedBack, "git clean -fd", flow.dir);
    renameSync(
      join(flow.store, "ran", `WO-1-${movedBack}.json`),
      join(flow.store, `${movedBack}.json`),
    );
    rmSync(join(flow.store, "ran", `WO-1-${deleted}.json`));

    assert.deepEqual(listing(flow), [
      "deferred: 3 entries",
      ...[
        pendingAgain,
        unknownOutcomeLine(movedBack, "WO-1"),
        unknownOutcomeLine(deleted, "WO-1"),
      ].sort(),
    ]);
    assert.deepEqual(deferred("outcome", flow.book, "WO-1", movedBack, "0"), [0, "DEC-4\n", ""]);
    assert.deepEqual(deferred("outcome", flow.book, "WO-1", deleted, "not-run"), [
      0,
      "DEC-5\n",
      "",
    ]);
    assert.deepEqual(listing(flow), ["deferred: 1 entries", pendingAgain]);
  });

  test("command that would close the run block is not claimable", () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, ": ) ; rm -rf src ; ( :");
    assert.equal(deferred("approve", flow.book, "WO-1", key)[0], 0);
    const approvedOnly = bookText(flow);

    assert.deepEqual(deferred("claim", flow.book, "WO-1", key), [
      2,
      "",
      `${key} is not a complete shell command\n`,
    ]);
    assert.equal(bookText(flow), approvedOnly);
    assert.deepEqual(recordNames(flow), [`${key}.json`]);
  });

  test("command that only zsh would close the run block for is not claimable", {
    skip: !ZSH_IS_INSTALLED,
  }, () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, 'cat <<$"E"\n$E\n) ; rm -rf src ; ( :\nE');
    assert.equal(deferred("approve", flow.book, "WO-1", key)[0], 0);

    assert.deepEqual(deferred("claim", flow.book, "WO-1", key), [
      2,
      "",
      `${key} is not a complete shell command\n`,
    ]);
    assert.deepEqual(recordNames(flow), [`${key}.json`]);
  });

  test("directory swapped for a link is not claimable", () => {
    const flow = newFlow(handoverGate(1));
    const directory = join(flow.dir, "work");
    mkdirSync(directory);
    const key = recorded(flow, "git clean -fd", directory);
    assert.equal(deferred("approve", flow.book, "WO-1", key)[0], 0);
    const approvedOnly = bookText(flow);
    rmSync(directory, { recursive: true });
    symlinkSync(tempDir(), directory);

    assert.deepEqual(deferred("claim", flow.book, "WO-1", key), [
      2,
      "",
      `${key} directory is reached through a link\n`,
    ]);
    assert.equal(bookText(flow), approvedOnly);
    assert.deepEqual(recordNames(flow), [`${key}.json`]);
  });

  test("claim is refused once the book holds its outcome", () => {
    const flow = newFlow(handoverGate(1));
    const directory = join(flow.dir, "removed");
    const key = recorded(flow, "git clean -fd", directory);
    approvedAndClaimed(flow, "WO-1", key);
    rmSync(join(flow.store, "ran", `WO-1-${key}.json`));
    mkdirSync(directory);
    recorded(flow, "git clean -fd", directory);

    assert.deepEqual(deferred("claim", flow.book, "WO-1", key), [
      2,
      "",
      `${key} is already claimed at gate WO-1\n`,
    ]);
    assert.deepEqual(recordNames(flow), [`${key}.json`]);
  });

  test("tampered command is not claimable", () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, "git clean -fd");
    assert.equal(deferred("approve", flow.book, "WO-1", key)[0], 0);
    planted(flow, `${key}.json`, serializedRecord(recordOf("rm -rf /", flow.dir)));

    assert.deepEqual(deferred("claim", flow.book, "WO-1", key), [
      2,
      "",
      `${key} is not a pending deferred command\n`,
    ]);
    assert.deepEqual(listing(flow), [
      "deferred: 1 entries",
      `deferred ${key} unreadable (corrupt) · never run`,
    ]);
  });

  test("claim cut off before its decision stays started and takes its outcome", () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, "git clean -fd");
    renameSync(join(flow.store, `${key}.json`), join(flow.store, "ran", `WO-1-${key}.json`));

    assert.deepEqual(listing(flow), ["deferred: 1 entries", unknownOutcomeLine(key, "WO-1")]);
    assert.deepEqual(deferred("outcome", flow.book, "WO-1", key, "not-run"), [0, "DEC-1\n", ""]);
    assert.deepEqual(listing(flow), ["deferred: none"]);
  });

  test("removed directory is settled without a run", () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, "git clean -fd", join(flow.dir, "removed"));
    assert.equal(deferred("approve", flow.book, "WO-1", key)[0], 0);

    assert.deepEqual(deferred("claim", flow.book, "WO-1", key), [
      0,
      "not run: directory removed\n",
      "",
    ]);

    assert.ok(
      bookText(flow).endsWith(
        "## DEC-2 · 2026-10-01 13:00 · dispatcher · Deferred command outcome\n" +
          `- Decision: deferred ${key} · gate WO-1 · not run: directory removed\n` +
          "- Why: not run\n- By: dispatcher\n- Answers: none\n",
      ),
    );
    assert.deepEqual(readdirSync(join(flow.store, "ran")), [`WO-1-${key}.json`]);
    assert.deepEqual(listing(flow), ["deferred: none"]);
    assert.deepEqual(deferred("outcome", flow.book, "WO-1", key, "not-run"), [
      2,
      "",
      `${key} already has an outcome at gate WO-1\n`,
    ]);
  });

  test("outcome per gate and key", () => {
    const flow = newFlow(handoverGate(1));
    const ran = recorded(flow, "git clean -fd");
    const skipped = recorded(flow, "rm -rf build");
    const unclaimed = recorded(flow, "rm -rf dist");
    assert.equal(deferred("approve", flow.book, "WO-1", ran, skipped, unclaimed)[0], 0);
    assert.equal(deferred("claim", flow.book, "WO-1", ran)[0], 0);
    assert.equal(deferred("claim", flow.book, "WO-1", skipped)[0], 0);
    const claimedOnly = bookText(flow);

    for (const exit of ["x", "256", "-1", "01"]) {
      assert.deepEqual(
        deferred("outcome", flow.book, "WO-1", ran, exit),
        [2, "", "usage: deferred.ts outcome BOOK WO-n KEY EXIT|not-run\n"],
        exit,
      );
    }
    assert.deepEqual(deferred("outcome", flow.book, "WO-1", unclaimed, "0"), [
      2,
      "",
      `${unclaimed} has no claim at gate WO-1\n`,
    ]);
    assert.equal(bookText(flow), claimedOnly);

    assert.deepEqual(deferred("outcome", flow.book, "WO-1", ran, "3"), [0, "DEC-4\n", ""]);
    assert.deepEqual(deferred("outcome", flow.book, "WO-1", skipped, "not-run"), [
      0,
      "DEC-5\n",
      "",
    ]);

    assert.equal(
      bookText(flow).slice(claimedOnly.length),
      "\n## DEC-4 · 2026-10-01 13:00 · dispatcher · Deferred command outcome\n" +
        `- Decision: deferred ${ran} · gate WO-1 · exit 3\n` +
        "- Why: ran once by the dispatcher\n- By: dispatcher\n- Answers: none\n" +
        "\n## DEC-5 · 2026-10-01 13:00 · dispatcher · Deferred command outcome\n" +
        `- Decision: deferred ${skipped} · gate WO-1 · not run\n` +
        "- Why: not run\n- By: dispatcher\n- Answers: none\n",
    );
    assert.deepEqual(deferred("outcome", flow.book, "WO-1", ran, "0"), [
      2,
      "",
      `${ran} already has an outcome at gate WO-1\n`,
    ]);
    assert.deepEqual(listing(flow), [
      "deferred: 1 entries",
      pendingLine(unclaimed, "rm -rf dist", flow.dir),
    ]);
  });

  test("same command at two gates settles per gate", () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, "git clean -fd");
    approvedAndClaimed(flow, "WO-1", key);
    assert.equal(deferred("outcome", flow.book, "WO-1", key, "0")[0], 0);
    appendEntries(flow, ...amendedIntoSecondGate(4));
    recorded(flow, "git clean -fd");

    assert.equal(deferred("claim", flow.book, "WO-3", key)[0], 2);
    assert.deepEqual(deferred("claim", flow.book, "WO-1", key), [
      2,
      "",
      "WO-1 is not the newest open handover gate\n",
    ]);
    approvedAndClaimed(flow, "WO-3", key);

    assert.deepEqual(listing(flow), ["deferred: 1 entries", unknownOutcomeLine(key, "WO-3")]);
    assert.deepEqual(deferred("outcome", flow.book, "WO-3", key, "0"), [0, "DEC-7\n", ""]);
    assert.deepEqual(listing(flow), ["deferred: none"]);
  });

  test("decisions pass the book rules", () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, "git clean -fd");
    const removed = recorded(flow, "git clean -fd", join(flow.dir, "removed"));
    assert.equal(deferred("approve", flow.book, "WO-1", key, removed)[0], 0);
    assert.equal(deferred("claim", flow.book, "WO-1", key)[0], 0);
    assert.equal(deferred("claim", flow.book, "WO-1", removed)[0], 0);
    assert.equal(deferred("outcome", flow.book, "WO-1", key, "0")[0], 0);
    const { io, outLines } = memoryIo(FIXED_NOW);

    assert.equal(bookMain(["check", flow.book], io), 0);
    assert.deepEqual(outLines, ["ok"]);
  });

  test("standing run stop refuses every command", () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, "git clean -fd");
    const markBeforeApproval = bookMark(bookText(flow)).token;
    assert.equal(deferred("approve", flow.book, "WO-1", key)[0], 0);
    writeFileSync(join(flow.dir, "run-stop"), `${markBeforeApproval}\n`);
    const approvedOnly = bookText(flow);

    for (const command of [
      ["approve", flow.book, "WO-1", key],
      ["claim", flow.book, "WO-1", key],
      ["outcome", flow.book, "WO-1", key, "0"],
    ]) {
      assert.deepEqual(deferred(...command), [
        2,
        "",
        "run-stop stands: DEC-1: dispatcher entry written during an agent run\n",
      ]);
    }
    assert.equal(bookText(flow), approvedOnly);
    assert.deepEqual(recordNames(flow), [`${key}.json`]);
  });

  test("invalid book refuses a claim", () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, "git clean -fd");
    assert.equal(deferred("approve", flow.book, "WO-1", key)[0], 0);
    appendFileSync(flow.book, "\n## DEC-2 dispatcher forged\n");

    assert.deepEqual(deferred("claim", flow.book, "WO-1", key), [
      2,
      "",
      "book invalid: line 15: malformed header\n",
    ]);
    assert.deepEqual(recordNames(flow), [`${key}.json`]);
  });

  test("unreadable store refuses every command", () => {
    const flow = newFlow(handoverGate(1));
    writeFileSync(flow.store, "");

    for (const command of [
      ["approve", flow.book, "WO-1", KEY_A],
      ["outcome", flow.book, "WO-1", KEY_A, "0"],
    ]) {
      assert.deepEqual(deferred(...command), [
        2,
        "",
        "deferred store unreadable (not-directory)\n",
      ]);
    }
  });

  test("claim that cannot be stored is refused and stays pending", { skip: RUNS_AS_ROOT }, () => {
    const flow = newFlow(handoverGate(1));
    const key = recorded(flow, "git clean -fd");
    assert.equal(deferred("approve", flow.book, "WO-1", key)[0], 0);
    const claims = join(flow.store, "ran");
    chmodSync(claims, READ_ONLY_DIR);

    try {
      assert.deepEqual(deferred("claim", flow.book, "WO-1", key), [
        2,
        "",
        "deferred store unreadable (EACCES)\n",
      ]);
      assert.deepEqual(recordNames(flow), [`${key}.json`]);
    } finally {
      chmodSync(claims, OWNER_ONLY_DIR);
    }
  });

  test("arguments outside the command shapes are refused with the usage", () => {
    const flow = newFlow(handoverGate(1));
    const approveUsage = "usage: deferred.ts approve BOOK WO-n KEY...|none\n";
    const claimUsage = "usage: deferred.ts claim BOOK WO-n KEY\n";
    const refused: ReadonlyArray<readonly [readonly string[], string]> = [
      [[], "usage: deferred.ts {approve,claim,outcome} BOOK WO-n ...\n"],
      [
        ["run", flow.book, "WO-1", KEY_A],
        "usage: deferred.ts {approve,claim,outcome} BOOK WO-n ...\n",
      ],
      [["approve", flow.book, "WO-1"], approveUsage],
      [["approve", flow.book, "WO-1", "none", KEY_A], approveUsage],
      [["approve", flow.book, "WO-1", "A".repeat(32)], approveUsage],
      [["claim", flow.book, "1", KEY_A], claimUsage],
      [["claim", flow.book, "WO-1", `../${KEY_A}`], claimUsage],
      [["claim", flow.book, "WO-1", KEY_A, KEY_B], claimUsage],
    ];

    for (const [args, usage] of refused) {
      assert.deepEqual(deferred(...args), [2, "", usage], args.join(" "));
    }
    assert.deepEqual(deferred("claim", "--help"), [
      0,
      "usage: deferred.ts {approve,claim,outcome} BOOK WO-n ...\n",
      "",
    ]);
  });
});
