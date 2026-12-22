export const MAX_NESTING_DEPTH = 1000;

export type TomlValue = string | number | boolean | readonly TomlValue[] | TomlTable;
export type TomlTable = ReadonlyMap<string, TomlValue>;

export class TomlRefusal extends Error {
  readonly line: number;

  constructor(reason: string, line: number) {
    super(`${reason} (at line ${line})`);
    this.name = "TomlRefusal";
    this.line = line;
  }
}

export class TomlNestingRefusal extends TomlRefusal {
  constructor(line: number) {
    super(`nesting deeper than ${MAX_NESTING_DEPTH}`, line);
    this.name = "TomlNestingRefusal";
  }
}

export function parseToml(text: string): TomlTable {
  return new TomlDocument(text.replaceAll("\r\n", "\n")).parse();
}

type Value = string | number | boolean | Value[] | Table;
type Table = Map<string, Value>;
type Section = { readonly table: Table; readonly depth: number };
type KeyPath = { readonly tables: readonly string[]; readonly name: string };
type OpenTable = (parent: Table, name: string, at: number) => Table;
type BasicQuote = '"' | '"""';
type LiteralQuote = "'" | "'''";

const TAB_CODE = 0x09;
const FIRST_NON_CONTROL_CODE = 0x20;
const DELETE_CODE = 0x7f;
const LARGEST_CODE_POINT = 0x10ffff;
const FIRST_SURROGATE = 0xd800;
const LAST_SURROGATE = 0xdfff;
const SHORT_UNICODE_ESCAPE_DIGITS = 4;
const LONG_UNICODE_ESCAPE_DIGITS = 8;
const MAX_QUOTES_AFTER_MULTILINE_CLOSE = 2;
const FEBRUARY = 2;
const THIRTY_DAY_MONTHS: readonly number[] = [4, 6, 9, 11];

const TABLE_BRACKETS = { opening: "[", closing: "]" };
const TABLE_ARRAY_BRACKETS = { opening: "[[", closing: "]]" };
const BARE_KEY_CHAR = /^[A-Za-z0-9_-]$/;
const SCALAR_CHAR = /^[A-Za-z0-9+\-.:_]$/;
const HEX_DIGITS = /^[0-9A-Fa-f]+$/;
const DECIMAL = "(?:0|[1-9](?:_?[0-9])*)";
const DIGITS = "[0-9](?:_?[0-9])*";
const EXPONENT = `[eE][+-]?${DIGITS}`;
const INTEGER = new RegExp(
  `^(?:[+-]?${DECIMAL}|0x[0-9A-Fa-f](?:_?[0-9A-Fa-f])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*)$`,
);
const FLOAT = new RegExp(`^[+-]?${DECIMAL}(?:\\.${DIGITS}(?:${EXPONENT})?|${EXPONENT})$`);
const DATE = "[0-9]{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])";
const TIME = "(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\\.[0-9]+)?";
const OFFSET = "(?:[Zz]|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])";
const LOCAL_DATE = new RegExp(`^${DATE}$`);
const LOCAL_TIME = new RegExp(`^${TIME}$`);
const TIME_AFTER_DATE = new RegExp(`^${TIME}${OFFSET}?$`);
const DATE_TIME = new RegExp(`^${DATE}[Tt]${TIME}${OFFSET}?$`);
const SPECIAL_FLOATS: ReadonlyMap<string, number> = new Map([
  ["inf", Number.POSITIVE_INFINITY],
  ["+inf", Number.POSITIVE_INFINITY],
  ["-inf", Number.NEGATIVE_INFINITY],
  ["nan", Number.NaN],
  ["+nan", Number.NaN],
  ["-nan", Number.NaN],
]);
const BASIC_ESCAPES: ReadonlyMap<string, string> = new Map([
  ["b", "\b"],
  ["t", "\t"],
  ["n", "\n"],
  ["f", "\f"],
  ["r", "\r"],
  ['"', '"'],
  ["\\", "\\"],
]);

function isControl(char: string): boolean {
  const code = char.charCodeAt(0);
  return (code < FIRST_NON_CONTROL_CODE && code !== TAB_CODE) || code === DELETE_CODE;
}

function isInlineWhitespace(char: string): boolean {
  return char === " " || char === "\t";
}

function isWhitespaceOrNewline(char: string): boolean {
  return isInlineWhitespace(char) || char === "\n";
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === FEBRUARY) return isLeapYear(year) ? 29 : 28;
  return THIRTY_DAY_MONTHS.includes(month) ? 30 : 31;
}

