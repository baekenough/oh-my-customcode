#!/bin/bash
set -euo pipefail

# Dependency check: exit silently if jq not available
command -v jq >/dev/null 2>&1 || exit 0

# Agent Teams Advisor Hook
# Trigger: PreToolUse, tool == "Task" || tool == "Agent"
# Purpose: Track Agent/Task tool usage count per session and warn when Agent Teams may be more appropriate
# Protocol: stdin JSON -> process -> exit 0 always (advisory only)
# Once per session (#1885): each distinct advisory key is shown at most once, claimed atomically via a
# per-key marker dir under ${OMCUSTOM_STATE_DIR:-/tmp}/.claude-teams-advisory-shown-${PPID}.d/
# (parallel-hook safe). That marker dir is used only when state_dir_ok accepts it (#2040); otherwise
# the advisory is emitted (fail open).
# Channel (#1885): #1775 probe B (CC 2.1.310, `claude -p`, haiku, one PreToolUse Bash hook run) measured that
#   exit-0 stderr did not reach the model; other events, modes and versions were not measured (#1775 comment 6405197553);
#   the advisory is delivered as stdout JSON hookSpecificOutput.additionalContext. No stdin passthrough.

input=$(cat)

# Guard: non-object stdin (non-JSON / JSON array / empty) — swallow and exit 0.
# Hooks must never crash (R021); jq parse errors would otherwise abort under `set -e`. (#1650)
printf '%s' "$input" | jq -e 'type=="object"' >/dev/null 2>&1 || exit 0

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

# Skip unless Agent Teams is CONFIRMED active.
# session-env-check.sh writes one of: disabled | env-set | enabled (#1588).
#   `env-set` = the env var is set but TeamCreate presence is UNVERIFIED — R018 is dormant,
#              so recommending TeamCreate here would be unactionable advice.
# The `!= "enabled"` test below therefore deliberately skips on `env-set`; only the measured
# OMCUSTOM_AGENT_TEAMS_VERIFIED=1 path re-enables this advisor.
# State files count only when they are this uid's own regular files (#2021); anything else reads
# as absent.
ENV_STATUS="${OMCUSTOM_STATE_DIR:-/tmp}/.claude-env-status-${PPID}"
if state_ok "$ENV_STATUS"; then
  env_status_text=$(state_read "$ENV_STATUS") || env_status_text=''
  teams_status=$(printf '%s\n' "$env_status_text" | grep "agent_teams=" 2>/dev/null | cut -d= -f2 || echo "unknown")
  if [ "$teams_status" != "enabled" ]; then
    exit 0
  fi
fi

# Batch context detection: check for workflow or release-plan state
BATCH_ISSUES=0
# Use wildcard to match any workflow name: /tmp/.claude-workflow-*-${PPID}.json. The first name in
# glob order that is this uid's own regular file wins, so a planted name sorting first is skipped.
WORKFLOW_FILE=""
for f in "${OMCUSTOM_STATE_DIR:-/tmp}"/.claude-workflow-*-"${PPID}".json; do
  if state_ok "$f"; then WORKFLOW_FILE=$f; break; fi
done
if [ -n "$WORKFLOW_FILE" ]; then
  workflow_json=$(state_read "$WORKFLOW_FILE") || workflow_json=''
  BATCH_ISSUES=$(printf '%s\n' "$workflow_json" | jq -r '.issue_count // 0' 2>/dev/null || echo 0)
  # Sanitize before arithmetic: non-numeric/over-long -> 0; 10# avoids base-8 errors on leading zeros.
  case "$BATCH_ISSUES" in ''|*[!0-9]*|??????????*) BATCH_ISSUES=0 ;; esac
  BATCH_ISSUES=$((10#$BATCH_ISSUES))
fi

# Also check release-plan context (existence only — if file exists, treat as batch)
RELEASE_PLAN="${OMCUSTOM_STATE_DIR:-/tmp}/.claude-release-plan-${PPID}"
if state_ok "$RELEASE_PLAN"; then
  if [ "$BATCH_ISSUES" -lt 3 ]; then
    BATCH_ISSUES=3
  fi
fi

# Extract task info from input
agent_type=$(printf '%s\n' "$input" | jq -r '.tool_input.subagent_type? // "unknown"')
prompt_preview=$(printf '%s\n' "$input" | jq -r '(.tool_input.description? // "") | tostring | .[0:60]')

# Session-scoped counter using parent PID as session identifier. task-outcome-recorder.sh reads
# the same file through the same expression (OMCUSTOM_TASK_COUNT_FILE, #2021).
COUNTER_FILE="${OMCUSTOM_TASK_COUNT_FILE:-${OMCUSTOM_STATE_DIR:-/tmp}/.claude-task-count-${PPID}}"

# Read and increment counter
if state_ok "$COUNTER_FILE"; then
  COUNT=$(state_read "$COUNTER_FILE") || COUNT=''
  case "$COUNT" in ''|*[!0-9]*|??????????*) COUNT=0 ;; esac
  COUNT=$((10#$COUNT))
  COUNT=$((COUNT + 1))
else
  COUNT=1
fi
state_write "$COUNTER_FILE" "$COUNT"

SHOWN_DIR="${OMCUSTOM_STATE_DIR:-/tmp}/.claude-teams-advisory-shown-${PPID}.d"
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

# Warn when batch context detected (even on first call) or from 2nd call onward
ctx=""
if [ "$BATCH_ISSUES" -ge 3 ] && [ "$COUNT" -eq 1 ] && fresh "batch:${BATCH_ISSUES}"; then
  ctx="
--- [R018 Advisor] Batch context detected (${BATCH_ISSUES} issues) ---
  RECOMMENDATION: Use Agent Teams (TeamCreate) for this batch.
  Current: Agent(${agent_type}) -- ${prompt_preview}
-----------------------------------------------------------"
elif [ "$COUNT" -ge 2 ] && fresh "repeat"; then
  ctx="
--- [R018 Advisor] Agent/Task tool call #${COUNT} in this session ---
  WARNING: Multiple Task calls detected. Consider Agent Teams if:
    * 3+ agents needed for this work
    * Review -> fix -> re-review cycle exists
    * Agents need shared state or coordination
  Current: Agent(${agent_type}) -- ${prompt_preview}
-----------------------------------------------------------"
fi

# Advisory only, never blocks: emit additionalContext when there is something to say
if [ -n "$ctx" ]; then
  jq -cn --arg ctx "$ctx" '{hookSpecificOutput:{hookEventName:"PreToolUse",additionalContext:$ctx}}'
fi
exit 0
