import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import {
  parseUsage,
  renderUsage,
  STATUS_LINE_SHIM,
  shimSource,
  USAGE_FILE,
  type UsageRecord,
} from "../skills/agentic-team-flow/scripts/usage_core.ts";
import { runNode, tempDir } from "./support.ts";

const STATUS_LINE_SCRIPT = join(
  import.meta.dirname,
  "..",
  "skills",
  "agentic-team-flow",
  "scripts",
  "statusline.ts",
);
const FIVE_HOUR_RESETS_AT = 1_900_000_000;
const SEVEN_DAY_RESETS_AT = 1_900_500_000;
const NO_DATA_LINE = "usage: no data\n";
const INPUT_MAX_BYTES = 1_048_576;
const PERMISSION_BITS = 0o777;
const OWNER_ONLY = 0o600;
const READ_ONLY_DIR = 0o500;
const OWNER_DIR = 0o700;
const MS_PER_SECOND = 1_000;
const PARALLEL_PERCENTS = [11, 22, 33, 44, 55, 66, 77, 88];
const BUDGET_RUNS = 50;
const BUDGET_PERCENTILE = 0.95;
const BUDGET_P95_MS = 500;
const RUNS_AS_ROOT = process.getuid?.() === 0;
const SESSION_FIELDS = {
  session_id: "session-abc",
  transcript_path: "/home/someone/transcript.jsonl",
  cwd: "/home/someone/project",
};

interface StatusLine {
  readonly dataDir: string;
  readonly shim: string;
  readonly usageFile: string;
}

function statusLine(): StatusLine {
  const dataDir = tempDir();
  const shim = join(dataDir, STATUS_LINE_SHIM);
  writeFileSync(shim, shimSource(pathToFileURL(STATUS_LINE_SCRIPT).href));
  return { dataDir, shim, usageFile: join(dataDir, USAGE_FILE) };
}

function inputWith(fiveHourPercent: number, sevenDayPercent: number): string {
  return JSON.stringify({
    ...SESSION_FIELDS,
    rate_limits: {
      five_hour: { used_percentage: fiveHourPercent, resets_at: FIVE_HOUR_RESETS_AT },
      seven_day: { used_percentage: sevenDayPercent, resets_at: SEVEN_DAY_RESETS_AT },
    },
  });
}

function recordWith(
  fiveHourPercent: number,
  sevenDayPercent: number,
  writtenAt: number,
): UsageRecord {
  return {
    fiveHour: { usedPercent: fiveHourPercent, resetsAt: FIVE_HOUR_RESETS_AT },
    sevenDay: { usedPercent: sevenDayPercent, resetsAt: SEVEN_DAY_RESETS_AT },
    writtenAt,
  };
}

function paddedTo(bytes: number, input: string): string {
  return input.padEnd(bytes, " ");
}

function savedRecord(usageFile: string): UsageRecord {
  const record = parseUsage(readFileSync(usageFile, "utf8"));
  assert.ok(record !== null, "usage.json holds no usage record");
  return record;
}

async function runAsync(shim: string, input: string): Promise<number | null> {
  const child = spawn(process.execPath, [shim], { stdio: ["pipe", "ignore", "inherit"] });
  child.stdin.end(input);
  const [status] = (await once(child, "exit")) as [number | null];
  return status;
}

test("status line saves numbers and prints them", () => {
  const { shim, usageFile } = statusLine();
  const startedAt = Math.floor(Date.now() / MS_PER_SECOND);

  const { status, stdout } = runNode(shim, [], { input: inputWith(42.4, 13.6) });

  assert.deepEqual({ status, stdout }, { status: 0, stdout: "5h 42% · 7d 14%\n" });
  const saved = readFileSync(usageFile, "utf8");
  const { writtenAt } = savedRecord(usageFile);
  assert.equal(saved, renderUsage(recordWith(42.4, 13.6, writtenAt)));
  assert.ok(writtenAt >= startedAt && writtenAt <= Date.now() / MS_PER_SECOND, `${writtenAt}`);
  assert.equal(statSync(usageFile).mode & PERMISSION_BITS, OWNER_ONLY);
  for (const leaked of ["session", "transcript", "cwd"]) {
    assert.ok(!saved.includes(leaked), `usage.json holds ${leaked}`);
  }
});

