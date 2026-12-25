import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { FLOW_SKILL, HOSTS, installedSkillDir, PLUGIN_ROOT } from "../hosts/host_install_core.ts";

const REPO_ROOT = dirname(import.meta.dirname);
const FLOW_SKILL_DIR = join(REPO_ROOT, "skills", FLOW_SKILL);
const SKILL_MD = join(FLOW_SKILL_DIR, "SKILL.md");
const DRIVER = join(REPO_ROOT, "workflows", "team-flow.js");
const DOCUMENTED_PATHSPECS = [
  `skills/${FLOW_SKILL}/SKILL.md`,
  `skills/${FLOW_SKILL}/references/*.md`,
  "agents/*.md",
  "hosts/*/agents/*",
  "README.md",
  "docs/*.md",
];
const RUN_RULES_SOURCE = "workflows/team-flow.js RUN_RULES";
const SCRIPTS_SHORTHAND = /`\{s\}` = `([^`]+)`/;
const SKILL_PLACEHOLDER = "{skill}";
const SCRIPTS_PLACEHOLDER = "{s}";
const FENCE = /^\s*```/;
const BACKTICKED = /`([^`\n]+)`/g;
const SCRIPT_TOKEN = /^\S*\/[\w.-]+\.(?:[cm]?[jt]s|py)$/;
const NODE_SCRIPT_SUFFIX = /\.[cm]?[jt]s$/;
const RUNNERS: ReadonlySet<string> = new Set(["node", "npm"]);
const PYTHON = "python3";

type Command = { readonly source: string; readonly text: string };

function read(path: string): string {
  return readFileSync(path, "utf8");
}

function trackedFiles(pathspecs: readonly string[]): string[] {
  return execFileSync("git", ["-C", REPO_ROOT, "ls-files", "--", ...pathspecs], {
    encoding: "utf8",
  })
    .split("\n")
    .filter((line) => line !== "");
}

function scriptsShorthand(): string {
  const definition = SCRIPTS_SHORTHAND.exec(read(SKILL_MD))?.[1];
  assert.ok(definition !== undefined, "SKILL.md defines no {s}");
  return definition;
}

function runRules(): string {
  const rules = /^const RUN_RULES = "((?:[^"\\]|\\.)*)"$/m.exec(read(DRIVER))?.[1];
  assert.ok(rules !== undefined, "driver has no RUN_RULES string");
  return rules;
}

function installedPrefixes(): readonly string[] {
  return [...HOSTS.values()].map((host) => installedSkillDir(FLOW_SKILL, `~/${host.skillsHome}`));
}

function resolvedPlaceholders(text: string, shorthand: string): string {
  const expanded = text.replaceAll(SCRIPTS_PLACEHOLDER, shorthand);
  return installedPrefixes()
    .reduce((current, prefix) => current.replaceAll(prefix, FLOW_SKILL_DIR), expanded)
    .replaceAll(`${PLUGIN_ROOT}/`, `${REPO_ROOT}/`)
    .replaceAll(SKILL_PLACEHOLDER, FLOW_SKILL_DIR);
}

function snippets(text: string): { readonly line: number; readonly text: string }[] {
  let fenced = false;
  return text.split("\n").flatMap((line, index) => {
    if (FENCE.test(line)) {
      fenced = !fenced;
      return [];
    }
    if (fenced) return [{ line: index + 1, text: line.trim() }];
    return [...line.matchAll(BACKTICKED)].map((match) => ({ line: index + 1, text: match[1]! }));
  });
}

function documentedCommands(): Command[] {
  const shorthand = scriptsShorthand();
  const documents = trackedFiles(DOCUMENTED_PATHSPECS).map((path) => ({
    source: path,
    text: read(join(REPO_ROOT, path)),
  }));
  return [...documents, { source: RUN_RULES_SOURCE, text: runRules() }]
    .flatMap((document) =>
      snippets(document.text).map((snippet) => ({
        source: `${document.source}:${snippet.line}`,
        text: resolvedPlaceholders(snippet.text, shorthand),
      })),
    )
    .filter((command) => command.text.split(/\s+/).some((token) => SCRIPT_TOKEN.test(token)));
}

function commandProblems(command: Command): string[] {
  const [runner = "", ...args] = command.text.split(/\s+/);
  const scripts = args.filter((token) => SCRIPT_TOKEN.test(token));
  return [
    ...(RUNNERS.has(runner) ? [] : [`runs ${runner || "nothing"}, not node`]),
    ...scripts.flatMap((script) => {
      const path = resolve(REPO_ROOT, script);
      const shown = relative(REPO_ROOT, path);
      return [
        ...(NODE_SCRIPT_SUFFIX.test(script) ? [] : [`${shown} is no node script`]),
        ...(existsSync(path) ? [] : [`${shown} does not exist`]),
      ];
    }),
  ].map((problem) => `${command.source}: ${problem}`);
}

test("every documented command runs node on an existing file", () => {
  const commands = documentedCommands();
  const pythonMentions = trackedFiles(DOCUMENTED_PATHSPECS)
    .filter((path) => read(join(REPO_ROOT, path)).includes(PYTHON))
    .concat(runRules().includes(PYTHON) ? [RUN_RULES_SOURCE] : []);

  assert.ok(commands.some((command) => command.source.startsWith(RUN_RULES_SOURCE)));
  assert.deepEqual(commands.flatMap(commandProblems), []);
  assert.deepEqual(pythonMentions, []);
});
