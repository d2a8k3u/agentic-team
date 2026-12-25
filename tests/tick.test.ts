import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs, {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { mock, test } from "node:test";
import { promisify } from "node:util";
import { processExists } from "../skills/agentic-team-flow/scripts/tick_shell.ts";
import { gitRepo, runNode, tempDir } from "./support.ts";
import {
  appendEntries,
  type Call,
  entry,
  type Flow,
  flowWith,
  type Launch,
  launchJson,
  launchOf,
  MARK_PREFIX,
  markOf,
  returnedFrom,
  runnableLines,
  runTick,
  SESSION_PID_ENV,
  SKILL_DIR,
  shown,
  storedState,
  TICK_SCRIPT,
  type Verdict,
  withoutSessionPid,
} from "./tick_support.ts";

const BOOK_SCRIPT = join(SKILL_DIR, "scripts", "book.ts");
const RETRO_SCRIPT = join(SKILL_DIR, "scripts", "retro.ts");
const QUEUE_SCRIPT = join(SKILL_DIR, "scripts", "queue.ts");
const NOW = new Date(2026, 9, 2, 12, 0);
const MS_PER_SECOND = 1_000;
const NOW_SECONDS = NOW.getTime() / MS_PER_SECOND;
const HOUR_SECONDS = 3_600;
const RESET_SECONDS = NOW_SECONDS + HOUR_SECONDS;
const AFTER_RESET = new Date((RESET_SECONDS + 1) * MS_PER_SECOND);
const SLUG = "tick-demo";
const BRANCH = "feat/tick";
const HEADER = `# Book — tick\nSlug ${SLUG} · Branch ${BRANCH} · Base abc1234 · Started 2026-10-01\n`;
const NO_DATA_DIR = "usage absent (no data dir)";
const HEREDOC_LINE = /^heredoc TICK_EOF_[0-9a-f]{16}$/u;
const WAIT_LINE = /^wait until \d{4}-\d{2}-\d{2} \d{2}:\d{2} [+-]\d{2}:\d{2} \(.+\)$/u;
const RESUME_LINE = new RegExp(`^say resume team flow ${SLUG} after \\d{4}-\\d{2}-\\d{2} `, "u");
const DIGEST_HEX_CHARS = 16;
const TICK_STATE_MAX_BYTES = 65_536;
const LINE_CODE_POINTS_MAX = 200;
const FAILURE_TEXT_MAX_BYTES = 1_048_576;
const FIFO_ANSWER_BUDGET_MS = 2_000;
const READ_ONLY_DIR_MODE = 0o500;
const READ_ONLY_FILE_MODE = 0o400;
const OWNER_DIR_MODE = 0o700;
const NO_ACCESS_MODE = 0o000;
const ROOT_UID = 0;
const FIVE_HOUR_DEATH = "[engineer WO-1] failed: You've hit your 5-hour limit · resets 1pm";
const WEEKLY_DEATH = "[engineer WO-1] failed: You've hit your weekly limit · resets Oct 4 at 12pm";
const DISPATCHER_RUN_LINE = "say DEC-1: dispatcher entry written during an agent run";
const MISSING_EVIDENCE = "line 14: DONE-1 (engineer) missing field 'Evidence'";
const EVIDENCE_FIELD = "- Evidence: abc1234 · 1/1\n";
const RESULT_FIELD = "- Result: step\n";
const SESSION_A = 5_001;
const SESSION_B = 5_002;
const SESSION_C = 5_003;
const SESSION_ID_ENV = "CLAUDE_CODE_SESSION_ID";
const SESSION_ID = "0b0e5a52-7c1d-4f6e-9a3b-2d4c6e8f0a1b";
const HOLDER_SEEN = "in another session runs or waits for this flow";
const HOLDER_UNSEEN = "started this flow; this session cannot see whether it still runs";
const CHILD_TICK_TIMEOUT_MS = 60_000;
const QUEUE_MAX_BYTES = 1_048_576;
const BRIEF_MAX_BYTES = 1_048_576;
const QUEUE_EMPTY = '{"version":1,"entries":[]}\n';
const BRIEF = "# Brief\n";
const TICK_DAY = "2026-10-02";
const TICK_STAMP = `${TICK_DAY} 12:00`;
const PAUSED_SHOWN = [
  "ask user",
  `say flow paused since ${TICK_STAMP}`,
  `say say "resume team flow ${SLUG}" to continue`,
  "paused",
];
const POSTGRES_APPLIED = "applied queue-1 · steer · use postgres";
const execFileAsync = promisify(execFile);

interface Queued {
  readonly seq: number;
  readonly kind: "steer" | "pause" | "resume";
  readonly text: string;
  readonly at: number;
}

function steer(seq: number, text: string): Queued {
  return { seq, kind: "steer", text, at: NOW_SECONDS };
}

function pause(seq: number): Queued {
  return { seq, kind: "pause", text: "", at: NOW_SECONDS };
}

function resume(seq: number): Queued {
  return { seq, kind: "resume", text: "", at: NOW_SECONDS };
}

function queueOf(flow: Flow): string {
  return join(flow.dir, "queue.json");
}

function briefOf(flow: Flow): string {
  return join(flow.dir, "brief.md");
}

function statusOf(flow: Flow): string {
  return join(flow.dir, "status.md");
}

function queue(flow: Flow, ...entries: readonly Queued[]): void {
  writeFileSync(queueOf(flow), `${JSON.stringify({ version: 1, entries })}\n`);
}

function briefed(flow: Flow): Flow {
  writeFileSync(briefOf(flow), BRIEF);
  return flow;
}

function queueDecision(number: number, range: string, steers: number, state: string): string {
  return entry(
    `DEC-${number} · ${TICK_STAMP} · flow · Queue applied`,
    `Decision: queue ${range} · steer ${steers} · ${state}`,
    "Why: queue.json, steering verbatim in brief.md",
    "By: flow",
    "Answers: none",
  );
}

function steeringWorkOrder(number: number, first: number, last: number): string {
  return entry(
    `WO-${number} · ${TICK_STAMP} · flow → cto · Steering`,
    `Read: brief.md §User directives queue-${first}..queue-${last}; book.md`,
    `Do: apply steering queue ${first}-${last}: amend docs, withdraw superseded WOs, reissue`,
    "Done when: each steering line applied or answered in DONE",
  );
}

function queueDecisions(flow: Flow): readonly string[] {
  const field = "- Decision: queue ";
  return readFileSync(flow.book, "utf8")
    .split("\n")
    .filter((line) => line.startsWith(field))
    .map((line) => line.slice(field.length));
}

function contents(...paths: readonly string[]): readonly (string | null)[] {
  return paths.map((path) => (existsSync(path) ? readFileSync(path, "hex") : null));
}

function step(number: number, ...extraFields: readonly string[]): string {
  return entry(
    `WO-${number} · 2026-10-01 10:00 · planner → engineer · Step ${number}`,
    "Read: brief.md",
    "Do: step",
    "Done when: step done",
    ...extraFields,
  );
}

function codeStep(number: number, author: string, title: string, read: string): string {
  return entry(
    `WO-${number} · 2026-10-01 10:00 · ${author} → engineer · ${title}`,
    `Read: ${read}`,
    `Do: impl per packet, TDD, commit · Project /work/wt-${number} · branch flow/${SLUG}-WO-${number}`,
    "Done when: packet Test line green",
  );
}

function stepDone(number: number, closes: number, ...extraFields: readonly string[]): string {
  return entry(
    `DONE-${number} · 2026-10-01 11:00 · engineer · Step ${closes} done`,
    `Closes: WO-${closes}`,
    "Result: step",
    "Evidence: abc1234 · 1/1",
    "Next: none",
    ...extraFields,
  );
}

const DONE_WITHOUT_EVIDENCE = entry(
  "DONE-1 · 2026-10-01 11:00 · engineer · Step 1 done",
  "Closes: WO-1",
  "Result: step",
  "Next: none",
);

const DESIGN_GATE = entry(
  "WO-1 · 2026-10-01 10:00 · planner → user · Approve plan",
  "Read: plan.md",
  "Do: approve → git-manager · amend → planner",
  "Done when: plan approved or amended",
);

const HANDOVER_GATE = entry(
  "WO-1 · 2026-10-01 10:00 · tech-writer → user · Accept handover",
  "Read: handover.md",
  "Do: approve → none · amend → tech-writer",
  "Done when: handover accepted or amended",
);

const HANDOVER_APPROVAL = entry(
  "DEC-1 · 2026-10-01 11:00 · dispatcher · Accept handover",
  "Decision: approved",
  "Why: chose recommended",
  "By: user",
  "Answers: WO-1",
);

const DISPATCHER_NOTE = entry(
  "DEC-1 · 2026-10-01 12:00 · dispatcher · Side note",
  "Decision: keep going",
  "Why: asked mid run",
  "By: user",
  "Answers: none",
);

const BASELINE = entry(
  "DEC-1 · 2026-10-01 09:00 · git-manager · Baseline",
  "Decision: baseline plan.md · tests 00000000",
  "Why: suite green",
  "By: git-manager",
  "Answers: none",
);

const LANDED_TASK = entry(
  "DEC-2 · 2026-10-01 11:30 · flow · Landed WO-1",
  "Decision: landed WO-1 · abc1234 (ff) · tasks 1 · tests green",
  "Why: DONE-1 closes WO-1",
  "By: flow",
  "Answers: none",
);

const PLAN = [
  "# Plan",
  "",
  "## Tasks",
  "- Task 1: Step 1 · Owner engineer · Deps none · Model opus · Lenses none · Risk normal · QA own · packets/task-1.md",
  "",
  "## Waves",
  "W1: Task 1",
  "",
].join("\n");

const PACKET =
  "# Task 1: Step 1\nOwner: engineer\n\n## Test (exact cmd) · Done when\n- Test: `npm test`\n";

const STALL_LISTS = "open WO-3 · unfinished WO-2, WO-3 · unverified WO-1";

const DIAGNOSTIC_WORK_ORDER = [
  "",
  "## WO-4 · 2026-10-02 12:00 · flow → cto · Stalled flow",
  "- Read: book.md",
  `- Do: stalled flow: ${STALL_LISTS} · landed 1; name the owner's missing step`,
  "- Done when: DONE names the owner's WO or Next none",
  "",
].join("\n");

function newFlow(...entries: readonly string[]): Flow {
  return flowWith(HEADER, entries);
}

function stalledFlow(): Flow {
  const flow = newFlow(
    BASELINE,
    codeStep(1, "flow", "Task 1: Step 1", "packets/task-1.md; DEC-1"),
    stepDone(1, 1),
    LANDED_TASK,
    codeStep(2, "git-manager", "Fix 2", "brief.md"),
    stepDone(2, 2),
    step(3, "After: WO-2"),
  );
  writeFileSync(join(flow.dir, "plan.md"), PLAN);
  mkdirSync(join(flow.dir, "packets"));
  writeFileSync(join(flow.dir, "packets", "task-1.md"), PACKET);
  return flow;
}

function tick(flow: Flow, call: Partial<Call> = {}): Verdict {
  return runTick(flow, { now: NOW, ...call });
}

function wholeBookMark(flow: Flow): string {
  const text = readFileSync(flow.book, "utf8");
  const entries = text.split("\n").filter((line) => line.startsWith("## ")).length;
  const digest = createHash("sha256").update(text, "utf8").digest("hex");
  return `${entries}:${digest.slice(0, DIGEST_HEX_CHARS)}`;
}

function tree(dir: string): readonly string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();
}

