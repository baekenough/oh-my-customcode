---
title: Fix Refs
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/fix-refs/SKILL.md
related:
  - [[audit-agents]]
  - [[sauron-watch]]
  - [[mgr-supplier]]
---

# Fix Refs

Fix broken references in agent definitions, skills, and routing tables.

## Overview

Repairs broken skill references, guide references and routing table entries in `.claude/agents/`: dead skill paths, missing guide directories and stale routing entries. It has two owners: `mgr-supplier` finds the issues (it has no Write, Edit or Bash) and `mgr-creator` edits the agent files ([[r010]] Protected Paths). The orchestrator delegates both steps. Works alongside `audit-agents`, as part of R017 verification.

## Key Details

- **Scope**: harness
- **User-invocable**: yes
- **Command**: `/omcustom:fix-refs`
- **Effort**: not specified

## Relationships

- **Used by agents**: [[mgr-supplier]] (find), [[mgr-creator]] (edit)
- **Related skills**: [[audit-agents]], [[sauron-watch]], [[update-docs]]
- **See also**: [[R017]], [[mgr-sauron]]

## Sources

- `.claude/skills/fix-refs/SKILL.md` — skill definition
