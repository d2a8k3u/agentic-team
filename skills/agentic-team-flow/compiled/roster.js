import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadRoles } from "./book_core.js";
import { decodeUtf8 } from "./text.js";
export const ROLES_PATH = join(import.meta.dirname, "..", "references", "roles.md");
export function rosterRoles() {
    return loadRoles(decodeUtf8(readFileSync(ROLES_PATH), "keep"));
}
