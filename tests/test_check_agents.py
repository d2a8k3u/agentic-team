import re
import shutil
import subprocess
import sys
from pathlib import Path

import pytest
from check_agents import AgentMeta, FrontmatterError, parse_frontmatter, tool_available

REPO_ROOT = Path(__file__).resolve().parent.parent
CHECK_AGENTS = REPO_ROOT / "ci" / "check_agents.py"
PLUGIN_DIRS = ("agents", "skills")
CACHES = ("__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache")
TIMEOUT_SECONDS = 60
TDD_PRELOADERS = ("engineer", "qa-verifier")
AGENT_COUNT = 14
SKILL_REF_COUNT = 21
FLOW_REFERENCES = Path("skills") / "agentic-team-flow" / "references"
HANDOFFS = FLOW_REFERENCES / "handoffs.md"
HANDOFF_ROW = re.compile(r"^\| ", re.MULTILINE)
HANDOFF_HEADER_ROWS = 1
SKILLS_BLOCK = re.compile(r"^skills:\n(?:  - .*\n)*", re.MULTILINE)
FRONTMATTER_CLOSE = "\n---\n"
NOT_PLUGIN_ROOT = "not a plugin root: "
SKILL_DIR_MISSING = " missing (skills/"
UNSUPPORTED_DESCRIPTION = "unsupported description form"
PLANNER_DESCRIPTION = re.compile(r"^description: .*$", re.MULTILINE)


def frontmatter(*lines: str) -> str:
    return "\n".join(("---", *lines, "---", "Body.")) + "\n"


def tool_grants(
    tools: tuple[str, ...] | None, disallowed: tuple[str, ...]
) -> AgentMeta:
    return AgentMeta(
        name=None,
        description=None,
        skills=(),
        tools=tools,
        disallowed=disallowed,
        keys=(),
        body="",
        model=None,
    )


def handoff_row_count() -> int:
    text = (REPO_ROOT / HANDOFFS).read_text(encoding="utf-8")
    return len(HANDOFF_ROW.findall(text)) - HANDOFF_HEADER_ROWS


def repository_ok(skill_refs: int = SKILL_REF_COUNT) -> str:
    rows = handoff_row_count()
    return f"ok: {AGENT_COUNT} agents, {skill_refs} skill refs, {rows} handoff rows\n"


@pytest.fixture
def plugin(tmp_path: Path) -> Path:
    copy = tmp_path / "plugin"
    for name in PLUGIN_DIRS:
        ignored = shutil.ignore_patterns(*CACHES)
        shutil.copytree(REPO_ROOT / name, copy / name, ignore=ignored)
    return copy


def run_check(root: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(CHECK_AGENTS), str(root)],
        capture_output=True,
        text=True,
        check=False,
        timeout=TIMEOUT_SECONDS,
    )


def outcome(result: subprocess.CompletedProcess[str]) -> tuple[int, str, str]:
    return result.returncode, result.stdout, result.stderr


def planner(root: Path) -> Path:
    return root / "agents" / "planner.md"


def replace_once(path: Path, old: str, new: str) -> None:
    text = path.read_text(encoding="utf-8")
    assert text.count(old) == 1
    path.write_text(text.replace(old, new), encoding="utf-8")


def without_skill_items(text: str) -> str:
    head, close, body = text.partition(FRONTMATTER_CLOSE)
    kept = [line for line in head.split("\n") if not line.startswith("  - ")]
    return "\n".join(kept) + close + body


def zero_indented_skill_items(text: str) -> str:
    head, close, body = text.partition(FRONTMATTER_CLOSE)
    lines = [
        line.removeprefix("  ") if line.startswith("  - ") else line
        for line in head.split("\n")
    ]
    return "\n".join(lines) + close + body


def with_skills_block(path: Path, block: str) -> None:
    text = path.read_text(encoding="utf-8")
    assert len(SKILLS_BLOCK.findall(text)) == 1
    path.write_text(SKILLS_BLOCK.sub(block, text), encoding="utf-8")


def append_line(path: Path, line: str) -> int:
    text = path.read_text(encoding="utf-8")
    assert text.endswith("\n")
    path.write_text(f"{text}{line}\n", encoding="utf-8")
    return len(text.splitlines()) + 1


def test_repository_passes(plugin: Path) -> None:
    result = run_check(plugin)

    assert outcome(result) == (0, repository_ok(), "")