function isCalendarDate(token: string): boolean {
  const year = Number(token.slice(0, 4));
  const month = Number(token.slice(5, 7));
  const day = Number(token.slice(8, 10));
  return day <= daysInMonth(year, month);
}

function isDateOrTime(token: string): boolean {
  if (LOCAL_TIME.test(token)) return true;
  return (
    (LOCAL_DATE.test(token) || DATE_TIME.test(token) || isSpacedDateTime(token)) &&
    isCalendarDate(token)
  );
}

function isSpacedDateTime(token: string): boolean {
  const [date = "", time = "", ...rest] = token.split(" ");
  return rest.length === 0 && LOCAL_DATE.test(date) && TIME_AFTER_DATE.test(time);
}

function lineOf(text: string, position: number): number {
  let line = 1;
  let newline = text.indexOf("\n");
  while (newline !== -1 && newline < position) {
    line += 1;
    newline = text.indexOf("\n", newline + 1);
  }
  return line;
}

class TomlDocument {
  private readonly text: string;
  private position = 0;
  private readonly inlineTables = new WeakSet<Table>();
  private readonly declaredTables = new WeakSet<Table>();
  private readonly tableArrays = new WeakSet<Value[]>();
  private readonly dottedTablesOfSection = new Set<Table>();

  constructor(text: string) {
    this.text = text;
  }

  parse(): Table {
    const root: Section = { table: new Map(), depth: 0 };
    let section = root;
    while (true) {
      this.skip(isInlineWhitespace);
      const char = this.peek();
      if (char === "") return root.table;
      if (char === "\n") {
        this.position += 1;
        continue;
      }
      if (char === "[") section = this.header(root);
      else if (char !== "#") this.keyValue(section, this.openDottedTable);
      this.skip(isInlineWhitespace);
      this.skipComment();
      if (this.peek() === "") return root.table;
      if (this.peek() !== "\n") throw this.refusal("expected a newline after a statement");
      this.position += 1;
    }
  }

  private header(root: Section): Section {
    const at = this.position;
    const isTableArray = this.text.startsWith("[[", at);
    const { opening, closing } = isTableArray ? TABLE_ARRAY_BRACKETS : TABLE_BRACKETS;
    this.position += opening.length;
    this.skip(isInlineWhitespace);
    const path = this.keyPath();
    if (!this.text.startsWith(closing, this.position)) {
      throw this.refusal(`expected '${closing}' after a table name`);
    }
    this.position += closing.length;
    this.declareDottedTablesOfSection();
    const parent = path.tables.reduce((section, name) => this.superTable(section, name, at), root);
    return isTableArray
      ? this.appendedTable(parent, path.name, at)
      : this.declaredTable(parent, path.name, at);
  }

  private declareDottedTablesOfSection(): void {
    for (const table of this.dottedTablesOfSection) this.declaredTables.add(table);
    this.dottedTablesOfSection.clear();
  }

  private superTable(section: Section, name: string, at: number): Section {
    const existing = section.table.get(name);
    if (Array.isArray(existing) && this.tableArrays.has(existing)) {
      const latest = existing.at(-1);
      if (latest instanceof Map) return { table: latest, depth: this.deeper(section.depth, 2, at) };
    }
    return {
      table: this.openTable(section.table, name, at),
      depth: this.deeper(section.depth, 1, at),
    };
  }

  private declaredTable(parent: Section, name: string, at: number): Section {
    const table = this.openTable(parent.table, name, at);
    if (this.declaredTables.has(table)) throw this.refusal("table redefined", at);
    this.declaredTables.add(table);
    return { table, depth: this.deeper(parent.depth, 1, at) };
  }

  private appendedTable(parent: Section, name: string, at: number): Section {
    const table: Table = new Map();
    const existing = parent.table.get(name);
    if (existing === undefined) {
      const tables = [table];
      this.tableArrays.add(tables);
      parent.table.set(name, tables);
    } else if (Array.isArray(existing) && this.tableArrays.has(existing)) {
      existing.push(table);
    } else {
      throw this.refusal("table array redefines a value", at);
    }
    return { table, depth: this.deeper(parent.depth, 2, at) };
  }

  private readonly openTable: OpenTable = (parent, name, at) => {
    const existing = parent.get(name);
    if (existing === undefined) {
      const created: Table = new Map();
      parent.set(name, created);
      return created;
    }
    if (!(existing instanceof Map) || this.inlineTables.has(existing)) {
      throw this.refusal("table redefines a value", at);
    }
    return existing;
  };

