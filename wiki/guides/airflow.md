---
title: "Airflow Guide"
type: guide
updated: 2026-12-31
sources:
  - guides/airflow/README.md
related:
  - [[de-airflow-expert]]
  - [[airflow-best-practices]]
---

# Airflow Guide

Reference documentation for Apache Airflow 3.x DAG development and workflow orchestration best practices (latest stable 3.4.1, checked 2026-12-31).

## Overview

Apache Airflow is a platform for programmatically authoring, scheduling, and monitoring workflows. This guide covers DAG authoring patterns, task design, scheduling, connections management, monitoring, and performance optimization. Used primarily by the `de-airflow-expert` agent for data engineering pipeline work.

## Key Topics

- DAG authoring patterns and TaskFlow API
- Task design and dependency management
- Testing Airflow DAGs
- Scheduling strategies and Assets
- Connections and Variables management
- Monitoring and Deadline Alerts
- Performance optimization for large DAGs

## Relationships

- **Used by agents**: [[de-airflow-expert]]
- **Related skills**: [[airflow-best-practices]]
- **See also**: [[dbt]], [[spark]], [[kafka]]

## Sources

- `guides/airflow/README.md` — overview, categories, external resource links