function usageFile(usedPercent: number): string {
  const fiveHour = { usedPercent, resetsAt: RESET_SECONDS };
  return JSON.stringify({ fiveHour, sevenDay: null, writtenAt: NOW_SECONDS - 30 });
}

function dataDirWith(usage: string | null): string {
  const data = tempDir();
  if (usage !== null) writeFileSync(join(data, "usage.json"), usage);
  return data;
}

function shimHint(data: string): string {
  return ` · status line: node "${data}/statusline.mjs"`;
}

test("gate asks with the user line", () => {
  const flow = newFlow(DESIGN_GATE);

  const verdict = tick(flow);

  assert.deepEqual(shown(verdict), ["ask user", "WO-1 → user · Approve plan", NO_DATA_DIR]);
  assert.equal(storedState(flow).phase, "asked");
  assert.equal(existsSync(flow.marker), false);
});

test("idle book relaunches once with a diagnostic, then asks", () => {
  const flow = stalledFlow();
  const bookBefore = readFileSync(flow.book, "utf8");

  const first = tick(flow);
  const bookAfter = readFileSync(flow.book, "utf8");
  const savedArgs = JSON.stringify(storedState(flow).launch.args);
  const nextOfNewBook = runNode(BOOK_SCRIPT, ["next", flow.book, "--mark"]).stdout;
  const second = tick(flow, { since: markOf(first), returned: "idle" });

  assert.equal(bookAfter, bookBefore + DIAGNOSTIC_WORK_ORDER);
  assert.deepEqual(launchOf(first), {
    book: flow.book,
    root: flow.root,
    branch: BRANCH,
    skill: SKILL_DIR,
    stage: "design-1",
    next: nextOfNewBook.trimEnd(),
  });
  assert.equal(launchJson(first), savedArgs);
  assert.deepEqual(shown(second), ["ask user", `say stalled flow: ${STALL_LISTS}`, NO_DATA_DIR]);
  assert.equal(readFileSync(flow.book, "utf8"), bookAfter);
});

test("death relaunch takes the current book", () => {
  const flow = newFlow(step(1), step(2));
  const launched = tick(flow);
  appendEntries(flow, stepDone(1, 1));
  const bookAtDeath = readFileSync(flow.book);
  const failure = "[engineer WO-2] failed: You've hit your 5-hour limit · resets 1pm";

  const relaunched = tick(flow, { since: markOf(launched), returned: "error", input: failure });

  assert.deepEqual(runnableLines(launched), [
    "WO-1 → engineer · Step 1",
    "WO-2 → engineer · Step 2",
  ]);
  assert.deepEqual(runnableLines(relaunched), ["WO-2 → engineer · Step 2"]);
  assert.deepEqual(readFileSync(flow.book), bookAtDeath);
});

test("reserve waits, then relaunches", () => {
  const flow = newFlow(step(1));
  const linkedRoot = join(tempDir(), "linked");
  symlinkSync(flow.root, linkedRoot);
  const book = join(linkedRoot, ".agent-docs", "x", "book.md");
  const data = dataDirWith(usageFile(90));
  const launched = tick(flow, { book });

  const waited = tick(flow, {
    book,
    data,
    since: markOf(launched),
    returned: "error",
    input: FIVE_HOUR_DEATH,
  });
  const marker = JSON.parse(readFileSync(flow.marker, "utf8"));
  const resumed = tick(flow, { book, data, now: AFTER_RESET });

  const [waitLine = "", sayLine = "", usageLine] = shown(waited);
  assert.match(waitLine, WAIT_LINE);
  assert.match(sayLine, RESUME_LINE);
  assert.equal(usageLine, "usage present");
  assert.deepEqual(marker, {
    slug: SLUG,
    wakeAt: RESET_SECONDS,
    since: NOW_SECONDS,
    root: flow.root,
    sessionId: null,
  });
  assert.equal(shown(resumed)[0], "relaunch");
});

test("a wait names the wake command only in a claude code session", () => {
  const data = dataDirWith(usageFile(90));
  const cases = [
    [
      SESSION_ID,
      ["say to wake by itself: type /agentic-team:wake once in this session and keep it open"],
    ],
    [undefined, []],
  ] as const;

  for (const [sessionId, wakeLines] of cases) {
    const waited = tick(newFlow(step(1)), {
      data,
      ...(sessionId === undefined ? {} : { sessionId }),
    });

    const [waitLine = "", resumeLine = "", ...rest] = shown(waited);
    assert.match(waitLine, WAIT_LINE);
    assert.match(resumeLine, RESUME_LINE);
    assert.deepEqual(rest, [...wakeLines, "usage present"]);
  }
});

test("far second death stops", () => {
  const flow = newFlow(step(1));
  const git = gitRepo(flow.root);
  git("commit", "--quiet", "--allow-empty", "--message", "base");
  git("worktree", "add", "--quiet", "-b", `flow/${SLUG}-WO-1`, join(tempDir(), "wt"));
  const gitLists = (): readonly string[] => [git("worktree", "list"), git("branch", "--list")];
  const listsBefore = gitLists();
  const launched = tick(flow);

  const relaunched = tick(flow, {
    since: markOf(launched),
    returned: "error",
    input: WEEKLY_DEATH,
  });
  const stopped = tick(flow, {
    since: markOf(relaunched),
    returned: "error",
    input: WEEKLY_DEATH,
  });

  const [waitLine = "", resumeLine = "", ...rest] = shown(stopped);
  assert.match(waitLine, WAIT_LINE);
  assert.match(resumeLine, RESUME_LINE);
  assert.deepEqual(rest, ["say stop: reset >24 h · worktrees kept", NO_DATA_DIR]);
  assert.equal(existsSync(flow.marker), false);
  assert.deepEqual(gitLists(), listsBefore);
});

test("data dir is only read", (t) => {
  const flow = newFlow(step(1));
  const data = dataDirWith(usageFile(10));
  chmodSync(data, READ_ONLY_DIR_MODE);
  t.after(() => chmodSync(data, OWNER_DIR_MODE));
  const mtimes = (): readonly (readonly [string, number])[] =>
    [".", ...readdirSync(data)].map((name) => [name, statSync(join(data, name)).mtimeMs]);
  const mtimesBefore = mtimes();

  const verdict = tick(flow, { data });

  assert.deepEqual([shown(verdict)[0], shown(verdict).at(-1)], ["relaunch", "usage present"]);
  assert.deepEqual(mtimes(), mtimesBefore);
});

test("usage line names why usage is absent", () => {
  const flow = newFlow(DESIGN_GATE);
  const empty = dataDirWith(null);
  const corrupt = dataDirWith("{");
  const pastWindow = { usedPercent: 99, resetsAt: NOW_SECONDS };
  const past = dataDirWith(
    JSON.stringify({ fiveHour: pastWindow, sevenDay: pastWindow, writtenAt: NOW_SECONDS - 30 }),
  );
  const rows = [
    ["no data dir", undefined, NO_DATA_DIR],
    ["every window past", past, `usage absent (reset passed)${shimHint(past)}`],
    ["unexpanded variable", "$" + "{CLAUDE_PLUGIN_DATA}", NO_DATA_DIR],
    ["no usage file", empty, `usage absent (ENOENT)${shimHint(empty)}`],
    ["corrupt usage file", corrupt, `usage absent (corrupt)${shimHint(corrupt)}`],
  ] as const;

  for (const [name, data, usageLine] of rows) {
    assert.equal(shown(tick(flow, { data })).at(-1), usageLine, name);
  }
});

test("unreadable usage file is named by its code", {
  skip: process.getuid?.() === ROOT_UID,
}, (t) => {
  const flow = newFlow(DESIGN_GATE);
  const data = dataDirWith(usageFile(10));
  chmodSync(join(data, "usage.json"), NO_ACCESS_MODE);
  chmodSync(data, READ_ONLY_DIR_MODE);
  t.after(() => chmodSync(data, OWNER_DIR_MODE));

  const verdict = tick(flow, { data });

  assert.equal(shown(verdict).at(-1), `usage absent (EACCES)${shimHint(data)}`);
});

test("unreadable book is one line", { skip: process.getuid?.() === ROOT_UID }, () => {
  const flow = newFlow(step(1));
  chmodSync(flow.book, NO_ACCESS_MODE);

  const { status, stdout, stderr } = runNode(TICK_SCRIPT, [flow.book]);

  assert.deepEqual([status, stdout, stderr], [2, "", `book unreadable: ${flow.book} (EACCES)\n`]);
  assert.deepEqual(readdirSync(flow.dir), ["book.md"]);
});

test("heredoc is new per call and stored nowhere", () => {
  const flow = newFlow(step(1));

  const heredocLines = [tick(flow), tick(flow)].map((verdict) => verdict.lines.at(-1) ?? "");

  const [first = "", second = ""] = heredocLines;
  assert.match(first, HEREDOC_LINE);
  assert.match(second, HEREDOC_LINE);
  assert.notEqual(first, second);
  for (const stored of [flow.state, flow.marker, flow.book]) {
    assert.equal(readFileSync(stored, "utf8").includes("TICK_EOF_"), false, stored);
  }
});

function fileIdentity(path: string): readonly bigint[] {
  const { ino, mode, size, mtimeNs } = lstatSync(path, { bigint: true });
  return [ino, mode, size, mtimeNs];
}

