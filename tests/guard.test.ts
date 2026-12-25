import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { promisify } from "node:util";
import { failureReply } from "../skills/agentic-team-flow/scripts/guard_shell.ts";
import {
  agentCall,
  type Fields,
  flowDirIn,
  GUARD_SCRIPT,
  type GuardRun,
  guard,
  LAUNCHED_SECONDS,
  launchedMarker,
  PROJECT_DIR_ENV,
  placeMarker,
  SESSION_ID,
} from "./guard_support.ts";
import { runNode, tempDir } from "./support.ts";

const execFileAsync = promisify(execFile);

const OTHER_SESSION_ID = "9f8e7d6c-5b4a-4321-8fed-cba987654321";
const MS_PER_SECOND = 1_000;
const RECORD_NAME = /^[0-9a-f]{32}\.json$/u;
const RECORD_CAP = 100;
const COMMAND_MAX_BYTES = 4_096;
const READ_ONLY_DIR = 0o500;
const OWNER_ONLY_DIR = 0o700;
const NO_ACCESS = 0o000;
const ANSWER_BUDGET_MS = 5_000;
const PARALLEL_HOOKS = 20;
const CHILD_TIMEOUT_MS = 60_000;
const HOOK_INPUT_MAX_BYTES = 1_048_576;
const FAR_OVER_THE_CAP_BYTES = 8 * HOOK_INPUT_MAX_BYTES;
const FAILING_DRAIN_FIXTURE = new URL("fixtures/fail_drain.ts", import.meta.url).href;
const MALFORMED_INPUT_LINE = "agentic-team guard: malformed-input\n";
const RUNS_AS_ROOT = process.getuid?.() === 0;
const NOTHING_RAN = "agentic-team: nothing in this call ran. ";
const DEFERRED_REASON = `${NOTHING_RAN}Deferred to the handover gate. Continue. Do not reach the same result another way. Task impossible without it → Q to user`;
const UNRECORDED_REASON = `${NOTHING_RAN}Not recorded: raise Q to user`;
const PUSH_REASON = `${NOTHING_RAN}git push is never deferred: raise Q to user`;
const SPLIT_PUSH_REASON = `${NOTHING_RAN}Not recorded: call holds git push and a deferred command, split it`;
const SPLIT_OTHER_REASON = `${NOTHING_RAN}Not recorded: run the other commands without the delete; send the delete alone, with literal paths, to defer it`;
const RETRO_REASON =
  "agentic-team: nothing in this call ran: retro runs only book.ts check|next|show|status|ids|metrics and retro.ts record";
const OVERSIZED_REASON =
  "agentic-team: nothing in this call ran: the call is over 1 MiB. Write the data to a file first, then run a short command";
const OVERSIZED_DENIAL_LINE = `${JSON.stringify(denial(OVERSIZED_REASON))}\n`;

interface Project {
  readonly root: string;
  readonly flowDir: string;
  readonly target: string;
}

function project(): Project {
  const root = tempDir();
  const target = join(root, ".agent-docs", "worktrees", "cm-flow-s-WO-7-wt", "build");
  mkdirSync(target, { recursive: true });
  return { root, flowDir: flowDirIn(root, "s"), target };
}

function withoutProjectDir(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => name !== PROJECT_DIR_ENV));
}

function guardCall(site: Project, call: Fields): GuardRun {
  const run = guard(site.root, JSON.stringify(call));
  assert.equal(existsSync(site.target), true, "the target directory is still there");
  return run;
}

function denial(reason: string): Fields {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  };
}

function shownDenial(run: GuardRun): unknown {
  assert.deepEqual([run.status, run.stderr], [0, ""]);
  return JSON.parse(run.stdout);
}

function storeNames(flowDir: string): readonly string[] {
  const store = join(flowDir, "deferred");
  if (!existsSync(store)) return [];
  return readdirSync(store)
    .filter((name) => RECORD_NAME.test(name))
    .sort();
}

function records(flowDir: string): readonly Fields[] {
  return storeNames(flowDir).map((name) =>
    JSON.parse(readFileSync(join(flowDir, "deferred", name), "utf8")),
  );
}

function secondsNow(): number {
  return Math.floor(Date.now() / MS_PER_SECOND);
}

