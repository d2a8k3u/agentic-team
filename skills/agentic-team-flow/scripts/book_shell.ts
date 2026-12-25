import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
import { readSmallFile, replaceFile } from "./atomic_file.ts";
import {
  BAD_RUN_STOP,
  BRIEF_NAME,
  bookStatus,
  buildMatrix,
  checkBook,
  checkedAddition,
  contentLines,
  DOCUMENT_SUFFIX,
  type Entry,
  EXIT_INVALID_BOOK,
  EXIT_OK,
  EXIT_USAGE,
  fieldValue,
  HANDOFFS_NAME,
  handoffProblems,
  highestNumbers,
  ID_PATTERN,
  KINDS,
  type Kind,
  type Mark,
  nextAction,
  nextIds,
  PACKETS_DIR_NAME,
  packetProblems,
  parseBook,
  parseHandoffs,
  parseMark,
  problemsAt,
  RUN_STOP_NAME,
  RUN_STOP_NOT_KEPT,
  type Rules,
  readTargets,
  renderEntry,
  reservedAuthorProblems,
  runProblems,
  SUMMARY_HEADING,
  summaryLines,
  USER,
  UsageError,
  VALID,
} from "./book_core.ts";
import {
  BookUnreadable,
  bookFrom,
  type LoadedBook,
  loadBook,
  type ShownLine,
} from "./book_files.ts";
import { BookLockTimeout, BookLockUnavailable, BookNotFound, withBookLock } from "./book_lock.ts";
import { type CliIo, wantsHelp } from "./cli.ts";
import { deferredGateLines } from "./deferred_shell.ts";
import { metricLines } from "./metrics_core.ts";
import { isSystemError } from "./paths.ts";
import { holdLine } from "./queue_shell.ts";
import { readRestarts } from "./restart_shell.ts";
import { ROLES_PATH, rosterRoles } from "./roster.ts";
import { gateKind, nextReport } from "./stage_core.ts";
import { dateOf, stampOf } from "./stamp.ts";
import { liveSuffix } from "./status_core.ts";
import { liveCounts, refreshStatusOrWarn } from "./status_shell.ts";
import { decodeUtf8, utf8OrNull } from "./text.ts";

export const HANDOFFS_PATH = join(dirname(ROLES_PATH), HANDOFFS_NAME);
export const BARS_DIR = join(dirname(ROLES_PATH), "bars");

const OPTIONS = {
  since: { type: "string" },
  stop: { type: "boolean" },
  start: { type: "boolean" },
  mark: { type: "boolean" },
  author: { type: "string" },
  to: { type: "string" },
  title: { type: "string" },
  field: { type: "string", multiple: true },
} as const satisfies ParseArgsOptionsConfig;

type OptionName = keyof typeof OPTIONS;

interface CommandShape {
  readonly operands: number;
  readonly options: readonly OptionName[];
  readonly usage: string;
}

const COMMAND_SHAPES: ReadonlyMap<string, CommandShape> = new Map([
  [
    "check",
    {
      operands: 1,
      options: ["since", "stop", "start"],
      usage: "check BOOK [--since N:HEX16] [--stop|--start]",
    },
  ],
  ["next", { operands: 1, options: ["mark"], usage: "next BOOK [--mark]" }],
  ["ids", { operands: 1, options: [], usage: "ids BOOK" }],
  ["status", { operands: 1, options: [], usage: "status BOOK" }],
  ["metrics", { operands: 1, options: [], usage: "metrics BOOK" }],
  ["show", { operands: 2, options: [], usage: "show BOOK ID" }],
  [
    "add",
    {
      operands: 2,
      options: ["author", "to", "title", "field"],
      usage: `add BOOK {${KINDS.join(",")}} --author A [--to R] --title T [--field 'K: v']...`,
    },
  ],
  ["directive", { operands: 3, options: [], usage: "directive BOOK SOURCE ANSWER" }],
]);

