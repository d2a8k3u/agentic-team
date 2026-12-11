# Python bar

## Build
- Match the surrounding data layer, serializers (DRF), permissions and settings patterns; find the owner of a rule before writing a new one.
- Run `python -m pytest` on the node id; lint and types via the project's scripts.
- Django: load a Django skill, such as `django-expert`, when your session lists one. `select_related` / `prefetch_related` for every relation traversed, no query in a loop, bulk writes; a hot path gets a query-count test (`assertNumQueries`).
- Celery and signals: idempotent tasks, ids as payload, enqueue in `transaction.on_commit`, bounded fan-out.
- pytest traps: patch where the name is looked up; `pytest.raises(SpecificError, match=...)`; `refresh_from_db()` before asserting persisted state; mock only true boundaries, never the ORM.
- Endpoints validate input and check ownership, never just an id.

## Review
- Missing ownership check, swallowed exception, bare `except`.
- N+1: relation read in a loop or serializer without `select_related` / `prefetch_related`.
- Task enqueued before commit, non-idempotent task, per-item fan-out.
- Mocked ORM, patch at the wrong site.