test("flow agent delete is denied and recorded", () => {
  const earlierBuildMarker = { slug: "s", wakeAt: null, since: LAUNCHED_SECONDS };
  const rows = [
    { name: "marker of this session", marker: (root: string) => launchedMarker(root) },
    {
      name: "marker written before session ids",
      marker: (root: string) => ({ ...earlierBuildMarker, root }),
    },
  ];
  for (const { name, marker } of rows) {
    const site = project();
    placeMarker(site.flowDir, marker(site.root));
    const command = `rm -rf ${site.target}`;
    const before = secondsNow();

    const run = guardCall(site, agentCall(site.root, command));

    assert.deepEqual(shownDenial(run), denial(DEFERRED_REASON), name);
    const [record, ...others] = records(site.flowDir);
    assert.deepEqual(
      [others, { ...record, at: null }],
      [[], { command, cwd: site.root, role: "engineer", workOrder: "WO-7", at: null }],
      name,
    );
    const recordedAt = Number(record?.at);
    assert.equal(before <= recordedAt && recordedAt <= secondsNow(), true, name);
  }
});

test("split and push record nothing", () => {
  const site = project();
  placeMarker(site.flowDir, launchedMarker(site.root));
  const rows = [
    { command: `rm -rf ${site.target} && git push`, reason: SPLIT_PUSH_REASON },
    { command: "git push", reason: PUSH_REASON },
    { command: `npm test && rm -rf ${site.target}`, reason: SPLIT_OTHER_REASON },
  ];
  for (const { command, reason } of rows) {
    const run = guardCall(site, agentCall(site.root, command));

    assert.deepEqual(shownDenial(run), denial(reason), command);
  }
  assert.deepEqual(records(site.flowDir), []);
});

test("nobody else is touched", () => {
  const waitingSeconds = LAUNCHED_SECONDS + 3_600;
  const rows: readonly {
    readonly name: string;
    readonly marker?: Fields | null;
    readonly call?: Fields;
    readonly command?: string;
    readonly withoutDocs?: boolean;
  }[] = [
    { name: "main session", call: { agent_id: undefined, agent_type: undefined } },
    { name: "agent of another plugin", call: { agent_type: "other:engineer" } },
    { name: "support agent outside the roster", call: { agent_type: "agentic-team:flow-reader" } },
    { name: "project without flow docs", withoutDocs: true },
    { name: "flow without a marker", marker: null },
    { name: "waiting flow", marker: { wakeAt: waitingSeconds } },
    { name: "flow of another session", marker: { sessionId: OTHER_SESSION_ID } },
    { name: "marker of another checkout", marker: { root: tempDir() } },
    { name: "unlisted command", command: "git reset --hard" },
  ];
  for (const { name, marker = {}, call = {}, command, withoutDocs = false } of rows) {
    const site = project();
    if (marker !== null) placeMarker(site.flowDir, launchedMarker(site.root, marker));
    const projectDir = withoutDocs ? tempDir() : site.root;
    const stdin = JSON.stringify(agentCall(projectDir, command ?? `rm -rf ${site.target}`, call));

    const run = guard(projectDir, stdin);

    assert.deepEqual([run.status, run.stdout, run.stderr], [0, "", ""], name);
    assert.deepEqual([records(site.flowDir), existsSync(site.target)], [[], true], name);
  }
});