const USAGE = `usage: book.ts {${[...COMMAND_SHAPES.keys()].join(",")}} BOOK ...`;
const PARSE_ARGS_ERROR_PREFIX = "ERR_PARSE_ARGS_";
const RUN_STOP_MAX_BYTES = 4_096;
const OPEN_TO_APPEND_WITHOUT_FOLLOWING =
  constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW;
const SYMLINK_NOT_FOLLOWED_CODE = "ELOOP";
const MARK_LINE_END = "\n";
const PACKET_MAX_BYTES = 1_048_576;
const VANISHED_CODE = "ENOENT";
const NOT_UTF8 = "not-utf8";

type Packet =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "unreadable"; readonly code: string };

interface CheckCommand {
  readonly name: "check";
  readonly book: string;
  readonly since: string | null;
  readonly stop: boolean;
  readonly start: boolean;
}

interface DirectiveCommand {
  readonly name: "directive";
  readonly book: string;
  readonly source: string;
  readonly answer: string;
}

type ReadingCommand =
  | CheckCommand
  | { readonly name: "next"; readonly book: string; readonly mark: boolean }
  | { readonly name: "ids" | "status"; readonly book: string }
  | { readonly name: "show"; readonly book: string; readonly entryId: string }
  | DirectiveCommand;

interface MetricsCommand {
  readonly name: "metrics";
  readonly book: string;
}

type BookCommand = ReadingCommand | AddCommand | MetricsCommand;

interface AddCommand {
  readonly name: "add";
  readonly book: string;
  readonly kind: Kind;
  readonly author: string;
  readonly assignee: string | null;
  readonly title: string;
  readonly fields: readonly string[];
}

interface Shown {
  readonly shown: readonly string[];
  readonly problems: readonly string[];
}

interface ShownEntry extends Shown {
  readonly handover: readonly string[];
}

interface Printed {
  readonly exit: number;
  readonly lines: readonly string[];
}

export function main(argv: readonly string[], io: CliIo): number {
  if (wantsHelp(argv)) {
    io.out(helpUsage(argv));
    return EXIT_OK;
  }
  try {
    const command = parseCommand(argv);
    return withBookLock(command.book, () => {
      if (command.name === "add") return addToBook(command, io);
      const loaded = loadBook(command.book);
      return command.name === "metrics"
        ? printMetrics(command.book, loaded, io)
        : run(command, loaded, io);
    });
  } catch (error) {
    const refusal = refusalLine(error);
    if (refusal === null) throw error;
    io.err(refusal);
    return EXIT_USAGE;
  }
}

function helpUsage(argv: readonly string[]): string {
  const shape = COMMAND_SHAPES.get(argv[0] ?? "");
  return shape === undefined ? USAGE : `usage: book.ts ${shape.usage}`;
}

function isRefusal(error: unknown): error is Error {
  return (
    error instanceof UsageError ||
    error instanceof BookNotFound ||
    error instanceof BookLockTimeout ||
    error instanceof BookLockUnavailable ||
    error instanceof BookSwapped ||
    error instanceof BookUnreadable
  );
}

export function refusalLine(error: unknown): string | null {
  if (!isRefusal(error)) return null;
  return error instanceof BookSwapped ? `error: ${error.message}` : error.message;
}

function parseCommand(argv: readonly string[]): BookCommand {
  const { values, positionals } = parsedArgs(argv);
  const [name = "", ...operands] = positionals;
  const shape = COMMAND_SHAPES.get(name);
  if (shape === undefined) throw new UsageError(USAGE);
  const foreign = Object.keys(values).filter((key) => !isOptionOf(shape, key));
  if (operands.length !== shape.operands || foreign.length > 0) {
    throw new UsageError(`usage: book.ts ${shape.usage}`);
  }
  const book = operand(operands, 0);
  switch (name) {
    case "check":
      return checkCommand(book, values);
    case "next":
      return { name, book, mark: values.mark ?? false };
    case "ids":
    case "status":
    case "metrics":
      return { name, book };
    case "show":
      return { name, book, entryId: operand(operands, 1) };
    case "add":
      return addCommand(book, operand(operands, 1), values, shape);
    case "directive":
      return { name, book, source: operand(operands, 1), answer: operand(operands, 2) };
    default:
      throw new RangeError(`command ${name} has a shape but no parser`);
  }
}

