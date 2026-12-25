import { createHash } from "node:crypto";
import { isAbsolute } from "node:path";
import { DISPATCHER, type Entry, NO_REFERENCE, resolvers, USER } from "./book_core.ts";
import { printable } from "./printable.ts";
import { gateKind } from "./stage_core.ts";
import { stampOf } from "./stamp.ts";

export interface DeferredRecord {
  readonly command: string;
  readonly cwd: string;
  readonly role: string;
  readonly workOrder: string | null;
  readonly at: number;
}

export type StoredRecord =
  | { readonly kind: "pending"; readonly key: string; readonly record: DeferredRecord }
  | { readonly kind: "unreadable"; readonly key: string; readonly code: string }
  | { readonly kind: "claimed"; readonly key: string; readonly gate: string }
  | { readonly kind: "foreign"; readonly count: number };

type ListedRecord = Exclude<StoredRecord, { readonly kind: "foreign" }>;

interface Claim {
  readonly gate: string;
  readonly key: string;
}

export type Outcome =
  | { readonly kind: "exit"; readonly status: number }
  | { readonly kind: "not-run" }
  | { readonly kind: "directory-removed" };

export class RecordRefused extends Error {
  constructor(reason: string) {
    super(`deferred command not recorded: ${reason}`);
    this.name = "RecordRefused";
  }
}

const RECORDERS_RACING_PAST_CAP = 4;
export const RECORD_CAP = 100;
export const PENDING_READ_CAP = RECORD_CAP + RECORDERS_RACING_PAST_CAP;
export const CLAIMED_READ_CAP = PENDING_READ_CAP;
export const CORRUPT_CODE = "corrupt";
export const APPROVAL_TITLE = "Deferred commands";
export const CLAIM_TITLE = "Deferred command claim";
export const OUTCOME_TITLE = "Deferred command outcome";
export const DIRECTORY_REMOVED = "not run: directory removed";
export const NOT_RUN_ARGUMENT = "not-run";

const KEY_HEX_CHARS = 32;
const KEY = `[0-9a-f]{${KEY_HEX_CHARS}}`;
const WORK_ORDER = "WO-\\d+";
export const KEY_PATTERN = new RegExp(`^${KEY}$`, "u");
export const WORK_ORDER_PATTERN = new RegExp(`^${WORK_ORDER}$`, "u");
export const PENDING_NAME_PATTERN = new RegExp(`^(?<key>${KEY})\\.json$`, "u");
export const CLAIMED_NAME_PATTERN = new RegExp(
  `^(?<gate>${WORK_ORDER})-(?<key>${KEY})\\.json$`,
  "u",
);

const DIGEST_FIELD_SEPARATOR = "\0";
const COMMAND_MAX_BYTES = 4_096;
const CWD_MAX_BYTES = 4_096;
const MS_PER_SECOND = 1_000;
const LATEST_DATE_MS = 8_640_000_000_000_000;
const LONE_SURROGATE = /\p{Cs}/u;
const CONTROL_CHARACTER = /\p{Cc}/u;
const RECORD_KEYS: readonly string[] = ["command", "cwd", "role", "workOrder", "at"];
const WORKTREE_PATH_PATTERN = new RegExp(`cm-flow-[^\\s/]+?-(${WORK_ORDER})-wt(?![\\w-])`, "u");
const CD_FAILED_EXIT = 125;
const KEYS_PER_APPROVAL = 4;
const KEY_SEPARATOR = ", ";
const NO_KEYS = "none";
const APPROVAL_PREFIX = "run deferred ";
const APPROVAL_PATTERN = new RegExp(
  `^${APPROVAL_PREFIX}(?:${NO_KEYS}|(?<keys>${KEY}(?:${KEY_SEPARATOR}${KEY}){0,${KEYS_PER_APPROVAL - 1}}))$`,
  "u",
);
const GATE_REASON_PREFIX = "gate ";
const RAN_ONCE = "ran once by the dispatcher";
const NOT_RUN = "not run";
const CLAIMED = "claimed";
const RUN_RIGHT_TAKEN = "run right taken, never rerun";
const LARGEST_EXIT_STATUS = 255;
const EXIT_STATUS_PATTERN = /^(?:0|[1-9]\d{0,2})$/u;
const CLAIM_PATTERN = gateDecisionPattern(CLAIMED);
const OUTCOME_PATTERN = gateDecisionPattern(
  `(?:exit (?:0|[1-9]\\d{0,2})|${NOT_RUN}|${DIRECTORY_REMOVED})`,
);
const NO_ENTRIES = "deferred: none";
const LISTING_RANK: Readonly<Record<ListedRecord["kind"], number>> = {
  pending: 0,
  unreadable: 1,
  claimed: 2,
};

