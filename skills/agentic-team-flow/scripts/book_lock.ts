import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fsyncSync,
  linkSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { performance } from "node:perf_hooks";

export const LOCK_WAIT_LIMIT_MS = 60_000;
export const MKFIFO_TIMEOUT_MS = 5_000;

const TOKEN_BYTES = 8;
const TOKEN_PATTERN = /^[0-9a-f]{16}$/;
const BEACON_MODE = "600";
const RECORD_MODE = 0o600;
const RETRY_BASE_MS = 25;
const RETRY_JITTER_MS = 25;
const sleepCell = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
const UNAVAILABLE_ERRNOS: ReadonlySet<string> = new Set(["EPERM", "EACCES", "ENOTSUP", "EXDEV"]);
const LIVE_HOLDER_ERRNOS: ReadonlySet<string> = new Set(["ENOENT", "EACCES", "EPERM"]);

export class BookNotFound extends Error {
  readonly bookPath: string;

  constructor(bookPath: string) {
    super(`book not found: ${bookPath}`);
    this.name = "BookNotFound";
    this.bookPath = bookPath;
  }
}

export class BookLockUnavailable extends Error {
  readonly lockPath: string;

  constructor(lockPath: string, cause: unknown) {
    super(`cannot lock: ${lockPath}`, { cause });
    this.name = "BookLockUnavailable";
    this.lockPath = lockPath;
  }
}

export class BookLockTimeout extends Error {
  readonly lockPath: string;
  readonly holderPid: number | null;

  constructor(lockPath: string, holderPid: number | null) {
    super(
      `book lock held: ${lockPath} (pid ${holderPid ?? "unknown"}); remove it if no flow command runs`,
    );
    this.name = "BookLockTimeout";
    this.lockPath = lockPath;
    this.holderPid = holderPid;
  }
}

export class LockLost extends Error {
  readonly lockPath: string;

  constructor(lockPath: string) {
    super(`book lock lost while held: ${lockPath}`);
    this.name = "LockLost";
    this.lockPath = lockPath;
  }
}

interface LockRecord {
  readonly pid: number;
  readonly token: string;
}

interface Claim {
  readonly lockPath: string;
  readonly token: string;
  readonly beaconPath: string;
  readonly tempPath: string;
}

interface Blocker {
  readonly path: string;
  readonly holderPid: number | null;
  readonly retryAtOnce: boolean;
}

export function withBookLock<T>(
  bookPath: string,
  work: () => T,
  waitLimitMs: number = LOCK_WAIT_LIMIT_MS,
): T {
  requireBoundedWait(waitLimitMs);
  requireBook(bookPath);
  const claim = newClaim(`${bookPath}.lock`);
  const deadline = performance.now() + waitLimitMs;
  return withBeacon(claim, () => {
    acquire(claim, deadline);
    try {
      return work();
    } finally {
      release(claim);
    }
  });
}

function requireBoundedWait(waitLimitMs: number): void {
  if (Number.isFinite(waitLimitMs) && waitLimitMs >= 0) return;
  throw new RangeError(`wait limit must be a finite number of ms >= 0: ${waitLimitMs}`);
}

function requireBook(bookPath: string): void {
  try {
    statSync(bookPath);
  } catch (error) {
    if (errnoOf(error) === "ENOENT") throw new BookNotFound(bookPath);
    throw error;
  }
}

function newClaim(lockPath: string): Claim {
  const token = randomBytes(TOKEN_BYTES).toString("hex");
  return {
    lockPath,
    token,
    beaconPath: beaconPathOf(lockPath, token),
    tempPath: tempPathOf(lockPath, token),
  };
}

function beaconPathOf(lockPath: string, token: string): string {
  return `${lockPath}.${token}.fifo`;
}

function tempPathOf(lockPath: string, token: string): string {
  return `${lockPath}.${token}.tmp`;
}

function withBeacon<T>(claim: Claim, body: () => T): T {
  createBeacon(claim);
  try {
    const beaconFd = openSync(claim.beaconPath, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      return body();
    } finally {
      closeSync(beaconFd);
    }
  } finally {
    unlinkIfPresent(claim.beaconPath);
  }
}

function createBeacon(claim: Claim): void {
  const { error, status, signal, stderr } = spawnSync(
    "mkfifo",
    ["-m", BEACON_MODE, "--", claim.beaconPath],
    {
      shell: false,
      timeout: MKFIFO_TIMEOUT_MS,
      stdio: ["ignore", "ignore", "pipe"],
      encoding: "utf8",
    },
  );
  if (error === undefined && status === 0) return;
  unlinkIfPresent(claim.beaconPath);
  throw new BookLockUnavailable(
    claim.lockPath,
    error ?? new Error(`mkfifo ended with status ${status}, signal ${signal}: ${stderr.trim()}`),
  );
}

