---
name: tdd
description: Execute an observed RED-GREEN-REFACTOR cycle before any behavior change or bug fix, writing only tests that earn their place — each catches a named defect that types, lint, the framework or another test does not, at the cheapest layer that observes it. Use for application logic, APIs, UI behavior, persistence, tasks, signals, kernels and handwritten data transformations, in any stack.
argument-hint: "[approved behavior or regression to implement]"
---

# TDD: observed behavior, tests that earn their place

Requested behavior: $ARGUMENTS

Follow the approved feature scope and fixed engineering standards. Loading this skill is not approval of an unresolved product decision.

Every test is code that runs, is read and is maintained on every later change. A test earns its place only when it catches a realistic defect nothing else catches. Exhaustive suites padded with tests that cannot fail for a plausible reason cost runtime and review time, and they hide the gaps that matter: races, wiring, real failure paths.

## Preconditions

- Identify one observable behavior and its accepted, rejected, or failure outcome.
- Read the repository's testing rules (`.claude/rules/`, `CLAUDE.md`, `AGENTS.md`) for the test command, environment, fixtures, mock seams and cost budget. They override the generic guidance here. Do not assume a container name, working directory or runner from another repository.
- Check the baseline and preserve unrelated working-tree changes.
- Use isolated test resources. Do not clear shared caches, mutate shared datasets, call live customer systems, or put real personal data into fixtures.
- With no test harness, obtain approval for minimal test infrastructure, then establish a real RED before implementing production behavior.

## 1. Test list: decide what earns a test

Before the first RED, list candidate cases from the requirement, ticket or bug report, never from the implementation. For each candidate, complete the sentence: "If ___ broke, this test goes red and no other check does." Keep only candidates with a concrete answer.

Write a test for:

- Each outcome the requirement names: accepted, rejected, failed.
- Every reported bug: a regression test reproducing the symptom against the current code.
- Boundaries the code actually compares, trims, counts, rounds or clamps on, at the exact compared value and one step past it: 100 vs 101 characters after trim, 23:59 vs 24:00, `MAX` vs `MAX + 1` (testing `MAX - 1` lets `<` become `<=` unnoticed).
- Failure paths the approved contract promises and the real world triggers: rejected request, timeout, storage quota or `SecurityError`, short or partial read, malformed external payload. Never pin a fallback or fail-open nobody approved.
- Multi-step flows a user actually performs, with state carried between steps: save a draft then submit without re-sending, edit then cancel, retry after a failure.
- Shapes real data has: legacy formats, non-string values from an external store, the payload in the bug report. Take the shape from production evidence, never its personal content, instead of inventing generic malformed inputs.
- Concurrency and time: responses resolving out of order, a stale result arriving after a newer request, double submit, dispose or route change while a request is pending, a refresh failing after a successful mutation.
- Trust-boundary parsing: untrusted input narrowed into a domain value, allow-lists, rejected shapes.
- Security, personal data, authorization and isolation, asserted as the negative: the raw value is absent from the response, log or third-party call; the unauthorized caller is rejected; two tenants or scopes never share a cache entry.
- Side effects callers depend on: rows written, cache entries invalidated, a task dispatched with its arguments, an event emitted with its payload.
- Cost, only where the change adds a query or call, or iterates over related data: query or call count per item, and query size, such as an unbounded `IN` list or a full-table load.
- Accessibility behavior the code implements: focus movement, keyboard handling, accessible names.
- Numeric kernels and serialization: exact reference values computed independently of the code.

Do not write a test for:

