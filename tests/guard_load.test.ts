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
const P95_BUDGET_MS = 200;
const P95_RANK = Math.ceil(SPAWNS_PER_ROW * 0.95);
const DENY_MARK = '"permissionDecision":"deny"';
const RETRO: Fields = { agent_type: "agentic-team:retro" };
const RETRO_READ = `node "${join(dirname(GUARD_SCRIPT), "book.ts")}" ids book.md`;

function flowProject(): string {
  const root = tempDir();
  placeMarker(flowDirIn(root, "s"), launchedMarker(root));
  return root;
}

function p95Ms(projectDir: string, command: string, denies: boolean, fields: Fields = {}): number {
  const stdin = JSON.stringify(agentCall(projectDir, command, fields));
  const durations: number[] = [];
  for (let spawned = 0; spawned < SPAWNS_PER_ROW; spawned += 1) {
    const startedAt = performance.now();
    const run = guard(projectDir, stdin);
    durations.push(performance.now() - startedAt);
    assert.deepEqual([run.status, run.stderr, run.stdout.includes(DENY_MARK)], [0, "", denies]);
  }
  const ascending = durations.sort((left, right) => left - right);
  return ascending[P95_RANK - 1] ?? Number.POSITIVE_INFINITY;
}

test("hook p95", (t) => {
  const withFlow = flowProject();
  const withoutFlow = tempDir();
  const rows = [
    { name: "listed", ms: p95Ms(withFlow, "rm -rf build", true) },
    { name: "unlisted", ms: p95Ms(withFlow, "git status", false) },
    { name: "no flow", ms: p95Ms(withoutFlow, "rm -rf build", false) },
    { name: "retro allowed", ms: p95Ms(withFlow, RETRO_READ, false, RETRO) },
    { name: "retro denied", ms: p95Ms(withFlow, "git status", true, RETRO) },
  ];

  for (const { name, ms } of rows) {
    t.diagnostic(`${name} p95 ${ms.toFixed(1)} ms over ${SPAWNS_PER_ROW} spawns`);
    assert.equal(ms <= P95_BUDGET_MS, true, `${name} p95 ${ms.toFixed(1)} ms`);
  }
});
