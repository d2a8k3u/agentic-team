import assert from "node:assert/strict";
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { describe, type TestContext, test } from "node:test";
import {
  BookLockTimeout,
  BookLockUnavailable,
  BookNotFound,
  LOCK_WAIT_LIMIT_MS,
  LockLost,
  withBookLock,
} from "../skills/agentic-team-flow/scripts/book_lock.ts";
import { tempDir } from "./support.ts";

const HOLDER_SCRIPT = join(import.meta.dirname, "fixtures", "hold_book_lock.ts");
const BOOK_SCRIPT = join(
  import.meta.dirname,
  "..",
  "skills",
  "agentic-team-flow",
  "scripts",
  "book.ts",
);
const FLOW_SCRIPT = join(dirname(BOOK_SCRIPT), "flow.ts");
const FLOW_BOOK_HEADER =
  "# Book — concurrent\n\nSlug concurrent · Branch feat/concurrent · Base abc1234 · Started 2026-10-01\n";
const CLI_HOLD_MS = 70_000;
const WAITER_GRACE_MS = 2_000;
const BOOK_NAME = "book.md";
const BOOK_TEXT = "# Book\n";
const FOREIGN_TOKEN = "0123456789abcdef";
const LONG_HOLD_MS = 10_000;
const WAITER_LIMIT_MS = 500;
const STEAL_LIMIT_MS = 5_000;
const PARALLEL_HOLDERS = 16;

interface LockRecord {
  readonly pid: number;
  readonly token: string;
}

interface Blocker {
  readonly lockPath: string;
  readonly holderPid: number | null;
}

interface Holder {
  readonly pid: number;
  readonly kill: () => Promise<void>;
}

interface SpawnedRun {
  readonly code: number | null;
  readonly stdout: string;
}

interface CheckRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly elapsedMs: number;
}

function newBook(): string {
  const bookPath = join(tempDir(), BOOK_NAME);
  writeFileSync(bookPath, BOOK_TEXT);
  return bookPath;
}

function filesBeside(bookPath: string): string[] {
  return readdirSync(dirname(bookPath)).sort();
}

function readText(path: string): string {
  return readFileSync(path, "utf8");
}

function recordIn(lockPath: string): LockRecord {
  return JSON.parse(readText(lockPath));
}

function beaconOf(lockPath: string, token: string): string {
  return `${lockPath}.${token}.fifo`;
}

function makeReaderlessBeacon(beaconPath: string): void {
  mkdirSync(dirname(beaconPath), { recursive: true });
  execFileSync("mkfifo", [beaconPath]);
}

function hasEnded(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}

async function kill(child: ChildProcess): Promise<void> {
  if (hasEnded(child)) return;
  child.kill("SIGKILL");
  await once(child, "exit");
}

