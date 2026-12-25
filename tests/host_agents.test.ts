import assert from "node:assert/strict";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, join, relative, sep } from "node:path";
import { describe, test } from "node:test";
import {
  type AgentMeta,
  CLAUDE_CODE_ONLY_AGENTS,
  parseFrontmatter,
  toolAvailable,
} from "../ci/check_agents_core.ts";
import { opencodePermissions, renderCodex } from "../ci/host_agents_core.ts";
import { main } from "../ci/host_agents_shell.ts";
import { HOSTS, type Host, installedSkillDir } from "../hosts/host_install_core.ts";
import { desiredFiles } from "../hosts/host_install_shell.ts";
import { parseToml } from "../skills/agentic-team-flow/scripts/toml_subset.ts";
import { memoryIo, runNode, tempDir } from "./support.ts";

const REPO_ROOT = dirname(import.meta.dirname);
const GENERATOR = join(REPO_ROOT, "ci", "host_agents.ts");
const ROLES = readdirSync(join(REPO_ROOT, "agents"))
  .filter((name) => extname(name) === ".md")
  .map((name) => name.slice(0, -".md".length))
  .filter((name) => !CLAUDE_CODE_ONLY_AGENTS.has(name))
  .sort();
const GENERATED_FILES = 2 * ROLES.length;
const CODEX_DIR = "hosts/codex/agents";
const OPENCODE_DIR = "hosts/opencode/agents";
const CODEX_SKILLS = "~/.agents/skills";
const OPENCODE_SKILLS = "~/.config/opencode/skills";
const PLUGIN_ROOT_NAME = "CLAUDE_PLUGIN_ROOT";
const PLUGIN_ROOT = `\${${PLUGIN_ROOT_NAME}}`;
const HOST_ACTIONS = [
  "read",
  "edit",
  "glob",
  "grep",
  "shell",
  "subagent",
  "skill",
  "question",
  "webfetch",
  "websearch",
  "generate_image",
  "execute",
];
const SINGLE_TOOL_ACTIONS: ReadonlyMap<string, string> = new Map([
  ["Read", "read"],
  ["Grep", "grep"],
  ["Glob", "glob"],
  ["Bash", "shell"],
  ["WebFetch", "webfetch"],
  ["WebSearch", "websearch"],
  ["Skill", "skill"],
  ["Agent", "subagent"],
]);
const EDIT_TOOLS = ["Edit", "Write"];
const MCP_DENY: Rule = ["*_*", "*", "deny"];
const FLOW_DIR_ALLOWS: readonly Rule[] = [
  ["external_directory", "~/.config/opencode/skills/agentic-team-flow/*", "allow"],
];
const PERMISSION_ITEM = /^ {2}- action: "(.*)"\n {4}resource: "(.*)"\n {4}effect: (\w+)$/gm;
const FRONTMATTER_KEY = /^[A-Za-z_][\w-]*(?=:)/gm;
const UNRESOLVED_SEGMENT = /\{[^{}/]*\}/g;
const PATH_TRAILING_PUNCTUATION = /[.,:;]+$/;
const BASE_DIRECTORY_LINE = /^Base directory for this skill: (.+)$/gm;
const BUNDLED_TDD = `${OPENCODE_SKILLS}/agentic-team-flow/bundled/tdd`;
const P95_RUNS = 20;
const P95_RANK = Math.ceil(0.95 * P95_RUNS);
const P95_BUDGET_MS = 1_000;
const READ_AND_EXECUTE_ONLY = 0o500;
const OWNER_ALL = 0o700;
const FIXED_NOW = new Date(2026, 0, 1);
const REGEX_SYNTAX = /[\\^$.*+?()[\]{}|]/g;

type Rule = readonly [string, string, string];
type Outcome = { status: number | null; stdout: string; stderr: string };
type Snapshot = Record<string, Buffer>;

function denied(...actions: string[]): Rule[] {
  return actions.map((action) => [action, "*", "deny"]);
}

function codexFile(root: string, role: string): string {
  return join(root, CODEX_DIR, `agentic-team-${role}.toml`);
}

function opencodeFile(root: string, role: string): string {
  return join(root, OPENCODE_DIR, `agentic-team-${role}.md`);
}

