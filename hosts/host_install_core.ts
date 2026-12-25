import { createHash } from "node:crypto";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { isWithin } from "../skills/agentic-team-flow/scripts/paths.ts";

export const FLOW_SKILL = "agentic-team-flow";
export const AGENT_ID_PREFIX = "agentic-team:";
export const AGENT_FILE_PREFIX = "agentic-team-";
export const MANIFEST_NAME = ".agentic-team-install.json";
export const BUNDLED_DIR = "bundled";
export const SKILL_FILE = "SKILL.md";
export const TEXT_SUFFIX = ".md";
export const SKIPPED_SOURCE_DIRS: ReadonlySet<string> = new Set([
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "compiled",
  "node_modules",
]);
export const INSTALLED_FILE_MODE = 0o644;
export const EXIT_OK = 0;
export const EXIT_CONFLICT = 1;
export const EXIT_ENVIRONMENT = 2;

export const PLUGIN_ROOT = `\${CLAUDE_PLUGIN_ROOT}`;
const SKILL_PATH_PATTERN = /\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/([a-z0-9][a-z0-9-]*)/g;
const AFTER_LINE_FEED = /(?<=\n)/;
const LINE_BREAKS_AT_END = /[\r\n]+$/;
const UNSAFE_HOME_CHARACTERS: ReadonlySet<string> = new Set(['"', "\\"]);
const FIRST_PRINTABLE_CODE = 0x20;
const DELETE_CODE = 0x7f;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const FILES_RULE = "files must map absolute paths to sha256 hex digests";
const JSON_INDENT = 2;
const PARENT_SEGMENT = "..";
const CURRENT_SEGMENT = ".";

export interface Host {
  readonly name: string;
  readonly skillsHome: string;
  readonly agentsHome: string;
  readonly agentSuffix: string;
  readonly agentFilePrefix: string;
}

export const HOSTS: ReadonlyMap<string, Host> = new Map([
  [
    "codex",
    {
      name: "codex",
      skillsHome: ".agents/skills",
      agentsHome: ".codex/agents",
      agentSuffix: ".toml",
      agentFilePrefix: AGENT_FILE_PREFIX,
    },
  ],
  [
    "opencode",
    {
      name: "opencode",
      skillsHome: ".config/opencode/skills",
      agentsHome: ".config/opencode/agents",
      agentSuffix: ".md",
      agentFilePrefix: AGENT_ID_PREFIX,
    },
  ],
]);

export class PluginPathError extends Error {
  override name = "PluginPathError";
}

export class ManifestError extends Error {
  override name = "ManifestError";
}

export interface Manifest {
  readonly files: ReadonlyMap<string, string>;
  readonly dirs: readonly string[];
}

export interface InstallPlan {
  readonly writes: ReadonlyMap<string, Uint8Array>;
  readonly deletes: readonly string[];
  readonly conflicts: readonly string[];
  readonly manifest: Manifest;
}

export interface UninstallPlan {
  readonly deletes: readonly string[];
  readonly changed: readonly string[];
}

export function installedSkillDir(skill: string, skillsDir: string): string {
  const flowDir = `${skillsDir}/${FLOW_SKILL}`;
  if (skill === FLOW_SKILL) return flowDir;
  return `${flowDir}/${BUNDLED_DIR}/${skill}`;
}

function hostLine(line: string, skillsDir: string): string {
  const rewritten = line.replace(SKILL_PATH_PATTERN, (_match, skill: string) =>
    installedSkillDir(skill, skillsDir),
  );
  if (rewritten.includes(PLUGIN_ROOT)) {
    throw new PluginPathError(line.replace(LINE_BREAKS_AT_END, ""));
  }
  return rewritten;
}

export function hostText(text: string, skillsDir: string): string {
  return text
    .split(AFTER_LINE_FEED)
    .map((line) => hostLine(line, skillsDir))
    .join("");
}

function isUnsafeHomeCharacter(character: string): boolean {
  const code = character.charCodeAt(0);
  return (
    UNSAFE_HOME_CHARACTERS.has(character) || code < FIRST_PRINTABLE_CODE || code === DELETE_CODE
  );
}

export function holdsUnsafeHomeCharacter(home: string): boolean {
  return [...home].some(isUnsafeHomeCharacter);
}

export function materialize(text: string, host: Host, home: string): string {
  return text.split(`~/${host.skillsHome}/`).join(`${home}/${host.skillsHome}/`);
}

export function installedText(text: string, host: Host, home: string): string {
  return materialize(hostText(text, `~/${host.skillsHome}`), host, home);
}

