# How the flow works

A team flow takes one request through research, requirements, design, a plan, the build and an audit. The session you talk to only dispatches: it starts the agents, checks the book after every result and brings questions and gates to you. The agents do the work and write everything into the book.

## Start and resume

Describe the change in a session and ask for a team flow. The dispatcher creates a directory in your project and writes your request into `brief.md`. Say "simplified" or "faster" to skip research, requirements and design and start with the plan. You still approve the plan before anything is built.

Everything the flow knows is in that directory, not in the conversation. After a break, run `/clear` and say `resume team flow <slug>`.

```
.agent-docs/<YYYY-MM-DD>-<slug>/
  brief.md               your request and your answers, word for word
  book.md                work orders, questions, decisions and results
  research-plan.md       the research questions
  research/<slice>.md    one answer per question
  research.md
  roadmap.md             only when the request spans several milestones
  prd.md
  ui-spec.md             only when there are new screens
  technical-design.md
  td-review.md
  plan.md
  packets/task-<n>.md    one self-contained spec per task
  compliance-audit.md
  handover.md
  logs/                  output of the git manager's commands
  tick.json              what the flow remembers between runs
  flow-active            present while a run is going or the flow waits, read by the wake monitor
```

When the request spans several milestones, `prd.md`, `technical-design.md`, `plan.md` and `compliance-audit.md` exist once per milestone with the suffix `-M<k>`.

Each task is built in its own git worktree in `.agent-docs/worktrees/`, and the agents keep their scratch files there. A `.gitignore` in that folder keeps it out of git in your checkout. At the end of each milestone and of the flow, the git manager removes the flow's scratch files and the worktree and branch of every task that landed. A task whose work did not land keeps its worktree and branch, and you are asked what to do with them.

## Several repositories

When a change spans several repositories, for example a back end and two front ends, start the flow in the folder that holds them side by side. That folder is not a git repository itself. The dispatcher asks you for the branch name every changed repository gets, and `.agent-docs/` with all worktrees is created in that folder.

The research names the repositories the change touches, and every task in the plan names its repository, so you see them at the design gate. Before the first task is built, the git manager adds each of those repositories to the flow. It creates the branch at the tip of the shared branch the repository has checked out (`main`, `master`, `dev`, `develop` or `staging`) and records that commit in the book. A repository that already has the branch continues on it. In any other case you are asked for the base.

Your checkouts stay on their branches. Work lands on the flow's branch in a separate worktree per repository, `.agent-docs/worktrees/cm-flow-<slug>-repo-<name>-wt`, or in your own checkout when you have the branch checked out there. Each landing is all or nothing in its repository. A conflict goes to the git manager, which has it resolved on the task's branch. Any other landing error reaches you as a question that names the repository and what landed where. Meanwhile, finished work in the other repositories can still land. At the end the flow removes those worktrees and the branch stays in every repository: check it out to see the result.

