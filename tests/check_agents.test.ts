import assert from "node:assert/strict";
import {
  cpSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { describe, test } from "node:test";
import {
  type AgentMeta,
  FrontmatterError,
  parseFrontmatter,
  toolAvailable,
} from "../ci/check_agents_core.ts";
import { main } from "../ci/check_agents_shell.ts";
import { memoryIo, runNode, tempDir } from "./support.ts";

const REPO_ROOT = dirname(import.meta.dirname);
const CHECK_AGENTS = join(REPO_ROOT, "ci", "check_agents.ts");
const PLUGIN_DIRS = ["agents", "skills"];
const CACHES: ReadonlySet<string> = new Set([
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "node_modules",
]);
const TDD_PRELOADERS = ["engineer", "qa-verifier"];
const AGENT_COUNT = 18;
const SKILL_REF_COUNT = 23;
const FLOW_REFERENCES = "skills/agentic-team-flow/references";
const HANDOFFS = `${FLOW_REFERENCES}/handoffs.md`;
const HANDOFF_ROW = /^\| /gm;
const HANDOFF_HEADER_ROWS = 1;
const SKILLS_BLOCK = /^skills:\n(?: {2}- .*\n)*/gm;
const FRONTMATTER_CLOSE = "\n---\n";
const NOT_PLUGIN_ROOT = "not a plugin root: ";
const SKILL_DIR_MISSING = " missing (skills/";
const UNSUPPORTED_DESCRIPTION = "unsupported description form";
const PLANNER_DESCRIPTION = /^description: .*$/gm;
const FIXED_NOW = new Date(2026, 0, 1);

type Outcome = { status: number | null; stdout: string; stderr: string };

function frontmatter(...lines: string[]): string {
  return `${["---", ...lines, "---", "Body."].join("\n")}\n`;
}

function toolGrants(tools: readonly string[] | null, disallowed: readonly string[]): AgentMeta {
  return {
    name: null,
    description: null,
    skills: [],
    tools,
    disallowed,
    keys: [],
    body: "",
    model: null,
  };
}

function handoffRowCount(): number {
  const text = readFileSync(join(REPO_ROOT, HANDOFFS), "utf8");
  return (text.match(HANDOFF_ROW) ?? []).length - HANDOFF_HEADER_ROWS;
}

function repositoryOk(skillRefs: number = SKILL_REF_COUNT): string {
  const rows = handoffRowCount();
  return `ok: ${AGENT_COUNT} agents, ${skillRefs} skill refs, ${rows} handoff rows\n`;
}

function makePlugin(): string {
  const copy = join(tempDir(), "plugin");
  for (const name of PLUGIN_DIRS) {
    cpSync(join(REPO_ROOT, name), join(copy, name), {
      recursive: true,
      filter: (source) => !CACHES.has(basename(source)),
    });
  }
  return copy;
}

function linesOf(lines: readonly string[]): string {
  return lines.map((line) => `${line}\n`).join("");
}

function runCheck(root: string): Outcome {
  const { io, outLines, errLines } = memoryIo(FIXED_NOW);
  const status = main([root], io);
  return { status, stdout: linesOf(outLines), stderr: linesOf(errLines) };
}

function planner(root: string): string {
  return join(root, "agents", "planner.md");
}

function read(path: string): string {
  return readFileSync(path, "utf8");
}

function occurrences(text: string, part: string): number {
  return text.split(part).length - 1;
}

function replaceOnce(path: string, old: string, replacement: string): void {
  const text = read(path);
  assert.equal(occurrences(text, old), 1);
  writeFileSync(
    path,
    text.replace(old, () => replacement),
  );
}

function partition(text: string, separator: string): [string, string, string] {
  const index = text.indexOf(separator);
  if (index === -1) return [text, "", ""];
  return [text.slice(0, index), separator, text.slice(index + separator.length)];
}

function withoutSkillItems(text: string): string {
  const [head, close, body] = partition(text, FRONTMATTER_CLOSE);
  const kept = head.split("\n").filter((line) => !line.startsWith("  - "));
  return kept.join("\n") + close + body;
}

function zeroIndentedSkillItems(text: string): string {
  const [head, close, body] = partition(text, FRONTMATTER_CLOSE);
  const lines = head.split("\n").map((line) => (line.startsWith("  - ") ? line.slice(2) : line));
  return lines.join("\n") + close + body;
}

function withSkillsBlock(path: string, block: string): void {
  const text = read(path);
  assert.equal(text.match(SKILLS_BLOCK)?.length, 1);
  writeFileSync(
    path,
    text.replace(SKILLS_BLOCK, () => block),
  );
}

function appendLine(path: string, line: string): number {
  const text = read(path);
  assert.ok(text.endsWith("\n"));
  writeFileSync(path, `${text}${line}\n`);
  return text.split("\n").length;
}

function agentFiles(root: string): string[] {
  const agents = join(root, "agents");
  return readdirSync(agents)
    .filter((name) => name.endsWith(".md"))
    .map((name) => join(agents, name));
}

test("repository passes", () => {
  const plugin = makePlugin();

  assert.deepEqual(runCheck(plugin), { status: 0, stdout: repositoryOk(), stderr: "" });
});

test("agent without role heading fails", () => {
  const plugin = makePlugin();
  writeFileSync(
    join(plugin, "agents", "ghost.md"),
    "---\nname: ghost\ndisallowedTools: Agent\n---\n" +
      "Without a named document, the answer follows the PROBLEMS block.\n",
  );

  assert.deepEqual(runCheck(plugin), {
    status: 1,
    stdout: "",
    stderr: "agents/ghost.md: no roles.md heading\n",
  });
});

const TOOL_GRANT_DEFECTS: readonly [string, string, string, string, string][] = [
  [
    "edit-dropped-from-allowlist",
    "compliance-auditor",
    "Bash, Edit, Write\n",
    "Bash, Write\n",
    "missing tool Edit",
  ],
  [
    "edit-disallowed",
    "designer",
    "disallowedTools: Agent, NotebookEdit\n",
    "disallowedTools: Agent, NotebookEdit, Edit\n",
    "missing tool Edit",
  ],
  ["skill-dropped-from-planner", "planner", "Edit, Skill\n", "Edit\n", "missing tool Skill"],
  [
    "bash-dropped-from-git-manager",
    "git-manager",
    "Glob, Bash, Edit",
    "Glob, Edit",
    "missing tool Bash",
  ],
  [
    "agent-allowed",
    "code-reviewer",
    "Write, Skill\n",
    "Write, Skill, Agent\n",
    "Agent tool available",
  ],
  [
    "agent-no-longer-disallowed",
    "architect",
    "disallowedTools: Agent, NotebookEdit\n",
    "disallowedTools: NotebookEdit\n",
    "Agent tool available",
  ],
];

for (const [paramId, agent, old, replacement, problem] of TOOL_GRANT_DEFECTS) {
  test(`tool grant defect fails[${paramId}]`, () => {
    const plugin = makePlugin();
    replaceOnce(join(plugin, "agents", `${agent}.md`), old, replacement);

    assert.deepEqual(runCheck(plugin), {
      status: 1,
      stdout: "",
      stderr: `agents/${agent}.md: ${problem}\n`,
    });
  });
}

test("agent without fallback after problems block fails", () => {
  const plugin = makePlugin();
  replaceOnce(
    join(plugin, "agents", "cto.md"),
    "the answer follows the PROBLEMS block",
    "the answer is the reply",
  );

  assert.deepEqual(runCheck(plugin), {
    status: 1,
    stdout: "",
    stderr: "agents/cto.md: no fallback after the PROBLEMS block\n",
  });
});

const SUPPORT_AGENT_TOOLS = "tools: Read, Grep, Glob\n";
const SUPPORT_TOOL_DEFECTS: readonly [string, string][] = [
  ["bash-added", "tools: Read, Grep, Glob, Bash\n"],
  ["write-added", "tools: Read, Grep, Glob, Write\n"],
  ["one-dropped", "tools: Read, Grep\n"],
  ["line-removed", ""],
];

function supportAgent(root: string): string {
  return join(root, "agents", "flow-reader.md");
}

for (const [paramId, replacement] of SUPPORT_TOOL_DEFECTS) {
  test(`support agent tools are exact[${paramId}]`, () => {
    const plugin = makePlugin();
    replaceOnce(supportAgent(plugin), SUPPORT_AGENT_TOOLS, replacement);

    assert.deepEqual(runCheck(plugin), {
      status: 1,
      stdout: "",
      stderr: "agents/flow-reader.md: tools differ from Read, Grep, Glob\n",
    });
  });
}

test("support agent tools pass in any order", () => {
  const plugin = makePlugin();
  replaceOnce(supportAgent(plugin), SUPPORT_AGENT_TOOLS, "tools: Glob, Read, Grep\n");

  assert.deepEqual(runCheck(plugin), { status: 0, stdout: repositoryOk(), stderr: "" });
});

const RETRO_TOOLS = "tools: Read, Grep, Glob, Bash\n";
const RETRO_TOOL_DEFECTS: readonly [string, string][] = [
  ["write-added", "tools: Read, Grep, Glob, Bash, Write\n"],
  ["edit-added", "tools: Read, Grep, Glob, Bash, Edit\n"],
  ["line-removed", ""],
];

for (const [paramId, replacement] of RETRO_TOOL_DEFECTS) {
  test(`retro tools are exact[${paramId}]`, () => {
    const plugin = makePlugin();
    replaceOnce(join(plugin, "agents", "retro.md"), RETRO_TOOLS, replacement);

    assert.deepEqual(runCheck(plugin), {
      status: 1,
      stdout: "",
      stderr: "agents/retro.md: tools differ from Read, Grep, Glob, Bash\n",
    });
  });
}

test("support agent is no role", () => {
  const plugin = makePlugin();
  appendLine(join(plugin, FLOW_REFERENCES, "roles.md"), "## flow-reader");

  const result = runCheck(plugin);

  assert.equal(result.status, 1);
  assert.ok(result.stderr.split("\n").includes("roles.md: flow-reader is a support agent"));
});

const STACK_TERMS_OUTSIDE_BARS: readonly [string, string, string][] = [
  ["agent", "agents/designer.md", "Django"],
  ["skill", "skills/tdd/SKILL.md", "pnpm"],
  ["two-words", "skills/tdd/SKILL.md", "go test"],
];

for (const [paramId, relative, term] of STACK_TERMS_OUTSIDE_BARS) {
  test(`stack term outside bars fails[${paramId}]`, () => {
    const plugin = makePlugin();
    const line = appendLine(join(plugin, relative), `Prefer ${term} here.`);

    assert.deepEqual(runCheck(plugin), {
      status: 1,
      stdout: "",
      stderr: `${relative}:${line}: stack term ${term}\n`,
    });
  });
}

test("stack like words pass", () => {
  const plugin = makePlugin();
  appendLine(join(plugin, "agents", "designer.md"), "Keep Vuex, react to npm_x, ask supercargo.");

  assert.deepEqual(runCheck(plugin), { status: 0, stdout: repositoryOk(), stderr: "" });
});

const EXEMPT_FILES: readonly [string, string][] = [
  ["bar", `${FLOW_REFERENCES}/bars/python.md`],
  ["cache", "skills/tdd/.pytest_cache/README.md"],
];

for (const [paramId, relative] of EXEMPT_FILES) {
  test(`stack term in exempt file passes[${paramId}]`, () => {
    const plugin = makePlugin();
    const target = join(plugin, relative);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, "Use Django.\n");

    assert.deepEqual(runCheck(plugin), { status: 0, stdout: repositoryOk(), stderr: "" });
  });
}

