# TypeScript bar

## Build
- Strict types, no `any`; typed props and emits. Type check and lint through the project's package scripts, not `npx`.
- Vue and Nuxt: `<script setup lang="ts">`; derive with `computed`, never a synchronised copy of state. Pinia only for shared state; API calls through the project's service or composable layer.
- A mismatch with the existing API contract is a NEEDS-DECISION.
- vitest traps: clearing mocks keeps implementations and queued `*Once` values, so reset the specific mock per test; a hand-written `vi.mock` factory drops the other exports unless it spreads the original; `await expect(promise).rejects`; DOM-free specs use `// @vitest-environment node`.
- Query by role and label, never by implementation detail.

## Review
- `any`, non-null assertion hiding a real absence, unchecked JSON from the network.
- Synchronised state copies, Pinia holding local state.
- Missing `await` on an async assertion, mocks leaking between tests.
- Eager import of a route or heavy component.
