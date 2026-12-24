import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { promisify } from "node:util";
import { parseBook } from "../skills/agentic-team-flow/scripts/book_core.ts";
import { main } from "../skills/agentic-team-flow/scripts/queue_cli.ts";
import {
  parseQueue,
  QUEUE_MAX_BYTES,
  QUEUE_MAX_ENTRIES,
  type QueueEntry,
  type QueueKind,
  renderQueue,
  STEER_MAX_CHARS,
} from "../skills/agentic-team-flow/scripts/queue_core.ts";
import { holdLine, writeQueue } from "../skills/agentic-team-flow/scripts/queue_shell.ts";
import { memoryIo, runNode } from "./support.ts";
import { entry, type Flow, flowWith, runTick, SKILL_DIR, storedState } from "./tick_support.ts";

const QUEUE_SCRIPT = join(SKILL_DIR, "scripts", "queue.ts");
const BOOK_SCRIPT = join(SKILL_DIR, "scripts", "book.ts");
const NOW = new Date(2026, 11, 24, 18, 0);
const NOW_SECONDS = NOW.getTime() / 1_000;
const HEADER =
  "# Book — queue\nSlug queue-demo · Branch feat/queue · Base abc1234 · Started 2026-12-01\n";
const APPLIES_LATER = "applies when the next agent finishes";
const RUN_TICK = "no run recorded: run tick now";
const PARALLEL_WRITERS = 20;
const LOCK_LIMIT_MS = 60_000;
const FIFO_ANSWER_BUDGET_MS = 5_000;
const READ_ONLY_DIR_MODE = 0o500;
const OWNER_DIR_MODE = 0o700;
const ROOT_UID = 0;
const ESCAPED_IN_SIX_BYTES = "\u0001";
const HEREDOC_LINE = /^heredoc TICK_EOF_[0-9a-f]{16}$/u;
const execFileAsync = promisify(execFile);

const OPEN_STEP = entry(
  "WO-1 · 2026-10-01 10:00 · planner → engineer · Step 1",
  "Read: brief.md",
  "Do: step",
  "Done when: step done",
);

function applied(range: string, state: "running" | "paused"): string {
  return entry(
    "DEC-1 · 2026-12-02 10:00 · flow · Queue applied",
    `Decision: queue ${range} · steer 0 · ${state}`,
    "Why: queue.json, steering verbatim in brief.md",
    "By: flow",
    "Answers: none",
  );
}

function newFlow(...entries: readonly string[]): Flow {
  return flowWith(HEADER, entries.length > 0 ? entries : [OPEN_STEP]);
}

function queuePath(flow: Flow): string {
  return join(flow.dir, "queue.json");
}

function queued(seq: number, kind: QueueKind, text = kind === "steer" ? "go" : ""): QueueEntry {
  return { seq, kind, text, at: NOW_SECONDS };
}

function steers(count: number, text = "go"): readonly QueueEntry[] {
  return Array.from({ length: count }, (_, index) => queued(index + 1, "steer", text));
}

function storedQueue(flow: Flow): readonly QueueEntry[] | null {
  return parseQueue(readFileSync(queuePath(flow), "utf8"));
}

interface Answer {
  readonly exit: number;
  readonly out: readonly string[];
  readonly err: readonly string[];
}

function runQueue(
  argv: readonly string[],
  text: string | null = null,
  whenTimeIsRead: () => void = () => {},
): Answer {
  const { io, outLines, errLines } = memoryIo(NOW);
  const exit = main(argv, {
    ...io,
    now: () => {
      whenTimeIsRead();
      return io.now();
    },
    input: () => {
      if (text === null) throw new Error("stdin read without a steer");
      return text;
    },
  });
  return { exit, out: outLines, err: errLines };
}

function done(...out: readonly string[]): Answer {
  return { exit: 0, out, err: [] };
}

