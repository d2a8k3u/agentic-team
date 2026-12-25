import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runNode } from "./support.ts";

const FLOW_SKILL_DIR = join(import.meta.dirname, "..", "skills", "agentic-team-flow");
export const GUARD_SCRIPT = join(FLOW_SKILL_DIR, "compiled", "guard.js");
export const BOOK_SCRIPT = join(FLOW_SKILL_DIR, "scripts", "book.ts");
export const PROJECT_DIR_ENV = "CLAUDE_PROJECT_DIR";
export const SESSION_ID = "0b0e5a52-7c1d-4f6e-9a3b-2d4c6e8f0a1b";
export const LAUNCHED_SECONDS = 1_798_000_000;

export type Fields = Readonly<Record<string, unknown>>;

export interface GuardRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export function flowDirIn(root: string, slug: string): string {
  const flowDir = join(root, ".agent-docs", slug);
  mkdirSync(flowDir, { recursive: true });
  return flowDir;
}

export function launchedMarker(root: string, fields: Fields = {}): Fields {
  return {
    slug: "s",
    wakeAt: null,
    since: LAUNCHED_SECONDS,
    root,
    sessionId: SESSION_ID,
    ...fields,
  };
}

export function placeMarker(flowDir: string, marker: Fields): void {
  writeFileSync(join(flowDir, "flow-active"), `${JSON.stringify(marker)}\n`);
}

export function agentCall(cwd: string, command: string, fields: Fields = {}): Fields {
  return {
    session_id: SESSION_ID,
    cwd,
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command },
    agent_id: "agent-1",
    agent_type: "agentic-team:engineer",
    ...fields,
  };
}

export function guard(
  projectDir: string,
  stdin: string,
  extraEnv: NodeJS.ProcessEnv = {},
): GuardRun {
  return runNode(GUARD_SCRIPT, [], {
    env: { ...process.env, ...extraEnv, [PROJECT_DIR_ENV]: projectDir },
    input: stdin,
  });
}
