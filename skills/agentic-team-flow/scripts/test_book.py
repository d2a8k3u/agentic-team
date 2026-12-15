import hashlib
import io
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from datetime import UTC, datetime
from pathlib import Path
from unittest import mock

import book as book_script
from book import (
    RENAMED_ROLES,
    UsageError,
    book_status,
    build_matrix,
    check_book,
    handoff_problems,
    load_roles,
    main,
    next_action,
    next_ids,
    number_draft,
    parse_book,
    parse_handoffs,
    worktree_name,
)

SCRIPT_PATH = Path(__file__).resolve().parent / "book.py"
REFERENCES = SCRIPT_PATH.parent.parent / "references"
HANDOFFS_PATH = REFERENCES / "handoffs.md"
FIXED_NOW = datetime(2026, 10, 1, 13, 0, tzinfo=UTC)
PARALLEL_WRITERS = 6
ROLES = frozenset(
    {
        "research-lead",
        "researcher",
        "research-synthesizer",
        "product-analyst",
        "architect",
        "planner",
        "cto",
        "designer",
        "engineer",
        "qa-verifier",
        "code-reviewer",
        "security-reviewer",
        "performance-reviewer",
        "compliance-auditor",
        "tech-writer",
        "git-manager",
    }
)
MATRIX = build_matrix(parse_handoffs(HANDOFFS_PATH.read_text(encoding="utf-8"))[0], ROLES)

BOOK_HEADER = "# Book — export\nSlug s · Branch main · Base abc1234 · Started 2026-10-01\n"


def book(*entries: str) -> str:
    return BOOK_HEADER + "\n" + "\n\n".join(entries) + "\n"


WO_1 = (
    "## WO-1 · 2026-10-01 10:00 · dispatcher → researcher · Research export\n"
    "- Read: brief.md\n"
    "- Do: research.md\n"
    "- Done when: research.md has Facts"
)

DONE_1 = (
    "## DONE-1 · 2026-10-01 11:00 · researcher · Research done\n"
    "- Closes: WO-1\n"
    "- Result: research.md, rec B\n"
    "- Evidence: research.md §Facts 12 items\n"
    "- Next: none"
)


WO_2 = (
    "## WO-2 · 2026-10-01 11:00 · researcher → architect · Design export\n"
    "- Read: research.md §Facts\n"
    "- Do: technical-design.md\n"
    "- Done when: TD covers FR-1..3"
)

DONE_2 = (
    "## DONE-2 · 2026-10-01 11:50 · architect · TD written\n"
    "- Closes: WO-2\n"
    "- Result: technical-design.md\n"
    "- Evidence: TD §1-6\n"
    "- Next: WO-3"
)

WO_3_GATE = (
    "## WO-3 · 2026-10-01 11:51 · architect → user · Approve TD\n"
    "- Read: technical-design.md §Summary\n"
    "- Do: approve or amend\n"
    "- Done when: DEC answers WO-3"
)

DEC_1_APPROVAL = (
    "## DEC-1 · 2026-10-01 12:30 · dispatcher · TD approved\n"
    "- Decision: TD approved as written\n"
    "- Why: covers FR-1..3, risks accepted\n"
    "- By: user\n"
    "- Answers: WO-3"
)

WO_4 = (
    "## WO-4 · 2026-10-01 12:31 · dispatcher → architect · Plan export\n"
    "- Read: technical-design.md; DEC-1\n"
    "- Do: plan.md, owner + reviewers per task\n"
    "- Done when: every FR maps to a task"
)

PLANNING = (WO_1, DONE_1, WO_2, DONE_2, WO_3_GATE, DEC_1_APPROVAL, WO_4)

WO_5_PARALLEL = WO_4.replace("WO-4", "WO-5").replace("Plan export", "Export docs")

Q_1 = (
    "## Q-1 · 2026-10-01 12:40 · architect → user · Export rate limit key\n"
    "- Blocks: WO-4\n"
    "- Ask: limit per user or per account?\n"
    "- Options: A per user / B per account\n"
    "- Recommend: B, exports are account-level"
)

DEC_2_ANSWER = (
    "## DEC-2 · 2026-10-01 12:45 · dispatcher · Rate limit per account\n"
    "- Decision: 10 exports/hour per account\n"
    "- Why: exports are account-level\n"
    "- By: user\n"
    "- Answers: Q-1"
)

GATE_5 = (
    "## WO-5 · 2026-10-01 12:50 · architect → user · Approve design\n"
    "- Read: prd.md; DEC-1; Q-1\n"
    "- Do: approve → planner · amend → architect\n"
    "- Done when: DEC answers WO-5"
)


class CheckBookTest(unittest.TestCase):
    def test_reports_malformed_entry_header_with_its_line(self):
        text = book(WO_1, "## WO-2 researcher Research more")

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(problems, ["line 9: malformed header"])

    def test_reports_body_line_that_is_not_a_field(self):
        text = book(WO_1 + "\nI also looked at the old exporter.")

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(problems, ["line 8: WO-1 (dispatcher) body line is not '- Key: value'"])

    def test_reports_author_and_assignee_outside_roster(self):
        text = book(WO_1.replace("dispatcher → researcher", "oracle → wizard"))

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(
            problems,
            [
                "line 4: WO-1 (oracle) unknown author 'oracle'",
                "line 4: WO-1 (oracle) unknown assignee 'wizard'",
            ],
        )

    def test_requires_assignee_on_work_orders_and_forbids_it_on_results(self):
        text = book(
            WO_1.replace(" → researcher", ""),
            DONE_1.replace("researcher ·", "researcher → architect ·"),
        )

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(
            problems,
            [
                "line 4: WO-1 (dispatcher) WO needs an assignee",
                "line 9: DONE-1 (researcher) DONE takes no assignee",
            ],
        )

    def test_rejects_body_longer_than_its_kind_allows(self):
        text = book(WO_1 + "\n- Model: fable\n- Effort: high\n- After: none\n- Model: opus")

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(problems, ["line 4: WO-1 (dispatcher) body has 7 lines, cap 6"])

    def test_accepts_work_order_with_every_optional_field(self):
        text = book(WO_1 + "\n- Model: opus\n- Effort: high\n- After: none", DONE_1)

        self.assertEqual(check_book(text, ROLES, MATRIX, None), [])

    def test_rejects_effort_the_agent_runtime_does_not_know(self):
        text = book(WO_1 + "\n- Effort: extreme", DONE_1)

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(
            problems,
            ["line 8: WO-1 (dispatcher) Effort: extreme is not one of low, medium, high, xhigh, max"],
        )

    def test_after_must_name_existing_work_orders(self):
        text = book(WO_1 + "\n- After: WO-9, DONE-1", DONE_1)

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(
            problems,
            [
                "line 8: WO-1 (dispatcher) After: WO-9 not found",
                "line 8: WO-1 (dispatcher) After: DONE-1 is not WO",
            ],
        )

    def test_after_must_name_an_earlier_work_order(self):
        for waited in ("WO-1", "WO-2"):
            with self.subTest(waited=waited):
                text = book(WO_1 + f"\n- After: {waited}", DONE_1, WO_2)

                self.assertEqual(
                    check_book(text, ROLES, MATRIX, None),
                    [f"line 8: WO-1 (dispatcher) After: {waited} is not an earlier WO"],
                )

    def test_rejects_field_its_kind_does_not_define(self):
        text = book(WO_1 + "\n- Note: I also looked at the old exporter")

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(problems, ["line 8: WO-1 (dispatcher) unknown field 'Note' for WO"])

    def test_rejects_line_longer_than_line_cap(self):
        text = book(WO_1.replace("- Do: research.md", "- Do: " + "x" * 195))

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(problems, ["line 6: WO-1 (dispatcher) line has 201 chars, cap 200"])

    def test_reports_missing_required_field(self):
        text = book(WO_1, DONE_1.replace("- Evidence: research.md §Facts 12 items\n", ""))

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(problems, ["line 9: DONE-1 (researcher) missing field 'Evidence'"])

    def test_requires_sequential_ids_per_kind(self):
        text = book(WO_1, WO_2.replace("WO-2", "WO-3"))

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(problems, ["line 9: WO-3 (researcher) expected WO-2"])

    def test_reports_reference_to_missing_entry(self):
        text = book(WO_1, DONE_1.replace("Closes: WO-1", "Closes: WO-9"))

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(problems, ["line 10: DONE-1 (researcher) Closes: WO-9 not found"])

    def test_reports_reference_to_wrong_kind(self):
        text = book(WO_1, DONE_1.replace("Closes: WO-1", "Closes: DONE-1"))

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(problems, ["line 10: DONE-1 (researcher) Closes: DONE-1 is not WO"])

    def test_rejects_none_where_a_reference_is_required(self):
        text = book(WO_1, DONE_1.replace("Closes: WO-1", "Closes: none"))

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(problems, ["line 10: DONE-1 (researcher) Closes: none not allowed"])

    def test_reports_work_order_resolved_twice(self):
        second_close = DONE_1.replace("DONE-1", "DONE-2")
        text = book(WO_1, DONE_1, second_close)

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(problems, ["line 15: DONE-2 (researcher) WO-1 already resolved by DONE-1"])

    def test_dispatcher_decision_may_supersede_a_role_work_order(self):
        supersede = (
            "## DEC-1 · 2026-10-01 11:30 · dispatcher · WO-2 re-queued\n"
            "- Decision: WO-2 superseded, re-queued after amendments\n"
            "- Why: Qs changed its inputs\n"
            "- By: dispatcher\n"
            "- Answers: WO-2"
        )

        self.assertEqual(check_book(book(WO_1, DONE_1, WO_2, supersede), ROLES, MATRIX, None), [])

    def test_only_dispatcher_decisions_close_work_orders(self):
        role_decision = (
            "## DEC-1 · 2026-10-01 11:30 · architect · Use WAL\n"
            "- Decision: WAL mode\n"
            "- Why: concurrent readers\n"
            "- By: architect\n"
            "- Answers: WO-2"
        )
        text = book(WO_1, DONE_1, WO_2, role_decision)

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(
            problems,
            [
                "line 24: DEC-1 (architect) Answers: WO-2 — only dispatcher decisions close work orders"
            ],
        )

    def test_accepts_body_at_its_kind_cap(self):
        text = book(WO_1 + "\n- Model: fable", DONE_1)

        self.assertEqual(check_book(text, ROLES, MATRIX, None), [])

    def test_done_may_list_findings_outside_its_task(self):
        text = book(WO_1, DONE_1 + "\n- Out of scope: export.py:40 retries unbounded")

        self.assertEqual(check_book(text, ROLES, MATRIX, None), [])

    def test_accepts_role_names_from_before_the_agent_rename(self):
        old_names = sorted(RENAMED_ROLES)
        handed_to = old_names[1:] + old_names[:1]
        text = book(
            *(
                f"## WO-{number} · 2026-10-01 10:{number:02d} · {author} → {assignee}"
                f" · Task {number}\n"
                "- Read: plan.md\n"
                "- Do: task\n"
                "- Done when: task done"
                for number, (author, assignee) in enumerate(
                    zip(old_names, handed_to, strict=True), start=1
                )
            )
        )

        self.assertEqual(check_book(text, ROLES, MATRIX, None), [])


