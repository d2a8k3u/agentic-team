# Data bar

## Build
- Invariants live in the database: NOT NULL, unique, foreign keys, check constraints.
- PostgreSQL migration safe on a large table: no long exclusive lock, indexes built concurrently, backfills in bounded batches, expand then contract. Django migrations: reversible or the irreversibility stated, data migrations idempotent, never edit an applied one, alone in the last commit.
- Every query is bounded and has an index for its access path; check with `EXPLAIN` on a local database; hot path gets a measured query count (`select_related` / `prefetch_related`, bulk writes).
- Cache: the key holds every input the value depends on; every write path invalidates it.
- Only local or test databases; a production database or a data change outside a migration is a NEEDS-DECISION.

## Review
- N+1 or unbounded query, missing index, whole table loaded.
- Locking migration, edited applied migration, non-idempotent backfill.
- Cache key missing an input, write path that skips invalidation; Redis `delete_pattern` / SCAN on a cluster.