def test_agent_without_role_heading_fails(plugin: Path) -> None:
    ghost = plugin / "agents" / "ghost.md"
    ghost.write_text(
        "---\nname: ghost\ndisallowedTools: Agent\n---\n"
        "Without a named document, the answer follows the PROBLEMS block.\n",
        encoding="utf-8",
    )

    result = run_check(plugin)

    assert outcome(result) == (1, "", "agents/ghost.md: no roles.md heading\n")


@pytest.mark.parametrize(
    ("agent", "old", "new", "problem"),
    [
        pytest.param(
            "compliance-auditor",
            "Bash, Edit, Write\n",
            "Bash, Write\n",
            "missing tool Edit",
            id="edit-dropped-from-allowlist",
        ),
        pytest.param(
            "designer",
            "disallowedTools: Agent, NotebookEdit\n",
            "disallowedTools: Agent, NotebookEdit, Edit\n",
            "missing tool Edit",
            id="edit-disallowed",
        ),
        pytest.param(
            "planner",
            "Edit, Skill\n",
            "Edit\n",
            "missing tool Skill",
            id="skill-dropped-from-planner",
        ),
        pytest.param(
            "git-manager",
            "Glob, Bash, Edit",
            "Glob, Edit",
            "missing tool Bash",
            id="bash-dropped-from-git-manager",
        ),
        pytest.param(
            "code-reviewer",
            "Write, Skill\n",
            "Write, Skill, Agent\n",
            "Agent tool available",
            id="agent-allowed",
        ),
        pytest.param(
            "architect",
            "disallowedTools: Agent, NotebookEdit\n",
            "disallowedTools: NotebookEdit\n",
            "Agent tool available",
            id="agent-no-longer-disallowed",
        ),
    ],
)
def test_tool_grant_defect_fails(
    plugin: Path, agent: str, old: str, new: str, problem: str
) -> None:
    replace_once(plugin / "agents" / f"{agent}.md", old, new)

    result = run_check(plugin)

    assert outcome(result) == (1, "", f"agents/{agent}.md: {problem}\n")


def test_agent_without_fallback_after_problems_block_fails(plugin: Path) -> None:
    replace_once(
        plugin / "agents" / "cto.md",
        "the answer follows the PROBLEMS block",
        "the answer is the reply",
    )

    result = run_check(plugin)

    expected = "agents/cto.md: no fallback after the PROBLEMS block\n"
    assert outcome(result) == (1, "", expected)


@pytest.mark.parametrize(
    ("relative", "term"),
    [
        pytest.param("agents/designer.md", "Django", id="agent"),
        pytest.param("skills/tdd/SKILL.md", "pnpm", id="skill"),
        pytest.param("skills/tdd/SKILL.md", "go test", id="two-words"),
    ],
)
def test_stack_term_outside_bars_fails(plugin: Path, relative: str, term: str) -> None:
    line = append_line(plugin / relative, f"Prefer {term} here.")

    result = run_check(plugin)

    expected = f"{relative}:{line}: stack term {term}\n"
    assert outcome(result) == (1, "", expected)


def test_stack_like_words_pass(plugin: Path) -> None:
    append_line(
        plugin / "agents" / "designer.md", "Keep Vuex, react to npm_x, ask supercargo."
    )

    result = run_check(plugin)

    assert outcome(result) == (0, repository_ok(), "")


@pytest.mark.parametrize(
    "relative",
    [
        pytest.param(FLOW_REFERENCES / "bars" / "python.md", id="bar"),
        pytest.param(Path("skills/tdd/.pytest_cache/README.md"), id="cache"),
    ],
)
def test_stack_term_in_exempt_file_passes(plugin: Path, relative: Path) -> None:
    target = plugin / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("Use Django.\n", encoding="utf-8")

    result = run_check(plugin)

    assert outcome(result) == (0, repository_ok(), "")


def test_body_naming_absent_skill_fails(plugin: Path) -> None:
    append_line(planner(plugin), "Load the `tdd` skill, then the `ghost` skill.")

    result = run_check(plugin)

    assert outcome(result) == (1, "", "agents/planner.md: skill ghost missing\n")


def test_handoff_row_with_unknown_outcome_fails(plugin: Path) -> None:
    handoffs = plugin / HANDOFFS
    row = "| designer | done | ui-spec.md | WO | architect | engineer |"
    line = handoffs.read_text(encoding="utf-8").splitlines().index(row) + 1
    replace_once(handoffs, row, row.replace("| done |", "| finished |"))

    result = run_check(plugin)

    expected = f"handoffs.md: line {line}: unknown outcome finished\n"
    assert outcome(result) == (1, "", expected)


