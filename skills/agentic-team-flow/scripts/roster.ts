import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadRoles } from "./book_core.ts";
import { decodeUtf8 } from "./text.ts";

export const ROLES_PATH = join(import.meta.dirname, "..", "references", "roles.md");

export function rosterRoles(): ReadonlySet<string> {
  return loadRoles(decodeUtf8(readFileSync(ROLES_PATH), "keep"));
}
