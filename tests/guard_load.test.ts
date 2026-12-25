import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import {
  agentCall,
  type Fields,
  flowDirIn,
  GUARD_SCRIPT,
  guard,
  launchedMarker,
  placeMarker,
} from "./guard_support.ts";
import { tempDir } from "./support.ts";

const SPAWNS_PER_ROW = 50;
const MEDIAN_BUDGET_MS = 200;
const MEDIAN = 0.5;
const P95 = 0.95;
const DENY_MARK = '"permissionDecision":"deny"';
const RETRO: Fields = { agent_type: "agentic-team:retro" };
const RETRO_READ = `node "${join(dirname(GUARD_SCRIPT), "book.ts")}" ids book.md`;

function flowProject(): string {
  const root = tempDir();
  placeMarker(flowDirIn(root, "s"), launchedMarker(root));
  return root;
}

function percentile(ascending: readonly number[], share: number): number {
  return ascending[Math.ceil(ascending.length * share) - 1] ?? Number.POSITIVE_INFINITY;
}

function ascendingMs(
  projectDir: string,
  command: string,
  denies: boolean,
  fields: Fields = {},
): readonly number[] {
  const stdin = JSON.stringify(agentCall(projectDir, command, fields));
  const durations: number[] = [];
  for (let spawned = 0; spawned < SPAWNS_PER_ROW; spawned += 1) {
    const startedAt = performance.now();
    const run = guard(projectDir, stdin);
    durations.push(performance.now() - startedAt);
    assert.deepEqual([run.status, run.stderr, run.stdout.includes(DENY_MARK)], [0, "", denies]);
  }
  return durations.sort((left, right) => left - right);
}

test("hook median stays in budget", (t) => {
  const withFlow = flowProject();
  const withoutFlow = tempDir();
  const rows = [
    { name: "listed", ms: ascendingMs(withFlow, "rm -rf build", true) },
    { name: "unlisted", ms: ascendingMs(withFlow, "git status", false) },
    { name: "no flow", ms: ascendingMs(withoutFlow, "rm -rf build", false) },
    { name: "retro allowed", ms: ascendingMs(withFlow, RETRO_READ, false, RETRO) },
    { name: "retro denied", ms: ascendingMs(withFlow, "git status", true, RETRO) },
  ].map(({ name, ms }) => ({
    medianMs: percentile(ms, MEDIAN),
    summary: `${name} median ${percentile(ms, MEDIAN).toFixed(1)} ms, p95 ${percentile(ms, P95).toFixed(1)} ms over ${SPAWNS_PER_ROW} spawns`,
  }));

  for (const { summary } of rows) t.diagnostic(summary);
  for (const { medianMs, summary } of rows) assert.ok(medianMs <= MEDIAN_BUDGET_MS, summary);
});