test("steer is stored as typed and shown printable", () => {
  const flow = newFlow();

  const answer = runQueue(["steer", flow.book], "use B\r\n\tnot A\u202e\n\n");

  assert.deepEqual(answer, done(`queued 1 · steer · ${RUN_TICK}`, "use B", "\\tnot A\\u202e", ""));
  assert.deepEqual(storedQueue(flow), [queued(1, "steer", "use B\r\n\tnot A\u202e\n")]);
});

test("a new entry is numbered after the file and after the book", () => {
  const rows: readonly (readonly [string, string, readonly QueueEntry[], number])[] = [
    ["queue pruned after the apply", applied("1-7", "running"), [], 8],
    ["queue not pruned yet", applied("1-7", "running"), [queued(7, "steer")], 8],
    ["entries wait", applied("1-7", "running"), [queued(9, "steer")], 10],
  ];

  for (const [name, decision, before, seq] of rows) {
    const flow = newFlow(decision);
    writeQueue(flow.dir, before);

    const answer = runQueue(["pause", flow.book]);

    assert.deepEqual(answer, done(`queued ${seq} · pause · ${RUN_TICK}`), name);
    assert.deepEqual(storedQueue(flow), [...before, queued(seq, "pause")], name);
  }
});

test("twenty parallel writers lose nothing", async (context) => {
  const flow = newFlow();
  const texts = Array.from({ length: PARALLEL_WRITERS }, (_, index) => `steer ${index}`);
  const startedAt = performance.now();

  const answers = await Promise.all(
    texts.map((text) => {
      const writer = execFileAsync(process.execPath, [QUEUE_SCRIPT, "steer", flow.book], {
        encoding: "utf8",
        timeout: LOCK_LIMIT_MS,
      });
      writer.child.stdin?.end(`${text}\n`);
      return writer;
    }),
  );

  const elapsedMs = performance.now() - startedAt;
  context.diagnostic(`${PARALLEL_WRITERS} writers in ${Math.round(elapsedMs)} ms`);
  const stored = storedQueue(flow) ?? [];
  const seqOf = new Map(stored.map(({ seq, text }) => [text, seq]));
  assert.deepEqual(
    stored.map(({ seq }) => seq),
    Array.from({ length: PARALLEL_WRITERS }, (_, index) => index + 1),
  );
  assert.deepEqual(
    answers.map(({ stdout }) => stdout),
    texts.map((text) => `queued ${seqOf.get(text)} · steer · ${RUN_TICK}\n${text}\n`),
  );
  assert.ok(elapsedMs < LOCK_LIMIT_MS, `${elapsedMs} ms`);
});

test("queueing leaves the book alone", () => {
  const flow = newFlow();
  const brief = join(flow.dir, "brief.md");
  writeFileSync(brief, "# Brief — queue\n## User directives\n");
  const originals = [readFileSync(flow.book), readFileSync(brief)];
  const mark = runNode(BOOK_SCRIPT, ["next", flow.book, "--mark"])
    .stdout.split("\n", 1)[0]
    ?.replace("mark ", "");
  assert.ok(mark);

  const steer = runNode(QUEUE_SCRIPT, ["steer", flow.book], { input: "## DEC-9 · x\n" });
  const pause = runNode(QUEUE_SCRIPT, ["pause", flow.book]);

  assert.deepEqual([steer.status, pause.status], [0, 0]);
  assert.deepEqual([readFileSync(flow.book), readFileSync(brief)], originals);
  assert.deepEqual(runNode(BOOK_SCRIPT, ["check", flow.book, "--since", mark, "--stop"]), {
    status: 0,
    stdout: "ok\n",
    stderr: "",
  });
  assert.deepEqual(readdirSync(flow.dir).sort(), [
    "book.md",
    "brief.md",
    "queue.json",
    "status.md",
  ]);
});

