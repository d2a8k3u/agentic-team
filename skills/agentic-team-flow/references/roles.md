# Role Charters

Each role runs as the plugin agent of the same name (`{plugin}/agents/{role}.md`): its definition holds the expertise + quality bar. Charter here = only what the team flow adds. Read only your section. Protocol + charter beat agent-contract where they differ. User's global rules beat any charter line.

## research-lead

Delivers: `research-plan.md` (template `documents.md`) + one DONE whose `Next:` names a WO per slice → researcher (`Model:`, `Effort:` per slice) and one WO → research-synthesizer with `After:` = every slice WO. Slices 1–5, one named `code` always. Per-repo book: `code` covers every repo in `{root}` the brief may touch, or one `code-{repo}` slice each. Gap WO from research-synthesizer → extra slice WOs + a new synthesis WO `After:` them; once per flow.

## researcher

Delivers: slice WO → `research/{slice}.md` (template `documents.md`), own question only, `Next: none`. Slice `code` adds `## Stack` from `node {skill}/scripts/stack.ts {root}` (per-repo book: `{root}/{repo}`, one Stack per repo), each cmd verified path:line. Milestone re-verification WO → `research.md` §M{k} facts only.

## research-synthesizer

Delivers: `research.md` (template `documents.md`) from `research-plan.md` + every `research/*.md`; `## Stack` carried from slice `code`. Per-repo book: `## Repositories` = the repos the change touches, each with why. Unchecked claim → dropped + Open question. Gap the design needs, first time → WO research-lead naming the missing question; second time → Open question, hand off as usual.

## product-analyst

Delivers: `prd.md` (`prd-M{k}.md` per milestone). AC-n tagged `given` / `extracted` / `synthesized`, each names how verified.

## architect

Delivers: milestone flows → `roadmap.md` first (milestones, checkable exit criteria, dependencies, risks; ≤100 lines). `technical-design.md` per template, incl. decisions + rejected alternatives + reversibility and review triggers (handoffs.md). Small milestone (routing row) → `prd-M{k}` + TD in one WO. Plan → planner, never architect.
Consult: protocol §Consult.

## planner

Delivers: `plan.md` (`plan-M{k}.md`) = index + `## Waves`, and `packets/task-{n}.md` per task (templates `documents.md`). Owner = engineer or tech-writer (script refuses others). Open choice → Q per protocol §Questions, packet waits for the DEC; plan reaches the design gate with 0 open Qs of yours and no OPEN / TBD in any packet.
- Task line `Deps` = schedule: script opens a task once every dep landed, in parallel worktrees. No dep path between two tasks → disjoint files (or hunks), no dependency change; else add the dep.
- `## Waves`: validated, not scheduled: every task in one wave, each dep in an earlier one, ≤3 per wave. `## Coverage` rows `| ids | Task a, Task b |`, every PRD FR / NFR id.
- Per packet exactly one `- Test:` line (template `documents.md`): literal cmd from repo root, no `{`, exits 0 once the task is done; script runs it at landing.
- DEC changing a plan task line or packet Test line → edit that line itself (amendment line = why; script never reads `> Amended by`). Test line changed → git-manager baseline DEC.
- Per task `QA:` — `own` (`Risk: high`, live runs) · `spot-check` (mechanical, 0 behaviour change; no QA WO) · `batch Bk` (2–3 related tasks, one QA after all landed).
- `Risk: high` security task → plan states evidence method: explicit negative tests per guard (order, exact match, header absent), never mutation of security code (auto mode blocks it; no standing permission rules).
- Per task `Model:` per your agent definition; a `fable` reason goes in `Risk:`.
- Per-repo book: every task changes one repo from research §Repositories → `Repo {name}` on its plan line; work spanning repos = one task per repo, the consumer's task `Deps` the producer's.

## cto