function read(path: string): string {
  return readFileSync(path, "utf8");
}

function agentMeta(role: string): AgentMeta {
  return parseFrontmatter(read(join(REPO_ROOT, "agents", `${role}.md`)));
}

function splitFrontmatter(text: string): [string, string] {
  assert.ok(text.startsWith("---\n"));
  const rest = text.slice("---\n".length);
  const close = rest.indexOf("\n---\n");
  assert.notEqual(close, -1);
  return [rest.slice(0, close), rest.slice(close + "\n---\n".length)];
}

function snapshot(directory: string): Snapshot {
  if (!existsSync(directory)) return {};
  const files: Snapshot = {};
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files[relative(directory, path)] = readFileSync(path);
  }
  return files;
}

function copySources(root: string): string {
  for (const name of ["agents", "skills"]) {
    cpSync(join(REPO_ROOT, name), join(root, name), { recursive: true });
  }
  return root;
}

function baseDirectories(text: string): string[] {
  return Array.from(text.matchAll(BASE_DIRECTORY_LINE), (match) => match[1] ?? "");
}

function linesOf(lines: readonly string[]): string {
  return lines.map((line) => `${line}\n`).join("");
}

function run(...argv: string[]): Outcome {
  const { io, outLines, errLines } = memoryIo(FIXED_NOW);
  const status = main(argv, io);
  return { status, stdout: linesOf(outLines), stderr: linesOf(errLines) };
}

function runCli(...args: string[]): Outcome {
  return runNode(GENERATOR, args);
}

function edit(path: string, old: string, replacement: string): void {
  const text = read(path);
  assert.ok(text.includes(old), `${old} not in ${path}`);
  writeFileSync(
    path,
    text.replace(old, () => replacement),
  );
}

function replaceLine(path: string, linePattern: RegExp, replacement: string): void {
  const text = read(path);
  const multiline = new RegExp(linePattern, "m");
  assert.match(text, multiline);
  writeFileSync(
    path,
    text.replace(multiline, () => replacement),
  );
}

function tree(): string {
  const root = copySources(join(tempDir(), "repo"));
  assert.equal(run(root).status, 0);
  return root;
}

function inSync(files: number): string {
  return `ok: ${files} host agent files in sync\n`;
}

function hostNamed(name: string): Host {
  const host = HOSTS.get(name);
  assert.ok(host !== undefined, name);
  return host;
}

function escapeRegex(text: string): string {
  return text.replace(REGEX_SYNTAX, "\\$&");
}

test("tree is in sync", () => {
  assert.deepEqual(run("--check"), { status: 0, stdout: inSync(GENERATED_FILES), stderr: "" });
});

test("matches committed host files", () => {
  assert.deepEqual(runCli("--check"), { status: 0, stdout: inSync(GENERATED_FILES), stderr: "" });
});

test("body edit is drift naming the file", () => {
  const root = tree();
  appendFileSync(join(root, "agents", "engineer.md"), "One more line.\n");

  const { status, stderr } = run("--check", root);

  assert.equal(status, 1);
  assert.deepEqual(stderr.split("\n").filter(Boolean), [
    "hosts/codex/agents/agentic-team-engineer.toml: differs from agents/engineer.md",
    "hosts/opencode/agents/agentic-team-engineer.md: differs from agents/engineer.md",
  ]);
});

test("deleted generated file is drift", () => {
  const root = tree();
  unlinkSync(codexFile(root, "tech-writer"));

  assert.deepEqual(run("--check", root), {
    status: 1,
    stdout: "",
    stderr: "hosts/codex/agents/agentic-team-tech-writer.toml: missing\n",
  });
});

test("extra generated file is drift", () => {
  const root = tree();
  writeFileSync(opencodeFile(root, "ghost"), "---\n---\nghost\n");

  assert.deepEqual(run("--check", root), {
    status: 1,
    stdout: "",
    stderr: "hosts/opencode/agents/agentic-team-ghost.md: no source role\n",
  });
});

