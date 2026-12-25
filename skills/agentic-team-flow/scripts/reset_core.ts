export type LimitWindow = "five_hour" | "seven_day";

export interface LimitHit {
  readonly window: LimitWindow | null;
  readonly resetAt: number | null;
}

export interface WallTime {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
}

interface WallDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
}

interface ClockTime {
  readonly hour: number;
  readonly minute: number;
}

type ResetDay =
  | { readonly kind: "next" }
  | { readonly kind: "weekday"; readonly weekday: number }
  | { readonly kind: "date"; readonly month: number; readonly day: number };

interface ResetWhen {
  readonly day: ResetDay;
  readonly clock: ClockTime;
}

export const FAILURE_LINE = /^\[[a-z-]+ (?:fix|(?:WO|Q)-\d+(?:, (?:WO|Q)-\d+)*)\] failed: /u;
const LIMIT_TEXT = /^You['’]ve hit your (.+?) limit(?: · resets (.+?))?\s*$/u;
const ZONED_WHEN = /^(.+?)(?: \(([^()\s]+)\))?$/u;
const WHEN =
  /^(?:(Sun|Mon|Tue|Wed|Thu|Fri|Sat) |(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}) at )?(\d{1,2})(?::(\d{2}))?(am|pm)$/u;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WINDOW_BY_NAME: ReadonlyMap<string, LimitWindow> = new Map([
  ["session", "five_hour"],
  ["5-hour", "five_hour"],
  ["weekly", "seven_day"],
]);
const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;
const MS_PER_SECOND = 1000;
const HOURS_PER_HALF_DAY = 12;
const MAX_MINUTE = 59;
const DAYS_PER_WEEK = 7;

function assertEpoch(name: string, seconds: number): void {
  if (!Number.isFinite(seconds)) throw new RangeError(`${name} ${seconds} is not an epoch`);
}

function zoneFormat(zone: string): Intl.DateTimeFormat | null {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function partsAt(format: Intl.DateTimeFormat, epochSeconds: number): ReadonlyMap<string, number> {
  const parts = format.formatToParts(new Date(epochSeconds * MS_PER_SECOND));
  return new Map(
    parts.filter(({ type }) => type !== "literal").map(({ type, value }) => [type, Number(value)]),
  );
}

function part(parts: ReadonlyMap<string, number>, type: string): number {
  const value = parts.get(type);
  if (value === undefined) throw new RangeError(`Intl gave no ${type}`);
  return value;
}

function wallSecondsAt(format: Intl.DateTimeFormat, epochSeconds: number): number {
  const parts = partsAt(format, epochSeconds);
  const utc = Date.UTC(
    part(parts, "year"),
    part(parts, "month") - 1,
    part(parts, "day"),
    part(parts, "hour"),
    part(parts, "minute"),
    part(parts, "second"),
  );
  return utc / MS_PER_SECOND;
}

function offsetSecondsAt(format: Intl.DateTimeFormat, epochSeconds: number): number {
  const whole = Math.floor(epochSeconds);
  return wallSecondsAt(format, whole) - whole;
}

function isValidWall(wall: WallTime): boolean {
  const date = new Date(Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute));
  return (
    Number.isSafeInteger(wall.year) &&
    date.getUTCFullYear() === wall.year &&
    date.getUTCMonth() === wall.month - 1 &&
    date.getUTCDate() === wall.day &&
    date.getUTCHours() === wall.hour &&
    date.getUTCMinutes() === wall.minute
  );
}

export function zonedEpoch(wall: WallTime, zone: string): number | null {
  if (!isValidWall(wall)) return null;
  const format = zoneFormat(zone);
  if (format === null) return null;
  const asUtc =
    Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute) / MS_PER_SECOND;
  const firstGuess = asUtc - offsetSecondsAt(format, asUtc);
  return asUtc - offsetSecondsAt(format, firstGuess);
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function offsetText(offsetSeconds: number): string {
  const sign = offsetSeconds < 0 ? "-" : "+";
  const minutes = Math.abs(Math.round(offsetSeconds / SECONDS_PER_MINUTE));
  return `${sign}${pad(Math.floor(minutes / MINUTES_PER_HOUR))}:${pad(minutes % MINUTES_PER_HOUR)}`;
}

