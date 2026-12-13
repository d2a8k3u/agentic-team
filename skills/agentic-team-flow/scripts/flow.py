from __future__ import annotations

import argparse
import contextlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import datetime
from enum import Enum
from pathlib import Path, PurePosixPath

from book import (
    DEFAULT_WORKTREES,
    DISPATCHER,
    GIT_MANAGER,
    PROJECT_PATTERN,
    Entry,
    UsageError,
    append_to_book,
    checked_addition,
    local_now,
    locked,
    number_draft,
    parse_book,
    parse_header,
    scratch_name,
    standing_stop_lines,
    worktree_name,
)

SHARED_BRANCHES = ("main", "master", "dev", "develop", "staging")
DEPS_DECIDERS = frozenset({DISPATCHER, GIT_MANAGER})
EXIT_OK = 0
EXIT_OWNER_ACTION = 1
EXIT_USAGE = 2
MIGRATION_DIR = "migrations"
LONE_MIGRATION_COMMIT_COUNT = 2
DEPS_DECISION_PATTERN = re.compile(r"^deps link (?P<paths>\S.*)$")
WORK_ORDER_PATTERN = re.compile(r"^WO-\d+$")
HOOKS_DISABLED = ("-c", "core.hooksPath=/dev/null")
GITLINK_MODE = "160000"
GIT_ENTRY = ".git"
IGNORE_FILE = ".gitignore"
IGNORE_EVERYTHING = "*\n"
CONFIG_FILE_ORIGIN = "file:"
CONFIG_INCLUDE_KEY_PATTERN = re.compile(r"^include(?:if\..+)?\.path$")
SHARED_TEMP_DIR = Path("/tmp")
ABSENT_PATH_ERRORS = (FileNotFoundError, NotADirectoryError)
KEPT_CHERRY_PICKED = "cherry-picked"
KEPT_OUTSIDE_SANDBOX = "outside sandbox"

FileIdentity = tuple[int, int]


class FlowError(Exception):
    pass


class Verdict(Enum):
    NOTHING = "nothing"
    LAND = "land"
    SQUASH = "squash"


class LandSite(Enum):
    SESSION = "session"
    OUTSIDE_SANDBOX = "outside-sandbox"


@dataclass(frozen=True)
class Flow:
    root: Path
    branch: str
    links: tuple[str, ...]
    slug: str
    worktree_root: Path
    opened: tuple[str, ...]

    def worktree(self, work_order: str) -> Path:
        return self.worktree_root / worktree_name(self.slug, work_order)


def contained(root: Path, rel: str) -> Path | None:
    target = (root / rel).resolve()
    return target if target.is_relative_to(root.resolve()) else None


def _only_migrations(paths: tuple[str, ...]) -> bool:
    return bool(paths) and all(MIGRATION_DIR in PurePosixPath(path).parts[:-1] for path in paths)


def land_verdict(commit_count: int, last_commit_paths: tuple[str, ...]) -> Verdict:
    if commit_count == 0:
        return Verdict.NOTHING
    if commit_count == 1:
        return Verdict.LAND
    if commit_count == LONE_MIGRATION_COMMIT_COUNT and _only_migrations(last_commit_paths):
        return Verdict.LAND
    return Verdict.SQUASH


def _deps_decision_paths(entry: Entry) -> str | None:
    if entry.kind != "DEC" or entry.author not in DEPS_DECIDERS:
        return None
    decision = next((field.value for field in entry.fields if field.key == "Decision"), "")
    match = DEPS_DECISION_PATTERN.match(decision)
    return match["paths"] if match else None


def deps_links(entries: tuple[Entry, ...]) -> tuple[str, ...]:
    decisions = [paths for entry in entries if (paths := _deps_decision_paths(entry))]
    if not decisions:
        return ()
    links = tuple(path.strip() for path in decisions[-1].split(","))
    for link in links:
        if PurePosixPath(link).is_absolute() or ".." in PurePosixPath(link).parts:
            raise FlowError(f"deps link path outside the project: {link}")
    return links


def _named_worktree(entry: Entry) -> Path | None:
    do = next((field.value for field in entry.fields if field.key == "Do"), "")
    return next(
        (
            Path(project["path"])
            for project in PROJECT_PATTERN.finditer(do)
            if project["branch"] == f"flow/{entry.id}"
        ),
        None,
    )


def opened_work_orders(entries: tuple[Entry, ...]) -> tuple[Entry, ...]:
    return tuple(
        entry
        for entry in entries
        if entry.kind == "WO" and entry.author == GIT_MANAGER and _named_worktree(entry)
    )