function parsedArgs(argv: readonly string[]): ReturnType<typeof parseAll> {
  try {
    return parseAll(argv);
  } catch (error) {
    if (!isParseArgsError(error)) throw error;
    throw new UsageError(`${USAGE}: ${error.message}`);
  }
}

function parseAll(argv: readonly string[]) {
  return parseArgs({ args: [...argv], options: OPTIONS, allowPositionals: true, strict: true });
}

export function isParseArgsError(error: unknown): error is Error {
  return (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string" &&
    error.code.startsWith(PARSE_ARGS_ERROR_PREFIX)
  );
}

function isOptionOf(shape: CommandShape, key: string): boolean {
  return shape.options.some((option) => option === key);
}

function operand(operands: readonly string[], index: number): string {
  const value = operands[index];
  if (value === undefined) throw new RangeError(`operand ${index} missing after count check`);
  return value;
}

function checkCommand(
  book: string,
  { since, stop = false, start = false }: ReturnType<typeof parseAll>["values"],
): CheckCommand {
  if (start && stop) throw new UsageError("--start and --stop exclude each other");
  return { name: "check", book, since: since ?? null, stop, start };
}

function addCommand(
  book: string,
  kind: string,
  values: ReturnType<typeof parseAll>["values"],
  shape: CommandShape,
): AddCommand {
  const { author, to, title, field } = values;
  if (!isKind(kind) || author === undefined || title === undefined) {
    throw new UsageError(`usage: book.ts ${shape.usage}`);
  }
  return { name: "add", book, kind, author, assignee: to ?? null, title, fields: field ?? [] };
}

function isKind(value: string): value is Kind {
  return KINDS.some((kind) => kind === value);
}

function run(command: ReadingCommand, { text, shownLine }: LoadedBook, io: CliIo): number {
  if (command.name === "ids") {
    io.out(nextIds(parseBook(text).entries));
    return EXIT_OK;
  }
  if (command.name === "directive") {
    return appendDirective(command, text, io);
  }
  const since =
    command.name === "check" && command.since !== null ? parseMark(command.since) : null;
  const holdAtStart = command.name === "check" && command.start ? holdOf(command.book, text) : null;
  if (holdAtStart !== null) {
    io.out(holdAtStart);
    return EXIT_OK;
  }
  const stopMark = command.name === "check" ? stopMarkOf(since, command.stop) : null;
  if (stopMark !== null) {
    const runLines = runProblems(text, stopMark);
    if (runLines.length > 0) return stopRun(command.book, stopMark, runLines, io);
  }
  const stopLines = standingStopLines(command.book, text);
  if (stopLines.length > 0) {
    printLines(io, stopLines);
    return EXIT_INVALID_BOOK;
  }
  const rules = loadRules();
  const problems = problemsAt(checkBook(text, rules.roles, rules.matrix, since), shownLine);
  if (command.name === "check")
    problems.push(...packetsProblems(dirname(command.book), rules.roles));
  if (problems.length > 0) {
    printLines(io, problems);
    return EXIT_INVALID_BOOK;
  }
  if (command.name === "show") return show(text, command.entryId, dirname(command.book), io);
  const { entries } = parseBook(text);
  if (command.name === "next") {
    io.out(
      command.mark
        ? nextReport(text, entries, holdLine(dirname(command.book), entries))
        : nextAction(entries),
    );
  } else if (command.name === "status") {
    io.out(`${bookStatus(entries)}${liveSuffix(liveCounts(dirname(command.book), entries))}`);
  } else {
    io.out(VALID);
  }
  return EXIT_OK;
}

