import { dirname, join } from "node:path";
import {
  HANDOFFS_NAME,
  handoffProblems,
  loadRoles,
  parseHandoffs,
} from "../skills/agentic-team-flow/scripts/book_core.ts";

export const REPO_ROOT = dirname(import.meta.dirname);
export const BOOK_SCRIPTS_DIR = join(REPO_ROOT, "skills", "agentic-team-flow", "scripts");
export const AGENTS_DIR = "agents";
export const SKILLS_DIR = "skills";
export const FLOW_REFERENCES = `${SKILLS_DIR}/agentic-team-flow/references`;
export const ROLES_PATH = `${FLOW_REFERENCES}/roles.md`;
export const HANDOFFS_PATH = `${FLOW_REFERENCES}/${HANDOFFS_NAME}`;
export const BARS_DIR = `${FLOW_REFERENCES}/bars`;
export const SKILL_FILE = "SKILL.md";
export const MARKDOWN_SUFFIX = ".md";
export const MARKDOWN_GLOB = `*${MARKDOWN_SUFFIX}`;
export const CACHE_DIRS: ReadonlySet<string> = new Set([
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "node_modules",
]);

export const FRONTMATTER_FENCE = "---";
const SKILL_ITEM_PATTERN = /^(?<indent>(?: {2})?)- (?<skill>\S+)\s*$/;
const KEY_LINE_PATTERN = /^[A-Za-z_][\p{L}\p{N}_-]*:/u;
const KEY_SEPARATOR = ":";
const TOOL_SEPARATOR = ",";
const NO_FRONTMATTER = "no frontmatter";
const UNSUPPORTED_SKILLS_FORM = "unsupported skills: form";
const UNSUPPORTED_DESCRIPTION_FORM = "unsupported description form";
const JSON_STRING_START = '"';
const UNSUPPORTED_DESCRIPTION_STARTS = ["'", ">", "|"];
const LINE_BREAK = "\n";
const CARRIAGE_RETURN = "\r";

const EDIT_TOOL = "Edit";
const SKILL_TOOL = "Skill";
const BASH_TOOL = "Bash";
const BASE_REQUIRED_TOOLS: ReadonlySet<string> = new Set([EDIT_TOOL]);
const SKILL_LOADING_ROLES = [
  "engineer",
  "code-reviewer",
  "security-reviewer",
  "performance-reviewer",
  "planner",
];
const REQUIRED_TOOLS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ...SKILL_LOADING_ROLES.map((role): [string, ReadonlySet<string>] => [
    role,
    new Set([...BASE_REQUIRED_TOOLS, SKILL_TOOL]),
  ]),
  ["git-manager", new Set([BASH_TOOL, EDIT_TOOL])],
]);
const RETRO_ROLE = "retro";
export const SUPPORT_AGENTS: ReadonlyMap<string, readonly string[]> = new Map([
  ["flow-reader", ["Read", "Grep", "Glob"]],
]);
const EXACT_TOOLS: ReadonlyMap<string, readonly string[]> = new Map([
  ...SUPPORT_AGENTS,
  [RETRO_ROLE, ["Read", "Grep", "Glob", BASH_TOOL]],
]);
export const CLAUDE_CODE_ONLY_AGENTS: ReadonlySet<string> = new Set([
  ...SUPPORT_AGENTS.keys(),
  RETRO_ROLE,
]);
const FORBIDDEN_TOOLS: ReadonlySet<string> = new Set(["Agent"]);
const FALLBACK_EXEMPT_ROLES: ReadonlySet<string> = new Set(["engineer", "git-manager", RETRO_ROLE]);
const FALLBACK_PATTERN = /(?:follows?|after) the PROBLEMS block/;
const SKILL_REF_PATTERN = /`([a-z][a-z0-9-]*)` skill/g;
export const STACK_TERMS: readonly string[] = [
  "Django",
  "DRF",
  "Celery",
  "select_related",
  "prefetch_related",
  "Vue",
  "Nuxt",
  "Pinia",
  "PrimeVue",
  "React",
  "Angular",
  "Svelte",
  "Tailwind",
  "PostgreSQL",
  "Postgres",
  "MySQL",
  "Redis",
  "FastAPI",
  "Flask",
  "Rails",
  "Laravel",
  "Figma",
  "Langfuse",
  "Kubernetes",
  "Terraform",
  "pytest",
  "ruff",
  "mypy",
  "vitest",
  "jest",
  "npm",
  "pnpm",
  "yarn",
  "cargo",
  "go test",
  "manage.py",
];
const WORD_CHAR = "A-Za-z0-9_";
const REGEX_SYNTAX = /[\\^$.*+?()[\]{}|]/g;
const STACK_TERM_PATTERN = new RegExp(
  `(?<![${WORD_CHAR}])(?:${STACK_TERMS.map(escapeRegex).join("|")})(?![${WORD_CHAR}])`,
  "g",
);

