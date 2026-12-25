import assert from "node:assert/strict";
import { test } from "node:test";
import {
  logAfter,
  parseRestarts,
  type RestartLog,
  type RestartRead,
  relaunchesByHand,
  renderRestarts,
  startedLog,
  type TickStep,
} from "../skills/agentic-team-flow/scripts/restart_core.ts";
import type { Verdict } from "../skills/agentic-team-flow/scripts/tick_core.ts";

const NOW = 1_798_000_000;
const ENTRIES = 10;
const APPROVED_AT = 4;
const RESTARTS_MAX_BYTES = 65_536;
const LAUNCH: Verdict = { kind: "launch", mode: "fresh", opens: null, retro: false };
const RETRO_LAUNCH: Verdict = { ...LAUNCH, retro: true };
const NEAR_WAIT: Verdict = { kind: "wait", until: NOW + 60, far: false, wakes: true };
const FAR_WAIT: Verdict = { kind: "wait", until: NOW + 200_000, far: true, wakes: false };
const PAUSED: Verdict = { kind: "ask", lines: [], runStop: false, paused: true, cause: "user" };

function asked(cause: "user" | "stall" | "failure", runStop = false): Verdict {
  return { kind: "ask", lines: ["why"], runStop, paused: false, cause };
}

function step(verdict: Verdict, facts: Partial<TickStep> = {}): TickStep {
  const answered = { priorPhase: "asked", returned: false, woken: false } as const;
  return { verdict, ...answered, entries: ENTRIES, at: NOW, ...facts };
}

function logOf(steps: readonly TickStep[]): RestartLog {
  return steps.reduce(logAfter, startedLog(1));
}

const AFTER_RUN = { priorPhase: "launched", returned: true } as const;

test("each cause counts once", () => {
  const rows: readonly (readonly [string, readonly TickStep[], readonly string[]])[] = [
    ["stall ask", [step(asked("stall"), AFTER_RUN), step(LAUNCH)], ["stall"]],
    ["run error ask", [step(asked("failure", true), AFTER_RUN), step(LAUNCH)], ["failure"]],
    ["failure ask", [step(asked("failure")), step(LAUNCH)], ["failure"]],
    [
      "clean far stop",
      [step(FAR_WAIT, AFTER_RUN), step(LAUNCH, { priorPhase: "stopped" })],
      ["stop"],
    ],
    ["passed wait without wake", [step(LAUNCH, { priorPhase: "waiting" })], ["wait"]],
    ["new session over a lost run", [step(LAUNCH, { priorPhase: "launched" })], ["lost-run"]],
    ["own relaunch", [step(LAUNCH, AFTER_RUN)], []],
    ["wake after a wait", [step(LAUNCH, { priorPhase: "waiting", woken: true })], []],
    ["wake over a lost run", [step(LAUNCH, { priorPhase: "launched", woken: true })], []],
    ["first launch", [step(LAUNCH, { priorPhase: null })], []],
    ["gate or question answer", [step(asked("user"), AFTER_RUN), step(LAUNCH)], []],
    ["pause, then resume", [step(PAUSED, AFTER_RUN), step(LAUNCH)], []],
    ["near wait", [step(NEAR_WAIT, AFTER_RUN), step(LAUNCH)], []],
    [
      "repeated ask before a launch",
      [step(asked("stall"), AFTER_RUN), step(asked("failure")), step(FAR_WAIT), step(LAUNCH)],
      ["stall"],
    ],
    [
      "stall, then gate, then launch",
      [step(asked("stall"), AFTER_RUN), step(asked("user")), step(LAUNCH)],
      ["stall"],
    ],
    [
      "far stop, then failure",
      [step(FAR_WAIT, AFTER_RUN), step(asked("failure")), step(LAUNCH)],
      ["stop"],
    ],
    [
      "two launches after one ask",
      [step(asked("stall"), AFTER_RUN), step(LAUNCH), step(LAUNCH, AFTER_RUN)],
      ["stall"],
    ],
    [
      "held and done",
      [
        step({ kind: "held", pid: 1, seen: true }, { priorPhase: "launched" }),
        step({ kind: "done", accepted: "DEC-1", retro: "recorded" }, AFTER_RUN),
      ],
      [],
    ],
    ["retro after a passed wait", [step(RETRO_LAUNCH, { priorPhase: "waiting" })], []],
    [
      "retro between an ask and its relaunch",
      [step(asked("failure")), step(RETRO_LAUNCH), step(LAUNCH)],
      ["failure"],
    ],
  ];

  for (const [name, steps, causes] of rows) {
    const log = logOf(steps);

    assert.deepEqual(
      [log.restarts, log.pending],
      [causes.map((cause) => ({ cause, at: NOW, entries: ENTRIES })), null],
      name,
    );
  }
  assert.equal(logOf([step(asked("stall"))]).pending, "stall");
});

