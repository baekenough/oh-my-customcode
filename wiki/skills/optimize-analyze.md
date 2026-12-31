---
title: Optimize Analyze
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/optimize-analyze/SKILL.md
related:
  - [[optimize-bundle]]
  - [[tool-optimizer]]
  - [[r005]]
---

# Optimize Analyze

Analyze bundle size and performance metrics for web applications; `--report` writes a graded report.

## Overview

Identifies the build tool (webpack, vite, rollup, esbuild), analyzes the build output, and reports total and per-chunk size, the largest dependencies, tree-shaking, dead code and recommendations.

With `--report` it adds performance metrics, code quality, prioritized recommendations, a grade from A to F and, with `--baseline <file>`, the size and performance deltas. `--format` chooses text, json or markdown. Numbers that were not measured are marked as estimates. The report replaces the removed optimize-report skill.

The result feeds [[optimize-bundle]].

## Key Details

- **Scope**: core
- **User-invocable**: yes
- **Command**: `/optimize-analyze`
- **Argument hint**: `[target] [--verbose] [--report [--baseline <file>] [--format text|json|markdown]]`

## Relationships

- **Used by agents**: [[tool-optimizer]]
- **Related skills**: [[optimize-bundle]]
- **See also**: [[r005]]
- **Old name**: [[skills/optimize-report|optimize-report]] (moved-name notice)

## Sources

- `.claude/skills/optimize-analyze/SKILL.md`
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): gained `--report` from optimize-report.