- Framework, library or language behavior: ORM queries, serializer or schema field declarations, UI-framework reactivity, watcher disposal, component-library features, `Intl`, the standard library. Test what the code decides, and its configuration of a library only when that configuration is non-obvious.
- What the compiler, type checker or linter already rejects: a null the signature forbids, swapped union branches, a wrong argument type.
- What construction already guarantees: order preserved by a plain loop or comprehension, a value that cannot be absent after the line that sets it.
- A guard for a state a database constraint, the type or an earlier validation already rejects. Test a guard only when it is the sole protection.
- Code the change does not touch. Characterization of unrelated code belongs to its own task.
- Logic-free wiring: a prop forwarded to an attribute, a route, URL or admin registration, a re-export, a constant, a default the declared type already forces, the happy path of a thin wrapper.
- A copy of a table, enum or configuration. Never iterate over the members of the enum a schema was built from; never paste a list into a test. When a broken invariant is plausible, assert the invariant over the table instead: every entry has a label, list A is a subset of list B.
- A rule already pinned at its owner. Test each rule once, at the lowest layer that owns it. A caller gets one test proving the owner's result is wired through, not a rerun of the owner's cases.
- Another member of an equivalence class. One example per class; a generic edge value (empty, zero, null, whitespace, unicode, max) earns a case only when the code treats it differently.
- Styling and static markup: utility or CSS classes, element counts, copy the template renders without a branch. Assert a class only when it is state that other code or the user depends on, such as hidden, selected or disabled.
- A mock merely being called. Assert the arguments the code produced or the observable result.
- Incidental detail: exact log text, call order, a full payload when one field is the behavior, unless that detail is the contract.

When in doubt, keep the case the acceptance criteria demand and drop the one that only raises coverage. Keep a one-line reason for each class you deliberately skip instead of writing it as a test.

## 2. Shape and cost

- Test at the cheapest layer that observes the behavior. Extract a decision from a component, view or task into a pure function and test it with values: no database, no DOM, no mocks.
- Run DOM-free specs outside a DOM environment and database-free tests without database access. Use a real database, cache, DOM or HTTP client only when its semantics are the property under test.
- One integration test per feature at the top layer proves the parts are wired, together with the authorization and status contract; every rule below it is tested at its owner.
- Build only the state the path under test reads. No rows, fixtures or mounts for a path that returns before touching them.
- Parametrize the input, not the setup: one fixture serving N rows, not N full setups or N requests that differ in one value.
- A test file's cost is mostly import, environment and setup, not assertions. Do not import views, route tables, locale catalogues or stores into a spec that needs one helper; mock heavy collaborators the behavior does not depend on. Extend the unit's existing spec instead of starting a second one, and respect the repository's per-file budget.
- Express the classes of one behavior as one table-driven test. Every row hits a different branch, comparison or pattern alternative.
- Control time and randomness with a fake clock, an injected tick or a fixed seed. No real sleeps.
- A limit shared with another system, such as a backend maximum length, comes from a shared constant or a contract test, not a literal copied into the test.

## 3. RED

1. Write the test for one behavior, as one case or one table of its classes, through the narrowest meaningful contract.
2. Run it before editing the production behavior it covers.
3. Observe that it fails for the intended behavioral reason, not a typo, unrelated import, unavailable service, or incorrect fixture. In a table, every row the change should affect fails for its own reason; a row already green stays only as the contrast a failing row needs, otherwise it is redundant.
4. Keep the executed command and the relevant actual failure visible in the transcript. An anticipated failure is not evidence.

For a bug, the test asserts the reported symptom itself, not only the recovery, and fails against the current implementation. A test that could not have been red before the fix is not a regression test. For a new public symbol, a minimal declaration may be needed to reach a behavioral assertion; it must not implement the behavior. A module-collection failure alone does not satisfy this gate.

If the test is already green, determine whether the behavior already exists or whether the test is ineffective. Do not force a fake failure. If execution is blocked, report the blocker and stop production behavior changes until a real RED can be observed.

## 4. GREEN

1. Implement only what this behavior requires, while obeying KISS, DRY, SOLID, and the declared contracts.
2. Run the focused test and observe it pass.

"Minimum" is not permission to hardcode a fixture answer, duplicate a business rule, catch a defect as success, or violate an invariant. Do not weaken the test to make the implementation pass.

## 5. Mutation check, only where RED proves too little

