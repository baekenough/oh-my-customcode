---
title: db-redis-expert
type: agent
updated: 2026-12-31
sources:
  - .claude/agents/db-redis-expert.md
related:
  - [[db-postgres-expert]]
  - [[db-supabase-expert]]
  - [[be-fastapi-expert]]
---

# db-redis-expert

Expert Redis developer for caching strategies, data structure design, Pub/Sub messaging, Streams, Lua scripting, cluster management, and in-memory data architecture.

## Overview

`db-redis-expert` covers all aspects of Redis from data structure selection and caching pattern design to cluster configuration and operational tuning. It specializes in cache-aside/write-through/write-behind patterns, choosing the right data structure (String, Hash, List, Set, Sorted Set, Stream, HyperLogLog, Bitmap), Pub/Sub and Redis Streams for real-time messaging, atomic operations via Lua scripting, and high-availability setups with Cluster and Sentinel.

It reads `guides/redis/` first and lists no skill. Memory is `user`-scoped for cross-project Redis expertise retention.

## Key Details

- **Model**: claude-sonnet-5-6
- **Domain**: backend
- **Tools**: Read, Write, Edit, Grep, Glob, Bash
- **Memory**: user (cross-project Redis knowledge)
- **Effort**: medium

## Relationships

- **Depends on**: `guides/redis/`
- **Used by**: `dev-lead-routing` skill (caching/messaging task routing)
- **See also**: [[db-postgres-expert]] (primary data store), [[be-fastapi-expert]] (async Redis integration)

## Sources

- `.claude/agents/db-redis-expert.md` — agent definition
