---
title: Optimize Report
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/optimize-report/SKILL.md
related:
  - [[optimize-analyze]]
---

# Optimize Report

Moved in v2.0.52 to `/optimize-analyze --report`.

## Overview

The old command `/optimize-report` holds only a notice: it tells the user the new name and what to type with the same arguments, does not start the successor, and names any agent file that still lists the old name in `skills:`. The five notices go in a later release.

## Where the function is now

The graded report with a baseline comparison is the `--report` option of [[optimize-analyze]].

## Key Details

- **Scope**: package
- **User-invocable**: yes
- **Effort**: not specified

## Relationships

- **Successor**: [[optimize-analyze]]
- **See also**: [skill reference](../../docs/reference/skills.md) (names that changed in v2.0.52)

## Sources

- `.claude/skills/optimize-report/SKILL.md`
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): replaced by a moved-name notice.