test("body naming absent skill fails", () => {
  const plugin = makePlugin();
  appendLine(planner(plugin), "Load the `tdd` skill, then the `ghost` skill.");

  assert.deepEqual(runCheck(plugin), {
    status: 1,
    stdout: "",
    stderr: "agents/planner.md: skill ghost missing\n",
  });
});

test("handoff row with unknown outcome fails", () => {
  const plugin = makePlugin();
  const handoffs = join(plugin, HANDOFFS);
  const row = "| designer | done | ui-spec.md | WO | architect | engineer |";
  const line = read(handoffs).split("\n").indexOf(row) + 1;
  replaceOnce(handoffs, row, row.replace("| done |", "| finished |"));

  assert.deepEqual(runCheck(plugin), {
    status: 1,
    stdout: "",
    stderr: `handoffs.md: line ${line}: unknown outcome finished\n`,
  });
});

test("missing skill dir names each preloading agent", () => {
  const plugin = makePlugin();
  rmSync(join(plugin, "skills", "tdd"), { recursive: true });

  const result = runCheck(plugin);

  const expected = TDD_PRELOADERS.map(
    (agent) => `agents/${agent}.md: skill tdd missing (skills/tdd/SKILL.md)`,
  );
  assert.deepEqual([result.status, result.stderr.split("\n").slice(0, -1)], [1, expected]);
});

