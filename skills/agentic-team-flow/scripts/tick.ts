import { runCli } from "./cli.ts";
import { pidOf, sessionIdOf } from "./tick_core.ts";
import { main, processExists, readFailureText } from "./tick_shell.ts";

const SESSION_PID_ENV = "CLAUDE_PID";
const SESSION_ID_ENV = "CLAUDE_CODE_SESSION_ID";

runCli((argv, io) =>
  main(argv, {
    ...io,
    input: readFailureText,
    sessionPid: pidOf(process.env[SESSION_PID_ENV] ?? ""),
    sessionId: sessionIdOf(process.env[SESSION_ID_ENV]),
    tickPid: process.pid,
    processExists,
  }),
);
