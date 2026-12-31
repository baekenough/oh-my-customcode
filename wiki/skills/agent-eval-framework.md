---
title: Agent Eval Framework
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/agent-eval-framework/SKILL.md
  - .claude/skills/agent-eval-framework/se-benchmark.md
related:
  - [[evaluator-optimizer]]
  - [[deep-verify]]
  - [[mgr-creator]]
  - [[r020]]
  - [[agent-eval]]
---

# Agent Eval Framework

4-metric agent evaluation and the manual 15-task SE benchmark.

## Overview

Measures not only whether an agent succeeded but how efficiently, against a hand-annotated ideal trajectory (stored under `.claude/outputs/evals/trajectories/`).

| Metric | Meaning | Acceptable |
|--------|---------|------------|
| correctness | pass or fail per task | gate: at least 0.80 |
| step_ratio | observed / ideal steps | at most 1.5 |
| tool_call_ratio | observed / ideal tool calls | at most 1.3 |
| latency_ratio | observed / ideal seconds | at most 2.0 |

Correctness must pass before efficiency is compared; a ratio that rises by more than 20% is flagged. Tasks are spread over six capability categories (file operations, retrieval, tool use, memory, conversation, summarization).

## Commands

`measure <agent> <task>`, `compare <variant-a> <variant-b>`, `gate <agent>` (PASS or FAIL) and `benchmark [all|quick|<task>]`. The benchmark (`se-benchmark.md`) has no runner: one agent carries out each task, a second scores it on four quality dimensions. It replaces the removed harness-eval skill.

Results are optional [[r020]] evidence, for example when a new agent is created.

## Key Details

- **Scope**: harness
- **User-invocable**: yes
- **Command**: `/omcustom:agent-eval-framework`
- **Version**: 1.0.0

## Relationships

- **Used by agents**: [[mgr-creator]] (opt-in gate)
- **Related skills**: [[evaluator-optimizer]] (efficiency gate among passing variants), [[deep-verify]]
- **See also**: [[agent-eval]] guide
- **Old name**: [[skills/harness-eval|harness-eval]] (moved-name notice)

## Sources

- `.claude/skills/agent-eval-framework/SKILL.md`
- `.claude/skills/agent-eval-framework/se-benchmark.md`
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): the SE benchmark of harness-eval became the `benchmark` argument.
