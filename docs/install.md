# Install

Claude Code installs agentic-team as a plugin and runs every step of the flow. On Codex and OpenCode you install the flow skill and the agents from a clone of this repository, and a few steps become yours to do by hand.

## Requirements

- macOS or Linux. The flow's scripts do not run on native Windows.
- Node 22.18 or newer as `node`, on every host. The flow runs `book.ts`, `deferred.ts`, `flow.ts`, `queue.ts`, `retro.ts`, `stack.ts` and `tick.ts` with it, Claude Code runs the plugin's hooks with it and Codex and OpenCode run the installer with it. Check with `node --version`.
- git. Engineers build each task in its own worktree, and the flow script lands it.
- Claude Code 2.1.352 or newer for the plugin. Check with `claude --version`.

## Claude Code

```sh
claude plugin marketplace add d2a8k3u/claude-marketplace
claude plugin install agentic-team@d2a8k3u-construct
```

The agents are then available as `agentic-team:<role>`, for example `agentic-team:engineer`. To remove the plugin:

```sh
claude plugin uninstall agentic-team@d2a8k3u-construct
```

Restart Claude Code after you install or update the plugin, so its hooks and wake command load. Until then `/agentic-team:wake` brings no wake line and no delete command is set aside.

The plugin starts no background monitor by itself. To have a waiting flow resume after a usage reset, type [`/agentic-team:wake`](flow.md#waking-after-a-reset) in the session that runs it, and type it again after a restart.

One of the hooks reads every Bash command. It refuses some [deletes and pushes by a flow's agents](flow.md#commands-set-aside-until-the-handover), and any Bash call over 1 MiB, yours included.

### Keep the plugin out of reach of the sandbox

The plugin's hooks, wake monitor and status line run outside Claude Code's sandbox. Whatever sandboxed commands can write into their code then runs outside it too.

- Never load the plugin from a directory sandboxed commands can write: your project, a linked worktree, a directory added with `--add-dir` or a temporary directory. A plugin loaded from your project or a linked worktree also gets no status line script.
- Never add the plugin's data folder (`<data>` below) to `sandbox.filesystem.allowWrite` or to an `Edit` allow rule. Agents could then rewrite the code your status line runs outside the sandbox.

### Show usage in the status line

This is optional. With it the flow sees your 5-hour and 7-day usage, so it can [wait before a run](flow.md#usage-limits) instead of losing agents to a limit, and your status line shows both, for example `5h 40% · 7d 12%`. It replaces a status line you already have.

1. Start a flow. The dispatcher shows a line that ends in `status line: node "<data>/statusline.mjs"`.
2. Add `statusLine` to `~/.claude/settings.json`, with `<data>` replaced by the folder from that line:

```json
{
  "statusLine": {
    "type": "command",
    "command": "node \"<data>/statusline.mjs\"",
    "refreshInterval": 30
  }
}
```

The plugin writes `statusline.mjs` when a session starts. The script stores only the usage percentages, their reset times and the time of writing, in `usage.json` next to it.

Instead of the figures the status line can show one of these:

- `usage: no data`: Claude Code sent no usage figures.
- `usage: off · {reason}`: the script did not run the plugin's code and stored nothing. `session can write the plugin` means the plugin is inside your project or an added directory, or one of them is inside the plugin. `session dirs unknown` means Claude Code did not say which directories the session has. Any other reason is a file system error code.
- `usage not saved: {code}`: the script could not write `usage.json`, so the flow does not see the new figures.

At session start the plugin removes `statusline.mjs` when it is loaded from your project or a linked worktree. Uninstalling the plugin runs none of its scripts, so remove the `statusLine` setting yourself.

### Resume by hand

When a flow waits for a usage limit and no [wake line](flow.md#waking-after-a-reset) comes, say `resume team flow <slug>` once the limit has reset, at the time the flow printed if it printed one. You can run `/clear` first. No line comes in a session where you did not type `/agentic-team:wake`, and a restart turns the wake off until you type it again.

## Codex

Install from the root of your clone:

```sh
node hosts/host_install.ts codex
```

This puts the flow skill and the skills it bundles into `~/.agents/skills/agentic-team-flow` and one file per agent into `~/.codex/agents/agentic-team-<role>.toml`. It refuses to overwrite a file it did not install or that you changed since, and names the file.

### Start Codex

Start Codex from the main checkout of your project, the directory that holds `.git`, not from a linked worktree:

```sh
gcd=$(git rev-parse --path-format=absolute --git-common-dir)
codex -a never -s workspace-write -c tool_output_token_limit=8000 -c "sandbox_workspace_write.writable_roots=[\"$gcd/refs\",\"$gcd/objects\",\"$gcd/logs\",\"$gcd/worktrees\",\"$gcd/packed-refs\",\"$gcd/packed-refs.lock\"]"
```

The writable roots let agents create worktrees and commit in them, while `.git/config`, the hooks and the index of your checkout stay read-only. Network access stays off, and with `-a never` no command leaves the sandbox at an agent's request. Without `tool_output_token_limit=8000` Codex cuts the middle out of the skill file when the model reads it.

### Start Codex in a folder of repositories

For a flow across [several repositories](flow.md#several-repositories), start Codex from the folder that holds them. Codex protects only the `.git` of the folder it starts in, so without this profile agents could change the git config and hooks of every repository below it, and your own git commands would then run what they put there. The profile keeps each repository's `.git` read-only except what worktrees and commits need:

```sh
roots='"."="write"'
for git in */.git; do
  [ -d "$git" ] || continue
  roots="$roots,\"$git\"=\"read\""
  for p in refs objects logs worktrees packed-refs packed-refs.lock; do
    roots="$roots,\"$git/$p\"=\"write\""
  done
done
codex -a never -c tool_output_token_limit=8000 -c 'default_permissions="agentic-team"' -c "permissions.agentic-team.filesystem={\":root\"=\"read\",\":tmpdir\"=\"write\",\":slash_tmp\"=\"write\",\":workspace_roots\"={$roots}}"
```

The profile covers the repositories that are there when Codex starts, so restart Codex after you add one. Work lands inside the sandbox in this setup, so you don't land anything by hand.

### What you do by hand on Codex

- In a single repository, land each work order yourself. Landing fails inside the Codex sandbox, so the git manager asks you to do it after a landing error. Run this only when it asks, in your own terminal from the project directory, and paste the line it prints into the chat:

  ```sh
  node ~/.agents/skills/agentic-team-flow/scripts/flow.ts land <book> WO-<n>
  ```

  `<book>` is the path to the flow's `book.md` and `WO-<n>` the work order to land. Never add `--in-session` in your own terminal: it runs the task's test commands and your git hooks outside the sandbox. Without it, the command records the landing in the book, acts only on the repository you run it in, runs no git hooks and none of the task's test commands, and keeps the worktree and the branch. It downloads no Git LFS files: they land as pointer files, and `git lfs pull` fetches them when you want them. Before you run it, read `.lfsconfig` on the branch: it can point Git LFS at another server, and work that landed from inside a session may have changed it. The command refuses a task that changes `.lfsconfig` and prints `<branch> changes the Git LFS config .lfsconfig`. Paste that line into the chat too. If you want the change, review it and commit it to the flow's branch yourself; the task lands once its own commit no longer touches the file. The command also refuses a checkout that is not the main one, and a git config whose include path points into the project or a temporary directory. Every relative include in `.git/config` counts, so give such an include an absolute path outside the project.
- Answer questions in the chat. Codex offers its question dialog only in Plan mode, so the dispatcher asks in plain text.
- Start Codex read-only when you want a read-only reviewer. Every agent runs with the sandbox and tools of your session, not the limits in its own file.

Files the agents wrote run outside the sandbox as soon as your own tools run them: tests, build scripts, hooks kept in the project, a nested repository.

### Uninstall from Codex

```sh
node hosts/host_install.ts codex --uninstall
```

It removes only the files it installed, and refuses to remove one you changed since.

## OpenCode

Install from the root of your clone:

```sh
node hosts/host_install.ts opencode
```

This puts the flow skill and the skills it bundles into `~/.config/opencode/skills/agentic-team-flow` and one file per agent into `~/.config/opencode/agents/`. Start OpenCode as usual with `opencode`.

Each agent keeps the tool limits of its file, and your global OpenCode rules still apply on top: your deny and ask rules, including the ask rule for `.env` files, hold for every agent. The limits do not cover tools from OpenCode plugins whose names contain no `_`. Questions arrive as messages in the chat.

### Uninstall from OpenCode

```sh
node hosts/host_install.ts opencode --uninstall
```

## Differences on Codex and OpenCode

- The flow runs without the Claude Code workflow tool. The dispatcher follows the loop written in the skill instead and runs at most five agents at once.
- [Steering, pause and `status.md`](flow.md#during-a-run) go through that loop. The `agentic-team:flow-reader` and `agentic-team:retro` agents are not installed.
- No hook runs, so no delete command is [set aside](flow.md#commands-set-aside-until-the-handover) and the flow refuses no `git push`.
- No [retro](flow.md#success-numbers-and-retro) runs. After you approve the handover the flow says `retro skipped: needs Claude Code`.
- The `Model:` line of a work order has no effect. Every agent runs on the model your host configuration sets.
- There is no status line, stage runs or wake after a usage limit. Resume a stopped flow yourself.

I tested Codex 0.154.0 and OpenCode v2.2.5 on macOS only, driving them with a scripted model, so this shows the installation and the flow mechanics work but says nothing about how a real model behaves there. Steering, pause and questions during a run are untested there, and so is Linux.
