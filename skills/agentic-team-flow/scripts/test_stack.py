import io
import math
import os
import subprocess
import sys
import tempfile
import time
import unittest
from collections.abc import Mapping
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest import mock

import stack
from stack import MAX_MANIFEST_BYTES, Command, main, prose_commands

STACK_SCRIPT = Path(__file__).resolve().with_name("stack.py")
WALL_BUDGET_SECONDS = 1.0
P95_RUNS = 20
SUBPROCESS_TIMEOUT_SECONDS = 30
DJANGO_PYPROJECT = (
    b'[project]\nname = "shop"\n\n'
    b'[tool.pytest.ini_options]\nDJANGO_SETTINGS_MODULE = "shop.settings"\n\n'
    b"[tool.ruff]\nline-length = 100\n\n"
    b"[tool.mypy]\nstrict = true\n"
)
DJANGO_FILES = {
    "manage.py": b"#!/usr/bin/env python\nimport sys\n",
    "pyproject.toml": DJANGO_PYPROJECT,
    "shop/__init__.py": b"",
    "shop/settings.py": b"DEBUG = False\n",
    "shop/views.py": b"\n",
}
DJANGO_PROFILE = (
    "files 5\n"
    "langs py 4, toml 1\n"
    "manifest manage.py python\n"
    "manifest pyproject.toml python\n"
    "  test pytest (pyproject.toml:4)\n"
    "  lint ruff check . (pyproject.toml:7)\n"
    "  types mypy . (pyproject.toml:10)\n"
)
GO_MOD = b"module example.com/app\n\ngo 1.22\n"


def git(cwd: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(cwd), *args], capture_output=True, check=True)


def make_repo(root: Path, files: Mapping[str, bytes]) -> Path:
    for relative, content in files.items():
        target = root / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
    git(root, "init", "--quiet")
    git(root, "add", "--all")
    return root


def scan(root: Path) -> tuple[int, str, str]:
    stdout, stderr = io.StringIO(), io.StringIO()
    with redirect_stdout(stdout), redirect_stderr(stderr):
        code = main([str(root)])
    return code, stdout.getvalue(), stderr.getvalue()


def scan_process(root: Path) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(
        [sys.executable, str(STACK_SCRIPT), str(root)],
        capture_output=True,
        check=False,
        timeout=SUBPROCESS_TIMEOUT_SECONDS,
    )


class RepoTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self.root = self.temporary_dir()

    def temporary_dir(self) -> Path:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        return Path(directory.name)