export const EXIT_OK = 0;
export const EXIT_PROBLEMS = 1;
export const EXIT_NOT_PLUGIN_ROOT = 2;

export class FrontmatterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrontmatterError";
  }
}

export interface AgentMeta {
  readonly name: string | null;
  readonly description: string | null;
  readonly skills: readonly string[];
  readonly tools: readonly string[] | null;
  readonly disallowed: readonly string[];
  readonly keys: readonly string[];
  readonly body: string;
  readonly model: string | null;
}

export interface FlowRules {
  readonly roles: ReadonlySet<string>;
  readonly handoffRows: number;
  readonly problems: readonly string[];
}

export const NO_FLOW_RULES: FlowRules = { roles: new Set(), handoffRows: 0, problems: [] };

function escapeRegex(text: string): string {
  return text.replace(REGEX_SYNTAX, "\\$&");
}

export function textLines(text: string): string[] {
  const lines = text.split(LINE_BREAK);
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) => (line.endsWith(CARRIAGE_RETURN) ? line.slice(0, -1) : line));
}

function partition(text: string, separator: string): [string, string] {
  const index = text.indexOf(separator);
  if (index === -1) return [text, ""];
  return [text.slice(0, index), text.slice(index + separator.length)];
}

function orNull(text: string): string | null {
  return text === "" ? null : text;
}

function toolList(value: string): string[] {
  return value
    .split(TOOL_SEPARATOR)
    .map((item) => item.trim())
    .filter((tool) => tool !== "");
}

function description(value: string): string | null {
  const text = value.trim();
  if (text === "") return null;
  if (UNSUPPORTED_DESCRIPTION_STARTS.some((start) => text.startsWith(start))) {
    throw new FrontmatterError(UNSUPPORTED_DESCRIPTION_FORM);
  }
  if (!text.startsWith(JSON_STRING_START)) return text;
  let decoded: unknown;
  try {
    decoded = JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) throw new FrontmatterError(UNSUPPORTED_DESCRIPTION_FORM);
    throw error;
  }
  if (typeof decoded !== "string") throw new FrontmatterError(UNSUPPORTED_DESCRIPTION_FORM);
  return decoded;
}

export function parseFrontmatter(text: string): AgentMeta {
  const lines = textLines(text);
  const closing = lines.indexOf(FRONTMATTER_FENCE, 1);
  if (lines[0] !== FRONTMATTER_FENCE || closing === -1) {
    throw new FrontmatterError(NO_FRONTMATTER);
  }
  let name: string | null = null;
  let parsedDescription: string | null = null;
  let model: string | null = null;
  const keys: string[] = [];
  const skills: string[] = [];
  let tools: string[] | null = null;
  let disallowed: string[] = [];
  let inSkills = false;
  let skillsIndent: string | null = null;
  for (const line of lines.slice(1, closing)) {
    const isKeyLine = KEY_LINE_PATTERN.test(line);
    if (inSkills && !isKeyLine) {
      if (line.trim() === "") continue;
      const item = SKILL_ITEM_PATTERN.exec(line)?.groups;
      const indent = item?.indent;
      const skill = item?.skill;
      if (indent === undefined || skill === undefined) {
        throw new FrontmatterError(UNSUPPORTED_SKILLS_FORM);
      }
      if (skillsIndent !== null && skillsIndent !== indent) {
        throw new FrontmatterError(UNSUPPORTED_SKILLS_FORM);
      }
      skillsIndent = indent;
      skills.push(skill);
      continue;
    }
    inSkills = false;
    const [key, value] = partition(line, KEY_SEPARATOR);
    if (isKeyLine) keys.push(key);
    if (key === "name") {
      name = orNull(value.trim());
    } else if (key === "description") {
      parsedDescription = description(value);
    } else if (key === "skills") {
      if (value.trim() !== "") throw new FrontmatterError(UNSUPPORTED_SKILLS_FORM);
      inSkills = true;
    } else if (key === "tools") {
      tools = toolList(value);
    } else if (key === "disallowedTools") {
      disallowed = toolList(value);
    } else if (key === "model") {
      model = orNull(value.trim());
    }
  }
  return {
    name,
    description: parsedDescription,
    skills,
    tools,
    disallowed,
    keys,
    body: lines.slice(closing + 1).join(LINE_BREAK),
    model,
  };
}

