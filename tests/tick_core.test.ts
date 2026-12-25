import assert from "node:assert/strict";
import { test } from "node:test";
import { parseBook } from "../skills/agentic-team-flow/scripts/book_core.ts";
import { nextReport, stageName, stageOf } from "../skills/agentic-team-flow/scripts/stage_core.ts";
import {
  type Decision,
  DIAGNOSTIC_TITLE,
  decide,
  fixLines,
  type LaunchArgs,
  launchedState,
  livenessOf,
  type Marker,
  markerOf,
  otherSession,
  parseMarker,
  parseState,
  pidOf,
  problemsAdded,
  type RetroOutcome,
  type Returned,
  type RunStop,
  renderMarker,
  renderState,
  reserveWait,
  retroToClose,
  type Snapshot,
  sessionIdOf,
  type TickFacts,
  type TickState,
  tickLines,
  type Verdict,
} from "../skills/agentic-team-flow/scripts/tick_core.ts";
import type { UsageRecord, UsageWindow } from "../skills/agentic-team-flow/scripts/usage_core.ts";

const NOW = 1_798_000_000;
const HOUR = 3_600;
const NEAR_RESET = NOW + HOUR;
const LATER_RESET = NOW + 3 * HOUR;
const ROLES: ReadonlySet<string> = new Set([
  "architect",
  "cto",
  "engineer",
  "planner",
  "tech-writer",
]);
const NOT_RETURNED: Returned = { kind: "none" };
const SESSION_A = 5_001;
const SESSION_B = 5_002;
const SESSION_C = 5_003;
const SESSION_ID = "0b0e5a52-7c1d-4f6e-9a3b-2d4c6e8f0a1b";

function workOrder(
  number: number,
  author: string,
  assignee: string,
  title = `Step ${number}`,
  read = "brief.md",
): string {
  return [
    `## WO-${number} · 2026-10-01 10:00 · ${author} → ${assignee} · ${title}`,
    `- Read: ${read}`,
    "- Do: step",
    "- Done when: step done",
  ].join("\n");
}

function diagnosticWorkOrder(number: number): string {
  return workOrder(number, "flow", "cto", DIAGNOSTIC_TITLE);
}

function done(number: number, closes: number): string {
  return [
    `## DONE-${number} · 2026-10-01 11:00 · engineer · Step ${closes} done`,
    `- Closes: WO-${closes}`,
    "- Result: step",
    "- Evidence: abc1234 · 1/1",
    "- Next: none",
  ].join("\n");
}

function question(number: number, blocks: number): string {
  return [
    `## Q-${number} · 2026-10-01 10:30 · engineer → user · Choice ${number}`,
    `- Blocks: WO-${blocks}`,
    "- Ask: which",
    "- Options: A / B",
    "- Recommend: A",
  ].join("\n");
}

function bookOf(...texts: readonly string[]): string {
  return `${texts.join("\n\n")}\n`;
}

function factsOf(text: string, overrides: Partial<TickFacts> = {}): TickFacts {
  const { entries, problems } = parseBook(text);
  assert.deepEqual(problems, []);
  return {
    entries,
    next: nextReport(text, entries, null),
    stage: stageName(stageOf(entries)),
    problems: [],
    runLines: [],
    unverified: [],
    usage: null,
    nowSeconds: NOW,
    zone: "UTC",
    slug: "demo",
    statePresent: true,
    roles: ROLES,
    pausedAt: null,
    hooksRun: true,
    ...overrides,
  };
}

function argsOf(facts: TickFacts): LaunchArgs {
  return {
    book: "/repo/.agent-docs/demo/book.md",
    root: "/repo",
    branch: "feat/demo",
    skill: "/plugin/skills/agentic-team-flow",
    stage: facts.stage,
    next: facts.next,
  };
}

function launchedOn(text: string, overrides: Partial<TickState> = {}): TickState {
  const facts = factsOf(text);
  return {
    version: 1,
    phase: "launched",
    launch: { args: argsOf(facts), at: NOW - HOUR },
    waitUntil: null,
    stage: facts.stage,
    deaths: 0,
    unknownResets: 0,
    stall: null,
    fixRun: false,
    session: null,
    retro: null,
    pausedThrough: null,
    ...overrides,
  };
}

function withoutKey(state: TickState, omitted: keyof TickState): Record<string, unknown> {
  return Object.fromEntries(Object.entries(state).filter(([key]) => key !== omitted));
}

function ran(stop: RunStop, failure = ""): Returned {
  return { kind: "run", stop, failure };
}

function verdictOf(decision: Decision): string {
  switch (decision.kind) {
    case "launch":
      return decision.retro ? "launch retro" : `launch ${decision.mode}`;
    case "wait":
      return decision.far ? "wait far" : "wait";
    case "ask":
      return decision.runStop ? "ask run stop" : "ask";
    case "done":
      return "done";
  }
}

function usageOf(fiveHour: UsageWindow | null, sevenDay: UsageWindow | null): UsageRecord {
  return { fiveHour, sevenDay, writtenAt: NOW - 30 };
}

function used(usedPercent: number, resetsAt: number): UsageWindow {
  return { usedPercent, resetsAt };
}

test("reserve thresholds", () => {
  const cases = [
    ["no usage", null, null],
    ["five hour below", usageOf(used(89.9, NEAR_RESET), null), null],
    ["five hour at", usageOf(used(90, NEAR_RESET), null), NEAR_RESET],
    ["seven day below", usageOf(null, used(94.9, LATER_RESET)), null],
    ["seven day at", usageOf(null, used(95, LATER_RESET)), LATER_RESET],
    ["both reached", usageOf(used(100, NEAR_RESET), used(96, LATER_RESET)), LATER_RESET],
    ["past window ignored", usageOf(used(100, NOW), used(10, LATER_RESET)), null],
  ] as const;

  for (const [name, usage, until] of cases) {
    assert.equal(reserveWait(usage, NOW), until, name);
  }
});

const FAR_RESET = NOW + 3 * 24 * HOUR;

test("launch waits while usage is over reserve", () => {
  const facts = factsOf(bookOf(workOrder(1, "planner", "engineer")));
  const cases = [
    ["five hour reserve", usageOf(used(90, NEAR_RESET), null), "wait", NEAR_RESET, "waiting"],
    ["seven day reserve far", usageOf(null, used(95, FAR_RESET)), "wait far", FAR_RESET, "stopped"],
  ] as const;

  for (const [name, usage, verdict, until, phase] of cases) {
    const decision = decide({ ...facts, usage }, NOT_RETURNED, null);
    assert.equal(verdictOf(decision), verdict, name);
    assert.deepEqual([decision.state.waitUntil, decision.state.phase], [until, phase], name);
  }
});

const RUNNABLE = workOrder(1, "planner", "engineer");