class ProfileTest(RepoTestCase):
    def test_django_profile(self) -> None:
        make_repo(self.root, DJANGO_FILES)

        self.assertEqual(scan(self.root), (0, DJANGO_PROFILE, ""))

    def test_manage_py_without_pytest_config_runs_django_tests(self) -> None:
        make_repo(self.root, {"manage.py": b"import sys\n", "setup.cfg": b"[flake8]\n"})

        self.assertEqual(
            scan(self.root)[1],
            "files 2\n"
            "langs cfg 1, py 1\n"
            "manifest manage.py python\n"
            "  test python manage.py test (manage.py:1)\n"
            "manifest setup.cfg python\n",
        )

    def test_node_ts_profile(self) -> None:
        package = (
            b'{\n  "name": "web",\n  "scripts": {\n    "build": "tsc -b",\n'
            b'    "test": "vitest run",\n    "lint": "eslint .",\n'
            b'    "typecheck": "tsc --noEmit"\n  }\n}\n'
        )
        make_repo(
            self.root,
            {
                "package.json": package,
                "pnpm-lock.yaml": b"lockfileVersion: '9.0'\n",
                "src/a.ts": b"export const a = 1\n",
                "src/b.ts": b"export const b = 2\n",
            },
        )

        self.assertEqual(
            scan(self.root),
            (
                0,
                (
                    "files 4\n"
                    "langs ts 2, json 1, yaml 1\n"
                    "manifest package.json node\n"
                    "  test pnpm test (package.json:5)\n"
                    "  lint pnpm run lint (package.json:6)\n"
                    "  types pnpm run typecheck (package.json:7)\n"
                ),
                "",
            ),
        )

    def test_go_profile(self) -> None:
        make_repo(self.root, {"go.mod": GO_MOD, "main.go": b"package main\n"})

        self.assertEqual(
            scan(self.root)[1],
            "files 2\n"
            "langs go 1, mod 1\n"
            "manifest go.mod go\n"
            "  test go test ./... (go.mod:1)\n"
            "  lint go vet ./... (go.mod:1)\n",
        )

    def test_rust_and_make_profile(self) -> None:
        make_repo(
            self.root,
            {
                "Cargo.toml": b'[workspace]\nmembers = ["core"]\n\n[package]\nname = "app"\n',
                "Makefile": b"build:\n\tcargo build\nlint:\n\tcargo clippy\ntest:\n\tcargo test\n",
            },
        )

        self.assertEqual(
            scan(self.root)[1],
            "files 2\n"
            "langs toml 1\n"
            "manifest Cargo.toml rust\n"
            "  test cargo test (Cargo.toml:4)\n"
            "  lint cargo clippy (Cargo.toml:4)\n"
            "manifest Makefile make\n"
            "  test make test (Makefile:5)\n"
            "  lint make lint (Makefile:3)\n",
        )

    def test_monorepo_profile(self) -> None:
        make_repo(
            self.root,
            {
                "pnpm-lock.yaml": b"lockfileVersion: '9.0'\n",
                "web/package.json": b'{\n  "scripts": {\n    "test": "jest",\n    "lint": "eslint ."\n  }\n}\n',
                "web/yarn.lock": b"# yarn lockfile v1\n",
                "services/api/pyproject.toml": b"[tool.pytest.ini_options]\naddopts = '-q'\n",
            },
        )

        self.assertEqual(
            scan(self.root)[1],
            "files 4\n"
            "langs json 1, lock 1, toml 1, yaml 1\n"
            "manifest web/package.json node\n"
            "  test yarn test (web/package.json:3)\n"
            "  lint yarn lint (web/package.json:4)\n"
            "manifest services/api/pyproject.toml python\n"
            "  test pytest (services/api/pyproject.toml:1)\n",
        )

    def test_no_manifest_profile(self) -> None:
        make_repo(self.root, {"README.md": b"# Notes\n", "notes.txt": b"todo\n"})

        self.assertEqual(
            scan(self.root), (0, "files 2\nlangs md 1, txt 1\nmanifests none\n", "")
        )

    def test_control_characters_in_paths_are_escaped(self) -> None:
        make_repo(self.root, {"bad\nmanifest fake node/package.json": b"{}"})

        self.assertEqual(
            scan(self.root)[1],
            "files 1\nlangs json 1\nmanifest bad\\nmanifest fake node/package.json node\n",
        )

    def test_runs_are_identical(self) -> None:
        make_repo(self.root, DJANGO_FILES)

        first, second = scan_process(self.root), scan_process(self.root)

        self.assertEqual((first.returncode, first.stdout), (0, DJANGO_PROFILE.encode()))
        self.assertEqual(
            (second.returncode, second.stdout), (first.returncode, first.stdout)
        )


