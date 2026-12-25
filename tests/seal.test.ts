import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import fs, {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { mock, test } from "node:test";
import { promisify } from "node:util";
import { loadBook, sealBook } from "../skills/agentic-team-flow/scripts/book_files.ts";
import { main as bookMain } from "../skills/agentic-team-flow/scripts/book_shell.ts";
import { recordDeferred } from "../skills/agentic-team-flow/scripts/deferred_shell.ts";
import { appendDraft } from "../skills/agentic-team-flow/scripts/flow_shell.ts";
import { memoryIo, runNode, tempDir } from "./support.ts";
import {
  appendEntries,
  type Call,
  entry,
  type Flow,
  flowWith,
  launchOf,
  markOf,
  returnedFrom,
  runnableLines,
  runTick,
  SKILL_DIR,
  shown,
  TICK_SCRIPT,
  type Verdict,
  withoutSessionPid,
} from "./tick_support.ts";

const SEALED_LINE = /^Sealed book-M1\.md · 7 entries · ([0-9a-f]{16})$/mu;
const KEPT_WORK_ORDER_BLOCK = /^## WO-2 · .*?\n\n/msu;
const PARALLEL_APPENDS = 20;
const execFileAsync = promisify(execFile);
const KILL_FIXTURE = join(import.meta.dirname, "fixtures", "kill_at.ts");
const FS_CALL_COUNTS = /^fs calls (\{.*\})$/mu;
const SEAL_STEP_CALLS = 8;
const CHILD_TIMEOUT_MS = 60_000;
const SEALED_MAX_BYTES = 4_194_304;
const READ_ONLY_DIR_MODE = 0o500;
const OWNER_DIR_MODE = 0o700;
const RUNS_AS_ROOT = process.getuid?.() === 0;

function restoreFs(): void {
  mock.restoreAll();
  syncBuiltinESMExports();
}

const NOW = new Date(2026, 9, 2, 12, 0);
const MS_PER_SECOND = 1_000;
const NOW_SECONDS = NOW.getTime() / MS_PER_SECOND;
const HOUR_SECONDS = 3_600;
const HOLDING_SESSION = 5_001;
const OTHER_SESSION = 5_002;
const HEADER = "# Book — seal\nSlug seal-demo · Branch main · Base abc1234 · Started 2026-10-01\n";
const ENTRY_ID = /^## (\S+) /gmu;
const BOOK_FILE = /^book/u;
const PERMISSION_BITS = 0o777;
const FIRST_PART = "book-M1.md";
const FIRST_MILESTONE = [
  entry(
    "WO-1 · 2026-10-01 10:00 · dispatcher → architect · Design M1",
    "Read: brief.md",
    "Do: design",
    "Done when: design written",
  ),
  entry(
    "DONE-1 · 2026-10-01 10:10 · architect · Design written",
    "Closes: WO-1",
    "Result: design",
    "Evidence: technical-design-M1.md §Summary",
    "Next: none",
  ),
  entry(
    "WO-2 · 2026-10-01 10:20 · architect → engineer · Long task",
    "Read: brief.md",
    "Do: build",
    "Done when: built",
  ),
  entry(
    "Q-1 · 2026-10-01 10:30 · engineer → cto · Storage detail",
    "Blocks: WO-2",
    "Ask: which store",
    "Options: A / B",
    "Recommend: A",
  ),
  entry(
    "DEC-1 · 2026-10-01 10:40 · flow · Queue applied",
    "Decision: queue 1-1 · steer 0 · paused",
    "Why: queue.json",
    "By: flow",
    "Answers: none",
  ),
  entry(
    "DEC-2 · 2026-10-01 10:50 · flow · Queue applied",
    "Decision: queue 2-2 · steer 0 · running",
    "Why: queue.json",
    "By: flow",
    "Answers: none",
  ),
  entry(
    "WO-3 · 2026-10-01 11:00 · planner → user · Approve plan M1",
    "Read: plan-M1.md",
    "Do: approve → git-manager · amend → planner",
    "Done when: plan approved or amended",
  ),
  entry(
    "DEC-3 · 2026-10-01 11:10 · dispatcher · Plan M1 approved",
    "Decision: approved",
    "Why: gate read",
    "By: user",
    "Answers: WO-3",
  ),
  entry(
    "WO-4 · 2026-10-01 11:20 · flow → compliance-auditor · Audit M1",
    "Read: prd-M1.md",
    "Do: audit",
    "Done when: audit written",
  ),
  entry(
    "DONE-2 · 2026-10-01 11:30 · compliance-auditor · Audit M1 clean",
    "Closes: WO-4",
    "Result: critical none · moderate none · minor 0",
    "Evidence: compliance-audit-M1.md §Summary",
    "Next: WO-5",
  ),
];
const SECOND_DESIGN = entry(
  "WO-5 · 2026-10-01 11:40 · compliance-auditor → product-analyst · PRD M2",
  "Read: roadmap.md",
  "Do: prd-M2.md",
  "Done when: prd written",
  "After: WO-1",
);
const AUDIT_DONE_WITHOUT_EVIDENCE = entry(
  "DONE-2 · 2026-10-01 11:30 · compliance-auditor · Audit M1 clean",
  "Closes: WO-4",
  "Result: critical none · moderate none · minor 0",
  "Next: WO-5",
);
const SEALED_WITH_FIRST = ["WO-1", "DONE-1", "DEC-1", "WO-3", "DEC-3", "WO-4", "DONE-2"];
const LIVE_AFTER_FIRST = ["WO-2", "Q-1", "DEC-2", "WO-5"];

interface Answer {
  readonly exit: number;
  readonly out: readonly string[];
  readonly err: readonly string[];
}

function firstMilestoneAudited(): Flow {
  const flow = flowWith(HEADER, [...FIRST_MILESTONE, SECOND_DESIGN]);
  writeFileSync(join(flow.dir, "brief.md"), "# Brief\n");
  recordDeferred(flow.dir, {
    command: "rm -rf build",
    cwd: flow.dir,
    role: "engineer",
    workOrder: "WO-2",
    at: NOW_SECONDS,
  });
  return flow;
}

function book(flow: Flow, command: string, ...rest: readonly string[]): Answer {
  const { io, outLines, errLines } = memoryIo(NOW);
  const exit = bookMain([command, flow.book, ...rest], io);
  return { exit, out: outLines, err: errLines };
}

function answers(flow: Flow): Readonly<Record<string, Answer | string>> {
  return {
    check: book(flow, "check"),
    next: book(flow, "next", "--mark"),
    status: book(flow, "status"),
    ids: book(flow, "ids"),
    sealedEntry: book(flow, "show", "WO-1"),
    liveEntry: book(flow, "show", "WO-5"),
    directive: book(flow, "directive", "user", "keep the store"),
    statusFile: readFileSync(join(flow.dir, "status.md"), "utf8"),
  };
}

function idsIn(path: string): readonly string[] {
  return Array.from(readFileSync(path, "utf8").matchAll(ENTRY_ID), ([, id]) => id ?? "");
}

function modeOf(path: string): number {
  return statSync(path).mode & PERMISSION_BITS;
}

function bookFiles(flow: Flow): readonly string[] {
  return readdirSync(flow.dir)
    .filter((name) => BOOK_FILE.test(name))
    .sort();
}

function auditRunning(): Flow {
  return flowWith(HEADER, FIRST_MILESTONE.slice(0, -1));
}

function finishAudit(flow: Flow): void {
  appendEntries(flow, ...FIRST_MILESTONE.slice(-1), SECOND_DESIGN);
}

function dataDirNearLimit(): string {
  const data = tempDir();
  const fiveHour = { usedPercent: 90, resetsAt: NOW_SECONDS + HOUR_SECONDS };
  const usage = { fiveHour, sevenDay: null, writtenAt: NOW_SECONDS - 30 };
  writeFileSync(join(data, "usage.json"), JSON.stringify(usage));
  return data;
}

function tick(flow: Flow, call: Partial<Call> = {}): Verdict {
  return runTick(flow, { now: NOW, ...call });
}

test("seal needs an idle flow and the holding session", () => {
  const rows: readonly (readonly [string, () => readonly [Flow, Partial<Call>], RegExp])[] = [
    [
      "run still live",
      () => {
        const flow = auditRunning();
        tick(flow);
        finishAudit(flow);
        return [flow, {}];
      },
      /^relaunch$/u,
    ],
    [
      "second session",
      () => {
        const flow = auditRunning();
        tick(flow, { sessionPid: HOLDING_SESSION });
        finishAudit(flow);
        return [flow, { sessionPid: OTHER_SESSION, processExists: () => true }];
      },
      /^ask user$/u,
    ],
    [
      "fix launch",
      () => {
        const flow = auditRunning();
        appendEntries(flow, AUDIT_DONE_WITHOUT_EVIDENCE, SECOND_DESIGN);
        return [flow, {}];
      },
      /^relaunch$/u,
    ],
    [
      "problem nobody can fix",
      () => {
        const flow = firstMilestoneAudited();
        appendFileSync(flow.book, "\n## junk\n");
        return [flow, {}];
      },
      /^ask user$/u,
    ],
    ["wait", () => [firstMilestoneAudited(), { data: dataDirNearLimit() }], /^wait until /u],
  ];

  for (const [name, prepared, verdictLine] of rows) {
    const [flow, call] = prepared();
    const whole = readFileSync(flow.book, "utf8");

    const verdict = tick(flow, call);

    assert.match(verdict.lines[0] ?? "", verdictLine, name);
    assert.deepEqual(bookFiles(flow), ["book.md"], name);
    assert.equal(readFileSync(flow.book, "utf8"), whole, name);
  }
});

test("returned run seals the milestone it finished", () => {
  const flow = auditRunning();
  const launched = tick(flow);
  finishAudit(flow);

  const relaunched = tick(flow, returnedFrom(launched, "stage"));

  assert.equal(shown(relaunched)[0], "relaunch");
  assert.deepEqual(bookFiles(flow), [FIRST_PART, "book.md"]);
});

const HANDOVER_ACCEPTED = [
  entry(
    "DEC-4 · 2026-10-01 11:50 · dispatcher · Store chosen",
    "Decision: A",
    "Why: asked",
    "By: user",
    "Answers: Q-1",
  ),
  entry(
    "DONE-3 · 2026-10-01 11:55 · engineer · Long task done",
    "Closes: WO-2",
    "Result: built",
    "Evidence: abc1234 · 1/1",
    "Next: none",
  ),
  entry(
    "DONE-4 · 2026-10-01 12:00 · product-analyst · PRD written",
    "Closes: WO-5",
    "Result: prd-M2.md",
    "Evidence: prd-M2.md §Summary",
    "Next: none",
  ),
  entry(
    "WO-6 · 2026-10-01 12:10 · tech-writer → user · Accept handover",
    "Read: handover.md",
    "Do: approve → none · amend → tech-writer",
    "Done when: handover accepted or amended",
  ),
  entry(
    "DEC-5 · 2026-10-01 12:20 · dispatcher · Handover accepted",
    "Decision: approved",
    "Why: gate read",
    "By: user",
    "Answers: WO-6",
  ),
];

test("retro launch never seals", (t) => {
  const flow = flowWith(HEADER, [
    ...FIRST_MILESTONE,
    SECOND_DESIGN,
    ...HANDOVER_ACCEPTED.slice(0, -1),
  ]);
  const gate = tick(flow);
  appendEntries(flow, ...HANDOVER_ACCEPTED.slice(-1));

  const launched = tick(flow, { sessionId: "0b0e5a52-7c1d-4f6e-9a3b-2d4c6e8f0a1b" });

  assert.equal(shown(gate)[0], "ask user");
  assert.deepEqual(runnableLines(launched), ["WO-7 → retro · Retro"]);
  assert.deepEqual(bookFiles(flow), ["book.md"]);
  sealBook(flow.book, (line) => t.diagnostic(line));
  assert.deepEqual(bookFiles(flow), [FIRST_PART, "book.md"]);
});

function runStarted(): { readonly flow: Flow; readonly launched: Verdict } {
  const flow = auditRunning();
  const launched = tick(flow);
  finishAudit(flow);
  return { flow, launched };
}

function returnedTickAsProcess(flow: Flow, launched: Verdict, killAt: string) {
  const args = [flow.book, "--since", markOf(launched), "--returned", "stage"];
  return spawnSync(process.execPath, ["--import", KILL_FIXTURE, TICK_SCRIPT, ...args], {
    encoding: "utf8",
    timeout: CHILD_TIMEOUT_MS,
    env: { ...withoutSessionPid(process.env), KILL_AT: killAt },
  });
}

function fsCallCounts(): readonly (readonly [string, number])[] {
  const { flow, launched } = runStarted();
  const whole = returnedTickAsProcess(flow, launched, "");
  assert.equal(whole.status, 0, whole.stderr);
  assert.deepEqual(bookFiles(flow), [FIRST_PART, "book.md"]);
  const counts: Record<string, number> = JSON.parse(FS_CALL_COUNTS.exec(whole.stderr)?.[1] ?? "");
  return Object.entries(counts);
}

test("kill at any step loses nothing", () => {
  const killPoints = fsCallCounts().flatMap(([name, count]) =>
    Array.from({ length: count }, (_, index) => `${name}:${index + 1}`),
  );

  assert.ok(killPoints.length >= SEAL_STEP_CALLS, killPoints.join(" "));
  for (const killAt of killPoints) {
    const { flow, launched } = runStarted();
    const whole = readFileSync(flow.book, "utf8");
    const part = join(flow.dir, FIRST_PART);

    const killed = returnedTickAsProcess(flow, launched, killAt);
    const afterKill = loadBook(flow.book).text;
    const next = tick(flow, returnedFrom(launched, "stage"));

    assert.equal(killed.signal, "SIGKILL", killAt);
    assert.equal(afterKill, whole, killAt);
    assert.deepEqual([next.exit, next.errLines, next.lines[0]], [0, [], "relaunch"], killAt);
    assert.deepEqual(
      [existsSync(flow.runStop), existsSync(part), existsSync(`${part}.part`)],
      [false, true, false],
      killAt,
    );
    assert.ok(loadBook(flow.book).text.startsWith(whole), killAt);
  }
});

function addingDecision(flow: Flow, number: number): Promise<{ stdout: string }> {
  const fields = [`Decision: note ${number}`, "Why: asked", "By: cto", "Answers: none"];
  const args = ["add", flow.book, "DEC", "--author", "cto", "--title", `Note ${number}`];
  return execFileAsync(
    process.execPath,
    [script("book.ts"), ...args, ...fields.flatMap((field) => ["--field", field])],
    { encoding: "utf8", timeout: CHILD_TIMEOUT_MS },
  );
}

test("twenty appends during the seal", async (t) => {
  const { flow, launched } = runStarted();
  const returned = [flow.book, "--since", markOf(launched), "--returned", "stage"];
  const numbers = Array.from({ length: PARALLEL_APPENDS }, (_, index) => index + 1);
  const startedAt = performance.now();

  const [firstHalf, ticked, secondHalf] = await Promise.all([
    Promise.all(
      numbers.slice(0, PARALLEL_APPENDS / 2).map((number) => addingDecision(flow, number)),
    ),
    execFileAsync(process.execPath, [TICK_SCRIPT, ...returned], {
      encoding: "utf8",
      timeout: CHILD_TIMEOUT_MS,
      env: withoutSessionPid(process.env),
    }),
    Promise.all(numbers.slice(PARALLEL_APPENDS / 2).map((number) => addingDecision(flow, number))),
  ]);

  t.diagnostic(
    `${PARALLEL_APPENDS} appends and a seal in ${Math.round(performance.now() - startedAt)} ms`,
  );
  const added = [...firstHalf, ...secondHalf].map(({ stdout }) => stdout.trim()).sort();
  const part = join(flow.dir, FIRST_PART);
  const stored = [...idsIn(part), ...idsIn(flow.book)].filter((id) => added.includes(id)).sort();
  assert.equal(ticked.stdout.split("\n", 1)[0], "relaunch");
  assert.deepEqual(idsIn(part), SEALED_WITH_FIRST);
  assert.equal(new Set(added).size, PARALLEL_APPENDS);
  assert.deepEqual(stored, added);
  assert.deepEqual(book(flow, "check", "--since", markOf(launched)).out, ["ok"]);
});

test("seal that cannot be linked is finished by the next tick", (t) => {
  const { flow, launched } = runStarted();
  const whole = readFileSync(flow.book, "utf8");
  const part = join(flow.dir, FIRST_PART);
  const { linkSync } = fs;
  t.after(restoreFs);
  mock.method(fs, "linkSync", (from: string, to: string) => {
    if (to === part) {
      throw Object.assign(new Error("EPERM: link"), { code: "EPERM", syscall: "link" });
    }
    linkSync(from, to);
  });
  syncBuiltinESMExports();

  const unlinked = tick(flow, returnedFrom(launched, "stage"));
  const afterFailure = [existsSync(part), existsSync(`${part}.part`), loadBook(flow.book).text];
  restoreFs();
  const finished = tick(flow, returnedFrom(launched, "stage"));

  assert.deepEqual(
    [unlinked.exit, unlinked.lines[0], unlinked.errLines],
    [0, "relaunch", [`seal not finished: ${part} (EPERM)`]],
  );
  assert.deepEqual(afterFailure, [false, true, whole]);
  assert.deepEqual([finished.exit, finished.errLines], [0, []]);
  assert.deepEqual(bookFiles(flow), [FIRST_PART, "book.md"]);
});

test("leftover that cannot be removed does not stop the launch", () => {
  const flow = sealedFlow();
  const part = join(flow.dir, FIRST_PART);
  mkdirSync(`${part}.part`);
  rmSync(flow.state);
  rmSync(flow.marker);

  const verdict = tick(flow);

  assert.deepEqual([verdict.exit, verdict.lines[0]], [0, "relaunch"]);
  assert.equal(verdict.errLines.length, 1);
  assert.ok(verdict.errLines[0]?.startsWith(`seal not finished: ${part} (`), verdict.errLines[0]);
});

test("foreign sealed file is kept", () => {
  const flow = firstMilestoneAudited();
  const whole = readFileSync(flow.book, "utf8");
  const part = join(flow.dir, FIRST_PART);
  writeFileSync(part, "mine\n");

  const verdict = tick(flow);

  assert.deepEqual(
    [verdict.exit, verdict.lines[0], verdict.errLines],
    [0, "relaunch", [`not sealed: ${part} (exists); book.md stays whole`]],
  );
  assert.deepEqual(
    [readFileSync(part, "utf8"), readFileSync(flow.book, "utf8")],
    ["mine\n", whole],
  );
});

test("folder that cannot be written", { skip: RUNS_AS_ROOT }, (t) => {
  const flow = firstMilestoneAudited();
  const whole = readFileSync(flow.book, "utf8");
  const warnings: string[] = [];
  chmodSync(flow.dir, READ_ONLY_DIR_MODE);
  t.after(() => chmodSync(flow.dir, OWNER_DIR_MODE));

  sealBook(flow.book, (line) => warnings.push(line));

  const part = join(flow.dir, FIRST_PART);
  assert.deepEqual(warnings, [`not sealed: ${part} (EACCES); book.md stays whole`]);
  assert.deepEqual([bookFiles(flow), readFileSync(flow.book, "utf8")], [["book.md"], whole]);
});

test("milestone over the sealed size cap stays in the book", () => {
  const [design = "", ...rest] = FIRST_MILESTONE;
  const oversized = `${design}\n- After: ${"none ".repeat(SEALED_MAX_BYTES / "none ".length)}`;
  const flow = flowWith(HEADER, [oversized, ...rest, SECOND_DESIGN]);
  const whole = readFileSync(flow.book, "utf8");
  const warnings: string[] = [];

  sealBook(flow.book, (line) => warnings.push(line));

  const part = join(flow.dir, FIRST_PART);
  assert.deepEqual(warnings, [`not sealed: ${part} (too-large); book.md stays whole`]);
  assert.deepEqual([bookFiles(flow), readFileSync(flow.book, "utf8")], [["book.md"], whole]);
});

function sealedFlow(): Flow {
  const flow = firstMilestoneAudited();
  shown(tick(flow));
  assert.deepEqual(bookFiles(flow), [FIRST_PART, "book.md"]);
  return flow;
}

function folderContent(dir: string): readonly (readonly [string, string])[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .sort()
    .map((name) => {
      const path = join(dir, name);
      return [name, lstatSync(path).isFile() ? readFileSync(path, "hex") : readlinkOrFolder(path)];
    });
}

function readlinkOrFolder(path: string): string {
  return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : "folder";
}

function script(name: string): string {
  return join(SKILL_DIR, "scripts", name);
}

function refusedBy(scriptName: string, args: readonly string[]): string {
  const { status, stdout, stderr } = runNode(script(scriptName), args, {
    env: withoutSessionPid(process.env),
    input: "",
  });
  assert.deepEqual([status, stdout], [2, ""], `${scriptName} ${args.join(" ")}\n${stderr}`);
  return stderr;
}

test("lost or changed sealed file stops every command", () => {
  const damages: readonly (readonly [string, (part: string) => void])[] = [
    ["absent", (part) => rmSync(part)],
    ["changed", (part) => writeFileSync(part, readFileSync(part, "utf8").replace("WO-1", "WO-7"))],
    [
      "ELOOP",
      (part) => {
        renameSync(part, `${part}.moved`);
        symlinkSync(`${part}.moved`, part);
      },
    ],
    ["too-large", (part) => appendFileSync(part, "x".repeat(SEALED_MAX_BYTES))],
  ];
  for (const [code, damage] of damages) {
    const flow = sealedFlow();
    const part = join(flow.dir, FIRST_PART);
    damage(part);

    const refusal = refusedBy("book.ts", ["check", flow.book]);

    assert.equal(refusal, `sealed book unreadable: ${part} (${code})\n`);
  }

  const flow = sealedFlow();
  const part = join(flow.dir, FIRST_PART);
  const draft = join(tempDir(), "draft.md");
  writeFileSync(draft, "## DONE-a · product-analyst · PRD written\n- Closes: WO-5\n");
  rmSync(part);
  const untouched = folderContent(flow.dir);
  const lost = `sealed book unreadable: ${part} (absent)\n`;
  const commands: readonly (readonly [string, readonly string[], string])[] = [
    ["book.ts", ["next", flow.book, "--mark"], lost],
    ["book.ts", ["show", flow.book, "WO-1"], lost],
    ["book.ts", ["add", flow.book, "DEC", "--author", "cto", "--title", "Store"], lost],
    ["flow.ts", ["append", flow.book, draft], `error: ${lost}`],
    ["flow.ts", ["open", flow.book, "WO-5"], `error: ${lost}`],
    ["tick.ts", [flow.book], lost],
    ["queue.ts", ["pause", flow.book], `not queued: ${lost}`],
    ["deferred.ts", ["approve", flow.book, "WO-5", "none"], lost],
  ];

  for (const [scriptName, args, refusal] of commands) {
    assert.equal(refusedBy(scriptName, args), refusal, `${scriptName} ${args[0]}`);
    assert.deepEqual(folderContent(flow.dir), untouched, `${scriptName} ${args[0]}`);
  }
});

function withSealedLines(live: string, ...lines: readonly string[]): string {
  return live.replace(SEALED_LINE, lines.join("\n"));
}

test("broken live book is one line", () => {
  const wantFirst = "book.md: line 3: want 'Sealed book-M1.md · {n} entries · {hex16}'\n";
  const rows: readonly (readonly [string, (live: string, digest: string) => string, string])[] = [
    [
      "malformed",
      (live, digest) => withSealedLines(live, `Sealed book-M1.md · 7 entries · ${digest}!`),
      wantFirst,
    ],
    [
      "name outside the flow folder",
      (live, digest) => withSealedLines(live, `Sealed ../x.md · 7 entries · ${digest}`),
      wantFirst,
    ],
    [
      "order 2-1",
      (live, digest) =>
        withSealedLines(
          live,
          `Sealed book-M2.md · 7 entries · ${digest}`,
          `Sealed book-M1.md · 7 entries · ${digest}`,
        ),
      wantFirst,
    ],
    [
      "kept entry deleted",
      (live) => live.replace(KEPT_WORK_ORDER_BLOCK, ""),
      "book.md: WO-2 kept by book-M1.md is not in the book\n",
    ],
  ];

  for (const [name, broken, refusal] of rows) {
    const flow = sealedFlow();
    const live = readFileSync(flow.book, "utf8");
    const digest = SEALED_LINE.exec(live)?.[1] ?? "";
    cpSync(join(flow.dir, FIRST_PART), join(flow.dir, "..", "x.md"));
    writeFileSync(flow.book, broken(live, digest));

    assert.notEqual(readFileSync(flow.book, "utf8"), live, name);
    assert.equal(refusedBy("book.ts", ["check", flow.book]), refusal, name);
  }
});

test("problem names the line in the live file", async () => {
  const flow = sealedFlow();
  const headerLine = readFileSync(flow.book, "utf8").split("\n").length + 1;
  const problem = `line ${headerLine}: DONE-3 (engineer) missing field 'Evidence'`;
  const fields = ["Closes: WO-2", "Result: built", "Next: none"];
  const draft = ["## DONE-a · engineer · Built", ...fields.map((field) => `- ${field}`)].join("\n");

  const added = book(
    flow,
    "add",
    "DONE",
    ...["--author", "engineer", "--title", "Built"],
    ...fields.flatMap((field) => ["--field", field]),
  );
  const appended = await appendDraft(flow.book, draft, NOW, flow.root);
  appendEntries(flow, entry("DONE-3 · 2026-10-02 11:00 · engineer · Built", ...fields));
  const checked = book(flow, "check");
  const fixing = launchOf(tick(flow));

  assert.deepEqual([added.exit, added.out], [1, [problem]]);
  assert.deepEqual(appended, [1, problem]);
  assert.deepEqual([checked.exit, checked.out], [1, [problem]]);
  assert.equal(fixing.fix, `engineer: ${problem}`);
});

test("unsealed book is read with one open", (t) => {
  const unsealed = firstMilestoneAudited();
  const sealed = sealedFlow();
  t.after(restoreFs);
  const opens = mock.method(fs, "openSync").mock;
  syncBuiltinESMExports();

  loadBook(unsealed.book);
  const forUnsealed = opens.callCount();
  loadBook(sealed.book);
  const forOnePart = opens.callCount() - forUnsealed;

  assert.deepEqual([forUnsealed, forOnePart], [1, 2]);
});

test("sealing changes no answer", () => {
  const flow = firstMilestoneAudited();
  const whole = readFileSync(flow.book, "utf8");
  const mode = modeOf(flow.book);
  const before = answers(flow);

  const launched = runTick(flow, { now: NOW });

  const part = join(flow.dir, FIRST_PART);
  assert.deepEqual(bookFiles(flow), [FIRST_PART, "book.md"]);
  assert.deepEqual([idsIn(part), idsIn(flow.book)], [SEALED_WITH_FIRST, LIVE_AFTER_FIRST]);
  assert.deepEqual([modeOf(part), modeOf(flow.book)], [mode, mode]);
  assert.equal(loadBook(flow.book).text, whole);
  assert.deepEqual(answers(flow), before);
  assert.deepEqual(book(flow, "check", "--since", markOf(launched)).out, ["ok"]);
  rmSync(flow.state);
  rmSync(flow.marker);
  assert.deepEqual(shown(runTick(flow, { now: NOW })), shown(launched));
});
