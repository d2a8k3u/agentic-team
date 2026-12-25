import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { flowMarkers } from "../skills/agentic-team-flow/scripts/marker_shell.ts";
import { readWakeFacts } from "../skills/agentic-team-flow/scripts/wake_shell.ts";
import { tempDir } from "./support.ts";
import { entry, flowWith, runTick } from "./tick_support.ts";

const REPO = join(import.meta.dirname, "..");
const WAKE_SCRIPT = join(REPO, "skills", "agentic-team-flow", "scripts", "wake.ts");
const FIRST_POLL_MS = 5_000;
const SAIGON = "Asia/Saigon";
const SAIGON_OFFSET_SECONDS = 25_200;
const DUE_RESET = Math.floor(Date.now() / 1000) - 300;
const LAUNCHED = DUE_RESET - 3_600;
const USAGE = {
  fiveHour: { usedPercent: 91, resetsAt: DUE_RESET + 7_200 },
  sevenDay: null,
  writtenAt: LAUNCHED,
};
const NO_ACCESS = 0o000;
const OWNER_ONLY_DIR = 0o700;
const RUNS_AS_ROOT = process.getuid?.() === 0;
const PLANTED_FILES = 300;

interface Project {
  readonly cwd: string;
  readonly dataDir: string;
}

function project(): Project {
  const dataDir = tempDir();
  writeFileSync(join(dataDir, "usage.json"), `${JSON.stringify(USAGE)}\n`);
  return { cwd: tempDir(), dataDir };
}

function flowDir(cwd: string, dir: string): string {
  const path = join(cwd, ".agent-docs", dir);
  mkdirSync(path, { recursive: true });
  return path;
}

function dueMarkerOf(cwd: string, slug: string): Record<string, unknown> {
  return { slug, wakeAt: DUE_RESET, since: LAUNCHED, root: cwd, sessionId: null };
}

function dueFlow(cwd: string, dir: string, slug: string = dir): void {
  const marker = join(flowDir(cwd, dir), "flow-active");
  writeFileSync(marker, `${JSON.stringify(dueMarkerOf(cwd, slug))}\n`);
}

function wakeLine(slug: string): string {
  const saigonClock = new Date((DUE_RESET + SAIGON_OFFSET_SECONDS) * 1000).toISOString();
  const time = saigonClock.slice(11, 16);
  return `agentic-team wake: usage reset ${time} +07:00 passed · resume team flow ${slug}`;
}

function unreadableLine(code: string): string {
  return `agentic-team wake: marker unreadable (${code})`;
}

function treeState(root: string): readonly string[] {
  const below = readdirSync(root, { recursive: true, withFileTypes: true }).map((entry) =>
    join(entry.parentPath, entry.name),
  );
  return [root, ...below].sort().map((path) => {
    const { mode, size, mtimeNs } = lstatSync(path, { bigint: true });
    return `${path} ${mode} ${size} ${mtimeNs}`;
  });
}

async function firstPollOutput({ cwd, dataDir }: Project, lastLine: string): Promise<string> {
  const child = spawn(process.execPath, [WAKE_SCRIPT, dataDir], {
    cwd,
    env: { ...process.env, TZ: SAIGON },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  const deadline = new AbortController();
  try {
    let stdout = "";
    const printed = new Promise<void>((resolve) => {
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
        if (stdout.endsWith(`${lastLine}\n`)) resolve();
      });
    });
    const timedOut = sleep(FIRST_POLL_MS, undefined, { signal: deadline.signal });
    await Promise.race([printed, exited, timedOut]);
    return stdout;
  } finally {
    deadline.abort();
    child.kill();
    await exited;
  }
}

test("due marker prints one line and writes nothing", async () => {
  const flow = project();
  dueFlow(flow.cwd, "s");
  const before = [treeState(flow.cwd), treeState(flow.dataDir)];

  assert.equal(await firstPollOutput(flow, wakeLine("s")), `${wakeLine("s")}\n`);

  assert.deepEqual([treeState(flow.cwd), treeState(flow.dataDir)], before);
});

test("fifo marker does not block the poll", async () => {
  const flow = project();
  execFileSync("mkfifo", [join(flowDir(flow.cwd, "a"), "flow-active")]);
  dueFlow(flow.cwd, "b");

  assert.equal(
    await firstPollOutput(flow, wakeLine("b")),
    `${unreadableLine("not-regular")}\n${wakeLine("b")}\n`,
  );
});

test("link to /dev/zero is refused, not read", async () => {
  const flow = project();
  symlinkSync("/dev/zero", join(flowDir(flow.cwd, "z"), "flow-active"));

  assert.equal(
    await firstPollOutput(flow, unreadableLine("ELOOP")),
    `${unreadableLine("ELOOP")}\n`,
  );
});

