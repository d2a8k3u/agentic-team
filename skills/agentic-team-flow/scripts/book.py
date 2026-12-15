from __future__ import annotations

import argparse
import fcntl
import hashlib
import os
import re
import sys
import tempfile
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime
from itertools import accumulate
from pathlib import Path, PurePosixPath

ROLES_PATH = Path(__file__).resolve().parent.parent / "references" / "roles.md"
HANDOFFS_NAME = "handoffs.md"
HANDOFFS_PATH = ROLES_PATH.with_name(HANDOFFS_NAME)
BARS_DIR = ROLES_PATH.with_name("bars")
EXIT_OK = 0
EXIT_INVALID_BOOK = 1
EXIT_USAGE = 2
DISPATCHER = "dispatcher"
USER = "user"
IDLE = "idle"
VALID = "ok"
KINDS = ("WO", "Q", "DEC", "DONE")
ADDRESSED_KINDS = frozenset({"WO", "Q"})
BODY_LINE_CAPS = {"WO": 6, "Q": 4, "DEC": 4, "DONE": 5}
EFFORTS = ("low", "medium", "high", "xhigh", "max")
LINE_CHAR_CAP = 200
TIME_FORMAT = "%Y-%m-%d %H:%M"
FLOW_RULES_SINCE = "2026-11-19 00:00"
HANDOFF_RULES_SINCE = "2026-12-07 00:00"
GIT_MANAGER = "git-manager"
OUTCOMES = frozenset(
    {
        "start",
        "done",
        "pass",
        "fail",
        "fail-again",
        "gap",
        "clean",
        "landed",
        "waiting",
        "conflict",
        "error",
        "question",
        "answered",
        "escalated",
        "approve",
        "amend",
        "doc-defect",
    }
)
GATE_VIA = "gate"
EMPTY_CELL = "—"
VIAS = frozenset({"WO", "Q", GATE_VIA, EMPTY_CELL})
NO_HANDOFF = "none"
RESUME = "resume"
ANY_ROLE = "*"
HANDOFF_HEADER = "| from | outcome | condition | via | flow → | standalone → |"
HANDOFF_SEPARATOR = re.compile(r"\|(?:-+\|)+")
HANDOFF_CELLS = 6
TABLE_EDGE = "|"
CELL_ALTERNATIVE_SEPARATOR = " / "
PACKETS_DIR_NAME = "packets"
PACKET_CAP = 64
PACKET_OWNER_PATTERN = re.compile(r"^(?:- )?Owner: (\S+)", re.MULTILINE)
PACKET_BARS_PATTERN = re.compile(r"^(?:- )?Bars: (.+)$", re.MULTILINE)
NO_BARS = "none"
DATE_FORMAT = "%Y-%m-%d"
SECTION_PREFIX = "## "
SUMMARY_HEADING = "## Summary"
DOCUMENT_SUFFIX = ".md"
BRIEF_NAME = "brief.md"
READ_SEPARATOR = re.compile(r"[;,]")
ID_PATTERN = re.compile(r"^(?:WO|Q|DEC|DONE)-\d+$")
BOOK_HEADER_PATTERN = re.compile(
    r"^Slug (?P<slug>[\w.-]+) · Branch (?P<branch>\S+)(?: · Worktrees (?P<worktrees>\S+))? · "
    r"(?P<per_repo>Base per repo · )?",
    re.MULTILINE,
)
BOOK_HEADER_SHAPE = "'Slug {slug} · Branch {branch} · …'"
AGENT_DOCS = ".agent-docs"
DEFAULT_WORKTREES = f"{AGENT_DOCS}/worktrees"
PROJECT_PATTERN = re.compile(
    r"· Project (?P<path>\S+) · branch (?P<branch>\S+)(?: · repo (?P<repo>\S+))?"
)
COMMITTING_ROLES = frozenset({"engineer", "tech-writer", "qa-verifier"})
REQUIRED_FIELDS = {
    "WO": ("Read", "Do", "Done when"),
    "Q": ("Blocks", "Ask", "Options", "Recommend"),
    "DEC": ("Decision", "Why", "By", "Answers"),
    "DONE": ("Closes", "Result", "Evidence", "Next"),
}
OPTIONAL_FIELDS = {
    "WO": ("Model", "Effort", "After"),
    "Q": (),
    "DEC": (),
    "DONE": ("Out of scope",),
}
NO_REFERENCE = "none"
REFERENCE_FIELDS = {
    ("WO", "After"): frozenset({"WO"}),
    ("Q", "Blocks"): frozenset({"WO"}),
    ("DEC", "Answers"): frozenset({"Q", "WO"}),
    ("DONE", "Closes"): frozenset({"WO"}),
    ("DONE", "Next"): frozenset({"WO"}),
}
NONE_ALLOWED = frozenset({("WO", "After"), ("DEC", "Answers"), ("DONE", "Next")})
RESOLVING_FIELDS = frozenset({("DONE", "Closes"), ("DEC", "Answers")})
ENTRY_PREFIX = "## "
HEADER_PATTERN = re.compile(
    r"^## (?P<kind>WO|Q|DEC|DONE)-(?P<number>\d+)"
    r" · (?P<time>\d{4}-\d{2}-\d{2} \d{2}:\d{2})"
    r" · (?P<author>[a-z-]+)(?: → (?P<assignee>[a-z-]+))?"
    r" · (?P<title>\S.*)$"
)
DRAFT_HEADER_SHAPE = "'## WO-a · {author}[ → {assignee}] · {title}'"
DRAFT_HEADER_PATTERN = re.compile(
    r"^## (?P<label>(?P<kind>WO|Q|DEC|DONE)-[a-z])"
    r" · (?P<rest>[a-z-]+(?: → [a-z-]+)? · \S.*)$"
)
DRAFT_LABEL_PATTERN = re.compile(r"\b(?:WO|Q|DEC|DONE)-[a-z]\b")
FIELD_PATTERN = re.compile(r"^- (?P<key>[A-Z][a-z]*(?: [a-z]+)*): (?P<value>\S.*)$")
ROLE_HEADING_PATTERN = re.compile(r"^## ([a-z-]+)$", re.MULTILINE)
MARK_DIGEST_HEX_CHARS = 16
MARK_ENTRY_COUNT_MAX_DIGITS = 9
MARK_PATTERN = re.compile(
    rf"(?P<entries>\d{{1,{MARK_ENTRY_COUNT_MAX_DIGITS}}})"
    rf":(?P<digest>[0-9a-f]{{{MARK_DIGEST_HEX_CHARS}}})",
    re.ASCII,
)
RUN_STOP_NAME = "run-stop"
BAD_RUN_STOP = "bad run-stop token"
RUN_STOP_NOT_KEPT = "run-stop not kept"
RENAMED_ROLES = {
    "analyst": "researcher",
    "qa-reviewer": "qa-verifier",
    "security-engineer": "security-reviewer",
    "backend-engineer": "engineer",
    "frontend-engineer": "engineer",
    "devops": "engineer",
    "ai-engineer": "engineer",
    "ml-engineer": "engineer",
    "implementer": "engineer",
    "database-specialist": "code-reviewer",
    "design-reviewer": "code-reviewer",
}