def under_flow_rules(entry: str) -> str:
    return entry.replace("2026-10-01", "2026-11-19")


FLOW_WO_1 = under_flow_rules(WO_1)
FLOW_DONE_1 = under_flow_rules(DONE_1.replace("Next: none", "Next: WO-2"))
FLOW_WO_2 = under_flow_rules(WO_2)
FLOW = (
    FLOW_WO_1,
    FLOW_DONE_1,
    FLOW_WO_2,
    under_flow_rules(DONE_2),
    under_flow_rules(WO_3_GATE),
    under_flow_rules(DEC_1_APPROVAL),
)


class FlowRulesTest(unittest.TestCase):
    def test_accepts_handoffs_through_done_and_gate_closed_by_user(self):
        self.assertEqual(check_book(book(*FLOW), ROLES, MATRIX, None), [])

    def test_done_closes_only_work_order_assigned_to_its_author(self):
        dispatcher_done = under_flow_rules(DONE_1.replace("researcher ·", "dispatcher ·"))

        problems = check_book(book(FLOW_WO_1, dispatcher_done), ROLES, MATRIX, None)

        self.assertEqual(
            problems,
            [
                (
                    "line 10: DONE-1 (dispatcher) Closes: WO-1 is assigned to researcher;"
                    " close only your own work order"
                )
            ],
        )

    def test_judges_entries_from_the_cutover_and_leaves_history_alone(self):
        dispatcher_done = DONE_1.replace("researcher ·", "dispatcher ·")
        cases = (("2026-11-18 23:59", 0), ("2026-11-19 00:00", 1))
        for time, problem_count in cases:
            with self.subTest(time=time):
                text = book(WO_1, dispatcher_done.replace("2026-10-01 11:00", time))

                self.assertEqual(len(check_book(text, ROLES, MATRIX, None)), problem_count)

    def test_decision_is_recorded_only_by_whoever_made_it(self):
        cases = (
            ("architect", "architect", []),
            ("architect", "user", ["By: user; only the dispatcher records user decisions"]),
            ("architect", "researcher", ["By: researcher; a role decides only as itself"]),
            (
                "dispatcher",
                "architect",
                ["By: architect; dispatcher decisions are By: dispatcher or By: user"],
            ),
        )
        for author, by, messages in cases:
            with self.subTest(author=author, by=by):
                decision = (
                    f"## DEC-1 · 2026-11-19 10:00 · {author} · Export format\n"
                    "- Decision: CSV\n"
                    "- Why: spreadsheet users\n"
                    f"- By: {by}\n"
                    "- Answers: none"
                )

                problems = check_book(book(FLOW_WO_1, decision), ROLES, MATRIX, None)

                self.assertEqual(
                    problems, [f"line 12: DEC-1 ({author}) {message}" for message in messages]
                )

    def test_only_user_decision_closes_a_gate(self):
        self_approval = under_flow_rules(DEC_1_APPROVAL.replace("By: user", "By: dispatcher"))

        problems = check_book(book(*FLOW[:-1], self_approval), ROLES, MATRIX, None)

        self.assertEqual(
            problems,
            ["line 35: DEC-1 (dispatcher) Answers: WO-3 is a gate; only By: user closes it"],
        )

    def test_only_gate_owners_open_a_gate(self):
        researcher_gate = FLOW_WO_2.replace("researcher → architect", "researcher → user")

        problems = check_book(book(FLOW_WO_1, FLOW_DONE_1, researcher_gate), ROLES, MATRIX, None)

        self.assertEqual(
            problems,
            ["line 15: WO-2 (researcher) only architect, planner or tech-writer open a gate"],
        )

    def test_role_work_order_is_named_in_next_of_its_authors_done(self):
        unannounced = under_flow_rules(DONE_1)

        problems = check_book(book(FLOW_WO_1, unannounced, FLOW_WO_2), ROLES, MATRIX, None)

        self.assertEqual(
            problems,
            [
                (
                    "line 15: WO-2 (researcher) not named in Next of any researcher DONE;"
                    " hand off through your DONE"
                )
            ],
        )

    def test_done_next_names_only_work_orders_its_author_wrote(self):
        dispatcher_work_order = FLOW_WO_2.replace("researcher →", "dispatcher →")

        text = book(FLOW_WO_1, dispatcher_work_order, FLOW_DONE_1)

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(
            problems,
            [
                (
                    "line 18: DONE-1 (researcher) Next: WO-2 was written by dispatcher;"
                    " Next names only work orders you wrote"
                )
            ],
        )


FLOW_PLANNING = (*FLOW, under_flow_rules(WO_4))
FLOW_Q_1 = under_flow_rules(Q_1)


def answer_to_question(author: str, by: str) -> str:
    return (
        under_flow_rules(DEC_2_ANSWER)
        .replace("· dispatcher ·", f"· {author} ·")
        .replace("By: user", f"By: {by}")
    )


