import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { performance } from "node:perf_hooks";

const LOG_MODE = 0o600;
const REASON_COMMAND_CHARS = 80;
const MS_PER_SECOND = 1000;
const KILL_SIGNAL = "SIGKILL";
const NO_LIVE_MEMBER_CODES: ReadonlySet<unknown> = new Set(["ESRCH", "EPERM"]);
const DEADLINE_SPENT = "append deadline";

export interface TestRun {
  readonly result: "green" | "red";
  readonly reason: string;
  readonly elapsedMs: number;
}

type CommandEnd =
  | { readonly kind: "exited"; readonly status: number | NodeJS.Signals | null }
  | { readonly kind: "timed out" }
  | { readonly kind: "not run"; readonly message: string };

const TIMED_OUT: CommandEnd = { kind: "timed out" };

export async function runTestCommands(
  cwd: string,
  commands: readonly string[],
  limitMs: number,
  logPath: string,
): Promise<TestRun> {
  if (limitMs <= 0) return { result: "red", reason: notRun(DEADLINE_SPENT), elapsedMs: 0 };
  const startedAt = performance.now();
  const elapsedMs = (): number => Math.round(performance.now() - startedAt);
  let logFd: number;
  try {
    logFd = openSync(logPath, "wx", LOG_MODE);
  } catch (error) {
    return { result: "red", reason: notRun(messageOf(error)), elapsedMs: elapsedMs() };
  }
  try {
    for (const command of commands) {
      const remainingMs = limitMs - (performance.now() - startedAt);
      const end = remainingMs > 0 ? await runCommand(cwd, command, logFd, remainingMs) : TIMED_OUT;
      const reason = redReason(end, command, limitMs);
      if (reason !== undefined) return { result: "red", reason, elapsedMs: elapsedMs() };
    }
    return { result: "green", reason: "", elapsedMs: elapsedMs() };
  } finally {
    closeSync(logFd);
  }
}

export function killGroup(pid: number | undefined, kill = process.kill): void {
  if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 0) return;
  try {
    kill(-pid, KILL_SIGNAL);
  } catch (error) {
    if (!groupHasNoLiveMember(error)) throw error;
  }
}

function groupHasNoLiveMember(killError: unknown): boolean {
  return (
    killError instanceof Error && "code" in killError && NO_LIVE_MEMBER_CODES.has(killError.code)
  );
}

function runCommand(
  cwd: string,
  command: string,
  logFd: number,
  remainingMs: number,
): Promise<CommandEnd> {
  return new Promise((resolve, reject) => {
    let child: ChildProcess;
    try {
      child = spawn("sh", ["-c", command], {
        cwd,
        detached: true,
        stdio: ["ignore", logFd, logFd],
      });
    } catch (error) {
      resolve({ kind: "not run", message: messageOf(error) });
      return;
    }
    let timedOut = false;
    const killGroupOrReject = (): void => {
      try {
        killGroup(child.pid);
      } catch (error) {
        reject(error);
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroupOrReject();
    }, remainingMs);
    child.once("error", (error) => {
      clearTimeout(timer);
      resolve({ kind: "not run", message: error.message });
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      killGroupOrReject();
      resolve(timedOut ? TIMED_OUT : { kind: "exited", status: code ?? signal });
    });
  });
}

function redReason(end: CommandEnd, command: string, limitMs: number): string | undefined {
  if (end.kind === "timed out") return `timed out after ${limitMs / MS_PER_SECOND} s`;
  if (end.kind === "not run") return notRun(end.message);
  if (end.status === 0) return undefined;
  return `\`${command.slice(0, REASON_COMMAND_CHARS)}\` exit ${end.status}`;
}

function notRun(cause: string): string {
  return `not run: ${cause}`;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