class UsageError(Exception):
    pass


@dataclass(frozen=True)
class Handoff:
    line: int
    sources: tuple[str, ...]
    outcome: str
    condition: str
    via: str
    targets: tuple[str, ...]
    standalone: str


@dataclass(frozen=True)
class Matrix:
    edges: frozenset[tuple[str, str, str]]
    none_roles: frozenset[str]
    gate_openers: frozenset[str]


def _table_lines(text: str) -> tuple[tuple[int, str], ...]:
    lines = text.splitlines()
    header = next(
        (index for index, line in enumerate(lines) if line.strip() == HANDOFF_HEADER),
        len(lines),
    )
    table: list[tuple[int, str]] = []
    for number, line in enumerate(lines[header + 1 :], start=header + 2):
        if not line.startswith(TABLE_EDGE):
            break
        if not HANDOFF_SEPARATOR.fullmatch(line.strip()):
            table.append((number, line))
    return tuple(table)


def _alternatives(cell: str) -> tuple[str, ...]:
    return tuple(cell.split(CELL_ALTERNATIVE_SEPARATOR))


def parse_handoffs(text: str) -> tuple[tuple[Handoff, ...], list[str]]:
    rows: list[Handoff] = []
    problems: list[str] = []
    for number, line in _table_lines(text):
        cells = [cell.strip() for cell in line.strip()[1:-1].split(TABLE_EDGE)]
        if len(cells) != HANDOFF_CELLS:
            problems.append(f"line {number}: wrong cell count {len(cells)}")
            continue
        source, outcome, condition, via, target, standalone = cells
        rows.append(
            Handoff(
                number,
                _alternatives(source),
                outcome,
                condition,
                via,
                _alternatives(target),
                standalone,
            )
        )
    return tuple(rows), problems


def _expanded_sources(row: Handoff, roles: frozenset[str]) -> frozenset[str]:
    return frozenset(roles if ANY_ROLE in row.sources else row.sources)


def _row_value_problems(row: Handoff, roles: frozenset[str]) -> list[str]:
    allowed = (
        ("source", row.sources, roles | {DISPATCHER, USER, ANY_ROLE}),
        ("outcome", (row.outcome,), OUTCOMES),
        ("via", (row.via,), VIAS),
        ("target", row.targets, roles | {USER, NO_HANDOFF, RESUME}),
        ("standalone", (row.standalone,), roles | {USER, EMPTY_CELL}),
    )
    return [
        f"line {row.line}: unknown {field} {value}"
        for field, values, accepted in allowed
        for value in values
        if value not in accepted
    ]


def _row_shape_problems(row: Handoff) -> list[str]:
    problems = []
    if row.via == GATE_VIA and row.targets != (USER,):
        problems.append(f"line {row.line}: via gate needs target user")
    problems.extend(
        f"line {row.line}: {target} needs via {EMPTY_CELL}"
        for target in row.targets
        if target in (NO_HANDOFF, RESUME) and row.via != EMPTY_CELL
    )
    return problems


def _duplicate_problems(rows: tuple[Handoff, ...], roles: frozenset[str]) -> list[str]:
    seen: set[tuple[str, str, str, str]] = set()
    problems = []
    for row in rows:
        keys = {
            (source, row.outcome, row.condition, row.via)
            for source in _expanded_sources(row, roles)
        }
        if keys & seen:
            problems.append(f"line {row.line}: duplicate row")
        seen |= keys
    return problems


def _coverage_problems(rows: tuple[Handoff, ...], roles: frozenset[str]) -> list[str]:
    sources = {source for row in rows for source in row.sources}
    targets = {target for row in rows for target in row.targets}
    return [
        message
        for role in sorted(roles)
        for message, covered in (
            (f"role {role} is never a source", role in sources),
            (f"role {role} is never a flow target", role in targets),
        )
        if not covered
    ]


def handoff_problems(rows: tuple[Handoff, ...], roles: frozenset[str]) -> list[str]:
    per_row = [
        problem
        for row in rows
        for problem in _row_value_problems(row, roles) + _row_shape_problems(row)
    ]
    return per_row + _duplicate_problems(rows, roles) + _coverage_problems(rows, roles)


def build_matrix(rows: tuple[Handoff, ...], roles: frozenset[str]) -> Matrix:
    addressable = roles | {USER}
    return Matrix(
        edges=frozenset(
            (source, row.via, target)
            for row in rows
            if row.via in ADDRESSED_KINDS
            for source in _expanded_sources(row, roles)
            for target in row.targets
            if target in addressable
        ),
        none_roles=frozenset(
            source
            for row in rows
            if NO_HANDOFF in row.targets
            for source in _expanded_sources(row, roles)
        ),
        gate_openers=frozenset(
            source
            for row in rows
            if row.via == GATE_VIA
            for source in _expanded_sources(row, roles)
        ),
    )


@dataclass(frozen=True)
class BookHeader:
    slug: str
    branch: str
    worktrees: str
    per_repo: bool


def _find_header(text: str) -> BookHeader | None:
    match = BOOK_HEADER_PATTERN.search(text)
    if match is None:
        return None
    return BookHeader(
        match["slug"],
        match["branch"],
        match["worktrees"] or DEFAULT_WORKTREES,
        match["per_repo"] is not None,
    )


def parse_header(text: str) -> BookHeader:
    header = _find_header(text)
    if header is None:
        raise UsageError(f"book has no {BOOK_HEADER_SHAPE} line")
    return header