test("write removes file without source role", () => {
  const root = tree();
  const ghost = opencodeFile(root, "ghost");
  writeFileSync(ghost, "---\n---\nghost\n");

  assert.deepEqual(run(root), {
    status: 0,
    stdout: `ok: ${GENERATED_FILES} host agent files, 0 written, 1 removed\n`,
    stderr: "",
  });
  assert.equal(existsSync(ghost), false);
});

test("generation is deterministic", () => {
  const parent = tempDir();
  const roots = ["repo-1", "repo-2"].map((name) => copySources(join(parent, name)));
  const [first = "", second = ""] = roots;

  const firstWrites = roots.map((root) => runCli(root));
  const written = snapshot(join(first, "hosts"));
  const rewrite = runCli(first);
  const checks = [1, 2, 3].map(() => runCli("--check", first));

  assert.deepEqual(
    firstWrites.map((result) => result.stdout),
    roots.map(
      () => `ok: ${GENERATED_FILES} host agent files, ${GENERATED_FILES} written, 0 removed\n`,
    ),
  );
  assert.equal(Object.keys(written).length, GENERATED_FILES);
  assert.deepEqual(snapshot(join(second, "hosts")), written);
  assert.equal(rewrite.stdout, `ok: ${GENERATED_FILES} host agent files, 0 written, 0 removed\n`);
  assert.deepEqual(snapshot(join(first, "hosts")), written);
  assert.deepEqual(
    checks.map((result) => result.stdout),
    checks.map(() => inSync(GENERATED_FILES)),
  );
});

test("one file per role and host", () => {
  for (const host of HOSTS.values()) {
    const names = readdirSync(join(REPO_ROOT, "hosts", host.name, "agents")).sort();
    assert.deepEqual(
      names,
      ROLES.map((role) => `agentic-team-${role}${host.agentSuffix}`),
    );
  }
});

test("agents that need Claude Code get no host file", () => {
  const root = tree();

  assert.deepEqual(globSync("hosts/*/agents/*{retro,flow-reader}*", { cwd: root }), []);
});

test("unknown key fails without writing", () => {
  const root = tree();
  edit(join(root, "agents", "engineer.md"), "\nmodel:", "\nmaxTurns: 3\nmodel:");
  appendFileSync(join(root, "agents", "tech-writer.md"), "A change that would be written.\n");
  const before = snapshot(join(root, "hosts"));

  const result = run(root);

  assert.deepEqual(result, {
    status: 1,
    stdout: "",
    stderr: "agents/engineer.md: key maxTurns has no host rule\n",
  });
  assert.deepEqual(snapshot(join(root, "hosts")), before);
});

const UNKNOWN_TOOLS: ReadonlyArray<[string, string, string]> = [
  ["tech-writer", "tools: Read, Grep, Glob, Bash, Edit, Write", "tools: Read, Frobnicate"],
  ["engineer", "disallowedTools: Agent, NotebookEdit", "disallowedTools: Agent, Frobnicate"],
];

for (const [role, old, replacement] of UNKNOWN_TOOLS) {
  test(`unknown tool fails[${role}-${old}-${replacement}]`, () => {
    const root = tree();
    edit(join(root, "agents", `${role}.md`), old, replacement);
    const before = snapshot(join(root, "hosts"));

    const result = run(root);

    assert.deepEqual(result, {
      status: 1,
      stdout: "",
      stderr: `agents/${role}.md: tool Frobnicate has no host action\n`,
    });
    assert.deepEqual(snapshot(join(root, "hosts")), before);
  });
}

const UNRENDERABLE_ROLES: ReadonlyArray<[string, RegExp, string, string]> = [
  [
    "missing-skill",
    /^ {2}- tdd\n/,
    "  - tdd\n  - absent-skill\n",
    "agents/engineer.md: skill absent-skill missing (skills/absent-skill/SKILL.md)",
  ],
  [
    "plugin-root-outside-skills",
    /^Read the bars/,
    `Run ${PLUGIN_ROOT}/ci/x.py\nRead the bars`,
    `agents/engineer.md: unsupported ${PLUGIN_ROOT} path: Run ${PLUGIN_ROOT}/ci/x.py`,
  ],
  ["no-description", /^description: .*\n/, "", "agents/engineer.md: description missing"],
];

