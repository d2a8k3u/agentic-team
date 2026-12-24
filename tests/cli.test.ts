import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { heredocWord } from "../skills/agentic-team-flow/scripts/cli.ts";
import { memoryIo, runNode, tempDir } from "./support.ts";

const CLI_MODULE_URL = new URL("../skills/agentic-team-flow/scripts/cli.ts", import.meta.url).href;
const REPO_ROOT = join(import.meta.dirname, "..");
const SCRIPTS_DIR = join("skills", "agentic-team-flow", "scripts");

function writeEntry(body: string): string {
  const entry = `${tempDir()}/entry.mjs`;
  writeFileSync(entry, `import { runCli } from ${JSON.stringify(CLI_MODULE_URL)};\n${body}\n`);
  return entry;
}

test("runCli sets exit code and writes lines", () => {
  const entry = writeEntry(`runCli((argv, io) => {
  io.out(argv.join(" "));
  io.err("b");
  return 2;
});`);

  const { status, stdout, stderr } = runNode(entry, ["a"]);

  assert.equal(status, 2);
  assert.equal(stdout, "a\n");
  assert.equal(stderr, "b\n");
});

test("runCli exits with the code an async main resolves to", () => {
  const entry = writeEntry(`runCli(async (argv, io) => {
  await new Promise((resolve) => setTimeout(resolve, 10));
  io.out(argv.join(" "));
  return 3;
});`);

  const { status, stdout } = runNode(entry, ["late"]);

  assert.equal(status, 3);
  assert.equal(stdout, "late\n");
});

test("runCli exits 1 with the stack on stderr when an async main rejects", () => {
  const entry = writeEntry(`runCli(async () => {
  throw new Error("main broke");
});`);

  const { status, stdout, stderr } = runNode(entry, []);

  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /Error: main broke\n\s+at /);
});

test("every tracked CLI answers a help flag with its usage before touching any input", () => {
  const cases: readonly [string, readonly string[], string][] = [
    [join(SCRIPTS_DIR, "book.ts"), ["--help"], "usage: book.ts {check,"],
    [join(SCRIPTS_DIR, "book.ts"), ["check", "--help"], "usage: book.ts check BOOK [--since "],
    [join(SCRIPTS_DIR, "flow.ts"), ["-h"], "usage: flow.ts {append,"],
    [join(SCRIPTS_DIR, "queue.ts"), ["--help"], "usage: queue.ts {steer,pause,resume} BOOK"],
    [join(SCRIPTS_DIR, "stack.ts"), ["--help"], "usage: stack.ts "],
    [join("ci", "check_agents.ts"), ["--help"], "usage: check_agents.ts "],
    [join("ci", "host_agents.ts"), ["--help"], "usage: host_agents.ts "],
    [join("hosts", "host_install.ts"), ["--help"], "usage: host_install.ts "],
  ];
  const cwd = tempDir();

  for (const [script, args, usageStart] of cases) {
    const { status, stdout, stderr } = runNode(join(REPO_ROOT, script), args, { cwd });

    assert.deepEqual(
      { status, usage: stdout.startsWith(usageStart), stderr },
      { status: 0, usage: true, stderr: "" },
      `${script} ${args.join(" ")} → ${stdout}`,
    );
  }
});

test("heredoc word is new per call", () => {
  const first = heredocWord();
  const second = heredocWord();

  assert.match(first, /^TICK_EOF_[0-9a-f]{16}$/u);
  assert.match(second, /^TICK_EOF_[0-9a-f]{16}$/u);
  assert.notEqual(first, second);
});

test("memoryIo fixes the clock", () => {
  const { io, outLines, errLines } = memoryIo(new Date(2026, 9, 1, 13, 0));

  io.out("first");
  io.err("problem");
  io.out("second");

  assert.equal(io.now().getHours(), 13);
  assert.deepEqual(outLines, ["first", "second"]);
  assert.deepEqual(errLines, ["problem"]);
});
