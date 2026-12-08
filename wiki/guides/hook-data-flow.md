---
title: "Hook Data Flow Guide"
type: guide
updated: 2026-12-08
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
- State-file hardening (v2.0.32, #2009): `agent-start-recorder.sh` appends to `/tmp/.claude-agent-starts-$PPID` only when it is a regular, non-symlink file the user owns with link count 1, creates a missing file with `ln` from its own `mktemp` name, and trims the ring buffer through a per-instance `mktemp` sibling plus `mv -f`. `auto-continue-guard.sh` validates the counter text (digits only, at most 9) before any arithmetic and writes it atomically. In v2.0.32 each script accepted a test-only path override (`OMCUSTOM_AGENT_STARTS_FILE`, `OMCUSTOM_LOOP_COUNT_FILE`, `OMCUSTOM_CONTEXT_BUDGET_FILE`). The source guide README did not describe these at that time, so these notes came from the hook scripts and `.claude/hooks/PARALLEL-GROUPS.md`. Since v2.0.34 the README documents the overrides and the shared helper block (next bullet).
- Path overrides and refusal rules (v2.0.34, #2021; README section "Path overrides and refusal rules (#2021)"):
  - **Resolution order**: "A writer and its readers resolve a path with the same expression". The file-specific variable is used when it is set, otherwise `$OMCUSTOM_STATE_DIR` replaces `/tmp`, otherwise `/tmp` is used. "Both variables are meant for tests and sandboxes; the directory must already exist."
  - **Per-file variables**: the README tabulates one variable per state file, each with its writer and readers: `OMCUSTOM_AGENT_STARTS_FILE`, `OMCUSTOM_AGENT_DURATIONS_FILE`, `OMCUSTOM_TASK_OUTCOMES_FILE`, `OMCUSTOM_TASK_COUNT_FILE`, `OMCUSTOM_STUCK_HISTORY_FILE`, `OMCUSTOM_CONTEXT_BUDGET_FILE`, `OMCUSTOM_LOOP_COUNT_FILE` and `OMCUSTOM_COMPACT_COUNTER_FILE`. The outcome ledger's readers include the TypeScript readers in `packages/eval-core` and `packages/serve` (through each package's `state-file.ts`).
  - **What `OMCUSTOM_STATE_DIR` does and does not move**: it is used by 25 of the 27 files that carry the helper block (26 hook scripts plus `statusline.sh`, counted with `git grep -l`). It does not move `~/.claude/audit.jsonl` or the eval-core database. Some paths stay under `/tmp` regardless: the StrategicCompact counter (unless its own variable is set), two `mkdir` advisory marker directories, the `session-reflection.sh` worker and the `statusline.sh` debug log. `fail-axis-cause-advisor.sh` and `r007-r008-drift-advisor.sh` keep their dedup markers under `${TMPDIR:-/tmp}` with their own overrides. The post-compact prompt in `hooks.json` still names `/tmp` paths, so "With `OMCUSTOM_STATE_DIR` set, the hook and the prompt therefore look in different places."
  - **The `omcustom-state-io` helper block**: the block (`# BEGIN omcustom-state-io` … `# END omcustom-state-io`) is byte-identical in every carrier. It uses a path only when the parent directory is owned by the current user, or is sticky and root-owned like `/tmp`, and a single `find -P` lstat sees a regular file owned by the current uid with link count 1. A symlink, hard link, FIFO, directory or another user's file is not opened: an append is skipped and the record is lost, a read treats the file as absent, and "the refusal itself never makes the hook fail". A missing parent directory, which only an override can produce, makes the four JSONL appenders exit 1 (#1800). `cost-cap-advisor.sh` reads its advisory state the same way, so a planted state cannot suppress a warning or the 100% gate (observed with the same uid in an owned directory).
  - **Residuals and deferred items**: these are tracked for a follow-up that moves the files into a per-user `0700` directory. On macOS, `state_write`'s check-then-rename window let BSD `mv -h` move the temp file into a directory created at the path after the check. This was measured with the same uid; whether another uid can use the window in sticky `/tmp` on macOS is a hypothesis. On Linux, GNU `mv -fT` refuses and nothing moves (measured on Linux, local container, review r2). The README states that the plain `mv -f` writers kept from #2009 have the same window. The inline StrategicCompact counter command cannot carry the helper block, so that reader is deferred: 13 of 60 runs hung when the #2021 review measured the equivalent script form. Another uid holding the cost-advisory file in sticky `/tmp` makes the warning repeat on every call (measured on Linux, local container, review r2). Another uid pre-creating the cost bridge silences `cost-cap-advisor.sh` (measured on Linux by the #2021 review); this is deferred to the `0700`-directory follow-up.

## Relationships

- **Used by agents**: [[mgr-sauron]]
- **Related skills**: (referenced via R009 rule)
- **See also**: [[claude-code]], [[skill-bundle-design]]

## Sources

- `guides/hook-data-flow/README.md` — pipeline architecture, data flow diagram, stall detection logic
- Content-drift resync 2026-12-08 (v2.0.34, #2021): the README gained "Path overrides and refusal rules (#2021)", summarized above. It covers the override variables and their precedence, `OMCUSTOM_STATE_DIR` scope and exceptions, the `omcustom-state-io` refusal semantics, and the measured residuals and deferred items. The v2.0.32 bullet's "README is unchanged" statement is now scoped to v2.0.32.