test("run lines ask w/ runStop", () => {
  const book = bookOf(RUNNABLE);
  const runLines = ["WO-2: dispatcher entry written during an agent run"];
  const facts = factsOf(book, { runLines });
  const cases = [
    ["returned after launch", ran("idle"), launchedOn(book), "ask run stop"],
    ["no tick state", ran("idle"), null, "ask run stop"],
    ["no launch record", ran("idle"), launchedOn(book, { launch: null }), "ask run stop"],
    ["not returned", NOT_RETURNED, launchedOn(book), "launch fresh"],
  ] as const;

  for (const [name, returned, state, verdict] of cases) {
    const decision = decide(facts, returned, state);
    assert.equal(verdictOf(decision), verdict, name);
    if (decision.kind === "ask") assert.deepEqual(decision.lines, runLines, name);
  }
});

function problemBy(author: string): string {
  return `line 4: WO-1 (${author}) unknown assignee 'x'`;
}

test("fix once then ask", () => {
  const book = bookOf(RUNNABLE);
  const problems = [problemBy("engineer")];
  const fixed = launchedOn(book, { fixRun: true });
  const cases = [
    ["problems", problems, NOT_RETURNED, null, "launch fix", true],
    ["still problems after fix run", problems, ran("fixed"), fixed, "ask", true],
    ["fix run stopped by the queue fixes again", problems, ran("queue"), fixed, "launch fix", true],
    ["resumed after fix run", problems, NOT_RETURNED, fixed, "launch fix", true],
    ["fixed", [], ran("fixed"), fixed, "launch fresh", false],
  ] as const;

  for (const [name, found, returned, state, verdict, fixRun] of cases) {
    const decision = decide(factsOf(book, { problems: found }), returned, state);
    assert.deepEqual([verdictOf(decision), decision.state.fixRun], [verdict, fixRun], name);
    if (decision.kind === "ask") assert.deepEqual(decision.lines, problems, name);
  }
});

test("unfixable author asks", () => {
  const fixable = problemBy("engineer");
  const cases = [
    ["role", [fixable], `engineer: ${fixable}`],
    ["dispatcher", [fixable, problemBy("dispatcher")], null],
    ["flow", [problemBy("flow")], null],
    ["user", [problemBy("user")], null],
    ["unknown", [problemBy("ghost")], null],
    ["no author", ["packets/task-1.md: unknown owner ghost"], null],
  ] as const;

  for (const [name, problems, lines] of cases) {
    assert.equal(fixLines(problems, ROLES), lines, name);
  }
  const unfixable = [problemBy("dispatcher")];
  const decision = decide(factsOf(bookOf(RUNNABLE), { problems: unfixable }), NOT_RETURNED, null);
  assert.equal(verdictOf(decision), "ask");
  assert.deepEqual(decision.kind === "ask" ? decision.lines : null, unfixable);
});

function misnumbered(line: number, id: string, author: string, expected: string): string {
  return `line ${line}: ${id} (${author}) expected ${expected}`;
}

test("numbering tail goes to the role before it", () => {
  const byEngineer = misnumbered(9, "WO-3", "engineer", "WO-2");
  const byPlanner = misnumbered(14, "WO-5", "planner", "WO-3");
  const byDispatcher = misnumbered(9, "WO-3", "dispatcher", "WO-2");
  const tail = misnumbered(20, "WO-6", "flow", "WO-4");
  const secondTail = misnumbered(26, "WO-7", "flow", "WO-5");
  const otherKindTail = misnumbered(20, "DEC-3", "flow", "DEC-2");
  const otherFlowProblem = "line 20: WO-6 (flow) unknown assignee 'x'";
  const cases = [
    [
      "role, then two tails",
      [byEngineer, tail, secondTail],
      `engineer: ${byEngineer}\nengineer: ${tail}\nengineer: ${secondTail}`,
    ],
    [
      "nearest of two roles",
      [byEngineer, byPlanner, tail],
      `engineer: ${byEngineer}\nplanner: ${byPlanner}\nplanner: ${tail}`,
    ],
    ["dispatcher", [byDispatcher, tail], null],
    ["tail alone", [tail], null],
    ["tail of another kind", [byEngineer, otherKindTail], null],
    ["other flow problem", [byEngineer, otherFlowProblem], null],
  ] as const;

  for (const [name, problems, lines] of cases) {
    assert.equal(fixLines(problems, ROLES), lines, name);
  }
});

const FIX_LINES_SHOWN = 20;
const FIX_LINE_CODE_POINTS = 200;
const TWO_UNIT_CODE_POINT = "\u{1D11E}";

function problemAt(line: number): string {
  return `line ${line}: WO-${line} (engineer) unknown assignee 'x'`;
}

test("fix lines are capped", () => {
  const shownProblems = Array.from({ length: FIX_LINES_SHOWN }, (_, index) => problemAt(index + 1));
  const shownLines = shownProblems.map((problem) => `engineer: ${problem}`).join("\n");
  const longLead = "engineer: line 4: WO-1 (engineer) Effort: ";
  const longProblem = `line 4: WO-1 (engineer) Effort: ${TWO_UNIT_CODE_POINT.repeat(300)}`;
  const cutLine = longLead + TWO_UNIT_CODE_POINT.repeat(FIX_LINE_CODE_POINTS - longLead.length);
  const cases = [
    ["one problem over the line cap", [...shownProblems, problemAt(21)], shownLines],
    ["over-long problem", [longProblem], cutLine],
    ["unfixable problem past the line cap", [...shownProblems, problemBy("dispatcher")], null],
  ] as const;

  for (const [name, problems, lines] of cases) {
    assert.equal(fixLines(problems, ROLES), lines, name);
  }
});

const SESSION_LIMIT = "[engineer WO-1] failed: You've hit your session limit · resets 5:26am (UTC)";
const SESSION_RESET_FROM_TEXT = NOW + 3_560;
const WEEKLY_LIMIT =
  "[engineer WO-1] failed: You've hit your weekly limit · resets Dec 26 at 8pm (UTC)";
const UNPARSED_LIMIT = "[engineer WO-1] failed: You've hit your Opus limit";
const ITEM_LINE = "WO-7: book check: You've hit your weekly limit · resets Dec 16 at 8pm";

