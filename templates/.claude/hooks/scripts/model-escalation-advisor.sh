#!/bin/bash
set -euo pipefail

# Dependency check: exit silently if jq not available
command -v jq >/dev/null 2>&1 || exit 0

# Model Escalation Advisor Hook
# Trigger: PreToolUse, tool == "Task" || tool == "Agent"
# Purpose: Advise model escalation when failure patterns detected
# Protocol: stdin JSON -> process -> exit 0 always
# Once per session (#1885): each distinct advisory key is shown at most once, claimed atomically via a
# per-key marker dir under ${OMCUSTOM_STATE_DIR:-/tmp}/.claude-model-advisory-shown-${PPID}.d/
# (parallel-hook safe). That marker dir is used only when state_dir_ok accepts it (#2040); otherwise
# the advisory is emitted (fail open).
# De-escalation is opt-in (OMCUSTOM_MODEL_DEESCALATION=on): task-outcome-recorder.sh records every
# SubagentStop as outcome=success (no error signal), so "N consecutive successes" only means N agents finished (#1885).
# Channel (#1885): #1775 probe B (CC 2.1.310, `claude -p`, haiku, one PreToolUse Bash hook run) measured that
# exit-0 stderr did not reach the model (other events/modes/versions not measured); advice is delivered via stdout JSON
# hookSpecificOutput.additionalContext. No stdin passthrough, no stderr.

input=$(cat)

# Guard: non-object stdin (non-JSON / JSON array / empty) — swallow and exit 0.
# Hooks must never crash (R021); jq parse errors would otherwise abort under `set -e`. (#1650)
printf '%s' "$input" | jq -e 'type=="object"' >/dev/null 2>&1 || exit 0

# Extract current task info
agent_type=$(printf '%s\n' "$input" | jq -r '.tool_input.subagent_type? // "unknown"')
current_model=$(printf '%s\n' "$input" | jq -r '.tool_input.model? // "inherit"')

# Session-scoped outcome log (same expression as its writer, task-outcome-recorder.sh, #2021)
OUTCOME_FILE="${OMCUSTOM_TASK_OUTCOMES_FILE:-${OMCUSTOM_STATE_DIR:-/tmp}/.claude-task-outcomes-${PPID}}"

# BEGIN omcustom-state-io (#2021)
# Predictable state-file I/O, identical in every caller (pinned by
# tests/unit/core/hooks-state-io-2021-append.test.ts). A path is usable only when its parent is
# owned by this uid, or is sticky and owned by root, and one lstat (`find -P`, never following a
# link) sees a regular file owned by this uid with link count 1; then only root or this uid can
# rename or unlink that name before we use it. Nothing is created, written or read under any other
# parent. The uid comes from `id -u`, never from the inherited UID/EUID. Refusals are silent and
# return 0; only state_append returns non-zero (1, missing parent, #1800). Nothing here opens a
# FIFO, device or directory, follows a final symlink, or exits the hook. Without `id` or `find` on
# PATH every helper refuses.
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
# silently), rc 1 with "PATH: No such file or directory" on stderr when the parent is missing.
state_append() {
  state_create "$1"
  if state_ok "$1"; then
    { printf '%s\n' "$2" >> "$1"; } 2>/dev/null || true
    return 0
  fi
  _omc_parent "$1"
  if [ ! -d "$_omc_d" ]; then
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

# Skip if no history, or if the ledger is not this uid's own regular file (#2021). After this
# check only root or this uid can rename or unlink the name, so the reads below see our file.
if ! state_ok "$OUTCOME_FILE"; then
  exit 0
fi

ctx=""
SHOWN_DIR="${OMCUSTOM_STATE_DIR:-/tmp}/.claude-model-advisory-shown-${PPID}.d"
# fresh KEY: atomic claim via mkdir of a per-key marker dir (hash of KEY; no shared file, so no
# check-then-append race and no newline pollution). Success => emit. State failures are silent.
# The marker dir is created mode 0700 (no -p) and used only when state_dir_ok accepts it (#2040):
# a link, FIFO, file, another uid's dir or a world-writable dir at that name fails open (emit)
# rather than lose the advisory. A failed key claim stays silent only when the key dir exists.
fresh() {
  { mkdir -m 700 "$SHOWN_DIR"; } 2>/dev/null || true
  state_dir_ok "$SHOWN_DIR" || return 0
  local h
  h=$(printf '%s' "$1" | cksum | cut -d' ' -f1) || h=""
  [ -n "$h" ] || return 0
  if { mkdir "$SHOWN_DIR/$h"; } 2>/dev/null; then return 0; fi
  if [ -d "$SHOWN_DIR/$h" ]; then return 1; fi
  return 0
}
add() { if [ -z "$ctx" ]; then ctx="$1"; else ctx="${ctx}"$'\n'"$1"; fi; }

# Thresholds
FAILURE_THRESHOLD=2
CONSECUTIVE_THRESHOLD=3
COOLDOWN=5

# Count failures for this agent type
#
# `grep -c` COUNT HYGIENE (#1656 E): a no-match `grep -c` prints `0` on stdout AND
# exits 1, so the old `$(grep -c ... || echo "0")` appended a SECOND zero and the
# variable became the two-line string "0\n0". Every later `[ "$count" -ge N ]` then
# failed with "integer expression expected" on stderr — noise indistinguishable
# from a real hook fault, on the exact path (zero failures) that is the common case.
# `|| true` keeps grep's own `0` and `${x:-0}` covers an unreadable file.
agent_failures=0
if [ -n "$agent_type" ] && [ "$agent_type" != "unknown" ]; then
  agent_failures=$(grep -c "\"agent_type\":\"${agent_type}\".*\"outcome\":\"failure\"" "$OUTCOME_FILE" 2>/dev/null || true)
  agent_failures=${agent_failures:-0}
fi

# Count consecutive failures (tail entries)
consecutive_failures=$(tail -${CONSECUTIVE_THRESHOLD} "$OUTCOME_FILE" 2>/dev/null | grep -c '"outcome":"failure"' 2>/dev/null || true)
consecutive_failures=${consecutive_failures:-0}

# Escalation path
# NOTE: Agent tool `model` param is an enum of exactly 4 values: sonnet | opus | haiku | fable.
# Full model IDs and virtual/versioned aliases NEVER match here — they never reach this
# script via tool_input.model, so using them as case labels silently no-ops the entire
# advisory (no error, just dead code). Keep case labels as bare enum aliases only.
next_model=""
cost_multiplier=""
case "$current_model" in
  haiku)
    next_model="sonnet"
    cost_multiplier="~3x"
    ;;
  sonnet)
    next_model="opus"
    cost_multiplier="~1.5-2x"
    ;;
  *)
    next_model=""
    ;;