def worktree_name(slug: str, work_order: str) -> str:
    return f"cm-flow-{slug}-{work_order}-wt"


def scratch_name(slug: str) -> str:
    return f"cm-flow-{slug}-scratch"


@dataclass(frozen=True)
class Field:
    line: int
    key: str
    value: str


@dataclass(frozen=True)
class Entry:
    kind: str
    number: int
    line: int
    time: str
    author: str
    assignee: str | None
    title: str
    fields: tuple[Field, ...]
    body_lines: int

    @property
    def id(self) -> str:
        return f"{self.kind}-{self.number}"

    @property
    def label(self) -> str:
        return f"{self.id} ({self.author})"

    def value_of(self, key: str) -> str:
        for field in self.fields:
            if field.key == key:
                return field.value
        raise KeyError(f"{self.id} has no field '{key}'")


@dataclass(frozen=True)
class ParsedBook:
    entries: tuple[Entry, ...]
    problems: tuple[str, ...]


@dataclass(frozen=True)
class _Block:
    header_line: int
    header: re.Match[str]
    body: tuple[tuple[int, str], ...]


def _problem(line: int, message: str, entry: Entry | None = None) -> str:
    subject = f" {entry.label}" if entry else ""
    return f"line {line}:{subject} {message}"


def _split_blocks(text: str) -> tuple[tuple[_Block, ...], tuple[str, ...]]:
    blocks: list[_Block] = []
    problems: list[str] = []
    header: tuple[int, re.Match[str]] | None = None
    body: list[tuple[int, str]] = []
    for number, line in enumerate(text.splitlines(), start=1):
        if not line.startswith(ENTRY_PREFIX):
            if header and line.strip():
                body.append((number, line))
            continue
        if header:
            blocks.append(_Block(header[0], header[1], tuple(body)))
        body = []
        match = HEADER_PATTERN.match(line)
        header = (number, match) if match else None
        if not match:
            problems.append(_problem(number, "malformed header"))
    if header:
        blocks.append(_Block(header[0], header[1], tuple(body)))
    return tuple(blocks), tuple(problems)


def _parse_block(block: _Block) -> tuple[Entry, tuple[str, ...]]:
    fields: list[Field] = []
    unparsed: list[int] = []
    for number, line in block.body:
        match = FIELD_PATTERN.match(line)
        if match:
            fields.append(Field(number, match["key"], match["value"]))
        else:
            unparsed.append(number)
    entry = Entry(
        kind=block.header["kind"],
        number=int(block.header["number"]),
        line=block.header_line,
        time=block.header["time"],
        author=block.header["author"],
        assignee=block.header["assignee"],
        title=block.header["title"],
        fields=tuple(fields),
        body_lines=len(block.body),
    )
    lines = ((block.header_line, block.header.string), *block.body)
    long_lines = tuple(
        _problem(number, f"line has {len(line)} chars, cap {LINE_CHAR_CAP}", entry)
        for number, line in lines
        if len(line) > LINE_CHAR_CAP
    )
    unparsed_lines = tuple(
        _problem(number, "body line is not '- Key: value'", entry) for number in unparsed
    )
    return entry, long_lines + unparsed_lines


def parse_book(text: str) -> ParsedBook:
    blocks, problems = _split_blocks(text)
    entries: list[Entry] = []
    all_problems = list(problems)
    for block in blocks:
        entry, block_problems = _parse_block(block)
        entries.append(entry)
        all_problems.extend(block_problems)
    return ParsedBook(tuple(entries), tuple(all_problems))


def _kind_of(entry_id: str) -> str:
    return entry_id.rsplit("-", 1)[0]


def _reference_tokens(value: str) -> tuple[str, ...]:
    return tuple(token.strip() for token in value.split(","))


def _resolved_targets(entry: Entry) -> tuple[str, ...]:
    return tuple(
        token
        for field in entry.fields
        if (entry.kind, field.key) in RESOLVING_FIELDS
        for token in _reference_tokens(field.value)
        if token != NO_REFERENCE
    )


def _resolutions(entries: tuple[Entry, ...]) -> tuple[tuple[str, Entry], ...]:
    return tuple((target, entry) for entry in entries for target in _resolved_targets(entry))


def _resolvers(entries: tuple[Entry, ...]) -> dict[str, str]:
    resolvers: dict[str, str] = {}
    for target, entry in _resolutions(entries):
        resolvers.setdefault(target, entry.id)
    return resolvers


def _current_role(name: str) -> str:
    return RENAMED_ROLES.get(name, name)


def _party_problems(entry: Entry, roles: frozenset[str]) -> list[str]:
    problems = []
    if _current_role(entry.author) not in roles | {DISPATCHER}:
        problems.append(_problem(entry.line, f"unknown author '{entry.author}'", entry))
    if entry.assignee and _current_role(entry.assignee) not in roles | {USER}:
        problems.append(_problem(entry.line, f"unknown assignee '{entry.assignee}'", entry))
    addressed = entry.kind in ADDRESSED_KINDS
    if addressed and not entry.assignee:
        problems.append(_problem(entry.line, f"{entry.kind} needs an assignee", entry))
    if not addressed and entry.assignee:
        problems.append(_problem(entry.line, f"{entry.kind} takes no assignee", entry))
    return problems


def _size_problems(entry: Entry) -> list[str]:
    cap = BODY_LINE_CAPS[entry.kind]
    if entry.body_lines <= cap:
        return []
    return [_problem(entry.line, f"body has {entry.body_lines} lines, cap {cap}", entry)]


def _field_problems(entry: Entry) -> list[str]:
    required = REQUIRED_FIELDS[entry.kind]
    allowed = required + OPTIONAL_FIELDS[entry.kind]
    present = {field.key for field in entry.fields}
    missing = [
        _problem(entry.line, f"missing field '{key}'", entry)
        for key in required
        if key not in present
    ]
    unknown = [
        _problem(field.line, f"unknown field '{field.key}' for {entry.kind}", entry)
        for field in entry.fields
        if field.key not in allowed
    ]
    efforts = [
        _problem(
            field.line,
            f"Effort: {field.value} is not one of {', '.join(EFFORTS)}",
            entry,
        )
        for field in entry.fields
        if field.key == "Effort" and field.value not in EFFORTS
    ]
    return missing + unknown + efforts