async function startHolder(
  t: TestContext,
  bookPath: string,
  holdMs: number = LONG_HOLD_MS,
): Promise<Holder> {
  const holder = spawn(process.execPath, [HOLDER_SCRIPT, bookPath, String(holdMs)], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  t.after(() => kill(holder));
  await new Promise<void>((resolve, reject) => {
    holder.stdout.once("data", () => resolve());
    holder.once("exit", (code, signal) =>
      reject(new Error(`holder ended before holding the lock: ${code ?? signal}`)),
    );
  });
  assert.ok(holder.pid !== undefined);
  return { pid: holder.pid, kill: () => kill(holder) };
}

async function startKilledHolder(t: TestContext, bookPath: string): Promise<Holder> {
  const holder = await startHolder(t, bookPath);
  await holder.kill();
  return holder;
}

function reapedChildPid(): number {
  const { pid } = spawnSync(process.execPath, ["-e", ""]);
  return pid;
}

async function appendUnderLock(t: TestContext, bookPath: string, line: string): Promise<unknown> {
  const holder = spawn(process.execPath, [HOLDER_SCRIPT, bookPath, "0", line], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  t.after(() => kill(holder));
  const [exitCode] = await once(holder, "exit");
  return exitCode;
}

function timeoutOfWaiter(bookPath: string): BookLockTimeout {
  try {
    withBookLock(bookPath, () => assert.fail("work ran under a held lock"), WAITER_LIMIT_MS);
  } catch (error) {
    if (error instanceof BookLockTimeout) return error;
    throw error;
  }
  return assert.fail("waiter acquired a held lock");
}

function assertWaiterBlockedBy(bookPath: string, expected: Blocker): void {
  const { lockPath, holderPid } = timeoutOfWaiter(bookPath);
  assert.deepEqual({ lockPath, holderPid }, expected);
}

test("runs work and leaves no lock files", () => {
  const bookPath = newBook();

  assert.equal(
    withBookLock(bookPath, () => "result"),
    "result",
  );
  assert.deepEqual(filesBeside(bookPath), [BOOK_NAME]);
});

test("missing book raises BookNotFound", () => {
  const bookPath = join(tempDir(), "absent.md");

  assert.throws(
    () => withBookLock(bookPath, () => assert.fail("work ran without a book")),
    (error) => error instanceof BookNotFound && error.bookPath === bookPath,
  );
  assert.deepEqual(filesBeside(bookPath), []);
});

test("unbounded wait limits are rejected before locking", () => {
  const bookPath = newBook();

  for (const waitLimitMs of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
    assert.throws(
      () =>
        withBookLock(bookPath, () => assert.fail("work ran with an unbounded wait"), waitLimitMs),
      (error) =>
        error instanceof RangeError &&
        error.message === `wait limit must be a finite number of ms >= 0: ${waitLimitMs}`,
    );
  }
  assert.deepEqual(filesBeside(bookPath), [BOOK_NAME]);
});

test("work error releases the lock", () => {
  const bookPath = newBook();
  const workError = new Error("work failed");

  assert.throws(
    () =>
      withBookLock(bookPath, () => {
        throw workError;
      }),
    (error) => error === workError,
  );
  assert.equal(
    withBookLock(bookPath, () => "acquired", 0),
    "acquired",
  );
});

test("live holder is never stolen", async (t) => {
  const bookPath = newBook();
  const lockPath = `${bookPath}.lock`;
  const { pid: holderPid } = await startHolder(t, bookPath);
  const heldRecord = readText(lockPath);

  const timeout = timeoutOfWaiter(bookPath);

  assert.equal(
    timeout.message,
    `book lock held: ${lockPath} (pid ${holderPid}); remove it if no flow command runs`,
  );
  assert.deepEqual(
    { lockPath: timeout.lockPath, holderPid: timeout.holderPid },
    { lockPath, holderPid },
  );
  assert.equal(readText(lockPath), heldRecord);
  assert.equal(readText(bookPath), BOOK_TEXT);
});

test("killed holder is stolen within 5 s", async (t) => {
  const bookPath = newBook();
  const lockPath = `${bookPath}.lock`;
  await startKilledHolder(t, bookPath);
  const deadBeacon = beaconOf(lockPath, recordIn(lockPath).token);

  const startedAt = performance.now();
  const result = withBookLock(bookPath, () => "acquired", STEAL_LIMIT_MS);
  const stealMs = performance.now() - startedAt;

  t.diagnostic(`steal took ${stealMs.toFixed(1)} ms`);
  assert.equal(result, "acquired");
  assert.ok(stealMs <= STEAL_LIMIT_MS, `steal took ${stealMs} ms`);
  assert.ok(!existsSync(deadBeacon));
  assert.deepEqual(filesBeside(bookPath), [BOOK_NAME]);
});

test("liveness ignores the recorded pid when the holder lives", async (t) => {
  const bookPath = newBook();
  const lockPath = `${bookPath}.lock`;
  await startHolder(t, bookPath);
  const reapedPid = reapedChildPid();
  const foreignViewRecord = JSON.stringify({ pid: reapedPid, token: recordIn(lockPath).token });
  writeFileSync(lockPath, foreignViewRecord);

  assertWaiterBlockedBy(bookPath, { lockPath, holderPid: reapedPid });

  assert.equal(readText(lockPath), foreignViewRecord);
  assert.equal(readText(bookPath), BOOK_TEXT);
});

test("liveness ignores the recorded pid when the holder died", async (t) => {
  const bookPath = newBook();
  const lockPath = `${bookPath}.lock`;
  await startKilledHolder(t, bookPath);
  writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: recordIn(lockPath).token }));

  assert.equal(
    withBookLock(bookPath, () => "acquired", STEAL_LIMIT_MS),
    "acquired",
  );
  assert.deepEqual(filesBeside(bookPath), [BOOK_NAME]);
});

