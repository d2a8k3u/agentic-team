import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { bookMark } from "../skills/agentic-team-flow/scripts/book_core.ts";
import { main as bookMain } from "../skills/agentic-team-flow/scripts/book_shell.ts";
import { main } from "../skills/agentic-team-flow/scripts/retro_shell.ts";
import { sealDigest } from "../skills/agentic-team-flow/scripts/sealed_core.ts";
import { gitRepo, memoryIo, tempDir } from "./support.ts";

const RETRO_SCRIPT = join(
  import.meta.dirname,
  "..",
  "skills",
  "agentic-team-flow",
  "scripts",
  "retro.ts",
);
const BOOK_HEADER = "# Book — export\nSlug s · Branch main · Base abc1234 · Started 2026-12-20\n";
const FIXED_NOW = new Date(2026, 11, 20, 13, 0);
const RECORDED_STAMP = "2026-12-20 13:00";
const CANDIDATES_MAX_BYTES = 64 * 1_024;
const CHILD_TIMEOUT_MS = 60_000;
const NOT_THE_RETRO_ORDER = "retro refused: WO-3 is not the open retro work order\n";
const USAGE = "usage: retro.ts record BOOK WO-n\n";
const CANDIDATES = `## Candidate 1: Fix order ran twice
- Evidence: WO-1, DONE-1
- Observed: the handover was written twice
- Expected: one run
- Fix: packets/task-2.md → name the test command

## Candidate 2: Gate opened late
- Evidence: WO-2
- Observed: the gate waited for a restart
- Expected: the gate opens with the handover
- Fix: skills/agentic-team-flow/references/handoffs.md → one row for the gate
`;

type CliRun = readonly [status: number | null, stdout: string, stderr: string];

interface Flow {
  readonly dir: string;
  readonly book: string;
  readonly retroDir: string;
}

function entry(header: string, ...fields: readonly string[]): string {
  return [`## ${header}`, ...fields.map((field) => `- ${field}`)].join("\n");
}

const HANDOVER_GATE = [
  entry(
    "WO-1 · 2026-12-20 10:00 · dispatcher → tech-writer · Write handover",
    "Read: brief.md",
    "Do: write handover.md",
    "Done when: handover.md written",
  ),
  entry(
    "DONE-1 · 2026-12-20 10:30 · tech-writer · Handover written",
    "Closes: WO-1",
    "Result: handover.md",
    "Evidence: handover.md §Summary",
    "Next: WO-2",
  ),
  entry(
    "WO-2 · 2026-12-20 10:31 · tech-writer → user · Accept handover",
    "Read: handover.md",
    "Do: approve → none · amend → tech-writer",
    "Done when: handover accepted or amended",
  ),
];

function gateAnswer(decision: string): string {
  return entry(
    "DEC-1 · 2026-12-20 11:00 · dispatcher · Handover answered",
    `Decision: ${decision}`,
    "Why: chose recommended",
    "By: user",
    "Answers: WO-2",
  );
}

function retroOrder(parties = "flow → retro", title = "Retro", read = "DEC-1; book.md"): string {
  return entry(
    `WO-3 · 2026-12-20 11:01 · ${parties} · ${title}`,
    `Read: ${read}`,
    "Do: record candidate fixes for this flow",
    "Done when: retro.ts record printed the DONE id",
  );
}

function retroResult(): string {
  return entry(
    "DONE-2 · 2026-12-20 11:30 · retro · Retro recorded",
    "Closes: WO-3",
    "Result: no candidates",
    "Evidence: retro/DEC-1.md",
    "Next: none",
  );
}

function flowIn(dir: string, ...entries: readonly string[]): Flow {
  mkdirSync(dir, { recursive: true });
  const book = join(dir, "book.md");
  writeFileSync(book, `${BOOK_HEADER}\n${entries.join("\n\n")}\n`);
  return { dir, book, retroDir: join(dir, "retro") };
}

function acceptedFlow(dir: string = tempDir()): Flow {
  return flowIn(dir, ...HANDOVER_GATE, gateAnswer("approved"), retroOrder());
}

function printed(lines: readonly string[]): string {
  return lines.map((line) => `${line}\n`).join("");
}

function record(flow: Flow, candidates: string, ...argv: readonly string[]): CliRun {
  const { io, outLines, errLines } = memoryIo(FIXED_NOW);
  const args = argv.length > 0 ? argv : ["record", flow.book, "WO-3"];
  const status = main(args, { ...io, input: () => candidates });
  return [status, printed(outLines), printed(errLines)];
}

