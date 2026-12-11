from __future__ import annotations

import argparse
import json
import sys
import tempfile
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from enum import Enum
from pathlib import Path

from check_agents import (
    AGENTS_DIR,
    MARKDOWN_GLOB,
    REPO_ROOT,
    SKILL_FILE,
    SKILLS_DIR,
    AgentMeta,
    FrontmatterError,
    parse_frontmatter,
    tool_available,
)

sys.path.insert(0, str(REPO_ROOT / "hosts"))
from host_install import (
    AGENT_FILE_PREFIX,
    AGENT_ID_PREFIX,
    FLOW_SKILL,
    HOSTS,
    PLUGIN_ROOT,
    Host,
    InstallEnvironmentError,
    PluginPathError,
    host_text,
    installed_skill_dir,
    installed_skill_files,
    reject_symlink,
    write_atomically,
)

HOSTS_DIR = Path("hosts")
HOST_AGENTS_DIR = "agents"
CODEX = HOSTS["codex"]
OPENCODE = HOSTS["opencode"]
OPENCODE_MODE = "subagent"
SKILL_BASE_LINE = "Base directory for this skill: "
FILE_ENCODING = "utf-8"

EXIT_OK = 0
EXIT_PROBLEMS = 1
EXIT_ENVIRONMENT = 2


class KeyTreatment(Enum):
    RENDERED = "rendered"
    INLINED = "inlined"
    PERMISSIONS = "permissions"
    DROPPED = "dropped"


@dataclass(frozen=True)
class KeyRule:
    codex: KeyTreatment
    opencode: KeyTreatment


KEY_RULES: Mapping[str, KeyRule] = {
    "name": KeyRule(codex=KeyTreatment.RENDERED, opencode=KeyTreatment.DROPPED),
    "description": KeyRule(codex=KeyTreatment.RENDERED, opencode=KeyTreatment.RENDERED),
    "skills": KeyRule(codex=KeyTreatment.INLINED, opencode=KeyTreatment.INLINED),
    "tools": KeyRule(codex=KeyTreatment.DROPPED, opencode=KeyTreatment.PERMISSIONS),
    "disallowedTools": KeyRule(
        codex=KeyTreatment.DROPPED, opencode=KeyTreatment.PERMISSIONS
    ),
    "model": KeyRule(codex=KeyTreatment.DROPPED, opencode=KeyTreatment.DROPPED),
    "effort": KeyRule(codex=KeyTreatment.DROPPED, opencode=KeyTreatment.DROPPED),
    "color": KeyRule(codex=KeyTreatment.DROPPED, opencode=KeyTreatment.DROPPED),
}

TOOL_ACTIONS: Mapping[str, str | None] = {
    "Read": "read",
    "Grep": "grep",
    "Glob": "glob",
    "Bash": "shell",
    "Edit": "edit",
    "Write": "edit",
    "WebFetch": "webfetch",
    "WebSearch": "websearch",
    "Skill": "skill",
    "Agent": "subagent",
    "NotebookEdit": None,
    "TodoWrite": None,
}

HOST_ACTIONS = (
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
)

DENY = "deny"
ALLOW = "allow"
ANY_RESOURCE = "*"
MCP_ACTIONS = "*_*"
EXTERNAL_DIRECTORY = "external_directory"
FLOW_SCRATCH_DIRS = "/private/tmp/cm-flow-*"

BASIC_STRING_ESCAPES = {
    ord("\\"): "\\\\",
    ord('"'): '\\"',
    **{code: f"\\u{code:04X}" for code in (*range(0x20), 0x7F) if chr(code) != "\t"},
}
MULTILINE_STRING_ESCAPES = {
    code: escape for code, escape in BASIC_STRING_ESCAPES.items() if chr(code) != "\n"
}


class UnrenderableRoleError(ValueError):
    pass


class HostAgentsEnvironmentError(Exception):
    pass


@dataclass(frozen=True)
class PermissionRule:
    action: str
    resource: str
    effect: str


@dataclass(frozen=True)
class Adapters:
    files: Mapping[str, str]
    problems: tuple[str, ...]


def host_skills_dir(host: Host) -> str:
    return f"~/{host.skills_home}"


MCP_TOOLS_RULE = PermissionRule(MCP_ACTIONS, ANY_RESOURCE, DENY)
FLOW_DIR_RULES = (
    PermissionRule(
        EXTERNAL_DIRECTORY,
        f"{installed_skill_dir(FLOW_SKILL, host_skills_dir(OPENCODE))}/*",
        ALLOW,
    ),
    PermissionRule(EXTERNAL_DIRECTORY, FLOW_SCRATCH_DIRS, ALLOW),
)


ACTION_TOOLS: Mapping[str, tuple[str, ...]] = {
    action: tuple(tool for tool, mapped in TOOL_ACTIONS.items() if mapped == action)
    for action in sorted({mapped for mapped in TOOL_ACTIONS.values() if mapped})
}


