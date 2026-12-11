import hashlib
import json
import os
import shutil
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

import pytest
from host_install import (
    AGENT_FILE_PREFIX,
    FLOW_SKILL,
    HOSTS,
    MANIFEST_NAME,
    Host,
    Manifest,
    PluginPathError,
    desired_files,
    host_text,
    installed_skill_dir,
    interim_manifest,
    materialize,
    plan_install,
    plan_uninstall,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
INSTALLER = REPO_ROOT / "hosts" / "host_install.py"
CACHE_DIR_NAMES = ("__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache")
SYNTHETIC_ROLES = ("qa-verifier", "tech-writer")
CLI_TIMEOUT_SECONDS = 60
PLUGIN_ROOT = "${CLAUDE_PLUGIN_ROOT}"
FLOW_FILE = Path("/home/user/.agents/skills/agentic-team-flow/SKILL.md")
AGENT_FILE = Path("/home/user/.codex/agents/agentic-team-tech-writer.toml")

Snapshot = tuple[dict[str, str], frozenset[str]]


def sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def agent_text(host: Host, role: str) -> str:
    protocol = f"~/{host.skills_home}/{FLOW_SKILL}/references/protocol.md"
    if host.agent_suffix == ".toml":
        return (
            f'name = "agentic-team:{role}"\n'
            f'developer_instructions = """\nRead {protocol} first.\n"""\n'
        )
    return f'---\ndescription: "{role}"\nmode: subagent\n---\nRead {protocol} first.\n'


def snapshot(home: Path) -> Snapshot:
    files: dict[str, str] = {}
    dirs: set[str] = set()
    for path in home.rglob("*"):
        relative = str(path.relative_to(home))
        if path.is_dir():
            dirs.add(relative)
        else:
            files[relative] = sha(path.read_bytes())
    return files, frozenset(dirs)


def run_installer(
    repo: Path, home: Path, *args: str
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(repo / "hosts" / "host_install.py"), *args],
        env={"PATH": os.environ.get("PATH", os.defpath), "HOME": str(home)},
        capture_output=True,
        text=True,
        timeout=CLI_TIMEOUT_SECONDS,
        check=False,
    )


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    root = tmp_path / "repo"
    shutil.copytree(
        REPO_ROOT / "skills",
        root / "skills",
        ignore=shutil.ignore_patterns(*CACHE_DIR_NAMES),
    )
    (root / "hosts").mkdir()
    shutil.copy2(INSTALLER, root / "hosts" / "host_install.py")
    for host in HOSTS.values():
        agents = root / "hosts" / host.name / "agents"
        agents.mkdir(parents=True)
        for role in SYNTHETIC_ROLES:
            agent_file = agents / f"{AGENT_FILE_PREFIX}{role}{host.agent_suffix}"
            agent_file.write_text(agent_text(host, role))
    return root


@pytest.fixture
def home(tmp_path: Path) -> Path:
    root = (tmp_path / "home").resolve()
    (root / ".agents" / "skills" / "own-skill").mkdir(parents=True)
    (root / ".agents" / "skills" / "own-skill" / "SKILL.md").write_text("mine\n")
    (root / ".codex").mkdir()
    (root / ".codex" / "config.toml").write_text('model = "mine"\n')
    (root / ".config" / "opencode").mkdir(parents=True)
    (root / ".config" / "opencode" / "opencode.json").write_text("{}\n")
    return root


def test_installed_skill_dir_maps_flow_and_bundled() -> None:
    skills_dir = "~/.agents/skills"

    assert installed_skill_dir(FLOW_SKILL, skills_dir) == (
        "~/.agents/skills/agentic-team-flow"
    )
    assert installed_skill_dir("tdd", skills_dir) == (
        "~/.agents/skills/agentic-team-flow/bundled/tdd"
    )


def test_host_text_rewrites_skill_paths() -> None:
    text = (
        f"Skill path: `{PLUGIN_ROOT}/skills/agentic-team-flow` (below: `{{skill}}`).\n"
        f"Read `{PLUGIN_ROOT}/skills/tdd/SKILL.md` first.\n"
    )

    assert host_text(text, "~/.agents/skills") == (
        "Skill path: `~/.agents/skills/agentic-team-flow` (below: `{skill}`).\n"
        "Read `~/.agents/skills/agentic-team-flow/bundled/tdd/SKILL.md` first.\n"
    )


