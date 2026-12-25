import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { join, parse } from "node:path";
import { HOSTS } from "../hosts/host_install_core.ts";
import {
  InstallEnvironmentError,
  installedSkillFiles,
  isDirectory,
  isGeneratedAgentName,
  rejectSymlink,
  writeAtomically,
} from "../hosts/host_install_shell.ts";
import { type CliIo, wantsHelp } from "../skills/agentic-team-flow/scripts/cli.ts";
import { isSystemError } from "../skills/agentic-team-flow/scripts/paths.ts";
import { decodeUtf8 } from "../skills/agentic-team-flow/scripts/text.ts";
import {
  AGENTS_DIR,
  CLAUDE_CODE_ONLY_AGENTS,
  MARKDOWN_SUFFIX,
  REPO_ROOT,
  SKILL_FILE,
  SKILLS_DIR,
} from "./check_agents_core.ts";
import {
  adapters,
  drift,
  EXIT_ENVIRONMENT,
  EXIT_OK,
  EXIT_PROBLEMS,
  hostAgentsDir,
  planWrite,
} from "./host_agents_core.ts";

const PROGRAM = "host_agents.ts";
const CHECK_FLAG = "--check";
const OPTION_PREFIX = "-";
const USAGE = `usage: ${PROGRAM} [-h] [${CHECK_FLAG}] [root]`;
const WRITE_PROBE_PREFIX = ".write-probe-";
const UNIVERSAL_NEWLINE = /\r\n?/g;
const LINE_FEED = "\n";
const UTF8 = new TextEncoder();

export class HostAgentsEnvironmentError extends Error {
  override name = "HostAgentsEnvironmentError";
}

type HostAgentsArgs =
  | { readonly kind: "run"; readonly root: string; readonly checkOnly: boolean }
  | { readonly kind: "help" }
  | { readonly kind: "invalid"; readonly message: string };

function parseArgs(argv: readonly string[]): HostAgentsArgs {
  if (wantsHelp(argv)) return { kind: "help" };
  const isOption = (arg: string): boolean => arg.startsWith(OPTION_PREFIX);
  const unknownOptions = argv.filter((arg) => isOption(arg) && arg !== CHECK_FLAG);
  const [root = REPO_ROOT, ...extra] = argv.filter((arg) => !isOption(arg));
  const unrecognized = [...unknownOptions, ...extra];
  if (unrecognized.length > 0) {
    return { kind: "invalid", message: `unrecognized arguments: ${unrecognized.join(" ")}` };
  }
  return { kind: "run", root, checkOnly: argv.includes(CHECK_FLAG) };
}

function readBytes(root: string, relativePath: string): Uint8Array {
  try {
    return readFileSync(join(root, relativePath));
  } catch (error) {
    if (!isSystemError(error)) throw error;
    throw new HostAgentsEnvironmentError(`cannot read ${relativePath} (${error.message})`);
  }
}

function readSource(root: string, relativePath: string): string {
  const bytes = readBytes(root, relativePath);
  try {
    return decodeUtf8(bytes, "keep").replace(UNIVERSAL_NEWLINE, LINE_FEED);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new HostAgentsEnvironmentError(`cannot read ${relativePath} (${error.message})`);
  }
}

function agentTexts(root: string): Map<string, string> {
  const agentsDir = join(root, AGENTS_DIR);
  if (!isDirectory(agentsDir)) {
    throw new HostAgentsEnvironmentError(`no ${AGENTS_DIR}/ directory`);
  }
  const names = readdirSync(agentsDir)
    .filter(
      (name) => name.endsWith(MARKDOWN_SUFFIX) && !CLAUDE_CODE_ONLY_AGENTS.has(parse(name).name),
    )
    .sort();
  if (names.length === 0) throw new HostAgentsEnvironmentError(`${AGENTS_DIR}/ holds no agent`);
  return new Map(
    names.map((name) => [parse(name).name, readSource(root, `${AGENTS_DIR}/${name}`)]),
  );
}