def test_missing_skill_dir_names_each_preloading_agent(plugin: Path) -> None:
    shutil.rmtree(plugin / "skills" / "tdd")

    result = run_check(plugin)

    expected = [
        f"agents/{agent}.md: skill tdd missing (skills/tdd/SKILL.md)"
        for agent in TDD_PRELOADERS
    ]
    assert (result.returncode, result.stderr.splitlines()) == (1, expected)


def test_missing_skills_root_fails_without_traceback(plugin: Path) -> None:
    shutil.rmtree(plugin / "skills")

    result = run_check(plugin)

    assert result.returncode == 1
    assert result.stderr.count(SKILL_DIR_MISSING) == SKILL_REF_COUNT
    assert "Traceback" not in result.stderr


def test_emptied_skill_lists_pass(plugin: Path) -> None:
    for agent in (plugin / "agents").glob("*.md"):
        text = agent.read_text(encoding="utf-8")
        agent.write_text(without_skill_items(text), encoding="utf-8")

    result = run_check(plugin)

    assert outcome(result) == (0, repository_ok(skill_refs=0), "")


def test_name_differing_from_stem_fails(plugin: Path) -> None:
    replace_once(planner(plugin), "name: planner\n", "name: plan\n")

    result = run_check(plugin)

    expected = "agents/planner.md: name plan differs from file stem\n"
    assert outcome(result) == (1, "", expected)


def test_missing_name_fails(plugin: Path) -> None:
    replace_once(planner(plugin), "name: planner\n", "")

    result = run_check(plugin)

    assert outcome(result) == (1, "", "agents/planner.md: name missing\n")


def test_role_without_agent_fails(plugin: Path) -> None:
    planner(plugin).unlink()

    result = run_check(plugin)

    assert result.returncode == 1
    expected = "roles.md: role planner has no agents/planner.md"
    assert expected in result.stderr.splitlines()


def test_inline_skills_value_is_unsupported(plugin: Path) -> None:
    text = planner(plugin).read_text(encoding="utf-8")
    inline = SKILLS_BLOCK.sub("skills: [agent-contract]\n", text, count=1)
    planner(plugin).write_text(inline, encoding="utf-8")

    result = run_check(plugin)

    expected = "agents/planner.md: unsupported skills: form\n"
    assert outcome(result) == (1, "", expected)


def test_zero_indent_missing_skill_fails(plugin: Path) -> None:
    with_skills_block(planner(plugin), "skills:\n- agent-contract\n- nope\n")

    result = run_check(plugin)

    expected = "agents/planner.md: skill nope missing (skills/nope/SKILL.md)\n"
    assert outcome(result) == (1, "", expected)


def test_zero_indent_present_skills_pass(plugin: Path) -> None:
    for agent in (plugin / "agents").glob("*.md"):
        text = agent.read_text(encoding="utf-8")
        agent.write_text(zero_indented_skill_items(text), encoding="utf-8")

    result = run_check(plugin)

    assert outcome(result) == (0, repository_ok(), "")


@pytest.mark.parametrize(
    "block",
    [
        pytest.param("skills:\n    - agent-contract\n", id="four-space-item"),
        pytest.param("skills:\n  - agent-contract\n- tdd\n", id="mixed-indent"),
        pytest.param("skills:\n  - agent-contract\n  # x\n", id="comment"),
        pytest.param("skills:\n  - agent-contract\n  tdd\n", id="text"),
        pytest.param("skills:\n  - agent-contract\n  - \n", id="empty-item"),
    ],
)
def test_unparsable_skills_list_is_unsupported(plugin: Path, block: str) -> None:
    with_skills_block(planner(plugin), block)

    result = run_check(plugin)

    expected = "agents/planner.md: unsupported skills: form\n"
    assert outcome(result) == (1, "", expected)


def test_blank_line_inside_skills_block_is_kept(plugin: Path) -> None:
    engineer = plugin / "agents" / "engineer.md"
    with_skills_block(engineer, "skills:\n  - agent-contract\n\n  - tdd\n")

    result = run_check(plugin)

    assert outcome(result) == (0, repository_ok(), "")


def test_file_without_frontmatter_fails(plugin: Path) -> None:
    text = planner(plugin).read_text(encoding="utf-8")
    planner(plugin).write_text(text.partition(FRONTMATTER_CLOSE)[2], encoding="utf-8")

    result = run_check(plugin)

    assert outcome(result) == (1, "", "agents/planner.md: no frontmatter\n")


def test_missing_agents_dir_is_not_a_plugin_root(plugin: Path) -> None:
    shutil.rmtree(plugin / "agents")

    result = run_check(plugin)

    assert result.returncode == 2
    assert result.stderr.startswith(NOT_PLUGIN_ROOT)