def test_host_text_rejects_other_plugin_root_paths() -> None:
    line = f"Run `node {PLUGIN_ROOT}/workflows/x.js` now."

    with pytest.raises(PluginPathError) as caught:
        host_text(f"intro\n{line}\noutro\n", "~/.agents/skills")

    assert str(caught.value) == line


def test_materialize_rewrites_only_the_skills_home_prefix() -> None:
    text = "see ~/.agents/skills/x and ~/.ssh/x and ~/.codex/agents/y"

    assert materialize(text, HOSTS["codex"], Path("/home/user")) == (
        "see /home/user/.agents/skills/x and ~/.ssh/x and ~/.codex/agents/y"
    )


def test_unowned_file_conflicts_even_when_identical() -> None:
    content = b"same bytes\n"

    plan = plan_install({FLOW_FILE: content}, {FLOW_FILE: sha(content)}, None)

    assert plan.conflicts == (f"{FLOW_FILE}: exists, not installed by agentic-team",)
    assert plan.writes == {}


def test_changed_owned_file_conflicts() -> None:
    manifest = Manifest(files={FLOW_FILE: sha(b"installed\n")}, dirs=())

    plan = plan_install(
        {FLOW_FILE: b"upgrade\n"}, {FLOW_FILE: sha(b"edited by user\n")}, manifest
    )

    assert plan.conflicts == (f"{FLOW_FILE}: changed since install",)
    assert plan.writes == {}


def test_unchanged_files_are_not_rewritten() -> None:
    desired = {FLOW_FILE: b"flow\n", AGENT_FILE: b"agent\n"}
    first = plan_install(desired, {FLOW_FILE: None, AGENT_FILE: None}, None)

    second = plan_install(
        desired,
        {path: sha(content) for path, content in desired.items()},
        first.manifest,
    )

    assert first.writes == desired
    assert (second.writes, second.deletes, second.conflicts) == ({}, (), ())


def test_rerun_after_interrupted_upgrade_completes() -> None:
    old = Manifest(
        files={FLOW_FILE: sha(b"old flow\n"), AGENT_FILE: sha(b"old agent\n")}, dirs=()
    )
    desired = {FLOW_FILE: b"new flow\n", AGENT_FILE: b"new agent\n"}
    upgrade = plan_install(
        desired, {FLOW_FILE: sha(b"old flow\n"), AGENT_FILE: sha(b"old agent\n")}, old
    )
    interim = interim_manifest(old, upgrade.manifest)

    rerun = plan_install(
        desired,
        {FLOW_FILE: sha(b"new flow\n"), AGENT_FILE: sha(b"old agent\n")},
        interim,
    )

    assert rerun.conflicts == ()
    assert rerun.writes == {AGENT_FILE: b"new agent\n"}
    assert rerun.manifest.files == {
        FLOW_FILE: sha(b"new flow\n"),
        AGENT_FILE: sha(b"new agent\n"),
    }


def test_owned_file_no_longer_desired_is_deleted() -> None:
    manifest = Manifest(
        files={FLOW_FILE: sha(b"flow\n"), AGENT_FILE: sha(b"agent\n")}, dirs=()
    )

    plan = plan_install(
        {FLOW_FILE: b"flow\n"},
        {FLOW_FILE: sha(b"flow\n"), AGENT_FILE: sha(b"agent\n")},
        manifest,
    )

    assert plan.deletes == (AGENT_FILE,)
    assert plan.conflicts == ()
    assert plan.manifest.files == {FLOW_FILE: sha(b"flow\n")}


def test_changed_owned_file_no_longer_desired_conflicts_instead_of_deletion() -> None:
    manifest = Manifest(
        files={FLOW_FILE: sha(b"flow\n"), AGENT_FILE: sha(b"agent\n")}, dirs=()
    )

    plan = plan_install(
        {FLOW_FILE: b"flow\n"},
        {FLOW_FILE: sha(b"flow\n"), AGENT_FILE: sha(b"edited by user\n")},
        manifest,
    )

    assert plan.deletes == ()
    assert plan.conflicts == (f"{AGENT_FILE}: changed since install",)