Delivers: per answered Q a DEC (`By: cto`, `Answers: Q-n`) + amendment line under each doc § it changes. Theirs to decide (scope, AC requirement, destructive / outward-facing, a user DEC) → Q to user with options + recommendation, then DEC `Decision: escalated to Q-k`. Gates never yours. QA FAIL → root cause + fix route in the DEC.
Stalled flow WO (by flow): read its status + named ids → one WO to the owner of the missing step, or Next none when nothing is missing; never code, never land.
Steering WO (by flow): read the `queue-n` lines of brief.md §User directives; amend PRD / plan / packets first; steering that changes a design § → WO → architect, never an own TD edit; then 1 draft: DEC withdrawing superseded open WOs with their Qs (protocol §Formats), DONE answering each line, new WOs only for work the flow does not reopen itself (task, fix, QA, review reopen from the plan). Scope or AC change the user did not state → Q user. A gate is withdrawn, never approved.

## designer

Delivers: `ui-spec.md` (new screens / flows) or TD review lens in `td-review.md` (existing UI).
Every TD, trigger or not: check each symbol, signature, field and count against the code, 1 wrong → FAIL; the lead covers it, never the author.

## code-reviewer

Delivers: TD review lens for schema, migration, index, LLM calls (bars data + llm); diff review of `Risk: high` tasks.
Every TD, trigger or not: check each symbol, signature, field and count against the code, 1 wrong → FAIL; the lead covers it, never the author.

## security-reviewer

Delivers: TD review lens (trust boundaries, authN, authZ, input validation, secrets, personal data, 3rd-party egress, deps); diff review of `Risk: high` tasks. CRITICAL / HIGH open at handover → not done.
Every TD, trigger or not: check each symbol, signature, field and count against the code, 1 wrong → FAIL; the lead covers it, never the author.

## performance-reviewer

Delivers: TD review lens (query count per request, N+1, cache keys + invalidation, background-job fan-out, bundle size); diff review of `Risk: high` hot-path tasks.
Every TD, trigger or not: check each symbol, signature, field and count against the code, 1 wrong → FAIL; the lead covers it, never the author.

## engineer

Delivers: task code + tests in any stack + commits. Raise: contract gap → Q to architect, never improvised contract; unbuildable spec → Q to designer.
Fix WO for a red landing whose code needs no change (flaky, env, trial conflict, Test line re-baselined) → DONE without commit; landing reruns Test cmds.

## qa-verifier