test("no rate limits prints no data", () => {
  const { shim, usageFile } = statusLine();

  const { status, stdout } = runNode(shim, [], { input: JSON.stringify(SESSION_FIELDS) });

  assert.deepEqual({ status, stdout }, { status: 0, stdout: NO_DATA_LINE });
  assert.equal(existsSync(usageFile), false);
});

test("bad stdin prints no data", () => {
  for (const input of ["{", ""]) {
    const { shim, usageFile } = statusLine();

    const { status, stdout } = runNode(shim, [], { input });

    assert.deepEqual({ status, stdout }, { status: 0, stdout: NO_DATA_LINE }, input);
    assert.equal(existsSync(usageFile), false, input);
  }
});

test("stdin over one mebibyte prints no data", () => {
  const atCap = statusLine();
  const overCap = statusLine();

  const kept = runNode(atCap.shim, [], { input: paddedTo(INPUT_MAX_BYTES, inputWith(42, 14)) });
  const dropped = runNode(overCap.shim, [], {
    input: paddedTo(INPUT_MAX_BYTES + 1, inputWith(42, 14)),
  });

  assert.deepEqual(
    { status: kept.status, stdout: kept.stdout },
    { status: 0, stdout: "5h 42% · 7d 14%\n" },
  );
  assert.deepEqual(
    { status: dropped.status, stdout: dropped.stdout },
    { status: 0, stdout: NO_DATA_LINE },
  );
  assert.equal(existsSync(overCap.usageFile), false);
});

test("write error keeps the old file", { skip: RUNS_AS_ROOT }, (t) => {
  const { dataDir, shim, usageFile } = statusLine();
  const oldUsage = renderUsage(recordWith(1, 2, 1_800_000_000));
  writeFileSync(usageFile, oldUsage);
  chmodSync(dataDir, READ_ONLY_DIR);
  t.after(() => chmodSync(dataDir, OWNER_DIR));

  const { status, stdout } = runNode(shim, [], { input: inputWith(42.4, 13.6) });

  assert.deepEqual({ status, stdout }, { status: 0, stdout: "usage not saved: EACCES\n" });
  assert.equal(readFileSync(usageFile, "utf8"), oldUsage);
});

test("parallel status lines never tear the file", async () => {
  const { dataDir, shim, usageFile } = statusLine();

  const statuses = await Promise.all(
    PARALLEL_PERCENTS.map((percent) => runAsync(shim, inputWith(percent, percent))),
  );

  assert.deepEqual(
    statuses,
    PARALLEL_PERCENTS.map(() => 0),
  );
  const saved = savedRecord(usageFile);
  const percent = saved.fiveHour?.usedPercent;
  assert.ok(percent !== undefined && PARALLEL_PERCENTS.includes(percent), `${percent}`);
  assert.deepEqual(saved, recordWith(percent, percent, saved.writtenAt));
  assert.deepEqual(readdirSync(dataDir).sort(), [STATUS_LINE_SHIM, USAGE_FILE].sort());
});

test("status line p95 within budget", (t) => {
  const { shim } = statusLine();
  const input = inputWith(42.4, 13.6);
  const wallMs: number[] = [];

  for (let run = 0; run < BUDGET_RUNS; run += 1) {
    const startedAt = performance.now();
    const { status } = runNode(shim, [], { input });
    wallMs.push(performance.now() - startedAt);
    assert.equal(status, 0);
  }

  const ranked = wallMs.toSorted((left, right) => left - right);
  const p95 = ranked[Math.ceil(BUDGET_PERCENTILE * BUDGET_RUNS) - 1];
  assert.ok(p95 !== undefined);
  t.diagnostic(`status line p95 ${p95.toFixed(1)} ms over ${BUDGET_RUNS} runs`);
  assert.ok(p95 <= BUDGET_P95_MS, `p95 ${p95} ms over ${BUDGET_P95_MS} ms`);
});
