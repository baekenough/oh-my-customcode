---
title: Skill Extractor
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/skill-extractor/SKILL.md
  - .claude/skills/skill-extractor/cross-session.md
related:
  - [[mgr-creator]]
  - [[R016]]
  - [[sys-memory-keeper]]
  - [[skills-sh-search]]
  - [[skill-promotion-instinct-extraction]]
---

# Skill Extractor

Proposes reusable SKILL.md candidates from successful patterns, or mines recurring failures.

## Overview

Nothing analyzes outcomes automatically; the skill runs when called, and creates a skill only through `mgr-creator` after the user approves. `--dry-run` writes and delegates nothing.

| Mode | Input and result |
|------|------------------|
| success (default) | task outcomes of this session (`--all`: of this project), grouped by agent and skill; at least 3 confirmed successes (`--threshold`) and 80% rate, with low, medium or high confidence |
| `--mode failure` | all feedback memories; a pattern seen twice is proposed, three times becomes a failure pattern |
| `--days N` | main-session transcripts of all projects (default 14 days), clustered by domain, action and error class (`--min-repeat`, `--cluster-only`) |

The recorded `outcome` always says `success`, so a run counts only when the session shows it (tests, review, commit or a checked result).

## `--days`

It follows `cross-session.md` and replaces the removed instinct-extractor skill. Transcripts can hold secrets, so the row list carries no text, and single records are read with a command that leaves out credential and URL lines ([[r001]]). `-d` means `--dry-run`, and `--days` does not combine with `--mode` or `--all`.

## Key Details

- **Scope**: core
- **User-invocable**: yes
- **Command**: `/skill-extractor`
- **Version**: 1.1.0
- **Argument hint**: `[--mode success|failure] [--threshold <n>] [--all] [--days <n>] [--min-repeat <n>] [--cluster-only] [--dry-run]`

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[skills-sh-search]], [[omcustom-feedback]]
- **See also**: [[R016]], [[R006]], [[guides/skill-promotion]] (promoting patterns into skills), [[skill-promotion-instinct-extraction]]
- **Old name**: [[skills/instinct-extractor|instinct-extractor]] (moved-name notice)

## Sources

- `.claude/skills/skill-extractor/SKILL.md`
- `.claude/skills/skill-extractor/cross-session.md`
- Content-drift resync 2026-12-31 (v2.0.51): the Stop hook `skill-extractor-analyzer.sh` was removed (SKILL 1.1.0).
- Content-drift resync 2026-12-31 (v2.0.52): successes must be confirmed from the session.
- Content-drift resync 2026-12-31 (v2.0.52, after review): `--all`, `--mode failure` thresholds and `--dry-run` precedence.
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): gained the `--days` mode of instinct-extractor.
