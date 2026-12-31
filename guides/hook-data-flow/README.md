# Hook Data Flow: Subagent Start and Outcome Records

Documents how hooks record subagent starts and outcomes, what happens when a tool call fails or repeats, which hooks change or check a tool result, and the state files hooks share. The stall detection pipeline added in v0.78.0 (`stall-detection-advisor.sh`) was removed in v2.0.51: it wrote its advisory to stderr with exit 0, which nobody sees. R009 Adaptive Parallel Splitting (`.claude/rules/MUST-parallel-execution.md`) still applies; no hook announces a stall.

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

From v2.0.52 no hook script prints its input unchanged. A script reads stdin to its end, also when `jq` is missing, so that its writer gets no broken pipe, and prints only advice or a changed result, or nothing. To see the shape of a hook payload, register a probe hook of your own; the transcript no longer holds it.

---

## Overview

| Event | Script | Role |
|-------|--------|------|
| SubagentStart | `agent-start-recorder.sh` | Record spawn timestamp |
| SubagentStop | `task-outcome-recorder.sh` | Read start time, record outcome with duration |
| PostToolUse | `stuck-detector.sh` | Stop a loop of identical successful calls |
| PostToolUse | `post-edit-checks.sh` | Format and check the edited file |
| PostToolUse | `playwright-compress.sh` | Summarize long browser output (only when switched on) |
| PostToolUseFailure | `failure-ledger.sh` | Record each tool call that failed while it ran |
| PostToolUseFailure | `subagent-failure-advisor.sh` | Advise on a failed Agent or Task call |
| PostToolUseFailure | `repeated-failure-advisor.sh` | Advise when the same call keeps failing with the same error |

This table covers the hooks described here. The package ships 36 hook scripts. Including inline commands and scripts used more than once, `.claude/hooks/hooks.json` lists 41 registrations in 38 matcher groups across 9 events.

---

## Data Flow

`<state-dir>` below is the per-user state directory (see "Default state directory (#2048)" under Shared Files).