An observed RED against the unchanged implementation already proves a new test can fail. Run a mutation check (break the implementation on purpose, run the test, see it fail, revert, and state the mutation) only when:

- the test was green on its first run: characterization of existing or legacy code;
- the assertion is partial (`objectContaining`, subset, `in`) or the test leans on mocks;
- the test covers a race, ordering or timing: confirm it actually holds the stale or out-of-order state instead of passing without exercising it.

A test that stays green under a relevant mutation is masking: strengthen it or delete it.

## 6. REFACTOR

1. Improve names, responsibility boundaries, duplication, and effect isolation without changing the tested outcome.
2. Refactor tests too: merge cases into tables, move logic tests down to the pure owner, and delete tests in the touched files that the new owner test made redundant.
3. Preserve the meaning of behavioral assertions. Changing what an assertion means is a behavior change and needs its own RED.
4. Rerun the focused tests and observe they remain green.

Repeat the cycle for the next behavior. Do not write the whole implementation first and manufacture RED evidence afterward.

## 7. Tests that lie

These pass while the code is broken. Reject them on sight:

- Tautology: asserting the mock or fixture just configured, a round-trip on a mock's own return value, a spy on a method of the unit under test, reading back what the test itself stored.
- Cannot fail: no assertion, `assert True`, a value compared with itself, an unsigned value asserted non-negative, "does not throw" as the only assertion when not throwing is not the documented contract.
- Weak: truthy, defined, existence or type-only assertions where the value is the behavior; a bare catch-all exception assertion without the exception class and message; a tolerance widened until the test passed.
- Aliased: comparing output with the input object the unit mutated and returned; an expected value built with the code under test or its collaborators instead of an independent literal.
- Confirmation: expectations read off the implementation instead of the requirement; a test name claiming a requirement the code does not implement.
- Over-mocking: mocking the unit under test, or mocking away the property under test such as transaction timing, cache semantics, ORM behavior or serialization.
- Hidden failure: committed skip, only or todo markers; a try/except swallowing the failure; conditional assertions; a missing await on an async assertion; an assertion inside a callback without an assertion count; a test file never registered with the runner; a snapshot updated without reading the diff.
- Leaking: mocks, queued mock returns, timers, mounted components or database rows surviving into the next test. Every test passes alone and inside the suite.

Stack traps: the bar of the stack in `${CLAUDE_PLUGIN_ROOT}/skills/agentic-team-flow/references/bars/`. Always:

- Patch where the name is looked up; assert the specific exception class and message; mock only true boundaries, never the ORM.
- Clearing mocks keeps implementations and queued returns: reset the specific mock per test. A hand-written module mock drops the other exports unless it spreads the original. Await async assertions.
- Reload persisted state before asserting it.
- Native code: register every test binary with the runner; float equality only in a bit-exact regime, otherwise a tolerance derived from the domain; a sanitizer build for memory, I/O or atomics changes.

## 8. Refactors, declarative changes and spikes

- For a pure behavior-preserving refactor, run the baseline first and add passing characterization tests only where coverage of the touched behavior is missing; they were green first, so mutation-check them. Do not invent a failing feature to justify refactoring.
- Generated migration structure, route registration and declarative constants do not need an artificial RED. Any custom branch, transformation, or data operation brings the behavior back into the gate.
- A spike is throwaway: never committed, deleted before the test-first build, and each behavior is then re-driven with its own RED.
- Still run the checks that establish those changes are valid and integrated.

## Before you finish

Your contract, or the user who invoked this skill, decides what goes into your final message. Before you finish, check that you have:

- observed the focused RED and GREEN run of each behavior;
- run a mutation check wherever section 5 asks for one and reverted it;
- run the relevant suite once at the end, plus the repository's type and lint checks;
- a one-line reason for each class deliberately left untested;
- named every unverified behavior and environment blocker.

Done means every new test maps to a named requirement or risk, no two new tests catch the same defect, and the touched test files pass alone and inside the suite. When the test diff dwarfs the production diff, revisit the test list before reporting. A red run that was not executed and observed does not count.
