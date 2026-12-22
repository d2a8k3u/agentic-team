import { lstatSync, readlinkSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";

const SYMLINK_LOOP = "ELOOP";

type ResolvedLinks = Map<string, string | null>;

interface Walk {
  path: string;
  complete: boolean;
}

export function resolvePath(path: string): string {
  const start = isAbsolute(path) ? sep : process.cwd();
  const resolved = walk(start, path, new Map()).path;
  refuseSymlinkLoop(resolved);
  return resolved;
}

export function isWithin(child: string, parent: string): boolean {
  const childSegments = absoluteSegments(child);
  return absoluteSegments(parent).every((segment, index) => childSegments[index] === segment);
}

export function contained(root: string, rel: string): string | null {
  const resolvedRoot = resolvePath(root);
  const target = resolvePath(isAbsolute(rel) ? rel : `${resolvedRoot}${sep}${rel}`);
  return isWithin(target, resolvedRoot) ? target : null;
}

function walk(start: string, rest: string, resolvedLinks: ResolvedLinks): Walk {
  const components = rest.split(sep);
  let path = start;
  for (const [index, component] of components.entries()) {
    if (component === "" || component === ".") continue;
    if (component === "..") {
      path = dirname(path);
      continue;
    }
    const candidate = join(path, component);
    if (!isSymlink(candidate)) {
      path = candidate;
      continue;
    }
    const rawRest = components.slice(index + 1).join(sep);
    const known = resolvedLinks.get(candidate);
    if (known === null) return { path: resolve(candidate, rawRest), complete: false };
    if (known !== undefined) {
      path = known;
      continue;
    }
    resolvedLinks.set(candidate, null);
    const target = readlinkSync(candidate);
    const followed = walk(isAbsolute(target) ? sep : path, target, resolvedLinks);
    if (!followed.complete) return { path: resolve(followed.path, rawRest), complete: false };
    resolvedLinks.set(candidate, followed.path);
    path = followed.path;
  }
  return { path, complete: true };
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch (error) {
    if (isSystemError(error)) return false;
    throw error;
  }
}

function refuseSymlinkLoop(path: string): void {
  try {
    statSync(path);
  } catch (error) {
    if (!isSystemError(error) || error.code === SYMLINK_LOOP) throw error;
  }
}

function isSystemError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "syscall" in error && "code" in error;
}

function absoluteSegments(path: string): string[] {
  if (!isAbsolute(path)) throw new Error(`not an absolute path: ${path}`);
  return path.split(sep).filter((segment) => segment !== "");
}
