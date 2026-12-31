---
title: sec-agentshield-wrapper
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/sec-agentshield-wrapper/SKILL.md
related:
  - [[adversarial-review]]
---

# sec-agentshield-wrapper

Moved in v2.0.52 to `/adversarial-review --pre "<target> — <intent>"`.

## Overview

The old command `/sec-agentshield-wrapper` holds only a notice: it tells the user the new name and what to type with the same arguments, does not start the successor, and names any agent file that still lists the old name in `skills:`. The five notices go in a later release.

## Where the function is now

The security check before code is written (PROCEED, CAUTION or BLOCK) is the `--pre` mode of [[adversarial-review]] (`pre-flight.md`).

## Key Details

- **Scope**: package
- **User-invocable**: yes
- **Effort**: not specified

## Relationships

- **Successor**: [[adversarial-review]]
- **See also**: [skill reference](../../docs/reference/skills.md) (names that changed in v2.0.52)

## Sources

- `.claude/skills/sec-agentshield-wrapper/SKILL.md`
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): replaced by a moved-name notice.