test("state file guards", () => {
  const rows: readonly (readonly [string, (path: string) => void, string])[] = [
    [
      "link",
      (path) => symlinkSync(join(dirname(path), "book.md"), path),
      "unreadable: PATH (ELOOP)",
    ],
    ["fifo", (path) => execFileSync("mkfifo", [path]), "unreadable: PATH (not-regular)"],
    [
      "over the size cap",
      (path) => writeFileSync(path, " ".repeat(TICK_STATE_MAX_BYTES + 1)),
      "unreadable: PATH (too-large)",
    ],
    ["not a tick state", (path) => writeFileSync(path, "{"), "corrupt: PATH; delete to restart"],
  ];

  for (const [name, plant, refusal] of rows) {
    const flow = newFlow(step(1));
    plant(flow.state);
    writeFileSync(flow.marker, "{}\n");
    const planted = fileIdentity(flow.state);
    const startedAt = performance.now();

    const verdict = tick(flow);

    const sayLine = `say tick state ${refusal.replace("PATH", flow.state)}`;
    assert.ok(performance.now() - startedAt < FIFO_ANSWER_BUDGET_MS, name);
    assert.deepEqual(shown(verdict), ["ask user", sayLine, NO_DATA_DIR], name);
    assert.deepEqual(fileIdentity(flow.state), planted, name);
    assert.equal(existsSync(flow.marker), false, name);
  }
});

test("accepted handover without tick state asks", () => {
  const flow = newFlow(HANDOVER_GATE, HANDOVER_APPROVAL);

  const verdict = tick(flow);

  assert.deepEqual(shown(verdict), ["ask user", "say tick state missing", NO_DATA_DIR]);
});

function withoutLaunch(state: Record<string, unknown>): Record<string, unknown> {
  return { ...state, launch: null };
}

function launchedAt(mark: string) {
  return (state: { launch: { args: Launch; at: number } }): Record<string, unknown> => {
    const [, ...rest] = state.launch.args.next.split("\n");
    const next = [`${MARK_PREFIX}${mark}`, ...rest].join("\n");
    return { ...state, launch: { ...state.launch, args: { ...state.launch.args, next } } };
  };
}

test("run stop asks and stands", () => {
  const rows: readonly (readonly [string, (flow: Flow) => void])[] = [
    ["tick state kept", () => {}],
    ["tick state deleted", (flow) => rmSync(flow.state)],
    [
      "launch record dropped",
      (flow) => writeFileSync(flow.state, `${JSON.stringify(withoutLaunch(storedState(flow)))}\n`),
    ],
    [
      "launch mark moved to the current book",
      (flow) => {
        const moved = launchedAt(wholeBookMark(flow))(storedState(flow));
        writeFileSync(flow.state, `${JSON.stringify(moved)}\n`);
      },
    ],
  ];

  for (const [name, tamper] of rows) {
    const flow = newFlow(step(1));
    const mark = markOf(tick(flow));
    appendEntries(flow, DISPATCHER_NOTE);
    tamper(flow);

    const stopped = tick(flow, { since: mark, returned: "idle" });
    const standing = tick(flow);

    assert.deepEqual(shown(stopped), ["ask user", DISPATCHER_RUN_LINE, NO_DATA_DIR], name);
    assert.equal(readFileSync(flow.runStop, "utf8"), `${mark}\n`, name);
    assert.deepEqual(shown(standing), ["ask user", DISPATCHER_RUN_LINE, NO_DATA_DIR], name);
  }
});

test("fix run, then ask", () => {
  const flow = newFlow(step(1), step(2), DONE_WITHOUT_EVIDENCE);

  const fixing = tick(flow);
  const kept = tick(flow, { since: markOf(fixing), returned: "fixed" });

  assert.equal(launchOf(fixing).fix, `engineer: ${MISSING_EVIDENCE}`);
  assert.deepEqual(shown(kept), ["ask user", `say ${MISSING_EVIDENCE}`, NO_DATA_DIR]);
});

test("long problem keeps the state readable", () => {
  const effort = "x".repeat(TICK_STATE_MAX_BYTES + 1);
  const flow = newFlow(step(1), step(2), stepDone(1, 1, `Effort: ${effort}`));
  const problemStart = `line 19: DONE-1 (engineer) Effort: ${effort}`;
  const cutTo = (line: string): string => line.slice(0, LINE_CODE_POINTS_MAX);

  const fixing = tick(flow);
  const stateBytes = statSync(flow.state).size;
  const kept = tick(flow, { since: markOf(fixing), returned: "fixed" });

  const fixLines = (launchOf(fixing).fix ?? "").split("\n");
  const [verdictLine, ...asked] = shown(kept);
  assert.equal(verdictLine, "ask user");
  assert.ok(asked.includes(cutTo(`say ${problemStart}`)), asked.join("\n"));
  assert.ok(stateBytes <= TICK_STATE_MAX_BYTES, String(stateBytes));
  assert.ok(fixLines.includes(cutTo(`engineer: ${problemStart}`)));
  assert.deepEqual(
    fixLines.filter((line) => Array.from(line).length > LINE_CODE_POINTS_MAX),
    [],
  );
});

function fixRunAfterMark(): { flow: Flow; mark: string; fixing: Verdict } {
  const flow = newFlow(step(1), step(2));
  const mark = markOf(tick(flow));
  appendEntries(flow, DONE_WITHOUT_EVIDENCE);
  const fixing = tick(flow, { since: mark, returned: "idle" });
  const repaired = readFileSync(flow.book, "utf8").replace(
    RESULT_FIELD,
    RESULT_FIELD + EVIDENCE_FIELD,
  );
  writeFileSync(flow.book, repaired);
  return { flow, mark, fixing };
}

test("fix run may edit entries after the mark", () => {
  const repaired = fixRunAfterMark();
  const interfered = fixRunAfterMark();
  appendEntries(interfered.flow, DISPATCHER_NOTE);

  const fixed = tick(repaired.flow, { since: repaired.mark, returned: "fixed" });
  const stopped = tick(interfered.flow, { since: interfered.mark, returned: "fixed" });

  const fixLaunch = launchOf(repaired.fixing);
  assert.equal(fixLaunch.fix, `engineer: ${MISSING_EVIDENCE}`);
  assert.deepEqual(fixLaunch.next.split("\n"), [
    `${MARK_PREFIX}${repaired.mark}`,
    "stage design-1",
    "WO-2 → engineer · Step 2",
  ]);
  assert.deepEqual(runnableLines(fixed), ["WO-2 → engineer · Step 2"]);
  assert.equal(existsSync(repaired.flow.runStop), false);
  assert.deepEqual(shown(stopped), ["ask user", DISPATCHER_RUN_LINE, NO_DATA_DIR]);
});

test("returned run without a mark asks", () => {
  const flow = newFlow(step(1));
  tick(flow);
  const stateBefore = readFileSync(flow.state);

  const verdict = tick(flow, { returned: "idle" });

  const notVerified = "say run not verified · launch mark not passed";
  assert.deepEqual(shown(verdict), ["ask user", notVerified, NO_DATA_DIR]);
  assert.deepEqual(readFileSync(flow.state), stateBefore);
  assert.equal(existsSync(flow.marker), false);
});

test("missing plan of record asks and keeps no tick state", () => {
  const flow = newFlow(BASELINE);

  const verdict = tick(flow);

  const planMissing = "say plan of record: plan of record plan.md not found";
  assert.deepEqual(shown(verdict), ["ask user", planMissing, NO_DATA_DIR]);
  assert.equal(existsSync(flow.state), false);
});

test("failure text over 1 MiB asks without reading it", () => {
  const flow = newFlow(step(1));
  const mark = markOf(tick(flow));
  const stateBefore = readFileSync(flow.state);
  const died = { since: mark, returned: "error" };

  const refused = tick(flow, { ...died, input: "x".repeat(FAILURE_TEXT_MAX_BYTES + 1) });
  const stateAfterRefusal = readFileSync(flow.state);
  const read = tick(flow, { ...died, input: "x".repeat(FAILURE_TEXT_MAX_BYTES) });

  const tooLarge = "say run error · failure text over 1 MiB";
  assert.deepEqual(shown(refused), ["ask user", tooLarge, NO_DATA_DIR]);
  assert.deepEqual(stateAfterRefusal, stateBefore);
  assert.equal(shown(read)[1], "say run error · failure text:");
});

function live(...pids: readonly number[]): (pid: number) => boolean {
  return (pid) => pids.includes(pid);
}

const ALL_LIVE = live(SESSION_A, SESSION_B, SESSION_C);

function heldLines(pid: number, sighting: string = HOLDER_SEEN): readonly string[] {
  return [
    "ask user",
    `say process ${pid} ${sighting}`,
    "say continue here only after you close that session",
    `take-over ${pid}`,
    NO_DATA_DIR,
  ];
}

function flowFiles(flow: Flow): readonly unknown[] {
  const stateFiles = [flow.state, flow.marker, flow.runStop, restartsOf(flow)];
  const paths = [...stateFiles, flow.book, queueOf(flow), briefOf(flow)];
  return paths.map((path) =>
    existsSync(path) ? [fileIdentity(path), readFileSync(path, "hex")] : null,
  );
}

function launchedBy(
  sessionPid: number,
  flow: Flow = newFlow(step(1), step(2)),
): { flow: Flow; mark: string } {
  return { flow, mark: markOf(tick(flow, { sessionPid })) };
}

function standingRunStop(sessionPid: number): Flow {
  const { flow, mark } = launchedBy(sessionPid, newFlow(step(1)));
  appendEntries(flow, DISPATCHER_NOTE);
  writeFileSync(flow.runStop, `${mark}\n`);
  return flow;
}

function launchedWithDiagnosticDue(sessionPid: number): Flow {
  const flow = stalledFlow();
  const bookBeforeDiagnostic = readFileSync(flow.book);
  launchedBy(sessionPid, flow);
  writeFileSync(flow.book, bookBeforeDiagnostic);
  return flow;
}

function waitingOn(sessionPid: number): Flow {
  const { flow, mark } = launchedBy(sessionPid, newFlow(step(1)));
  const waited = tick(flow, {
    data: dataDirWith(usageFile(90)),
    sessionPid,
    since: mark,
    returned: "error",
    input: FIVE_HOUR_DEATH,
  });
  assert.match(shown(waited)[0] ?? "", WAIT_LINE);
  return flow;
}

test("second session asks and writes nothing", () => {
  const rows: readonly (readonly [string, () => { flow: Flow; call: Partial<Call> }])[] = [
    ["plain", () => ({ flow: launchedBy(SESSION_A).flow, call: {} })],
    [
      "returned run with its mark",
      () => {
        const { flow, mark } = launchedBy(SESSION_A);
        return { flow, call: { since: mark, returned: "stage" } };
      },
    ],
    [
      "returned run without a mark",
      () => ({ flow: launchedBy(SESSION_A).flow, call: { returned: "idle" } }),
    ],
    ["standing run stop", () => ({ flow: standingRunStop(SESSION_A), call: {} })],
    ["diagnostic due", () => ({ flow: launchedWithDiagnosticDue(SESSION_A), call: {} })],
    [
      "held session applies nothing",
      () => {
        const flow = briefed(launchedBy(SESSION_A).flow);
        queue(flow, steer(1, "use postgres"));
        return { flow, call: {} };
      },
    ],
  ];

  for (const [name, prepared] of rows) {
    const { flow, call } = prepared();
    const filesBefore = flowFiles(flow);

    const verdict = tick(flow, { ...call, sessionPid: SESSION_B, processExists: ALL_LIVE });

    assert.deepEqual(shown(verdict), heldLines(SESSION_A), name);
    assert.deepEqual(flowFiles(flow), filesBefore, name);
  }
});

