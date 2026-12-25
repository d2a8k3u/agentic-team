import {
  contentLines,
  type Entry,
  FLOW,
  fieldTextOf,
  NO_REFERENCE,
  QUEUE_APPLIED_PATTERN,
  STEERING_TITLE,
} from "./book_core.ts";
import { printable } from "./printable.ts";
import { codePointLength } from "./text.ts";
import { fieldsOf, hasExactKeys, parsedJson } from "./usage_core.ts";

export const QUEUE_KINDS = ["steer", "pause", "resume"] as const;
export type QueueKind = (typeof QUEUE_KINDS)[number];

export interface QueueEntry {
  readonly seq: number;
  readonly kind: QueueKind;
  readonly text: string;
  readonly at: number;
}

export interface QueuePosition {
  readonly appliedThrough: number;
  readonly paused: boolean;
  readonly pausedAt: string | null;
}

export const QUEUE_NAME = "queue.json";
export const QUEUE_MAX_BYTES = 1_048_576;
export const STEER_MAX_CHARS = 8_000;
export const QUEUE_MAX_ENTRIES = 100;
export const HOLD_PREFIX = "hold · ";

const QUEUE_VERSION = 1;
const FILE_KEYS = ["version", "entries"];
const ENTRY_KEYS = ["seq", "kind", "text", "at"];
const LAST_DATE_SECONDS = 8_640_000_000_000;
const NOTHING_APPLIED: QueuePosition = { appliedThrough: 0, paused: false, pausedAt: null };
const PAUSED = "paused";
const RUNNING = "running";
const THE_BOOK = "the book";
const TEXT_LINE_BREAK = /\r\n|\r|\n/u;
const CONTINUATION_BREAK = "\n  ";
const APPLIED_TEXT_CHARS = 200;

export function parseQueue(text: string): readonly QueueEntry[] | null {
  const fields = fieldsOf(parsedJson(text));
  if (fields === null || !hasExactKeys(fields, FILE_KEYS)) return null;
  if (fields.version !== QUEUE_VERSION || !Array.isArray(fields.entries)) return null;
  const stored: readonly unknown[] = fields.entries;
  if (stored.length > QUEUE_MAX_ENTRIES) return null;
  const entries: QueueEntry[] = [];
  for (const value of stored) {
    const entry = queueEntryFrom(value);
    if (entry === null || entry.seq <= lastSeqOf(entries)) return null;
    entries.push(entry);
  }
  return entries;
}

function queueEntryFrom(value: unknown): QueueEntry | null {
  const fields = fieldsOf(value);
  if (fields === null || !hasExactKeys(fields, ENTRY_KEYS)) return null;
  const { seq, text, at } = fields;
  const kind = QUEUE_KINDS.find((candidate) => candidate === fields.kind);
  if (kind === undefined || typeof text !== "string" || !isTextOf(kind, text)) return null;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1) return null;
  if (typeof at !== "number" || !Number.isSafeInteger(at)) return null;
  if (at < 0 || at > LAST_DATE_SECONDS) return null;
  return { seq, kind, text, at };
}

function isTextOf(kind: QueueKind, text: string): boolean {
  if (kind !== "steer") return text === "";
  return text !== "" && codePointLength(text) <= STEER_MAX_CHARS;
}

export function lastSeqOf(entries: readonly QueueEntry[]): number {
  return entries.at(-1)?.seq ?? 0;
}

export function renderQueue(entries: readonly QueueEntry[]): string {
  const stored = entries.map(({ seq, kind, text, at }) => ({ seq, kind, text, at }));
  return `${JSON.stringify({ version: QUEUE_VERSION, entries: stored })}\n`;
}

export function queuePosition(entries: readonly Entry[]): QueuePosition {
  for (const entry of entries.toReversed()) {
    const position = positionAfter(entry);
    if (position !== null) return position;
  }
  return NOTHING_APPLIED;
}

export function queueDecision(entries: readonly Entry[]): Entry | null {
  return entries.findLast((entry) => positionAfter(entry) !== null) ?? null;
}

function positionAfter(entry: Entry): QueuePosition | null {
  if (entry.kind !== "DEC" || entry.author !== FLOW || fieldTextOf(entry, "By") !== FLOW)
    return null;
  const applied = QUEUE_APPLIED_PATTERN.exec(fieldTextOf(entry, "Decision"))?.groups;
  if (applied === undefined) return null;
  const appliedThrough = Number(applied.last);
  if (!Number.isSafeInteger(appliedThrough)) return null;
  const paused = applied.state === PAUSED;
  return { appliedThrough, paused, pausedAt: paused ? entry.time : null };
}

export function pausedThroughOf(position: QueuePosition): number | null {
  return position.paused ? position.appliedThrough : null;
}

export function heldPosition(
  position: QueuePosition,
  pausedThrough: number | null,
  queue: readonly QueueEntry[],
): QueuePosition | null {
  const appliedPause = queue.findLast(
    ({ seq, kind }) => kind === "pause" && seq <= position.appliedThrough,
  );
  const lastPause = Math.max(pausedThrough ?? 0, appliedPause?.seq ?? 0);
  if (lastPause === 0 || position.paused) return null;
  if (queue.some(({ seq, kind }) => kind === "resume" && seq > lastPause)) return null;
  const appliedThrough = Math.max(position.appliedThrough, lastPause);
  return { ...position, appliedThrough, paused: true };
}

