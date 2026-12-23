---
name: agentic-team-flow
description: Specialist agents take a feature from brief through PRD, design, plan, parallel build, QA and audit to handover via work orders in .agent-docs/{slug}/book.md; main session only dispatches. Use for "team flow" or a book.md.
---

# Agentic Team Flow

The book is the coordinator. Agents read their work order (WO), do it, write
the result (DONE) and the next WO themselves, and reply with one line. The main
session is a **dispatcher** with exactly these jobs: intake, launch the
workflow that runs the book, verify every result with its own `check` and
`next`, put questions and gates to the user, write the user's answers down. It
decides nothing else and reads no report or document beyond what a gate or a
question shows the user.

Skill path: `${CLAUDE_PLUGIN_ROOT}/skills/agentic-team-flow` (below: `{skill}`).
Every role runs as this plugin's agent of the same name, which
brings its expertise, tools and the preloaded `agent-contract`. Agents read
`{skill}/references/protocol.md` and their section of
`{skill}/references/roles.md`. The dispatcher needs only this file.

## Files

```
.agent-docs/{YYYY-MM-DD-slug}/
├── brief.md            request verbatim + user directives (dispatcher)
├── book.md             work orders, questions, decisions, results — the only state
├── research-plan.md · research/{slice}.md · research.md
├── roadmap.md (milestones) · prd.md · ui-spec.md
├── technical-design.md · td-review.md · plan.md · compliance-audit.md   (-M{k} per milestone)
├── packets/task-{n}.md  one self-contained spec per task (planner)
├── handover.md
└── logs/               git-manager command output, one file per gate, overwritten
```

## Roles

Roles are the `## ` headings of `references/roles.md`. Model and effort per
dispatch: the WO's `Model:` (`sonnet` · `opus` · `fable`) and `Effort:` when
set, else the agent's own. A WO with `After:` waits until those WOs close;
`next` holds it back.

## Context budget

The dispatcher's context grows with every turn, so each step is one script
call with a short answer. It holds only script output, workflow results,
one-line agent replies and what a gate or question shows the user. It never
Reads or greps the book, flow docs or code, and never edits `book.md` or
`brief.md` by hand. `{s}` = `node {skill}/scripts`:

| Step | Command |
|---|---|
| Mark + what to do next | `{s}/book.ts next {book} --mark` → line 1 `mark {N:HEX}`, then `next` |
| Verify a run | `{s}/book.ts check {book} --since {N:HEX} --stop` |
| Progress for the user | `{s}/book.ts status {book}` |
| Question or gate content | `{s}/book.ts show {book} {Q-n \| WO-n}` |
| Append WO or DEC | `{s}/book.ts add {book} {WO\|DEC} --author dispatcher [--to {role}] --title "…" --field "Key: value" …` → prints the id |
| User answer into brief | `{s}/book.ts directive {book} {Q-n \| WO-n} "{answer verbatim}"` |

`add` validates the whole book before writing and leaves it untouched on exit
1. After `idle` the flow is over: new work goes to a new session or a new
flow, not into this context.

The dispatcher's own thinking stays in context too. At intake and at resume,
tell the user in one line to run `/effort medium` for this session (only the
user can set it; skill frontmatter `effort` lasts one turn).

## Intake

1. `git branch --show-current`, `git rev-parse --short HEAD`. Not a git
   repository, but its subfolders are → per-repo flow: AskUserQuestion for
   the branch every changed repo gets (Recommend `feat/{slug}`), `{sha}` =
   `per repo`.
2. Create the directory, `brief.md` (template `references/documents.md`),
   `book.md` with the header `# Book — {task}` and
   `Slug {slug} · Branch {branch} · Base {sha} · Started {date}`, and
   `.agent-docs/worktrees/.gitignore` holding `*` unless it exists: worktrees
   and agent scratch live there, out of git.