export function recordKey(command: string, cwd: string): string {
  return createHash("sha256")
    .update(`${command}${DIGEST_FIELD_SEPARATOR}${cwd}`, "utf8")
    .digest("hex")
    .slice(0, KEY_HEX_CHARS);
}

export function isRecordable(record: DeferredRecord, roles: ReadonlySet<string>): boolean {
  return (
    isCommand(record.command) &&
    isDirectoryPath(record.cwd) &&
    roles.has(record.role) &&
    (record.workOrder === null || WORK_ORDER_PATTERN.test(record.workOrder)) &&
    isEpochSeconds(record.at)
  );
}

function isCommand(command: string): boolean {
  const bytes = Buffer.byteLength(command, "utf8");
  return (
    bytes >= 1 &&
    bytes <= COMMAND_MAX_BYTES &&
    !LONE_SURROGATE.test(command) &&
    !command.includes(DIGEST_FIELD_SEPARATOR)
  );
}

function isDirectoryPath(cwd: string): boolean {
  return (
    isAbsolute(cwd) &&
    Buffer.byteLength(cwd, "utf8") <= CWD_MAX_BYTES &&
    !CONTROL_CHARACTER.test(cwd) &&
    !LONE_SURROGATE.test(cwd)
  );
}

function isEpochSeconds(at: number): boolean {
  return Number.isSafeInteger(at) && at >= 0 && at * MS_PER_SECOND <= LATEST_DATE_MS;
}

export function serializedRecord(record: DeferredRecord): string {
  const { command, cwd, role, workOrder, at } = record;
  return `${JSON.stringify({ command, cwd, role, workOrder, at })}\n`;
}

export function parseRecord(
  key: string,
  text: string,
  roles: ReadonlySet<string>,
): DeferredRecord | null {
  const record = recordShaped(parsedJson(text));
  if (record === null || !isRecordable(record, roles)) return null;
  return recordKey(record.command, record.cwd) === key ? record : null;
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

function recordShaped(value: unknown): DeferredRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const fields: ReadonlyMap<string, unknown> = new Map(Object.entries(value));
  if (fields.size !== RECORD_KEYS.length || !RECORD_KEYS.every((name) => fields.has(name))) {
    return null;
  }
  const command = fields.get("command");
  const cwd = fields.get("cwd");
  const role = fields.get("role");
  const workOrder = fields.get("workOrder");
  const at = fields.get("at");
  if (typeof command !== "string" || typeof cwd !== "string" || typeof role !== "string") {
    return null;
  }
  if ((workOrder !== null && typeof workOrder !== "string") || typeof at !== "number") return null;
  return { command, cwd, role, workOrder, at };
}

export function workOrderIn(command: string): string | null {
  return WORKTREE_PATH_PATTERN.exec(command)?.[1] ?? null;
}

export function shellQuoted(path: string): string {
  return `'${path.replaceAll("'", "'\\''")}'`;
}

export function runBlock(record: DeferredRecord): string {
  const enter = `(set -u; cd -- ${shellQuoted(record.cwd)} || exit ${CD_FAILED_EXIT}`;
  return [enter, record.command, ")"].join("\n");
}