test("retro is refused without a marker", () => {
  const retro = { agent_type: "agentic-team:retro" };
  const bookScript = join(dirname(GUARD_SCRIPT), "book.ts");
  const rows: readonly {
    readonly name: string;
    readonly marker?: Fields | string | null;
    readonly call?: Fields;
    readonly withoutDocs?: boolean;
  }[] = [
    { name: "project without flow docs", withoutDocs: true },
    { name: "flow without a marker", marker: null },
    { name: "flow of another session", marker: { sessionId: OTHER_SESSION_ID } },
    { name: "corrupt marker", marker: "{" },
    { name: "running flow" },
    { name: "call without an agent id", call: { agent_id: undefined } },
  ];
  for (const { name, marker = {}, call = {}, withoutDocs = false } of rows) {
    const site = project();
    if (typeof marker === "string") writeFileSync(join(site.flowDir, "flow-active"), marker);
    else if (marker !== null) placeMarker(site.flowDir, launchedMarker(site.root, marker));
    const projectDir = withoutDocs ? tempDir() : site.root;
    const book = join(site.flowDir, "book.md");
    const refused = [
      `rm -rf ${site.target}`,
      "git status",
      `node "${bookScript}" check "${book}" --since 1:0123456789abcdef --stop`,
      `node "${bookScript}" ids "${book}"; rm -rf ${site.target}`,
    ];

    for (const command of refused) {
      const run = guard(
        projectDir,
        JSON.stringify(agentCall(projectDir, command, { ...retro, ...call })),
      );

      assert.deepEqual(shownDenial(run), denial(RETRO_REASON), `${name}: ${command}`);
    }
    const allowed = JSON.stringify(
      agentCall(projectDir, `node "${bookScript}" ids "${book}"`, { ...retro, ...call }),
    );
    const sameFromEngineer = JSON.stringify(agentCall(projectDir, "git status", call));

    for (const stdin of [allowed, sameFromEngineer]) {
      const run = guard(projectDir, stdin);

      assert.deepEqual([run.status, run.stdout, run.stderr], [0, "", ""], `${name}: ${stdin}`);
    }
    assert.deepEqual(
      [existsSync(join(site.flowDir, "deferred")), existsSync(site.target)],
      [false, true],
      name,
    );
  }
});

test("flow is found from a subdirectory", () => {
  const site = project();
  placeMarker(site.flowDir, launchedMarker(site.root));
  const nested = join(site.root, "packages", "app");
  mkdirSync(nested, { recursive: true });
  const linkedNested = join(tempDir(), "app-link");
  symlinkSync(nested, linkedNested);
  const rows = [
    {
      name: "project dir variable",
      command: "rm -rf dist",
      env: { [PROJECT_DIR_ENV]: linkedNested },
    },
    { name: "working directory", command: "rm -rf coverage", env: {} },
  ];

  for (const { name, command, env } of rows) {
    const run = runNode(GUARD_SCRIPT, [], {
      cwd: linkedNested,
      env: { ...withoutProjectDir(process.env), ...env },
      input: JSON.stringify(agentCall(linkedNested, command)),
    });

    assert.deepEqual(shownDenial(run), denial(DEFERRED_REASON), name);
  }

  assert.deepEqual(
    records(site.flowDir)
      .map(({ command, cwd }) => [command, cwd])
      .sort(),
    [
      ["rm -rf coverage", nested],
      ["rm -rf dist", nested],
    ],
  );
});

test("store failure still denies", async (t) => {
  const rows: readonly {
    readonly name: string;
    readonly needsPermissions?: boolean;
    readonly command?: string;
    readonly call?: Fields;
    readonly broken: (store: string) => void;
  }[] = [
    { name: "store is a link", broken: (store) => symlinkSync(tempDir(), store) },
    {
      name: "store is read-only",
      needsPermissions: true,
      broken: (store) => {
        mkdirSync(store);
        chmodSync(store, READ_ONLY_DIR);
        t.after(() => chmodSync(store, OWNER_ONLY_DIR));
      },
    },
    {
      name: "command one byte over the cap",
      command: `rm -rf ${"x".repeat(COMMAND_MAX_BYTES + 1 - "rm -rf ".length)}`,
      broken: () => {},
    },
    {
      name: "store already holds the cap",
      broken: (store) => {
        mkdirSync(store);
        for (let index = 0; index < RECORD_CAP; index += 1) {
          writeFileSync(join(store, `${index.toString(16).padStart(32, "0")}.json`), "{}\n");
        }
      },
    },
    { name: "call without a working directory", call: { cwd: undefined }, broken: () => {} },
    {
      name: "working directory already removed",
      call: { cwd: "/removed/by/now" },
      broken: () => {},
    },
  ];
  for (const { name, needsPermissions = false, command, call = {}, broken } of rows) {
    await t.test(name, { skip: needsPermissions && RUNS_AS_ROOT }, () => {
      const site = project();
      placeMarker(site.flowDir, launchedMarker(site.root));
      broken(join(site.flowDir, "deferred"));
      const namesBefore = storeNames(site.flowDir);

      const run = guardCall(site, agentCall(site.root, command ?? `rm -rf ${site.target}`, call));

      assert.deepEqual(shownDenial(run), denial(UNRECORDED_REASON));
      assert.deepEqual(storeNames(site.flowDir), namesBefore);
    });
  }
});