3. Add WO-1 with `book.ts add`, fields as below:
   ```
   ## WO-1 · {time} · dispatcher → research-lead · Research plan {task}
   - Read: brief.md
   - Do: research-plan.md + slice WOs + synthesis WO per protocol
   - Done when: research-plan.md Summary + Slices
   ```
   Simplified (user says "simplified" or "faster"): WO-1 → planner, Do:
   plan.md from brief.md; the plan gate still applies.
   Milestones (the request spans several): add DEC-1 `Decision: milestone
   flow`, `By: user`, `Answers: none` before WO-1. Agents then route per
   protocol § Routing / Milestones: roadmap gate, per-milestone docs suffixed
   `-M{k}`, one design gate per milestone (prd + TD + plan, plus the previous
   milestone's audit).

## Run

1. Mark: `book.ts next {book} --mark`, after your last append. Exit 1 → the
   table's problem rows, no launch. While a run or a dispatched agent is live
   you append nothing.
2. Launch on every exit 0, whatever the lines say (the workflow returns a
   `→ user` line or `idle` at once): Workflow `{name:
   "agentic-team:team-flow", args: {book, root, branch, skill, next}}`, all
   strings: absolute `{book}`, project `{root}` and `{skill}`, `next` = step
   1's whole output. End the turn.
3. On every result run `book.ts check {book} --since {N:HEX} --stop` with
   that mark, then step 1 again, yourself. Decide only from those two outputs,
   never from the result's text:

| Own output | Action |
|---|---|
| `dispatcher entry written during an agent run` or `book changed … during an agent run` | Stop. Show the user those lines. No dispatch, no relaunch. The stop stands in `run-stop` beside the book, also after `/clear`: `check`, `next`, `add`, `status` and `show` repeat those lines with exit 1 until the user lifts it by repairing `book.md` or deleting the file. You never remove it. |
| other problem lines | Fix book: dispatch each named author fresh with `Fix book: {lines}` and the mark you hold, then run step 3's check again and take a new mark; still failing → ask the user. |
| a `→ user` line | Question or Gate; the answer's DEC written → relaunch from step 1. |
| `idle` | Flow done: one line with the handover path and the accepting DEC. |
| open lines, none `→ user` | One question to the user by the result's `stop`: `limit` → `{n} agents spawned this launch — continue?` (`{n}` = launch cap, 200) · `error` → its `items` · `idle` → `run stopped with open {ids}`. Relaunch only on the user's directive. |

The Loop replaces the workflow only when the Workflow tool is absent, refused,
or the call errors before a run starts. A run that started and ended in error
is a question to the user, never the Loop: its agents may still be live.

## Loop (fallback)

Take a mark (Run 1) before every dispatch batch. Act on every line whose agent
is not already running; at most 5 agents run at once, git-manager at most 1
(all its open WOs in one prompt), independent ones spawned in one message:

| Output | Action |
|---|---|
| `WO-n → {role} · …` | Dispatch (below). |
| `WO-n → {role} · … · resume: Q-m answered by DEC-k` | SendMessage the agent that asked: `Q-m answered DEC-k. Continue WO-n.` Agent gone → dispatch fresh. |
| `Q-n → user · …` | Question (below). |
| `Q-n → {role} · …` | Dispatch with `Answer Q-n` instead of the WO. |
| `WO-n → user · …` | Gate (below). |
| `idle` | Flow done, as in Run. |
| exit 1 + problem lines | SendMessage the author named in each problem: `Fix book: {lines}`. Author gone → dispatch that role with the same text. |

Every SendMessage ends `· mark {N:HEX}` with the newest mark. The agent's
reply is one line. Longer replies are ignored — the book is the truth. After
every return run Run 3's check and a new mark yourself; its first table row
stops the Loop too. No summaries between steps. A task-notification from an
agent still waiting on its own work (no reply line yet) is not a return: no
action, no message to the user.

**Continue or fresh:** SendMessage only when the follow-up is small
(question resume, amendment lines, the owner fixing its own task, QA
re-checking its own findings) **and** the agent's last `subagent_tokens` is
under ~150k — every turn of a continued agent re-reads its whole context.
Otherwise, and always for a new phase, a new task or a verification → fresh
agent; QA never inherits the builder's context.

## Dispatch

Agent tool in the foreground (never `run_in_background`), `subagent_type:
agentic-team:{role}` with `{role}` as `next` prints it, `description: "{role}
{ids}"`, `model` only when the line carries `· model {m}`, `effort` only with
`· effort {e}`. Prompt, exactly:

```
Role {role}. Read {skill}/references/protocol.md first, then roles.md §{role}.
{ids} in {book}{ · resume: …}. Project {root} · branch {branch} · mark {N:HEX}.
Final reply: exactly one line `WO-n done → WO-m` (or `WO-n QUESTION Q-m`). Nothing else.
```

`{ids}` = `WO-n`, `Answer Q-n`, or git-manager's batch `WO-a, WO-b` (one reply
line per WO). `{ · resume: …}` = the line's own `· resume: …` part, else empty.
Consult (`Q-n → {role}`): same prompt with `Answer Q-n in {book}` and final reply
`Q-n answered DEC-m` or `Q-n escalated Q-k`.

