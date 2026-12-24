import { linkSync, lstatSync, readFileSync, rmSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { readSmallFile, replaceFile } from "./atomic_file.ts";
import { parseBook } from "./book_core.ts";
import { BookNotFound } from "./book_lock.ts";
import { isSystemError } from "./paths.ts";
import {
  joined,
  joinedBook,
  partName,
  SealBroken,
  type SealedPart,
  sealDigest,
  sealDue,
  sealedParts,
  sealSplit,
} from "./sealed_core.ts";
import { decodeUtf8, utf8OrNull } from "./text.ts";

export type ShownLine = (line: number) => number;

export interface LoadedBook {
  readonly text: string;
  readonly live: string;
  readonly shownLine: ShownLine;
}

interface PartRead {
  readonly text: string;
  readonly sealed: string;
  readonly pending: boolean;
}

interface AssembledBook extends LoadedBook {
  readonly parts: readonly PartRead[];
}

export class BookUnreadable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BookUnreadable";
  }
}

const SEALED_MAX_BYTES = 4_194_304;
const PENDING_SUFFIX = ".part";
const PERMISSION_BITS = 0o777;
const ABSENT_CODE = "ENOENT";
const ABSENT = "absent";
const CHANGED = "changed";
const NOT_UTF8 = "not-utf8";
const TOO_LARGE = "too-large";
const FOREIGN_FILE = "exists";

export function loadBook(book: string): LoadedBook {
  return assembled(book, liveText(book));
}

export function bookFrom(book: string, live: string): LoadedBook {
  return assembled(book, live);
}

function liveText(book: string): string {
  try {
    return decodeUtf8(readFileSync(book), "keep");
  } catch (error) {
    if (!isSystemError(error)) throw error;
    if (error.code === ABSENT_CODE) throw new BookNotFound(book);
    throw new BookUnreadable(`book unreadable: ${book} (${error.code})`);
  }
}

function assembled(book: string, live: string): AssembledBook {
  try {
    const parts = sealedParts(live).map((listed) => partRead(dirname(book), listed));
    const texts = parts.map((part) => part.text);
    return { ...joinedBook(live, texts), live, parts };
  } catch (error) {
    if (!(error instanceof SealBroken)) throw error;
    throw new BookUnreadable(`${basename(book)}: ${error.message}`);
  }
}

function sealedUnreadable(path: string, code: string): BookUnreadable {
  return new BookUnreadable(`sealed book unreadable: ${path} (${code})`);
}

function partRead(flowDir: string, listed: SealedPart): PartRead {
  const sealed = join(flowDir, listed.name);
  const pendingPath = `${sealed}${PENDING_SUFFIX}`;
  for (const path of [sealed, pendingPath, sealed]) {
    const file = readSmallFile(path, SEALED_MAX_BYTES);
    if (file.kind === "absent") continue;
    if (file.kind === "refused") throw sealedUnreadable(path, file.code);
    if (sealDigest(file.bytes) !== listed.digest) throw sealedUnreadable(path, CHANGED);
    const text = utf8OrNull(file.bytes);
    if (text === null) throw sealedUnreadable(path, NOT_UTF8);
    return { text, sealed, pending: path === pendingPath };
  }
  throw sealedUnreadable(sealed, ABSENT);
}

function finishedOlderSeal(newest: PartRead | undefined, warn: (line: string) => void): boolean {
  if (newest === undefined) return false;
  if (newest.pending) {
    namePart(newest.sealed, warn);
    return true;
  }
  finishing(newest.sealed, warn, (pendingPath) => rmSync(pendingPath, { force: true }));
  return false;
}

function namePart(sealed: string, warn: (line: string) => void): void {
  finishing(sealed, warn, (pendingPath) => {
    linkSync(pendingPath, sealed);
    unlinkSync(pendingPath);
  });
}

function finishing(
  sealed: string,
  warn: (line: string) => void,
  step: (pendingPath: string) => void,
): void {
  try {
    step(`${sealed}${PENDING_SUFFIX}`);
  } catch (error) {
    if (!isSystemError(error)) throw error;
    warn(`seal not finished: ${sealed} (${error.code})`);
  }
}

export function sealBook(book: string, warn: (line: string) => void): void {
  const whole = assembled(book, liveText(book));
  if (finishedOlderSeal(whole.parts.at(-1), warn)) return;
  const { entries } = parseBook(whole.text);
  const milestone = sealDue(entries, whole.parts.length);
  if (milestone === null) return;
  const sealed = join(dirname(book), partName(milestone));
  const failure = sealFailure(book, sealed, whole, sealSplit(whole.live, entries, milestone));
  if (failure === null) namePart(sealed, warn);
  else warn(`not sealed: ${sealed} (${failure}); ${basename(book)} stays whole`);
}

function sealFailure(
  book: string,
  sealed: string,
  whole: AssembledBook,
  split: { readonly part: string; readonly live: string },
): string | null {
  if (lstatSync(sealed, { throwIfNoEntry: false }) !== undefined) return FOREIGN_FILE;
  if (Buffer.byteLength(split.part, "utf8") > SEALED_MAX_BYTES) return TOO_LARGE;
  const texts = [...whole.parts.map((part) => part.text), split.part];
  if (joined(split.live, texts) !== whole.text) {
    throw new RangeError(`sealing ${sealed} would change the book`);
  }
  try {
    const mode = statSync(book).mode & PERMISSION_BITS;
    replaceFile(`${sealed}${PENDING_SUFFIX}`, split.part, { mode, durable: true });
    replaceFile(book, split.live, { mode, durable: true });
    return null;
  } catch (error) {
    if (!isSystemError(error) || error.code === undefined) throw error;
    return error.code;
  }
}