function recordFromStdin(flow: Flow, stdin: Uint8Array): CliRun {
  const { status, stdout, stderr, error } = spawnSync(
    process.execPath,
    [RETRO_SCRIPT, "record", flow.book, "WO-3"],
    { input: stdin, encoding: "utf8", timeout: CHILD_TIMEOUT_MS },
  );
  if (error) throw error;
  return [status, stdout, stderr];
}

function padded(bytes: number): string {
  return `${CANDIDATES}${"\n".repeat(bytes - Buffer.byteLength(CANDIDATES))}`;
}

function bookText(flow: Flow): string {
  return readFileSync(flow.book, "utf8");
}

function bookCheck(flow: Flow): readonly [number, readonly string[]] {
  const { io, outLines } = memoryIo(FIXED_NOW);
  return [bookMain(["check", flow.book], io), outLines];
}

function recordedResult(result: string): string {
  return `\n${entry(
    `DONE-2 · ${RECORDED_STAMP} · retro · Retro recorded`,
    "Closes: WO-3",
    `Result: ${result}`,
    "Evidence: retro/DEC-1.md",
    "Next: none",
  )}\n`;
}

test("record writes one file and closes the work order", () => {
  const rows = [
    { candidates: CANDIDATES, result: "2 candidates" },
    {
      candidates: "No candidates: every work order closed on its first run",
      result: "no candidates",
    },
  ];
  for (const { candidates, result } of rows) {
    const flow = acceptedFlow();
    const before = bookText(flow);

    const run = record(flow, candidates);

    assert.deepEqual(run, [0, "DONE-2\n", ""], result);
    assert.equal(bookText(flow), `${before}${recordedResult(result)}`, result);
    assert.deepEqual(readdirSync(flow.retroDir).sort(), [".gitignore", "DEC-1.md"], result);
    assert.deepEqual(
      [".gitignore", "DEC-1.md"].map((name) => readFileSync(join(flow.retroDir, name), "utf8")),
      ["*\n", candidates.endsWith("\n") ? candidates : `${candidates}\n`],
      result,
    );
    assert.deepEqual(bookCheck(flow), [0, ["ok"]], result);
    const status = readFileSync(join(flow.dir, "status.md"), "utf8");
    assert.ok(status.includes(`\nWritten ${RECORDED_STAMP}\n`), status);
    assert.ok(status.includes(`\n- DONE-2 · retro · ${result}`), status);
  }
});

test("sealed milestones are evidence and shift no line number", () => {
  const sealedFlow = (): Flow => {
    const flow = acceptedFlow();
    const ended = HANDOVER_GATE.slice(0, 2);
    const live = [...HANDOVER_GATE.slice(2), gateAnswer("approved"), retroOrder()];
    const part = `# Book — sealed M1\n\n${ended.join("\n\n")}\n`;
    const sealedLine = `Sealed book-M1.md · ${ended.length} entries · ${sealDigest(part)}`;
    writeFileSync(join(flow.dir, "book-M1.md"), part);
    writeFileSync(flow.book, `${BOOK_HEADER}${sealedLine}\n\n${live.join("\n\n")}\n`);
    return flow;
  };
  const valid = sealedFlow();
  const misnumbered = sealedFlow();
  const invalidText = bookText(misnumbered).replace("## DEC-1 ", "## DEC-4 ");
  writeFileSync(misnumbered.book, invalidText);
  const shownLine = invalidText.split("\n").findIndex((line) => line.startsWith("## DEC-4 ")) + 1;

  assert.deepEqual(record(valid, CANDIDATES), [0, "DONE-2\n", ""]);
  assert.deepEqual(bookCheck(valid), [0, ["ok"]]);
  assert.deepEqual(record(misnumbered, CANDIDATES), [
    2,
    "",
    `book invalid: line ${shownLine}: DEC-4 (dispatcher) expected DEC-1\n`,
  ]);
  assert.equal(existsSync(misnumbered.retroDir), false);
});

