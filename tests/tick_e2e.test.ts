import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { stampOf } from "../skills/agentic-team-flow/scripts/stamp.ts";
import {
  appendEntries,
  type Call,
  entry,
  flowWith,
  launchOf,
  markOf,
  runnableLines,
  runTick,
  shown,
  storedState,
  type Verdict,
} from "./tick_support.ts";

const SLUG = "handover-run";
const HEADER = `# Book — e2e\nSlug ${SLUG} · Branch feat/e2e · Base abc1234 · Started 2026-12-01\n`;
const START = new Date(2026, 11, 1, 9, 0);
const MS_PER_SECOND = 1_000;
const STEP_MS = 600_000;
const SESSION_ID = "0b0e5a52-7c1d-4f6e-9a3b-2d4c6e8f0a1b";
const WORKTREE = `/work/repo/.agent-docs/worktrees/cm-flow-${SLUG}-WO-4-wt`;
const LIMIT_DEATH = "[engineer WO-4] failed: You've hit your 5-hour limit · resets 10:20am";
const DIAGNOSTIC_HEADER = /^## WO-\d+ · .* · flow → cto · Stalled flow$/gmu;

function at(step: number): Date {
  return new Date(START.getTime() + step * STEP_MS);
}

function written(step: number, id: string, parties: string, title: string): string {
  return `${id} · ${stampOf(at(step))} · ${parties} · ${title}`;
}

const DESIGN = [
  entry(
    written(0, "WO-1", "dispatcher → planner", "Plan export"),
    "Read: brief.md",
    "Do: plan + packets",
    "Done when: plan gate open",
  ),
  entry(
    written(0, "DONE-1", "planner", "Plan written"),
    "Closes: WO-1",
    "Result: plan.md + packets",
    "Evidence: plan.md:1",
    "Next: WO-2",
  ),
  entry(
    written(0, "WO-2", "planner → user", "Plan gate"),
    "Read: plan.md",
    "Do: approve → git-manager · amend → planner",
    "Done when: plan approved or amended",
  ),
];

const DESIGN_APPROVAL = [
  entry(
    written(1, "DEC-1", "dispatcher", "Plan gate"),
    "Decision: approved",
    "Why: chose recommended",
    "By: user",
    "Answers: WO-2",
  ),
  entry(
    written(1, "WO-3", "dispatcher → git-manager", "Build start"),
    "Read: plan.md; DEC-1",
    "Do: open the fix work order",
    "Done when: fix work order open",
  ),
];

const RUN_UNTIL_LIMIT = [
  entry(
    written(2, "DONE-2", "git-manager", "Build started"),
    "Closes: WO-3",
    "Result: fix work order open",
    "Evidence: DEC-1",
    "Next: WO-4",
  ),
  entry(
    written(2, "WO-4", "git-manager → engineer", "Fix export"),
    "Read: brief.md",
    `Do: fix, TDD, commit · Project ${WORKTREE} · branch flow/${SLUG}-WO-4`,
    "Done when: tests green",
  ),
];

const RUN_UNTIL_IDLE = [
  entry(
    written(3, "DONE-3", "engineer", "Export fixed"),
    "Closes: WO-4",
    "Result: export fixed",
    "Evidence: abc1234 · 3/3",
    "Next: none",
  ),
];

const RUN_UNTIL_HANDOVER_GATE = [
  entry(
    written(5, "DONE-4", "cto", "Stall diagnosed"),
    "Closes: WO-5",
    "Result: WO-4 done, never landed",
    "Evidence: DONE-3 closes WO-4, no landing",
    "Next: WO-6",
  ),
  entry(
    written(5, "WO-6", "cto → git-manager", "Land WO-4"),
    "Read: DONE-3",
    `Do: land flow/${SLUG}-WO-4, then hand over`,
    "Done when: landed, handover routed",
  ),
  entry(
    written(5, "DEC-2", "flow", "Landed WO-4"),
    "Decision: landed WO-4 · abc1234 (ff) · tasks none · tests none",
    "Why: DONE-3 closes WO-4",
    "By: flow",
    "Answers: none",
  ),
  entry(
    written(5, "DONE-5", "git-manager", "WO-4 landed"),
    "Closes: WO-6",
    "Result: landed",
    "Evidence: DEC-2",
    "Next: WO-7",
  ),
  entry(
    written(5, "WO-7", "git-manager → tech-writer", "Handover docs"),
    "Read: brief.md",
    "Do: handover.md",
    "Done when: handover gate open",
  ),
  entry(
    written(5, "DONE-6", "tech-writer", "Handover written"),
    "Closes: WO-7",
    "Result: handover.md",
    "Evidence: handover.md:1",
    "Next: WO-8",
  ),
  entry(
    written(5, "WO-8", "tech-writer → user", "Handover gate"),
    "Read: handover.md",
    "Do: approve → none · amend → tech-writer",
    "Done when: handover accepted or amended",
  ),
];

const HANDOVER_APPROVAL = entry(
  written(6, "DEC-3", "dispatcher", "Handover gate"),
  "Decision: approved",
  "Why: chose recommended",
  "By: user",
  "Answers: WO-8",
);

function returnedFrom(launched: Verdict, stop: string, input?: string): Partial<Call> {
  return { since: markOf(launched), returned: stop, input };
}

test("design gate to accepted handover", () => {
  const flow = flowWith(HEADER, DESIGN);
  const tickAt = (step: number, call: Partial<Call> = {}): Verdict =>
    runTick(flow, { now: at(step), sessionId: SESSION_ID, ...call });

  const designGate = tickAt(0);
  appendEntries(flow, ...DESIGN_APPROVAL);
  const build = tickAt(1);
  const markerWhileRunning = JSON.parse(readFileSync(flow.marker, "utf8"));
  appendEntries(flow, ...RUN_UNTIL_LIMIT);
  const afterDeath = tickAt(2, returnedFrom(build, "error", LIMIT_DEATH));
  appendEntries(flow, ...RUN_UNTIL_IDLE);
  const diagnosed = tickAt(3, returnedFrom(afterDeath, "idle"));
  appendEntries(flow, ...RUN_UNTIL_HANDOVER_GATE);
  const handoverGate = tickAt(5, returnedFrom(diagnosed, "user"));
  appendEntries(flow, HANDOVER_APPROVAL);
  const finished = tickAt(6);

  const verdicts = [designGate, build, afterDeath, diagnosed, handoverGate, finished];
  assert.deepEqual(
    verdicts.map((verdict) => shown(verdict)[0]),
    ["ask user", "relaunch", "relaunch", "relaunch", "ask user", "done"],
  );
  assert.equal(shown(designGate)[1], "WO-2 → user · Plan gate");
  assert.equal(launchOf(build).stage, "build-1");
  assert.deepEqual(markerWhileRunning, {
    slug: SLUG,
    wakeAt: null,
    since: at(1).getTime() / MS_PER_SECOND,
    root: flow.root,
    sessionId: SESSION_ID,
  });
  assert.deepEqual(runnableLines(afterDeath), ["WO-4 → engineer · Fix export"]);
  assert.equal(storedState(flow).deaths, 1);
  assert.deepEqual(runnableLines(diagnosed), ["WO-5 → cto · Stalled flow"]);
  assert.equal(shown(handoverGate)[1], "WO-8 → user · Handover gate");
  assert.equal(shown(finished)[1], `say handover ${flow.dir}/handover.md accepted by DEC-3`);
  assert.equal(readFileSync(flow.book, "utf8").match(DIAGNOSTIC_HEADER)?.length, 1);
  assert.equal(existsSync(flow.marker), false);
});