function printMetrics(bookPath: string, { text, shownLine }: LoadedBook, io: CliIo): number {
  const [firstProblem, ...more] = metricsProblems(bookPath, text, shownLine);
  if (firstProblem !== undefined) {
    const hidden = more.length === 0 ? "" : ` · +${more.length} more`;
    io.err(`metrics: ${firstProblem}${hidden}`);
    return EXIT_USAGE;
  }
  printLines(io, metricLines(parseBook(text).entries, readRestarts(dirname(bookPath))));
  return EXIT_OK;
}

function metricsProblems(bookPath: string, text: string, shownLine: ShownLine): readonly string[] {
  const stopLines = linesSinceRunStop(bookPath, text) ?? [];
  if (stopLines.length > 0) return stopLines;
  const rules = loadRules();
  return problemsAt(checkBook(text, rules.roles, rules.matrix, null), shownLine);
}

function holdOf(bookPath: string, text: string): string | null {
  return holdLine(dirname(bookPath), parseBook(text).entries);
}

function printLines(io: CliIo, lines: readonly string[]): void {
  io.out(lines.join("\n"));
}

function stopMarkOf(since: Mark | null, stopRequested: boolean): Mark | null {
  if (!stopRequested) return null;
  if (since === null) throw new UsageError("--stop needs --since");
  return since;
}

function stopFileOf(bookPath: string): string {
  return join(dirname(bookPath), RUN_STOP_NAME);
}

function stopRun(bookPath: string, mark: Mark, lines: readonly string[], io: CliIo): number {
  printLines(io, lines);
  try {
    recordRunStop(bookPath, mark);
  } catch (error) {
    if (!isSystemError(error)) throw error;
    io.err(`${RUN_STOP_NOT_KEPT}: ${error.message}`);
  }
  return EXIT_INVALID_BOOK;
}

export function recordRunStop(bookPath: string, mark: Mark): void {
  replaceFile(stopFileOf(bookPath), `${mark.token}${MARK_LINE_END}`);
}

function linesSinceRunStop(bookPath: string, text: string): string[] | null {
  const mark = standingStop(stopFileOf(bookPath));
  return mark === null ? null : runProblems(text, mark);
}

export function standingStopLines(bookPath: string, text: string): string[] {
  const lines = linesSinceRunStop(bookPath, text);
  if (lines?.length === 0) rmSync(stopFileOf(bookPath), { force: true });
  return lines ?? [];
}

function standingStop(stopPath: string): Mark | null {
  const stop = readSmallFile(stopPath, RUN_STOP_MAX_BYTES);
  if (stop.kind === "absent") return null;
  if (stop.kind === "refused") throw new UsageError(BAD_RUN_STOP);
  const token = decodedStopToken(stop.bytes);
  try {
    return parseMark(token.endsWith(MARK_LINE_END) ? token.slice(0, -1) : token);
  } catch (error) {
    if (error instanceof UsageError) throw new UsageError(BAD_RUN_STOP);
    throw error;
  }
}

function decodedStopToken(content: Uint8Array): string {
  try {
    return decodeUtf8(content, "keep");
  } catch (error) {
    if (error instanceof TypeError) throw new UsageError(BAD_RUN_STOP);
    throw error;
  }
}

export function loadRules(): Rules {
  const roles = rosterRoles();
  const { rows, problems } = parseHandoffs(readUtf8(HANDOFFS_PATH));
  const allProblems = [...problems, ...handoffProblems(rows, roles)];
  if (allProblems.length > 0) {
    throw new UsageError(allProblems.map((problem) => `${HANDOFFS_NAME}: ${problem}`).join("\n"));
  }
  return { roles, matrix: buildMatrix(rows, roles) };
}

export function packetsProblems(flowDir: string, roles: ReadonlySet<string>): string[] {
  const folder = join(flowDir, PACKETS_DIR_NAME);
  if (!isDirectory(folder)) return [];
  const names = documentNames(folder).sort();
  const bars = new Set(
    documentNames(BARS_DIR).map((name) => name.slice(0, -DOCUMENT_SUFFIX.length)),
  );
  return names.flatMap((name) => {
    const packet = readPacket(join(folder, name));
    return packet.kind === "text"
      ? packetProblems(name, packet.text, roles, bars)
      : [`${PACKETS_DIR_NAME}/${name}: unreadable (${packet.code})`];
  });
}