test("missing skills root fails without traceback", () => {
  const plugin = makePlugin();
  rmSync(join(plugin, "skills"), { recursive: true });

  const result = runCheck(plugin);

  assert.equal(result.status, 1);
  assert.equal(occurrences(result.stderr, SKILL_DIR_MISSING), SKILL_REF_COUNT);
});

test("emptied skill lists pass", () => {
  const plugin = makePlugin();
  for (const agent of agentFiles(plugin)) writeFileSync(agent, withoutSkillItems(read(agent)));

  assert.deepEqual(runCheck(plugin), {
    status: 0,
    stdout: repositoryOk(0),
    stderr: "",
  });
});

test("name differing from stem fails", () => {
  const plugin = makePlugin();
  replaceOnce(planner(plugin), "name: planner\n", "name: plan\n");

  assert.deepEqual(runCheck(plugin), {
    status: 1,
    stdout: "",
    stderr: "agents/planner.md: name plan differs from file stem\n",
  });
});

test("missing name fails", () => {
  const plugin = makePlugin();
  replaceOnce(planner(plugin), "name: planner\n", "");

  assert.deepEqual(runCheck(plugin), {
    status: 1,
    stdout: "",
    stderr: "agents/planner.md: name missing\n",
  });
});

test("role without agent fails", () => {
  const plugin = makePlugin();
  unlinkSync(planner(plugin));

  const result = runCheck(plugin);

  assert.equal(result.status, 1);
  assert.ok(result.stderr.split("\n").includes("roles.md: role planner has no agents/planner.md"));
});

