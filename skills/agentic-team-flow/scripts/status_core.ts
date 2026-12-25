import {
  currentRole,
  EMPTY_CELL,
  type Entry,
  fieldTextOf,
  openEntries,
  resolvers,
} from "./book_core.ts";
import { printable } from "./printable.ts";
import { queuePosition } from "./queue_core.ts";
import { stageName, stageOf } from "./stage_core.ts";

export interface StatusView {
  readonly writtenAt: string;
  readonly entries: readonly Entry[];
  readonly queued: number | null;
  readonly deferred: number | null;
  readonly paused: boolean;
}

export type LiveCounts = Pick<StatusView, "queued" | "deferred" | "paused">;

export const STATUS_NAME = "status.md";

const SHOWN_OPEN_ENTRIES = 20;
const SHOWN_RESULTS = 5;
const UNREADABLE = "unreadable";
const NOTHING_OPEN = "- none";
const NO_RESULTS = "- no results yet";
const LINE_BREAK = /\r\n|[\n\v\f\r\u0085\u2028\u2029]/gu;

export function statusReport(view: StatusView): string {
  const { entries } = view;
  const resolved = resolvers(entries);
  const lines = [
    "# Status",
    `Written ${view.writtenAt}`,
    `Stage ${stageName(stageOf(entries))}`,
    view.paused ? `Paused since ${pausedSince(entries)}` : "Not paused",
    `Queued ${countText(view.queued)}`,
    `Deferred ${countText(view.deferred)}`,
    "## Open work orders (open, not proof of running)",
    ...openLines(openEntries(entries, "WO", resolved)),
    "## Open questions",
    ...openLines(openEntries(entries, "Q", resolved)),
    "## Last results",
    ...resultLines(entries),
  ];
  return `${lines.join("\n")}\n`;
}

export function liveSuffix({ queued, deferred, paused }: LiveCounts): string {
  const counts = ` · queued ${countText(queued)} · deferred ${countText(deferred)}`;
  return paused ? `${counts} · paused` : counts;
}

function countText(count: number | null): string {
  return count === null ? UNREADABLE : String(count);
}

function pausedSince(entries: readonly Entry[]): string {
  const { pausedAt } = queuePosition(entries);
  if (pausedAt === null) throw new RangeError("paused status without a pausing decision");
  return oneLine(pausedAt);
}

function openLines(open: readonly Entry[]): readonly string[] {
  if (open.length === 0) return [NOTHING_OPEN];
  const shown = open.slice(0, SHOWN_OPEN_ENTRIES).map(openLine);
  const hidden = open.length - shown.length;
  return hidden === 0 ? shown : [...shown, `- … +${hidden}`];
}

function openLine({ id, assignee, title }: Entry): string {
  const role = assignee === null ? EMPTY_CELL : currentRole(assignee);
  return oneLine(`- ${id} → ${role} · ${title}`);
}

function resultLines(entries: readonly Entry[]): readonly string[] {
  const results = entries.filter(({ kind }) => kind === "DONE");
  if (results.length === 0) return [NO_RESULTS];
  return results.slice(-SHOWN_RESULTS).toReversed().map(resultLine);
}

function resultLine(done: Entry): string {
  const result = fieldTextOf(done, "Result") || EMPTY_CELL;
  return oneLine(`- ${done.id} · ${done.author} · ${result}`);
}

function oneLine(text: string): string {
  return printable(text.replace(LINE_BREAK, " "));
}
