import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { killGroup, runTestCommands } from "../skills/agentic-team-flow/scripts/test_runner.ts";
import { tempDir } from "./support.ts";

const AMPLE_LIMIT_MS = 20_000;
const SHORT_LIMIT_MS = 500;
const TOTAL_LIMIT_MS = 1_000;
const TIMEOUT_RETURN_BUDGET_MS = 3_000;
const GROUP_GONE_WAIT_MS = 1_000;
const GROUP_POLL_MS = 10;
const GROUP_GONE_CODES: ReadonlySet<string> = new Set(["ESRCH", "EPERM"]);
const LEADER_PID_FILE = "leader.pid";
const RECORD_LEADER_PID = `echo $$ > ${LEADER_PID_FILE}`;
const MARKER_FILE = "marker";
const PRIVATE_MODE = 0o600;
const PERMISSION_BITS = 0o777;

interface Trial {
  readonly cwd: string;
  readonly logPath: string;
  readonly markerPath: string;
}

function trial(): Trial {
  const cwd = tempDir();
  return { cwd, logPath: join(cwd, "trial.log"), markerPath: join(cwd, MARKER_FILE) };
}

function leaderPid(cwd: string): number {
  const pid = Number.parseInt(readFileSync(join(cwd, LEADER_PID_FILE), "utf8"), 10);
  assert.ok(Number.isSafeInteger(pid) && pid > 1, `leader pid ${pid}`);
  return pid;
}

function groupState(pid: number): string {
  try {
    process.kill(-pid, 0);
    return "alive";
  } catch (error) {
    return error instanceof Error && "code" in error ? String(error.code) : "unknown";
  }
}

async function assertGroupGone(pid: number): Promise<void> {
  const deadline = performance.now() + GROUP_GONE_WAIT_MS;
  let state = groupState(pid);
  while (!GROUP_GONE_CODES.has(state) && performance.now() < deadline) {
    await sleep(GROUP_POLL_MS);
    state = groupState(pid);
  }
  assert.ok(GROUP_GONE_CODES.has(state), `group ${pid} state ${state}`);
}

function errnoError(code: string): Error {
  return Object.assign(new Error(`kill ${code}`), { code });
}

