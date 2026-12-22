import { parse } from "node:path";
import {
  AGENT_FILE_PREFIX,
  AGENT_ID_PREFIX,
  FLOW_SKILL,
  HOSTS,
  type Host,
  hostText,
  installedSkillDir,
  PLUGIN_ROOT,
  PluginPathError,
} from "../hosts/host_install_core.ts";
import {
  type AgentMeta,
  agentSource,
  FrontmatterError,
  parseFrontmatter,
  SKILL_FILE,
  SKILLS_DIR,
  toolAvailable,
} from "./check_agents_core.ts";

export const HOSTS_DIR = "hosts";
export const HOST_AGENTS_DIR = "agents";
const OPENCODE_MODE = "subagent";
const SKILL_BASE_LINE = "Base directory for this skill: ";

export const EXIT_OK = 0;
export const EXIT_PROBLEMS = 1;
export const EXIT_ENVIRONMENT = 2;

export type KeyTreatment = "rendered" | "inlined" | "permissions" | "dropped";

export interface KeyRule {
  readonly codex: KeyTreatment;
  readonly opencode: KeyTreatment;
}

export const KEY_RULES: ReadonlyMap<string, KeyRule> = new Map([
  ["name", { codex: "rendered", opencode: "dropped" }],
  ["description", { codex: "rendered", opencode: "rendered" }],
  ["skills", { codex: "inlined", opencode: "inlined" }],
  ["tools", { codex: "dropped", opencode: "permissions" }],
  ["disallowedTools", { codex: "dropped", opencode: "permissions" }],
  ["model", { codex: "dropped", opencode: "dropped" }],
  ["effort", { codex: "dropped", opencode: "dropped" }],
  ["color", { codex: "dropped", opencode: "dropped" }],
]);

export const TOOL_ACTIONS: ReadonlyMap<string, string | null> = new Map([
  ["Read", "read"],
  ["Grep", "grep"],
  ["Glob", "glob"],
  ["Bash", "shell"],
  ["Edit", "edit"],
  ["Write", "edit"],
  ["WebFetch", "webfetch"],
  ["WebSearch", "websearch"],
  ["Skill", "skill"],
  ["Agent", "subagent"],
  ["NotebookEdit", null],
  ["TodoWrite", null],
]);