function acquire(claim: Claim, deadline: number): void {
  try {
    writeRecord(claim);
    waitForLock(claim, deadline);
  } finally {
    unlinkIfPresent(claim.tempPath);
  }
}

function writeRecord(claim: Claim): void {
  const record: LockRecord = { pid: process.pid, token: claim.token };
  try {
    const tempFd = openSync(claim.tempPath, "wx", RECORD_MODE);
    try {
      writeSync(tempFd, JSON.stringify(record));
      fsyncSync(tempFd);
    } finally {
      closeSync(tempFd);
    }
  } catch (error) {
    throw unavailableOrDefect(claim.lockPath, error);
  }
}

function waitForLock(claim: Claim, deadline: number): void {
  for (;;) {
    const blocker = blockerOfAttempt(claim);
    if (blocker === null) return;
    const remainingMs = deadline - performance.now();
    if (remainingMs <= 0) throw new BookLockTimeout(blocker.path, blocker.holderPid);
    if (!blocker.retryAtOnce) sleep(Math.min(remainingMs, retryDelayMs()));
  }
}

function blockerOfAttempt(claim: Claim): Blocker | null {
  if (linkRecordAs(claim, claim.lockPath)) return null;
  const holder = readRecord(claim.lockPath);
  if (holder === "absent") return { path: claim.lockPath, holderPid: null, retryAtOnce: true };
  if (holder === "invalid") return { path: claim.lockPath, holderPid: null, retryAtOnce: false };
  if (!holderIsGone(claim.lockPath, holder)) {
    return { path: claim.lockPath, holderPid: holder.pid, retryAtOnce: false };
  }
  return blockerAfterSteal(claim, holder);
}

function holderIsGone(lockPath: string, holder: LockRecord): boolean {
  let writerFd: number;
  try {
    writerFd = openSync(
      beaconPathOf(lockPath, holder.token),
      constants.O_WRONLY | constants.O_NONBLOCK,
    );
  } catch (error) {
    const errno = errnoOf(error);
    if (errno === "ENXIO") return true;
    if (errno !== null && LIVE_HOLDER_ERRNOS.has(errno)) return false;
    throw error;
  }
  closeSync(writerFd);
  return false;
}

function blockerAfterSteal(claim: Claim, deadHolder: LockRecord): Blocker {
  const guardPath = `${claim.lockPath}.steal`;
  if (!linkRecordAs(claim, guardPath)) {
    const stealer = readRecord(guardPath);
    const stealerPid = stealer === "absent" || stealer === "invalid" ? null : stealer.pid;
    return { path: guardPath, holderPid: stealerPid, retryAtOnce: false };
  }
  try {
    removeLockOf(claim.lockPath, deadHolder);
  } finally {
    unlinkSync(guardPath);
  }
  return { path: claim.lockPath, holderPid: null, retryAtOnce: true };
}

function removeLockOf(lockPath: string, deadHolder: LockRecord): void {
  const holder = readRecord(lockPath);
  if (holder === "absent" || holder === "invalid" || holder.token !== deadHolder.token) return;
  unlinkSync(lockPath);
  unlinkIfPresent(beaconPathOf(lockPath, deadHolder.token));
  unlinkIfPresent(tempPathOf(lockPath, deadHolder.token));
}

function linkRecordAs(claim: Claim, path: string): boolean {
  try {
    linkSync(claim.tempPath, path);
    return true;
  } catch (error) {
    if (errnoOf(error) === "EEXIST") return false;
    throw unavailableOrDefect(claim.lockPath, error);
  }
}

function retryDelayMs(): number {
  return RETRY_BASE_MS + Math.random() * RETRY_JITTER_MS;
}

function sleep(ms: number): void {
  Atomics.wait(sleepCell, 0, 0, ms);
}

function release(claim: Claim): void {
  const holder = readRecord(claim.lockPath);
  if (holder === "absent" || holder === "invalid" || holder.token !== claim.token) {
    throw new LockLost(claim.lockPath);
  }
  unlinkSync(claim.lockPath);
}

function readRecord(path: string): LockRecord | "absent" | "invalid" {
  try {
    return parseRecord(readFileSync(path, "utf8")) ?? "invalid";
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return "absent";
    throw error;
  }
}

function parseRecord(text: string): LockRecord | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  if (typeof value !== "object" || value === null) return null;
  if (!("pid" in value) || !("token" in value)) return null;
  const { pid, token } = value;
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return null;
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return null;
  return { pid, token };
}

function unlinkIfPresent(path: string): void {
  try {
    unlinkSync(path);
  } catch (error) {
    if (errnoOf(error) !== "ENOENT") throw error;
  }
}

function unavailableOrDefect(lockPath: string, error: unknown): unknown {
  const errno = errnoOf(error);
  return errno !== null && UNAVAILABLE_ERRNOS.has(errno)
    ? new BookLockUnavailable(lockPath, error)
    : error;
}

function errnoOf(error: unknown): string | null {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : null;
}
