import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

interface AgentOptions {
  readonly agentType: string;
  readonly schema: { readonly additionalProperties?: unknown };
  readonly label: string;
}

export interface AgentCall {
  readonly prompt: string;
  readonly options: AgentOptions;
}

export interface DriverResult {
  readonly stop: string;
  readonly items: readonly string[];
  readonly next: string;
}

export type Respond = (call: AgentCall, index: number) => Promise<unknown>;
type DriverBody = (...values: unknown[]) => Promise<unknown>;

const DRIVER = join(dirname(import.meta.dirname), "workflows", "team-flow.js");
const DRIVER_SOURCE = readFileSync(DRIVER, "utf8").replace("export const meta", "const meta");
const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (
  ...params: string[]
) => DriverBody;
export const HEX = "0123456789abcdef";
export const STAGE = "design-1";
export const RUN_ARGS = {
  book: "/flow/book.md",
  root: "/project",
  branch: "feat/x",
  skill: "/skill",
  stage: STAGE,
};

export function nextText(entries: number, stage: string, ...lines: string[]): string {
  return [`mark ${entries}:${HEX}`, `stage ${stage}`, ...lines].join("\n");
}

export function done(id: string, next: string): { reply: string; check: string; next: string } {
  return { reply: `${id} done → none`, check: "ok", next };
}

export function stageArgs(next: string): Record<string, string> {
  return { ...RUN_ARGS, next };
}

export async function runDriver(
  args: Record<string, string>,
  respond: Respond,
): Promise<{ result: DriverResult; calls: AgentCall[]; maxRunning: number }> {
  const calls: AgentCall[] = [];
  let running = 0;
  let maxRunning = 0;
  const agent = async (prompt: string, options: AgentOptions): Promise<unknown> => {
    const call = { prompt, options };
    calls.push(call);
    running += 1;
    maxRunning = Math.max(maxRunning, running);
    try {
      return await respond(call, calls.length - 1);
    } finally {
      running -= 1;
    }
  };
  const body = new AsyncFunction("args", "agent", "phase", "log", DRIVER_SOURCE);
  const result = (await body(
    args,
    agent,
    () => {},
    () => {},
  )) as DriverResult;
  return { result, calls, maxRunning };
}
