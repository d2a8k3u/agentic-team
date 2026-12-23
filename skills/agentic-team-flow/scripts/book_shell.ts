import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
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
  loadRoles,
  type Mark,
  markOf,
  nextAction,
  nextIds,
  PACKET_CAP,
  PACKETS_DIR_NAME,
  packetProblems,
  parseBook,
  parseHandoffs,
  parseMark,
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
import { BookLockTimeout, BookLockUnavailable, BookNotFound, withBookLock } from "./book_lock.ts";
import { type CliIo, wantsHelp } from "./cli.ts";
import { isSystemError } from "./paths.ts";
import { decodeUtf8 } from "./text.ts";

export const ROLES_PATH = join(import.meta.dirname, "..", "references", "roles.md");
export const HANDOFFS_PATH = join(dirname(ROLES_PATH), HANDOFFS_NAME);
export const BARS_DIR = join(dirname(ROLES_PATH), "bars");

const OPTIONS = {
  since: { type: "string" },
  stop: { type: "boolean" },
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
    { operands: 1, options: ["since", "stop"], usage: "check BOOK [--since N:HEX16] [--stop]" },
  ],
  ["next", { operands: 1, options: ["mark"], usage: "next BOOK [--mark]" }],
  ["ids", { operands: 1, options: [], usage: "ids BOOK" }],
  ["status", { operands: 1, options: [], usage: "status BOOK" }],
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
const STOP_TEMP_TOKEN_BYTES = 8;
const STOP_FILE_MODE = 0o600;
export const OPEN_WITHOUT_BLOCKING = constants.O_RDONLY | constants.O_NONBLOCK;
const OPEN_TO_APPEND_WITHOUT_FOLLOWING =
  constants.O_RDWR | constants.O_APPEND | constants.O_NOFOLLOW;
const SYMLINK_NOT_FOLLOWED_CODE = "ELOOP";
const MARK_LINE_END = "\n";

type ReadingCommand =
  | {
      readonly name: "check";
      readonly book: string;
      readonly since: string | null;
      readonly stop: boolean;
    }
  | { readonly name: "next"; readonly book: string; readonly mark: boolean }
  | { readonly name: "ids" | "status"; readonly book: string }
  | { readonly name: "show"; readonly book: string; readonly entryId: string }
  | {
      readonly name: "directive";
      readonly book: string;
      readonly source: string;
      readonly answer: string;
    };

type BookCommand = ReadingCommand | AddCommand;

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
    return withBookLock(command.book, () =>
      command.name === "add" ? addToBook(command, io) : run(command, readUtf8(command.book), io),
    );
  } catch (error) {
    if (!isRefusal(error)) throw error;
    io.err(error instanceof BookSwapped ? `error: ${error.message}` : error.message);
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
    error instanceof BookSwapped
  );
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
      return { name, book, since: values.since ?? null, stop: values.stop ?? false };
    case "next":
      return { name, book, mark: values.mark ?? false };
    case "ids":
    case "status":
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

