# LLM bar

## Build
- Anthropic SDK or Claude API in the code: load a `claude-api` skill first when your session lists one. Tracing or evals in Langfuse: the same for a `langfuse` skill. New features default to the latest Claude models.
- The provider client sits behind a narrow typed interface. Every call has a timeout, a retry policy and recorded token cost.
- Prompts are versioned as code. Structured output is validated against its schema before use; invalid output is an explicit failure, never a default.
- Untrusted input never reaches a tool-use loop unchecked. Each tool has least privilege; a destructive tool needs a confirmation step.
- Every prompt or model change runs the eval suite: fixed dataset, metric, threshold, failure examples. A regression blocks the change.
- Keys from secret storage. Personal data reaches a prompt only where the feature needs it.

## Review
- Missing timeout or retry cap, unrecorded cost.
- Unvalidated model output, a default hiding a parse failure.
- Prompt injection path into a tool; destructive tool without confirmation.
- Prompt or model change with no eval run.
