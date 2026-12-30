---
title: Omcustom Loop
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/omcustom-loop/SKILL.md
related:
  - [[pipeline]]
  - [[dag-orchestration]]
  - [[fsd]]
  - [[r009]]
  - [[r021]]
---

# Omcustom Loop

What runs on SubagentStop: an outcome record and the R007/R008 drift advisory. Nothing continues the work by itself.

## Overview

When a subagent completes, `task-outcome-recorder.sh` appends one record to `<state-dir>/.claude-task-outcomes-$PPID` (JSON lines, append-only for the session); `duration_seconds` is 0 when no start row has the same `session_id` and `agent_id`. SubagentStop carries no failure signal, so every record says `outcome=success` and the file is not a failure count. `eval-core-batch-save.sh` (Stop) and the [[skill-extractor]] skill read it.

`r007-r008-drift-advisor.sh` returns `additionalContext` on R007/R008 drift. It reaches the stopping subagent, which continues its own turn to answer; this does not continue the orchestrator's workflow. Failure notices for Agent/Task calls come from `PostToolUseFailure` (`subagent-failure-advisor.sh`).

The orchestrator reads the returned results and decides the next step ([[r010]]). The consecutive-completion and stall notices were removed in v2.0.51.

## Key Details

- **Scope**: core
- **User-invocable**: yes
- **Version**: 1.1.0
- **Command**: `/omcustom-loop` shows the description; there is no status command
- **Activation**: the hooks are wired in `.claude/hooks/hooks.json` (the source of `.claude/settings.json`, [[r021]]) and active by default; installed projects get the wiring merged into `.claude/settings.local.json`
- **Limits**: these hooks fire only when a subagent completes and none wakes an idle model; use foreground parallel agents ([[r009]]) for a deterministic follow-up

## Relationships

- **Depends on**: `SubagentStop` hook event (`.claude/hooks/hooks.json`)
- **Related skills**: [[pipeline]], [[dag-orchestration]], [[fsd]]
- **See also**: [[r009]] (foreground-agent fallback), [[r021]] (enforcement), [[hook-data-flow]]

## Sources

- `.claude/skills/omcustom-loop/SKILL.md` — skill definition
- Content-drift resync 2026-10-25: replaced the "session auto-continuation via SubagentStop prompt hook" framing with the source's advisory-only command-hook description (five hooks, no orchestrator-workflow continuation, drift-advisor `additionalContext` exception, consecutive-completion advisory instead of an auto-continue limit, no `status` subcommand).
- Content-drift resync 2026-10-25 (final corrections): narrowed idle-wake and guard-blocking statements to "these SubagentStop command hooks" (no `asyncRewake`; guard has no exit-2 path and no `decision` field; none continues the orchestrator's workflow).
- Content-drift resync 2026-10-26 (v2.0.7): the no-`decision`/`continue` evidence note now cites the CC 2.1.310 binary SubagentStop payload builder (inspected during the v2.0.6/v2.0.7 reviews) instead of "(#1880)"; the source's grep-pattern list (now including `continue:`, 0 hits) and content anchors are not restated on this page.
- Content-drift resync 2026-10-26 (v2.0.8): SubagentStop now runs four command hooks (`subagent-failure-advisor.sh` moved to PostToolUseFailure for Agent/Task); the consecutive-completion advisory wording follows the script ("4+ consecutive subagent completions, each within 60s of the previous", window chains); three of four hooks echo the payload; added the official hooks-doc `additionalContext` citations.
- Sync check 2026-12-08 (v2.0.34): the source's evidence note replaced its line-number anchors with content anchors. It now counts only the standalone `printf '%s\n' "$input"` echo lines, not the `$(printf … | jq …)` extraction lines, and cites the drift advisor's jq `additionalContext` expression and its `>&2` stderr line. The facts this page states are unchanged: three of the four hooks echo the payload, only the drift advisor uses `additionalContext`, and none blocks. This page cites no line anchors, so no body change.
- Content-drift resync 2026-12-30 (SKILL 1.1.0): the `cost-cap-advisor` mentions were removed; that hook no longer exists.
- Content-drift resync 2026-12-31 (v2.0.51): `auto-continue-guard.sh` and `stall-detection-advisor.sh` were removed; the page describes the two remaining SubagentStop hooks. Older entries describe earlier versions.