def granted_actions(meta: AgentMeta) -> frozenset[str]:
    return frozenset(
        action
        for action, tools in ACTION_TOOLS.items()
        if all(tool_available(tool, meta) for tool in tools)
    )


def opencode_permissions(meta: AgentMeta) -> tuple[PermissionRule, ...]:
    denied = sorted(set(HOST_ACTIONS) - granted_actions(meta))
    action_rules = tuple(
        PermissionRule(action, ANY_RESOURCE, DENY) for action in denied
    )
    mcp_rules = (MCP_TOOLS_RULE,) if meta.tools is not None else ()
    return action_rules + mcp_rules + FLOW_DIR_RULES


def hosted(text: str, skills_dir: str) -> str:
    try:
        return host_text(text, skills_dir).strip("\n")
    except PluginPathError as error:
        raise UnrenderableRoleError(
            f"unsupported {PLUGIN_ROOT} path: {error}"
        ) from error


def skill_body(skill: str, skills: Mapping[str, str]) -> str:
    text = skills.get(skill)
    if text is None:
        raise UnrenderableRoleError(
            f"skill {skill} missing ({SKILLS_DIR.as_posix()}/{skill}/{SKILL_FILE})"
        )
    try:
        return parse_frontmatter(text).body
    except FrontmatterError as error:
        raise UnrenderableRoleError(f"skill {skill}: {error}") from error


def instructions(
    meta: AgentMeta,
    skills: Mapping[str, str],
    installed_skills: frozenset[str],
    host: Host,
) -> str:
    skills_dir = host_skills_dir(host)
    blocks = [hosted(meta.body, skills_dir)]
    for skill in meta.skills:
        if skill in installed_skills:
            blocks.append(SKILL_BASE_LINE + installed_skill_dir(skill, skills_dir))
        blocks.append(hosted(skill_body(skill, skills), skills_dir))
    return "\n\n".join(blocks) + "\n"


def description(meta: AgentMeta) -> str:
    if meta.description is None:
        raise UnrenderableRoleError("description missing")
    return meta.description


def render_codex(
    role: str,
    meta: AgentMeta,
    skills: Mapping[str, str],
    installed_skills: frozenset[str],
) -> str:
    name = (AGENT_ID_PREFIX + role).translate(BASIC_STRING_ESCAPES)
    summary = description(meta).translate(BASIC_STRING_ESCAPES)
    text = instructions(meta, skills, installed_skills, CODEX).translate(
        MULTILINE_STRING_ESCAPES
    )
    return (
        f'name = "{name}"\n'
        f'description = "{summary}"\n'
        f'developer_instructions = """\n{text}"""\n'
    )


def render_opencode(
    role: str,
    meta: AgentMeta,
    skills: Mapping[str, str],
    installed_skills: frozenset[str],
) -> str:
    summary = json.dumps(description(meta), ensure_ascii=False)
    lines = ["---", f"description: {summary}", f"mode: {OPENCODE_MODE}", "permissions:"]
    for rule in opencode_permissions(meta):
        lines.append(f"  - action: {json.dumps(rule.action)}")
        lines.append(f"    resource: {json.dumps(rule.resource)}")
        lines.append(f"    effect: {rule.effect}")
    lines.append("---")
    return (
        "\n".join(lines) + "\n" + instructions(meta, skills, installed_skills, OPENCODE)
    )


def agent_source(role: str) -> str:
    return f"{AGENTS_DIR.as_posix()}/{role}.md"


def host_agents_dir(host: Host) -> Path:
    return HOSTS_DIR / host.name / HOST_AGENTS_DIR


def agent_path(host: Host, role: str) -> str:
    file_name = f"{AGENT_FILE_PREFIX}{role}{host.agent_suffix}"
    return (host_agents_dir(host) / file_name).as_posix()


def source_problems(meta: AgentMeta) -> list[str]:
    keys = [f"key {key} has no host rule" for key in meta.keys if key not in KEY_RULES]
    tools = [
        f"tool {tool} has no host action"
        for tool in (*(meta.tools or ()), *meta.disallowed)
        if tool not in TOOL_ACTIONS
    ]
    return keys + tools


def role_files(
    role: str,
    meta: AgentMeta,
    skills: Mapping[str, str],
    installed_skills: frozenset[str],
) -> dict[str, str]:
    return {
        agent_path(CODEX, role): render_codex(role, meta, skills, installed_skills),
        agent_path(OPENCODE, role): render_opencode(
            role, meta, skills, installed_skills
        ),
    }


def adapters(
    agents: Mapping[str, str],
    skills: Mapping[str, str],
    installed_skills: frozenset[str],
) -> Adapters:
    files: dict[str, str] = {}
    problems: set[str] = set()
    for role in sorted(agents):
        try:
            meta = parse_frontmatter(agents[role])
        except FrontmatterError as error:
            problems.add(f"{agent_source(role)}: {error}")
            continue
        found = source_problems(meta)
        try:
            rendered = role_files(role, meta, skills, installed_skills)
        except UnrenderableRoleError as error:
            found.append(str(error))
        else:
            files.update(rendered)
        problems.update(f"{agent_source(role)}: {problem}" for problem in found)
    return Adapters(files=files, problems=tuple(sorted(problems)))