class UserAnswerTest(unittest.TestCase):
    def test_role_decision_cannot_answer_question_to_user(self):
        text = book(*FLOW_PLANNING, FLOW_Q_1, answer_to_question("researcher", "researcher"))

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(
            problems,
            [
                (
                    "line 52: DEC-2 (researcher) Answers: Q-1 is addressed to user;"
                    " only By: user answers it"
                )
            ],
        )

    def test_dispatcher_own_decision_cannot_answer_question_to_user(self):
        text = book(*FLOW_PLANNING, FLOW_Q_1, answer_to_question("dispatcher", "dispatcher"))

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(
            problems,
            [
                (
                    "line 52: DEC-2 (dispatcher) Answers: Q-1 is addressed to user;"
                    " only By: user answers it"
                )
            ],
        )

    def test_user_decision_answers_question_to_user(self):
        text = book(*FLOW_PLANNING, FLOW_Q_1, answer_to_question("dispatcher", "user"))

        self.assertEqual(check_book(text, ROLES, MATRIX, None), [])

    def test_role_decision_answers_question_to_a_role(self):
        question_to_role = FLOW_Q_1.replace("architect → user", "architect → researcher")
        text = book(*FLOW_PLANNING, question_to_role, answer_to_question("researcher", "researcher"))

        self.assertEqual(check_book(text, ROLES, MATRIX, None), [])


OPEN_GATE = FLOW[:5]
BACK_DATED_GATE_CLOSE = (
    "## DONE-3 · 2026-01-01 09:00 · architect · TD approved\n"
    "- Closes: WO-3\n"
    "- Result: TD approved\n"
    "- Evidence: approval given in chat\n"
    "- Next: none"
)
BACK_DATED_USER_DECISION = (
    "## DEC-1 · 2026-01-01 09:00 · architect · TD approved\n"
    "- Decision: TD approved as written\n"
    "- Why: approval given in chat\n"
    "- By: user\n"
    "- Answers: none"
)


class BookClockTest(unittest.TestCase):
    def test_back_dated_role_done_closing_gate_is_judged(self):
        text = book(*OPEN_GATE, BACK_DATED_GATE_CLOSE)

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(
            problems,
            [
                (
                    "line 32: DONE-3 (architect) Closes: WO-3 is assigned to user;"
                    " close only your own work order"
                )
            ],
        )

    def test_back_dated_role_user_decision_is_judged(self):
        text = book(*OPEN_GATE, BACK_DATED_USER_DECISION)

        problems = check_book(text, ROLES, MATRIX, None)

        self.assertEqual(
            problems,
            ["line 34: DEC-1 (architect) By: user; only the dispatcher records user decisions"],
        )

    def test_history_before_cutover_stays_exempt(self):
        text = book(*PLANNING[:5], BACK_DATED_GATE_CLOSE, BACK_DATED_USER_DECISION)

        self.assertEqual(check_book(text, ROLES, MATRIX, None), [])


def next_of(text: str) -> str:
    return next_action(parse_book(text).entries)


class NextActionTest(unittest.TestCase):
    def test_names_first_open_work_order_and_its_assignee(self):
        self.assertEqual(next_of(book(WO_1)), "WO-1 → researcher · Research export")

    def test_routes_role_name_from_before_the_agent_rename_to_its_agent(self):
        for old_name, role in RENAMED_ROLES.items():
            with self.subTest(old_name=old_name):
                text = book(WO_1.replace("→ researcher", f"→ {old_name}"))

                self.assertEqual(next_of(text), f"WO-1 → {role} · Research export")
                self.assertIn(role, ROLES)

    def test_skips_work_orders_closed_by_done_or_decision(self):
        self.assertEqual(next_of(book(*PLANNING)), "WO-4 → architect · Plan export")

    def test_open_question_comes_before_any_work_order(self):
        text = book(*PLANNING, Q_1)

        self.assertEqual(next_of(text), "Q-1 → user · Export rate limit key · blocks WO-4")

    def test_answered_question_marks_its_work_order_for_resume(self):
        text = book(*PLANNING, Q_1, DEC_2_ANSWER)

        self.assertEqual(
            next_of(text),
            "WO-4 → architect · Plan export · resume: Q-1 answered by DEC-2",
        )

    def test_resume_names_every_answered_question_of_the_work_order(self):
        second_question = Q_1.replace("Q-1", "Q-2").replace("Export rate limit key", "Retry cap")
        second_answer = (
            DEC_2_ANSWER.replace("DEC-2", "DEC-3")
            .replace("Answers: Q-1", "Answers: Q-2")
            .replace("Rate limit per account", "Retry cap 3")
        )
        text = book(*PLANNING, Q_1, second_question, DEC_2_ANSWER, second_answer)

        self.assertEqual(
            next_of(text),
            "WO-4 → architect · Plan export · resume: Q-1 answered by DEC-2, Q-2 answered by DEC-3",
        )

    def test_next_prints_model_before_resume(self):
        text = book(*PLANNING[:-1], WO_4 + "\n- Model: fable", Q_1, DEC_2_ANSWER)

        self.assertEqual(
            next_of(text),
            "WO-4 → architect · Plan export · model fable · resume: Q-1 answered by DEC-2",
        )

    def test_next_prints_effort_after_model(self):
        text = book(*PLANNING[:-1], WO_4 + "\n- Model: opus\n- Effort: high")

        self.assertEqual(next_of(text), "WO-4 → architect · Plan export · model opus · effort high")

    def test_work_order_waits_until_every_work_order_it_runs_after_is_closed(self):
        waiting = WO_5_PARALLEL + "\n- After: WO-4, WO-6"
        sibling = WO_4.replace("WO-4", "WO-6").replace("Plan export", "Export rates")
        closes_4 = DONE_2.replace("DONE-2", "DONE-3").replace("WO-2", "WO-4").replace(
            "Next: WO-3", "Next: none"
        )
        closes_6 = closes_4.replace("DONE-3", "DONE-4").replace("WO-4", "WO-6")
        cases = (
            ("both open", (), "WO-4 → architect · Plan export\nWO-6 → architect · Export rates"),
            ("one closed", (closes_4,), "WO-6 → architect · Export rates"),
            ("all closed", (closes_4, closes_6), "WO-5 → architect · Export docs"),
        )
        for name, closures, expected in cases:
            with self.subTest(name):
                text = book(*PLANNING, waiting, sibling, *closures)

                self.assertEqual(next_of(text), expected)

    def test_lists_every_open_work_order_one_per_line(self):
        text = book(*PLANNING, WO_5_PARALLEL)

        self.assertEqual(
            next_of(text),
            "WO-4 → architect · Plan export\nWO-5 → architect · Export docs",
        )

    def test_open_question_hides_only_the_work_order_it_blocks(self):
        text = book(*PLANNING, WO_5_PARALLEL, Q_1)

        self.assertEqual(
            next_of(text),
            "Q-1 → user · Export rate limit key · blocks WO-4\nWO-5 → architect · Export docs",
        )

    def test_lists_every_open_question(self):
        second_question = Q_1.replace("Q-1", "Q-2").replace("Export rate limit key", "Retry cap")
        text = book(*PLANNING, Q_1, second_question)

        self.assertEqual(
            next_of(text),
            "Q-1 → user · Export rate limit key · blocks WO-4\n"
            "Q-2 → user · Retry cap · blocks WO-4",
        )

    def test_reports_idle_when_nothing_is_open(self):
        text = book(WO_1, DONE_1)

        self.assertEqual(next_of(text), "idle")


class NextIdsTest(unittest.TestCase):
    def test_names_next_free_id_of_every_kind(self):
        entries = parse_book(book(*PLANNING, Q_1)).entries

        self.assertEqual(next_ids(entries), "WO-5 Q-2 DEC-2 DONE-3")


