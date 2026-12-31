---
title: Lists
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/lists/SKILL.md
related:
  - [[status]]
  - [[r010]]
---

# Lists

Show all commands, agents or rules, or the help for one command.

## Overview

Every list comes from the files of the project, never from memory. One Bash block reads the frontmatter of `.claude/skills/*/SKILL.md`, `.claude/agents/*.md` or the rule headers, and prints tab-separated rows.

| Option | Effect |
|--------|--------|
| (none) | commands by category; hidden (`user-invocable: false`) and moved names are left out |
| `--category <core\|harness\|package>` | filter commands |
| `--verbose` | add arguments and file |
| `--agents`, `--rules` | list agents (grouped by name prefix) or rules (by priority) |
| `--help <command>` | description, argument hint, options and examples from that `SKILL.md`, without running it |

`--help <command>` accepts the name with or without `/` and `omcustom:`, and replaces the removed help skill. A failing block shows its error; an empty result is reported as no entry.

## Key Details

- **Scope**: harness
- **User-invocable**: yes
- **Command**: `/omcustom:lists`
- **Effort**: not specified
- **Argument hint**: `[--category <category>] [--verbose] [--agents] [--rules] [--help <command>]`

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[status]] (system health)
- **Old name**: [[skills/help|help]] (moved-name notice)

## Sources

- `.claude/skills/lists/SKILL.md`
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): lists agents and rules and answers `--help <command>`.
