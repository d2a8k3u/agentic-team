import re
import subprocess
import sys
from pathlib import Path

from check_agents import BOOK_SCRIPTS_DIR

sys.path.insert(0, str(BOOK_SCRIPTS_DIR))
from book import RENAMED_ROLES, parse_handoffs

REPO_ROOT = Path(__file__).resolve().parent.parent
AGENTS_DIR = REPO_ROOT / "agents"
BOOK_SCRIPT = BOOK_SCRIPTS_DIR / "book.py"
CHECK_AGENTS = REPO_ROOT / "ci" / "check_agents.py"
HANDOFFS = REPO_ROOT / "skills" / "agentic-team-flow" / "references" / "handoffs.md"
TIMEOUT_SECONDS = 60
CACHES = frozenset({"__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache"})
M0_ROLES = (
    "ai-engineer",
    "architect",
    "backend-engineer",
    "code-reviewer",
    "compliance-auditor",
    "cto",
    "database-specialist",
    "design-reviewer",
    "designer",
    "devops",
    "frontend-engineer",
    "implementer",
    "ml-engineer",
    "performance-reviewer",
    "planner",
    "product-analyst",
    "qa-verifier",
    "researcher",
    "security-reviewer",
    "tech-writer",
)
LEGACY_ROLES = ("analyst", "qa-reviewer", "security-engineer")
OLD_BOOK_HEADER = (
    "# Book — legacy\nSlug s · Branch main · Base abc1234 · Started 2026-10-01\n"
)
STALE_NAME = re.compile(
    r"backend-engineer|frontend-engineer|database-specialist|ai-engineer"
    r"|ml-engineer|implementer|devops|design-reviewer"
)
STALE_SCAN_DIRS = ("agents", "skills")
RETIRED_ROLE_MAPPINGS = ((BOOK_SCRIPT, "RENAMED_ROLES"),)
DICT_END = "}"
PLANNER_OWNER_LINE = "Owner agent per task:"
BACKTICKED = re.compile(r"`([^`]+)`")
MATRIX_PSEUDO_TARGETS = frozenset({"user", "none", "resume"})
GIT_MANAGER_SAFETY_PHRASES = (
    "never `git push`",
    "never `--no-verify`",
    "never commit on main, master, dev, develop or staging",
    "destructive or outward-facing action → Q user, never executed",
    "auto-mode denial → Q user for that case, no workaround",
)
OLD_ROUTING_TABLE = re.compile(r"^\| Finished", re.MULTILINE)
DETERMINISM_RUNS = 3


def roster() -> frozenset[str]:
    return frozenset(path.stem for path in AGENTS_DIR.glob("*.md"))


def run(*command: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, *command],
        capture_output=True,
        text=True,
        check=False,
        timeout=TIMEOUT_SECONDS,
    )


def closed_work_order(number: int, role: str) -> str:
    minute = f"{number:02d}"
    return (
        f"## WO-{number} · 2026-10-01 09:{minute} · dispatcher → {role} · Legacy work\n"
        "- Read: brief.md\n"
        "- Do: legacy task\n"
        "- Done when: task done\n"
        "\n"
        f"## DONE-{number} · 2026-10-01 10:{minute} · {role} · Legacy done\n"
        f"- Closes: WO-{number}\n"
        "- Result: task done\n"
        "- Evidence: legacy.md §1\n"
        "- Next: none"
    )


def plugin_files(directory: str) -> list[Path]:
    return sorted(
        path
        for path in (REPO_ROOT / directory).rglob("*")
        if path.is_file() and CACHES.isdisjoint(path.relative_to(REPO_ROOT).parts)
    )


def dict_assignment_lines(path: Path, name: str) -> range:
    lines = path.read_text(encoding="utf-8").splitlines()
    start = next(
        index for index, line in enumerate(lines) if line.startswith(f"{name} = {{")
    )
    end = next(
        index
        for index, line in enumerate(lines[start:], start=start)
        if line.endswith(DICT_END)
    )
    return range(start + 1, end + 2)


def test_old_books_resume(tmp_path: Path) -> None:
    names = M0_ROLES + LEGACY_ROLES
    entries = [closed_work_order(n, role) for n, role in enumerate(names, start=1)]
    book = tmp_path / "book.md"
    book.write_text(f"{OLD_BOOK_HEADER}\n" + "\n\n".join(entries) + "\n", "utf-8")

    result = run(str(BOOK_SCRIPT), "check", str(book))

    assert (result.returncode, result.stdout, result.stderr) == (0, "ok\n", "")


def test_removed_names_are_renamed() -> None:
    removed = frozenset(M0_ROLES) - roster()

    assert sorted(removed - RENAMED_ROLES.keys()) == []


def test_no_stale_names() -> None:
    allowed = {
        (path, line)
        for path, name in RETIRED_ROLE_MAPPINGS
        for line in dict_assignment_lines(path, name)
    }
    hits = [
        f"{path.relative_to(REPO_ROOT)}:{number}"
        for directory in STALE_SCAN_DIRS
        for path in plugin_files(directory)
        for number, line in enumerate(
            path.read_text(encoding="utf-8").splitlines(), start=1
        )
        if STALE_NAME.search(line) and (path, number) not in allowed
    ]

    assert hits == []


def test_planner_owners_and_matrix_targets_in_roster() -> None:
    planner = (AGENTS_DIR / "planner.md").read_text(encoding="utf-8").splitlines()
    owner_lines = [line for line in planner if PLANNER_OWNER_LINE in line]
    owners = {name for line in owner_lines for name in BACKTICKED.findall(line)}
    rows, problems = parse_handoffs(HANDOFFS.read_text(encoding="utf-8"))
    targets = {target for row in rows for target in row.targets}

    assert (len(owner_lines), problems) == (1, [])
    assert owners and owners <= roster()
    assert sorted(targets - roster() - MATRIX_PSEUDO_TARGETS) == []


def test_git_manager_safety_phrases() -> None:
    charter = (AGENTS_DIR / "git-manager.md").read_text(encoding="utf-8")

    absent = [phrase for phrase in GIT_MANAGER_SAFETY_PHRASES if phrase not in charter]

    assert absent == []


def test_no_old_routing_table() -> None:
    hits = [
        path.relative_to(REPO_ROOT).as_posix()
        for directory in ("agents", "skills")
        for path in plugin_files(directory)
        if OLD_ROUTING_TABLE.search(path.read_text(encoding="utf-8"))
    ]

    assert hits == []


def test_check_agents_deterministic() -> None:
    outcomes = {
        (result.returncode, result.stdout, result.stderr)
        for result in (run(str(CHECK_AGENTS)) for _ in range(DETERMINISM_RUNS))
    }

    assert len(outcomes) == 1