def _token_problem(
    token: str, target_kinds: frozenset[str], none_allowed: bool, known_ids: frozenset[str]
) -> str | None:
    if token == NO_REFERENCE:
        return None if none_allowed else "not allowed"
    if token not in known_ids:
        return "not found"
    if _kind_of(token) not in target_kinds:
        return f"is not {' or '.join(sorted(target_kinds))}"
    return None


def _reference_problems(entry: Entry, known_ids: frozenset[str]) -> list[str]:
    problems = []
    for field in entry.fields:
        slot = (entry.kind, field.key)
        target_kinds = REFERENCE_FIELDS.get(slot)
        if target_kinds is None:
            continue
        for token in _reference_tokens(field.value):
            issue = _token_problem(token, target_kinds, slot in NONE_ALLOWED, known_ids)
            if issue:
                problems.append(_problem(field.line, f"{field.key}: {token} {issue}", entry))
    return problems


def _waiting_order_problems(entry: Entry, by_id: dict[str, Entry]) -> list[str]:
    if entry.kind != "WO":
        return []
    return [
        _problem(line, f"After: {token} is not an earlier WO", entry)
        for line, token in _field_tokens(entry, "After")
        if (waited := by_id.get(token)) is not None
        and waited.kind == "WO"
        and waited.number >= entry.number
    ]


def _numbering_problems(entries: tuple[Entry, ...]) -> list[str]:
    problems = []
    seen: dict[str, int] = {}
    for entry in entries:
        expected = seen.get(entry.kind, 0) + 1
        seen[entry.kind] = expected
        if entry.number != expected:
            problems.append(_problem(entry.line, f"expected {entry.kind}-{expected}", entry))
    return problems


def _resolution_problems(entries: tuple[Entry, ...]) -> list[str]:
    first_resolver = _resolvers(entries)
    problems = []
    seen: set[str] = set()
    for target, entry in _resolutions(entries):
        if target in seen:
            message = f"{target} already resolved by {first_resolver[target]}"
            problems.append(_problem(entry.line, message, entry))
        seen.add(target)
    return problems


def _work_order_closure_problems(entries: tuple[Entry, ...]) -> list[str]:
    problems = []
    for entry in entries:
        if entry.kind != "DEC" or entry.author == DISPATCHER:
            continue
        for field in entry.fields:
            if field.key != "Answers":
                continue
            for token in _reference_tokens(field.value):
                if token != NO_REFERENCE and _kind_of(token) == "WO":
                    message = f"Answers: {token} — only dispatcher decisions close work orders"
                    problems.append(_problem(field.line, message, entry))
    return problems


def _blocked_closure_problems(
    entries: tuple[Entry, ...], clocks: tuple[str, ...]
) -> list[str]:
    problems: list[str] = []
    blocking: dict[str, list[str]] = {}
    answered: set[str] = set()
    closed: set[str] = set()
    for entry, clock in zip(entries, clocks, strict=True):
        enforced = clock >= HANDOFF_RULES_SINCE
        if entry.kind == "Q":
            for line, work_order in _field_tokens(entry, "Blocks"):
                if enforced and work_order in closed:
                    message = f"Blocks: {work_order} is closed; a question blocks an open work order"
                    problems.append(_problem(line, message, entry))
                blocking.setdefault(work_order, []).append(entry.id)
        elif entry.kind == "DEC":
            answered.update(token for _, token in _field_tokens(entry, "Answers"))
        elif entry.kind == "DONE":
            for line, work_order in _field_tokens(entry, "Closes"):
                open_questions = [q for q in blocking.get(work_order, []) if q not in answered]
                problems.extend(
                    _problem(
                        line,
                        f"Closes: {work_order} while {question} is open;"
                        " a blocked work order stays open until its question is answered",
                        entry,
                    )
                    for question in open_questions
                    if enforced
                )
                closed.add(work_order)
    return problems


def _field_tokens(entry: Entry, key: str) -> tuple[tuple[int, str], ...]:
    return tuple(
        (field.line, token)
        for field in entry.fields
        if field.key == key
        for token in _reference_tokens(field.value)
    )


def _closing_problems(entry: Entry, by_id: dict[str, Entry]) -> list[str]:
    if entry.kind != "DONE":
        return []
    problems = []
    for line, token in _field_tokens(entry, "Closes"):
        closed = by_id.get(token)
        if closed is None or closed.kind != "WO" or closed.assignee is None:
            continue
        owner = _current_role(closed.assignee)
        if owner != _current_role(entry.author):
            message = f"Closes: {token} is assigned to {owner}; close only your own work order"
            problems.append(_problem(line, message, entry))
    return problems


def _decider_message(author: str, by: str) -> str | None:
    if author == DISPATCHER:
        if by in (DISPATCHER, USER):
            return None
        return f"By: {by}; dispatcher decisions are By: dispatcher or By: user"
    if by == USER:
        return "By: user; only the dispatcher records user decisions"
    if _current_role(by) != _current_role(author):
        return f"By: {by}; a role decides only as itself"
    return None


def _decider_problems(entry: Entry) -> list[str]:
    if entry.kind != "DEC":
        return []
    problems = []
    for field in entry.fields:
        if field.key != "By":
            continue
        message = _decider_message(entry.author, field.value)
        if message:
            problems.append(_problem(field.line, message, entry))
    return problems


def _is_gate(entry: Entry) -> bool:
    return entry.kind == "WO" and entry.assignee == USER


def _decided_by_user(entry: Entry) -> bool:
    return any(field.key == "By" and field.value == USER for field in entry.fields)


def _is_question_to_user(entry: Entry) -> bool:
    return entry.kind == "Q" and entry.assignee == USER


def _user_authority_message(token: str, answered: Entry) -> str | None:
    if _is_gate(answered):
        return f"Answers: {token} is a gate; only By: user closes it"
    if _is_question_to_user(answered):
        return f"Answers: {token} is addressed to user; only By: user answers it"
    return None


def _gate_closure_problems(entry: Entry, by_id: dict[str, Entry]) -> list[str]:
    if entry.kind != "DEC" or _decided_by_user(entry):
        return []
    problems = []
    for line, token in _field_tokens(entry, "Answers"):
        answered = by_id.get(token)
        if answered is None:
            continue
        message = _user_authority_message(token, answered)
        if message:
            problems.append(_problem(line, message, entry))
    return problems


def _either(names: tuple[str, ...]) -> str:
    if len(names) < 2:
        return "".join(names) or "no role"
    return f"{', '.join(names[:-1])} or {names[-1]}"


