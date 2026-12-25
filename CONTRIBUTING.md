# Contributing

## Set up

```sh
git clone git@github.com:d2a8k3u/agentic-team.git
cd agentic-team
npm ci
```

You need Node 22.18 or newer and [Git LFS](https://git-lfs.com) (`git-lfs` on your `PATH`), which the tests run. `claude plugin validate .` also needs the Claude Code CLI.

## Make a change

1. Create a branch from `main`.
2. When you change a file in `agents/` or a skill an agent preloads, run `node ci/host_agents.ts` and commit the regenerated files under `hosts/` with it.
3. When you change `skills/agentic-team-flow/scripts/guard.ts` or a script it imports, run `npm run compile` and commit `skills/agentic-team-flow/compiled/` with it. Claude Code starts that hook before every Bash call, and plain JavaScript starts about three times faster there.
4. Run the checks below until they pass. CI runs the same list.
5. Add a line to [Changelog](CHANGELOG.md) for a change users notice.
6. Commit with [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): description`.
7. Open a pull request. Tests that measure speed have `p95` in their name and run one at a time after the others.

```sh
npm run check
node ci/check_agents.ts
node ci/host_agents.ts --check
claude plugin validate .
```

## Code style

- The flow scripts and the installer use Node built-ins only, with no runtime dependency, so users install nothing besides the plugin.
- No comments. Names and structure carry the meaning; rationale belongs in the commit message.
- Agent and skill texts name no framework, database or other stack. Stack rules belong in the bars under `skills/agentic-team-flow/references/bars/`; `node ci/check_agents.ts` rejects them anywhere else.
- Never weaken a test to make a change pass; the tests define the contract.

## Report an issue

Open an issue with the [bug report form](https://github.com/d2a8k3u/agentic-team/issues/new?template=bug_report.yml). Ask questions in [Discussions](https://github.com/d2a8k3u/agentic-team/discussions). Report a vulnerability privately as the [Security policy](SECURITY.md) describes.