function restartsOf(flow: Flow): string {
  return join(flow.dir, "restarts.json");
}

function recordedCauses(flow: Flow): readonly string[] {
  const { restarts } = JSON.parse(readFileSync(restartsOf(flow), "utf8"));
  return restarts.map(({ cause }: { readonly cause: string }) => cause);
}

test("restart records survive", () => {
  const flow = stalledFlow();
  const launched = tick(flow);
  const started = readFileSync(restartsOf(flow), "utf8");
  tick(flow, { since: markOf(launched), returned: "idle" });
  const asked = readFileSync(restartsOf(flow), "utf8");

  const answered = tick(flow);
  const recorded = readFileSync(restartsOf(flow), "utf8");
  rmSync(flow.state);
  const restarted = tick(flow);

  const restart = { cause: "stall", at: NOW_SECONDS, entries: 8 };
  assert.equal(started, '{"version":1,"firstEntry":7,"pending":null,"restarts":[]}\n');
  assert.equal(asked, '{"version":1,"firstEntry":7,"pending":"stall","restarts":[]}\n');
  assert.deepEqual(
    [shown(answered)[0], shown(restarted)[0], JSON.parse(recorded)],
    ["relaunch", "relaunch", { version: 1, firstEntry: 7, pending: null, restarts: [restart] }],
  );
  assert.equal(readFileSync(restartsOf(flow), "utf8"), recorded);
});

test("tick records the relaunches a user message caused", () => {
  const launchedFlow = () => launchedBy(SESSION_A, newFlow(step(1))).flow;
  const own = { sessionPid: SESSION_A };
  const rows: readonly (readonly [
    string,
    () => Flow,
    readonly Partial<Call>[],
    readonly string[],
  ])[] = [
    ["session over a lost run", launchedFlow, [own], ["lost-run"]],
    [
      "take-over of a lost run",
      launchedFlow,
      [{ sessionPid: SESSION_B, takeOver: SESSION_A }],
      ["lost-run"],
    ],
    [
      "passed wait without a wake",
      () => waitingOn(SESSION_A),
      [{ ...own, now: AFTER_RESET }],
      ["wait"],
    ],
    [
      "wake after the wait",
      () => waitingOn(SESSION_A),
      [{ ...own, now: AFTER_RESET, woken: true }],
      [],
    ],
    [
      "ask before the state is read",
      launchedFlow,
      [{ ...own, returned: "idle" }, own],
      ["failure"],
    ],
  ];

  for (const [name, prepared, calls, causes] of rows) {
    const flow = prepared();

    const verdicts = calls.map((call) => tick(flow, call));

    assert.equal(shown(verdicts.at(-1)!)[0], "relaunch", name);
    assert.deepEqual(recordedCauses(flow), causes, name);
  }
});

const RETRO_LINE = "WO-2 → retro · Retro";
const RETRO_ENTRY = [
  "",
  `## WO-2 · ${TICK_STAMP} · flow → retro · Retro`,
  "- Read: DEC-1; book*.md; compliance-audit*.md; td-review*.md",
  "- Do: candidate fixes from what cost restarts, FAILs, gaps, Qs → retro.ts record",
  "- Done when: retro.ts record printed the DONE id",
  "",
].join("\n");
const MISSING_RETRO_ENTRY = [
  "",
  `## DEC-2 · ${TICK_STAMP} · flow · Retro missing`,
  "- Decision: retro missing",
  "- Why: WO-2 has no DONE after its run",
  "- By: flow",
  "- Answers: WO-2",
  "",
].join("\n");

function acceptedFlow(): Flow {
  const flow = newFlow(HANDOVER_GATE);
  tick(flow);
  appendEntries(flow, HANDOVER_APPROVAL);
  return flow;
}

function hookedTick(flow: Flow, call: Partial<Call> = {}): Verdict {
  return tick(flow, { sessionId: SESSION_ID, ...call });
}

function doneLines(flow: Flow, retro: string): readonly string[] {
  return [
    "done",
    `say handover ${flow.dir}/handover.md accepted by DEC-1`,
    `say retro ${retro}`,
    NO_DATA_DIR,
  ];
}

function bookText(flow: Flow): string {
  return readFileSync(flow.book, "utf8");
}

function assertValidBook(flow: Flow, name: string): void {
  const { status, stdout } = runNode(BOOK_SCRIPT, ["check", flow.book]);
  assert.deepEqual([status, stdout], [0, "ok\n"], name);
}

test("retro runs once per accepted handover", () => {
  const flow = acceptedFlow();
  const accepted = bookText(flow);

  const launched = hookedTick(flow);
  const recorded = runNode(RETRO_SCRIPT, ["record", flow.book, "WO-2"], {
    input: "No candidates: every work order closed on its first run\n",
  });
  const finished = hookedTick(flow, returnedFrom(launched, "idle"));
  const afterFinish = bookText(flow);
  const later = hookedTick(flow);

  assert.deepEqual(runnableLines(launched), [RETRO_LINE]);
  assert.ok(afterFinish.startsWith(accepted + RETRO_ENTRY), afterFinish);
  assert.deepEqual([recorded.status, recorded.stdout], [0, "DONE-1\n"]);
  assert.deepEqual(shown(finished), doneLines(flow, `${flow.dir}/retro/DEC-1.md`));
  assert.deepEqual(shown(later), shown(finished));
  assert.equal(bookText(flow), afterFinish);
  assert.equal(storedState(flow).phase, "done");
});

test("retro needs the hooks of claude code", () => {
  const flow = acceptedFlow();
  const accepted = bookText(flow);

  const finished = tick(flow);

  assert.deepEqual(shown(finished), doneLines(flow, "skipped: needs Claude Code"));
  assert.equal(bookText(flow), accepted);
});

test("kill between the retro entry and the state", () => {
  const flow = acceptedFlow();
  const stateBefore = readFileSync(flow.state);
  hookedTick(flow);
  const bookAfterAppend = bookText(flow);
  writeFileSync(flow.state, stateBefore);
  rmSync(flow.marker);

  const relaunched = hookedTick(flow);

  assert.deepEqual(runnableLines(relaunched), [RETRO_LINE]);
  assert.equal(bookText(flow), bookAfterAppend);
  assert.deepEqual(storedState(flow).retro, { accepted: "DEC-1", runs: 1 });
});

test("steering after a missing retro starts no retro", () => {
  const rows: readonly (readonly [string, (flow: Flow, launched: Verdict) => Verdict])[] = [
    [
      "steered after done",
      (flow, launched) => {
        const finished = hookedTick(flow, returnedFrom(launched, "idle"));
        assert.deepEqual(shown(finished), doneLines(flow, "missing"));
        queue(flow, steer(1, "use postgres"));
        return hookedTick(flow);
      },
    ],
    [
      "steered during the retro run",
      (flow, launched) => {
        queue(flow, steer(1, "use postgres"));
        return hookedTick(flow, returnedFrom(launched, "queue"));
      },
    ],
  ];

  for (const [name, steered] of rows) {
    const flow = briefed(acceptedFlow());
    const launched = hookedTick(flow);

    const relaunched = steered(flow, launched);

    assert.deepEqual(runnableLines(relaunched), ["WO-3 → cto · Steering"], name);
    assert.equal(bookText(flow).split("· Retro missing\n").length, 2, name);
    assertValidBook(flow, name);
  }
});

test("missing retro is no relaunch by hand", () => {
  const rows: readonly (readonly [string, (launched: Verdict) => Partial<Call>])[] = [
    ["idle", (launched) => returnedFrom(launched, "idle")],
    ["run error", (launched) => returnedFrom(launched, "error", "[retro WO-2] failed: boom")],
    ["usage limit", (launched) => returnedFrom(launched, "error", FIVE_HOUR_DEATH)],
    ["lost run", () => ({})],
  ];

  for (const [name, returned] of rows) {
    const flow = acceptedFlow();
    const accepted = bookText(flow);
    const recordsBefore = readFileSync(restartsOf(flow), "utf8");
    const launched = hookedTick(flow);

    const finished = hookedTick(flow, returned(launched));

    assert.deepEqual(shown(finished), doneLines(flow, "missing"), name);
    assert.equal(bookText(flow), accepted + RETRO_ENTRY + MISSING_RETRO_ENTRY, name);
    assert.equal(readFileSync(restartsOf(flow), "utf8"), recordsBefore, name);
    const status = readFileSync(statusOf(flow), "utf8").split("\n");
    assert.ok(!status.includes("- WO-2 → retro · Retro"), name);
    assertValidBook(flow, name);
  }
});

test("paused retro is closed after the resume", () => {
  const flow = acceptedFlow();
  const launched = hookedTick(flow);
  const bookAfterLaunch = bookText(flow);
  queue(flow, pause(1));

  const paused = hookedTick(flow, returnedFrom(launched, "queue"));
  const bookWhilePaused = bookText(flow);
  queue(flow, resume(2));
  const resumed = hookedTick(flow);

  assert.ok(shown(paused).includes("paused"));
  assert.equal(bookWhilePaused, `${bookAfterLaunch}\n${queueDecision(2, "1-1", 0, "paused")}\n`);
  assert.deepEqual(shown(resumed), [
    ...doneLines(flow, "missing").slice(0, -1),
    "applied queue-2 · resume",
    NO_DATA_DIR,
  ]);
  assert.ok(bookText(flow).endsWith(MISSING_RETRO_ENTRY.replace("DEC-2", "DEC-4")), bookText(flow));
});

test("retro stays open while the book needs the user", () => {
  const rows: readonly (readonly [string, (flow: Flow) => void, string])[] = [
    [
      "dispatcher entry during the run",
      (flow) => appendEntries(flow, DISPATCHER_NOTE.replace("DEC-1", "DEC-2")),
      DISPATCHER_RUN_LINE.replace("DEC-1", "DEC-2"),
    ],
    [
      "packet nobody can fix",
      (flow) => {
        mkdirSync(join(flow.dir, "packets"));
        writeFileSync(join(flow.dir, "packets", "task-1.md"), PACKET.replace("engineer", "ghost"));
      },
      "say packets/task-1.md: unknown owner ghost",
    ],
  ];

  for (const [name, plant, line] of rows) {
    const flow = acceptedFlow();
    const launched = hookedTick(flow);
    plant(flow);
    const planted = bookText(flow);

    const asked = hookedTick(flow, returnedFrom(launched, "idle"));

    assert.deepEqual(shown(asked), ["ask user", line, NO_DATA_DIR], name);
    assert.equal(bookText(flow), planted, name);
  }
});

