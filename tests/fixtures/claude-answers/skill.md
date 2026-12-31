---
name: go-error-handling-best-practices
description: Review Go code for correct, idiomatic, and consistent error handling
scope: core
---

## When to Use

- When reviewing Go code (`.go` files, diffs, or pull requests) for error handling quality
- When refactoring Go code that ignores, swallows, or duplicates errors
- When designing error types, sentinel errors, or wrapping conventions for a Go package
- When investigating Go bugs where the root cause is hidden by missing error context

## Instructions

1. **Identify the scope**
   - Determine which Go files, packages, or diffs to review.
   - Check the Go version in `go.mod`, since `%w` and `errors.Is`/`errors.As` require Go 1.13+, and `errors.Join` requires Go 1.20+.
   - Note any existing error conventions in the project and prefer them when they are sound.

2. **Find unhandled errors**
   - Look for errors discarded with `_` or by ignoring a call's return values.
   - Check commonly missed cases: `Close`, `Flush`, `Write`, `Rollback`, `rows.Err()`, `scanner.Err()`, and `json.Encoder.Encode`.
   - Accept an intentionally ignored error only when the reason is clear or documented.

3. **Check wrapping and context**
   - Verify that errors are wrapped with useful context, for example `fmt.Errorf("load config %q: %w", path, err)`.
   - Use `%w` when callers may need to inspect the cause, and `%v` when the underlying error should stay an implementation detail.
   - Keep error strings lowercase, without trailing punctuation, and free of redundant prefixes such as "failed to" at every level.

4. **Check inspection and error types**
   - Replace `==` comparisons and direct type assertions with `errors.Is` and `errors.As` where errors may be wrapped.
   - Flag any logic that matches on error message text.
   - Confirm that sentinel errors use the `ErrXxx` naming style and custom types use the `XxxError` style.
   - Watch for typed nil pointers returned as a non-nil `error` interface.

5. **Check control flow**
   - Prefer early returns, keeping the success path unindented.
   - Detect shadowed `err` variables that hide failures.
   - Ensure returned values are not used before the error is checked.
   - Verify that each error is either handled or returned, not both logged and returned.

6. **Check panics, cleanup, and concurrency**
   - Reserve `panic` for unrecoverable programmer errors, not expected failures.
   - Confirm that `recover` is used only at clear boundaries and does not silently hide failures.
   - Ensure deferred cleanup errors are captured when they matter, especially when closing written files.
   - Verify that goroutine errors are propagated, for example through `errgroup` or an error channel.
   - Check that `context.Canceled` and `context.DeadlineExceeded` are handled appropriately.

7. **Check boundaries**
   - Ensure internal details and sensitive data do not leak through API responses or logs.
   - Confirm that errors map to suitable HTTP status codes, gRPC codes, or process exit codes.

8. **Report the findings**
   - Group findings by severity: critical, warning, and suggestion.
   - For each finding, include the `file:line` reference, the problem, its impact, and a corrected code example.
   - State explicitly when no issues are found, and list anything that could not be verified.

## Checklist

- [ ] All files in the requested scope were reviewed
- [ ] The Go version was checked before recommending version-specific features
- [ ] No errors are silently ignored without a documented reason
- [ ] Errors are wrapped with meaningful context, and `%w` or `%v` is chosen deliberately
- [ ] `errors.Is` and `errors.As` are used instead of direct comparison or string matching
- [ ] Sentinel errors and custom error types follow Go naming conventions
- [ ] No typed nil values are returned as `error`
- [ ] No errors are both logged and returned
- [ ] `panic` and `recover` are used only where appropriate
- [ ] Errors from deferred cleanup and goroutines are handled
- [ ] No sensitive details are exposed at API or logging boundaries
- [ ] Every finding includes a severity, a `file:line` reference, and a suggested fix
