---
title: Go Best Practices
type: skill
updated: 2027-01-01
sources:
  - .claude/skills/go-best-practices/SKILL.md
related:
  - [[lang-golang-expert]]
  - [[go-backend-best-practices]]
  - [[guides/golang]]
---

# Go Best Practices

Idiomatic Go patterns from Effective Go: project decisions and version facts.

## Overview

The skill records decisions and version facts only; the project's own settings, linters and code win where they differ, and longer examples are in `guides/golang/`.

- **Baseline** (checked 2027-01-01, go.dev release history): Go 1.26 and 1.27 are supported, latest 1.27.5; re-measure before relying on it. Check the `go` directive in `go.mod` before using a versioned feature.
- **Tools**: `gofmt`/`goimports` and `go vet ./...` locally and in CI; `go test -race ./...` for concurrent code.
- **Design**: small interfaces, accept interfaces and return structs, composition, little global state.
- **Errors**: handle at once, wrap with `%w`, combine with `errors.Join` (1.20), no panic in libraries.
- **Concurrency**: share memory by communicating, use `context` for cancellation, leak no goroutines.
- **Modern features**: generics (1.18), `slices` and `maps` (1.21), iterators (1.23).
- **Tests**: table-driven with `t.Run`, `errors.Is`/`errors.As`, `t.Helper()`, `t.TempDir()`.

The version facts cover per-iteration loop variables (1.22) and `wg.Go` (1.25). Used by `lang-golang-expert`. Service structure is in [[go-backend-best-practices]].

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified

## Relationships

- **Used by agents**: [[lang-golang-expert]]
- **Related skills**: [[go-backend-best-practices]]
- **See also**: [[guides/golang]]

## Sources

- `.claude/skills/go-best-practices/SKILL.md` — skill definition
- Content-drift resync 2027-01-01 (v2.0.53): the skill body was shortened to decisions and version facts.
