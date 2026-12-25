# Changelog

## 1.0.0 (2026-12-25)

- Breaking: the flow needs Node 22.18 or newer as `node` on every host, in place of Python 3.11. On Codex and OpenCode, update your clone and run `node hosts/host_install.ts <host>`. See [Requirements](docs/install.md#requirements).
- Breaking: finish every flow you started on 0.4.0 before you update. The new scripts check more of `book.md` and can refuse a book that 0.4.0 wrote.
- Breaking: the plugin needs Claude Code 2.1.352 or newer.
- Breaking: the update takes a restart. Restart Claude Code after it, so the plugin's new hooks and wake command load.
- A flow runs unattended between your gates and questions: the dispatcher starts the next run itself. It can wait for a usage limit to reset, and in Claude Code it can wake up afterwards once you type `/agentic-team:wake` in the session. See [Running unattended](docs/flow.md#running-unattended).
- While a flow runs you can ask about it, steer it, pause it and resume it, and `status.md` shows where it stands. See [During a run](docs/flow.md#during-a-run).
- Several flows can run in parallel sessions, and a second session on the same flow asks you before it takes over. See [One session per flow](docs/flow.md#one-session-per-flow).
- Every technical design gets an independent review against the code before planning, not only a risky one. One wrong fact sends it back.
- Agents commit after each working step on the task's branch, and an agent that takes over continues there. One commit per task still lands.
- The handover shows how often you had to restart the flow by hand, the gaps the audits found and the repeated QA failures. After you approve it, a retro writes proposals for a cheaper next flow and applies none. See [Success numbers and retro](docs/flow.md#success-numbers-and-retro).
- New agents `flow-reader`, which answers your questions about the code during a run, and `retro`, which writes those proposals. Both are for Claude Code only.
- A finished milestone moves out of `book.md` into `book-M<k>.md`. See [The book](docs/flow.md#the-book).
- A flow's agents can no longer run the listed delete commands on their own: they are set aside until you approve them at the handover. Their `git push` is refused and comes to you as a question. See [Commands set aside until the handover](docs/flow.md#commands-set-aside-until-the-handover).
- In Claude Code, a Bash call over 1 MiB is refused in every session with the plugin, yours included.
- `flow.ts land` run in your own terminal refuses a task that changes `.lfsconfig`. See [What you do by hand on Codex](docs/install.md#what-you-do-by-hand-on-codex).
- The status line can show your 5-hour and 7-day usage, and the flow reads it to wait before a limit. See [Show usage in the status line](docs/install.md#show-usage-in-the-status-line).
- Only Claude Code sets delete commands aside, refuses a flow agent's push, runs a flow in stages, wakes it after a usage limit, has the status line and runs the retro. Steering, pause and questions during a run are untested on Codex and OpenCode.

## 0.4.0 (2026-12-16)

- A flow can start in a folder that holds several repositories side by side. Every repository the change touches gets the same branch, work lands per repository in its own worktree, and your checkouts stay on their branches. See [Several repositories](docs/flow.md#several-repositories).
- On Codex, start such a flow with the permission profile in [Start Codex in a folder of repositories](docs/install.md#start-codex-in-a-folder-of-repositories). Work then lands inside the sandbox, without a step by hand.

## 0.3.0 (2026-12-15)

- Research runs in parallel. The research lead splits the request into up to five questions, researchers answer them at the same time and the research synthesizer checks every claim before it goes into `research.md`. Requests with no precedent in the code also get prior art, papers and known failure modes.
- New agents `research-lead` and `research-synthesizer`. A flow now starts with the research lead.
- A work order can set the reasoning effort with `Effort:` and wait for other work orders with `After:`. The workflow runs up to five agents at once instead of three.

## 0.2.0 (2026-12-13)

- Breaking: worktrees and agent scratch files are in `.agent-docs/worktrees/` inside the project instead of `/tmp`, so agents never work outside the project folder. A flow started on 0.1.0 keeps its worktrees in `/tmp`: finish it before you update. [How the flow works](docs/flow.md#start-and-resume) shows where everything lives.
- At the end of each milestone and of the flow, the git manager removes the flow's scratch files and the worktrees and branches of landed tasks with `flow.py clean <book>`. Work that did not land stays, and you are asked about it.
- Agents that finish at the same time no longer take the same entry number in `book.md`, which stopped the run with `expected DONE-n`. They add entries with `flow.py append <book> <draft>`, which sets the numbers and opens the worktrees the entries name. See [The book](docs/flow.md#the-book).
- Breaking: the flow needs macOS or Linux. `book.py` and `flow.py` do not start on native Windows, because the lock on `book.md` uses Python's `fcntl` module. See [Requirements](docs/install.md#requirements).
- OpenCode agents no longer get access to `/private/tmp/cm-flow-*`.

## 0.1.0 (2026-12-11)

- The `agentic-team-flow` skill takes a request through research, requirements, design, plan, build with QA per task, audit and handover. All state is in one `book.md`, and you approve at the design and handover gates.
- 14 agents, one per role, available as `agentic-team:<role>` in a flow or on their own.
- Install for Codex and OpenCode with `python3 hosts/host_install.py <host>`.
