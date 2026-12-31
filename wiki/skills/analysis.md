---
title: Analysis
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/analysis/SKILL.md
related:
  - [[mgr-creator]]
  - [[create-agent]]
  - [[update-docs]]
---

# Analysis

Analyze a project and report which agents and skills it needs.

## Overview

Scans a project's tech stack via indicator files and dependency manifests (including Django, Alembic, Java and Flutter) and compares it with the installed agents and skills. A `guides/` path in the Skill column means the agent works with that guide and has no skill of its own; a missing folder is reported under Guides, not as a missing skill. Steps: architecture interview (optional `--interview`), project scan, gap analysis, and handling of missing items. The main conversation writes and copies none of these files ([[r010]]): a missing shipped agent or skill is installed by `omcustom update`, which the user is told to run, and any other missing agent is delegated to [[mgr-creator]]. It then offers the [[adaptive-harness]] recommendations, which switch no agent off. Supports `--dry-run` and `--verbose`.

## Key Details

- **Scope**: harness
- **User-invocable**: yes
- **Command**: `/omcustom:analysis`
- **Effort**: not specified
- **Argument hint**: `[target-dir] [--interview]`

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[create-agent]], [[update-docs]], [[audit-agents]]
- **See also**: [[mgr-creator]], [[R006]]

## Sources

- `.claude/skills/analysis/SKILL.md` — skill definition
