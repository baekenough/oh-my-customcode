---
title: Harness Eval
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/harness-eval/SKILL.md
related:
  - [[agent-eval-framework]]
  - [[evaluator-optimizer]]
---

# Harness Eval

Moved in v2.0.52 to `/omcustom:agent-eval-framework benchmark`.

## Overview

The old command `/harness-eval` holds only a notice: it tells the user the new name and what to type with the same arguments, does not start the successor, and names any agent file that still lists the old name in `skills:`. The five notices go in a later release.

## Where the function is now

The manual 15-task SE benchmark is the `benchmark` argument of [[agent-eval-framework]] (`se-benchmark.md`), which [[evaluator-optimizer]] can also load as a rubric.

## Key Details

- **Scope**: package
- **User-invocable**: yes
- **Effort**: not specified

## Relationships

- **Successor**: [[agent-eval-framework]]
- **See also**: [skill reference](../../docs/reference/skills.md) (names that changed in v2.0.52)

## Sources

- `.claude/skills/harness-eval/SKILL.md`
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): replaced by a moved-name notice.
