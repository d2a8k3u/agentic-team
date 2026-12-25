import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { tempDir } from "./support.ts";

const REPO_ROOT = dirname(import.meta.dirname);
const COMPILED_DIR = "skills/agentic-team-flow/compiled";
const TOOL_TIMEOUT_MS = 60_000;
const GIT_GREP_NO_MATCH_EXIT_CODE = 1;
const PRUNED_ROOT_DIRS: ReadonlySet<string> = new Set([".agent-docs", "node_modules"]);
const PYTHON_CACHE_DIR = "__pycache__";
const PYTHON_SUFFIX = ".py";
const PYTHON_SCRIPT_NAME = String.raw`(book|flow|stack|host_install|check_agents|host_agents)\.py`;
const PYTHON_INTERPRETER = "python3";
const SUPPRESSION = "biome[-]ignore|@ts-(ignore|expect-error|nocheck)";
const TSC = join(REPO_ROOT, "node_modules", "typescript", "bin", "tsc");
const BIOME = join(REPO_ROOT, "node_modules", "@biomejs", "biome", "bin", "biome");
const BIOME_PROCESSED_TS_FILE = /^\s*- (.+\.ts)$/;
const ROOT_MANIFEST = "package.json";
const FLOW_SCRIPTS_MANIFEST = "skills/agentic-team-flow/scripts/package.json";
const RUNTIME_DEPENDENCY_KEYS = ["dependencies", "optionalDependencies", "peerDependencies"];

function run(command: string, args: readonly string[]) {
  const result = spawnSync(command, args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: TOOL_TIMEOUT_MS,
  });
  if (result.error) throw result.error;
  return result;
}

function nonEmptyLines(text: string): string[] {
  return text.split("\n").filter((line) => line !== "");
}

function trackedFiles(...pathspecs: string[]): string[] {
  const { status, stdout, stderr } = run("git", ["ls-files", "--", ...pathspecs]);
  assert.equal(status, 0, stderr);
  return nonEmptyLines(stdout);
}

function gitGrep(pattern: string, ...pathspecs: string[]): string[] {
  const { status, stdout, stderr } = run("git", ["grep", "-nE", pattern, "--", ...pathspecs]);
  assert.ok(status === 0 || status === GIT_GREP_NO_MATCH_EXIT_CODE, stderr);
  return nonEmptyLines(stdout);
}

function pythonLeftovers(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (directory === REPO_ROOT && PRUNED_ROOT_DIRS.has(entry.name)) return [];
    const path = join(directory, entry.name);
    const isPython = entry.name === PYTHON_CACHE_DIR || entry.name.endsWith(PYTHON_SUFFIX);
    const found = isPython ? [relative(REPO_ROOT, path)] : [];
    return entry.isDirectory() ? [...found, ...pythonLeftovers(path)] : found;
  });
}

function typedFiles(): ReadonlySet<string> {
  const { status, stdout } = run(process.execPath, [TSC, "-p", "tsconfig.json", "--listFilesOnly"]);
  assert.equal(status, 0, stdout);
  return new Set(nonEmptyLines(stdout).map((path) => relative(REPO_ROOT, path)));
}

function lintedFiles(): ReadonlySet<string> {
  const { stdout, stderr } = run(process.execPath, [
    BIOME,
    "lint",
    "--verbose",
    "--colors=off",
    "--max-diagnostics=none",
    ".",
  ]);
  return new Set(
    nonEmptyLines(`${stdout}\n${stderr}`).flatMap(
      (line) => BIOME_PROCESSED_TS_FILE.exec(line)?.[1] ?? [],
    ),
  );
}

function filesByName(directory: string): Readonly<Record<string, string>> {
  return Object.fromEntries(
    readdirSync(directory).map((name) => [name, readFileSync(join(directory, name), "utf8")]),
  );
}

function manifestAt(path: string): object {
  return JSON.parse(readFileSync(join(REPO_ROOT, path), "utf8"));
}

test("no python file or cache on disk", () => {
  assert.deepEqual(pythonLeftovers(REPO_ROOT), []);
});

test("no python script names in tracked files", () => {
  assert.deepEqual(gitGrep(PYTHON_SCRIPT_NAME, ":!CHANGELOG.md"), []);
});

test("no python3 in tracked runtime text", () => {
  const hits = gitGrep(
    PYTHON_INTERPRETER,
    ":!CHANGELOG.md",
    ":!tests",
    ":!skills/agentic-team-flow/scripts",
  );

  assert.deepEqual(hits, []);
});

test("every tracked ts file is typed and linted", () => {
  const tracked = trackedFiles("*.ts");
  const typed = typedFiles();
  const linted = lintedFiles();

  assert.notDeepEqual(tracked, []);
  assert.deepEqual(
    tracked.filter((path) => !typed.has(path)),
    [],
  );
  assert.deepEqual(
    tracked.filter((path) => !linted.has(path)),
    [],
  );
});

test("compiled hook matches its sources", () => {
  const fresh = tempDir();
  const { status, stdout } = run(process.execPath, [
    TSC,
    "-p",
    "tsconfig.compiled.json",
    "--outDir",
    fresh,
  ]);

  assert.equal(status, 0, stdout);
  assert.deepEqual(
    filesByName(join(REPO_ROOT, COMPILED_DIR)),
    filesByName(fresh),
    "run npm run compile and commit the result",
  );
});

test("no lint or type suppression", () => {
  assert.deepEqual(gitGrep(SUPPRESSION, "*.ts"), []);
});

test("no runtime dependency key", () => {
  const manifests = trackedFiles(ROOT_MANIFEST, `**/${ROOT_MANIFEST}`);
  const declared = manifests.flatMap((path) =>
    RUNTIME_DEPENDENCY_KEYS.filter((key) => Object.hasOwn(manifestAt(path), key)).map(
      (key) => `${path}: ${key}`,
    ),
  );

  assert.deepEqual(
    [ROOT_MANIFEST, FLOW_SCRIPTS_MANIFEST].filter((path) => !manifests.includes(path)),
    [],
  );
  assert.deepEqual(declared, []);
});

test("root manifest keeps the overrides key", () => {
  const manifest = manifestAt(ROOT_MANIFEST);

  assert.ok(Object.hasOwn(manifest, "overrides"));
  assert.deepEqual(Reflect.get(manifest, "overrides"), {});
});