def _git(cwd: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["git", "-C", str(cwd), *args], capture_output=True, text=True, check=False
    )


def _git_output(cwd: Path, *args: str) -> str:
    result = _git(cwd, *args)
    if result.returncode != 0:
        reason = (result.stderr.strip().splitlines() or ["no output"])[-1]
        raise FlowError(f"git {' '.join(args)}: {reason}")
    return result.stdout.strip()


def _branch_exists(root: Path, branch: str) -> bool:
    return _git(root, "rev-parse", "--verify", "--quiet", f"refs/heads/{branch}").returncode == 0


def _refuse_symlinked_worktree(worktree: Path) -> None:
    if worktree.is_symlink():
        raise FlowError(f"worktree path {worktree} is a symlink")


def _worktree_branches(root: Path) -> dict[Path, str]:
    branches: dict[Path, str] = {}
    for block in _git_output(root, "worktree", "list", "--porcelain").split("\n\n"):
        fields = {
            key: value for key, _, value in (line.partition(" ") for line in block.splitlines())
        }
        branches[Path(fields["worktree"]).resolve()] = fields.get("branch", "")
    return branches


def _refuse_foreign_worktree(root: Path, worktree: Path, branch: str) -> None:
    if _worktree_branches(root).get(worktree.resolve()) != f"refs/heads/{branch}":
        raise FlowError(f"worktree path {worktree} is not the worktree of {branch}")


def _ignore_in_main_checkout(worktree_root: Path) -> None:
    worktree_root.mkdir(parents=True, exist_ok=True)
    with (
        contextlib.suppress(FileExistsError),
        (worktree_root / IGNORE_FILE).open("x", encoding="utf-8") as ignore_file,
    ):
        ignore_file.write(IGNORE_EVERYTHING)


def open_work_order(flow: Flow, work_order: str, worktree: Path) -> str:
    branch = f"flow/{work_order}"
    _refuse_symlinked_worktree(worktree)
    if worktree.exists():
        _refuse_foreign_worktree(flow.root, worktree, branch)
    else:
        _ignore_in_main_checkout(worktree.parent)
        if _branch_exists(flow.root, branch):
            _git_output(flow.root, "worktree", "add", "--quiet", str(worktree), branch)
        else:
            _git_output(
                flow.root, "worktree", "add", "--quiet", "-b", branch, str(worktree), flow.branch
            )
    for link, link_path in zip(flow.links, _link_paths(flow, worktree), strict=True):
        if not link_path.is_symlink():
            link_path.parent.mkdir(parents=True, exist_ok=True)
            link_path.symlink_to(flow.root / link)
    return f"Project {worktree} · branch {branch} · base {flow.branch}"


def _link_paths(flow: Flow, worktree: Path) -> tuple[Path, ...]:
    for link in flow.links:
        if contained(worktree, str(PurePosixPath(link).parent)) is None:
            raise FlowError(f"deps link {link} escapes the worktree")
    return tuple(worktree / link for link in flow.links)


def _remove_worktree(flow: Flow, worktree: Path, link_paths: tuple[Path, ...]) -> bool:
    if not worktree.exists():
        return True
    for link_path in link_paths:
        if link_path.is_symlink():
            link_path.unlink()
    return _git(flow.root, "worktree", "remove", str(worktree)).returncode == 0


def _clean_up(flow: Flow, branch: str, worktree: Path, link_paths: tuple[Path, ...]) -> str:
    if not _remove_worktree(flow, worktree, link_paths):
        return f"kept {branch} (worktree not clean)"
    if _git(flow.root, "branch", "-d", branch).returncode != 0:
        return f"kept {branch} (not merged)"
    return "cleaned"


def _unlanded_commit_count(root: Path, flow_branch: str, head: str) -> int:
    listing = _git_output(root, "cherry", flow_branch, head)
    return sum(1 for line in listing.splitlines() if line.startswith("+"))


def _clean_work_order(flow: Flow, work_order: str) -> str | None:
    branch = f"flow/{work_order}"
    worktree = flow.worktree(work_order)
    _refuse_symlinked_worktree(worktree)
    if not _branch_exists(flow.root, branch):
        return None
    head = _git_output(flow.root, "rev-parse", f"refs/heads/{branch}")
    unlanded = _unlanded_commit_count(flow.root, flow.branch, head)
    if unlanded:
        return f"kept {branch} (unlanded commits: {unlanded})"
    if not _remove_worktree(flow, worktree, _link_paths(flow, worktree)):
        return f"kept {branch} (worktree not clean)"
    _git_output(flow.root, "update-ref", "-d", f"refs/heads/{branch}", head)
    return f"cleaned {work_order}"