export const HOST_ACTIONS: readonly string[] = [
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

const DENY = "deny";
const ALLOW = "allow";
const ANY_RESOURCE = "*";
const MCP_ACTIONS = "*_*";
const EXTERNAL_DIRECTORY = "external_directory";
const BACKSLASH = "\\";
const QUOTE = '"';
const TAB = "\t";
const LINE_FEED = "\n";
const FIRST_PRINTABLE_CODE = 0x20;
const DELETE_CODE = 0x7f;
const UNICODE_ESCAPE_DIGITS = 4;
const HEX_RADIX = 16;
const LEADING_OR_TRAILING_LINE_FEEDS = /^\n+|\n+$/g;
const PARAGRAPH_BREAK = "\n\n";

const ESCAPED_CONTROL_CHARACTERS = [
  ...Array.from({ length: FIRST_PRINTABLE_CODE }, (_, code) => code),
  DELETE_CODE,
]
  .map((code) => String.fromCharCode(code))
  .filter((character) => character !== TAB);

const BASIC_STRING_ESCAPES: ReadonlyMap<string, string> = new Map([
  [BACKSLASH, `${BACKSLASH}${BACKSLASH}`],
  [QUOTE, `${BACKSLASH}${QUOTE}`],
  ...ESCAPED_CONTROL_CHARACTERS.map((character): [string, string] => [
    character,
    unicodeEscape(character),
  ]),
]);

const MULTILINE_STRING_ESCAPES: ReadonlyMap<string, string> = new Map(
  [...BASIC_STRING_ESCAPES].filter(([character]) => character !== LINE_FEED),
);

export class UnrenderableRoleError extends Error {
  override name = "UnrenderableRoleError";
}

export interface PermissionRule {
  readonly action: string;
  readonly resource: string;
  readonly effect: string;
}

export interface Adapters {
  readonly files: ReadonlyMap<string, string>;
  readonly problems: readonly string[];
}

export interface WritePlan {
  readonly changed: ReadonlyMap<string, string>;
  readonly stale: readonly string[];
}

function hostNamed(name: string): Host {
  const host = HOSTS.get(name);
  if (host === undefined) throw new RangeError(`no host ${name}`);
  return host;
}

export const CODEX = hostNamed("codex");
export const OPENCODE = hostNamed("opencode");

function unicodeEscape(character: string): string {
  const hex = character.charCodeAt(0).toString(HEX_RADIX).toUpperCase();
  return `${BACKSLASH}u${hex.padStart(UNICODE_ESCAPE_DIGITS, "0")}`;
}

function translate(text: string, escapes: ReadonlyMap<string, string>): string {
  return Array.from(text, (character) => escapes.get(character) ?? character).join("");
}

function hostSkillsDir(host: Host): string {
  return `~/${host.skillsHome}`;
}

const MCP_TOOLS_RULE: PermissionRule = {
  action: MCP_ACTIONS,
  resource: ANY_RESOURCE,
  effect: DENY,
};

const FLOW_DIR_RULES: readonly PermissionRule[] = [
  {
    action: EXTERNAL_DIRECTORY,
    resource: `${installedSkillDir(FLOW_SKILL, hostSkillsDir(OPENCODE))}/*`,
    effect: ALLOW,
  },
];

const ACTION_TOOLS: ReadonlyMap<string, readonly string[]> = new Map(
  [...new Set([...TOOL_ACTIONS.values()].filter((action) => action !== null))]
    .sort()
    .map((action): [string, string[]] => [
      action,
      [...TOOL_ACTIONS].filter(([, mapped]) => mapped === action).map(([tool]) => tool),
    ]),
);

export function grantedActions(meta: AgentMeta): ReadonlySet<string> {
  return new Set(
    [...ACTION_TOOLS]
      .filter(([, tools]) => tools.every((tool) => toolAvailable(tool, meta)))
      .map(([action]) => action),
  );
}

export function opencodePermissions(meta: AgentMeta): readonly PermissionRule[] {
  const granted = grantedActions(meta);
  const actionRules = HOST_ACTIONS.filter((action) => !granted.has(action))
    .sort()
    .map((action): PermissionRule => ({ action, resource: ANY_RESOURCE, effect: DENY }));
  const mcpRules = meta.tools !== null ? [MCP_TOOLS_RULE] : [];
  return [...actionRules, ...mcpRules, ...FLOW_DIR_RULES];
}

export function hosted(text: string, skillsDir: string): string {
  try {
    return hostText(text, skillsDir).replace(LEADING_OR_TRAILING_LINE_FEEDS, "");
  } catch (error) {
    if (!(error instanceof PluginPathError)) throw error;
    throw new UnrenderableRoleError(`unsupported ${PLUGIN_ROOT} path: ${error.message}`);
  }
}

export function skillBody(skill: string, skills: ReadonlyMap<string, string>): string {
  const text = skills.get(skill);
  if (text === undefined) {
    throw new UnrenderableRoleError(
      `skill ${skill} missing (${SKILLS_DIR}/${skill}/${SKILL_FILE})`,
    );
  }
  try {
    return parseFrontmatter(text).body;
  } catch (error) {
    if (!(error instanceof FrontmatterError)) throw error;
    throw new UnrenderableRoleError(`skill ${skill}: ${error.message}`);
  }
}

export function instructions(
  meta: AgentMeta,
  skills: ReadonlyMap<string, string>,
  installedSkills: ReadonlySet<string>,
  host: Host,
): string {
  const skillsDir = hostSkillsDir(host);
  const blocks = [hosted(meta.body, skillsDir)];
  for (const skill of meta.skills) {
    if (installedSkills.has(skill)) {
      blocks.push(SKILL_BASE_LINE + installedSkillDir(skill, skillsDir));
    }
    blocks.push(hosted(skillBody(skill, skills), skillsDir));
  }
  return `${blocks.join(PARAGRAPH_BREAK)}${LINE_FEED}`;
}

export function description(meta: AgentMeta): string {
  if (meta.description === null) throw new UnrenderableRoleError("description missing");
  return meta.description;
}

export function renderCodex(
  role: string,
  meta: AgentMeta,
  skills: ReadonlyMap<string, string>,
  installedSkills: ReadonlySet<string>,
): string {
  const name = translate(AGENT_ID_PREFIX + role, BASIC_STRING_ESCAPES);
  const summary = translate(description(meta), BASIC_STRING_ESCAPES);
  const text = translate(
    instructions(meta, skills, installedSkills, CODEX),
    MULTILINE_STRING_ESCAPES,
  );
  return (
    `name = "${name}"\n` +
    `description = "${summary}"\n` +
    `developer_instructions = """\n${text}"""\n`
  );
}

export function renderOpencode(
  meta: AgentMeta,
  skills: ReadonlyMap<string, string>,
  installedSkills: ReadonlySet<string>,
): string {
  const lines = [
    "---",
    `description: ${JSON.stringify(description(meta))}`,
    `mode: ${OPENCODE_MODE}`,
    "permissions:",
  ];
  for (const rule of opencodePermissions(meta)) {
    lines.push(
      `  - action: ${JSON.stringify(rule.action)}`,
      `    resource: ${JSON.stringify(rule.resource)}`,
      `    effect: ${rule.effect}`,
    );
  }
  lines.push("---");
  return `${lines.join(LINE_FEED)}${LINE_FEED}${instructions(meta, skills, installedSkills, OPENCODE)}`;
}

export function hostAgentsDir(host: Host): string {
  return `${HOSTS_DIR}/${host.name}/${HOST_AGENTS_DIR}`;
}

export function agentPath(host: Host, role: string): string {
  return `${hostAgentsDir(host)}/${AGENT_FILE_PREFIX}${role}${host.agentSuffix}`;
}

export function sourceProblems(meta: AgentMeta): string[] {
  const keys = meta.keys
    .filter((key) => !KEY_RULES.has(key))
    .map((key) => `key ${key} has no host rule`);
  const tools = [...(meta.tools ?? []), ...meta.disallowed]
    .filter((tool) => !TOOL_ACTIONS.has(tool))
    .map((tool) => `tool ${tool} has no host action`);
  return [...keys, ...tools];
}

function roleFiles(
  role: string,
  meta: AgentMeta,
  skills: ReadonlyMap<string, string>,
  installedSkills: ReadonlySet<string>,
): [string, string][] {
  return [
    [agentPath(CODEX, role), renderCodex(role, meta, skills, installedSkills)],
    [agentPath(OPENCODE, role), renderOpencode(meta, skills, installedSkills)],
  ];
}

export function adapters(
  agents: ReadonlyMap<string, string>,
  skills: ReadonlyMap<string, string>,
  installedSkills: ReadonlySet<string>,
): Adapters {
  const files = new Map<string, string>();
  const problems = new Set<string>();
  for (const role of [...agents.keys()].sort()) {
    let meta: AgentMeta;
    try {
      meta = parseFrontmatter(agents.get(role) ?? "");
    } catch (error) {
      if (!(error instanceof FrontmatterError)) throw error;
      problems.add(`${agentSource(role)}: ${error.message}`);
      continue;
    }
    const found = sourceProblems(meta);
    try {
      for (const [path, text] of roleFiles(role, meta, skills, installedSkills)) {
        files.set(path, text);
      }
    } catch (error) {
      if (!(error instanceof UnrenderableRoleError)) throw error;
      found.push(error.message);
    }
    for (const problem of found) problems.add(`${agentSource(role)}: ${problem}`);
  }
  return { files, problems: [...problems].sort() };
}

export function generatedRole(path: string): string {
  const stem = parse(path).name;
  return stem.startsWith(AGENT_FILE_PREFIX) ? stem.slice(AGENT_FILE_PREFIX.length) : stem;
}

const UTF8 = new TextEncoder();

export function holdsText(content: Uint8Array, text: string): boolean {
  return Buffer.compare(content, UTF8.encode(text)) === 0;
}

export function drift(
  expected: ReadonlyMap<string, string>,
  present: ReadonlyMap<string, Uint8Array>,
): string[] {
  const lines: string[] = [];
  for (const path of new Set([...expected.keys(), ...present.keys()])) {
    const text = expected.get(path);
    const content = present.get(path);
    if (content === undefined) lines.push(`${path}: missing`);
    else if (text === undefined) lines.push(`${path}: no source role`);
    else if (!holdsText(content, text)) {
      lines.push(`${path}: differs from ${agentSource(generatedRole(path))}`);
    }
  }
  return lines.sort();
}

export function planWrite(
  expected: ReadonlyMap<string, string>,
  present: ReadonlyMap<string, Uint8Array>,
): WritePlan {
  const changed = new Map(
    [...expected].filter(([path, text]) => {
      const content = present.get(path);
      return content === undefined || !holdsText(content, text);
    }),
  );
  const stale = [...present.keys()].filter((path) => !expected.has(path)).sort();
  return { changed, stale };
}
