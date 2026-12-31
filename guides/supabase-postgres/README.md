# Supabase PostgreSQL Guide

Reference documentation for PostgreSQL best practices in Supabase projects.

## Source

Based on [supabase/agent-skills](https://github.com/supabase/agent-skills) - PostgreSQL performance optimization guidelines.

## Categories

| Priority | Category | Impact |
|----------|----------|--------|
| 1 | Query Performance | CRITICAL |
| 2 | Connection Management | CRITICAL |
| 3 | Security & RLS | CRITICAL |
| 4 | Schema Design | HIGH |
| 5 | Concurrency & Locking | MEDIUM-HIGH |
| 6 | Data Access Patterns | MEDIUM |
| 7 | Monitoring & Diagnostics | LOW-MEDIUM |
| 8 | Advanced Features | LOW |

## Connection Management

- Use the shared Supavisor pooler in transaction mode for serverless/edge functions and short-lived queries.
- Disable prepared statements in Supavisor transaction mode. Use session mode for prepared statements or session-level advisory locks.
- PgBouncer is the dedicated transaction pooler on paid plans (Pro and above).

Source: [Supabase: Connect to your database](https://supabase.com/docs/guides/database/connecting-to-postgres) (checked 2026-12-31).

## Usage

This guide is referenced by:
- **Agent**: db-supabase-expert
- **Skill**: supabase-postgres-best-practices

## External Resources

- [Supabase Docs](https://supabase.com/docs)
- [PostgreSQL Docs](https://www.postgresql.org/docs/)
- [Supabase Agent Skills (GitHub)](https://github.com/supabase/agent-skills)