function isParseArgsError(error: unknown): error is Error {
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

function run(command: ReadingCommand, text: string, io: CliIo): number {
  if (command.name === "ids") {
    io.out(nextIds(parseBook(text).entries));
    return EXIT_OK;
  }
  if (command.name === "directive") {
    return appendDirective(command.book, command.source, command.answer, io);
  }
  const since =
    command.name === "check" && command.since !== null ? parseMark(command.since) : null;
  const stopMark = command.name === "check" ? stopMarkOf(since, command.stop) : null;
  if (stopMark !== null) {
    const runLines = runProblems(text, stopMark);
    if (runLines.length > 0) return stopRun(stopFileOf(command.book), stopMark, runLines, io);
  }
  const stopLines = standingStopLines(command.book, text);
  if (stopLines.length > 0) {
    printLines(io, stopLines);
    return EXIT_INVALID_BOOK;
  }
  const rules = loadRules();
  const problems = checkBook(text, rules.roles, rules.matrix, since);
  if (command.name === "check")
    problems.push(...packetsProblems(dirname(command.book), rules.roles));
  if (problems.length > 0) {
    printLines(io, problems);
    return EXIT_INVALID_BOOK;
  }
  if (command.name === "show") return show(text, command.entryId, dirname(command.book), io);
  const { entries } = parseBook(text);
  if (command.name === "next") {
    if (command.mark) io.out(`mark ${markOf(text, entries).token}`);
    io.out(nextAction(entries));
  } else if (command.name === "status") {
    io.out(bookStatus(entries));
  } else {
    io.out(VALID);
  }
  return EXIT_OK;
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

function stopRun(stopPath: string, mark: Mark, lines: readonly string[], io: CliIo): number {
  printLines(io, lines);
  try {
    replaceStop(stopPath, mark);
  } catch (error) {
    if (!isSystemError(error)) throw error;
    io.err(`${RUN_STOP_NOT_KEPT}: ${error.message}`);
  }
  return EXIT_INVALID_BOOK;
}

function replaceStop(stopPath: string, mark: Mark): void {
  const tempPath = `${stopPath}.${randomBytes(STOP_TEMP_TOKEN_BYTES).toString("hex")}`;
  const descriptor = openSync(tempPath, "wx", STOP_FILE_MODE);
  try {
    try {
      writeSync(descriptor, `${mark.token}${MARK_LINE_END}`);
    } finally {
      closeSync(descriptor);
    }
    renameSync(tempPath, stopPath);
  } catch (error) {
    rmSync(tempPath, { force: true });
    throw error;
  }
}

export function standingStopLines(bookPath: string, text: string): string[] {
  const stopPath = stopFileOf(bookPath);
  const mark = standingStop(stopPath);
  if (mark === null) return [];
  const lines = runProblems(text, mark);
  if (lines.length === 0) rmSync(stopPath, { force: true });
  return lines;
}

function standingStop(stopPath: string): Mark | null {
  const content = readStopFile(stopPath);
  if (content === null) return null;
  const token = decodedStopToken(content);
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

function readStopFile(stopPath: string): Buffer | null {
  let descriptor: number;
  try {
    descriptor = openSync(stopPath, OPEN_WITHOUT_BLOCKING);
  } catch (error) {
    if (!isSystemError(error)) throw error;
    if (error.code === "ENOENT") return null;
    throw new UsageError(BAD_RUN_STOP);
  }
  try {
    if (!fstatSync(descriptor).isFile()) throw new UsageError(BAD_RUN_STOP);
    return readFileSync(descriptor);
  } catch (error) {
    if (isSystemError(error)) throw new UsageError(BAD_RUN_STOP);
    throw error;
  } finally {
    closeSync(descriptor);
  }
}

export function loadRules(): Rules {
  const roles = loadRoles(readUtf8(ROLES_PATH));
  const { rows, problems } = parseHandoffs(readUtf8(HANDOFFS_PATH));
  const allProblems = [...problems, ...handoffProblems(rows, roles)];
  if (allProblems.length > 0) {
    throw new UsageError(allProblems.map((problem) => `${HANDOFFS_NAME}: ${problem}`).join("\n"));
  }
  return { roles, matrix: buildMatrix(rows, roles) };
}

function packetsProblems(flowDir: string, roles: ReadonlySet<string>): string[] {
  const folder = join(flowDir, PACKETS_DIR_NAME);
  if (!isDirectory(folder)) return [];
  const names = documentNames(folder).sort();
  if (names.length > PACKET_CAP) {
    return [`${PACKETS_DIR_NAME}: too many packets (${names.length} > ${PACKET_CAP})`];
  }
  const bars = new Set(
    documentNames(BARS_DIR).map((name) => name.slice(0, -DOCUMENT_SUFFIX.length)),
  );
  return names.flatMap((name) => packetProblems(name, readUtf8(join(folder, name)), roles, bars));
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
  const stamp = stampOf(io.now());
  const { exit, lines } = withBookFile(command.book, (text) => checkedEntry(command, text, stamp));
  printLines(io, lines);
  return exit;
}

function checkedEntry(
  command: AddCommand,
  text: string,
  stamp: string,
): { readonly addition: string; readonly result: Printed } {
  const stopLines = standingStopLines(command.book, text);
  if (stopLines.length > 0) return refusedAddition(stopLines);
  const number = (highestNumbers(parseBook(text).entries).get(command.kind) ?? 0) + 1;
  const parties = { author: command.author, assignee: command.assignee };
  const entry = renderEntry(command.kind, number, stamp, parties, command.title, command.fields);
  const reserved = reservedAuthorProblems(parseBook(entry).entries);
  if (reserved.length > 0) return refusedAddition(reserved);
  const { addition, problems } = checkedAddition(text, entry, loadRules());
  if (problems.length > 0) return refusedAddition(problems);
  return { addition, result: { exit: EXIT_OK, lines: [`${command.kind}-${number}`] } };
}

function refusedAddition(lines: readonly string[]): {
  readonly addition: string;
  readonly result: Printed;
} {
  return { addition: "", result: { exit: EXIT_INVALID_BOOK, lines } };
}

function appendDirective(bookPath: string, source: string, answer: string, io: CliIo): number {
  const brief = join(dirname(bookPath), BRIEF_NAME);
  if (!isFile(brief)) {
    io.err(`brief not found: ${brief}`);
    return EXIT_USAGE;
  }
  const directive = `- ${dateOf(io.now())} · ${source} · ${answer}\n`;
  withBookFile(brief, (text) => {
    const separator = text === "" || text.endsWith("\n") ? "" : "\n";
    return { addition: `${separator}${directive}`, result: null };
  });
  io.out(VALID);
  return EXIT_OK;
}

function show(text: string, entryId: string, flowDir: string, io: CliIo): number {
  const { shown, problems } = showEntry(text, entryId, flowDir);
  printLines(io, [...shown, ...problems]);
  return problems.length > 0 ? EXIT_INVALID_BOOK : EXIT_OK;
}

function showEntry(text: string, entryId: string, flowDir: string): Shown {
  const { entries } = parseBook(text);
  const entry = entries.find((candidate) => candidate.id === entryId);
  if (entry === undefined) throw new UsageError(`${entryId} not in book`);
  const lines = contentLines(text);
  const shown = entryLines(lines, entries, entry);
  if (entry.kind !== "WO" || entry.assignee !== USER) return { shown, problems: [] };
  const expansion = gateExpansion(lines, entries, entry, flowDir);
  return { shown: [...shown, ...expansion.shown], problems: expansion.problems };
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

export function stampOf(date: Date): string {
  return `${dateOf(date)} ${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
}

export function dateOf(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  return `${year}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}