test("queueing refreshes the status file", () => {
  const flow = newFlow();

  runQueue(["steer", flow.book], "go");
  runQueue(["pause", flow.book]);

  const status = readFileSync(join(flow.dir, "status.md"), "utf8");
  assert.ok(status.includes("\nWritten 2026-12-24 18:00\n"), status);
  assert.ok(status.includes("\nNot paused\nQueued 2\n"), status);
});

test("status file that cannot be written never fails the queueing", () => {
  const flow = newFlow();
  mkdirSync(join(flow.dir, "status.md"));

  const answer = runQueue(["pause", flow.book]);

  assert.deepEqual(answer, {
    exit: 0,
    out: [`queued 1 · pause · ${RUN_TICK}`],
    err: ["status.md not written (EISDIR)"],
  });
  assert.deepEqual(storedQueue(flow), [queued(1, "pause")]);
});

test("queued says when it applies", () => {
  const rows: readonly (readonly [string, (flow: Flow) => void, string])[] = [
    ["launched", () => {}, APPLIES_LATER],
    [
      "waiting",
      (flow) =>
        writeFileSync(
          flow.state,
          JSON.stringify({ ...storedState(flow), phase: "waiting", waitUntil: NOW_SECONDS }),
        ),
      RUN_TICK,
    ],
    ["absent", (flow) => rmSync(flow.state), RUN_TICK],
    ["corrupt", (flow) => writeFileSync(flow.state, "{"), RUN_TICK],
    ["not UTF-8", (flow) => writeFileSync(flow.state, Buffer.from([0xff])), RUN_TICK],
  ];

  for (const [name, change, when] of rows) {
    const flow = newFlow();
    runTick(flow, { now: NOW });
    assert.equal(storedState(flow).phase, "launched");
    change(flow);

    assert.deepEqual(runQueue(["pause", flow.book]), done(`queued 1 · pause · ${when}`), name);
  }
});

test("resume and pause without effect", () => {
  const rows: readonly (readonly [string, QueueKind, string, readonly QueueEntry[]])[] = [
    ["resume while running", "resume", applied("1-1", "running"), []],
    ["pause while paused in the book", "pause", applied("1-1", "paused"), []],
    ["pause while a pause waits", "pause", applied("1-1", "running"), [queued(2, "pause")]],
    ["resume while a resume waits", "resume", applied("1-1", "paused"), [queued(2, "resume")]],
  ];

  for (const [name, kind, decision, before] of rows) {
    const flow = newFlow(decision);
    if (before.length > 0) writeQueue(flow.dir, before);

    const answer = runQueue([kind, flow.book]);

    const state = kind === "resume" ? "not paused" : "already paused";
    assert.deepEqual(answer, done(`${state} · nothing queued`), name);
    assert.equal(existsSync(queuePath(flow)), before.length > 0, name);
    if (before.length > 0) assert.deepEqual(storedQueue(flow), before, name);
  }
});

function refused(reason: string): Answer {
  return { exit: 2, out: [], err: [`not queued: ${reason}`] };
}

test("refusals keep the old queue", () => {
  const nearlyFull = renderQueue(steers(21, ESCAPED_IN_SIX_BYTES.repeat(STEER_MAX_CHARS)));
  assert.ok(Buffer.byteLength(nearlyFull) < QUEUE_MAX_BYTES);
  const lastSeq = Number.MAX_SAFE_INTEGER;
  const rows: readonly (readonly [string, string | Buffer, string, string])[] = [
    ["corrupt queue", "{", "go", "queue unreadable: PATH (corrupt)"],
    ["queue not UTF-8", Buffer.from([0xff]), "go", "queue unreadable: PATH (corrupt)"],
    [
      "queue file too large",
      " ".repeat(QUEUE_MAX_BYTES + 1),
      "go",
      "queue unreadable: PATH (too-large)",
    ],
    ["101st entry", renderQueue(steers(QUEUE_MAX_ENTRIES)), "go", "queue full (100 entries)"],
    [
      "result over 1 MiB",
      nearlyFull,
      ESCAPED_IN_SIX_BYTES.repeat(STEER_MAX_CHARS),
      "queue would exceed 1048576 bytes",
    ],
    [
      "no number left",
      renderQueue([queued(lastSeq, "steer")]),
      "go",
      `queue numbers used up (${lastSeq})`,
    ],
    [
      "steer too long",
      renderQueue(steers(1)),
      "😀".repeat(STEER_MAX_CHARS + 1),
      "text over 8000 characters",
    ],
  ];

  for (const [name, content, text, reason] of rows) {
    const flow = newFlow();
    writeFileSync(queuePath(flow), content);

    const answer = runQueue(["steer", flow.book], text);

    assert.deepEqual(answer, refused(reason.replace("PATH", queuePath(flow))), name);
    assert.deepEqual(readFileSync(queuePath(flow)), Buffer.from(content), name);
  }
});

