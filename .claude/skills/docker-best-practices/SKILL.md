---
name: docker-best-practices
description: Docker patterns for optimized containerization
scope: core
user-invocable: false
---

# Docker

Project decisions and version facts. The project's own settings and existing files win where they differ, except from the security rules: secrets, the non-root user, pinned base image versions and registry references always hold. Longer examples: `guides/docker/`.

**Base images (checked 2027-01-01, https://hub.docker.com/_/node and the same page for golang, python, alpine and debian; https://github.com/GoogleContainerTools/distroless)**. Check again before relying on them.

| Language | Build stage | Runtime stage |
|----------|-------------|---------------|
| Node | `node:26-slim`, `npm ci --omit=dev` for the runtime's `node_modules` | `gcr.io/distroless/nodejs26-debian13`; `CMD ["server.js"]` is passed to node |
| Go | `golang:1.27`, `CGO_ENABLED=0` | `gcr.io/distroless/static:nonroot` or `scratch` |
| Python | `python:3.15-slim`, a venv in `/opt/venv`, `pip install --no-cache-dir` | `python:3.15-slim` with the copied venv, its `bin` first in `PATH`, `USER nobody` |

Without a language runtime: `alpine:3.25`, `debian:13-slim`.

## Decisions

- **Always**: multi-stage builds (no build tools in the final image), run as a non-root user, pin base image versions.
- **Prefer** minimal base images. **Use** a `.dockerignore`. **Add** a health check where the image can run one; otherwise check from outside the container (see HEALTHCHECK).
- **Pin**: `name:tag@sha256:<digest>` is the recommended form; get the digest with `docker buildx imagetools inspect name:tag`.
- **Registry references**: store a reference as repository + tag exactly as the registry's tag listing shows it (for example `node:26-slim`). Where a record has separate repository and tag fields, keep the tag as the registry lists it and carry a digest only in the standard `name:tag@sha256:<digest>` reference or in a dedicated digest field, never in the tag or repository field. Do not use or propagate the ad-hoc encoding where the repository field carries an `@sha256` suffix and the tag field holds the digest.
- **Secrets**: do not store them in images. Use a secret mount for the build: `RUN --mount=type=secret,id=npmrc,target=/root/.npmrc npm ci`. Keep `.env`, `*.pem` and credential files in `.dockerignore`.
- **Layers**: combine related `RUN` commands, sort multi-line arguments alphabetically, and clean up in the same layer, package caches included. apt: update, install and `rm -rf /var/lib/apt/lists/*` in one `RUN`.
- **Cache**: order from least to most frequently changing. Copy the dependency files and install before the source. Use BuildKit cache mounts: `RUN --mount=type=cache,target=/root/.cache/pip ...`.
- **ENTRYPOINT and CMD** in exec form: ENTRYPOINT is the program, CMD its default arguments. Only `CMD` when the user should be able to replace the whole command.
- **HEALTHCHECK** with interval, timeout and retries. `CMD curl -f ... || exit 1` needs a shell and `curl`: a distroless image has neither, so use a check of the application or runtime in exec form, or check from outside the container.

## Compose

- Named volumes, explicitly defined networks, `env_file`, resource limits under `deploy.resources.limits`.
- When a service must wait for another: `depends_on` with `condition: service_healthy`, and a `healthcheck` on the service it waits for.