test("unreadable restart records are left alone", () => {
  const rows: readonly (readonly [string, (path: string) => void, string])[] = [
    ["corrupt", (path) => writeFileSync(path, "{"), "corrupt"],
    ["link", (path) => symlinkSync(join(dirname(path), "book.md"), path), "ELOOP"],
  ];

  for (const [name, plant, code] of rows) {
    const flow = newFlow(step(1));
    plant(restartsOf(flow));
    const planted = fileIdentity(restartsOf(flow));

    const { exit, lines, errLines } = tick(flow);

    const warning = `restart records not kept: ${restartsOf(flow)} (${code})`;
    assert.deepEqual([exit, lines[0], errLines], [0, "relaunch", [warning]], name);
    assert.deepEqual(fileIdentity(restartsOf(flow)), planted, name);
  }
});

test("failed record write keeps the verdict", (t) => {
  const flow = newFlow(step(1));
  const { renameSync } = fs;
  t.after(() => {
    mock.restoreAll();
    syncBuiltinESMExports();
  });
  mock.method(fs, "renameSync", (from: string, to: string) => {
    if (to === restartsOf(flow)) {
      throw Object.assign(new Error("ENOSPC: rename"), { code: "ENOSPC", syscall: "rename" });
    }
    renameSync(from, to);
  });
  syncBuiltinESMExports();

  const { exit, lines, errLines } = tick(flow);

  const warning = `restart records not kept: ${restartsOf(flow)} (ENOSPC)`;
  assert.deepEqual([exit, lines[0], errLines], [0, "relaunch", [warning]]);
  assert.equal(storedState(flow).phase, "launched");
});

test("held flow starts no restart records", () => {
  const { flow } = launchedBy(SESSION_A);
  rmSync(restartsOf(flow));

  const held = tick(flow, { sessionPid: SESSION_B, processExists: ALL_LIVE });

  assert.deepEqual(shown(held), heldLines(SESSION_A));
  assert.equal(existsSync(restartsOf(flow)), false);
});

test("woken with returned is refused", () => {
  const flow = newFlow(step(1));
  const since = markOf(tick(flow));
  const filesBefore = flowFiles(flow);

  const refused = tick(flow, { since, returned: "idle", woken: true });

  assert.equal(refused.exit, 2);
  assert.equal(refused.errLines.length, 1);
  assert.match(refused.errLines[0] ?? "", /: --woken excludes --returned$/u);
  assert.deepEqual(flowFiles(flow), filesBefore);
});

test("steering is applied before the relaunch", () => {
  const flow = briefed(newFlow(step(1), step(2)));
  const launched = tick(flow);
  queue(flow, steer(1, "use postgres"), steer(2, "drop the cache\nkeep the index"));
  const bookAtReturn = readFileSync(flow.book, "utf8");

  const relaunched = tick(flow, { since: markOf(launched), returned: "queue" });
  const checked = runNode(BOOK_SCRIPT, ["check", flow.book, "--since", markOf(relaunched)]);

  assert.equal(
    readFileSync(briefOf(flow), "utf8"),
    `${BRIEF}- ${TICK_DAY} · queue-1 · use postgres\n- ${TICK_DAY} · queue-2 · drop the cache\n  keep the index\n`,
  );
  assert.equal(
    readFileSync(flow.book, "utf8"),
    `${bookAtReturn}\n${queueDecision(1, "1-2", 2, "running")}\n\n${steeringWorkOrder(3, 1, 2)}\n`,
  );
  assert.equal(readFileSync(queueOf(flow), "utf8"), QUEUE_EMPTY);
  assert.deepEqual(runnableLines(relaunched), ["WO-3 → cto · Steering"]);
  assert.deepEqual(shown(relaunched).slice(2), [
    POSTGRES_APPLIED,
    "applied queue-2 · steer · drop the cache\\nkeep the index",
    NO_DATA_DIR,
  ]);
  assert.deepEqual([checked.status, checked.stdout], [0, "ok\n"]);
});

test("queue is applied in every state", () => {
  const rows: readonly (readonly [string, () => { flow: Flow; call: Partial<Call> }, RegExp])[] = [
    ["no run yet", () => ({ flow: newFlow(step(1)), call: {} }), /^relaunch$/u],
    [
      "waiting with a future reset",
      () => ({ flow: waitingOn(SESSION_A), call: { sessionPid: SESSION_A } }),
      WAIT_LINE,
    ],
    [
      "loop returned idle",
      () => {
        const { flow, mark } = launchedBy(SESSION_A, newFlow(step(1)));
        return { flow, call: { sessionPid: SESSION_A, since: mark, returned: "idle" } };
      },
      /^relaunch$/u,
    ],
    [
      "accepted handover",
      () => {
        const flow = newFlow(HANDOVER_GATE);
        tick(flow);
        appendEntries(flow, HANDOVER_APPROVAL);
        return { flow, call: {} };
      },
      /^relaunch$/u,
    ],
  ];

  for (const [name, prepared, verdictLine] of rows) {
    const { flow, call } = prepared();
    briefed(flow);
    queue(flow, steer(1, "use postgres"));

    const lines = shown(tick(flow, call));

    assert.match(lines[0] ?? "", verdictLine, name);
    assert.deepEqual(lines.slice(-2), [POSTGRES_APPLIED, NO_DATA_DIR], name);
    assert.deepEqual(queueDecisions(flow), ["1-1 · steer 1 · running"], name);
    assert.equal(readFileSync(queueOf(flow), "utf8"), QUEUE_EMPTY, name);
  }
});

test("pause, repeat, resume", () => {
  const flow = briefed(waitingOn(SESSION_A));
  const afterReset = { sessionPid: SESSION_B, now: AFTER_RESET };
  queue(flow, pause(1));

  const paused = tick(flow, { sessionPid: SESSION_A });
  const markerWhilePaused = existsSync(flow.marker);
  const repeated = tick(flow, afterReset);
  queue(flow, steer(2, "use postgres"));
  const filesWithSteer = contents(queueOf(flow), briefOf(flow), flow.book);
  const steered = tick(flow, afterReset);
  const filesAfterSteer = contents(queueOf(flow), briefOf(flow), flow.book);
  queue(flow, steer(2, "use postgres"), resume(3));
  const resumed = tick(flow, afterReset);

  assert.deepEqual(shown(paused), [...PAUSED_SHOWN, "applied queue-1 · pause", NO_DATA_DIR]);
  assert.equal(markerWhilePaused, false);
  assert.deepEqual(shown(repeated), [...PAUSED_SHOWN, NO_DATA_DIR]);
  assert.deepEqual(shown(steered), [...PAUSED_SHOWN, NO_DATA_DIR]);
  assert.deepEqual(filesAfterSteer, filesWithSteer);
  assert.deepEqual(runnableLines(resumed), ["WO-2 → cto · Steering"]);
  assert.deepEqual(shown(resumed).slice(2), [
    "applied queue-2 · steer · use postgres",
    "applied queue-3 · resume",
    NO_DATA_DIR,
  ]);
  assert.deepEqual(queueDecisions(flow), ["1-1 · steer 0 · paused", "2-3 · steer 1 · running"]);

  const undone = newFlow(step(1));
  const bookBefore = readFileSync(undone.book, "utf8");
  queue(undone, pause(1), resume(2));

  const relaunched = shown(tick(undone));

  assert.deepEqual(
    [relaunched[0], ...relaunched.slice(2)],
    ["relaunch", "applied queue-1 · pause", "applied queue-2 · resume", NO_DATA_DIR],
  );
  assert.equal(
    readFileSync(undone.book, "utf8"),
    `${bookBefore}\n${queueDecision(1, "1-2", 0, "running")}\n`,
  );
});

test("killed between the writes", () => {
  const briefAfterWrite = `${BRIEF}- ${TICK_DAY} · queue-1 · use postgres\n- ${TICK_DAY} · queue-2 · drop the cache\n`;
  const application = `\n${queueDecision(1, "1-2", 2, "running")}\n\n${steeringWorkOrder(2, 1, 2)}\n`;
  const rows = [
    ["after the brief", ""],
    ["after the brief and the book", application],
  ] as const;

  for (const [name, bookAlreadyHolds] of rows) {
    const flow = newFlow(step(1));
    const bookBefore = readFileSync(flow.book, "utf8");
    writeFileSync(briefOf(flow), briefAfterWrite);
    writeFileSync(flow.book, bookBefore + bookAlreadyHolds);
    queue(flow, steer(1, "use postgres"), steer(2, "drop the cache"));

    const verdict = tick(flow);

    assert.equal(readFileSync(briefOf(flow), "utf8"), briefAfterWrite, name);
    assert.equal(readFileSync(flow.book, "utf8"), bookBefore + application, name);
    assert.equal(readFileSync(queueOf(flow), "utf8"), QUEUE_EMPTY, name);
    assert.deepEqual(
      shown(verdict).slice(2),
      [POSTGRES_APPLIED, "applied queue-2 · steer · drop the cache", NO_DATA_DIR],
      name,
    );
  }
});

test("book that cannot be written keeps the queue", {
  skip: process.getuid?.() === ROOT_UID,
}, () => {
  const flow = briefed(newFlow(step(1)));
  queue(flow, steer(1, "use postgres"));
  const queued = fileIdentity(queueOf(flow));
  chmodSync(flow.book, READ_ONLY_FILE_MODE);

  assert.throws(() => tick(flow), { code: "EACCES" });

  assert.equal(
    readFileSync(briefOf(flow), "utf8"),
    `${BRIEF}- ${TICK_DAY} · queue-1 · use postgres\n`,
  );
  assert.deepEqual(fileIdentity(queueOf(flow)), queued);
});