function readPacket(path: string): Packet {
  const file = readSmallFile(path, PACKET_MAX_BYTES);
  if (file.kind === "absent") return { kind: "unreadable", code: VANISHED_CODE };
  if (file.kind === "refused") return { kind: "unreadable", code: file.code };
  const text = utf8OrNull(file.bytes);
  return text === null ? { kind: "unreadable", code: NOT_UTF8 } : { kind: "text", text };
}

function documentNames(folder: string): string[] {
  return readdirSync(folder).filter((name) => name.endsWith(DOCUMENT_SUFFIX));
}

export class BookSwapped extends Error {
  constructor(bookPath: string) {
    super(`book swapped during append: ${bookPath}`);
    this.name = "BookSwapped";
  }
}

export function withBookFile<Result>(
  book: string,
  work: (text: string) => { readonly addition: string; readonly result: Result },
): Result {
  const descriptor = openWithoutFollowing(book);
  try {
    const { addition, result } = work(decodeUtf8(readFileSync(descriptor), "keep"));
    if (!namesOpenFile(book, descriptor)) throw new BookSwapped(book);
    writeWhole(descriptor, addition);
    return result;
  } finally {
    closeSync(descriptor);
  }
}

export type BookWork<Result> = (
  text: string,
  shownLine: ShownLine,
) => { readonly addition: string; readonly result: Result };

export function withBook<Result>(book: string, work: BookWork<Result>): Result {
  return withBookFile(book, (live) => {
    const { text, shownLine } = bookFrom(book, live);
    return work(text, shownLine);
  });
}

export function appendWithStatus<Result>(
  book: string,
  now: Date,
  warn: (line: string) => void,
  work: BookWork<Result>,
): Result {
  const { result, written } = withBook(book, (text, shownLine) => {
    const { addition, result } = work(text, shownLine);
    return { addition, result: { result, written: addition === "" ? null : text + addition } };
  });
  if (written !== null) refreshStatusOrWarn(book, written, now, warn);
  return result;
}

function openWithoutFollowing(book: string): number {
  try {
    return openSync(book, OPEN_TO_APPEND_WITHOUT_FOLLOWING);
  } catch (error) {
    if (isSystemError(error) && error.code === SYMLINK_NOT_FOLLOWED_CODE) {
      throw new BookSwapped(book);
    }
    throw error;
  }
}

function namesOpenFile(path: string, descriptor: number): boolean {
  const named = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  const open = fstatSync(descriptor, { bigint: true });
  return named !== undefined && named.dev === open.dev && named.ino === open.ino;
}

function writeWhole(descriptor: number, text: string): void {
  const bytes = Buffer.from(text, "utf8");
  let written = 0;
  while (written < bytes.length) written += writeSync(descriptor, bytes, written);
}

function addToBook(command: AddCommand, io: CliIo): number {
  const now = io.now();
  const { exit, lines } = appendWithStatus(command.book, now, io.err, (text, shownLine) =>
    checkedEntry(command, text, stampOf(now), shownLine),
  );
  printLines(io, lines);
  return exit;
}

function checkedEntry(
  command: AddCommand,
  text: string,
  stamp: string,
  shownLine: ShownLine,
): { readonly addition: string; readonly result: Printed } {
  const stopLines = standingStopLines(command.book, text);
  if (stopLines.length > 0) return refusedAddition(stopLines);
  const number = (highestNumbers(parseBook(text).entries).get(command.kind) ?? 0) + 1;
  const parties = { author: command.author, assignee: command.assignee };
  const entry = renderEntry(command.kind, number, stamp, parties, command.title, command.fields);
  const reserved = reservedAuthorProblems(parseBook(entry).entries);
  if (reserved.length > 0) return refusedAddition(reserved);
  const { addition, problems } = checkedAddition(text, entry, loadRules());
  if (problems.length > 0) return refusedAddition(problemsAt(problems, shownLine));
  return { addition, result: { exit: EXIT_OK, lines: [`${command.kind}-${number}`] } };
}