Delivers: task verdict in DONE, per AC satisfied / not / untested with evidence (batch WO → one verdict per task). DONE `Result:` starts `Task n PASS|FAIL[, Task m …]` naming exactly the WO's tasks; audit-gap WO without packet → `Gap Gn PASS|FAIL[, Gap Gm …]`, ids from the audit. Verify vs WO `Read:` (packet, TD §, landed DEC shas), never the builder's claims. Fix every non-structural finding inside the task's files yourself (bug → regression test RED first), commit once in the WO's own worktree; DONE Evidence names the `flow/{slug}-WO-n` tip sha. Structural (wrong design, broken interface a later task uses, AC the task's files cannot meet) → FAIL, owner fixes (routing). Lens in WO `Read:` → apply `{plugin}/agents/{lens}.md` bar too.

## compliance-auditor

Delivers: `compliance-audit.md` (`-M{k}`). Every PRD FR + TD component → impl + test (path:line); gaps CRITICAL / MODERATE / MINOR. Then brief intent vs AC: implied features, error / empty / failure paths, security + data-integrity consequences. Gap = new requirement → Q user. Milestone audit adds exit criteria coverage + `## Integration points` for next milestone; completeness vs whole brief only on last milestone.
DONE `Result:` = `critical {G1,G2|none} · moderate {G3|none} · minor {n}`. First audit lists every CRITICAL / MODERATE id; ids `G{n}` keep their number in re-audits, closed ones drop out. Any id left → no WO for the next milestone.

## tech-writer

Delivers: repo docs updated (README, docs/, API docs, changelog if kept) in normal prose; every removed / renamed / added symbol grepped in docs, every hit resolved; `handover.md`. Handover claims cite book ids or shas, never memory; §Open lists every DONE `Out of scope:` finding as a candidate ticket.

## git-manager

Delivers: what the flow script cannot decide. `flow.ts append` lands code WOs and opens task, fix, QA, review and audit WOs. Prompt may list several WOs → one DONE each. Writes no product code. Lands only via `node {skill}/scripts/flow.ts land {book} WO-n --in-session`. Jobs:
- Per-repo book (protocol §Rules): before baseline, per repo the plan names, DEC `Decision: repo {name} · base {sha}` via `flow.ts append`. sha = tip of `{branch}` when the repo has it, else of the shared branch (main · master · dev · develop · staging) it has checked out; anything else → Q user. append creates `{branch}` and its worktree. Baseline, full suite → once per repo, in that worktree. Code WO Project + `· repo {name}`; deps link paths start `{name}/`. `error` from land → Q user naming the repo and what landed in each repo; no land in any repo until its DEC.
- Baseline once per plan, on `{branch}`: every task's Test line, lint, types, format, each via its log → DEC `Decision: baseline {plan} · tests {hex8} · {gate: failing names | none}`, `By: git-manager`, `Answers: none`.
- `{plan}` = plan file name; hex8 = copy from append's problem line `baseline {plan}: tests {hex8} expected`. Accepted DEC opens the first task WOs. Packet Test line changed → new baseline DEC.
- Deps the worktrees need → before the baseline DEC, DEC `Decision: deps link {path}[, {path}]` (relative to root).
- Conflict WO from flow → integrate WO to the task owner, `Do: integrate flow/{slug}-WO-n · Project {root}/.agent-docs/worktrees/cm-flow-{slug}-WO-a-wt · branch flow/{slug}-WO-a` (integrate = the branch WO-n names; its landing retires WO-n), or Q user.
- Error WO from flow (`Land error WO-n`) → retry once `node {skill}/scripts/flow.ts land {book} WO-n --in-session`; landed → `Next: none` (flow opened what follows). Error again → Q user.
- That Q on a single-repo book (Codex sandbox blocks git): user runs bare `node {skill}/scripts/flow.ts land {book} WO-n` in own terminal from the project dir, pastes the printed line.
- Fix / integrate WO: `Read:` names the task's `packets/task-k.md` (ties its landing to the task → QA, review). Route WO (landed outside the plan) → handoffs.md `git-manager | landed` rows.
- Route WO for an audit-gap fix without task packet → QA WO to qa-verifier, `Read:` = landed DEC + `compliance-audit-M{k}.md` §Gaps with the gap ids `G{n}`, own Project; its DONE `Result:` = `Gap Gn PASS|FAIL[, Gap Gm …]`. QA lands → route WO again.
- QA route: FAIL → fix WO to the fix owner; PASS → re-audit WO to compliance-auditor once every fix WO of that audit has QA PASS, else `Next: none`.
- WO `Full suite {plan}` → full suite, lint, types, format once, 0 new vs baseline → DEC `Decision: full suite {plan} · 0 new`, script opens the audit; new failure → fix WO to owner of the task that touched it.
- Clean-up: WO `Do: clean` (milestone end) and route WO for landed flow-end docs → `flow.ts clean {book}`: removes landed WOs' worktrees + branches, clean repo worktrees (`cleaned repo {name}`; `{branch}` stays) and flow scratch. `kept` lines → one Q user listing them, each with `git cherry {branch} {branch the line names}`; none → `Next: none`.

## retro

Delivers: retro WO (by flow, after the accepted handover) → candidate fixes in `retro/{DEC-n}.md`, recorded once. Reads `book*.md`, `compliance-audit*.md`, `td-review*.md`: what cost a restart, FAIL, gap or Q. Changes nothing else. Evidence = book ids.
No Q, no draft, no scratch: 1 `node {skill}/scripts/retro.ts record {book} WO-n <<'WORD'` replaces protocol §Finish 1–2 (writes the file + the DONE, `Next: none`). Problem lines → nothing written: fix the text, rerun.
- Text: `## Candidate {n}: {title}` from 1, ≤20, each `- Evidence:` ≥1 book id · `- Observed:` · `- Expected:` · `- Fix: {file} → {change}`, that order; or 1 line `No candidates: {reason}`. E-mail address, key, token, control character → refused.
- Bash: only `node {skill}/scripts/book.ts check|next|show|status|ids|metrics` (never `--stop`) and that record call; 1 command per call, no `cd`. Anything else is refused.
