import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stampOf } from "../skills/agentic-team-flow/scripts/stamp.ts";
import { main } from "../skills/agentic-team-flow/scripts/tick_shell.ts";
import { memoryIo, tempDir } from "./support.ts";

export const SKILL_DIR = join(import.meta.dirname, "..", "skills", "agentic-team-flow");
export const TICK_SCRIPT = join(SKILL_DIR, "scripts", "tick.ts");
export const MARK_PREFIX = "mark ";
export const SESSION_PID_ENV = "CLAUDE_PID";
export const HOST_TICK_PID = 4_242;

const HEREDOC_LINE = /^heredoc TICK_EOF_[0-9a-f]{16}$/u;
const LAUNCH_PREFIX = "launch ";
const LINES_BEFORE_RUNNABLE = 2;
const START = new Date(2026, 11, 1, 9, 0);
const STEP_MS = 600_000;

export interface Flow {
  readonly root: string;
  readonly dir: string;
  readonly book: string;
  readonly state: string;
  readonly marker: string;
  readonly runStop: string;
}

export interface Call {
  readonly now: Date;
  readonly book?: string;
  readonly data?: string;
  readonly since?: string;
  readonly returned?: string;
  readonly input?: string;
  readonly sessionPid?: number;
  readonly sessionId?: string;
  readonly takeOver?: number;
  readonly woken?: boolean;
  readonly tickPid?: number;
  readonly processExists?: (pid: number) => boolean;
}

export interface Verdict {
  readonly exit: number;
  readonly lines: readonly string[];
  readonly errLines: readonly string[];
}

export interface Launch {
  readonly book: string;
  readonly root: string;
  readonly branch: string;
  readonly skill: string;
  readonly stage: string;
  readonly next: string;
  readonly fix?: string;
}

export function at(step: number): Date {
  return new Date(START.getTime() + step * STEP_MS);
}

export function written(step: number, id: string, parties: string, title: string): string {
  return `${id} · ${stampOf(at(step))} · ${parties} · ${title}`;
}

export function entry(header: string, ...fields: readonly string[]): string {
  return [`## ${header}`, ...fields.map((field) => `- ${field}`)].join("\n");
}

export function flowWith(header: string, entries: readonly string[]): Flow {
  const root = tempDir();
  const dir = join(root, ".agent-docs", "x");
  mkdirSync(dir, { recursive: true });
  const book = join(dir, "book.md");
  writeFileSync(book, `${header}\n${entries.join("\n\n")}\n`);
  return {
    root,
    dir,
    book,
    state: join(dir, "tick.json"),
    marker: join(dir, "flow-active"),
    runStop: join(dir, "run-stop"),
  };
}

export function appendEntries(flow: Flow, ...entries: readonly string[]): void {
  appendFileSync(flow.book, `\n${entries.join("\n\n")}\n`);
}

function option(name: string, value: string | undefined): readonly string[] {
  return value === undefined ? [] : [name, value];
}

function unexpectedProcessLookup(pid: number): never {
  throw new Error(`process lookup nobody expected: ${pid}`);
}

export function withoutSessionPid(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => name !== SESSION_PID_ENV));
}

export function runTick(flow: Flow, call: Call): Verdict {
  const { io, outLines, errLines } = memoryIo(call.now);
  const argv = [
    call.book ?? flow.book,
    ...option("--data", call.data),
    ...option("--since", call.since),
    ...option("--returned", call.returned),
    ...option("--take-over", call.takeOver?.toString()),
    ...(call.woken === true ? ["--woken"] : []),
  ];
  const input = (): string => {
    if (call.input === undefined) throw new Error("stdin read without a failure text");
    return call.input;
  };
  const exit = main(argv, {
    ...io,
    input,
    sessionPid: call.sessionPid ?? null,
    sessionId: call.sessionId ?? null,
    tickPid: call.tickPid ?? HOST_TICK_PID,
    processExists: call.processExists ?? unexpectedProcessLookup,
  });
  return { exit, lines: outLines.join("\n").split("\n"), errLines };
}

export function shown(verdict: Verdict): readonly string[] {
  assert.deepEqual([verdict.exit, verdict.errLines], [0, []]);
  assert.match(verdict.lines.at(-1) ?? "", HEREDOC_LINE);
  return verdict.lines.slice(0, -1);
}

export function launchJson(verdict: Verdict): string {
  const [verdictLine = "", launchLine = ""] = shown(verdict);
  assert.equal(verdictLine, "relaunch");
  assert.ok(launchLine.startsWith(LAUNCH_PREFIX), launchLine);
  return launchLine.slice(LAUNCH_PREFIX.length);
}

export function launchOf(verdict: Verdict): Launch {
  return JSON.parse(launchJson(verdict));
}

export function markOf(verdict: Verdict): string {
  const markLine = launchOf(verdict).next.split("\n", 1)[0] ?? "";
  assert.ok(markLine.startsWith(MARK_PREFIX), markLine);
  return markLine.slice(MARK_PREFIX.length);
}

export function returnedFrom(launched: Verdict, stop: string, input?: string): Partial<Call> {
  return { since: markOf(launched), returned: stop, input };
}

export function runnableLines(verdict: Verdict): readonly string[] {
  return launchOf(verdict).next.split("\n").slice(LINES_BEFORE_RUNNABLE);
}

export function storedState(flow: Flow) {
  return JSON.parse(readFileSync(flow.state, "utf8"));
}
