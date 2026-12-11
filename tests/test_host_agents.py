import json
import math
import os
import re
import shutil
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path

import pytest
import tomllib
from check_agents import AgentMeta, parse_frontmatter, tool_available
from host_agents import main, opencode_permissions, render_codex
from host_install import HOSTS, desired_files, installed_skill_dir

REPO_ROOT = Path(__file__).resolve().parent.parent
GENERATOR = REPO_ROOT / "ci" / "host_agents.py"
CLI_TIMEOUT_SECONDS = 60
ROLES = tuple(sorted(path.stem for path in (REPO_ROOT / "agents").glob("*.md")))
CODEX_DIR = Path("hosts/codex/agents")
OPENCODE_DIR = Path("hosts/opencode/agents")
CODEX_SKILLS = "~/.agents/skills"
OPENCODE_SKILLS = "~/.config/opencode/skills"
PLUGIN_ROOT_NAME = "CLAUDE_PLUGIN_ROOT"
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
SINGLE_TOOL_ACTIONS = {
    "Read": "read",
    "Grep": "grep",
    "Glob": "glob",
    "Bash": "shell",
    "WebFetch": "webfetch",
    "WebSearch": "websearch",
    "Skill": "skill",
    "Agent": "subagent",
}
EDIT_TOOLS = ("Edit", "Write")
MCP_DENY = ("*_*", "*", "deny")
FLOW_DIR_ALLOWS = [
    ("external_directory", "~/.config/opencode/skills/agentic-team-flow/*", "allow"),
    ("external_directory", "/private/tmp/cm-flow-*", "allow"),
]
PERMISSION_ITEM = re.compile(
    r'^  - action: "(.*)"\n    resource: "(.*)"\n    effect: (\w+)$', re.MULTILINE
)
FRONTMATTER_KEY = re.compile(r"^[A-Za-z_][\w-]*(?=:)", re.MULTILINE)
UNRESOLVED_SEGMENT = re.compile(r"\{[^{}/]*\}")
PATH_TRAILING_PUNCTUATION = ".,:;"
BASE_DIRECTORY_LINE = re.compile(r"^Base directory for this skill: (.+)$", re.MULTILINE)
BUNDLED_TDD = f"{OPENCODE_SKILLS}/agentic-team-flow/bundled/tdd"
P95_RUNS = 20
P95_BUDGET_SECONDS = 1.0

Rule = tuple[str, str, str]


def denied(*actions: str) -> list[Rule]:
    return [(action, "*", "deny") for action in actions]


def codex_file(root: Path, role: str) -> Path:
    return root / CODEX_DIR / f"agentic-team-{role}.toml"


def opencode_file(root: Path, role: str) -> Path:
    return root / OPENCODE_DIR / f"agentic-team-{role}.md"


def agent_meta(role: str) -> AgentMeta:
    return parse_frontmatter((REPO_ROOT / "agents" / f"{role}.md").read_text())


def split_frontmatter(text: str) -> tuple[str, str]:
    assert text.startswith("---\n")
    frontmatter, body = text.removeprefix("---\n").split("\n---\n", 1)
    return frontmatter, body


def snapshot(directory: Path) -> dict[str, bytes]:
    return {
        str(path.relative_to(directory)): path.read_bytes()
        for path in sorted(directory.rglob("*"))
        if path.is_file()
    }


def copy_sources(root: Path) -> Path:
    shutil.copytree(REPO_ROOT / "agents", root / "agents")
    shutil.copytree(REPO_ROOT / "skills", root / "skills")
    return root


def base_directories(text: str) -> list[str]:
    return BASE_DIRECTORY_LINE.findall(text)


def run(capsys: pytest.CaptureFixture[str], *argv: str) -> tuple[int, str, str]:
    capsys.readouterr()
    code = main(list(argv))
    out, err = capsys.readouterr()
    return code, out, err


