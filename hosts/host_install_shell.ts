import { randomBytes } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  fchmodSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
  type Stats,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { CliIo } from "../skills/agentic-team-flow/scripts/cli.ts";
import { isSystemError, resolvePath } from "../skills/agentic-team-flow/scripts/paths.ts";
import { decodeUtf8 } from "../skills/agentic-team-flow/scripts/text.ts";
import {
  AGENT_FILE_PREFIX,
  comparePaths,
  contentSha,
  EXIT_CONFLICT,
  EXIT_ENVIRONMENT,
  EXIT_OK,
  FLOW_SKILL,
  foreignManifestPaths,
  HOSTS,
  type Host,
  holdsUnsafeHomeCharacter,
  INSTALLED_FILE_MODE,
  installedSkillDir,
  installedText,
  interimManifest,
  MANIFEST_NAME,
  type Manifest,
  ManifestError,
  PLUGIN_ROOT,
  PluginPathError,
  parseManifest,
  planInstall,
  planUninstall,
  renderManifest,
  SKILL_FILE,
  SKIPPED_SOURCE_DIRS,
  TEXT_SUFFIX,
} from "./host_install_core.ts";

const TEMP_FILE_MODE = 0o600;
const TEMP_NAME_RANDOM_BYTES = 8;
const MISSING_PATH_CODES: ReadonlySet<string> = new Set(["ENOENT", "ENOTDIR"]);
const FILE_NOT_FOUND = "ENOENT";
const UNINSTALL_FLAG = "--uninstall";
const HELP_FLAGS: ReadonlySet<string> = new Set(["-h", "--help"]);
const PROGRAM = "host_install.ts";
const HOST_CHOICES = [...HOSTS.keys()].sort().join(",");
const USAGE = `usage: ${PROGRAM} [-h] [${UNINSTALL_FLAG}] {${HOST_CHOICES}}`;
const UTF8 = new TextEncoder();

export class InstallEnvironmentError extends Error {
  override name = "InstallEnvironmentError";
}

type InstallArgs =
  | { readonly kind: "run"; readonly host: Host; readonly uninstall: boolean }
  | { readonly kind: "help" }
  | { readonly kind: "invalid"; readonly message: string };

function invalidArgs(message: string): InstallArgs {
  return { kind: "invalid", message };
}

function parseInstallArgs(argv: readonly string[]): InstallArgs {
  if (argv.some((arg) => HELP_FLAGS.has(arg))) return { kind: "help" };
  const options = argv.filter((arg) => arg.startsWith("-"));
  const unknown = options.find((option) => option !== UNINSTALL_FLAG);
  if (unknown !== undefined) return invalidArgs(`unrecognized arguments: ${unknown}`);
  const [name, ...extra] = argv.filter((arg) => !arg.startsWith("-"));
  if (name === undefined) return invalidArgs("the following arguments are required: host");
  if (extra.length > 0) return invalidArgs(`unrecognized arguments: ${extra.join(" ")}`);
  const host = HOSTS.get(name);
  if (host === undefined) {
    return invalidArgs(`argument host: invalid choice: '${name}' (choose from ${HOST_CHOICES})`);
  }
  return { kind: "run", host, uninstall: options.includes(UNINSTALL_FLAG) };
}

function unlessMissing<T>(read: () => T): T | null {
  try {
    return read();
  } catch (error) {
    if (isSystemError(error) && MISSING_PATH_CODES.has(error.code ?? "")) return null;
    throw error;
  }
}

function linkStats(path: string): Stats | null {
  return unlessMissing(() => lstatSync(path));
}

export function isDirectory(path: string): boolean {
  return unlessMissing(() => statSync(path))?.isDirectory() === true;
}

function decodeOrRefuse(bytes: Uint8Array, refusal: string): string {
  try {
    return decodeUtf8(bytes, "keep");
  } catch (error) {
    if (error instanceof TypeError) throw new InstallEnvironmentError(refusal);
    throw error;
  }
}

export function rejectSymlink(repo: string, path: string): void {
  if (linkStats(path)?.isSymbolicLink() === true) {
    throw new InstallEnvironmentError(`${relative(repo, path)}: symlink in source`);
  }
}

export function sourceFiles(repo: string, root: string): string[] {
  const files: string[] = [];
  const dirs: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    const isSkipped =
      SKIPPED_SOURCE_DIRS.has(entry.name) && (entry.isDirectory() || entry.isSymbolicLink());
    if (isSkipped) continue;
    rejectSymlink(repo, path);
    (entry.isDirectory() ? dirs : files).push(path);
  }
  return [...files.sort(), ...dirs.sort().flatMap((dir) => sourceFiles(repo, dir))];
}

export function isGeneratedAgentName(name: string, host: Host): boolean {
  return (
    name.length >= AGENT_FILE_PREFIX.length + host.agentSuffix.length &&
    name.startsWith(AGENT_FILE_PREFIX) &&
    name.endsWith(host.agentSuffix)
  );
}