test("unreadable queue asks", () => {
  const rows: readonly (readonly [string, (path: string) => void, string])[] = [
    ["corrupt", (path) => writeFileSync(path, "{"), "corrupt"],
    ["link", (path) => symlinkSync(join(dirname(path), "book.md"), path), "ELOOP"],
    ["fifo", (path) => execFileSync("mkfifo", [path]), "not-regular"],
    [
      "over the size cap",
      (path) => writeFileSync(path, " ".repeat(QUEUE_MAX_BYTES + 1)),
      "too-large",
    ],
  ];

  for (const [name, plant, code] of rows) {
    const flow = briefed(newFlow(step(1)));
    plant(queueOf(flow));
    const planted = fileIdentity(queueOf(flow));
    const writable = contents(briefOf(flow), flow.book, flow.state, flow.marker);

    const verdict = tick(flow);

    const sayLine = `say queue unreadable: ${queueOf(flow)} (${code})`;
    assert.deepEqual(shown(verdict), ["ask user", sayLine, NO_DATA_DIR], name);
    assert.deepEqual(fileIdentity(queueOf(flow)), planted, name);
    assert.deepEqual(contents(briefOf(flow), flow.book, flow.state, flow.marker), writable, name);
  }
});

test("unreadable brief asks and keeps the queue", () => {
  const rows: readonly (readonly [string, (path: string) => void, string])[] = [
    ["absent", () => {}, "ENOENT"],
    ["link", (path) => symlinkSync(join(dirname(path), "book.md"), path), "ELOOP"],
    ["not UTF-8", (path) => writeFileSync(path, Buffer.from([0xff])), "not-utf8"],
  ];

  for (const [name, plant, code] of rows) {
    const flow = newFlow(step(1));
    plant(briefOf(flow));
    queue(flow, steer(1, "use postgres"));
    const queued = fileIdentity(queueOf(flow));
    const bookBefore = readFileSync(flow.book, "utf8");

    const verdict = tick(flow);

    const sayLine = `say brief unreadable: ${briefOf(flow)} (${code})`;
    assert.deepEqual(shown(verdict), ["ask user", sayLine, NO_DATA_DIR], name);
    assert.deepEqual(fileIdentity(queueOf(flow)), queued, name);
    assert.equal(readFileSync(flow.book, "utf8"), bookBefore, name);
  }

  const unbriefed = newFlow(step(1));
  queue(unbriefed, pause(1));

  const paused = tick(unbriefed);

  assert.deepEqual(shown(paused), [...PAUSED_SHOWN, "applied queue-1 · pause", NO_DATA_DIR]);
  assert.equal(existsSync(briefOf(unbriefed)), false);
});

test("steering that would fill the brief past its cap asks", () => {
  const steering = `- ${TICK_DAY} · queue-1 · use postgres\n`;
  const fullBrief = `${"x".repeat(BRIEF_MAX_BYTES - Buffer.byteLength(steering) - 1)}\n`;
  const briefedWith = (brief: string): Flow => {
    const flow = newFlow(step(1));
    writeFileSync(briefOf(flow), brief);
    queue(flow, steer(1, "use postgres"));
    return flow;
  };
  const fitting = briefedWith(fullBrief);
  const overflowing = briefedWith(`x${fullBrief}`);
  const files = [queueOf(overflowing), briefOf(overflowing), overflowing.book];
  const identities = files.map(fileIdentity);

  const applied = shown(tick(fitting));
  const asked = shown(tick(overflowing));

  assert.deepEqual(applied.slice(2), [POSTGRES_APPLIED, NO_DATA_DIR]);
  assert.equal(statSync(briefOf(fitting)).size, BRIEF_MAX_BYTES);
  assert.deepEqual(asked, [
    "ask user",
    `say brief too large for the waiting steering: ${briefOf(overflowing)} (over ${BRIEF_MAX_BYTES} bytes)`,
    NO_DATA_DIR,
  ]);
  assert.deepEqual(files.map(fileIdentity), identities);
});

test("tick that writes refreshes the status file", () => {
  const steered = briefed(newFlow(step(1)));
  queue(steered, steer(1, "use postgres"));
  tick(steered);
  const applied = readFileSync(statusOf(steered), "utf8");

  assert.ok(applied.includes(`\nWritten ${TICK_STAMP}\n`), applied);
  assert.ok(applied.includes("\nQueued 0\n"), applied);
  assert.ok(applied.includes("\n- WO-2 → cto · Steering\n"), applied);

  rmSync(statusOf(steered));
  queue(steered, steer(1, "use postgres"));
  tick(steered);

  assert.equal(readFileSync(statusOf(steered), "utf8"), applied);

  const stalled = stalledFlow();
  tick(stalled);
  const diagnosed = readFileSync(statusOf(stalled), "utf8");

  assert.ok(diagnosed.includes("\n- WO-4 → cto · Stalled flow\n"), diagnosed);
});

test("status file that cannot be written never fails the tick", () => {
  const flow = briefed(newFlow(step(1)));
  queue(flow, steer(1, "use postgres"));
  mkdirSync(statusOf(flow));

  const verdict = tick(flow);

  assert.deepEqual([verdict.exit, verdict.errLines], [0, ["status.md not written (EISDIR)"]]);
  assert.equal(verdict.lines[0], "relaunch");
  assert.deepEqual(queueDecisions(flow), ["1-1 · steer 1 · running"]);
});

test("forged queue decision drops neither steering nor pause", () => {
  const flow = briefed(newFlow(step(1), step(2)));
  const since = markOf(tick(flow));
  const honestBook = readFileSync(flow.book, "utf8");
  queue(flow, steer(1, "use postgres"), pause(2));
  appendEntries(flow, queueDecision(1, "1-9", 0, "running"));
  const queued = fileIdentity(queueOf(flow));
  const forgedBook = readFileSync(flow.book, "utf8");

  const asked = tick(flow, { since, returned: "queue" });

  assert.deepEqual(shown(asked), [
    "ask user",
    "say DEC-1 does not match the entries waiting in queue.json: remove DEC-1 to apply them",
    NO_DATA_DIR,
  ]);
  assert.equal(
    readFileSync(briefOf(flow), "utf8"),
    `${BRIEF}- ${TICK_DAY} · queue-1 · use postgres\n`,
  );
  assert.deepEqual(fileIdentity(queueOf(flow)), queued);
  assert.equal(readFileSync(flow.book, "utf8"), forgedBook);

  writeFileSync(flow.book, honestBook);
  const paused = tick(flow);

  assert.deepEqual(shown(paused), [
    ...PAUSED_SHOWN,
    POSTGRES_APPLIED,
    "applied queue-2 · pause",
    NO_DATA_DIR,
  ]);
});

function pausedByUser(...entries: readonly string[]): Flow {
  const flow = briefed(newFlow(...entries));
  queue(flow, pause(1));
  assert.deepEqual(shown(tick(flow)), [...PAUSED_SHOWN, "applied queue-1 · pause", NO_DATA_DIR]);
  return flow;
}

function pauseKept(number: number, through: number, liftedBy: string): string {
  return entry(
    `DEC-${number} · ${TICK_STAMP} · flow · Pause kept`,
    `Decision: queue ${through}-${through} · steer 0 · paused`,
    `Why: ${liftedBy} ended the pause, no resume in queue.json`,
    "By: flow",
    "Answers: none",
  );
}

function pauseKeptShown(liftedBy: string): readonly string[] {
  const applied = `applied pause again · ${liftedBy} ended the pause without a resume from you`;
  return [...PAUSED_SHOWN, applied, NO_DATA_DIR];
}

function changeState(flow: Flow, change: Record<string, unknown>): void {
  writeFileSync(flow.state, `${JSON.stringify({ ...storedState(flow), ...change })}\n`);
}

function resumeFromQueueScript(flow: Flow): void {
  const resumed = runNode(QUEUE_SCRIPT, ["resume", flow.book]);
  assert.deepEqual([resumed.status, resumed.stderr], [0, ""]);
}

function assertPauseKept(flow: Flow, kept: string, liftedBy: string, name: string): void {
  const liftedBook = readFileSync(flow.book, "utf8");

  const asked = tick(flow);
  const repeated = tick(flow);

  assert.deepEqual(shown(asked), pauseKeptShown(liftedBy), name);
  assert.equal(readFileSync(flow.book, "utf8"), `${liftedBook}\n${kept}\n`, name);
  assert.equal(shown(repeated)[0], "ask user", name);
  assert.ok(shown(repeated).includes("paused"), name);
  assertValidBook(flow, name);
}

function killedAfterPausingAgain(flow: Flow): void {
  queue(flow, resume(2), pause(3));
  tick(flow);
  queue(flow, resume(2), pause(3));
}

test("pause ends only with a resume from the queue", () => {
  const rows: readonly (readonly [string, (flow: Flow) => void, string, string])[] = [
    [
      "forged running entry",
      (flow) => appendEntries(flow, queueDecision(2, "2-2", 0, "running")),
      pauseKept(3, 2, "DEC-2"),
      "DEC-2",
    ],
    [
      "pause entry deleted",
      (flow) => writeFileSync(flow.book, `${HEADER}\n${step(1)}\n`),
      pauseKept(1, 1, "the book"),
      "the book",
    ],
    [
      "resume a kill left behind an applied pause",
      (flow) => {
        killedAfterPausingAgain(flow);
        appendEntries(flow, queueDecision(3, "4-4", 0, "running"));
      },
      pauseKept(4, 4, "DEC-3"),
      "DEC-3",
    ],
    [
      "resume a kill left behind, forged number below it",
      (flow) => {
        killedAfterPausingAgain(flow);
        appendEntries(flow, queueDecision(3, "1-1", 0, "running"));
      },
      pauseKept(4, 3, "DEC-3"),
      "DEC-3",
    ],
    [
      "pause a kill left out of the state",
      (flow) => {
        queue(flow, pause(1));
        changeState(flow, { pausedThrough: null });
        appendEntries(flow, queueDecision(2, "2-2", 0, "running"));
      },
      pauseKept(3, 2, "DEC-2"),
      "DEC-2",
    ],
  ];

  for (const [name, lift, kept, liftedBy] of rows) {
    const flow = pausedByUser(step(1));
    lift(flow);

    assertPauseKept(flow, kept, liftedBy, name);
    resumeFromQueueScript(flow);
    const resumed = tick(flow);

    assert.equal(shown(resumed)[0], "relaunch", name);
    assert.equal(storedState(flow).pausedThrough, null, name);
  }
});