test("death table", () => {
  const book = bookOf(RUNNABLE);
  const near = usageOf(used(10, NEAR_RESET), null);
  const far = usageOf(null, used(10, FAR_RESET));
  const atReserve = usageOf(used(90, NEAR_RESET), null);
  const cases = [
    ["1st death relaunches", { deaths: 0 }, SESSION_LIMIT, near, "launch fresh", 1, 0, null],
    [
      "relaunch waits at reserve",
      { deaths: 0 },
      SESSION_LIMIT,
      atReserve,
      "wait",
      1,
      0,
      NEAR_RESET,
    ],
    ["2nd death relaunches", { deaths: 1 }, SESSION_LIMIT, near, "launch fresh", 2, 0, null],
    ["3rd death waits", { deaths: 2 }, SESSION_LIMIT, near, "wait", 3, 0, NEAR_RESET],
    ["reset from text", { deaths: 2 }, SESSION_LIMIT, null, "wait", 3, 0, SESSION_RESET_FROM_TEXT],
    ["far 1st relaunches", { deaths: 0 }, WEEKLY_LIMIT, far, "launch fresh", 1, 0, null],
    ["far 2nd waits far", { deaths: 1 }, WEEKLY_LIMIT, far, "wait far", 2, 0, FAR_RESET],
    ["T null 1st relaunches", {}, UNPARSED_LIMIT, null, "launch fresh", 1, 1, null],
    ["T null 2nd asks", { unknownResets: 1 }, UNPARSED_LIMIT, null, "ask", 1, 2, null],
    [
      "stage change zeroes",
      { stage: "research", deaths: 2, unknownResets: 1 },
      SESSION_LIMIT,
      near,
      "launch fresh",
      1,
      0,
      null,
    ],
  ] as const;

  for (const [name, counters, failure, usage, verdict, deaths, unknownResets, until] of cases) {
    const facts = factsOf(book, { usage });
    const decision = decide(facts, ran("error", failure), launchedOn(book, counters));
    const { state } = decision;
    assert.deepEqual(
      [verdictOf(decision), state.deaths, state.unknownResets, state.waitUntil],
      [verdict, deaths, unknownResets, until],
      name,
    );
  }
});

test("limit death in a fix run follows the death table", () => {
  const book = bookOf(RUNNABLE);
  const fixable = [problemBy("engineer")];
  const unfixable = [problemBy("user")];
  const passed = "[engineer fix] failed: You've hit your session limit · resets 4am (UTC)";
  const session = "[engineer fix] failed: You've hit your session limit · resets 5:26am (UTC)";
  const unknown = "[engineer fix] failed: You've hit your Opus limit";
  const near = usageOf(used(10, NEAR_RESET), null);
  const far = usageOf(null, used(10, FAR_RESET));
  const atReserve = usageOf(used(90, NEAR_RESET), null);
  const fixRun = { fixRun: true };
  const cases = [
    ["known reset", fixable, session, near, fixRun, "launch fix", 1, null, true],
    ["passed reset", fixable, passed, null, { ...fixRun, deaths: 2 }, "launch fix", 3, null, true],
    ["third death", fixable, session, near, { ...fixRun, deaths: 2 }, "wait", 3, NEAR_RESET, true],
    ["first unknown reset", fixable, unknown, null, fixRun, "launch fix", 1, null, true],
    [
      "second unknown reset",
      fixable,
      unknown,
      null,
      { ...fixRun, unknownResets: 1 },
      "ask",
      1,
      null,
      true,
    ],
    [
      "far reset",
      fixable,
      session.replace("session", "weekly"),
      far,
      { ...fixRun, deaths: 1 },
      "wait far",
      2,
      FAR_RESET,
      true,
    ],
    ["reserve", fixable, session, atReserve, fixRun, "wait", 1, NEAR_RESET, true],
    ["run that broke the book", fixable, SESSION_LIMIT, near, {}, "launch fix", 1, null, true],
    ["no limit text", fixable, "[engineer fix] failed: boom", near, fixRun, "ask", 0, null, true],
    ["unfixable problems", unfixable, session, near, fixRun, "ask", 0, null, true],
    ["problems gone", [], session, near, fixRun, "launch fresh", 1, null, false],
  ] as const;

  for (const [
    name,
    problems,
    failure,
    usage,
    counters,
    verdict,
    deaths,
    until,
    stillFixRun,
  ] of cases) {
    const facts = factsOf(book, { problems, usage });
    const decision = decide(facts, ran("error", failure), launchedOn(book, counters));
    const { state } = decision;
    assert.deepEqual(
      [verdictOf(decision), state.deaths, state.waitUntil, state.fixRun],
      [verdict, deaths, until, stillFixRun],
      name,
    );
  }
});

const PASSED_CLOCK = "[engineer WO-1] failed: You've hit your session limit · resets 4am (UTC)";
const PASSED_WEEKDAY =
  "[engineer WO-1] failed: You've hit your weekly limit · resets Wed 4am (UTC)";
const PASSED_DATE =
  "[engineer WO-1] failed: You've hit your weekly limit · resets Dec 23 at 4am (UTC)";

test("a reset passed since the launch relaunches", () => {
  const book = bookOf(RUNNABLE);
  const nextWindow = usageOf(used(3, LATER_RESET), null);
  const launchClockAhead = { args: argsOf(factsOf(book)), at: NOW + 2 * HOUR };
  const cases = [
    ["clock form", PASSED_CLOCK, null, { deaths: 2 }, NOW, "launch fresh", null],
    ["weekday form", PASSED_WEEKDAY, null, { deaths: 2 }, NOW, "launch fresh", null],
    ["date form", PASSED_DATE, null, { deaths: 1 }, NOW, "launch fresh", null],
    [
      "usage of the next window",
      PASSED_CLOCK,
      nextWindow,
      { deaths: 2 },
      NOW,
      "launch fresh",
      null,
    ],
    [
      "reset at the tick's clock",
      SESSION_LIMIT,
      null,
      { deaths: 2 },
      SESSION_RESET_FROM_TEXT,
      "launch fresh",
      null,
    ],
    [
      "one second before the reset",
      SESSION_LIMIT,
      null,
      { deaths: 2 },
      SESSION_RESET_FROM_TEXT - 1,
      "wait",
      SESSION_RESET_FROM_TEXT,
    ],
    [
      "launch clock ahead of the tick",
      SESSION_LIMIT,
      null,
      { deaths: 2, launch: launchClockAhead },
      NOW,
      "wait",
      SESSION_RESET_FROM_TEXT,
    ],
  ] as const;

  for (const [name, failure, usage, overrides, nowSeconds, verdict, until] of cases) {
    const facts = factsOf(book, { usage, nowSeconds });
    const decision = decide(facts, ran("error", failure), launchedOn(book, overrides));
    assert.deepEqual(
      [verdictOf(decision), decision.state.waitUntil, decision.state.deaths],
      [verdict, until, overrides.deaths + 1],
      name,
    );
  }
});

test("failure text without a limit asks", () => {
  const book = bookOf(RUNNABLE);
  const cases = [
    ["blank failure", " \n", ["run error · failure text not passed"]],
    ["item line is not a limit", `${ITEM_LINE}\n`, ["run error · failure text:", ITEM_LINE]],
  ] as const;

  for (const [name, failure, lines] of cases) {
    const decision = decide(factsOf(book), ran("error", failure), launchedOn(book, { deaths: 1 }));
    assert.deepEqual(
      [verdictOf(decision), decision.kind === "ask" ? decision.lines : null, decision.state.deaths],
      ["ask", lines, 1],
      name,
    );
  }
});

