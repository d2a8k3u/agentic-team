import { createHash } from "node:crypto";
import { codePointLength } from "./text.ts";

export const HANDOFFS_NAME = "handoffs.md";
export const EXIT_OK = 0;
export const EXIT_INVALID_BOOK = 1;
export const EXIT_USAGE = 2;
export const DISPATCHER = "dispatcher";
export const USER = "user";
export const IDLE = "idle";
export const VALID = "ok";
export const KINDS = ["WO", "Q", "DEC", "DONE"] as const;
export type Kind = (typeof KINDS)[number];
export const ADDRESSED_KINDS: ReadonlySet<string> = new Set<Kind>(["WO", "Q"]);
export const BODY_LINE_CAPS: Readonly<Record<Kind, number>> = { WO: 6, Q: 4, DEC: 4, DONE: 5 };
export const EFFORTS: readonly string[] = ["low", "medium", "high", "xhigh", "max"];
export const LINE_CHAR_CAP = 200;
export const FLOW_RULES_SINCE = "2026-11-19 00:00";
export const HANDOFF_RULES_SINCE = "2026-12-07 00:00";
export const GIT_MANAGER = "git-manager";
export const FLOW = "flow";
export const CTO = "cto";
const ARCHITECT = "architect";
const PLANNER = "planner";
const PRODUCT_ANALYST = "product-analyst";
export const QA_VERIFIER = "qa-verifier";
export const COMPLIANCE_AUDITOR = "compliance-auditor";
export const RETRO_ROLE = "retro";
export const WORKTREE_OPENERS: ReadonlySet<string> = new Set([GIT_MANAGER, FLOW]);
export const UNANNOUNCED_AUTHORS: ReadonlySet<string> = new Set([DISPATCHER, FLOW]);
export const RESERVED_AUTHOR_PROBLEM = `author ${FLOW} is reserved for the script`;
export const STEERING_TITLE = "Steering";
export const RETRO_TITLE = "Retro";
export const RETRO_MISSING = "retro missing";
export const OUTCOMES: ReadonlySet<string> = new Set([
  "start",
  "done",
  "pass",
  "fail",
  "fail-again",
  "gap",
  "clean",
  "landed",
  "waiting",
  "conflict",
  "error",
  "question",
  "answered",
  "escalated",
  "approve",
  "amend",
  "doc-defect",
  "idle",
  "steered",
]);
export const GATE_VIA = "gate";
export const EMPTY_CELL = "—";
export const VIAS: ReadonlySet<string> = new Set(["WO", "Q", GATE_VIA, EMPTY_CELL]);
export const NO_HANDOFF = "none";
export const RESUME = "resume";
export const UNADDRESSED_TARGETS: ReadonlySet<string> = new Set([NO_HANDOFF, RESUME, FLOW]);
export const ANY_ROLE = "*";
export const HANDOFF_HEADER = "| from | outcome | condition | via | flow → | standalone → |";
export const HANDOFF_SEPARATOR = /^\|(?:-+\|)+$/u;
export const HANDOFF_CELLS = 6;
export const TABLE_EDGE = "|";
export const CELL_ALTERNATIVE_SEPARATOR = " / ";
export const PACKETS_DIR_NAME = "packets";
export const PACKET_OWNER_PATTERN = /^(?:- )?Owner: (\S+)/u;
export const PACKET_BARS_PATTERN = /^(?:- )?Bars: (.+)$/su;
export const NO_BARS = "none";
export const SECTION_PREFIX = "## ";
export const SUMMARY_HEADING = "## Summary";
export const DOCUMENT_SUFFIX = ".md";
export const BRIEF_NAME = "brief.md";
export const READ_SEPARATOR = /[;,]/u;
export const ID_PATTERN = /^(?:WO|Q|DEC|DONE)-\d+$/u;
export const BOOK_HEADER_PATTERN =
  /^Slug (?<slug>[\w.-]+) · Branch (?<branch>\S+)(?: · Worktrees (?<worktrees>\S+))? · (?<perRepo>Base per repo · )?/u;
export const BOOK_HEADER_SHAPE = "'Slug {slug} · Branch {branch} · …'";
export const AGENT_DOCS = ".agent-docs";
export const DEFAULT_WORKTREES = `${AGENT_DOCS}/worktrees`;
export const PROJECT_PATTERN =
  /· Project (?<path>\S+) · branch (?<branch>\S+)(?: · repo (?<repo>\S+))?/u;
const TASK_BRANCH_PATTERN = /^flow\/(?:[\w.-]+-)?(?<workOrder>WO-\d+)$/u;
const INTEGRATE_PATTERN = /^integrate (?<branch>flow\/\S+)(?:\s|$)/u;
const UNKNOWN_SLUG = "{slug}";
export const COMMITTING_ROLES: ReadonlySet<string> = new Set([
  "engineer",
  "tech-writer",
  "qa-verifier",
]);
export const REQUIRED_FIELDS: Readonly<Record<Kind, readonly string[]>> = {
  WO: ["Read", "Do", "Done when"],
  Q: ["Blocks", "Ask", "Options", "Recommend"],
  DEC: ["Decision", "Why", "By", "Answers"],
  DONE: ["Closes", "Result", "Evidence", "Next"],
};
export const OPTIONAL_FIELDS: Readonly<Record<Kind, readonly string[]>> = {
  WO: ["Model", "Effort", "After"],
  Q: [],
  DEC: [],
  DONE: ["Out of scope"],
};
export const NO_REFERENCE = "none";
export const REFERENCE_FIELDS: ReadonlyMap<string, ReadonlySet<Kind>> = new Map([
  [slotOf("WO", "After"), new Set<Kind>(["WO"])],
  [slotOf("Q", "Blocks"), new Set<Kind>(["WO"])],
  [slotOf("DEC", "Answers"), new Set<Kind>(["Q", "WO"])],
  [slotOf("DONE", "Closes"), new Set<Kind>(["WO"])],
  [slotOf("DONE", "Next"), new Set<Kind>(["WO"])],
]);
export const NONE_ALLOWED: ReadonlySet<string> = new Set([
  slotOf("WO", "After"),
  slotOf("DEC", "Answers"),
  slotOf("DONE", "Next"),
]);
export const RESOLVING_FIELDS: ReadonlySet<string> = new Set([
  slotOf("DONE", "Closes"),
  slotOf("DEC", "Answers"),
]);
export const ENTRY_PREFIX = "## ";
export const HEADER_PATTERN =
  /^## (?<kind>WO|Q|DEC|DONE)-(?<number>\d+) · (?<time>\d{4}-\d{2}-\d{2} \d{2}:\d{2}) · (?<author>[a-z-]+)(?: → (?<assignee>[a-z-]+))? · (?<title>\S.*)$/su;
export const DRAFT_HEADER_SHAPE = "'## WO-a · {author}[ → {assignee}] · {title}'";
export const DRAFT_HEADER_PATTERN =
  /^## (?<label>(?<kind>WO|Q|DEC|DONE)-[a-z]) · (?<rest>[a-z-]+(?: → [a-z-]+)? · \S.*)$/su;
export const DRAFT_LABEL_PATTERN = /\b(?:WO|Q|DEC|DONE)-[a-z]\b/u;
export const FIELD_PATTERN = /^- (?<key>[A-Z][a-z]*(?: [a-z]+)*): (?<value>\S.*)$/su;
export const ROLE_HEADING_PATTERN = /^## ([a-z-]+)$/u;
const PROBLEM_LINE_PATTERN = /^line (\d+):/u;
export const MARK_DIGEST_HEX_CHARS = 16;
export const MARK_ENTRY_COUNT_MAX_DIGITS = 9;
export const MARK_PATTERN = new RegExp(
  `^(?<entries>\\d{1,${MARK_ENTRY_COUNT_MAX_DIGITS}}):(?<digest>[0-9a-f]{${MARK_DIGEST_HEX_CHARS}})$`,
  "u",
);
export const LAND_MODES = ["ff", "picked", "already", "nothing"] as const;
export type LandMode = (typeof LAND_MODES)[number];
export const TEST_RESULTS = ["green", "red", "none"] as const;
export type TestResult = (typeof TEST_RESULTS)[number];
export const NOTHING_LANDED = "nothing";
export const NO_TASKS = "none";
export const LANDED_LIST_SEPARATOR = ",";
export const LANDED_SHAPE =
  `'landed WO-k · {sha[,sha]|${NOTHING_LANDED}} ({${LAND_MODES.join("|")}})` +
  ` · tasks {n[,m]|${NO_TASKS}} · tests {${TEST_RESULTS.join("|")}}'`;
export const LANDED_PATTERN = new RegExp(
  "^landed (?<workOrder>WO-\\d+)" +
    ` · (?<shas>${NOTHING_LANDED}|[0-9a-f]{7,40}(?:,[0-9a-f]{7,40})*)` +
    ` \\((?<mode>${LAND_MODES.join("|")})\\)` +
    ` · tasks (?<tasks>${NO_TASKS}|\\d+(?:,\\d+)*)` +
    ` · tests (?<tests>${TEST_RESULTS.join("|")})$`,
  "u",
);
export const QUEUE_APPLIED_PATTERN =
  /^queue [1-9]\d*-(?<last>[1-9]\d*) · steer \d+ · (?<state>running|paused)$/u;
