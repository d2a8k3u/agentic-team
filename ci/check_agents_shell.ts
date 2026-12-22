import {
  closeSync,
  constants,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { join, parse } from "node:path";
import { type CliIo, wantsHelp } from "../skills/agentic-team-flow/scripts/cli.ts";
import { isSystemError } from "../skills/agentic-team-flow/scripts/paths.ts";
import { decodeUtf8 } from "../skills/agentic-team-flow/scripts/text.ts";
import {
  AGENTS_DIR,
  type AgentMeta,
  agentSource,
  BARS_DIR,
  CACHE_DIRS,
  EXIT_NOT_PLUGIN_ROOT,
  EXIT_OK,
  EXIT_PROBLEMS,
  FrontmatterError,
  flowRules,
  HANDOFFS_PATH,
  MARKDOWN_SUFFIX,
  NO_FLOW_RULES,
  parseFrontmatter,
  problems,
  REPO_ROOT,
  ROLES_PATH,
  rosterProblems,
  SKILL_FILE,
  SKILLS_DIR,
  stackTermProblems,
} from "./check_agents_core.ts";

const EXIT_USAGE = 2;
const USAGE = "usage: check_agents.ts [ROOT]";
const NOT_PLUGIN_ROOT = "not a plugin root";
const SYMLINKED_SOURCE = "symlink";
const MISSING_SOURCE = "missing";
const SYMLINK_NOT_FOLLOWED = "ELOOP";
const NOT_A_DIRECTORY_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);
const OPEN_WITHOUT_FOLLOWING_OR_BLOCKING =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const UNIVERSAL_NEWLINE = /\r\n?/g;
const NEWLINE = "\n";

export class NotPluginRootError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotPluginRootError";
  }
}

export function main(argv: readonly string[], io: CliIo): number {
  if (wantsHelp(argv)) {
    io.out(USAGE);
    return EXIT_OK;
  }
  const [root = REPO_ROOT, ...surplus] = argv;
  if (surplus.length > 0) {
    io.err(USAGE);
    return EXIT_USAGE;
  }
  try {
    return report(root, io);
  } catch (error) {
    if (!(error instanceof NotPluginRootError)) throw error;
    io.err(`${NOT_PLUGIN_ROOT}: ${error.message}`);
    return EXIT_NOT_PLUGIN_ROOT;
  }
}

function report(root: string, io: CliIo): number {
  if (!isDirectory(join(root, AGENTS_DIR))) {
    throw new NotPluginRootError(`no ${AGENTS_DIR}/ directory`);
  }
  const agentTexts = new Map(
    agentFileNames(root).map((name) => [parse(name).name, read(root, `${AGENTS_DIR}/${name}`)]),
  );
  const skillTexts = readSkillTexts(root);
  const rules = isDirectory(join(root, SKILLS_DIR))
    ? flowRules(reference(skillTexts, ROLES_PATH), reference(skillTexts, HANDOFFS_PATH))
    : NO_FLOW_RULES;
  const agents = new Map<string, AgentMeta>();
  const found = [...rules.problems];
  for (const [stem, text] of agentTexts) {
    try {
      agents.set(stem, parseFrontmatter(text));
    } catch (error) {
      if (!(error instanceof FrontmatterError)) throw error;
      found.push(`${agentSource(stem)}: ${error.message}`);
    }
  }
  found.push(...problems(agents, skillsPresent(root)));
  found.push(...rosterProblems(agentTexts.keys(), rules.roles));
  const scanned = new Map([
    ...Array.from(agentTexts, ([stem, text]): [string, string] => [agentSource(stem), text]),
    ...skillTexts,
  ]);
  found.push(...stackTermProblems(scanned));
  if (found.length > 0) {
    for (const problem of found.sort()) io.err(problem);
    return EXIT_PROBLEMS;
  }
  const skillRefs = [...agents.values()].reduce((total, meta) => total + meta.skills.length, 0);
  io.out(`ok: ${agents.size} agents, ${skillRefs} skill refs, ${rules.handoffRows} handoff rows`);
  return EXIT_OK;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch (error) {
    if (isSystemError(error) && NOT_A_DIRECTORY_CODES.has(error.code ?? "")) return false;
    throw error;
  }
}

function listDirectory<T>(relative: string, list: () => T): T {
  try {
    return list();
  } catch (error) {
    if (!isSystemError(error)) throw error;
    throw new NotPluginRootError(`cannot read ${relative} (${error.message})`);
  }
}

function agentFileNames(root: string): string[] {
  return listDirectory(AGENTS_DIR, () => readdirSync(join(root, AGENTS_DIR)))
    .filter((name) => name.endsWith(MARKDOWN_SUFFIX))
    .sort();
}

function isScanned(relative: string): boolean {
  const inCache = relative.split("/").some((part) => CACHE_DIRS.has(part));
  return !inCache && relative !== BARS_DIR && !relative.startsWith(`${BARS_DIR}/`);
}

function markdownTree(root: string, relative: string): string[] {
  const entries = listDirectory(relative, () =>
    readdirSync(join(root, relative), { withFileTypes: true }),
  );
  return entries.flatMap((entry) => {
    const path = `${relative}/${entry.name}`;
    if (!isScanned(path)) return [];
    const nested = entry.isDirectory() ? markdownTree(root, path) : [];
    return entry.name.endsWith(MARKDOWN_SUFFIX) ? [path, ...nested] : nested;
  });
}

function readSkillTexts(root: string): Map<string, string> {
  if (!isDirectory(join(root, SKILLS_DIR))) return new Map();
  return new Map(markdownTree(root, SKILLS_DIR).map((path) => [path, read(root, path)]));
}

function reference(texts: ReadonlyMap<string, string>, relative: string): string {
  const text = texts.get(relative);
  if (text === undefined) {
    throw new NotPluginRootError(`cannot read ${relative} (${MISSING_SOURCE})`);
  }
  return text;
}

function skillsPresent(root: string): ReadonlySet<string> {
  const skills = join(root, SKILLS_DIR);
  if (!isDirectory(skills)) return new Set();
  const names = listDirectory(SKILLS_DIR, () => readdirSync(skills));
  return new Set(names.filter((name) => existsSync(join(skills, name, SKILL_FILE))));
}

function read(root: string, relative: string): string {
  let bytes: Buffer;
  try {
    bytes = readWithoutFollowing(join(root, relative));
  } catch (error) {
    if (!isSystemError(error)) throw error;
    const reason = error.code === SYMLINK_NOT_FOLLOWED ? SYMLINKED_SOURCE : error.message;
    throw new NotPluginRootError(`cannot read ${relative} (${reason})`);
  }
  try {
    return decodeUtf8(bytes, "keep").replace(UNIVERSAL_NEWLINE, NEWLINE);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new NotPluginRootError(`cannot read ${relative} (${error.message})`);
  }
}

function readWithoutFollowing(path: string): Buffer {
  const descriptor = openSync(path, OPEN_WITHOUT_FOLLOWING_OR_BLOCKING);
  try {
    return readFileSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}
