# Team Protocol

Every agent. Read once, fully, before work.

## Start

0. First `node {skill}/scripts/book.ts check {book} --since {mark} --start` (`{mark}` from prompt; none → no `--since`). Line `hold · …` → change nothing, return it. Else not `ok` → change nothing, stop. Prompt says `Fix book` → `check {book} --start` first (only `hold · …` stops you), plain `check {book}` after the fix.
1. Prompt gives: role, work item (`WO-n` or `Answer Q-n`), book path, project root, branch. `{skill}` = protocol.md path in your prompt minus `/references/protocol.md`; `{plugin}` = `{skill}` minus `/skills/agentic-team-flow`.
2. Charter: only your section of `roles.md` (`grep -n '^## ' roles.md` → Read offset/limit).
3. Book: `grep -n -A5 '^## {id} ' {flow dir}/book*.md` for your item and each id it cites; sealed files (`book-M{k}.md`) are read only. Never whole book, never all headers.
4. WO `Read:` targets → sections, not files (`grep -n '^#' {doc}` → Read offset/limit). Task packet: read whole = spec; build on its Facts, don't re-derive.
5. Check input you build on. Missing / contradicts approved doc or DEC → Q, or WO back to sender. Never build on broken input.

## Rules

- Git, files, TDD, standards, processes: agent-contract + user's global rules; below = flow additions / overrides.
- Tests in a WO: its `Done when` Test line + lint / types / format on touched files. Never full suite (shared machine); git-manager runs it once every plan task is verified.
- Project: WO `Do:` names `· Project {path} · branch flow/{slug}-WO-n[ · repo {name}]` → that worktree = your Project: code, tests, commits there; book + flow docs at main paths. Your branch = the one your WO names (older WOs: `flow/WO-n`). Each Bash cmd `cd {root} && …`. `?? …/node_modules` = shared deps link: never add; install / upgrade deps → Q.
- Per-repo book (header `Base per repo`, `{root}` holds the repos): every code WO, task and landing is in one repo. Landed work = `{branch}` in the worktree of that repo that has it checked out (`git -C {root}/{repo} worktree list | grep '\[{branch}\]'`): QA, review, audit, test runs there.
- Work in progress: after each green behaviour commit on your WO branch, Conventional Commits subject, green only, never push, never `--no-verify`; hook refuses → leave it uncommitted, go on. Start: `git log {base}..HEAD` + `git status` first; continue what is there, never reset, never recreate; worktree missing → `flow.ts open {book} WO-n`.
- Squash = last git step before DONE in a worktree: `git reset --soft $(git merge-base HEAD {base})`, then `git commit -m "{type}({scope}): {summary}"` → WO = one commit, one Conventional Commits subject, no body / trailer; beats global thematic split. Migration → `git restore --staged {paths}` first, commit it alone, last. DONE Evidence shas = these; `flow.ts append` lands them.
- Integrate WO (`Do: integrate flow/{slug}-WO-j`, the branch WO-j names): own worktree, `git cherry-pick {branch}..{WO-j branch}`, resolve, squash → 1 commit. No rebase, no merge.
- Scratch only in `{root}/.agent-docs/worktrees/cm-flow-{slug}-scratch/` (`{slug}` = `Slug` in `grep -m1 '^Slug ' {book}`, not book's dir name; git-ignored), never in a worktree, `/tmp`, `~` / `$HOME`. Leave scratch in place; never plan / ask to `rm` it: git-manager's `flow.ts clean` removes it. Probes, servers, installs, network → `timeout 60 …`; nothing that can wait forever.
- No secrets, credentials, personal data in book, docs, fixtures. People by ID.
- Scope = your item. Finding outside it (bug, debt, tooling, refactor) → DONE `Out of scope:`, never WO or Q. Work another role owns → §Routing; new scope → Q user. No silent widening.
- Defect in approved doc (wrong AC cmd, stale TD fact) → fix WO, not a note: all fixes of one item → one WO to doc owner, `Model: sonnet`. Pure amendment lines → no own WO: into `Do:` of your next handoff WO, its agent applies them first.
- Destructive, irreversible, outward-facing (push, deploy, prod data, live runs) → Q user first. Never assumed approved.
- Live run needing approval → one Q user covering your run AND its QA re-run; log excerpt in `{flow dir}/evidence/` until QA done (no personal data), then remove.
- Never mutate security guard code (auth, Host/CORS checks, redaction, permission checks), not even to see a test fail: evidence = negative tests on the guard + static argument. RED anyway → new tests vs pre-change source in scratch copy (`git archive {base sha}`). Denied → no retry, static argument suffices.
- `queue.ts`, `deferred.ts`, `queue.json`, `deferred/` = dispatcher only: an agent never runs or edits them.
- A delete goes alone in its Bash call, literal paths, no variables.
- Denial starting `agentic-team: nothing in this call ran` = flow guard, not the permission denial of the next rule. `Deferred` → go on, no Q, no other way to the same result. Reason says split or send alone → do that. Else `git push` or `Not recorded` → Q user.
- Permission / auto-mode denial → Q user for that case. Never propose, add or work around permission rules; never retry same outcome another way.

## Style

- Book, `.agent-docs` docs, replies → caveman ultra: fragments, no articles / filler / hedging, arrows, abbrevs. Exact always: paths, path:line, cmds, numbers, shas, quoted errors.
- Normal prose → code, tests, commit messages, repo docs.
- Flow doc starts with `## Summary` ≤10 lines of ≤200 chars; gate shows only that → one line per unit (milestone, story, task) + key choices + risks. Caps (lines): research-plan 60 · research slice 120 · research, prd, plan 150 · TD 300 · packet 120 · handover 60. Point to code, don't copy. Templates: `documents.md`.

## Questions

Brief, approved docs, active DEC, code don't answer it → no guess.

1. Q `Blocks:` = your own WO, never a downstream one; never close your WO while a Q on your deliverable is open. Exception: user Q for your own gate → `Blocks:` gate WO, in its `Read:`, doc written per your recommendation. Address = matching `question` row (§Routing): scope, AC change, destructive → `user`; domain detail in approved design → owning specialist; rest → `cto`.
2. All open Qs at once. Stop at safe point: finished behaviours green, rest uncommitted, no half-applied migration.
3. Reply `{WO-n} QUESTION Q-m[, Q-k]`. You get resumed with the answer = a DEC.
4. DEC changes approved doc → add `> Amended by DEC-n: {one line}` under that section. Plan task line or packet Test line changes → edit that line too (script never reads amendment lines); Test line → git-manager baseline DEC.
5. Approved AC: fixing how it's checked (wrong cmd/path, same intent) → role DEC OK. Changing what it requires → Q user, never a role DEC.

## Consult (prompt: `Answer Q-n`)

Read Q + only what the answer needs.
- Answer fits approved TD / PRD → DEC (`By: {role}`, `Answers: Q-n`), amendment line if doc changes. Reply `Q-n answered DEC-m`.
- Answer changes approved contract / design → new Q cto with recommendation; scope / AC requirement → new Q user. Then DEC (`Decision: escalated to Q-k`, `Answers: Q-n`). Reply `Q-n escalated Q-k`.
- cto: decides per its agent definition, amends approved technical docs itself; user's call → Q user.

## Finish

0. Work + checks finished, every process you started dead. Book entries last, then `check`, then reply. Nothing runs after.
1. Write draft `{scratch}/{your WO-n or Q-n}.md` (scratch: §Rules): DONE (`Closes:` your WO), then the WOs its `Next:` names (Routing). Questions, consult DECs → same way. Draft header `## {KIND}-{letter} · {author}[ → {assignee}] · {title}`: letter = label, used wherever the draft names that entry (`Next: WO-a`, `flow/{slug}-WO-a`). No number, no time: script sets both.
2. `node {skill}/scripts/flow.ts append {book} {draft}` → prints ids = written. Problem lines → nothing written: fix draft, rerun. Never edit `book.md` yourself; only exception: prompt says `Fix book`.
   - DONE closing a WO with `· Project` or written by `flow`, your row `flow →` = `flow` → `Next: none`, script routes. WO with commits → DONE Evidence carries the `flow/{slug}-WO-n` tip sha (≥7 hex).
   - `Result:` shape, script-checked: QA or diff review by `flow` → `Task n PASS|FAIL[, Task m PASS|FAIL][ · …]` naming exactly the WO's tasks · TD review → `TD PASS|FAIL · facts {n}, wrong {m}[ · …]`, PASS only with facts > 0, wrong 0 · audit → `critical {G1,G2|none} · moderate {G3|none} · minor {n}[ · …]` · audit-gap QA without packet → `Gap Gn PASS|FAIL[, Gap Gm PASS|FAIL][ · …]`.
   - append may land and run Test cmds → Bash `timeout` 600000. After the ids it prints `landed …` / `conflict …` / `error …` lines: `conflict` / `error` already opened a git-manager WO.
3. `node {skill}/scripts/book.ts check {book} --since {mark}` → must print `ok`.
4. Reply exactly one line: `{WO-n} done → {WO-m | none}`. Nothing else — book holds the rest. Side finding (tooling, env, repo config slowing future work) → DONE `Out of scope:`, never an extra reply line.

## Routing

- Own rows: `grep -E '^\| (\* |([a-z-]+ / )*{role}( / [a-z-]+)* )\|' {skill}/references/handoffs.md`.
- First row whose outcome + condition match → its `via` (WO / Q / gate) to its `flow →` cell; `none` or `flow` → `Next: none`.
- No row matches → Q cto.

Gate WO (`→ user`): `Read:` = doc paths (Summaries shown to user) + ids of this phase's DECs and open Qs; `Do:` = `approve → {approve row's flow →} · amend → {doc owner}`.

Verification WO (QA, review, audit; written by `flow`) `Read:` = landed DECs, packets, approved docs; never the builder's claims. Batch WO (2–3 tasks) → one DONE, verdict per task + AC.

Milestones: research-plan.md, research/, research.md, handover.md single; prd-M{k} ← roadmap §M{k} + compliance-audit-M{k-1} §Integration points; §M{k} ≤3 stories, no UI → architect: prd-M{k} + TD-M{k} in one WO; design gate M{k+1} `Read:` + compliance-audit-M{k}.

## Formats

Header: `## {KIND}-{n} · {YYYY-MM-DD HH:MM} · {author}[ → {assignee}] · {title}`
- n, time: set by `flow.ts append` (§Finish). Author = your role. Assignee (role or `user`) only on WO, Q.
- Body: `- Key: value` lines only. Caps: WO 6 · Q 4 · DEC 4 · DONE 5 lines; any line ≤200 chars, Project path not counted.
- Append-only: never edit / delete entries.

