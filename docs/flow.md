# How the flow works

A team flow takes one request through research, requirements, design, a plan, the build and an audit. The session you talk to only dispatches: it starts the agents, checks the book after every result and brings questions and gates to you. The agents do the work and write everything into the book.

## Start and resume

Describe the change in a session and ask for a team flow. The dispatcher creates a directory in your project and writes your request into `brief.md`. Say "simplified" or "faster" to skip research, requirements and design and start with the plan. You still approve the plan before anything is built.

Everything the flow knows is in that directory, not in the conversation. After a break, run `/clear` and say `resume team flow <slug>`.

```
.agent-docs/<YYYY-MM-DD>-<slug>/
  brief.md               your request and your answers, word for word
  book.md                work orders, questions, decisions and results
  book-M<k>.md           the entries of a finished milestone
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
  retro/                 proposals from the retro
  logs/                  output of the git manager's commands
  tick.json              what the flow remembers between runs
  restarts.json          the record behind `relaunches by hand`
  flow-active            present while a run is going or the flow waits, read by the wake monitor
  queue.json             what you steered, paused or resumed
  deferred/              delete commands set aside until the handover
  status.md              where the flow stands, generated
```

When the request spans several milestones, `prd.md`, `technical-design.md`, `td-review.md`, `plan.md` and `compliance-audit.md` exist once per milestone with the suffix `-M<k>`.

Each task is built in its own git worktree in `.agent-docs/worktrees/`, and the agents keep their scratch files there. A `.gitignore` in that folder keeps it out of git in your checkout. At the end of each milestone and of the flow, the git manager removes the flow's scratch files and the worktree and branch of every task that landed. A task whose work did not land keeps its worktree and branch, and you are asked what to do with them.

