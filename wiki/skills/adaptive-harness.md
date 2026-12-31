---
title: Adaptive Harness
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/adaptive-harness/SKILL.md
related:
  - [[analysis]]
  - [[r016]]
  - [[mgr-creator]]
  - [[mgr-sauron]]
  - [[agent-eval-framework]]
  - [[harness-engineering]]
---

# Adaptive Harness

Auto-detects a target project's tech stack and recommends how the oh-my-customcode harness fits it: it lists agents without a match, flags missing experts as gaps, and keeps a project profile with the recommendations. It switches no agent off and moves or deletes no agent file.

## Overview

The skill (`/omcustom:adaptive-harness`, scope `harness`, `effort: high`) only recommends. Claude Code also reads the subfolders of `.claude/agents/`, so a moved agent would stay active, and `omcustom update` puts missing shipped files back.

| Flag | Effect |
|------|--------|
| `--scan` | Read/Glob/Grep only; returns the detected stack with `detection_evidence`, writes nothing |
| `--optimize` | Compares the installed agents with the project; lists agents without a match, gaps, and leftovers in `.claude/agents/.inactive/` (older versions moved files there). Writes nothing |
| `--learn` | Mines outputs, agent memory and eval data for `usage_stats`/`failure_patterns`, then saves the profile |
| `--export` / `--import` | Bundles a profile; import shows recommendations, then saves |

Default (no flag) runs `--scan`, `--optimize`, then Save Profile (a delegated write of `.claude/project-profile.yaml`, merged with manual entries, plus a record in `.claude/outputs/harness-adaptations/`). `--dry-run` writes nothing. Manager, system, `tracker-checkpoint` and `wiki-curator` agents are never listed as without a match.

## Relationships

- **Invoked by**: [[analysis]] (`/omcustom:analysis` offers the default run after its own tech-stack pass)
- **Triggered by**: the user or `/omcustom:analysis`; no hook checks the profile since v2.0.51, so run `/omcustom:adaptive-harness` on first use or after project manifests change
- **Gaps**: suggests `omcustom update` for a shipped agent, [[mgr-creator]] for any other
- **Followed by**: [[mgr-sauron]] structural verification (R017) after a recommendation was carried out
- **Feeds**: [[r016]] — failure patterns from `--learn` may trigger rule updates
- **Data sources for `--learn`**: [[agent-eval-framework]] output, its benchmark included
- **Positioned in**: [[harness-engineering]] guide, Project Profile Learning perspective

## Notes

The user decides what to do with a recommendation; a delegated agent makes any change ([[r010]]).

## Sources

- `.claude/skills/adaptive-harness/SKILL.md` — skill definition
- Sync check 2026-12-28: `SKILL.md` changed one Execution Rules line (R010 delegation now names "agents", not "subagents"); this page has no statement that limits file writers to subagents, so no body change.
- Content-drift resync 2026-12-31 (v2.0.51): the SessionStart profile check hook was removed (SKILL 1.1.0).
- Content-drift resync 2026-12-31 (v2.0.52): the skill became recommend-only; it no longer moves agents to `.inactive/` and `--optimize --restore` is gone.
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): links to merged or removed skills point to their successors.
