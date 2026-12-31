---
title: DAG Orchestration
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/dag-orchestration/SKILL.md
related:
  - [[pipeline]]
  - [[pipeline-guards]]
  - [[task-decomposition]]
  - [[tracker-checkpoint]]
---

# DAG Orchestration

YAML-based DAG workflow engine with dependency resolution and parallel execution.

> **Soft-deprecated (since #1474)** — new DAG/orchestration work should prefer the native Workflow tool, which provides topological sort, parallel fan-out, and resume directly at the platform level. This skill is retained for backward compatibility: the `tracker-checkpoint` agent preloads it, and it runs the DAGs that [[task-decomposition]] produces. It is not slated for deletion — only new usage is discouraged as part of a staged migration.

## Overview

Defines a DAG-based workflow execution engine for multi-step agent pipelines. Parses YAML workflow definitions, resolves task dependencies, executes independent nodes in parallel (respecting R009 limits), handles retries, and tracks state. Enforces pipeline-guards limits (max 20 nodes, 300s per node, 900s pipeline). Used by the `pipeline` skill for complex multi-step workflows. Node failures are counted from observed results for [[model-escalation]], since the outcome file records successes only. State persistence during execution is delegated to `tracker-checkpoint`, which owns `<state-dir>/.claude-pipeline-{name}-{run}-{PPID}.json` (one per run) (`<state-dir>` is printed by `omcustom-state-dir.sh`; if the helper fails no state file is written and the caller is told). The skill no longer lists a separate `.claude-dag-$PPID.json` tracking file.

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified
- **Context**: fork

## Relationships

- **Used by agents**: orchestrator (via `pipeline` skill)
- **Related skills**: [[pipeline]], [[pipeline-guards]], [[task-decomposition]], [[worker-reviewer-pipeline]]
- **See also**: [[R009]], [[R010]]

## Sources

- `.claude/skills/dag-orchestration/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.51): node failures are counted from observed results.
- Content-drift resync 2026-12-31 (v2.0.52): the reason for keeping the soft-deprecated skill changed.
- Content-drift resync 2026-12-31 (v2.0.52, after review): run-specific state file name.