function steerFillingTheFileBeforeResume(before: readonly QueueEntry[]): string {
  const seq = before.length + 1;
  const smallest = [...before, queued(seq, "steer", "a"), queued(seq + 1, "resume")];
  const spareBytes = QUEUE_MAX_BYTES - Buffer.byteLength(renderQueue(smallest));
  const escapedBytes = 6;
  const escaped = ESCAPED_IN_SIX_BYTES.repeat(Math.floor(spareBytes / escapedBytes));
  return `a${escaped}${"a".repeat(spareBytes % escapedBytes)}`;
}

test("a queue full of steers still takes the resume of a paused flow", () => {
  const largeSteers = steers(21, ESCAPED_IN_SIX_BYTES.repeat(STEER_MAX_CHARS));
  const rows: readonly (readonly [string, readonly QueueEntry[], string, string])[] = [
    [
      "entry cap",
      steers(QUEUE_MAX_ENTRIES - 2),
      "😀".repeat(STEER_MAX_CHARS),
      "queue full (100 entries)",
    ],
    [
      "byte cap",
      largeSteers,
      steerFillingTheFileBeforeResume(largeSteers),
      "queue would exceed 1048576 bytes",
    ],
  ];

  for (const [name, before, lastSteer, reason] of rows) {
    const flow = newFlow(applied("1-1", "paused"));
    writeQueue(flow.dir, before);
    const lastSeq = before.length + 1;
    const full = [...before, queued(lastSeq, "steer", lastSteer)];

    assert.equal(runQueue(["steer", flow.book], `${lastSteer}\n`).exit, 0, name);
    assert.deepEqual(runQueue(["steer", flow.book], "a"), refused(reason), name);
    assert.deepEqual(storedQueue(flow), full, name);

    const answer = runQueue(["resume", flow.book]);

    assert.deepEqual(answer, done(`queued ${lastSeq + 1} · resume · ${RUN_TICK}`), name);
    assert.deepEqual(storedQueue(flow), [...full, queued(lastSeq + 1, "resume")], name);
  }
});

test("a queue that is no plain file is refused at once", () => {
  const rows: readonly (readonly [string, (flow: Flow) => void, string])[] = [
    ["link", (flow) => symlinkSync(flow.book, queuePath(flow)), "ELOOP"],
    ["fifo", (flow) => execFileSync("mkfifo", [queuePath(flow)]), "not-regular"],
  ];

  for (const [name, plant, code] of rows) {
    const flow = newFlow();
    plant(flow);
    const planted = lstatSync(queuePath(flow)).ino;
    const book = readFileSync(flow.book, "utf8");
    const startedAt = performance.now();

    const answer = runQueue(["pause", flow.book]);

    assert.ok(performance.now() - startedAt < FIFO_ANSWER_BUDGET_MS, name);
    assert.deepEqual(answer, refused(`queue unreadable: ${queuePath(flow)} (${code})`), name);
    assert.equal(lstatSync(queuePath(flow)).ino, planted, name);
    assert.equal(readFileSync(flow.book, "utf8"), book, name);
  }
});

