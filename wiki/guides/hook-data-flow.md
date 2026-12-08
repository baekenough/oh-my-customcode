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
  - **What `OMCUSTOM_STATE_DIR` does and does not move**: it is used by 26 of the 28 files that carry the helper block (27 hook scripts plus `statusline.sh`, counted with `git grep -l`). It does not move `~/.claude/audit.jsonl` or the eval-core database.
    - Up to v2.0.34 (e8924055), four paths stayed under `/tmp` whatever `OMCUSTOM_STATE_DIR` said. From v2.0.35 they follow `${OMCUSTOM_STATE_DIR:-/tmp}`:
      - The StrategicCompact counter `claude-tool-count-$PPID` (no leading dot). It is now written and read by `strategic-compact-advisor.sh` and read by `task-state-precompact.sh`, and `OMCUSTOM_COMPACT_COUNTER_FILE` still replaces the whole path.
      - The two `mkdir` marker directories of `agent-teams-advisor.sh` and `model-escalation-advisor.sh`. They are created with mode 700 and used only after the helper block's `state_dir_ok` accepts them.
      - The `session-reflection.sh` worker, which is executed only after `state_ok` accepts it.
      - The `statusline.sh` debug log, which is appended through `state_append` only when `STATUSLINE_DEBUG` is set.
    - What still stays under `/tmp` regardless: the literal paths in the post-compact prompt of `hooks.json`, and the literal marker paths that skills, rules and the `stage-blocker.sh` message tell the model to write (for example `/tmp/.claude-dev-stage-$PPID`). The prompt literals are carved out to #2036. The model-written literals and the move of the default path into a per-user `0700` directory are left to a decision-needed follow-up linked to #2036.
    - `fail-axis-cause-advisor.sh` and `r007-r008-drift-advisor.sh` keep their dedup markers under `${TMPDIR:-/tmp}` with their own overrides. The post-compact prompt in `hooks.json` still names `/tmp` paths, so "With `OMCUSTOM_STATE_DIR` set, the hook and the prompt therefore look in different places."
  - **The `omcustom-state-io` helper block**: the block (`# BEGIN omcustom-state-io` … `# END omcustom-state-io`) is byte-identical in every carrier. It uses a path only when the parent directory is owned by the current user, or is sticky and root-owned like `/tmp`, and a single `find -P` lstat sees a regular file owned by the current uid with link count 1. A symlink, hard link, FIFO, directory or another user's file is not opened: an append is skipped and the record is lost, a read treats the file as absent, and "the refusal itself never makes the hook fail". A missing parent directory, which only an override can produce, makes the four JSONL appenders exit 1 (#1800). `cost-cap-advisor.sh` reads its advisory state the same way, so a planted state cannot suppress a warning or the 100% gate (observed with the same uid in an owned directory).
  - **Residuals and deferred items**: residuals are tracked for a follow-up that moves the files into a per-user `0700` directory. On macOS, `state_write`'s check-then-rename window let BSD `mv -h` move the temp file into a directory created at the path after the check. This was measured with the same uid; whether another uid can use the window in sticky `/tmp` on macOS is a hypothesis. On Linux, GNU `mv -fT` refuses and nothing moves (measured on Linux, local container, review r2). The README states that the plain `mv -f` writers kept from #2009 have the same window. "From v2.0.35 the StrategicCompact counter is written by `state_write` as well, so it shares this window."
    - **StrategicCompact counter script (v2.0.35)**: the counter now lives in `strategic-compact-advisor.sh`, which carries the helper block. It runs as PreToolUse with matcher `tool == "Edit" || tool == "Write"` and keeps the same group description. It reads the counter with `state_read`, keeps at most 16 characters, treats a value that is not a short decimal number as 0, and writes with `state_write`. Up to v2.0.34 (e8924055), the inline `hooks.json` command read a hard link or another user's file at the counter path, and a swap race could hang it: 13 of 60 runs hung when the #2021 review measured the equivalent script form.
    - **The #2040 Linux setup**: the #2040 review ran the new script whole against that race on Linux (local container, victim uid 1001, attacker uid 1002, `protected_symlinks=1`, `protected_hardlinks=1`). A 60-run rename-swap race hung 0 of 60 runs and spoofed 0 reminders. The image had no jq, so the other v2.0.35 paths were run as code cut verbatim from the edited files together with the frozen helper block. "The cross-uid cases on macOS were not measured."
    - **Counter preemption**: another uid that creates the counter first in sticky `/tmp` keeps the count at 1, so the compaction reminder never fires (fail-silent). Measured with the #2040 Linux setup.
    - **Marker preemption**: another uid that creates either advisory marker directory first makes `state_dir_ok` refuse it, so the advisory shows on every call (fail-open) instead of being suppressed. Measured with the #2040 Linux setup: every plant kind and a 60-run swap race emitted the advisory every time (60/60 for each advisor).
    - **Debug-log preemption**: a node another uid places at the debug-log path makes `state_append` skip the append, so debug lines are dropped. This applies only when `STATUSLINE_DEBUG` is set. Measured with the #2040 Linux setup: 0 of 60 runs hung and no plant was appended through.
    - **Refused worker**: a worker file that `state_ok` refuses is removed, and session reflection is skipped for that Stop event (from the code). With the #2040 Linux setup, the victim's content ran 60 of 60 times and the attacker's content 0 times. Because the worker is executed, `OMCUSTOM_STATE_DIR` and the other overrides must name private directories (owned by the user and not writable by others).
    - **Lost increments**: concurrent Edit/Write calls can lose counter increments, because the read-increment-write sequence is not locked. This is pre-existing; the inline command had the same race.
    - **Double count after an update**: if a user changed the description of the old StrategicCompact hook group, `omcustom update` keeps that group as user-owned and adds the new script group beside it, so the counter is incremented twice per call. With the description unchanged, the old group is replaced cleanly (measured with `mergeHookBlocks`).
    - **Adjacent #2009 markers**: another uid that pre-creates the #2009 `mkdir`-claim markers (`.claude-destructive-git-threshold-$PPID`, `.claude-r010-threshold-$PPID`, `.claude-budget-blocked-$PPID`) suppresses their once-per-session output or gate. This is from the code and not measured; v2.0.35 does not change these markers.
    - **Cost advisory and cost bridge**: another uid holding the cost-advisory file in sticky `/tmp` makes the warning repeat on every call (measured on Linux, local container, review r2). Another uid pre-creating the cost bridge silences `cost-cap-advisor.sh` (measured on Linux by the #2021 review); this is deferred to the `0700`-directory follow-up.

## Relationships

- **Used by agents**: [[mgr-sauron]]
- **Related skills**: (referenced via R009 rule)
- **See also**: [[claude-code]], [[skill-bundle-design]]

## Sources

- `guides/hook-data-flow/README.md` — pipeline architecture, data flow diagram, stall detection logic
- Content-drift resync 2026-12-08 (v2.0.34, #2021): the README gained "Path overrides and refusal rules (#2021)", summarized above. It covers the override variables and their precedence, `OMCUSTOM_STATE_DIR` scope and exceptions, the `omcustom-state-io` refusal semantics, and the measured residuals and deferred items. The v2.0.32 bullet's "README is unchanged" statement is now scoped to v2.0.32.
- Content-drift resync 2026-12-08 (v2.0.35): the README moved the StrategicCompact counter into the new `strategic-compact-advisor.sh` and moved the marker directories, the reflection worker and the statusline debug log under `${OMCUSTOM_STATE_DIR:-/tmp}`. The carrier count is now "26 of the 28". What still stays under `/tmp` is the post-compact prompt literals (#2036) and the model-written literals (a decision-needed follow-up). The README also added residuals measured with the #2040 Linux setup and items "from the code", plus the description-change double count. This page replaced its v2.0.34 statements "25 of the 27", "stay under `/tmp`" and the inline counter "deferred".
