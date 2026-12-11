import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, replace
from pathlib import Path

FLOW_SKILL = "agentic-team-flow"
AGENT_ID_PREFIX = "agentic-team:"
AGENT_FILE_PREFIX = "agentic-team-"
MANIFEST_NAME = ".agentic-team-install.json"
BUNDLED_DIR = "bundled"
SKILL_FILE = "SKILL.md"
TEXT_SUFFIX = ".md"
CACHE_DIRS = frozenset({"__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache"})
INSTALLED_FILE_MODE = 0o644
EXIT_OK = 0
EXIT_CONFLICT = 1
EXIT_ENVIRONMENT = 2

PLUGIN_ROOT = "${CLAUDE_PLUGIN_ROOT}"
SKILL_PATH_PATTERN = re.compile(
    re.escape(PLUGIN_ROOT) + r"/skills/([a-z0-9][a-z0-9-]*)"
)
UNSAFE_HOME_PATTERN = re.compile(r'["\\\x00-\x1f\x7f]')
SHA256_PATTERN = re.compile(r"[0-9a-f]{64}")


@dataclass(frozen=True)
class Host:
    name: str
    skills_home: str
    agents_home: str
    agent_suffix: str
    agent_file_prefix: str


HOSTS: Mapping[str, Host] = {
    "codex": Host(
        name="codex",
        skills_home=".agents/skills",
        agents_home=".codex/agents",
        agent_suffix=".toml",
        agent_file_prefix=AGENT_FILE_PREFIX,
    ),
    "opencode": Host(
        name="opencode",
        skills_home=".config/opencode/skills",
        agents_home=".config/opencode/agents",
        agent_suffix=".md",
        agent_file_prefix=AGENT_ID_PREFIX,
    ),
}


class PluginPathError(ValueError):
    pass


class ManifestError(ValueError):
    pass


class InstallEnvironmentError(Exception):
    pass


@dataclass(frozen=True)
class Manifest:
    files: Mapping[Path, str]
    dirs: tuple[Path, ...]


@dataclass(frozen=True)
class InstallPlan:
    writes: Mapping[Path, bytes]
    deletes: tuple[Path, ...]
    conflicts: tuple[str, ...]
    manifest: Manifest


@dataclass(frozen=True)
class UninstallPlan:
    deletes: tuple[Path, ...]
    changed: tuple[str, ...]


def installed_skill_dir(skill: str, skills_dir: str) -> str:
    flow_dir = f"{skills_dir}/{FLOW_SKILL}"
    if skill == FLOW_SKILL:
        return flow_dir
    return f"{flow_dir}/{BUNDLED_DIR}/{skill}"


def host_line(line: str, skills_dir: str) -> str:
    rewritten = SKILL_PATH_PATTERN.sub(
        lambda match: installed_skill_dir(match.group(1), skills_dir), line
    )
    if PLUGIN_ROOT in rewritten:
        raise PluginPathError(line.rstrip("\r\n"))
    return rewritten


def host_text(text: str, skills_dir: str) -> str:
    return "".join(
        host_line(line, skills_dir) for line in text.splitlines(keepends=True)
    )


def materialize(text: str, host: Host, home: Path) -> str:
    return text.replace(f"~/{host.skills_home}/", f"{home}/{host.skills_home}/")