def _remove_scratch(scratch: Path) -> None:
    try:
        shutil.rmtree(scratch)
    except OSError as error:
        raise FlowError(f"cannot remove scratch {scratch}: {error.strerror}") from error


def clean_flow(flow: Flow) -> str:
    scratch = _worktree_root(flow.root, DEFAULT_WORKTREES) / scratch_name(flow.slug)
    if scratch.is_symlink():
        raise FlowError(f"scratch path {scratch} is a symlink")
    lines = [line for work_order in flow.opened if (line := _clean_work_order(flow, work_order))]
    if scratch.exists():
        _remove_scratch(scratch)
        lines.append("scratch removed")
    return "\n".join(lines) or "nothing to clean"


@dataclass(frozen=True)
class _LandGit:
    root: Path
    site: LandSite

    @property
    def _site_config(self) -> tuple[str, ...]:
        return HOOKS_DISABLED if self.site is LandSite.OUTSIDE_SANDBOX else ()

    def run(self, *args: str) -> subprocess.CompletedProcess[str]:
        return _git(self.root, *self._site_config, *args)

    def output(self, *args: str) -> str:
        return _git_output(self.root, *self._site_config, *args)


def _changed_paths(git: _LandGit, commit: str) -> tuple[str, ...]:
    listing = git.output("diff-tree", "--no-commit-id", "--name-only", "-r", commit)
    return tuple(listing.splitlines())


def _landed_shas(git: _LandGit, before: str) -> str:
    return ",".join(
        git.output("rev-parse", "--short", sha)
        for sha in git.output("rev-list", "--reverse", f"{before}..HEAD").split()
    )


def _refuse_submodule_entry(git: _LandGit, flow_branch: str, branch: str) -> None:
    try:
        raw = git.output(
            "diff",
            "--raw",
            "--no-renames",
            "-z",
            "--ignore-submodules=none",
            f"{flow_branch}...{branch}",
        )
    except UnicodeDecodeError as error:
        raise FlowError(f"{branch} changes a path that is not valid UTF-8") from error
    fields = raw.split("\0")
    for change, path in zip(fields[::2], fields[1::2], strict=False):
        if change.split()[1] == GITLINK_MODE:
            raise FlowError(f"{branch} changes a submodule entry: {path}")


def _settle_worktree(
    flow: Flow, branch: str, worktree: Path, link_paths: tuple[Path, ...], site: LandSite
) -> str:
    if site is LandSite.OUTSIDE_SANDBOX:
        return f"kept {branch} ({KEPT_OUTSIDE_SANDBOX})"
    return _clean_up(flow, branch, worktree, link_paths)


def land_work_order(flow: Flow, work_order: str, worktree: Path, site: LandSite) -> tuple[int, str]:
    if flow.branch in SHARED_BRANCHES:
        raise FlowError(f"flow branch {flow.branch} is shared; land refuses")
    _refuse_symlinked_worktree(worktree)
    link_paths = _link_paths(flow, worktree) if worktree.exists() else ()
    branch = f"flow/{work_order}"
    git = _LandGit(flow.root, site)
    current = git.output("rev-parse", "--abbrev-ref", "HEAD")
    if current != flow.branch:
        raise FlowError(f"main tree is on {current}, flow branch is {flow.branch}")
    commits = git.output("rev-list", f"{flow.branch}..{branch}").split()
    last_commit_paths = _changed_paths(git, branch) if commits else ()
    verdict = land_verdict(len(commits), last_commit_paths)
    if verdict is Verdict.SQUASH:
        return EXIT_OWNER_ACTION, f"squash → owner: {branch} has {len(commits)} commits"
    if verdict is Verdict.NOTHING:
        settled = _settle_worktree(flow, branch, worktree, link_paths, site)
        return EXIT_OK, f"nothing to land for {work_order} · {settled}"
    if site is LandSite.OUTSIDE_SANDBOX:
        _refuse_submodule_entry(git, flow.branch, branch)
    before = git.output("rev-parse", "HEAD")
    if git.run("merge", "--ff-only", "--quiet", branch).returncode == 0:
        landed = _landed_shas(git, before)
        settled = _settle_worktree(flow, branch, worktree, link_paths, site)
        return EXIT_OK, f"landed {work_order} {landed} (ff) · {settled}"
    if git.run("cherry-pick", f"{flow.branch}..{branch}").returncode == 0:
        landed = _landed_shas(git, before)
        kept = KEPT_OUTSIDE_SANDBOX if site is LandSite.OUTSIDE_SANDBOX else KEPT_CHERRY_PICKED
        return EXIT_OK, f"landed {work_order} {landed} (picked) · kept {branch} ({kept})"
    git.output("cherry-pick", "--abort")
    return EXIT_OWNER_ACTION, f"conflict → owner: integrate {branch} onto {flow.branch}"


