import { isCount, type TickState, type Verdict } from "./tick_core.ts";
import { fieldsOf, hasExactKeys, parsedJson } from "./usage_core.ts";

export type Metric =
  | { readonly kind: "count"; readonly value: number }
  | { readonly kind: "unknown"; readonly reason: string };

export type RestartCause = "stall" | "failure" | "stop" | "wait" | "lost-run";

export interface Restart {
  readonly cause: RestartCause;
  readonly at: number;
  readonly entries: number;
}

export interface RestartLog {
  readonly firstEntry: number;
  readonly pending: RestartCause | null;
  readonly restarts: readonly Restart[];
}

export type RestartRead =
  | { readonly kind: "read"; readonly log: RestartLog }
  | { readonly kind: "unreadable"; readonly reason: string };

export interface TickStep {
  readonly verdict: Verdict;
  readonly priorPhase: TickState["phase"] | null;
  readonly returned: boolean;
  readonly woken: boolean;
  readonly entries: number;
  readonly at: number;
}

export const RESTARTS_MAX_BYTES = 65_536;

const LOG_VERSION = 1;
const LOG_KEYS = ["version", "firstEntry", "pending", "restarts"];
const RESTART_KEYS = ["cause", "at", "entries"];
const CAUSES: readonly RestartCause[] = ["stall", "failure", "stop", "wait", "lost-run"];
const NO_APPROVAL = "no design gate approved yet";
const RECORDS_START_LATE = "restart records start after the design gate";

export function startedLog(entries: number): RestartLog {
  return { firstEntry: entries, pending: null, restarts: [] };
}

function withPending(log: RestartLog, cause: RestartCause): RestartLog {
  return log.pending === null ? { ...log, pending: cause } : log;
}

function unannouncedCause({ priorPhase, returned, woken }: TickStep): RestartCause | null {
  if (returned || woken) return null;
  if (priorPhase === "launched") return "lost-run";
  return priorPhase === "waiting" ? "wait" : null;
}

function afterLaunch(log: RestartLog, step: TickStep): RestartLog {
  const cause = log.pending ?? unannouncedCause(step);
  if (cause === null) return log;
  const restart = { cause, at: step.at, entries: step.entries };
  return { ...log, pending: null, restarts: [...log.restarts, restart] };
}

export function logAfter(log: RestartLog, step: TickStep): RestartLog {
  const { verdict } = step;
  switch (verdict.kind) {
    case "ask":
      return verdict.cause === "user" ? log : withPending(log, verdict.cause);
    case "wait":
      return verdict.far ? withPending(log, "stop") : log;
    case "launch":
      return verdict.retro ? log : afterLaunch(log, step);
    case "done":
    case "held":
      return log;
  }
}

export function relaunchesByHand(read: RestartRead, approvedAt: number | null): Metric {
  if (approvedAt === null) return { kind: "unknown", reason: NO_APPROVAL };
  if (read.kind === "unreadable") return { kind: "unknown", reason: read.reason };
  const { firstEntry, restarts } = read.log;
  if (firstEntry > approvedAt) return { kind: "unknown", reason: RECORDS_START_LATE };
  return { kind: "count", value: restarts.filter(({ entries }) => entries > approvedAt).length };
}

export function renderRestarts({ firstEntry, pending, restarts }: RestartLog): string {
  return `${JSON.stringify({ version: LOG_VERSION, firstEntry, pending, restarts })}\n`;
}

function causeFrom(value: unknown): RestartCause | null {
  return CAUSES.find((cause) => cause === value) ?? null;
}

function restartFrom(value: unknown): Restart | null {
  const fields = fieldsOf(value);
  if (fields === null || !hasExactKeys(fields, RESTART_KEYS)) return null;
  const cause = causeFrom(fields.cause);
  const { at, entries } = fields;
  return cause === null || !isCount(at) || !isCount(entries) ? null : { cause, at, entries };
}

export function parseRestarts(text: string): RestartLog | null {
  if (Buffer.byteLength(text, "utf8") > RESTARTS_MAX_BYTES) return null;
  const fields = fieldsOf(parsedJson(text));
  if (fields === null || !hasExactKeys(fields, LOG_KEYS)) return null;
  const { version, firstEntry } = fields;
  const pending = causeFrom(fields.pending);
  if (version !== LOG_VERSION || !isCount(firstEntry) || !Array.isArray(fields.restarts)) {
    return null;
  }
  if (pending === null && fields.pending !== null) return null;
  const items: readonly unknown[] = fields.restarts;
  const restarts = items.map(restartFrom).filter((restart) => restart !== null);
  return restarts.length === items.length ? { firstEntry, pending, restarts } : null;
}
