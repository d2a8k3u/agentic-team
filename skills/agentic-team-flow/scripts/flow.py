from __future__ import annotations

import argparse
import contextlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime
from enum import Enum
from pathlib import Path, PurePosixPath

from book import (
    AGENT_DOCS,
    DEFAULT_WORKTREES,
    DISPATCHER,
    GIT_MANAGER,
    PROJECT_PATTERN,
    BookHeader,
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
REPO_JOINERS = frozenset({GIT_MANAGER})
EXIT_OK = 0
EXIT_OWNER_ACTION = 1
EXIT_USAGE = 2
MIGRATION_DIR = "migrations"
LONE_MIGRATION_COMMIT_COUNT = 2
DEPS_DECISION_PATTERN = re.compile(r"^deps link (?P<paths>\S.*)$")
REPO_DECISION_PATTERN = re.compile(r"^repo (?P<name>\S+) · base (?P<base>\S+)$")
COMMIT_ID_PATTERN = re.compile(r"^[0-9a-f]{7,40}$")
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
    checkout: Path
    repo: str | None

    def worktree(self, work_order: str) -> Path:
        return self.worktree_root / worktree_name(self.slug, work_order)


@dataclass(frozen=True)
class Workspace:
    flows: tuple[Flow, ...]
    work_order_repos: Mapping[str, str]
    per_repo: bool
    scratch: Path

    def flow_for(self, work_order: str) -> Flow:
        if not self.per_repo:
            return self.flows[0]
        repo = self.work_order_repos.get(work_order)
        if repo is None:
            raise FlowError(f"{work_order} names no repo")
        flow = next((flow for flow in self.flows if flow.repo == repo), None)
        if flow is None:
            raise FlowError(f"{work_order} names repo {repo}, which has not joined the flow")
        return flow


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


@dataclass(frozen=True)
class RepoJoin:
    name: str
    base: str


def _decision(entry: Entry, deciders: frozenset[str]) -> str:
    if entry.kind != "DEC" or entry.author not in deciders:
        return ""
    return next((field.value for field in entry.fields if field.key == "Decision"), "")


def _deps_decision_paths(entry: Entry) -> str | None:
    match = DEPS_DECISION_PATTERN.match(_decision(entry, DEPS_DECIDERS))
    return match["paths"] if match else None


def _repo_join(entry: Entry) -> RepoJoin | None:
    match = REPO_DECISION_PATTERN.match(_decision(entry, REPO_JOINERS))
    return RepoJoin(match["name"], match["base"]) if match else None


def deps_links(entries: tuple[Entry, ...]) -> tuple[str, ...]:
    decisions = [paths for entry in entries if (paths := _deps_decision_paths(entry))]
    if not decisions:
        return ()
    links = tuple(path.strip() for path in decisions[-1].split(","))
    for link in links:
        if PurePosixPath(link).is_absolute() or ".." in PurePosixPath(link).parts:
            raise FlowError(f"deps link path outside the project: {link}")
    return links


def _named_project(entry: Entry) -> re.Match[str] | None:
    do = next((field.value for field in entry.fields if field.key == "Do"), "")
    projects = PROJECT_PATTERN.finditer(do)
    return next((project for project in projects if project["branch"] == f"flow/{entry.id}"), None)


def _named_worktree(entry: Entry) -> Path | None:
    project = _named_project(entry)
    return None if project is None else Path(project["path"])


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


def _integration_name(slug: str, repo: str) -> str:
    return f"cm-flow-{slug}-repo-{repo}-wt"


def _is_main_checkout(directory: Path) -> bool:
    git_dir = directory / GIT_ENTRY
    return git_dir.is_dir() and not git_dir.is_symlink()


def _child_repository(workspace: Path, name: str) -> Path:
    candidate = workspace / name
    if (
        candidate.parent != workspace
        or candidate.resolve() != candidate
        or not _is_main_checkout(candidate)
    ):
        raise FlowError(f"repo {name} is not a repository in {workspace}")
    return candidate


def _commit_of(repository: Path, revision: str) -> str | None:
    result = _git(repository, "rev-parse", "--verify", "--quiet", f"{revision}^{{commit}}")
    return result.stdout.strip() if result.returncode == 0 else None


def _shared_tips(repository: Path) -> frozenset[str]:
    return frozenset(
        _git_output(repository, "rev-parse", f"refs/heads/{name}")
        for name in SHARED_BRANCHES
        if _branch_exists(repository, name)
    )


def _join_start(repository: Path, branch: str, join: RepoJoin) -> str | None:
    if not COMMIT_ID_PATTERN.match(join.base):
        raise FlowError(f"base {join.base} of {join.name} is not a commit id")
    base = _commit_of(repository, join.base)
    if _branch_exists(repository, branch):
        if base != _commit_of(repository, f"refs/heads/{branch}"):
            tip = _git_output(repository, "rev-parse", "--short", f"refs/heads/{branch}")
            raise FlowError(f"{branch} in {join.name} is at {tip}, not {join.base}")
        return None
    if base is None or base not in _shared_tips(repository):
        raise FlowError(f"base {join.base} of {join.name} is not a shared branch tip")
    return base


def _branch_checkout(repository: Path, branch: str) -> Path | None:
    checkouts = _worktree_branches(repository).items()
    return next((path for path, ref in checkouts if ref == f"refs/heads/{branch}"), None)


def _ensure_checkout(repository: Path, branch: str, integration: Path) -> Path:
    existing = _branch_checkout(repository, branch)
    if existing is not None:
        return existing
    _refuse_symlinked_worktree(integration)
    _ignore_in_main_checkout(integration.parent)
    _git_output(repository, "worktree", "add", "--quiet", str(integration), branch)
    return integration


def _join_repositories(text: str, book: Path, joining: tuple[RepoJoin, ...]) -> None:
    header = parse_header(text)
    workspace = _workspace_root(book)
    worktree_root = _worktree_root(workspace, header.worktrees)
    starts = []
    for join in joining:
        repository = _child_repository(workspace, join.name)
        starts.append((join, repository, _join_start(repository, header.branch, join)))
    for join, repository, start in starts:
        if start is not None:
            _git_output(repository, "branch", header.branch, start)
        integration = worktree_root / _integration_name(header.slug, join.name)
        _ensure_checkout(repository, header.branch, integration)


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
    repo = "" if flow.repo is None else f" · repo {flow.repo}"
    return f"Project {worktree} · branch {branch}{repo} · base {flow.branch}"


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
    if _git(flow.checkout, "branch", "-d", branch).returncode != 0:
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


def _clean_integration(flow: Flow) -> str | None:
    if flow.repo is None:
        return None
    integration = flow.worktree_root / _integration_name(flow.slug, flow.repo)
    if flow.checkout != integration or not integration.exists():
        return None
    _refuse_symlinked_worktree(integration)
    if _git(flow.root, "worktree", "remove", str(integration)).returncode != 0:
        return f"kept repo {flow.repo} (worktree not clean)"
    return f"cleaned repo {flow.repo}"


def clean_flow(workspace: Workspace) -> str:
    scratch = workspace.scratch
    if scratch.is_symlink():
        raise FlowError(f"scratch path {scratch} is a symlink")
    lines = [
        line
        for flow in workspace.flows
        for work_order in flow.opened
        if (line := _clean_work_order(flow, work_order))
    ]
    lines += [line for flow in workspace.flows if (line := _clean_integration(flow))]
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
    if flow.repo is not None:
        _ensure_checkout(flow.root, flow.branch, flow.checkout)
    git = _LandGit(flow.checkout, site)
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
    if not _is_main_checkout(root):
        raise FlowError(f"not a main checkout: {root / GIT_ENTRY} is not a directory")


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


def _workspace_root(book: Path) -> Path:
    docs = book.resolve().parent.parent
    if docs.name != AGENT_DOCS:
        raise FlowError(f"book is not in {AGENT_DOCS}/<flow>/: {book}")
    return docs.parent


def _flow_root(book: Path, site: LandSite, cwd: Path) -> Path:
    if site is LandSite.SESSION:
        return Path(_git_output(book.resolve().parent, "rev-parse", "--show-toplevel"))
    root = Path(_LandGit(cwd, site).output("rev-parse", "--show-toplevel"))
    _refuse_book_outside_repository(root, book)
    _refuse_linked_checkout(root)
    _refuse_agent_writable_config_include(_LandGit(root, site))
    return root


def _load_workspace(book: Path, site: LandSite, cwd: Path) -> Workspace:
    try:
        text = book.read_text(encoding="utf-8")
    except FileNotFoundError as error:
        raise UsageError(f"book not found: {book}") from error
    return _workspace_of(text, book, site, cwd)


def _scratch(root: Path, slug: str) -> Path:
    return _worktree_root(root, DEFAULT_WORKTREES) / scratch_name(slug)


def _workspace_of(text: str, book: Path, site: LandSite, cwd: Path) -> Workspace:
    header = parse_header(text)
    entries = parse_book(text).entries
    if header.per_repo:
        return _per_repo_workspace(header, entries, book, site)
    root = _flow_root(book, site, cwd)
    flow = Flow(
        root,
        header.branch,
        deps_links(entries),
        header.slug,
        _worktree_root(root, header.worktrees),
        tuple(entry.id for entry in opened_work_orders(entries)),
        root,
        None,
    )
    return Workspace((flow,), {}, False, _scratch(root, header.slug))


def _repo_links(links: tuple[str, ...], repo: str) -> tuple[str, ...]:
    paths = (PurePosixPath(link) for link in links)
    return tuple(
        str(path.relative_to(repo))
        for path in paths
        if path.parts[0] == repo and len(path.parts) > 1
    )


def _per_repo_workspace(
    header: BookHeader, entries: tuple[Entry, ...], book: Path, site: LandSite
) -> Workspace:
    if site is LandSite.OUTSIDE_SANDBOX:
        raise FlowError(
            "a per-repo book lands inside the sandbox: run land without --outside-sandbox"
        )
    workspace = _workspace_root(book)
    worktree_root = _worktree_root(workspace, header.worktrees)
    links = deps_links(entries)
    work_order_repos = {
        entry.id: project["repo"]
        for entry in opened_work_orders(entries)
        if (project := _named_project(entry)) and project["repo"]
    }
    joined = dict.fromkeys(join.name for entry in entries if (join := _repo_join(entry)))
    flows = []
    for repo in joined:
        repository = _child_repository(workspace, repo)
        integration = worktree_root / _integration_name(header.slug, repo)
        flows.append(
            Flow(
                repository,
                header.branch,
                _repo_links(links, repo),
                header.slug,
                worktree_root,
                tuple(wo for wo, named in work_order_repos.items() if named == repo),
                _branch_checkout(repository, header.branch) or integration,
                repo,
            )
        )
    return Workspace(tuple(flows), work_order_repos, True, _scratch(workspace, header.slug))


def _read_draft(draft: Path) -> str:
    try:
        return draft.read_text(encoding="utf-8")
    except FileNotFoundError as error:
        raise UsageError(f"draft not found: {draft}") from error


def _open_named_worktrees(workspace: Workspace, opening: tuple[Entry, ...]) -> None:
    flows = {entry.id: workspace.flow_for(entry.id) for entry in opening}
    for entry in opening:
        named, worktree = _named_worktree(entry), flows[entry.id].worktree(entry.id)
        if named is None or named.parent.resolve() / named.name != worktree:
            raise FlowError(f"{entry.id} names {named}, its worktree is {worktree}")
    for entry in opening:
        flow = flows[entry.id]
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
        added = tuple(
            entry for entry in parse_book(extended).entries if entry.id in numbered.ids
        )
        joining = tuple(join for entry in added if (join := _repo_join(entry)))
        if joining and parse_header(extended).per_repo:
            _join_repositories(extended, book, joining)
        opening = opened_work_orders(added)
        if opening:
            workspace = _workspace_of(extended, book, LandSite.SESSION, cwd)
            _open_named_worktrees(workspace, opening)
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
            print(clean_flow(_load_workspace(args.book, site, Path.cwd())))
            return EXIT_OK
        if args.command == "append":
            draft = _read_draft(Path(args.target))
            code, output = append_draft(args.book, draft, now(), Path.cwd())
            print(output)
            return code
        work_order = _work_order(args.target)
        flow = _load_workspace(args.book, site, Path.cwd()).flow_for(work_order)
        worktree = flow.worktree(work_order)
        if args.command == "open":
            print(open_work_order(flow, work_order, worktree))
            return EXIT_OK
        code, line = land_work_order(flow, work_order, worktree, site)
    except (FlowError, UsageError) as error:
        print(f"error: {error}", file=sys.stderr)
        return EXIT_USAGE
    print(line if flow.repo is None else f"{line} · repo {flow.repo}")
    return code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
