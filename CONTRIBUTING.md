# Contributing

## Set up

```sh
git clone git@github.com:d2a8k3u/agentic-team.git
cd agentic-team
python3 -m pip install -r ci/dev-requirements.txt
```

You need Python 3.11 or newer. `claude plugin validate .` also needs the Claude Code CLI.

## Make a change

1. Create a branch from `main`.
2. When you change a file in `agents/` or a skill an agent preloads, run `python3 ci/host_agents.py` and commit the regenerated files under `hosts/` with it.
3. Run the checks below until they pass. CI runs the same list.
4. Add a line to [Changelog](CHANGELOG.md) for a change users notice.
5. Commit with [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): description`.
6. Open a pull request.

```sh
python3 -m pytest skills tests -q
ruff check skills ci tests hosts
ruff format --check ci tests hosts
MYPYPATH=skills/agentic-team-flow/scripts:hosts mypy ci tests
mypy hosts
mypy skills/agentic-team-flow/scripts/book.py skills/agentic-team-flow/scripts/flow.py skills/agentic-team-flow/scripts/stack.py
python3 ci/check_agents.py
python3 ci/host_agents.py --check
claude plugin validate .
```

## Code style

- The flow scripts and the installer use the Python standard library only, so users install nothing besides the plugin.
- No comments. Names and structure carry the meaning; rationale belongs in the commit message.
- Agent and skill texts name no framework, database or other stack. Stack rules belong in the bars under `skills/agentic-team-flow/references/bars/`; `python3 ci/check_agents.py` rejects them anywhere else.
- Never weaken a test to make a change pass; the tests define the contract.

## Report an issue

Open an issue with the [bug report form](https://github.com/d2a8k3u/agentic-team/issues/new?template=bug_report.yml). Ask questions in [Discussions](https://github.com/d2a8k3u/agentic-team/discussions). Report a vulnerability privately as the [Security policy](SECURITY.md) describes.
