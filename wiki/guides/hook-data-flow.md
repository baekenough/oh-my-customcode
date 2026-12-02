---
title: "Hook Data Flow Guide"
type: guide
updated: 2026-12-02
sources:
  - guides/hook-data-flow/README.md
related:
  - [[mgr-sauron]]
---

# Hook Data Flow Guide

Reference documentation for the stall detection pipeline that detects stalled parallel agents and emits R009 Adaptive Parallel Splitting advisories.

## Overview

Documents the three-script pipeline introduced in v0.78.0: `agent-start-recorder.sh` (SubagentStart), `task-outcome-recorder.sh` (SubagentStop first), and `stall-detection-advisor.sh` (SubagentStop second). The pipeline uses `/tmp/.claude-agent-*` files keyed by `$PPID` to track agent spawn times, durations, and compute stall ratios for R009 advisory output.

## Key Topics

- Three-script pipeline: SubagentStart → SubagentStop (the pipeline uses the first 2 handlers in order; 4 commands are wired in total: `task-outcome-recorder.sh`, `stall-detection-advisor.sh`, `auto-continue-guard.sh`, `r007-r008-drift-advisor.sh` — the last two are not part of the stall pipeline)
- Data flow through `/tmp/.claude-agent-starts-$PPID` and `/tmp/.claude-agent-durations-$PPID`
- Stall detection logic: `avg_duration * 2` threshold against still-running agents
- Outcome ledger `/tmp/.claude-task-outcomes-$PPID`: one writer (`task-outcome-recorder.sh`) and four readers (`model-escalation-advisor.sh`, `feedback-collector.sh`, `eval-core-batch-save.sh`, `skill-extractor-analyzer.sh`); under the current SubagentStop wiring it holds success rows only, because SubagentStop carries no failure signal, so the recorder's failure branch (and its stderr output) is unreachable
- SubagentStop stdin carries `agent_type` (+ `last_assistant_message`) but no `model`, `description`, or `is_error`: the recorder's model is always `"inherit"`, its description in practice comes from `last_assistant_message`, `is_error` is always false (so outcome is always `success`), and `.outcome` is never read; the stall advisor falls back to default `model`/`description`
- Advisory output format to stderr (R021 advisory-only, never blocks)
- Hook ordering criticality in `hooks.json` array
- Hook commands are anchored to the project root: `bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/scripts/<name>.sh"` — Claude Code injects `CLAUDE_PROJECT_DIR` into hook processes, and the `:-.` fallback keeps relative-path behavior when it is unset
- `hooks.json` is the source; the tracked `settings.json` hooks blocks are generated from it by `bun run sync:hooks` (also run at the end of `bun run build`) and must never be hand-edited
- Integration with R009 Adaptive Parallel Splitting rule
- State-file hardening (v2.0.32, #2009): `agent-start-recorder.sh` appends to `/tmp/.claude-agent-starts-$PPID` only when it is a regular, non-symlink file the user owns with link count 1, creates a missing file with `ln` from its own `mktemp` name, and trims the ring buffer through a per-instance `mktemp` sibling plus `mv -f`. `auto-continue-guard.sh` validates the counter text (digits only, at most 9) before any arithmetic and writes it atomically. Each script accepts a test-only path override (`OMCUSTOM_AGENT_STARTS_FILE`, `OMCUSTOM_LOOP_COUNT_FILE`, `OMCUSTOM_CONTEXT_BUDGET_FILE`). The source guide README is unchanged; these notes come from the hook scripts and `.claude/hooks/PARALLEL-GROUPS.md`.

## Relationships

- **Used by agents**: [[mgr-sauron]]
- **Related skills**: (referenced via R009 rule)
- **See also**: [[claude-code]], [[skill-bundle-design]]

## Sources

- `guides/hook-data-flow/README.md` — pipeline architecture, data flow diagram, stall detection logic