def _gate_opener_problems(entry: Entry, gate_openers: frozenset[str]) -> list[str]:
    if not _is_gate(entry) or _current_role(entry.author) in gate_openers:
        return []
    openers = _either(tuple(sorted(gate_openers)))
    return [_problem(entry.line, f"only {openers} open a gate", entry)]


def _edge_problems(entry: Entry, edges: frozenset[tuple[str, str, str]]) -> list[str]:
    if entry.kind not in ADDRESSED_KINDS or entry.assignee is None or _is_gate(entry):
        return []
    author, assignee = _current_role(entry.author), _current_role(entry.assignee)
    if (author, entry.kind, assignee) in edges:
        return []
    message = f"handoff {author} → {assignee} ({entry.kind}) not in {HANDOFFS_NAME}"
    return [_problem(entry.line, message, entry)]


def _hands_off_nowhere(entry: Entry) -> bool:
    return any(token == NO_REFERENCE for _, token in _field_tokens(entry, "Next"))


def _next_none_problems(entry: Entry, none_roles: frozenset[str]) -> list[str]:
    author = _current_role(entry.author)
    if entry.kind != "DONE" or author in none_roles or not _hands_off_nowhere(entry):
        return []
    message = f"Next: none — {author} always hands off ({HANDOFFS_NAME})"
    return [_problem(entry.line, message, entry)]


def _handoff_rule_problems(entry: Entry, clock: str, matrix: Matrix) -> list[str]:
    if clock < HANDOFF_RULES_SINCE or entry.author == DISPATCHER:
        return []
    return _edge_problems(entry, matrix.edges) + _next_none_problems(entry, matrix.none_roles)


def _announced_handoffs(entries: tuple[Entry, ...]) -> frozenset[tuple[str, str]]:
    return frozenset(
        (_current_role(entry.author), token)
        for entry in entries
        if entry.kind == "DONE"
        for _, token in _field_tokens(entry, "Next")
    )


def _unannounced_problems(entry: Entry, announced: frozenset[tuple[str, str]]) -> list[str]:
    if entry.kind != "WO" or entry.author == DISPATCHER:
        return []
    author = _current_role(entry.author)
    if (author, entry.id) in announced:
        return []
    message = f"not named in Next of any {author} DONE; hand off through your DONE"
    return [_problem(entry.line, message, entry)]


def _next_ownership_problems(entry: Entry, by_id: dict[str, Entry]) -> list[str]:
    if entry.kind != "DONE":
        return []
    problems = []
    for line, token in _field_tokens(entry, "Next"):
        handed = by_id.get(token)
        if handed is None or handed.kind != "WO":
            continue
        writer = _current_role(handed.author)
        if writer != _current_role(entry.author):
            message = (
                f"Next: {token} was written by {writer}; Next names only work orders you wrote"
            )
            problems.append(_problem(line, message, entry))
    return problems


def _ends_with(parts: tuple[str, ...], suffix: tuple[str, ...]) -> bool:
    return len(suffix) <= len(parts) and parts[len(parts) - len(suffix) :] == suffix


def _in_worktree_root(parent: PurePosixPath, worktrees: str) -> bool:
    root = PurePosixPath(worktrees)
    if root.is_absolute():
        return parent == root
    return _ends_with(parent.parts, root.parts)


def _is_own_worktree(project: re.Match[str], work_order: str, header: BookHeader) -> bool:
    path = PurePosixPath(project["path"])
    return (
        project["branch"] == f"flow/{work_order}"
        and path.is_absolute()
        and path.name == worktree_name(header.slug, work_order)
        and _in_worktree_root(path.parent, header.worktrees)
    )


def _is_code_work_order(entry: Entry) -> bool:
    return (
        _current_role(entry.author) == GIT_MANAGER
        and entry.assignee is not None
        and _current_role(entry.assignee) in COMMITTING_ROLES
    )


def _project_line_problems(
    entry: Entry, projects: list[re.Match[str]], header: BookHeader | None
) -> list[str]:
    if _current_role(entry.author) != GIT_MANAGER:
        return [_problem(entry.line, f"only {GIT_MANAGER} writes a Project line", entry)]
    if header is None:
        return [_problem(entry.line, f"Project line needs the {BOOK_HEADER_SHAPE} header", entry)]
    if all(_is_own_worktree(project, entry.id, header) for project in projects):
        return []
    expected = f"…/{worktree_name(header.slug, entry.id)} · branch flow/{entry.id}"
    return [_problem(entry.line, f"Project must be {expected}", entry)]


def _project_problems(entry: Entry, clock: str, header: BookHeader | None) -> list[str]:
    if entry.kind != "WO" or clock < HANDOFF_RULES_SINCE:
        return []
    do = next((field.value for field in entry.fields if field.key == "Do"), "")
    projects = list(PROJECT_PATTERN.finditer(do))
    if projects:
        return _project_line_problems(entry, projects, header)
    if _is_code_work_order(entry):
        message = f"code WO needs · Project … · branch flow/{entry.id}"
        return [_problem(entry.line, message, entry)]
    return []


def _book_clocks(entries: tuple[Entry, ...]) -> tuple[str, ...]:
    return tuple(accumulate((entry.time for entry in entries), max))


def _flow_problems(
    entry: Entry,
    clock: str,
    by_id: dict[str, Entry],
    announced: frozenset[tuple[str, str]],
    matrix: Matrix,
    header: BookHeader | None,
) -> list[str]:
    if clock < FLOW_RULES_SINCE:
        return []
    return (
        _closing_problems(entry, by_id)
        + _decider_problems(entry)
        + _gate_closure_problems(entry, by_id)
        + _gate_opener_problems(entry, matrix.gate_openers)
        + _unannounced_problems(entry, announced)
        + _next_ownership_problems(entry, by_id)
        + _handoff_rule_problems(entry, clock, matrix)
        + _project_problems(entry, clock, header)
    )


@dataclass(frozen=True)
class Mark:
    entries: int
    digest: str

    @property
    def token(self) -> str:
        return f"{self.entries}:{self.digest}"


def parse_mark(token: str) -> Mark:
    match = MARK_PATTERN.fullmatch(token)
    if match is None:
        raise UsageError(f"bad --since token {token}: want N:{MARK_DIGEST_HEX_CHARS}-hex")
    return Mark(int(match["entries"]), match["digest"])


