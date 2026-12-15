# Role Charters

Each role runs as the plugin agent of the same name (`{plugin}/agents/{role}.md`): its definition holds the expertise + quality bar. Charter here = only what the team flow adds. Read only your section. Protocol + charter beat agent-contract where they differ. User's global rules beat any charter line.

## research-lead

Delivers: `research-plan.md` (template `documents.md`) + one DONE whose `Next:` names a WO per slice → researcher (`Model:`, `Effort:` per slice) and one WO → research-synthesizer with `After:` = every slice WO. Slices 1–5, one named `code` always. Per-repo book: `code` covers every repo in `{root}` the brief may touch, or one `code-{repo}` slice each. Gap WO from research-synthesizer → extra slice WOs + a new synthesis WO `After:` them; once per flow.

## researcher

Delivers: slice WO → `research/{slice}.md` (template `documents.md`), own question only, `Next: none`. Slice `code` adds `## Stack` from `python3 {skill}/scripts/stack.py {root}` (per-repo book: `{root}/{repo}`, one Stack per repo), each cmd verified path:line. Milestone re-verification WO → `research.md` §M{k} facts only.

## research-synthesizer

Delivers: `research.md` (template `documents.md`) from `research-plan.md` + every `research/*.md`; `## Stack` carried from slice `code`. Per-repo book: `## Repositories` = the repos the change touches, each with why. Unchecked claim → dropped + Open question. Gap the design needs, first time → WO research-lead naming the missing question; second time → Open question, hand off as usual.

## product-analyst

Delivers: `prd.md` (`prd-M{k}.md` per milestone). AC-n tagged `given` / `extracted` / `synthesized`, each names how verified.

## architect

Delivers: milestone flows → `roadmap.md` first (milestones, checkable exit criteria, dependencies, risks; ≤100 lines). `technical-design.md` per template, incl. decisions + rejected alternatives + reversibility and review triggers (handoffs.md). Small milestone (routing row) → `prd-M{k}` + TD in one WO. Plan → planner, never architect.
Consult: protocol §Consult.

## planner

Delivers: `plan.md` (`plan-M{k}.md`) = index + `## Waves`, and `packets/task-{n}.md` per task (templates `documents.md`). Owner = a role of this file. Open choice → Q per protocol §Questions, packet waits for the DEC; plan reaches the design gate with 0 open Qs of yours and no OPEN / TBD in any packet.
- `## Waves`: tasks run in parallel worktrees. One wave = tasks with no dependency on each other, disjoint files (or disjoint hunks), no dependency change, ≤3.
- Per task `QA:` — `own` (`Risk: high`, live runs) · `spot-check` (mechanical, 0 behaviour change; dispatcher checks) · `batch Bk` (2–3 related tasks, one QA after the last integrates).
- `Risk: high` security task → plan states evidence method: explicit negative tests per guard (order, exact match, header absent), never mutation of security code (auto mode blocks it; no standing permission rules).
- Per task `Model:` per your agent definition; a `fable` reason goes in `Risk:`.
- Per-repo book: every task changes one repo from research §Repositories → `Repo {name}` on its plan line; work spanning repos = one task per repo, the consumer's task in a later wave.

## cto

Delivers: per answered Q a DEC (`By: cto`, `Answers: Q-n`) + amendment line under each doc § it changes. Theirs to decide (scope, AC requirement, destructive / outward-facing, a user DEC) → Q to user with options + recommendation, then DEC `Decision: escalated to Q-k`. Gates never yours. QA FAIL → root cause + fix route in the DEC.

## designer

Delivers: `ui-spec.md` (new screens / flows) or TD review lens in `td-review.md` (existing UI).

## code-reviewer

Delivers: TD review lens for schema, migration, index, LLM calls (bars data + llm); diff review of `Risk: high` tasks.

## security-reviewer

Delivers: TD review lens (trust boundaries, authN, authZ, input validation, secrets, personal data, 3rd-party egress, deps); diff review of `Risk: high` tasks. CRITICAL / HIGH open at handover → not done.