test("inline skills value is unsupported", () => {
  const plugin = makePlugin();
  const text = read(planner(plugin));
  writeFileSync(
    planner(plugin),
    text.replace(SKILLS_BLOCK, () => "skills: [agent-contract]\n"),
  );

  assert.deepEqual(runCheck(plugin), {
    status: 1,
    stdout: "",
    stderr: "agents/planner.md: unsupported skills: form\n",
  });
});

test("zero indent missing skill fails", () => {
  const plugin = makePlugin();
  withSkillsBlock(planner(plugin), "skills:\n- agent-contract\n- nope\n");

  assert.deepEqual(runCheck(plugin), {
    status: 1,
    stdout: "",
    stderr: "agents/planner.md: skill nope missing (skills/nope/SKILL.md)\n",
  });
});

test("zero indent present skills pass", () => {
  const plugin = makePlugin();
  for (const agent of agentFiles(plugin)) {
    writeFileSync(agent, zeroIndentedSkillItems(read(agent)));
  }

  assert.deepEqual(runCheck(plugin), { status: 0, stdout: repositoryOk(), stderr: "" });
});

const UNPARSABLE_SKILLS_BLOCKS: readonly [string, string][] = [
  ["four-space-item", "skills:\n    - agent-contract\n"],
  ["mixed-indent", "skills:\n  - agent-contract\n- tdd\n"],
  ["comment", "skills:\n  - agent-contract\n  # x\n"],
  ["text", "skills:\n  - agent-contract\n  tdd\n"],
  ["empty-item", "skills:\n  - agent-contract\n  - \n"],
];