def _prefix_digest(text: str, entries: tuple[Entry, ...], entry_count: int) -> str:
    lines = text.splitlines()
    end = entries[entry_count].line - 1 if entry_count < len(entries) else len(lines)
    while end > 0 and not lines[end - 1].strip():
        end -= 1
    prefix = "\n".join(lines[:end]).encode("utf-8")
    return hashlib.sha256(prefix).hexdigest()[:MARK_DIGEST_HEX_CHARS]


def _mark(text: str, entries: tuple[Entry, ...]) -> Mark:
    return Mark(len(entries), _prefix_digest(text, entries, len(entries)))


def book_mark(text: str) -> Mark:
    return _mark(text, parse_book(text).entries)


def _run_problems(text: str, entries: tuple[Entry, ...], mark: Mark) -> list[str]:
    problems = []
    truncated = len(entries) < mark.entries
    if truncated or _prefix_digest(text, entries, mark.entries) != mark.digest:
        problems.append(f"book changed at or before entry {mark.entries} during an agent run")
    problems.extend(
        f"{entry.id}: dispatcher entry written during an agent run"
        for entry in entries[mark.entries :]
        if entry.author == DISPATCHER
    )
    return problems


def run_problems(text: str, mark: Mark) -> list[str]:
    return _run_problems(text, parse_book(text).entries, mark)


def _standing_stop(stop_file: Path) -> Mark | None:
    try:
        return parse_mark(stop_file.read_text(encoding="utf-8").removesuffix("\n"))
    except FileNotFoundError:
        return None
    except (OSError, UnicodeDecodeError, UsageError) as error:
        raise UsageError(BAD_RUN_STOP) from error


def _stop_file(book: Path) -> Path:
    return book.parent / RUN_STOP_NAME


def standing_stop_lines(book: Path, text: str) -> list[str]:
    stop_file = _stop_file(book)
    mark = _standing_stop(stop_file)
    if mark is None:
        return []
    lines = run_problems(text, mark)
    if not lines:
        stop_file.unlink(missing_ok=True)
    return lines


def _replace_stop(stop_file: Path, mark: Mark) -> None:
    descriptor, temporary_name = tempfile.mkstemp(
        dir=stop_file.parent, prefix=f"{RUN_STOP_NAME}."
    )
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as kept:
            kept.write(f"{mark.token}\n")
        os.replace(temporary, stop_file)
    except OSError:
        temporary.unlink(missing_ok=True)
        raise


def _stop_run(stop_file: Path, mark: Mark, lines: list[str]) -> int:
    print("\n".join(lines))
    try:
        _replace_stop(stop_file, mark)
    except OSError as error:
        print(f"{RUN_STOP_NOT_KEPT}: {error}", file=sys.stderr)
    return EXIT_INVALID_BOOK


def _stop_mark(since: Mark | None, stop_requested: bool) -> Mark | None:
    if not stop_requested:
        return None
    if since is None:
        raise UsageError("--stop needs --since")
    return since


def check_book(
    text: str, roles: frozenset[str], matrix: Matrix, since: Mark | None
) -> list[str]:
    parsed = parse_book(text)
    known_ids = frozenset(entry.id for entry in parsed.entries)
    by_id = {entry.id: entry for entry in parsed.entries}
    announced = _announced_handoffs(parsed.entries)
    header = _find_header(text)
    problems = list(parsed.problems)
    clocks = _book_clocks(parsed.entries)
    for entry, clock in zip(parsed.entries, clocks, strict=True):
        problems.extend(_party_problems(entry, roles))
        problems.extend(_size_problems(entry))
        problems.extend(_field_problems(entry))
        problems.extend(_reference_problems(entry, known_ids))
        problems.extend(_waiting_order_problems(entry, by_id))
        problems.extend(_flow_problems(entry, clock, by_id, announced, matrix, header))
    problems.extend(_numbering_problems(parsed.entries))
    problems.extend(_resolution_problems(parsed.entries))
    problems.extend(_work_order_closure_problems(parsed.entries))
    problems.extend(_blocked_closure_problems(parsed.entries, clocks))
    if since is not None:
        problems.extend(_run_problems(text, parsed.entries, since))
    return problems


def _addressed(entry: Entry) -> str:
    if entry.assignee is None:
        raise ValueError(f"{entry.id} has no assignee")
    return f"{entry.id} → {_current_role(entry.assignee)} · {entry.title}"


def _open(entries: tuple[Entry, ...], kind: str, resolvers: dict[str, str]) -> list[Entry]:
    return [entry for entry in entries if entry.kind == kind and entry.id not in resolvers]


def _resume_hint(work_order: Entry, entries: tuple[Entry, ...], resolvers: dict[str, str]) -> str:
    answered = [
        entry
        for entry in entries
        if entry.kind == "Q"
        and entry.id in resolvers
        and work_order.id in _reference_tokens(entry.value_of("Blocks"))
    ]
    if not answered:
        return ""
    pairs = ", ".join(
        f"{question.id} answered by {resolvers[question.id]}" for question in answered
    )
    return f" · resume: {pairs}"


def _field_hint(work_order: Entry, key: str) -> str:
    value = next((field.value for field in work_order.fields if field.key == key), None)
    return "" if value is None else f" · {key.lower()} {value}"


def _waits_on_open_work(work_order: Entry, open_ids: frozenset[str]) -> bool:
    after = next((field.value for field in work_order.fields if field.key == "After"), "")
    return any(token in open_ids for token in _reference_tokens(after))


def next_action(entries: tuple[Entry, ...]) -> str:
    resolvers = _resolvers(entries)
    open_questions = _open(entries, "Q", resolvers)
    open_work_orders = _open(entries, "WO", resolvers)
    open_work_ids = frozenset(work_order.id for work_order in open_work_orders)
    blocked = {
        token
        for question in open_questions
        for token in _reference_tokens(question.value_of("Blocks"))
    }
    lines = [
        f"{_addressed(question)} · blocks {question.value_of('Blocks')}"
        for question in open_questions
    ] + [
        _addressed(work_order)
        + _field_hint(work_order, "Model")
        + _field_hint(work_order, "Effort")
        + _resume_hint(work_order, entries, resolvers)
        for work_order in open_work_orders
        if work_order.id not in blocked and not _waits_on_open_work(work_order, open_work_ids)
    ]
    return "\n".join(lines) if lines else IDLE