export function agentSource(stem: string): string {
  return `${AGENTS_DIR}/${stem}${MARKDOWN_SUFFIX}`;
}

export function rosterProblems(stems: Iterable<string>, roles: ReadonlySet<string>): string[] {
  const agents = new Set(stems);
  const extra = [...agents]
    .filter((stem) => !roles.has(stem) && !SUPPORT_AGENTS.has(stem))
    .map((stem) => `${agentSource(stem)}: no roles.md heading`);
  const missing = [...roles]
    .filter((role) => !agents.has(role))
    .map((role) => `roles.md: role ${role} has no ${agentSource(role)}`);
  const supportAsRole = [...roles]
    .filter((role) => SUPPORT_AGENTS.has(role))
    .map((role) => `roles.md: ${role} is a support agent`);
  return [...extra, ...missing, ...supportAsRole].sort();
}

export function toolAvailable(tool: string, meta: AgentMeta): boolean {
  const granted = meta.tools === null || meta.tools.includes(tool);
  return granted && !meta.disallowed.includes(tool);
}

function grantsExactly(granted: readonly string[] | null, tools: readonly string[]): boolean {
  return granted !== null && [...granted].sort().join() === [...tools].sort().join();
}

export function toolProblems(stem: string, meta: AgentMeta): string[] {
  const exactTools = EXACT_TOOLS.get(stem);
  if (exactTools !== undefined) {
    if (grantsExactly(meta.tools, exactTools)) return [];
    return [`${agentSource(stem)}: tools differ from ${exactTools.join(", ")}`];
  }
  const required = REQUIRED_TOOLS.get(stem) ?? BASE_REQUIRED_TOOLS;
  const missing = [...required]
    .sort()
    .filter((tool) => !toolAvailable(tool, meta))
    .map((tool) => `${agentSource(stem)}: missing tool ${tool}`);
  const forbidden = [...FORBIDDEN_TOOLS]
    .sort()
    .filter((tool) => toolAvailable(tool, meta))
    .map((tool) => `${agentSource(stem)}: ${tool} tool available`);
  return [...missing, ...forbidden];
}

export function fallbackProblems(stem: string, body: string): string[] {
  const exempt = FALLBACK_EXEMPT_ROLES.has(stem) || SUPPORT_AGENTS.has(stem);
  if (exempt || FALLBACK_PATTERN.test(body)) return [];
  return [`${agentSource(stem)}: no fallback after the PROBLEMS block`];
}

export function skillRefProblems(
  stem: string,
  body: string,
  skills: ReadonlySet<string>,
): string[] {
  const named = new Set(
    Array.from(body.matchAll(SKILL_REF_PATTERN)).flatMap(([, skill]) =>
      skill === undefined ? [] : [skill],
    ),
  );
  return [...named]
    .filter((skill) => !skills.has(skill))
    .sort()
    .map((skill) => `${agentSource(stem)}: skill ${skill} missing`);
}

export function stackTermProblems(files: ReadonlyMap<string, string>): string[] {
  return [...files].flatMap(([path, text]) =>
    textLines(text).flatMap((line, index) =>
      Array.from(
        line.matchAll(STACK_TERM_PATTERN),
        (term) => `${path}:${index + 1}: stack term ${term[0]}`,
      ),
    ),
  );
}

export function problems(
  agents: ReadonlyMap<string, AgentMeta>,
  skillsPresent: ReadonlySet<string>,
): string[] {
  const found: string[] = [];
  for (const [stem, meta] of agents) {
    const source = agentSource(stem);
    if (meta.name === null) {
      found.push(`${source}: name missing`);
    } else if (meta.name !== stem) {
      found.push(`${source}: name ${meta.name} differs from file stem`);
    }
    found.push(
      ...meta.skills
        .filter((skill) => !skillsPresent.has(skill))
        .map((skill) => `${source}: skill ${skill} missing (skills/${skill}/${SKILL_FILE})`),
      ...toolProblems(stem, meta),
      ...fallbackProblems(stem, meta.body),
      ...skillRefProblems(stem, meta.body, skillsPresent),
    );
  }
  return found.sort();
}

export function flowRules(rolesText: string, handoffsText: string): FlowRules {
  const roles = loadRoles(rolesText);
  const { rows, problems: found } = parseHandoffs(handoffsText);
  found.push(...handoffProblems(rows, roles));
  return {
    roles,
    handoffRows: rows.length,
    problems: found.map((problem) => `${HANDOFFS_NAME}: ${problem}`),
  };
}
