#!/bin/bash
set -euo pipefail

# Dependency check: exit silently if jq not available
command -v jq >/dev/null 2>&1 || exit 0

# Task/Agent Outcome Recorder Hook
# Trigger: SubagentStop (settings.json wires this script to that event and no other)
# Purpose: Record agent outcomes for model escalation decisions
# Protocol: stdin JSON -> process -> stdout pass-through
# Exit status (MEASURED, bash 3.2, `set -euo pipefail`): the only explicit exits are `exit 0`, but
# there is no trap, so it is NOT guaranteed. rc=0 for a well-formed payload, malformed JSON, empty
# stdin, array/scalar payloads and a corrupt AGENT_START_FILE. A start_epoch that is not a positive
# decimal integer without a leading zero ("", "0", "null", "abc", "1792939922.5", "09", "-5") is
# treated as no start record: rc=0 and duration_seconds 0 (measured on bash 3.2; before this check
# "abc" gave rc=1 and "" recorded now_epoch, about 1.79e9, as the duration).
#
# MEASURED SubagentStop payload (CC 2.1.259 embedded hook schema; #1656 B):
#   session_id, transcript_path, cwd, prompt_id?, permission_mode?, effort?,
#   hook_event_name:"SubagentStop", stop_hook_active, agent_id,
#   agent_transcript_path, agent_type,
#   last_assistant_message?, background_tasks?, session_crons?
#
# Note what the event does NOT carry: no `tool_input`, no `tool_output`, no
# `model`, no `description`, no `prompt`, and no error signal of any kind. The
# selectors below therefore read the top-level fields first and fall back to
# `last_assistant_message` — the one text-bearing field SubagentStop provides —
# for the description and skill-name extraction. The `tool_input`/`tool_output`
# branches are retained as fallbacks so the script stays correct if it is ever
# re-wired to PostToolUse.
#
# This project's transcript corpus (889 files) holds ZERO SubagentStop hook
# records — SubagentStop output is not attached to the parent transcript — so
# the shape above is schema-derived, not corpus-derived.
#
# Outcome caveat: SubagentStop exposes no failure signal, so entries recorded
# from that event are always outcome=success. There is no working hand-off for
# that gap today: SubagentStop payload carries no failure signal;
# subagent-failure-advisor.sh reads `.error` from PostToolUseFailure (Agent/Task) payloads,
# not from SubagentStop, so this recorder still has no failure hand-off (#1656 G, #1775).
# #1912 probe (CC 2.1.318, `claude -p`, haiku): SubagentStop fired only for the normally completed run, not for the
# maxTurns-exhausted runs or the API-error run, and PostToolUseFailure fired for spawn and API errors but not for
# maxTurns exhaustion. Interactive sessions and background subagents were not observed.

input=$(cat)

# Non-object stdin guard (#1650 B): a hook must never crash on garbage stdin.
# jq's parse error propagates through `set -euo pipefail` as rc=5 without this.
printf '%s' "$input" | jq -e 'type=="object"' >/dev/null 2>&1 || exit 0

# Extract agent info. Measured SubagentStop fields come first; the PostToolUse
# `tool_input.*` shape is kept as a fallback.
# `?` suppresses "Cannot index string with ..." when tool_input arrives as a scalar;
# `tostring` normalises a scalar (e.g. a numeric agent_type) instead of aborting.
agent_type=$(printf '%s\n' "$input" | jq -r \
  '(.agent_type? // .tool_input?.subagent_type? // "unknown") | tostring' 2>/dev/null) \
  || agent_type="unknown"
# SubagentStop carries no `model`; this resolves to "inherit" there by design.
model=$(printf '%s\n' "$input" | jq -r \
  '(.model? // .tool_input?.model? // "inherit") | tostring' 2>/dev/null) || model="inherit"