def _highest_numbers(entries: tuple[Entry, ...]) -> dict[str, int]:
    highest = {kind: 0 for kind in KINDS}
    for entry in entries:
        highest[entry.kind] = max(highest[entry.kind], entry.number)
    return highest


def next_ids(entries: tuple[Entry, ...]) -> str:
    highest = _highest_numbers(entries)
    return " ".join(f"{kind}-{highest[kind] + 1}" for kind in KINDS)


def _last_user_decision(entries: tuple[Entry, ...]) -> str:
    decisions = [entry for entry in entries if entry.kind == "DEC" and entry.value_of("By") == USER]
    if not decisions:
        return "no user decision yet"
    last = decisions[-1]
    return f"last user {last.id}: {last.value_of('Decision')}"


def book_status(entries: tuple[Entry, ...]) -> str:
    resolvers = _resolvers(entries)
    total = sum(1 for entry in entries if entry.kind == "WO")
    open_work_orders = len(_open(entries, "WO", resolvers))
    open_questions = len(_open(entries, "Q", resolvers))
    progress = (
        f"WO {total - open_work_orders}/{total} closed"
        f" · open {open_work_orders} WO, {open_questions} Q"
    )
    return f"{progress} · {_last_user_decision(entries)}"


def render_entry(
    kind: str,
    number: int,
    time: datetime,
    parties: tuple[str, str | None],
    title: str,
    fields: tuple[str, ...],
) -> str:
    author, assignee = parties
    addressed = f"{author} → {assignee}" if assignee else author
    header = f"{ENTRY_PREFIX}{kind}-{number} · {time.strftime(TIME_FORMAT)} · {addressed} · {title}"
    return "\n".join((header, *(f"- {field}" for field in fields)))


@dataclass(frozen=True)
class NumberedDraft:
    ids: tuple[str, ...]
    text: str


def _draft_header(line: str) -> re.Match[str]:
    match = DRAFT_HEADER_PATTERN.match(line)
    if match is None:
        raise UsageError(f"draft header '{line}': want {DRAFT_HEADER_SHAPE}")
    return match


def number_draft(draft: str, entries: tuple[Entry, ...], now: datetime) -> NumberedDraft:
    highest = _highest_numbers(entries)
    ids: dict[str, str] = {}
    lines: list[str] = []
    for line in draft.strip().splitlines() or [""]:
        if ids and not line.startswith(ENTRY_PREFIX):
            lines.append(line)
            continue
        header = _draft_header(line)
        label, kind = header["label"], header["kind"]
        if label in ids:
            raise UsageError(f"draft uses {label} twice")
        highest[kind] += 1
        ids[label] = f"{kind}-{highest[kind]}"
        lines.append(f"{ENTRY_PREFIX}{label} · {now.strftime(TIME_FORMAT)} · {header['rest']}")
    numbered = DRAFT_LABEL_PATTERN.sub(
        lambda found: ids.get(found[0], found[0]), "\n".join(lines)
    )
    return NumberedDraft(tuple(ids.values()), numbered)


def _separator_before_entry(text: str) -> str:
    if text.endswith("\n\n"):
        return ""
    if text.endswith("\n"):
        return "\n"
    return "\n\n"


def summary_lines(document: str) -> tuple[str, ...] | None:
    lines = document.splitlines()
    start = next(
        (index for index, line in enumerate(lines) if line.startswith(SUMMARY_HEADING)), None
    )
    if start is None:
        return None
    body: list[str] = []
    for line in lines[start + 1 :]:
        if line.startswith(SECTION_PREFIX):
            break
        if line.strip():
            body.append(line)
    return tuple(body)


def _entry_lines(lines: list[str], entries: tuple[Entry, ...], entry: Entry) -> list[str]:
    later = [other.line for other in entries if other.line > entry.line]
    end = min(later) - 1 if later else len(lines)
    return [line for line in lines[entry.line - 1 : end] if line.strip()]


def _read_targets(entry: Entry) -> tuple[str, ...]:
    read = next((field.value for field in entry.fields if field.key == "Read"), "")
    tokens = (token.strip().split(" ", 1)[0] for token in READ_SEPARATOR.split(read))
    return tuple(token for token in tokens if token)


def _document_summary(flow_dir: Path, name: str) -> tuple[list[str], list[str]]:
    path = flow_dir / name
    if not path.is_file():
        return [], [f"{name}: missing"]
    summary = summary_lines(path.read_text(encoding="utf-8"))
    if summary is None:
        return [], [f"{name}: no {SUMMARY_HEADING}"]
    return [f"{name}:", *summary], []


def _gate_expansion(
    lines: list[str], entries: tuple[Entry, ...], gate: Entry, flow_dir: Path
) -> tuple[list[str], list[str]]:
    by_id = {entry.id: entry for entry in entries}
    shown: list[str] = []
    problems: list[str] = []
    for target in _read_targets(gate):
        referenced = by_id.get(target)
        if referenced is not None and referenced.kind == "DEC":
            shown.append(f"{referenced.id}: {referenced.value_of('Decision')}")
        elif referenced is not None:
            shown.extend(_entry_lines(lines, entries, referenced))
        elif ID_PATTERN.match(target):
            problems.append(f"{target}: not in book")
        elif target.endswith(DOCUMENT_SUFFIX):
            summary, missing = _document_summary(flow_dir, target)
            shown.extend(summary)
            problems.extend(missing)
    return shown, problems


def show_entry(text: str, entry_id: str, flow_dir: Path) -> tuple[list[str], list[str]]:
    entries = parse_book(text).entries
    entry = next((candidate for candidate in entries if candidate.id == entry_id), None)
    if entry is None:
        raise UsageError(f"{entry_id} not in book")
    lines = text.splitlines()
    shown = _entry_lines(lines, entries, entry)
    if entry.kind != "WO" or entry.assignee != USER:
        return shown, []
    expansion, problems = _gate_expansion(lines, entries, entry, flow_dir)
    return shown + expansion, problems


def load_roles(charters: str) -> frozenset[str]:
    return frozenset(ROLE_HEADING_PATTERN.findall(charters))