const WITHDRAWAL_PATTERN = /^withdrawn · steering (?<steering>WO-\d+)$/u;
export const LANDED_WHY_PATTERN = /^(?<done>DONE-\d+) closes (?<workOrder>WO-\d+)(?: · .*)?$/su;
export const VERDICTS = ["PASS", "FAIL"] as const;
export type Verdict = (typeof VERDICTS)[number];
export const VERDICT_ROLES: ReadonlySet<string> = new Set([
  "qa-verifier",
  "code-reviewer",
  "security-reviewer",
  "performance-reviewer",
]);
export const VERDICT_SHAPE = "'Task n PASS|FAIL[, Task m PASS|FAIL][ · …]'";
const TASK_VERDICT = `Task \\d+ (?:${VERDICTS.join("|")})`;
export const VERDICTS_PATTERN = new RegExp(
  `^(?<verdicts>${TASK_VERDICT}(?:, ${TASK_VERDICT})*)(?: · .*)?$`,
  "su",
);
export const TASK_VERDICT_PATTERN = new RegExp(`Task (\\d+) (${VERDICTS.join("|")})`, "gu");
export const PACKET_TARGET_PATTERN = new RegExp(
  `^${PACKETS_DIR_NAME}/task-(?<task>\\d+)\\.md$`,
  "u",
);
export const DESIGN_REVIEW_SHAPE = "'TD PASS|FAIL · facts {n}, wrong {m}[ · …]'";
const DESIGN_REVIEW_PATTERN = new RegExp(
  `^TD (?<verdict>${VERDICTS.join("|")}) · facts (?<facts>\\d+), wrong (?<wrong>\\d+)(?: · .*)?$`,
  "su",
);
const DESIGN_REVIEW_ROLES: ReadonlySet<string> = new Set([
  "designer",
  "code-reviewer",
  "security-reviewer",
  "performance-reviewer",
]);
const DESIGN_TARGET_PATTERN = /^technical-design(?:-M\d+)?\.md$/u;
const PLAN_TARGET_PATTERN = /^plan.*\.md$/u;
const AUDIT_TARGET_PATTERN = /^compliance-audit(?:-M\d+)?\.md$/u;
const NO_GAPS = "none";
const GAP_ID = "G[1-9]\\d*";
const GAP_IDS = `${NO_GAPS}|${GAP_ID}(?:${LANDED_LIST_SEPARATOR}${GAP_ID})*`;
export const AUDIT_SHAPE = "'critical {G1,G2|none} · moderate {G3|none} · minor {n}[ · …]'";
const AUDIT_PATTERN = new RegExp(
  `^critical (?<critical>${GAP_IDS}) · moderate (?<moderate>${GAP_IDS})` +
    " · minor (?<minor>\\d+)(?: · .*)?$",
  "su",
);
export const GAP_VERDICT_SHAPE = "'Gap Gn PASS|FAIL[, Gap Gm PASS|FAIL][ · …]'";
const GAP_VERDICT = `Gap ${GAP_ID} (?:${VERDICTS.join("|")})`;
const GAP_VERDICTS_PATTERN = new RegExp(
  `^(?<verdicts>${GAP_VERDICT}(?:, ${GAP_VERDICT})*)(?: · .*)?$`,
  "su",
);
const GAP_VERDICT_PATTERN = new RegExp(`Gap (${GAP_ID}) (${VERDICTS.join("|")})`, "gu");
const NEXT_DESIGN_OWNERS: ReadonlySet<string> = new Set([PRODUCT_ANALYST, ARCHITECT]);
const DESIGN_REWRITERS: ReadonlySet<string> = new Set([
  DISPATCHER,
  CTO,
  PRODUCT_ANALYST,
  "designer",
  "researcher",
  "research-synthesizer",
]);
export const RUN_STOP_NAME = "run-stop";
export const BAD_RUN_STOP = "bad run-stop token";
export const RUN_STOP_NOT_KEPT = "run-stop not kept";
export const RENAMED_ROLES: Readonly<Record<string, string>> = {
  analyst: "researcher",
  "qa-reviewer": "qa-verifier",
  "security-engineer": "security-reviewer",
  "backend-engineer": "engineer",
  "frontend-engineer": "engineer",
  devops: "engineer",
  "ai-engineer": "engineer",
  "ml-engineer": "engineer",
  implementer: "engineer",
  "database-specialist": "code-reviewer",
  "design-reviewer": "code-reviewer",
};

const CURRENT_ROLES: ReadonlyMap<string, string> = new Map(Object.entries(RENAMED_ROLES));

export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export interface Handoff {
  readonly line: number;
  readonly sources: readonly string[];
  readonly outcome: string;
  readonly condition: string;
  readonly via: string;
  readonly targets: readonly string[];
  readonly standalone: string;
}

export interface Matrix {
  readonly edges: ReadonlySet<string>;
  readonly noneRoles: ReadonlySet<string>;
  readonly gateOpeners: ReadonlySet<string>;
  readonly flowRouted: ReadonlySet<string>;
}

export interface BookHeader {
  readonly slug: string;
  readonly branch: string;
  readonly worktrees: string;
  readonly perRepo: boolean;
}

export interface Field {
  readonly line: number;
  readonly key: string;
  readonly value: string;
}

export interface Entry {
  readonly kind: Kind;
  readonly number: number;
  readonly line: number;
  readonly time: string;
  readonly author: string;
  readonly assignee: string | null;
  readonly title: string;
  readonly fields: readonly Field[];
  readonly bodyLines: number;
  readonly id: string;
}

export interface DesignReview {
  readonly verdict: Verdict;
  readonly facts: number;
  readonly wrong: number;
}

export interface AuditGaps {
  readonly critical: readonly string[];
  readonly moderate: readonly string[];
  readonly minor: number;
}

export interface NamedProject {
  readonly path: string;
  readonly repo: string | null;
  readonly branch: string;
}

export interface LandedRecord {
  readonly workOrder: string;
  readonly shas: readonly string[];
  readonly mode: LandMode;
  readonly tasks: readonly number[];
  readonly tests: TestResult;
}

export interface Mark {
  readonly entries: number;
  readonly digest: string;
  readonly token: string;
}

export interface Rules {
  readonly roles: ReadonlySet<string>;
  readonly matrix: Matrix;
}

type NumberedLine = readonly [number, string];

interface HeaderParts {
  readonly kind: Kind;
  readonly number: number;
  readonly time: string;
  readonly author: string;
  readonly assignee: string | null;
  readonly title: string;
}

interface Block {
  readonly headerLine: number;
  readonly headerText: string;
  readonly header: HeaderParts;
  readonly body: readonly NumberedLine[];
}

function slotOf(kind: Kind, key: string): string {
  return `${kind}:${key}`;
}

function compositeKey(...parts: readonly string[]): string {
  return JSON.stringify(parts);
}

export function edgeKey(source: string, via: string, target: string): string {
  return compositeKey(source, via, target);
}

function isKind(value: string): value is Kind {
  return (KINDS as readonly string[]).includes(value);
}

function group(match: RegExpExecArray, name: string): string {
  const value = match.groups?.[name];
  if (value === undefined) throw new RangeError(`pattern group ${name} did not match`);
  return value;
}

function optionalGroup(match: RegExpExecArray, name: string): string | null {
  return match.groups?.[name] ?? null;
}

function sortedNames(names: Iterable<string>): string[] {
  return [...names].sort();
}

function union(names: ReadonlySet<string>, ...extra: readonly string[]): ReadonlySet<string> {
  return new Set([...names, ...extra]);
}

export function bookLines(text: string): string[] {
  return text.split("\n");
}

export function contentLines(text: string): string[] {
  return bookLines(text).map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

function numberedLines(text: string): NumberedLine[] {
  return contentLines(text).map((line, index) => [index + 1, line]);
}

function tableLines(text: string): readonly NumberedLine[] {
  const lines = numberedLines(text);
  const header = lines.findIndex(([, line]) => line.trim() === HANDOFF_HEADER);
  if (header === -1) return [];
  const table: NumberedLine[] = [];
  for (const [number, line] of lines.slice(header + 1)) {
    if (!line.startsWith(TABLE_EDGE)) break;
    if (!HANDOFF_SEPARATOR.test(line.trim())) table.push([number, line]);
  }
  return table;
}

function alternatives(cell: string): readonly string[] {
  return cell.split(CELL_ALTERNATIVE_SEPARATOR);
}

export function parseHandoffs(text: string): { rows: readonly Handoff[]; problems: string[] } {
  const rows: Handoff[] = [];
  const problems: string[] = [];
  for (const [number, line] of tableLines(text)) {
    const cells = line
      .trim()
      .slice(1, -1)
      .split(TABLE_EDGE)
      .map((cell) => cell.trim());
    if (cells.length !== HANDOFF_CELLS) {
      problems.push(`line ${number}: wrong cell count ${cells.length}`);
      continue;
    }
    const [source = "", outcome = "", condition = "", via = "", target = "", standalone = ""] =
      cells;
    rows.push({
      line: number,
      sources: alternatives(source),
      outcome,
      condition,
      via,
      targets: alternatives(target),
      standalone,
    });
  }
  return { rows, problems };
}

function expandedSources(row: Handoff, roles: ReadonlySet<string>): ReadonlySet<string> {
  return row.sources.includes(ANY_ROLE) ? roles : new Set(row.sources);
}

function rowValueProblems(row: Handoff, roles: ReadonlySet<string>): string[] {
  const allowed: readonly (readonly [string, readonly string[], ReadonlySet<string>])[] = [
    ["source", row.sources, union(roles, DISPATCHER, USER, ANY_ROLE, FLOW)],
    ["outcome", [row.outcome], OUTCOMES],
    ["via", [row.via], VIAS],
    ["target", row.targets, union(roles, USER, ...UNADDRESSED_TARGETS)],
    ["standalone", [row.standalone], union(roles, USER, EMPTY_CELL)],
  ];
  return allowed.flatMap(([field, values, accepted]) =>
    values
      .filter((value) => !accepted.has(value))
      .map((value) => `line ${row.line}: unknown ${field} ${value}`),
  );
}

function rowShapeProblems(row: Handoff): string[] {
  const problems: string[] = [];
  if (row.via === GATE_VIA && !(row.targets.length === 1 && row.targets[0] === USER)) {
    problems.push(`line ${row.line}: via gate needs target user`);
  }
  for (const target of row.targets) {
    if (UNADDRESSED_TARGETS.has(target) && row.via !== EMPTY_CELL) {
      problems.push(`line ${row.line}: ${target} needs via ${EMPTY_CELL}`);
    }
  }
  return problems;
}

function duplicateProblems(rows: readonly Handoff[], roles: ReadonlySet<string>): string[] {
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const row of rows) {
    const keys = [...expandedSources(row, roles)].map((source) =>
      compositeKey(source, row.outcome, row.condition, row.via),
    );
    if (keys.some((key) => seen.has(key))) problems.push(`line ${row.line}: duplicate row`);
    for (const key of keys) seen.add(key);
  }
  return problems;
}

