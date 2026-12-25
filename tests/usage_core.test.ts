import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, parse } from "node:path";
import { test } from "node:test";
import {
  liveUsage,
  parseUsage,
  renderUsage,
  STATUS_LINE_SHIM,
  shimRefusal,
  shimSource,
  statusLineText,
  type UsageRecord,
  type UsageWindow,
  usageFromStatusLine,
} from "../skills/agentic-team-flow/scripts/usage_core.ts";
import { runNode, tempDir } from "./support.ts";

const NOW = 1_798_000_000;
const FIVE_HOUR_RESET = NOW + 3_600;
const SEVEN_DAY_RESET = NOW + 400_000;
const PROJECT = "/a/proj";
const CACHED_SKILL = "/home/u/.claude/plugins/cache/agentic-team/1.0.0/skills/agentic-team-flow";
const IMPORTED_LINE = "imported\n";
const SESSION_CAN_WRITE_LINE = "usage: off · session can write the plugin\n";
const IMPORTED_PRINTER =
  'data:text/javascript,export function runStatusLine() { console.log("imported"); }';

function shimLine(skillDir: string, sessionDir: string): string {
  const shim = join(tempDir(), STATUS_LINE_SHIM);
  writeFileSync(shim, shimSource(IMPORTED_PRINTER, skillDir));
  const input = JSON.stringify({ workspace: { project_dir: sessionDir, added_dirs: [] } });
  return runNode(shim, [], { input }).stdout;
}

function stdinWith(rateLimits: unknown): unknown {
  return {
    session_id: "session-fixture",
    transcript_path: "/home/fixture/.claude/projects/p/t.jsonl",
    cwd: "/home/fixture/proj",
    model: { id: "model-fixture" },
    rate_limits: rateLimits,
  };
}

function window(usedPercent: number, resetsAt: number): UsageWindow {
  return { usedPercent, resetsAt };
}

const RECORD: UsageRecord = {
  fiveHour: window(42.4, FIVE_HOUR_RESET),
  sevenDay: window(13.6, SEVEN_DAY_RESET),
  writtenAt: NOW,
};

test("status line stdin keeps numbers only", () => {
  const record = usageFromStatusLine(
    stdinWith({
      five_hour: { used_percentage: 42.4, resets_at: FIVE_HOUR_RESET, label: "session" },
      seven_day: { used_percentage: 13.6, resets_at: SEVEN_DAY_RESET },
    }),
    NOW,
  );

  assert.deepEqual(record, RECORD);
  assert.ok(record !== null);
  const text = renderUsage(record);
  for (const leaked of ["session", "/", "cwd", "model"]) {
    assert.equal(text.includes(leaked), false, leaked);
  }
});

test("bad or missing windows", () => {
  const sevenDay = { used_percentage: 13.6, resets_at: SEVEN_DAY_RESET };
  const badFiveHours: readonly unknown[] = [
    undefined,
    null,
    { used_percentage: 101, resets_at: FIVE_HOUR_RESET },
    { used_percentage: -1, resets_at: FIVE_HOUR_RESET },
    { used_percentage: "42", resets_at: FIVE_HOUR_RESET },
    { used_percentage: 42, resets_at: 0 },
    { used_percentage: 42, resets_at: Number.NaN },
    { used_percentage: 42 },
  ];
  for (const fiveHour of badFiveHours) {
    assert.deepEqual(
      usageFromStatusLine(stdinWith({ five_hour: fiveHour, seven_day: sevenDay }), NOW),
      { fiveHour: null, sevenDay: window(13.6, SEVEN_DAY_RESET), writtenAt: NOW },
      JSON.stringify(fiveHour),
    );
  }
  assert.deepEqual(
    usageFromStatusLine(stdinWith({ five_hour: { used_percentage: 100, resets_at: 1 } }), NOW),
    { fiveHour: window(100, 1), sevenDay: null, writtenAt: NOW },
  );
  for (const input of [stdinWith(undefined), stdinWith("x"), stdinWith({}), null, "x", []]) {
    assert.equal(usageFromStatusLine(input, NOW), null, JSON.stringify(input));
  }
  assert.throws(() => usageFromStatusLine(stdinWith({}), Number.POSITIVE_INFINITY), {
    name: "RangeError",
    message: "nowSeconds Infinity is not an epoch",
  });
});

