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
  - [[harness-eval]]
  - [[agent-eval-framework]]
  - [[harness-engineering]]
---

# Adaptive Harness

Auto-detects a target project's tech stack and optimizes the oh-my-customcode harness to fit it — deactivating agents the project doesn't need, flagging missing experts as gaps, and persisting a project profile that drives future activation decisions.

## Overview

The skill (`/omcustom:adaptive-harness`, scope `harness`, `effort: high`) writes and maintains `.claude/project-profile.yaml` in the TARGET project (never the harness itself), merging new detections into any manual edits rather than overwriting.

| Flag | Effect |
|------|--------|
| `--scan` | Read/Glob/Grep only, no writes — matches manifest files to a fixed indicator table, records `detection_evidence` with confidence, writes/merges the profile |
| `--optimize` | Diffs `active_agents` (profile) against `.claude/agents/*.md`; moves non-active, non-protected agents to `.claude/agents/.inactive/` (delegated per R010); flags missing active agents as gaps |
| `--learn` | Mines `.claude/outputs/`, `.claude/agent-memory/`, and eval output for `usage_stats`/`failure_patterns`; suggests rule overrides or model escalation |
| `--export` / `--import` | Bundles/applies the profile + active-agent list across projects |

Default (no flag) runs `--scan` then `--optimize`. `--dry-run` suppresses all writes. `--optimize --restore` reverses the last deactivation. Manager/system agents (`mgr-creator`, `mgr-gitnerd`, `mgr-sauron`, `mgr-supplier`, `mgr-updater`, `mgr-claude-code-bible`, `sys-memory-keeper`, `sys-naggy`, `arch-documenter`, `arch-speckit-agent`) are unconditionally protected from deactivation.

## Relationships

- **Invoked by**: [[analysis]] (`/omcustom:analysis` calls `--scan` after its own tech-stack pass)
- **Triggered by**: the user or `/omcustom:analysis`; no hook checks the profile since v2.0.51, so run `/omcustom:adaptive-harness --scan` on first use or after project manifests change
- **Delegates gaps to**: [[mgr-creator]] when `--optimize` finds an active agent missing from `.claude/agents/`
- **Followed by**: [[mgr-sauron]] structural verification (R017) after `--optimize` moves files
- **Feeds**: [[r016]] — failure patterns from `--learn` may trigger rule updates
- **Data sources for `--learn`**: [[harness-eval]] and [[agent-eval-framework]] output
- **Positioned in**: [[harness-engineering]] guide, Project Profile Learning perspective

## Notes

Writes (profile, `.inactive/` moves, `.claude/outputs/harness-adaptations/YYYY-MM-DD.md` log) are direct under the `bypassPermissions` permission mode (CC v2.1.121+) — no `/tmp/*.sh` wrapper needed. `.inactive/` is git-tracked so deactivation history is visible.

## Sources

- `.claude/skills/adaptive-harness/SKILL.md` — skill definition
- Sync check 2026-12-28: `SKILL.md` changed one Execution Rules line (R010 delegation now names "agents", not "subagents"); this page has no statement that limits file writers to subagents, so no body change.
- Content-drift resync 2026-12-31 (v2.0.51): the SessionStart profile check hook was removed (SKILL 1.1.0).