Agents commit after each working step on the task's branch. An agent that takes over a task continues there, and each task still lands as one commit.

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
| Technical design | The architect writes `technical-design.md`. Every design then gets an independent review against the code before planning, by the reviewer for its main risk, who writes `td-review.md`. One wrong fact sends the design back to the architect, and a second failed review goes to the `cto` agent. |
| Plan | The planner writes `plan.md` and one packet per task. |
| Design gate | You read the requirements, the design and the plan, then approve or say what to change. |
| Build and QA | Engineers build each task test first, as soon as the tasks it depends on have landed. When an agent records a finished task, the flow script tests and lands its commit, then opens what follows: QA, reviews of high-risk tasks, fixes and the next tasks. A failing test opens a fix, and the commit still lands. The git manager handles the baseline, landing conflicts and errors, the full test run and clean-up. |
| Audit | The compliance auditor maps every requirement to code and tests. A gap within the requirements goes back to the role that owns it, a gap that adds a requirement becomes a question to you. |
| Docs and handover | The tech writer updates the docs and writes `handover.md`. |
| Handover gate | You approve `handover.md` and decide which [commands set aside](#commands-set-aside-until-the-handover) run. You also see the flow's [success numbers](#success-numbers-and-retro). |
| Retro | In Claude Code, after you approve the handover, one agent writes [proposals](#success-numbers-and-retro) for a cheaper next flow. |

In Claude Code the dispatcher runs the agents between gates through the `team-flow` workflow, at most five at a time. One run covers one stage: the research, the design of a milestone up to its gate, its build, or its audit with docs and handover. When the flow reaches the next stage, or a run has started 40 agents, the run lets its agents finish and the dispatcher starts a new one without asking you. Codex and OpenCode have no workflow tool, so there the dispatcher follows the same loop step by step, without stage runs.

## Questions and gates

Agents ask you when the answer changes scope or an approved acceptance criterion, and before anything destructive or outward-facing, such as a push, a deploy or a change to production data. Other questions go to the role that owns the answer or to the CTO agent. Your answers go into `brief.md` word for word.

Nothing moves on without your answer. Silence is not approval. In Claude Code, some delete commands are not asked about one at a time but [set aside until the handover](#commands-set-aside-until-the-handover).

## During a run

You can type in the session while a flow runs. The dispatcher takes what you say as a question, a change of direction, a pause or a resume. If it cannot tell whether you asked something or want something changed, it asks you.

To ask, just ask. The dispatcher answers from the flow's status and documents, and the run goes on with nothing written. In Claude Code it hands a question that needs the code to the read-only `agentic-team:flow-reader` agent. `status.md` next to `book.md` shows the stage, how much is queued and set aside, the open work orders and questions and the last results. The flow's scripts generate it. A work order listed there as open does not prove that an agent is running.

### Steer

Say what should change, in up to 8,000 characters. The dispatcher stores your words as you typed them and shows `queued … applies when the next agent finishes`. Agents already running finish and no new one starts. Then the `cto` agent works the change into the documents before anything else and withdraws the work it replaces. A change of scope or of an acceptance criterion that you did not state comes back to you as a question. An agent may still start in the moment your message arrives. It changes nothing.

Your words go into `brief.md`, and the dispatcher shows one `applied` line for each thing the flow took from the queue. If you see one for something you did not type, pause the flow and check `brief.md`. The one exception is [`applied pause again`](#pause-and-resume).

### Pause and resume

Ask the dispatcher to pause. Running agents finish, then the flow stands still. It stays paused after `/clear`, in a new session and after a usage limit has reset, until you say `resume team flow <slug>`. What you steer while it is paused applies when you resume. Asking to resume a flow that is not paused queues nothing and prints `not paused · nothing queued`.

Writing into the book does not end a pause. When the book says the flow runs again but the queue holds no resume from you, the flow records the pause again, starts nothing and shows `applied pause again · DEC-<n> ended the pause without a resume from you`, with `the book` in place of `DEC-<n>` when it cannot name a decision. Say `resume team flow <slug>` if you want the flow to run. This is not a hard lock. An agent that writes a resume into `queue.json` itself can still end the pause, and that resume shows as an `applied` line.

To stop the running agents at once, use Claude Code's own pause: open the run in `/workflows` and press `p`.

### Commands set aside until the handover

In Claude Code, an agent of a running flow cannot delete with these commands on its own:

- `rm` with `-r`, `-R` or `--recursive`
- `find` with `-delete` or `-exec rm`
- `git clean -f`, unless it is a dry run
- `git branch -D`
- `git worktree remove --force`

The whole call does not run and the agent carries on without it. At the handover you see each command with its folder, apart from your approval of `handover.md`, and choose to run all, none or some. Nothing runs without your answer. With nothing set aside, the list reads `deferred: none`.

A command you approve runs at most once, in its folder, and not at all when the folder is gone. Globs and `$(…)` pick their targets at that moment, not when the agent sent the command. Your own permission rules judge it again, so you can get one more prompt.

When one call mixes such a delete with other work, the agent is told to send the delete alone. When the flow cannot record a command, for example one over 4 KiB or with 100 already waiting, the command still does not run and the agent asks you. A `git push` by a flow agent is refused and comes to you as a question.

The commands are kept in `deferred/` in the flow's folder. Only your user can read it and git ignores it. It can hold a secret when an agent typed one into a command.

This guards against accidents. It is not a sandbox, and it does not catch:

- deletes made by a script, an alias or another tool
- `find` with `-execdir`, `-ok` or `-okdir`
- a delete or push behind `command`, `exec`, `eval`, `nice`, `env -S`, `time -p`, `zsh -c`, `rtk err`, `rtk test`, `rtk summary`, `rtk run` or any wrapper other than `sudo`, `env`, `timeout`, `nohup`, `time`, `xargs` and `rtk`
- commands in a heredoc fed to `bash` or inside `function f { … }`
- shortened git options such as `--forc`, `git clean -f --excl -n`, `git clean -f -n --no-dry-run` and `git -c clean.requireForce=false clean -d`
- commands after text that the check takes for a heredoc or a comment: `$[1<<2]`, `let y=1<<2`, backticks escaped inside backticks, `# …` inside backticks, `${x% #*}`, a heredoc end word split with `\`, and `$(cat <<EOF` with a body line that ends in `EOF)`
- `git reset --hard`, `git checkout` or `git restore` of paths, and `git stash drop`
- calls of agents still running after you `/clear` the session during a run
- calls in a session you started in a folder above the project
- what the `retro` agent runs when the check fails, crashes or times out: those commands follow your permission rules

The same check refuses a Bash call over 1 MiB in every Claude Code session with the plugin, your own included. Nothing in the call runs. Write the data to a file first, then run a short command.

Apart from that size limit, your own session's commands and agents you use without a flow are not checked, except the `retro` agent, whose Bash is held to [its list](#success-numbers-and-retro) in every Claude Code session. Nothing is checked on Codex and OpenCode. If the check itself fails, the command goes on to your normal permission rules. I checked on Claude Code 2.1.358 that such a refusal holds inside a flow's agents. Older versions are untested.

## Running unattended

Between runs, after your answers and when you resume, the dispatcher asks `tick.ts` what comes next. The script applies what you steered, paused or resumed. It reads the book and, with the [status line](install.md#show-usage-in-the-status-line) set up, your usage figures.

| Answer | What happens |
|---|---|
| `relaunch` | The next run starts. |
| `wait until <time>` | The flow waits for a usage limit to reset. The dispatcher tells you `resume team flow <slug> after <time>` and ends its turn. In Claude Code it also names the [wake command](#waking-after-a-reset), unless the reset is more than 24 hours away. |
| `ask user` | A question, a gate or a problem needs you, the flow is [paused](#pause-and-resume), or [another session](#one-session-per-flow) may hold the flow. |
| `done` | The flow is over. This happens only after you approve the handover gate, so a flow with nothing left to run is not finished yet. In Claude Code the [retro](#success-numbers-and-retro) runs first. |

### Usage limits

These apply in Claude Code.

- With the status line set up, the flow waits before it starts a run when the 5-hour window is at least 90 % used or the 7-day window at least 95 % used.
- When a usage limit kills agents, the dispatcher starts a new run from the current book right away, unless the rule above makes it wait. Finished work stays done, and an agent that died starts its work order again. It does this twice per stage. The third time it waits for the reset. If it cannot read a reset time from the limit message, it starts a new run only once and then asks you.
- When the reset is more than 24 hours away, the flow stops instead of waiting and prints `stop: reset >24 h · worktrees kept`. When a limit kills agents, this already happens the second time.

Claude Code can also pause a run at a limit and wait by itself, a limited number of times per run. A relaunched flow is a new run, so it should get that allowance again. I infer this and have not observed it at a real limit.

### Waking after a reset

In Claude Code a plugin monitor can wake the flow, but only after you turn it on. Type `/agentic-team:wake` once in the session that runs the flow, best when you start or resume it, and keep the session open. The answer is `wake on · this session resumes a waiting flow after a usage reset`. The session must have been started in the directory that holds the flow's `.agent-docs/`.

2 to 3 minutes after the reset the monitor prints `agentic-team wake: usage reset <HH:MM ±HH:MM> passed · resume team flow <slug>` into your session, and the dispatcher carries on. You can also type the command while the flow already waits, even if the reset has passed in the meantime.

The monitor stays on after `/clear` and still prints the line, but Claude does not always resume on it there. It may ask you to type `resume team flow <slug>` yourself.

To turn the wake off, stop the monitor in `/tasks`. Closing or restarting the session stops it too, so type the command again afterwards. The flow cannot tell whether the monitor runs, so it names the command at every wait. Typing it twice does no harm.

No line comes when you did not type the command, when the monitor never saw a reset time, or after a `stop: reset >24 h`. Then say `resume team flow <slug>` yourself once the limit has reset, at the time the flow printed if it printed one.

Codex and OpenCode have no status line, stage runs or wake.

### One session per flow

A flow runs in one session. Close that session before you continue the same flow in another one. If you continue while the first session's run is still going, both sessions run the same work orders.

Different flows can run in parallel sessions. In one repository, give each flow its own worktree, its own branch and its own name, the `<slug>`. The flow's branch has to be checked out where the flow runs, and two flows with the same name share their task branches. If two flows of one repository already had open work when you updated the plugin, finish one of them before you run them side by side, because their task branches carry no flow name. Two flows over [several repositories](#several-repositories) can share the folder that holds them. On Codex, a second flow in a single repository needs its own clone, because landing from your own terminal refuses a linked worktree.

A second session in the same checkout may resume the flow, or get its [wake line](#waking-after-a-reset), while the first session runs or waits for it. The second session then starts nothing, changes nothing and asks you to choose `Continue here` or `Leave it to the other session`. The question shows one of these lines, followed by `continue here only after you close that session`:

- `process <pid> in another session runs or waits for this flow`
- `process <pid> started this flow; this session cannot see whether it still runs`

`Continue here` gives this session the flow, and the first session gets the same question if it comes back. `Leave it to the other session` changes nothing.

Once the first session is closed or restarted, the next one carries on without a question on macOS and Linux. You still get one question, and answer `Continue here`, in three cases: the next session is Codex or OpenCode, it runs in a container whose process ids are still below 300, or it runs on Linux or WSL2 with Claude Code's sandbox or `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`, which hide other processes from the session.

One checkout used from both the host and a container, or from two containers, is not covered. Codex and OpenCode sessions do not hold a flow, so two of them are not told about each other. While a Claude Code session holds the flow, they are asked too.

### When nothing can run

If nothing can run and you have not approved a handover, the flow adds one `Stalled flow` work order for the `cto` agent to find the missing step. If the flow is still unchanged after that, it asks you and names the ids that are stuck.

## Success numbers and retro

At the handover gate you see three numbers about the flow:

- `relaunches by hand`: runs started after you approved the first design that needed a message from you, because of a stall, an error, a limit the flow could not wait out, a stop, or a new session over an unfinished run. Gates, questions, steering and pause are not counted, and neither is a message to a session that sat idle while holding a result.
- `critical + moderate gaps`: the gaps of those two ratings that the audits found, closed ones included.
- `second QA FAILs`: tasks or gap fixes that failed QA at least twice.

`unknown (<reason>)` stands where a number cannot be read. It is never shown as 0. `relaunches by hand` is counted from `restarts.json` in the flow's folder, and deleting that file makes the number unknown.

To print the numbers at any time, run this from a clone of this repository:

```sh
node skills/agentic-team-flow/scripts/book.ts metrics <book>
```

### Retro

After you approve the handover, one `agentic-team:retro` agent reads the flow's books, audits and design reviews and writes what would have made the flow cheaper to `retro/<DEC-n>.md` in the flow's folder. `<DEC-n>` is the decision that records your approval. Nothing is applied: you decide what to change. Besides that file, the agent only adds its result to the book, and its Bash runs only `book.ts` with `check`, `next`, `show`, `status`, `ids` or `metrics`, and `retro.ts record`.

The retro gets one try, and the flow is done whether it works or not. The dispatcher shows one of these:

- the path of the proposals
- `retro missing`, when the agent left no result, with `(usage reserve)` when your usage was too close to a limit to start it
- `retro skipped: needs Claude Code`, on Codex and OpenCode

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
| `cto` | fable | decisions on blocking technical questions, role conflicts and missing targets, and your [steering](#steer) worked into the documents |
| `git-manager` | sonnet | baseline and full test runs, landing conflicts and errors, clean-up |
| `tech-writer` | sonnet | repository docs and `handover.md` |
| `retro` | opus | [proposals](#retro) for a cheaper next flow, after you approve the handover |
| `flow-reader` | sonnet | answers to your questions [during a run](#during-a-run), read only |

A work order can set another model in its `Model:` line and another reasoning effort in its `Effort:` line. Codex and OpenCode ignore both lines and the effort in the agent files, and run every agent on the model your host configuration sets.

## Use one agent on its own

You can call one role for a single review, design or change without a flow. The agent then works from your request and the repository and replies with its status and any problems. When it needs something it cannot find out from either, such as the test command of a project without a manifest, it asks you. On `main`, `master`, `dev`, `develop` or `staging` it changes and commits nothing and tells you so.

- Claude Code: name the agent in your request, for example "use the `agentic-team:code-reviewer` agent to review this branch".
- Codex: ask Codex to spawn `agentic-team:<role>`. The agent runs with your session's sandbox and tools, so a reviewer is read-only only when you started Codex read-only.
- OpenCode: ask for `agentic-team:<role>`. The agent keeps the tool limits of its file.

## The book

Agents and the dispatcher add to `book.md` only through `book.ts`, `flow.ts`, `deferred.ts` and `retro.ts` in `skills/agentic-team-flow/scripts/`. `tick.ts` there adds only its own entries: the `Stalled flow` work order, a `Queue applied` decision when it applies your queue, with a `Steering` work order if you steered, the `Retro` work order and a `Retro missing` decision when the retro left no result. The script numbers the entries, validates the whole book before every write and lets one writer in at a time, so agents that finish together do not take the same number. Do not edit the book while agents run: the flow then stops and shows what changed. It stays stopped, also after `/clear`, until you repair `book.md` or delete the `run-stop` file next to it.

When a further milestone starts, the finished one's entries move from `book.md` to `book-M<k>.md` next to it. Open work orders and questions stay in `book.md`. Do not edit or delete the `book-M<k>.md` files: the flow then stops and names the file, and you restore it to go on.
