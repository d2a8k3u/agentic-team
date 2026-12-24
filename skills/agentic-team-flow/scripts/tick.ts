import { runCli } from "./cli.ts";
import { pidOf } from "./tick_core.ts";
import { main, processExists, readFailureText } from "./tick_shell.ts";

const SESSION_PID_ENV = "CLAUDE_PID";

runCli((argv, io) =>
  main(argv, {
    ...io,
    input: readFailureText,
    sessionPid: pidOf(process.env[SESSION_PID_ENV] ?? ""),
    tickPid: process.pid,
    processExists,
  }),
);
