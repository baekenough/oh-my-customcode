---
title: DE Lead Routing
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/de-lead-routing/SKILL.md
related:
  - [[de-airflow-expert]]
  - [[de-dbt-expert]]
  - [[de-spark-expert]]
  - [[de-kafka-expert]]
  - [[de-snowflake-expert]]
  - [[de-pipeline-expert]]
---

# DE Lead Routing

Routes data engineering tasks to the correct DE/pipeline specialist agent.

## Overview

Routing skill for data engineering tasks. Detects the appropriate DE expert based on keywords, file patterns, and technology indicators, then delegates via the Agent tool. Targets: `de-airflow-expert` (DAG/Airflow), `de-dbt-expert` (SQL models), `de-spark-expert` (PySpark/Scala), `de-kafka-expert` (streaming), `de-snowflake-expert` (warehouse), `de-pipeline-expert` (general pipelines). Supports R019 Wiki-RAG enrichment.

## Routing Order

Step 1 evaluates Agent Teams eligibility ([[R018]]), Step 2 selects the DE expert. Teams is available only when `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` **AND** `TeamCreate` is present in the tool list — the env var alone is not sufficient, and `SendMessage` presence is not evidence of Teams. When that Detection resolves to **No**, Step 1 is skipped entirely and routing proceeds via the Agent tool under [[R009]]/[[R010]]; expert selection never depended on Teams, so nothing is lost. Teams is preferred for multi-tool pipeline builds, end-to-end data flow design, and cross-tool data quality analysis; the Agent tool for single-tool tasks and quick DAG/model validation.

## herdr Delegation

At session start and before every spawn or dispatch (not before or during a wait) the skill runs `herdr-delegate`'s `scripts/hc-detect.sh`. Exit 0 gives each independent work to a fitting idle or done herdr agent, or states why not; exit 1 or 8 changes nothing. Exit 2 (usage error) or any other value is not "inactive": it is reported, nothing is delegated to herdr until a run ends with 0, and the Claude agents take the work. Default roles (the Roles table of [[herdr-delegate]] decides): Claude DE experts implement, with Codex owning part of file-splittable work; Codex re-verifies in a real environment (agy, else a Claude subagent, for Codex-written parts); agy reviews. The orchestrator writes no file ([[r010]]) and verifies every result file ([[r020]]).

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Invocation**: the main conversation may call it with the Skill tool before delegating; nothing triggers it automatically, and it does not use `context: fork`

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[secretary-routing]], [[dev-lead-routing]], [[qa-lead-routing]]
- **See also**: [[R010]], [[R015]], [[R019]]

## Sources

- `.claude/skills/de-lead-routing/SKILL.md` — skill definition
- Content-drift resync 2026-08-15 (v1.1.47, #1582): documented the Step 1/Step 2 routing order and the tightened Agent Teams availability check — env var **AND** `TeamCreate` present (previously "env var or TeamCreate/SendMessage present"), plus the newly added explicit fallback that a **No** Detection skips Step 1 and routes via the Agent tool under [[R009]]/[[R010]].
- Content-drift resync 2026-12-31 (v2.0.52): added the herdr Delegation section.
- Content-drift resync 2026-12-31 (v2.0.52, after review): `context: fork` removed, automatic triggering claim dropped, herdr exit 2 handling.
- Sync check 2026-12-31 (v2.0.52): the source changed only its sentence on agent frontmatter `permissionMode` (it applies under a `default` or `dontAsk` parent and never raises to bypass); no statement on this page changes.