test("unreadable marker still denies", async (t) => {
  const rows: readonly {
    readonly name: string;
    readonly needsPermissions?: boolean;
    readonly unreadable: (marker: string, root: string) => void;
  }[] = [
    {
      name: "marker without read permission",
      needsPermissions: true,
      unreadable: (marker, root) => {
        writeFileSync(marker, `${JSON.stringify(launchedMarker(root))}\n`, { mode: NO_ACCESS });
      },
    },
    {
      name: "marker is a link to a launched marker",
      unreadable: (marker, root) => {
        const elsewhere = join(tempDir(), "flow-active");
        writeFileSync(elsewhere, `${JSON.stringify(launchedMarker(root))}\n`);
        symlinkSync(elsewhere, marker);
      },
    },
    { name: "marker is a fifo", unreadable: (marker) => void execFileSync("mkfifo", [marker]) },
    { name: "marker is cut off", unreadable: (marker) => writeFileSync(marker, "{") },
  ];
  for (const { name, needsPermissions = false, unreadable } of rows) {
    await t.test(name, { skip: needsPermissions && RUNS_AS_ROOT }, () => {
      const site = project();
      unreadable(join(site.flowDir, "flow-active"), site.root);
      const startedAt = performance.now();

      const listed = guardCall(site, agentCall(site.root, `rm -rf ${site.target}`));
      const pushed = guardCall(site, agentCall(site.root, "git push"));
      const unlisted = guardCall(site, agentCall(site.root, "git reset --hard"));

      assert.equal(performance.now() - startedAt < ANSWER_BUDGET_MS, true);
      assert.deepEqual(shownDenial(listed), denial(UNRECORDED_REASON));
      assert.deepEqual(shownDenial(pushed), denial(PUSH_REASON));
      assert.deepEqual([unlisted.status, unlisted.stdout, unlisted.stderr], [0, "", ""]);
      assert.deepEqual(storeNames(site.flowDir), []);
    });
  }
});

function paddedTo(bytes: number, call: Fields): string {
  const unpadded = Buffer.byteLength(JSON.stringify({ ...call, padding: "" }), "utf8");
  return JSON.stringify({ ...call, padding: "x".repeat(bytes - unpadded) });
}

test("bad input lets the call through", () => {
  const site = project();
  placeMarker(site.flowDir, launchedMarker(site.root));
  const listed = agentCall(site.root, `rm -rf ${site.target}`);
  const rows = [
    { name: "not json", stdin: `rm -rf ${site.target} {` },
    { name: "no command", stdin: JSON.stringify({ ...listed, tool_input: {} }) },
    { name: "number", stdin: "5" },
  ];
  for (const { name, stdin } of rows) {
    const run = guard(site.root, stdin);

    assert.deepEqual([run.status, run.stdout, run.stderr], [0, "", MALFORMED_INPUT_LINE], name);
  }
  assert.deepEqual([records(site.flowDir), existsSync(site.target)], [[], true]);

  const atTheCap = guard(site.root, paddedTo(HOOK_INPUT_MAX_BYTES, listed));

  assert.deepEqual(shownDenial(atTheCap), denial(DEFERRED_REASON));
});

test("call one byte over the cap is denied for every caller", () => {
  const site = project();
  placeMarker(site.flowDir, launchedMarker(site.root));
  const callers: readonly (readonly [name: string, fields: Fields])[] = [
    ["flow agent", {}],
    ["retro", { agent_type: "agentic-team:retro" }],
    ["main session", { agent_id: undefined, agent_type: undefined }],
  ];

  const answers = callers.map(([name, fields]) => {
    const call = agentCall(site.root, `rm -rf ${site.target}`, fields);
    return [name, guard(site.root, paddedTo(HOOK_INPUT_MAX_BYTES + 1, call))];
  });

  const refusal = { status: 0, stdout: OVERSIZED_DENIAL_LINE, stderr: "" };
  assert.deepEqual(
    answers,
    callers.map(([name]) => [name, refusal]),
  );
  assert.deepEqual([records(site.flowDir), existsSync(site.target)], [[], true]);
});

test("writer of a call far over the cap can finish writing", () => {
  const root = tempDir();

  const run = guard(root, paddedTo(FAR_OVER_THE_CAP_BYTES, agentCall(root, "git status")));

  assert.deepEqual(shownDenial(run), denial(OVERSIZED_REASON));
});