class UnparsedTest(RepoTestCase):
    def test_malformed_manifests_are_unparsed(self) -> None:
        make_repo(
            self.root,
            {
                "package.json": b'{"scripts": {"test": }\n',
                "pyproject.toml": b"[tool.ruff\n",
                "go.mod": GO_MOD,
            },
        )

        code, out, _ = scan(self.root)
        lines = out.splitlines()

        self.assertEqual(code, 0)
        self.assertEqual(
            lines[:5],
            [
                "files 3",
                "langs json 1, mod 1, toml 1",
                "manifest go.mod go",
                "  test go test ./... (go.mod:1)",
                "  lint go vet ./... (go.mod:1)",
            ],
        )
        self.assertEqual(
            lines[5],
            "unparsed package.json invalid json: Expecting value: line 1 column 22 (char 21)",
        )
        self.assertTrue(
            lines[6].startswith("unparsed pyproject.toml invalid toml: "), lines[6]
        )
        self.assertEqual(len(lines), 7)

    def test_binary_undecodable_and_oversized_are_unparsed(self) -> None:
        header = b"[tool.ruff]\n"
        make_repo(
            self.root,
            {
                "package.json": b'{"name": "x"\x00}',
                "Makefile": b"test:\n\t\xff\n",
                "pyproject.toml": b"#" * (MAX_MANIFEST_BYTES + 1),
                "ok/pyproject.toml": header + b"#" * (MAX_MANIFEST_BYTES - len(header)),
            },
        )

        self.assertEqual(
            scan(self.root),
            (
                0,
                (
                    "files 4\n"
                    "langs toml 2, json 1\n"
                    "manifest ok/pyproject.toml python\n"
                    "  lint ruff check . (ok/pyproject.toml:1)\n"
                    "unparsed Makefile not utf-8\n"
                    "unparsed package.json binary content\n"
                    "unparsed pyproject.toml over 1 MB\n"
                ),
                "",
            ),
        )

    def test_deep_nesting_is_unparsed(self) -> None:
        depth = 100_000
        make_repo(
            self.root,
            {
                "package.json": b"[" * depth + b"]" * depth,
                "pyproject.toml": b"a = "
                + b"{b = " * depth
                + b"1"
                + b"}" * depth
                + b"\n",
            },
        )

        self.assertEqual(
            scan(self.root),
            (
                0,
                (
                    "files 2\n"
                    "langs json 1, toml 1\n"
                    "unparsed package.json nesting too deep\n"
                    "unparsed pyproject.toml nesting too deep\n"
                ),
                "",
            ),
        )

    def test_non_regular_files_are_never_read(self) -> None:
        outside = self.temporary_dir()
        (outside / "pyproject.toml").write_bytes(b"[tool.pytest.ini_options]\n")
        (outside / "package.json").write_bytes(b'{"scripts": {"test": "jest"}}')
        make_repo(self.root, {"Makefile": b"test:\n", "sub/package.json": b"{}"})
        (self.root / "package.json").symlink_to("/dev/zero")
        (self.root / "pyproject.toml").symlink_to(outside / "pyproject.toml")
        git(self.root, "add", "package.json", "pyproject.toml")
        (self.root / "Makefile").unlink()
        os.mkfifo(self.root / "Makefile")
        (self.root / "sub" / "package.json").unlink()
        (self.root / "sub").rmdir()
        (self.root / "sub").symlink_to(outside)

        started = time.perf_counter()
        result = scan_process(self.root)
        elapsed = time.perf_counter() - started

        self.assertEqual(
            (result.returncode, result.stdout.decode()),
            (
                0,
                (
                    "files 4\n"
                    "langs json 2, toml 1\n"
                    "unparsed Makefile not a regular file\n"
                    "unparsed package.json not a regular file\n"
                    "unparsed pyproject.toml not a regular file\n"
                    "unparsed sub/package.json behind a symlink\n"
                ),
            ),
        )
        self.assertLessEqual(elapsed, WALL_BUDGET_SECONDS)

    def test_tracked_manifest_missing_from_worktree_is_unreadable(self) -> None:
        make_repo(self.root, {"package.json": b"{}", "go.mod": GO_MOD})
        (self.root / "package.json").unlink()

        self.assertEqual(
            scan(self.root),
            (
                0,
                (
                    "files 2\n"
                    "langs json 1, mod 1\n"
                    "manifest go.mod go\n"
                    "  test go test ./... (go.mod:1)\n"
                    "  lint go vet ./... (go.mod:1)\n"
                    "unparsed package.json unreadable\n"
                ),
                "",
            ),
        )