# `strings` drops non-string shapes so an object-valued field degrades to "" rather
# than dumping raw JSON into the description.
description=$(printf '%s\n' "$input" | jq -r '
  [ (.tool_input?.description? | strings),
    (.description?             | strings),
    (.last_assistant_message?  | strings) ]
  | map(select(. != "")) | first // ""
' 2>/dev/null | head -c 200) || description=""

# Session correlation keys (ledger contract shared with eval-core): the SubagentStop payload's
# top-level `session_id` and `cwd`. `strings` degrades a missing or non-string value to "".
session_id=$(printf '%s\n' "$input" | jq -r '(.session_id? | strings) // ""' 2>/dev/null) \
  || session_id=""
session_cwd=$(printf '%s\n' "$input" | jq -r '(.cwd? | strings) // ""' 2>/dev/null) \
  || session_cwd=""

# Extract skill name from description or prompt
skill_name=""
# `|| true`: a no-match grep exits 1 and `set -euo pipefail` would abort the hook.
# Two guards follow. The `|| true` at the end of the `grep -oiE '[a-z]+-[a-z]+...'` line inside the
# `if` below covers the case where the text passes the `grep -qiE` gate but not the name pattern.
# The `|| true` at the end of the later `grep -oiE 'Skill:...'` line covers a payload with no
# "Skill:" text, e.g. {"agent_type":"X"} (rc=1 without it).
# Empty stdin now exits at the non-object guard above.
if echo "$description" | grep -qiE '(skill:|routing|→.*skill)'; then
  skill_name=$(echo "$description" | grep -oiE '[a-z]+-[a-z]+(-[a-z]+)*-?(routing|skill|practices|detection|decomposition|orchestration|pipeline|guards|cycle|plan|review|refactor|publish|version|audit|exec|analyze|bundle|report|setup|watch|lists|status|help|save|recall)' | head -1 || true)
fi
# Fallback: check the prompt / last assistant message for a "Skill: {name}" pattern.
# SubagentStop has no `prompt`, so `last_assistant_message` is the live source here.
if [ -z "$skill_name" ]; then
  prompt=$(printf '%s\n' "$input" | jq -r '
    [ (.tool_input?.prompt?      | strings),
      (.last_assistant_message?  | strings) ]
    | map(select(. != "")) | first // ""
  ' 2>/dev/null | head -c 500) || prompt=""
  # POSIX character classes, not `\s`: BSD sed (macOS, this repo's runtime) does not
  # implement the GNU `\s` escape, so `s/[Ss]kill:\s*//` stripped only the colon and
  # left a leading space on every extracted skill name. Same family as the BSD `\?`
  # gap recorded in R005. (#1656 B)
  skill_name=$(echo "$prompt" | grep -oiE 'Skill:[[:space:]]*[a-z]+-[a-z]+(-[a-z]+)*' | sed 's/[Ss]kill:[[:space:]]*//' | head -1 || true)
fi

# Determine outcome. SubagentStop carries no error signal, so this is always false
# there; `.tool_response.is_error` is the measured PostToolUse field (`.tool_output`
# is the legacy shape) and both are kept for re-wiring safety.
is_error=$(printf '%s\n' "$input" | jq -r '
  (.tool_response?.is_error? // .tool_output?.is_error? // false) | tostring
' 2>/dev/null) || is_error="false"

if [ "$is_error" = "true" ]; then
  outcome="failure"
  error_summary=$(printf '%s\n' "$input" | jq -r '
    [ (.tool_response?.output? | strings),
      (.tool_output?.output?   | strings) ]
    | map(select(. != "")) | first // ""
  ' 2>/dev/null | head -c 200) || error_summary=""
else
  outcome="success"
  error_summary=""
fi

# BEGIN omcustom-state-dir (#2048)
# Per-user state directory, identical in every caller and in omcustom-state-dir.sh (pinned by
# tests/unit/core/hooks-state-dir-2048.test.ts). A non-empty OMCUSTOM_STATE_DIR is used verbatim:
# not created, not checked (#2021). Otherwise the directory is <base>/omcustom-state-<uid>, with
# the uid from `id -u` (never the inherited UID/EUID). On darwin base is `getconf
# DARWIN_USER_TEMP_DIR` without its trailing slash and there is no /tmp fallback: a failed or
# non-absolute answer is a refusal. Elsewhere base is /tmp. The base must pass the
# omcustom-state-io parent rule (owned by this uid, or sticky and owned by root); on darwin it must
# be this uid's own (the per-user T/). Then `mkdir -m 700` (an existing name is left as it is) and
# ONE lstat (`find -P` never follows a link) must print the name back as a directory owned by this
# uid with owner rwx and no group or other bit; setuid, setgid and sticky are tolerated, as in
# context-pack-injector.sh. Off darwin an extended ACL (`ls -ld` mode string ending in `+`) is
# refused; this relies on an `ls` that marks ACLs with `+` (GNU coreutils does; busybox `ls` does
# not, so there an ACL goes undetected). On darwin that per-call ACL scan is skipped: the parent
# T/ is user-only, so no other user can reach the name. Accepted risk off darwin: another uid can
# pre-create /tmp/omcustom-state-<uid> (squat); that only forces a refusal, never a shared dir,
# so the state-backed gates fail open, session-env-check.sh tells the model at SessionStart, and
# the recovery is OMCUSTOM_STATE_DIR=<a dir you own, mode 0700>. Nothing is chmod-ed, followed,
# deleted or copied. Result: OMC_STATE_DIR; on refusal
# OMC_STATE_DIR=/dev/null/omcustom-state-refused (every path under it fails), _omc_state_refused=1,
# _omc_state_refused_reason says why and _omc_state_refused_path names the refused dir (empty when
# there was no usable base).
# shellcheck disable=SC2034 # each caller reads only the part of the result it needs
{
  _omc_state_refused=0
  _omc_state_refused_path=""
  _omc_state_refused_reason=""
  if [ -n "${OMCUSTOM_STATE_DIR:-}" ]; then
    OMC_STATE_DIR=$OMCUSTOM_STATE_DIR
  else
    OMC_STATE_DIR=""
    _omc_sd_uid=$(command id -u 2>/dev/null) || _omc_sd_uid=""
    case "$_omc_sd_uid" in '' | *[!0-9]*) _omc_sd_uid="" ;; esac
    _omc_sd_darwin=""
    _omc_sd_base=/tmp
    case "${OSTYPE:-}" in
      darwin*)
        _omc_sd_darwin=1
        _omc_sd_base=$(command getconf DARWIN_USER_TEMP_DIR 2>/dev/null) || _omc_sd_base=""
        while [ "${_omc_sd_base%/}" != "$_omc_sd_base" ]; do _omc_sd_base=${_omc_sd_base%/}; done
        ;;
    esac
    _omc_sd_d="$_omc_sd_base/omcustom-state-$_omc_sd_uid"
    case "$_omc_sd_base" in '' | [!/]* | *[[:cntrl:]]*) _omc_sd_base="" ;; esac
    if [ -z "$_omc_sd_uid" ]; then
      _omc_state_refused_reason='the uid is unavailable (id -u failed)'
    elif [ -z "$_omc_sd_base" ]; then
      _omc_state_refused_reason='getconf DARWIN_USER_TEMP_DIR failed or printed no absolute path'
    elif [ ! -O "$_omc_sd_base" ] && { [ -n "$_omc_sd_darwin" ] || [ ! -k "$_omc_sd_base" ] ||
      [ -z "$(command find "$_omc_sd_base/" -prune -user 0 2>/dev/null)" ]; }; then
      _omc_state_refused_reason="its parent is not owned by uid $_omc_sd_uid (nor, off darwin, sticky and owned by root)"
    else
      { command mkdir -m 700 "$_omc_sd_d"; } 2>/dev/null || true
      if [ "$(command find "$_omc_sd_d" -prune -type d -user "$_omc_sd_uid" -perm -0700 ! -perm -0040 \
        ! -perm -0020 ! -perm -0010 ! -perm -0004 ! -perm -0002 ! -perm -0001 2>/dev/null)" = "$_omc_sd_d" ]; then
        if [ -n "$_omc_sd_darwin" ]; then
          OMC_STATE_DIR=$_omc_sd_d
        else
          _omc_sd_ms=$(command ls -ld "$_omc_sd_d" 2>/dev/null) || _omc_sd_ms=""
          case "${_omc_sd_ms%% *}" in
            d?????????+*) _omc_state_refused_reason='carries an extended ACL' ;;
            d?????????*) OMC_STATE_DIR=$_omc_sd_d ;;
            *) _omc_state_refused_reason='its ACL state cannot be verified (ls -ld failed)' ;;
          esac
        fi
      elif [ -L "$_omc_sd_d" ]; then
        _omc_state_refused_reason='is a symbolic link'
      elif [ ! -e "$_omc_sd_d" ]; then
        _omc_state_refused_reason='does not exist and could not be created'
      elif [ ! -d "$_omc_sd_d" ]; then
        _omc_state_refused_reason='is not a directory'
      elif ! command -v find >/dev/null 2>&1; then
        _omc_state_refused_reason='cannot be verified (find is unavailable)'
      elif [ "$(command ls -ldn "$_omc_sd_d" 2>/dev/null | command awk '{ print $3 }')" != "$_omc_sd_uid" ]; then
        _omc_state_refused_reason="is not owned by uid $_omc_sd_uid"
      else
        _omc_state_refused_reason='has a mode other than owner-only (owner rwx missing or a group/other bit set)'
      fi
    fi
    if [ -z "$OMC_STATE_DIR" ]; then
      OMC_STATE_DIR=/dev/null/omcustom-state-refused
      _omc_state_refused=1
      [ -z "$_omc_sd_base" ] || _omc_state_refused_path=$_omc_sd_d
    fi
  fi
}
# END omcustom-state-dir