for (const [paramId, block] of UNPARSABLE_SKILLS_BLOCKS) {
  test(`unparsable skills list is unsupported[${paramId}]`, () => {
    const plugin = makePlugin();
    withSkillsBlock(planner(plugin), block);

    assert.deepEqual(runCheck(plugin), {
      status: 1,
      stdout: "",
      stderr: "agents/planner.md: unsupported skills: form\n",
    });
  });
}

test("blank line inside skills block is kept", () => {
  const plugin = makePlugin();
  withSkillsBlock(
    join(plugin, "agents", "engineer.md"),
    "skills:\n  - agent-contract\n\n  - tdd\n",
  );

  assert.deepEqual(runCheck(plugin), { status: 0, stdout: repositoryOk(), stderr: "" });
});

test("file without frontmatter fails", () => {
  const plugin = makePlugin();
  writeFileSync(planner(plugin), partition(read(planner(plugin)), FRONTMATTER_CLOSE)[2]);

  assert.deepEqual(runCheck(plugin), {
    status: 1,
    stdout: "",
    stderr: "agents/planner.md: no frontmatter\n",
  });
});

test("missing agents dir is not a plugin root", () => {
  const plugin = makePlugin();
  rmSync(join(plugin, "agents"), { recursive: true });

  const result = runCheck(plugin);

  assert.equal(result.status, 2);
  assert.ok(result.stderr.startsWith(NOT_PLUGIN_ROOT), result.stderr);
});

test("missing roles file is not a plugin root", () => {
  const plugin = makePlugin();
  unlinkSync(join(plugin, FLOW_REFERENCES, "roles.md"));

  const result = runCheck(plugin);

  assert.equal(result.status, 2);
  assert.ok(result.stderr.startsWith(NOT_PLUGIN_ROOT), result.stderr);
});

test("undecodable agent is not a plugin root", () => {
  const plugin = makePlugin();
  writeFileSync(planner(plugin), Buffer.from("---\nname: \xff\n---\n", "latin1"));

  const result = runCheck(plugin);

  assert.equal(result.status, 2);
  assert.ok(result.stderr.startsWith(NOT_PLUGIN_ROOT), result.stderr);
});

test("symlinked agent outside the root is not a plugin root", () => {
  const plugin = makePlugin();
  const outside = join(tempDir(), "outside.md");
  writeFileSync(outside, "Use Django.\n");
  symlinkSync(outside, join(plugin, "agents", "linked.md"));

  assert.deepEqual(runCheck(plugin), {
    status: 2,
    stdout: "",
    stderr: "not a plugin root: cannot read agents/linked.md (symlink)\n",
  });
});

test("symlinked skill dir outside the root is not scanned", () => {
  const plugin = makePlugin();
  const outside = tempDir();
  writeFileSync(join(outside, "notes.md"), "Use Django.\n");
  symlinkSync(outside, join(plugin, "skills", "tdd", "linked"));

  assert.deepEqual(runCheck(plugin), { status: 0, stdout: repositoryOk(), stderr: "" });
});

test("plain description is stripped", () => {
  const meta = parseFrontmatter(frontmatter("description:   Does X: y.  "));

  assert.equal(meta.description, "Does X: y.");
});

test("double quoted description is json decoded", () => {
  const meta = parseFrontmatter(frontmatter('description: "a: b \\"c\\""'));

  assert.equal(meta.description, 'a: b "c"');
});

const UNSUPPORTED_DESCRIPTIONS: readonly [string, string][] = [
  ["single-quoted", "'x'"],
  ["folded", ">"],
  ["literal", "|"],
  ["unterminated-double-quote", '"broken'],
];

for (const [paramId, value] of UNSUPPORTED_DESCRIPTIONS) {
  test(`unsupported description forms fail[${paramId}]`, () => {
    assert.throws(() => parseFrontmatter(frontmatter(`description: ${value}`)), {
      name: FrontmatterError.name,
      message: UNSUPPORTED_DESCRIPTION,
    });
  });
}

