import { isWithin } from "./paths.ts";

export interface UsageWindow {
  readonly usedPercent: number;
  readonly resetsAt: number;
}

export interface UsageRecord {
  readonly fiveHour: UsageWindow | null;
  readonly sevenDay: UsageWindow | null;
  readonly writtenAt: number;
}

export const USAGE_FILE = "usage.json";
export const STATUS_LINE_SHIM = "statusline.mjs";
export const REFRESH_INTERVAL_SECONDS = 30;
export const USAGE_MAX_BYTES = 4_096;

const STATUS_LINE_INPUT_MAX_BYTES = 1_048_576;
const MAX_PERCENT = 100;
const NO_DATA = "usage: no data";
const USAGE_OFF = "usage: off · ";
const SESSION_DIRS_UNKNOWN = "session dirs unknown";
const SESSION_CAN_WRITE = "session can write the plugin";
const UNKNOWN_PERCENT = "?";
const RECORD_KEYS = ["fiveHour", "sevenDay", "writtenAt"];
const WINDOW_KEYS = ["usedPercent", "resetsAt"];

export type Fields = Readonly<Record<string, unknown>>;

function assertEpoch(name: string, seconds: number): void {
  if (!Number.isFinite(seconds)) throw new RangeError(`${name} ${seconds} is not an epoch`);
}

export function fieldsOf(value: unknown): Fields | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Fields;
}

