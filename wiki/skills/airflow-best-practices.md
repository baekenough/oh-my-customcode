---
title: Airflow Best Practices
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/airflow-best-practices/SKILL.md
related:
  - [[de-airflow-expert]]
  - [[pipeline]]
  - [[dbt-best-practices]]
---

# Airflow Best Practices

Apache Airflow 3.x best practices for DAG authoring, testing, and production deployment.

## Overview

Reference patterns for writing, testing, and deploying Apache Airflow DAGs. Covers top-level code hygiene (avoid heavy module-level computation), TaskFlow API usage, cron scheduling, unit and integration testing, and production reliability patterns (retries, Deadline Alerts with callbacks in place of SLAs, connection pooling). Used by `de-airflow-expert` when authoring or reviewing DAG code.

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified

## Relationships

- **Used by agents**: [[de-airflow-expert]]
- **Related skills**: [[pipeline]], [[dbt-best-practices]], [[kafka-best-practices]], [[de-pipeline-expert]]
- **See also**: guides/airflow-best-practices/

## Sources

- `.claude/skills/airflow-best-practices/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): links to merged or removed skills point to their successors.