test("invalid records fail closed", async (t) => {
  const invalidRecords = [
    { name: "pid 0", record: `{"pid":0,"token":"${FOREIGN_TOKEN}"}`, token: FOREIGN_TOKEN },
    { name: "pid -1", record: `{"pid":-1,"token":"${FOREIGN_TOKEN}"}`, token: FOREIGN_TOKEN },
    { name: 'pid "7"', record: `{"pid":"7","token":"${FOREIGN_TOKEN}"}`, token: FOREIGN_TOKEN },
    { name: "token ../x", record: `{"pid":${process.pid},"token":"../x"}`, token: "../x" },
    { name: "empty", record: "", token: null },
  ];

  for (const { name, record, token } of invalidRecords) {
    await t.test(name, () => {
      const bookPath = newBook();
      const lockPath = `${bookPath}.lock`;
      writeFileSync(lockPath, record);
      const readerlessBeacon = token === null ? null : beaconOf(lockPath, token);
      if (readerlessBeacon !== null) makeReaderlessBeacon(readerlessBeacon);

      assertWaiterBlockedBy(bookPath, { lockPath, holderPid: null });

      assert.equal(readText(lockPath), record);
      if (readerlessBeacon !== null) assert.ok(existsSync(readerlessBeacon));
    });
  }
});

test("deleted beacon of a live holder is not stolen", async (t) => {
  const bookPath = newBook();
  const lockPath = `${bookPath}.lock`;
  const { pid: holderPid } = await startHolder(t, bookPath);
  const heldRecord = readText(lockPath);
  unlinkSync(beaconOf(lockPath, recordIn(lockPath).token));

  assertWaiterBlockedBy(bookPath, { lockPath, holderPid });

  assert.equal(readText(lockPath), heldRecord);
  assert.equal(readText(bookPath), BOOK_TEXT);
});

test("stale guard ends in a timeout naming the guard", async (t) => {
  const bookPath = newBook();
  const lockPath = `${bookPath}.lock`;
  const guardPath = `${lockPath}.steal`;
  await startKilledHolder(t, bookPath);
  const deadRecord = readText(lockPath);
  const killedStealerPid = reapedChildPid();
  writeFileSync(guardPath, JSON.stringify({ pid: killedStealerPid, token: FOREIGN_TOKEN }));

  const timeout = timeoutOfWaiter(bookPath);

  assert.equal(
    timeout.message,
    `book lock held: ${guardPath} (pid ${killedStealerPid}); remove it if no flow command runs`,
  );
  assert.equal(timeout.lockPath, guardPath);
  assert.equal(readText(lockPath), deadRecord);
});

test("lost lock is a defect", () => {
  const bookPath = newBook();
  const lockPath = `${bookPath}.lock`;
  const foreignRecord = JSON.stringify({ pid: process.pid, token: FOREIGN_TOKEN });

  assert.throws(
    () => withBookLock(bookPath, () => writeFileSync(lockPath, foreignRecord)),
    (error) => error instanceof LockLost && error.lockPath === lockPath,
  );
  assert.deepEqual(filesBeside(bookPath), [BOOK_NAME, `${BOOK_NAME}.lock`]);
});

test("unwritable dir raises BookLockUnavailable", (t) => {
  const bookPath = newBook();
  const bookDir = dirname(bookPath);
  chmodSync(bookDir, 0o500);
  t.after(() => chmodSync(bookDir, 0o700));

  assert.throws(
    () => withBookLock(bookPath, () => assert.fail("work ran without a lock")),
    (error) =>
      error instanceof BookLockUnavailable && error.message === `cannot lock: ${bookPath}.lock`,
  );
  assert.deepEqual(filesBeside(bookPath), [BOOK_NAME]);
});

test("sixteen holders append without interleaving", async (t) => {
  const bookPath = newBook();
  const lines = Array.from({ length: PARALLEL_HOLDERS }, (_, index) => `LINE-${index + 1}`);

  const exitCodes = await Promise.all(lines.map((line) => appendUnderLock(t, bookPath, line)));

  assert.deepEqual(
    exitCodes,
    lines.map(() => 0),
  );
  const bookText = readText(bookPath);
  assert.ok(bookText.startsWith(BOOK_TEXT));
  assert.deepEqual(bookText.slice(BOOK_TEXT.length).split("\n").sort(), ["", ...lines].sort());
  assert.deepEqual(filesBeside(bookPath), [BOOK_NAME]);
});

function timedCheck(bookPath: string, timeoutMs: number): CheckRun {
  const startedAt = performance.now();
  const { status, stdout, stderr, error } = spawnSync(
    process.execPath,
    [BOOK_SCRIPT, "check", bookPath],
    { encoding: "utf8", timeout: timeoutMs },
  );
  const elapsedMs = performance.now() - startedAt;
  if (error) throw error;
  return { status, stdout, stderr, elapsedMs };
}

