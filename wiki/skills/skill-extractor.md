---
title: Skill Extractor
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/skill-extractor/SKILL.md
related:
  - [[mgr-creator]]
  - [[R016]]
---

# Skill Extractor

Analyze task trajectories to propose reusable SKILL.md candidates from successful patterns.

## Overview

Reads task outcome data (`.claude-task-outcomes-$PPID` in `<state-dir>`, resolved with the `omcustom-state-dir.sh` helper; if the helper fails it reports the failure and stops), groups by `(agent_type, skill)` pattern, and proposes new SKILL.md candidates for patterns with ≥3 confirmed successes and ≥80% success rate. The recorded `outcome` cannot tell success from failure (every record says `success`), so a run counts only when the session shows it (passing tests, accepted review, commit or a checked result); unconfirmed runs count against the rate. `--all` reads the recorded sessions of this project instead of the current one. Failure mode reads agent and project auto memory: a pattern seen twice is proposed, three times becomes a failure pattern for a new skill. `--dry-run` writes and delegates nothing. Presents confidence-ranked proposals (low/medium/high) and delegates approved skill creation to `mgr-creator`. Never auto-creates without user approval. No hook analyzes outcomes automatically since v2.0.51; run this skill to analyze the outcomes file.

## Key Details

- **Scope**: core
- **User-invocable**: yes
- **Command**: `/skill-extractor`
- **Effort**: not specified
- **Argument hint**: `[--mode success|failure] [--threshold <n>] [--all] [--dry-run]`

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[mgr-creator]], [[skills-sh-search]]
- **See also**: [[R016]], [[R006]], [[guides/skill-promotion]] (promoting patterns into skills)

## Sources

- `.claude/skills/skill-extractor/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.51): the Stop hook `skill-extractor-analyzer.sh` was removed (SKILL 1.1.0).
- Content-drift resync 2026-12-31 (v2.0.52): successes must be confirmed from the session.
- Content-drift resync 2026-12-31 (v2.0.52, after review): `--all`, `--mode failure` thresholds and `--dry-run` precedence.