On Codex, start the session with the profile in [Start Codex in a folder of repositories](install.md#start-codex-in-a-folder-of-repositories).

## Phases

| Phase | What happens |
|---|---|
| Research | The research lead splits the request into one to five questions in `research-plan.md`. Researchers answer them in parallel, each in `research/<slice>.md`, and the research synthesizer checks every claim and merges them into `research.md`. For a request with no precedent in the code (a new domain, concurrency, security, model behaviour) the slices also cover prior art, papers and known failure modes. |
| Roadmap gate | Only for a request with several milestones: you approve `roadmap.md`, and each milestone then gets its own design gate and audit. |
| Requirements | The product analyst writes `prd.md`. |
| UI spec | The designer writes `ui-spec.md` when there are new screens. |
| Technical design | The architect writes `technical-design.md`. A design that touches security, personal data, the schema, hot paths or LLM calls is reviewed before planning. |
| Plan | The planner writes `plan.md` and one packet per task. |
| Design gate | You read the requirements, the design and the plan, then approve or say what to change. |
| Build and QA | Engineers build each task test first, as soon as the tasks it depends on have landed. When an agent records a finished task, the flow script tests and lands its commit, then opens what follows: QA, reviews of high-risk tasks, fixes and the next tasks. A failing test opens a fix, and the commit still lands. The git manager handles the baseline, landing conflicts and errors, the full test run and clean-up. |
| Audit | The compliance auditor maps every requirement to code and tests. A gap within the requirements goes back to the role that owns it, a gap that adds a requirement becomes a question to you. |
| Docs and handover | The tech writer updates the docs and writes `handover.md`. |
| Handover gate | You approve `handover.md`. |

In Claude Code the dispatcher runs the agents between gates through the `team-flow` workflow, at most five at a time. One run covers one stage: the research, the design of a milestone up to its gate, its build, or its audit with docs and handover. When the flow reaches the next stage, or a run has started 40 agents, the run lets its agents finish and the dispatcher starts a new one without asking you. Codex and OpenCode have no workflow tool, so there the dispatcher follows the same loop step by step, without stage runs.

## Questions and gates

Agents ask you when the answer changes scope or an approved acceptance criterion, and before anything destructive or outward-facing, such as a push, a deploy or a change to production data. Other questions go to the role that owns the answer or to the CTO agent. Your answers go into `brief.md` word for word.

Nothing moves on without your answer. Silence is not approval.

## Running unattended

Between runs, after your answers and when you resume, the dispatcher asks `tick.ts` what comes next. The script reads the book and, with the [status line](install.md#show-usage-in-the-status-line) set up, your usage figures.

| Answer | What happens |
|---|---|
| `relaunch` | The next run starts. |
| `wait until <time>` | The flow waits for a usage limit to reset. The dispatcher tells you `resume team flow <slug> after <time>` and ends its turn. |
| `ask user` | A question, a gate or a problem needs you, or [another session](#one-session-at-a-time) may hold the flow. |
| `done` | The flow is over. This happens only after you approve the handover gate, so a flow with nothing left to run is not finished yet. |

### Usage limits

These apply in Claude Code.

- With the status line set up, the flow waits before it starts a run when the 5-hour window is at least 90 % used or the 7-day window at least 95 % used.
- When a usage limit kills agents, the dispatcher starts a new run from the current book right away, unless the rule above makes it wait. Finished work stays done, and an agent that died starts its work order again. It does this twice per stage. The third time it waits for the reset. If it cannot read a reset time from the limit message, it starts a new run only once and then asks you.
- When the reset is more than 24 hours away, the flow stops instead of waiting and prints `stop: reset >24 h · worktrees kept`. When a limit kills agents, this already happens the second time.

Claude Code can also pause a run at a limit and wait by itself, a limited number of times per run. A relaunched flow is a new run, so it should get that allowance again. I infer this and have not observed it at a real limit.

### Waking after a reset

In Claude Code a plugin monitor wakes the flow. 2 to 3 minutes after the reset it prints `agentic-team wake: usage reset <HH:MM ±HH:MM> passed · resume team flow <slug>` into your session, and the dispatcher carries on. The session has to stay open, and you must have started it in the directory that holds the flow's `.agent-docs/`.

No line comes when the monitor never saw a reset time, or after a `stop: reset >24 h`. Then say `resume team flow <slug>` yourself once the limit has reset, at the time the flow printed if it printed one.

Codex and OpenCode have no status line, stage runs or wake.

### One session at a time

Close the first session before you continue a flow in another one. If you continue while the first session's run is still going, both sessions run the same work orders.

A second session in the same checkout may resume the flow, or get its [wake line](#waking-after-a-reset), while the first session runs or waits for it. The second session then starts nothing, changes nothing and asks you to choose `Continue here` or `Leave it to the other session`. The question shows one of these lines, followed by `continue here only after you close that session`:

- `process <pid> in another session runs or waits for this flow`
- `process <pid> started this flow; this session cannot see whether it still runs`

`Continue here` gives this session the flow, and the first session gets the same question if it comes back. `Leave it to the other session` changes nothing.

Once the first session is closed or restarted, the next one carries on without a question on macOS and Linux. The exception is Linux and WSL2 with Claude Code's sandbox or `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`, which hide other processes from the session. There you get one question after a restart, and you answer `Continue here`.

One checkout used from both the host and a container, or from two containers, is not covered. Codex and OpenCode sessions do not hold a flow, so two of them are not told about each other. While an open Claude Code session holds the flow, they are asked too.

### When nothing can run

If nothing can run and you have not approved a handover, the flow adds one `Stalled flow` work order for the `cto` agent to find the missing step. If the flow is still unchanged after that, it asks you and names the ids that are stuck.

## Roles

Each role runs as the agent `agentic-team:<role>`, with the tools and the model set in its file under `agents/`.

| Role | Model | Delivers |
|---|---|---|
| `research-lead` | opus | `research-plan.md`: the research questions, their sources and the model and effort each runs with |
| `researcher` | sonnet | `research/<slice>.md`: verified facts with paths, versions and sources for one question |
| `research-synthesizer` | opus | `research.md`: checked facts, approaches with trade-offs and a recommendation |
| `product-analyst` | sonnet | `prd.md`: user stories, measurable acceptance criteria, scope in and out |
| `designer` | opus | `ui-spec.md` for new screens and flows, or a UX review |
| `architect` | opus | `technical-design.md` and `roadmap.md`: components, interfaces, error handling, testing strategy |
| `planner` | opus | `plan.md` and one self-contained packet per task |
| `engineer` | opus | one task built test first and committed |
| `qa-verifier` | opus | a verdict per task against its spec and acceptance criteria |
| `code-reviewer` | opus | a review of a diff, branch or PR for correctness and regressions |
| `security-reviewer` | opus | a security review of a design or diff |
| `performance-reviewer` | opus | a review of query cost, caching, job load and bundle size |
| `compliance-auditor` | sonnet | `compliance-audit.md`: every requirement mapped to code and test, gaps rated |
| `cto` | fable | decisions on blocking technical questions, role conflicts and missing targets |
| `git-manager` | sonnet | baseline and full test runs, landing conflicts and errors, clean-up |
| `tech-writer` | sonnet | repository docs and `handover.md` |

A work order can set another model in its `Model:` line and another reasoning effort in its `Effort:` line. Codex and OpenCode ignore both lines and the effort in the agent files, and run every agent on the model your host configuration sets.

## Use one agent on its own

You can call one role for a single review, design or change without a flow. The agent then works from your request and the repository and replies with its status and any problems. When it needs something it cannot find out from either, such as the test command of a project without a manifest, it asks you. On `main`, `master`, `dev`, `develop` or `staging` it changes and commits nothing and tells you so.

- Claude Code: name the agent in your request, for example "use the `agentic-team:code-reviewer` agent to review this branch".
- Codex: ask Codex to spawn `agentic-team:<role>`. The agent runs with your session's sandbox and tools, so a reviewer is read-only only when you started Codex read-only.
- OpenCode: ask for `agentic-team:<role>`. The agent keeps the tool limits of its file.

## The book

Agents and the dispatcher add to `book.md` only through `book.ts` and `flow.ts` in `skills/agentic-team-flow/scripts/`, and `tick.ts` there adds only the `Stalled flow` work order. The script numbers the entries, validates the whole book before every write and lets one writer in at a time, so agents that finish together do not take the same number. Do not edit the book while agents run: the flow then stops and shows what changed. It stays stopped, also after `/clear`, until you repair `book.md` or delete the `run-stop` file next to it.
