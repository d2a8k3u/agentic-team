# Install

Claude Code installs agentic-team as a plugin and runs every step of the flow. On Codex and OpenCode you install the flow skill and the agents from a clone of this repository, and a few steps become yours to do by hand.

## Requirements

- Python 3.11 or newer as `python3`, on every host. The flow runs `book.py`, `flow.py` and `stack.py` with it, and Codex and OpenCode also run the installer with it. The Python that ships with macOS is older; check with `python3 --version`.
- git. Engineers build each task in its own worktree, and the git manager lands it.

## Claude Code

```sh
claude plugin marketplace add d2a8k3u/claude-marketplace
claude plugin install agentic-team@d2a8k3u-construct
```

The agents are then available as `agentic-team:<role>`, for example `agentic-team:engineer`. To remove the plugin:

```sh
claude plugin uninstall agentic-team@d2a8k3u-construct
```

## Codex

Install from the root of your clone:

```sh
python3 hosts/host_install.py codex
```

This puts the flow skill and the skills it bundles into `~/.agents/skills/agentic-team-flow` and one file per agent into `~/.codex/agents/agentic-team-<role>.toml`. It refuses to overwrite a file it did not install or that you changed since, and names the file.

### Start Codex

Start Codex from the main checkout of your project, the directory that holds `.git`, not from a linked worktree:

```sh
gcd=$(git rev-parse --path-format=absolute --git-common-dir)
codex -a never -s workspace-write -c tool_output_token_limit=8000 -c "sandbox_workspace_write.writable_roots=[\"$gcd/refs\",\"$gcd/objects\",\"$gcd/logs\",\"$gcd/worktrees\",\"$gcd/packed-refs\",\"$gcd/packed-refs.lock\"]"
```

The writable roots let agents create worktrees and commit in them, while `.git/config`, the hooks and the index of your checkout stay read-only. Network access stays off, and with `-a never` no command leaves the sandbox at an agent's request. Without `tool_output_token_limit=8000` Codex cuts the middle out of the skill file when the model reads it.

### What you do by hand on Codex

- Land each work order yourself. Landing fails inside the Codex sandbox, so the git manager asks you to do it. Run this in your own terminal from the project directory and paste the line it prints into the chat:

  ```sh
  python3 ~/.agents/skills/agentic-team-flow/scripts/flow.py land <book> WO-<n> --outside-sandbox
  ```

  `<book>` is the path to the flow's `book.md` and `WO-<n>` the work order to land. The command acts only on the repository you run it in, runs no git hooks and keeps the worktree and the branch. It refuses a checkout that is not the main one, and a git config whose include path points into the project or a temporary directory. Every relative include in `.git/config` counts, so give such an include an absolute path outside the project.
- Answer questions in the chat. Codex offers its question dialog only in Plan mode, so the dispatcher asks in plain text.
- Start Codex read-only when you want a read-only reviewer. Every agent runs with the sandbox and tools of your session, not the limits in its own file.

Files the agents wrote run outside the sandbox as soon as your own tools run them: tests, build scripts, hooks kept in the project, a nested repository.

### Uninstall from Codex

```sh
python3 hosts/host_install.py codex --uninstall
```

It removes only the files it installed, and refuses to remove one you changed since.

## OpenCode

Install from the root of your clone:

```sh
python3 hosts/host_install.py opencode
```

This puts the flow skill and the skills it bundles into `~/.config/opencode/skills/agentic-team-flow` and one file per agent into `~/.config/opencode/agents/`. Start OpenCode as usual with `opencode`.

Each agent keeps the tool limits of its file, and your global OpenCode rules still apply on top: your deny and ask rules, including the ask rule for `.env` files, hold for every agent. The limits do not cover tools from OpenCode plugins whose names contain no `_`. Questions arrive as messages in the chat.

### Uninstall from OpenCode

```sh
python3 hosts/host_install.py opencode --uninstall
```

## Differences on Codex and OpenCode

- The flow runs without the Claude Code workflow tool. The dispatcher follows the loop written in the skill instead and runs at most three agents at once.
- The `Model:` line of a work order has no effect. Every agent runs on the model your host configuration sets.

I tested Codex 0.154.0 and OpenCode v2.2.5 on macOS only, driving them with a scripted model, so this shows the installation and the flow mechanics work but says nothing about how a real model behaves there. The agent permissions allow the scratch path `/private/tmp/cm-flow-*`, which exists only on macOS, so Linux and Windows are untested.