function refusedAddition(lines: readonly string[]): {
  readonly addition: string;
  readonly result: Printed;
} {
  return { addition: "", result: { exit: EXIT_INVALID_BOOK, lines } };
}

function appendDirective(command: DirectiveCommand, bookText: string, io: CliIo): number {
  const { book, source, answer } = command;
  const brief = join(dirname(book), BRIEF_NAME);
  if (!isFile(brief)) {
    io.err(`brief not found: ${brief}`);
    return EXIT_USAGE;
  }
  const now = io.now();
  const directive = `- ${dateOf(now)} · ${source} · ${answer}\n`;
  withBookFile(brief, (text) => {
    const separator = text === "" || text.endsWith("\n") ? "" : "\n";
    return { addition: `${separator}${directive}`, result: null };
  });
  refreshStatusOrWarn(book, bookText, now, io.err);
  io.out(VALID);
  return EXIT_OK;
}

function show(text: string, entryId: string, flowDir: string, io: CliIo): number {
  const { shown, problems, handover } = showEntry(text, entryId, flowDir);
  printLines(io, [...shown, ...problems, ...handover]);
  return problems.length > 0 ? EXIT_INVALID_BOOK : EXIT_OK;
}

function showEntry(text: string, entryId: string, flowDir: string): ShownEntry {
  const { entries } = parseBook(text);
  const entry = entries.find((candidate) => candidate.id === entryId);
  if (entry === undefined) throw new UsageError(`${entryId} not in book`);
  const lines = contentLines(text);
  const shown = entryLines(lines, entries, entry);
  if (entry.kind !== "WO" || entry.assignee !== USER) return { shown, problems: [], handover: [] };
  const expansion = gateExpansion(lines, entries, entry, flowDir);
  return {
    shown: [...shown, ...expansion.shown],
    problems: expansion.problems,
    handover: gateKind(entry) === "handover" ? handoverLines(flowDir, entries) : [],
  };
}

function handoverLines(flowDir: string, entries: readonly Entry[]): readonly string[] {
  return [...metricLines(entries, readRestarts(flowDir)), ...deferredGateLines(flowDir, entries)];
}

function entryLines(lines: readonly string[], entries: readonly Entry[], entry: Entry): string[] {
  const later = entries.filter((other) => other.line > entry.line).map((other) => other.line);
  const end = later.length > 0 ? Math.min(...later) - 1 : lines.length;
  return lines.slice(entry.line - 1, end).filter((line) => line.trim() !== "");
}

function gateExpansion(
  lines: readonly string[],
  entries: readonly Entry[],
  gate: Entry,
  flowDir: string,
): Shown {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const shown: string[] = [];
  const problems: string[] = [];
  for (const target of readTargets(gate)) {
    const referenced = byId.get(target);
    if (referenced?.kind === "DEC") {
      shown.push(`${referenced.id}: ${fieldValue(referenced, "Decision")}`);
    } else if (referenced !== undefined) {
      shown.push(...entryLines(lines, entries, referenced));
    } else if (ID_PATTERN.test(target)) {
      problems.push(`${target}: not in book`);
    } else if (target.endsWith(DOCUMENT_SUFFIX)) {
      const summary = documentSummary(flowDir, target);
      shown.push(...summary.shown);
      problems.push(...summary.problems);
    }
  }
  return { shown, problems };
}

function documentSummary(flowDir: string, name: string): Shown {
  const path = resolve(flowDir, name);
  if (!isFile(path)) return { shown: [], problems: [`${name}: missing`] };
  const summary = summaryLines(readUtf8(path));
  if (summary === null) return { shown: [], problems: [`${name}: no ${SUMMARY_HEADING}`] };
  return { shown: [`${name}:`, ...summary], problems: [] };
}

function readUtf8(path: string): string {
  return decodeUtf8(readFileSync(path), "keep");
}

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
}
