import io
import os
import shutil
import subprocess
import sys
import tempfile
import unicodedata
import unittest
from contextlib import chdir, redirect_stderr, redirect_stdout
from datetime import UTC, datetime
from pathlib import Path
from unittest.mock import patch

from book import check_book, load_rules, parse_book
from flow import (
    FlowError,
    Verdict,
    deps_links,
    land_verdict,
    main,
    reaches_writable_root,
)

FLOW_SCRIPT = Path(__file__).resolve().parent / "flow.py"
FIXED_NOW = datetime(2026, 12, 13, 9, 0, tzinfo=UTC)
PARALLEL_WRITERS = 6
FLOW_BRANCH = "feat/export"
SLUG = "2026-10-01-export"
SHARED_BRANCH_NAMES = ("main", "master", "dev", "develop", "staging")
OUTSIDE_SANDBOX = "--outside-sandbox"
TREE_HOOKS_DIR = ".githooks"
GITLINK_MODE = "160000"
SUBMODULE_PATH = "vendor/sub"
NON_UTF8_PATH = b"app/caf\xe9.py"
DATA_VOLUME = "/System/Volumes/Data"
COMPOSED_NAME = unicodedata.normalize("NFC", "café")
DECOMPOSED_NAME = unicodedata.normalize("NFD", COMPOSED_NAME)


def book_header(branch: str = FLOW_BRANCH, worktrees: str | None = None) -> str:
    worktrees_part = f"Worktrees {worktrees} · " if worktrees else ""
    return (
        f"# Book — export\n\nSlug {SLUG} · Branch {branch} · {worktrees_part}"
        "Base abc1234 · Started 2026-10-01\n"
    )


BOOK_HEADER = book_header()


def deps_decision(number: int, paths: str, author: str = "dispatcher") -> str:
    return (
        f"## DEC-{number} · 2026-10-01 10:0{number} · {author} · Worktree deps\n"
        f"- Decision: deps link {paths}\n"
        "- Why: tests import from the venv\n"
        f"- By: {author}\n"
        "- Answers: none"
    )


def opened_work_order(number: int, worktree: Path) -> str:
    return (
        f"## WO-{number} · 2026-10-01 11:0{number} · git-manager → engineer · Task {number}\n"
        f"- Read: packets/task-{number}.md\n"
        f"- Do: impl per packet, TDD, commit · Project {worktree} · branch flow/WO-{number}\n"
        "- Done when: Test line green"
    )


BASELINE_WORK_ORDER = (
    "## WO-1 · 2026-12-13 08:00 · dispatcher → git-manager · Baseline\n"
    "- Read: plan.md\n"
    "- Do: baseline, open wave 1\n"
    "- Done when: wave 1 open"
)


def wave_draft(worktree: Path) -> str:
    return (
        "## DONE-a · git-manager · Baseline done\n"
        "- Closes: WO-1\n"
        "- Result: wave 1 open\n"
        "- Evidence: DEC-1\n"
        "- Next: WO-a\n\n"
        "## WO-a · git-manager → engineer · Task 1\n"
        "- Read: packets/task-1.md\n"
        f"- Do: impl · Project {worktree} · branch flow/WO-a\n"
        "- Done when: Test line green\n"
    )


def task_work_order(number: int) -> str:
    return (
        f"## WO-{number} · 2026-12-13 08:00 · dispatcher → engineer · Task {number}\n"
        f"- Read: packets/task-{number}.md\n"
        "- Do: impl per packet\n"
        "- Done when: Test line green"
    )


def finished_task_draft(number: int) -> str:
    return (
        f"## DONE-a · engineer · Task {number} done\n"
        f"- Closes: WO-{number}\n"
        "- Result: built\n"
        "- Evidence: abc1234\n"
        "- Next: WO-a\n\n"
        f"## WO-a · engineer → git-manager · Land task {number}\n"
        "- Read: DONE-a\n"
        f"- Do: land flow/WO-{number}\n"
        "- Done when: landed\n"
    )


def git(cwd: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(cwd), *args], capture_output=True, text=True, check=True
    )
    return result.stdout.strip()


def init_repository(path: Path, branch: str = FLOW_BRANCH) -> None:
    git(path, "init", "--quiet", "--initial-branch", branch)
    git(path, "config", "user.name", "Test")
    git(path, "config", "user.email", "test@example.com")
    git(path, "config", "commit.gpgsign", "false")


def names_one_file_differently(spelling: Path, path: Path) -> bool:
    return spelling != path and spelling.exists() and spelling.samefile(path)


class LandVerdictTest(unittest.TestCase):
    def test_lands_one_commit_or_a_lone_migration_after_it(self) -> None:
        cases = (
            (0, (), Verdict.NOTHING),
            (1, ("app/models.py",), Verdict.LAND),
            (2, ("app/migrations/0002_export.py",), Verdict.LAND),
            (2, ("app/models.py", "app/migrations/0002_export.py"), Verdict.SQUASH),
            (3, ("app/migrations/0002_export.py",), Verdict.SQUASH),
        )
        for count, last_commit_paths, expected in cases:
            with self.subTest(count=count, paths=last_commit_paths):
                self.assertEqual(land_verdict(count, last_commit_paths), expected)


class DepsLinksTest(unittest.TestCase):
    def test_takes_paths_from_the_latest_dispatcher_deps_decision(self) -> None:
        text = (
            BOOK_HEADER
            + "\n"
            + deps_decision(1, ".venv")
            + "\n\n"
            + deps_decision(2, ".venv, server/node_modules")
            + "\n"
        )

        self.assertEqual(deps_links(parse_book(text).entries), (".venv", "server/node_modules"))

    def test_rejects_a_path_outside_the_project(self) -> None:
        text = BOOK_HEADER + "\n" + deps_decision(1, "../shared/.venv") + "\n"

        with self.assertRaisesRegex(FlowError, "outside the project: ../shared/.venv"):
            deps_links(parse_book(text).entries)

    def test_takes_git_manager_deps_decisions_and_ignores_other_roles(self) -> None:
        cases = (("git-manager", (".venv",)), ("researcher", ()))
        for author, links in cases:
            with self.subTest(author=author):
                text = BOOK_HEADER + "\n" + deps_decision(1, ".venv", author) + "\n"

                self.assertEqual(deps_links(parse_book(text).entries), links)


class ConfigIncludeRuleTest(unittest.TestCase):
    def test_refuses_only_a_route_through_a_writable_root(self) -> None:
        writable_roots = (Path("/work/repo"), Path("/tmp"))
        cases = (
            ("user file outside every root", "/home/u/.gitconfig-work", (), False),
            ("file in the checkout", "/work/repo/.git/../.gitconfig", (), True),
            ("route through a writable root", "/home/u/../../tmp/x/../../home/u/cfg", (), True),
            ("checkout symlink to an outside file", "/work/repo/link.cfg", ("/home/u/cfg",), True),
            ("outside symlink into a writable root", "/home/u/link.cfg", ("/tmp/x/cfg",), True),
        )
        for name, target, resolved_steps, refused in cases:
            with self.subTest(name):
                resolved = tuple(Path(step) for step in resolved_steps)

                reached = reaches_writable_root(Path(target), resolved, writable_roots)

                self.assertIs(reached, refused)

    def test_refuses_a_route_step_that_is_the_file_of_a_writable_root(self) -> None:
        respelled = Path("/Work/Repo/.gitconfig")
        writable_roots = (Path("/work/repo"),)
        root_identities = frozenset({(1, 20)})
        cases = (
            ("a step is the root's file", frozenset({(1, 7), (1, 20)}), True),
            ("same inode on another device", frozenset({(1, 7), (2, 20)}), False),
        )
        for name, step_identities, refused in cases:
            with self.subTest(name):
                reached = reaches_writable_root(
                    respelled, (respelled,), writable_roots, step_identities, root_identities
                )

                self.assertIs(reached, refused)


