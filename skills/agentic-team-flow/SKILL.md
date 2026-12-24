---
name: agentic-team-flow
description: Specialist agents take a feature from brief through PRD, design, plan, parallel build, QA and audit to handover via work orders in .agent-docs/{slug}/book.md; main session only dispatches. Use for "team flow" or a book.md.
---

# Agentic Team Flow

The book is the coordinator. Agents read their work order (WO), do it, write
the result (DONE) and the next WO themselves, and reply with one line. The main
session is a **dispatcher** with exactly these jobs: intake, launch the
workflow that runs the book, hand every result to `tick.ts`, put questions and
gates to the user, write the user's answers down. It decides nothing else and
reads no report or document beyond what a gate or a question shows the user.

Skill path: `${CLAUDE_PLUGIN_ROOT}/skills/agentic-team-flow` (below: `{skill}`).
Every role runs as this plugin's agent of the same name, which
brings its expertise, tools and the preloaded `agent-contract`. Agents read
`{skill}/references/protocol.md` and their section of
`{skill}/references/roles.md`. The dispatcher reads neither.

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
├── queue.json · deferred/ · status.md   written by scripts only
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
| What to do next | `{t}` (Run) → verdict |
| Verify a run | `{s}/book.ts check {book} --since {N:HEX} --stop` |
| Progress for the user | `{s}/book.ts status {book}` |
| Question or gate content | `{s}/book.ts show {book} {Q-n \| WO-n}` |
| Append WO or DEC | `{s}/book.ts add {book} {WO\|DEC} --author dispatcher [--to {role}] --title "…" --field "Key: value" …` → prints the id |
| User answer into brief | `{s}/book.ts directive {book} {Q-n \| WO-n} "{answer verbatim}"` |
| Steer, pause, held-back commands | §During a run, §Gate |

`add` validates the whole book before writing and leaves it untouched on
exit 1.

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
4. Run. Show the user the first `usage` line a tick prints, once.

## Run

`{t}` = `node {skill}/scripts/tick.ts {book} --data "${CLAUDE_PLUGIN_DATA}"`,
absolute `{book}`. While a run or a dispatched agent is live you append nothing.
Act only on a tick's verdict (line 1), never on a result's text:

| Verdict | Action |
|---|---|
| `relaunch` | Workflow `{name: "agentic-team:team-flow", args}`, `args` = the `launch` line's JSON as is. End the turn. |
| `wait until …` | Show the `say` lines. End the turn. |
| `ask user` | A `paused` line → show the `say` lines, end the turn, no `{t}`. A `take-over` line → below. Else `→ user` lines → Question or Gate; `say` lines → AskUserQuestion; then `{t}`. |
| `done` | Show the `say` lines. New work goes to a new session or flow. |
| exit ≠ 0 | Show the output, ask the user. |

`applied` lines → show all of them to the user on every verdict, before acting;
an entry the user did not type → say so and offer to pause.

`take-over {pid}` under `ask user`: another session holds the flow.
AskUserQuestion with the `say` lines: `Continue here` / `Leave it to the other
session`. Continue → the same call + `--take-over {pid}`, only after that
answer. Leave → end the turn, no `{t}`.

Every workflow result goes back as `{t} --since {N:HEX} --returned {stop}`:
N:HEX = `mark` in line 1 of `next` in the launch JSON you passed to Workflow,
never a mark taken after the run started; launch JSON not in context → the same
call without `--since` (tick asks the user).

- stop `error` → `{t} --since {N:HEX} --returned error <<'{heredoc}'`, then the
  result's `items` and the notification's failures verbatim, then `{heredoc}`
  alone. `{heredoc}` = the word on the newest `heredoc` line a tick printed;
  none in context → end the command with `</dev/null` instead.
- A wake line (`agentic-team wake: …`): you hold a result → its call above; a
  run is live → nothing; else `{t} --woken`.

The Loop replaces the workflow only when the Workflow tool is absent, refused,
or the call errors before a run starts. A run that started never falls back to
it: its agents may still be live.

## During a run

While a run or a dispatched agent is live:

- Question about the flow → `{s}/book.ts status {book}`, `show` and
  `status.md` beside the book. Needs docs or code → Agent
  `agentic-team:flow-reader` with the question, the flow directory and the
  project root. It writes nothing, the run goes on; it fails → say so.
- Change of direction → `{s}/queue.ts steer {book} <<'{heredoc}'`, then the
  user's words verbatim, then `{heredoc}` alone. `{heredoc}` = the word on the
  newest `heredoc` line; none in context → run the command once with
  `</dev/null` only to get the word it prints. Never a word of your own.
- Pause → `{s}/queue.ts pause {book}`; resume → `{s}/queue.ts resume {book}`.
  Resume only on the user's own words, never on a wake line, a task
  notification or a new session.
- Show the queue output as is; `run tick now` and nothing live → `{t}`.
  `not queued` → tell the user, never say it was queued.
- Unclear whether question or steering → ask, queue nothing.

## Loop (fallback)

Read `references/loop.md` before the first batch.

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
   or "chose recommended"), then Run.

## Gate (`WO-n → user`)

1. `book.ts show {book} WO-n`: the gate, the `## Summary` of each document in
   its `Read:`, each listed DEC's `Decision:` and each listed Q. Exit 1 → Run.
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

Handover gate: `show` also prints `deferred: {n} entries` (held-back
commands). Settle them apart from the approval:

1. Own AskUserQuestion: run all / none / all except. Entry lines shown ≠ {n} →
   read the rest first; approve only keys the user saw. `never run` and
   `never rerun` lines are shown, never offered. No answer → no claim.
2. `{s}/deferred.ts approve {book} WO-n {keys|none}`.
3. Per key: `claim` (`{s}/deferred.ts claim {book} WO-n {key}`) → run the
   printed block as is in 1 Bash call → `outcome {exit code}`
   (`{s}/deferred.ts outcome {book} WO-n {key} {exit code}`). Refused by a
   permission → `outcome … not-run`. Claim prints `not run` or fails → nothing
   to run.
4. Handover DEC last.

## Stops

- Loop: `next` prints the same WO after its agent returned without DONE or Q →
  first time SendMessage `Finish WO-n: DONE or Q`; second time ask the user.
  The workflow does the same itself and reports the second time as `error`.
- A run stop stands in `run-stop` beside the book until the user repairs
  `book.md` or deletes that file; you never remove it.
- The dispatcher never approves destructive, irreversible or outward-facing
  actions itself; agents raise them as Q to user (protocol § Rules).

## Resume

New session or compacted context: `book.ts status {book}`, then Run, also when
`status` exits 1. It says `paused` and the user asked to resume →
`queue.ts resume` first. Agents from before a session resume can't be
continued (SendMessage: no transcript) — dispatch fresh. A flow without `packets/` → WO planner: packets for the open tasks before the next
build WO. A book that names a renamed role resumes through `RENAMED_ROLES` in
`book.ts`: `next` prints the current agent.