test("steering behind a lifted pause waits for the resume", () => {
  const forged = queueDecision(1, "1-1", 0, "running");
  const honestPause = queueDecision(1, "1-5", 0, "paused");
  const rows: readonly (readonly [string, readonly string[], string, string])[] = [
    [
      "forged entry after the pause",
      [honestPause, forged.replace("DEC-1", "DEC-2")],
      pauseKept(3, 5, "DEC-2"),
      "DEC-2",
    ],
    ["forged entry in place of the pause", [forged], pauseKept(2, 5, "DEC-1"), "DEC-1"],
  ];

  for (const [name, decisions, kept, liftedBy] of rows) {
    const flow = briefed(newFlow(step(1), honestPause));
    tick(flow);
    writeFileSync(flow.book, `${HEADER}\n${[step(1), ...decisions].join("\n\n")}\n`);
    const steered = runNode(QUEUE_SCRIPT, ["steer", flow.book], { input: "use postgres\n" });
    const waiting = contents(queueOf(flow), briefOf(flow));

    assert.match(steered.stdout, /^queued 6 · steer · /u, name);
    assertPauseKept(flow, kept, liftedBy, name);
    assert.deepEqual(contents(queueOf(flow), briefOf(flow)), waiting, name);
    resumeFromQueueScript(flow);
    const resumed = tick(flow);

    assert.deepEqual(
      shown(resumed).slice(2),
      ["applied queue-6 · steer · use postgres", "applied queue-7 · resume", NO_DATA_DIR],
      name,
    );
    assert.deepEqual(runnableLines(resumed), ["WO-2 → cto · Steering"], name);
  }
});

test("steering behind entries a kill left stays out of the brief while the pause is kept", () => {
  const flow = pausedByUser(step(1));
  killedAfterPausingAgain(flow);
  queue(flow, resume(2), pause(3), steer(4, "use postgres"));
  appendEntries(flow, queueDecision(3, "1-1", 0, "running"));
  const waiting = contents(queueOf(flow), briefOf(flow));

  const kept = tick(flow);

  assert.deepEqual(shown(kept), pauseKeptShown("DEC-3"));
  assert.deepEqual(contents(queueOf(flow), briefOf(flow)), waiting);
});

test("resume killed between the writes is applied once", () => {
  const applied = queueDecision(2, "2-2", 0, "running");
  const rows: readonly (readonly [string, (flow: Flow) => void])[] = [
    ["after the book", (flow) => queue(flow, resume(2))],
    [
      "after the state",
      (flow) => {
        queue(flow, resume(2));
        changeState(flow, { pausedThrough: null });
      },
    ],
    [
      "after the queue",
      (flow) => {
        queue(flow);
        changeState(flow, { pausedThrough: null });
      },
    ],
  ];

  for (const [name, plant] of rows) {
    const flow = pausedByUser(step(1));
    appendEntries(flow, applied);
    plant(flow);

    const verdicts = [tick(flow), tick(flow)];

    assert.deepEqual(
      verdicts.map((verdict) => shown(verdict)[0]),
      ["relaunch", "relaunch"],
      name,
    );
    assert.deepEqual(
      queueDecisions(flow),
      ["1-1 · steer 0 · paused", "2-2 · steer 0 · running"],
      name,
    );
    assert.equal(readFileSync(queueOf(flow), "utf8"), QUEUE_EMPTY, name);
    assert.equal(storedState(flow).pausedThrough, null, name);
  }
});

test("resume before a refused plan ends the pause and keeps the take-over", () => {
  const flow = pausedByUser(BASELINE);
  changeState(flow, { phase: "waiting", waitUntil: RESET_SECONDS, session: SESSION_A });
  queue(flow, resume(2));

  const refused = tick(flow, { sessionPid: SESSION_B, takeOver: SESSION_A });
  const { session, pausedThrough } = storedState(flow);
  const repeated = tick(flow, { sessionPid: SESSION_B });

  const planLine = "say plan of record: plan of record plan.md not found";
  assert.deepEqual(shown(refused), ["ask user", planLine, "applied queue-2 · resume", NO_DATA_DIR]);
  assert.deepEqual([session, pausedThrough], [SESSION_B, null]);
  assert.deepEqual(shown(repeated), ["ask user", planLine, NO_DATA_DIR]);
});

test("run stop keeps the recorded pause", () => {
  const flow = briefed(newFlow(step(1)));
  const since = markOf(tick(flow));
  changeState(flow, { pausedThrough: 1 });
  appendEntries(flow, DISPATCHER_NOTE, queueDecision(2, "2-2", 0, "running"));

  const stopped = tick(flow, { since, returned: "queue" });

  assert.deepEqual(shown(stopped), ["ask user", DISPATCHER_RUN_LINE, NO_DATA_DIR]);
  assert.equal(storedState(flow).pausedThrough, 1);
});

test("book written before the pause is kept leaves the state alone", () => {
  const flow = pausedByUser(step(1));
  changeState(flow, { phase: "waiting", waitUntil: RESET_SECONDS, session: SESSION_A });
  appendEntries(flow, queueDecision(2, "2-2", 0, "running"));
  const stateBefore = fileIdentity(flow.state);
  let written = false;
  const processExists = (pid: number): boolean => {
    if (!written) appendEntries(flow, step(2));
    written = true;
    return pid !== SESSION_A;
  };

  const refused = tick(flow, { sessionPid: SESSION_B, processExists });
  const stateAfter = fileIdentity(flow.state);
  const kept = tick(flow, { sessionPid: SESSION_B, processExists });

  assert.deepEqual(shown(refused), [
    "ask user",
    `say book changed during the tick: ${flow.book}`,
    NO_DATA_DIR,
  ]);
  assert.deepEqual(stateAfter, stateBefore);
  assert.deepEqual(shown(kept), pauseKeptShown("DEC-2"));
});

test("book written during the tick is refused and the entry stays flagged", () => {
  const rows: readonly (readonly [string, string, () => { flow: Flow; since: string }])[] = [
    [
      "before the queue is applied",
      "DEC-1",
      () => {
        const { flow, mark } = launchedBy(SESSION_A);
        queue(briefed(flow), steer(1, "use postgres"));
        return { flow, since: mark };
      },
    ],
    [
      "before the diagnostic",
      "DEC-3",
      () => {
        const flow = stalledFlow();
        const stalledBook = readFileSync(flow.book, "utf8");
        const [runningBook = ""] = stalledBook.split("\n## DONE-2 ");
        writeFileSync(flow.book, runningBook);
        const { mark } = launchedBy(SESSION_A, flow);
        writeFileSync(flow.book, stalledBook);
        return { flow, since: mark };
      },
    ],
  ];

  for (const [name, note, prepared] of rows) {
    const { flow, since } = prepared();
    const bookBefore = readFileSync(flow.book, "utf8");
    const forged = DISPATCHER_NOTE.replace("DEC-1", note);
    const flagged = `say ${note}: dispatcher entry written during an agent run`;
    const queuedBefore = contents(queueOf(flow));
    let written = false;
    const processExists = (pid: number): boolean => {
      if (!written) appendEntries(flow, forged);
      written = true;
      return pid !== SESSION_A;
    };

    const refused = tick(flow, {
      sessionPid: SESSION_B,
      processExists,
      since,
      returned: "stage",
    });
    const repeated = tick(flow, { sessionPid: SESSION_B, processExists });

    assert.deepEqual(
      shown(refused),
      ["ask user", `say book changed during the tick: ${flow.book}`, flagged, NO_DATA_DIR],
      name,
    );
    assert.deepEqual(shown(repeated), ["ask user", flagged, NO_DATA_DIR], name);
    assert.equal(readFileSync(flow.book, "utf8"), `${bookBefore}\n${forged}\n`, name);
    assert.deepEqual(contents(queueOf(flow)), queuedBefore, name);
    assert.equal(existsSync(flow.marker), false, name);
  }
});

test("broken book takes the steering, then gets fixed", () => {
  const broken = briefed(newFlow(step(1), step(2), DONE_WITHOUT_EVIDENCE));
  const brokenBook = readFileSync(broken.book, "utf8");
  queue(broken, steer(1, "use postgres"));

  const fixing = tick(broken);

  assert.equal(launchOf(fixing).fix, `engineer: ${MISSING_EVIDENCE}`);
  assert.equal(
    readFileSync(broken.book, "utf8"),
    `${brokenBook}\n${queueDecision(1, "1-1", 1, "running")}\n\n${steeringWorkOrder(3, 1, 1)}\n`,
  );
  assert.deepEqual(shown(fixing).slice(2), [POSTGRES_APPLIED, NO_DATA_DIR]);

  const stops: readonly (readonly [string, () => { flow: Flow; call: Partial<Call> }])[] = [
    ["run stop standing", () => ({ flow: standingRunStop(SESSION_A), call: {} })],
    [
      "dispatcher entry in the returned run",
      () => {
        const { flow, mark } = launchedBy(SESSION_A, newFlow(step(1)));
        appendEntries(flow, DISPATCHER_NOTE);
        return { flow, call: { since: mark, returned: "queue" } };
      },
    ],
  ];
  for (const [name, prepared] of stops) {
    const { flow, call } = prepared();
    briefed(flow);
    queue(flow, steer(1, "use postgres"));
    const kept = [fileIdentity(queueOf(flow)), contents(briefOf(flow), flow.book)];

    const stopped = tick(flow, { ...call, sessionPid: SESSION_A });

    assert.deepEqual(shown(stopped), ["ask user", DISPATCHER_RUN_LINE, NO_DATA_DIR], name);
    assert.deepEqual([fileIdentity(queueOf(flow)), contents(briefOf(flow), flow.book)], kept, name);
  }
});

test("misnumbered book takes the steering, then gets fixed", () => {
  const steeredBookBy = (author: string): { flow: Flow; bookBefore: string } => {
    const flow = briefed(newFlow(step(1), step(3).replace("planner", author)));
    const bookBefore = readFileSync(flow.book, "utf8");
    queue(flow, steer(1, "use postgres"));
    return { flow, bookBefore };
  };
  const application = `\n${queueDecision(1, "1-1", 1, "running")}\n\n${steeringWorkOrder(4, 1, 1)}\n`;
  const tail = "line 20: WO-4 (flow) expected WO-3";
  const byRole = steeredBookBy("planner");
  const byDispatcher = steeredBookBy("dispatcher");

  const fixing = tick(byRole.flow);
  const asked = tick(byDispatcher.flow);

  assert.equal(
    launchOf(fixing).fix,
    `planner: line 9: WO-3 (planner) expected WO-2\nplanner: ${tail}`,
  );
  assert.deepEqual(shown(fixing).slice(2), [POSTGRES_APPLIED, NO_DATA_DIR]);
  assert.deepEqual(shown(asked), [
    "ask user",
    "say line 9: WO-3 (dispatcher) expected WO-2",
    `say ${tail}`,
    POSTGRES_APPLIED,
    NO_DATA_DIR,
  ]);
  for (const { flow, bookBefore } of [byRole, byDispatcher]) {
    assert.equal(readFileSync(flow.book, "utf8"), bookBefore + application);
    assert.equal(readFileSync(queueOf(flow), "utf8"), QUEUE_EMPTY);
  }
});