test("waiting holds until its reset", () => {
  const book = bookOf(RUNNABLE);
  const cases = [
    ["before reset", NEAR_RESET, "wait", NEAR_RESET],
    ["before far reset", FAR_RESET, "wait far", FAR_RESET],
    ["reset passed", NOW, "launch fresh", null],
  ] as const;

  for (const [name, waitUntil, verdict, until] of cases) {
    const state = launchedOn(book, { phase: "waiting", waitUntil });
    const decision = decide(factsOf(book), NOT_RETURNED, state);
    assert.deepEqual([verdictOf(decision), decision.state.waitUntil], [verdict, until], name);
  }
});

test("only a near wait in a session with hooks offers the wake", () => {
  const book = bookOf(RUNNABLE);
  const cases = [
    ["near with hooks", NEAR_RESET, true, true],
    ["near without hooks", NEAR_RESET, false, false],
    ["far with hooks", FAR_RESET, true, false],
  ] as const;

  for (const [name, waitUntil, hooksRun, wakes] of cases) {
    const state = launchedOn(book, { phase: "waiting", waitUntil });
    const waited = decide(factsOf(book, { hooksRun }), NOT_RETURNED, state);
    assert.equal(waited.kind === "wait" ? waited.wakes : null, wakes, name);
  }
});

function decision(number: number, verdict: string, answers: number): string {
  return [
    `## DEC-${number} · 2026-10-01 12:00 · dispatcher · Gate answer ${number}`,
    `- Decision: ${verdict}`,
    "- Why: gate read",
    "- By: user",
    `- Answers: WO-${answers}`,
  ].join("\n");
}

function buildWorkOrder(number: number): string {
  return [
    `## WO-${number} · 2026-10-01 10:00 · git-manager → engineer · Task ${number}`,
    "- Read: packets/task-1.md",
    `- Do: impl · Project /repo/wt · branch flow/s-WO-${number}`,
    "- Done when: green",
  ].join("\n");
}

test("AC-4 done table", () => {
  const gate = workOrder(1, "tech-writer", "user", "Handover", "handover.md §Summary");
  const accepted = [gate, decision(1, "approved", 1)];
  const cases = [
    ["no gate", [RUNNABLE, done(1, 1)], {}, "launch fresh"],
    ["gate open", [gate], {}, "ask"],
    ["gate amended", [gate, decision(1, "amend: add usage", 1)], {}, "launch fresh"],
    [
      "earlier milestone",
      [
        ...accepted,
        workOrder(2, "planner", "user", "Plan", "plan-M2.md"),
        decision(2, "approved", 2),
      ],
      {},
      "launch fresh",
    ],
    ["landing awaited", [buildWorkOrder(2), done(1, 2), ...accepted], {}, "launch fresh"],
    ["unverified", accepted, { unverified: ["WO-7"] }, "launch fresh"],
    ["accepted w/o state", accepted, { statePresent: false }, "ask"],
    ["accepted", accepted, { hooksRun: false }, "done"],
  ] as const;

  for (const [name, texts, overrides, verdict] of cases) {
    const decided = decide(factsOf(bookOf(...texts), overrides), NOT_RETURNED, null);
    assert.equal(verdictOf(decided), verdict, name);
  }
  const missing = decide(factsOf(bookOf(...accepted), { statePresent: false }), NOT_RETURNED, null);
  assert.deepEqual(missing.kind === "ask" ? missing.lines : null, ["tick state missing"]);
});

const HANDOVER = workOrder(1, "tech-writer", "user", "Handover", "handover.md §Summary");
const ACCEPTED = [HANDOVER, decision(1, "approved", 1)];
const ACCEPTED_AND_RUN = { accepted: "DEC-1", runs: 1 } as const;
const RETRO_ORDER = workOrder(2, "flow", "retro", "Retro", "DEC-1; book*.md");
const RETRO_CLOSED_BY_FLOW = [
  "## DEC-2 · 2026-10-01 13:00 · flow · Retro missing",
  "- Decision: retro missing",
  "- Why: WO-2 has no DONE after its run",
  "- By: flow",
  "- Answers: WO-2",
].join("\n");

test("retro table", () => {
  const atReserve = usageOf(used(90, NEAR_RESET), null);
  const opened = [...ACCEPTED, RETRO_ORDER];
  const missing = [...opened, RETRO_CLOSED_BY_FLOW];
  const recorded = [...opened, done(1, 2)];
  const hookless = { hooksRun: false };
  const otherAcceptance = { accepted: "DEC-9", runs: 1 } as const;
  const failed = ran("error", "boom");
  const cases = [
    ["no order", ACCEPTED, {}, null, NOT_RETURNED, "launch retro", "Retro", 1],
    ["order open after a kill", opened, {}, null, NOT_RETURNED, "launch retro", null, 1],
    [
      "runs of another acceptance",
      ACCEPTED,
      {},
      otherAcceptance,
      ran("user"),
      "launch retro",
      "Retro",
      1,
    ],
    ["before a run error", ACCEPTED, {}, null, failed, "launch retro", "Retro", 1],
    ["no order, no hooks", ACCEPTED, hookless, null, NOT_RETURNED, "done skipped", null, 0],
    ["order open, no hooks", opened, hookless, null, NOT_RETURNED, "done skipped", null, 0],
    [
      "no order at reserve",
      ACCEPTED,
      { usage: atReserve },
      null,
      NOT_RETURNED,
      "done reserve",
      null,
      1,
    ],
    [
      "order open at reserve",
      opened,
      { usage: atReserve },
      null,
      NOT_RETURNED,
      "done reserve",
      null,
      1,
    ],
    [
      "no order after a reserve skip",
      ACCEPTED,
      {},
      ACCEPTED_AND_RUN,
      NOT_RETURNED,
      "done missing",
      null,
      1,
    ],
    ["closed by the flow", missing, {}, ACCEPTED_AND_RUN, failed, "done missing", null, 1],
    [
      "closed by the flow, no state of it",
      missing,
      hookless,
      null,
      NOT_RETURNED,
      "done missing",
      null,
      0,
    ],
    ["recorded", recorded, {}, ACCEPTED_AND_RUN, ran("idle"), "done recorded", null, 1],
    ["recorded, no hooks", recorded, hookless, null, NOT_RETURNED, "done recorded", null, 0],
  ] as const;

  for (const [name, texts, overrides, retro, returned, verdict, opens, runs] of cases) {
    const text = bookOf(...texts);
    const state = launchedOn(text, { retro, phase: "waiting", waitUntil: NEAR_RESET });
    const decided = decide(factsOf(text, overrides), returned, state);

    const shownVerdict = decided.kind === "done" ? `done ${decided.retro}` : verdictOf(decided);
    const openedWork = decided.kind === "launch" ? decided.opens : null;
    assert.deepEqual(
      [shownVerdict, openedWork?.title ?? null, decided.state.retro, decided.state.waitUntil],
      [verdict, opens, { accepted: "DEC-1", runs }, null],
      name,
    );
    if (decided.kind === "done") assert.equal(decided.accepted, "DEC-1", name);
  }

  const first = decide(factsOf(bookOf(...ACCEPTED)), NOT_RETURNED, null);
  assert.deepEqual(first.kind === "launch" ? first.opens : null, {
    title: "Retro",
    assignee: "retro",
    read: "DEC-1; book*.md; compliance-audit*.md; td-review*.md",
    work: "candidate fixes from what cost restarts, FAILs, gaps, Qs → retro.ts record",
    doneWhen: "retro.ts record printed the DONE id",
  });
});