export function generatedAgents(repo: string, host: Host): string[] {
  const agentsDir = join(repo, "hosts", host.name, "agents");
  rejectSymlink(repo, agentsDir);
  const sources = isDirectory(agentsDir)
    ? readdirSync(agentsDir)
        .filter((name) => isGeneratedAgentName(name, host))
        .sort()
        .map((name) => join(agentsDir, name))
    : [];
  if (sources.length === 0) {
    throw new InstallEnvironmentError(`${relative(repo, agentsDir)}: no generated agent files`);
  }
  for (const source of sources) rejectSymlink(repo, source);
  return sources;
}

function readInstalledText(repo: string, source: string, host: Host, home: string): Uint8Array {
  const relativeSource = relative(repo, source);
  const text = decodeOrRefuse(readFileSync(source), `${relativeSource}: not UTF-8`);
  try {
    return UTF8.encode(installedText(text, host, home));
  } catch (error) {
    if (error instanceof PluginPathError) {
      throw new InstallEnvironmentError(
        `${relativeSource}: ${error.message}: unsupported ${PLUGIN_ROOT} path`,
      );
    }
    throw error;
  }
}

export function installedSkillFiles(repo: string, skillDir: string): string[] {
  const sources = sourceFiles(repo, skillDir);
  if (basename(skillDir) === FLOW_SKILL) return sources;
  const skillFile = join(skillDir, SKILL_FILE);
  return sources.filter((source) => source !== skillFile);
}

export function desiredFiles(repo: string, host: Host, home: string): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const skillsRoot = join(repo, "skills");
  for (const name of readdirSync(skillsRoot).sort()) {
    const skillDir = join(skillsRoot, name);
    rejectSymlink(repo, skillDir);
    if (!isDirectory(skillDir)) continue;
    const targetDir = join(home, installedSkillDir(name, host.skillsHome));
    for (const source of installedSkillFiles(repo, skillDir)) {
      const content =
        extname(source) === TEXT_SUFFIX
          ? readInstalledText(repo, source, host, home)
          : readFileSync(source);
      files.set(join(targetDir, relative(skillDir, source)), content);
    }
  }
  for (const source of generatedAgents(repo, host)) {
    const role = basename(source).slice(AGENT_FILE_PREFIX.length, -host.agentSuffix.length);
    const target = join(home, host.agentsHome, `${host.agentFilePrefix}${role}${host.agentSuffix}`);
    files.set(target, readInstalledText(repo, source, host, home));
  }
  return files;
}

function homeFrom(value: string | undefined): string {
  if (value === undefined || value === "") throw new InstallEnvironmentError("HOME is not set");
  if (!isAbsolute(value)) {
    throw new InstallEnvironmentError(`HOME is not an absolute path: ${JSON.stringify(value)}`);
  }
  checkHomeCharacters(value);
  return resolvePath(value);
}

function checkHomeCharacters(home: string): void {
  if (holdsUnsafeHomeCharacter(home)) {
    throw new InstallEnvironmentError(
      `HOME path holds a quote, backslash or control character: ${JSON.stringify(home)}`,
    );
  }
}

export function checkHome(home: string): void {
  checkHomeCharacters(home);
  if (!isDirectory(home)) throw new InstallEnvironmentError(`${home}: HOME is not a directory`);
}

function isWritableDirectory(path: string): boolean {
  try {
    accessSync(path, constants.W_OK | constants.X_OK);
    return true;
  } catch (error) {
    if (isSystemError(error)) return false;
    throw error;
  }
}

export function dirsToCreate(targetDirs: Iterable<string>): Set<string> {
  const missing = new Set<string>();
  for (const directory of [...targetDirs].sort(comparePaths)) {
    let existing = directory;
    while (unlessMissing(() => statSync(existing)) === null) {
      missing.add(existing);
      existing = dirname(existing);
    }
    if (!isDirectory(existing)) throw new InstallEnvironmentError(`${existing}: not a directory`);
    if (!isWritableDirectory(existing)) {
      throw new InstallEnvironmentError(`${existing}: not writable`);
    }
  }
  return missing;
}

export function fileSha(path: string): string | null {
  if (linkStats(path) === null) return null;
  return contentSha(readFileSync(path));
}

function readManifestBytes(path: string): Uint8Array | null {
  try {
    return readFileSync(path);
  } catch (error) {
    if (isSystemError(error) && error.code === FILE_NOT_FOUND) return null;
    throw error;
  }
}

function parseManifestOrRefuse(path: string, text: string): Manifest {
  try {
    return parseManifest(text);
  } catch (error) {
    if (error instanceof ManifestError) {
      throw new InstallEnvironmentError(`${path}: invalid manifest: ${error.message}`);
    }
    throw error;
  }
}