for (const [paramId, linePattern, replacement, message] of UNRENDERABLE_ROLES) {
  test(`unrenderable role fails without writing[${paramId}]`, () => {
    const root = tree();
    replaceLine(join(root, "agents", "engineer.md"), linePattern, replacement);
    const before = snapshot(join(root, "hosts"));

    const { status, stdout, stderr } = run(root);

    assert.deepEqual([status, stdout], [1, ""]);
    assert.ok(stderr.split("\n").includes(message), stderr);
    assert.deepEqual(snapshot(join(root, "hosts")), before);
  });
}

test("generated text has no plugin root", () => {
  const generated = globSync("hosts/*/agents/*", { cwd: REPO_ROOT }).sort();

  assert.ok(generated.length > 0);
  assert.deepEqual(
    generated.filter((path) => read(join(REPO_ROOT, path)).includes(PLUGIN_ROOT_NAME)),
    [],
  );
});

for (const role of ROLES) {
  test(`codex toml round trips[${role}]`, () => {
    const data = parseToml(read(codexFile(REPO_ROOT, role)));
    const [, opencodeBody] = splitFrontmatter(read(opencodeFile(REPO_ROOT, role)));

    assert.deepEqual(
      data,
      new Map([
        ["name", `agentic-team:${role}`],
        ["description", agentMeta(role).description],
        ["developer_instructions", opencodeBody.replaceAll(OPENCODE_SKILLS, CODEX_SKILLS)],
      ]),
    );
  });
}

test("codex toml escapes quotes backslashes and control characters", () => {
  const meta = parseFrontmatter(
    "---\n" +
      "name: fixture\n" +
      'description: "Say \\"hi\\" to C:\\\\tmp\\u0001\\ttab\\u007f"\n' +
      "---\n" +
      'Line with """ triple, back\\slash\x01 and\ttab.\x7f\n',
  );

  assert.deepEqual(
    parseToml(renderCodex("fixture", meta, new Map(), new Set())),
    new Map([
      ["name", "agentic-team:fixture"],
      ["description", 'Say "hi" to C:\\tmp\x01\ttab\x7f'],
      ["developer_instructions", 'Line with """ triple, back\\slash\x01 and\ttab.\x7f\n'],
    ]),
  );
});

for (const role of ROLES) {
  test(`opencode frontmatter keys[${role}]`, () => {
    const [frontmatter] = splitFrontmatter(read(opencodeFile(REPO_ROOT, role)));
    const lines = frontmatter.split("\n");

    assert.deepEqual(frontmatter.match(FRONTMATTER_KEY), ["description", "mode", "permissions"]);
    assert.equal(
      JSON.parse((lines[0] ?? "").slice("description: ".length)),
      agentMeta(role).description,
    );
    assert.equal(lines[1], "mode: subagent");
  });
}

function claudeGrantedActions(meta: AgentMeta): Set<string> {
  const granted = new Set(
    [...SINGLE_TOOL_ACTIONS]
      .filter(([tool]) => toolAvailable(tool, meta))
      .map(([, action]) => action),
  );
  if (EDIT_TOOLS.every((tool) => toolAvailable(tool, meta))) granted.add("edit");
  return granted;
}

for (const role of ROLES) {
  test(`opencode rules match claude tools[${role}]`, () => {
    const meta = agentMeta(role);
    const [frontmatter] = splitFrontmatter(read(opencodeFile(REPO_ROOT, role)));
    const mcpRules = meta.tools !== null ? [MCP_DENY] : [];
    const granted = claudeGrantedActions(meta);

    const rules = Array.from(
      frontmatter.matchAll(PERMISSION_ITEM),
      ([, action, resource, effect]) => [action, resource, effect],
    );

    assert.equal(frontmatter.split("  - action: ").length - 1, rules.length);
    assert.deepEqual(rules, [
      ...denied(...HOST_ACTIONS.filter((action) => !granted.has(action)).sort()),
      ...mcpRules,
      ...FLOW_DIR_ALLOWS,
    ]);
  });
}