def _work_order(value: str) -> str:
    if not WORK_ORDER_PATTERN.match(value):
        raise FlowError(f"work order must look like WO-12: {value}")
    return value


def _worktree_root(root: Path, worktrees: str) -> Path:
    worktree_root = contained(root, worktrees)
    if worktree_root is None:
        raise FlowError("worktree root outside the project")
    return worktree_root


def _holds_git_entry(directory: Path) -> bool:
    entry = directory / GIT_ENTRY
    return entry.is_symlink() or entry.exists()


def _refuse_book_outside_repository(root: Path, book: Path) -> None:
    resolved_root, resolved_book = root.resolve(), book.resolve()
    if not resolved_book.is_relative_to(resolved_root):
        raise FlowError(f"book is not in the repository of the current directory: {root}")
    for directory in resolved_book.parents:
        if directory == resolved_root:
            return
        if _holds_git_entry(directory):
            raise FlowError(f"book is in a nested repository: {directory}")


def _refuse_linked_checkout(root: Path) -> None:
    git_dir = root / GIT_ENTRY
    if git_dir.is_symlink() or not git_dir.is_dir():
        raise FlowError(f"not a main checkout: {git_dir} is not a directory")


def _config_includes(listing: str) -> tuple[tuple[str, str], ...]:
    fields = listing.split("\0")
    includes = []
    for origin, entry in zip(fields[::2], fields[1::2], strict=False):
        key, _, value = entry.partition("\n")
        if CONFIG_INCLUDE_KEY_PATTERN.match(key):
            includes.append((origin, value))
    return tuple(includes)


def _include_target(origin: str, home_expanded_value: str, root: Path) -> Path:
    return (root / origin.removeprefix(CONFIG_FILE_ORIGIN)).parent / home_expanded_value


def _route(target: Path) -> tuple[Path, ...]:
    return (target, *target.parents)


def reaches_writable_root(
    target: Path,
    resolved_steps: tuple[Path, ...],
    writable_roots: tuple[Path, ...],
    step_identities: frozenset[FileIdentity] = frozenset(),
    root_identities: frozenset[FileIdentity] = frozenset(),
) -> bool:
    lexical_steps = tuple(Path(os.path.normpath(step)) for step in _route(target))
    named_under_a_root = any(
        step.is_relative_to(root)
        for step in (*lexical_steps, *resolved_steps)
        for root in writable_roots
    )
    return named_under_a_root or not step_identities.isdisjoint(root_identities)


def _writable_roots(root: Path) -> tuple[Path, ...]:
    roots = (root, SHARED_TEMP_DIR, Path(tempfile.gettempdir()))
    return (*roots, *(Path(os.path.realpath(writable)) for writable in roots))


def _existing_file_identities(paths: Iterable[Path]) -> frozenset[FileIdentity]:
    identities = set()
    for path in frozenset(paths):
        try:
            status = os.stat(path)
        except ABSENT_PATH_ERRORS:
            continue
        identities.add((status.st_dev, status.st_ino))
    return frozenset(identities)


def _refuse_agent_writable_config_include(git: _LandGit) -> None:
    try:
        listing = git.output("config", "--list", "--show-origin", "-z")
    except UnicodeDecodeError as error:
        raise FlowError("git config holds a value that is not valid UTF-8") from error
    writable_roots = _writable_roots(git.root)
    for origin, value in _config_includes(listing):
        target = _include_target(origin, os.path.expanduser(value), git.root)
        shown_target = os.path.normpath(target)
        resolved_steps = tuple(Path(os.path.realpath(step)) for step in _route(target))
        physical_steps = (ancestor for step in resolved_steps for ancestor in _route(step))
        try:
            step_identities = _existing_file_identities(physical_steps)
            root_identities = _existing_file_identities(writable_roots)
        except OSError as error:
            raise FlowError(
                f"cannot check git config include {shown_target}: {error.strerror}"
            ) from error
        if reaches_writable_root(
            target, resolved_steps, writable_roots, step_identities, root_identities
        ):
            raise FlowError(f"git config includes a file agents can write: {shown_target}")