test("record refuses", () => {
  const closed = (): Flow =>
    flowIn(tempDir(), ...HANDOVER_GATE, gateAnswer("approved"), retroOrder(), retroResult());
  const withOrder = (order: string, decision = "approved"): Flow =>
    flowIn(tempDir(), ...HANDOVER_GATE, gateAnswer(decision), order);
  const stopped = (): Flow => {
    const flow = flowIn(tempDir(), ...HANDOVER_GATE);
    const markBeforeAcceptance = bookMark(bookText(flow)).token;
    appendFileSync(flow.book, `\n${gateAnswer("approved")}\n\n${retroOrder()}\n`);
    writeFileSync(join(flow.dir, "run-stop"), `${markBeforeAcceptance}\n`);
    return flow;
  };
  const misnumbered = (): Flow => {
    const flow = acceptedFlow();
    writeFileSync(flow.book, bookText(flow).replace("## DONE-1 ", "## DONE-4 "));
    return flow;
  };
  const rows: readonly {
    readonly name: string;
    readonly flow: Flow;
    readonly candidates?: string;
    readonly argv?: readonly string[];
    readonly run: CliRun;
  }[] = [
    {
      name: "read target outside the flow",
      flow: withOrder(retroOrder(undefined, undefined, "../../x; DEC-1")),
      run: [2, "", NOT_THE_RETRO_ORDER],
    },
    {
      name: "work order by another author",
      flow: withOrder(retroOrder("dispatcher → retro")),
      run: [2, "", NOT_THE_RETRO_ORDER],
    },
    {
      name: "work order for another role",
      flow: withOrder(retroOrder("flow → cto")),
      run: [2, "", NOT_THE_RETRO_ORDER],
    },
    {
      name: "another title",
      flow: withOrder(retroOrder(undefined, "Retro again")),
      run: [2, "", NOT_THE_RETRO_ORDER],
    },
    { name: "closed work order", flow: closed(), run: [2, "", NOT_THE_RETRO_ORDER] },
    {
      name: "handover amended, not accepted",
      flow: withOrder(retroOrder(), "amend"),
      run: [2, "", NOT_THE_RETRO_ORDER],
    },
    {
      name: "work order the book does not hold",
      flow: acceptedFlow(),
      argv: ["record", "BOOK", "WO-9"],
      run: [2, "", "retro refused: WO-9 is not the open retro work order\n"],
    },
    {
      name: "the handover gate as the work order",
      flow: acceptedFlow(),
      argv: ["record", "BOOK", "WO-2"],
      run: [2, "", "retro refused: WO-2 is not the open retro work order\n"],
    },
    { name: "no work order", flow: acceptedFlow(), argv: ["record", "BOOK"], run: [2, "", USAGE] },
    {
      name: "id that is no work order",
      flow: acceptedFlow(),
      argv: ["record", "BOOK", "../WO-3"],
      run: [2, "", USAGE],
    },
    {
      name: "surplus argument",
      flow: acceptedFlow(),
      argv: ["record", "BOOK", "WO-3", "retro/x.md"],
      run: [2, "", USAGE],
    },
    {
      name: "another command",
      flow: acceptedFlow(),
      argv: ["write", "BOOK", "WO-3"],
      run: [2, "", USAGE],
    },
    {
      name: "standing run stop",
      flow: stopped(),
      run: [2, "", "run-stop stands: DEC-1: dispatcher entry written during an agent run\n"],
    },
    {
      name: "invalid book",
      flow: misnumbered(),
      run: [2, "", "book invalid: line 9: DONE-4 (tech-writer) expected DONE-1\n"],
    },
    {
      name: "candidate with an unknown id and an address",
      flow: acceptedFlow(),
      candidates: CANDIDATES.replace("WO-1, DONE-1", "WO-77").replace(
        "one run",
        "ask someone@example.com",
      ),
      run: [
        1,
        "line 4: e-mail address refused\nline 2: Evidence names an id the book does not hold\n",
        "",
      ],
    },
    {
      name: "prose",
      flow: acceptedFlow(),
      candidates: "All good.\n",
      run: [1, "line 1: not a candidate line\n", ""],
    },
  ];

  for (const { name, flow, candidates = CANDIDATES, argv, run } of rows) {
    const before = readFileSync(flow.book);
    const args = argv?.map((arg) => (arg === "BOOK" ? flow.book : arg)) ?? [];

    assert.deepEqual(record(flow, candidates, ...args), run, name);
    assert.deepEqual(
      [existsSync(flow.retroDir), readFileSync(flow.book).equals(before)],
      [false, true],
      name,
    );
  }
});

