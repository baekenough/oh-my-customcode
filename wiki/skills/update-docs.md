---
title: Update Docs
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/update-docs/SKILL.md
related:
  - [[mgr-updater]]
  - [[sauron-watch]]
  - [[audit-agents]]
---

# Update Docs

Synchronize project structure documentation with the actual codebase state.

## Overview

Reads the actual agent, skill and guide files and compares them with the documentation. It changes only the counts in `CLAUDE.md`. Everything else is reported: the structure diagram, command list, summary tables and other text for `arch-documenter`, and wrong references in agent and skill files for `mgr-creator` ([[r010]] Protected Paths). Run as part of the R017 verification workflow; delegated to `mgr-updater`.

## Key Details

- **Scope**: harness
- **User-invocable**: yes
- **Command**: `/omcustom:update-docs`
- **Effort**: not specified

## Relationships

- **Used by agents**: [[mgr-updater]]
- **Related skills**: [[sauron-watch]], [[audit-agents]], [[fix-refs]]
- **See also**: [[R017]]

## Sources

- `.claude/skills/update-docs/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, after review): only counts are written; other findings are reported to their owners.