# Session-scoped outcome log and agent count tracker
# Path precedence (#2021): the file-specific env (OMCUSTOM_TASK_OUTCOMES_FILE,
# OMCUSTOM_TASK_COUNT_FILE; tests, precedent #1800), else the per-user state directory (#2048).
OUTCOME_FILE="${OMCUSTOM_TASK_OUTCOMES_FILE:-${OMC_STATE_DIR}/.claude-task-outcomes-${PPID}}"
TASK_COUNT_FILE="${OMCUSTOM_TASK_COUNT_FILE:-${OMC_STATE_DIR}/.claude-task-count-${PPID}}"

# --- Pattern Detection ---
# Priority: skill-specific patterns > parallel > agent-count inference > default.
#
# INPUT SCOPE (#1656 D): the cascade below reads ONLY `tool_input.description` —
# the spawn argument the orchestrator wrote — never `$description`, which now
# falls back to `last_assistant_message`, i.e. free-form prose the subagent wrote
# about itself. A closing summary that merely says "ran the parallel review" or
# "orchestrator finished" would otherwise be recorded as
# pattern_used=parallel/orchestrator, fabricating a workflow shape out of English.
# SubagentStop carries no `tool_input`, so on that event this source is empty and
# the pattern degrades to the session-level agent-count signal (a real, non-prose
# signal) and then to "unknown" — an honest absence rather than a default
# "sequential" that reads as a measurement.
pattern_source=$(printf '%s\n' "$input" | jq -r '
  (.tool_input?.description? | strings) // ""
' 2>/dev/null | head -c 200) || pattern_source=""

if [ -n "$pattern_source" ]; then
  pattern="sequential"
else
  pattern="unknown"
fi

# BEGIN omcustom-state-io (#2021)
# Predictable state-file I/O, identical in every caller (pinned by
# tests/unit/core/hooks-state-io-2021-append.test.ts). A path is usable only when its parent is
# owned by this uid, or is sticky and owned by root, and one lstat (`find -P`, never following a
# link) sees a regular file owned by this uid with link count 1; then only root or this uid can
# rename or unlink that name before we use it. Nothing is created, written or read under any other
# parent. The uid comes from `id -u`, never from the inherited UID/EUID. Refusals are silent and
# return 0; only state_append returns non-zero (1, missing parent, #1800), and not even that after
# the omcustom-state-dir block refused the state directory (_omc_state_refused=1, #2048). Nothing
# here opens a FIFO, device or directory, follows a final symlink, or exits the hook. Without `id`
# or `find` on PATH every helper refuses.
_omc_uid=$(command id -u 2>/dev/null) || _omc_uid=""
case "$_omc_uid" in '' | *[!0-9]*) _omc_uid="" ;; esac
_omc_parent() {
  case "$1" in
    */*) _omc_d=${1%/*}; [ -n "$_omc_d" ] || _omc_d=/ ;;
    *) _omc_d=. ;;
  esac
}
# _omc_parent_ok PATH -> rc 0 when the parent of PATH is owned by this uid, or is sticky and
# owned by root (condition only).
_omc_parent_ok() {
  [ -n "$_omc_uid" ] || return 1
  _omc_parent "$1"
  [ -O "$_omc_d" ] && return 0
  [ -k "$_omc_d" ] && [ -n "$(command find "$_omc_d/" -prune -user 0 2>/dev/null)" ]
}
# state_ok PATH -> rc 0 usable, rc 1 not usable (use only as a condition). No output.
state_ok() {
  _omc_parent_ok "$1" || return 1
  [ -n "$(command find "$1" -prune -type f -user "$_omc_uid" -links 1 2>/dev/null)" ]
}
# state_dir_ok DIR (no trailing slash) -> rc 0 when DIR passes the parent test and one lstat sees a
# directory owned by this uid that is not world-writable.
state_dir_ok() {
  _omc_parent_ok "$1" || return 1
  [ -n "$(command find "$1" -prune -type d -user "$_omc_uid" ! -perm -0002 2>/dev/null)" ]
}
# state_create PATH -> creates a missing PATH by link(2) from our own mktemp name, which never opens
# or follows a node planted meanwhile; nothing when the parent test fails; rc 0, no stderr.
state_create() {
  local t
  _omc_parent_ok "$1" || return 0
  if [ ! -e "$1" ] && [ ! -L "$1" ]; then
    t=$(command mktemp "$1.XXXXXX" 2>/dev/null) || return 0
    command ln -n "$t" "$1" 2>/dev/null || true
    command rm -f "$t" 2>/dev/null || true
  fi
  return 0
}
# state_append PATH LINE -> appends LINE plus newline when usable; rc 0 (refused or failed
# silently), rc 1 with "PATH: No such file or directory" on stderr when the parent is missing,
# except rc 0 and no stderr when the state directory was refused (#2048).
state_append() {
  state_create "$1"
  if state_ok "$1"; then
    { printf '%s\n' "$2" >> "$1"; } 2>/dev/null || true
    return 0
  fi
  _omc_parent "$1"
  if [ ! -d "$_omc_d" ]; then
    [ "${_omc_state_refused:-0}" != 1 ] || return 0
    printf '%s: No such file or directory\n' "$1" >&2
    return 1
  fi
  return 0
}
# state_write PATH CONTENT -> when the parent test passes, replaces PATH with CONTENT plus newline
# via a mktemp sibling and rename(2), never following a final symlink (GNU `mv -T`, else BSD
# `mv -h`); rc 0, no stderr.
state_write() {
  local t
  _omc_parent_ok "$1" || return 0
  [ -d "$1" ] && return 0
  t=$(command mktemp "$1.XXXXXX" 2>/dev/null) || return 0
  if { printf '%s\n' "$2" > "$t"; } 2>/dev/null; then
    command mv -fT "$t" "$1" 2>/dev/null || command mv -fh "$t" "$1" 2>/dev/null ||
      command rm -f "$t" 2>/dev/null || true
  else
    command rm -f "$t" 2>/dev/null || true
  fi
  return 0
}
# state_read PATH -> prints PATH when usable, else nothing; rc 0, no stderr.
state_read() {
  if state_ok "$1"; then command cat -- "$1" 2>/dev/null || true; fi
  return 0
}
# state_count_lines PATH -> prints the line count when usable, else 0; rc 0, no stderr.
state_count_lines() {
  local n=0
  if state_ok "$1"; then n=$({ command wc -l < "$1"; } 2>/dev/null) || n=0; fi
  n=${n//[!0-9]/}
  printf '%s\n' "${n:-0}"
  return 0
}
# END omcustom-state-io

desc_lower=$(printf '%s' "$pattern_source" | tr '[:upper:]' '[:lower:]')

if echo "$desc_lower" | grep -qE '(evaluator.optimizer|evaluator_optimizer)'; then
  pattern="evaluator-optimizer"
elif echo "$desc_lower" | grep -qE '(worker.reviewer|worker_reviewer)'; then
  pattern="worker-reviewer"
elif echo "$desc_lower" | grep -qE '(dag.orchestrat|dag_orchestrat|multi.phase|orchestrat)'; then
  pattern="orchestrator"
elif echo "$desc_lower" | grep -qE '(parallel|\[1\]|\[2\]|\[3\]|\[4\])'; then
  pattern="parallel"
else
  # Infer parallel from agent count: if 2+ agents spawned this session, mark as parallel
  if state_ok "$TASK_COUNT_FILE"; then
    session_agent_count=$(state_read "$TASK_COUNT_FILE")
    if [ "$session_agent_count" -ge 2 ] 2>/dev/null; then
      pattern="parallel"
    fi
  fi
fi

# Duration calculation from start recorder
# ORDERING: This script MUST run BEFORE stall-detection-advisor.sh in hooks.json SubagentStop array.
# Reason: stall-detection-advisor removes consumed entries from AGENT_START_FILE after reading.
# Same path expression as the writer, agent-start-recorder.sh (#2021).
AGENT_START_FILE="${OMCUSTOM_AGENT_STARTS_FILE:-${OMC_STATE_DIR}/.claude-agent-starts-${PPID}}"
duration_seconds=0
if state_ok "$AGENT_START_FILE"; then
  start_epoch=$(grep -F "\"agent_type\":\"${agent_type}\"" "$AGENT_START_FILE" 2>/dev/null | tail -1 | jq -r '.start_epoch // "0"' 2>/dev/null || echo "0")
  # Only a positive decimal integer without a leading zero is a usable epoch. Anything else
  # ("", "0", "null", "abc", "1792939922.5", "09", negatives) takes the no-start-record path
  # (duration 0): bash arithmetic would otherwise read "" as 0 and record now_epoch as the duration.
  if [[ "$start_epoch" =~ ^[1-9][0-9]*$ ]]; then
    now_epoch=$(date +%s)
    duration_seconds=$((now_epoch - start_epoch))
  fi
fi

# Append JSON line entry.
# `-c` (compact) is REQUIRED, not cosmetic: this file is consumed as JSONL by
# eval-core's outcome-parser (`content.split('\n')` + `JSON.parse(line)`) and by
# model-escalation-advisor.sh (`grep -c '"agent_type":"X".*"outcome":"failure"'`,
# `tail -N`), and the ring buffer below trims by `wc -l`. A pretty-printed entry
# spans 11 lines (measured: 9 fields plus the braces; session_id and cwd were appended at the
# end later, so the same pretty-printing would now take 13), so it broke every one of
# those readers and let `tail -50` slice
# an object in half. Sibling recorders (agent-start-recorder.sh, stuck-detector.sh)
# already use `jq -cn`. (#1656 B)
timestamp=$(date -u +%Y-%m-%dT%H:%M:%SZ)
entry=$(jq -cn \
  --arg ts "$timestamp" \
  --arg agent "$agent_type" \
  --arg model "$model" \
  --arg outcome "$outcome" \
  --arg pattern "$pattern" \
  --arg skill "$skill_name" \
  --arg desc "$description" \
  --arg err "$error_summary" \
  --arg dur "$duration_seconds" \
  --arg sid "$session_id" \
  --arg cwd "$session_cwd" \
  '{timestamp: $ts, agent_type: $agent, model: $model, outcome: $outcome, pattern_used: $pattern, skill: $skill, description: $desc, error_summary: $err, duration_seconds: ($dur | tonumber), session_id: $sid, cwd: $cwd}')

# Append the record (#2009 H1, #2021) through the omcustom-state-io block above: a planted
# symlink, hard link, FIFO or directory is skipped silently; a missing parent directory fails
# the hook as an unguarded append did (#1800).
state_append "$OUTCOME_FILE" "$entry"

# Ring buffer: keep last 50 entries. Per-instance mktemp sibling + mv -f (#2009), never a
# shared fixed `.tmp` name; failures are benign (own temp removed). A refused file counts 0
# lines (#2021), so it is never trimmed.
if [ -f "$OUTCOME_FILE" ]; then
  line_count=$(state_count_lines "$OUTCOME_FILE")
  if [ "$line_count" -gt 50 ]; then
    ring_tmp=$(mktemp "${OUTCOME_FILE}.XXXXXX" 2>/dev/null) || ring_tmp=""
    if [ -n "$ring_tmp" ]; then
      if ! { tail -50 "$OUTCOME_FILE" > "$ring_tmp" && mv -f "$ring_tmp" "$OUTCOME_FILE"; } 2>/dev/null; then
        rm -f "$ring_tmp" 2>/dev/null || true
      fi
    fi
  fi
fi

# Report failures to stderr
if [ "$outcome" = "failure" ]; then
  echo "" >&2
  echo "--- [Agent Outcome] FAILURE: ${agent_type}:${model} ---" >&2
  echo "  ${description}" >&2
  echo "  Error: $(echo "$error_summary" | head -c 100)" >&2
  echo "-----------------------------------------------" >&2
fi

# Pass through
printf '%s\n' "$input"
exit 0
