import { dirname, join, resolve } from "node:path";
import { readSmallFile, readUpTo } from "./atomic_file.ts";
import { EXIT_OK, EXIT_USAGE, parseBook, UsageError } from "./book_core.ts";
import { loadBook } from "./book_files.ts";
import { withBookLock } from "./book_lock.ts";
import { refusalLine } from "./book_shell.ts";
import { type CliIo, heredocWord, wantsHelp } from "./cli.ts";
import { isSystemError } from "./paths.ts";
import { printable } from "./printable.ts";
import {
  lastSeqOf,
  pausedAfter,
  pendingOf,
  QUEUE_KINDS,
  QUEUE_MAX_BYTES,
  QUEUE_MAX_ENTRIES,
  QUEUE_NAME,
  type QueueEntry,
  type QueueKind,
  queuePosition,
  renderQueue,
  STEER_MAX_CHARS,
  steerLines,
} from "./queue_core.ts";
import { readQueue, writeQueue } from "./queue_shell.ts";
import { refreshStatusOrWarn } from "./status_shell.ts";
import { codePointLength, utf8OrNull } from "./text.ts";
import { parseState, TICK_STATE_MAX_BYTES, TICK_STATE_NAME, type TickState } from "./tick_core.ts";

export interface QueueIo extends CliIo {
  input(): string;
}

interface Command {
  readonly kind: QueueKind;
  readonly book: string;
}

const USAGE = `usage: queue.ts {${QUEUE_KINDS.join(",")}} BOOK`;
const STDIN_DESCRIPTOR = 0;
const UTF8_MAX_BYTES_PER_CHAR = 4;
const FINAL_NEWLINE = /\r?\n$/u;
const FINAL_NEWLINE_MAX_BYTES = 2;
const STEER_MAX_BYTES = STEER_MAX_CHARS * UTF8_MAX_BYTES_PER_CHAR + FINAL_NEWLINE_MAX_BYTES;
const MS_PER_SECOND = 1_000;
const NO_TEXT = "no text";
const TEXT_TOO_LONG = `text over ${STEER_MAX_CHARS} characters`;
const TEXT_NOT_UTF8 = "text is not UTF-8";
const APPLIES_LATER = "applies when the next agent finishes";
const RUN_TICK_NOW = "no run recorded: run tick now";
const WITHOUT_EFFECT = {
  pause: "already paused · nothing queued",
  resume: "not paused · nothing queued",
} as const;

export function readSteerText(): string {
  const bytes = readUpTo(STDIN_DESCRIPTOR, STEER_MAX_BYTES + 1);
  if (bytes.length > STEER_MAX_BYTES) throw new UsageError(TEXT_TOO_LONG);
  const text = utf8OrNull(bytes);
  if (text === null) throw new UsageError(TEXT_NOT_UTF8);
  return text;
}

export function main(argv: readonly string[], io: QueueIo): number {
  if (wantsHelp(argv)) {
    io.out(USAGE);
    return EXIT_OK;
  }
  try {
    const command = parseCommand(argv);
    const text = command.kind === "steer" ? steerTextOf(io.input()) : "";
    const lines = withBookLock(command.book, () => queueLines(command, text, io));
    for (const line of lines) io.out(line);
    return EXIT_OK;
  } catch (error) {
    const reason = refusalLine(error);
    if (reason === null) throw error;
    io.err(`not queued: ${reason}`);
    if (reason === NO_TEXT) io.out(`heredoc ${heredocWord()}`);
    return EXIT_USAGE;
  }
}

function parseCommand(argv: readonly string[]): Command {
  const [name, book, ...surplus] = argv;
  const kind = QUEUE_KINDS.find((candidate) => candidate === name);
  if (kind === undefined || book === undefined || surplus.length > 0) throw new UsageError(USAGE);
  return { kind, book: resolve(book) };
}

function steerTextOf(input: string): string {
  const text = input.replace(FINAL_NEWLINE, "");
  if (text === "") throw new UsageError(NO_TEXT);
  if (codePointLength(text) > STEER_MAX_CHARS) throw new UsageError(TEXT_TOO_LONG);
  return text;
}

function queueLines(command: Command, text: string, io: QueueIo): readonly string[] {
  const { kind, book } = command;
  const flowDir = dirname(book);
  const stored = readQueue(flowDir);
  if (stored.kind === "refused") throw new UsageError(stored.line);
  const bookText = loadBook(book).text;
  const position = queuePosition(parseBook(bookText).entries);
  const paused = pausedAfter(pendingOf(stored.entries, position), position);
  if (kind !== "steer" && paused === (kind === "pause")) return [WITHOUT_EFFECT[kind]];
  const state = tickStateOf(flowDir);
  const pausedThrough = state?.pausedThrough ?? 0;
  const seq = Math.max(lastSeqOf(stored.entries), position.appliedThrough, pausedThrough) + 1;
  const now = io.now();
  const at = Math.floor(now.getTime() / MS_PER_SECOND);
  store(flowDir, [...stored.entries, { seq, kind, text, at }]);
  refreshStatusOrWarn(book, bookText, now, io.err);
  const when = state?.phase === "launched" ? APPLIES_LATER : RUN_TICK_NOW;
  const shown = kind === "steer" ? steerLines(text).map(printable) : [];
  return [`queued ${seq} · ${kind} · ${when}`, ...shown];
}

function store(flowDir: string, entries: readonly QueueEntry[]): void {
  const refusal = capacityRefusal(withRoomForResume(entries));
  if (refusal !== null) throw new UsageError(refusal);
  try {
    writeQueue(flowDir, entries);
  } catch (error) {
    if (!isSystemError(error)) throw error;
    throw new UsageError(`queue not written: ${join(flowDir, QUEUE_NAME)} (${error.code})`);
  }
}

function withRoomForResume(entries: readonly QueueEntry[]): readonly QueueEntry[] {
  const last = entries.at(-1);
  if (last?.kind !== "steer") return entries;
  return [...entries, { seq: last.seq + 1, kind: "resume", text: "", at: last.at }];
}

function capacityRefusal(entries: readonly QueueEntry[]): string | null {
  if (entries.length > QUEUE_MAX_ENTRIES) return `queue full (${QUEUE_MAX_ENTRIES} entries)`;
  if (!Number.isSafeInteger(lastSeqOf(entries))) {
    return `queue numbers used up (${Number.MAX_SAFE_INTEGER})`;
  }
  if (Buffer.byteLength(renderQueue(entries), "utf8") > QUEUE_MAX_BYTES) {
    return `queue would exceed ${QUEUE_MAX_BYTES} bytes`;
  }
  return null;
}

function tickStateOf(flowDir: string): TickState | null {
  const file = readSmallFile(join(flowDir, TICK_STATE_NAME), TICK_STATE_MAX_BYTES);
  if (file.kind !== "read") return null;
  const text = utf8OrNull(file.bytes);
  return text === null ? null : parseState(text);
}
