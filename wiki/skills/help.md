---
title: Help
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/help/SKILL.md
related:
  - [[lists]]
---

# Help

Moved in v2.0.52 to `/omcustom:lists --help`.

## Overview

The old command `/omcustom:help` holds only a notice: it tells the user the new name and what to type with the same arguments, does not start the successor, and names any agent file that still lists the old name in `skills:`. The five notices go in a later release.

## Where the function is now

Help for one command is `/omcustom:lists --help <command>`; lists of commands, agents and rules come from the same skill ([[lists]]).

## Key Details

- **Scope**: package
- **User-invocable**: yes
- **Effort**: not specified

## Relationships

- **Successor**: [[lists]]
- **See also**: [skill reference](../../docs/reference/skills.md) (names that changed in v2.0.52)

## Sources

- `.claude/skills/help/SKILL.md`
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): replaced by a moved-name notice.
