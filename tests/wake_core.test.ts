import assert from "node:assert/strict";
import { test } from "node:test";
import type { Marker } from "../skills/agentic-team-flow/scripts/tick_core.ts";
import type { UsageRecord, UsageWindow } from "../skills/agentic-team-flow/scripts/usage_core.ts";
import {
  type FlowMarker,
  type MarkerFailure,
  NOTHING_REMEMBERED,
  ownFlows,
  WAKE_POLL_MS,
  wakePoll,
} from "../skills/agentic-team-flow/scripts/wake_core.ts";

const SAIGON = "Asia/Saigon";
const RESET = Date.UTC(2026, 11, 23, 12, 42) / 1000;
const LAUNCHED = RESET - 3_600;
const WINDOW_SECONDS = 600;
const POLL_SECONDS = WAKE_POLL_MS / 1000;
const ROOT = "/work/checkout";
const OTHER_ROOT = "/work/clone";
const WAKE_S = "agentic-team wake: usage reset 19:42 +07:00 passed · resume team flow s";
const WAITING: Marker = { slug: "s", wakeAt: RESET, since: LAUNCHED, root: ROOT };
const RUNNING: Marker = { ...WAITING, wakeAt: null };

interface Sighting {
  readonly flows: readonly FlowMarker[];
  readonly usage?: UsageRecord | null;
  readonly failures?: readonly MarkerFailure[];
}

interface Printed {
  readonly secondsAfterReset: number;
  readonly line: string;
}

function flow(marker: Marker, flowDir = "s"): FlowMarker {
  return { marker, flowDir };
}

function usageOf(windows: {
  readonly fiveHour?: UsageWindow;
  readonly sevenDay?: UsageWindow;
}): UsageRecord {
  return {
    fiveHour: windows.fiveHour ?? null,
    sevenDay: windows.sevenDay ?? null,
    writtenAt: LAUNCHED,
  };
}

function printedOver(
  sightingAt: (nowSeconds: number) => Sighting,
  firstPoll: number = RESET - WINDOW_SECONDS,
): readonly Printed[] {
  const printed: Printed[] = [];
  let memory = NOTHING_REMEMBERED;
  for (let now = firstPoll; now <= RESET + WINDOW_SECONDS; now += POLL_SECONDS) {
    const poll = wakePoll(memory, {
      usage: null,
      failures: [],
      ...sightingAt(now),
      root: ROOT,
      nowSeconds: now,
      zone: SAIGON,
    });
    memory = poll.memory;
    printed.push(...poll.lines.map((line) => ({ secondsAfterReset: now - RESET, line })));
  }
  return printed;
}

test("one line per reset inside the window", () => {
  const rows: readonly { readonly firstPollAfterGrid: number; readonly printedAfter: number }[] = [
    { firstPollAfterGrid: 0, printedAfter: 120 },
    { firstPollAfterGrid: 59, printedAfter: 179 },
  ];
  for (const { firstPollAfterGrid, printedAfter } of rows) {
    assert.deepEqual(
      printedOver(() => ({ flows: [flow(WAITING)] }), RESET - WINDOW_SECONDS + firstPollAfterGrid),
      [{ secondsAfterReset: printedAfter, line: WAKE_S }],
    );
  }
});

test("no marker, no line", () => {
  const atReserve = usageOf({ fiveHour: { usedPercent: 90, resetsAt: RESET } });

  assert.deepEqual(
    printedOver(() => ({ flows: [], usage: atReserve })),
    [],
  );
});

test("reserve window seen before its reset wakes after it", () => {
  const rows: readonly { readonly usage: UsageRecord; readonly since: number }[] = [
    { usage: usageOf({ fiveHour: { usedPercent: 90, resetsAt: RESET } }), since: LAUNCHED },
    { usage: usageOf({ sevenDay: { usedPercent: 95, resetsAt: RESET } }), since: LAUNCHED },
    { usage: usageOf({ fiveHour: { usedPercent: 100, resetsAt: RESET } }), since: RESET },
  ];
  for (const { usage, since } of rows) {
    assert.deepEqual(
      printedOver((now) => ({
        flows: [flow({ ...RUNNING, since })],
        usage: now < RESET ? usage : null,
      })),
      [{ secondsAfterReset: 120, line: WAKE_S }],
    );
  }
});

