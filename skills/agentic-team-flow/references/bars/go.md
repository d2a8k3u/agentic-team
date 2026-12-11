# Go bar

## Build
- `go test ./...`, `go vet ./...` and `gofmt -l .` through the module; the race detector (`go test -race`) for anything concurrent.
- Table-driven tests: one row per behaviour class, `t.Run` per row, `t.Helper` in helpers.
- Wrap errors with `%w` and context; compare with `errors.Is` / `errors.As`. Never drop an error with `_`.
- Pass `context.Context` first, honour cancellation and deadlines on every blocking call; no goroutine without an owner that stops it.
- Accept small interfaces, return concrete types; the consumer defines the interface.
- Close what you open (`defer`) right after the error check.

## Review
- Ignored or unwrapped error, panic used for flow control.
- Goroutine leak, missing cancellation, loop variable captured by a goroutine, unsynchronised shared state.
- Unbounded channel or slice growth, missing `defer Close`.
- Test without the race detector on concurrent code.