test("only restarts after the design gate count", () => {
  const restart = (entries: number) => ({ cause: "stall", at: NOW, entries }) as const;
  const readOf = (firstEntry: number, ...entries: readonly number[]): RestartRead => ({
    kind: "read",
    log: { firstEntry, pending: null, restarts: entries.map(restart) },
  });
  const count = (value: number) => ({ kind: "count", value });
  const unknown = (reason: string) => ({ kind: "unknown", reason });
  const absent: RestartRead = { kind: "unreadable", reason: "no restart records" };
  const rows = [
    ["before approval", readOf(0, APPROVED_AT), APPROVED_AT, count(0)],
    ["first tick after approval", readOf(0, APPROVED_AT + 1), APPROVED_AT, count(1)],
    ["both sides", readOf(APPROVED_AT, 2, 5, 9), APPROVED_AT, count(2)],
    [
      "records start after the gate",
      readOf(APPROVED_AT + 1, 9),
      APPROVED_AT,
      unknown("restart records start after the design gate"),
    ],
    ["no approval", readOf(0, 9), null, unknown("no design gate approved yet")],
    ["unreadable", absent, APPROVED_AT, unknown("no restart records")],
  ] as const;

  for (const [name, read, approvedAt, metric] of rows) {
    assert.deepEqual(relaunchesByHand(read, approvedAt), metric, name);
  }
});

test("records round trip", () => {
  const started = '{"version":1,"firstEntry":3,"pending":null,"restarts":[]}\n';
  const restart = { cause: "lost-run", at: NOW, entries: 7 } as const;
  const kept: RestartLog = { firstEntry: 3, pending: "wait", restarts: [restart] };
  const fields = { version: 1, ...kept };

  assert.equal(renderRestarts(startedLog(3)), started);
  assert.deepEqual(parseRestarts(renderRestarts(kept)), kept);
  assert.deepEqual(parseRestarts(started.padEnd(RESTARTS_MAX_BYTES)), startedLog(3));

  const refused = [
    ["not json", "{"],
    ["version 2", { ...fields, version: 2 }],
    ["extra key", { ...fields, slug: "x" }],
    ["extra restart key", { ...fields, restarts: [{ ...restart, note: "x" }] }],
    ["negative first entry", { ...fields, firstEntry: -1 }],
    ["negative restart time", { ...fields, restarts: [{ ...restart, at: -1 }] }],
    ["negative restart entries", { ...fields, restarts: [{ ...restart, entries: -1 }] }],
    ["unknown pending cause", { ...fields, pending: "crash" }],
    ["unknown restart cause", { ...fields, restarts: [{ ...restart, cause: "crash" }] }],
    ["restarts not a list", { ...fields, restarts: {} }],
    ["over the size cap", started.padEnd(RESTARTS_MAX_BYTES + 1)],
  ] as const;
  for (const [name, value] of refused) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    assert.equal(parseRestarts(text), null, name);
  }
});
