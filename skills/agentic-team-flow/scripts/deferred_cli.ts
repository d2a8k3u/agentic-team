import { dirname } from "node:path";
import {
  checkBook,
  checkedAddition,
  DISPATCHER,
  type Entry,
  EXIT_OK,
  EXIT_USAGE,
  highestNumbers,
  parseBook,
  type Rules,
  renderEntry,
  UsageError,
} from "./book_core.ts";
import { withBookLock } from "./book_lock.ts";
import { appendWithStatus, loadRules, refusalLine, standingStopLines } from "./book_shell.ts";
import { type CliIo, wantsHelp } from "./cli.ts";
import {
  APPROVAL_TITLE,
  approvalDecisions,
  approvedKeys,
  CLAIM_TITLE,
  claimDecision,
  DIRECTORY_REMOVED,
  hasClaim,
  hasOutcome,
  KEY_PATTERN,
  NOT_RUN_ARGUMENT,
  OUTCOME_TITLE,
  type Outcome,
  openHandoverGate,
  outcomeDecision,
  parseOutcome,
  runBlock,
  type StoredRecord,
  WORK_ORDER_PATTERN,
} from "./deferred_core.ts";
import { claimRecord, readUnsettled, runDirectory, StoreUnreadable } from "./deferred_shell.ts";
import { parsesAsShell } from "./shell_syntax.ts";
import { stampOf } from "./stamp.ts";

const NO_KEYS_ARGUMENT = "none";
const COMMAND_USAGES = {
  approve: `approve BOOK WO-n KEY...|${NO_KEYS_ARGUMENT}`,
  claim: "claim BOOK WO-n KEY",
  outcome: `outcome BOOK WO-n KEY EXIT|${NOT_RUN_ARGUMENT}`,
} as const;
const USAGE = `usage: deferred.ts {${Object.keys(COMMAND_USAGES).join(",")}} BOOK WO-n ...`;
const ID_SEPARATOR = " ";

type CommandName = keyof typeof COMMAND_USAGES;

type DeferredCommand =
  | { readonly name: "approve"; readonly keys: readonly string[] }
  | { readonly name: "claim"; readonly key: string }
  | { readonly name: "outcome"; readonly key: string; readonly outcome: Outcome };

interface Call {
  readonly book: string;
  readonly gate: string;
  readonly command: DeferredCommand;
}

interface GateSite {
  readonly text: string;
  readonly entries: readonly Entry[];
  readonly gate: Entry;
  readonly flowDir: string;
  readonly stamp: string;
  readonly rules: Rules;
}

interface BookStep {
  readonly addition: string;
  readonly result: readonly string[];
}

export function main(argv: readonly string[], io: CliIo): number {
  if (wantsHelp(argv)) {
    io.out(USAGE);
    return EXIT_OK;
  }
  try {
    const call = parseCall(argv);
    const now = io.now();
    const lines = withBookLock(call.book, () =>
      appendWithStatus(call.book, now, io.err, (text) => bookStep(call, text, stampOf(now))),
    );
    io.out(lines.join("\n"));
    return EXIT_OK;
  } catch (error) {
    const refusal = refusalLine(error);
    if (refusal === null) throw error;
    io.err(refusal);
    return EXIT_USAGE;
  }
}

function parseCall(argv: readonly string[]): Call {
  const [name = "", book, gate, ...rest] = argv;
  if (!isCommandName(name)) throw new UsageError(USAGE);
  const command = parseCommand(name, rest);
  if (book === undefined || gate === undefined || command === null) throw usageOf(name);
  if (!WORK_ORDER_PATTERN.test(gate)) throw usageOf(name);
  return { book, gate, command };
}

function isCommandName(name: string): name is CommandName {
  return Object.hasOwn(COMMAND_USAGES, name);
}

function usageOf(name: CommandName): UsageError {
  return new UsageError(`usage: deferred.ts ${COMMAND_USAGES[name]}`);
}

function parseCommand(name: CommandName, rest: readonly string[]): DeferredCommand | null {
  const [key = "", outcomeArgument, ...surplus] = rest;
  if (name === "approve") {
    if (rest.length === 1 && key === NO_KEYS_ARGUMENT) return { name, keys: [] };
    return rest.length > 0 && rest.every(isKey) ? { name, keys: [...new Set(rest)] } : null;
  }
  if (!isKey(key) || surplus.length > 0) return null;
  if (name === "claim") return outcomeArgument === undefined ? { name, key } : null;
  const outcome = outcomeArgument === undefined ? null : parseOutcome(outcomeArgument);
  return outcome === null ? null : { name, key, outcome };
}

function isKey(argument: string): boolean {
  return KEY_PATTERN.test(argument);
}

