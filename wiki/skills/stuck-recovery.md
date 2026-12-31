---
title: Stuck Recovery
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/stuck-recovery/SKILL.md
related:
  - [[pipeline]]
  - [[structured-dev-cycle]]
  - [[evaluator-optimizer]]
  - [[hook-data-flow]]
  - [[r010]]
---

# Stuck Recovery

Detects stuck loops and advises recovery strategies, including when to move an agent to a higher model.

## Overview

Only identical operations in a row are blocked by a hook; everything else is advice, and the orchestrator decides ([[r010]]). "In a row" means `CLAUDE_STUCK_THRESHOLD` calls (default 3).

| Signal | Hook |
|--------|------|
| Identical edit, or same tool and target, in a row (read-only Bash excluded) | `stuck-detector.sh` blocks (exit 2) |
| Same call and error 3 times in the last 10 failures | `repeated-failure-advisor.sh`: one hint per error and session |
| Agent fails 2+ times, or 3+ failures in a row across types | none; the orchestrator watches results |

Strategies: fresh context, a higher model, another approach, asking the user, or a context reset with a written handoff (preferred over compaction above 30 minutes or 80% context).

## Moving an agent to a higher model

The path is haiku, sonnet, opus. Escalate after 2 or more failures of one agent type, or 3 or more consecutive failures across types, when the next spawn would use haiku or sonnet; consider going back after 5 successes. No hook advises this, and the outcome ledger records successes only, so count failures from observed results. This section took over the removed model-escalation skill.

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[pipeline]] (guard limits), [[evaluator-optimizer]] (repeated FAIL), [[systematic-debugging]] (root-cause workflow for a failure)
- **See also**: [[r004]], [[r021]], [[hook-data-flow]]

## Sources

- `.claude/skills/stuck-recovery/SKILL.md`
- Content-drift resync 2026-12-31 (v2.0.51): follows the source: what the hook blocks and what it does not.
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): absorbed the model-escalation criteria.