  private readonly openDottedTable: OpenTable = (parent, name, at) => {
    const table = this.openTable(parent, name, at);
    if (this.declaredTables.has(table)) throw this.refusal("dotted key redefines a table", at);
    this.dottedTablesOfSection.add(table);
    return table;
  };

  private keyValue(holder: Section, openDotted: OpenTable): void {
    const at = this.position;
    const path = this.keyPath();
    if (this.peek() !== "=") throw this.refusal("expected '=' after a key");
    this.position += 1;
    this.skip(isInlineWhitespace);
    const value = this.value(this.deeper(holder.depth, path.tables.length, at));
    const table = path.tables.reduce((parent, name) => openDotted(parent, name, at), holder.table);
    if (table.has(path.name)) throw this.refusal("key redefined", at);
    table.set(path.name, value);
  }

  private keyPath(): KeyPath {
    const tables: string[] = [];
    let name = this.keyPart();
    this.skip(isInlineWhitespace);
    while (this.peek() === ".") {
      this.position += 1;
      this.skip(isInlineWhitespace);
      tables.push(name);
      name = this.keyPart();
      this.skip(isInlineWhitespace);
    }
    return { tables, name };
  }

  private keyPart(): string {
    const char = this.peek();
    if (char === '"') return this.basicString('"');
    if (char === "'") return this.literalString("'");
    const bare = this.run(BARE_KEY_CHAR);
    if (bare === "") throw this.refusal("invalid key");
    return bare;
  }

  private value(depth: number): Value {
    const char = this.peek();
    if (char === '"')
      return this.basicString(this.text.startsWith('"""', this.position) ? '"""' : '"');
    if (char === "'")
      return this.literalString(this.text.startsWith("'''", this.position) ? "'''" : "'");
    if (char === "[") return this.array(depth);
    if (char === "{") return this.inlineTable(depth);
    return this.scalar();
  }

  private array(depth: number): Value[] {
    const itemDepth = this.deeper(depth, 1, this.position);
    const items: Value[] = [];
    this.position += 1;
    this.skipArrayFiller();
    while (this.peek() !== "]") {
      items.push(this.value(itemDepth));
      this.skipArrayFiller();
      if (this.peek() === ",") {
        this.position += 1;
        this.skipArrayFiller();
      } else if (this.peek() !== "]") {
        throw this.refusal("unclosed array");
      }
    }
    this.position += 1;
    return items;
  }

  private inlineTable(depth: number): Table {
    const holder: Section = { table: new Map(), depth: this.deeper(depth, 1, this.position) };
    this.position += 1;
    this.skip(isInlineWhitespace);
    while (this.peek() !== "}") {
      this.keyValue(holder, this.openTable);
      this.skip(isInlineWhitespace);
      if (this.peek() === ",") {
        this.position += 1;
        this.skip(isInlineWhitespace);
        if (this.peek() === "}") throw this.refusal("comma before the end of an inline table");
      } else if (this.peek() !== "}") {
        throw this.refusal("unclosed inline table");
      }
    }
    this.position += 1;
    this.inlineTables.add(holder.table);
    return holder.table;
  }

  private scalar(): Value {
    const at = this.position;
    const token = this.dateTimeToken(this.run(SCALAR_CHAR));
    if (token === "true") return true;
    if (token === "false") return false;
    if (INTEGER.test(token)) return this.integer(token, at);
    if (FLOAT.test(token)) return Number(token.replaceAll("_", ""));
    const special = SPECIAL_FLOATS.get(token);
    if (special !== undefined) return special;
    if (isDateOrTime(token)) return token;
    throw this.refusal("unsupported value", at);
  }

  private dateTimeToken(date: string): string {
    if (!LOCAL_DATE.test(date) || this.peek() !== " ") return date;
    const afterDate = this.position;
    this.position += 1;
    const time = this.run(SCALAR_CHAR);
    if (TIME_AFTER_DATE.test(time)) return `${date} ${time}`;
    this.position = afterDate;
    return date;
  }

  private integer(token: string, at: number): number {
    const value = Number(token.replaceAll("_", ""));
    if (!Number.isSafeInteger(value)) throw this.refusal("integer outside the exact range", at);
    return value === 0 ? 0 : value;
  }

