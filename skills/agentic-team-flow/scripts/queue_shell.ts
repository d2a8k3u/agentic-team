import { join } from "node:path";
import { readSmallFile, replaceFile } from "./atomic_file.ts";
import type { Entry } from "./book_core.ts";
import {
  HOLD_PREFIX,
  parseQueue,
  pendingOf,
  QUEUE_MAX_BYTES,
  QUEUE_NAME,
  type QueueEntry,
  queuePosition,
  renderQueue,
} from "./queue_core.ts";
import { utf8OrNull } from "./text.ts";

export type QueueRead =
  | { readonly kind: "read"; readonly entries: readonly QueueEntry[] }
  | { readonly kind: "refused"; readonly line: string };

type StoredQueue =
  | { readonly kind: "read"; readonly entries: readonly QueueEntry[] }
  | { readonly kind: "refused"; readonly code: string };

const CORRUPT = "corrupt";

export function readQueue(flowDir: string): QueueRead {
  const stored = storedQueue(flowDir);
  if (stored.kind === "read") return stored;
  return {
    kind: "refused",
    line: `queue unreadable: ${join(flowDir, QUEUE_NAME)} (${stored.code})`,
  };
}

export function writeQueue(flowDir: string, entries: readonly QueueEntry[]): void {
  replaceFile(join(flowDir, QUEUE_NAME), renderQueue(entries));
}

export function holdLine(flowDir: string, entries: readonly Entry[]): string | null {
  const stored = storedQueue(flowDir);
  if (stored.kind === "refused") return `${HOLD_PREFIX}queue unreadable (${stored.code})`;
  const { length } = pendingOf(stored.entries, queuePosition(entries));
  return length === 0 ? null : `${HOLD_PREFIX}queue ${length} waiting`;
}

function storedQueue(flowDir: string): StoredQueue {
  const file = readSmallFile(join(flowDir, QUEUE_NAME), QUEUE_MAX_BYTES);
  if (file.kind === "absent") return { kind: "read", entries: [] };
  if (file.kind === "refused") return file;
  const text = utf8OrNull(file.bytes);
  const entries = text === null ? null : parseQueue(text);
  return entries === null ? { kind: "refused", code: CORRUPT } : { kind: "read", entries };
}
