# Contributing

Open an issue before a larger change, so we can agree on it first. Report a vulnerability as described in [SECURITY.md](SECURITY.md), not in a public issue.

A pull request needs a test for the change, and for a bug fix a test that fails without the fix. Add a line to `CHANGELOG.md` for anything users notice. Commit subjects follow Conventional Commits, for example `docs(install): add the Claude Code uninstall command`.

When you change a file in `agents/`, regenerate the Codex and OpenCode agents under `hosts/` and commit them with it:

```sh
python3 ci/host_agents.py
```

Run the same checks as CI from the repository root:

```sh
python3 -m pip install -r ci/dev-requirements.txt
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
