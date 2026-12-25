# Hook Data Flow: Stall Detection Pipeline

Added in v0.78.0. Documents the three-script pipeline that detects stalled parallel agents and emits R009 Adaptive Parallel Splitting advisories.

Related rule: `.claude/rules/MUST-parallel-execution.md` (R009 Adaptive Parallel Splitting section)

---

## Overview

When multiple agents run in parallel, one agent may take significantly longer than its peers. The stall detection pipeline identifies this condition at the moment any agent completes and advises the orchestrator to spawn independent pending tasks immediately — without cancelling the stalled agent.

The pipeline spans two hook events and three scripts:

| Event | Script | Role |
|-------|--------|------|
| SubagentStart | `agent-start-recorder.sh` | Record spawn timestamp |
| SubagentStop (1st) | `task-outcome-recorder.sh` | Read start time, record outcome with duration |
| SubagentStop (2nd) | `stall-detection-advisor.sh` | Read start times, compare durations, emit advisory, consume start entry |

---

## Data Flow

`<state-dir>` below is the per-user state directory (see "Default state directory (#2048)" under Shared Files).

```
SubagentStart event
  └─ agent-start-recorder.sh
       reads:  stdin JSON (agent_type, model, description)
       writes: <state-dir>/.claude-agent-starts-$PPID  (appends 1 JSON line)

SubagentStop event  [hooks execute in array order — ordering is critical]
  │
  ├─ [1] task-outcome-recorder.sh
  │       reads:  stdin JSON — SubagentStop carries `agent_type` (+ `last_assistant_message`) but no `model`, no `description`, no `is_error`. Actual reads:
  │               agent_type  = `(.agent_type? // .tool_input?.subagent_type? // "unknown") | tostring`
  │               model       = `(.model? // .tool_input?.model? // "inherit") | tostring`  → always "inherit" here
  │               description = first non-empty of `.tool_input?.description?`, `.description?`, `.last_assistant_message?` (strings only) → in practice `last_assistant_message`
  │               is_error    = `(.tool_response?.is_error? // .tool_output?.is_error? // false) | tostring` → always false here, so outcome is always "success"
  │               (`.outcome` is never read from stdin)
  │       reads:  <state-dir>/.claude-agent-starts-$PPID  (duration calc — entry still present)
  │       writes: <state-dir>/.claude-task-outcomes-$PPID  (appends 1 JSON line: timestamp, agent_type, model, outcome, pattern_used, skill, description, error_summary, duration_seconds, then session_id and cwd appended last — empty strings when the stdin JSON has none)
  │       writes: stderr  (failure branch only; unreachable under SubagentStop: "SubagentStop carries no error signal", task-outcome-recorder.sh)
  │
  ├─ [2] stall-detection-advisor.sh
  │       reads:  stdin JSON (`.agent_type // "unknown"`; `.model // "inherit"` and `.description // ""` fall back to defaults because SubagentStop carries neither)
  │       reads:  <state-dir>/.claude-agent-starts-$PPID  (finds matching start entry for duration)
  │       reads:  <state-dir>/.claude-agent-durations-$PPID  (peer durations for average calculation)
  │       writes: <state-dir>/.claude-agent-durations-$PPID  (appends completed agent's duration)
  │       writes: <state-dir>/.claude-agent-starts-$PPID  (removes consumed start entry)
  │       writes: stderr  (advisory block if stall detected — R021 advisory-only)
  │
  ├─ [3] auto-continue-guard.sh   (consecutive-completion counter; advisory from the 4th consecutive completion)
  └─ [4] r007-r008-drift-advisor.sh   (R007/R008 header/prefix drift advisory; not part of the stall pipeline)

Wired SubagentStop commands, in order (`jq '[.hooks.SubagentStop[].hooks[].command]' .claude/settings.json`; 4 entries, one matcher `*`):
task-outcome-recorder.sh, stall-detection-advisor.sh, auto-continue-guard.sh, r007-r008-drift-advisor.sh.
```

### Stall Detection Logic

At SubagentStop, after at least one peer has already completed:

1. Calculate `avg_duration` from all entries in `.claude-agent-durations-$PPID`
2. Set `stall_threshold = avg_duration * 2`
3. Scan `.claude-agent-starts-$PPID` for agents not yet in the duration file (still running)
4. For each still-running agent where `elapsed > stall_threshold`, emit advisory to stderr

The current agent's duration is recorded *after* stall detection so it does not inflate the average for its own check.

### Advisory Output Format

```
─── [Stall Detection Advisory] ───────────────────────────
  Stalled: {agent_type}:{model} ({elapsed}s elapsed, 2x avg {avg_duration}s)
  Description: {description}
  ⚡ Consider spawning independent pending tasks immediately
  R009 Adaptive Parallel Splitting applies
──────────────────────────────────────────────────────────
```

---

## Shared Files

| File | Writer | Readers | Lifecycle |
|------|--------|---------|-----------|
| `<state-dir>/.claude-agent-starts-$PPID` | `agent-start-recorder.sh` (append) | `task-outcome-recorder.sh` (read), `stall-detection-advisor.sh` (read + remove entry) | Session-scoped via PPID; ring buffer 50 entries; entry removed after `stall-detection-advisor` consumes it |
| `<state-dir>/.claude-task-outcomes-$PPID` | `task-outcome-recorder.sh` (append) | `model-escalation-advisor.sh` (PreToolUse Agent/Task), `feedback-collector.sh`, `eval-core-batch-save.sh` (runs `eval-core collect --ppid`, which imports the ledger and derives sessions and projects from each record's `session_id` and `cwd`; reruns deduplicate), `skill-extractor-analyzer.sh` (at Stop) | Session-scoped via PPID; ring buffer 50 entries; success rows only — SubagentStop carries no failure signal and no currently wired hook path writes a failure row (the recorder's failure branch needs `is_error`, which SubagentStop never carries), so the escalation advisory's failure count stays 0 |
| `<state-dir>/.claude-agent-durations-$PPID` | `stall-detection-advisor.sh` (append) | `stall-detection-advisor.sh` (read for average calculation) | Session-scoped via PPID; ring buffer 50 entries |
| `<state-dir>/.claude-herdr-idle-$PPID` (plus lock file `<state-dir>/.claude-herdr-idle-$PPID.lock`) | `herdr-idle-advisor.sh` (PreToolUse Agent/Task; one line `<epoch> <candidate key>`, replaced on each shown advisory; the hook takes a non-blocking `flock` via python3 `fcntl.flock` on fd 9 of the 0600 lock file, created with `set -C`; old claim directories are removed when stale) | `herdr-idle-advisor.sh` | Session-scoped via PPID; throttles the idle-herdr-agent advisory (same candidate set is shown again after 600 s); a parallel call that finds the lock held stays silent; the hook exits at once outside herdr or when `OMCUSTOM_HERDR_ORCHESTRATION=off`; advisory only, never blocks |
| `<state-dir>/.claude-herdr-lane-$PPID` | `herdr-idle-advisor.sh` (PreToolUse Agent/Task; one line `<epoch>`, written under the same lock) | `herdr-idle-advisor.sh` | Session-scoped via PPID; rate-limits the lane reminder (re-run `hc-detect.sh`, pick the lane from the herdr-delegate Roles table) to at most once per 300 s (#2097); advisory only, never blocks |

### Default state directory (#2048)

`<state-dir>` in the paths of this guide is the per-user state directory. The helper `.claude/hooks/scripts/omcustom-state-dir.sh` prints it and exits 0, or prints one line on stderr and exits 1 when it refuses the directory.

| Case | `<state-dir>` |
|------|---------------|
| macOS | the output of `getconf DARWIN_USER_TEMP_DIR` joined with `omcustom-state-<uid>`, a directory under `/var/folders/<hash>/T/` (placeholder) |
| Other platforms | `/tmp/omcustom-state-<uid>` |
| `OMCUSTOM_STATE_DIR` set | that value, verbatim |

The directory is created with mode `0700` and accepted only after one lstat check that includes the owner. The helper refuses it when another uid owns it, when it is a symlink, when its mode is wrong, when it carries an ACL on Linux, or when `getconf` fails on macOS. After a refusal the state-backed gates fail open: the cost cap, the context-budget gates, the stage gate, the advisories and the task-state restore do nothing. `session-env-check.sh` then emits one SessionStart `additionalContext` notice that names these gates and the recovery: set `OMCUSTOM_STATE_DIR=<user-owned 0700 dir>`, or run `chmod 700` on a directory of the wrong mode that the user owns.

Blast radius on Linux: `/tmp` is shared, so one other uid that creates `/tmp/omcustom-state-<uid>` first (or plants a symlink there) disables every state-backed gate for that user until the directory is fixed or `OMCUSTOM_STATE_DIR` is set. This is fail-open, not a spoofing path. On macOS the directory sits under the per-user temp directory, which other uids cannot write.

Model-side marker writes (for example `.claude-fsd-$PPID`) use the same directory through the helper:

```bash
d=$(bash "$(git rev-parse --show-toplevel)/.claude/hooks/scripts/omcustom-state-dir.sh") && printf '%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$d/.claude-fsd-$PPID"
```

Legacy path: files named `/tmp/.claude-*` from earlier versions are ignored. They are never read, copied or deleted. A session that spans `omcustom update` loses its markers once, because the new code looks only in `<state-dir>`.

### Path overrides and refusal rules (#2021)

A writer and its readers resolve a path with the same expression: the file-specific variable when it is set, otherwise `<state-dir>` (`$OMCUSTOM_STATE_DIR` when set, otherwise the per-user default above) plus the file name. Both variables are meant for tests and sandboxes; the directory must already exist.

| Variable | Path it replaces | Writer | Readers |
|----------|------------------|--------|---------|
| `OMCUSTOM_AGENT_STARTS_FILE` | `.claude-agent-starts-$PPID` | `agent-start-recorder.sh` | `stall-detection-advisor.sh`, `task-outcome-recorder.sh` |
| `OMCUSTOM_AGENT_DURATIONS_FILE` | `.claude-agent-durations-$PPID` | `stall-detection-advisor.sh` | `stall-detection-advisor.sh` |
| `OMCUSTOM_TASK_OUTCOMES_FILE` | `.claude-task-outcomes-$PPID` | `task-outcome-recorder.sh` | `feedback-collector.sh`, `model-escalation-advisor.sh`, `eval-core-batch-save.sh` (the variables reach `eval-core collect` through its environment), `skill-extractor-analyzer.sh`, and the TypeScript readers `packages/eval-core/src/collect/outcome-parser.ts`, `packages/serve/src/lib/server/analytics.ts` and `packages/serve/src/lib/server/eval-reader.ts` (through each package's `state-file.ts`) |
| `OMCUSTOM_TASK_COUNT_FILE` | `.claude-task-count-$PPID` | `agent-teams-advisor.sh` | `task-outcome-recorder.sh` |
| `OMCUSTOM_STUCK_HISTORY_FILE` | `.claude-tool-history-$PPID` | `stuck-detector.sh` | `stuck-detector.sh` |
| `OMCUSTOM_CONTEXT_BUDGET_FILE` | `.claude-context-budget-$PPID`; its block marker and perf log then sit next to it (`<file>.blocked`, `<file>.perf.log`) | `context-budget-advisor.sh` | `context-budget-advisor.sh` |
| `OMCUSTOM_LOOP_COUNT_FILE` | `.claude-loop-count-$PPID` | `auto-continue-guard.sh` | `auto-continue-guard.sh`, `task-state-precompact.sh` |
| `OMCUSTOM_COMPACT_COUNTER_FILE` | `claude-tool-count-$PPID` (no leading dot; default `<state-dir>/claude-tool-count-$PPID`) | `strategic-compact-advisor.sh` | `strategic-compact-advisor.sh`, `task-state-precompact.sh` |
| `OMCUSTOM_STATE_DIR` | the default `<state-dir>` (used verbatim) in the default path of every row above, and in the other per-session paths of the scripts that use it (for example `.claude-hook-perf-$PPID.log`, `.claude-r010-violations-$PPID`, `.claude-destructive-git-guard-$PPID`, `.claude-cost-$PPID`, `.claude-cost-advisory-$PPID`, `.claude-pipeline-auto-dev-$PPID.json`, `auto-dev-spend-$PPID.json`, `.claude-budget-blocked-$PPID` and the threshold marker directories of `git-delegation-guard.sh` and `destructive-git-guard.sh`) | 27 of the 29 files that carry the helper block below (28 hook scripts plus `statusline.sh`, counted with `git grep -l`) | the same files, and the TypeScript readers above |

`OMCUSTOM_STATE_DIR` does not move `~/.claude/audit.jsonl` (`audit-log.sh`) or the eval-core database (`feedback-collector.sh`). The two block carriers that do not use it, `fail-axis-cause-advisor.sh` and `r007-r008-drift-advisor.sh`, keep their dedup markers under `${TMPDIR:-/tmp}` with their own overrides (`OMCUSTOM_FAIL_MARKER_DIR`, `OMCUSTOM_R007_MARKER_DIR`).

Up to v2.0.34 (e8924055) the following paths stayed under `/tmp` whatever `OMCUSTOM_STATE_DIR` said. From v2.0.35 they follow the state directory like the rows above (in v2.0.35 through v2.0.37 that was `${OMCUSTOM_STATE_DIR:-/tmp}`; the current default is the per-user directory above):

- `claude-tool-count-$PPID` (StrategicCompact counter, written and read by `strategic-compact-advisor.sh` and read by `task-state-precompact.sh`; `OMCUSTOM_COMPACT_COUNTER_FILE` still replaces the whole path);
- the `mkdir` marker directories `.claude-teams-advisory-shown-$PPID.d` (`agent-teams-advisor.sh`) and `.claude-model-advisory-shown-$PPID.d` (`model-escalation-advisor.sh`), created with mode 700 and used only after the block's `state_dir_ok` accepts them; the claim itself is the `claim_dir` helper (`# BEGIN omcustom-claim-dir` block), which calls mkdir(2) through `perl` so that only the caller that created the directory gets rc 0. Without `perl` it falls back to `mkdir`, and uutils `mkdir` (Ubuntu 26.04) can then give rc 0 to several concurrent callers (#2115);
- the `session-reflection.sh` worker, created by `mktemp` with a random name `.claude-reflection-worker-$PPID-$$.XXXXXX` and executed only after the block's `state_ok` accepts it;
- the `statusline.sh` debug log `.claude-statusline-debug-$PPID.jsonl`, appended through the block's `state_append` only when `STATUSLINE_DEBUG` is set.

Markers that skills and rules ask the model to write (for example `.claude-dev-stage-$PPID`, `.claude-fsd-$PPID`) go into the same `<state-dir>`; the model resolves it with the helper one-liner in "Default state directory (#2048)", so no literal `/tmp/.claude-*` path remains in those instructions.

`task-state-precompact.sh` writes its state file `.claude-task-state-$PPID.json` and reads the autonomous marker `.claude-autonomous-$PPID` under `<state-dir>`. Up to v2.0.37 the post-compact prompt in `hooks.json` told the agent to read them at the literal paths `/tmp/.claude-task-state-$PPID.json` and `/tmp/.claude-autonomous-$PPID`, so with `OMCUSTOM_STATE_DIR` set the hook and the prompt looked in different places. From #2036 those two prompt lines are deleted, and the restore after compaction runs in the SessionStart `compact` command hook `claude-md-reinject.sh`, which reads the same `<state-dir>` as the writer. When the helper refuses the directory, the restore is skipped (fail-open).

Before these scripts open such a path, the `omcustom-state-io` helper block (`# BEGIN omcustom-state-io` … `# END omcustom-state-io`, byte-identical in every script that carries it) checks it. A path is used only when its parent directory is owned by the current user, or is sticky and owned by root (as `/tmp` is), and a single `find -P` lstat sees a regular file owned by the uid that `id -u` prints, with link count 1. Appends and line counts go through the block's helpers; other reads run only after that check. The ring-buffer trims and the context-budget counter keep their own mktemp-and-rename writers (#2009). A symlink, hard link, FIFO, directory or another user's file at the path is not opened: an append is skipped and the record is lost, a read treats the file as absent (empty, count 0), and the refusal itself never makes the hook fail. A missing parent directory, which only an override can produce, makes the JSONL appenders `agent-start-recorder.sh`, `stall-detection-advisor.sh`, `task-outcome-recorder.sh` and `stuck-detector.sh` exit 1 with `<path>: No such file or directory` (#1800).

`cost-cap-advisor.sh` reads its advisory state (`.claude-cost-advisory-$PPID`) the same way, and a state it does not accept counts as "no advisory shown yet", so a planted advisory state cannot suppress a warning or the 100% gate (the cost bridge is a different matter; see the residuals below). Observed with the same uid in an owned directory: a symlink planted at the advisory path, pointing at a file that recorded the 100% warning as already shown, did not stop the gate (exit 2 with both `[Cost Cap]` lines); the hook replaced the link with its own `0600` state file and left the link's target unchanged. A failed write of the advisory state never suppresses the warning either; it only leaves no state behind, so the warning shows again on the next call.

Residuals. The squatting measurements below were taken against paths in the shared sticky `/tmp`, before #2048 moved the default into a per-user `0700` directory. Status after #2048 for the cross-uid items (counter, marker, debug-log, worker, `mkdir`-claim marker, cost-advisory and cost-bridge preemption): closed by #2048 on macOS, where the directory sits under the per-user temp directory and no other uid can create entries in it; on Linux closed only while `/tmp/omcustom-state-<uid>` is not squatted (see the blast radius under "Default state directory (#2048)"). With `OMCUSTOM_STATE_DIR` pointing at a directory that other uids can write, they stay open. The bullets remain as the record of the attack surface. Items that do not depend on the directory (the same-uid `mv -h` window, lost counter increments, the duplicated hook group) are unchanged.

- `state_write` checks `[ -d PATH ]`, then renames its temp file with `mv -fT`, falling back to `mv -fh`. On macOS, BSD `mv -h` moves the `0600` temp file into a real directory created at `PATH` after the check: measured with the same uid (exit 0; the temp file, for example `target.TtbRFI`, ended up inside the new directory). On macOS, whether another uid can use this window in sticky `/tmp` to collect our temp file is a hypothesis and was not measured. On Linux, GNU `mv -fT` onto a real directory fails with "cannot overwrite directory … with non-directory" (exit 1, nothing moved, with the same uid and with another uid); the block's `mv -fh` fallback then fails as an invalid option and the temp file is removed (measured on Linux, local container, review r2). The plain `mv -f` writers that keep their #2009 form (ring-buffer trims, counters) have the same window, because `mv` moves into an existing directory. From v2.0.35 the StrategicCompact counter is written by `state_write` as well, so it shares this window.
- From v2.0.35 the StrategicCompact counter lives in `strategic-compact-advisor.sh` (PreToolUse, matcher `tool == "Edit" || tool == "Write"`, same group description `Suggest manual compaction at logical intervals`), which carries the helper block: it reads the counter with `state_read`, keeps at most 16 characters (`${v:0:16}`), treats a value that is not a short decimal number as 0, and writes the new count with `state_write`. From v2.0.36 (#2053) it gives the reminder as one stdout JSON line, `{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"…"}}`, when the count reaches `COMPACT_THRESHOLD` (default 50) and every 25 calls after it, and prints nothing otherwise; it reads and discards stdin instead of passing it through and no longer writes the reminder to stderr. Up to v2.0.35 (36678954) the reminder went only to stderr of a PreToolUse hook that exits 0, which the model does not see (#1775 probe B, CC 2.1.310, `claude -p`, one run). Up to v2.0.34 (e8924055) the inline command in `hooks.json` read the counter with `[ -f ] && [ ! -L ]` and `head -c 16`, so a hard link or another user's file at `/tmp/claude-tool-count-$PPID` was read, and a swap race could hang it: 13 of 60 runs hung when the #2021 review measured the equivalent script form. The #2040 review ran the v2.0.35 script (36678954) whole against that race on Linux (local container, victim uid 1001, attacker uid 1002, `protected_symlinks=1`, `protected_hardlinks=1`; below, "the #2040 Linux setup"): a 60-run rename-swap race (regular file ↔ FIFO) hung 0 of 60 runs and spoofed 0 reminders. The image had no jq, so the other v2.0.35 paths below were run as code cut verbatim from the edited files together with the frozen helper block. The cross-uid cases on macOS were not measured.
- Counter preemption: another uid that creates `claude-tool-count-$PPID` first in sticky `/tmp` makes every read treat the file as absent and every write fail, so the count stays at 1 and the compaction reminder never fires (fail-silent). Measured with the #2040 Linux setup: an attacker-owned counter planted first stayed in place and no reminder fired.
- Marker preemption: another uid that creates `.claude-teams-advisory-shown-$PPID.d` or `.claude-model-advisory-shown-$PPID.d` first makes `state_dir_ok` refuse the directory, so the advisory is shown again on every call (fail-open) instead of being suppressed. Measured with the #2040 Linux setup (both advisors' `fresh()` functions): symlink, directory-link, FIFO, file and world-writable-directory-with-claimed-key plants, and a 60-run swap race, emitted the advisory every time (60/60 for each advisor).
- Debug-log preemption: a node another uid places at `.claude-statusline-debug-$PPID.jsonl` makes `state_append` skip the append, so debug lines are dropped. This applies only when `STATUSLINE_DEBUG` is set. Measured with the #2040 Linux setup (the statusline debug block): a 60-run swap race hung 0 of 60 runs and no plant was appended through.
- A worker file that `state_ok` refuses is removed and session reflection is skipped for that Stop event (from the code). Measured with the #2040 Linux setup (the worker lines): with the attacker rewriting, renaming and unlinking visible worker names, the victim's content ran 60 of 60 times and the attacker's content 0 times. Because the worker is executed, `OMCUSTOM_STATE_DIR` and the other overrides must name private directories (owned by the user and not writable by others).
- Concurrent Edit/Write calls can lose counter increments, because the read-increment-write sequence is not locked (pre-existing; the inline command had the same race).
- If a user changed the description of the old StrategicCompact hook group, `omcustom update` keeps that group as user-owned and adds the new script group beside it, so the counter is incremented twice per call; with the description unchanged the old group is replaced cleanly (measured with `mergeHookBlocks`).
- Adjacent, pre-existing and newly documented: another uid that pre-creates the #2009 `mkdir`-claim markers (`.claude-destructive-git-threshold-$PPID`, `.claude-r010-threshold-$PPID`, `.claude-budget-blocked-$PPID`) suppresses their once-per-session output or gate (from the code; not measured). v2.0.35 does not change these markers. The hooks claim all three with the `claim_dir` helper, which returns rc 0 only to the caller whose mkdir(2), made through `perl`, created the directory; without `perl` it falls back to `mkdir`, and uutils `mkdir` can then give rc 0 to several concurrent callers (#2115).
- When another uid already holds `.claude-cost-advisory-$PPID` in sticky `/tmp`, the rename of the new advisory state fails, so the cost-cap warning repeats on every later call; at the 100% level the hook exits 2 again on every call (measured on Linux, local container, review r2).
- Another uid that pre-creates the cost bridge `.claude-cost-$PPID` in the shared `/tmp` (the pre-#2048 location) makes the `state_write` in `statusline.sh` fail with EPERM; `cost-cap-advisor.sh` then reads no cost and stays silent (measured on Linux by the #2021 review). Before #2021 the attacker's bridge file was read, so the reported cost could be spoofed. Closed by #2048 as described above.

---

## Execution Order Requirements

The SubagentStop hook array in `hooks.json` defines a strict ordering:

```json
"SubagentStop": [
  { "command": "bash \"${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/scripts/task-outcome-recorder.sh\"" },
  { "command": "bash \"${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/scripts/stall-detection-advisor.sh\"" },
  ...
]
```

Hook commands are anchored to the project root with `${CLAUDE_PROJECT_DIR:-.}`: hooks run in the session cwd, Claude Code injects `CLAUDE_PROJECT_DIR` into hook processes, and the `:-.` fallback keeps the relative-path behavior when it is unset. `hooks.json` is the source; the tracked `settings.json` hooks blocks are generated from it by `bun run sync:hooks` (also run at the end of `bun run build`) — never hand-edit them.

**task-outcome-recorder MUST run before stall-detection-advisor.**

Reason: `stall-detection-advisor.sh` removes the matching start entry from `.claude-agent-starts-$PPID` after reading it (to prevent re-matching on the next SubagentStop). If the order were reversed, `task-outcome-recorder.sh` would find no start entry for the agent and would always record `duration_seconds=0`.

If the order is swapped:
- `task-outcome-recorder` records `duration_seconds=0` for all agents
- Model escalation decisions based on duration become unreliable
- No other visible error — silent data corruption

---

## Temp File Lifecycle

```
Session start (PPID assigned)
  │
  ├─ First SubagentStart  →  .claude-agent-starts-$PPID  created
  │
  ├─ First SubagentStop   →  .claude-task-outcomes-$PPID  created
  │                          .claude-agent-durations-$PPID  created
  │
  ├─ Each SubagentStop    →  start entry consumed (removed by stall-detection-advisor)
  │                          duration entry appended
  │                          outcome entry appended
  │
  └─ Session end (PPID released)
       Files remain in /tmp — OS cleans up on reboot
       Ring buffers cap each file at 50 lines to bound growth
```

PPID (parent process ID) is used rather than PID (`$$`) to scope files to the Claude Code session rather than to individual script invocations. All three scripts use `${PPID}` consistently.

---

## Design Principles

- **Advisory-only (R021):** All three scripts exit 0 unconditionally. A missing `jq` binary causes silent pass-through, not a blocked hook.
- **PPID scoping:** Isolates temp files per Claude Code session. Multiple concurrent sessions do not interfere.
- **Ring buffers:** Each temp file is capped at 50 lines via `tail -50` after each append. Prevents unbounded growth in long sessions with many agents.
- **grep -F for pattern matching:** Fixed-string matching in `agent-start-recorder` and `task-outcome-recorder` avoids regex injection from agent type names.
- **Self-exclusion from average:** `stall-detection-advisor` reads the duration file *before* appending its own entry, so the completing agent is never compared against itself.
- **Sibling preservation:** When removing a start entry, `awk` removes only the first matching line — preserving sibling entries when multiple agents of the same type run in parallel.
