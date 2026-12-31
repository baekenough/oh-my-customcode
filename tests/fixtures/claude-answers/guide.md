# Writing Dockerfiles

## Overview

This guide covers how to write Dockerfiles that produce small, secure, and reproducible images with fast builds. It applies to most application stacks; the examples use Node.js, Go, and Python.

## Key Concepts

| Term | Description |
|------|-------------|
| **Base image** | The starting point of a build stage, set with `FROM` |
| **Layer** | A filesystem change created by `RUN`, `COPY`, or `ADD` |
| **Build cache** | Reuse of earlier results. When one step changes, it and the steps after it in that stage are rebuilt |
| **Build context** | The files available to `COPY` and `ADD`, filtered by `.dockerignore` |
| **Multi-stage build** | Multiple `FROM` stages in one file, so build tools stay out of the final image |
| **BuildKit** | The modern Docker build engine, which supports cache mounts, secret mounts, and parallel stages |

### Commonly Confused Instructions

- **`CMD` vs `ENTRYPOINT`**: `ENTRYPOINT` sets the executable. `CMD` supplies default arguments, or the default command when there is no `ENTRYPOINT`.
- **`COPY` vs `ADD`**: `COPY` copies files. `ADD` also extracts local tar archives and fetches remote sources. Prefer `COPY` unless you need those features.
- **`ARG` vs `ENV`**: `ARG` exists only at build time. `ENV` persists into the running container. Neither is safe for secrets.
- **`EXPOSE`**: Documents a port but does not publish it. Use `docker run -p` to publish.

## Best Practices

### Optimize caching

- Order instructions from least to most frequently changed.
- Copy dependency manifests and install dependencies before copying source code.
- Use `RUN --mount=type=cache` for package manager caches.

### Keep images small

- Use multi-stage builds and copy only runtime artifacts into the final stage.
- Choose a minimal base such as `-slim`, Alpine, or distroless. Alpine uses musl libc, so check compatibility with native dependencies.
- Install and clean up in the same `RUN` instruction. Files deleted in a later layer still take up space in the earlier one.

### Improve security

- Run as a non-root user with `USER`.
- Never put secrets in `ARG`, `ENV`, or copied files. Use `RUN --mount=type=secret`.
- Rebuild regularly to pick up base image patches, and scan images for vulnerabilities.

### Make builds reproducible

- Avoid `latest`. Pin a specific version tag, or a digest for stricter guarantees.
- Install from lockfiles, for example with `npm ci`.

### Handle runtime behavior correctly

- Use exec form (`CMD ["node", "server.js"]`) so the process receives signals such as `SIGTERM` directly.
- Set `WORKDIR` instead of using `RUN cd ...`.
- Add a `HEALTHCHECK` where your platform uses it. Kubernetes ignores it in favor of its own probes.

## Examples

### Node.js service

```dockerfile
# syntax=docker/dockerfile:1
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app

# Dependencies are cached until the manifests change
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev

COPY . .

USER node
EXPOSE 3000
CMD ["node", "server.js"]
```

### Multi-stage Go build

```dockerfile
# syntax=docker/dockerfile:1
FROM golang:1.24 AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 go build -o /out/app ./cmd/app

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /out/app /app
ENTRYPOINT ["/app"]
```

### Installing system packages

```dockerfile
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
    && rm -rf /var/lib/apt/lists/*
```

### Using a build secret

```dockerfile
# syntax=docker/dockerfile:1
FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN --mount=type=secret,id=pip_conf,target=/etc/pip.conf \
    pip install --no-cache-dir -r requirements.txt
```

```bash
docker build --secret id=pip_conf,src=./pip.conf -t myapp:1.0.0 .
```

### Starter `.dockerignore`

```text
.git
.env
.env.*
pip.conf
node_modules
dist
*.log
```

### Common mistakes

```dockerfile
# Avoid: any source change invalidates the dependency install
COPY . .
RUN npm ci

# Avoid: shell form can prevent the app from receiving signals
CMD node server.js

# Avoid: the secret can be recovered from image metadata
ENV API_KEY=my-secret-value
```

### Validating a Dockerfile

```bash
# Run Docker's built-in build checks without building
docker build --check .

# Lint with Hadolint
docker run --rm -i hadolint/hadolint < Dockerfile

# Inspect layer sizes
docker history myapp:1.0.0
```

## References

- [Dockerfile reference](https://docs.docker.com/reference/dockerfile/)
- [Docker build best practices](https://docs.docker.com/build/building/best-practices/)
- [Multi-stage builds](https://docs.docker.com/build/building/multi-stage/)
- [Build cache](https://docs.docker.com/build/cache/)
- [Build secrets](https://docs.docker.com/build/building/secrets/)
- [Hadolint](https://github.com/hadolint/hadolint)
- [Distroless images](https://github.com/GoogleContainerTools/distroless)
