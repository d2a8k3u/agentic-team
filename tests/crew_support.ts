import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type Entry, parseBook, parseMark } from "../skills/agentic-team-flow/scripts/book_core.ts";
import { loadBook } from "../skills/agentic-team-flow/scripts/book_files.ts";
import { type AgentCall, runDriver } from "./driver_support.ts";
import { runNode } from "./support.ts";
import { type Flow, launchJson, markOf, SKILL_DIR, type Verdict } from "./tick_support.ts";

const BOOK_CALL = /`node \S+\/book\.ts ([^`]+)`/gu;
const LINES_BEFORE_WORK = 2;

export interface ScriptRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CrewRun {
  readonly stop: string;
  readonly items: readonly string[];
  readonly started: readonly string[];
  readonly nextAfter: ReadonlyMap<string, readonly string[]>;
  readonly dispatcherEntries: number;
}

export type Work = (workOrders: readonly string[]) => Promise<string> | string;
export type Crew = Readonly<Record<string, Work>>;

export function entriesOf(flow: Flow): readonly Entry[] {
  return parseBook(loadBook(flow.book).text).entries;
}

export function script(name: string, args: readonly string[], input = ""): ScriptRun {
  return runNode(join(SKILL_DIR, "scripts", name), args, { input });
}

export function printed(name: string, args: readonly string[], input?: string): readonly string[] {
  const { status, stdout, stderr } = script(name, args, input);
  assert.deepEqual({ status, stderr }, { status: 0, stderr: "" }, `${name} ${args[0]}: ${stdout}`);
  return stdout.trimEnd().split("\n");
}

export function assertHealthy(flow: Flow): void {
  assert.deepEqual(printed("book.ts", ["check", flow.book]), ["ok"]);
  assert.equal(existsSync(flow.runStop), false);
}

async function agentResult({ prompt, options }: AgentCall, crew: Crew) {
  const [role = "", ...ids] = options.label.split(/,? /u);
  const work = crew[role];
  assert.ok(work !== undefined, `agent nobody expected: ${options.label}`);
  const [start = [], finish = [], next = []] = [...prompt.matchAll(BOOK_CALL)].map(
    ([, args = ""]) => args.split(" "),
  );
  assert.deepEqual(printed("book.ts", start), ["ok"], options.label);
  const handedTo = await work(ids);
  return {
    reply: ids.map((id) => `${id} done → ${handedTo}`).join("\n"),
    check: printed("book.ts", finish).join("\n"),
    next: printed("book.ts", next).join("\n"),
  };
}

export async function crewRun(flow: Flow, launched: Verdict, crew: Crew): Promise<CrewRun> {
  const nextAfter = new Map<string, readonly string[]>();
  const args: Record<string, string> = JSON.parse(launchJson(launched));
  let failRun = (_error: unknown) => {};
  const failedAgent = new Promise<never>((_resolve, reject) => {
    failRun = reject;
  });
  const driven = runDriver(args, async (call) => {
    try {
      const returned = await agentResult(call, crew);
      nextAfter.set(call.options.label, returned.next.split("\n").slice(LINES_BEFORE_WORK));
      return returned;
    } catch (error) {
      failRun(error);
      throw error;
    }
  });
  const { result, calls } = await Promise.race([driven, failedAgent]);
  const writtenDuringRun = entriesOf(flow).slice(parseMark(markOf(launched)).entries);
  return {
    stop: result.stop,
    items: result.items,
    started: calls.map((call) => call.options.label),
    nextAfter,
    dispatcherEntries: writtenDuringRun.filter(({ author }) => author === "dispatcher").length,
  };
}
