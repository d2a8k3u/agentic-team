import { spawnSync } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { type CliIo, wantsHelp } from "./cli.ts";
import { resolvePath } from "./paths.ts";
import {
  BEHIND_A_SYMLINK,
  MAX_MANIFEST_BYTES,
  NOT_A_REGULAR_FILE,
  OVER_SIZE_LIMIT,
  PATH_NOT_UTF8,
  type Profile,
  parseManifest,
  profile,
  proseCommands,
  render,
  selectPaths,
  UNREADABLE,
  type Unparsed,
  unparsed,
} from "./stack_core.ts";

export const GIT_TIMEOUT_MS = 30_000;

type Tracked = { readonly paths: readonly string[]; readonly undecodable: ReadonlySet<string> };
type Listing =
  | { readonly listed: true; readonly tracked: Tracked }
  | { readonly listed: false; readonly problem: string };

const EXIT_OK = 0;
const EXIT_USAGE = 2;
const USAGE = "usage: stack.ts ROOT";
const GIT_MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const GIT_PROBLEMS: ReadonlyMap<string, string> = new Map([
  ["ENOENT", "git not found"],
  ["ETIMEDOUT", "git ls-files timed out"],
  ["ENOBUFS", "git ls-files output over 64 MiB"],
]);
const NUL_BYTE = 0;
const OPEN_WITHOUT_FOLLOWING_OR_BLOCKING =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const SYMLINK_NOT_FOLLOWED = "ELOOP";
const READ_CHUNK_BYTES = 65_536;

export function main(
  argv: readonly string[],
  io: CliIo,
  gitTimeoutMs: number = GIT_TIMEOUT_MS,
): number {
  if (wantsHelp(argv)) {
    io.out(USAGE);
    return EXIT_OK;
  }
  const [root, ...surplus] = argv;
  if (root === undefined || surplus.length > 0) {
    io.err(USAGE);
    return EXIT_USAGE;
  }
  const listing = trackedPaths(root, gitTimeoutMs);
  if (!listing.listed) {
    io.err(`error: ${listing.problem}`);
    return EXIT_USAGE;
  }
  for (const line of render(scan(resolvePath(root), listing.tracked))) io.out(line);
  return EXIT_OK;
}

function trackedPaths(root: string, timeoutMs: number): Listing {
  const { error, status, stdout } = spawnSync("git", ["-C", root, "ls-files", "-z"], {
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: timeoutMs,
    maxBuffer: GIT_MAX_OUTPUT_BYTES,
  });
  if (error !== undefined) {
    const problem = GIT_PROBLEMS.get(systemErrorCode(error) ?? "");
    if (problem === undefined) throw error;
    return { listed: false, problem };
  }
  if (status !== 0) return { listed: false, problem: `not a git repository: ${root}` };
  return { listed: true, tracked: decodedPaths(stdout) };
}

function decodedPaths(listing: Buffer): Tracked {
  const paths: string[] = [];
  const undecodable = new Set<string>();
  for (const entry of nulSeparated(listing)) {
    const path = entry.toString("utf8");
    paths.push(path);
    if (!Buffer.from(path, "utf8").equals(entry)) undecodable.add(path);
  }
  return { paths, undecodable };
}

function nulSeparated(listing: Buffer): readonly Buffer[] {
  const entries: Buffer[] = [];
  let start = 0;
  while (start < listing.length) {
    const nul = listing.indexOf(NUL_BYTE, start);
    const end = nul === -1 ? listing.length : nul;
    if (end > start) entries.push(listing.subarray(start, end));
    start = end + 1;
  }
  return entries;
}

function scan(root: string, tracked: Tracked): Profile {
  const selection = selectPaths(tracked.paths);
  const read = (path: string): Uint8Array | Unparsed =>
    tracked.undecodable.has(path) ? unparsed(path, PATH_NOT_UTF8) : readTracked(root, path);
  const manifests = selection.manifests.map((path) => {
    const content = read(path);
    return content instanceof Uint8Array ? parseManifest(path, content) : content;
  });
  const proseReads = selection.prose.map((path) => ({ path, content: read(path) }));
  const unreadProse = proseReads.flatMap(({ content }) =>
    content instanceof Uint8Array ? [] : [content],
  );
  const prose = proseReads.flatMap(({ path, content }) =>
    content instanceof Uint8Array ? proseCommands(path, content) : [],
  );
  return profile(tracked.paths, [...manifests, ...unreadProse], prose, selection);
}

function readTracked(root: string, path: string): Uint8Array | Unparsed {
  if (isBehindSymlink(root, path)) return unparsed(path, BEHIND_A_SYMLINK);
  let descriptor: number;
  try {
    descriptor = openSync(`${root}/${path}`, OPEN_WITHOUT_FOLLOWING_OR_BLOCKING);
  } catch (error) {
    const code = systemErrorCode(error);
    if (code === undefined) throw error;
    return unparsed(path, code === SYMLINK_NOT_FOLLOWED ? NOT_A_REGULAR_FILE : UNREADABLE);
  }
  try {
    if (!fstatSync(descriptor).isFile()) return unparsed(path, NOT_A_REGULAR_FILE);
    const content = readUpTo(descriptor, MAX_MANIFEST_BYTES + 1);
    return content.length > MAX_MANIFEST_BYTES ? unparsed(path, OVER_SIZE_LIMIT) : content;
  } catch (error) {
    if (systemErrorCode(error) === undefined) throw error;
    return unparsed(path, UNREADABLE);
  } finally {
    closeSync(descriptor);
  }
}

function isBehindSymlink(root: string, path: string): boolean {
  let directory = root;
  for (const segment of path.split("/").slice(0, -1)) {
    directory = `${directory}/${segment}`;
    if (isSymlink(directory)) return true;
  }
  return false;
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch (error) {
    if (systemErrorCode(error) === undefined) throw error;
    return false;
  }
}

function readUpTo(descriptor: number, limit: number): Buffer {
  const chunks: Buffer[] = [];
  let total = 0;
  while (total < limit) {
    const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, limit - total));
    const count = readSync(descriptor, chunk, 0, chunk.length, null);
    if (count === 0) break;
    chunks.push(chunk.subarray(0, count));
    total += count;
  }
  return Buffer.concat(chunks);
}

function systemErrorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}