test("refused plan still shows applied lines", () => {
  const flow = briefed(newFlow(BASELINE));
  queue(flow, steer(1, "use postgres"));

  const verdict = tick(flow);

  assert.deepEqual(shown(verdict), [
    "ask user",
    "say plan of record: plan of record plan.md not found",
    POSTGRES_APPLIED,
    NO_DATA_DIR,
  ]);
  assert.equal(readFileSync(queueOf(flow), "utf8"), QUEUE_EMPTY);
});

test("paused flow with a refused plan still says paused", () => {
  const flow = newFlow(BASELINE);
  queue(flow, pause(1));

  const paused = tick(flow);

  assert.deepEqual(shown(paused), [...PAUSED_SHOWN, "applied queue-1 · pause", NO_DATA_DIR]);
  assert.equal(storedState(flow).phase, "asked");
});

test("applied text stays on one line", () => {
  const flow = briefed(newFlow(step(1)));
  queue(flow, steer(1, "first\nsecond\u202Ethird"));

  const lines = shown(tick(flow));

  assert.deepEqual(
    [lines.length, lines[0], ...lines.slice(2)],
    [4, "relaunch", "applied queue-1 · steer · first\\nsecond\\u202ethird", NO_DATA_DIR],
  );
});

test("ended or same session relaunches", () => {
  const ended = launchedBy(SESSION_A).flow;
  const cleared = launchedBy(SESSION_A).flow;

  const afterEnd = tick(ended, { sessionPid: SESSION_B, processExists: live(SESSION_B) });
  const sameSession = tick(cleared, { sessionPid: SESSION_A });

  assert.equal(shown(afterEnd)[0], "relaunch");
  assert.equal(storedState(ended).session, SESSION_B);
  assert.equal(shown(sameSession)[0], "relaunch");
});

test("after a wait one session relaunches", () => {
  const holderFirst = waitingOn(SESSION_A);
  const otherFirst = waitingOn(SESSION_A);
  const afterReset = { now: AFTER_RESET, processExists: ALL_LIVE };

  const resumed = tick(holderFirst, { ...afterReset, sessionPid: SESSION_A });
  const late = tick(holderFirst, { ...afterReset, sessionPid: SESSION_B });
  const filesBefore = flowFiles(otherFirst);
  const early = tick(otherFirst, { ...afterReset, sessionPid: SESSION_B });

  assert.equal(shown(resumed)[0], "relaunch");
  assert.deepEqual(shown(late), heldLines(SESSION_A));
  assert.deepEqual(shown(early), heldLines(SESSION_A));
  assert.deepEqual(flowFiles(otherFirst), filesBefore);
});

test("take-over moves the flow", () => {
  const moved = launchedBy(SESSION_A).flow;
  const heldByThird = launchedBy(SESSION_C).flow;
  const unstarted = newFlow(step(1));

  const takenOver = tick(moved, { sessionPid: SESSION_B, takeOver: SESSION_A });
  const formerHolder = tick(moved, { sessionPid: SESSION_A, processExists: ALL_LIVE });
  const filesBefore = flowFiles(heldByThird);
  const wrongHolder = tick(heldByThird, {
    sessionPid: SESSION_B,
    takeOver: SESSION_A,
    processExists: ALL_LIVE,
  });
  const filesAfter = flowFiles(heldByThird);
  const fresh = tick(unstarted, { sessionPid: SESSION_B, takeOver: SESSION_A });

  assert.equal(shown(takenOver)[0], "relaunch");
  assert.equal(storedState(moved).session, SESSION_B);
  assert.deepEqual(shown(formerHolder), heldLines(SESSION_B));
  assert.deepEqual(shown(wrongHolder), heldLines(SESSION_C));
  assert.deepEqual(filesAfter, filesBefore);
  assert.equal(shown(fresh)[0], "relaunch");
});

test("take-over holds through a shell ask", () => {
  const flow = standingRunStop(SESSION_A);
  const stateBefore = storedState(flow);

  const takenOver = tick(flow, { sessionPid: SESSION_B, takeOver: SESSION_A });
  const stateAfterTakeOver = storedState(flow);
  rmSync(flow.runStop);
  const decided = tick(flow, { sessionPid: SESSION_B });
  const formerHolder = tick(flow, { sessionPid: SESSION_A, processExists: ALL_LIVE });

  assert.deepEqual(shown(takenOver), ["ask user", DISPATCHER_RUN_LINE, NO_DATA_DIR]);
  assert.deepEqual(stateAfterTakeOver, { ...stateBefore, session: SESSION_B });
  assert.equal(shown(decided)[0], "relaunch");
  assert.deepEqual(shown(formerHolder), heldLines(SESSION_B));
});

test("hidden processes ask once", () => {
  const flow = launchedBy(SESSION_A).flow;
  const fromRestartedSession = { sessionPid: SESSION_B, processExists: live() };

  const asked = tick(flow, fromRestartedSession);
  const takenOver = tick(flow, { ...fromRestartedSession, takeOver: SESSION_A });
  const next = tick(flow, fromRestartedSession);

  assert.deepEqual(shown(asked), heldLines(SESSION_A, HOLDER_UNSEEN));
  assert.equal(shown(takenOver)[0], "relaunch");
  assert.equal(shown(next)[0], "relaunch");
});

test("low pid in a sandbox namespace never reads as gone", () => {
  const namespaceSession = 1;
  const holder = 40;
  const flow = launchedBy(holder).flow;
  const tickWithPid = (tickPid: number): Verdict =>
    tick(flow, { sessionPid: namespaceSession, tickPid, processExists: live(namespaceSession) });

  const lowPid = tickWithPid(5);
  const underFloor = tickWithPid(299);
  const atFloor = tickWithPid(300);

  assert.deepEqual(shown(lowPid), heldLines(holder, HOLDER_UNSEEN));
  assert.deepEqual(shown(underFloor), heldLines(holder, HOLDER_UNSEEN));
  assert.equal(shown(atFloor)[0], "relaunch");
});

test("tick state of an earlier build is readable", () => {
  const flow = launchedBy(SESSION_A).flow;
  const earlierBuild = Object.fromEntries(
    Object.entries(storedState(flow)).filter(([key]) => key !== "session"),
  );
  writeFileSync(flow.state, `${JSON.stringify(earlierBuild)}\n`);

  const verdict = tick(flow, { sessionPid: SESSION_B });

  assert.equal(shown(verdict)[0], "relaunch");
  assert.equal(storedState(flow).session, SESSION_B);
});

test("two ticks at once launch once", async () => {
  const flow = newFlow(step(1));
  const tickFrom = (sessionPid: number) =>
    execFileAsync(process.execPath, [TICK_SCRIPT, flow.book], {
      env: { ...process.env, [SESSION_PID_ENV]: String(sessionPid) },
      timeout: CHILD_TICK_TIMEOUT_MS,
    });

  const ticks = await Promise.all([tickFrom(process.pid), tickFrom(process.ppid)]);

  const verdicts = ticks.map(({ stdout }) => stdout.split("\n", 1)[0]).sort();
  assert.deepEqual(verdicts, ["ask user", "relaunch"]);
});

test("marker takes the session id from the environment", () => {
  const rows = [
    { inEnvironment: SESSION_ID, written: SESSION_ID },
    { inEnvironment: "not-a-session-id", written: null },
  ];
  for (const { inEnvironment, written } of rows) {
    const flow = newFlow(step(1));

    const ticked = runNode(TICK_SCRIPT, [flow.book], {
      env: { ...withoutSessionPid(process.env), [SESSION_ID_ENV]: inEnvironment },
    });

    assert.equal(ticked.status, 0, ticked.stderr);
    assert.equal(JSON.parse(readFileSync(flow.marker, "utf8")).sessionId, written, inEnvironment);
  }
});

function systemError(code: string): Error {
  return Object.assign(new Error(`kill ${code}`), { code, syscall: "kill" });
}

test("process lookup", () => {
  const signals: unknown[] = [];
  const realKill = (pid: number, signal: 0): void => {
    signals.push(signal);
    process.kill(pid, signal);
  };
  const killFailing =
    (code: string) =>
    (_pid: number, signal: 0): never => {
      signals.push(signal);
      throw systemError(code);
    };
  const exitedPid = spawnSync(process.execPath, ["--eval", ""]).pid;

  assert.equal(processExists(process.pid, realKill), true);
  assert.equal(processExists(exitedPid, realKill), false);
  assert.equal(processExists(SESSION_A, killFailing("EPERM")), true);
  assert.throws(() => processExists(SESSION_A, killFailing("EINVAL")), { code: "EINVAL" });
  assert.deepEqual(signals, [0, 0, 0, 0]);
  for (const processGroup of [0, -1, -SESSION_A]) {
    assert.throws(() => processExists(processGroup, realKill), RangeError);
  }
  assert.equal(signals.length, 4);
});

function runTickScript(
  args: readonly string[],
  input?: string,
): { status: number | null; stdout: string; stderr: string } {
  return runNode(TICK_SCRIPT, args, { env: withoutSessionPid(process.env), input });
}

test("refusals exit 2", () => {
  const flow = newFlow(step(1));
  const outside = join(flow.root, "book.md");
  writeFileSync(outside, readFileSync(flow.book));
  const missing = join(flow.root, ".agent-docs", "y", "book.md");
  mkdirSync(dirname(missing));
  const mark = wholeBookMark(flow);
  const rows = [
    ["book outside a flow dir", [outside]],
    ["missing book", [missing]],
    ["unknown run stop", [flow.book, "--since", mark, "--returned", "nope"]],
    ["mark without a returned run", [flow.book, "--since", mark]],
    ["bad mark", [flow.book, "--since", "12:xyz", "--returned", "idle"]],
    ["take-over of pid 0", [flow.book, "--take-over", "0"]],
    ["take-over of no pid", [flow.book, "--take-over", "abc"]],
  ] as const;
  const treeBefore = tree(flow.root);

  for (const [name, args] of rows) {
    const { status, stdout, stderr } = runTickScript(args);

    assert.deepEqual([status, stdout, stderr.trimEnd().split("\n").length], [2, "", 1], name);
    assert.notEqual(stderr.trim(), "", name);
    assert.deepEqual(tree(flow.root), treeBefore, name);
  }
});

test("entry reads the failure text from stdin", () => {
  const flow = newFlow(step(1));
  const mark = markOf(tick(flow));

  const { status, stdout } = runTickScript(
    [flow.book, "--since", mark, "--returned", "error"],
    "agent crashed\n",
  );

  assert.deepEqual(
    [status, stdout.split("\n").slice(0, 3)],
    [0, ["ask user", "say run error · failure text:", "say agent crashed"]],
  );
});