export function deferredLines(records: readonly StoredRecord[]): readonly string[] {
  const listed = entryLines(records);
  const foreign = records
    .filter((record) => record.kind === "foreign")
    .reduce((count, record) => count + record.count, 0);
  return [
    listed.length > 0 ? `deferred: ${listed.length} entries` : NO_ENTRIES,
    ...listed,
    ...(foreign > 0 ? [`deferred: ${foreign} foreign files ignored`] : []),
  ];
}

export function unreadableStoreLines(code: string, entries: readonly Entry[]): readonly string[] {
  return [
    `deferred: store unreadable (${code}) · nothing runs`,
    ...entryLines(withBookClaims([], entries)),
  ];
}

function entryLines(records: readonly StoredRecord[]): readonly string[] {
  return records.filter(isListed).sort(byListingOrder).map(entryLine);
}

function isListed(record: StoredRecord): record is ListedRecord {
  return record.kind !== "foreign";
}

function byListingOrder(left: ListedRecord, right: ListedRecord): number {
  if (left.key !== right.key) return left.key < right.key ? -1 : 1;
  if (left.kind !== right.kind) return LISTING_RANK[left.kind] - LISTING_RANK[right.kind];
  if (left.kind !== "claimed" || right.kind !== "claimed" || left.gate === right.gate) return 0;
  return left.gate.length - right.gate.length || (left.gate < right.gate ? -1 : 1);
}

function entryLine(stored: ListedRecord): string {
  if (stored.kind === "unreadable") {
    return `deferred ${stored.key} unreadable (${stored.code}) · never run`;
  }
  if (stored.kind === "claimed") {
    return `deferred ${stored.key} · gate ${stored.gate} · started, outcome unknown · never rerun`;
  }
  const { command, cwd, role, workOrder, at } = stored.record;
  return [
    `deferred ${stored.key}`,
    quotedOnOneLine(command),
    `in ${quotedOnOneLine(cwd)}`,
    role,
    ...(workOrder === null ? [] : [workOrder]),
    stampOf(new Date(at * MS_PER_SECOND)),
  ].join(" · ");
}

function quotedOnOneLine(text: string): string {
  return printable(JSON.stringify(text));
}

export function withoutSettled(
  records: readonly StoredRecord[],
  entries: readonly Entry[],
): readonly StoredRecord[] {
  const settled = decidedClaims(entries, OUTCOME_PATTERN);
  return records.filter(
    (record) => record.kind !== "claimed" || !settled.has(claimOf(record.gate, record.key)),
  );
}

export function withBookClaims(
  records: readonly StoredRecord[],
  entries: readonly Entry[],
): readonly StoredRecord[] {
  const stored = new Set(
    records.flatMap((record) =>
      record.kind === "claimed" ? [claimOf(record.gate, record.key)] : [],
    ),
  );
  const settled = decidedClaims(entries, OUTCOME_PATTERN);
  const startedOnlyInBook = [...decidedClaims(entries, CLAIM_PATTERN)]
    .filter(([claim]) => !stored.has(claim) && !settled.has(claim))
    .map(([, { gate, key }]): StoredRecord => ({ kind: "claimed", key, gate }));
  return [...records, ...startedOnlyInBook];
}

export function hasOutcome(entries: readonly Entry[], gate: string, key: string): boolean {
  return decidedClaims(entries, OUTCOME_PATTERN).has(claimOf(gate, key));
}

export function hasClaim(entries: readonly Entry[], gate: string, key: string): boolean {
  return decidedClaims(entries, CLAIM_PATTERN).has(claimOf(gate, key));
}

function claimOf(gate: string, key: string): string {
  return `${gate} ${key}`;
}

function gateDecisionPattern(result: string): RegExp {
  return new RegExp(
    `^${gateDecisionText(`(?<gate>${WORK_ORDER})`, `(?<key>${KEY})`, result)}$`,
    "u",
  );
}