class CapTest(RepoTestCase):
    def test_depth_order_keeps_root_manifest(self) -> None:
        packages = {f"pkg/p{index}/package.json": b"{}" for index in range(599)}
        make_repo(self.root, {"pyproject.toml": b"[tool.mypy]\n", **packages})

        lines = scan(self.root)[1].splitlines()

        self.assertEqual(
            lines[2:4],
            ["manifest pyproject.toml python", "  types mypy . (pyproject.toml:1)"],
        )
        self.assertEqual(sum(line.startswith("manifest ") for line in lines), 500)
        self.assertEqual(lines[-1], "skipped 100 manifests over 500")

    def test_prose_cap_and_order(self) -> None:
        readmes = {
            f"docs/d{index}/README.md": b"Run `pytest -q`.\n" for index in range(600)
        }
        make_repo(self.root, {"pyproject.toml": b"[tool.mypy]\n", **readmes})

        self.assertEqual(
            scan(self.root)[1],
            "files 601\n"
            "langs md 600, toml 1\n"
            "manifest pyproject.toml python\n"
            "  types mypy . (pyproject.toml:1)\n"
            "prose pytest -q (docs/d0/README.md:1) unverified\n"
            "skipped 500 prose over 100\n",
        )


class ProseTest(RepoTestCase):
    def test_prose_command_is_unverified(self) -> None:
        make_repo(
            self.root,
            {
                "README.md": b"# Tool\nEdit `config.yaml` or `makefile`.\nRun `npm test` first.\n"
            },
        )

        self.assertEqual(
            scan(self.root),
            (
                0,
                "files 1\nlangs md 1\nmanifests none\nprose npm test (README.md:3) unverified\n",
                "",
            ),
        )

    def test_prose_kind_follows_the_command(self) -> None:
        content = b"`mypy src` `npx tsc --noEmit` `ruff check .` `go vet ./...` `uv run pytest`\n"

        self.assertEqual(
            prose_commands("CLAUDE.md", content),
            (
                Command("types", "mypy src", "CLAUDE.md:1", False),
                Command("types", "npx tsc --noEmit", "CLAUDE.md:1", False),
                Command("lint", "ruff check .", "CLAUDE.md:1", False),
                Command("lint", "go vet ./...", "CLAUDE.md:1", False),
                Command("test", "uv run pytest", "CLAUDE.md:1", False),
            ),
        )


class GitFailureTest(RepoTestCase):
    def test_not_a_repo_missing_git_and_git_timeout_exit_2(self) -> None:
        make_repo(self.root, {"go.mod": GO_MOD})
        plain = self.temporary_dir()
        empty_bin = self.temporary_dir()
        slow_bin = self.temporary_dir()
        (slow_bin / "git").write_text("#!/bin/sh\nexec sleep 5\n")
        (slow_bin / "git").chmod(0o755)

        not_a_repo = scan(plain)
        with mock.patch.dict(os.environ, {"PATH": str(empty_bin)}):
            missing_git = scan(self.root)
        with (
            mock.patch.dict(os.environ, {"PATH": f"{slow_bin}:/bin"}),
            mock.patch.object(stack, "GIT_TIMEOUT_SECONDS", 0.2),
        ):
            slow_git = scan(self.root)

        self.assertEqual(not_a_repo, (2, "", f"error: not a git repository: {plain}\n"))
        self.assertEqual(missing_git, (2, "", "error: git not found\n"))
        self.assertEqual(slow_git, (2, "", "error: git ls-files timed out\n"))


class PerformanceTest(RepoTestCase):
    def test_scan_10000_files_p95(self) -> None:
        manifests = {
            f"svc{index}/pyproject.toml": b"[tool.pytest.ini_options]\n"
            for index in range(20)
        }
        sources = {
            f"src/m{index // 100}/f{index}.py": b"x = 1\n" for index in range(9_980)
        }
        make_repo(self.root, {**manifests, **sources})

        durations = []
        for _ in range(P95_RUNS):
            started = time.perf_counter()
            result = scan_process(self.root)
            durations.append(time.perf_counter() - started)
            self.assertEqual(result.returncode, 0)
        p95 = sorted(durations)[math.ceil(0.95 * P95_RUNS) - 1]

        self.assertTrue(
            result.stdout.startswith(b"files 10000\nlangs py 9980, toml 20\n")
        )
        self.assertLessEqual(p95, WALL_BUDGET_SECONDS)


if __name__ == "__main__":
    unittest.main()