def test_uninstall_refuses_changed_owned_file(repo: Path, home: Path) -> None:
    manifest = Manifest(
        files={FLOW_FILE: sha(b"flow\n"), AGENT_FILE: sha(b"agent\n")}, dirs=()
    )
    plan = plan_uninstall(
        {FLOW_FILE: sha(b"flow\n"), AGENT_FILE: sha(b"edited\n")}, manifest
    )
    assert plan.changed == (f"{AGENT_FILE}: changed since install",)

    assert run_installer(repo, home, "codex").returncode == 0
    edited = home / ".codex" / "agents" / "agentic-team-tech-writer.toml"
    edited.write_text("edited\n")
    before = snapshot(home)

    result = run_installer(repo, home, "codex", "--uninstall")

    assert result.returncode == 1
    assert result.stderr == f"{edited}: changed since install\n"
    assert snapshot(home) == before


@pytest.mark.parametrize("host_name", sorted(HOSTS))
def test_install_twice_then_uninstall_restores_home(
    repo: Path, home: Path, host_name: str
) -> None:
    before = snapshot(home)

    first = run_installer(repo, home, host_name)
    installed = snapshot(home)
    second = run_installer(repo, home, host_name)
    reinstalled = snapshot(home)
    removed = run_installer(repo, home, host_name, "--uninstall")

    assert first.returncode == 0, first.stderr
    assert installed != before
    assert second.returncode == 0, second.stderr
    assert (
        second.stdout
        == f"agentic-team installed for {host_name}: 0 written, 0 removed\n"
    )
    assert reinstalled == installed
    assert removed.returncode == 0, removed.stderr
    assert snapshot(home) == before


def test_same_name_user_file_is_untouched_and_reported(repo: Path, home: Path) -> None:
    user_file = home / ".codex" / "agents" / "agentic-team-tech-writer.toml"
    user_file.parent.mkdir()
    user_file.write_bytes(b'name = "mine"\n')
    before = snapshot(home)

    result = run_installer(repo, home, "codex")

    assert result.returncode == 1
    assert result.stderr == f"{user_file}: exists, not installed by agentic-team\n"
    assert snapshot(home) == before


@pytest.mark.parametrize(
    ("host_name", "expected"),
    [
        ("codex", ["agentic-team-qa-verifier.toml", "agentic-team-tech-writer.toml"]),
        ("opencode", ["agentic-team:qa-verifier.md", "agentic-team:tech-writer.md"]),
    ],
)
def test_agent_files_install_under_host_file_prefix(
    repo: Path, host_name: str, expected: list[str]
) -> None:
    host = HOSTS[host_name]
    home = Path("/home/user")
    agents_dir = home / host.agents_home

    files = desired_files(repo, host, home)

    agent_targets = sorted(path.name for path in files if path.parent == agents_dir)
    assert agent_targets == expected
    protocol = f"{home}/{host.skills_home}/{FLOW_SKILL}/references/protocol.md"
    assert all(protocol in files[agents_dir / name].decode() for name in expected)


def test_skill_files_land_in_flow_dir_and_bundled_without_caches(repo: Path) -> None:
    cache_file = repo / "skills" / FLOW_SKILL / "scripts" / "__pycache__" / "book.pyc"
    cache_file.parent.mkdir()
    cache_file.write_bytes(b"\x00")
    host = HOSTS["codex"]
    home = Path("/home/user")
    flow_dir = home / host.skills_home / FLOW_SKILL

    files = desired_files(repo, host, home)

    flow_files = {
        str(path.relative_to(flow_dir)) for path in files if flow_dir in path.parents
    }
    assert {
        "SKILL.md",
        "scripts/book.py",
        "bundled/tone-of-voice/references/docs.md",
    } <= flow_files
    assert [name for name in flow_files if "__pycache__" in name] == []
    assert [name for name in flow_files if name.endswith("/SKILL.md")] == []


@pytest.mark.parametrize("host_name", sorted(HOSTS))
def test_writes_stay_inside_host_dirs(repo: Path, home: Path, host_name: str) -> None:
    host = HOSTS[host_name]
    before_files, before_dirs = snapshot(home)
    flow_dir = home / host.skills_home / FLOW_SKILL
    agents_dir = home / host.agents_home
    host_parents = {*agents_dir.parents, *flow_dir.parents}

    result = run_installer(repo, home, host_name)
    after_files, after_dirs = snapshot(home)

    assert result.returncode == 0, result.stderr
    new_files = [home / path for path in after_files.keys() - before_files.keys()]
    new_dirs = [home / path for path in after_dirs - before_dirs]
    stray_files = [
        path
        for path in new_files
        if flow_dir not in path.parents
        and not (path.parent == agents_dir and path.name.startswith("agentic-team"))
    ]
    stray_dirs = [
        path
        for path in new_dirs
        if path not in (flow_dir, agents_dir)
        and flow_dir not in path.parents
        and path not in host_parents
    ]
    assert new_files
    assert stray_files == []
    assert stray_dirs == []


