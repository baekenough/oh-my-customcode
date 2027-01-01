---
title: Go Backend Best Practices
type: skill
updated: 2027-01-01
sources:
  - .claude/skills/go-backend-best-practices/SKILL.md
related:
  - [[be-go-backend-expert]]
  - [[go-best-practices]]
---

# Go Backend Best Practices

Use when structuring a Go HTTP or gRPC service: project layout, handlers and layers. Language idioms are in [[go-best-practices]].

## Overview

Reference patterns for Go backend services: standard project layout, thin handlers and layers, Uber-style code rules, middleware, error handling, structured logging (zap/slog), context propagation, graceful shutdown, connection pooling and rate limiting. The testing section recommends table-driven tests, interfaces for mocking, `go.uber.org/mock (mockgen)` (the older `golang/mock` is archived) and `cmp.Diff`. Used by `be-go-backend-expert`.

## gRPC Server

Section 9, checked 2027-01-01 against grpc-go v1.86.0:

- `.proto` files live in `api/proto/` with a full-import-path `go_package`; generated files sit beside them (`paths=source_relative`) and are regenerated after every change.
- Handlers are thin types in `internal/handler` over the same service layer as HTTP, embedding `Unimplemented<Service>Server` by value.
- Errors are returned with `status.Error`/`status.Errorf` and a fitting code; any other error except a context error reaches the client as `codes.Unknown` with its text.
- Clients always set a realistic deadline (gRPC sets none); servers pass the handler `ctx` on and stop started work when it is done.
- Chained unary and stream interceptors cover logging, metrics and authorization; the first is the outermost.
- A health server is registered; shutdown calls its `Shutdown()`, then `GracefulStop()`, with a timer calling `Stop()` as the upper limit.

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified

## Relationships

- **Used by agents**: [[be-go-backend-expert]]
- **Related skills**: [[go-best-practices]], [[docker-best-practices]], [[guides/postgres]]
- **See also**: guides/go-backend-best-practices/

## Sources

- `.claude/skills/go-backend-best-practices/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): links to merged or removed skills point to their successors.
- Content-drift resync 2027-01-01 (v2.0.53): new description and the gRPC server section.
