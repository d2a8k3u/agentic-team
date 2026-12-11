from __future__ import annotations

import argparse
import json
import re
import sys
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
BOOK_SCRIPTS_DIR = REPO_ROOT / "skills" / "agentic-team-flow" / "scripts"
AGENTS_DIR = Path("agents")
SKILLS_DIR = Path("skills")
FLOW_REFERENCES = SKILLS_DIR / "agentic-team-flow" / "references"
ROLES_PATH = FLOW_REFERENCES / "roles.md"
HANDOFFS_PATH = FLOW_REFERENCES / "handoffs.md"
BARS_DIR = FLOW_REFERENCES / "bars"
SKILL_FILE = "SKILL.md"
MARKDOWN_GLOB = "*.md"
CACHE_DIRS = frozenset({"__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache"})

FRONTMATTER_FENCE = "---"
SKILL_ITEM_PATTERN = re.compile(r"(?P<indent>(?:  )?)- (?P<skill>\S+)\s*")
KEY_LINE_PATTERN = re.compile(r"[A-Za-z_][\w-]*:")
TOOL_SEPARATOR = ","
NO_FRONTMATTER = "no frontmatter"
UNSUPPORTED_SKILLS_FORM = "unsupported skills: form"
UNSUPPORTED_DESCRIPTION_FORM = "unsupported description form"
JSON_STRING_START = '"'
UNSUPPORTED_DESCRIPTION_STARTS = ("'", ">", "|")

EDIT_TOOL = "Edit"
SKILL_TOOL = "Skill"
BASH_TOOL = "Bash"
BASE_REQUIRED_TOOLS = frozenset({EDIT_TOOL})
SKILL_LOADING_ROLES = (
    "engineer",
    "code-reviewer",
    "security-reviewer",
    "performance-reviewer",
    "planner",
)
REQUIRED_TOOLS: Mapping[str, frozenset[str]] = {
    **{role: BASE_REQUIRED_TOOLS | {SKILL_TOOL} for role in SKILL_LOADING_ROLES},
    "git-manager": frozenset({BASH_TOOL, EDIT_TOOL}),
}
FORBIDDEN_TOOLS = frozenset({"Agent"})
FALLBACK_EXEMPT_ROLES = frozenset({"engineer", "git-manager"})
FALLBACK_PATTERN = re.compile(r"(?:follows?|after) the PROBLEMS block")
SKILL_REF_PATTERN = re.compile(r"`([a-z][a-z0-9-]*)` skill")
STACK_TERMS = (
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
)
WORD_CHAR = "A-Za-z0-9_"
STACK_TERM_PATTERN = re.compile(
    rf"(?<![{WORD_CHAR}])(?:{'|'.join(map(re.escape, STACK_TERMS))})(?![{WORD_CHAR}])"
)

EXIT_OK = 0
EXIT_PROBLEMS = 1
EXIT_NOT_PLUGIN_ROOT = 2


class FrontmatterError(ValueError):
    pass


class NotPluginRootError(Exception):
    pass


@dataclass(frozen=True)
class AgentMeta:
    name: str | None
    description: str | None
    skills: tuple[str, ...]
    tools: tuple[str, ...] | None
    disallowed: tuple[str, ...]
    keys: tuple[str, ...]
    body: str
    model: str | None


def _tool_list(value: str) -> tuple[str, ...]:
    return tuple(
        tool for tool in (item.strip() for item in value.split(TOOL_SEPARATOR)) if tool
    )


def _description(value: str) -> str | None:
    text = value.strip()
    if not text:
        return None
    if text.startswith(UNSUPPORTED_DESCRIPTION_STARTS):
        raise FrontmatterError(UNSUPPORTED_DESCRIPTION_FORM)
    if not text.startswith(JSON_STRING_START):
        return text
    try:
        decoded = json.loads(text)
    except json.JSONDecodeError as error:
        raise FrontmatterError(UNSUPPORTED_DESCRIPTION_FORM) from error
    if not isinstance(decoded, str):
        raise FrontmatterError(UNSUPPORTED_DESCRIPTION_FORM)
    return decoded