def test_rerun_after_interrupted_install_completes(repo: Path, home: Path) -> None:
    assert run_installer(repo, home, "codex").returncode == 0
    full = snapshot(home)
    installed = sorted(
        path
        for path in (home / ".agents" / "skills" / FLOW_SKILL).rglob("*")
        if path.is_file() and path.name != MANIFEST_NAME
    )
    for path in installed[::2]:
        path.unlink()
    (home / ".codex" / "agents" / "agentic-team-tech-writer.toml").unlink()

    result = run_installer(repo, home, "codex")

    assert result.returncode == 0, result.stderr
    assert snapshot(home) == full


def test_installed_text_is_absolute_and_has_no_plugin_root(
    repo: Path, home: Path
) -> None:
    flow_dir = home / ".agents" / "skills" / FLOW_SKILL

    result = run_installer(repo, home, "codex")

    assert result.returncode == 0, result.stderr
    assert f"`{flow_dir}`" in (flow_dir / "SKILL.md").read_text()
    installed = [path for path in flow_dir.rglob("*") if path.is_file()]
    assert [
        path for path in installed if PLUGIN_ROOT.encode() in path.read_bytes()
    ] == []


def quoted_home(repo: Path, home: Path) -> Path:
    quoted = home.parent / 'ho"me'
    home.rename(quoted)
    return quoted


def source_symlink(repo: Path, home: Path) -> Path:
    (repo / "skills" / "tdd" / "linked.md").symlink_to(home / ".codex" / "config.toml")
    return home


def no_generated_agents(repo: Path, home: Path) -> Path:
    for agent_file in (repo / "hosts" / "codex" / "agents").iterdir():
        agent_file.unlink()
    return home


def unwritable_skills_parent(repo: Path, home: Path) -> Path:
    (home / ".agents" / "skills").chmod(0o500)
    return home


@pytest.mark.parametrize(
    ("break_environment", "message"),
    [
        (quoted_home, "HOME path holds"),
        (source_symlink, "skills/tdd/linked.md: symlink in source"),
        (no_generated_agents, "hosts/codex/agents: no generated agent files"),
        (unwritable_skills_parent, "/.agents/skills: not writable"),
    ],
)
def test_environment_errors_exit_2(
    repo: Path,
    home: Path,
    break_environment: Callable[[Path, Path], Path],
    message: str,
) -> None:
    broken_home = break_environment(repo, home)
    before = snapshot(broken_home)
    try:
        result = run_installer(repo, broken_home, "codex")
        after = snapshot(broken_home)
    finally:
        (broken_home / ".agents" / "skills").chmod(0o700)

    assert result.returncode == 2
    assert len(result.stderr.splitlines()) == 1
    assert message in result.stderr
    assert "Traceback" not in result.stderr
    assert after == before


def test_manifest_entry_outside_host_dirs_is_refused(repo: Path, home: Path) -> None:
    assert run_installer(repo, home, "codex").returncode == 0
    manifest_file = home / ".agents" / "skills" / FLOW_SKILL / MANIFEST_NAME
    user_file = home / ".codex" / "config.toml"
    manifest = json.loads(manifest_file.read_text())
    manifest["files"][str(user_file)] = sha(user_file.read_bytes())
    manifest_file.write_text(json.dumps(manifest))
    before = snapshot(home)

    result = run_installer(repo, home, "codex", "--uninstall")

    assert result.returncode == 2
    assert result.stderr == (
        f"{manifest_file}: invalid manifest: {user_file} is outside the host dirs\n"
    )
    assert snapshot(home) == before


def test_uninstall_without_manifest_reports_not_installed(
    repo: Path, home: Path
) -> None:
    result = run_installer(repo, home, "opencode", "--uninstall")

    assert result.returncode == 0
    assert result.stdout == "agentic-team not installed for opencode\n"
