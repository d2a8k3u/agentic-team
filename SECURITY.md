# Security policy

## Supported versions

Security fixes go into the latest release only. Before you report, update the plugin and check that the problem is still there: `claude plugin update agentic-team@d2a8k3u-construct` on Claude Code, or `git pull` in your clone and `node hosts/host_install.ts <host>` on Codex and OpenCode.

## Report a vulnerability

Report it privately through the [vulnerability reporting form](https://github.com/d2a8k3u/agentic-team/security/advisories/new) on GitHub. Only you and the maintainers see the report. Do not open a public issue, pull request or discussion about it.

Report anything that breaks what the plugin promises about your code and your systems:

- An agent runs something destructive or outward-facing, such as a push, a deploy or a change to production data, without asking you first.
- An agent edits or commits on `main`, `master`, `dev`, `develop` or `staging`.
- `flow.ts land` run in your own terminal changes a repository other than the one you run it in, runs its git hooks or runs a task's test command.
- The Codex or OpenCode installer writes or deletes a file outside the directories [Install](docs/install.md) names, or overwrites a file it did not install.

Include the plugin version, the host and its version (Claude Code, Codex or OpenCode), the Node version, the OS and the smallest steps that show the problem. Use made-up data, never real secrets or personal data.
