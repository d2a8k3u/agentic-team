from __future__ import annotations

import argparse
import errno
import json
import os
import posixpath
import re
import stat
import subprocess
import sys
from collections import Counter
from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Literal

import tomllib

Kind = Literal["test", "lint", "types"]

EXIT_OK = 0
EXIT_USAGE = 2
GIT_TIMEOUT_SECONDS = 30
MAX_MANIFESTS = 500
MAX_PROSE = 100
MAX_MANIFEST_BYTES = 1_048_576
ECOSYSTEMS = {
    "pyproject.toml": "python",
    "setup.cfg": "python",
    "manage.py": "python",
    "package.json": "node",
    "go.mod": "go",
    "Cargo.toml": "rust",
    "Makefile": "make",
}
PROSE_NAMES = frozenset({"AGENTS.md", "CLAUDE.md", "README.md", "CONTRIBUTING.md"})
PYTEST = "pytest"
DJANGO_TEST = "python manage.py test"
PYPROJECT_RULES: tuple[tuple[str, Kind, str], ...] = (
    ("tool.pytest.ini_options", "test", PYTEST),
    ("tool.ruff", "lint", "ruff check ."),
    ("tool.mypy", "types", "mypy ."),
)
NODE_SCRIPTS: Mapping[Kind, str] = {
    "test": "test",
    "lint": "lint",
    "types": "typecheck",
}
NODE_TEST_SCRIPT = "test"
LOCKFILES = (("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn"))
DEFAULT_PACKAGE_MANAGER = "npm"
YARN = "yarn"
GO_COMMANDS: tuple[tuple[Kind, str], ...] = (
    ("test", "go test ./..."),
    ("lint", "go vet ./..."),
)
CARGO_COMMANDS: tuple[tuple[Kind, str], ...] = (
    ("test", "cargo test"),
    ("lint", "cargo clippy"),
)
CARGO_TABLES = ("package", "workspace")
MAKE_TARGETS: tuple[tuple[Kind, str], ...] = (("test", "test"), ("lint", "lint"))
PROSE_RUNNERS = (
    "pytest",
    "python -m",
    "python3 -m",
    "npm",
    "pnpm",
    "yarn",
    "npx",
    "go test",
    "go vet",
    "cargo",
    "make",
    "ruff",
    "mypy",
    "tox",
    "uv run",
)
TYPES_MARKERS = ("mypy", "tsc", "typecheck", "pyright")
LINT_MARKERS = ("ruff", "lint", "vet", "clippy", "eslint", "flake8")
INLINE_CODE = re.compile(r"`([^`\n]+)`")
TOML_HEADER = re.compile(r"^\s*\[\[?([^\]]+)\]")
TOML_KEY_NOISE = re.compile(r"[\s\"']")
SETUP_CFG_PYTEST = re.compile(r"^\[tool:pytest\]")
GO_MODULE = re.compile(r"^module\s")
SCRIPTS_KEY = re.compile(r'"scripts"\s*:')
FIRST_LINE = 1
BINARY_CONTENT = "binary content"
NOT_UTF8 = "not utf-8"
NESTING_TOO_DEEP = "nesting too deep"
NOT_A_JSON_OBJECT = "not a json object"
NO_MODULE_DIRECTIVE = "no module directive"
NOT_A_REGULAR_FILE = "not a regular file"
BEHIND_A_SYMLINK = "behind a symlink"
OVER_SIZE_LIMIT = "over 1 MB"
UNREADABLE = "unreadable"


@dataclass(frozen=True)
class Command:
    kind: Kind
    cmd: str
    source: str
    proven: bool


@dataclass(frozen=True)
class Manifest:
    path: str
    ecosystem: str
    commands: tuple[Command, ...]


@dataclass(frozen=True)
class Unparsed:
    path: str
    reason: str


@dataclass(frozen=True)
class Selection:
    manifests: tuple[str, ...]
    prose: tuple[str, ...]
    skipped_manifests: int
    skipped_prose: int


@dataclass(frozen=True)
class Profile:
    files: int
    langs: tuple[tuple[str, int], ...]
    manifests: tuple[Manifest, ...]
    unparsed: tuple[Unparsed, ...]
    prose: tuple[Command, ...]
    skipped_manifests: int
    skipped_prose: int


class StackError(Exception):
    pass


class MalformedManifest(Exception):
    pass