esac

# Advise escalation
if [ -n "$next_model" ]; then
  should_advise=false
  reason=""

  if [ "$agent_failures" -ge "$FAILURE_THRESHOLD" ]; then
    should_advise=true
    reason="${agent_type} failed ${agent_failures}x with ${current_model}"
  elif [ "$consecutive_failures" -ge "$CONSECUTIVE_THRESHOLD" ]; then
    should_advise=true
    reason="${consecutive_failures} consecutive failures"
  fi

  if [ "$should_advise" = true ] && fresh "esc:${agent_type}:${current_model}->${next_model}"; then
    add ""
    add "--- [Model Escalation Advisory] ---"
    add "  Agent type: ${agent_type}"
    add "  Current model: ${current_model}"
    add "  ⚡ Recommended: Escalate to ${next_model}"
    add "  Cost impact: ${cost_multiplier} per task"
    add "  Reason: ${reason}"
    add "------------------------------------"
  fi
fi

# De-escalation check
if [ "${OMCUSTOM_MODEL_DEESCALATION:-}" = "on" ] && [ "$current_model" != "haiku" ] && [ "$current_model" != "inherit" ] && [ "$current_model" != "" ]; then
  # Same `grep -c` hygiene as above (#1656 E).
  recent_successes=$(tail -${COOLDOWN} "$OUTCOME_FILE" 2>/dev/null | grep -c '"outcome":"success"' 2>/dev/null || true)
  recent_successes=${recent_successes:-0}

  if [ "$recent_successes" -ge "$COOLDOWN" ]; then
    lower_model=""
    # Same enum constraint as the escalation case above: bare aliases only.
    case "$current_model" in
      opus) lower_model="sonnet" ;;
      sonnet) lower_model="haiku" ;;
    esac

    if [ -n "$lower_model" ] && fresh "deesc:${current_model}->${lower_model}"; then
      add ""
      add "--- [Model De-escalation Advisory] ---"
      add "  ↓ Consider: ${current_model} → ${lower_model}"
      add "  ${recent_successes} consecutive successes"
      add "--------------------------------------"
    fi
  fi
fi

# Emit advisory to the model (#1885); silent when nothing to advise.
if [ -n "$ctx" ]; then
  jq -cn --arg ctx "$ctx" '{hookSpecificOutput:{hookEventName:"PreToolUse",additionalContext:$ctx}}'
fi
exit 0