function gateDecisionText(gate: string, key: string, result: string): string {
  return `deferred ${key} · gate ${gate} · ${result}`;
}

function decidedClaims(entries: readonly Entry[], decision: RegExp): ReadonlyMap<string, Claim> {
  return new Map(
    entries
      .filter((entry) => isDispatcherDecision(entry, DISPATCHER))
      .flatMap((entry): readonly (readonly [string, Claim])[] => {
        const { gate, key } = decision.exec(fieldOf(entry, "Decision") ?? "")?.groups ?? {};
        return gate === undefined || key === undefined ? [] : [[claimOf(gate, key), { gate, key }]];
      }),
  );
}

function isDispatcherDecision(entry: Entry, decider: string): boolean {
  return entry.kind === "DEC" && entry.author === DISPATCHER && fieldOf(entry, "By") === decider;
}

function fieldOf(entry: Entry, key: string): string | null {
  return entry.fields.find((field) => field.key === key)?.value ?? null;
}

export function approvedKeys(entries: readonly Entry[], gate: Entry): ReadonlySet<string> {
  const reason = `${GATE_REASON_PREFIX}${gate.id}`;
  return new Set(
    entries
      .filter(
        (entry) =>
          entry.line > gate.line &&
          isDispatcherDecision(entry, USER) &&
          fieldOf(entry, "Why") === reason,
      )
      .flatMap((entry) => {
        const keys = APPROVAL_PATTERN.exec(fieldOf(entry, "Decision") ?? "")?.groups?.keys;
        return keys === undefined ? [] : keys.split(KEY_SEPARATOR);
      }),
  );
}

export function approvalDecisions(
  gate: string,
  keys: readonly string[],
): readonly (readonly string[])[] {
  const listings: string[] = [];
  for (let start = 0; start < keys.length; start += KEYS_PER_APPROVAL) {
    listings.push(keys.slice(start, start + KEYS_PER_APPROVAL).join(KEY_SEPARATOR));
  }
  return (listings.length > 0 ? listings : [NO_KEYS]).map((listing) => [
    `Decision: ${APPROVAL_PREFIX}${listing}`,
    `Why: ${GATE_REASON_PREFIX}${gate}`,
    `By: ${USER}`,
    `Answers: ${NO_REFERENCE}`,
  ]);
}

export function parseOutcome(argument: string): Outcome | null {
  if (argument === NOT_RUN_ARGUMENT) return { kind: "not-run" };
  if (!EXIT_STATUS_PATTERN.test(argument)) return null;
  const status = Number(argument);
  return status <= LARGEST_EXIT_STATUS ? { kind: "exit", status } : null;
}

export function claimDecision(gate: string, key: string): readonly string[] {
  return [
    `Decision: ${gateDecisionText(gate, key, CLAIMED)}`,
    `Why: ${RUN_RIGHT_TAKEN}`,
    `By: ${DISPATCHER}`,
    `Answers: ${NO_REFERENCE}`,
  ];
}

export function outcomeDecision(gate: string, key: string, outcome: Outcome): readonly string[] {
  return [
    `Decision: ${gateDecisionText(gate, key, resultOf(outcome))}`,
    `Why: ${outcome.kind === "exit" ? RAN_ONCE : NOT_RUN}`,
    `By: ${DISPATCHER}`,
    `Answers: ${NO_REFERENCE}`,
  ];
}

function resultOf(outcome: Outcome): string {
  if (outcome.kind === "exit") return `exit ${outcome.status}`;
  return outcome.kind === "not-run" ? NOT_RUN : DIRECTORY_REMOVED;
}

export function openHandoverGate(entries: readonly Entry[]): Entry | null {
  const newest = entries.filter((entry) => gateKind(entry) === "handover").at(-1);
  if (newest === undefined || resolvers(entries).has(newest.id)) return null;
  return newest;
}
