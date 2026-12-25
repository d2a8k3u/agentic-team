import { createHash } from "node:crypto";
import {
  BOOK_HEADER_PATTERN,
  bookLines,
  ENTRY_PREFIX,
  type Entry,
  HEADER_PATTERN,
  openEntries,
  resolvers,
} from "./book_core.ts";
import { queueDecision } from "./queue_core.ts";
import { stageOf, stagesOf } from "./stage_core.ts";

export interface SealedPart {
  readonly name: string;
  readonly entries: number;
  readonly digest: string;
}

export interface JoinedBook {
  readonly text: string;
  shownLine(line: number): number;
}

export class SealBroken extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "SealBroken";
  }
}

interface Line {
  readonly text: string;
  readonly shown: number;
}

interface Block {
  readonly id: string | null;
  readonly kept: string | null;
  readonly lines: readonly Line[];
}

interface Preamble {
  readonly lines: readonly string[];
  readonly slugIndex: number;
  readonly parts: readonly SealedPart[];
}

const SEAL_DIGEST_HEX_CHARS = 16;
const SEALED_PREFIX = "Sealed ";
const SEALED_LINE_PATTERN = new RegExp(
  `^${SEALED_PREFIX}(?<name>\\S+) · (?<entries>\\d{1,9}) entries · (?<digest>[0-9a-f]{${SEAL_DIGEST_HEX_CHARS}})$`,
  "u",
);
const KEPT_PREFIX = "> kept ";
const KEPT_PATTERN = new RegExp(`^${KEPT_PREFIX}(?<id>(?:WO|Q|DEC|DONE)-\\d+)$`, "u");
const PART_TITLE_PREFIX = "# Book — sealed M";
const CARRIAGE_RETURN = "\r";
const SAME_LINE = (line: number): number => line;

export function partName(milestone: number): string {
  return `book-M${milestone}.md`;
}

export function sealDigest(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex").slice(0, SEAL_DIGEST_HEX_CHARS);
}

function contentOf(line: string): string {
  return line.endsWith(CARRIAGE_RETURN) ? line.slice(0, -1) : line;
}

function sealedLine(part: SealedPart): string {
  return `${SEALED_PREFIX}${part.name} · ${part.entries} entries · ${part.digest}`;
}

function sealedPartOf(line: string, milestone: number, lineNumber: number): SealedPart {
  const name = partName(milestone);
  const listed = SEALED_LINE_PATTERN.exec(line)?.groups;
  if (listed === undefined || listed.name !== name) {
    const wanted = `${SEALED_PREFIX}${name} · {n} entries · {hex${SEAL_DIGEST_HEX_CHARS}}`;
    throw new SealBroken(`line ${lineNumber}: want '${wanted}'`);
  }
  return { name, entries: Number(listed.entries), digest: listed.digest ?? "" };
}

function linesBeforeEntries(live: string): string[] {
  if (live.startsWith(ENTRY_PREFIX)) return [];
  const end = live.indexOf(`\n${ENTRY_PREFIX}`);
  return bookLines(end === -1 ? live : live.slice(0, end));
}

function preambleOf(live: string): Preamble {
  const lines = linesBeforeEntries(live);
  const slugIndex = lines.findIndex((line) => BOOK_HEADER_PATTERN.test(contentOf(line)));
  const parts: SealedPart[] = [];
  for (const [index, text] of lines.entries()) {
    const line = contentOf(text);
    if (!line.startsWith(SEALED_PREFIX)) continue;
    if (slugIndex === -1 || index !== slugIndex + 1 + parts.length) {
      throw new SealBroken(`line ${index + 1}: Sealed line is not directly under the Slug line`);
    }
    parts.push(sealedPartOf(line, parts.length + 1, index + 1));
  }
  return { lines, slugIndex, parts };
}

export function sealedParts(live: string): readonly SealedPart[] {
  return preambleOf(live).parts;
}

function idOfHeader(line: string): string | null {
  const header = HEADER_PATTERN.exec(line)?.groups;
  return header === undefined ? null : `${header.kind}-${Number(header.number)}`;
}

function blocksOf(lines: readonly Line[], withKept: boolean): Block[] {
  const blocks: Block[] = [];
  let open: { id: string | null; kept: string | null; lines: Line[] } | null = null;
  for (const line of lines) {
    const content = contentOf(line.text);
    const kept = withKept ? (KEPT_PATTERN.exec(content)?.groups?.id ?? null) : null;
    if (kept !== null || content.startsWith(ENTRY_PREFIX)) {
      open = { id: kept === null ? idOfHeader(content) : null, kept, lines: [] };
      blocks.push(open);
    }
    open?.lines.push(line);
  }
  return blocks;
}