def _flow_root(book: Path, site: LandSite, cwd: Path) -> Path:
    if site is LandSite.SESSION:
        return Path(_git_output(book.resolve().parent, "rev-parse", "--show-toplevel"))
    root = Path(_LandGit(cwd, site).output("rev-parse", "--show-toplevel"))
    _refuse_book_outside_repository(root, book)
    _refuse_linked_checkout(root)
    _refuse_agent_writable_config_include(_LandGit(root, site))
    return root


def _load_flow(book: Path, site: LandSite, cwd: Path) -> Flow:
    try:
        text = book.read_text(encoding="utf-8")
    except FileNotFoundError as error:
        raise UsageError(f"book not found: {book}") from error
    return _flow_of(text, book, site, cwd)


def _flow_of(text: str, book: Path, site: LandSite, cwd: Path) -> Flow:
    header = parse_header(text)
    root = _flow_root(book, site, cwd)
    entries = parse_book(text).entries
    return Flow(
        root,
        header.branch,
        deps_links(entries),
        header.slug,
        _worktree_root(root, header.worktrees),
        tuple(entry.id for entry in opened_work_orders(entries)),
    )


def _read_draft(draft: Path) -> str:
    try:
        return draft.read_text(encoding="utf-8")
    except FileNotFoundError as error:
        raise UsageError(f"draft not found: {draft}") from error


def _open_named_worktrees(flow: Flow, opening: tuple[Entry, ...]) -> None:
    for entry in opening:
        named, worktree = _named_worktree(entry), flow.worktree(entry.id)
        if named is None or named.parent.resolve() / named.name != worktree:
            raise FlowError(f"{entry.id} names {named}, its worktree is {worktree}")
    for entry in opening:
        open_work_order(flow, entry.id, flow.worktree(entry.id))


def append_draft(book: Path, draft: str, now: datetime, cwd: Path) -> tuple[int, str]:
    with locked(book):
        text = book.read_text(encoding="utf-8")
        if stop_lines := standing_stop_lines(book, text):
            return EXIT_OWNER_ACTION, "\n".join(stop_lines)
        numbered = number_draft(draft, parse_book(text).entries, now)
        addition, problems = checked_addition(text, numbered.text)
        if problems:
            return EXIT_OWNER_ACTION, "\n".join(problems)
        extended = text + addition
        opening = tuple(
            entry
            for entry in opened_work_orders(parse_book(extended).entries)
            if entry.id in numbered.ids
        )
        if opening:
            _open_named_worktrees(_flow_of(extended, book, LandSite.SESSION, cwd), opening)
        append_to_book(book, addition)
    return EXIT_OK, " ".join(numbered.ids)


def main(argv: list[str], now: Callable[[], datetime] = local_now) -> int:
    parser = argparse.ArgumentParser(prog="flow.py")
    parser.add_argument("command", choices=("append", "open", "land", "clean"))
    parser.add_argument("book", type=Path)
    parser.add_argument("target", nargs="?")
    parser.add_argument("--outside-sandbox", action="store_true")
    args = parser.parse_args(argv)
    if args.outside_sandbox and args.command != "land":
        parser.error("--outside-sandbox applies to land only")
    if (args.command == "clean") != (args.target is None):
        parser.error("open and land take a work order, append a draft file, clean takes none")
    site = LandSite.OUTSIDE_SANDBOX if args.outside_sandbox else LandSite.SESSION
    try:
        if args.command == "clean":
            print(clean_flow(_load_flow(args.book, site, Path.cwd())))
            return EXIT_OK
        if args.command == "append":
            draft = _read_draft(Path(args.target))
            code, output = append_draft(args.book, draft, now(), Path.cwd())
            print(output)
            return code
        work_order = _work_order(args.target)
        flow = _load_flow(args.book, site, Path.cwd())
        worktree = flow.worktree(work_order)
        if args.command == "open":
            print(open_work_order(flow, work_order, worktree))
            return EXIT_OK
        code, line = land_work_order(flow, work_order, worktree, site)
    except (FlowError, UsageError) as error:
        print(f"error: {error}", file=sys.stderr)
        return EXIT_USAGE
    print(line)
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