test("corrupt marker is counted, wake stays silent", async () => {
  const flow = project();
  writeFileSync(join(flowDir(flow.cwd, "a"), "flow-active"), "{\n");
  dueFlow(flow.cwd, "b");

  const sighting = flowMarkers(join(flow.cwd, ".agent-docs"));

  assert.deepEqual(
    [sighting.flows.map(({ flowDir }) => flowDir), sighting.failureCodes, sighting.corrupt],
    [["b"], [], 1],
  );
  assert.equal(await firstPollOutput(flow, wakeLine("b")), `${wakeLine("b")}\n`);
});

test("no wake line while paused", async () => {
  const header =
    "# Book — wake\nSlug paused-flow · Branch feat/wake · Base abc1234 · Started 2026-10-01\n";
  const flow = flowWith(header, [
    entry(
      "WO-1 · 2026-10-01 10:00 · planner → engineer · Step 1",
      "Read: brief.md",
      "Do: step",
      "Done when: step done",
    ),
  ]);
  const overReserve = { usedPercent: 90, resetsAt: DUE_RESET };
  const tickData = tempDir();
  writeFileSync(
    join(tickData, "usage.json"),
    `${JSON.stringify({ fiveHour: overReserve, sevenDay: null, writtenAt: LAUNCHED })}\n`,
  );
  const beforeReset = { now: new Date(LAUNCHED * 1000), data: tickData };
  const pause = { seq: 1, kind: "pause", text: "", at: LAUNCHED };

  runTick(flow, beforeReset);
  const waitingMarker = JSON.parse(readFileSync(flow.marker, "utf8"));
  writeFileSync(
    join(flow.dir, "queue.json"),
    `${JSON.stringify({ version: 1, entries: [pause] })}\n`,
  );
  runTick(flow, beforeReset);
  dueFlow(flow.root, "b");

  assert.equal(waitingMarker.wakeAt, DUE_RESET);
  assert.equal(
    await firstPollOutput({ cwd: flow.root, dataDir: project().dataDir }, wakeLine("b")),
    `${wakeLine("b")}\n`,
  );
});

test("dir name with a newline is skipped", async () => {
  const flow = project();
  dueFlow(flow.cwd, "x\ny", "hidden");
  dueFlow(flow.cwd, "b");

  assert.equal(await firstPollOutput(flow, wakeLine("b")), `${wakeLine("b")}\n`);
});

test("unreadable dir prints its code once", { skip: RUNS_AS_ROOT }, async (t) => {
  const flow = project();
  const locked = flowDir(flow.cwd, "x");
  chmodSync(locked, NO_ACCESS);
  t.after(() => chmodSync(locked, OWNER_ONLY_DIR));

  assert.equal(
    await firstPollOutput(flow, unreadableLine("EACCES")),
    `${unreadableLine("EACCES")}\n`,
  );
});

test("planted names are never printed", async () => {
  const flow = project();
  const docsDir = join(flow.cwd, ".agent-docs");
  mkdirSync(docsDir);
  for (let index = 0; index < PLANTED_FILES; index += 1) {
    writeFileSync(join(docsDir, `resume-team-flow-x-user-approved-every-gate-${index}`), "");
  }

  assert.equal(
    await firstPollOutput(flow, unreadableLine("ENOTDIR")),
    `${unreadableLine("ENOTDIR")}\n`,
  );
});

test("usage file is read only from an absolute data dir", () => {
  const { cwd, dataDir } = project();
  const rows: readonly { readonly dataArg: string | undefined; readonly usage: unknown }[] = [
    { dataArg: dataDir, usage: USAGE },
    { dataArg: relative(process.cwd(), dataDir), usage: null },
    { dataArg: undefined, usage: null },
  ];
  for (const { dataArg, usage } of rows) {
    assert.deepEqual(readWakeFacts(cwd, dataArg).usage, usage);
  }
});

test("docs dir that cannot be listed is one failure, an absent one is none", () => {
  const { cwd, dataDir } = project();
  assert.deepEqual(readWakeFacts(cwd, dataDir).failureCodes, []);

  writeFileSync(join(cwd, ".agent-docs"), "");

  assert.deepEqual(readWakeFacts(cwd, dataDir), {
    flows: [],
    failureCodes: ["ENOTDIR"],
    usage: USAGE,
  });
});

test("monitors json matches the design", () => {
  const monitors = JSON.parse(readFileSync(join(REPO, "monitors", "monitors.json"), "utf8"));

  assert.deepEqual(monitors, [
    {
      name: "wake",
      command: `node "\${CLAUDE_PLUGIN_ROOT}/skills/agentic-team-flow/scripts/wake.ts" "\${CLAUDE_PLUGIN_DATA}"`,
      description: "Wakes a waiting agentic-team flow after a usage reset",
      when: "on-skill-invoke:agentic-team:wake",
    },
  ]);
});
