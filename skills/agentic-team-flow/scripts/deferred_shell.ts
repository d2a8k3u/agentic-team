import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import { readSmallFile, replaceFile } from "./atomic_file.ts";
import type { Entry } from "./book_core.ts";
import {
  CLAIMED_NAME_PATTERN,
  CLAIMED_READ_CAP,
  CORRUPT_CODE,
  type DeferredRecord,
  deferredLines,
  isRecordable,
  KEY_PATTERN,
  PENDING_NAME_PATTERN,
  PENDING_READ_CAP,
  parseRecord,
  RECORD_CAP,
  RecordRefused,
  recordKey,
  type StoredRecord,
  serializedRecord,
  unreadableStoreLines,
  WORK_ORDER_PATTERN,
  withBookClaims,
  withoutSettled,
} from "./deferred_core.ts";
import { isSystemError } from "./paths.ts";
import { rosterRoles } from "./roster.ts";
import { decodeUtf8 } from "./text.ts";

const STORE_NAME = "deferred";
const CLAIMED_DIR_NAME = "ran";
const IGNORE_NAME = ".gitignore";
const IGNORE_EVERYTHING = "*\n";
const RECORD_SUFFIX = ".json";
const STORE_DIR_MODE = 0o700;
const RECORD_MAX_BYTES = 64 * 1_024;
const NOT_DIRECTORY_CODE = "not-directory";
const TOO_MANY_CODE = "too-many";
const UNKNOWN_CODE = "unknown";
const EXISTS_CODE = "EEXIST";
const ABSENT_CODE = "ENOENT";
const NOT_RECORDABLE = "not recordable";
const STORE_FULL = "store full";
const SYNTAX_CHECK_TIMEOUT_MS = 10_000;
const SYNTAX_CHECKS: readonly SyntaxCheck[] = [
  { shell: "bash", parseOnlyFlags: ["-n"] },
  { shell: "zsh", parseOnlyFlags: ["-fn"] },
];

type FolderKind = "absent" | "directory" | "foreign";

type SyntaxVerdict = "complete" | "refused" | "not-installed";

interface SyntaxCheck {
  readonly shell: string;
  readonly parseOnlyFlags: readonly string[];
}

export type RunDirectory = "real" | "linked" | "absent";

interface StoreListing {
  readonly pendingKeys: readonly string[];
  readonly claimed: readonly StoredRecord[];
  readonly foreign: number;
}

export class StoreUnreadable extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`deferred store unreadable (${code})`);
    this.name = "StoreUnreadable";
    this.code = code;
  }
}

export function recordDeferred(flowDir: string, record: DeferredRecord): void {
  if (!isRecordable(record, rosterRoles())) throw new RecordRefused(NOT_RECORDABLE);
  const name = `${recordKey(record.command, record.cwd)}${RECORD_SUFFIX}`;
  try {
    storeAccess(() => {
      const store = usableStore(flowDir);
      const held = readdirSync(store).filter((other) => PENDING_NAME_PATTERN.test(other));
      if (held.length >= RECORD_CAP && !held.includes(name)) throw new RecordRefused(STORE_FULL);
      replaceFile(join(store, name), serializedRecord(record));
    });
  } catch (error) {
    if (error instanceof StoreUnreadable) throw new RecordRefused(`store refused (${error.code})`);
    throw error;
  }
}

function storeAccess<Result>(work: () => Result): Result {
  try {
    return work();
  } catch (error) {
    if (isSystemError(error)) throw new StoreUnreadable(error.code ?? UNKNOWN_CODE);
    throw error;
  }
}

function usableStore(flowDir: string): string {
  const store = join(flowDir, STORE_NAME);
  for (const folder of [store, join(store, CLAIMED_DIR_NAME)]) {
    if (folderKind(folder) === "absent") makeFolder(folder);
    if (folderKind(folder) !== "directory") throw new StoreUnreadable(NOT_DIRECTORY_CODE);
  }
  const ignoreFile = join(store, IGNORE_NAME);
  if (!holdsText(ignoreFile, IGNORE_EVERYTHING)) replaceFile(ignoreFile, IGNORE_EVERYTHING);
  return store;
}

function folderKind(path: string): FolderKind {
  const status = lstatSync(path, { throwIfNoEntry: false });
  if (status === undefined) return "absent";
  return status.isDirectory() ? "directory" : "foreign";
}

function makeFolder(path: string): void {
  try {
    mkdirSync(path, { mode: STORE_DIR_MODE });
  } catch (error) {
    if (!isSystemError(error) || error.code !== EXISTS_CODE) throw error;
  }
}

function holdsText(path: string, text: string): boolean {
  const file = readSmallFile(path, Buffer.byteLength(text, "utf8"));
  return file.kind === "read" && file.bytes.equals(Buffer.from(text, "utf8"));
}

export function readDeferred(flowDir: string): readonly StoredRecord[] {
  const store = join(flowDir, STORE_NAME);
  const listing = storeAccess(() => storeListing(store));
  if (listing === null) return [];
  const roles = rosterRoles();
  const pending = listing.pendingKeys.flatMap((key) => {
    const stored = storedRecord(store, key, roles);
    return stored === null ? [] : [stored];
  });
  const foreign: readonly StoredRecord[] =
    listing.foreign > 0 ? [{ kind: "foreign", count: listing.foreign }] : [];
  return [...pending, ...listing.claimed, ...foreign];
}

