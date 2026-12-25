# Document Templates

All flow docs: caveman ultra, `## Summary` first (≤10 lines), size caps per `protocol.md` §Style. research, prd, TD: templates below, with Summary on top.

## brief.md (dispatcher)

```markdown
# Brief — {task}
## Request ({date}, verbatim)
## User directives (appended verbatim: {date} · {Q or WO id} · {answer})
```

## roadmap.md (architect, milestone flows)

```markdown
# Roadmap — {task}
## Summary
## M{k}: {title}
- Goal: {one line} · Depends on: M{j} | none
- Exit criteria: {checkable, numbered}
- Scope · Out of scope
- Risks: {top 1–3}
## Order
M0 → M1 → …
```

## compliance-audit.md / compliance-audit-M{k}.md (compliance-auditor)

```markdown
# Compliance Audit — {task}[ M{k}]
## Summary (clean | gaps: n CRITICAL, n MODERATE, n MINOR)
## Coverage (FR-n / exit criterion → impl path:line → test path:line)
## Gaps (severity · within PRD | new requirement · what · where)
## Integration points (milestone flows: modules, interfaces, cfg, cmds the next milestone builds on)
```

## plan.md (planner)

```markdown
# Plan — {task}
## Summary
## Tasks
- Task {n}: {title} · Owner engineer | tech-writer[ · Repo {name}] · Deps none | Task a[, Task b] · Model sonnet | opus | fable · Lenses none | {role}[, {role}] · Risk normal | high ({why}) · QA own | spot-check | batch B{k} · packets/task-{n}.md
## Coverage (FR / NFR / TD component → Task n)
| ids | tasks |
|---|---|
| FR-1, NFR-1 | Task 1, Task 2 |
## Waves
W1: Task 1 ∥ Task 2 → W2: Task 3
```

One `- ` line per task, script-parsed. `Deps` schedules; Waves are only validated (each dep in an earlier wave).

## packets/task-{n}.md (planner)

```markdown
# Task {n}: {title}
Owner: {role}
Bars: {names} | none
## Goal (outcome, one line) · Model · Risk · QA · Lenses
## Scope · Out of scope
## Stack (research §Stack lines for the task's paths)
## Files (path → functions / classes that change)
## Facts (verified path:line: signatures, fields, call sites, tests to extend)
## Interfaces (verbatim from TD · produced by Task x · consumed by Task y)
## Behaviours (test name · Given / When / Then; error, empty, boundary, concurrency)
## Production bar (errors + status, logs / metrics, perf budget, security, load target + measurement)
## Decisions (DEC-n one line each)
## Test (exact cmd) · Done when (0 new vs baseline · every behaviour green · bar evidenced)
- Test: `{cmd}`
- Done when: {criteria}
```

Exactly one ``- Test: `{cmd}` `` line per packet: literal cmd, cwd = repo root, no `{`.

## ui-spec.md (designer)

```markdown
# UI Spec — {task}
## Summary
## Flows (per story: screen → action → screen)
## Components (reused | new; props; tokens)
## States (per component: default, hover, focus, active, disabled, loading, empty, error)
## Responsive (breakpoint → layout)
## Accessibility (contrast, focus order, keyboard, semantics, reduced motion)
## Copy
```

## td-review.md (review lead)

```markdown
# TD Review — lenses: {roles}
## Summary (verdict PASS | FAIL, counts)
## Fact check (symbol | signature | field | count · TD § · path:line · ok | wrong)
## Items (n. PASS | FAIL · lens · TD §quote · code path:line · why)
## Changes (CRITICAL > SIGNIFICANT > MINOR)
## Re-check (after revision, only failed items)
```

## handover.md (tech-writer)

```markdown
# Handover — {task}
## Summary
Branch {branch} · Commits {base}..{head}
## Built (per story, one line)
## Acceptance (AC-n → DONE-m → evidence)
## Decisions (DEC-n one line; By user marked)
## Run + verify (exact cmds)
## Commits (sha subject)
## Open (MINOR gaps, pre-existing failures, out-of-scope findings as candidate tickets)
```

## research-plan.md (research-lead)

```markdown
# Research plan — {task}
## Summary
## Problem (the user's words) · what the design must know
## Scope (project | wide — why)
## Slices (per slice: name · question · sources · done when · model · effort)
```

## research/{slice}.md (researcher)

```markdown
# Research slice {name} — {task}
## Summary
## Question (verbatim from research-plan.md)
## Facts (path:line or URL + read date per claim; single-source marked)
## Stack (slice code only: `stack.ts` profile, each test / lint / types cmd verified path:line)
## Gaps (what the sources could not answer)
```

## research.md (research-synthesizer)

```markdown
# Research — {task}
## Problem (the user's words)
## Current code (verified facts: path:line, signatures, fields, relations, counts; patterns, versions, architecture notes)
## Stack (carried from slice code)
## Repositories (per-repo book: name · what changes · why)
## External findings (claim · URL · slice · what it means for this codebase)
## Approaches (A, B, …: description, pros, cons, trade-offs)
## Recommendation (which and why)
## Constraints (performance, security, compatibility, dependencies)
## Risks (risk — mitigation)
## Contradictions (slices disagreeing → how settled | Q)
## Open questions
```

## prd.md

```markdown
# PRD — {task}
## Overview
## Background
## Scope (in / out)
## Functional requirements (FR-n — acceptance criterion, measurable)
## Non-functional requirements (NFR-n — target value)
## Success criteria
## Constraints · Assumptions
## Risks (risk — impact — mitigation)
```

## technical-design.md

```markdown
# Technical Design — {task}
## Architecture overview
## Components (responsibility, files, dependencies, interface)
## Data flow
## API contracts
## Error handling
## Testing strategy (unit, integration, exact commands)
## Migration / deployment
## Dependencies (name — version — why)
## File inventory (by component)
## PRD cross-reference (FR-n → component; explicit, approved deferrals only)
```