def _basename(path: str) -> str:
    return posixpath.basename(path)


def _depth_order(path: str) -> tuple[int, str]:
    return path.count("/"), path


def _lines(text: str) -> list[str]:
    return text.split("\n")


def _source(path: str, line: int) -> str:
    return f"{path}:{line}"


def _first_line(
    lines: list[str], pattern: re.Pattern[str], start: int = FIRST_LINE
) -> int | None:
    return next(
        (
            number
            for number, line in enumerate(lines, 1)
            if number >= start and pattern.search(line)
        ),
        None,
    )


def select_paths(paths: tuple[str, ...]) -> Selection:
    manifests = sorted(
        (path for path in paths if _basename(path) in ECOSYSTEMS), key=_depth_order
    )
    prose = sorted(
        (path for path in paths if _basename(path) in PROSE_NAMES), key=_depth_order
    )
    return Selection(
        tuple(manifests[:MAX_MANIFESTS]),
        tuple(prose[:MAX_PROSE]),
        max(0, len(manifests) - MAX_MANIFESTS),
        max(0, len(prose) - MAX_PROSE),
    )


def _has_table(data: Mapping[str, object], table: str) -> bool:
    node: object = data
    for key in table.split("."):
        if not isinstance(node, dict) or key not in node:
            return False
        node = node[key]
    return isinstance(node, dict)


def _toml_table_line(lines: list[str], table: str) -> int:
    for number, line in enumerate(lines, 1):
        header = TOML_HEADER.match(line)
        if header:
            key = TOML_KEY_NOISE.sub("", header[1])
            if key == table or key.startswith(f"{table}."):
                return number
    last_key = table.rsplit(".", 1)[-1]
    return next(
        (number for number, line in enumerate(lines, 1) if last_key in line), FIRST_LINE
    )


def _pyproject_commands(path: str, text: str) -> tuple[Command, ...]:
    data = tomllib.loads(text)
    lines = _lines(text)
    return tuple(
        Command(kind, cmd, _source(path, _toml_table_line(lines, table)), True)
        for table, kind, cmd in PYPROJECT_RULES
        if _has_table(data, table)
    )


def _setup_cfg_commands(path: str, text: str) -> tuple[Command, ...]:
    line = _first_line(_lines(text), SETUP_CFG_PYTEST)
    return () if line is None else (Command("test", PYTEST, _source(path, line), True),)


def _manage_py_commands(path: str, text: str) -> tuple[Command, ...]:
    return (Command("test", DJANGO_TEST, _source(path, FIRST_LINE), True),)


def _node_command(package_manager: str, script: str) -> str:
    if script == NODE_TEST_SCRIPT:
        return f"{package_manager} test"
    if package_manager == YARN:
        return f"{YARN} {script}"
    return f"{package_manager} run {script}"


def _package_json_commands(path: str, text: str) -> tuple[Command, ...]:
    data: object = json.loads(text)
    if not isinstance(data, dict):
        raise MalformedManifest(NOT_A_JSON_OBJECT)
    scripts = data.get("scripts")
    if not isinstance(scripts, dict):
        return ()
    lines = _lines(text)
    scripts_line = _first_line(lines, SCRIPTS_KEY) or FIRST_LINE
    return tuple(
        Command(
            kind,
            _node_command(DEFAULT_PACKAGE_MANAGER, script),
            _source(
                path,
                _first_line(
                    lines, re.compile(rf'"{re.escape(script)}"\s*:'), scripts_line
                )
                or scripts_line,
            ),
            True,
        )
        for kind, script in NODE_SCRIPTS.items()
        if script in scripts
    )


def _go_mod_commands(path: str, text: str) -> tuple[Command, ...]:
    line = _first_line(_lines(text), GO_MODULE)
    if line is None:
        raise MalformedManifest(NO_MODULE_DIRECTIVE)
    return tuple(
        Command(kind, cmd, _source(path, line), True) for kind, cmd in GO_COMMANDS
    )


def _cargo_commands(path: str, text: str) -> tuple[Command, ...]:
    data = tomllib.loads(text)
    table = next((table for table in CARGO_TABLES if _has_table(data, table)), None)
    if table is None:
        return ()
    source = _source(path, _toml_table_line(_lines(text), table))
    return tuple(Command(kind, cmd, source, True) for kind, cmd in CARGO_COMMANDS)