const ABSENT_DESCRIPTIONS: readonly [string, readonly string[]][] = [
  ["absent", ["name: x"]],
  ["empty", ["description:   "]],
];

for (const [paramId, lines] of ABSENT_DESCRIPTIONS) {
  test(`missing or empty description is none[${paramId}]`, () => {
    assert.equal(parseFrontmatter(frontmatter(...lines)).description, null);
  });
}

const MODELS: readonly [string, readonly string[], string | null][] = [
  ["plain", ["model: opus"], "opus"],
  ["padded", ["model:   sonnet  "], "sonnet"],
  ["empty", ["model:"], null],
  ["absent", ["name: x"], null],
];

for (const [paramId, lines, model] of MODELS) {
  test(`parse frontmatter reads model[${paramId}]`, () => {
    assert.equal(parseFrontmatter(frontmatter(...lines)).model, model);
  });
}

test("keys follow file order", () => {
  const meta = parseFrontmatter(
    frontmatter(
      "name: x",
      "description: Does x.",
      "tools: Read",
      "model: opus",
      "skills:",
      "  - agent-contract",
      "  - tdd",
    ),
  );

  assert.deepEqual(meta.keys, ["name", "description", "tools", "model", "skills"]);
});

test("repository descriptions parse", () => {
  const metas = new Map(
    agentFiles(REPO_ROOT).map((path) => [basename(path, ".md"), parseFrontmatter(read(path))]),
  );

  assert.equal(metas.size, AGENT_COUNT);
  assert.ok([...metas.values()].every((meta) => meta.description));
  assert.match(metas.get("git-manager")?.description ?? "", /^Integrates finished work/);
});

const TOOL_GRANTS: readonly [
  string,
  readonly string[] | null,
  readonly string[],
  string,
  boolean,
][] = [
  ["all-tools-minus-disallowed", null, ["Agent"], "Agent", false],
  ["all-tools-keeps-others", null, ["Agent"], "Read", true],
  ["allowlist-grants", ["Read"], [], "Read", true],
  ["allowlist-excludes", ["Read"], [], "Edit", false],
  ["disallow-wins", ["Read", "Agent"], ["Agent"], "Agent", false],
];

for (const [paramId, tools, disallowed, tool, available] of TOOL_GRANTS) {
  test(`tool available honours tools and disallowed[${paramId}]`, () => {
    assert.equal(toolAvailable(tool, toolGrants(tools, disallowed)), available);
  });
}

test("cli reports unsupported description", () => {
  const plugin = makePlugin();
  const text = read(planner(plugin));
  assert.equal(text.match(PLANNER_DESCRIPTION)?.length, 1);
  writeFileSync(
    planner(plugin),
    text.replace(PLANNER_DESCRIPTION, () => "description: 'x'"),
  );

  assert.deepEqual(runCheck(plugin), {
    status: 1,
    stdout: "",
    stderr: `agents/planner.md: ${UNSUPPORTED_DESCRIPTION}\n`,
  });
});

describe("exit codes", () => {
  test("clean plugin tree exits 0", () => {
    const plugin = makePlugin();

    assert.deepEqual(runNode(CHECK_AGENTS, [plugin]), {
      status: 0,
      stdout: repositoryOk(),
      stderr: "",
    });
  });

  test("tree with a bad agent exits 1", () => {
    const plugin = makePlugin();
    replaceOnce(planner(plugin), "name: planner\n", "");

    assert.deepEqual(runNode(CHECK_AGENTS, [plugin]), {
      status: 1,
      stdout: "",
      stderr: "agents/planner.md: name missing\n",
    });
  });

  test("dir without plugin root exits 2", () => {
    const empty = tempDir();

    assert.deepEqual(runNode(CHECK_AGENTS, [empty]), {
      status: 2,
      stdout: "",
      stderr: "not a plugin root: no agents/ directory\n",
    });
  });
});

test("real tree passes", () => {
  assert.deepEqual(runNode(CHECK_AGENTS, []), { status: 0, stdout: repositoryOk(), stderr: "" });
});
