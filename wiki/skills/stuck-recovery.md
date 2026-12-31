---
title: Stuck Recovery
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/stuck-recovery/SKILL.md
related:
  - [[model-escalation]]
  - [[pipeline-guards]]
  - [[structured-dev-cycle]]
---

# Stuck Recovery

Detect stuck loops and advise recovery strategies.

## Overview

Detects tasks stuck in repetitive failure loops and advises recovery strategies. The `stuck-detector.sh` hook blocks only identical operations in a row (`CLAUDE_STUCK_THRESHOLD`, default 3); everything else is advice, and the orchestrator decides the action.

| Pattern | Hook |
|---------|------|
| Identical edit of a file, same tool and target (read-only Bash excluded), or same error, in a row | Hard block (exit 2) |
| Same error 3 times within the last 10 calls | One `additionalContext` per error and session |
| Same agent type failing 3+ times in a row | Nothing; the orchestrator watches the results |

Both error signals need `is_error: true` in the PostToolUse input, which did not occur in 391 recorded events, so they are not to be counted on. Recovery options: fresh context, applying the [[model-escalation]] criteria, a different file or method, asking the user, or a structured context handoff.

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[model-escalation]], [[pipeline-guards]], [[task-decomposition]], [[systematic-debugging]] (root-cause workflow for a failure)
- **See also**: [[R004]], [[R021]]

## Sources

- `.claude/skills/stuck-recovery/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.51): follows the source: what the hook blocks and what it does not.