export function readManifest(path: string, host: Host, home: string): Manifest | null {
  const bytes = readManifestBytes(path);
  if (bytes === null) return null;
  const text = decodeOrRefuse(bytes, `${path}: invalid manifest: not UTF-8`);
  const manifest = parseManifestOrRefuse(path, text);
  const [foreign] = foreignManifestPaths(manifest, host, home);
  if (foreign !== undefined) {
    throw new InstallEnvironmentError(
      `${path}: invalid manifest: ${foreign} is outside the host dirs`,
    );
  }
  return manifest;
}

function writeAll(descriptor: number, content: Uint8Array): void {
  let offset = 0;
  while (offset < content.length) offset += writeSync(descriptor, content, offset);
}

export function writeAtomically(path: string, content: Uint8Array): void {
  const randomPart = randomBytes(TEMP_NAME_RANDOM_BYTES).toString("hex");
  const temp = join(dirname(path), `.${basename(path)}.${randomPart}.tmp`);
  const descriptor = openSync(temp, "wx", TEMP_FILE_MODE);
  try {
    try {
      writeAll(descriptor, content);
      fsyncSync(descriptor);
      fchmodSync(descriptor, INSTALLED_FILE_MODE);
    } finally {
      closeSync(descriptor);
    }
    renameSync(temp, path);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function pathDepth(path: string): number {
  return path.split(sep).filter((segment) => segment !== "").length;
}

export function removeEmptyDirs(dirs: Iterable<string>): void {
  const deepestFirst = [...dirs].sort((left, right) => pathDepth(right) - pathDepth(left));
  for (const directory of deepestFirst) {
    if (linkStats(directory)?.isDirectory() === true && readdirSync(directory).length === 0) {
      rmdirSync(directory);
    }
  }
}

export function manifestPath(host: Host, home: string): string {
  return join(home, installedSkillDir(FLOW_SKILL, host.skillsHome), MANIFEST_NAME);
}

function report(lines: readonly string[], exitCode: number, io: CliIo): number {
  for (const line of lines) io.err(line);
  return exitCode;
}

function install(repo: string, host: Host, home: string, io: CliIo): number {
  const desired = desiredFiles(repo, host, home);
  const manifestFile = manifestPath(host, home);
  const created = dirsToCreate(
    new Set([...[...desired.keys()].map(dirname), dirname(manifestFile)]),
  );
  const manifest = readManifest(manifestFile, host, home);
  const owned = manifest?.files.keys() ?? [];
  const present = new Map(
    [...new Set([...desired.keys(), ...owned])].map((path) => [path, fileSha(path)]),
  );
  const plan = planInstall(desired, present, manifest);
  if (plan.conflicts.length > 0) return report(plan.conflicts, EXIT_CONFLICT, io);

  const final: Manifest = {
    files: plan.manifest.files,
    dirs: [...new Set([...plan.manifest.dirs, ...created])].sort(comparePaths),
  };
  mkdirSync(dirname(manifestFile), { recursive: true });
  writeAtomically(manifestFile, UTF8.encode(renderManifest(interimManifest(manifest, final))));
  for (const [path, content] of plan.writes) {
    mkdirSync(dirname(path), { recursive: true });
    writeAtomically(path, content);
  }
  for (const path of plan.deletes) rmSync(path, { force: true });
  writeAtomically(manifestFile, UTF8.encode(renderManifest(final)));
  io.out(
    `agentic-team installed for ${host.name}: ${plan.writes.size} written, ${plan.deletes.length} removed`,
  );
  return EXIT_OK;
}

function uninstall(host: Host, home: string, io: CliIo): number {
  const manifestFile = manifestPath(host, home);
  const manifest = readManifest(manifestFile, host, home);
  if (manifest === null) {
    io.out(`agentic-team not installed for ${host.name}`);
    return EXIT_OK;
  }
  const present = new Map([...manifest.files.keys()].map((path) => [path, fileSha(path)]));
  const plan = planUninstall(present, manifest);
  if (plan.changed.length > 0) return report(plan.changed, EXIT_CONFLICT, io);

  for (const path of plan.deletes) unlinkSync(path);
  unlinkSync(manifestFile);
  removeEmptyDirs(manifest.dirs);
  io.out(`agentic-team uninstalled for ${host.name}: ${plan.deletes.length} removed`);
  return EXIT_OK;
}

export function main(argv: readonly string[], io: CliIo): number {
  const args = parseInstallArgs(argv);
  if (args.kind === "help") {
    io.out(USAGE);
    return EXIT_OK;
  }
  if (args.kind === "invalid") {
    return report([USAGE, `${PROGRAM}: error: ${args.message}`], EXIT_ENVIRONMENT, io);
  }
  const repo = dirname(dirname(resolvePath(fileURLToPath(import.meta.url))));
  try {
    const home = homeFrom(process.env.HOME);
    checkHome(home);
    return args.uninstall ? uninstall(args.host, home, io) : install(repo, args.host, home, io);
  } catch (error) {
    if (error instanceof InstallEnvironmentError || isSystemError(error)) {
      return report([error.message], EXIT_ENVIRONMENT, io);
    }
    throw error;
  }
}
