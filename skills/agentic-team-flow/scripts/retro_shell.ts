import { dirname, join, resolve } from "node:path";
import { readUpTo, replaceFile } from "./atomic_file.ts";
import {
  checkBook,
  checkedAddition,
  DOCUMENT_SUFFIX,
  type Entry,
  EXIT_INVALID_BOOK,
  EXIT_OK,
  EXIT_USAGE,
  FLOW,
  highestNumbers,
  NO_HANDOFF,
  parseBook,
  problemsAt,
  RETRO_TITLE,
  readTargets,
  renderEntry,
  resolvers,
  UsageError,
} from "./book_core.ts";
import type { ShownLine } from "./book_files.ts";
import { withBookLock } from "./book_lock.ts";
import { appendWithStatus, loadRules, refusalLine, standingStopLines } from "./book_shell.ts";
import { type CliIo, wantsHelp } from "./cli.ts";
import { WORK_ORDER_PATTERN } from "./deferred_core.ts";
import { folderKind, ignoreEverything, makeFolder } from "./own_folder.ts";
import { isSystemError } from "./paths.ts";
import { candidateCount, retroProblems } from "./retro_core.ts";
import { acceptedHandover } from "./stage_core.ts";
import { stampOf } from "./stamp.ts";
import { utf8OrNull } from "./text.ts";

export interface RetroIo extends CliIo {
  input(): string;
}

interface Call {
  readonly book: string;
  readonly workOrder: string;
}

interface Recorded {
  readonly exit: number;
  readonly lines: readonly string[];
}

interface BookStep {
  readonly addition: string;
  readonly result: Recorded;
}

const RETRO_ROLE = "retro";
const RETRO_DIR_NAME = "retro";
const RECORD_COMMAND = "record";
const USAGE = `usage: retro.ts ${RECORD_COMMAND} BOOK WO-n`;
const STDIN_DESCRIPTOR = 0;
const CANDIDATES_MAX_BYTES = 64 * 1_024;
const CANDIDATES_TOO_LARGE = `candidates over ${CANDIDATES_MAX_BYTES} bytes`;
const CANDIDATES_NOT_UTF8 = "candidates are not UTF-8";
const NOT_DIRECTORY_CODE = "not-directory";
const UNKNOWN_CODE = "unknown";
const RESULT_TITLE = "Retro recorded";
const NO_CANDIDATES = "no candidates";
const LINE_FEED = "\n";

export function readCandidates(): string {
  const bytes = readUpTo(STDIN_DESCRIPTOR, CANDIDATES_MAX_BYTES + 1);
  if (bytes.length > CANDIDATES_MAX_BYTES) throw new UsageError(CANDIDATES_TOO_LARGE);
  const text = utf8OrNull(bytes);
  if (text === null) throw new UsageError(CANDIDATES_NOT_UTF8);
  return text;
}

export function main(argv: readonly string[], io: RetroIo): number {
  if (wantsHelp(argv)) {
    io.out(USAGE);
    return EXIT_OK;
  }
  try {
    const call = parseCall(argv);
    const candidates = io.input();
    const now = io.now();
    const { exit, lines } = withBookLock(call.book, () =>
      appendWithStatus(call.book, now, io.err, (text, shownLine) =>
        recorded(call, candidates, text, stampOf(now), shownLine),
      ),
    );
    io.out(lines.join(LINE_FEED));
    return exit;
  } catch (error) {
    const refusal = refusalLine(error);
    if (refusal === null) throw error;
    io.err(refusal);
    return EXIT_USAGE;
  }
}

function parseCall(argv: readonly string[]): Call {
  const [command, book, workOrder, ...surplus] = argv;
  if (command !== RECORD_COMMAND || book === undefined || workOrder === undefined) {
    throw new UsageError(USAGE);
  }
  if (surplus.length > 0 || !WORK_ORDER_PATTERN.test(workOrder)) throw new UsageError(USAGE);
  return { book: resolve(book), workOrder };
}

function recorded(
  call: Call,
  candidates: string,
  text: string,
  stamp: string,
  shownLine: ShownLine,
): BookStep {
  const stopLines = standingStopLines(call.book, text);
  if (stopLines.length > 0) throw new UsageError(`run-stop stands: ${stopLines[0]}`);
  const rules = loadRules();
  const invalid = problemsAt(checkBook(text, rules.roles, rules.matrix, null), shownLine);
  if (invalid.length > 0) throw new UsageError(`book invalid: ${invalid[0]}`);
  const { entries } = parseBook(text);
  const accepting = acceptingDecisionOf(entries, call.workOrder);
  const problems = retroProblems(candidates, new Set(entries.map((entry) => entry.id)));
  if (problems.length > 0)
    return { addition: "", result: { exit: EXIT_INVALID_BOOK, lines: problems } };
  const fileName = `${accepting.id}${DOCUMENT_SUFFIX}`;
  const number = (highestNumbers(entries).get("DONE") ?? 0) + 1;
  const result = renderEntry(
    "DONE",
    number,
    stamp,
    { author: RETRO_ROLE, assignee: null },
    RESULT_TITLE,
    [
      `Closes: ${call.workOrder}`,
      `Result: ${resultOf(candidates)}`,
      `Evidence: ${RETRO_DIR_NAME}/${fileName}`,
      `Next: ${NO_HANDOFF}`,
    ],
  );
  const { addition, problems: refusals } = checkedAddition(text, result, rules);
  const [refusal] = problemsAt(refusals, shownLine);
  if (refusal !== undefined) throw new UsageError(`book refuses the result: ${refusal}`);
  writeCandidates(join(dirname(call.book), RETRO_DIR_NAME), fileName, candidates);
  return { addition, result: { exit: EXIT_OK, lines: [`DONE-${number}`] } };
}

function acceptingDecisionOf(entries: readonly Entry[], workOrderId: string): Entry {
  const workOrder = entries.find((entry) => entry.id === workOrderId);
  const accepting = acceptedHandover(entries);
  const isOpenRetroOrder =
    workOrder !== undefined &&
    accepting !== null &&
    workOrder.kind === "WO" &&
    workOrder.author === FLOW &&
    workOrder.assignee === RETRO_ROLE &&
    workOrder.title === RETRO_TITLE &&
    readTargets(workOrder)[0] === accepting.id &&
    !resolvers(entries).has(workOrder.id);
  if (!isOpenRetroOrder) {
    throw new UsageError(`retro refused: ${workOrderId} is not the open retro work order`);
  }
  return accepting;
}

function resultOf(candidates: string): string {
  const count = candidateCount(candidates);
  return count === 0 ? NO_CANDIDATES : `${count} candidates`;
}

function writeCandidates(folder: string, fileName: string, candidates: string): void {
  try {
    if (folderKind(folder) === "absent") makeFolder(folder);
    if (folderKind(folder) !== "directory") throw folderRefused(NOT_DIRECTORY_CODE);
    ignoreEverything(folder);
    replaceFile(join(folder, fileName), withFinalLineFeed(candidates));
  } catch (error) {
    if (!isSystemError(error)) throw error;
    throw folderRefused(error.code ?? UNKNOWN_CODE);
  }
}

function folderRefused(code: string): UsageError {
  return new UsageError(`retro folder refused (${code})`);
}

function withFinalLineFeed(text: string): string {
  return text.endsWith(LINE_FEED) ? text : `${text}${LINE_FEED}`;
}
