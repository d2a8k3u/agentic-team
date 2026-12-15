# Changelog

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