test("window below reserve or before since is ignored", () => {
  const rows: readonly { readonly usage: UsageRecord; readonly since: number }[] = [
    { usage: usageOf({ fiveHour: { usedPercent: 89.9, resetsAt: RESET } }), since: LAUNCHED },
    { usage: usageOf({ sevenDay: { usedPercent: 94.9, resetsAt: RESET } }), since: LAUNCHED },
    { usage: usageOf({ sevenDay: { usedPercent: 95, resetsAt: RESET } }), since: RESET + 1 },
  ];
  for (const { usage, since } of rows) {
    assert.deepEqual(
      printedOver(() => ({ flows: [flow({ ...RUNNING, since })], usage })),
      [],
    );
  }
});

test("marker of another checkout is silent", () => {
  const cloned = flow({ ...WAITING, slug: "cloned", root: OTHER_ROOT }, "cloned");
  const own = flow(WAITING);

  assert.deepEqual(ownFlows([cloned, own], ROOT), [own]);
  assert.deepEqual(
    printedOver(() => ({ flows: [cloned] })),
    [],
  );
});

test("bad slug is silent", () => {
  assert.deepEqual(
    printedOver(() => ({ flows: [flow({ ...WAITING, slug: "A b" })] })),
    [],
  );
});

test("marker removed before due", () => {
  assert.deepEqual(
    printedOver((now) => ({ flows: now < RESET + POLL_SECONDS ? [flow(WAITING)] : [] })),
    [],
  );
});

test("machine asleep past the reset wakes at the next poll", () => {
  const asleepSeconds = 7_200;
  const atReserve = usageOf({ fiveHour: { usedPercent: 90, resetsAt: RESET } });
  const rows: readonly { readonly marker: Marker; readonly usage: UsageRecord | null }[] = [
    { marker: WAITING, usage: null },
    { marker: RUNNING, usage: atReserve },
  ];
  for (const { marker, usage } of rows) {
    const facts = { flows: [flow(marker)], failures: [], root: ROOT, zone: SAIGON };
    const beforeSleep = wakePoll(NOTHING_REMEMBERED, { ...facts, usage, nowSeconds: RESET - 60 });
    const afterSleep = wakePoll(beforeSleep.memory, {
      ...facts,
      usage: null,
      nowSeconds: RESET + asleepSeconds,
    });

    assert.deepEqual([beforeSleep.lines, afterSleep.lines], [[], [WAKE_S]]);
  }
});

test("same reset in two flow dirs prints once", () => {
  assert.deepEqual(
    printedOver(() => ({ flows: [flow(WAITING, "s"), flow(WAITING, "copy")] })),
    [{ secondsAfterReset: 120, line: WAKE_S }],
  );
});

test("reset time no calendar holds is silent", () => {
  assert.deepEqual(
    printedOver(() => ({ flows: [flow({ ...WAITING, wakeAt: -1e300 })] })),
    [],
  );
});

test("unreadable marker is reported once per dir and code", () => {
  const fifo: MarkerFailure = { dir: "a", code: "not-regular" };
  const denied: MarkerFailure = { dir: "a", code: "EACCES" };
  const failuresByPoll = [[fifo], [fifo], [fifo, denied], [denied]];

  const printed = printedOver(
    (now) => ({ flows: [], failures: failuresByPoll[(now - RESET) / POLL_SECONDS] ?? [] }),
    RESET,
  );

  assert.deepEqual(printed, [
    { secondsAfterReset: 0, line: "agentic-team wake: a marker unreadable (not-regular)" },
    { secondsAfterReset: 120, line: "agentic-team wake: a marker unreadable (EACCES)" },
  ]);
});
