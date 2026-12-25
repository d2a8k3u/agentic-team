import { writeSync } from "node:fs";
import { replaceFile } from "../../skills/agentic-team-flow/scripts/atomic_file.ts";

const STDOUT_FD = 1;

const [path, first, second] = process.argv.slice(2);
if (path === undefined || first === undefined || second === undefined) {
  throw new Error("usage: replace_file_loop.ts PATH FIRST SECOND");
}

replaceFile(path, first);
writeSync(STDOUT_FD, "replacing\n");
for (;;) {
  replaceFile(path, second);
  replaceFile(path, first);
}
