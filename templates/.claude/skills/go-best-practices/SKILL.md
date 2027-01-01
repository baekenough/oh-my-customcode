---
name: go-best-practices
description: Idiomatic Go patterns from Effective Go
scope: core
user-invocable: false
---

# Go

Project decisions and version facts. The project's own settings, linters and existing code win where they differ. Longer examples: `guides/golang/`.

**Version baseline (checked 2027-01-01, https://go.dev/doc/devel/release)**: Go 1.26 and 1.27 are the supported releases; the latest is 1.27.5. A major release is supported until there are two newer ones. Measure again before relying on these numbers. A number in parentheses below is the Go version that introduced the feature: check the `go` directive in `go.mod` before using it.

## Decisions

- **Tools**: always run `gofmt` or `goimports` (tabs; no line length limit, but break long lines sensibly) and `go vet ./...`, locally and in CI. Run `go test -race ./...` for concurrent code.
- **Packages**: one per directory, named like it: short, lowercase, one word, no underscores or mixedCaps. Avoid circular imports. Package documentation in `doc.go`. Related types and functions stay together.
- **Names**: `MixedCaps` or `mixedCaps`, never underscores. No "Get" prefix for getters: `obj.Owner()`; a setter can use "Set": `obj.SetOwner(u)`. A one-method interface is named after the method plus "er", like `Reader`. Avoid the standard names unless the signature is the same. Document exported identifiers.
- **Control flow**: prefer `if err := f(); err != nil`. Omit `else` when the `if` ends in `return`, `break` or `continue`; avoid an unnecessary `else`.
- **Design**: prefer composition over inheritance and small interfaces (1-3 methods). Interfaces define behavior, not data; accept interfaces, return structs. Avoid global state; avoid `init()` when possible. If any method of a type needs a pointer receiver, all should use one. Named results document the values: use them judiciously, unnamed ones are fine in short functions.
- **Errors**: always handle returned errors, right after the call. Return errors, do not panic; add context when you pass one on: `fmt.Errorf("op failed: %w", err)`; combine several with `errors.Join` (1.20). Panic for unrecoverable errors only; library functions should return errors, not panic. Recover only in deferred functions, and convert internal panics to errors at the package boundary.
- **Cleanup**: `defer` for unlocking and closing. Its arguments are evaluated at the `defer` statement, not when the deferred call runs.
- **Concurrency**: do not communicate by sharing memory, share memory by communicating; prefer channels between goroutines. Do not leak goroutines, ensure that they exit; use `context` for cancellation, `sync.WaitGroup` to wait for several.
- **Shared data**: a slice of a slice shares the array, copy it (`slices.Clone`, 1.21) when it must be independent. A map is nil until it is made.
- **Generics (1.18)**: add type parameters when you are about to write the exact same code for several types; do not start by designing constraints (https://go.dev/blog/when-generics). Use a plain interface when only behavior matters. Prefer `any`, `comparable` and `cmp.Ordered` (1.21) to a constraint of your own; `~int` includes defined types. Spell out type arguments only when inference fails.
- **slices and maps packages (1.21)**: prefer `slices.SortFunc` with `cmp.Compare` to `sort.Slice` in new code. Assign the result of an edit back: `s = slices.Delete(s, i, j)`. `slices.BinarySearch` needs sorted input. Map iteration order is random.
- **Iterators (1.23)**: return `iter.Seq` / `iter.Seq2` from methods named `All`, `Values` or `Keys`. Prefer range-over-func; use `iter.Pull` when a range loop is not the natural way, for example for two sequences in lockstep. `slices.Collect` when a caller needs random access.
- **Tests**: `_test.go` files; cases are a slice of structs with a `name` field, each run with `t.Run(tc.name, ...)`; message form `t.Errorf("F(%v) = %v, want %v", in, got, want)`; compare errors with `errors.Is` / `errors.As`, not by message text; `t.Helper()` in helpers, `t.TempDir()` for files. `t.Parallel()` inside `t.Run` only for cases that share no mutable state and do not use `t.Setenv` or `t.Chdir`.

## Version facts

- 1.20: `errors.Join` discards nil errors and returns nil if all are nil; `errors.Is` / `errors.As` look into each joined error.
- 1.22: loop variables are per iteration. `t.Parallel()` inside `t.Run` is safe without a copy of the loop variable when `go.mod` says go 1.22 or newer.
- 1.23: `maps.Keys` and `maps.Values` return iterators, not slices: `slices.Sorted(maps.Keys(m))`. An iterator must stop when `yield` returns false; calling `yield` again panics at run time. After `iter.Pull` always `defer stop()`.
- 1.25: `wg.Go(f)` does Add, the goroutine and Done; call it before `Wait`. The `waitgroup` analyzer of `go vet` reports `wg.Add` inside the goroutine it is meant to wait for, but only as the first statement of a `go func` literal.