def generated_role(path: str) -> str:
    return Path(path).stem.removeprefix(AGENT_FILE_PREFIX)


def drift(expected: Mapping[str, str], present: Mapping[str, str]) -> list[str]:
    lines: list[str] = []
    for path in expected.keys() | present.keys():
        if path not in present:
            lines.append(f"{path}: missing")
        elif path not in expected:
            lines.append(f"{path}: no source role")
        elif present[path] != expected[path]:
            lines.append(f"{path}: differs from {agent_source(generated_role(path))}")
    return sorted(lines)


def read_source(root: Path, path: Path) -> str:
    try:
        return path.read_text(encoding=FILE_ENCODING)
    except (OSError, UnicodeDecodeError) as error:
        relative = path.relative_to(root).as_posix()
        raise HostAgentsEnvironmentError(f"cannot read {relative} ({error})") from error


def agent_texts(root: Path) -> dict[str, str]:
    agents_dir = root / AGENTS_DIR
    if not agents_dir.is_dir():
        raise HostAgentsEnvironmentError(f"no {AGENTS_DIR.as_posix()}/ directory")
    texts = {
        path.stem: read_source(root, path)
        for path in sorted(agents_dir.glob(MARKDOWN_GLOB))
    }
    if not texts:
        raise HostAgentsEnvironmentError(f"{AGENTS_DIR.as_posix()}/ holds no agent")
    return texts


def skill_texts(root: Path) -> dict[str, str]:
    skill_files = sorted((root / SKILLS_DIR).glob(f"*/{SKILL_FILE}"))
    return {path.parent.name: read_source(root, path) for path in skill_files}


def skills_with_installed_files(root: Path) -> frozenset[str]:
    names: set[str] = set()
    for skill_dir in sorted((root / SKILLS_DIR).glob("*")):
        reject_symlink(root, skill_dir)
        if skill_dir.is_dir() and installed_skill_files(root, skill_dir):
            names.add(skill_dir.name)
    return frozenset(names)


def present_files(root: Path) -> dict[str, str]:
    present: dict[str, str] = {}
    for host in HOSTS.values():
        pattern = f"{AGENT_FILE_PREFIX}*{host.agent_suffix}"
        for path in sorted((root / host_agents_dir(host)).glob(pattern)):
            text = path.read_bytes().decode(FILE_ENCODING, errors="surrogateescape")
            present[path.relative_to(root).as_posix()] = text
    return present


def prepare_output_dirs(root: Path) -> None:
    for host in HOSTS.values():
        directory = root / host_agents_dir(host)
        try:
            directory.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryFile(dir=directory):
                pass
        except OSError as error:
            raise HostAgentsEnvironmentError(
                f"cannot write {host_agents_dir(host).as_posix()} ({error})"
            ) from error


def report(lines: Iterable[str]) -> int:
    print("\n".join(lines), file=sys.stderr)
    return EXIT_PROBLEMS


def check(root: Path, expected: Mapping[str, str]) -> int:
    found = drift(expected, present_files(root))
    if found:
        return report(found)
    print(f"ok: {len(expected)} host agent files in sync")
    return EXIT_OK


def write(root: Path, expected: Mapping[str, str]) -> int:
    prepare_output_dirs(root)
    present = present_files(root)
    changed = {
        path: text for path, text in expected.items() if present.get(path) != text
    }
    stale = sorted(present.keys() - expected.keys())
    for path, text in changed.items():
        write_atomically(root / path, text.encode(FILE_ENCODING))
    for path in stale:
        (root / path).unlink()
    print(
        f"ok: {len(expected)} host agent files, "
        f"{len(changed)} written, {len(stale)} removed"
    )
    return EXIT_OK


def run(root: Path, check_only: bool) -> int:
    generated = adapters(
        agent_texts(root), skill_texts(root), skills_with_installed_files(root)
    )
    if generated.problems:
        return report(generated.problems)
    if check_only:
        return check(root, generated.files)
    return write(root, generated.files)


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(
        prog="host_agents.py",
        description="Render agents/*.md into Codex and OpenCode agent files.",
    )
    result.add_argument(
        "--check",
        action="store_true",
        help="report drift between agents/ and hosts/ without writing",
    )
    result.add_argument("root", nargs="?", type=Path, default=REPO_ROOT)
    return result


def main(argv: list[str]) -> int:
    args = parser().parse_args(argv)
    try:
        return run(args.root, args.check)
    except (HostAgentsEnvironmentError, InstallEnvironmentError, OSError) as error:
        print(error, file=sys.stderr)
        return EXIT_ENVIRONMENT


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