function skillNames(root: string): string[] {
  const skillsRoot = join(root, SKILLS_DIR);
  return isDirectory(skillsRoot) ? readdirSync(skillsRoot).sort() : [];
}

function skillTexts(root: string): Map<string, string> {
  const skillFiles = skillNames(root)
    .map((name): [string, string] => [name, `${SKILLS_DIR}/${name}/${SKILL_FILE}`])
    .filter(([, path]) => existsSync(join(root, path)));
  return new Map(skillFiles.map(([name, path]) => [name, readSource(root, path)]));
}

function skillsWithInstalledFiles(root: string): Set<string> {
  const names = new Set<string>();
  for (const name of skillNames(root)) {
    const skillDir = join(root, SKILLS_DIR, name);
    rejectSymlink(root, skillDir);
    if (isDirectory(skillDir) && installedSkillFiles(root, skillDir).length > 0) names.add(name);
  }
  return names;
}

function presentFiles(root: string): Map<string, Uint8Array> {
  const present = new Map<string, Uint8Array>();
  for (const host of HOSTS.values()) {
    const directory = hostAgentsDir(host);
    if (!isDirectory(join(root, directory))) continue;
    const names = readdirSync(join(root, directory))
      .filter((name) => isGeneratedAgentName(name, host))
      .sort();
    for (const name of names) {
      present.set(`${directory}/${name}`, readFileSync(join(root, directory, name)));
    }
  }
  return present;
}

function prepareOutputDirs(root: string): void {
  for (const host of HOSTS.values()) {
    const directory = hostAgentsDir(host);
    try {
      mkdirSync(join(root, directory), { recursive: true });
      rmdirSync(mkdtempSync(join(root, directory, WRITE_PROBE_PREFIX)));
    } catch (error) {
      if (!isSystemError(error)) throw error;
      throw new HostAgentsEnvironmentError(`cannot write ${directory} (${error.message})`);
    }
  }
}

function report(lines: readonly string[], io: CliIo): number {
  for (const line of lines) io.err(line);
  return EXIT_PROBLEMS;
}

function check(root: string, expected: ReadonlyMap<string, string>, io: CliIo): number {
  const found = drift(expected, presentFiles(root));
  if (found.length > 0) return report(found, io);
  io.out(`ok: ${expected.size} host agent files in sync`);
  return EXIT_OK;
}

function write(root: string, expected: ReadonlyMap<string, string>, io: CliIo): number {
  prepareOutputDirs(root);
  const { changed, stale } = planWrite(expected, presentFiles(root));
  for (const [path, text] of changed) writeAtomically(join(root, path), UTF8.encode(text));
  for (const path of stale) unlinkSync(join(root, path));
  io.out(`ok: ${expected.size} host agent files, ${changed.size} written, ${stale.length} removed`);
  return EXIT_OK;
}

function run(root: string, checkOnly: boolean, io: CliIo): number {
  const generated = adapters(agentTexts(root), skillTexts(root), skillsWithInstalledFiles(root));
  if (generated.problems.length > 0) return report(generated.problems, io);
  return checkOnly ? check(root, generated.files, io) : write(root, generated.files, io);
}

export function main(argv: readonly string[], io: CliIo): number {
  const args = parseArgs(argv);
  if (args.kind === "help") {
    io.out(USAGE);
    return EXIT_OK;
  }
  if (args.kind === "invalid") {
    io.err(USAGE);
    io.err(`${PROGRAM}: error: ${args.message}`);
    return EXIT_ENVIRONMENT;
  }
  try {
    return run(args.root, args.checkOnly, io);
  } catch (error) {
    const isEnvironmentError =
      error instanceof HostAgentsEnvironmentError ||
      error instanceof InstallEnvironmentError ||
      isSystemError(error);
    if (!isEnvironmentError) throw error;
    io.err(error.message);
    return EXIT_ENVIRONMENT;
  }
}