describe("cli", () => {
  test("killed holder released within 5 s", async (t) => {
    const bookPath = newBook();
    await startKilledHolder(t, bookPath);

    const { status, stdout, elapsedMs } = timedCheck(bookPath, STEAL_LIMIT_MS);

    t.diagnostic(`check took ${elapsedMs.toFixed(1)} ms`);
    assert.deepEqual([status, stdout], [0, "ok\n"]);
    assert.ok(elapsedMs <= STEAL_LIMIT_MS, `check took ${elapsedMs} ms`);
  });

  test("waiter gives up at 60 s naming the lock", async (t) => {
    const bookPath = newBook();
    const lockPath = `${bookPath}.lock`;
    const { pid: holderPid } = await startHolder(t, bookPath, CLI_HOLD_MS);

    const { status, stdout, stderr, elapsedMs } = timedCheck(bookPath, CLI_HOLD_MS);

    t.diagnostic(`waiter gave up after ${elapsedMs.toFixed(1)} ms`);
    assert.deepEqual(
      [status, stdout, stderr],
      [
        2,
        "",
        `book lock held: ${lockPath} (pid ${holderPid}); remove it if no flow command runs\n`,
      ],
    );
    assert.ok(elapsedMs >= LOCK_WAIT_LIMIT_MS, `waiter gave up after ${elapsedMs} ms`);
    assert.ok(elapsedMs <= LOCK_WAIT_LIMIT_MS + WAITER_GRACE_MS, `waited ${elapsedMs} ms`);
    assert.equal(readText(bookPath), BOOK_TEXT);
  });
});

function flowBook(): string {
  const flowDir = join(tempDir(), ".agent-docs", "concurrent");
  mkdirSync(flowDir, { recursive: true });
  const bookPath = join(flowDir, BOOK_NAME);
  writeFileSync(bookPath, FLOW_BOOK_HEADER);
  return bookPath;
}

function taskDraft(bookPath: string, task: number): string {
  const draftPath = join(dirname(bookPath), `draft-${task}.md`);
  writeFileSync(
    draftPath,
    `## WO-a · dispatcher → engineer · Task ${task}\n` +
      `- Read: packets/task-${task}.md\n` +
      "- Do: impl per packet\n" +
      "- Done when: Test line green\n",
  );
  return draftPath;
}

async function spawnedRun(script: string, args: readonly string[]): Promise<SpawnedRun> {
  const child = spawn(process.execPath, [script, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  const [code] = await once(child, "close");
  return { code: typeof code === "number" ? code : null, stdout };
}

describe("concurrent append", () => {
  test("16 parallel appends keep every entry while checks stay ok", async (t) => {
    const bookPath = flowBook();
    const tasks = Array.from({ length: PARALLEL_HOLDERS }, (_, index) => index + 1);
    const drafts = tasks.map((task) => taskDraft(bookPath, task));
    const checks: SpawnedRun[] = [];
    let appending = true;
    const checking = (async () => {
      while (appending) checks.push(await spawnedRun(BOOK_SCRIPT, ["check", bookPath]));
    })();

    const startedAt = performance.now();
    const appends = await Promise.all(
      drafts.map((draft) => spawnedRun(FLOW_SCRIPT, ["append", bookPath, draft])),
    );
    const wallMs = performance.now() - startedAt;
    appending = false;
    await checking;

    const perAppendMs = wallMs / PARALLEL_HOLDERS;
    t.diagnostic(
      `${PARALLEL_HOLDERS} appends: ${wallMs.toFixed(0)} ms, ${perAppendMs.toFixed(0)} ms each`,
    );
    assert.deepEqual(
      appends.map((run) => run.code),
      tasks.map(() => 0),
    );
    const titles = new Map(
      [...readText(bookPath).matchAll(/^## (WO-\d+) · [^·]+ · [^·]+ · (Task \d+)$/gmu)].map(
        (match) => [match[1], match[2]],
      ),
    );
    assert.deepEqual([...titles.keys()].sort(), tasks.map((task) => `WO-${task}`).sort());
    assert.deepEqual([...titles.values()].sort(), tasks.map((task) => `Task ${task}`).sort());
    assert.ok(checks.length > 0);
    assert.deepEqual(
      checks.filter((run) => run.code !== 0 || run.stdout !== "ok\n"),
      [],
    );
  });
});