const FIXTURE_RULES: ReadonlyArray<[string, string, readonly Rule[]]> = [
  [
    "read-only-reviewer",
    "tools: Read, Grep, Glob\n",
    [
      ...denied(
        "edit",
        "execute",
        "generate_image",
        "question",
        "shell",
        "skill",
        "subagent",
        "webfetch",
        "websearch",
      ),
      MCP_DENY,
      ...FLOW_DIR_ALLOWS,
    ],
  ],
  [
    "disallowed-agent",
    "disallowedTools: Agent\n",
    [...denied("execute", "generate_image", "question", "subagent"), ...FLOW_DIR_ALLOWS],
  ],
  [
    "edit-without-write",
    "tools: Read, Edit\n",
    [
      ...denied(
        "edit",
        "execute",
        "generate_image",
        "glob",
        "grep",
        "question",
        "shell",
        "skill",
        "subagent",
        "webfetch",
        "websearch",
      ),
      MCP_DENY,
      ...FLOW_DIR_ALLOWS,
    ],
  ],
];

for (const [paramId, frontmatter, expected] of FIXTURE_RULES) {
  test(`opencode rules match claude tools for fixtures[${paramId}]`, () => {
    const meta = parseFrontmatter(
      `---\nname: fixture\ndescription: Fixture.\n${frontmatter}---\nBody.\n`,
    );

    const rules = opencodePermissions(meta);

    assert.deepEqual(
      rules.map((rule) => [rule.action, rule.resource, rule.effect]),
      expected,
    );
  });
}

test("skills inlined in frontmatter order", () => {
  const [, body] = splitFrontmatter(read(opencodeFile(REPO_ROOT, "engineer")));
  const agentFirstLine = agentMeta("engineer").body.replace(/^\n+/, "").split("\n")[0] ?? "";
  const skillHeadings = [
    "\n\n# Agent Contract\n",
    "\n\n# TDD: observed behavior, tests that earn their place\n",
  ];

  const positions = skillHeadings.map((heading) => body.indexOf(heading));

  assert.ok(body.startsWith(agentFirstLine));
  assert.ok(
    positions.every((position) => position !== -1),
    String(positions),
  );
  assert.deepEqual(
    positions,
    positions.toSorted((left, right) => left - right),
  );
  assert.deepEqual(baseDirectories(body), []);
});

for (const hostName of [...HOSTS.keys()].sort()) {
  test(`base directory line iff skill dir installed[${hostName}]`, () => {
    const host = hostNamed(hostName);
    const home = tempDir();
    const installed = [...desiredFiles(REPO_ROOT, host, home).keys()];
    const skillsDir = `~/${host.skillsHome}`;

    for (const role of ROLES) {
      const text = read(
        join(REPO_ROOT, "hosts", hostName, "agents", `agentic-team-${role}${host.agentSuffix}`),
      );
      const expected = agentMeta(role)
        .skills.filter((skill) => {
          const skillDir = join(home, installedSkillDir(skill, host.skillsHome));
          return installed.some((path) => path.startsWith(`${skillDir}${sep}`));
        })
        .map((skill) => installedSkillDir(skill, skillsDir));
      assert.deepEqual([role, baseDirectories(text)], [role, expected]);
    }
  });
}

const ADDED_SKILL_FILES: ReadonlyArray<[string, string, readonly string[]]> = [
  ["extra-file", "references/extra.md", [BUNDLED_TDD]],
  ["cache-only", "__pycache__/tdd.pyc", []],
];

for (const [paramId, addedFile, expected] of ADDED_SKILL_FILES) {
  test(`base directory line follows installed skill files[${paramId}]`, () => {
    const root = tree();
    const added = join(root, "skills", "tdd", addedFile);
    mkdirSync(dirname(added), { recursive: true });
    writeFileSync(added, "Extra.\n");

    assert.equal(run(root).status, 0);

    assert.deepEqual(baseDirectories(read(opencodeFile(root, "engineer"))), expected);
  });
}

function removeAgentsDir(root: string): string {
  rmSync(join(root, "agents"), { recursive: true });
  return "no agents/ directory";
}

function emptyAgentsDir(root: string): string {
  for (const name of readdirSync(join(root, "agents"))) unlinkSync(join(root, "agents", name));
  return "agents/ holds no agent";
}

