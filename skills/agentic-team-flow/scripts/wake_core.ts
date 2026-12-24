import { formatInZone } from "./reset_core.ts";
import { type Marker, reserveResets } from "./tick_core.ts";
import type { UsageRecord } from "./usage_core.ts";

export const WAKE_POLL_MS = 60_000;
export const WAKE_MARGIN_SECONDS = 120;
export const FLOW_DIR_PATTERN = /^[a-z0-9-]+$/u;

const LINE_PREFIX = "agentic-team wake: ";
const PRINTABLE_SLUG = /^[a-z0-9-]+$/u;
const DATE_RANGE_SECONDS = 8_640_000_000_000;

export interface FlowMarker {
  readonly marker: Marker;
  readonly flowDir: string;
}

export interface MarkerFailure {
  readonly dir: string;
  readonly code: string;
}

export interface WakeMemory {
  readonly seen: ReadonlyMap<string, number>;
  readonly printed: ReadonlySet<string>;
  readonly reported: ReadonlySet<string>;
}

export interface WakeFacts {
  readonly flows: readonly FlowMarker[];
  readonly failures: readonly MarkerFailure[];
  readonly usage: UsageRecord | null;
  readonly root: string;
  readonly nowSeconds: number;
  readonly zone: string;
}

interface Printing {
  readonly lines: readonly string[];
  readonly printed: ReadonlySet<string>;
}

export const NOTHING_REMEMBERED: WakeMemory = {
  seen: new Map(),
  printed: new Set(),
  reported: new Set(),
};

function resetKey(slug: string, epoch: number): string {
  return `${slug}@${epoch}`;
}

function isCalendarTime(epoch: number): boolean {
  return Math.abs(epoch) <= DATE_RANGE_SECONDS;
}

function resetsOf(marker: Marker, usageResets: readonly number[]): readonly number[] {
  const waitedFor = marker.wakeAt === null ? [] : [marker.wakeAt];
  const sinceLaunch = usageResets.filter((reset) => reset >= marker.since);
  return [...waitedFor, ...sinceLaunch].filter(isCalendarTime);
}

export function observe(
  seen: ReadonlyMap<string, number>,
  flows: readonly FlowMarker[],
  usage: UsageRecord | null,
  nowSeconds: number,
): ReadonlyMap<string, number> {
  const usageResets = reserveResets(usage, nowSeconds);
  const observed = flows.flatMap(({ marker }) =>
    resetsOf(marker, usageResets).map((epoch): [string, number] => [
      resetKey(marker.slug, epoch),
      epoch,
    ]),
  );
  return new Map([...seen, ...observed]);
}

function wakeLine(slug: string, epoch: number, zone: string): string {
  const [, time, offset] = formatInZone(epoch, zone).split(" ");
  return `${LINE_PREFIX}usage reset ${time} ${offset} passed · resume team flow ${slug}`;
}

export function dueLines(
  seen: ReadonlyMap<string, number>,
  flows: readonly FlowMarker[],
  nowSeconds: number,
  printed: ReadonlySet<string>,
  zone: string,
): Printing {
  const slugs = new Set(flows.map(({ marker }) => marker.slug));
  const printable = [...slugs].filter((slug) => PRINTABLE_SLUG.test(slug));
  const due = printable.flatMap((slug) =>
    [...seen]
      .filter(([key, epoch]) => key === resetKey(slug, epoch) && !printed.has(key))
      .filter(([, epoch]) => nowSeconds >= epoch + WAKE_MARGIN_SECONDS)
      .map(([key, epoch]) => ({ key, line: wakeLine(slug, epoch, zone) })),
  );
  return {
    lines: due.map(({ line }) => line),
    printed: new Set([...printed, ...due.map(({ key }) => key)]),
  };
}

export function ownFlows(flows: readonly FlowMarker[], root: string): readonly FlowMarker[] {
  return flows.filter(({ marker }) => marker.root === root);
}

function failureKey({ dir, code }: MarkerFailure): string {
  return `${dir} ${code}`;
}

function failureLines(failures: readonly MarkerFailure[], reported: ReadonlySet<string>): Printing {
  const fresh = failures.filter((failure) => !reported.has(failureKey(failure)));
  return {
    lines: fresh.map(({ dir, code }) => `${LINE_PREFIX}${dir} marker unreadable (${code})`),
    printed: new Set([...reported, ...fresh.map(failureKey)]),
  };
}

export function wakePoll(
  memory: WakeMemory,
  facts: WakeFacts,
): { readonly lines: readonly string[]; readonly memory: WakeMemory } {
  const flows = ownFlows(facts.flows, facts.root);
  const seen = observe(memory.seen, flows, facts.usage, facts.nowSeconds);
  const unreadable = failureLines(facts.failures, memory.reported);
  const due = dueLines(seen, flows, facts.nowSeconds, memory.printed, facts.zone);
  return {
    lines: [...unreadable.lines, ...due.lines],
    memory: { seen, printed: due.printed, reported: unreadable.printed },
  };
}
