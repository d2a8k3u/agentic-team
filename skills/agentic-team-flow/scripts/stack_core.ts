import { posix } from "node:path";
import { decodeUtf8 } from "./text.ts";
import {
  MAX_NESTING_DEPTH,
  parseToml,
  TomlNestingRefusal,
  TomlRefusal,
  type TomlTable,
} from "./toml_subset.ts";

export const MAX_MANIFESTS = 500;
export const MAX_PROSE = 100;
export const MAX_MANIFEST_BYTES = 1_048_576;
export const BEHIND_A_SYMLINK = "behind a symlink";
export const NOT_A_REGULAR_FILE = "not a regular file";
export const OVER_SIZE_LIMIT = "over 1 MB";
export const PATH_NOT_UTF8 = "path not utf-8";
export const UNREADABLE = "unreadable";

export type Kind = "test" | "lint" | "types";

export type Command = {
  readonly kind: Kind;
  readonly cmd: string;
  readonly source: string;
  readonly proven: boolean;
};

export type Manifest = {
  readonly parsed: true;
  readonly path: string;
  readonly ecosystem: string;
  readonly commands: readonly Command[];
};

export type Unparsed = {
  readonly parsed: false;
  readonly path: string;
  readonly reason: string;
};

export type Selection = {
  readonly manifests: readonly string[];
  readonly prose: readonly string[];
  readonly skippedManifests: number;
  readonly skippedProse: number;
};

export type Profile = {
  readonly files: number;
  readonly langs: readonly (readonly [string, number])[];
  readonly manifests: readonly Manifest[];
  readonly unparsed: readonly Unparsed[];
  readonly prose: readonly Command[];
  readonly skippedManifests: number;
  readonly skippedProse: number;
};

type ManifestKind = {
  readonly ecosystem: string;
  readonly commandsOf: (path: string, text: string) => readonly Command[];
};
type KindCommand = { readonly kind: Kind; readonly cmd: string };
type JsonObject = Readonly<Record<string, unknown>>;