function unwritableOutput(hostName: string): (root: string) => string {
  return (root) => {
    const output = join(root, "hosts", hostName, "agents");
    mkdirSync(output, { recursive: true });
    chmodSync(output, READ_AND_EXECUTE_ONLY);
    return `cannot write hosts/${hostName}/agents (`;
  };
}

function symlinkInSkills(root: string): string {
  const skillDir = join(root, "skills", "tdd");
  symlinkSync(join(skillDir, "SKILL.md"), join(skillDir, "linked.md"));
  return "skills/tdd/linked.md: symlink in source";
}

const ENVIRONMENT_ERRORS: ReadonlyArray<[string, (root: string) => string]> = [
  ["no-agents-dir", removeAgentsDir],
  ["empty-agents-dir", emptyAgentsDir],
  ["unwritable-codex", unwritableOutput("codex")],
  ["unwritable-opencode", unwritableOutput("opencode")],
  ["symlink-in-skills", symlinkInSkills],
];

for (const [paramId, breakEnvironment] of ENVIRONMENT_ERRORS) {
  test(`environment errors exit 2[${paramId}]`, () => {
    const root = copySources(join(tempDir(), "repo"));
    const message = breakEnvironment(root);
    let result: Outcome;
    try {
      result = run(root);
    } finally {
      for (const output of globSync("hosts/*/agents", { cwd: root })) {
        chmodSync(join(root, output), OWNER_ALL);
      }
    }

    assert.deepEqual([result.status, result.stdout], [2, ""]);
    assert.equal(result.stderr.split("\n").filter(Boolean).length, 1);
    assert.ok(result.stderr.startsWith(message), result.stderr);
    assert.deepEqual(snapshot(join(root, "hosts")), {});
  });
}

for (const hostName of [...HOSTS.keys()].sort()) {
  test(`installed paths resolve[${hostName}]`, () => {
    const home = tempDir();
    const installed = desiredFiles(REPO_ROOT, hostNamed(hostName), home);
    for (const [path, content] of installed) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
    }
    const pathPattern = new RegExp(`${escapeRegex(home)}/[^\\s\`'"()<>\\[\\]]+`, "g");
    const texts = [...installed.keys()].filter((path) => [".md", ".toml"].includes(extname(path)));

    const referenced = new Set(
      texts.flatMap((path) =>
        Array.from(read(path).matchAll(pathPattern), ([match]) =>
          match.replace(PATH_TRAILING_PUNCTUATION, ""),
        ),
      ),
    );
    const unresolved = [...referenced]
      .sort()
      .filter((reference) => globSync(reference.replace(UNRESOLVED_SEGMENT, "*")).length === 0);

    assert.ok(referenced.size > 0);
    assert.deepEqual(unresolved, []);
  });
}

test("check p95 within one second", (t) => {
  const durationsMs = Array.from({ length: P95_RUNS }, () => {
    const started = performance.now();
    const result = runCli("--check");
    const durationMs = performance.now() - started;
    assert.equal(result.status, 0, result.stderr);
    return durationMs;
  });
  const p95Ms = durationsMs.toSorted((left, right) => left - right)[P95_RANK - 1]!;

  t.diagnostic(`p95 ${Math.round(p95Ms)} ms over ${P95_RUNS} runs`);
  assert.ok(p95Ms <= P95_BUDGET_MS, `p95 ${p95Ms} ms`);
});

describe("exit codes", () => {
  test("clean tree check exits 0", () => {
    assert.equal(runCli("--check", tree()).status, 0);
  });

  test("drifted host file exits 1", () => {
    const root = tree();
    appendFileSync(codexFile(root, "engineer"), "drift\n");

    assert.deepEqual(runCli("--check", root), {
      status: 1,
      stdout: "",
      stderr: "hosts/codex/agents/agentic-team-engineer.toml: differs from agents/engineer.md\n",
    });
  });

  test("root without agents exits 2", () => {
    assert.deepEqual(runCli("--check", tempDir()), {
      status: 2,
      stdout: "",
      stderr: "no agents/ directory\n",
    });
  });

  test("unknown option exits 2", () => {
    const result = runCli("--force");

    assert.equal(result.status, 2);
    assert.ok(result.stderr.includes("unrecognized arguments: --force"), result.stderr);
  });
});