def load_rules() -> tuple[frozenset[str], Matrix]:
    roles = load_roles(ROLES_PATH.read_text(encoding="utf-8"))
    rows, problems = parse_handoffs(HANDOFFS_PATH.read_text(encoding="utf-8"))
    problems += handoff_problems(rows, roles)
    if problems:
        raise UsageError("\n".join(f"{HANDOFFS_NAME}: {problem}" for problem in problems))
    return roles, build_matrix(rows, roles)


def packet_problems(
    name: str, text: str, roles: frozenset[str], bars: frozenset[str]
) -> list[str]:
    subject = f"{PACKETS_DIR_NAME}/{name}"
    owners = [
        f"{subject}: unknown owner {owner}"
        for owner in PACKET_OWNER_PATTERN.findall(text)
        if _current_role(owner) not in roles
    ]
    unknown_bars = [
        f"{subject}: unknown bar {bar}"
        for listed in PACKET_BARS_PATTERN.findall(text)
        for bar in (item.strip() for item in listed.split(","))
        if bar != NO_BARS and bar not in bars
    ]
    return owners + unknown_bars


def _packets_problems(flow_dir: Path, roles: frozenset[str]) -> list[str]:
    folder = flow_dir / PACKETS_DIR_NAME
    if not folder.is_dir():
        return []
    paths = sorted(folder.glob(f"*{DOCUMENT_SUFFIX}"))
    if len(paths) > PACKET_CAP:
        return [f"{PACKETS_DIR_NAME}: too many packets ({len(paths)} > {PACKET_CAP})"]
    bars = frozenset(path.stem for path in BARS_DIR.glob(f"*{DOCUMENT_SUFFIX}"))
    return [
        problem
        for path in paths
        for problem in packet_problems(path.name, path.read_text(encoding="utf-8"), roles, bars)
    ]


def checked_addition(text: str, entries: str) -> tuple[str, list[str]]:
    addition = _separator_before_entry(text) + entries + "\n"
    return addition, check_book(text + addition, *load_rules(), None)


def append_to_book(book: Path, addition: str) -> None:
    with book.open("a", encoding="utf-8") as handle:
        handle.write(addition)


def _add(args: argparse.Namespace, text: str, now: datetime) -> int:
    number = _highest_numbers(parse_book(text).entries)[args.kind] + 1
    parties = (args.author, args.assignee)
    entry = render_entry(args.kind, number, now, parties, args.title, tuple(args.fields))
    addition, problems = checked_addition(text, entry)
    if problems:
        print("\n".join(problems))
        return EXIT_INVALID_BOOK
    append_to_book(args.book, addition)
    print(f"{args.kind}-{number}")
    return EXIT_OK


def _append_directive(book: Path, source: str, answer: str, now: datetime) -> int:
    brief = book.parent / BRIEF_NAME
    if not brief.is_file():
        print(f"brief not found: {brief}", file=sys.stderr)
        return EXIT_USAGE
    text = brief.read_text(encoding="utf-8")
    separator = "" if not text or text.endswith("\n") else "\n"
    with brief.open("a", encoding="utf-8") as handle:
        handle.write(f"{separator}- {now.strftime(DATE_FORMAT)} · {source} · {answer}\n")
    print(VALID)
    return EXIT_OK


def _show(text: str, entry_id: str, flow_dir: Path) -> int:
    shown, problems = show_entry(text, entry_id, flow_dir)
    print("\n".join(shown + problems))
    return EXIT_INVALID_BOOK if problems else EXIT_OK


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="book.py")
    parser.set_defaults(since=None, mark=False, stop=False)
    commands = parser.add_subparsers(dest="command", required=True)
    check = commands.add_parser("check")
    check.add_argument("book", type=Path)
    check.add_argument("--since")
    check.add_argument("--stop", action="store_true")
    route = commands.add_parser("next")
    route.add_argument("book", type=Path)
    route.add_argument("--mark", action="store_true")
    for name in ("ids", "status"):
        commands.add_parser(name).add_argument("book", type=Path)
    show = commands.add_parser("show")
    show.add_argument("book", type=Path)
    show.add_argument("entry_id")
    add = commands.add_parser("add")
    add.add_argument("book", type=Path)
    add.add_argument("kind", choices=KINDS)
    add.add_argument("--author", required=True)
    add.add_argument("--to", dest="assignee")
    add.add_argument("--title", required=True)
    add.add_argument("--field", dest="fields", action="append", default=[])
    directive = commands.add_parser("directive")
    directive.add_argument("book", type=Path)
    directive.add_argument("source")
    directive.add_argument("answer")
    return parser


def local_now() -> datetime:
    return datetime.now().astimezone()


@contextmanager
def locked(book: Path) -> Iterator[None]:
    try:
        handle = book.open("rb")
    except FileNotFoundError as error:
        raise UsageError(f"book not found: {book}") from error
    with handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


def main(argv: list[str], now: Callable[[], datetime] = local_now) -> int:
    args = _parser().parse_args(argv)
    try:
        with locked(args.book):
            return _run(args, args.book.read_text(encoding="utf-8"), now)
    except UsageError as error:
        print(error, file=sys.stderr)
        return EXIT_USAGE


def _run(args: argparse.Namespace, text: str, now: Callable[[], datetime]) -> int:
    if args.command == "ids":
        print(next_ids(parse_book(text).entries))
        return EXIT_OK
    if args.command == "directive":
        return _append_directive(args.book, args.source, args.answer, now())
    since = None if args.since is None else parse_mark(args.since)
    stop_mark = _stop_mark(since, args.stop)
    if stop_mark is not None and (run_lines := run_problems(text, stop_mark)):
        return _stop_run(_stop_file(args.book), stop_mark, run_lines)
    stop_lines = standing_stop_lines(args.book, text)
    if stop_lines:
        print("\n".join(stop_lines))
        return EXIT_INVALID_BOOK
    if args.command == "add":
        return _add(args, text, now())
    roles, matrix = load_rules()
    problems = check_book(text, roles, matrix, since)
    if args.command == "check":
        problems += _packets_problems(args.book.parent, roles)
    if problems:
        print("\n".join(problems))
        return EXIT_INVALID_BOOK
    if args.command == "show":
        return _show(text, args.entry_id, args.book.parent)
    entries = parse_book(text).entries
    if args.command == "next":
        if args.mark:
            print(f"mark {_mark(text, entries).token}")
        print(next_action(entries))
    elif args.command == "status":
        print(book_status(entries))
    else:
        print(VALID)
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