function coverageProblems(rows: readonly Handoff[], roles: ReadonlySet<string>): string[] {
  const sources = new Set(rows.flatMap((row) => row.sources));
  const targets = new Set(rows.flatMap((row) => row.targets));
  return sortedNames(roles).flatMap((role) => [
    ...(sources.has(role) ? [] : [`role ${role} is never a source`]),
    ...(targets.has(role) ? [] : [`role ${role} is never a flow target`]),
  ]);
}

export function handoffProblems(rows: readonly Handoff[], roles: ReadonlySet<string>): string[] {
  const perRow = rows.flatMap((row) => [...rowValueProblems(row, roles), ...rowShapeProblems(row)]);
  return [...perRow, ...duplicateProblems(rows, roles), ...coverageProblems(rows, roles)];
}

export function buildMatrix(rows: readonly Handoff[], roles: ReadonlySet<string>): Matrix {
  const addressable = union(roles, USER);
  const edges = new Set<string>();
  const noneRoles = new Set<string>();
  const gateOpeners = new Set<string>();
  const flowRouted = new Set<string>();
  for (const row of rows) {
    const sources = expandedSources(row, roles);
    for (const source of sources) {
      if (ADDRESSED_KINDS.has(row.via)) {
        for (const target of row.targets) {
          if (addressable.has(target)) edges.add(edgeKey(source, row.via, target));
        }
      }
      if (row.targets.includes(NO_HANDOFF)) noneRoles.add(source);
      if (row.targets.includes(FLOW)) flowRouted.add(source);
      if (row.via === GATE_VIA) gateOpeners.add(source);
    }
  }
  return { edges, noneRoles, gateOpeners, flowRouted };
}

function findHeader(text: string): BookHeader | null {
  for (const line of contentLines(text)) {
    const match = BOOK_HEADER_PATTERN.exec(line);
    if (match === null) continue;
    return {
      slug: group(match, "slug"),
      branch: group(match, "branch"),
      worktrees: optionalGroup(match, "worktrees") ?? DEFAULT_WORKTREES,
      perRepo: optionalGroup(match, "perRepo") !== null,
    };
  }
  return null;
}

export function parseHeader(text: string): BookHeader {
  const header = findHeader(text);
  if (header === null) throw new UsageError(`book has no ${BOOK_HEADER_SHAPE} line`);
  return header;
}

export function worktreeName(slug: string, workOrder: string): string {
  return `cm-flow-${slug}-${workOrder}-wt`;
}

export function taskBranch(slug: string, workOrder: string): string {
  return `flow/${slug}-${workOrder}`;
}

function earlierTaskBranch(workOrder: string): string {
  return `flow/${workOrder}`;
}

export function scratchName(slug: string): string {
  return `cm-flow-${slug}-scratch`;
}

export function fieldValue(entry: Entry, key: string): string {
  const field = entry.fields.find((candidate) => candidate.key === key);
  if (field === undefined) throw new RangeError(`${entry.id} has no field '${key}'`);
  return field.value;
}

export function fieldTextOf(entry: Entry, key: string): string {
  return entry.fields.find((field) => field.key === key)?.value ?? "";
}

function problem(line: number, message: string, entry: Entry | null = null): string {
  const subject = entry === null ? "" : ` ${entry.id} (${entry.author})`;
  return `line ${line}:${subject} ${message}`;
}

export function problemsAt(
  problems: readonly string[],
  shownLine: (line: number) => number,
): string[] {
  return problems.map((line) =>
    line.replace(PROBLEM_LINE_PATTERN, (_, number) => `line ${shownLine(Number(number))}:`),
  );
}

function parseHeaderLine(line: string): HeaderParts | null {
  const match = HEADER_PATTERN.exec(line);
  if (match === null) return null;
  const kind = group(match, "kind");
  if (!isKind(kind)) throw new RangeError(`header kind ${kind} outside ${KINDS.join(", ")}`);
  return {
    kind,
    number: Number(group(match, "number")),
    time: group(match, "time"),
    author: group(match, "author"),
    assignee: optionalGroup(match, "assignee"),
    title: group(match, "title"),
  };
}

function splitBlocks(text: string): { blocks: readonly Block[]; problems: readonly string[] } {
  const blocks: Block[] = [];
  const problems: string[] = [];
  let open: Omit<Block, "body"> | null = null;
  let body: NumberedLine[] = [];
  for (const [number, line] of numberedLines(text)) {
    if (!line.startsWith(ENTRY_PREFIX)) {
      if (open !== null && line.trim() !== "") body.push([number, line]);
      continue;
    }
    if (open !== null) blocks.push({ ...open, body });
    body = [];
    const header = parseHeaderLine(line);
    open = header === null ? null : { headerLine: number, headerText: line, header };
    if (header === null) problems.push(problem(number, "malformed header"));
  }
  if (open !== null) blocks.push({ ...open, body });
  return { blocks, problems };
}

function cappedLength(line: string): number {
  const projectNames = allMatches(PROJECT_PATTERN, line).flatMap((project) => [
    group(project, "path"),
    group(project, "branch"),
  ]);
  const uncapped = projectNames.reduce((total, name) => total + codePointLength(name), 0);
  return codePointLength(line) - uncapped;
}

function parseBlock(block: Block): { entry: Entry; problems: readonly string[] } {
  const fields: Field[] = [];
  const unparsed: number[] = [];
  for (const [number, line] of block.body) {
    const match = FIELD_PATTERN.exec(line);
    if (match === null) unparsed.push(number);
    else fields.push({ line: number, key: group(match, "key"), value: group(match, "value") });
  }
  const { header } = block;
  const entry: Entry = {
    ...header,
    line: block.headerLine,
    fields,
    bodyLines: block.body.length,
    id: `${header.kind}-${header.number}`,
  };
  const lines: readonly NumberedLine[] = [[block.headerLine, block.headerText], ...block.body];
  const longLines = lines
    .map(([number, line]) => [number, cappedLength(line)] as const)
    .filter(([, length]) => length > LINE_CHAR_CAP)
    .map(([number, length]) =>
      problem(number, `line has ${length} chars, cap ${LINE_CHAR_CAP}`, entry),
    );
  const unparsedLines = unparsed.map((number) =>
    problem(number, "body line is not '- Key: value'", entry),
  );
  return { entry, problems: [...longLines, ...unparsedLines] };
}

export function parseBook(text: string): {
  entries: readonly Entry[];
  problems: readonly string[];
} {
  const { blocks, problems } = splitBlocks(text);
  const entries: Entry[] = [];
  const allProblems = [...problems];
  for (const block of blocks) {
    const parsed = parseBlock(block);
    entries.push(parsed.entry);
    allProblems.push(...parsed.problems);
  }
  return { entries, problems: allProblems };
}

export function kindOf(entryId: string): string {
  const dash = entryId.lastIndexOf("-");
  return dash === -1 ? entryId : entryId.slice(0, dash);
}

export function referenceTokens(value: string): readonly string[] {
  return value.split(",").map((token) => token.trim());
}

function resolvedTargets(entry: Entry): readonly string[] {
  return entry.fields
    .filter((field) => RESOLVING_FIELDS.has(slotOf(entry.kind, field.key)))
    .flatMap((field) => referenceTokens(field.value))
    .filter((token) => token !== NO_REFERENCE);
}

function resolutions(entries: readonly Entry[]): readonly (readonly [string, Entry])[] {
  return entries.flatMap((entry) =>
    resolvedTargets(entry).map((target) => [target, entry] as const),
  );
}

export function resolvers(entries: readonly Entry[]): ReadonlyMap<string, string> {
  const resolved = new Map<string, string>();
  for (const [target, entry] of resolutions(entries)) {
    if (!resolved.has(target)) resolved.set(target, entry.id);
  }
  return resolved;
}

export function currentRole(name: string): string {
  return CURRENT_ROLES.get(name) ?? name;
}

function partyProblems(entry: Entry, roles: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  if (!union(roles, DISPATCHER, FLOW).has(currentRole(entry.author))) {
    problems.push(problem(entry.line, `unknown author '${entry.author}'`, entry));
  }
  if (entry.assignee !== null && !union(roles, USER).has(currentRole(entry.assignee))) {
    problems.push(problem(entry.line, `unknown assignee '${entry.assignee}'`, entry));
  }
  const addressed = ADDRESSED_KINDS.has(entry.kind);
  if (addressed && entry.assignee === null) {
    problems.push(problem(entry.line, `${entry.kind} needs an assignee`, entry));
  }
  if (!addressed && entry.assignee !== null) {
    problems.push(problem(entry.line, `${entry.kind} takes no assignee`, entry));
  }
  return problems;
}

