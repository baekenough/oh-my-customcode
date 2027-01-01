---
title: Docker Best Practices
type: skill
updated: 2027-01-01
sources:
  - .claude/skills/docker-best-practices/SKILL.md
related:
  - [[infra-docker-expert]]
  - [[aws-best-practices]]
  - [[guides/docker]]
---

# Docker Best Practices

Docker patterns for optimized containerization: project decisions and version facts.

## Overview

The project's own files win where they differ, except for the security rules: secrets, the non-root user, pinned base image versions and registry references always hold. Longer examples are in `guides/docker/`.

| Language | Build stage | Runtime stage (checked 2027-01-01) |
|----------|-------------|---------------|
| Node | `node:26-slim` | `gcr.io/distroless/nodejs26-debian13` |
| Go | `golang:1.27` | `gcr.io/distroless/static:nonroot` or `scratch` |
| Python | `python:3.15-slim` | `python:3.15-slim` with the copied venv, `USER nobody` |

Without a language runtime: `alpine:3.25` or `debian:13-slim`. Decisions: multi-stage builds, `name:tag@sha256:<digest>` as the recommended pin, registry references stored as repository and tag exactly as the tag listing shows (digest never in the tag or repository field), build secrets through secret mounts, cleanup in the same layer, dependency files before source, exec-form ENTRYPOINT and CMD. A distroless image has no shell or `curl` for a HEALTHCHECK, so use an application check or check from outside. Compose uses named volumes, explicit networks, resource limits and `depends_on` with `service_healthy`. Used by [[infra-docker-expert]].

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified

## Relationships

- **Used by agents**: [[infra-docker-expert]]
- **Related skills**: [[aws-best-practices]]
- **See also**: [[guides/docker]]

## Sources

- `.claude/skills/docker-best-practices/SKILL.md` — skill definition
- Content-drift resync 2027-01-01 (v2.0.53): the skill body was shortened; base image tags and decisions follow the source.