def run_cli(*args: str, seed: str = "0") -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(GENERATOR), *args],
        env={"PATH": os.environ.get("PATH", os.defpath), "PYTHONHASHSEED": seed},
        capture_output=True,
        text=True,
        timeout=CLI_TIMEOUT_SECONDS,
        check=False,
    )


def edit(path: Path, old: str, new: str) -> None:
    text = path.read_text()
    assert old in text
    path.write_text(text.replace(old, new, 1))


@pytest.fixture
def tree(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> Path:
    root = copy_sources(tmp_path / "repo")
    assert run(capsys, str(root))[0] == 0
    return root


def test_tree_is_in_sync(capsys: pytest.CaptureFixture[str]) -> None:
    assert run(capsys, "--check") == (
        0,
        f"ok: {2 * len(ROLES)} host agent files in sync\n",
        "",
    )


def test_body_edit_is_drift_naming_the_file(
    tree: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    with (tree / "agents" / "engineer.md").open("a") as stream:
        stream.write("One more line.\n")

    code, _, err = run(capsys, "--check", str(tree))

    assert code == 1
    assert err.splitlines() == [
        "hosts/codex/agents/agentic-team-engineer.toml: differs from agents/engineer.md",
        "hosts/opencode/agents/agentic-team-engineer.md: differs from agents/engineer.md",
    ]


def test_deleted_generated_file_is_drift(
    tree: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    codex_file(tree, "tech-writer").unlink()

    assert run(capsys, "--check", str(tree)) == (
        1,
        "",
        "hosts/codex/agents/agentic-team-tech-writer.toml: missing\n",
    )


def test_extra_generated_file_is_drift(
    tree: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    opencode_file(tree, "ghost").write_text("---\n---\nghost\n")

    assert run(capsys, "--check", str(tree)) == (
        1,
        "",
        "hosts/opencode/agents/agentic-team-ghost.md: no source role\n",
    )


def test_write_removes_file_without_source_role(
    tree: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    ghost = opencode_file(tree, "ghost")
    ghost.write_text("---\n---\nghost\n")

    code, out, err = run(capsys, str(tree))

    assert (code, err) == (0, "")
    assert out == f"ok: {2 * len(ROLES)} host agent files, 0 written, 1 removed\n"
    assert not ghost.exists()


def test_generation_is_deterministic(tmp_path: Path) -> None:
    roots = [copy_sources(tmp_path / f"repo-{seed}") for seed in ("1", "2")]
    files = 2 * len(ROLES)

    first_writes = [run_cli(str(root), seed=seed) for root, seed in zip(roots, "12")]
    first = snapshot(roots[0] / "hosts")
    rewrite = run_cli(str(roots[0]), seed="3")
    checks = [run_cli("--check", str(roots[0]), seed=seed) for seed in "456"]

    assert [result.stdout for result in first_writes] == 2 * [
        f"ok: {files} host agent files, {files} written, 0 removed\n"
    ]
    assert len(first) == files
    assert snapshot(roots[1] / "hosts") == first
    assert rewrite.stdout == f"ok: {files} host agent files, 0 written, 0 removed\n"
    assert snapshot(roots[0] / "hosts") == first
    assert [result.stdout for result in checks] == 3 * [
        f"ok: {files} host agent files in sync\n"
    ]


def test_one_file_per_role_and_host() -> None:
    for host in HOSTS.values():
        names = sorted(
            path.name for path in (REPO_ROOT / "hosts" / host.name / "agents").iterdir()
        )
        assert names == [f"agentic-team-{role}{host.agent_suffix}" for role in ROLES]


def test_unknown_key_fails_without_writing(
    tree: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    edit(tree / "agents" / "engineer.md", "\nmodel:", "\nmaxTurns: 3\nmodel:")
    with (tree / "agents" / "tech-writer.md").open("a") as stream:
        stream.write("A change that would be written.\n")
    before = snapshot(tree / "hosts")

    result = run(capsys, str(tree))

    assert result == (1, "", "agents/engineer.md: key maxTurns has no host rule\n")
    assert snapshot(tree / "hosts") == before


@pytest.mark.parametrize(
    ("role", "old", "new"),
    [
        (
            "tech-writer",
            "tools: Read, Grep, Glob, Bash, Edit, Write",
            "tools: Read, Frobnicate",
        ),
        (
            "engineer",
            "disallowedTools: Agent, NotebookEdit",
            "disallowedTools: Agent, Frobnicate",
        ),
    ],
)
def test_unknown_tool_fails(
    tree: Path, capsys: pytest.CaptureFixture[str], role: str, old: str, new: str
) -> None:
    edit(tree / "agents" / f"{role}.md", old, new)
    before = snapshot(tree / "hosts")

    result = run(capsys, str(tree))

    assert result == (1, "", f"agents/{role}.md: tool Frobnicate has no host action\n")
    assert snapshot(tree / "hosts") == before


@pytest.mark.parametrize(
    ("line_pattern", "replacement", "message"),
    [
        (
            r"^  - tdd\n",
            "  - tdd\n  - absent-skill\n",
            "agents/engineer.md: skill absent-skill missing (skills/absent-skill/SKILL.md)",
        ),
        (
            r"^Read the bars",
            "Run ${CLAUDE_PLUGIN_ROOT}/ci/x.py\nRead the bars",
            (
                "agents/engineer.md: unsupported ${CLAUDE_PLUGIN_ROOT} path: "
                "Run ${CLAUDE_PLUGIN_ROOT}/ci/x.py"
            ),
        ),
        (r"^description: .*\n", "", "agents/engineer.md: description missing"),
    ],
    ids=["missing-skill", "plugin-root-outside-skills", "no-description"],
)
def test_unrenderable_role_fails_without_writing(
    tree: Path,
    capsys: pytest.CaptureFixture[str],
    line_pattern: str,
    replacement: str,
    message: str,
) -> None:
    engineer = tree / "agents" / "engineer.md"
    changed, count = re.subn(
        line_pattern, lambda _: replacement, engineer.read_text(), 1, re.MULTILINE
    )
    assert count == 1
    engineer.write_text(changed)
    before = snapshot(tree / "hosts")

    code, out, err = run(capsys, str(tree))

    assert (code, out) == (1, "")
    assert message in err.splitlines()
    assert snapshot(tree / "hosts") == before


def test_generated_text_has_no_plugin_root() -> None:
    generated = sorted((REPO_ROOT / "hosts").glob("*/agents/*"))

    assert generated
    assert [path for path in generated if PLUGIN_ROOT_NAME in path.read_text()] == []


@pytest.mark.parametrize("role", ROLES)
def test_codex_toml_round_trips(role: str) -> None:
    data = tomllib.loads(codex_file(REPO_ROOT, role).read_text())
    _, opencode_body = split_frontmatter(opencode_file(REPO_ROOT, role).read_text())

    assert data == {
        "name": f"agentic-team:{role}",
        "description": agent_meta(role).description,
        "developer_instructions": opencode_body.replace(OPENCODE_SKILLS, CODEX_SKILLS),
    }


def test_codex_toml_escapes_quotes_backslashes_and_control_characters() -> None:
    meta = parse_frontmatter(
        "---\n"
        "name: fixture\n"
        'description: "Say \\"hi\\" to C:\\\\tmp\\u0001\\ttab\\u007f"\n'
        "---\n"
        'Line with """ triple, back\\slash\x01 and\ttab.\x7f\n'
    )

    assert tomllib.loads(render_codex("fixture", meta, {}, frozenset())) == {
        "name": "agentic-team:fixture",
        "description": 'Say "hi" to C:\\tmp\x01\ttab\x7f',
        "developer_instructions": 'Line with """ triple, back\\slash\x01 and\ttab.\x7f\n',
    }


@pytest.mark.parametrize("role", ROLES)
def test_opencode_frontmatter_keys(role: str) -> None:
    frontmatter, _ = split_frontmatter(opencode_file(REPO_ROOT, role).read_text())
    lines = frontmatter.splitlines()

    assert FRONTMATTER_KEY.findall(frontmatter) == [
        "description",
        "mode",
        "permissions",
    ]
    assert (
        json.loads(lines[0].removeprefix("description: "))
        == agent_meta(role).description
    )
    assert lines[1] == "mode: subagent"


def claude_granted_actions(meta: AgentMeta) -> set[str]:
    granted = {
        action
        for tool, action in SINGLE_TOOL_ACTIONS.items()
        if tool_available(tool, meta)
    }
    if all(tool_available(tool, meta) for tool in EDIT_TOOLS):
        granted.add("edit")
    return granted


@pytest.mark.parametrize("role", ROLES)
def test_opencode_rules_match_claude_tools(role: str) -> None:
    meta = agent_meta(role)
    frontmatter, _ = split_frontmatter(opencode_file(REPO_ROOT, role).read_text())
    mcp_rules = [MCP_DENY] if meta.tools is not None else []

    rules = PERMISSION_ITEM.findall(frontmatter)

    assert frontmatter.count("  - action: ") == len(rules)
    assert rules == [
        *denied(*sorted(set(HOST_ACTIONS) - claude_granted_actions(meta))),
        *mcp_rules,
        *FLOW_DIR_ALLOWS,
    ]


@pytest.mark.parametrize(
    ("frontmatter", "expected"),
    [
        (
            "tools: Read, Grep, Glob\n",
            [
                *denied(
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
                *FLOW_DIR_ALLOWS,
            ],
        ),
        (
            "disallowedTools: Agent\n",
            [
                *denied("execute", "generate_image", "question", "subagent"),
                *FLOW_DIR_ALLOWS,
            ],
        ),
        (
            "tools: Read, Edit\n",
            [
                *denied(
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
                *FLOW_DIR_ALLOWS,
            ],
        ),
    ],
    ids=["read-only-reviewer", "disallowed-agent", "edit-without-write"],
)
def test_opencode_rules_match_claude_tools_for_fixtures(
    frontmatter: str, expected: list[Rule]
) -> None:
    meta = parse_frontmatter(
        f"---\nname: fixture\ndescription: Fixture.\n{frontmatter}---\nBody.\n"
    )

    rules = opencode_permissions(meta)

    assert [(rule.action, rule.resource, rule.effect) for rule in rules] == expected


def test_skills_inlined_in_frontmatter_order() -> None:
    _, body = split_frontmatter(opencode_file(REPO_ROOT, "engineer").read_text())
    agent_first_line = agent_meta("engineer").body.strip("\n").splitlines()[0]
    skill_headings = [
        "\n\n# Agent Contract\n",
        "\n\n# TDD: observed behavior, tests that earn their place\n",
    ]

    positions = [body.index(heading) for heading in skill_headings]

    assert body.startswith(agent_first_line)
    assert positions == sorted(positions)
    assert base_directories(body) == []


@pytest.mark.parametrize("host_name", sorted(HOSTS))
def test_base_directory_line_iff_skill_dir_installed(
    tmp_path: Path, host_name: str
) -> None:
    host = HOSTS[host_name]
    installed = desired_files(REPO_ROOT, host, tmp_path)
    skills_dir = f"~/{host.skills_home}"

    for role in ROLES:
        agent_file = REPO_ROOT / "hosts" / host_name / "agents"
        text = (agent_file / f"agentic-team-{role}{host.agent_suffix}").read_text()
        expected = [
            installed_skill_dir(skill, skills_dir)
            for skill in agent_meta(role).skills
            if any(
                tmp_path / installed_skill_dir(skill, host.skills_home) in path.parents
                for path in installed
            )
        ]
        assert (role, base_directories(text)) == (role, expected)


@pytest.mark.parametrize(
    ("added_file", "expected"),
    [("references/extra.md", [BUNDLED_TDD]), ("__pycache__/tdd.pyc", [])],
    ids=["extra-file", "cache-only"],
)
def test_base_directory_line_follows_installed_skill_files(
    tree: Path, capsys: pytest.CaptureFixture[str], added_file: str, expected: list[str]
) -> None:
    added = tree / "skills" / "tdd" / added_file
    added.parent.mkdir(parents=True)
    added.write_text("Extra.\n")

    assert run(capsys, str(tree))[0] == 0

    assert base_directories(opencode_file(tree, "engineer").read_text()) == expected


def remove_agents_dir(root: Path) -> str:
    shutil.rmtree(root / "agents")
    return "no agents/ directory"


def empty_agents_dir(root: Path) -> str:
    for agent_file in (root / "agents").iterdir():
        agent_file.unlink()
    return "agents/ holds no agent"


def unwritable_output(host_name: str) -> Callable[[Path], str]:
    def make_unwritable(root: Path) -> str:
        output = root / "hosts" / host_name / "agents"
        output.mkdir(parents=True)
        output.chmod(0o500)
        return f"cannot write hosts/{host_name}/agents ("

    return make_unwritable


def symlink_in_skills(root: Path) -> str:
    skill_dir = root / "skills" / "tdd"
    (skill_dir / "linked.md").symlink_to(skill_dir / "SKILL.md")
    return "skills/tdd/linked.md: symlink in source"


@pytest.mark.parametrize(
    "break_environment",
    [
        remove_agents_dir,
        empty_agents_dir,
        unwritable_output("codex"),
        unwritable_output("opencode"),
        symlink_in_skills,
    ],
    ids=[
        "no-agents-dir",
        "empty-agents-dir",
        "unwritable-codex",
        "unwritable-opencode",
        "symlink-in-skills",
    ],
)
def test_environment_errors_exit_2(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    break_environment: Callable[[Path], str],
) -> None:
    root = copy_sources(tmp_path / "repo")
    message = break_environment(root)
    try:
        code, out, err = run(capsys, str(root))
    finally:
        for output in (root / "hosts").glob("*/agents"):
            output.chmod(0o700)

    assert (code, out) == (2, "")
    assert len(err.splitlines()) == 1
    assert err.startswith(message)
    assert [
        path for path in root.rglob("*") if path.is_file() and "hosts" in path.parts
    ] == []


@pytest.mark.parametrize("host_name", sorted(HOSTS))
def test_installed_paths_resolve(tmp_path: Path, host_name: str) -> None:
    home = (tmp_path / "home").resolve()
    installed = desired_files(REPO_ROOT, HOSTS[host_name], home)
    for path, content in installed.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    path_pattern = re.compile(re.escape(str(home)) + r"/[^\s`'\"()<>\[\]]+")
    texts = [path for path in installed if path.suffix in (".md", ".toml")]

    referenced = {
        match.rstrip(PATH_TRAILING_PUNCTUATION)
        for path in texts
        for match in path_pattern.findall(path.read_text())
    }
    unresolved = [
        reference
        for reference in sorted(referenced)
        if not any(Path("/").glob(UNRESOLVED_SEGMENT.sub("*", reference)[1:]))
    ]

    assert referenced
    assert unresolved == []


def test_check_p95_within_one_second() -> None:
    durations: list[float] = []
    for _ in range(P95_RUNS):
        started = time.perf_counter()
        result = run_cli("--check")
        durations.append(time.perf_counter() - started)
        assert result.returncode == 0, result.stderr

    p95 = sorted(durations)[math.ceil(0.95 * P95_RUNS) - 1]

    assert p95 <= P95_BUDGET_SECONDS