function sizeProblems(entry: Entry): string[] {
  const cap = BODY_LINE_CAPS[entry.kind];
  if (entry.bodyLines <= cap) return [];
  return [problem(entry.line, `body has ${entry.bodyLines} lines, cap ${cap}`, entry)];
}

function fieldProblems(entry: Entry): string[] {
  const required = REQUIRED_FIELDS[entry.kind];
  const allowed = new Set([...required, ...OPTIONAL_FIELDS[entry.kind]]);
  const present = new Set(entry.fields.map((field) => field.key));
  const missing = required
    .filter((key) => !present.has(key))
    .map((key) => problem(entry.line, `missing field '${key}'`, entry));
  const unknown = entry.fields
    .filter((field) => !allowed.has(field.key))
    .map((field) => problem(field.line, `unknown field '${field.key}' for ${entry.kind}`, entry));
  const efforts = entry.fields
    .filter((field) => field.key === "Effort" && !EFFORTS.includes(field.value))
    .map((field) =>
      problem(field.line, `Effort: ${field.value} is not one of ${EFFORTS.join(", ")}`, entry),
    );
  return [...missing, ...unknown, ...efforts];
}

function tokenProblem(
  token: string,
  targetKinds: ReadonlySet<Kind>,
  noneAllowed: boolean,
  knownIds: ReadonlySet<string>,
): string | null {
  if (token === NO_REFERENCE) return noneAllowed ? null : "not allowed";
  if (!knownIds.has(token)) return "not found";
  if (!(targetKinds as ReadonlySet<string>).has(kindOf(token))) {
    return `is not ${sortedNames(targetKinds).join(" or ")}`;
  }
  return null;
}

function referenceProblems(entry: Entry, knownIds: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  for (const field of entry.fields) {
    const slot = slotOf(entry.kind, field.key);
    const targetKinds = REFERENCE_FIELDS.get(slot);
    if (targetKinds === undefined) continue;
    for (const token of referenceTokens(field.value)) {
      const issue = tokenProblem(token, targetKinds, NONE_ALLOWED.has(slot), knownIds);
      if (issue !== null)
        problems.push(problem(field.line, `${field.key}: ${token} ${issue}`, entry));
    }
  }
  return problems;
}

function fieldTokens(entry: Entry, key: string): readonly NumberedLine[] {
  return entry.fields
    .filter((field) => field.key === key)
    .flatMap((field) => referenceTokens(field.value).map((token) => [field.line, token] as const));
}

function waitingOrderProblems(entry: Entry, byId: ReadonlyMap<string, Entry>): string[] {
  if (entry.kind !== "WO") return [];
  return fieldTokens(entry, "After")
    .filter(([, token]) => {
      const waited = byId.get(token);
      return waited !== undefined && waited.kind === "WO" && waited.number >= entry.number;
    })
    .map(([line, token]) => problem(line, `After: ${token} is not an earlier WO`, entry));
}

function numberingProblems(entries: readonly Entry[]): string[] {
  const problems: string[] = [];
  const seen = new Map<Kind, number>();
  for (const entry of entries) {
    const expected = (seen.get(entry.kind) ?? 0) + 1;
    seen.set(entry.kind, expected);
    if (entry.number !== expected) {
      problems.push(problem(entry.line, `expected ${entry.kind}-${expected}`, entry));
    }
  }
  return problems;
}

function resolutionProblems(entries: readonly Entry[]): string[] {
  const firstResolver = resolvers(entries);
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const [target, entry] of resolutions(entries)) {
    if (seen.has(target)) {
      const message = `${target} already resolved by ${firstResolver.get(target)}`;
      problems.push(problem(entry.line, message, entry));
    }
    seen.add(target);
  }
  return problems;
}

export function isRetroOrder(entry: Entry): boolean {
  return (
    entry.kind === "WO" &&
    entry.author === FLOW &&
    entry.assignee === RETRO_ROLE &&
    entry.title === RETRO_TITLE
  );
}

function closesMissingRetro(entry: Entry, byId: ReadonlyMap<string, Entry>): boolean {
  if (entry.kind !== "DEC" || entry.author !== FLOW) return false;
  if (decisionText(entry) !== RETRO_MISSING) return false;
  const [answer, ...others] = fieldTokens(entry, "Answers");
  if (answer === undefined || others.length > 0) return false;
  const [, answeredId] = answer;
  const answered = byId.get(answeredId);
  return answered !== undefined && isRetroOrder(answered) && answered.line < entry.line;
}

function workOrderClosureProblems(
  entries: readonly Entry[],
  byId: ReadonlyMap<string, Entry>,
): string[] {
  return entries
    .filter(
      (entry) =>
        entry.kind === "DEC" &&
        entry.author !== DISPATCHER &&
        !isWithdrawal(entry) &&
        !closesMissingRetro(entry, byId),
    )
    .flatMap((entry) =>
      fieldTokens(entry, "Answers")
        .filter(([, token]) => token !== NO_REFERENCE && kindOf(token) === "WO")
        .map(([line, token]) =>
          problem(line, `Answers: ${token} — only dispatcher decisions close work orders`, entry),
        ),
    );
}

function isSteering(entry: Entry): boolean {
  return entry.kind === "WO" && entry.author === FLOW && entry.title === STEERING_TITLE;
}

export function openSteering(
  entries: readonly Entry[],
  resolved: ReadonlyMap<string, string>,
): Entry | null {
  return entries.find((entry) => isSteering(entry) && !resolved.has(entry.id)) ?? null;
}

function steeringOfWithdrawal(entry: Entry): string | null {
  if (entry.kind !== "DEC" || entry.author !== CTO) return null;
  if (entry.fields.find((field) => field.key === "By")?.value !== CTO) return null;
  return WITHDRAWAL_PATTERN.exec(decisionText(entry))?.groups?.steering ?? null;
}

export function isWithdrawal(entry: Entry): boolean {
  return steeringOfWithdrawal(entry) !== null;
}

function withdrawalProblems(entries: readonly Entry[], byId: ReadonlyMap<string, Entry>): string[] {
  const problems: string[] = [];
  const earlier = new Map<string, Entry>();
  const closed = new Set<string>();
  for (const entry of entries) {
    const steeringId = steeringOfWithdrawal(entry);
    if (steeringId !== null) {
      const steering = earlier.get(steeringId);
      if (steering === undefined || !isSteering(steering) || closed.has(steeringId)) {
        const message = `Decision: ${steeringId} is not an open Steering work order of the flow`;
        problems.push(problem(fieldLine(entry, "Decision"), message, entry));
      }
      problems.push(...withdrawnTargetProblems(entry, earlier, byId));
    }
    for (const target of resolvedTargets(entry)) closed.add(target);
    earlier.set(entry.id, entry);
  }
  return problems;
}

function withdrawnTargetProblems(
  entry: Entry,
  earlier: ReadonlyMap<string, Entry>,
  byId: ReadonlyMap<string, Entry>,
): string[] {
  const targets = fieldTokens(entry, "Answers").filter(([, token]) => token !== NO_REFERENCE);
  if (targets.length === 0) {
    const message = `Answers: ${NO_REFERENCE}; a withdrawal names the work it withdraws`;
    return [problem(fieldLine(entry, "Answers"), message, entry)];
  }
  const withdrawn = new Set(targets.map(([, token]) => token));
  return targets.flatMap(([line, token]) => {
    const target = earlier.get(token);
    if (target === undefined) {
      const writtenLater = `Answers: ${token} is not an earlier entry`;
      return byId.has(token) ? [problem(line, writtenLater, entry)] : [];
    }
    return withdrawnTargetMessages(target, withdrawn).map((message) =>
      problem(line, message, entry),
    );
  });
}

function withdrawnTargetMessages(target: Entry, withdrawn: ReadonlySet<string>): string[] {
  if (isSteering(target)) {
    return [`Answers: ${target.id} is a Steering work order; it closes only by its own DONE`];
  }
  if (target.kind !== "Q") return [];
  return fieldTokens(target, "Blocks")
    .filter(([, workOrder]) => !withdrawn.has(workOrder))
    .map(
      ([, workOrder]) =>
        `Answers: ${target.id} blocks ${workOrder}, which this decision does not withdraw`,
    );
}

function blockedClosureProblems(entries: readonly Entry[], clocks: readonly string[]): string[] {
  const problems: string[] = [];
  const blocking = new Map<string, string[]>();
  const answered = new Set<string>();
  const closed = new Set<string>();
  entries.forEach((entry, index) => {
    const enforced = (clocks[index] ?? "") >= HANDOFF_RULES_SINCE;
    if (entry.kind === "Q") {
      for (const [line, workOrder] of fieldTokens(entry, "Blocks")) {
        if (enforced && closed.has(workOrder)) {
          const message = `Blocks: ${workOrder} is closed; a question blocks an open work order`;
          problems.push(problem(line, message, entry));
        }
        blocking.set(workOrder, [...(blocking.get(workOrder) ?? []), entry.id]);
      }
    } else if (entry.kind === "DEC") {
      for (const [, token] of fieldTokens(entry, "Answers")) answered.add(token);
    } else if (entry.kind === "DONE") {
      for (const [line, workOrder] of fieldTokens(entry, "Closes")) {
        const openQuestions = (blocking.get(workOrder) ?? []).filter((q) => !answered.has(q));
        if (enforced) {
          for (const question of openQuestions) {
            const message =
              `Closes: ${workOrder} while ${question} is open;` +
              " a blocked work order stays open until its question is answered";
            problems.push(problem(line, message, entry));
          }
        }
        closed.add(workOrder);
      }
    }
  });
  return problems;
}

