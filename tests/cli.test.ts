import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";
import { memoryIo, runNode, tempDir } from "./support.ts";

const CLI_MODULE_URL = new URL("../skills/agentic-team-flow/scripts/cli.ts", import.meta.url).href;

test("runCli sets exit code and writes lines", () => {
  const entry = `${tempDir()}/entry.mjs`;
  writeFileSync(
    entry,
    `import { runCli } from ${JSON.stringify(CLI_MODULE_URL)};
runCli((argv, io) => {
  io.out(argv.join(" "));
  io.err("b");
  return 2;
});
`,
  );

  const { status, stdout, stderr } = runNode(entry, ["a"]);

  assert.equal(status, 2);
  assert.equal(stdout, "a\n");
  assert.equal(stderr, "b\n");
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