def content_sha(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def plan_install(
    desired: Mapping[Path, bytes],
    present: Mapping[Path, str | None],
    manifest: Manifest | None,
) -> InstallPlan:
    owned = manifest.files if manifest is not None else {}
    desired_shas = {path: content_sha(content) for path, content in desired.items()}
    writes: dict[Path, bytes] = {}
    conflicts: list[str] = []
    for path, content in desired.items():
        present_sha = present[path]
        if present_sha is None:
            writes[path] = content
        elif path not in owned:
            conflicts.append(f"{path}: exists, not installed by agentic-team")
        elif present_sha == desired_shas[path]:
            continue
        elif present_sha != owned[path]:
            conflicts.append(f"{path}: changed since install")
        else:
            writes[path] = content
    deletes: list[Path] = []
    for path, recorded_sha in owned.items():
        present_sha = present[path]
        if path in desired or present_sha is None:
            continue
        if present_sha == recorded_sha:
            deletes.append(path)
        else:
            conflicts.append(f"{path}: changed since install")
    return InstallPlan(
        writes=writes,
        deletes=tuple(sorted(deletes)),
        conflicts=tuple(sorted(conflicts)),
        manifest=Manifest(
            files=desired_shas, dirs=manifest.dirs if manifest is not None else ()
        ),
    )


def interim_manifest(previous: Manifest | None, final: Manifest) -> Manifest:
    previous_files = previous.files if previous is not None else {}
    return Manifest(files={**final.files, **previous_files}, dirs=final.dirs)


def plan_uninstall(
    present: Mapping[Path, str | None], manifest: Manifest
) -> UninstallPlan:
    owned = sorted(manifest.files.items())
    return UninstallPlan(
        deletes=tuple(path for path, recorded in owned if present[path] == recorded),
        changed=tuple(
            f"{path}: changed since install"
            for path, recorded in owned
            if present[path] not in (None, recorded)
        ),
    )


def render_manifest(manifest: Manifest) -> str:
    data = {
        "dirs": sorted(str(directory) for directory in manifest.dirs),
        "files": {str(path): sha for path, sha in manifest.files.items()},
    }
    return json.dumps(data, sort_keys=True, indent=2) + "\n"


def is_clean_absolute(text: object) -> bool:
    return (
        isinstance(text, str)
        and Path(text).is_absolute()
        and ".." not in Path(text).parts
    )


def parse_manifest(text: str) -> Manifest:
    try:
        data = json.loads(text)
    except json.JSONDecodeError as error:
        raise ManifestError(f"not JSON: {error}") from error
    if not isinstance(data, dict):
        raise ManifestError("not a JSON object")
    files = data.get("files")
    if not isinstance(files, dict) or not all(
        is_clean_absolute(path)
        and isinstance(sha, str)
        and SHA256_PATTERN.fullmatch(sha)
        for path, sha in files.items()
    ):
        raise ManifestError("files must map absolute paths to sha256 hex digests")
    dirs = data.get("dirs")
    if not isinstance(dirs, list) or not all(
        is_clean_absolute(directory) for directory in dirs
    ):
        raise ManifestError("dirs must list absolute paths")
    return Manifest(
        files={Path(path): sha for path, sha in files.items()},
        dirs=tuple(Path(directory) for directory in dirs),
    )


def is_host_file(path: Path, host: Host, home: Path) -> bool:
    flow_dir = home / installed_skill_dir(FLOW_SKILL, host.skills_home)
    agents_dir = home / host.agents_home
    return flow_dir in path.parents or (
        path.parent == agents_dir and path.name.startswith(host.agent_file_prefix)
    )


def foreign_manifest_paths(manifest: Manifest, host: Host, home: Path) -> list[Path]:
    files = [path for path in manifest.files if not is_host_file(path, host, home)]
    dirs = [directory for directory in manifest.dirs if home not in directory.parents]
    return sorted([*files, *dirs])


def raise_walk_error(error: OSError) -> None:
    raise error


def source_files(repo: Path, root: Path) -> list[Path]:
    files: list[Path] = []
    for current, dirnames, filenames in os.walk(root, onerror=raise_walk_error):
        dirnames[:] = sorted(name for name in dirnames if name not in CACHE_DIRS)
        for name in (*dirnames, *filenames):
            reject_symlink(repo, Path(current, name))
        files.extend(Path(current, name) for name in sorted(filenames))
    return files


def reject_symlink(repo: Path, path: Path) -> None:
    if path.is_symlink():
        raise InstallEnvironmentError(f"{path.relative_to(repo)}: symlink in source")


def generated_agents(repo: Path, host: Host) -> list[Path]:
    agents_dir = repo / "hosts" / host.name / "agents"
    reject_symlink(repo, agents_dir)
    sources = (
        sorted(agents_dir.glob(f"{AGENT_FILE_PREFIX}*{host.agent_suffix}"))
        if agents_dir.is_dir()
        else []
    )
    if not sources:
        raise InstallEnvironmentError(
            f"{agents_dir.relative_to(repo)}: no generated agent files"
        )
    for source in sources:
        reject_symlink(repo, source)
    return sources


def installed_text(repo: Path, source: Path, host: Host, home: Path) -> bytes:
    relative = source.relative_to(repo)
    try:
        text = source.read_bytes().decode("utf-8")
    except UnicodeDecodeError as error:
        raise InstallEnvironmentError(f"{relative}: not UTF-8") from error
    try:
        hosted = host_text(text, f"~/{host.skills_home}")
    except PluginPathError as error:
        raise InstallEnvironmentError(
            f"{relative}: {error}: unsupported {PLUGIN_ROOT} path"
        ) from error
    return materialize(hosted, host, home).encode("utf-8")


def installed_skill_files(repo: Path, skill_dir: Path) -> list[Path]:
    sources = source_files(repo, skill_dir)
    if skill_dir.name == FLOW_SKILL:
        return sources
    return [source for source in sources if source != skill_dir / SKILL_FILE]


def desired_files(repo: Path, host: Host, home: Path) -> dict[Path, bytes]:
    files: dict[Path, bytes] = {}
    for skill_dir in sorted((repo / "skills").iterdir()):
        reject_symlink(repo, skill_dir)
        if not skill_dir.is_dir():
            continue
        target_dir = home / installed_skill_dir(skill_dir.name, host.skills_home)
        for source in installed_skill_files(repo, skill_dir):
            relative = source.relative_to(skill_dir)
            files[target_dir / relative] = (
                installed_text(repo, source, host, home)
                if source.suffix == TEXT_SUFFIX
                else source.read_bytes()
            )
    for source in generated_agents(repo, host):
        role = source.name.removeprefix(AGENT_FILE_PREFIX).removesuffix(
            host.agent_suffix
        )
        target = (
            home
            / host.agents_home
            / f"{host.agent_file_prefix}{role}{host.agent_suffix}"
        )
        files[target] = installed_text(repo, source, host, home)
    return files


def check_home(home: Path) -> None:
    if UNSAFE_HOME_PATTERN.search(str(home)):
        raise InstallEnvironmentError(
            f"HOME path holds a quote, backslash or control character: {str(home)!r}"
        )
    if not home.is_dir():
        raise InstallEnvironmentError(f"{home}: HOME is not a directory")


def dirs_to_create(target_dirs: Iterable[Path]) -> set[Path]:
    missing: set[Path] = set()
    for directory in sorted(target_dirs):
        existing = directory
        while not existing.exists():
            missing.add(existing)
            existing = existing.parent
        if not existing.is_dir():
            raise InstallEnvironmentError(f"{existing}: not a directory")
        if not os.access(existing, os.W_OK | os.X_OK):
            raise InstallEnvironmentError(f"{existing}: not writable")
    return missing


def file_sha(path: Path) -> str | None:
    if not (path.is_symlink() or path.exists()):
        return None
    return content_sha(path.read_bytes())


def read_manifest(path: Path, host: Host, home: Path) -> Manifest | None:
    try:
        text = path.read_bytes().decode("utf-8")
    except FileNotFoundError:
        return None
    except UnicodeDecodeError as error:
        raise InstallEnvironmentError(f"{path}: invalid manifest: not UTF-8") from error
    try:
        manifest = parse_manifest(text)
    except ManifestError as error:
        raise InstallEnvironmentError(f"{path}: invalid manifest: {error}") from error
    foreign = foreign_manifest_paths(manifest, host, home)
    if foreign:
        raise InstallEnvironmentError(
            f"{path}: invalid manifest: {foreign[0]} is outside the host dirs"
        )
    return manifest


def write_atomically(path: Path, content: bytes) -> None:
    descriptor, temp_name = tempfile.mkstemp(
        dir=path.parent, prefix=f".{path.name}.", suffix=".tmp"
    )
    temp = Path(temp_name)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        temp.chmod(INSTALLED_FILE_MODE)
        os.replace(temp, path)
    except BaseException:
        temp.unlink(missing_ok=True)
        raise


def remove_empty_dirs(dirs: Iterable[Path]) -> None:
    for directory in sorted(dirs, key=lambda path: len(path.parts), reverse=True):
        if (
            directory.is_dir()
            and not directory.is_symlink()
            and not any(directory.iterdir())
        ):
            directory.rmdir()


def manifest_path(host: Host, home: Path) -> Path:
    return home / installed_skill_dir(FLOW_SKILL, host.skills_home) / MANIFEST_NAME


def report(lines: Iterable[str], exit_code: int) -> int:
    for line in lines:
        print(line, file=sys.stderr)
    return exit_code


def install(repo: Path, host: Host, home: Path) -> int:
    desired = desired_files(repo, host, home)
    manifest_file = manifest_path(host, home)
    created = dirs_to_create({path.parent for path in desired} | {manifest_file.parent})
    manifest = read_manifest(manifest_file, host, home)
    owned = manifest.files if manifest is not None else {}
    present = {path: file_sha(path) for path in {*desired, *owned}}
    plan = plan_install(desired, present, manifest)
    if plan.conflicts:
        return report(plan.conflicts, EXIT_CONFLICT)

    final = replace(plan.manifest, dirs=tuple(sorted({*plan.manifest.dirs, *created})))
    manifest_file.parent.mkdir(parents=True, exist_ok=True)
    write_atomically(
        manifest_file,
        render_manifest(interim_manifest(manifest, final)).encode("utf-8"),
    )
    for path, content in plan.writes.items():
        path.parent.mkdir(parents=True, exist_ok=True)
        write_atomically(path, content)
    for path in plan.deletes:
        path.unlink(missing_ok=True)
    write_atomically(manifest_file, render_manifest(final).encode("utf-8"))
    print(
        f"agentic-team installed for {host.name}: "
        f"{len(plan.writes)} written, {len(plan.deletes)} removed"
    )
    return EXIT_OK


def uninstall(host: Host, home: Path) -> int:
    manifest_file = manifest_path(host, home)
    manifest = read_manifest(manifest_file, host, home)
    if manifest is None:
        print(f"agentic-team not installed for {host.name}")
        return EXIT_OK
    present = {path: file_sha(path) for path in manifest.files}
    plan = plan_uninstall(present, manifest)
    if plan.changed:
        return report(plan.changed, EXIT_CONFLICT)

    for path in plan.deletes:
        path.unlink()
    manifest_file.unlink()
    remove_empty_dirs(manifest.dirs)
    print(f"agentic-team uninstalled for {host.name}: {len(plan.deletes)} removed")
    return EXIT_OK


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(
        description="Install the agentic-team flow skill and agents for a host."
    )
    parser.add_argument("host", choices=sorted(HOSTS))
    parser.add_argument(
        "--uninstall",
        action="store_true",
        help="remove what the installer put into HOME",
    )
    args = parser.parse_args(argv)
    host = HOSTS[args.host]
    home = Path.home().resolve()
    repo = Path(__file__).resolve().parent.parent
    try:
        check_home(home)
        if args.uninstall:
            return uninstall(host, home)
        return install(repo, host, home)
    except (InstallEnvironmentError, OSError) as error:
        return report([str(error)], EXIT_ENVIRONMENT)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