  private basicString(quote: BasicQuote): string {
    const at = this.position;
    const multiline = quote === '"""';
    this.openString(quote);
    const parts: string[] = [];
    let plainFrom = this.position;
    while (!this.text.startsWith(quote, this.position)) {
      const char = this.peek();
      if (char === "") throw this.refusal("unterminated string", at);
      if (char === "\\") {
        parts.push(this.text.slice(plainFrom, this.position), this.escape(multiline));
        plainFrom = this.position;
      } else if (isControl(char) && !(multiline && char === "\n")) {
        throw this.refusal("control character in a string");
      } else {
        this.position += 1;
      }
    }
    parts.push(this.text.slice(plainFrom, this.position));
    return parts.join("") + this.closeString(quote);
  }

  private literalString(quote: LiteralQuote): string {
    const at = this.position;
    const multiline = quote === "'''";
    this.openString(quote);
    const end = this.text.indexOf(quote, this.position);
    if (end === -1) throw this.refusal("unterminated string", at);
    const text = this.text.slice(this.position, end);
    for (const char of text) {
      if (isControl(char) && !(multiline && char === "\n")) {
        throw this.refusal("control character in a string", at);
      }
    }
    this.position = end;
    return text + this.closeString(quote);
  }

  private openString(quote: BasicQuote | LiteralQuote): void {
    this.position += quote.length;
    if (quote.length > 1 && this.peek() === "\n") this.position += 1;
  }

  private closeString(quote: BasicQuote | LiteralQuote): string {
    this.position += quote.length;
    if (quote.length === 1) return "";
    const quoteChar = quote.charAt(0);
    let contentQuotes = "";
    while (contentQuotes.length < MAX_QUOTES_AFTER_MULTILINE_CLOSE && this.peek() === quoteChar) {
      contentQuotes += quoteChar;
      this.position += 1;
    }
    return contentQuotes;
  }

  private escape(multiline: boolean): string {
    const at = this.position;
    const escaped = this.text.charAt(at + 1);
    this.position += 2;
    if (multiline && isWhitespaceOrNewline(escaped)) {
      if (escaped !== "\n") {
        this.skip(isInlineWhitespace);
        if (this.peek() !== "\n") throw this.refusal("invalid escape", at);
      }
      this.skip(isWhitespaceOrNewline);
      return "";
    }
    if (escaped === "u") return this.unicodeEscape(SHORT_UNICODE_ESCAPE_DIGITS, at);
    if (escaped === "U") return this.unicodeEscape(LONG_UNICODE_ESCAPE_DIGITS, at);
    const replacement = BASIC_ESCAPES.get(escaped);
    if (replacement === undefined) throw this.refusal("invalid escape", at);
    return replacement;
  }

  private unicodeEscape(digitCount: number, at: number): string {
    const digits = this.text.slice(this.position, this.position + digitCount);
    const codePoint = Number.parseInt(digits, 16);
    const isScalarValue =
      codePoint <= LARGEST_CODE_POINT &&
      (codePoint < FIRST_SURROGATE || codePoint > LAST_SURROGATE);
    if (digits.length !== digitCount || !HEX_DIGITS.test(digits) || !isScalarValue) {
      throw this.refusal("invalid unicode escape", at);
    }
    this.position += digitCount;
    return String.fromCodePoint(codePoint);
  }

  private skipArrayFiller(): void {
    this.skip(isWhitespaceOrNewline);
    while (this.peek() === "#") {
      this.skipComment();
      this.skip(isWhitespaceOrNewline);
    }
  }

  private skipComment(): void {
    if (this.peek() !== "#") return;
    this.position += 1;
    while (this.peek() !== "" && this.peek() !== "\n") {
      if (isControl(this.peek())) throw this.refusal("control character in a comment");
      this.position += 1;
    }
  }

  private skip(isSkipped: (char: string) => boolean): void {
    while (isSkipped(this.peek())) this.position += 1;
  }

  private run(charOfRun: RegExp): string {
    const start = this.position;
    while (charOfRun.test(this.peek())) this.position += 1;
    return this.text.slice(start, this.position);
  }

  private peek(): string {
    return this.text.charAt(this.position);
  }

  private deeper(depth: number, levels: number, at: number): number {
    if (depth + levels > MAX_NESTING_DEPTH) throw new TomlNestingRefusal(lineOf(this.text, at));
    return depth + levels;
  }

  private refusal(reason: string, at: number = this.position): TomlRefusal {
    return new TomlRefusal(reason, lineOf(this.text, at));
  }
}