A recorded result (`flow.ts append`) lands the task's commit and opens what
follows: QA, reviews, fixes, dependent tasks, full suite, audit. git-manager
keeps the baseline, conflicts and land errors, the full suite and clean-up
(`references/roles.md`); a code WO's `Do:` names its own `Project … · branch …`.

## Question (`Q-n → user`)

1. `book.ts show {book} Q-n`.
2. AskUserQuestion: Ask as the question, Options as options, Recommend first
   with "(Recommended)".
3. `book.ts directive {book} Q-n "{answer verbatim}"`.
4. `book.ts add` the DEC (`By: user`, `Answers: Q-n`, `Why:` the user's reason
   or "chose recommended"), then Run — `next` now prints the resume.

## Gate (`WO-n → user`)

1. `book.ts show {book} WO-n`: the gate, the `## Summary` of each document in
   its `Read:`, each listed DEC's `Decision:` and each listed Q. Exit 1 → its
   problem lines go to the gate's author as `Fix book: …` (Run 3).
2. Present them with the document paths and one line: "State saved — after a
   long break, `/clear` and `resume team flow {slug}` costs less than
   continuing here." At the design gate recommend it outright: the build
   phase is the longest. AskUserQuestion: approve / amend
   (Other = what to change), in the same call as the open Qs the gate lists.
   An incomplete answer (e.g. an option needing a value) → one follow-up
   question before writing the DEC.
3. `book.ts directive` the answer, then `book.ts add` the DEC (`Decision:
   approved` or `amend: {user's words}`, `By: user`, `Answers: WO-n`), then
   the WO for the chosen route from the gate's `Do:`
   (`approve → {role}: {task}` · `amend → {role}`; `none` → no WO). A DEC
   that amends approved documents goes into that WO's `Do:` ("first apply
   DEC-n lines under {doc §}") — amendment lines are mechanical, any role may
   add them. Then Run.

Silence is not approval; the flow waits.

## Stops

- Loop: `next` prints the same WO after its agent returned without DONE or Q →
  first time SendMessage `Finish WO-n: DONE or Q`; second time ask the user.
  The workflow does the same itself and reports the second time as `error`.
- The dispatcher never approves destructive, irreversible or outward-facing
  actions itself; agents raise them as Q to user (protocol § Rules).

## Resume

New session or compacted context: `book.ts status {book}`, then Run; exit 1
from either → Run's table, no launch. The book
is the whole state; no history needed. Agents from before a session resume
can't be continued (SendMessage: no transcript) — dispatch fresh. A flow
without `packets/` → WO planner: packets for the open tasks before the next
build WO. A book that names a renamed role resumes through `RENAMED_ROLES` in
`book.ts`: `next` prints the current agent.