test("record refuses input it cannot read as candidates", () => {
  const rows: readonly (readonly [name: string, stdin: Uint8Array, stderr: string])[] = [
    [
      "one byte over the cap",
      Buffer.from(padded(CANDIDATES_MAX_BYTES + 1)),
      "candidates over 65536 bytes\n",
    ],
    ["not UTF-8", Buffer.from([0x23, 0x23, 0xff, 0xfe]), "candidates are not UTF-8\n"],
  ];
  for (const [name, stdin, stderr] of rows) {
    const flow = acceptedFlow();
    const before = readFileSync(flow.book);

    assert.deepEqual(recordFromStdin(flow, stdin), [2, "", stderr], name);
    assert.deepEqual(
      [existsSync(flow.retroDir), readFileSync(flow.book).equals(before)],
      [false, true],
      name,
    );
  }
});

test("record takes candidates of exactly the cap from stdin", () => {
  const flow = acceptedFlow();
  const candidates = padded(CANDIDATES_MAX_BYTES);

  assert.deepEqual(recordFromStdin(flow, Buffer.from(candidates)), [0, "DONE-2\n", ""]);
  assert.equal(readFileSync(join(flow.retroDir, "DEC-1.md"), "utf8"), candidates);
});

test("record refuses a retro folder that is no directory", () => {
  const rows: readonly (readonly [name: string, plant: (flow: Flow, elsewhere: string) => void])[] =
    [
      ["a link to a directory", (flow, elsewhere) => symlinkSync(elsewhere, flow.retroDir)],
      ["a file", (flow) => writeFileSync(flow.retroDir, "")],
    ];
  for (const [name, plant] of rows) {
    const flow = acceptedFlow();
    const elsewhere = tempDir();
    plant(flow, elsewhere);
    const before = readFileSync(flow.book);

    const run = record(flow, CANDIDATES);

    assert.deepEqual(run, [2, "", "retro folder refused (not-directory)\n"], name);
    assert.deepEqual(
      [readdirSync(elsewhere), readFileSync(flow.book).equals(before)],
      [[], true],
      name,
    );
  }
});

test("kill between file and result", () => {
  const flow = acceptedFlow();
  mkdirSync(flow.retroDir);
  writeFileSync(join(flow.retroDir, "DEC-1.md"), "## Candidate 1: Written before the kill\n");

  const run = record(flow, CANDIDATES);
  const again = record(flow, "No candidates: second look");

  assert.deepEqual(
    [run, again],
    [
      [0, "DONE-2\n", ""],
      [2, "", NOT_THE_RETRO_ORDER],
    ],
  );
  assert.equal(readFileSync(join(flow.retroDir, "DEC-1.md"), "utf8"), CANDIDATES);
  assert.deepEqual(readdirSync(flow.retroDir).sort(), [".gitignore", "DEC-1.md"]);
  assert.equal(bookText(flow).split("\n## DONE-2 ").length - 1, 1);
});

test("repositories stay untouched", () => {
  const root = tempDir();
  const repos = ["app", "lib"].map((name) => {
    const dir = join(root, name);
    mkdirSync(dir);
    const git = gitRepo(dir);
    writeFileSync(join(dir, "README.md"), `${name}\n`);
    return { dir, git };
  });
  const [app] = repos;
  assert.ok(app !== undefined);
  const flow = acceptedFlow(join(app.dir, ".agent-docs", "s"));
  for (const { git } of repos) {
    git("add", "--all");
    git("commit", "--quiet", "--message", "start");
  }
  const state = (): readonly (readonly string[])[] =>
    repos.map(({ git }) => [git("rev-parse", "HEAD"), git("for-each-ref"), git("stash", "list")]);
  const statuses = (): readonly string[] =>
    repos.map(({ git }) => git("status", "--porcelain", "--untracked-files=all"));
  const before = state();
  assert.deepEqual(statuses(), ["", ""]);

  const run = record(flow, CANDIDATES);

  assert.deepEqual(run, [0, "DONE-2\n", ""]);
  assert.deepEqual(state(), before);
  assert.deepEqual(statuses(), ["M .agent-docs/s/book.md\n?? .agent-docs/s/status.md", ""]);
  assert.equal(app.git("status", "--porcelain", "--ignored").includes("retro/"), true);
  assert.equal(app.git("add", "--all", "--dry-run").includes("retro"), false);
});