function closingProblems(entry: Entry, byId: ReadonlyMap<string, Entry>): string[] {
  if (entry.kind !== "DONE") return [];
  const problems: string[] = [];
  for (const [line, token] of fieldTokens(entry, "Closes")) {
    const closed = byId.get(token);
    if (closed === undefined || closed.kind !== "WO" || closed.assignee === null) continue;
    const owner = currentRole(closed.assignee);
    if (owner !== currentRole(entry.author)) {
      const message = `Closes: ${token} is assigned to ${owner}; close only your own work order`;
      problems.push(problem(line, message, entry));
    }
  }
  return problems;
}

function deciderMessage(author: string, by: string): string | null {
  if (author === DISPATCHER) {
    if (by === DISPATCHER || by === USER) return null;
    return `By: ${by}; dispatcher decisions are By: dispatcher or By: user`;
  }
  if (by === USER) return "By: user; only the dispatcher records user decisions";
  if (currentRole(by) !== currentRole(author)) return `By: ${by}; a role decides only as itself`;
  return null;
}

function deciderProblems(entry: Entry): string[] {
  if (entry.kind !== "DEC") return [];
  return entry.fields
    .filter((field) => field.key === "By")
    .flatMap((field) => {
      const message = deciderMessage(entry.author, field.value);
      return message === null ? [] : [problem(field.line, message, entry)];
    });
}

function isGate(entry: Entry): boolean {
  return entry.kind === "WO" && entry.assignee === USER;
}

function decidedByUser(entry: Entry): boolean {
  return entry.fields.some((field) => field.key === "By" && field.value === USER);
}

function isQuestionToUser(entry: Entry): boolean {
  return entry.kind === "Q" && entry.assignee === USER;
}

function userAuthorityMessage(token: string, answered: Entry): string | null {
  if (isGate(answered)) return `Answers: ${token} is a gate; only By: user closes it`;
  if (isQuestionToUser(answered)) {
    return `Answers: ${token} is addressed to user; only By: user answers it`;
  }
  return null;
}

function gateClosureProblems(entry: Entry, byId: ReadonlyMap<string, Entry>): string[] {
  if (entry.kind !== "DEC" || decidedByUser(entry) || isWithdrawal(entry)) return [];
  return fieldTokens(entry, "Answers").flatMap(([line, token]) => {
    const answered = byId.get(token);
    const message = answered === undefined ? null : userAuthorityMessage(token, answered);
    return message === null ? [] : [problem(line, message, entry)];
  });
}

function either(names: readonly string[]): string {
  if (names.length < 2) return names.join("") || "no role";
  return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

function gateOpenerProblems(entry: Entry, gateOpeners: ReadonlySet<string>): string[] {
  if (!isGate(entry) || gateOpeners.has(currentRole(entry.author))) return [];
  const openers = either(sortedNames(gateOpeners));
  return [problem(entry.line, `only ${openers} open a gate`, entry)];
}

function edgeProblems(entry: Entry, edges: ReadonlySet<string>): string[] {
  if (!ADDRESSED_KINDS.has(entry.kind) || entry.assignee === null || isGate(entry)) return [];
  const author = currentRole(entry.author);
  const assignee = currentRole(entry.assignee);
  if (edges.has(edgeKey(author, entry.kind, assignee))) return [];
  const message = `handoff ${author} → ${assignee} (${entry.kind}) not in ${HANDOFFS_NAME}`;
  return [problem(entry.line, message, entry)];
}

function handsOffNowhere(entry: Entry): boolean {
  return fieldTokens(entry, "Next").some(([, token]) => token === NO_REFERENCE);
}

function allMatches(pattern: RegExp, text: string): RegExpExecArray[] {
  return [...text.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))];
}

function projectLines(entry: Entry): RegExpExecArray[] {
  const doValue = entry.fields.find((field) => field.key === "Do")?.value ?? "";
  return allMatches(PROJECT_PATTERN, doValue);
}

export function namedProject(entry: Entry): NamedProject | null {
  for (const { groups } of projectLines(entry)) {
    if (groups?.path === undefined || groups.branch === undefined) continue;
    if (TASK_BRANCH_PATTERN.exec(groups.branch)?.groups?.workOrder !== entry.id) continue;
    return { path: groups.path, repo: groups.repo ?? null, branch: groups.branch };
  }
  return null;
}

export function branchOfWorkOrder(entry: Entry, slug: string): string {
  const earlier = earlierTaskBranch(entry.id);
  return namedProject(entry)?.branch === earlier ? earlier : taskBranch(slug, entry.id);
}

export function reservedAuthorProblems(entries: readonly Entry[]): string[] {
  return entries.some((entry) => entry.author === FLOW) ? [RESERVED_AUTHOR_PROBLEM] : [];
}

export function followedByFlow(entry: Entry): boolean {
  return entry.kind === "WO" && (entry.author === FLOW || namedProject(entry) !== null);
}

function closesOnlyFlowFollowedWork(entry: Entry, byId: ReadonlyMap<string, Entry>): boolean {
  const closed = fieldTokens(entry, "Closes").map(([, token]) => byId.get(token));
  return (
    closed.length > 0 &&
    closed.every((workOrder) => workOrder !== undefined && followedByFlow(workOrder))
  );
}

function nextNoneProblems(
  entry: Entry,
  matrix: Matrix,
  byId: ReadonlyMap<string, Entry>,
): string[] {
  const author = currentRole(entry.author);
  if (entry.kind !== "DONE" || matrix.noneRoles.has(author) || !handsOffNowhere(entry)) return [];
  if (matrix.flowRouted.has(author) && closesOnlyFlowFollowedWork(entry, byId)) return [];
  const message = `Next: none — ${author} always hands off (${HANDOFFS_NAME})`;
  return [problem(entry.line, message, entry)];
}

function handoffRuleProblems(
  entry: Entry,
  clock: string,
  matrix: Matrix,
  byId: ReadonlyMap<string, Entry>,
): string[] {
  if (clock < HANDOFF_RULES_SINCE || entry.author === DISPATCHER) return [];
  return [...edgeProblems(entry, matrix.edges), ...nextNoneProblems(entry, matrix, byId)];
}

function announcedHandoffs(entries: readonly Entry[]): ReadonlySet<string> {
  return new Set(
    entries
      .filter((entry) => entry.kind === "DONE")
      .flatMap((entry) =>
        fieldTokens(entry, "Next").map(([, token]) =>
          compositeKey(currentRole(entry.author), token),
        ),
      ),
  );
}

function unannouncedProblems(entry: Entry, announced: ReadonlySet<string>): string[] {
  if (entry.kind !== "WO" || UNANNOUNCED_AUTHORS.has(entry.author)) return [];
  const author = currentRole(entry.author);
  if (announced.has(compositeKey(author, entry.id))) return [];
  const message = `not named in Next of any ${author} DONE; hand off through your DONE`;
  return [problem(entry.line, message, entry)];
}

function nextOwnershipProblems(entry: Entry, byId: ReadonlyMap<string, Entry>): string[] {
  if (entry.kind !== "DONE") return [];
  const problems: string[] = [];
  for (const [line, token] of fieldTokens(entry, "Next")) {
    const handed = byId.get(token);
    if (handed === undefined || handed.kind !== "WO") continue;
    const writer = currentRole(handed.author);
    if (writer !== currentRole(entry.author)) {
      const message = `Next: ${token} was written by ${writer}; Next names only work orders you wrote`;
      problems.push(problem(line, message, entry));
    }
  }
  return problems;
}