export function hasExactKeys(fields: Fields, keys: readonly string[]): boolean {
  const own = Object.keys(fields);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

function windowOf(usedPercent: unknown, resetsAt: unknown): UsageWindow | null {
  if (typeof usedPercent !== "number" || typeof resetsAt !== "number") return null;
  if (!(usedPercent >= 0 && usedPercent <= MAX_PERCENT)) return null;
  if (!(Number.isFinite(resetsAt) && resetsAt > 0)) return null;
  return { usedPercent, resetsAt };
}

function statusLineWindow(value: unknown): UsageWindow | null {
  const fields = fieldsOf(value);
  return fields === null ? null : windowOf(fields.used_percentage, fields.resets_at);
}

function recordOf(
  fiveHour: UsageWindow | null,
  sevenDay: UsageWindow | null,
  writtenAt: number,
): UsageRecord | null {
  if (fiveHour === null && sevenDay === null) return null;
  return { fiveHour, sevenDay, writtenAt };
}

export function shimRefusal(
  skillDir: string,
  projectDir: string,
  inLinkedWorktree: boolean,
): string | null {
  if (isWithin(skillDir, projectDir)) return `plugin inside project ${projectDir}`;
  if (isWithin(projectDir, skillDir)) return `project inside plugin ${skillDir}`;
  if (inLinkedWorktree) return "plugin inside a linked worktree";
  return null;
}

export function usageFromStatusLine(input: unknown, nowSeconds: number): UsageRecord | null {
  assertEpoch("nowSeconds", nowSeconds);
  const limits = fieldsOf(fieldsOf(input)?.rate_limits);
  if (limits === null) return null;
  return recordOf(
    statusLineWindow(limits.five_hour),
    statusLineWindow(limits.seven_day),
    nowSeconds,
  );
}

export function renderUsage(record: UsageRecord): string {
  const { fiveHour, sevenDay, writtenAt } = record;
  return `${JSON.stringify({ fiveHour, sevenDay, writtenAt })}\n`;
}

function storedWindow(value: unknown): UsageWindow | null | undefined {
  if (value === null) return null;
  const fields = fieldsOf(value);
  if (fields === null || !hasExactKeys(fields, WINDOW_KEYS)) return undefined;
  return windowOf(fields.usedPercent, fields.resetsAt) ?? undefined;
}

export function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

export function parseUsage(text: string): UsageRecord | null {
  const fields = fieldsOf(parsedJson(text));
  if (fields === null || !hasExactKeys(fields, RECORD_KEYS)) return null;
  const fiveHour = storedWindow(fields.fiveHour);
  const sevenDay = storedWindow(fields.sevenDay);
  const { writtenAt } = fields;
  if (fiveHour === undefined || sevenDay === undefined) return null;
  if (typeof writtenAt !== "number" || !Number.isFinite(writtenAt)) return null;
  return recordOf(fiveHour, sevenDay, writtenAt);
}

function liveWindow(window: UsageWindow | null, nowSeconds: number): UsageWindow | null {
  return window !== null && window.resetsAt > nowSeconds ? window : null;
}

export function liveUsage(record: UsageRecord | null, nowSeconds: number): UsageRecord | null {
  assertEpoch("nowSeconds", nowSeconds);
  if (record === null) return null;
  return recordOf(
    liveWindow(record.fiveHour, nowSeconds),
    liveWindow(record.sevenDay, nowSeconds),
    record.writtenAt,
  );
}

function percentText(window: UsageWindow | null): string {
  return window === null ? UNKNOWN_PERCENT : `${Math.round(window.usedPercent)}%`;
}

export function statusLineText(record: UsageRecord | null): string {
  if (record === null) return NO_DATA;
  return `5h ${percentText(record.fiveHour)} · 7d ${percentText(record.sevenDay)}`;
}

const SHIM_GUARD = `
async function cappedInput() {
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    if (length > INPUT_MAX_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function objectIn(text) {
  if (text === null) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
  return isObject(parsed) ? parsed : null;
}

function sessionDirsIn(workspace) {
  if (!isObject(workspace) || !Array.isArray(workspace.added_dirs)) return null;
  const dirs = [workspace.project_dir, ...workspace.added_dirs];
  return dirs.every((dir) => typeof dir === "string" && isAbsolute(dir)) ? dirs : null;
}

function segmentsOf(dir) {
  return dir.split(sep).filter((segment) => segment !== "");
}

function isWithin(child, parent) {
  const childSegments = segmentsOf(child);
  return segmentsOf(parent).every((segment, index) => childSegments[index] === segment);
}

function sessionCanWrite(skillDir, sessionDir) {
  return isWithin(skillDir, sessionDir) || isWithin(sessionDir, skillDir);
}

function offReason(sessionDirs) {
  if (sessionDirs === null) return SESSION_DIRS_UNKNOWN;
  try {
    const skillDir = realpathSync.native(SKILL_DIR);
    const writable = sessionDirs.some((dir) => sessionCanWrite(skillDir, realpathSync.native(dir)));
    return writable ? SESSION_CAN_WRITE : null;
  } catch (error) {
    if (typeof error?.code !== "string") throw error;
    return error.code;
  }
}

function guardLine(input) {
  if (input === null) return NO_DATA;
  const reason = offReason(sessionDirsIn(input.workspace));
  return reason === null ? null : USAGE_OFF + reason;
}

const input = objectIn(await cappedInput());
const line = guardLine(input);
if (line === null) await (await import(STATUS_LINE_SCRIPT)).runStatusLine(import.meta.dirname, input);
else console.log(line);
`;

export function shimSource(statusLineScript: string, skillDir: string): string {
  return [
    'import { realpathSync } from "node:fs";',
    'import { isAbsolute, sep } from "node:path";',
    "",
    `const STATUS_LINE_SCRIPT = ${JSON.stringify(statusLineScript)};`,
    `const SKILL_DIR = ${JSON.stringify(skillDir)};`,
    `const INPUT_MAX_BYTES = ${STATUS_LINE_INPUT_MAX_BYTES};`,
    `const NO_DATA = ${JSON.stringify(NO_DATA)};`,
    `const USAGE_OFF = ${JSON.stringify(USAGE_OFF)};`,
    `const SESSION_DIRS_UNKNOWN = ${JSON.stringify(SESSION_DIRS_UNKNOWN)};`,
    `const SESSION_CAN_WRITE = ${JSON.stringify(SESSION_CAN_WRITE)};`,
    SHIM_GUARD,
  ].join("\n");
}