def parse_frontmatter(text: str) -> AgentMeta:
    lines = text.splitlines()
    if not lines or lines[0] != FRONTMATTER_FENCE or FRONTMATTER_FENCE not in lines[1:]:
        raise FrontmatterError(NO_FRONTMATTER)
    closing = lines.index(FRONTMATTER_FENCE, 1)
    name: str | None = None
    description: str | None = None
    model: str | None = None
    keys: list[str] = []
    skills: list[str] = []
    tools: tuple[str, ...] | None = None
    disallowed: tuple[str, ...] = ()
    in_skills = False
    skills_indent: str | None = None
    for line in lines[1:closing]:
        if in_skills and not KEY_LINE_PATTERN.match(line):
            if not line.strip():
                continue
            item = SKILL_ITEM_PATTERN.fullmatch(line)
            if item is None or skills_indent not in (None, item["indent"]):
                raise FrontmatterError(UNSUPPORTED_SKILLS_FORM)
            skills_indent = item["indent"]
            skills.append(item["skill"])
            continue
        in_skills = False
        key, _, value = line.partition(":")
        if KEY_LINE_PATTERN.match(line):
            keys.append(key)
        if key == "name":
            name = value.strip() or None
        elif key == "description":
            description = _description(value)
        elif key == "skills":
            if value.strip():
                raise FrontmatterError(UNSUPPORTED_SKILLS_FORM)
            in_skills = True
        elif key == "tools":
            tools = _tool_list(value)
        elif key == "disallowedTools":
            disallowed = _tool_list(value)
        elif key == "model":
            model = value.strip() or None
    return AgentMeta(
        name=name,
        description=description,
        skills=tuple(skills),
        tools=tools,
        disallowed=disallowed,
        keys=tuple(keys),
        body="\n".join(lines[closing + 1 :]),
        model=model,
    )


def _source(stem: str) -> str:
    return f"{AGENTS_DIR.as_posix()}/{stem}.md"


def roster_problems(stems: Iterable[str], roles: frozenset[str]) -> list[str]:
    agents = frozenset(stems)
    extra = [f"{_source(stem)}: no roles.md heading" for stem in agents - roles]
    missing = [
        f"roles.md: role {role} has no {_source(role)}" for role in roles - agents
    ]
    return sorted(extra + missing)


def tool_available(tool: str, meta: AgentMeta) -> bool:
    granted = meta.tools is None or tool in meta.tools
    return granted and tool not in meta.disallowed


def tool_problems(stem: str, meta: AgentMeta) -> list[str]:
    required = REQUIRED_TOOLS.get(stem, BASE_REQUIRED_TOOLS)
    missing = [
        f"{_source(stem)}: missing tool {tool}"
        for tool in sorted(required)
        if not tool_available(tool, meta)
    ]
    forbidden = [
        f"{_source(stem)}: {tool} tool available"
        for tool in sorted(FORBIDDEN_TOOLS)
        if tool_available(tool, meta)
    ]
    return missing + forbidden


def fallback_problems(stem: str, body: str) -> list[str]:
    if stem in FALLBACK_EXEMPT_ROLES or FALLBACK_PATTERN.search(body):
        return []
    return [f"{_source(stem)}: no fallback after the PROBLEMS block"]


def skill_ref_problems(stem: str, body: str, skills: frozenset[str]) -> list[str]:
    named = frozenset(SKILL_REF_PATTERN.findall(body))
    return [
        f"{_source(stem)}: skill {skill} missing" for skill in sorted(named - skills)
    ]


def stack_term_problems(files: Mapping[str, str]) -> list[str]:
    return [
        f"{path}:{number}: stack term {term[0]}"
        for path, text in files.items()
        for number, line in enumerate(text.splitlines(), start=1)
        for term in STACK_TERM_PATTERN.finditer(line)
    ]


def problems(
    agents: Mapping[str, AgentMeta],
    skills_present: frozenset[str],
) -> list[str]:
    found: list[str] = []
    for stem, meta in agents.items():
        source = _source(stem)
        if meta.name is None:
            found.append(f"{source}: name missing")
        elif meta.name != stem:
            found.append(f"{source}: name {meta.name} differs from file stem")
        found.extend(
            f"{source}: skill {skill} missing (skills/{skill}/{SKILL_FILE})"
            for skill in meta.skills
            if skill not in skills_present
        )
        found.extend(tool_problems(stem, meta))
        found.extend(fallback_problems(stem, meta.body))
        found.extend(skill_ref_problems(stem, meta.body, skills_present))
    return sorted(found)