def _makefile_commands(path: str, text: str) -> tuple[Command, ...]:
    lines = _lines(text)
    found = (
        (kind, target, _first_line(lines, re.compile(rf"^{re.escape(target)}:")))
        for kind, target in MAKE_TARGETS
    )
    return tuple(
        Command(kind, f"make {target}", _source(path, line), True)
        for kind, target, line in found
        if line is not None
    )


MANIFEST_PARSERS: Mapping[str, Callable[[str, str], tuple[Command, ...]]] = {
    "pyproject.toml": _pyproject_commands,
    "setup.cfg": _setup_cfg_commands,
    "manage.py": _manage_py_commands,
    "package.json": _package_json_commands,
    "go.mod": _go_mod_commands,
    "Cargo.toml": _cargo_commands,
    "Makefile": _makefile_commands,
}


def parse_manifest(path: str, content: bytes) -> Manifest | Unparsed:
    if b"\x00" in content:
        return Unparsed(path, BINARY_CONTENT)
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError:
        return Unparsed(path, NOT_UTF8)
    name = _basename(path)
    try:
        commands = MANIFEST_PARSERS[name](path, text)
    except RecursionError:
        return Unparsed(path, NESTING_TOO_DEEP)
    except json.JSONDecodeError as error:
        return Unparsed(path, f"invalid json: {error}")
    except tomllib.TOMLDecodeError as error:
        return Unparsed(path, f"invalid toml: {error}")
    except MalformedManifest as error:
        return Unparsed(path, str(error))
    return Manifest(path, ECOSYSTEMS[name], commands)


def _is_runner_command(cmd: str) -> bool:
    return any(
        cmd == runner or cmd.startswith(f"{runner} ") for runner in PROSE_RUNNERS
    )


def _prose_kind(cmd: str) -> Kind:
    if any(marker in cmd for marker in TYPES_MARKERS):
        return "types"
    if any(marker in cmd for marker in LINT_MARKERS):
        return "lint"
    return "test"


def prose_commands(path: str, content: bytes) -> tuple[Command, ...]:
    lines = _lines(content.decode("utf-8", errors="replace"))
    return tuple(
        Command(_prose_kind(cmd), cmd, _source(path, number), False)
        for number, line in enumerate(lines, 1)
        for span in INLINE_CODE.findall(line)
        if _is_runner_command(cmd := span.strip())
    )


def _package_manager(directory: str, tracked: frozenset[str]) -> str:
    return next(
        (
            manager
            for lockfile, manager in LOCKFILES
            if posixpath.join(directory, lockfile) in tracked
        ),
        DEFAULT_PACKAGE_MANAGER,
    )


def _has_pytest_config(directory: str, manifests: tuple[Manifest, ...]) -> bool:
    return any(
        posixpath.dirname(manifest.path) == directory
        and any(command.cmd == PYTEST for command in manifest.commands)
        for manifest in manifests
    )


def _in_context(
    manifest: Manifest, manifests: tuple[Manifest, ...], tracked: frozenset[str]
) -> Manifest:
    name = _basename(manifest.path)
    directory = posixpath.dirname(manifest.path)
    if name == "package.json":
        manager = _package_manager(directory, tracked)
        commands = tuple(
            replace(command, cmd=_node_command(manager, NODE_SCRIPTS[command.kind]))
            for command in manifest.commands
        )
        return replace(manifest, commands=commands)
    if name == "manage.py" and _has_pytest_config(directory, manifests):
        return replace(manifest, commands=())
    return manifest


def _census(paths: tuple[str, ...]) -> tuple[tuple[str, int], ...]:
    counts = Counter(
        suffix[1:].lower() for path in paths if (suffix := posixpath.splitext(path)[1])
    )
    return tuple(sorted(counts.items(), key=lambda item: (-item[1], item[0])))


def _source_order(command: Command) -> tuple[int, str, int]:
    path, line = command.source.rsplit(":", 1)
    return path.count("/"), path, int(line)


def _first_of_each_command(prose: tuple[Command, ...]) -> tuple[Command, ...]:
    first: dict[str, Command] = {}
    for command in sorted(prose, key=_source_order):
        first.setdefault(command.cmd, command)
    return tuple(first.values())


