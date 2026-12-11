import hashlib
import subprocess
import sys
import time
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
BOOK_SCRIPT = REPO_ROOT / "skills" / "agentic-team-flow" / "scripts" / "book.py"
WORK_ORDER_COUNT = 150
MIN_BOOK_BYTES = 130_000
RUNS = 20
NEAREST_RANK_P95_INDEX = 18
P95_BUDGET_SECONDS = 1.0
TIMEOUT_SECONDS = 30
PAD = "x" * 150
PACKET_COUNT = 64
PACKET_FACT_LINES = 110
HEADER = "# Book — load\nSlug 2026-12-01-load · Branch main · Base abc1234 · Started 2026-12-01\n"


def cycle(number: int) -> str:
    stamp = f"2026-12-01 {number // 60:02d}:{number % 60:02d}"
    work_order = (
        f"## WO-{number} · {stamp} · dispatcher → researcher · Research topic {number}\n"
        "- Read: brief.md\n"
        f"- Do: research topic {number} {PAD}\n"
        f"- Done when: research.md has Facts {PAD}"
    )
    done = (
        f"## DONE-{number} · {stamp} · researcher · Research {number} done\n"
        f"- Closes: WO-{number}\n"
        f"- Result: research.md for topic {number} {PAD}\n"
        f"- Evidence: research.md Facts {PAD}\n"
        "- Next: none"
    )
    return f"{work_order}\n\n{done}"


def synthetic_book() -> str:
    cycles = "\n\n".join(cycle(number) for number in range(1, WORK_ORDER_COUNT + 1))
    return f"{HEADER}\n{cycles}\n"


def whole_book_mark() -> str:
    marked_text = synthetic_book().rstrip("\n")
    digest = hashlib.sha256(marked_text.encode("utf-8")).hexdigest()[:16]
    return f"{2 * WORK_ORDER_COUNT}:{digest}"


def packet(number: int) -> str:
    facts = "\n".join(f"- fact {line}: {PAD}" for line in range(PACKET_FACT_LINES))
    return f"# Task {number}: load\n- Owner: engineer\n- Bars: python, ui\n## Facts\n{facts}\n"


@pytest.fixture
def book(tmp_path: Path) -> Path:
    path = tmp_path / "book.md"
    path.write_text(synthetic_book(), encoding="utf-8")
    assert path.stat().st_size >= MIN_BOOK_BYTES
    packets = tmp_path / "packets"
    packets.mkdir()
    for number in range(1, PACKET_COUNT + 1):
        (packets / f"task-{number}.md").write_text(packet(number), encoding="utf-8")
    return path


def p95_seconds(arguments: list[str], expected_stdout: str) -> float:
    durations = []
    for _ in range(RUNS):
        started = time.perf_counter()
        result = subprocess.run(
            [sys.executable, str(BOOK_SCRIPT), *arguments],
            capture_output=True,
            text=True,
            check=False,
            timeout=TIMEOUT_SECONDS,
        )
        durations.append(time.perf_counter() - started)
        assert (result.returncode, result.stdout) == (0, expected_stdout)
    return sorted(durations)[NEAREST_RANK_P95_INDEX]


def test_check_on_300_entry_book_meets_p95_budget(book: Path) -> None:
    assert p95_seconds(["check", str(book)], "ok\n") <= P95_BUDGET_SECONDS


def test_check_since_mark_on_300_entry_book_meets_p95_budget(book: Path) -> None:
    arguments = ["check", str(book), f"--since={whole_book_mark()}"]

    assert p95_seconds(arguments, "ok\n") <= P95_BUDGET_SECONDS


def test_next_mark_on_300_entry_book_meets_p95_budget(book: Path) -> None:
    routed = f"mark {whole_book_mark()}\nidle\n"

    assert p95_seconds(["next", str(book), "--mark"], routed) <= P95_BUDGET_SECONDS