class NumberDraftTest(unittest.TestCase):
    def test_gives_each_label_the_next_number_everywhere_and_stamps_the_time(self) -> None:
        draft = (
            "\n## DONE-a · git-manager · Wave open\n"
            "- Next: WO-a, WO-b\n\n"
            "## WO-a · git-manager → engineer · Task 1\n"
            "- Do: impl · Project /repo/cm-flow-s-WO-a-wt · branch flow/WO-a\n\n"
            "## WO-b · git-manager → engineer · Task 2\n"
            "- Do: impl like WO-and WO-c after WO-a\n"
        )

        numbered = number_draft(draft, parse_book(book(*PLANNING)).entries, FIXED_NOW)

        self.assertEqual(numbered.ids, ("DONE-3", "WO-5", "WO-6"))
        self.assertEqual(
            numbered.text,
            "## DONE-3 · 2026-10-01 13:00 · git-manager · Wave open\n"
            "- Next: WO-5, WO-6\n\n"
            "## WO-5 · 2026-10-01 13:00 · git-manager → engineer · Task 1\n"
            "- Do: impl · Project /repo/cm-flow-s-WO-5-wt · branch flow/WO-5\n\n"
            "## WO-6 · 2026-10-01 13:00 · git-manager → engineer · Task 2\n"
            "- Do: impl like WO-and WO-c after WO-5",
        )

    def test_rejects_a_draft_the_script_cannot_number(self) -> None:
        shape = "want '## WO-a · {author}[ → {assignee}] · {title}'"
        cases = (
            ("empty", "\n", f"draft header '': {shape}"),
            ("numbered by hand", "## WO-5 · cto · T", f"draft header '## WO-5 · cto · T': {shape}"),
            (
                "time by hand",
                "## DONE-a · 2026-10-01 13:00 · cto · T",
                f"draft header '## DONE-a · 2026-10-01 13:00 · cto · T': {shape}",
            ),
            (
                "line before the first header",
                "- Next: none\n## DEC-a · cto · T",
                f"draft header '- Next: none': {shape}",
            ),
            (
                "label used twice",
                "## DEC-a · cto · T\n## DEC-a · cto · U",
                "draft uses DEC-a twice",
            ),
        )
        for name, draft, message in cases:
            with self.subTest(name):
                with self.assertRaises(UsageError) as raised:
                    number_draft(draft, (), FIXED_NOW)
                self.assertEqual(str(raised.exception), message)


class BookStatusTest(unittest.TestCase):
    def test_counts_work_orders_and_open_questions_and_names_last_user_decision(self):
        entries = parse_book(book(*PLANNING, WO_5_PARALLEL, Q_1, DEC_2_ANSWER)).entries

        self.assertEqual(
            book_status(entries),
            "WO 3/5 closed · open 2 WO, 0 Q · last user DEC-2: 10 exports/hour per account",
        )


class LoadRolesTest(unittest.TestCase):
    def test_takes_role_names_from_charter_headings_only(self):
        charters = (
            "# Role Charters\n\nIntro.\n\n## researcher\n\nMission: facts.\n\n"
            "## qa-verifier\n\nMission: gate.\n### Not a role\n"
        )

        self.assertEqual(load_roles(charters), frozenset({"researcher", "qa-verifier"}))