function storeListing(store: string): StoreListing | null {
  const kind = folderKind(store);
  if (kind === "absent") return null;
  if (kind !== "directory") throw new StoreUnreadable(NOT_DIRECTORY_CODE);
  const pendingKeys: string[] = [];
  let foreign = 0;
  for (const name of readdirSync(store)) {
    if (name === IGNORE_NAME || name === CLAIMED_DIR_NAME) continue;
    const key = PENDING_NAME_PATTERN.exec(name)?.groups?.key;
    if (key === undefined) foreign += 1;
    else pendingKeys.push(key);
    if (pendingKeys.length > PENDING_READ_CAP) throw new StoreUnreadable(TOO_MANY_CODE);
  }
  const claims = claimListing(join(store, CLAIMED_DIR_NAME));
  return { pendingKeys, claimed: claims.claimed, foreign: foreign + claims.foreign };
}

function claimListing(folder: string): Pick<StoreListing, "claimed" | "foreign"> {
  const kind = folderKind(folder);
  if (kind === "absent") return { claimed: [], foreign: 0 };
  if (kind !== "directory") throw new StoreUnreadable(NOT_DIRECTORY_CODE);
  const claimed: StoredRecord[] = [];
  let foreign = 0;
  for (const name of readdirSync(folder)) {
    const groups = CLAIMED_NAME_PATTERN.exec(name)?.groups;
    if (groups?.key === undefined || groups.gate === undefined) foreign += 1;
    else claimed.push({ kind: "claimed", key: groups.key, gate: groups.gate });
  }
  return { claimed, foreign };
}

export function readUnsettled(flowDir: string, entries: readonly Entry[]): readonly StoredRecord[] {
  const unsettled = withoutSettled(readDeferred(flowDir), entries);
  const claimedCount = unsettled.filter((record) => record.kind === "claimed").length;
  if (claimedCount > CLAIMED_READ_CAP) throw new StoreUnreadable(TOO_MANY_CODE);
  return unsettled;
}

function storedRecord(store: string, key: string, roles: ReadonlySet<string>): StoredRecord | null {
  const file = readSmallFile(join(store, `${key}${RECORD_SUFFIX}`), RECORD_MAX_BYTES);
  if (file.kind === "absent") return null;
  if (file.kind === "refused") return { kind: "unreadable", key, code: file.code };
  const text = decodedText(file.bytes);
  const record = text === null ? null : parseRecord(key, text, roles);
  return record === null
    ? { kind: "unreadable", key, code: CORRUPT_CODE }
    : { kind: "pending", key, record };
}

function decodedText(bytes: Uint8Array): string | null {
  try {
    return decodeUtf8(bytes, "keep");
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

export function claimRecord(flowDir: string, gate: string, key: string): boolean {
  if (!WORK_ORDER_PATTERN.test(gate) || !KEY_PATTERN.test(key)) {
    throw new RangeError("claim needs a WO-n gate and a record key");
  }
  return storeAccess(() => {
    const store = usableStore(flowDir);
    const claim = join(store, CLAIMED_DIR_NAME, `${gate}-${key}${RECORD_SUFFIX}`);
    if (lstatSync(claim, { throwIfNoEntry: false }) !== undefined) return false;
    return renamedOnce(join(store, `${key}${RECORD_SUFFIX}`), claim);
  });
}

function renamedOnce(from: string, to: string): boolean {
  try {
    renameSync(from, to);
    return true;
  } catch (error) {
    if (isSystemError(error) && error.code === ABSENT_CODE) return false;
    throw error;
  }
}

export function runDirectory(path: string): RunDirectory {
  try {
    if (!statSync(path).isDirectory()) return "absent";
    return realpathSync(path) === path ? "real" : "linked";
  } catch (error) {
    if (isSystemError(error)) return "absent";
    throw error;
  }
}

export function parsesAsShell(command: string): boolean {
  const verdicts = SYNTAX_CHECKS.map((check) => syntaxVerdict(check, command)).filter(
    (verdict) => verdict !== "not-installed",
  );
  if (verdicts.length === 0) throw new Error("no shell is installed to check the command with");
  return verdicts.every((verdict) => verdict === "complete");
}

function syntaxVerdict({ shell, parseOnlyFlags }: SyntaxCheck, command: string): SyntaxVerdict {
  const { error, status } = spawnSync(shell, parseOnlyFlags, {
    input: command,
    shell: false,
    stdio: ["pipe", "ignore", "ignore"],
    timeout: SYNTAX_CHECK_TIMEOUT_MS,
  });
  if (isSystemError(error) && error.code === ABSENT_CODE) return "not-installed";
  if (error !== undefined) throw error;
  return status === 0 ? "complete" : "refused";
}

export function deferredGateLines(flowDir: string, entries: readonly Entry[]): readonly string[] {
  try {
    return deferredLines(withBookClaims(readUnsettled(flowDir, entries), entries));
  } catch (error) {
    if (!(error instanceof StoreUnreadable)) throw error;
    return unreadableStoreLines(error.code, entries);
  }
}
