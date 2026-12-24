import { lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { readSmallFile, replaceFile } from "./atomic_file.ts";
import { isSystemError } from "./paths.ts";

export type FolderKind = "absent" | "directory" | "foreign";

export const IGNORE_NAME = ".gitignore";

const IGNORE_EVERYTHING = "*\n";
const OWN_FOLDER_MODE = 0o700;
const EXISTS_CODE = "EEXIST";

export function folderKind(path: string): FolderKind {
  const status = lstatSync(path, { throwIfNoEntry: false });
  if (status === undefined) return "absent";
  return status.isDirectory() ? "directory" : "foreign";
}

export function makeFolder(path: string): void {
  try {
    mkdirSync(path, { mode: OWN_FOLDER_MODE });
  } catch (error) {
    if (!isSystemError(error) || error.code !== EXISTS_CODE) throw error;
  }
}

export function ignoreEverything(folder: string): void {
  const ignoreFile = join(folder, IGNORE_NAME);
  if (!holdsText(ignoreFile, IGNORE_EVERYTHING)) replaceFile(ignoreFile, IGNORE_EVERYTHING);
}

function holdsText(path: string, text: string): boolean {
  const file = readSmallFile(path, Buffer.byteLength(text, "utf8"));
  return file.kind === "read" && file.bytes.equals(Buffer.from(text, "utf8"));
}
