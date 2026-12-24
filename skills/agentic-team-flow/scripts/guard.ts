import { writeSync } from "node:fs";
import { readUpTo } from "./atomic_file.ts";
import {
  failureReply,
  guarded,
  HOOK_INPUT_MAX_BYTES,
  type HookReply,
  parsedHookInput,
} from "./guard_shell.ts";

const STDIN = 0;
const STDOUT = 1;
const STDERR = 2;
const PROJECT_DIR_ENV = "CLAUDE_PROJECT_DIR";

function hookReply(): HookReply {
  try {
    const input = parsedHookInput(readUpTo(STDIN, HOOK_INPUT_MAX_BYTES + 1));
    return guarded(input, process.env[PROJECT_DIR_ENV] ?? process.cwd(), new Date());
  } catch (error) {
    return failureReply(error);
  }
}

function writeAll(descriptor: number, text: string): void {
  const bytes = Buffer.from(text, "utf8");
  let written = 0;
  while (written < bytes.length) written += writeSync(descriptor, bytes, written);
}

const reply = hookReply();
writeAll(STDOUT, reply.out);
writeAll(STDERR, reply.err);