export function contentSha(content: Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

export function comparePaths(left: string, right: string): number {
  const leftSegments = left.split(sep);
  const rightSegments = right.split(sep);
  for (let index = 0; index < Math.min(leftSegments.length, rightSegments.length); index += 1) {
    const leftSegment = leftSegments[index] ?? "";
    const rightSegment = rightSegments[index] ?? "";
    if (leftSegment !== rightSegment) return leftSegment < rightSegment ? -1 : 1;
  }
  return leftSegments.length - rightSegments.length;
}

function presentSha(present: ReadonlyMap<string, string | null>, path: string): string | null {
  const sha = present.get(path);
  if (sha === undefined) throw new RangeError(`no present state for ${path}`);
  return sha;
}

export function planInstall(
  desired: ReadonlyMap<string, Uint8Array>,
  present: ReadonlyMap<string, string | null>,
  manifest: Manifest | null,
): InstallPlan {
  const owned = manifest?.files ?? new Map<string, string>();
  const desiredShas = new Map([...desired].map(([path, content]) => [path, contentSha(content)]));
  const writes = new Map<string, Uint8Array>();
  const conflicts: string[] = [];
  for (const [path, content] of desired) {
    const current = presentSha(present, path);
    const recorded = owned.get(path);
    if (current === null) writes.set(path, content);
    else if (recorded === undefined)
      conflicts.push(`${path}: exists, not installed by agentic-team`);
    else if (current === desiredShas.get(path)) continue;
    else if (current !== recorded) conflicts.push(`${path}: changed since install`);
    else writes.set(path, content);
  }
  const deletes: string[] = [];
  for (const [path, recorded] of owned) {
    const current = presentSha(present, path);
    if (desired.has(path) || current === null) continue;
    if (current === recorded) deletes.push(path);
    else conflicts.push(`${path}: changed since install`);
  }
  return {
    writes,
    deletes: deletes.sort(comparePaths),
    conflicts: conflicts.sort(),
    manifest: { files: desiredShas, dirs: manifest?.dirs ?? [] },
  };
}

export function interimManifest(previous: Manifest | null, final: Manifest): Manifest {
  return {
    files: new Map([...final.files, ...(previous?.files ?? [])]),
    dirs: final.dirs,
  };
}

export function planUninstall(
  present: ReadonlyMap<string, string | null>,
  manifest: Manifest,
): UninstallPlan {
  const owned = [...manifest.files].sort(([left], [right]) => comparePaths(left, right));
  return {
    deletes: owned
      .filter(([path, recorded]) => presentSha(present, path) === recorded)
      .map(([path]) => path),
    changed: owned
      .filter(([path, recorded]) => ![null, recorded].includes(presentSha(present, path)))
      .map(([path]) => `${path}: changed since install`),
  };
}

export function renderManifest(manifest: Manifest): string {
  const files = Object.fromEntries(
    [...manifest.files].sort(([left], [right]) => compareText(left, right)),
  );
  const data = { dirs: [...manifest.dirs].sort(compareText), files };
  return `${JSON.stringify(data, null, JSON_INDENT)}\n`;
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function normalizedSegments(path: string): string[] {
  return path.split(sep).filter((segment) => segment !== "" && segment !== CURRENT_SEGMENT);
}

export function isCleanAbsolute(text: unknown): text is string {
  return (
    typeof text === "string" &&
    isAbsolute(text) &&
    !normalizedSegments(text).includes(PARENT_SEGMENT)
  );
}

function normalizedAbsolute(path: string): string {
  return `${sep}${normalizedSegments(path).join(sep)}`;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function ownField(data: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(data, key) ? data[key] : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) throw new ManifestError(`not JSON: ${error.message}`);
    throw error;
  }
}

function parseManifestFiles(files: unknown): Map<string, string> {
  if (!isJsonObject(files)) throw new ManifestError(FILES_RULE);
  const parsed = new Map<string, string>();
  for (const [path, sha] of Object.entries(files)) {
    if (!isCleanAbsolute(path) || typeof sha !== "string" || !SHA256_PATTERN.test(sha)) {
      throw new ManifestError(FILES_RULE);
    }
    parsed.set(normalizedAbsolute(path), sha);
  }
  return parsed;
}

export function parseManifest(text: string): Manifest {
  const data = parseJson(text);
  if (!isJsonObject(data)) throw new ManifestError("not a JSON object");
  const files = parseManifestFiles(ownField(data, "files"));
  const dirs = ownField(data, "dirs");
  if (!Array.isArray(dirs) || !dirs.every(isCleanAbsolute)) {
    throw new ManifestError("dirs must list absolute paths");
  }
  return { files, dirs: dirs.map(normalizedAbsolute) };
}

function isStrictlyWithin(child: string, parent: string): boolean {
  return child !== parent && isWithin(child, parent);
}

export function isHostFile(path: string, host: Host, home: string): boolean {
  const flowDir = join(home, installedSkillDir(FLOW_SKILL, host.skillsHome));
  const agentsDir = join(home, host.agentsHome);
  return (
    isStrictlyWithin(path, flowDir) ||
    (dirname(path) === agentsDir && basename(path).startsWith(host.agentFilePrefix))
  );
}

export function foreignManifestPaths(manifest: Manifest, host: Host, home: string): string[] {
  const files = [...manifest.files.keys()].filter((path) => !isHostFile(path, host, home));
  const dirs = manifest.dirs.filter((directory) => !isStrictlyWithin(directory, home));
  return [...files, ...dirs].sort(comparePaths);
}