def test_missing_roles_file_is_not_a_plugin_root(plugin: Path) -> None:
    roles = plugin / "skills" / "agentic-team-flow" / "references" / "roles.md"
    roles.unlink()

    result = run_check(plugin)

    assert result.returncode == 2
    assert result.stderr.startswith(NOT_PLUGIN_ROOT)


def test_undecodable_agent_is_not_a_plugin_root(plugin: Path) -> None:
    planner(plugin).write_bytes(b"---\nname: \xff\n---\n")

    result = run_check(plugin)

    assert result.returncode == 2
    assert result.stderr.startswith(NOT_PLUGIN_ROOT)
    assert "Traceback" not in result.stderr


def test_plain_description_is_stripped() -> None:
    meta = parse_frontmatter(frontmatter("description:   Does X: y.  "))

    assert meta.description == "Does X: y."


def test_double_quoted_description_is_json_decoded() -> None:
    meta = parse_frontmatter(frontmatter('description: "a: b \\"c\\""'))

    assert meta.description == 'a: b "c"'


@pytest.mark.parametrize(
    "value",
    [
        pytest.param("'x'", id="single-quoted"),
        pytest.param(">", id="folded"),
        pytest.param("|", id="literal"),
        pytest.param('"broken', id="unterminated-double-quote"),
    ],
)
def test_unsupported_description_forms_fail(value: str) -> None:
    with pytest.raises(FrontmatterError) as raised:
        parse_frontmatter(frontmatter(f"description: {value}"))

    assert str(raised.value) == UNSUPPORTED_DESCRIPTION


@pytest.mark.parametrize(
    "lines",
    [
        pytest.param(("name: x",), id="absent"),
        pytest.param(("description:   ",), id="empty"),
    ],
)
def test_missing_or_empty_description_is_none(lines: tuple[str, ...]) -> None:
    assert parse_frontmatter(frontmatter(*lines)).description is None


@pytest.mark.parametrize(
    ("lines", "model"),
    [
        pytest.param(("model: opus",), "opus", id="plain"),
        pytest.param(("model:   sonnet  ",), "sonnet", id="padded"),
        pytest.param(("model:",), None, id="empty"),
        pytest.param(("name: x",), None, id="absent"),
    ],
)
def test_parse_frontmatter_reads_model(
    lines: tuple[str, ...], model: str | None
) -> None:
    assert parse_frontmatter(frontmatter(*lines)).model == model


def test_keys_follow_file_order() -> None:
    meta = parse_frontmatter(
        frontmatter(
            "name: x",
            "description: Does x.",
            "tools: Read",
            "model: opus",
            "skills:",
            "  - agent-contract",
            "  - tdd",
        )
    )

    assert meta.keys == ("name", "description", "tools", "model", "skills")


def test_repository_descriptions_parse() -> None:
    metas = {
        path.stem: parse_frontmatter(path.read_text(encoding="utf-8"))
        for path in sorted((REPO_ROOT / "agents").glob("*.md"))
    }

    assert len(metas) == AGENT_COUNT
    assert all(meta.description for meta in metas.values())
    description = metas["git-manager"].description
    assert description is not None
    assert description.startswith("Integrates finished work")


@pytest.mark.parametrize(
    ("tools", "disallowed", "tool", "available"),
    [
        pytest.param(None, ("Agent",), "Agent", False, id="all-tools-minus-disallowed"),
        pytest.param(None, ("Agent",), "Read", True, id="all-tools-keeps-others"),
        pytest.param(("Read",), (), "Read", True, id="allowlist-grants"),
        pytest.param(("Read",), (), "Edit", False, id="allowlist-excludes"),
        pytest.param(("Read", "Agent"), ("Agent",), "Agent", False, id="disallow-wins"),
    ],
)
def test_tool_available_honours_tools_and_disallowed(
    tools: tuple[str, ...] | None,
    disallowed: tuple[str, ...],
    tool: str,
    available: bool,
) -> None:
    assert tool_available(tool, tool_grants(tools, disallowed)) is available


def test_cli_reports_unsupported_description(plugin: Path) -> None:
    text = planner(plugin).read_text(encoding="utf-8")
    assert len(PLANNER_DESCRIPTION.findall(text)) == 1
    planner(plugin).write_text(
        PLANNER_DESCRIPTION.sub("description: 'x'", text), encoding="utf-8"
    )

    result = run_check(plugin)

    expected = f"agents/planner.md: {UNSUPPORTED_DESCRIPTION}\n"
    assert outcome(result) == (1, "", expected)
