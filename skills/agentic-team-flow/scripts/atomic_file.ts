import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  fsyncSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isSystemError } from "./paths.ts";

export type SmallFile =
  | { readonly kind: "absent" }
  | { readonly kind: "read"; readonly bytes: Buffer }
  | { readonly kind: "refused"; readonly code: string };

const OPEN_GUARDED = constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW;
const ABSENT_CODE = "ENOENT";
const NOT_REGULAR = "not-regular";
const TOO_LARGE = "too-large";
const TEMP_TOKEN_BYTES = 8;
const REPLACED_FILE_MODE = 0o600;
const DRAIN_BUFFER_BYTES = 65_536;

export function readSmallFile(path: string, maxBytes: number): SmallFile {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
    throw new RangeError(`maxBytes must be a positive safe integer, got ${maxBytes}`);
  }
  let descriptor: number;
  try {
    descriptor = openSync(path, OPEN_GUARDED);
  } catch (error) {
    const code = systemCodeOf(error);
    return code === ABSENT_CODE ? { kind: "absent" } : refused(code);
  }
  try {
    if (!fstatSync(descriptor).isFile()) return refused(NOT_REGULAR);
    const bytes = readUpTo(descriptor, maxBytes + 1);
    return bytes.length > maxBytes ? refused(TOO_LARGE) : { kind: "read", bytes };
  } catch (error) {
    return refused(systemCodeOf(error));
  } finally {
    closeSync(descriptor);
  }
}

export interface ReplaceOptions {
  readonly mode?: number;
  readonly durable?: boolean;
}

export function replaceFile(path: string, content: string, options: ReplaceOptions = {}): void {
  const { mode, durable = false } = options;
  const tempPath = `${path}.${randomBytes(TEMP_TOKEN_BYTES).toString("hex")}`;
  const descriptor = openSync(tempPath, "wx", mode ?? REPLACED_FILE_MODE);
  try {
    try {
      if (mode !== undefined) fchmodSync(descriptor, mode);
      writeFileSync(descriptor, content);
      if (durable) fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    renameSync(tempPath, path);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

function refused(code: string): SmallFile {
  return { kind: "refused", code };
}

function systemCodeOf(error: unknown): string {
  if (!isSystemError(error) || error.code === undefined) throw error;
  return error.code;
}

export function readUpTo(descriptor: number, limit: number): Buffer {
  const buffer = Buffer.allocUnsafe(limit);
  let length = 0;
  while (length < limit) {
    const count = readSync(descriptor, buffer, length, limit - length, null);
    if (count === 0) break;
    length += count;
  }
  return buffer.subarray(0, length);
}

export function drain(descriptor: number): void {
  const discarded = Buffer.allocUnsafe(DRAIN_BUFFER_BYTES);
  while (readSync(descriptor, discarded, 0, DRAIN_BUFFER_BYTES, null) > 0);
}