def _read(root: Path, relative: Path) -> str:
    try:
        return (root / relative).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as error:
        reason = f"cannot read {relative.as_posix()} ({error})"
        raise NotPluginRootError(reason) from error


def _scanned(relative: Path) -> bool:
    in_cache = not CACHE_DIRS.isdisjoint(relative.parts)
    return not in_cache and not relative.is_relative_to(BARS_DIR)


def _skill_texts(root: Path) -> dict[str, str]:
    paths = sorted(
        path.relative_to(root) for path in (root / SKILLS_DIR).rglob(MARKDOWN_GLOB)
    )
    return {path.as_posix(): _read(root, path) for path in paths if _scanned(path)}


def _reference(texts: Mapping[str, str], relative: Path) -> str:
    text = texts.get(relative.as_posix())
    if text is None:
        raise NotPluginRootError(f"cannot read {relative.as_posix()} (missing)")
    return text


@dataclass(frozen=True)
class FlowRules:
    roles: frozenset[str]
    handoff_rows: int
    problems: tuple[str, ...]


NO_FLOW_RULES = FlowRules(roles=frozenset(), handoff_rows=0, problems=())


def _flow_rules(skill_texts: Mapping[str, str]) -> FlowRules:
    sys.path.insert(0, str(BOOK_SCRIPTS_DIR))
    from book import handoff_problems, load_roles, parse_handoffs

    roles = load_roles(_reference(skill_texts, ROLES_PATH))
    rows, found = parse_handoffs(_reference(skill_texts, HANDOFFS_PATH))
    found.extend(handoff_problems(rows, roles))
    matrix_problems = tuple(f"{HANDOFFS_PATH.name}: {problem}" for problem in found)
    return FlowRules(roles=roles, handoff_rows=len(rows), problems=matrix_problems)


def _skills_present(root: Path) -> frozenset[str]:
    skill_files = (root / SKILLS_DIR).glob(f"*/{SKILL_FILE}")
    return frozenset(path.parent.name for path in skill_files)


def _report(root: Path) -> int:
    if not (root / AGENTS_DIR).is_dir():
        raise NotPluginRootError(f"no {AGENTS_DIR.as_posix()}/ directory")
    agent_texts = {
        path.stem: _read(root, path.relative_to(root))
        for path in sorted((root / AGENTS_DIR).glob(MARKDOWN_GLOB))
    }
    skill_texts = _skill_texts(root)
    has_skills = (root / SKILLS_DIR).is_dir()
    rules = _flow_rules(skill_texts) if has_skills else NO_FLOW_RULES
    agents: dict[str, AgentMeta] = {}
    found = list(rules.problems)
    for stem, text in agent_texts.items():
        try:
            agents[stem] = parse_frontmatter(text)
        except FrontmatterError as error:
            found.append(f"{_source(stem)}: {error}")
    found.extend(problems(agents, _skills_present(root)))
    found.extend(roster_problems(agent_texts, rules.roles))
    scanned = {_source(stem): text for stem, text in agent_texts.items()}
    found.extend(stack_term_problems(scanned | skill_texts))
    if found:
        print("\n".join(sorted(found)), file=sys.stderr)
        return EXIT_PROBLEMS
    skill_refs = sum(len(meta.skills) for meta in agents.values())
    print(
        f"ok: {len(agents)} agents, {skill_refs} skill refs, "
        f"{rules.handoff_rows} handoff rows"
    )
    return EXIT_OK


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="check_agents.py")
    parser.add_argument("root", nargs="?", type=Path, default=REPO_ROOT)
    return parser


def main(argv: list[str]) -> int:
    root = _parser().parse_args(argv).root
    try:
        return _report(root)
    except NotPluginRootError as error:
        print(f"not a plugin root: {error}", file=sys.stderr)
        return EXIT_NOT_PLUGIN_ROOT


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