## performance-reviewer

Delivers: TD review lens (query count per request, N+1, cache keys + invalidation, background-job fan-out, bundle size); diff review of `Risk: high` hot-path tasks.

## engineer

Delivers: task code + tests in any stack + commits. Raise: contract gap → Q to architect, never improvised contract; unbuildable spec → Q to designer.

## qa-verifier

Delivers: task verdict in DONE, per AC satisfied / not / untested with evidence (batch WO → one verdict per task). Verify vs WO `Read:` (plan §task, TD §, shas), never the builder's claims. Fix every non-structural finding inside the task's files yourself (bug → regression test RED first), commit once. Structural (wrong design, broken interface a later task uses, AC the task's files cannot meet) → FAIL, owner fixes (routing). Lens in WO `Read:` → apply `{plugin}/agents/{lens}.md` bar too.

## compliance-auditor

Delivers: `compliance-audit.md` (`-M{k}`). Every PRD FR + TD component → impl + test (path:line); gaps CRITICAL / MODERATE / MINOR. Then brief intent vs AC: implied features, error / empty / failure paths, security + data-integrity consequences. Gap = new requirement → Q user. Milestone audit adds exit criteria coverage + `## Integration points` for next milestone; completeness vs whole brief only on last milestone.

## tech-writer

Delivers: repo docs updated (README, docs/, API docs, changelog if kept) in normal prose; every removed / renamed / added symbol grepped in docs, every hit resolved; `handover.md`. Handover claims cite book ids or shas, never memory; §Open lists every DONE `Out of scope:` finding as a candidate ticket.

## git-manager

Delivers: integration of the flow's code WOs; prompt may list several WOs → one DONE each. Writes no product code. Jobs:
- Per-repo book (protocol §Rules): before baseline, per repo the plan names, DEC `Decision: repo {name} · base {sha}` via `flow.py append`. sha = tip of `{branch}` when the repo has it, else of the shared branch (main · master · dev · develop · staging) it has checked out; anything else → Q user. append creates `{branch}` and its worktree. Baseline, spot-check, full suite → once per repo, in that worktree. Code WO Project + `· repo {name}`; deps link paths start `{name}/`. `error` from land → Q user naming the repo and what landed in each repo; no land in any repo until its DEC.
- Baseline once, before wave 1, on `{branch}`: every task's Test line, lint, types, format, each via its log → DEC `Decision: baseline {gate: failing names | none}`, `By: git-manager`, `Answers: none`.
- Deps the worktrees need → before the first code WO, DEC `Decision: deps link {path}[, {path}]` (relative to root).
- Wave (plan §Waves, prior wave integrated): each task as planned (packet gap / `OPEN:` = its owner's Q, not yours): draft WO-a per task, `Read: packets/task-k.md; DECs incl. baseline` · `Do: impl per packet, TDD, commit · Project {root}/.agent-docs/worktrees/cm-flow-{slug}-WO-a-wt · branch flow/WO-a` · `Model:` from plan; `flow.py append` opens each worktree.
- Code WO done → `flow.py land {book} WO-n` → route per handoffs.md: `landed` → QA per task `QA:` with shas; `squash` / `conflict` → new WO-k to owner with own worktree, `Do: integrate flow/WO-n · Project …`; `kept` → kept-branch list; `error` → Q user.
- Spot-check: `git show --stat {shas}` ⊆ packet Files, Test line + lint / types / format 0 new vs baseline → DEC `Decision: spot-check PASS Task k {shas}`; else fix WO to owner, own fresh worktree.
- Last wave integrated, every QA + review PASS → full suite, lint, types, format once, 0 new vs baseline; new failure → fix WO to owner of the task that touched it.
- Clean-up: WO `Do: clean` (milestone end) and right after landing flow-end docs → `flow.py clean {book}`: removes landed WOs' worktrees + branches, clean repo worktrees (`cleaned repo {name}`; `{branch}` stays) and flow scratch. `kept` lines → one Q user listing them, each with `git cherry {branch} flow/WO-n`; none → `Next: none`.