function bookStep(call: Call, text: string, stamp: string): BookStep {
  const stopLines = standingStopLines(call.book, text);
  if (stopLines.length > 0) throw new UsageError(`run-stop stands: ${stopLines[0]}`);
  const rules = loadRules();
  const problems = checkBook(text, rules.roles, rules.matrix, null);
  if (problems.length > 0) throw new UsageError(`book invalid: ${problems[0]}`);
  const { entries } = parseBook(text);
  const gate = openHandoverGate(entries);
  if (gate?.id !== call.gate) {
    throw new UsageError(`${call.gate} is not the newest open handover gate`);
  }
  const site = { text, entries, gate, flowDir: dirname(call.book), stamp, rules };
  const { command } = call;
  if (command.name === "approve") return approved(site, command.keys);
  if (command.name === "claim") return claimed(site, command.key);
  return outcomeRecorded(site, command.key, command.outcome);
}

function unsettledRecords(site: GateSite): readonly StoredRecord[] {
  return refusingUnreadableStore(() => readUnsettled(site.flowDir, site.entries));
}

function refusingUnreadableStore<Result>(access: () => Result): Result {
  try {
    return access();
  } catch (error) {
    if (error instanceof StoreUnreadable) throw new UsageError(error.message);
    throw error;
  }
}

function notPending(key: string): UsageError {
  return new UsageError(`${key} is not a pending deferred command`);
}

function approved(site: GateSite, keys: readonly string[]): BookStep {
  const stored = unsettledRecords(site);
  const missing = keys.find(
    (key) => !stored.some((record) => record.kind === "pending" && record.key === key),
  );
  if (missing !== undefined) throw notPending(missing);
  return decisions(site, APPROVAL_TITLE, approvalDecisions(site.gate.id, keys));
}

function claimed(site: GateSite, key: string): BookStep {
  const gate = site.gate.id;
  if (!approvedKeys(site.entries, site.gate).has(key)) {
    throw new UsageError(`${key} is not approved at gate ${gate}`);
  }
  const stored = unsettledRecords(site);
  const isTaken =
    hasClaim(site.entries, gate, key) ||
    hasOutcome(site.entries, gate, key) ||
    isClaimed(stored, gate, key);
  if (isTaken) throw alreadyClaimed(gate, key);
  const pending = stored.find((record) => record.kind === "pending" && record.key === key);
  if (pending?.kind !== "pending") throw notPending(key);
  const directory = runDirectory(pending.record.cwd);
  if (directory === "linked") throw new UsageError(`${key} directory is reached through a link`);
  if (directory === "real" && !parsesAsShell(pending.record.command)) {
    throw new UsageError(`${key} is not a complete shell command`);
  }
  const { addition } =
    directory === "absent"
      ? decisions(site, OUTCOME_TITLE, [outcomeDecision(gate, key, { kind: "directory-removed" })])
      : decisions(site, CLAIM_TITLE, [claimDecision(gate, key)]);
  const isClaimedNow = refusingUnreadableStore(() => claimRecord(site.flowDir, gate, key));
  if (!isClaimedNow) throw alreadyClaimed(gate, key);
  return {
    addition,
    result: [directory === "absent" ? DIRECTORY_REMOVED : runBlock(pending.record)],
  };
}

function alreadyClaimed(gate: string, key: string): UsageError {
  return new UsageError(`${key} is already claimed at gate ${gate}`);
}

function isClaimed(stored: readonly StoredRecord[], gate: string, key: string): boolean {
  return stored.some(
    (record) => record.kind === "claimed" && record.gate === gate && record.key === key,
  );
}

function outcomeRecorded(site: GateSite, key: string, outcome: Outcome): BookStep {
  const gate = site.gate.id;
  if (hasOutcome(site.entries, gate, key)) {
    throw new UsageError(`${key} already has an outcome at gate ${gate}`);
  }
  if (!hasClaim(site.entries, gate, key) && !isClaimed(unsettledRecords(site), gate, key)) {
    throw new UsageError(`${key} has no claim at gate ${gate}`);
  }
  return decisions(site, OUTCOME_TITLE, [outcomeDecision(gate, key, outcome)]);
}

function decisions(
  site: GateSite,
  title: string,
  fieldSets: readonly (readonly string[])[],
): BookStep {
  const first = (highestNumbers(site.entries).get("DEC") ?? 0) + 1;
  const parties = { author: DISPATCHER, assignee: null };
  const rendered = fieldSets.map((fields, index) =>
    renderEntry("DEC", first + index, site.stamp, parties, title, fields),
  );
  const { addition, problems } = checkedAddition(site.text, rendered.join("\n\n"), site.rules);
  if (problems.length > 0) throw new UsageError(`book refuses the decision: ${problems[0]}`);
  const ids = rendered.map((_, index) => `DEC-${first + index}`);
  return { addition, result: [ids.join(ID_SEPARATOR)] };
}