describe("runTestCommands", () => {
  test("green when every cmd exits 0", async () => {
    const { cwd, logPath } = trial();

    const run = await runTestCommands(cwd, ["true", "echo ok"], AMPLE_LIMIT_MS, logPath);

    assert.equal(run.result, "green");
    assert.equal(run.reason, "");
    assert.ok(run.elapsedMs >= 0, `elapsedMs ${run.elapsedMs}`);
    assert.equal(readFileSync(logPath, "utf8"), "ok\n");
  });

  test("first red stops the run", async () => {
    const { cwd, logPath, markerPath } = trial();

    const run = await runTestCommands(
      cwd,
      ["exit 3", `touch ${MARKER_FILE}`],
      AMPLE_LIMIT_MS,
      logPath,
    );

    assert.equal(run.result, "red");
    assert.equal(run.reason, "`exit 3` exit 3");
    assert.equal(existsSync(markerPath), false);
  });

  test("red reason cuts the cmd at 80 chars", async () => {
    const { cwd, logPath } = trial();
    const command = `exit 1 # ${"x".repeat(111)}`;

    const run = await runTestCommands(cwd, [command], AMPLE_LIMIT_MS, logPath);

    assert.equal(command.length, 120);
    assert.equal(run.reason, `\`exit 1 # ${"x".repeat(71)}\` exit 1`);
  });

  test("timeout kills the grandchild", async () => {
    const { cwd, logPath } = trial();

    const run = await runTestCommands(
      cwd,
      [`${RECORD_LEADER_PID}; sh -c 'sleep 30 & wait'`],
      SHORT_LIMIT_MS,
      logPath,
    );

    assert.equal(run.result, "red");
    assert.equal(run.reason, "timed out after 0.5 s");
    assert.ok(run.elapsedMs < TIMEOUT_RETURN_BUDGET_MS, `elapsedMs ${run.elapsedMs}`);
    await assertGroupGone(leaderPid(cwd));
  });

  test("limit spans the whole run, not each cmd", async () => {
    const { cwd, logPath } = trial();

    const run = await runTestCommands(cwd, ["sleep 0.6", "sleep 0.6"], TOTAL_LIMIT_MS, logPath);

    assert.equal(run.result, "red");
    assert.equal(run.reason, "timed out after 1 s");
  });

  test("background child dies with its cmd", async () => {
    const { cwd, logPath } = trial();

    const run = await runTestCommands(
      cwd,
      [`${RECORD_LEADER_PID}; sleep 30 & exit 0`],
      AMPLE_LIMIT_MS,
      logPath,
    );

    assert.equal(run.result, "green");
    await assertGroupGone(leaderPid(cwd));
  });

  for (const limitMs of [0, -1]) {
    test(`spent limit ${limitMs} runs nothing`, async () => {
      const { cwd, logPath, markerPath } = trial();

      const run = await runTestCommands(cwd, [`touch ${MARKER_FILE}`], limitMs, logPath);

      assert.deepEqual(run, { result: "red", reason: "not run: append deadline", elapsedMs: 0 });
      assert.equal(existsSync(markerPath), false);
    });
  }

  test("existing log path is red", async () => {
    const { cwd, logPath, markerPath } = trial();
    writeFileSync(logPath, "earlier run");

    const run = await runTestCommands(cwd, [`touch ${MARKER_FILE}`], AMPLE_LIMIT_MS, logPath);

    assert.equal(run.result, "red");
    assert.match(run.reason, /^not run: .*EEXIST/);
    assert.equal(readFileSync(logPath, "utf8"), "earlier run");
    assert.equal(existsSync(markerPath), false);
  });

  test("log is private", async () => {
    const { cwd, logPath } = trial();

    await runTestCommands(cwd, ["true"], AMPLE_LIMIT_MS, logPath);

    assert.equal(statSync(logPath).mode & PERMISSION_BITS, PRIVATE_MODE);
  });

  test("spawn error is red, never a throw", async () => {
    const { cwd, logPath } = trial();
    const plainFile = join(cwd, "plain-file");
    writeFileSync(plainFile, "");

    const missingCwd = await runTestCommands(
      join(cwd, "absent"),
      ["true"],
      AMPLE_LIMIT_MS,
      logPath,
    );
    const fileAsCwd = await runTestCommands(
      plainFile,
      ["true"],
      AMPLE_LIMIT_MS,
      join(cwd, "second.log"),
    );

    assert.equal(missingCwd.result, "red");
    assert.match(missingCwd.reason, /^not run: .*ENOENT/);
    assert.equal(fileAsCwd.result, "red");
    assert.match(fileAsCwd.reason, /^not run: .*ENOTDIR/);
  });
});

describe("killGroup", () => {
  type KillCall = [pid: number, signal: string | number | undefined];

  function recorder(): { calls: KillCall[]; kill: typeof process.kill } {
    const calls: KillCall[] = [];
    return {
      calls,
      kill: (pid, signal) => {
        calls.push([pid, signal]);
        return true;
      },
    };
  }

  for (const pid of [undefined, 0, -1, 1.5, Number.NaN, 2 ** 53]) {
    test(`killGroup guards the pid ${pid}`, () => {
      const { calls, kill } = recorder();

      killGroup(pid, kill);

      assert.deepEqual(calls, []);
    });
  }

  test("killGroup signals the whole group of a real pid", () => {
    const { calls, kill } = recorder();

    killGroup(4242, kill);

    assert.deepEqual(calls, [[-4242, "SIGKILL"]]);
  });

  test("killGroup ignores a gone group only", () => {
    const failingWith = (code: string): typeof process.kill => {
      return () => {
        throw errnoError(code);
      };
    };

    killGroup(4242, failingWith("ESRCH"));
    killGroup(4242, failingWith("EPERM"));

    assert.throws(() => killGroup(4242, failingWith("EINVAL")), { code: "EINVAL" });
  });
});