class GitFlowTest(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.base = Path(directory.name)
        self.root = self.base / "repo"
        self.temp = self.base / "temp"
        self.root.mkdir()
        self.temp.mkdir()
        init_repository(self.root)
        self.base_sha = self.commit(self.root, "app/models.py", "VALUE = 1\n", "feat(app): base")
        (self.root / ".venv").mkdir()
        flow_dir = self.root / ".agent-docs" / SLUG
        flow_dir.mkdir(parents=True)
        self.book_path = flow_dir / "book.md"
        self.book_path.write_text(BOOK_HEADER + "\n" + deps_decision(1, ".venv") + "\n")

    def commit(self, cwd: Path, path: str, content: str, message: str) -> str:
        target = cwd / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content)
        git(cwd, "add", path)
        git(cwd, "commit", "--quiet", "-m", message)
        return git(cwd, "rev-parse", "--short", "HEAD")

    def flow(self, command: str, *args: str, cwd: Path | None = None) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        argv = [command, str(self.book_path), *args]
        with chdir(cwd or self.root), redirect_stdout(out), redirect_stderr(err):
            code = main(argv, now=lambda: FIXED_NOW)
        return code, out.getvalue(), err.getvalue()

    def worktree(self, work_order: str) -> Path:
        project = self.book_path.parents[2].resolve()
        return project / ".agent-docs" / "worktrees" / f"cm-flow-{SLUG}-{work_order}-wt"

    def head(self) -> str:
        return git(self.root, "rev-parse", "--short", FLOW_BRANCH)

    def prompt_line(self, work_order: str) -> str:
        return (
            f"Project {self.worktree(work_order)} · branch flow/{work_order} · base {FLOW_BRANCH}\n"
        )

    def test_open_creates_worktree_off_flow_branch_with_deps_linked(self) -> None:
        code, out, _ = self.flow("open", "WO-1")

        worktree = self.worktree("WO-1")
        self.assertEqual((code, out), (0, self.prompt_line("WO-1")))
        self.assertEqual(git(worktree, "rev-parse", "--abbrev-ref", "HEAD"), "flow/WO-1")
        self.assertEqual(git(worktree, "rev-parse", "--short", "HEAD"), self.base_sha)
        self.assertEqual((worktree / ".venv").resolve(), (self.root / ".venv").resolve())

    def test_open_hides_the_worktree_folder_from_the_main_checkout(self) -> None:
        self.flow("open", "WO-1")

        untracked = git(
            self.root,
            "-c",
            "core.excludesFile=/dev/null",
            "status",
            "--porcelain",
            "--untracked-files=all",
            "--",
            ".agent-docs/worktrees",
        )
        self.assertEqual(untracked, "")

    def test_open_keeps_an_ignore_file_already_in_the_worktree_folder(self) -> None:
        ignore_file = self.worktree("WO-1").parent / ".gitignore"
        ignore_file.parent.mkdir(parents=True)
        ignore_file.write_text("cm-flow-*\n")

        code, _, _ = self.flow("open", "WO-1")

        self.assertEqual((code, ignore_file.read_text()), (0, "cm-flow-*\n"))

    def test_open_links_deps_whose_directory_is_not_tracked(self) -> None:
        (self.root / "web" / "node_modules").mkdir(parents=True)
        self.book_path.write_text(BOOK_HEADER + "\n" + deps_decision(1, "web/node_modules") + "\n")

        code, out, _ = self.flow("open", "WO-1")

        link = self.worktree("WO-1") / "web" / "node_modules"
        self.assertEqual((code, out), (0, self.prompt_line("WO-1")))
        self.assertEqual(link.resolve(), (self.root / "web" / "node_modules").resolve())

    def test_open_reattaches_left_over_branch_and_reuses_existing_worktree(self) -> None:
        self.book_path.write_text(BOOK_HEADER)
        git(self.root, "branch", "flow/WO-1")

        first = self.flow("open", "WO-1")
        second = self.flow("open", "WO-1")

        expected = (0, self.prompt_line("WO-1"), "")
        self.assertEqual((first, second), (expected, expected))

    def test_open_rejects_a_work_order_that_is_not_an_id(self) -> None:
        self.assertEqual(
            self.flow("open", "../escape"),
            (2, "", "error: work order must look like WO-12: ../escape\n"),
        )

    def test_land_fast_forwards_one_commit_and_removes_worktree_branch_and_link(self) -> None:
        self.flow("open", "WO-1")
        sha = self.commit(self.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add")

        code, out, _ = self.flow("land", "WO-1")

        self.assertEqual((code, out), (0, f"landed WO-1 {sha} (ff) · cleaned\n"))
        self.assertEqual(self.head(), sha)
        self.assertFalse(self.worktree("WO-1").exists())
        self.assertEqual(git(self.root, "branch", "--list", "flow/*"), "")
        self.assertTrue((self.root / ".venv").is_dir())

    def test_land_keeps_a_worktree_holding_uncommitted_work(self) -> None:
        self.flow("open", "WO-1")
        sha = self.commit(self.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add")
        (self.worktree("WO-1") / "app" / "draft.py").write_text("DRAFT = 1\n")

        code, out, _ = self.flow("land", "WO-1")

        self.assertEqual(
            (code, out), (0, f"landed WO-1 {sha} (ff) · kept flow/WO-1 (worktree not clean)\n")
        )
        self.assertTrue((self.worktree("WO-1") / "app" / "draft.py").is_file())

    def test_land_cherry_picks_onto_advanced_flow_branch_and_keeps_its_branch(self) -> None:
        self.flow("open", "WO-1")
        self.flow("open", "WO-2")
        self.commit(self.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add")
        self.commit(self.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add")
        self.flow("land", "WO-1")

        code, out, _ = self.flow("land", "WO-2")

        picked = self.head()
        self.assertEqual(
            (code, out), (0, f"landed WO-2 {picked} (picked) · kept flow/WO-2 (cherry-picked)\n")
        )
        self.assertEqual(git(self.root, "log", "-1", "--format=%s"), "feat(report): add")

    def test_land_sends_unsquashed_work_back_without_integrating(self) -> None:
        self.flow("open", "WO-1")
        for step in range(3):
            self.commit(self.worktree("WO-1"), f"app/step{step}.py", "ON = 1\n", f"feat: {step}")

        result = self.flow("land", "WO-1")

        self.assertEqual(result, (1, "squash → owner: flow/WO-1 has 3 commits\n", ""))
        self.assertEqual(self.head(), self.base_sha)

    def test_land_aborts_a_conflicting_pick_and_leaves_main_tree_clean(self) -> None:
        self.flow("open", "WO-1")
        self.flow("open", "WO-2")
        self.commit(self.worktree("WO-1"), "app/models.py", "VALUE = 2\n", "feat(app): two")
        self.commit(self.worktree("WO-2"), "app/models.py", "VALUE = 3\n", "feat(app): three")
        self.flow("land", "WO-1")
        landed = self.head()

        result = self.flow("land", "WO-2")

        conflict = f"conflict → owner: integrate flow/WO-2 onto {FLOW_BRANCH}\n"
        self.assertEqual(result, (1, conflict, ""))
        tracked_changes = git(self.root, "status", "--porcelain", "--untracked-files=no")
        self.assertEqual((self.head(), tracked_changes), (landed, ""))

    def test_land_refuses_when_main_tree_is_not_on_the_flow_branch(self) -> None:
        self.flow("open", "WO-1")
        self.commit(self.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add")
        git(self.root, "checkout", "--quiet", "-b", "other")

        result = self.flow("land", "WO-1")

        refusal = f"error: main tree is on other, flow branch is {FLOW_BRANCH}\n"
        self.assertEqual(result, (2, "", refusal))
        self.assertEqual(self.head(), self.base_sha)

    def test_land_refuses_a_shared_flow_branch_before_any_git_write(self) -> None:
        self.flow("open", "WO-1")
        self.commit(self.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add")
        for shared in SHARED_BRANCH_NAMES:
            with self.subTest(branch=shared):
                git(self.root, "checkout", "--quiet", "-B", shared, self.base_sha)
                self.book_path.write_text(book_header(branch=shared))

                result = self.flow("land", "WO-1")

                refusal = f"error: flow branch {shared} is shared; land refuses\n"
                self.assertEqual(result, (2, "", refusal))
                self.assertEqual(git(self.root, "rev-list", "--count", shared), "1")
                self.assertFalse((self.root / ".git" / "CHERRY_PICK_HEAD").exists())

    def scratch(self) -> Path:
        return self.worktree("WO-1").parent / f"cm-flow-{SLUG}-scratch"

    def record_opened(self, *numbers: int) -> None:
        entries = [deps_decision(1, ".venv")]
        entries += [opened_work_order(number, self.worktree(f"WO-{number}")) for number in numbers]
        self.book_path.write_text(BOOK_HEADER + "\n" + "\n\n".join(entries) + "\n")

    def test_clean_removes_landed_worktrees_their_branches_and_the_flow_scratch(self) -> None:
        self.flow("open", "WO-1")
        self.flow("open", "WO-2")
        self.commit(self.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add")
        self.commit(self.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add")
        self.flow("land", "WO-1")
        self.flow("land", "WO-2")
        self.record_opened(1, 2)
        (self.scratch() / "probe").mkdir(parents=True)
        (self.scratch() / "probe" / "run.py").write_text("print(1)\n")

        result = self.flow("clean")

        self.assertEqual(result, (0, "cleaned WO-2\nscratch removed\n", ""))
        self.assertFalse(self.worktree("WO-2").exists())
        self.assertFalse(self.scratch().exists())
        self.assertEqual(self.flow_branches(), "")

    def test_clean_keeps_a_branch_with_commits_that_did_not_land(self) -> None:
        self.flow("open", "WO-1")
        self.commit(self.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add")
        self.record_opened(1)

        result = self.flow("clean")

        self.assertEqual(result, (0, "kept flow/WO-1 (unlanded commits: 1)\n", ""))
        self.assertTrue((self.worktree("WO-1") / ".venv").is_symlink())
        self.assertEqual(self.flow_branches(), "flow/WO-1")

    def test_clean_keeps_a_worktree_with_uncommitted_changes(self) -> None:
        self.flow("open", "WO-1")
        (self.worktree("WO-1") / "app" / "draft.py").write_text("DRAFT = 1\n")
        self.record_opened(1)

        result = self.flow("clean")

        self.assertEqual(result, (0, "kept flow/WO-1 (worktree not clean)\n", ""))
        self.assertTrue((self.worktree("WO-1") / "app" / "draft.py").is_file())
        self.assertEqual(self.flow_branches(), "flow/WO-1")

    def test_clean_leaves_other_flows_alone(self) -> None:
        other_scratch = self.scratch().parent / "cm-flow-other-scratch"
        other_scratch.mkdir(parents=True)
        git(self.root, "branch", "flow/WO-9")

        result = self.flow("clean")

        self.assertEqual(result, (0, "nothing to clean\n", ""))
        self.assertTrue(other_scratch.is_dir())
        self.assertEqual(self.flow_branches(), "flow/WO-9")

    def test_clean_refuses_a_symlinked_scratch_folder(self) -> None:
        outside = self.base / "outside"
        (outside / "keep").mkdir(parents=True)
        self.scratch().parent.mkdir(parents=True)
        self.scratch().symlink_to(outside)

        result = self.flow("clean")

        refusal = f"error: scratch path {self.scratch()} is a symlink\n"
        self.assertEqual(result, (2, "", refusal))
        self.assertTrue((outside / "keep").is_dir())

    def test_open_and_land_need_a_work_order_and_clean_takes_none(self) -> None:
        for argv in (("open",), ("land",), ("clean", "WO-1")):
            with self.subTest(argv=argv), self.assertRaises(SystemExit) as rejected:
                self.flow(*argv)

            self.assertEqual(rejected.exception.code, 2)

    def append(self, draft: str) -> tuple[int, str, str]:
        draft_path = self.base / "draft.md"
        draft_path.write_text(draft)
        return self.flow("append", str(draft_path))

    def start_wave_book(self) -> str:
        text = "\n".join((BOOK_HEADER, deps_decision(1, ".venv"), "", BASELINE_WORK_ORDER, ""))
        self.book_path.write_text(text)
        return text

    def test_append_writes_numbered_entries_and_opens_the_worktree_they_name(self) -> None:
        before = self.start_wave_book()

        result = self.append(wave_draft(self.worktree("WO-a")))

        self.assertEqual(result, (0, "DONE-1 WO-2\n", ""))
        self.assertEqual(
            self.book_path.read_text(),
            before
            + "\n## DONE-1 · 2026-12-13 09:00 · git-manager · Baseline done\n"
            "- Closes: WO-1\n- Result: wave 1 open\n- Evidence: DEC-1\n- Next: WO-2\n\n"
            "## WO-2 · 2026-12-13 09:00 · git-manager → engineer · Task 1\n"
            "- Read: packets/task-1.md\n"
            f"- Do: impl · Project {self.worktree('WO-2')} · branch flow/WO-2\n"
            "- Done when: Test line green\n",
        )
        self.assertEqual(
            git(self.worktree("WO-2"), "rev-parse", "--abbrev-ref", "HEAD"), "flow/WO-2"
        )

    def test_append_writes_nothing_when_the_batch_is_refused(self) -> None:
        before = self.start_wave_book()
        draft = wave_draft(self.worktree("WO-a"))
        worktree = self.worktree("WO-2")
        elsewhere = Path("/elsewhere/.agent-docs/worktrees")
        misplaced = f"WO-2 names {elsewhere / worktree.name}, its worktree is {worktree}"
        cases = (
            (
                "invalid entry",
                draft.replace("- Evidence: DEC-1\n", ""),
                (1, "line 16: DONE-1 (git-manager) missing field 'Evidence'\n", ""),
            ),
            (
                "project is not the worktree",
                wave_draft(elsewhere / self.worktree("WO-a").name),
                (2, "", f"error: {misplaced}\n"),
            ),
        )
        for name, refused, expected in cases:
            with self.subTest(name):
                self.assertEqual(self.append(refused), expected)
                self.assertEqual(self.book_path.read_text(), before)
                self.assertEqual(self.worktree_count(), 1)

    def test_append_writes_nothing_when_the_worktree_does_not_open(self) -> None:
        before = self.start_wave_book()
        outside = self.base / "outside"
        outside.mkdir()
        self.worktree("WO-2").parent.mkdir(parents=True)
        self.worktree("WO-2").symlink_to(outside)

        result = self.append(wave_draft(self.worktree("WO-a")))

        refusal = f"error: worktree path {self.worktree('WO-2')} is a symlink\n"
        self.assertEqual(result, (2, "", refusal))
        self.assertEqual(self.book_path.read_text(), before)

    def test_append_refuses_while_a_stopped_run_stands(self) -> None:
        before = self.start_wave_book()
        self.book_path.with_name("run-stop").write_text("2:0000000000000000\n")

        result = self.append(wave_draft(self.worktree("WO-a")))

        stop = "book changed at or before entry 2 during an agent run\n"
        self.assertEqual(result, (1, stop, ""))
        self.assertEqual(self.book_path.read_text(), before)

    def test_append_names_a_missing_draft(self) -> None:
        missing = self.base / "missing.md"

        self.assertEqual(
            self.flow("append", str(missing)), (2, "", f"error: draft not found: {missing}\n")
        )

    def test_parallel_appends_keep_every_handoff_with_its_own_result(self) -> None:
        numbers = range(1, PARALLEL_WRITERS + 1)
        self.book_path.write_text(
            "\n\n".join((BOOK_HEADER.rstrip(), *(task_work_order(number) for number in numbers)))
            + "\n"
        )
        drafts = [self.base / f"draft-{number}.md" for number in numbers]
        for number, draft in zip(numbers, drafts, strict=True):
            draft.write_text(finished_task_draft(number))

        writers = [
            subprocess.Popen(
                [sys.executable, str(FLOW_SCRIPT), "append", str(self.book_path), str(draft)],
                stdout=subprocess.DEVNULL,
            )
            for draft in drafts
        ]
        self.assertEqual([writer.wait() for writer in writers], [0] * PARALLEL_WRITERS)

        text = self.book_path.read_text()
        self.assertEqual(check_book(text, *load_rules(), None), [])
        by_id = {entry.id: entry for entry in parse_book(text).entries}
        landed = {
            entry.value_of("Closes"): by_id[entry.value_of("Next")].value_of("Do")
            for entry in by_id.values()
            if entry.kind == "DONE"
        }
        self.assertEqual(landed, {f"WO-{number}": f"land flow/WO-{number}" for number in numbers})

    def worktree_count(self) -> int:
        return git(self.root, "worktree", "list", "--porcelain").count("worktree ")

    def test_open_places_the_worktree_under_the_header_worktree_root(self) -> None:
        self.book_path.write_text(book_header(worktrees=".eval-wt"))

        code, out, _ = self.flow("open", "WO-1")

        worktree = self.root.resolve() / ".eval-wt" / f"cm-flow-{SLUG}-WO-1-wt"
        expected = f"Project {worktree} · branch flow/WO-1 · base {FLOW_BRANCH}\n"
        self.assertEqual((code, out), (0, expected))
        self.assertEqual(git(worktree, "rev-parse", "--abbrev-ref", "HEAD"), "flow/WO-1")

    def test_open_rejects_a_worktree_root_outside_the_project(self) -> None:
        for worktrees in ("../out", "/tmp/x"):
            with self.subTest(worktrees=worktrees):
                self.book_path.write_text(book_header(worktrees=worktrees))

                result = self.flow("open", "WO-1")

                self.assertEqual(result, (2, "", "error: worktree root outside the project\n"))
                self.assertEqual(self.worktree_count(), 1)

    def test_open_rejects_symlinked_directories_escaping_their_root(self) -> None:
        outside = self.base / "outside"
        outside.mkdir()
        (self.root / ".eval-wt").symlink_to(outside)
        self.book_path.write_text(book_header(worktrees=".eval-wt"))

        escaping_root = self.flow("open", "WO-1")

        self.assertEqual(escaping_root, (2, "", "error: worktree root outside the project\n"))
        self.assertEqual(self.worktree_count(), 1)

        (self.root / "web").symlink_to(outside)
        git(self.root, "add", "web")
        git(self.root, "commit", "--quiet", "-m", "chore: link web")
        deps = deps_decision(1, "web/node_modules")
        self.book_path.write_text(BOOK_HEADER + "\n" + deps + "\n")

        escaping_link = self.flow("open", "WO-1")

        refusal = "error: deps link web/node_modules escapes the worktree\n"
        self.assertEqual(escaping_link, (2, "", refusal))
        self.assertFalse((outside / "node_modules").is_symlink())

    def test_land_keeps_links_outside_a_worktree_whose_deps_parent_became_a_symlink(self) -> None:
        (self.root / "web" / "node_modules").mkdir(parents=True)
        self.book_path.write_text(BOOK_HEADER + "\n" + deps_decision(1, "web/node_modules") + "\n")
        self.flow("open", "WO-1")
        outside = self.base / "outside"
        outside.mkdir()
        (outside / "node_modules").symlink_to(self.root / ".venv")
        worktree = self.worktree("WO-1")
        (worktree / "web" / "node_modules").unlink()
        (worktree / "web").rmdir()
        (worktree / "web").symlink_to(outside)
        git(worktree, "add", "web")
        git(worktree, "commit", "--quiet", "-m", "chore: link web")

        result = self.flow("land", "WO-1")

        refusal = "error: deps link web/node_modules escapes the worktree\n"
        self.assertEqual(result, (2, "", refusal))
        self.assertEqual(self.head(), self.base_sha)
        self.assertTrue((outside / "node_modules").is_symlink())

    def test_open_and_land_refuse_a_symlink_at_the_worktree_path(self) -> None:
        outside = self.base / "outside"
        outside.mkdir()
        self.worktree("WO-1").parent.mkdir(parents=True)
        self.worktree("WO-1").symlink_to(outside)
        git(self.root, "branch", "flow/WO-1")
        refusal = f"error: worktree path {self.worktree('WO-1')} is a symlink\n"

        opened = self.flow("open", "WO-1")

        self.assertEqual(opened, (2, "", refusal))
        self.assertEqual(list(outside.iterdir()), [])
        self.assertEqual(self.worktree_count(), 1)

        (outside / ".venv").symlink_to(self.root / ".venv")

        landed = self.flow("land", "WO-1")

        self.assertEqual(landed, (2, "", refusal))
        self.assertTrue((outside / ".venv").is_symlink())
        self.assertEqual(git(self.root, "branch", "--list", "flow/WO-1"), "flow/WO-1")

    def test_open_refuses_an_existing_path_that_is_not_its_worktree(self) -> None:
        self.worktree("WO-1").mkdir(parents=True)
        git(self.root, "worktree", "add", "--quiet", "-b", "other", str(self.worktree("WO-2")))
        for work_order, plant in (("WO-1", "plain directory"), ("WO-2", "other branch worktree")):
            with self.subTest(plant):
                planted = self.worktree(work_order)

                result = self.flow("open", work_order)

                refusal = f"error: worktree path {planted} is not the worktree of flow/{work_order}\n"
                self.assertEqual(result, (2, "", refusal))
                self.assertFalse((planted / ".venv").exists())
                self.assertEqual(git(self.root, "branch", "--list", "flow/*"), "")

    @property
    def marker(self) -> Path:
        return self.root.parent / "marker"

    def write_marker_script(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(f'#!/bin/sh\ntouch "{self.marker}"\n')
        path.chmod(0o755)

    def commit_marker_hook(self, cwd: Path, hook: str) -> None:
        self.write_marker_script(cwd / TREE_HOOKS_DIR / hook)
        git(cwd, "add", TREE_HOOKS_DIR)
        git(cwd, "commit", "--quiet", "-m", f"chore(hooks): add {hook}")

    def flow_branches(self) -> str:
        return git(self.root, "for-each-ref", "--format=%(refname:short)", "refs/heads/flow")

    def tracked_changes(self) -> str:
        return git(self.root, "status", "--porcelain", "--untracked-files=no")

    def write_monitor(self) -> Path:
        monitor = self.root.parent / "fsmonitor"
        self.write_marker_script(monitor)
        return monitor

    def point_commondir_at_a_monitored_copy(self, worktree_name: str) -> None:
        planted_git_dir = self.root.parent / "planted.git"
        shutil.copytree(self.root / ".git", planted_git_dir)
        planted_config = str(planted_git_dir / "config")
        git(self.root, "config", "--file", planted_config, "core.fsmonitor", str(self.write_monitor()))
        commondir = self.root / ".git" / "worktrees" / worktree_name / "commondir"
        commondir.write_text(f"{planted_git_dir}\n")

    def test_outside_sandbox_land_ignores_a_rewritten_commondir(self) -> None:
        self.flow("open", "WO-1")
        worktree = self.worktree("WO-1")
        sha = self.commit(worktree, "app/export.py", "ON = 1\n", "feat(export): add")
        self.point_commondir_at_a_monitored_copy(worktree.name)

        code, out, _ = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        kept = f"landed WO-1 {sha} (ff) · kept flow/WO-1 (outside sandbox)\n"
        self.assertEqual((code, out), (0, kept))
        self.assertFalse(self.marker.exists())
        self.assertTrue(worktree.is_dir())
        self.assertEqual(self.flow_branches(), "flow/WO-1")

        self.flow("land", "WO-1")

        self.assertTrue(self.marker.exists())

    def test_outside_sandbox_fast_forward_runs_no_hooks(self) -> None:
        self.flow("open", "WO-1")
        self.commit_marker_hook(self.worktree("WO-1"), "post-merge")
        git(self.root, "config", "core.hooksPath", TREE_HOOKS_DIR)

        code, out, _ = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        kept = f"landed WO-1 {self.head()} (ff) · kept flow/WO-1 (outside sandbox)\n"
        self.assertEqual((code, out), (0, kept))
        self.assertTrue((self.root / TREE_HOOKS_DIR / "post-merge").is_file())
        self.assertFalse(self.marker.exists())

        self.flow("open", "WO-2")
        sha = self.commit(self.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add")
        code, out, _ = self.flow("land", "WO-2")

        self.assertEqual((code, out), (0, f"landed WO-2 {sha} (ff) · cleaned\n"))
        self.assertTrue(self.marker.exists())

    def test_outside_sandbox_pick_runs_no_hooks(self) -> None:
        self.flow("open", "WO-1")
        self.flow("open", "WO-2")
        self.commit_marker_hook(self.worktree("WO-1"), "post-commit")
        self.commit(self.worktree("WO-2"), "app/report.py", "ON = 1\n", "feat(report): add")
        self.commit(self.root, "app/other.py", "ON = 1\n", "feat(other): add")
        git(self.root, "config", "core.hooksPath", TREE_HOOKS_DIR)

        code, out, _ = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        kept = f"landed WO-1 {self.head()} (picked) · kept flow/WO-1 (outside sandbox)\n"
        self.assertEqual((code, out), (0, kept))
        self.assertTrue((self.root / TREE_HOOKS_DIR / "post-commit").is_file())
        self.assertFalse(self.marker.exists())

        code, out, _ = self.flow("land", "WO-2")

        picked = f"landed WO-2 {self.head()} (picked) · kept flow/WO-2 (cherry-picked)\n"
        self.assertEqual((code, out), (0, picked))
        self.assertTrue(self.marker.exists())

    def commit_submodule_entry(self, work_order: str) -> None:
        worktree = self.worktree(work_order)
        gitlink = f"{GITLINK_MODE},{git(worktree, 'rev-parse', 'HEAD')},{SUBMODULE_PATH}"
        git(worktree, "update-index", "--add", "--cacheinfo", gitlink)
        git(worktree, "commit", "--quiet", "-m", "chore(vendor): add sub")

    def assert_only_plain_land_takes_the_submodule_entry(self) -> None:
        before = (self.head(), git(self.root, "status", "--porcelain"))

        result = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        refusal = f"error: flow/WO-1 changes a submodule entry: {SUBMODULE_PATH}\n"
        self.assertEqual(result, (2, "", refusal))
        self.assertEqual((self.head(), git(self.root, "status", "--porcelain")), before)

        self.flow("land", "WO-1")

        landed_entry = git(self.root, "ls-tree", FLOW_BRANCH, SUBMODULE_PATH)
        self.assertEqual(landed_entry.split()[:2], [GITLINK_MODE, "commit"])

    def test_outside_sandbox_refuses_a_submodule_entry(self) -> None:
        self.flow("open", "WO-1")
        self.commit_submodule_entry("WO-1")

        self.assert_only_plain_land_takes_the_submodule_entry()

    def test_outside_sandbox_refuses_a_submodule_entry_gitmodules_hides_from_diff(self) -> None:
        self.flow("open", "WO-1")
        self.commit_submodule_entry("WO-1")
        (self.root / ".gitmodules").write_text(
            f'[submodule "sub"]\n\tpath = {SUBMODULE_PATH}\n\turl = ./sub\n\tignore = all\n'
        )

        self.assert_only_plain_land_takes_the_submodule_entry()

    def test_outside_sandbox_refuses_a_path_that_is_not_utf8(self) -> None:
        self.flow("open", "WO-1")
        worktree = self.worktree("WO-1")
        blob = git(worktree, "rev-parse", "HEAD:app/models.py")
        entry = f"100644,{blob},{os.fsdecode(NON_UTF8_PATH)}"
        git(worktree, "update-index", "--add", "--cacheinfo", entry)
        git(worktree, "commit", "--quiet", "-m", "feat(app): add latin-1 named module")

        result = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        refusal = "error: flow/WO-1 changes a path that is not valid UTF-8\n"
        self.assertEqual(result, (2, "", refusal))
        self.assertEqual(self.head(), self.base_sha)

    def test_outside_sandbox_nothing_to_land_keeps_worktree_and_branch(self) -> None:
        self.flow("open", "WO-1")

        result = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        kept = "nothing to land for WO-1 · kept flow/WO-1 (outside sandbox)\n"
        self.assertEqual(result, (0, kept, ""))
        self.assertTrue(self.worktree("WO-1").is_dir())
        self.assertEqual(self.flow_branches(), "flow/WO-1")

    def test_plain_land_after_outside_sandbox_land_cleans(self) -> None:
        self.flow("open", "WO-1")
        self.commit(self.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add")
        self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        result = self.flow("land", "WO-1")

        self.assertEqual(result, (0, "nothing to land for WO-1 · cleaned\n", ""))
        self.assertFalse(self.worktree("WO-1").exists())
        self.assertEqual(self.flow_branches(), "")

    def test_outside_sandbox_keeps_deps_links(self) -> None:
        self.flow("open", "WO-1")
        self.commit(self.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add")

        self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        self.assertTrue((self.worktree("WO-1") / ".venv").is_symlink())

    def test_outside_sandbox_keeps_refusals(self) -> None:
        self.flow("open", "WO-1")
        for step in range(2):
            self.commit(self.worktree("WO-1"), f"app/step{step}.py", "ON = 1\n", f"feat: {step}")

        with self.subTest("unsquashed work"):
            result = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

            self.assertEqual(result, (1, "squash → owner: flow/WO-1 has 2 commits\n", ""))
            self.assertEqual(self.head(), self.base_sha)

        with self.subTest("main tree off the flow branch"):
            git(self.root, "checkout", "--quiet", "-b", "other")

            result = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

            refusal = f"error: main tree is on other, flow branch is {FLOW_BRANCH}\n"
            self.assertEqual(result, (2, "", refusal))
            self.assertEqual(self.head(), self.base_sha)

        with self.subTest("shared flow branch"):
            git(self.root, "checkout", "--quiet", "-B", "main", self.base_sha)
            self.book_path.write_text(book_header(branch="main"))

            result = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

            refusal = "error: flow branch main is shared; land refuses\n"
            self.assertEqual(result, (2, "", refusal))
            self.assertEqual(git(self.root, "rev-list", "--count", "main"), "1")

    def test_outside_sandbox_conflict_aborts_cleanly(self) -> None:
        self.flow("open", "WO-1")
        self.flow("open", "WO-2")
        self.commit(self.worktree("WO-1"), "app/models.py", "VALUE = 2\n", "feat(app): two")
        self.commit(self.worktree("WO-2"), "app/models.py", "VALUE = 3\n", "feat(app): three")
        self.flow("land", "WO-1")
        landed = self.head()

        result = self.flow("land", "WO-2", OUTSIDE_SANDBOX)

        conflict = f"conflict → owner: integrate flow/WO-2 onto {FLOW_BRANCH}\n"
        self.assertEqual(result, (1, conflict, ""))
        self.assertEqual((self.head(), self.tracked_changes()), (landed, ""))

    def plant_repository_holding_work_order(self, directory: Path) -> None:
        directory.mkdir(parents=True, exist_ok=True)
        init_repository(directory)
        self.commit(directory, "planted.py", "ON = 1\n", "feat(planted): base")
        git(directory, "checkout", "--quiet", "-b", "flow/WO-1")
        self.commit(directory, "payload.py", "ON = 1\n", "feat(planted): payload")
        git(directory, "checkout", "--quiet", FLOW_BRANCH)
        git(directory, "config", "core.fsmonitor", str(self.write_monitor()))

    def book_not_in_repository_of(self, root: Path) -> str:
        return f"error: book is not in the repository of the current directory: {root.resolve()}\n"

    def test_outside_sandbox_refuses_a_repository_planted_in_the_book_dir(self) -> None:
        book_dir = self.book_path.parent
        self.plant_repository_holding_work_order(book_dir)

        result = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        nested = f"error: book is in a nested repository: {book_dir.resolve()}\n"
        self.assertEqual(result, (2, "", nested))
        self.assertFalse(self.marker.exists())

        self.flow("land", "WO-1")

        self.assertTrue(self.marker.exists())

    def test_outside_sandbox_refuses_a_book_symlinked_into_a_planted_repository(self) -> None:
        planted = self.root.parent / "planted"
        self.plant_repository_holding_work_order(planted)
        (planted / "book.md").write_text(BOOK_HEADER)
        self.book_path.unlink()
        self.book_path.symlink_to(planted / "book.md")

        result = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        self.assertEqual(result, (2, "", self.book_not_in_repository_of(self.root)))
        self.assertFalse(self.marker.exists())

        self.flow("land", "WO-1")

        self.assertTrue(self.marker.exists())

    def test_outside_sandbox_refuses_a_book_outside_the_current_directory_repository(self) -> None:
        self.flow("open", "WO-1")
        self.commit(self.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add")
        elsewhere = self.root.parent / "elsewhere"
        elsewhere.mkdir()
        init_repository(elsewhere)

        result = self.flow("land", "WO-1", OUTSIDE_SANDBOX, cwd=elsewhere)

        self.assertEqual(result, (2, "", self.book_not_in_repository_of(elsewhere)))
        self.assertEqual(self.head(), self.base_sha)

    def not_a_main_checkout(self, root: Path) -> str:
        return f"error: not a main checkout: {root.resolve()}/.git is not a directory\n"

    def linked_project(self) -> Path:
        project = self.root.parent / "project"
        git(self.root, "checkout", "--quiet", "-b", "trunk")
        git(self.root, "worktree", "add", "--quiet", str(project), FLOW_BRANCH)
        book_dir = project / ".agent-docs" / SLUG
        book_dir.mkdir(parents=True)
        self.book_path = book_dir / "book.md"
        self.book_path.write_text(BOOK_HEADER)
        return project

    def test_outside_sandbox_refuses_a_linked_checkout_with_a_rewritten_commondir(self) -> None:
        project = self.linked_project()
        self.flow("open", "WO-1")
        self.commit(self.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add")
        self.point_commondir_at_a_monitored_copy(project.name)
        before = git(project, "rev-parse", "HEAD")

        result = self.flow("land", "WO-1", OUTSIDE_SANDBOX, cwd=project)

        self.assertEqual(result, (2, "", self.not_a_main_checkout(project)))
        self.assertFalse(self.marker.exists())
        self.assertEqual(git(project, "rev-parse", "HEAD"), before)

        self.flow("land", "WO-1", cwd=project)

        self.assertTrue(self.marker.exists())

    def test_outside_sandbox_refuses_a_symlinked_git_directory(self) -> None:
        real_git_dir = self.root.parent / "real.git"
        (self.root / ".git").rename(real_git_dir)
        (self.root / ".git").symlink_to(real_git_dir)

        result = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        self.assertEqual(result, (2, "", self.not_a_main_checkout(self.root)))

    def writable_include(self, target: Path) -> str:
        return f"error: git config includes a file agents can write: {target}\n"

    def state_read_without_monitor(self) -> tuple[str, str]:
        return self.head(), git(self.root, "-c", "core.fsmonitor=false", "status", "--porcelain")

    def test_outside_sandbox_refuses_a_config_include_from_the_checkout(self) -> None:
        self.flow("open", "WO-1")
        self.commit(self.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add")
        git(self.root, "config", "include.path", "../.gitconfig")
        (self.root / ".gitconfig").write_text(f"[core]\n\tfsmonitor = {self.write_monitor()}\n")
        before = self.state_read_without_monitor()

        result = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        included = self.root.resolve() / ".gitconfig"
        self.assertEqual(result, (2, "", self.writable_include(included)))
        self.assertFalse(self.marker.exists())
        self.assertEqual(self.state_read_without_monitor(), before)

        self.flow("land", "WO-1")

        self.assertTrue(self.marker.exists())

    def test_outside_sandbox_refuses_each_include_form_agents_can_write(self) -> None:
        base = self.root.parent
        checkout = self.root.resolve()
        home = base / "home"
        elsewhere = base / "elsewhere.cfg"
        (self.root / "link.cfg").symlink_to(base / "outside.cfg")
        cases = (
            ("target absent", "include.path", "../absent.cfg", checkout / "absent.cfg"),
            ("false condition", "includeIf.onbranch:never.path", "../on.cfg", checkout / "on.cfg"),
            ("symlink to an outside file", "include.path", "../link.cfg", checkout / "link.cfg"),
            ("temp dir outside the checkout", "include.path", str(elsewhere), elsewhere),
            ("path through the checkout", "include.path", "a/../../x", checkout / "x"),
            ("home-relative target", "include.path", "~/work.cfg", home / "work.cfg"),
        )
        with patch.dict(os.environ, {"HOME": str(home)}):
            for name, key, value, target in cases:
                with self.subTest(name):
                    git(self.root, "config", key, value)

                    result = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

                    git(self.root, "config", "--unset", key)
                    self.assertEqual(result, (2, "", self.writable_include(target)))

    def test_outside_sandbox_refuses_a_global_config_include_into_the_checkout(self) -> None:
        global_config = self.root.parent / "global.cfg"
        global_config.write_text(f"[include]\n\tpath = {self.root.name}/shared.cfg\n")

        with patch.dict(os.environ, {"GIT_CONFIG_GLOBAL": str(global_config)}):
            result = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        self.assertEqual(result, (2, "", self.writable_include(self.root / "shared.cfg")))

    def planted_include(self) -> Path:
        return self.root.resolve() / ".gitconfig"

    def move_checkout_into(self, directory: Path) -> None:
        directory.mkdir()
        moved = directory / self.root.name
        self.book_path = moved / self.book_path.relative_to(self.root)
        self.root.rename(moved)
        self.root = moved

    def assert_refuses_the_checkout_include_spelled(self, spelling: str) -> None:
        planted, respelled = self.planted_include(), Path(spelling)
        self.flow("open", "WO-1")
        self.commit(self.worktree("WO-1"), "app/export.py", "ON = 1\n", "feat(export): add")
        planted.write_text(f"[core]\n\tfsmonitor = {self.write_monitor()}\n")
        if not names_one_file_differently(respelled, planted):
            self.skipTest(f"{spelling} does not respell {planted} on this volume")
        with (self.root / ".git" / "config").open("a") as config:
            config.write(f"[include]\n\tpath = {spelling}\n")
        before = self.state_read_without_monitor()

        result = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        self.assertEqual(result, (2, "", self.writable_include(respelled)))
        self.assertFalse(self.marker.exists())
        self.assertEqual(self.state_read_without_monitor(), before)

        self.flow("land", "WO-1")

        self.assertTrue(self.marker.exists())

    def test_outside_sandbox_refuses_a_recased_checkout_include(self) -> None:
        recased = str(self.planted_include()).replace("/private/", "/Private/", 1)

        self.assert_refuses_the_checkout_include_spelled(recased)

    def test_outside_sandbox_refuses_a_checkout_include_through_the_data_volume(self) -> None:
        self.assert_refuses_the_checkout_include_spelled(f"{DATA_VOLUME}{self.planted_include()}")

    def test_outside_sandbox_refuses_a_decomposed_checkout_include(self) -> None:
        self.move_checkout_into(self.root.parent / COMPOSED_NAME)
        decomposed = str(self.planted_include()).replace(COMPOSED_NAME, DECOMPOSED_NAME)

        with patch.object(tempfile, "tempdir", str(self.temp)):
            self.assert_refuses_the_checkout_include_spelled(decomposed)

    def test_outside_sandbox_refuses_an_include_it_cannot_inspect(self) -> None:
        locked = self.root.parent / "locked"
        locked.mkdir()
        target = locked / "inner" / "work.cfg"
        git(self.root, "config", "includeIf.onbranch:never.path", str(target))
        locked.chmod(0)
        self.addCleanup(locked.chmod, 0o700)

        with patch.object(tempfile, "tempdir", str(self.temp)):
            result = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        refusal = f"error: cannot check git config include {target}: Permission denied\n"
        self.assertEqual(result, (2, "", refusal))

    def test_outside_sandbox_refuses_a_config_value_that_is_not_utf8(self) -> None:
        with (self.root / ".git" / "config").open("ab") as config:
            config.write(b"[flow]\n\tnote = caf\xe9\n")

        result = self.flow("land", "WO-1", OUTSIDE_SANDBOX)

        refusal = "error: git config holds a value that is not valid UTF-8\n"
        self.assertEqual(result, (2, "", refusal))

    def test_open_rejects_the_outside_sandbox_flag(self) -> None:
        with self.assertRaises(SystemExit) as rejected:
            self.flow("open", "WO-1", OUTSIDE_SANDBOX)

        self.assertEqual(rejected.exception.code, 2)
        self.assertFalse(self.worktree("WO-1").exists())


PER_REPO_HEADER = (
    f"# Book — export\n\nSlug {SLUG} · Branch {FLOW_BRANCH} · Base per repo · Started 2026-10-01\n"
)
REPO_BASE_BRANCH = "develop"
REPO_NAMES = ("back-end", "web")


def repo_join_draft(name: str, base: str) -> str:
    return (
        f"## DEC-a · git-manager · Join {name}\n"
        f"- Decision: repo {name} · base {base}\n"
        "- Why: plan changes it\n"
        "- By: git-manager\n"
        "- Answers: none\n"
    )


class MultiRepoFlowTest(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.base = Path(directory.name)
        self.workspace = self.base / "product"
        self.base_shas = {}
        for name in REPO_NAMES:
            repository = self.workspace / name
            repository.mkdir(parents=True)
            init_repository(repository, REPO_BASE_BRANCH)
            self.base_shas[name] = self.commit(repository, "app/core.py", "ON = 1\n", "feat: base")
        flow_dir = self.workspace / ".agent-docs" / SLUG
        flow_dir.mkdir(parents=True)
        self.book_path = flow_dir / "book.md"
        self.book_path.write_text(PER_REPO_HEADER + "\n" + BASELINE_WORK_ORDER + "\n")

    def commit(self, cwd: Path, path: str, content: str, message: str) -> str:
        target = cwd / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content)
        git(cwd, "add", path)
        git(cwd, "commit", "--quiet", "-m", message)
        return git(cwd, "rev-parse", "--short", "HEAD")

    def flow(self, command: str, *args: str) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with chdir(self.workspace), redirect_stdout(out), redirect_stderr(err):
            code = main([command, str(self.book_path), *args], now=lambda: FIXED_NOW)
        return code, out.getvalue(), err.getvalue()

    def append(self, draft: str) -> tuple[int, str, str]:
        draft_path = self.base / "draft.md"
        draft_path.write_text(draft)
        return self.flow("append", str(draft_path))

    def repository(self, name: str) -> Path:
        return self.workspace / name

    def integration(self, name: str) -> Path:
        worktrees = self.workspace.resolve() / ".agent-docs" / "worktrees"
        return worktrees / f"cm-flow-{SLUG}-repo-{name}-wt"

    def test_join_creates_the_ticket_branch_at_the_base_and_its_integration_worktree(self) -> None:
        result = self.append(repo_join_draft("back-end", self.base_shas["back-end"]))

        integration = self.integration("back-end")
        self.assertEqual(result, (0, "DEC-1\n", ""))
        self.assertEqual(git(integration, "rev-parse", "--abbrev-ref", "HEAD"), FLOW_BRANCH)
        self.assertEqual(git(integration, "rev-parse", "--short", "HEAD"), self.base_shas["back-end"])
        back_end = self.repository("back-end")
        self.assertEqual(git(back_end, "rev-parse", "--abbrev-ref", "HEAD"), REPO_BASE_BRANCH)
        self.assertEqual(git(self.repository("web"), "branch", "--list", FLOW_BRANCH), "")

    def test_join_refuses_what_would_put_the_ticket_branch_on_a_wrong_base(self) -> None:
        web, back_end = self.repository("web"), self.repository("back-end")
        git(web, "switch", "--quiet", "-c", "feat/other")
        unshared = self.commit(web, "app/other.py", "ON = 1\n", "feat: other")
        git(back_end, "branch", FLOW_BRANCH)
        moved = self.commit(back_end, "app/next.py", "ON = 1\n", "feat: next")
        workspace = self.workspace.resolve()
        cases = (
            ("no repository", "api", "abc1234", f"repo api is not a repository in {workspace}"),
            ("no commit id", "web", "--all", "base --all of web is not a commit id"),
            ("unshared base", "web", unshared, f"base {unshared} of web is not a shared branch tip"),
            (
                "ticket branch elsewhere",
                "back-end",
                moved,
                f"{FLOW_BRANCH} in back-end is at {self.base_shas['back-end']}, not {moved}",
            ),
        )
        before = self.book_path.read_text()
        for name, repository, base, refusal in cases:
            with self.subTest(name):
                result = self.append(repo_join_draft(repository, base))

                self.assertEqual(result, (2, "", f"error: {refusal}\n"))
                self.assertEqual(self.book_path.read_text(), before)
        self.assertEqual(git(web, "branch", "--list", FLOW_BRANCH), "")
        self.assertFalse(self.integration("back-end").exists())

    def worktree(self, work_order: str) -> Path:
        return self.integration("x").parent / f"cm-flow-{SLUG}-{work_order}-wt"

    def open_in(self, repo: str | None) -> tuple[int, str, str]:
        draft = wave_draft(self.worktree("WO-a"))
        if repo is not None:
            named = f"· branch flow/WO-a · repo {repo}\n"
            draft = draft.replace("· branch flow/WO-a\n", named)
        return self.append(draft)

    def join(self, *names: str) -> None:
        for name in names:
            self.assertEqual(self.append(repo_join_draft(name, self.base_shas[name]))[0], 0)

    def test_append_opens_a_work_order_worktree_from_the_repository_it_names(self) -> None:
        self.join("back-end")

        result = self.open_in("back-end")

        worktree = self.worktree("WO-2")
        self.assertEqual(result, (0, "DONE-1 WO-2\n", ""))
        self.assertEqual(git(worktree, "rev-parse", "--abbrev-ref", "HEAD"), "flow/WO-2")
        self.assertEqual(git(worktree, "rev-parse", "--short", "HEAD"), self.base_shas["back-end"])
        common = git(worktree, "rev-parse", "--path-format=absolute", "--git-common-dir")
        self.assertEqual(Path(common), (self.repository("back-end") / ".git").resolve())

    def test_append_refuses_a_work_order_whose_repository_has_not_joined(self) -> None:
        self.join("back-end")
        before = self.book_path.read_text()
        cases = (
            ("no repo", None, "WO-2 names no repo"),
            ("repo not joined", "web", "WO-2 names repo web, which has not joined the flow"),
        )
        for name, repo, refusal in cases:
            with self.subTest(name):
                result = self.open_in(repo)

                self.assertEqual(result, (2, "", f"error: {refusal}\n"))
                self.assertEqual(self.book_path.read_text(), before)
                self.assertFalse(self.worktree("WO-2").exists())

    def test_land_lands_on_the_ticket_branch_and_leaves_the_checkout_alone(self) -> None:
        self.join("back-end")
        self.open_in("back-end")
        landed = self.commit(self.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat: export")

        result = self.flow("land", "WO-2")

        back_end = self.repository("back-end")
        self.assertEqual(result, (0, f"landed WO-2 {landed} (ff) · cleaned · repo back-end\n", ""))
        self.assertEqual(git(back_end, "rev-parse", "--short", FLOW_BRANCH), landed)
        self.assertEqual(git(back_end, "rev-parse", "--abbrev-ref", "HEAD"), REPO_BASE_BRANCH)
        self.assertEqual(git(back_end, "rev-parse", "--short", "HEAD"), self.base_shas["back-end"])
        self.assertEqual(git(back_end, "branch", "--list", "flow/*"), "")

    def test_land_conflict_names_the_repository_and_lands_nothing(self) -> None:
        self.join("back-end")
        self.open_in("back-end")
        self.commit(self.worktree("WO-2"), "app/core.py", "ON = 2\n", "feat: two")
        tip = self.commit(self.integration("back-end"), "app/core.py", "ON = 3\n", "feat: three")

        result = self.flow("land", "WO-2")

        conflict = f"conflict → owner: integrate flow/WO-2 onto {FLOW_BRANCH} · repo back-end\n"
        self.assertEqual(result, (1, conflict, ""))
        integration = self.integration("back-end")
        self.assertEqual(git(integration, "rev-parse", "--short", "HEAD"), tip)
        self.assertEqual(git(integration, "status", "--porcelain"), "")

    def test_clean_works_per_repository_and_keeps_every_ticket_branch(self) -> None:
        self.join("back-end", "web")
        self.open_in("web")
        self.commit(self.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat: export")
        (self.integration("back-end") / "draft.py").write_text("DRAFT = 1\n")

        result = self.flow("clean")

        cleaned = "kept flow/WO-2 (unlanded commits: 1)\n"
        cleaned += "kept repo back-end (worktree not clean)\ncleaned repo web\n"
        self.assertEqual(result, (0, cleaned, ""))
        self.assertTrue((self.integration("back-end") / "draft.py").is_file())
        self.assertFalse(self.integration("web").exists())
        for name in REPO_NAMES:
            with self.subTest(name):
                git(self.repository(name), "rev-parse", "--verify", f"refs/heads/{FLOW_BRANCH}")

    def test_open_links_only_the_deps_of_the_work_order_repository(self) -> None:
        for name in REPO_NAMES:
            (self.repository(name) / ".venv").mkdir()
        self.book_path.write_text(
            PER_REPO_HEADER
            + "\n"
            + deps_decision(1, "back-end/.venv, web/.venv")
            + "\n\n"
            + BASELINE_WORK_ORDER
            + "\n"
        )
        self.join("back-end")

        self.open_in("back-end")

        link = self.worktree("WO-2") / ".venv"
        self.assertEqual(link.resolve(), (self.repository("back-end") / ".venv").resolve())

    def test_join_reuses_a_ticket_branch_checked_out_in_the_repository_and_lands_there(
        self,
    ) -> None:
        back_end = self.repository("back-end")
        git(back_end, "switch", "--quiet", "-c", FLOW_BRANCH)
        self.join("back-end")
        self.open_in("back-end")
        landed = self.commit(self.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat: export")

        result = self.flow("land", "WO-2")

        self.assertEqual(result, (0, f"landed WO-2 {landed} (ff) · cleaned · repo back-end\n", ""))
        self.assertEqual(git(back_end, "rev-parse", "--short", "HEAD"), landed)
        self.assertFalse(self.integration("back-end").exists())

    def test_outside_sandbox_land_refuses_a_per_repo_book(self) -> None:
        self.join("back-end")
        self.open_in("back-end")
        self.commit(self.worktree("WO-2"), "app/export.py", "ON = 1\n", "feat: export")

        result = self.flow("land", "WO-2", OUTSIDE_SANDBOX)

        refusal = "error: a per-repo book lands inside the sandbox: run land without --outside-sandbox\n"
        self.assertEqual(result, (2, "", refusal))
        integration = self.integration("back-end")
        self.assertEqual(git(integration, "rev-parse", "--short", "HEAD"), self.base_shas["back-end"])


if __name__ == "__main__":
    unittest.main()