test("no retro without a settled acceptance", () => {
  const steering = workOrder(2, "flow", "cto", "Steering");
  const problems = [problemBy("engineer")];
  const cases = [
    ["amended", [HANDOVER, decision(1, "amend: add usage", 1)], {}, "launch fresh"],
    ["rejected", [HANDOVER, decision(1, "rejected", 1)], {}, "launch fresh"],
    ["steering open", [...ACCEPTED, steering], {}, "launch fresh"],
    ["unverified", ACCEPTED, { unverified: ["WO-7"] }, "launch fresh"],
    ["problems", ACCEPTED, { problems }, "launch fix"],
    ["question open", [...ACCEPTED, question(1, 1)], {}, "ask"],
    ["no tick state", ACCEPTED, { statePresent: false }, "ask"],
  ] as const;

  for (const [name, texts, overrides, verdict] of cases) {
    const decided = decide(factsOf(bookOf(...texts), overrides), NOT_RETURNED, null);
    assert.deepEqual([verdictOf(decided), decided.state.retro], [verdict, null], name);
  }
});

test("a retro without a result is closed once", () => {
  const opened = bookOf(...ACCEPTED, RETRO_ORDER);
  const cases = [
    ["ran", opened, ACCEPTED_AND_RUN, "WO-2"],
    ["not run yet", opened, { accepted: "DEC-1", runs: 0 }, null],
    ["another acceptance", opened, { accepted: "DEC-9", runs: 1 }, null],
    ["never accepted", opened, null, null],
    ["no order", bookOf(...ACCEPTED), ACCEPTED_AND_RUN, null],
    ["recorded", bookOf(...ACCEPTED, RETRO_ORDER, done(1, 2)), ACCEPTED_AND_RUN, null],
    ["closed", bookOf(...ACCEPTED, RETRO_ORDER, RETRO_CLOSED_BY_FLOW), ACCEPTED_AND_RUN, null],
  ] as const;

  for (const [name, text, retro, workOrderId] of cases) {
    const { entries } = parseBook(text);
    assert.equal(retroToClose(entries, launchedOn(text, { retro })), workOrderId, name);
  }
  assert.equal(retroToClose(parseBook(opened).entries, null), null);
});

test("state without retro reads as none", () => {
  const plain = launchedOn(bookOf(RUNNABLE));
  const states = [
    plain,
    { ...plain, retro: ACCEPTED_AND_RUN },
    { ...plain, retro: { accepted: "DEC-1", runs: 0 } },
  ] as const;

  assert.deepEqual(states.map(renderState).map(parseState), states);
  assert.deepEqual(parseState(JSON.stringify(withoutKey(plain, "retro"))), plain);
  const corrupt = [
    { accepted: "DEC-1", runs: 2 },
    { accepted: "WO-1", runs: 1 },
    { accepted: "DEC-1" },
    { accepted: "DEC-1", runs: 1, at: NOW },
    "DEC-1",
  ];
  for (const retro of corrupt) {
    assert.equal(parseState(JSON.stringify({ ...plain, retro })), null, JSON.stringify(retro));
  }
});

const STALLED_ON_FIRST: Snapshot = {
  open: ["WO-1"],
  unfinished: ["WO-1"],
  unverified: [],
  landed: 0,
};

function diagnosticOf(decided: Decision): string | null {
  return decided.kind === "launch" ? (decided.opens?.work ?? null) : null;
}

test("stall twice asks", () => {
  const book = bookOf(RUNNABLE);
  const first = decide(factsOf(book), ran("idle"), launchedOn(book));
  const second = decide(factsOf(book), ran("idle"), first.state);

  assert.equal(
    diagnosticOf(first),
    "stalled flow: open WO-1 · unfinished WO-1 · unverified none · landed 0; name the owner's missing step",
  );
  assert.deepEqual(first.state.stall, STALLED_ON_FIRST);
  assert.equal(verdictOf(second), "ask");
  assert.deepEqual(second.kind === "ask" ? second.lines : null, [
    "stalled flow: open WO-1 · unfinished WO-1 · unverified none",
  ]);

  const diagnosed = bookOf(RUNNABLE, diagnosticWorkOrder(2));
  const relaunched = launchedState(first.state, argsOf(factsOf(diagnosed)), NOW);
  const afterDiagnostic = decide(factsOf(diagnosed), ran("idle"), relaunched);
  assert.deepEqual(
    [verdictOf(afterDiagnostic), afterDiagnostic.kind === "ask" ? afterDiagnostic.lines : null],
    ["ask", ["stalled flow: open WO-1 · unfinished WO-1 · unverified none"]],
  );

  const rediagnosed = decide(factsOf(diagnosed), ran("idle"), launchedOn(diagnosed));
  assert.deepEqual([verdictOf(rediagnosed), diagnosticOf(rediagnosed)], ["launch fresh", null]);
  assert.deepEqual(rediagnosed.state.stall?.open, ["WO-1"]);

  const crowded = bookOf(
    ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => workOrder(n, "planner", "engineer")),
  );
  const unverified = [1001, 1002, 1003, 1004, 1005, 1006, 1007, 1008].map((n) => `WO-${n}`);
  const capped = diagnosticOf(
    decide(factsOf(crowded, { unverified }), ran("idle"), launchedOn(crowded)),
  );
  assert.ok(capped !== null && capped.length <= 190, capped ?? "no diagnostic");
  assert.ok(
    capped.startsWith("stalled flow: open WO-1, WO-2, WO-3, WO-4, +4 · unfinished"),
    capped,
  );
});

const PAUSED_AT = "2026-10-01 12:30";
const PAUSED_LINES = [`flow paused since ${PAUSED_AT}`, 'say "resume team flow demo" to continue'];

