---
title: SDD Dev
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/sdd-dev/SKILL.md
related:
  - [[sdd]]
  - [[structured-dev-cycle]]
  - [[arch-speckit-agent]]
---

# SDD Dev

Spec-Driven Development workflow using sdd/ folder as the single source of truth.

## Overview

Implements Spec-Driven Development: spec files in `sdd/` define the intended behavior before implementation. Workflow: write spec → validate spec → implement from spec → verify against spec → update spec on change. Ensures all agents work from a consistent specification rather than inferred intent. Alias: `/sdd` also invokes this skill.

## Key Details

- **Scope**: core
- **User-invocable**: yes
- **Command**: `/sdd-dev`
- **Effort**: not specified
- **Argument hint**: `[task description or leave empty for guided workflow]`

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[structured-dev-cycle]], [[omcustom-takeover]], [[skills/deep-plan|deep-plan]]
- **See also**: [[arch-speckit-agent]], [[R020]]

## Sources

- `.claude/skills/sdd-dev/SKILL.md` — skill definition
- Sync check 2026-12-31 (v2.0.52, #2148 stage 2): only the example path in `templates/decision-record.md` changed; no statement on this page changes.
