import { recordDeferred } from "../../skills/agentic-team-flow/scripts/deferred_shell.ts";

const [flowDir, command, cwd, role, at] = process.argv.slice(2);
if (
  flowDir === undefined ||
  command === undefined ||
  cwd === undefined ||
  role === undefined ||
  at === undefined
) {
  throw new Error("usage: record_deferred.ts FLOW_DIR COMMAND CWD ROLE AT");
}

recordDeferred(flowDir, { command, cwd, role, workOrder: null, at: Number(at) });