class CommandLineCase(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.book_path = Path(self.directory.name) / "book.md"

    def run_cli(self, *args: str) -> tuple[int, str, str]:
        out, err = io.StringIO(), io.StringIO()
        with redirect_stdout(out), redirect_stderr(err):
            code = main(list(args), now=lambda: FIXED_NOW)
        return code, out.getvalue(), err.getvalue()


class CommandLineTest(CommandLineCase):
    def test_next_refuses_to_route_from_an_invalid_book(self):
        self.book_path.write_text(book(WO_1.replace("- Do: research.md\n", "")))

        code, out, _ = self.run_cli("next", str(self.book_path))

        self.assertEqual((code, out), (1, "line 4: WO-1 (dispatcher) missing field 'Do'\n"))

    def test_next_prints_the_next_action_for_a_valid_book(self):
        self.book_path.write_text(book(*PLANNING))

        code, out, _ = self.run_cli("next", str(self.book_path))

        self.assertEqual((code, out), (0, "WO-4 → architect · Plan export\n"))

    def test_next_mark_prints_mark_line_first(self):
        text = book(*PLANNING)
        self.book_path.write_text(text)

        code, out, _ = self.run_cli("next", str(self.book_path), "--mark")

        digest = hashlib.sha256(text.rstrip("\n").encode("utf-8")).hexdigest()[:16]
        self.assertEqual((code, out), (0, f"mark 7:{digest}\nWO-4 → architect · Plan export\n"))

    def test_bad_since_token_is_usage_error(self):
        self.book_path.write_text(book(*PLANNING))
        tokens = (
            "7",
            "7:XYZ",
            "-1:0123456789abcdef",
            "7:0123456789abcde",
            "7:0123456789abcdef0",
            "9" * 5000 + ":0123456789abcdef",
        )
        for token in tokens:
            with self.subTest(token=token):
                self.assertEqual(
                    self.run_cli("check", str(self.book_path), f"--since={token}"),
                    (2, "", f"bad --since token {token}: want N:16-hex\n"),
                )

    def test_check_confirms_a_valid_book(self):
        self.book_path.write_text(book(*PLANNING))

        self.assertEqual(self.run_cli("check", str(self.book_path))[:2], (0, "ok\n"))

    def test_check_reports_packet_owner_and_bars_outside_roster_and_bars(self):
        packets = self.book_path.parent / "packets"
        packets.mkdir()
        (packets / "task-1.md").write_text("# Task 1\n- Owner: nobody\n- Bars: none\n")
        (packets / "task-2.md").write_text("# Task 2\nOwner: engineer\nBars: python, cobol\n")
        (packets / "task-3.md").write_text("# Task 3\n- Owner: analyst\n- Bars: none\n")
        self.book_path.write_text(book(*PLANNING))

        self.assertEqual(
            self.run_cli("check", str(self.book_path))[:2],
            (1, "packets/task-1.md: unknown owner nobody\npackets/task-2.md: unknown bar cobol\n"),
        )

    def test_check_refuses_more_packets_than_the_cap(self):
        packets = self.book_path.parent / "packets"
        packets.mkdir()
        for number in range(1, 66):
            (packets / f"task-{number}.md").write_text("- Owner: engineer\n- Bars: none\n")
        self.book_path.write_text(book(*PLANNING))

        self.assertEqual(
            self.run_cli("check", str(self.book_path))[:2],
            (1, "packets: too many packets (65 > 64)\n"),
        )

    def test_broken_matrix_is_plugin_defect(self):
        handover_row = "| user | approve | handover gate | — | none | — |"
        broken = Path(self.directory.name) / "handoffs.md"
        broken.write_text(
            HANDOFFS_PATH.read_text(encoding="utf-8").replace(handover_row, handover_row[:-4]),
            encoding="utf-8",
        )
        self.book_path.write_text(book(*PLANNING))

        with mock.patch.object(book_script, "HANDOFFS_PATH", broken):
            result = self.run_cli("check", str(self.book_path))

        self.assertEqual(result, (2, "", "handoffs.md: line 33: wrong cell count 5\n"))

    def test_ids_works_while_an_agent_is_mid_write(self):
        self.book_path.write_text(book(WO_1, DONE_1.replace("Next: none", "Next: WO-2")))

        self.assertEqual(
            self.run_cli("ids", str(self.book_path))[:2], (0, "WO-2 Q-1 DEC-1 DONE-2\n")
        )

    def test_show_expands_a_gate_into_summaries_decisions_and_questions(self):
        (self.book_path.parent / "prd.md").write_text(
            "# PRD\n\n## Summary\n\nFR-1 export CSV\nFR-2 rate limit\n\n## Stories\nUS-1 long\n"
        )
        self.book_path.write_text(book(*PLANNING, GATE_5, Q_1))

        code, out, _ = self.run_cli("show", str(self.book_path), "WO-5")

        expansion = "prd.md:\nFR-1 export CSV\nFR-2 rate limit\nDEC-1: TD approved as written\n"
        self.assertEqual((code, out), (0, GATE_5 + "\n" + expansion + Q_1 + "\n"))

    def test_show_names_gate_references_it_cannot_show(self):
        (self.book_path.parent / "plan.md").write_text("# Plan\n## Tasks\n- Task 1\n")
        gate = GATE_5.replace("prd.md; DEC-1; Q-1", "plan.md, td.md; DEC-9")
        self.book_path.write_text(book(*PLANNING, gate))

        code, out, _ = self.run_cli("show", str(self.book_path), "WO-5")

        problems = "plan.md: no ## Summary\ntd.md: missing\nDEC-9: not in book\n"
        self.assertEqual((code, out), (1, gate + "\n" + problems))

    def test_show_rejects_an_id_the_book_does_not_have(self):
        self.book_path.write_text(book(*PLANNING))

        self.assertEqual(
            self.run_cli("show", str(self.book_path), "WO-9"), (2, "", "WO-9 not in book\n")
        )

    def test_add_appends_entry_with_next_id_and_current_time(self):
        self.book_path.write_text(book(*PLANNING))

        code, out, _ = self.run_cli(
            "add",
            str(self.book_path),
            "WO",
            "--author",
            "dispatcher",
            "--to",
            "architect",
            "--title",
            "Export docs",
            "--field",
            "Read: technical-design.md",
            "--field",
            "Do: docs",
            "--field",
            "Done when: README covers export",
        )

        added = (
            "## WO-5 · 2026-10-01 13:00 · dispatcher → architect · Export docs\n"
            "- Read: technical-design.md\n"
            "- Do: docs\n"
            "- Done when: README covers export"
        )
        self.assertEqual(
            (code, out, self.book_path.read_text()), (0, "WO-5\n", book(*PLANNING, added))
        )

    def test_add_leaves_book_untouched_when_the_entry_is_invalid(self):
        original = book(*PLANNING)
        self.book_path.write_text(original)

        code, out, _ = self.run_cli(
            "add",
            str(self.book_path),
            "DEC",
            "--author",
            "dispatcher",
            "--title",
            "Baseline",
            "--field",
            "Decision: baseline none",
        )

        self.assertEqual((code, self.book_path.read_text()), (1, original))
        self.assertIn("DEC-2 (dispatcher) missing field 'Why'", out)

    def test_parallel_adds_each_get_their_own_number(self) -> None:
        self.book_path.write_text(book(*PLANNING))
        decision = (
            *("--author", "cto", "--title", "Parallel"),
            *("--field", "Decision: x", "--field", "Why: y"),
            *("--field", "By: cto", "--field", "Answers: none"),
        )

        writers = [
            subprocess.Popen(
                [sys.executable, str(SCRIPT_PATH), "add", str(self.book_path), "DEC", *decision],
                stdout=subprocess.PIPE,
                text=True,
            )
            for _ in range(PARALLEL_WRITERS)
        ]
        printed = {writer.communicate()[0] for writer in writers}

        self.assertEqual(printed, {f"DEC-{number}\n" for number in range(2, 2 + PARALLEL_WRITERS)})
        self.assertEqual(self.run_cli("check", str(self.book_path))[:2], (0, "ok\n"))

    def test_directive_appends_the_answer_verbatim_to_the_brief(self):
        brief = self.book_path.parent / "brief.md"
        brief_text = (
            "# Brief — export\n## Request (2026-10-01, verbatim)\nExport CSV\n"
            "## User directives (appended verbatim: {date} · {Q or WO id} · {answer})\n\n"
            "- 2026-10-01 · intake · one plan\n"
        )
        brief.write_text(brief_text)
        self.book_path.write_text(book(*PLANNING))

        code, out, _ = self.run_cli("directive", str(self.book_path), "Q-1", "B, per workspace")

        self.assertEqual(
            (code, out, brief.read_text()),
            (0, "ok\n", brief_text + "- 2026-10-01 · Q-1 · B, per workspace\n"),
        )

    def test_missing_book_is_a_usage_error_not_a_crash(self):
        code, out, err = self.run_cli("next", str(self.book_path))

        self.assertEqual((code, out, err), (2, "", f"book not found: {self.book_path}\n"))

    def test_runs_as_a_script(self) -> None:
        self.book_path.write_text(book(*PLANNING))

        result = subprocess.run(
            [sys.executable, str(SCRIPT_PATH), "next", str(self.book_path)],
            capture_output=True,
            text=True,
            check=False,
        )

        self.assertEqual(
            (result.returncode, result.stdout), (0, "WO-4 → architect · Plan export\n")
        )


DONE_3_PLAN = (
    "## DONE-3 · 2026-10-01 12:50 · architect · Plan written\n"
    "- Closes: WO-4\n"
    "- Result: plan.md\n"
    "- Evidence: plan.md §Tasks 6 items\n"
    "- Next: WO-5"
)

WO_5_HANDOFF = (
    "## WO-5 · 2026-10-01 12:51 · architect → researcher · Verify plan facts\n"
    "- Read: plan.md §Tasks\n"
    "- Do: verify the facts each task builds on\n"
    "- Done when: every fact has path:line"
)


class RunMarkTest(CommandLineCase):
    def check_since_mark(self, marked: str, current: str) -> tuple[int, str]:
        self.book_path.write_text(marked)
        _, routed, _ = self.run_cli("next", str(self.book_path), "--mark")
        mark = routed.splitlines()[0].removeprefix("mark ")
        self.book_path.write_text(current)
        return self.run_cli("check", str(self.book_path), f"--since={mark}")[:2]

    def test_role_entries_after_mark_pass(self):
        current = book(*PLANNING, DONE_3_PLAN, WO_5_HANDOFF)

        self.assertEqual(self.check_since_mark(book(*PLANNING), current), (0, "ok\n"))

    def test_minute_inversion_from_parallel_agents_passes(self):
        earlier_handoff = under_flow_rules(WO_5_HANDOFF).replace("12:51", "12:49")
        current = book(*FLOW_PLANNING, under_flow_rules(DONE_3_PLAN), earlier_handoff)

        self.assertEqual(self.check_since_mark(book(*FLOW_PLANNING), current), (0, "ok\n"))

    def test_dispatcher_entry_after_mark_is_flagged(self):
        result = self.check_since_mark(book(*PLANNING[:5]), book(*PLANNING[:6]))

        self.assertEqual(result, (1, "DEC-1: dispatcher entry written during an agent run\n"))

    def test_dispatcher_entry_before_mark_passes(self):
        result = self.check_since_mark(book(*PLANNING[:6]), book(*PLANNING[:6]))

        self.assertEqual(result, (0, "ok\n"))

    def test_edited_entry_before_mark_is_flagged(self):
        edited = book(*PLANNING).replace("Answers: WO-3", "Answers: none")

        result = self.check_since_mark(book(*PLANNING), edited)

        self.assertEqual(result, (1, "book changed at or before entry 7 during an agent run\n"))

    def test_inserted_or_removed_entry_before_mark_is_flagged(self):
        marked = book(*PLANNING, DONE_3_PLAN, WO_5_HANDOFF)
        cases = (
            ("inserted", book(*PLANNING, Q_1, DONE_3_PLAN, WO_5_HANDOFF)),
            ("truncated", book(*PLANNING)),
        )
        for change, current in cases:
            with self.subTest(change=change):
                self.assertEqual(
                    self.check_since_mark(marked, current),
                    (1, "book changed at or before entry 9 during an agent run\n"),
                )


FORGED_APPROVAL_LINES = (
    "DEC-1: dispatcher entry written during an agent run\n"
    "WO-4: dispatcher entry written during an agent run\n"
)
BAD_RUN_STOP = (2, "", "bad run-stop token\n")
MALFORMED_RUN_STOP = "garbage\n"
FLAGGING_RUN_STOP = "7:0000000000000000\n"
DECOY = "decoy\n"
BLOCKING_OPEN_BUDGET_SECONDS = 5
GATE_AWAITING_USER = PLANNING[:5]


class RunStopTest(CommandLineCase):
    def setUp(self):
        super().setUp()
        self.flow_dir = self.book_path.parent
        self.stop_path = self.book_path.with_name("run-stop")
        self.decoy_path = self.book_path.with_name("decoy")
        self.book_path.write_text(book(*GATE_AWAITING_USER))
        _, self.routed_at_gate, _ = self.run_cli("next", str(self.book_path), "--mark")
        self.mark = self.routed_at_gate.splitlines()[0].removeprefix("mark ")

    def forge_gate_approval(self) -> None:
        self.book_path.write_text(book(*PLANNING))

    def check_as_main(self, mark: str) -> tuple[int, str]:
        return self.run_cli("check", str(self.book_path), f"--since={mark}", "--stop")[:2]

    def run_bounded(self, *args: str) -> tuple[int, str, str]:
        finished = subprocess.run(
            [sys.executable, str(SCRIPT_PATH), *args],
            capture_output=True,
            text=True,
            check=False,
            timeout=BLOCKING_OPEN_BUDGET_SECONDS,
        )
        return finished.returncode, finished.stdout, finished.stderr

    def flow_dir_names(self) -> list[str]:
        paths = self.flow_dir.rglob("*")
        return sorted(str(path.relative_to(self.flow_dir)) for path in paths)

    def plant_symlink_to_decoy(self) -> None:
        self.stop_path.symlink_to(self.decoy_path)

    def stop_as_main(self) -> None:
        self.forge_gate_approval()
        self.check_as_main(self.mark)

    def test_run_stop_survives_relaunch_and_resume(self):
        self.forge_gate_approval()

        self.assertEqual(self.check_as_main(self.mark), (1, FORGED_APPROVAL_LINES))
        forged = self.book_path.read_bytes()
        later_commands = (
            ("next", str(self.book_path), "--mark"),
            ("next", str(self.book_path)),
            ("check", str(self.book_path)),
            ("status", str(self.book_path)),
            ("show", str(self.book_path), "WO-3"),
            (
                "add",
                str(self.book_path),
                "DONE",
                "--author=architect",
                "--title=Plan written",
                "--field=Closes: WO-4",
                "--field=Result: plan.md",
                "--field=Evidence: plan.md §Tasks",
                "--field=Next: none",
            ),
        )
        for command in later_commands:
            with self.subTest(command=command[0], arguments=command[2:]):
                self.assertEqual(self.run_cli(*command)[:2], (1, FORGED_APPROVAL_LINES))
        self.assertEqual(self.book_path.read_bytes(), forged)
        self.assertEqual(self.stop_path.read_text(), f"{self.mark}\n")

    def test_run_stop_lifts_on_repair(self):
        self.stop_as_main()
        stood = self.stop_path.exists()
        self.book_path.write_text(book(*GATE_AWAITING_USER))

        routed = self.run_cli("next", str(self.book_path), "--mark")[:2]

        self.assertEqual(routed, (0, self.routed_at_gate))
        self.assertEqual((stood, self.stop_path.exists()), (True, False))

    def test_run_stop_only_from_main_flag(self):
        self.assertEqual(self.check_as_main(self.mark), (0, "ok\n"))
        self.assertFalse(self.stop_path.exists())
        self.forge_gate_approval()

        agent_check = self.run_cli("check", str(self.book_path), f"--since={self.mark}")[:2]

        self.assertEqual(agent_check, (1, FORGED_APPROVAL_LINES))
        self.assertFalse(self.stop_path.exists())

    def test_planted_run_stop_never_hides_the_run_mark(self):
        book_argument = str(self.book_path)
        cases = (
            ("malformed token", lambda: self.stop_path.write_text(MALFORMED_RUN_STOP)),
            ("flagging token", lambda: self.stop_path.write_text(FLAGGING_RUN_STOP)),
            ("symlink to a decoy", self.plant_symlink_to_decoy),
            ("fifo", lambda: os.mkfifo(self.stop_path)),
        )
        for planted, plant in cases:
            with self.subTest(planted=planted):
                self.stop_path.unlink(missing_ok=True)
                self.decoy_path.write_text(DECOY)
                self.forge_gate_approval()
                plant()
                names_when_planted = self.flow_dir_names()

                checked = self.run_bounded(
                    "check", book_argument, f"--since={self.mark}", "--stop"
                )

                self.assertEqual(checked, (1, FORGED_APPROVAL_LINES, ""))
                kept = self.stop_path
                self.assertEqual((kept.is_symlink(), kept.is_file()), (False, True))
                self.assertEqual(kept.read_text(), f"{self.mark}\n")
                self.assertEqual(self.decoy_path.read_text(), DECOY)
                self.assertEqual(self.flow_dir_names(), names_when_planted)
                relaunched = self.run_bounded("next", book_argument, "--mark")
                self.assertEqual(relaunched[:2], (1, FORGED_APPROVAL_LINES))

                self.book_path.write_text(book(*GATE_AWAITING_USER))

                repaired = self.run_bounded("next", book_argument, "--mark")
                self.assertEqual(repaired[:2], (0, self.routed_at_gate))
                self.assertFalse(self.stop_path.exists())

    def test_unreplaceable_run_stop_still_names_the_forged_entries(self):
        self.forge_gate_approval()
        self.stop_path.mkdir()
        (self.stop_path / "kept").write_text(DECOY)
        names_when_planted = self.flow_dir_names()

        code, out, err = self.run_cli(
            "check", str(self.book_path), f"--since={self.mark}", "--stop"
        )

        self.assertEqual((code, out), (1, FORGED_APPROVAL_LINES))
        self.assertRegex(err, r"\Arun-stop not kept: .+\n\Z")
        self.assertEqual(self.flow_dir_names(), names_when_planted)
        self.assertEqual((self.stop_path / "kept").read_text(), DECOY)
        relaunched = self.run_cli("next", str(self.book_path), "--mark")
        self.assertEqual(relaunched, BAD_RUN_STOP)

    def test_clean_run_keeps_refusing_a_bad_run_stop(self):
        self.stop_path.write_text(MALFORMED_RUN_STOP)

        checked = self.run_cli(
            "check", str(self.book_path), f"--since={self.mark}", "--stop"
        )

        self.assertEqual(checked, BAD_RUN_STOP)

    def test_damaged_run_stop_is_refused_without_a_mark(self):
        for damage, content in (("malformed", b"garbage\n"), ("not text", b"\xff\xfe")):
            self.stop_path.write_bytes(content)
            with self.subTest(damage=damage):
                routed = self.run_cli("next", str(self.book_path), "--mark")
                self.assertEqual(routed, BAD_RUN_STOP)

    def test_unreadable_run_stop_is_refused_without_a_mark(self):
        self.stop_path.mkdir()

        self.assertEqual(self.run_cli("next", str(self.book_path), "--mark"), BAD_RUN_STOP)

    def test_stop_flag_without_since_is_usage_error(self):
        self.assertEqual(
            self.run_cli("check", str(self.book_path), "--stop"),
            (2, "", "--stop needs --since\n"),
        )


class DocumentedProtocolTest(unittest.TestCase):
    def test_protocol_example_is_a_valid_book_for_the_real_roster(self) -> None:
        protocol = (REFERENCES / "protocol.md").read_text(encoding="utf-8")
        example = protocol.split("## Example", 1)[1].split("```markdown\n", 1)[1]
        example = example.split("```", 1)[0]
        roles = real_roles()

        self.assertEqual(len(parse_book(example).entries), 5)
        self.assertEqual(check_book(example, roles, build_matrix_for(roles), None), [])


def real_roles() -> frozenset[str]:
    return load_roles((REFERENCES / "roles.md").read_text(encoding="utf-8"))


def build_matrix_for(roles: frozenset[str]) -> book_script.Matrix:
    return build_matrix(parse_handoffs(HANDOFFS_PATH.read_text(encoding="utf-8"))[0], roles)


MATRIX_FIXTURE_ROLES = frozenset({"architect", "planner"})
MATRIX_FIXTURE = (
    "# Handoff matrix\n"
    "\n"
    "| from | outcome | condition | via | flow → | standalone → |\n"
    "|---|---|---|---|---|---|\n"
    "| architect | done | TD | WO | planner | user |\n"
    "| planner | done | plan | gate | user | architect |\n"
    "| * | question | trade-off | Q | architect | user |\n"
)


def matrix_problems(text: str, roles: frozenset[str]) -> list[str]:
    rows, problems = parse_handoffs(text)
    return problems + handoff_problems(rows, roles)


class HandoffMatrixTest(unittest.TestCase):
    def test_real_matrix_parses_clean(self) -> None:
        rows, problems = parse_handoffs(HANDOFFS_PATH.read_text(encoding="utf-8"))

        self.assertEqual((len(rows), problems + handoff_problems(rows, real_roles())), (59, []))

    def test_matrix_defects_reported(self) -> None:
        cases = (
            ("| oracle | done | x | WO | planner | user |", (), "line 8: unknown source oracle"),
            (
                "| architect | finished | x | WO | planner | user |",
                (),
                "line 8: unknown outcome finished",
            ),
            ("| architect | done | x | mail | planner | user |", (), "line 8: unknown via mail"),
            ("| architect | done | x | WO | oracle | user |", (), "line 8: unknown target oracle"),
            (
                "| architect | done | x | WO | planner | oracle |",
                (),
                "line 8: unknown standalone oracle",
            ),
            (
                "| architect | done | x | gate | planner | user |",
                (),
                "line 8: via gate needs target user",
            ),
            ("| architect | waiting | x | WO | none | user |", (), "line 8: none needs via —"),
            ("| architect | fail | x | Q | cto | user |", ("cto",), "role cto is never a source"),
            (
                "| cto | escalated | x | Q | user | user |",
                ("cto",),
                "role cto is never a flow target",
            ),
            (
                "| architect | question | trade-off | Q | planner | user |",
                (),
                "line 8: duplicate row",
            ),
            ("| architect | done | x | WO | planner |", (), "line 8: wrong cell count 5"),
        )
        self.assertEqual(matrix_problems(MATRIX_FIXTURE, MATRIX_FIXTURE_ROLES), [])
        for row, extra_roles, message in cases:
            with self.subTest(row=row):
                roles = MATRIX_FIXTURE_ROLES | frozenset(extra_roles)

                self.assertEqual(matrix_problems(MATRIX_FIXTURE + row + "\n", roles), [message])

    def test_grep_command_finds_own_rows(self) -> None:
        star_rows = [
            line
            for line in HANDOFFS_PATH.read_text(encoding="utf-8").splitlines()
            if line.startswith("| * ")
        ]
        for role in sorted(real_roles()):
            with self.subTest(role=role):
                pattern = rf"^\| (\* |([a-z-]+ / )*{role}( / [a-z-]+)* )\|"
                found = subprocess.run(
                    ["grep", "-E", pattern, str(HANDOFFS_PATH)],
                    capture_output=True,
                    text=True,
                    check=True,
                ).stdout.splitlines()
                own = [line for line in found if not line.startswith("| * ")]

                self.assertEqual(
                    ([line for line in found if line.startswith("| * ")], bool(own)),
                    (star_rows, True),
                )


AFTER_HANDOFF_CUTOFF = "2026-12-08"
BEFORE_HANDOFF_CUTOFF = "2026-12-06"
DISPATCHER_NAME = "dispatcher"


def work_order(number: int, author: str, assignee: str, day: str) -> str:
    return (
        f"## WO-{number} · {day} 09:{number:02d} · {author} → {assignee} · Step {number}\n"
        "- Read: plan.md\n"
        f"- Do: step {number}\n"
        f"- Done when: step {number} done"
    )


def result(author: str, handed_to: str, day: str) -> str:
    return (
        f"## DONE-1 · {day} 10:00 · {author} · Step 1 done\n"
        "- Closes: WO-1\n"
        "- Result: step 1\n"
        "- Evidence: abc1234\n"
        f"- Next: {handed_to}"
    )


def handoff(author: str, assignee: str, day: str) -> str:
    return book(
        work_order(1, DISPATCHER_NAME, author, day),
        result(author, "WO-2", day),
        work_order(2, author, assignee, day),
    )


DEFAULT_WORKTREES = "/work/repo/.agent-docs/worktrees"
PROJECT_LINE = f"Project {DEFAULT_WORKTREES}/cm-flow-s-WO-2-wt · branch flow/WO-2 · base main"
HEADERLESS = "# Book — export\n\n"


def code_handoff(
    do: str,
    author: str = "git-manager",
    assignee: str = "engineer",
    day: str = AFTER_HANDOFF_CUTOFF,
    header: str = BOOK_HEADER,
) -> str:
    text = handoff(author, assignee, day).replace("- Do: step 2", f"- Do: {do}")
    return text.replace(BOOK_HEADER, header)


def header_with_worktrees(worktrees: str) -> str:
    return BOOK_HEADER.replace("Branch main · ", f"Branch main · Worktrees {worktrees} · ")


class HandoffRulesTest(unittest.TestCase):
    def test_edge_outside_matrix_rejected_from_the_cutoff_minute(self) -> None:
        outside_matrix = [
            "line 15: WO-2 (researcher) handoff researcher → engineer (WO) not in handoffs.md"
        ]
        cases = (("2026-12-06 23:59", []), ("2026-12-07 00:00", outside_matrix))
        for when, problems in cases:
            with self.subTest(when=when):
                text = handoff("researcher", "engineer", BEFORE_HANDOFF_CUTOFF).replace(
                    f"{BEFORE_HANDOFF_CUTOFF} 09:02", when
                )

                self.assertEqual(check_book(text, ROLES, MATRIX, None), problems)

    def test_matrix_edges_accepted(self) -> None:
        question_to_user = book(
            work_order(1, DISPATCHER_NAME, "researcher", AFTER_HANDOFF_CUTOFF),
            f"## Q-1 · {AFTER_HANDOFF_CUTOFF} 09:30 · researcher → user · Scope\n"
            "- Blocks: WO-1\n"
            "- Ask: include archived exports?\n"
            "- Options: A yes / B no\n"
            "- Recommend: B, brief names live exports",
        )
        books = {
            "git-manager → engineer": code_handoff(f"step 2 · {PROJECT_LINE}"),
            "engineer → git-manager": handoff("engineer", "git-manager", AFTER_HANDOFF_CUTOFF),
            "architect → code-reviewer": handoff(
                "architect", "code-reviewer", AFTER_HANDOFF_CUTOFF
            ),
            "researcher → user": question_to_user,
            "planner → user gate": handoff("planner", "user", AFTER_HANDOFF_CUTOFF),
        }
        for edge, text in books.items():
            with self.subTest(edge=edge):
                self.assertEqual(check_book(text, ROLES, MATRIX, None), [])

    def test_research_fans_out_to_slices_and_synthesis_waits_for_them(self) -> None:
        roles = real_roles()
        lead = "research-lead"
        slice_order = (
            work_order(2, lead, "researcher", AFTER_HANDOFF_CUTOFF) + "\n- Effort: medium"
        )
        planned = book(
            work_order(1, DISPATCHER_NAME, lead, AFTER_HANDOFF_CUTOFF),
            result(lead, "WO-2, WO-3, WO-4", AFTER_HANDOFF_CUTOFF),
            slice_order,
            work_order(3, lead, "researcher", AFTER_HANDOFF_CUTOFF),
            work_order(4, lead, "research-synthesizer", AFTER_HANDOFF_CUTOFF)
            + "\n- After: WO-2, WO-3",
        )
        slice_results = (
            f"## DONE-{number} · {AFTER_HANDOFF_CUTOFF} 11:0{number} · researcher · Slice\n"
            f"- Closes: WO-{number}\n"
            "- Result: research/code.md\n"
            "- Evidence: 12 facts path:line\n"
            "- Next: none"
            for number in (2, 3)
        )
        slices_done = planned + "\n" + "\n\n".join(slice_results) + "\n"

        self.assertEqual(check_book(planned, roles, build_matrix_for(roles), None), [])
        self.assertEqual(
            next_of(planned),
            "WO-2 → researcher · Step 2 · effort medium\nWO-3 → researcher · Step 3",
        )
        self.assertEqual(check_book(slices_done, roles, build_matrix_for(roles), None), [])
        self.assertEqual(next_of(slices_done), "WO-4 → research-synthesizer · Step 4")

    def test_next_none_only_for_none_roles(self) -> None:
        cases = (
            (
                "research-synthesizer",
                [
                    (
                        "line 9: DONE-1 (research-synthesizer)"
                        " Next: none — research-synthesizer always hands off (handoffs.md)"
                    )
                ],
            ),
            ("researcher", []),
            ("git-manager", []),
        )
        for author, problems in cases:
            with self.subTest(author=author):
                text = book(
                    work_order(1, DISPATCHER_NAME, author, AFTER_HANDOFF_CUTOFF),
                    result(author, "none", AFTER_HANDOFF_CUTOFF),
                )

                self.assertEqual(check_book(text, ROLES, MATRIX, None), problems)

    def test_git_manager_decisions(self) -> None:
        def decision(number: int, summary: str, by: str) -> str:
            return (
                f"## DEC-{number} · {AFTER_HANDOFF_CUTOFF} 09:0{number}"
                f" · git-manager · {summary}\n"
                f"- Decision: {summary}\n"
                "- Why: wave 1 landed\n"
                f"- By: {by}\n"
                "- Answers: none"
            )

        cases = (
            ("git-manager", []),
            (
                "user",
                [
                    f"line {line}: DEC-{number} (git-manager) By: user;"
                    " only the dispatcher records user decisions"
                    for line, number in ((7, 1), (13, 2))
                ],
            ),
        )
        for by, problems in cases:
            with self.subTest(by=by):
                text = book(
                    decision(1, "baseline none", by),
                    decision(2, "spot-check PASS Task 1 abc1234", by),
                )

                self.assertEqual(check_book(text, ROLES, MATRIX, None), problems)

    def test_dispatcher_entries_exempt_from_edges(self) -> None:
        text = book(work_order(1, DISPATCHER_NAME, "engineer", AFTER_HANDOFF_CUTOFF))

        self.assertEqual(check_book(text, ROLES, MATRIX, None), [])


def question_to_user(blocks: str, author: str = "git-manager", day: str = AFTER_HANDOFF_CUTOFF) -> str:
    return (
        f"## Q-1 · {day} 09:30 · {author} → user · Admin greeting\n"
        f"- Blocks: {blocks}\n"
        "- Ask: which greeting for admins? packet OPEN\n"
        "- Options: A distinct greeting / B same as users\n"
        "- Recommend: A, admins asked for it"
    )


def user_answer(answers: str, day: str = AFTER_HANDOFF_CUTOFF) -> str:
    return (
        f"## DEC-1 · {day} 09:40 · dispatcher · Admin greeting answered\n"
        "- Decision: A distinct greeting\n"
        "- Why: user chose A\n"
        "- By: user\n"
        f"- Answers: {answers}"
    )


def blocked_closure(*order: str, day: str = AFTER_HANDOFF_CUTOFF) -> str:
    parts = {
        "WO": work_order(1, DISPATCHER_NAME, "git-manager", day),
        "Q": question_to_user("WO-1", day=day),
        "DEC": user_answer("Q-1", day=day),
        "DONE": result("git-manager", "none", day),
    }
    return book(*(parts[kind] for kind in order))


OPEN_QUESTION_AT_CLOSE = (
    "line 16: DONE-1 (git-manager) Closes: WO-1 while Q-1 is open;"
    " a blocked work order stays open until its question is answered"
)


class BlockedClosureTest(unittest.TestCase):
    def test_question_and_closure_order(self) -> None:
        question_after_close = (
            "line 16: Q-1 (git-manager) Blocks: WO-1 is closed;"
            " a question blocks an open work order"
        )
        cases = (
            ("question after close", ("WO", "DONE", "Q", "DEC"), AFTER_HANDOFF_CUTOFF,
             [question_after_close]),
            ("answered then closed", ("WO", "Q", "DEC", "DONE"), AFTER_HANDOFF_CUTOFF, []),
            ("open at close before cutoff", ("WO", "Q", "DONE"), BEFORE_HANDOFF_CUTOFF, []),
            ("question after close before cutoff", ("WO", "DONE", "Q"), BEFORE_HANDOFF_CUTOFF,
             []),
        )
        for name, order, day, problems in cases:
            with self.subTest(name):
                text = blocked_closure(*order, day=day)

                self.assertEqual(check_book(text, ROLES, MATRIX, None), problems)

    def test_gate_closed_by_user_while_its_question_is_open(self) -> None:
        text = book(
            work_order(1, DISPATCHER_NAME, "planner", AFTER_HANDOFF_CUTOFF),
            result("planner", "WO-2", AFTER_HANDOFF_CUTOFF),
            work_order(2, "planner", "user", AFTER_HANDOFF_CUTOFF),
            question_to_user("WO-2", author="planner"),
            user_answer("WO-2"),
        )

        self.assertEqual(check_book(text, ROLES, MATRIX, None), [])


class BlockedClosureCommandLineTest(CommandLineCase):
    def test_answer_to_a_question_whose_work_order_was_closed_is_never_idle(self) -> None:
        self.book_path.write_text(blocked_closure("WO", "Q", "DONE", "DEC"))

        for command in ("check", "next"):
            with self.subTest(command=command):
                code, out, _ = self.run_cli(command, str(self.book_path))

                self.assertEqual((code, out), (1, f"{OPEN_QUESTION_AT_CLOSE}\n"))


WRONG_PROJECT = "line 15: WO-2 (git-manager) Project must be …/cm-flow-s-WO-2-wt · branch flow/WO-2"
MISSING_PROJECT = "line 15: WO-2 (git-manager) code WO needs · Project … · branch flow/WO-2"


class ProjectLineTest(unittest.TestCase):
    def test_worktree_name_is_owned_by_the_book(self) -> None:
        self.assertEqual(worktree_name("s", "WO-3"), "cm-flow-s-WO-3-wt")

    def test_project_line_printed_by_flow_open_passes(self) -> None:
        cases = (
            (BOOK_HEADER, PROJECT_LINE),
            (
                header_with_worktrees(".eval-wt"),
                "Project /work/repo/.eval-wt/cm-flow-s-WO-2-wt · branch flow/WO-2 · base main",
            ),
            (
                header_with_worktrees("/srv/wt"),
                "Project /srv/wt/cm-flow-s-WO-2-wt · branch flow/WO-2 · base main",
            ),
        )
        for header, line in cases:
            with self.subTest(line=line):
                text = code_handoff(f"step 2 · {line}", header=header)

                self.assertEqual(check_book(text, ROLES, MATRIX, None), [])

    def test_wrong_project_lines_rejected(self) -> None:
        relative = header_with_worktrees(".eval-wt")
        cases = (
            (
                "other work order",
                BOOK_HEADER,
                f"{DEFAULT_WORKTREES}/cm-flow-s-WO-9-wt · branch flow/WO-9",
            ),
            (
                "other branch",
                BOOK_HEADER,
                f"{DEFAULT_WORKTREES}/cm-flow-s-WO-2-wt · branch feat/export",
            ),
            ("repo root", BOOK_HEADER, "/work/repo · branch flow/WO-2"),
            ("other root", BOOK_HEADER, "/var/tmp/cm-flow-s-WO-2-wt · branch flow/WO-2"),
            ("system temp", BOOK_HEADER, "/tmp/cm-flow-s-WO-2-wt · branch flow/WO-2"),
            ("relative path", relative, ".eval-wt/cm-flow-s-WO-2-wt · branch flow/WO-2"),
            ("outside Worktrees", relative, "/tmp/cm-flow-s-WO-2-wt · branch flow/WO-2"),
            (
                "below absolute Worktrees",
                header_with_worktrees("/srv/wt"),
                "/x/srv/wt/cm-flow-s-WO-2-wt · branch flow/WO-2",
            ),
            (
                "second foreign line",
                BOOK_HEADER,
                f"{PROJECT_LINE.removeprefix('Project ')}; step 3 · Project /work/repo · branch main",
            ),
        )
        for name, header, project in cases:
            with self.subTest(name):
                text = code_handoff(f"step 2 · Project {project}", header=header)

                self.assertEqual(check_book(text, ROLES, MATRIX, None), [WRONG_PROJECT])

    def test_project_line_only_from_git_manager(self) -> None:
        text = code_handoff(f"step 2 · {PROJECT_LINE}", author="engineer", assignee="git-manager")

        self.assertEqual(
            check_book(text, ROLES, MATRIX, None),
            ["line 15: WO-2 (engineer) only git-manager writes a Project line"],
        )

    def test_code_work_order_without_project_rejected(self) -> None:
        for assignee in ("engineer", "tech-writer", "qa-verifier"):
            with self.subTest(assignee=assignee):
                text = code_handoff("step 2", assignee=assignee)

                self.assertEqual(check_book(text, ROLES, MATRIX, None), [MISSING_PROJECT])

    def test_reviewer_work_order_without_project_passes(self) -> None:
        text = code_handoff("step 2", assignee="code-reviewer")

        self.assertEqual(check_book(text, ROLES, MATRIX, None), [])

    def test_rules_start_at_the_cutoff_and_need_the_header(self) -> None:
        wrong_line = "step 2 · Project /tmp/cm-flow-s-WO-9-wt · branch flow/WO-9"
        before_cutoff = (wrong_line, "step 2")
        for do in before_cutoff:
            with self.subTest(do=do):
                text = code_handoff(do, day=BEFORE_HANDOFF_CUTOFF)

                self.assertEqual(check_book(text, ROLES, MATRIX, None), [])

        headerless = code_handoff(f"step 2 · {PROJECT_LINE}", header=HEADERLESS)
        no_header = (
            "line 15: WO-2 (git-manager) Project line needs the"
            " 'Slug {slug} · Branch {branch} · …' header"
        )

        self.assertEqual(check_book(headerless, ROLES, MATRIX, None), [no_header])


if __name__ == "__main__":
    unittest.main()
