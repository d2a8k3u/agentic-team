# Infra bar

## Build
- Reproducible: pinned versions, lockfiles, versioned infrastructure code, no manual production step.
- Secrets from secret storage, never in files, images, build logs or command lines.
- Least privilege for every role, token and service account.
- Health checks, resource limits, monitoring and alerts exist before go-live; the rollback path is stated.
- Verify with the tool that consumes the file: Docker build, `hadolint`, `actionlint`, `terraform validate` and `plan`, or the project's equivalents; local and read-only towards live infrastructure.
- A deploy, a push, an apply to a live environment or any cloud change is a NEEDS-DECISION.

## Review
- Unpinned image or dependency, secret in a file or log.
- Wildcard permission, missing limit or health check, no rollback.
- Worker queue without a bound, retry storm, fan-out per event (Celery or equivalent).
- A step that needs a manual hand in production.
