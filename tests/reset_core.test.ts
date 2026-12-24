import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatInZone,
  type LimitHit,
  limitHitOf,
  zonedEpoch,
} from "../skills/agentic-team-flow/scripts/reset_core.ts";

const SAIGON = "Asia/Saigon";
const PRAGUE = "Europe/Prague";
const NEW_YORK = "America/New_York";
const NOON_SAIGON = utcSeconds(2026, 12, 23, 5, 0);
const FAILED = "[engineer WO-448] failed: ";

function utcSeconds(year: number, month: number, day: number, hour: number, minute: number) {
  return Date.UTC(year, month - 1, day, hour, minute) / 1000;
}

function failure(limitText: string): string {
  return `${FAILED}${limitText}`;
}

test("limit text parses per row", () => {
  const rows: readonly {
    readonly text: string;
    readonly hit: LimitHit;
    readonly now?: number;
    readonly zone?: string;
  }[] = [
    {
      text: "You've hit your 5-hour limit · resets 3:45pm",
      hit: { window: "five_hour", resetAt: utcSeconds(2026, 12, 23, 8, 45) },
    },
    {
      text: "You've hit your session limit · resets 2:40pm (Asia/Saigon)",
      hit: { window: "five_hour", resetAt: utcSeconds(2026, 12, 23, 7, 40) },
      zone: PRAGUE,
    },
    {
      text: "You've hit your weekly limit · resets Dec 16 at 8pm (Asia/Saigon)",
      hit: { window: "seven_day", resetAt: utcSeconds(2027, 12, 16, 13, 0) },
    },
    {
      text: "You've hit your weekly limit · resets Dec 24 at 8pm",
      hit: { window: "seven_day", resetAt: utcSeconds(2026, 12, 24, 13, 0) },
    },
    {
      text: "You've hit your Opus limit · resets Mon 12:00am",
      hit: { window: null, resetAt: utcSeconds(2026, 12, 27, 17, 0) },
    },
    {
      text: "You've hit your session limit · resets Wed 11am",
      hit: { window: "five_hour", resetAt: utcSeconds(2026, 12, 30, 4, 0) },
    },
    {
      text: "You've hit your session limit · resets 11am",
      hit: { window: "five_hour", resetAt: utcSeconds(2026, 12, 24, 4, 0) },
    },
    {
      text: "You've hit your session limit · resets 12pm",
      hit: { window: "five_hour", resetAt: utcSeconds(2026, 12, 24, 5, 0) },
    },
    {
      text: "You've hit your session limit · resets 12:30pm",
      hit: { window: "five_hour", resetAt: utcSeconds(2026, 12, 23, 5, 30) },
    },
    {
      text: "You’ve hit your weekly limit · resets 3:45pm",
      hit: { window: "seven_day", resetAt: utcSeconds(2026, 12, 23, 8, 45) },
    },
    {
      text: "You've hit your 5-hour limit · resets 3:45pm (Mars/Base)",
      hit: { window: "five_hour", resetAt: null },
    },
    {
      text: "You've hit your 5-hour limit · resets 13pm",
      hit: { window: "five_hour", resetAt: null },
    },
    {
      text: "You've hit your 5-hour limit · resets Feb 30 at 8pm",
      hit: { window: "five_hour", resetAt: null },
    },
  ];
  for (const { text, hit, now = NOON_SAIGON, zone = SAIGON } of rows) {
    assert.deepEqual(limitHitOf(failure(text), now, zone), hit, text);
  }
});

test("only failure lines count", () => {
  const fiveHour: LimitHit = { window: "five_hour", resetAt: utcSeconds(2026, 12, 23, 8, 45) };
  const rows: readonly { readonly text: string; readonly hit: LimitHit | null }[] = [
    { text: `${FAILED}You've hit your 5-hour limit · resets 3:45pm`, hit: fiveHour },
    {
      text: "[git-manager WO-1, WO-2] failed: You've hit your 5-hour limit · resets 3:45pm",
      hit: fiveHour,
    },
    { text: "WO-7: book check: You've hit your weekly limit · resets Dec 16 at 8pm", hit: null },
    {
      text: `book check: ${FAILED}You've hit your weekly limit · resets Dec 16 at 8pm`,
      hit: null,
    },
    { text: `${FAILED}book check: You've hit your weekly limit · resets 3:45pm`, hit: null },
    { text: `${FAILED}API error 500`, hit: null },
  ];
  for (const { text, hit } of rows) {
    assert.deepEqual(limitHitOf(text, NOON_SAIGON, SAIGON), hit, text);
  }
});

test("fix run failure counts", () => {
  const limit = "You've hit your 5-hour limit · resets 3:45pm";
  const hit: LimitHit = { window: "five_hour", resetAt: utcSeconds(2026, 12, 23, 8, 45) };

  assert.deepEqual(limitHitOf(`[engineer fix] failed: ${limit}`, NOON_SAIGON, SAIGON), hit);
  assert.equal(limitHitOf(`[engineer fixes] failed: ${limit}`, NOON_SAIGON, SAIGON), null);
});

test("several hits keep the latest reset", () => {
  const sessionHit = failure("You've hit your 5-hour limit · resets 3:45pm");
  const weeklyHit = failure("You've hit your weekly limit · resets Dec 16 at 8pm (Asia/Saigon)");
  const unparsed = failure("You've hit your Opus limit · resets someday");
  assert.deepEqual(
    limitHitOf(
      [sessionHit, "WO-448: no result", weeklyHit, unparsed].join("\n"),
      NOON_SAIGON,
      SAIGON,
    ),
    { window: "seven_day", resetAt: utcSeconds(2027, 12, 16, 13, 0) },
  );
  assert.deepEqual(
    limitHitOf([failure("You've hit your weekly limit"), unparsed].join("\n"), NOON_SAIGON, SAIGON),
    { window: null, resetAt: null },
  );
});

test("zone math is dst safe", () => {
  assert.equal(
    zonedEpoch({ year: 2026, month: 3, day: 8, hour: 3, minute: 0 }, NEW_YORK),
    utcSeconds(2026, 3, 8, 7, 0),
  );
  assert.equal(
    zonedEpoch({ year: 2026, month: 1, day: 15, hour: 12, minute: 0 }, NEW_YORK),
    utcSeconds(2026, 1, 15, 17, 0),
  );
  assert.equal(
    zonedEpoch({ year: 2026, month: 1, day: 15, hour: 12, minute: 0 }, "Mars/Base"),
    null,
  );
});

test("format names offset and zone", () => {
  assert.equal(
    formatInZone(utcSeconds(2026, 12, 23, 12, 42), SAIGON),
    "2026-12-23 19:42 +07:00 (Asia/Saigon)",
  );
  assert.equal(
    formatInZone(utcSeconds(2026, 1, 15, 17, 5), NEW_YORK),
    "2026-01-15 12:05 -05:00 (America/New_York)",
  );
});

test("non-finite clock is a defect", () => {
  assert.throws(() => limitHitOf(failure("You've hit your 5-hour limit"), Number.NaN, SAIGON), {
    name: "RangeError",
    message: "nowSeconds NaN is not an epoch",
  });
});