export function pendingOf(
  queue: readonly QueueEntry[],
  position: QueuePosition,
): readonly QueueEntry[] {
  return queue.filter(({ seq }) => seq > position.appliedThrough);
}

export function mismatchedDecision(
  queue: readonly QueueEntry[],
  entries: readonly Entry[],
): string | null {
  let before = NOTHING_APPLIED;
  for (const entry of entries) {
    const position = positionAfter(entry);
    if (position === null) continue;
    const covered = pendingOf(queue, before).filter(({ seq }) => seq <= position.appliedThrough);
    if (covered.length > 0 && fieldTextOf(entry, "Decision") !== decisionText(covered, before)) {
      return entry.id;
    }
    const appliedThrough = Math.max(before.appliedThrough, position.appliedThrough);
    before = { ...position, appliedThrough };
  }
  return null;
}

export function pausedAfter(pending: readonly QueueEntry[], position: QueuePosition): boolean {
  const lastSwitch = pending.findLast(({ kind }) => kind !== "steer");
  return lastSwitch === undefined ? position.paused : lastSwitch.kind === "pause";
}

export function applicable(
  pending: readonly QueueEntry[],
  position: QueuePosition,
): readonly QueueEntry[] {
  const waitsForResume = position.paused && !pending.some(({ kind }) => kind === "resume");
  return waitsForResume ? [] : pending;
}

export function steerLines(text: string): readonly string[] {
  return text.split(TEXT_LINE_BREAK);
}

export function briefWith(
  brief: string,
  batch: readonly QueueEntry[],
  dateOf: (at: number) => string,
): string {
  const briefLines = contentLines(brief);
  const added = steersOf(batch)
    .map(({ seq, text, at }) => ({ prefix: `- ${dateOf(at)} · queue-${seq} · `, text }))
    .filter(({ prefix }) => !briefLines.some((line) => line.startsWith(prefix)))
    .map(({ prefix, text }) => `${prefix}${steerLines(text).join(CONTINUATION_BREAK)}\n`);
  if (added.length === 0) return brief;
  const separator = brief === "" || brief.endsWith("\n") ? "" : "\n";
  return `${brief}${separator}${added.join("")}`;
}

export function steersOf(batch: readonly QueueEntry[]): readonly QueueEntry[] {
  return batch.filter(({ kind }) => kind === "steer");
}

function seqRange(batch: readonly QueueEntry[]): { readonly first: number; readonly last: number } {
  const first = batch[0];
  if (first === undefined) throw new RangeError("queue application without entries");
  return { first: first.seq, last: lastSeqOf(batch) };
}

function decisionText(batch: readonly QueueEntry[], position: QueuePosition): string {
  const { first, last } = seqRange(batch);
  const state = pausedAfter(batch, position) ? PAUSED : RUNNING;
  return `queue ${first}-${last} · steer ${steersOf(batch).length} · ${state}`;
}

export function applicationDraft(batch: readonly QueueEntry[], position: QueuePosition): string {
  const { first, last } = seqRange(batch);
  const decision = [
    `## DEC-a · ${FLOW} · Queue applied`,
    `- Decision: ${decisionText(batch, position)}`,
    "- Why: queue.json, steering verbatim in brief.md",
    `- By: ${FLOW}`,
    `- Answers: ${NO_REFERENCE}`,
  ];
  const steering = [
    "",
    `## WO-a · ${FLOW} → cto · ${STEERING_TITLE}`,
    `- Read: brief.md §User directives queue-${first}..queue-${last}; book.md`,
    `- Do: apply steering queue ${first}-${last}: amend docs, withdraw superseded WOs, reissue`,
    "- Done when: each steering line applied or answered in DONE",
  ];
  return [...decision, ...(steersOf(batch).length > 0 ? steering : [])].join("\n");
}

export function pauseKeptDraft(through: number, liftedBy: string | null): string {
  return [
    `## DEC-a · ${FLOW} · Pause kept`,
    `- Decision: queue ${through}-${through} · steer 0 · ${PAUSED}`,
    `- Why: ${liftedBy ?? THE_BOOK} ended the pause, no resume in ${QUEUE_NAME}`,
    `- By: ${FLOW}`,
    `- Answers: ${NO_REFERENCE}`,
  ].join("\n");
}

export function pauseKeptLine(liftedBy: string | null): string {
  return `applied pause again · ${liftedBy ?? THE_BOOK} ended the pause without a resume from you`;
}

export function appliedLines(batch: readonly QueueEntry[]): readonly string[] {
  return batch.map(({ seq, kind, text }) => {
    const applied = `applied queue-${seq} · ${kind}`;
    return kind === "steer" ? `${applied} · ${shownStart(text)}` : applied;
  });
}

function shownStart(text: string): string {
  return printable(Array.from(text).slice(0, APPLIED_TEXT_CHARS).join(""));
}