const KINDS: readonly Kind[] = ["test", "lint", "types"];
const PROSE_NAMES: ReadonlySet<string> = new Set([
  "AGENTS.md",
  "CLAUDE.md",
  "README.md",
  "CONTRIBUTING.md",
]);
const PYTEST = "pytest";
const DJANGO_TEST = "python manage.py test";
const PYPROJECT_RULES: readonly (KindCommand & { readonly table: string })[] = [
  { table: "tool.pytest.ini_options", kind: "test", cmd: PYTEST },
  { table: "tool.ruff", kind: "lint", cmd: "ruff check ." },
  { table: "tool.mypy", kind: "types", cmd: "mypy ." },
];
const NODE_SCRIPTS: Readonly<Record<Kind, string>> = {
  test: "test",
  lint: "lint",
  types: "typecheck",
};
const NODE_TEST_SCRIPT = "test";
const LOCKFILES: readonly (readonly [string, string])[] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
];
const DEFAULT_PACKAGE_MANAGER = "npm";
const YARN = "yarn";
const GO_COMMANDS: readonly KindCommand[] = [
  { kind: "test", cmd: "go test ./..." },
  { kind: "lint", cmd: "go vet ./..." },
];
const CARGO_COMMANDS: readonly KindCommand[] = [
  { kind: "test", cmd: "cargo test" },
  { kind: "lint", cmd: "cargo clippy" },
];
const CARGO_TABLES: readonly string[] = ["package", "workspace"];
const MAKE_TARGETS: readonly (readonly [Kind, string])[] = [
  ["test", "test"],
  ["lint", "lint"],
];
const PROSE_RUNNERS: readonly string[] = [
  "pytest",
  "python -m",
  "python3 -m",
  "npm",
  "pnpm",
  "yarn",
  "npx",
  "go test",
  "go vet",
  "cargo",
  "make",
  "ruff",
  "mypy",
  "tox",
  "uv run",
];
const TYPES_MARKERS: readonly string[] = ["mypy", "tsc", "typecheck", "pyright"];
const LINT_MARKERS: readonly string[] = ["ruff", "lint", "vet", "clippy", "eslint", "flake8"];
const INLINE_CODE = /`([^`\n]+)`/g;
const TOML_HEADER = /^\s*\[\[?([^\]]+)\]/;
const TOML_KEY_NOISE = /[\s"']/g;
const SETUP_CFG_PYTEST_HEADER = "[tool:pytest]";
const GO_MODULE = /^module\s/;
const SCRIPTS_KEY = "scripts";
const FIRST_LINE = 1;
const NUL_BYTE = 0;
const BINARY_CONTENT = "binary content";
const NOT_UTF8 = "not utf-8";
const NESTING_TOO_DEEP = "nesting too deep";
const NOT_A_JSON_OBJECT = "not a json object";
const NO_MODULE_DIRECTIVE = "no module directive";
const INVALID_UTF8_CODE = "ERR_ENCODING_INVALID_ENCODED_DATA";
const UNPRINTABLE = /[\p{C}\p{Z}]/u;
const NAMED_ESCAPES: ReadonlyMap<string, string> = new Map([
  ["\t", "\\t"],
  ["\n", "\\n"],
  ["\r", "\\r"],
]);
const LARGEST_TWO_DIGIT_CODE = 0xff;
const LARGEST_FOUR_DIGIT_CODE = 0xffff;
const MANIFEST_KINDS: ReadonlyMap<string, ManifestKind> = new Map([
  ["pyproject.toml", { ecosystem: "python", commandsOf: pyprojectCommands }],
  ["setup.cfg", { ecosystem: "python", commandsOf: setupCfgCommands }],
  ["manage.py", { ecosystem: "python", commandsOf: managePyCommands }],
  ["package.json", { ecosystem: "node", commandsOf: packageJsonCommands }],
  ["go.mod", { ecosystem: "go", commandsOf: goModCommands }],
  ["Cargo.toml", { ecosystem: "rust", commandsOf: cargoCommands }],
  ["Makefile", { ecosystem: "make", commandsOf: makefileCommands }],
]);

class MalformedManifest extends Error {}

export function unparsed(path: string, reason: string): Unparsed {
  return { parsed: false, path, reason };
}

export function selectPaths(paths: readonly string[]): Selection {
  const manifests = paths.filter(isManifestPath).toSorted(byDepthThenPath);
  const prose = paths
    .filter((path) => PROSE_NAMES.has(posix.basename(path)))
    .toSorted(byDepthThenPath);
  return {
    manifests: manifests.slice(0, MAX_MANIFESTS),
    prose: prose.slice(0, MAX_PROSE),
    skippedManifests: Math.max(0, manifests.length - MAX_MANIFESTS),
    skippedProse: Math.max(0, prose.length - MAX_PROSE),
  };
}

export function parseManifest(path: string, bytes: Uint8Array): Manifest | Unparsed {
  if (bytes.includes(NUL_BYTE)) return unparsed(path, BINARY_CONTENT);
  const text = strictText(bytes);
  if (text === undefined) return unparsed(path, NOT_UTF8);
  const kind = MANIFEST_KINDS.get(posix.basename(path));
  if (kind === undefined) throw new RangeError(`not a manifest path: ${path}`);
  try {
    return { parsed: true, path, ecosystem: kind.ecosystem, commands: kind.commandsOf(path, text) };
  } catch (error) {
    if (error instanceof MalformedManifest) return unparsed(path, error.message);
    throw error;
  }
}

export function proseCommands(path: string, bytes: Uint8Array): readonly Command[] {
  const lines = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes).split("\n");
  return lines.flatMap((line, index) =>
    Array.from(line.matchAll(INLINE_CODE), (span) => (span[1] ?? "").trim())
      .filter(isRunnerCommand)
      .map((cmd) => ({
        kind: proseKind(cmd),
        cmd,
        source: sourceOf(path, index + 1),
        proven: false,
      })),
  );
}

export function profile(
  paths: readonly string[],
  results: readonly (Manifest | Unparsed)[],
  prose: readonly Command[],
  selection: Selection,
): Profile {
  const tracked = new Set(paths);
  const parsed = results.filter((result) => result.parsed);
  return {
    files: paths.length,
    langs: census(paths),
    manifests: parsed
      .map((manifest) => inContext(manifest, parsed, tracked))
      .toSorted((a, b) => byDepthThenPath(a.path, b.path)),
    unparsed: results
      .filter((result) => !result.parsed)
      .toSorted((a, b) => compareText(a.path, b.path)),
    prose: firstOfEachCommand(prose),
    skippedManifests: selection.skippedManifests,
    skippedProse: selection.skippedProse,
  };
}

export function render(scanned: Profile): readonly string[] {
  const langs = scanned.langs.map(([name, count]) => `${name} ${count}`).join(", ") || "none";
  const hasManifest =
    scanned.manifests.length > 0 || scanned.unparsed.some((entry) => isManifestPath(entry.path));
  const lines = [
    `files ${scanned.files}`,
    `langs ${langs}`,
    ...scanned.manifests.flatMap((manifest) => [
      `manifest ${manifest.path} ${manifest.ecosystem}`,
      ...manifest.commands.map((command) => `  ${command.kind} ${command.cmd} (${command.source})`),
    ]),
    ...(hasManifest ? [] : ["manifests none"]),
    ...scanned.unparsed.map((entry) => `unparsed ${entry.path} ${entry.reason}`),
    ...scanned.prose.map((command) => `prose ${command.cmd} (${command.source}) unverified`),
    ...(scanned.skippedManifests > 0
      ? [`skipped ${scanned.skippedManifests} manifests over ${MAX_MANIFESTS}`]
      : []),
    ...(scanned.skippedProse > 0
      ? [`skipped ${scanned.skippedProse} prose over ${MAX_PROSE}`]
      : []),
  ];
  return lines.map(printable);
}

function isManifestPath(path: string): boolean {
  return MANIFEST_KINDS.has(posix.basename(path));
}

function depthOf(path: string): number {
  return path.split("/").length - 1;
}

function compareText(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function byDepthThenPath(a: string, b: string): number {
  return depthOf(a) - depthOf(b) || compareText(a, b);
}

function sourceOf(path: string, line: number): string {
  return `${path}:${line}`;
}

function firstLine(
  lines: readonly string[],
  matches: (line: string) => boolean,
  start: number = FIRST_LINE,
): number | undefined {
  const index = lines.findIndex((line, at) => at + 1 >= start && matches(line));
  return index === -1 ? undefined : index + 1;
}

function strictText(bytes: Uint8Array): string | undefined {
  try {
    return decodeUtf8(bytes, "strip");
  } catch (error) {
    if (error instanceof TypeError && "code" in error && error.code === INVALID_UTF8_CODE) {
      return undefined;
    }
    throw error;
  }
}

function tomlTables(text: string): TomlTable {
  try {
    return parseToml(text);
  } catch (error) {
    if (error instanceof TomlNestingRefusal) throw new MalformedManifest(NESTING_TOO_DEEP);
    if (error instanceof TomlRefusal) throw new MalformedManifest(`invalid toml: ${error.message}`);
    throw error;
  }
}

function hasTable(data: TomlTable, table: string): boolean {
  let node: unknown = data;
  for (const key of table.split(".")) {
    if (!(node instanceof Map) || !node.has(key)) return false;
    node = node.get(key);
  }
  return node instanceof Map;
}

function tomlTableLine(lines: readonly string[], table: string): number {
  const header = firstLine(lines, (line) => {
    const key = TOML_HEADER.exec(line)?.[1]?.replace(TOML_KEY_NOISE, "");
    return key === table || key?.startsWith(`${table}.`) === true;
  });
  const lastKey = table.slice(table.lastIndexOf(".") + 1);
  return header ?? firstLine(lines, (line) => line.includes(lastKey)) ?? FIRST_LINE;
}

function pyprojectCommands(path: string, text: string): readonly Command[] {
  const data = tomlTables(text);
  const lines = text.split("\n");
  return PYPROJECT_RULES.filter((rule) => hasTable(data, rule.table)).map(
    ({ table, kind, cmd }) => ({
      kind,
      cmd,
      source: sourceOf(path, tomlTableLine(lines, table)),
      proven: true,
    }),
  );
}

function setupCfgCommands(path: string, text: string): readonly Command[] {
  const line = firstLine(text.split("\n"), (candidate) =>
    candidate.startsWith(SETUP_CFG_PYTEST_HEADER),
  );
  if (line === undefined) return [];
  return [{ kind: "test", cmd: PYTEST, source: sourceOf(path, line), proven: true }];
}

function managePyCommands(path: string): readonly Command[] {
  return [{ kind: "test", cmd: DJANGO_TEST, source: sourceOf(path, FIRST_LINE), proven: true }];
}

function nodeCommand(packageManager: string, script: string): string {
  if (script === NODE_TEST_SCRIPT) return `${packageManager} test`;
  if (packageManager === YARN) return `${YARN} ${script}`;
  return `${packageManager} run ${script}`;
}

function nestsDeeperThan(json: string, limit: number): boolean {
  let depth = 0;
  let inString = false;
  for (let index = 0; index < json.length; index += 1) {
    const char = json.charAt(index);
    if (inString) {
      if (char === "\\") index += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
    } else if (char === "[" || char === "{") {
      depth += 1;
      if (depth > limit) return true;
    } else if (char === "]" || char === "}") {
      depth -= 1;
    }
  }
  return false;
}

function jsonValue(text: string): unknown {
  if (nestsDeeperThan(text, MAX_NESTING_DEPTH)) throw new MalformedManifest(NESTING_TOO_DEEP);
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) throw new MalformedManifest(`invalid json: ${error.message}`);
    throw error;
  }
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function jsonKeyPattern(key: string): RegExp {
  return new RegExp(`"${key}"\\s*:`);
}

function packageJsonCommands(path: string, text: string): readonly Command[] {
  const data = jsonValue(text);
  if (!isJsonObject(data)) throw new MalformedManifest(NOT_A_JSON_OBJECT);
  const scripts = Object.hasOwn(data, SCRIPTS_KEY) ? data[SCRIPTS_KEY] : undefined;
  if (!isJsonObject(scripts)) return [];
  const lines = text.split("\n");
  const scriptsKey = jsonKeyPattern(SCRIPTS_KEY);
  const scriptsLine = firstLine(lines, (line) => scriptsKey.test(line)) ?? FIRST_LINE;
  return KINDS.filter((kind) => Object.hasOwn(scripts, NODE_SCRIPTS[kind])).map((kind) => {
    const scriptKey = jsonKeyPattern(NODE_SCRIPTS[kind]);
    const line = firstLine(lines, (candidate) => scriptKey.test(candidate), scriptsLine);
    return {
      kind,
      cmd: nodeCommand(DEFAULT_PACKAGE_MANAGER, NODE_SCRIPTS[kind]),
      source: sourceOf(path, line ?? scriptsLine),
      proven: true,
    };
  });
}

function goModCommands(path: string, text: string): readonly Command[] {
  const line = firstLine(text.split("\n"), (candidate) => GO_MODULE.test(candidate));
  if (line === undefined) throw new MalformedManifest(NO_MODULE_DIRECTIVE);
  const source = sourceOf(path, line);
  return GO_COMMANDS.map(({ kind, cmd }) => ({ kind, cmd, source, proven: true }));
}

function cargoCommands(path: string, text: string): readonly Command[] {
  const data = tomlTables(text);
  const table = CARGO_TABLES.find((candidate) => hasTable(data, candidate));
  if (table === undefined) return [];
  const source = sourceOf(path, tomlTableLine(text.split("\n"), table));
  return CARGO_COMMANDS.map(({ kind, cmd }) => ({ kind, cmd, source, proven: true }));
}

function makefileCommands(path: string, text: string): readonly Command[] {
  const lines = text.split("\n");
  return MAKE_TARGETS.flatMap(([kind, target]) => {
    const line = firstLine(lines, (candidate) => candidate.startsWith(`${target}:`));
    if (line === undefined) return [];
    return [{ kind, cmd: `make ${target}`, source: sourceOf(path, line), proven: true }];
  });
}

function isRunnerCommand(cmd: string): boolean {
  return PROSE_RUNNERS.some((runner) => cmd === runner || cmd.startsWith(`${runner} `));
}

function proseKind(cmd: string): Kind {
  if (TYPES_MARKERS.some((marker) => cmd.includes(marker))) return "types";
  if (LINT_MARKERS.some((marker) => cmd.includes(marker))) return "lint";
  return "test";
}

function packageManager(directory: string, tracked: ReadonlySet<string>): string {
  const lockfile = LOCKFILES.find(([name]) => tracked.has(posix.join(directory, name)));
  return lockfile?.[1] ?? DEFAULT_PACKAGE_MANAGER;
}

function hasPytestConfig(directory: string, manifests: readonly Manifest[]): boolean {
  return manifests.some(
    (manifest) =>
      posix.dirname(manifest.path) === directory &&
      manifest.commands.some((command) => command.cmd === PYTEST),
  );
}

function inContext(
  manifest: Manifest,
  manifests: readonly Manifest[],
  tracked: ReadonlySet<string>,
): Manifest {
  const name = posix.basename(manifest.path);
  const directory = posix.dirname(manifest.path);
  if (name === "package.json") {
    const manager = packageManager(directory, tracked);
    const commands = manifest.commands.map((command) => ({
      ...command,
      cmd: nodeCommand(manager, NODE_SCRIPTS[command.kind]),
    }));
    return { ...manifest, commands };
  }
  if (name === "manage.py" && hasPytestConfig(directory, manifests)) {
    return { ...manifest, commands: [] };
  }
  return manifest;
}

function extensionOf(path: string): string | undefined {
  const name = posix.basename(path);
  const dot = name.lastIndexOf(".");
  const hasStem = name.slice(0, Math.max(dot, 0)).replaceAll(".", "") !== "";
  return hasStem ? name.slice(dot + 1).toLowerCase() : undefined;
}

function census(paths: readonly string[]): readonly (readonly [string, number])[] {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const extension = extensionOf(path);
    if (extension !== undefined) counts.set(extension, (counts.get(extension) ?? 0) + 1);
  }
  return Array.from(counts).toSorted(
    ([nameA, countA], [nameB, countB]) => countB - countA || compareText(nameA, nameB),
  );
}

function bySource(a: Command, b: Command): number {
  const [pathA, lineA] = sourceParts(a.source);
  const [pathB, lineB] = sourceParts(b.source);
  return byDepthThenPath(pathA, pathB) || lineA - lineB;
}

function sourceParts(source: string): readonly [string, number] {
  const colon = source.lastIndexOf(":");
  return [source.slice(0, colon), Number(source.slice(colon + 1))];
}

function firstOfEachCommand(prose: readonly Command[]): readonly Command[] {
  const first = new Map<string, Command>();
  for (const command of prose.toSorted(bySource)) {
    if (!first.has(command.cmd)) first.set(command.cmd, command);
  }
  return Array.from(first.values());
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

function printable(line: string): string {
  return Array.from(line, (char) =>
    char !== " " && UNPRINTABLE.test(char) ? escaped(char) : char,
  ).join("");
}