test("nothing is queued without a book", () => {
  const flow = newFlow();
  rmSync(flow.book);

  assert.deepEqual(runQueue(["pause", flow.book]), refused(`book not found: ${flow.book}`));
  assert.deepEqual(readdirSync(flow.dir), []);
});

test("nothing is queued in a read-only flow directory", (context) => {
  if (process.getuid?.() === ROOT_UID) {
    context.skip("root ignores directory modes");
    return;
  }
  const flow = newFlow();
  writeQueue(flow.dir, steers(1));
  chmodSync(flow.dir, READ_ONLY_DIR_MODE);
  try {
    const answer = runQueue(["pause", flow.book]);

    assert.deepEqual(answer, refused(`cannot lock: ${flow.book}.lock`));
    assert.deepEqual(storedQueue(flow), steers(1));
  } finally {
    chmodSync(flow.dir, OWNER_DIR_MODE);
  }
});

test("a failed write is never reported as queued", () => {
  const flow = newFlow();

  const answer = runQueue(["pause", flow.book], null, () => mkdirSync(queuePath(flow)));

  assert.deepEqual(answer, refused(`queue not written: ${queuePath(flow)} (EISDIR)`));
  assert.deepEqual(readdirSync(flow.dir).sort(), ["book.md", "queue.json"]);
});

test("steer text from stdin is bounded and must be UTF-8", () => {
  const rows: readonly (readonly [string, Buffer, string])[] = [
    ["not UTF-8", Buffer.from([0x61, 0xff]), "text is not UTF-8"],
    [
      "cut inside a character at the read limit",
      Buffer.from("😀".repeat(STEER_MAX_CHARS + 1)),
      "text over 8000 characters",
    ],
  ];

  for (const [name, input, reason] of rows) {
    const flow = newFlow();

    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      [QUEUE_SCRIPT, "steer", flow.book],
      { input, encoding: "utf8", timeout: LOCK_LIMIT_MS },
    );

    assert.deepEqual([status, stdout, stderr], [2, "", `not queued: ${reason}\n`], name);
    assert.equal(existsSync(queuePath(flow)), false, name);
  }
});

test("empty steer prints a fresh heredoc word", () => {
  const flow = newFlow();

  const answers = ["", "\n"].map((text) => runQueue(["steer", flow.book], text));

  const words = answers.map(({ out }) => out[0] ?? "");
  for (const { exit, out, err } of answers) {
    assert.deepEqual([exit, out.length, err], [2, 1, ["not queued: no text"]]);
  }
  for (const word of words) assert.match(word, HEREDOC_LINE);
  assert.notEqual(words[0], words[1]);
  assert.equal(existsSync(queuePath(flow)), false);
});

test("anything but one kind and one book is a usage refusal", () => {
  const flow = newFlow();
  const usage = "usage: queue.ts {steer,pause,resume} BOOK";

  for (const argv of [[], ["pause"], ["stop", flow.book], ["pause", flow.book, "now"]]) {
    assert.deepEqual(runQueue(argv), refused(usage), argv.join(" "));
  }
  assert.equal(existsSync(queuePath(flow)), false);
});

test("hold line", () => {
  const rows: readonly (readonly [string, (flow: Flow) => void, string | null])[] = [
    ["no queue", () => {}, null],
    ["applied entries only", (flow) => writeQueue(flow.dir, steers(3)), null],
    ["two pending", (flow) => writeQueue(flow.dir, steers(5)), "hold · queue 2 waiting"],
    ["corrupt", (flow) => writeFileSync(queuePath(flow), "{"), "hold · queue unreadable (corrupt)"],
    ["link", (flow) => symlinkSync(flow.book, queuePath(flow)), "hold · queue unreadable (ELOOP)"],
  ];

  for (const [name, plant, line] of rows) {
    const flow = newFlow(applied("1-3", "running"));
    plant(flow);
    const { entries } = parseBook(readFileSync(flow.book, "utf8"));

    assert.equal(holdLine(flow.dir, entries), line, name);
  }
});
