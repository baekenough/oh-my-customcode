---
name: omcustom-loop
description: "What runs on SubagentStop: an outcome record and the R007/R008 drift advisory. Nothing continues the work by itself"
scope: core
version: 1.1.0
user-invocable: true
---

# /omcustom-loop — SubagentStop hooks

## Overview

When a subagent completes, `task-outcome-recorder.sh` appends one record to `<state dir>/.claude-task-outcomes-$PPID` (JSON lines, append-only for the session); `duration_seconds` is 0 when no start row has the same `session_id` and `agent_id`. SubagentStop carries no failure signal, so every record says `outcome=success`: do not read the file as a failure count. `eval-core-batch-save.sh` (Stop) and the `skill-extractor` skill read it.

Nothing continues the work by itself: the orchestrator reads the returned results and decides the next step (R010). The consecutive-completion and stall notices were removed in v2.0.51.

## Other SubagentStop output

`r007-r008-drift-advisor.sh` returns `additionalContext` on R007/R008 drift. It reaches the stopping subagent, which continues its own turn to answer; this does not continue the orchestrator's workflow. Failure notices for Agent/Task calls come from `PostToolUseFailure` (`subagent-failure-advisor.sh`), not from SubagentStop.

## Limitations

- These hooks fire only when a subagent completes; none wakes an idle model (no `asyncRewake` in `.claude/hooks/hooks.json` or `.claude/settings.json`).
- Use foreground parallel agents (R009) when you need a deterministic follow-up.

## Usage

`/omcustom-loop` shows this description; there is no status command. The hooks are wired in `.claude/hooks/hooks.json` (the source of `.claude/settings.json`, R021) and are active by default; installed projects get the wiring merged into `.claude/settings.local.json`.