test("paused table", () => {
  const book = bookOf(RUNNABLE);
  const gate = workOrder(1, "tech-writer", "user", "Handover", "handover.md §Summary");
  const accepted = bookOf(gate, decision(1, "approved", 1));
  const counted = { deaths: 2, unknownResets: 1, stall: STALLED_ON_FIRST, fixRun: true };
  const waiting = { ...counted, phase: "waiting" } as const;
  const neverTicked: TickState = {
    version: 1,
    phase: "stopped",
    launch: null,
    waitUntil: null,
    stage: "design-1",
    deaths: 0,
    unknownResets: 0,
    stall: null,
    fixRun: false,
    session: null,
    retro: null,
    pausedThrough: null,
  };
  const cases = [
    ["returned none", book, {}, NOT_RETURNED, launchedOn(book, counted)],
    [
      "limit death in an earlier stage",
      book,
      {},
      ran("error", SESSION_LIMIT),
      launchedOn(book, { ...counted, stage: "research" }),
    ],
    [
      "problems",
      book,
      { problems: [problemBy("engineer")] },
      ran("idle"),
      launchedOn(book, counted),
    ],
    [
      "reset ahead",
      book,
      {},
      NOT_RETURNED,
      launchedOn(book, { ...waiting, waitUntil: NEAR_RESET }),
    ],
    ["reset passed", book, {}, NOT_RETURNED, launchedOn(book, { ...waiting, waitUntil: NOW - 1 })],
    ["accepted handover", accepted, {}, NOT_RETURNED, launchedOn(accepted, counted)],
  ] as const;

  for (const [name, text, overrides, returned, state] of cases) {
    const facts = factsOf(text, { ...overrides, pausedAt: PAUSED_AT });
    const paused = {
      kind: "ask",
      lines: PAUSED_LINES,
      runStop: false,
      paused: true,
      cause: "user",
      state: { ...state, phase: "asked" },
    };

    const first = decide(facts, returned, state);
    const repeated = decide(facts, returned, first.state);

    assert.deepEqual(first, paused, name);
    assert.deepEqual(repeated, paused, `${name}, same state twice`);
    assert.equal(markerOf(first.state, "demo", "/repo", NOW, SESSION_ID), null, name);
  }
  const unticked = decide(factsOf(book, { pausedAt: PAUSED_AT }), NOT_RETURNED, null);
  assert.deepEqual(unticked.state, { ...neverTicked, phase: "asked" });
});

test("run lines come before paused", () => {
  const book = bookOf(RUNNABLE);
  const runLines = ["WO-2: dispatcher entry written during an agent run"];
  const state = launchedOn(book);

  const decided = decide(factsOf(book, { runLines, pausedAt: PAUSED_AT }), ran("idle"), state);

  assert.deepEqual(decided, {
    kind: "ask",
    lines: runLines,
    runStop: true,
    paused: false,
    cause: "failure",
    state: { ...state, phase: "asked" },
  });
});

test("ask names its cause", () => {
  const book = bookOf(RUNNABLE);
  const accepted = bookOf(
    workOrder(1, "tech-writer", "user", "Handover", "handover.md §Summary"),
    decision(1, "approved", 1),
  );
  const stalled = launchedOn(book, { stall: STALLED_ON_FIRST });
  const cases = [
    ["user lines", bookOf(RUNNABLE, question(1, 1)), {}, NOT_RETURNED, null, "user"],
    ["second stall", book, {}, ran("idle"), stalled, "stall"],
    ["run lines", book, { runLines: ["forged"] }, ran("idle"), launchedOn(book), "failure"],
    ["problems", book, { problems: [problemBy("user")] }, NOT_RETURNED, null, "failure"],
    [
      "problems after a fix run",
      book,
      { problems: [problemBy("engineer")] },
      ran("fixed"),
      launchedOn(book, { fixRun: true }),
      "failure",
    ],
    ["no failure text", book, {}, ran("error"), launchedOn(book), "failure"],
    ["failure text", book, {}, ran("error", "boom"), launchedOn(book), "failure"],
    [
      "second unknown reset",
      book,
      {},
      ran("error", UNPARSED_LIMIT),
      launchedOn(book, { unknownResets: 1 }),
      "failure",
    ],
    ["state missing", accepted, { statePresent: false }, NOT_RETURNED, null, "failure"],
  ] as const;

  for (const [name, text, overrides, returned, state, cause] of cases) {
    const decided = decide(factsOf(text, overrides), returned, state);
    assert.equal(decided.kind === "ask" ? decided.cause : null, cause, name);
  }
});

test("problems added are counted per line text", () => {
  const first = problemAt(1);
  const second = problemAt(2);
  const cases = [
    ["same problems in another order", [first, second], [second, first], []],
    ["two more copies of a known line", [first], [first, first, first], [first, first]],
    ["a new line beside the known ones", [first], [second, first], [second]],
    ["a problem that went away", [first, second], [second], []],
  ] as const;

  for (const [name, before, after, added] of cases) {
    assert.deepEqual(problemsAdded(before, after), added, name);
  }
});

test("progress clears stall", () => {
  const launchedBook = bookOf(RUNNABLE);
  const state = launchedOn(launchedBook, { stall: STALLED_ON_FIRST });
  const cases = [
    ["new entry", [RUNNABLE, workOrder(2, "planner", "engineer")], ran("idle"), "launch fresh"],
    ["diagnostic only", [RUNNABLE, diagnosticWorkOrder(2), done(1, 2)], ran("idle"), "ask"],
    ["not returned", [RUNNABLE], NOT_RETURNED, "launch fresh"],
  ] as const;

  for (const [name, texts, returned, verdict] of cases) {
    const decided = decide(factsOf(bookOf(...texts)), returned, state);
    assert.equal(verdictOf(decided), verdict, name);
    if (decided.kind === "launch") {
      assert.deepEqual([decided.opens, decided.state.stall], [null, null], name);
    }
  }
});

test("marker per phase", () => {
  const book = bookOf(RUNNABLE);
  const earlier = launchedOn(book, { phase: "asked" });
  const relaunched = launchedState(earlier, argsOf(factsOf(book)), NOW);
  const waiting = launchedOn(book, { phase: "waiting", waitUntil: NEAR_RESET });
  const marker = (wakeAt: number | null, since: number) => ({
    slug: "demo",
    wakeAt,
    since,
    root: "/repo",
    sessionId: SESSION_ID,
  });
  const cases = [
    ["launched", relaunched, marker(null, NOW)],
    ["waiting", waiting, marker(NEAR_RESET, NOW - HOUR)],
    ["waiting w/o launch", { ...waiting, launch: null }, marker(NEAR_RESET, NOW)],
    ["asked", earlier, null],
    ["stopped", { ...waiting, phase: "stopped" }, null],
    ["done", { ...earlier, phase: "done" }, null],
  ] as const;

  assert.deepEqual(relaunched.launch?.at, NOW);
  for (const [name, state, expected] of cases) {
    assert.deepEqual(markerOf(state, "demo", "/repo", NOW, SESSION_ID), expected, name);
  }
});

