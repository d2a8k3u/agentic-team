# agentic-team

![A request becomes a brief and work orders in book.md, the flow stops at the design gate for approval and ends with a handover.](docs/images/banner.gif)

[![CI status](https://github.com/d2a8k3u/agentic-team/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/d2a8k3u/agentic-team/actions/workflows/ci.yml)
[![latest release](https://img.shields.io/github/v/release/d2a8k3u/agentic-team)](https://github.com/d2a8k3u/agentic-team/releases/latest)
[![license](https://img.shields.io/github/license/d2a8k3u/agentic-team)](LICENSE)
[![Node 22.18 or newer](https://img.shields.io/badge/node-%E2%89%A522.18-blue)](docs/install.md#requirements)
[![Security: A — Skills Directory](https://www.skillsdirectory.com/api/skills/d2a8k3u-agentic-team-flow/badge)](https://www.skillsdirectory.com/skills/d2a8k3u-agentic-team-flow)

A team of 18 specialist agents that takes a feature from your request to a reviewed, documented change. Researchers working in parallel, a product analyst, an architect and a planner prepare the work, engineers build it test first, QA verifies every task and an auditor checks the result against your request. Every step is a work order in one file, `book.md`, and nothing is built before you approve the plan.

It runs in Claude Code. Codex and OpenCode run the same flow with a few steps done by hand.

## Install

You need Node 22.18 or newer and git on every host: the flow runs its scripts with `node` and builds in git worktrees.

In Claude Code:

```sh
claude plugin marketplace add d2a8k3u/claude-marketplace
claude plugin install agentic-team@d2a8k3u-construct
```

For Codex, from a clone of this repository:

```sh
git clone https://github.com/d2a8k3u/agentic-team.git
cd agentic-team
node hosts/host_install.ts codex
```

For OpenCode, run the same with `opencode` in place of `codex`. Codex needs extra start flags, see [Install](docs/install.md#codex).

## Run a team flow

Describe the change in a session and ask for a team flow:

```
Team flow: add CSV export to the reports page.
```

The session becomes a dispatcher. It writes your request to `.agent-docs/<date>-<slug>/brief.md`, opens `book.md` next to it and hands the first work order to the research lead. From there each agent reads its work order from the book, does it and writes the result and the next work order back.

![Research, requirements, UI spec, technical design and plan lead to the design gate; build and QA, audit, docs and handover lead to the handover gate, and in Claude Code a retro follows it. Every technical design is reviewed. Requests that span several milestones start with a roadmap gate.](docs/images/flow.png)

You decide at two gates: the design gate, where you read the requirements, the design and the plan, and the handover gate at the end. Between them an agent asks you only when the answer changes scope or an approved acceptance criterion, or before anything destructive or outward-facing such as a push or a deploy. The flow waits until you answer.

To continue after a break, run `/clear` and say `resume team flow <slug>`. The book holds the whole state, so nothing from the old conversation is needed.

### While it runs

Between gates and questions the flow [runs on its own](docs/flow.md#running-unattended). You can keep typing in the session:

- Ask how it is going or why something was decided. The run goes on.
- [Steer](docs/flow.md#steer): say what should change. Running agents finish, then the `cto` agent works your change into the documents before anything else starts.
- [Pause](docs/flow.md#pause-and-resume): running agents finish and the flow stands still until you say `resume team flow <slug>`.

In Claude Code, type `/agentic-team:wake` once in the session if you want a flow that waits for a usage limit to [carry on after the reset](docs/flow.md#waking-after-a-reset). Keep the session open. Nothing runs in the background until you type it.

## Agents

![The agents grouped by the phase they work in, each with the model set in its file.](docs/images/roster.png)

You can also call one agent without a flow, for example "use the `agentic-team:code-reviewer` agent to review this branch". [How the flow works](docs/flow.md) lists every role and what it delivers.

## Documentation

### Using the plugin

- [Install](docs/install.md): requirements, install, start and uninstall on Claude Code, Codex and OpenCode, and what you do by hand on Codex and OpenCode
- [How the flow works](docs/flow.md): phases, gates, roles, the files a flow writes and calling one agent on its own
- [Changelog](CHANGELOG.md): what changed in each release
- [Security policy](SECURITY.md): how to report a vulnerability privately

### Developing the plugin

- [Contributing](CONTRIBUTING.md): setup, the checks CI runs, code style and where to report an issue
