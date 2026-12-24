import { DOCUMENT_SUFFIX, type Entry, ID_PATTERN, isRetroOrder, readTargets } from "./book_core.ts";

interface NumberedLine {
  readonly number: number;
  readonly text: string;
}

interface CandidateBlock {
  readonly heading: NumberedLine;
  readonly fields: readonly NumberedLine[];
}

interface Sections {
  readonly stray: readonly NumberedLine[];
  readonly blocks: readonly CandidateBlock[];
}

export const RETRO_DIR_NAME = "retro";

const CANDIDATE_CAP = 20;
const FIELD_KEYS = ["Evidence", "Observed", "Expected", "Fix"] as const;
const HEADING_PATTERN = /^## Candidate (?<number>[1-9]\d*): \S.*$/su;
const FIELD_PATTERN = new RegExp(`^- (?<key>${FIELD_KEYS.join("|")}): (?<value>\\S.*)$`, "su");
const FIX_VALUE_PATTERN = /\S → \S/u;
const NO_CANDIDATES_PATTERN = /^No candidates: \S.*$/su;
const ID_SEPARATORS = /[^A-Za-z0-9-]+/u;
const LINE_FEED = "\n";

const REFUSED_CONTENT: readonly (readonly [what: string, pattern: RegExp])[] = [
  ["e-mail address", /(?<=[A-Za-z0-9._%+-])@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/u],
  ["private key header", /-----BEGIN[ A-Z0-9]*-----/u],
  ["control character", /\p{Cc}/u],
  [
    "access token",
    new RegExp(
      `(?<![A-Za-z0-9])(?:${[
        "sk-[A-Za-z0-9_-]{20,}",
        "gh[pousr]_[A-Za-z0-9]{36}",
        "github_pat_[A-Za-z0-9_]{20,}",
        "glpat-[A-Za-z0-9_-]{20,}",
        "xox[abprs]-[A-Za-z0-9-]{10,}",
        "AKIA[0-9A-Z]{16}",
      ].join("|")})`,
      "u",
    ),
  ],
];

const NOTHING_RECORDED = "no candidate and no 'No candidates: {reason}' line";
const NOT_A_CANDIDATE_LINE = "not a candidate line";
const OVER_CAP = `over ${CANDIDATE_CAP} candidates`;
const WRONG_FIELDS = `candidate wants ${FIELD_KEYS.join(", ")} once each, in that order`;
const WRONG_FIX = "want '- Fix: {file} → {change}'";
const NO_EVIDENCE_ID = "Evidence names no book id";
const UNKNOWN_EVIDENCE_ID = "Evidence names an id the book does not hold";

export function retroFileName(acceptingId: string): string {
  return `${acceptingId}${DOCUMENT_SUFFIX}`;
}

export function retroOrderOf(entries: readonly Entry[], acceptingId: string): Entry | null {
  const isOwn = (entry: Entry): boolean =>
    isRetroOrder(entry) && readTargets(entry)[0] === acceptingId;
  return entries.find(isOwn) ?? null;
}

export function retroProblems(text: string, knownIds: ReadonlySet<string>): readonly string[] {
  const lines = numberedLines(text);
  return [...refusedContentProblems(lines), ...formatProblems(lines, knownIds)];
}

export function candidateCount(text: string): number {
  return sectionsOf(writtenLines(numberedLines(text))).blocks.length;
}

function numberedLines(text: string): readonly NumberedLine[] {
  return text.split(LINE_FEED).map((line, index) => ({ number: index + 1, text: line }));
}

function writtenLines(lines: readonly NumberedLine[]): readonly NumberedLine[] {
  return lines.filter((line) => line.text.trim() !== "");
}

function problem(line: NumberedLine, what: string): string {
  return `line ${line.number}: ${what}`;
}

function refusedContentProblems(lines: readonly NumberedLine[]): readonly string[] {
  return lines.flatMap((line) =>
    REFUSED_CONTENT.filter(([, pattern]) => pattern.test(line.text)).map(([what]) =>
      problem(line, `${what} refused`),
    ),
  );
}

function formatProblems(
  lines: readonly NumberedLine[],
  knownIds: ReadonlySet<string>,
): readonly string[] {
  const written = writtenLines(lines);
  const [only, ...others] = written;
  if (only === undefined) return [`line 1: ${NOTHING_RECORDED}`];
  if (others.length === 0 && NO_CANDIDATES_PATTERN.test(only.text)) return [];
  const { stray, blocks } = sectionsOf(written);
  return [
    ...stray.map((line) => problem(line, NOT_A_CANDIDATE_LINE)),
    ...blocks.flatMap((block, index) => blockProblems(block, index, knownIds)),
  ];
}

function sectionsOf(written: readonly NumberedLine[]): Sections {
  const stray: NumberedLine[] = [];
  const blocks: { heading: NumberedLine; fields: NumberedLine[] }[] = [];
  for (const line of written) {
    const open = blocks.at(-1);
    if (HEADING_PATTERN.test(line.text)) blocks.push({ heading: line, fields: [] });
    else if (open !== undefined && FIELD_PATTERN.test(line.text)) open.fields.push(line);
    else stray.push(line);
  }
  return { stray, blocks };
}

function blockProblems(
  { heading, fields }: CandidateBlock,
  index: number,
  knownIds: ReadonlySet<string>,
): readonly string[] {
  if (index >= CANDIDATE_CAP) return index === CANDIDATE_CAP ? [problem(heading, OVER_CAP)] : [];
  const expectedNumber = index + 1;
  const numbered = HEADING_PATTERN.exec(heading.text)?.groups?.number === String(expectedNumber);
  const keys = fields.map((field) => FIELD_PATTERN.exec(field.text)?.groups?.key);
  const ordered =
    keys.length === FIELD_KEYS.length && FIELD_KEYS.every((key, at) => keys[at] === key);
  return [
    ...(numbered ? [] : [problem(heading, `want candidate ${expectedNumber}`)]),
    ...(ordered ? [] : [problem(heading, WRONG_FIELDS)]),
    ...fields.flatMap((field) => fieldProblems(field, knownIds)),
  ];
}

function fieldProblems(field: NumberedLine, knownIds: ReadonlySet<string>): readonly string[] {
  const { key, value = "" } = FIELD_PATTERN.exec(field.text)?.groups ?? {};
  if (key === "Fix") return FIX_VALUE_PATTERN.test(value) ? [] : [problem(field, WRONG_FIX)];
  if (key !== "Evidence") return [];
  const ids = value.split(ID_SEPARATORS).filter((token) => ID_PATTERN.test(token));
  if (ids.length === 0) return [problem(field, NO_EVIDENCE_ID)];
  return ids.every((id) => knownIds.has(id)) ? [] : [problem(field, UNKNOWN_EVIDENCE_ID)];
}
