import { join } from "node:path";
import { readSmallFile, replaceFile } from "./atomic_file.ts";
import { isSystemError } from "./paths.ts";
import {
  logAfter,
  parseRestarts,
  RESTARTS_MAX_BYTES,
  type RestartLog,
  type RestartRead,
  renderRestarts,
  startedLog,
  type TickStep,
} from "./restart_core.ts";
import { utf8OrNull } from "./text.ts";

type StoredLog =
  | { readonly kind: "absent" }
  | { readonly kind: "refused"; readonly code: string }
  | { readonly kind: "read"; readonly log: RestartLog };

const RESTARTS_NAME = "restarts.json";
const CORRUPT = "corrupt";
const NO_RECORDS = "no restart records";

function restartsPath(flowDir: string): string {
  return join(flowDir, RESTARTS_NAME);
}

function storedLog(flowDir: string): StoredLog {
  const file = readSmallFile(restartsPath(flowDir), RESTARTS_MAX_BYTES);
  if (file.kind !== "read") return file;
  const text = utf8OrNull(file.bytes);
  const log = text === null ? null : parseRestarts(text);
  return log === null ? { kind: "refused", code: CORRUPT } : { kind: "read", log };
}

export function readRestarts(flowDir: string): RestartRead {
  const stored = storedLog(flowDir);
  if (stored.kind === "read") return stored;
  const reason =
    stored.kind === "absent" ? NO_RECORDS : `restart records unreadable (${stored.code})`;
  return { kind: "unreadable", reason };
}

export function writeRestarts(flowDir: string, log: RestartLog): void {
  replaceFile(restartsPath(flowDir), renderRestarts(log));
}

export function recordStep(flowDir: string, step: TickStep, warn: (line: string) => void): void {
  if (step.verdict.kind === "held") return;
  const notKept = (code: string): void =>
    warn(`restart records not kept: ${restartsPath(flowDir)} (${code})`);
  const stored = storedLog(flowDir);
  if (stored.kind === "refused") {
    notKept(stored.code);
    return;
  }
  const kept = stored.kind === "read" ? stored.log : null;
  const log = logAfter(kept ?? startedLog(step.entries), step);
  if (log === kept) return;
  try {
    writeRestarts(flowDir, log);
  } catch (error) {
    if (!isSystemError(error) || error.code === undefined) throw error;
    notKept(error.code);
  }
}
