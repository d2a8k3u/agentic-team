import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { test } from "node:test";
import { parseHandoffs, RENAMED_ROLES } from "../skills/agentic-team-flow/scripts/book_core.ts";
import { runNode, tempDir } from "./support.ts";

const REPO_ROOT = dirname(import.meta.dirname);
const AGENTS_DIR = join(REPO_ROOT, "agents");
const BOOK_SCRIPTS_DIR = join(REPO_ROOT, "skills", "agentic-team-flow", "scripts");
const BOOK_SCRIPT = join(BOOK_SCRIPTS_DIR, "book.ts");
const CHECK_AGENTS = join(REPO_ROOT, "ci", "check_agents.ts");
const HANDOFFS = join(REPO_ROOT, "skills", "agentic-team-flow", "references", "handoffs.md");
const GENERATED_DIRS: ReadonlySet<string> = new Set([
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "compiled",
  "node_modules",
]);
const M0_ROLES = [
  "planner",
  "ai-engineer",
  "architect",
  "backend-engineer",
  "code-reviewer",
  "compliance-auditor",
  "cto",
  "database-specialist",
  "design-reviewer",
  "designer",
  "devops",
  "frontend-engineer",
  "implementer",
  "ml-engineer",
  "performance-reviewer",
  "product-analyst",
  "qa-verifier",
  "researcher",
  "security-reviewer",
  "tech-writer",
];
const LEGACY_ROLES = ["analyst", "qa-reviewer", "security-engineer"];
const CLEAN_AUDIT = "critical none · moderate none · minor 0";
const OLD_BOOK_HEADER =
  "# Book — legacy\nSlug s · Branch main · Base abc1234 · Started 2026-10-01\n";
const STALE_NAME =
  /backend-engineer|frontend-engineer|database-specialist|ai-engineer|ml-engineer|implementer|devops|design-reviewer/;
const STALE_SCAN_DIRS = ["agents", "skills"];
const RETIRED_ROLE_MAPPINGS = [[join(BOOK_SCRIPTS_DIR, "book_core.ts"), "RENAMED_ROLES"]] as const;
const MAPPING_END = "}";
const PLANNER_OWNER_LINE = "Owner agent per task:";
const BACKTICKED = /`([^`]+)`/g;
const MATRIX_PSEUDO_TARGETS: ReadonlySet<string> = new Set(["user", "none", "resume", "flow"]);
const GIT_MANAGER_SAFETY_PHRASES = [
  "never `git push`",
  "never `--no-verify`",
  "never commit on main, master, dev, develop or staging",
  "destructive or outward-facing action → Q user, never executed",
  "auto-mode denial → Q user for that case, no workaround",
];
const OLD_ROUTING_TABLE = /^\| Finished/m;
const DETERMINISM_RUNS = 3;

function read(path: string): string {
  return readFileSync(path, "utf8");
}

function roster(): ReadonlySet<string> {
  return new Set(
    readdirSync(AGENTS_DIR)
      .filter((name) => name.endsWith(".md"))
      .map((name) => basename(name, ".md")),
  );
}

function closedWorkOrder(number: number, role: string): string {
  const minute = String(number).padStart(2, "0");
  return [
    `## WO-${number} · 2026-10-01 09:${minute} · dispatcher → ${role} · Legacy work`,
    "- Read: brief.md",
    "- Do: legacy task",
    "- Done when: task done",
    "",
    `## DONE-${number} · 2026-10-01 10:${minute} · ${role} · Legacy done`,
    `- Closes: WO-${number}`,
    `- Result: ${role === "compliance-auditor" ? CLEAN_AUDIT : "task done"}`,
    "- Evidence: legacy.md §1",
    "- Next: none",
  ].join("\n");
}

function pluginFiles(directory: string): string[] {
  const root = join(REPO_ROOT, directory);
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((name) => !name.split(sep).some((part) => GENERATED_DIRS.has(part)))
    .map((name) => join(root, name))
    .filter((path) => statSync(path).isFile())
    .sort();
}

function mappingLines(path: string, name: string): number[] {
  const lines = read(path).split("\n");
  const start = lines.findIndex((line) =>
    new RegExp(`^(?:export const )?${name}\\b.*= \\{$`).test(line),
  );
  const end = lines.findIndex((line, index) => index > start && line.startsWith(MAPPING_END));
  assert.ok(start !== -1 && end !== -1, `no ${name} mapping in ${path}`);
  return Array.from({ length: end - start + 1 }, (_, offset) => start + offset + 1);
}

test("old books resume", () => {
  const names = [...M0_ROLES, ...LEGACY_ROLES];
  const entries = names.map((role, index) => closedWorkOrder(index + 1, role));
  const book = join(tempDir(), "book.md");
  writeFileSync(book, `${OLD_BOOK_HEADER}\n${entries.join("\n\n")}\n`);

  const result = runNode(BOOK_SCRIPT, ["check", book]);

  assert.deepEqual(result, { status: 0, stdout: "ok\n", stderr: "" });
});

test("removed names are renamed", () => {
  const current = roster();
  const removed = M0_ROLES.filter((role) => !current.has(role));

  assert.deepEqual(
    removed.filter((role) => !Object.hasOwn(RENAMED_ROLES, role)),
    [],
  );
});

test("no stale names", () => {
  const allowed = new Set(
    RETIRED_ROLE_MAPPINGS.flatMap(([path, name]) =>
      mappingLines(path, name).map((line) => `${path}:${line}`),
    ),
  );
  const hits = STALE_SCAN_DIRS.flatMap(pluginFiles).flatMap((path) =>
    read(path)
      .split("\n")
      .flatMap((line, index) =>
        STALE_NAME.test(line) && !allowed.has(`${path}:${index + 1}`)
          ? [`${relative(REPO_ROOT, path)}:${index + 1}`]
          : [],
      ),
  );

  assert.deepEqual(hits, []);
});

test("planner owners and matrix targets in roster", () => {
  const planner = read(join(AGENTS_DIR, "planner.md")).split("\n");
  const ownerLines = planner.filter((line) => line.includes(PLANNER_OWNER_LINE));
  const owners = new Set(
    ownerLines.flatMap((line) => [...line.matchAll(BACKTICKED)].map((match) => match[1]!)),
  );
  const { rows, problems } = parseHandoffs(read(HANDOFFS));
  const targets = new Set(rows.flatMap((row) => row.targets));
  const current = roster();

  assert.deepEqual([ownerLines.length, problems], [1, []]);
  assert.notEqual(owners.size, 0);
  assert.deepEqual(
    [...owners].filter((owner) => !current.has(owner)),
    [],
  );
  assert.deepEqual(
    [...targets]
      .filter((target) => !current.has(target) && !MATRIX_PSEUDO_TARGETS.has(target))
      .sort(),
    [],
  );
});

test("git manager safety phrases", () => {
  const charter = read(join(AGENTS_DIR, "git-manager.md"));

  const absent = GIT_MANAGER_SAFETY_PHRASES.filter((phrase) => !charter.includes(phrase));

  assert.deepEqual(absent, []);
});

test("no old routing table", () => {
  const hits = STALE_SCAN_DIRS.flatMap(pluginFiles)
    .filter((path) => OLD_ROUTING_TABLE.test(read(path)))
    .map((path) => relative(REPO_ROOT, path));

  assert.deepEqual(hits, []);
});

test("check agents deterministic", () => {
  const outcomes = new Set(
    Array.from({ length: DETERMINISM_RUNS }, () => JSON.stringify(runNode(CHECK_AGENTS, []))),
  );

  assert.equal(outcomes.size, 1);
});