test("usage round trips and rejects corrupt", () => {
  assert.deepEqual(parseUsage(renderUsage(RECORD)), RECORD);
  const half = { ...RECORD, sevenDay: null };
  assert.deepEqual(parseUsage(renderUsage(half)), half);
  const corrupt = [
    "{",
    JSON.stringify({ ...RECORD, extra: 1 }),
    JSON.stringify({ fiveHour: RECORD.fiveHour, sevenDay: RECORD.sevenDay }),
    JSON.stringify({ ...RECORD, fiveHour: window(200, FIVE_HOUR_RESET) }),
    JSON.stringify({ ...RECORD, fiveHour: { ...window(42, FIVE_HOUR_RESET), label: "x" } }),
    JSON.stringify({ ...RECORD, fiveHour: null, sevenDay: null }),
    JSON.stringify({ ...RECORD, writtenAt: "now" }),
    "null",
    "[]",
  ];
  for (const text of corrupt) {
    assert.equal(parseUsage(text), null, text);
  }
});

test("live usage drops past windows", () => {
  const rows: readonly { readonly now: number; readonly fiveHour: UsageWindow | null }[] = [
    { now: FIVE_HOUR_RESET, fiveHour: null },
    { now: FIVE_HOUR_RESET + 1, fiveHour: null },
    { now: FIVE_HOUR_RESET - 1, fiveHour: RECORD.fiveHour },
  ];
  for (const { now, fiveHour } of rows) {
    assert.deepEqual(liveUsage(RECORD, now), { ...RECORD, fiveHour }, String(now));
  }
  assert.equal(liveUsage(RECORD, SEVEN_DAY_RESET), null);
  assert.equal(liveUsage(null, NOW), null);
});

test("status line text", () => {
  assert.equal(statusLineText(RECORD), "5h 42% · 7d 14%");
  assert.equal(statusLineText({ ...RECORD, fiveHour: null }), "5h ? · 7d 14%");
  assert.equal(statusLineText(null), "usage: no data");
});

test("shim refusal", () => {
  const rows: readonly {
    readonly skill: string;
    readonly project: string;
    readonly linked: boolean;
    readonly refusal: string | null;
  }[] = [
    {
      skill: PROJECT,
      project: PROJECT,
      linked: false,
      refusal: `plugin inside project ${PROJECT}`,
    },
    {
      skill: `${PROJECT}/plugin/skills/agentic-team-flow`,
      project: PROJECT,
      linked: false,
      refusal: `plugin inside project ${PROJECT}`,
    },
    {
      skill: CACHED_SKILL,
      project: `${CACHED_SKILL}/scripts`,
      linked: false,
      refusal: `project inside plugin ${CACHED_SKILL}`,
    },
    {
      skill: "/a/wt/skills/agentic-team-flow",
      project: PROJECT,
      linked: true,
      refusal: "plugin inside a linked worktree",
    },
    {
      skill: "/a/proj2/skills/agentic-team-flow",
      project: PROJECT,
      linked: false,
      refusal: null,
    },
    { skill: CACHED_SKILL, project: PROJECT, linked: false, refusal: null },
  ];
  for (const { skill, project, linked, refusal } of rows) {
    assert.equal(shimRefusal(skill, project, linked), refusal, `${skill} in ${project}`);
  }
});

test("shim allows exactly the session dirs the hook allows", () => {
  const root = tempDir();
  const skill = join(root, "plugin", "skills", "agentic-team-flow");
  const sessionDirs: readonly string[] = [
    skill,
    join(root, "plugin"),
    parse(root).root,
    join(skill, "scripts"),
    `${skill}-2`,
    join(root, "project"),
  ];
  for (const sessionDir of sessionDirs) mkdirSync(sessionDir, { recursive: true });
  const verdicts = new Set<string>();
  for (const sessionDir of sessionDirs) {
    const hookAllows = shimRefusal(skill, sessionDir, false) === null;
    const expected = hookAllows ? IMPORTED_LINE : SESSION_CAN_WRITE_LINE;

    assert.equal(shimLine(skill, sessionDir), expected, sessionDir);
    verdicts.add(expected);
  }
  assert.deepEqual([...verdicts].sort(), [IMPORTED_LINE, SESSION_CAN_WRITE_LINE].sort());
});

test("shim source quotes its paths", () => {
  const skill = join(tempDir(), 'plug ins "quoted"', "skill");
  mkdirSync(skill, { recursive: true });

  assert.equal(shimLine(skill, tempDir()), IMPORTED_LINE);
});