export function formatInZone(epochSeconds: number, zone: string): string {
  assertEpoch("epochSeconds", epochSeconds);
  const format = zoneFormat(zone);
  if (format === null) throw new RangeError(`unknown time zone ${zone}`);
  const parts = partsAt(format, epochSeconds);
  const date = `${part(parts, "year")}-${pad(part(parts, "month"))}-${pad(part(parts, "day"))}`;
  const time = `${pad(part(parts, "hour"))}:${pad(part(parts, "minute"))}`;
  return `${date} ${time} ${offsetText(offsetSecondsAt(format, epochSeconds))} (${zone})`;
}

function hourOf(hour: number, meridiem: string): number | null {
  if (hour < 1 || hour > HOURS_PER_HALF_DAY) return null;
  const base = hour % HOURS_PER_HALF_DAY;
  return meridiem === "pm" ? base + HOURS_PER_HALF_DAY : base;
}

function resetWhenOf(text: string): ResetWhen | null {
  const match = WHEN.exec(text);
  if (match === null) return null;
  const [, weekday, month, day, hourText = "", minuteText = "0", meridiem = ""] = match;
  const hour = hourOf(Number(hourText), meridiem);
  const minute = Number(minuteText);
  if (hour === null || minute > MAX_MINUTE) return null;
  const clock = { hour, minute };
  if (weekday !== undefined) {
    return { day: { kind: "weekday", weekday: WEEKDAYS.indexOf(weekday) }, clock };
  }
  if (month !== undefined) {
    return { day: { kind: "date", month: MONTHS.indexOf(month) + 1, day: Number(day) }, clock };
  }
  return { day: { kind: "next" }, clock };
}

function addDays(date: WallDate, days: number): WallDate {
  const shifted = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

function weekdayOf(date: WallDate): number {
  return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
}

function todayIn(zone: string, nowSeconds: number): WallDate | null {
  const format = zoneFormat(zone);
  if (format === null) return null;
  const parts = partsAt(format, nowSeconds);
  return { year: part(parts, "year"), month: part(parts, "month"), day: part(parts, "day") };
}

function firstAfter(
  candidate: WallDate,
  later: WallDate,
  when: ResetWhen,
  zone: string,
  nowSeconds: number,
): number | null {
  const first = zonedEpoch({ ...candidate, ...when.clock }, zone);
  if (first === null || first > nowSeconds) return first;
  return zonedEpoch({ ...later, ...when.clock }, zone);
}

function resetAtOf(when: ResetWhen, zone: string, nowSeconds: number): number | null {
  const today = todayIn(zone, nowSeconds);
  if (today === null) return null;
  const { day } = when;
  if (day.kind === "next") {
    return firstAfter(today, addDays(today, 1), when, zone, nowSeconds);
  }
  if (day.kind === "weekday") {
    const ahead = (day.weekday - weekdayOf(today) + DAYS_PER_WEEK) % DAYS_PER_WEEK;
    const candidate = addDays(today, ahead);
    return firstAfter(candidate, addDays(candidate, DAYS_PER_WEEK), when, zone, nowSeconds);
  }
  const thisYear = { year: today.year, month: day.month, day: day.day };
  return firstAfter(thisYear, { ...thisYear, year: today.year + 1 }, when, zone, nowSeconds);
}

function hitOf(line: string, nowSeconds: number, machineZone: string): LimitHit | null {
  const prefix = FAILURE_LINE.exec(line);
  if (prefix === null) return null;
  const limit = LIMIT_TEXT.exec(line.slice(prefix[0].length));
  if (limit === null) return null;
  const [, name = "", resets] = limit;
  const window = WINDOW_BY_NAME.get(name) ?? null;
  const zoned = resets === undefined ? null : ZONED_WHEN.exec(resets);
  if (zoned === null) return { window, resetAt: null };
  const [, whenText = "", zone = machineZone] = zoned;
  const when = resetWhenOf(whenText);
  return { window, resetAt: when === null ? null : resetAtOf(when, zone, nowSeconds) };
}

function laterHit(kept: LimitHit | null, hit: LimitHit): LimitHit {
  if (kept === null || kept.resetAt === null) return hit;
  if (hit.resetAt === null || hit.resetAt <= kept.resetAt) return kept;
  return hit;
}

export function limitHitOf(
  failureText: string,
  nowSeconds: number,
  machineZone: string,
): LimitHit | null {
  assertEpoch("nowSeconds", nowSeconds);
  let kept: LimitHit | null = null;
  for (const line of failureText.split(/\r?\n/u)) {
    const hit = hitOf(line, nowSeconds, machineZone);
    if (hit !== null) kept = laterHit(kept, hit);
  }
  return kept;
}