def profile(
    paths: tuple[str, ...],
    results: tuple[Manifest | Unparsed, ...],
    prose: tuple[Command, ...],
    selection: Selection,
) -> Profile:
    tracked = frozenset(paths)
    parsed = tuple(result for result in results if isinstance(result, Manifest))
    manifests = sorted(
        (_in_context(manifest, parsed, tracked) for manifest in parsed),
        key=lambda manifest: _depth_order(manifest.path),
    )
    unparsed = sorted(
        (result for result in results if isinstance(result, Unparsed)),
        key=lambda result: result.path,
    )
    return Profile(
        files=len(paths),
        langs=_census(paths),
        manifests=tuple(manifests),
        unparsed=tuple(unparsed),
        prose=_first_of_each_command(prose),
        skipped_manifests=selection.skipped_manifests,
        skipped_prose=selection.skipped_prose,
    )


def _printable(line: str) -> str:
    return "".join(
        char if char.isprintable() else char.encode("unicode_escape").decode("ascii")
        for char in line
    )


def render(p: Profile) -> str:
    langs = ", ".join(f"{name} {count}" for name, count in p.langs) or "none"
    lines = [f"files {p.files}", f"langs {langs}"]
    for manifest in p.manifests:
        lines.append(f"manifest {manifest.path} {manifest.ecosystem}")
        lines.extend(
            f"  {command.kind} {command.cmd} ({command.source})"
            for command in manifest.commands
        )
    if not p.manifests and not any(_basename(u.path) in ECOSYSTEMS for u in p.unparsed):
        lines.append("manifests none")
    lines.extend(
        f"unparsed {unparsed.path} {unparsed.reason}" for unparsed in p.unparsed
    )
    lines.extend(
        f"prose {command.cmd} ({command.source}) unverified" for command in p.prose
    )
    if p.skipped_manifests:
        lines.append(f"skipped {p.skipped_manifests} manifests over {MAX_MANIFESTS}")
    if p.skipped_prose:
        lines.append(f"skipped {p.skipped_prose} prose over {MAX_PROSE}")
    return "\n".join(_printable(line) for line in lines)


def _tracked_paths(root: Path) -> tuple[str, ...]:
    try:
        listing = subprocess.run(
            ["git", "-C", str(root), "ls-files", "-z"],
            capture_output=True,
            check=False,
            timeout=GIT_TIMEOUT_SECONDS,
        )
    except FileNotFoundError as error:
        raise StackError("git not found") from error
    except subprocess.TimeoutExpired as error:
        raise StackError("git ls-files timed out") from error
    if listing.returncode != 0:
        raise StackError(f"not a git repository: {root}")
    return tuple(os.fsdecode(path) for path in listing.stdout.split(b"\0") if path)


def _read_tracked(root: Path, path: str) -> bytes | Unparsed:
    target = root / path
    if os.path.realpath(target.parent) != str(target.parent):
        return Unparsed(path, BEHIND_A_SYMLINK)
    try:
        descriptor = os.open(target, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError as error:
        return Unparsed(
            path, NOT_A_REGULAR_FILE if error.errno == errno.ELOOP else UNREADABLE
        )
    try:
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            return Unparsed(path, NOT_A_REGULAR_FILE)
        with os.fdopen(descriptor, "rb", closefd=False) as handle:
            content = handle.read(MAX_MANIFEST_BYTES + 1)
    except OSError:
        return Unparsed(path, UNREADABLE)
    finally:
        os.close(descriptor)
    if len(content) > MAX_MANIFEST_BYTES:
        return Unparsed(path, OVER_SIZE_LIMIT)
    return content


def _scan(root: Path, paths: tuple[str, ...]) -> Profile:
    selection = select_paths(paths)
    results: list[Manifest | Unparsed] = []
    for path in selection.manifests:
        content = _read_tracked(root, path)
        results.append(
            content if isinstance(content, Unparsed) else parse_manifest(path, content)
        )
    prose: list[Command] = []
    for path in selection.prose:
        content = _read_tracked(root, path)
        if isinstance(content, Unparsed):
            results.append(content)
        else:
            prose.extend(prose_commands(path, content))
    return profile(paths, tuple(results), tuple(prose), selection)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        prog="stack.py", description="Print the stack profile of a git repository."
    )
    parser.add_argument("root", type=Path)
    args = parser.parse_args(argv)
    try:
        paths = _tracked_paths(args.root)
    except StackError as error:
        print(f"error: {error}", file=sys.stderr)
        return EXIT_USAGE
    print(render(_scan(Path(os.path.realpath(args.root)), paths)))
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
