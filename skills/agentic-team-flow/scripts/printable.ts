const UNPRINTABLE = /[\p{C}\p{Z}]/u;
const NAMED_ESCAPES: ReadonlyMap<string, string> = new Map([
  ["\t", "\\t"],
  ["\n", "\\n"],
  ["\r", "\\r"],
]);
const LARGEST_TWO_DIGIT_CODE = 0xff;
const LARGEST_FOUR_DIGIT_CODE = 0xffff;

export function printable(line: string): string {
  return Array.from(line, (char) =>
    char !== " " && UNPRINTABLE.test(char) ? escaped(char) : char,
  ).join("");
}

function escaped(char: string): string {
  const named = NAMED_ESCAPES.get(char);
  if (named !== undefined) return named;
  const code = char.codePointAt(0) ?? 0;
  const hex = code.toString(16);
  if (code <= LARGEST_TWO_DIGIT_CODE) return `\\x${hex.padStart(2, "0")}`;
  if (code <= LARGEST_FOUR_DIGIT_CODE) return `\\u${hex.padStart(4, "0")}`;
  return `\\U${hex.padStart(8, "0")}`;
}
