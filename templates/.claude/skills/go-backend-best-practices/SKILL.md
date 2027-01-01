---
name: go-backend-best-practices
description: Use when structuring a Go HTTP or gRPC service, for project layout, handlers and layers. Language idioms are in go-best-practices.
scope: core
user-invocable: false
---

## Purpose

Apply Go backend patterns for building production-ready services.

## Rules

### 1. Project Structure (Standard Layout)

```yaml
layout: "cmd/{server/main.go} + internal/{handler/,service/,repository/,model/} + pkg/{shared/} + api/{openapi.yaml} + configs/ + scripts/"

directories:
  cmd: Main applications (one per binary)
  internal: Private application code
  pkg: Library code safe for external use
  api: API definitions (OpenAPI, protobuf)
  configs: Configuration files
  scripts: Build and CI scripts
```

Reference: guides/go-backend/project-layout.md

### 2. Error Handling (Uber Style)

```yaml
principles:
  - Wrap errors with context using %w
  - Handle errors once (don't log AND return)
  - Use sentinel errors for specific conditions
  - Name error variables with Err prefix

patterns:
  sentinel: "var ErrNotFound = errors.New(\"not found\")"
  wrapping: "fmt.Errorf(\"getUser %s: %w\", id, err)"
  checking: "errors.Is(err, ErrNotFound)"
```

Reference: guides/go-backend/uber-style.md

### 3. Concurrency (Uber Style)

```yaml
channels:
  size: "Use 0 (unbuffered) or 1 only"
  larger: "Requires careful review"

goroutines:
  never: fire-and-forget
  always: wait for completion or manage lifecycle
  patterns: "sync.WaitGroup + error channel for parallel work; context.Context for cancellation"
```

Reference: guides/go-backend/uber-style.md

### 4. HTTP Server

```yaml
structure:
  handler: HTTP layer (request/response)
  service: Business logic
  repository: Data access

patterns:
  dependency_injection: "Handler struct with service field, constructor NewXxxHandler()"
  router: "chi.NewRouter() with middleware (Logger, Recoverer) and versioned routes"
  error_mapping: "errors.Is() to map domain errors to HTTP status codes"
```

Reference: guides/go-backend/uber-style.md

### 5. Dependency Injection

```yaml
approach: constructor injection
avoid: global variables
pattern: "Struct with dependencies as fields, New* constructor functions, wire up in main()"
```

Reference: guides/go-backend/uber-style.md

### 6. Configuration

```yaml
approach:
  - Use environment variables
  - Validate at startup
  - Group related settings
pattern: "Config struct with nested typed configs, env struct tags, Parse at startup"
```

Reference: guides/go-backend/uber-style.md

### 7. Testing

```yaml
patterns:
  table_driven: for comprehensive coverage
  interfaces: for mocking
  parallel: for speed
  tools: "go.uber.org/mock (mockgen) for mocks (golang/mock is archived), cmp.Diff for assertions"
```

Reference: guides/go-backend/uber-style.md

### 8. Performance (Uber Style)

```yaml
guidelines:
  - Use strconv over fmt for conversions
  - Pre-allocate slices with known capacity
  - Avoid repeated string-to-byte conversions
  - Copy slices/maps at boundaries
```

Reference: guides/go-backend/uber-style.md

### 9. gRPC Server

Checked 2027-01-01 against grpc-go v1.86.0.

```yaml
files: ".proto in api/proto/, its go_package option with the full import path; *.pb.go and *_grpc.pb.go beside it (protoc with paths=source_relative for --go_opt and --go-grpc_opt); regenerate after every change of a .proto file"
handler: "Thin type in internal/handler over the same service layer as HTTP: convert the message, call the service, map the error; embed Unimplemented<Service>Server by value"
errors: "Return status.Error or status.Errorf with a fitting code, for example codes.NotFound or codes.InvalidArgument; any other error, except a context error, reaches the client as codes.Unknown together with its text"
client_deadline: "Always set a realistic one (context.WithTimeout); gRPC sets none by default"
server_context: "Pass the ctx of the handler to every call, Go propagates its deadline to outgoing RPCs; stop work you started when ctx is done"
interceptors: "grpc.ChainUnaryInterceptor and grpc.ChainStreamInterceptor for logging, metrics and authorization; the first one is the outermost"
health: "Register health.NewServer() with RegisterHealthServer; SetServingStatus per service, an empty name stands for the whole server"
shutdown: "Shutdown() of the health server, then GracefulStop(), which blocks until pending RPCs finish; a timer calls Stop() as the upper limit"
```

Reference: https://grpc.io/docs/guides/, https://grpc.io/docs/languages/go/, https://pkg.go.dev/google.golang.org/grpc

## Application

When writing Go backend code:

1. **Always** use standard project layout
2. **Always** wrap errors with context
3. **Never** fire-and-forget goroutines
4. **Use** constructor injection
5. **Use** table-driven tests
6. **Handle** errors once
7. **Copy** data at boundaries
8. **Validate** config at startup
