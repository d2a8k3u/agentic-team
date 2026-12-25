import { lstatSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { readSmallFile, replaceFile } from "./atomic_file.ts";
import { type CliIo, runCli } from "./cli.ts";
import { isSystemError } from "./paths.ts";
import { STATUS_LINE_SHIM, shimRefusal, shimSource, USAGE_MAX_BYTES } from "./usage_core.ts";

type NotWrittenReason = string;

const PLUGIN_NAME = "agentic-team";
const NOT_WRITTEN = `${PLUGIN_NAME}: status line shim not written: `;
const SHIM_CURRENT_EXIT = 0;
const NOT_WRITTEN_EXIT = 2;
const DATA_DIR_ENV = "CLAUDE_PLUGIN_DATA";
const PROJECT_DIR_ENV = "CLAUDE_PROJECT_DIR";
const GIT_ENTRY = ".git";
const STATUS_LINE_SCRIPT = join("scripts", "statusline.ts");
const DATA_DIR_MODE = 0o700;

function main(_argv: readonly string[], io: CliIo): number {
  const reason = systemCodeOr(() =>
    installShim(process.env[DATA_DIR_ENV], process.env[PROJECT_DIR_ENV]),
  );
  if (reason === null) return SHIM_CURRENT_EXIT;
  io.err(`${NOT_WRITTEN}${reason}`);
  return NOT_WRITTEN_EXIT;
}

function systemCodeOr(install: () => NotWrittenReason | null): NotWrittenReason | null {
  try {
    return install();
  } catch (error) {
    if (!isSystemError(error) || error.code === undefined) throw error;
    return error.code;
  }
}

function installShim(
  dataDir: string | undefined,
  projectDir: string | undefined,
): NotWrittenReason | null {
  if (!isAbsoluteDir(dataDir)) return envRefusal(DATA_DIR_ENV, dataDir);
  if (!isAbsoluteDir(projectDir)) return envRefusal(PROJECT_DIR_ENV, projectDir);
  const skillDir = realpathSync.native(dirname(import.meta.dirname));
  const refusal = shimRefusal(
    skillDir,
    realpathSync.native(projectDir),
    isInLinkedWorktree(skillDir),
  );
  const shim = join(dataDir, STATUS_LINE_SHIM);
  if (refusal !== null) {
    rmSync(shim, { force: true });
    return refusal;
  }
  const source = shimSource(pathToFileURL(join(skillDir, STATUS_LINE_SCRIPT)).href, skillDir);
  if (holdsSource(shim, source)) return null;
  mkdirSync(dataDir, { recursive: true, mode: DATA_DIR_MODE });
  replaceFile(shim, source);
  return null;
}

function holdsSource(shim: string, source: string): boolean {
  const existing = readSmallFile(shim, USAGE_MAX_BYTES);
  return existing.kind === "read" && existing.bytes.equals(Buffer.from(source));
}

function isAbsoluteDir(dir: string | undefined): dir is string {
  return dir !== undefined && isAbsolute(dir);
}

function envRefusal(name: string, dir: string | undefined): NotWrittenReason {
  return dir ? `${name} not absolute` : `${name} unset`;
}

function isInLinkedWorktree(skillDir: string): boolean {
  return selfAndAncestors(skillDir).some(holdsGitFile);
}

function selfAndAncestors(dir: string): string[] {
  const parent = dirname(dir);
  return parent === dir ? [dir] : [dir, ...selfAndAncestors(parent)];
}

function holdsGitFile(dir: string): boolean {
  return lstatSync(join(dir, GIT_ENTRY), { throwIfNoEntry: false })?.isFile() === true;
}

runCli(main);
