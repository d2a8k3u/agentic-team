# Handoff matrix

| from | outcome | condition | via | flow → | standalone → |
|---|---|---|---|---|---|
| dispatcher | start | request | WO | research-lead | — |
| dispatcher | start | user says simplified or faster | WO | planner | — |
| research-lead | done | research-plan.md or gap round: slice WOs + synthesis WO After them | WO | researcher / research-synthesizer | user |
| researcher | done | research slice | — | none | user |
| researcher | done | verify-M{k} facts | WO | architect | user |
| research-synthesizer | done | research.md, single flow | WO | product-analyst | user |
| research-synthesizer | done | research.md, milestone flow | WO | architect | user |
| research-synthesizer | gap | question the design needs unanswered, first time | WO | research-lead | user |
| product-analyst | done | prd, new screens or flows | WO | designer | designer |
| product-analyst | done | prd, no UI | WO | architect | architect |
| product-analyst | done | prd-M{k}, roadmap §M{k} starts with re-verification | WO | researcher | user |
| designer | done | ui-spec.md | WO | architect | engineer |
| architect | done | roadmap.md | gate | user | user |
| architect | done | TD trigger: auth, permissions, personal data, secrets, external input, 3rd-party egress | WO | security-reviewer | user |
| architect | done | TD trigger: hot path, N+1, cache + invalidation, background jobs, bundle size | WO | performance-reviewer | user |
| architect | done | TD trigger: schema, migration, index, LLM calls | WO | code-reviewer | user |
| architect | done | TD trigger: UI | WO | designer | user |
| architect | done | TD, no trigger | WO | code-reviewer | user |
| architect | done | TD fixed after review FAIL | WO | designer / code-reviewer / security-reviewer / performance-reviewer | user |
| planner | done | plan + packets, 0 open Q | gate | user | engineer |
| designer / code-reviewer / security-reviewer / performance-reviewer | pass | TD review lead | WO | planner | user |
| designer / code-reviewer / security-reviewer / performance-reviewer | fail | TD review, 1st FAIL | WO | architect | architect |
| designer / code-reviewer / security-reviewer / performance-reviewer | fail-again | TD review, 2nd FAIL | Q | cto | user |
| code-reviewer / security-reviewer / performance-reviewer | pass | diff review of a flow WO | — | flow | user |
| code-reviewer / security-reviewer / performance-reviewer | fail | diff review of a flow WO, 1st FAIL | — | flow | engineer |
| code-reviewer / security-reviewer / performance-reviewer | fail-again | diff review, 2nd FAIL | Q | cto | user |
| user | approve | roadmap gate | WO | product-analyst / architect | — |
| user | approve | design gate | WO | git-manager | — |
| user | approve | handover gate | — | none | — |
| user | amend | any gate | WO | researcher / product-analyst / architect / planner / designer / tech-writer | — |
| user | answered | Q → user | — | resume | — |
| git-manager | landed | audit-gap fix, no task packet, no QA verdict yet: QA WO + worktree | WO | qa-verifier | user |
| git-manager | waiting | audit-gap fix QA PASS, other fixes of that audit not yet QA PASS | — | none | user |
| git-manager | landed | every audit-gap fix of that audit QA PASS | WO | compliance-auditor | user |
| git-manager | landed | tech-writer docs, `flow.ts clean` nothing kept | — | none | user |
| git-manager | landed | land error WO: retried `land --in-session` landed, flow opened what follows | — | none | user |
| git-manager | done | `Do: clean`, nothing kept | — | none | user |
| git-manager | fail | audit gap, audit-gap fix QA FAIL, full-suite new failure: fix WO + worktree | WO | engineer / tech-writer | user |
| git-manager | conflict | flow conflict WO: integrate WO + fresh worktree | WO | engineer / tech-writer | user |
| git-manager | done | DEC full suite {plan} · 0 new written; flow opens the audit | — | none | user |
| git-manager | done | audit clean, last milestone: docs worktree | WO | tech-writer | user |
| git-manager | error | land error again after the retry (single repo: user runs bare `land`), shared branch, denial, `flow.ts clean` kept lines | Q | user | user |
| flow | start | plan task deps landed: task WO + worktree | WO | engineer / tech-writer | — |
| flow | landed | code landed green, QA own or batch Bk due | WO | qa-verifier | — |
| flow | pass | QA PASS, task Risk high: one WO per plan lens, every landing since its verdict | WO | code-reviewer / security-reviewer / performance-reviewer | — |
| flow | fail | tests red, QA FAIL or review FAIL: fix WO + worktree | WO | engineer / tech-writer | — |
| flow | conflict | landing conflict | WO | git-manager | — |
| flow | error | landing git error | WO | git-manager | — |
| flow | done | every plan task verified: full suite | WO | git-manager | — |
| flow | clean | git-manager DEC full suite {plan} · 0 new | WO | compliance-auditor | — |
| flow | landed | landed WO outside the plan: route | WO | git-manager | — |
| flow | idle | no runnable work, no accepted handover: diagnostic | WO | cto | — |
| flow | steered | user steering batch | WO | cto | — |
| flow | done | handover accepted: retro | WO | retro | — |
| retro | done | candidates recorded | — | none | user |
| engineer | done | task, fix or integrate committed in worktree | — | flow | code-reviewer |
| tech-writer | done | docs task committed in worktree | — | flow | user |
| tech-writer | done | handover.md + docs committed, last milestone | gate | user | user |
| qa-verifier | pass | task, batch or re-verify | — | flow | user |
| qa-verifier | fail | 1st FAIL | — | flow | engineer |
| qa-verifier | fail-again | 2nd FAIL same task | Q | cto | user |
| compliance-auditor | gap | within PRD | WO | git-manager | engineer |
| compliance-auditor | clean | more milestones; DONE also names WO git-manager `Do: clean` | WO | product-analyst / architect | user |
| compliance-auditor | clean | last milestone or single flow | WO | git-manager | user |
| cto | escalated | user's call: scope, AC, destructive, user DEC | Q | user | user |
| cto | done | stalled flow: owner's step | WO | research-lead / researcher / research-synthesizer / product-analyst / architect / planner / designer / code-reviewer / security-reviewer / performance-reviewer / engineer / qa-verifier / compliance-auditor / tech-writer / git-manager | — |
| cto | done | stalled flow: nothing missing | — | none | — |
| cto | done | steering applied: reissued or new work | WO | research-lead / researcher / research-synthesizer / product-analyst / architect / planner / designer / code-reviewer / security-reviewer / performance-reviewer / engineer / qa-verifier / compliance-auditor / tech-writer / git-manager | — |
| cto | done | steering applied, nothing to reissue | — | none | — |
| * | question | scope added or dropped, AC change, destructive, irreversible, outward-facing, permission denial | Q | user | user |
| * | question | domain detail inside approved design | Q | architect / designer / code-reviewer / security-reviewer / performance-reviewer | user |
| * | question | requirement reading, NFR target, trade-off, role conflict, env blocker | Q | cto | user |
| * | answered | Answer Q-n fits approved docs | — | resume | user |
| * | escalated | answer changes approved contract or design | Q | cto | user |
| * | doc-defect | approved doc wrong: AC cmd, stale fact | WO | research-synthesizer / product-analyst / architect / planner / designer | user |

Notes: one TD review lead = main risk lens, WO `Read:` adds other lenses' bars; tech-writer handover DONE names the gate row; flow lands its docs; milestone docs suffix `-M{k}`; verification WO `Read:` = plan §task, TD §, shas.