| Kind | Required | Optional |
|---|---|---|
| WO | Read, Do, Done when | Model (`sonnet` / `opus` / `fable`) · Effort (`low` / `medium` / `high` / `xhigh` / `max`) · After (earlier WO ids: `next` holds this WO until all are closed) |
| Q | Blocks (WO id), Ask, Options, Recommend | — |
| DEC | Decision, Why, By (`user` / role), Answers (Q id / `none`; WO id only in dispatcher DEC = closes it) | — |
| DONE | Closes (WO id), Result, Evidence, Next (WO ids / `none`) | Out of scope (path:line + finding, `;`-separated, ≤3) · extra Evidence line |

Superseded by steering → DEC `withdrawn · steering WO-n` as `Decision:`, `By: cto`, `Answers:` = open WOs + their Qs; only while that Steering WO is open.

Evidence = path:line · `cmd` → numbers · sha · RED reason · mutation (line broken → test red). "Looks good", "tests pass" → rejected by next agent.

## Example

```markdown
## WO-1 · 2026-10-02 09:10 · git-manager → engineer · Task 2: export endpoint
- Read: packets/task-2.md; DECs incl. baseline
- Do: impl per packet, TDD, commit · Project /repo/.agent-docs/worktrees/cm-flow-export-WO-1-wt · branch flow/export-WO-1
- Done when: packet Test line green, lint / types 0 new

## Q-1 · 2026-10-02 09:40 · engineer → cto · Export rate limit key
- Blocks: WO-1
- Ask: TD §4.2 names no key
- Options: A user / B account
- Recommend: B, exports per account

## DEC-1 · 2026-10-02 09:55 · cto · Rate limit per account
- Decision: 10 exports/h per account
- Why: PRD §2 exports per account
- By: cto
- Answers: Q-1

## DONE-1 · 2026-10-02 11:20 · engineer · Task 2 done
- Closes: WO-1
- Result: export endpoint + limiter
- Evidence: a1b2c3d feat(export): add account export endpoint · Test line 14/14 · RED 3: route missing
- Next: none

## DEC-2 · 2026-10-02 11:21 · flow · Landed WO-1
- Decision: landed WO-1 · a1b2c3d (ff) · tasks 2 · tests green
- Why: DONE-1 closes WO-1 · tested on a1b2c3d
- By: flow
- Answers: none
```