test("oversized call stays denied when the rest of stdin cannot be read", () => {
  const root = tempDir();
  const oversized = paddedTo(HOOK_INPUT_MAX_BYTES + 1, agentCall(root, "git status"));

  const run = guard(root, oversized, { NODE_OPTIONS: `--import=${FAILING_DRAIN_FIXTURE}` });

  assert.deepEqual(shownDenial(run), denial(OVERSIZED_REASON));
});

test("own failure names its code or class, never its text", () => {
  const refusedRead = Object.assign(new Error("open rm -rf /secret"), {
    code: "EACCES",
    syscall: "open",
  });

  assert.deepEqual([refusedRead, new RangeError("rm -rf /secret")].map(failureReply), [
    { out: "", err: "agentic-team guard: EACCES\n" },
    { out: "", err: "agentic-team guard: RangeError\n" },
  ]);
});

test("guard never executes anything", () => {
  const site = project();
  placeMarker(site.flowDir, launchedMarker(site.root));
  const sideEffect = join(site.root, "touched-by-the-command");
  const commands = [
    `rm -rf ${site.target}; touch ${sideEffect}`,
    `rm -rf $(touch ${sideEffect})`,
    `rm -rf \`touch ${sideEffect}\``,
  ];

  for (const command of commands) {
    const run = guardCall(site, agentCall(site.root, command));

    assert.equal(run.status, 0, command);
    assert.notEqual(run.stdout, "", command);
  }

  assert.equal(existsSync(sideEffect), false);
});

test("twenty parallel hooks", async () => {
  const site = project();
  placeMarker(site.flowDir, launchedMarker(site.root));
  const commands = Array.from({ length: PARALLEL_HOOKS }, (_, index) => `rm -rf build-${index}`);

  const runs = await Promise.all(
    commands.map((command) => {
      const running = execFileAsync(process.execPath, [GUARD_SCRIPT], {
        env: { ...process.env, [PROJECT_DIR_ENV]: site.root },
        timeout: CHILD_TIMEOUT_MS,
      });
      running.child.stdin?.end(JSON.stringify(agentCall(site.root, command)));
      return running;
    }),
  );

  for (const { stdout, stderr } of runs) {
    assert.deepEqual([JSON.parse(stdout), stderr], [denial(DEFERRED_REASON), ""]);
  }
  assert.deepEqual(
    records(site.flowDir)
      .map(({ command }) => command)
      .sort(),
    [...commands].sort(),
  );
});

test("two flows keep separate lists", () => {
  const root = tempDir();
  const sessions = [
    { flowDir: flowDirIn(root, "first"), sessionId: SESSION_ID, command: "rm -rf first-build" },
    {
      flowDir: flowDirIn(root, "second"),
      sessionId: OTHER_SESSION_ID,
      command: "rm -rf second-build",
    },
  ];
  for (const { flowDir, sessionId } of sessions) {
    placeMarker(flowDir, launchedMarker(root, { sessionId }));
  }

  for (const { sessionId, command } of sessions) {
    const run = guard(root, JSON.stringify(agentCall(root, command, { session_id: sessionId })));

    assert.deepEqual(shownDenial(run), denial(DEFERRED_REASON), command);
  }

  assert.deepEqual(
    sessions.map(({ flowDir }) => records(flowDir).map(({ command }) => command)),
    sessions.map(({ command }) => [command]),
  );
});

test("newest running flow gets the record, also beside a corrupt marker", () => {
  const root = tempDir();
  const flows = [
    { dir: "a", since: LAUNCHED_SECONDS + 1 },
    { dir: "b", since: LAUNCHED_SECONDS + 2 },
    { dir: "c", since: LAUNCHED_SECONDS },
  ].map(({ dir, since }) => ({ flowDir: flowDirIn(root, dir), since }));
  for (const { flowDir, since } of flows) {
    placeMarker(flowDir, launchedMarker(root, { since, sessionId: null }));
  }
  writeFileSync(join(flowDirIn(root, "d"), "flow-active"), "{");

  const run = guard(root, JSON.stringify(agentCall(root, "rm -rf build")));

  assert.deepEqual(shownDenial(run), denial(DEFERRED_REASON));
  assert.deepEqual(
    flows.map(({ flowDir }) => storeNames(flowDir).length),
    [0, 1, 0],
  );
});
