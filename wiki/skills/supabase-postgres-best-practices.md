---
title: Supabase PostgreSQL Best Practices
type: skill
updated: 2027-01-01
sources:
  - .claude/skills/supabase-postgres-best-practices/SKILL.md
related:
  - [[db-supabase-expert]]
  - [[guides/postgres]]
  - [[guides/supabase-postgres]]
---

# Supabase PostgreSQL Best Practices

Use when working with PostgreSQL or Supabase: SQL queries, indexes, schemas, row-level security and connection pooling.

## Overview

Rules adapted from [supabase/agent-skills](https://github.com/supabase/agent-skills), valid for PostgreSQL in general with Supabase-specific points, in eight categories ordered by impact:

| Priority | Category | Impact |
|----------|----------|--------|
| 1 | Query performance (indexes, `EXPLAIN ANALYZE`) | CRITICAL |
| 2 | Connection management (Supavisor, PgBouncer) | CRITICAL |
| 3 | Security and RLS (`USING`, `WITH CHECK`) | CRITICAL |
| 4 | Schema design | HIGH |
| 5 | Concurrency and locking | MEDIUM-HIGH |
| 6 | Data access patterns (cursor pagination) | MEDIUM |
| 7 | Monitoring and diagnostics | LOW-MEDIUM |
| 8 | Advanced features | LOW |

Supabase points include RLS on every table exposed through the API, `auth.uid()` and `auth.jwt()` in policies, and no prepared statements in Supavisor transaction mode. Used by `db-supabase-expert`; see also [[guides/postgres]] and [[guides/supabase-postgres|the Supabase guide]].

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified

## Relationships

- **Used by agents**: [[db-supabase-expert]]
- **See also**: [[guides/postgres]], [[guides/supabase-postgres]]

## Sources

- `.claude/skills/supabase-postgres-best-practices/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): links to merged or removed skills point to their successors.
- Content-drift resync 2027-01-01 (v2.0.53): the skill covers PostgreSQL in general; the overview follows the eight categories of the source.