function liveBlocks(live: string, preamble: Preamble): Block[] {
  const lines = bookLines(live).map((text, index) => ({ text, shown: index + 1 }));
  return blocksOf(lines.slice(preamble.lines.length), false);
}

function withKeptPulled(
  part: string,
  name: string,
  shown: number,
  later: readonly Block[],
): Block[] {
  const rest = [...later];
  const body = blocksOf(
    bookLines(part).map((text) => ({ text, shown })),
    true,
  ).map((block) => {
    if (block.kept === null) return block;
    const at = rest.findIndex(({ id }) => id === block.kept);
    const [pulled] = at === -1 ? [] : rest.splice(at, 1);
    if (pulled === undefined) {
      throw new SealBroken(`${block.kept} kept by ${name} is not in the book`);
    }
    return { ...pulled, lines: [...pulled.lines, ...block.lines.slice(1)] };
  });
  return [...body, ...rest];
}

export function joinedBook(live: string, parts: readonly string[]): JoinedBook {
  const preamble = preambleOf(live);
  if (parts.length !== preamble.parts.length) {
    throw new RangeError(`${parts.length} sealed texts for ${preamble.parts.length} Sealed lines`);
  }
  if (parts.length === 0) return { text: live, shownLine: SAME_LINE };
  const firstSealed = preamble.slugIndex + 1;
  let blocks = liveBlocks(live, preamble);
  for (const [index, listed] of [...preamble.parts.entries()].reverse()) {
    blocks = withKeptPulled(parts[index] ?? "", listed.name, firstSealed + index + 1, blocks);
  }
  const head = preamble.lines
    .map((text, index) => ({ text, shown: index + 1 }))
    .filter((_, index) => index < firstSealed || index >= firstSealed + parts.length);
  const lines = [...head, ...blocks.flatMap((block) => block.lines)];
  const sealedLines = lines.length - bookLines(live).length;
  return {
    text: lines.map((line) => line.text).join("\n"),
    shownLine: (line) => lines[line - 1]?.shown ?? line - sealedLines,
  };
}

export function joined(live: string, parts: readonly string[]): string {
  return joinedBook(live, parts).text;
}

export function sealDue(entries: readonly Entry[], sealedCount: number): number | null {
  const milestone = sealedCount + 1;
  return stageOf(entries).milestone > milestone ? milestone : null;
}

function keptIds(logical: readonly Entry[]): ReadonlySet<string> {
  const resolved = resolvers(logical);
  const open = [
    ...openEntries(logical, "WO", resolved),
    ...openEntries(logical, "Q", resolved),
  ].map((entry) => entry.id);
  const queue = queueDecision(logical);
  return new Set(queue === null ? open : [...open, queue.id]);
}

export function sealSplit(
  live: string,
  logical: readonly Entry[],
  milestone: number,
): { readonly part: string; readonly live: string } {
  const preamble = preambleOf(live);
  const firstLater = stagesOf(logical).findIndex((stage) => stage.milestone > milestone);
  if (preamble.slugIndex === -1 || firstLater === -1 || milestone !== preamble.parts.length + 1) {
    throw new RangeError(`milestone ${milestone} cannot be sealed in this book`);
  }
  const ended = new Set(logical.slice(0, firstLater).map((entry) => entry.id));
  const kept = keptIds(logical);
  const blocks = liveBlocks(live, preamble);
  const candidates = blocks.filter((block) => block.id !== null && ended.has(block.id));
  const sealed = new Set(candidates.filter((block) => !kept.has(block.id ?? "")));
  const stay = blocks.filter((block) => !sealed.has(block));
  const body = candidates.flatMap((block) =>
    sealed.has(block) ? block.lines.map((line) => line.text) : [`${KEPT_PREFIX}${block.id}`],
  );
  const part = [`${PART_TITLE_PREFIX}${milestone}`, "", ...body].join("\n");
  const slugLine = preamble.lines[preamble.slugIndex] ?? "";
  const lineEnd = slugLine.endsWith(CARRIAGE_RETURN) ? CARRIAGE_RETURN : "";
  const listed = { name: partName(milestone), entries: sealed.size, digest: sealDigest(part) };
  const firstNewLine = preamble.slugIndex + 1 + preamble.parts.length;
  const lines = [
    ...preamble.lines.slice(0, firstNewLine),
    `${sealedLine(listed)}${lineEnd}`,
    ...preamble.lines.slice(firstNewLine),
    ...stay.flatMap((block) => block.lines.map((line) => line.text)),
  ];
  return { part, live: lines.join("\n") };
}