test("state + marker round trip", () => {
  const book = bookOf(RUNNABLE);
  const plain = launchedOn(book);
  const launchArgs = plain.launch?.args ?? argsOf(factsOf(book));
  const states: readonly TickState[] = [
    plain,
    launchedOn(book, { phase: "waiting", waitUntil: NEAR_RESET, deaths: 2, unknownResets: 1 }),
    {
      ...plain,
      launch: { args: { ...launchArgs, fix: "engineer: line 4" }, at: NOW },
      fixRun: true,
    },
    { ...plain, phase: "asked", launch: null, stall: STALLED_ON_FIRST },
    { ...plain, session: SESSION_A },
    { ...plain, pausedThrough: 1 },
  ];
  const markers: readonly Marker[] = [
    { slug: "demo", wakeAt: null, since: NOW, root: "/repo", sessionId: SESSION_ID },
    { slug: "demo", wakeAt: NEAR_RESET, since: NOW - HOUR, root: "/repo", sessionId: null },
  ];

  assert.deepEqual(states.map(renderState).map(parseState), states);
  assert.deepEqual(parseState(JSON.stringify(withoutKey(plain, "session"))), plain);
  assert.deepEqual(parseState(JSON.stringify(withoutKey(plain, "pausedThrough"))), plain);
  assert.throws(() => renderState({ ...plain, deaths: -1 }), RangeError);
  assert.throws(() => renderState({ ...plain, session: 0 }), RangeError);
  assert.throws(() => renderState({ ...plain, pausedThrough: 0 }), RangeError);
  assert.deepEqual(markers.map(renderMarker).map(parseMarker), markers);

  const corruptStates = [
    ["not json", "{"],
    ["version 2", { ...plain, version: 2 }],
    ["extra key", { ...plain, runId: "r1" }],
    ["string deaths", { ...plain, deaths: "1" }],
    ["negative deaths", { ...plain, deaths: -1 }],
    ["waiting w/o reset", { ...plain, phase: "waiting" }],
    ["unknown phase", { ...plain, phase: "sleeping" }],
    ["launch w/o mark", { ...plain, launch: { args: { ...launchArgs, next: "idle" }, at: NOW } }],
    ["args extra key", { ...plain, launch: { args: { ...launchArgs, cache: "x" }, at: NOW } }],
    ["stall id not string", { ...plain, stall: { ...STALLED_ON_FIRST, open: [1] } }],
    ["session 0", { ...plain, session: 0 }],
    ["string session", { ...plain, session: "5" }],
    ["fractional session", { ...plain, session: 1.5 }],
    ["session over the pid range", { ...plain, session: 2_147_483_648 }],
    ["paused through 0", { ...plain, pausedThrough: 0 }],
    ["paused through -1", { ...plain, pausedThrough: -1 }],
    ["string paused through", { ...plain, pausedThrough: "1" }],
  ] as const;
  for (const [name, value] of corruptStates) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    assert.equal(parseState(text), null, name);
  }

  const corruptMarkers = [
    ["not json", "[]"],
    ["extra key", { ...markers[0], pid: 1 }],
    ["string wakeAt", { ...markers[0], wakeAt: "soon" }],
    ["empty root", { ...markers[0], root: "" }],
    ["session id not a uuid", { ...markers[0], sessionId: "x" }],
    ["numeric session id", { ...markers[0], sessionId: 5 }],
  ] as const;
  for (const [name, value] of corruptMarkers) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    assert.equal(parseMarker(text), null, name);
  }
});

test("marker carries the session", () => {
  const launched = launchedOn(bookOf(RUNNABLE));
  const earlierBuild = { slug: "demo", wakeAt: null, since: NOW, root: "/repo" };

  assert.equal(markerOf(launched, "demo", "/repo", NOW, null)?.sessionId, null);
  assert.deepEqual(parseMarker(JSON.stringify(earlierBuild)), { ...earlierBuild, sessionId: null });
  assert.deepEqual(JSON.parse(renderMarker({ ...earlierBuild, sessionId: null })), {
    ...earlierBuild,
    sessionId: null,
  });
  assert.deepEqual(
    [SESSION_ID, SESSION_ID.toUpperCase(), `${SESSION_ID}0`, "x", "", undefined].map(sessionIdOf),
    [SESSION_ID, SESSION_ID.toUpperCase(), null, null, null, null],
  );
});

test("pid text", () => {
  const cases = [
    ["1", 1],
    ["2147483647", 2_147_483_647],
    ["0", null],
    ["-1", null],
    ["1.5", null],
    ["2147483648", null],
    ["007", null],
    [" 5", null],
    ["", null],
  ] as const;

  for (const [text, pid] of cases) {
    assert.equal(pidOf(text), pid, JSON.stringify(text));
  }
});

test("other session", () => {
  const book = bookOf(RUNNABLE);
  const startedByA = (phase: TickState["phase"]): TickState =>
    launchedOn(book, { phase, session: SESSION_A });
  const launched = startedByA("launched");
  const cases = [
    ["launched", launched, SESSION_B, null, SESSION_A],
    ["waiting", startedByA("waiting"), SESSION_B, null, SESSION_A],
    ["asked", startedByA("asked"), SESSION_B, null, null],
    ["stopped", startedByA("stopped"), SESSION_B, null, null],
    ["done", startedByA("done"), SESSION_B, null, null],
    ["own pid", launched, SESSION_A, null, null],
    ["taken over", launched, SESSION_B, SESSION_A, null],
    ["take-over names a third pid", launched, SESSION_B, SESSION_C, SESSION_A],
    ["state w/o session", launchedOn(book), SESSION_B, null, null],
    ["no state", null, SESSION_B, null, null],
    ["own pid unknown", launched, null, null, SESSION_A],
  ] as const;

  for (const [name, state, ownPid, takeOver, holder] of cases) {
    assert.equal(otherSession(state, ownPid, takeOver), holder, name);
  }
});

test("liveness", () => {
  const cases = [
    ["holder exists", true, true, 300, "alive"],
    ["holder exists, own hidden, low tick pid", true, false, 5, "alive"],
    ["holder absent at the pid floor", false, true, 300, "gone"],
    ["holder absent under the pid floor", false, true, 299, "unknown"],
    ["both absent", false, false, 300, "unknown"],
  ] as const;

  for (const [name, holderExists, ownExists, tickPid, liveness] of cases) {
    assert.equal(livenessOf(holderExists, ownExists, tickPid), liveness, name);
  }
});

const USER_QUESTION_LINE = "Q-1 → user · Choice 1 · blocks WO-1";