function posixParts(path: string): readonly string[] {
  const leadingSlashes = /^\/*/u.exec(path)?.[0].length ?? 0;
  const anchor = leadingSlashes === 2 ? ["//"] : leadingSlashes > 0 ? ["/"] : [];
  const names = path.split("/").filter((name) => name !== "" && name !== ".");
  return [...anchor, ...names];
}

function isAnchor(part: string | undefined): boolean {
  return part === "/" || part === "//";
}

function sameParts(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((part, index) => part === right[index]);
}

function endsWithParts(parts: readonly string[], suffix: readonly string[]): boolean {
  return (
    suffix.length <= parts.length && sameParts(parts.slice(parts.length - suffix.length), suffix)
  );
}

function inWorktreeRoot(parent: readonly string[], worktrees: string): boolean {
  const root = posixParts(worktrees);
  if (isAnchor(root[0])) return sameParts(parent, root);
  return endsWithParts(parent, root);
}

function isOwnWorktree(project: RegExpExecArray, workOrder: string, header: BookHeader): boolean {
  const parts = posixParts(group(project, "path"));
  const name = parts.length > 0 && !isAnchor(parts.at(-1)) ? parts.at(-1) : "";
  const parent = name === "" ? parts : parts.slice(0, -1);
  const branch = group(project, "branch");
  return (
    (branch === taskBranch(header.slug, workOrder) || branch === earlierTaskBranch(workOrder)) &&
    isAnchor(parts[0]) &&
    name === worktreeName(header.slug, workOrder) &&
    inWorktreeRoot(parent, header.worktrees)
  );
}

function isCodeWorkOrder(entry: Entry): boolean {
  return (
    WORKTREE_OPENERS.has(currentRole(entry.author)) &&
    entry.assignee !== null &&
    COMMITTING_ROLES.has(currentRole(entry.assignee))
  );
}

function projectLineProblems(
  entry: Entry,
  projects: readonly RegExpExecArray[],
  header: BookHeader | null,
): string[] {
  if (!WORKTREE_OPENERS.has(currentRole(entry.author))) {
    return [problem(entry.line, `only ${GIT_MANAGER} writes a Project line`, entry)];
  }
  if (header === null) {
    return [problem(entry.line, `Project line needs the ${BOOK_HEADER_SHAPE} header`, entry)];
  }
  if (projects.every((project) => isOwnWorktree(project, entry.id, header))) return [];
  return [wrongProjectProblem(entry, header.slug)];
}

function wrongProjectProblem(entry: Entry, slug: string): string {
  const expected = `…/${worktreeName(slug, entry.id)} · branch ${taskBranch(slug, entry.id)}`;
  return problem(entry.line, `Project must be ${expected}`, entry);
}

function projectProblems(entry: Entry, clock: string, header: BookHeader | null): string[] {
  if (entry.kind !== "WO" || clock < HANDOFF_RULES_SINCE) return [];
  const projects = projectLines(entry);
  if (projects.length > 0) return projectLineProblems(entry, projects, header);
  if (isCodeWorkOrder(entry)) {
    const branch = taskBranch(header?.slug ?? UNKNOWN_SLUG, entry.id);
    return [problem(entry.line, `code WO needs · Project … · branch ${branch}`, entry)];
  }
  return [];
}

function verdictsBy<Key>(
  named: string | undefined,
  verdictPattern: RegExp,
  keyOf: (subject: string) => Key,
): ReadonlyMap<Key, Verdict> | null {
  if (named === undefined) return null;
  const verdicts = new Map<Key, Verdict>();
  for (const [, subject = "", verdict = ""] of named.matchAll(verdictPattern)) {
    const key = keyOf(subject);
    if (verdicts.has(key)) return null;
    verdicts.set(key, memberOf(VERDICTS, verdict));
  }
  return verdicts;
}

export function verdictsOf(result: string): ReadonlyMap<number, Verdict> | null {
  const named = VERDICTS_PATTERN.exec(result)?.groups?.verdicts;
  return verdictsBy(named, TASK_VERDICT_PATTERN, Number);
}

export function gapVerdictsOf(result: string): ReadonlyMap<string, Verdict> | null {
  const named = GAP_VERDICTS_PATTERN.exec(result)?.groups?.verdicts;
  return verdictsBy(named, GAP_VERDICT_PATTERN, (gap) => gap);
}

export function designReviewOf(result: string): DesignReview | null {
  const match = DESIGN_REVIEW_PATTERN.exec(result);
  if (match === null) return null;
  return {
    verdict: memberOf(VERDICTS, group(match, "verdict")),
    facts: Number(group(match, "facts")),
    wrong: Number(group(match, "wrong")),
  };
}

export function auditGapsOf(result: string): AuditGaps | null {
  const match = AUDIT_PATTERN.exec(result);
  if (match === null) return null;
  const critical = listedValues(group(match, "critical"), NO_GAPS);
  const moderate = listedValues(group(match, "moderate"), NO_GAPS);
  const named = [...critical, ...moderate];
  if (new Set(named).size < named.length) return null;
  return { critical, moderate, minor: Number(group(match, "minor")) };
}

export function readTargets(entry: Entry): readonly string[] {
  const read = entry.fields.find((field) => field.key === "Read")?.value ?? "";
  return read
    .split(READ_SEPARATOR)
    .map((token) => token.trim().split(" ")[0] ?? "")
    .filter((token) => token !== "");
}

export function tasksOf(entry: Entry): readonly number[] {
  return readTargets(entry).flatMap((target) => {
    const task = PACKET_TARGET_PATTERN.exec(target)?.groups?.task;
    return task === undefined ? [] : [Number(task)];
  });
}

export function causeOf(entry: Entry): string | null {
  return readTargets(entry)[0] ?? null;
}

function awaitsVerdict(workOrder: Entry): boolean {
  return (
    workOrder.kind === "WO" &&
    workOrder.author === FLOW &&
    workOrder.assignee !== null &&
    VERDICT_ROLES.has(currentRole(workOrder.assignee))
  );
}

function namesExactly(verdicts: ReadonlyMap<number, Verdict>, tasks: readonly number[]): boolean {
  const expected = new Set(tasks);
  return verdicts.size === expected.size && tasks.every((task) => verdicts.has(task));
}

function closedWorkOrders(entry: Entry, byId: ReadonlyMap<string, Entry>): readonly Entry[] {
  if (entry.kind !== "DONE") return [];
  return fieldTokens(entry, "Closes").flatMap(([, token]) => {
    const closed = byId.get(token);
    return closed?.kind === "WO" ? [closed] : [];
  });
}

function assignedRole(entry: Entry): string {
  return currentRole(entry.assignee ?? "");
}

function isPacketTarget(target: string): boolean {
  return target.startsWith(`${PACKETS_DIR_NAME}/`);
}

function isDesignReview(workOrder: Entry): boolean {
  if (workOrder.author === FLOW || !DESIGN_REVIEW_ROLES.has(assignedRole(workOrder))) return false;
  const targets = readTargets(workOrder);
  return (
    targets.some((target) => DESIGN_TARGET_PATTERN.test(target)) &&
    !targets.some((target) => PLAN_TARGET_PATTERN.test(target) || isPacketTarget(target))
  );
}

function isGapQa(workOrder: Entry): boolean {
  if (workOrder.author !== GIT_MANAGER || assignedRole(workOrder) !== QA_VERIFIER) return false;
  const targets = readTargets(workOrder);
  return (
    targets.some((target) => AUDIT_TARGET_PATTERN.test(target)) && !targets.some(isPacketTarget)
  );
}

function verdictMessage(workOrder: Entry, result: string): string | null {
  if (!awaitsVerdict(workOrder)) return null;
  const tasks = tasksOf(workOrder);
  const verdicts = verdictsOf(result);
  if (verdicts !== null && namesExactly(verdicts, tasks)) return null;
  const named = tasks.map((task) => `Task ${task}`).join(", ");
  return `want ${VERDICT_SHAPE} naming exactly ${named}`;
}

function designReviewMessage(workOrder: Entry, result: string): string | null {
  if (!isDesignReview(workOrder)) return null;
  const review = designReviewOf(result);
  if (review === null) return `want ${DESIGN_REVIEW_SHAPE}`;
  const unproven = review.facts === 0 || review.wrong > 0;
  return review.verdict === "PASS" && unproven ? "TD PASS needs facts above 0 and wrong 0" : null;
}

function gapQaMessage(workOrder: Entry, result: string): string | null {
  return isGapQa(workOrder) && gapVerdictsOf(result) === null ? `want ${GAP_VERDICT_SHAPE}` : null;
}

function auditMessage(entry: Entry, result: string): string | null {
  if (entry.kind !== "DONE" || currentRole(entry.author) !== COMPLIANCE_AUDITOR) return null;
  return auditGapsOf(result) === null ? `want ${AUDIT_SHAPE}` : null;
}

function resultShapeProblems(entry: Entry, byId: ReadonlyMap<string, Entry>): string[] {
  const result = fieldTextOf(entry, "Result");
  const messages = [
    ...closedWorkOrders(entry, byId).flatMap((workOrder) => [
      verdictMessage(workOrder, result),
      designReviewMessage(workOrder, result),
      gapQaMessage(workOrder, result),
    ]),
    auditMessage(entry, result),
  ];
  return messages
    .filter((message) => message !== null)
    .map((message) => problem(fieldLine(entry, "Result"), `Result: ${message}`, entry));
}

export function opensNextDesign(entry: Entry): boolean {
  return (
    entry.kind === "WO" &&
    entry.author === COMPLIANCE_AUDITOR &&
    NEXT_DESIGN_OWNERS.has(entry.assignee ?? "")
  );
}

function openGapProblems(entries: readonly Entry[]): string[] {
  const openGaps = new Map<string, readonly string[]>();
  for (const entry of entries) {
    if (entry.kind !== "DONE" || currentRole(entry.author) !== COMPLIANCE_AUDITOR) continue;
    const gaps = auditGapsOf(fieldTextOf(entry, "Result"));
    if (gaps === null) continue;
    const open = [...gaps.critical, ...gaps.moderate];
    if (open.length === 0) continue;
    for (const [, token] of fieldTokens(entry, "Next")) openGaps.set(token, open);
  }
  return entries.filter(opensNextDesign).flatMap((workOrder) => {
    const open = openGaps.get(workOrder.id);
    if (open === undefined) return [];
    const message = `next milestone while gaps are open: ${open.join(LANDED_LIST_SEPARATOR)}`;
    return [problem(workOrder.line, message, workOrder)];
  });
}

function rewritesDesign(workOrder: Entry): boolean {
  if (opensNextDesign(workOrder)) return true;
  return (
    assignedRole(workOrder) === ARCHITECT && DESIGN_REWRITERS.has(currentRole(workOrder.author))
  );
}

function plannerProblems(entries: readonly Entry[], byId: ReadonlyMap<string, Entry>): string[] {
  const problems: string[] = [];
  let cleared = false;
  let lastRewriteLine = 0;
  let designOrdered = false;
  for (const entry of entries) {
    for (const review of closedWorkOrders(entry, byId).filter(isDesignReview)) {
      const verdict = designReviewOf(fieldTextOf(entry, "Result"))?.verdict;
      if (verdict === "FAIL") cleared = false;
      if (verdict === "PASS" && review.line > lastRewriteLine) cleared = true;
    }
    if (entry.kind !== "WO") continue;
    if (rewritesDesign(entry)) {
      cleared = false;
      lastRewriteLine = entry.line;
    }
    if (assignedRole(entry) === ARCHITECT) designOrdered = true;
    if (assignedRole(entry) !== PLANNER) continue;
    if (entry.author === DISPATCHER && !designOrdered) cleared = true;
    if (!cleared) problems.push(problem(entry.line, "planner needs a passed TD review", entry));
  }
  return problems;
}

function memberOf<Member extends string>(members: readonly Member[], value: string): Member {
  const member = members.find((candidate) => candidate === value);
  if (member === undefined) throw new RangeError(`${value} outside ${members.join(", ")}`);
  return member;
}

function listed(values: readonly (string | number)[], empty: string): string {
  return values.length > 0 ? values.join(LANDED_LIST_SEPARATOR) : empty;
}

function listedValues(text: string, empty: string): readonly string[] {
  return text === empty ? [] : text.split(LANDED_LIST_SEPARATOR);
}

export function landedDecision(record: LandedRecord): string {
  const shas = listed(record.shas, NOTHING_LANDED);
  const tasks = listed(record.tasks, NO_TASKS);
  return `landed ${record.workOrder} · ${shas} (${record.mode}) · tasks ${tasks} · tests ${record.tests}`;
}

export function landedRecordOf(entry: Entry): LandedRecord | null {
  if (entry.kind !== "DEC" || entry.author !== FLOW) return null;
  const match = LANDED_PATTERN.exec(decisionText(entry));
  if (match === null) return null;
  return {
    workOrder: group(match, "workOrder"),
    shas: listedValues(group(match, "shas"), NOTHING_LANDED),
    mode: memberOf(LAND_MODES, group(match, "mode")),
    tasks: listedValues(group(match, "tasks"), NO_TASKS).map(Number),
    tests: memberOf(TEST_RESULTS, group(match, "tests")),
  };
}

function decisionText(entry: Entry): string {
  return entry.fields.find((field) => field.key === "Decision")?.value ?? "";
}

function fieldLine(entry: Entry, key: string): number {
  return entry.fields.find((field) => field.key === key)?.line ?? entry.line;
}

function landedWhyMessage(
  entry: Entry,
  workOrder: string,
  byId: ReadonlyMap<string, Entry>,
): string | null {
  const why = entry.fields.find((field) => field.key === "Why")?.value ?? "";
  const match = LANDED_WHY_PATTERN.exec(why);
  if (match === null || group(match, "workOrder") !== workOrder) {
    return `Why: want 'DONE-j closes ${workOrder}[ · …]'`;
  }
  const doneId = group(match, "done");
  const done = byId.get(doneId);
  const closesEarlier =
    done !== undefined &&
    done.line < entry.line &&
    fieldTokens(done, "Closes").some(([, token]) => token === workOrder);
  return closesEarlier ? null : `Why: ${doneId} does not close ${workOrder} earlier in the book`;
}

function landedProblems(entries: readonly Entry[], byId: ReadonlyMap<string, Entry>): string[] {
  const problems: string[] = [];
  const landed = new Set<string>();
  for (const entry of entries) {
    if (entry.kind !== "DEC" || entry.author !== FLOW) continue;
    if (closesMissingRetro(entry, byId)) continue;
    for (const [line, token] of fieldTokens(entry, "Answers")) {
      if (token === NO_REFERENCE) continue;
      problems.push(problem(line, `Answers: ${token}; a flow decision answers none`, entry));
    }
    if (QUEUE_APPLIED_PATTERN.test(decisionText(entry))) continue;
    const record = landedRecordOf(entry);
    if (record === null) {
      problems.push(problem(fieldLine(entry, "Decision"), `Decision: want ${LANDED_SHAPE}`, entry));
      continue;
    }
    if (landed.has(record.workOrder)) {
      problems.push(problem(entry.line, `${record.workOrder} landed twice`, entry));
    }
    landed.add(record.workOrder);
    const whyMessage = landedWhyMessage(entry, record.workOrder, byId);
    if (whyMessage !== null) problems.push(problem(fieldLine(entry, "Why"), whyMessage, entry));
  }
  return problems;
}

function bookClocks(entries: readonly Entry[]): readonly string[] {
  let clock = "";
  return entries.map((entry) => {
    clock = entry.time > clock ? entry.time : clock;
    return clock;
  });
}

interface FlowContext {
  readonly byId: ReadonlyMap<string, Entry>;
  readonly announced: ReadonlySet<string>;
  readonly matrix: Matrix;
  readonly header: BookHeader | null;
}

function flowProblems(entry: Entry, clock: string, context: FlowContext): string[] {
  if (clock < FLOW_RULES_SINCE) return [];
  const { byId, announced, matrix, header } = context;
  return [
    ...closingProblems(entry, byId),
    ...deciderProblems(entry),
    ...gateClosureProblems(entry, byId),
    ...gateOpenerProblems(entry, matrix.gateOpeners),
    ...unannouncedProblems(entry, announced),
    ...nextOwnershipProblems(entry, byId),
    ...handoffRuleProblems(entry, clock, matrix, byId),
    ...projectProblems(entry, clock, header),
  ];
}

function markFrom(entries: number, digest: string): Mark {
  return { entries, digest, token: `${entries}:${digest}` };
}

export function parseMark(token: string): Mark {
  const match = MARK_PATTERN.exec(token);
  if (match === null) {
    throw new UsageError(`bad --since token ${token}: want N:${MARK_DIGEST_HEX_CHARS}-hex`);
  }
  return markFrom(Number(group(match, "entries")), group(match, "digest"));
}

function prefixDigest(text: string, entries: readonly Entry[], entryCount: number): string {
  const lines = bookLines(text);
  const end = entries[entryCount]?.line ?? lines.length + 1;
  const prefix = lines.slice(0, end - 1).join("\n");
  return createHash("sha256").update(prefix, "utf8").digest("hex").slice(0, MARK_DIGEST_HEX_CHARS);
}

export function markOf(text: string, entries: readonly Entry[]): Mark {
  return markFrom(entries.length, prefixDigest(text, entries, entries.length));
}

export function bookMark(text: string): Mark {
  return markOf(text, parseBook(text).entries);
}

function runProblemsOf(text: string, entries: readonly Entry[], mark: Mark): string[] {
  const problems: string[] = [];
  const truncated = entries.length < mark.entries;
  if (truncated || prefixDigest(text, entries, mark.entries) !== mark.digest) {
    problems.push(`book changed at or before entry ${mark.entries} during an agent run`);
  }
  for (const entry of entries.slice(mark.entries)) {
    if (entry.author === DISPATCHER) {
      problems.push(`${entry.id}: dispatcher entry written during an agent run`);
    }
  }
  return problems;
}

export function runProblems(text: string, mark: Mark): string[] {
  return runProblemsOf(text, parseBook(text).entries, mark);
}

export function checkBook(
  text: string,
  roles: ReadonlySet<string>,
  matrix: Matrix,
  since: Mark | null,
): string[] {
  const parsed = parseBook(text);
  const { entries } = parsed;
  const knownIds = new Set(entries.map((entry) => entry.id));
  const context: FlowContext = {
    byId: new Map(entries.map((entry) => [entry.id, entry])),
    announced: announcedHandoffs(entries),
    matrix,
    header: findHeader(text),
  };
  const clocks = bookClocks(entries);
  const problems = [...parsed.problems];
  entries.forEach((entry, index) => {
    problems.push(
      ...partyProblems(entry, roles),
      ...sizeProblems(entry),
      ...fieldProblems(entry),
      ...referenceProblems(entry, knownIds),
      ...waitingOrderProblems(entry, context.byId),
      ...resultShapeProblems(entry, context.byId),
      ...flowProblems(entry, clocks[index] ?? "", context),
    );
  });
  problems.push(
    ...numberingProblems(entries),
    ...resolutionProblems(entries),
    ...workOrderClosureProblems(entries, context.byId),
    ...withdrawalProblems(entries, context.byId),
    ...blockedClosureProblems(entries, clocks),
    ...landedProblems(entries, context.byId),
    ...openGapProblems(entries),
    ...plannerProblems(entries, context.byId),
  );
  if (since !== null) problems.push(...runProblemsOf(text, entries, since));
  return problems;
}

function addressed(entry: Entry): string {
  if (entry.assignee === null) throw new RangeError(`${entry.id} has no assignee`);
  return `${entry.id} → ${currentRole(entry.assignee)} · ${entry.title}`;
}

export function openEntries(
  entries: readonly Entry[],
  kind: Kind,
  resolved: ReadonlyMap<string, string>,
): Entry[] {
  return entries.filter((entry) => entry.kind === kind && !resolved.has(entry.id));
}

function resumeHint(
  workOrder: Entry,
  entries: readonly Entry[],
  resolved: ReadonlyMap<string, string>,
): string {
  const answered = entries.filter(
    (entry) =>
      entry.kind === "Q" &&
      resolved.has(entry.id) &&
      referenceTokens(fieldValue(entry, "Blocks")).includes(workOrder.id),
  );
  if (answered.length === 0) return "";
  const pairs = answered
    .map((question) => `${question.id} answered by ${resolved.get(question.id)}`)
    .join(", ");
  return ` · resume: ${pairs}`;
}

function fieldHint(workOrder: Entry, key: string): string {
  const value = workOrder.fields.find((field) => field.key === key)?.value;
  return value === undefined ? "" : ` · ${key.toLowerCase()} ${value}`;
}

function integratedBranch(workOrder: Entry): string | null {
  const work = workOrder.fields.find((field) => field.key === "Do")?.value ?? "";
  return INTEGRATE_PATTERN.exec(work)?.groups?.branch ?? null;
}

function workOrdersByBranch(entries: readonly Entry[]): ReadonlyMap<string, string> {
  return new Map(
    entries.flatMap((entry) => {
      const branch = namedProject(entry)?.branch;
      return branch === undefined ? [] : [[branch, entry.id] as const];
    }),
  );
}

function settledWorkIds(entries: readonly Entry[]): ReadonlySet<string> {
  const settled = new Set(entries.flatMap((entry) => landedRecordOf(entry)?.workOrder ?? []));
  const workOrders = workOrdersByBranch(entries);
  for (const entry of entries.toReversed()) {
    const branch = entry.kind === "WO" ? integratedBranch(entry) : null;
    const integrated = branch === null ? undefined : workOrders.get(branch);
    if (integrated !== undefined && settled.has(entry.id)) settled.add(integrated);
  }
  return settled;
}

export function newTaskBranchProblems(text: string, added: readonly Entry[]): string[] {
  const header = findHeader(text);
  if (header === null) return [];
  const workOrders = workOrdersByBranch(parseBook(text).entries);
  return added.flatMap((entry) => [
    ...ownBranchProblems(entry, header.slug),
    ...integrateTargetProblems(entry, workOrders),
  ]);
}

function ownBranchProblems(entry: Entry, slug: string): string[] {
  const ownBranch = taskBranch(slug, entry.id);
  const namesOnlyOwn = projectLines(entry).every((line) => group(line, "branch") === ownBranch);
  return namesOnlyOwn ? [] : [wrongProjectProblem(entry, slug)];
}

function integrateTargetProblems(entry: Entry, workOrders: ReadonlyMap<string, string>): string[] {
  const branch = integratedBranch(entry);
  if (branch === null || workOrders.has(branch)) return [];
  return [problem(entry.line, `integrate ${branch}: no task branch of this book`, entry)];
}

export function unfinishedWorkIds(
  entries: readonly Entry[],
  resolved: ReadonlyMap<string, string>,
): ReadonlySet<string> {
  const kinds = new Map(entries.map((entry) => [entry.id, entry.kind]));
  const settled = settledWorkIds(entries);
  const awaitsLanding = (workOrder: Entry, closer: string): boolean =>
    kinds.get(closer) === "DONE" && namedProject(workOrder) !== null && !settled.has(workOrder.id);
  return new Set(
    entries
      .filter((entry) => entry.kind === "WO")
      .filter((workOrder) => {
        const closer = resolved.get(workOrder.id);
        return closer === undefined || awaitsLanding(workOrder, closer);
      })
      .map((workOrder) => workOrder.id),
  );
}

function waitsOnUnfinishedWork(workOrder: Entry, unfinishedIds: ReadonlySet<string>): boolean {
  const after = workOrder.fields.find((field) => field.key === "After")?.value ?? "";
  return referenceTokens(after).some((token) => unfinishedIds.has(token));
}

function questionLine(question: Entry): string {
  return `${addressed(question)} · blocks ${fieldValue(question, "Blocks")}`;
}

function workOrderLine(
  workOrder: Entry,
  entries: readonly Entry[],
  resolved: ReadonlyMap<string, string>,
): string {
  return (
    addressed(workOrder) +
    fieldHint(workOrder, "Model") +
    fieldHint(workOrder, "Effort") +
    resumeHint(workOrder, entries, resolved)
  );
}

export function nextAction(entries: readonly Entry[]): string {
  const resolved = resolvers(entries);
  const openQuestions = openEntries(entries, "Q", resolved);
  const steering = openSteering(entries, resolved);
  if (steering !== null) {
    const blocking = openQuestions.filter((question) =>
      referenceTokens(fieldValue(question, "Blocks")).includes(steering.id),
    );
    return blocking.length > 0
      ? blocking.map(questionLine).join("\n")
      : workOrderLine(steering, entries, resolved);
  }
  const openWorkOrders = openEntries(entries, "WO", resolved);
  const unfinishedIds = unfinishedWorkIds(entries, resolved);
  const blocked = new Set(
    openQuestions.flatMap((question) => referenceTokens(fieldValue(question, "Blocks"))),
  );
  const lines = [
    ...openQuestions.map(questionLine),
    ...openWorkOrders
      .filter(
        (workOrder) =>
          !blocked.has(workOrder.id) && !waitsOnUnfinishedWork(workOrder, unfinishedIds),
      )
      .map((workOrder) => workOrderLine(workOrder, entries, resolved)),
  ];
  return lines.length > 0 ? lines.join("\n") : IDLE;
}

export function highestNumbers(entries: readonly Entry[]): ReadonlyMap<Kind, number> {
  const highest = new Map<Kind, number>(KINDS.map((kind) => [kind, 0]));
  for (const entry of entries) {
    highest.set(entry.kind, Math.max(highest.get(entry.kind) ?? 0, entry.number));
  }
  return highest;
}

export function nextIds(entries: readonly Entry[]): string {
  const highest = highestNumbers(entries);
  return KINDS.map((kind) => `${kind}-${(highest.get(kind) ?? 0) + 1}`).join(" ");
}

function lastUserDecision(entries: readonly Entry[]): string {
  const last = entries
    .filter((entry) => entry.kind === "DEC" && fieldValue(entry, "By") === USER)
    .at(-1);
  if (last === undefined) return "no user decision yet";
  return `last user ${last.id}: ${fieldValue(last, "Decision")}`;
}

export function bookStatus(entries: readonly Entry[]): string {
  const resolved = resolvers(entries);
  const total = entries.filter((entry) => entry.kind === "WO").length;
  const openWorkOrders = openEntries(entries, "WO", resolved).length;
  const openQuestions = openEntries(entries, "Q", resolved).length;
  const progress =
    `WO ${total - openWorkOrders}/${total} closed` +
    ` · open ${openWorkOrders} WO, ${openQuestions} Q`;
  return `${progress} · ${lastUserDecision(entries)}`;
}

export function renderEntry(
  kind: Kind,
  number: number,
  stamp: string,
  parties: { readonly author: string; readonly assignee: string | null },
  title: string,
  fields: readonly string[],
): string {
  const { author, assignee } = parties;
  const addressee = assignee === null ? author : `${author} → ${assignee}`;
  const header = `${ENTRY_PREFIX}${kind}-${number} · ${stamp} · ${addressee} · ${title}`;
  return [header, ...fields.map((field) => `- ${field}`)].join("\n");
}

function draftHeader(line: string): { label: string; kind: Kind; rest: string } {
  const match = DRAFT_HEADER_PATTERN.exec(line);
  if (match === null) throw new UsageError(`draft header '${line}': want ${DRAFT_HEADER_SHAPE}`);
  const kind = group(match, "kind");
  if (!isKind(kind)) throw new RangeError(`draft kind ${kind} outside ${KINDS.join(", ")}`);
  return { label: group(match, "label"), kind, rest: group(match, "rest") };
}

export function numberDraft(
  draft: string,
  entries: readonly Entry[],
  nowStamp: string,
): { ids: readonly string[]; text: string } {
  const highest = new Map(highestNumbers(entries));
  const ids = new Map<string, string>();
  const lines: string[] = [];
  for (const line of contentLines(draft.trim())) {
    if (ids.size > 0 && !line.startsWith(ENTRY_PREFIX)) {
      lines.push(line);
      continue;
    }
    const { label, kind, rest } = draftHeader(line);
    if (ids.has(label)) throw new UsageError(`draft uses ${label} twice`);
    const number = (highest.get(kind) ?? 0) + 1;
    highest.set(kind, number);
    ids.set(label, `${kind}-${number}`);
    lines.push(`${ENTRY_PREFIX}${label} · ${nowStamp} · ${rest}`);
  }
  const text = lines
    .join("\n")
    .replace(
      new RegExp(DRAFT_LABEL_PATTERN.source, `${DRAFT_LABEL_PATTERN.flags}g`),
      (found) => ids.get(found) ?? found,
    );
  return { ids: [...ids.values()], text };
}

function separatorBeforeEntry(text: string): string {
  if (text.endsWith("\n\n")) return "";
  if (text.endsWith("\n")) return "\n";
  return "\n\n";
}

export function summaryLines(document: string): readonly string[] | null {
  const lines = contentLines(document);
  const start = lines.findIndex((line) => line.startsWith(SUMMARY_HEADING));
  if (start === -1) return null;
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith(SECTION_PREFIX)) break;
    if (line.trim() !== "") body.push(line);
  }
  return body;
}

export function loadRoles(charters: string): ReadonlySet<string> {
  return new Set(
    contentLines(charters).flatMap((line) => {
      const role = ROLE_HEADING_PATTERN.exec(line)?.[1];
      return role === undefined ? [] : [role];
    }),
  );
}

export function packetProblems(
  name: string,
  text: string,
  roles: ReadonlySet<string>,
  bars: ReadonlySet<string>,
): string[] {
  const subject = `${PACKETS_DIR_NAME}/${name}`;
  const lines = contentLines(text);
  const owners = lines
    .flatMap((line) => {
      const owner = PACKET_OWNER_PATTERN.exec(line)?.[1];
      return owner === undefined ? [] : [owner];
    })
    .filter((owner) => !roles.has(currentRole(owner)))
    .map((owner) => `${subject}: unknown owner ${owner}`);
  const unknownBars = lines
    .flatMap((line) => {
      const listed = PACKET_BARS_PATTERN.exec(line)?.[1];
      return listed === undefined ? [] : listed.split(",").map((item) => item.trim());
    })
    .filter((bar) => bar !== NO_BARS && !bars.has(bar))
    .map((bar) => `${subject}: unknown bar ${bar}`);
  return [...owners, ...unknownBars];
}

export function checkedAddition(
  text: string,
  entries: string,
  rules: Rules,
): { addition: string; problems: string[] } {
  const addition = `${separatorBeforeEntry(text)}${entries}\n`;
  return { addition, problems: checkBook(text + addition, rules.roles, rules.matrix, null) };
}