```
SubagentStart event
  └─ agent-start-recorder.sh
       reads:  stdin JSON (agent_type, session_id, agent_id)
       writes: <state-dir>/.claude-agent-starts-$PPID  (appends 1 JSON line: start_epoch, agent_type, session_id, agent_id)

SubagentStop event
  └─ task-outcome-recorder.sh
         reads:  stdin JSON — SubagentStop carries `agent_type` and `last_assistant_message`, but no `description` and no `is_error`. Actual reads:
                 agent_type  = `(.agent_type? // .tool_input?.subagent_type? // "unknown") | tostring`
                 model       = `(.model? // .tool_input?.model? // "inherit") | tostring`  → the full model name on CC 2.1.358 (the documentation does not list the field)
                 description = first non-empty of `.tool_input?.description?`, `.description?`, `.last_assistant_message?` (strings only) → in practice `last_assistant_message`
                 is_error    = `(.tool_response?.is_error? // .tool_output?.is_error? // false) | tostring` → always false here, so outcome is always "success"
                 (`.outcome` is never read from stdin)
         reads:  <state-dir>/.claude-agent-starts-$PPID  (duration calc — start entry matched by session_id and agent_id; 0 when none matches)
         writes: <state-dir>/.claude-task-outcomes-$PPID  (nothing when `agent_type` is empty, else appends 1 JSON line: timestamp, agent_type, model, outcome, pattern_used, skill, description, error_summary, duration_seconds, then session_id and cwd appended last — empty strings when the stdin JSON has none)
         prints: nothing

`task-outcome-recorder.sh` is the only command on SubagentStop (`jq '[.hooks.SubagentStop[].hooks[].command]' .claude/settings.json`).
```

### What the outcome rows hold

The [hooks documentation](https://code.claude.com/docs/en/hooks) was compared on 2026-12-31 with the 810 rows that this repository recorded from 2026-12-22 to 2026-12-31.

- **Description:** it is the start of `last_assistant_message`. For a subagent that reports through `SubagentHandback`, the documentation says that this field holds the closing text and not the report; the changelog of 2.1.353 says that it holds the report. Of the 498 rows with an agent type, 359 begin with a delivered report and 14 with a text written after one. To be sure of the report, match a `PreToolUse` or `PostToolUse` hook on `SubagentHandback` and read `tool_input.message`.
- **Rows without an agent type:** internal agents of Claude Code, such as prompt suggestions and `/btw` questions, fire SubagentStop as well. Their `agent_type` is empty, or the name of the session agent when the session runs with `--agent`. From v2.0.52 an event with an empty `agent_type` gets no row. Up to v2.0.51 it got one: 312 of the 810 rows, all with the outcome `success` and the duration 0. Leave such rows out when you count agents. With `--agent` an internal agent still gets a row, under the name of the session agent.

### What the SubagentStop hook does not do

- Nothing continues the work by itself: the orchestrator reads the returned results and decides the next step (R010).
- The hook fires only when a subagent completes; it does not wake an idle model (no `asyncRewake` in `.claude/hooks/hooks.json` or `.claude/settings.json`). Use foreground parallel agents (R009) when you need a deterministic follow-up.
- It gives no advice. The `additionalContext` of a SubagentStop hook goes to the stopping subagent, which then gets another turn. Up to v2.0.51 `r007-r008-drift-advisor.sh` ran here too, so its notice about the main conversation reached the subagent. It now runs on UserPromptSubmit and PostToolUse only.
- Failure notices for Agent/Task calls come from `PostToolUseFailure` (`subagent-failure-advisor.sh`), not from SubagentStop. See "Failure events".

The hooks are active by default. In this repository `.claude/settings.json` registers them; installed projects get the wiring merged into `.claude/settings.local.json`, except for hooks that one of the two settings files of the project already registers.

---

## Failure events

A tool call that fails while it runs is a `PostToolUseFailure` event, not a `PostToolUse` event. Its input has the error as text in the top-level field `error`; it has no `tool_response`. `is_interrupt` is true when the failure reached Claude Code as an abort and not as an error of the tool. A user who cancels a running tool does not cause this event.

**A call that is rejected before it runs causes no such event:** an unknown tool name, input that fails the schema or the validation of the tool, or a denied permission. Claude gets a rejected input back as a `tool_use_error`, and no `PreToolUse` hook runs for it either. Most failed edits are of this kind, for example when the text to replace is in the file twice, or the file has changed since it was read. In the transcripts of this repository from 2026-11-26 to 2026-12-31, the input of 46 Edit calls and 1 Write call was rejected; the error ledger has 3 rows for Edit and none for Write. (A `tool_use_error` can also say that a call did not run because a message came first; 35 more Edit and 10 more Write calls have that one.) So the hooks below see mainly Bash, and the ledger is no count of failed edits.

| Script | Tools | What it does |
|--------|-------|--------------|
| `failure-ledger.sh` | all | Appends one line to the error ledger `~/.claude/error-ledger.jsonl`: time, session, folder, tool, the first 160 characters of the command or file path, exit code, the first 320 characters of the error. `fail-axis-cause-advisor.sh` (UserPromptSubmit) reads it. `OMCUSTOM_ERROR_LEDGER=<path>` moves it, `OMCUSTOM_FAILURE_LEDGER=off` switches it off |
| `subagent-failure-advisor.sh` | Agent, Task | Gives the model the error and asks it to correct the call and retry once, or to report the failure |
| `repeated-failure-advisor.sh` | Edit, Write, Bash | Gives one hint when the same call keeps failing with the same error |

None of them blocks: the tool has already failed.

### Repeated failures

`repeated-failure-advisor.sh` (from v2.0.52) stores a checksum of tool, target and error text for each failure. The target is the command for Bash and the file path for Edit and Write; the content of an edit does not count, so different edits of one file that fail with the same error are the same failure. When the checksum is there at least 3 times in the last 10 failures of the session, the model gets this `additionalContext`, once per session and failure:

```
[Repeated Failure] The same call failed with the same error 3 times in the last 10 failures. Change the approach instead of repeating it.
```

The script stays silent for an abort (`is_interrupt`), without a session id and without an error text, and always exits 0. Whether the model receives `additionalContext` for this event in an interactive session is not measured. One `claude -p` run on CC 2.1.310 showed it for `subagent-failure-advisor.sh`, but the prompt of that run named the marker, so it is weak evidence (#1775).

### Repeated successful calls

`stuck-detector.sh` runs on `PostToolUse`, so it sees only calls that succeeded. It exits with 2, and its stderr reaches the model, when one of these happens `CLAUDE_STUCK_THRESHOLD` times in a row (default 3):

- the identical edit of the same file;
- the same tool on the same target with the same content. For Bash the target is the command, and read-only commands are left out. Agent and Task calls are recorded, but they have no target and are never stopped.

The repeated call itself has already run; the exit code tells the model to stop repeating it. Up to v2.0.51 the script also had a check for repeated errors. It needed an `is_error` flag that the recorded `PostToolUse` calls never had, so it never ran, and it was removed; `repeated-failure-advisor.sh` does this now.

### When a failed spawn is reported

Probe record (#1912), measured on CC 2.1.318 with `claude -p` and a haiku model:

- `PostToolUseFailure` fired for a spawn error (unknown `subagent_type`) and for a subagent terminated by an API error after `SubagentStart`.
- It did not fire when the subagent exceeded its `maxTurns` (two runs, both `maxTurns=1`: foreground, `PostToolUse` reported `status=completed`; default run, `PostToolUse` reported `status=async_launched`).
- Not observed: a failure after several successful turns, and interactive sessions.
- Nothing writes these failures to the outcome ledger `.claude-task-outcomes-$PPID` (the proposal to add a failure-row writer was closed in #1912 without implementation). The error ledger of `failure-ledger.sh` is another file and gets every `PostToolUseFailure`.

So count the failures of an agent from the results you observe. When to move an agent to a higher model: skill `stuck-recovery`, "Moving an agent to a higher model".

---

## Hooks that work on a tool result

### Compression of browser output

`playwright-compress.sh` (PostToolUse) can replace long output of the browser tools by a summary. Its matchers are `mcp__playwright__.*` (Playwright) and `mcp__claude-in-chrome__.*` (Claude in Chrome).

**The hook is off unless you turn it on** with `OMCUSTOM_PLAYWRIGHT_COMPRESS=1` or `on`, for example under `env` in the settings. Any other value, and no value, means off: the hook then prints nothing and sends nothing.

**When it is on, text output of 3,000 characters or more is sent to a Haiku model through `claude -p`, with the subscription of the user. Pages with secrets are sent as well.** What the hook does then:

- Output of less than 3,000 characters stays as it is, and so does output that holds more than text, such as an image. The hook then prints nothing.
- References of elements are collected before the summary; those missing in it are added at its end as `[Preserved refs]`. Known forms: `[ref=e12]` (Playwright), `ref="e12"` and `ref_12` (Claude in Chrome).
- When the summary fails, is empty or is not shorter than the page, the original output stays.
- The model that reads the page gets no tools, and runs with `--safe-mode`: no `CLAUDE.md`, MCP servers or hooks.
- Advisory PostToolUse hook: it never blocks.

The hook prints only `hookSpecificOutput` with `updatedToolOutput`, which replaces the result for the model. Measured with Claude Code 2.1.358 (`claude -p`, a local MCP server with an invented page): this key and `updatedMCPToolOutput` replace the result inside `hookSpecificOutput`; `updatedMCPToolOutput` at the top level has no effect, and the model gets the whole page.

Up to v2.0.51 the hook was registered without a switch, but did nothing on Claude Code 2.1.358: `tool_response` of an MCP tool is there the list of its content blocks, which the hook did not read, so it sent no page to Haiku. Its output had the key at the top level as well. Other versions of Claude Code were not measured.

Adapted from [treesoop/claude-native-plugin](https://github.com/treesoop/claude-native-plugin), playwright-optimizer (MIT). A reduction of 94-96% is the claim of the source. Position in the token layers: `guides/claude-code/14-token-efficiency.md`.

### Checks after an edit

`post-edit-checks.sh` (PostToolUse on Edit) works in a fixed order: format the file (Prettier, gofmt, Ruff), store the hash of the result for `content-hash-validator.sh`, check the types (`tsc`, `ty`). Findings go to the model as one `additionalContext`; without findings it prints nothing. It always exits 0. Its tools share a limit of 45 seconds.

From v2.0.52 tools run only for files **inside** the limit:

| Where the file is | Limit for the search of configurations and tools |
|-------------------|--------------------------------------------------|
| In the project folder of the session, and not in a repository nested in it | the project folder |
| In a worktree of the same repository, as `git worktree list` names it | that worktree |
| Anywhere else: nested repository, submodule, another folder of the same repository, every doubtful case | none: no tool runs, only the hash is stored |

- A file is judged by its real place, also when the path leads through a link. A file that is itself a link is checked, but not formatted.
- A configuration, a `package.json` or a `tsc` counts only when its real place is within the limit. Prettier, Ruff and `ty` search upwards by themselves; when they would take a configuration from above the limit, the tool is skipped.
- Prettier, gofmt, Ruff and `ty` come from `PATH`, and nothing is downloaded. A missing tool is not reported.
- A session started in one package of a monorepo therefore does not use a configuration or `tsc` of the root. Start it in the root to keep them.
- No environment variable adds folders: a repository could set it in its own `settings.json`.

While `omcustom init` is unfinished (`.omcustom-init-unfinished.json` in the project), `post-edit-checks.sh` runs no tool, `session-autofix.sh` writes no daily log, and `session-reflection.sh` writes no reflection.

---

## Shared Files

| File | Writer | Readers | Lifecycle |
|------|--------|---------|-----------|
| `<state-dir>/.claude-agent-starts-$PPID` | `agent-start-recorder.sh` (append) | `task-outcome-recorder.sh` (read) | Session-scoped via PPID; append-only, not trimmed; rows up to v2.0.51 also have `model` (always `inherit`) and `description` (always empty), which nothing reads; a row counts only for the same `session_id` and `agent_id` (otherwise the duration is 0); rows do not expire and rows of the old format are not read |
| `<state-dir>/.claude-task-outcomes-$PPID` | `task-outcome-recorder.sh` (append) | `eval-core-batch-save.sh` (at Stop; runs `eval-core collect --ppid`, which imports the ledger and derives sessions and projects from each record's `session_id` and `cwd`; reruns deduplicate); the `skill-extractor` skill | Session-scoped via PPID; append-only, not trimmed; success rows only — SubagentStop carries no failure signal and no currently wired hook path writes a failure row (the recorder's failure branch needs `is_error`, which SubagentStop never carries). Every record says `outcome=success`: do not read the file as a failure count |
| `<state-dir>/.claude-tool-history-$PPID` | `stuck-detector.sh` (append) | `stuck-detector.sh` | Session-scoped via PPID; the last 100 calls: time, tool, file path or Bash command, edit key, read-only flag; no error field |
| `<state-dir>/.claude-failures-<checksum of the session id>` | `repeated-failure-advisor.sh` (append) | `repeated-failure-advisor.sh` | Session-scoped via the session id; the last 100 failures, each as time and checksum, so neither the command nor the error text is stored; the directory `<that file>-advised-<checksum>` marks a hint that was given |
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
| `OMCUSTOM_STATE_DIR` | the default `<state-dir>` (used verbatim) in the default path of every row above, and in the other per-session paths of the scripts that use it (for example `.claude-hook-perf-$PPID.log`, `.claude-r010-violations-$PPID`, `.claude-destructive-git-guard-$PPID`, `.claude-pipeline-auto-dev-$PPID.json`, `.claude-budget-blocked-$PPID` and the threshold marker directories of `git-delegation-guard.sh` and `destructive-git-guard.sh`) | 19 of the 21 files that carry the helper block below (20 hook scripts plus `statusline.sh`, counted with `git grep -l`) | the same files, and the TypeScript readers above |

`OMCUSTOM_STATE_DIR` does not move `~/.claude/audit.jsonl` (`audit-log.sh`, which writes only with `OMCUSTOM_AUDIT_LOG=1` or `on`) or the eval-core database. The two block carriers that do not use it, `fail-axis-cause-advisor.sh` and `r007-r008-drift-advisor.sh`, keep their dedup markers under `${TMPDIR:-/tmp}` with their own overrides (`OMCUSTOM_FAIL_MARKER_DIR`, `OMCUSTOM_R007_MARKER_DIR`).

Up to v2.0.34 (e8924055) the following paths stayed under `/tmp` whatever `OMCUSTOM_STATE_DIR` said. From v2.0.35 they follow the state directory like the rows above (in v2.0.35 through v2.0.37 that was `${OMCUSTOM_STATE_DIR:-/tmp}`; the current default is the per-user directory above):

- `claude-tool-count-$PPID` (StrategicCompact counter, written and read by `strategic-compact-advisor.sh` and read by `task-state-precompact.sh`; `OMCUSTOM_COMPACT_COUNTER_FILE` still replaces the whole path);
- the `mkdir` marker directory `.claude-teams-advisory-shown-$PPID.d` (`agent-teams-advisor.sh`; the `.claude-model-advisory-shown-$PPID.d` of `model-escalation-advisor.sh` existed until that hook was removed in v2.0.51; the orchestrator now applies its criteria from the skill `stuck-recovery`), created with mode 700 and used only after the block's `state_dir_ok` accepts it; the claim itself is the `claim_dir` helper (`# BEGIN omcustom-claim-dir` block), which calls mkdir(2) through `perl` so that only the caller that created the directory gets rc 0. Without `perl` it falls back to `mkdir`, and uutils `mkdir` (Ubuntu 26.04) can then give rc 0 to several concurrent callers (#2115);
- the `session-reflection.sh` worker, created by `mktemp` with a random name `.claude-reflection-worker-$PPID-$$.XXXXXX` and executed only after the block's `state_ok` accepts it;
- the `statusline.sh` debug log `.claude-statusline-debug-$PPID.jsonl`, appended through the block's `state_append` only when `STATUSLINE_DEBUG` is set.

Markers that skills and rules ask the model to write (for example `.claude-dev-stage-$PPID`, `.claude-fsd-$PPID`) go into the same `<state-dir>`; the model resolves it with the helper one-liner in "Default state directory (#2048)", so no literal `/tmp/.claude-*` path remains in those instructions.

`task-state-precompact.sh` writes its state file `.claude-task-state-$PPID.json` under `<state-dir>` only when a pipeline, a dev stage or autonomous mode is active (otherwise it removes its earlier file), saves no loop count, and reads the autonomous marker `.claude-autonomous-$PPID` there. It reads and discards stdin and prints nothing; up to v2.0.50 it echoed its input to stdout. Up to v2.0.37 the post-compact prompt in `hooks.json` told the agent to read them at the literal paths `/tmp/.claude-task-state-$PPID.json` and `/tmp/.claude-autonomous-$PPID`, so with `OMCUSTOM_STATE_DIR` set the hook and the prompt looked in different places. From #2036 those two prompt lines are deleted, and the restore after compaction runs in the SessionStart `compact` command hook `claude-md-reinject.sh`, which reads the same `<state-dir>` as the writer. When the helper refuses the directory, the restore is skipped (fail-open).

Before these scripts open such a path, the `omcustom-state-io` helper block (`# BEGIN omcustom-state-io` … `# END omcustom-state-io`, byte-identical in every script that carries it) checks it. A path is used only when its parent directory is owned by the current user, or is sticky and owned by root (as `/tmp` is), and a single `find -P` lstat sees a regular file owned by the uid that `id -u` prints, with link count 1. Appends and line counts go through the block's helpers; other reads run only after that check. The ring-buffer trims and the context-budget counter keep their own mktemp-and-rename writers (#2009). A symlink, hard link, FIFO, directory or another user's file at the path is not opened: an append is skipped and the record is lost, a read treats the file as absent (empty, count 0), and the refusal itself never makes the hook fail. A missing parent directory, which only an override can produce, makes the JSONL appenders `agent-start-recorder.sh`, `task-outcome-recorder.sh` and `stuck-detector.sh` exit 1 with `<path>: No such file or directory` (#1800); `repeated-failure-advisor.sh` exits 0 without output in this case.

Residuals. The squatting measurements below were taken against paths in the shared sticky `/tmp`, before #2048 moved the default into a per-user `0700` directory. Status after #2048 for the cross-uid items (counter, marker, debug-log, worker and `mkdir`-claim marker preemption): closed by #2048 on macOS, where the directory sits under the per-user temp directory and no other uid can create entries in it; on Linux closed only while `/tmp/omcustom-state-<uid>` is not squatted (see the blast radius under "Default state directory (#2048)"). With `OMCUSTOM_STATE_DIR` pointing at a directory that other uids can write, they stay open. The bullets remain as the record of the attack surface. Items that do not depend on the directory (the same-uid `mv -h` window, lost counter increments, the duplicated hook group) are unchanged.

- `state_write` checks `[ -d PATH ]`, then renames its temp file with `mv -fT`, falling back to `mv -fh`. On macOS, BSD `mv -h` moves the `0600` temp file into a real directory created at `PATH` after the check: measured with the same uid (exit 0; the temp file, for example `target.TtbRFI`, ended up inside the new directory). On macOS, whether another uid can use this window in sticky `/tmp` to collect our temp file is a hypothesis and was not measured. On Linux, GNU `mv -fT` onto a real directory fails with "cannot overwrite directory … with non-directory" (exit 1, nothing moved, with the same uid and with another uid); the block's `mv -fh` fallback then fails as an invalid option and the temp file is removed (measured on Linux, local container, review r2). The plain `mv -f` writers that keep their #2009 form (ring-buffer trims, counters) have the same window, because `mv` moves into an existing directory. From v2.0.35 the StrategicCompact counter is written by `state_write` as well, so it shares this window.
- From v2.0.35 the StrategicCompact counter lives in `strategic-compact-advisor.sh` (PreToolUse, matcher `tool == "Edit" || tool == "Write"`, same group description `Suggest manual compaction at logical intervals`), which carries the helper block: it reads the counter with `state_read`, keeps at most 16 characters (`${v:0:16}`), treats a value that is not a short decimal number as 0, and writes the new count with `state_write`. From v2.0.36 (#2053) it gives the reminder as one stdout JSON line, `{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"…"}}`, when the count reaches `COMPACT_THRESHOLD` (default 50) and every 25 calls after it, and prints nothing otherwise; it reads and discards stdin instead of passing it through and no longer writes the reminder to stderr. Up to v2.0.35 (36678954) the reminder went only to stderr of a PreToolUse hook that exits 0, which the model does not see (#1775 probe B, CC 2.1.310, `claude -p`, one run). Up to v2.0.34 (e8924055) the inline command in `hooks.json` read the counter with `[ -f ] && [ ! -L ]` and `head -c 16`, so a hard link or another user's file at `/tmp/claude-tool-count-$PPID` was read, and a swap race could hang it: 13 of 60 runs hung when the #2021 review measured the equivalent script form. The #2040 review ran the v2.0.35 script (36678954) whole against that race on Linux (local container, victim uid 1001, attacker uid 1002, `protected_symlinks=1`, `protected_hardlinks=1`; below, "the #2040 Linux setup"): a 60-run rename-swap race (regular file ↔ FIFO) hung 0 of 60 runs and spoofed 0 reminders. The image had no jq, so the other v2.0.35 paths below were run as code cut verbatim from the edited files together with the frozen helper block. The cross-uid cases on macOS were not measured.
- Counter preemption: another uid that creates `claude-tool-count-$PPID` first in sticky `/tmp` makes every read treat the file as absent and every write fail, so the count stays at 1 and the compaction reminder never fires (fail-silent). Measured with the #2040 Linux setup: an attacker-owned counter planted first stayed in place and no reminder fired.
- Marker preemption: another uid that creates `.claude-teams-advisory-shown-$PPID.d` or `.claude-model-advisory-shown-$PPID.d` first makes `state_dir_ok` refuse the directory, so the advisory is shown again on every call (fail-open) instead of being suppressed. Measured with the #2040 Linux setup (both advisors' `fresh()` functions): symlink, directory-link, FIFO, file and world-writable-directory-with-claimed-key plants, and a 60-run swap race, emitted the advisory every time (60/60 for each advisor). `model-escalation-advisor.sh` was removed in v2.0.51 (successor: the skill `stuck-recovery`, without a hook).
- Debug-log preemption: a node another uid places at `.claude-statusline-debug-$PPID.jsonl` makes `state_append` skip the append, so debug lines are dropped. This applies only when `STATUSLINE_DEBUG` is set. Measured with the #2040 Linux setup (the statusline debug block): a 60-run swap race hung 0 of 60 runs and no plant was appended through.
- A worker file that `state_ok` refuses is removed and session reflection is skipped for that Stop event (from the code). Measured with the #2040 Linux setup (the worker lines): with the attacker rewriting, renaming and unlinking visible worker names, the victim's content ran 60 of 60 times and the attacker's content 0 times. Because the worker is executed, `OMCUSTOM_STATE_DIR` and the other overrides must name private directories (owned by the user and not writable by others).
- Concurrent Edit/Write calls can lose counter increments, because the read-increment-write sequence is not locked (pre-existing; the inline command had the same race).
- Two counters after an update: only if a user changed both the command and the description of the StrategicCompact hook of v2.0.34 or earlier, `omcustom update` keeps that hook as the user's and adds the script hook beside it. The count then goes up twice per call when both use the same counter file. A hook whose command is as shipped is replaced, whatever its description says; one with a changed command under the old description stands for the script hook, which is not added (measured with `registerMissingHooks` of v2.0.51 and v2.0.52 on both inline commands that were shipped). Up to v2.0.50 a changed description alone was enough for a second hook.
- Adjacent, pre-existing and newly documented: another uid that pre-creates the #2009 `mkdir`-claim markers (`.claude-destructive-git-threshold-$PPID`, `.claude-r010-threshold-$PPID`, `.claude-budget-blocked-$PPID`) suppresses their once-per-session output or gate (from the code; not measured). v2.0.35 does not change these markers. The hooks claim all three with the `claim_dir` helper, which returns rc 0 only to the caller whose mkdir(2), made through `perl`, created the directory; without `perl` it falls back to `mkdir`, and uutils `mkdir` can then give rc 0 to several concurrent callers (#2115).

---

## Execution Order

Matching hooks of one event run in parallel, so the order of an array in `hooks.json` is not an execution order. The record flow does not depend on one: `task-outcome-recorder.sh` finds its start entry by `session_id` and `agent_id`.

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
       Files remain in <state-dir>; no hook deletes them
       Both record files are append-only for the session
```

PPID (parent process ID) is used rather than PID (`$$`) to scope files to the Claude Code session rather than to individual script invocations. Both record scripts use `${PPID}` consistently. `repeated-failure-advisor.sh` names its file after the session id instead.

---

## Design Principles

- **Advisory-only (R021):** Both record scripts exit 0 except on the append failure described above. Without `jq` they read stdin to its end and exit 0 without a record; the hook is not blocked.
- **No echo:** A hook prints advice or a changed result, never its unchanged input (see "Who Sees Hook Output").
- **PPID scoping:** Isolates temp files per Claude Code session. Multiple concurrent sessions do not interfere.
- **Append-only:** The start file and the outcome file are not trimmed, so parallel writers do not drop each other's rows.
- **Matching by ID:** A stop is matched to its start by `session_id` and `agent_id`, not by agent type, so parallel agents of one type are not mixed up.