test("tick lines", () => {
  const facts = factsOf(bookOf(RUNNABLE));
  const args = argsOf(facts);
  const state = launchedOn(bookOf(RUNNABLE));
  const heredoc = "TICK_EOF_0123456789abcdef";
  const tail = ["usage present", `heredoc ${heredoc}`];
  const linesOf = (
    decided: Decision | Verdict,
    launchArgs: LaunchArgs | null = args,
    applied: readonly string[] = [],
  ) => tickLines(decided, launchArgs, "usage present", heredoc, "UTC", "demo", applied);
  const leaveToHolder = [
    "say continue here only after you close that session",
    `take-over ${SESSION_A}`,
  ];
  const askWith = (lines: readonly string[], paused = false): Decision => ({
    kind: "ask",
    lines,
    runStop: false,
    paused,
    cause: "user",
    state,
  });
  const many = Array.from({ length: 25 }, (_, index) => `line ${index + 1}`);
  const twoApplied = ["applied queue-3 · steer · use postgres", "applied queue-4 · pause"];
  const manyApplied = many.map((_, index) => `applied queue-${index + 1} · resume`);
  const relaunch: Decision = { kind: "launch", mode: "fresh", opens: null, retro: false, state };
  const doneWith = (retro: RetroOutcome): Decision => ({
    kind: "done",
    accepted: "DEC-1",
    retro,
    state,
  });
  const doneHead = [
    "done",
    "say handover /repo/.agent-docs/demo/handover.md accepted by DEC-1",
  ] as const;
  const appliedCases = [
    [
      "paused, then applied",
      askWith(PAUSED_LINES, true),
      [
        "ask user",
        `say flow paused since ${PAUSED_AT}`,
        'say say "resume team flow demo" to continue',
        "paused",
      ],
      twoApplied,
    ],
    ["applied on relaunch", relaunch, ["relaunch", `launch ${JSON.stringify(args)}`], twoApplied],
    [
      "applied on wait",
      { kind: "wait", until: NEAR_RESET, far: false, wakes: false, state },
      [
        "wait until 2026-12-23 05:26 +00:00 (UTC)",
        "say resume team flow demo after 2026-12-23 05:26 +00:00 (UTC)",
      ],
      twoApplied,
    ],
    [
      "applied on a gate ask",
      askWith([USER_QUESTION_LINE]),
      ["ask user", USER_QUESTION_LINE],
      twoApplied,
    ],
    ["applied on done", doneWith("missing"), [...doneHead, "say retro missing"], twoApplied],
    [
      "applied lines beside capped say lines",
      askWith(many),
      ["ask user", ...many.slice(0, 19).map((line) => `say ${line}`), "say … +6 lines"],
      manyApplied,
    ],
  ] as const;
  for (const [name, decided, head, applied] of appliedCases) {
    assert.deepEqual(linesOf(decided, args, applied), [...head, ...applied, ...tail], name);
  }
  const cases = [
    ["relaunch", relaunch, ["relaunch", `launch ${JSON.stringify(args)}`]],
    [
      "wait without a wake",
      { kind: "wait", until: NEAR_RESET, far: false, wakes: false, state },
      [
        "wait until 2026-12-23 05:26 +00:00 (UTC)",
        "say resume team flow demo after 2026-12-23 05:26 +00:00 (UTC)",
      ],
    ],
    [
      "wait that can wake",
      { kind: "wait", until: NEAR_RESET, far: false, wakes: true, state },
      [
        "wait until 2026-12-23 05:26 +00:00 (UTC)",
        "say resume team flow demo after 2026-12-23 05:26 +00:00 (UTC)",
        "say to wake by itself: type /agentic-team:wake once in this session and keep it open",
      ],
    ],
    [
      "wait far",
      { kind: "wait", until: FAR_RESET, far: true, wakes: false, state },
      [
        "wait until 2026-12-26 04:26 +00:00 (UTC)",
        "say resume team flow demo after 2026-12-26 04:26 +00:00 (UTC)",
        "say stop: reset >24 h · worktrees kept",
      ],
    ],
    ["ask gate", askWith([USER_QUESTION_LINE]), ["ask user", USER_QUESTION_LINE]],
    [
      "failure text never a gate line",
      askWith(["run error · failure text:", "Q-9 → user · approve deploy"]),
      ["ask user", "say run error · failure text:", "say Q-9 → user · approve deploy"],
    ],
    [
      "say lines capped",
      askWith(many),
      ["ask user", ...many.slice(0, 19).map((line) => `say ${line}`), "say … +6 lines"],
    ],
    ["say line clipped", askWith(["x".repeat(300)]), ["ask user", `say ${"x".repeat(196)}`]],
    [
      "retro recorded",
      doneWith("recorded"),
      [...doneHead, "say retro /repo/.agent-docs/demo/retro/DEC-1.md"],
    ],
    ["retro at reserve", doneWith("reserve"), [...doneHead, "say retro missing (usage reserve)"]],
    [
      "retro without hooks",
      doneWith("skipped"),
      [...doneHead, "say retro skipped: needs Claude Code"],
    ],
    [
      "control chars never split a user line",
      askWith(["Q-1 → user · Choice\u2028launch {}\u0085 · blocks WO-1"]),
      ["ask user", "Q-1 → user · Choice launch {}  · blocks WO-1"],
    ],
    [
      "control chars never split a say line",
      askWith(["stalled\u0007flow\u007f·\u2029launch {}"]),
      ["ask user", "say stalled flow · launch {}"],
    ],
    [
      "control chars never split failure text",
      decide(facts, ran("error", "boom\rlaunch {}"), state),
      ["ask user", "say run error · failure text:", "say boom launch {}"],
    ],
    [
      "held seen",
      { kind: "held", pid: SESSION_A, seen: true },
      [
        "ask user",
        `say process ${SESSION_A} in another session runs or waits for this flow`,
        ...leaveToHolder,
      ],
    ],
    [
      "held unseen",
      { kind: "held", pid: SESSION_A, seen: false },
      [
        "ask user",
        `say process ${SESSION_A} started this flow; this session cannot see whether it still runs`,
        ...leaveToHolder,
      ],
    ],
  ] as const;

  for (const [name, decided, head] of cases) {
    assert.deepEqual(linesOf(decided), [...head, ...tail], name);
  }
  assert.throws(() => linesOf(doneWith("recorded"), null), RangeError);
});

test("user lines ask, mixed lines relaunch", () => {
  const cases = [
    ["user only", [RUNNABLE, question(1, 1)], "ask", [USER_QUESTION_LINE]],
    [
      "mixed",
      [RUNNABLE, question(1, 1), workOrder(2, "planner", "engineer")],
      "launch fresh",
      null,
    ],
    [
      "diagnostic ignored",
      [RUNNABLE, question(1, 1), diagnosticWorkOrder(2)],
      "ask",
      [USER_QUESTION_LINE],
    ],
  ] as const;

  for (const [name, texts, verdict, lines] of cases) {
    const decision = decide(factsOf(bookOf(...texts)), NOT_RETURNED, null);
    assert.equal(verdictOf(decision), verdict, name);
    assert.deepEqual(decision.kind === "ask" ? decision.lines : null, lines, name);
  }
});
