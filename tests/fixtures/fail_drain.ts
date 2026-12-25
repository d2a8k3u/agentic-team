import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import { HOOK_INPUT_MAX_BYTES } from "../../skills/agentic-team-flow/scripts/guard_shell.ts";

const STDIN = 0;
const { readSync } = fs;
let stdinBytes = 0;

mock.method(
  fs,
  "readSync",
  (descriptor: number, buffer: Buffer, offset: number, length: number, position: null) => {
    if (descriptor === STDIN && stdinBytes > HOOK_INPUT_MAX_BYTES) {
      throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO", syscall: "read" });
    }
    const count = readSync(descriptor, buffer, offset, length, position);
    if (descriptor === STDIN) stdinBytes += count;
    return count;
  },
);
syncBuiltinESMExports();
