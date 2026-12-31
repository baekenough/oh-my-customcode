# Hook Data Flow: Subagent Start and Outcome Records

Documents how hooks record subagent starts and outcomes, and the state files hooks share. The stall detection pipeline added in v0.78.0 (`stall-detection-advisor.sh`) was removed in v2.0.51: it wrote its advisory to stderr with exit 0, which nobody sees. R009 Adaptive Parallel Splitting (`.claude/rules/MUST-parallel-execution.md`) still applies; no hook announces a stall.

---

## Who Sees Hook Output

Measured in interactive Claude Code 2.1.358 (2026-12-30).

| Output of a hook | Seen by |
|------------------|---------|
| stderr with exit 0 | nobody |
| `systemMessage` | the user, on SessionStart, UserPromptSubmit, PreToolUse, PostToolUse and Stop; not on SubagentStart or SubagentStop |
| `additionalContext` | the model |
| plain stdout | the model, only on SessionStart and UserPromptSubmit; on PreCompact the user, after `/compact` |

The [hooks documentation](https://code.claude.com/docs/en/hooks) says that the stdout of a PreCompact hook with exit 0 becomes instructions for the compaction summary, so a PreCompact hook must not echo its input.

---

## Overview

| Event | Script | Role |
|-------|--------|------|
| SubagentStart | `agent-start-recorder.sh` | Record spawn timestamp |
| SubagentStop | `task-outcome-recorder.sh` | Read start time, record outcome with duration |

---

## Data Flow

`<state-dir>` below is the per-user state directory (see "Default state directory (#2048)" under Shared Files).

```
SubagentStart event
  └─ agent-start-recorder.sh
       reads:  stdin JSON (agent_type, model, description, session_id, agent_id)
       writes: <state-dir>/.claude-agent-starts-$PPID  (appends 1 JSON line)

SubagentStop event  [matching hooks run in parallel — no order is guaranteed]
  │
  ├─ task-outcome-recorder.sh
  │       reads:  stdin JSON — SubagentStop carries `agent_type` (+ `last_assistant_message`) but no `model`, no `description`, no `is_error`. Actual reads:
  │               agent_type  = `(.agent_type? // .tool_input?.subagent_type? // "unknown") | tostring`
  │               model       = `(.model? // .tool_input?.model? // "inherit") | tostring`  → always "inherit" here
  │               description = first non-empty of `.tool_input?.description?`, `.description?`, `.last_assistant_message?` (strings only) → in practice `last_assistant_message`
  │               is_error    = `(.tool_response?.is_error? // .tool_output?.is_error? // false) | tostring` → always false here, so outcome is always "success"
  │               (`.outcome` is never read from stdin)
  │       reads:  <state-dir>/.claude-agent-starts-$PPID  (duration calc — start entry matched by session_id and agent_id; 0 when none matches)
  │       writes: <state-dir>/.claude-task-outcomes-$PPID  (appends 1 JSON line: timestamp, agent_type, model, outcome, pattern_used, skill, description, error_summary, duration_seconds, then session_id and cwd appended last — empty strings when the stdin JSON has none)
  │       writes: stderr  (failure branch only; unreachable under SubagentStop: "SubagentStop carries no error signal", task-outcome-recorder.sh)
  │
  └─ r007-r008-drift-advisor.sh   (R007/R008 header/prefix drift advisory; not part of the record flow)

Wired SubagentStop commands, listed in array order, which is not an execution order (`jq '[.hooks.SubagentStop[].hooks[].command]' .claude/settings.json`, one matcher `*`):
task-outcome-recorder.sh, r007-r008-drift-advisor.sh.
```

---

## Shared Files

| File | Writer | Readers | Lifecycle |
|------|--------|---------|-----------|
| `<state-dir>/.claude-agent-starts-$PPID` | `agent-start-recorder.sh` (append) | `task-outcome-recorder.sh` (read) | Session-scoped via PPID; append-only, not trimmed; a row counts only for the same `session_id` and `agent_id` (otherwise the duration is 0); rows do not expire and rows of the old format are not read |
| `<state-dir>/.claude-task-outcomes-$PPID` | `task-outcome-recorder.sh` (append) | `eval-core-batch-save.sh` (at Stop; runs `eval-core collect --ppid`, which imports the ledger and derives sessions and projects from each record's `session_id` and `cwd`; reruns deduplicate) | Session-scoped via PPID; append-only, not trimmed; success rows only — SubagentStop carries no failure signal and no currently wired hook path writes a failure row (the recorder's failure branch needs `is_error`, which SubagentStop never carries) |
| `<state-dir>/.claude-herdr-idle-$PPID` (plus lock file `<state-dir>/.claude-herdr-idle-$PPID.lock`) | `herdr-idle-advisor.sh` (PreToolUse Agent/Task; one line `<epoch> <candidate key>`, replaced on each shown advisory; the hook takes a non-blocking `flock` via python3 `fcntl.flock` on fd 9 of the 0600 lock file, created with `set -C`; old claim directories are removed when stale) | `herdr-idle-advisor.sh` | Session-scoped via PPID; throttles the idle-herdr-agent advisory (same candidate set is shown again after 600 s); a parallel call that finds the lock held stays silent; the hook exits at once outside herdr or when `OMCUSTOM_HERDR_ORCHESTRATION=off`; advisory only, never blocks |
| `<state-dir>/.claude-herdr-lane-$PPID` | `herdr-idle-advisor.sh` (PreToolUse Agent/Task; one line `<epoch>`, written under the same lock) | `herdr-idle-advisor.sh` | Session-scoped via PPID; rate-limits the lane reminder (re-run `hc-detect.sh`, pick the lane from the herdr-delegate Roles table) to at most once per 300 s (#2097); advisory only, never blocks |

`herdr-finished-children-advisor.sh` (PreToolUse Agent/Task) uses none of these files: before a commit or push is delegated to mgr-gitnerd it names this session's herdr children that finished a turn and are still open, and it keeps no state (#2143).

### Default state directory (#2048)

`<state-dir>` in the paths of this guide is the per-user state directory. The helper `.claude/hooks/scripts/omcustom-state-dir.sh` prints it and exits 0, or prints one line on stderr and exits 1 when it refuses the directory.

| Case | `<state-dir>` |
|------|---------------|
| macOS | the output of `getconf DARWIN_USER_TEMP_DIR` joined with `omcustom-state-<uid>`, a directory under `/var/folders/<hash>/T/` (placeholder) |
| Other platforms | `/tmp/omcustom-state-<uid>` |
| `OMCUSTOM_STATE_DIR` set | that value, verbatim |

The directory is created with mode `0700` and accepted only after one lstat check that includes the owner. The helper refuses it when another uid owns it, when it is a symlink, when its mode is wrong, when it carries an ACL on Linux, or when `getconf` fails on macOS. After a refusal the state-backed gates fail open: the context-budget gates, the stage gate, the advisories and the task-state restore do nothing. `session-env-check.sh` then emits one SessionStart `additionalContext` notice that names these gates and the recovery: set `OMCUSTOM_STATE_DIR=<user-owned 0700 dir>`, or run `chmod 700` on a directory of the wrong mode that the user owns.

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
| `OMCUSTOM_AGENT_STARTS_FILE` | `.claude-agent-starts-$PPID` | `agent-start-recorder.sh` | `task-outcome-recorder.sh` |
| `OMCUSTOM_TASK_OUTCOMES_FILE` | `.claude-task-outcomes-$PPID` | `task-outcome-recorder.sh` | `eval-core-batch-save.sh` (the variables reach `eval-core collect` through its environment), and the TypeScript readers `packages/eval-core/src/collect/outcome-parser.ts`, `packages/serve/src/lib/server/analytics.ts` and `packages/serve/src/lib/server/eval-reader.ts` (through each package's `state-file.ts`) |
| `OMCUSTOM_TASK_COUNT_FILE` | `.claude-task-count-$PPID` | `agent-teams-advisor.sh` | `task-outcome-recorder.sh` |
| `OMCUSTOM_STUCK_HISTORY_FILE` | `.claude-tool-history-$PPID` | `stuck-detector.sh` | `stuck-detector.sh` |
| `OMCUSTOM_CONTEXT_BUDGET_FILE` | `.claude-context-budget-$PPID`; its block marker and perf log then sit next to it (`<file>.blocked`, `<file>.perf.log`) | `context-budget-advisor.sh` | `context-budget-advisor.sh` |
| `OMCUSTOM_COMPACT_COUNTER_FILE` | `claude-tool-count-$PPID` (no leading dot; default `<state-dir>/claude-tool-count-$PPID`) | `strategic-compact-advisor.sh` | `strategic-compact-advisor.sh`, `task-state-precompact.sh` |
| `OMCUSTOM_STATE_DIR` | the default `<state-dir>` (used verbatim) in the default path of every row above, and in the other per-session paths of the scripts that use it (for example `.claude-hook-perf-$PPID.log`, `.claude-r010-violations-$PPID`, `.claude-destructive-git-guard-$PPID`, `.claude-pipeline-auto-dev-{run}-$PPID.json`, `.claude-budget-blocked-$PPID` and the threshold marker directories of `git-delegation-guard.sh` and `destructive-git-guard.sh`) | 19 of the 21 files that carry the helper block below (20 hook scripts plus `statusline.sh`, counted with `git grep -l`) | the same files, and the TypeScript readers above |

`OMCUSTOM_STATE_DIR` does not move `~/.claude/audit.jsonl` (`audit-log.sh`, which writes only with `OMCUSTOM_AUDIT_LOG=1` or `on`) or the eval-core database. The two block carriers that do not use it, `fail-axis-cause-advisor.sh` and `r007-r008-drift-advisor.sh`, keep their dedup markers under `${TMPDIR:-/tmp}` with their own overrides (`OMCUSTOM_FAIL_MARKER_DIR`, `OMCUSTOM_R007_MARKER_DIR`).

Up to v2.0.34 (e8924055) the following paths stayed under `/tmp` whatever `OMCUSTOM_STATE_DIR` said. From v2.0.35 they follow the state directory like the rows above (in v2.0.35 through v2.0.37 that was `${OMCUSTOM_STATE_DIR:-/tmp}`; the current default is the per-user directory above):

- `claude-tool-count-$PPID` (StrategicCompact counter, written and read by `strategic-compact-advisor.sh` and read by `task-state-precompact.sh`; `OMCUSTOM_COMPACT_COUNTER_FILE` still replaces the whole path);
- the `mkdir` marker directory `.claude-teams-advisory-shown-$PPID.d` (`agent-teams-advisor.sh`; the `.claude-model-advisory-shown-$PPID.d` of `model-escalation-advisor.sh` existed until that hook was removed in v2.0.51), created with mode 700 and used only after the block's `state_dir_ok` accepts it; the claim itself is the `claim_dir` helper (`# BEGIN omcustom-claim-dir` block), which calls mkdir(2) through `perl` so that only the caller that created the directory gets rc 0. Without `perl` it falls back to `mkdir`, and uutils `mkdir` (Ubuntu 26.04) can then give rc 0 to several concurrent callers (#2115);
- the `session-reflection.sh` worker, created by `mktemp` with a random name `.claude-reflection-worker-$PPID-$$.XXXXXX` and executed only after the block's `state_ok` accepts it;
- the `statusline.sh` debug log `.claude-statusline-debug-$PPID.jsonl`, appended through the block's `state_append` only when `STATUSLINE_DEBUG` is set.

Markers that skills and rules ask the model to write (for example `.claude-dev-stage-$PPID`, `.claude-fsd-$PPID`) go into the same `<state-dir>`; the model resolves it with the helper one-liner in "Default state directory (#2048)", so no literal `/tmp/.claude-*` path remains in those instructions.

`task-state-precompact.sh` writes its state file `.claude-task-state-$PPID.json` under `<state-dir>` only when a pipeline, a dev stage or autonomous mode is active (otherwise it removes its earlier file), saves no loop count, and reads the autonomous marker `.claude-autonomous-$PPID` there. It reads and discards stdin and prints nothing; up to v2.0.50 it echoed its input to stdout. Up to v2.0.37 the post-compact prompt in `hooks.json` told the agent to read them at the literal paths `/tmp/.claude-task-state-$PPID.json` and `/tmp/.claude-autonomous-$PPID`, so with `OMCUSTOM_STATE_DIR` set the hook and the prompt looked in different places. From #2036 those two prompt lines are deleted, and the restore after compaction runs in the SessionStart `compact` command hook `claude-md-reinject.sh`, which reads the same `<state-dir>` as the writer. When the helper refuses the directory, the restore is skipped (fail-open).

Before these scripts open such a path, the `omcustom-state-io` helper block (`# BEGIN omcustom-state-io` … `# END omcustom-state-io`, byte-identical in every script that carries it) checks it. A path is used only when its parent directory is owned by the current user, or is sticky and owned by root (as `/tmp` is), and a single `find -P` lstat sees a regular file owned by the uid that `id -u` prints, with link count 1. Appends and line counts go through the block's helpers; other reads run only after that check. The ring-buffer trims and the context-budget counter keep their own mktemp-and-rename writers (#2009). A symlink, hard link, FIFO, directory or another user's file at the path is not opened: an append is skipped and the record is lost, a read treats the file as absent (empty, count 0), and the refusal itself never makes the hook fail. A missing parent directory, which only an override can produce, makes the JSONL appenders `agent-start-recorder.sh`, `task-outcome-recorder.sh` and `stuck-detector.sh` exit 1 with `<path>: No such file or directory` (#1800).

Residuals. The squatting measurements below were taken against paths in the shared sticky `/tmp`, before #2048 moved the default into a per-user `0700` directory. Status after #2048 for the cross-uid items (counter, marker, debug-log, worker and `mkdir`-claim marker preemption): closed by #2048 on macOS, where the directory sits under the per-user temp directory and no other uid can create entries in it; on Linux closed only while `/tmp/omcustom-state-<uid>` is not squatted (see the blast radius under "Default state directory (#2048)"). With `OMCUSTOM_STATE_DIR` pointing at a directory that other uids can write, they stay open. The bullets remain as the record of the attack surface. Items that do not depend on the directory (the same-uid `mv -h` window, lost counter increments, the duplicated hook group) are unchanged.

- `state_write` checks `[ -d PATH ]`, then renames its temp file with `mv -fT`, falling back to `mv -fh`. On macOS, BSD `mv -h` moves the `0600` temp file into a real directory created at `PATH` after the check: measured with the same uid (exit 0; the temp file, for example `target.TtbRFI`, ended up inside the new directory). On macOS, whether another uid can use this window in sticky `/tmp` to collect our temp file is a hypothesis and was not measured. On Linux, GNU `mv -fT` onto a real directory fails with "cannot overwrite directory … with non-directory" (exit 1, nothing moved, with the same uid and with another uid); the block's `mv -fh` fallback then fails as an invalid option and the temp file is removed (measured on Linux, local container, review r2). The plain `mv -f` writers that keep their #2009 form (ring-buffer trims, counters) have the same window, because `mv` moves into an existing directory. From v2.0.35 the StrategicCompact counter is written by `state_write` as well, so it shares this window.
- From v2.0.35 the StrategicCompact counter lives in `strategic-compact-advisor.sh` (PreToolUse, matcher `tool == "Edit" || tool == "Write"`, same group description `Suggest manual compaction at logical intervals`), which carries the helper block: it reads the counter with `state_read`, keeps at most 16 characters (`${v:0:16}`), treats a value that is not a short decimal number as 0, and writes the new count with `state_write`. From v2.0.36 (#2053) it gives the reminder as one stdout JSON line, `{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"…"}}`, when the count reaches `COMPACT_THRESHOLD` (default 50) and every 25 calls after it, and prints nothing otherwise; it reads and discards stdin instead of passing it through and no longer writes the reminder to stderr. Up to v2.0.35 (36678954) the reminder went only to stderr of a PreToolUse hook that exits 0, which the model does not see (#1775 probe B, CC 2.1.310, `claude -p`, one run). Up to v2.0.34 (e8924055) the inline command in `hooks.json` read the counter with `[ -f ] && [ ! -L ]` and `head -c 16`, so a hard link or another user's file at `/tmp/claude-tool-count-$PPID` was read, and a swap race could hang it: 13 of 60 runs hung when the #2021 review measured the equivalent script form. The #2040 review ran the v2.0.35 script (36678954) whole against that race on Linux (local container, victim uid 1001, attacker uid 1002, `protected_symlinks=1`, `protected_hardlinks=1`; below, "the #2040 Linux setup"): a 60-run rename-swap race (regular file ↔ FIFO) hung 0 of 60 runs and spoofed 0 reminders. The image had no jq, so the other v2.0.35 paths below were run as code cut verbatim from the edited files together with the frozen helper block. The cross-uid cases on macOS were not measured.
- Counter preemption: another uid that creates `claude-tool-count-$PPID` first in sticky `/tmp` makes every read treat the file as absent and every write fail, so the count stays at 1 and the compaction reminder never fires (fail-silent). Measured with the #2040 Linux setup: an attacker-owned counter planted first stayed in place and no reminder fired.
- Marker preemption: another uid that creates `.claude-teams-advisory-shown-$PPID.d` or `.claude-model-advisory-shown-$PPID.d` first makes `state_dir_ok` refuse the directory, so the advisory is shown again on every call (fail-open) instead of being suppressed. Measured with the #2040 Linux setup (both advisors' `fresh()` functions): symlink, directory-link, FIFO, file and world-writable-directory-with-claimed-key plants, and a 60-run swap race, emitted the advisory every time (60/60 for each advisor). `model-escalation-advisor.sh` was removed in v2.0.51.
- Debug-log preemption: a node another uid places at `.claude-statusline-debug-$PPID.jsonl` makes `state_append` skip the append, so debug lines are dropped. This applies only when `STATUSLINE_DEBUG` is set. Measured with the #2040 Linux setup (the statusline debug block): a 60-run swap race hung 0 of 60 runs and no plant was appended through.
- A worker file that `state_ok` refuses is removed and session reflection is skipped for that Stop event (from the code). Measured with the #2040 Linux setup (the worker lines): with the attacker rewriting, renaming and unlinking visible worker names, the victim's content ran 60 of 60 times and the attacker's content 0 times. Because the worker is executed, `OMCUSTOM_STATE_DIR` and the other overrides must name private directories (owned by the user and not writable by others).
- Concurrent Edit/Write calls can lose counter increments, because the read-increment-write sequence is not locked (pre-existing; the inline command had the same race).
- If a user changed the description of the old StrategicCompact hook group, `omcustom update` keeps that group as user-owned and adds the new script group beside it, so the counter is incremented twice per call; with the description unchanged the old group is replaced cleanly (measured with `mergeHookBlocks`).
- Adjacent, pre-existing and newly documented: another uid that pre-creates the #2009 `mkdir`-claim markers (`.claude-destructive-git-threshold-$PPID`, `.claude-r010-threshold-$PPID`, `.claude-budget-blocked-$PPID`) suppresses their once-per-session output or gate (from the code; not measured). v2.0.35 does not change these markers. The hooks claim all three with the `claim_dir` helper, which returns rc 0 only to the caller whose mkdir(2), made through `perl`, created the directory; without `perl` it falls back to `mkdir`, and uutils `mkdir` can then give rc 0 to several concurrent callers (#2115).

---

## Execution Order

Matching hooks of one event run in parallel, so the order of the `SubagentStop` array is not an execution order. The record flow does not depend on one: `task-outcome-recorder.sh` finds its start entry by `session_id` and `agent_id`.

Hook commands are anchored to the project root with `${CLAUDE_PROJECT_DIR:-.}`: hooks run in the session cwd, Claude Code injects `CLAUDE_PROJECT_DIR` into hook processes, and the `:-.` fallback keeps the relative-path behavior when it is unset. `hooks.json` is the source; the tracked `settings.json` hooks blocks are generated from it by `bun run sync:hooks` (also run at the end of `bun run build`) — never hand-edit them.

---

## Temp File Lifecycle

```
Session start (PPID assigned)
  │
  ├─ First SubagentStart  →  .claude-agent-starts-$PPID  created
  │
  ├─ First SubagentStop   →  .claude-task-outcomes-$PPID  created
  │
  ├─ Each SubagentStop    →  start entry read by agent_id (not removed)
  │                          outcome entry appended
  │
  └─ Session end (PPID released)
       Files remain in /tmp — OS cleans up on reboot
       Both record files are append-only for the session
```

PPID (parent process ID) is used rather than PID (`$$`) to scope files to the Claude Code session rather than to individual script invocations. Both record scripts use `${PPID}` consistently.

---

## Design Principles

- **Advisory-only (R021):** Both record scripts exit 0 except on the append failure described above. A missing `jq` binary causes silent pass-through, not a blocked hook.
- **PPID scoping:** Isolates temp files per Claude Code session. Multiple concurrent sessions do not interfere.
- **Append-only:** The start file and the outcome file are not trimmed, so parallel writers do not drop each other's rows.
- **Matching by ID:** A stop is matched to its start by `session_id` and `agent_id`, not by agent type, so parallel agents of one type are not mixed up.
