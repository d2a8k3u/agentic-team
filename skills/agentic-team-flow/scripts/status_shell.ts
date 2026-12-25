import { dirname, join } from "node:path";
import { replaceFile } from "./atomic_file.ts";
import { type Entry, parseBook } from "./book_core.ts";
import { readDeferred, StoreUnreadable } from "./deferred_shell.ts";
import { isSystemError } from "./paths.ts";
import { pendingOf, queuePosition } from "./queue_core.ts";
import { readQueue } from "./queue_shell.ts";
import { stampOf } from "./stamp.ts";
import { type LiveCounts, STATUS_NAME, statusReport } from "./status_core.ts";

export function liveCounts(flowDir: string, entries: readonly Entry[]): LiveCounts {
  const position = queuePosition(entries);
  const queue = readQueue(flowDir);
  return {
    queued: queue.kind === "read" ? pendingOf(queue.entries, position).length : null,
    deferred: deferredCount(flowDir),
    paused: position.paused,
  };
}

function deferredCount(flowDir: string): number | null {
  try {
    const stored = readDeferred(flowDir);
    if (stored.some(({ kind }) => kind === "unreadable")) return null;
    return stored.filter(({ kind }) => kind === "pending").length;
  } catch (error) {
    if (!(error instanceof StoreUnreadable)) throw error;
    return null;
  }
}

export function refreshStatus(bookPath: string, text: string, now: Date): string | null {
  const flowDir = dirname(bookPath);
  const { entries } = parseBook(text);
  try {
    const view = { writtenAt: stampOf(now), entries, ...liveCounts(flowDir, entries) };
    replaceFile(join(flowDir, STATUS_NAME), statusReport(view));
    return null;
  } catch (error) {
    if (!isSystemError(error)) throw error;
    return `${STATUS_NAME} not written (${error.code})`;
  }
}

export function refreshStatusOrWarn(
  bookPath: string,
  text: string,
  now: Date,
  warn: (line: string) => void,
): void {
  const warning = refreshStatus(bookPath, text, now);
  if (warning !== null) warn(warning);
}
