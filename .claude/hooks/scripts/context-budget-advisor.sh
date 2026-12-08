#!/bin/bash
set -euo pipefail
HOOK_START=$(date +%s%N 2>/dev/null || echo 0)

# Dependency check: exit silently if jq not available
command -v jq >/dev/null 2>&1 || exit 0

# Context Budget Advisor Hook
# Trigger: PostToolUse (Edit/Write/Agent/Task/Read/Glob/Grep/Bash)
# Purpose: Monitor context usage and advise ecomode activation based on task type
# Protocol: stdin JSON -> stdout pass-through; exit 2 once per session when the
#           task-type threshold is first reached (continueOnBlock feedback), else exit 0

input=$(cat)

# Read context info from status file if available
STATUS_FILE="${OMCUSTOM_STATE_DIR:-/tmp}/.claude-env-status-${PPID}"
# OMCUSTOM_CONTEXT_BUDGET_FILE overrides the state path (tests; precedent #1800
# OMCUSTOM_STUCK_HISTORY_FILE). Under the override the block marker and the perf log
# live next to it, so nothing under the shared /tmp/.claude-* names is touched.
# Without it, OMCUSTOM_STATE_DIR replaces /tmp for all three (#2021).
if [ -n "${OMCUSTOM_CONTEXT_BUDGET_FILE:-}" ]; then
  BUDGET_FILE="$OMCUSTOM_CONTEXT_BUDGET_FILE"
  BLOCK_FILE="${BUDGET_FILE}.blocked"
  PERF_LOG="${BUDGET_FILE}.perf.log"
else
  BUDGET_FILE="${OMCUSTOM_STATE_DIR:-/tmp}/.claude-context-budget-${PPID}"
  BLOCK_FILE="${OMCUSTOM_STATE_DIR:-/tmp}/.claude-budget-blocked-${PPID}"
  PERF_LOG="${OMCUSTOM_STATE_DIR:-/tmp}/.claude-hook-perf-${PPID}.log"
fi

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

# Read current counts (#2009). The state file is DATA, never code: no `source`
# (a predictable /tmp path can be pre-created by another user, and a torn concurrent
# write once left a bare `5` line that ran as a command and exited 127 forever).
# Only allow-listed keys are read; each value is validated BEFORE any arithmetic
# (empty, non-digit or 10+ chars -> 0), then normalised base-10 (`08` -> 8).
# Only a readable file that state_ok accepts is read (#2021); anything else keeps the defaults.
tool_count=0
write_count=0
read_count=0
agent_count=0
if state_ok "$BUDGET_FILE" && [ -r "$BUDGET_FILE" ]; then
  while IFS='=' read -r k v || [ -n "$k" ]; do
    case "$v" in ''|*[!0-9]*|??????????*) v=0 ;; esac
    v=$((10#$v))
    case "$k" in
      tool_count) tool_count=$v ;;
      write_count) write_count=$v ;;
      read_count) read_count=$v ;;
      agent_count) agent_count=$v ;;
    esac
  done < "$BUDGET_FILE" 2>/dev/null || true
fi

# Determine tool type from input
TOOL=$(printf '%s\n' "$input" | jq -r '.tool_name // ""' 2>/dev/null || echo "")
tool_count=$((tool_count + 1))

case "$TOOL" in
  Write|Edit)
    write_count=$((write_count + 1))
    ;;
  Read|Glob|Grep)
    read_count=$((read_count + 1))
    ;;
  Task|Agent)
    agent_count=$((agent_count + 1))
    ;;
esac

# Infer task type based on tool usage pattern
if [ "$agent_count" -ge 4 ]; then
  task_type="research"
elif [ "$write_count" -gt "$read_count" ] && [ "$write_count" -ge 5 ]; then
  task_type="implementation"
elif [ "$read_count" -gt "$write_count" ] && [ "$read_count" -ge 10 ]; then
  task_type="review"
else
  task_type="general"
fi

# Update budget file atomically (#2009): a per-instance mktemp sibling, then mv -f, so
# concurrent PostToolUse instances never interleave bytes in one file. A concurrent
# instance may still lose an increment (last rename wins) — acceptable for an advisory
# counter. A directory at the path is left alone (mv would move the temp INTO it).
# Write failures are benign: remove our own temp and continue.
if [ ! -d "$BUDGET_FILE" ]; then
  budget_tmp=$(mktemp "${BUDGET_FILE}.XXXXXX" 2>/dev/null) || budget_tmp=""
  if [ -n "$budget_tmp" ]; then
    if ! {
      printf 'task_type=%s\ntool_count=%s\nwrite_count=%s\nread_count=%s\nagent_count=%s\n' \
        "$task_type" "$tool_count" "$write_count" "$read_count" "$agent_count" > "$budget_tmp" &&
        mv -f "$budget_tmp" "$BUDGET_FILE"
    } 2>/dev/null; then
      rm -f "$budget_tmp" 2>/dev/null || true
    fi
  fi
fi

# Determine threshold for current task type
case "$task_type" in
  research)      THRESHOLD=40 ;;
  implementation) THRESHOLD=50 ;;
  review)        THRESHOLD=60 ;;
  management)    THRESHOLD=70 ;;
  *)             THRESHOLD=80 ;;
esac

# Emit advisory at milestones (every 25 tool calls)
if [ "$tool_count" -gt 0 ] && [ $((tool_count % 25)) -eq 0 ]; then
  echo "[Context Budget] Task: ${task_type} | Threshold: ${THRESHOLD}% | Tools used: ${tool_count}" >&2
  if [ "$tool_count" -ge 75 ]; then
    echo "[Context Budget] ⚠ High tool usage — consider /compact or ecomode" >&2
  fi
fi

# continueOnBlock: emit conversation feedback when task-type threshold is reached (once per session).
# The marker is claimed with an atomic mkdir, so only one concurrent instance exits 2. mkdir never
# opens or follows an existing node: a planted FIFO, /dev/null symlink or dangling symlink just
# fails the claim (#2009 r1 M1; a noclobber redirect opened a FIFO and hung).
if [ "$tool_count" -ge "$THRESHOLD" ] && mkdir "$BLOCK_FILE" 2>/dev/null; then
  echo "[Context Budget] Threshold ${THRESHOLD}% reached for ${task_type} task — activate ecomode (R013)" >&2
  HOOK_END=$(date +%s%N 2>/dev/null || echo 0)
  if [ "$HOOK_START" != "0" ] && [ "$HOOK_END" != "0" ]; then
    HOOK_MS=$(( (HOOK_END - HOOK_START) / 1000000 ))
    state_append "$PERF_LOG" "[Hook Perf] $(basename "$0"): ${HOOK_MS}ms" || true
  fi
  printf '%s\n' "$input"
  exit 2
fi

# R010 compliance heartbeat (every 50 tool calls)
if [ "$tool_count" -gt 0 ] && [ $((tool_count % 50)) -eq 0 ]; then
  echo "[Compliance] R007: Agent ID required | R008: Tool ID required | R010: Delegate writes" >&2
  VIOLATION_FILE="${OMCUSTOM_STATE_DIR:-/tmp}/.claude-r010-violations-${PPID}"
  if [ -f "$VIOLATION_FILE" ]; then
    v_count=$(state_count_lines "$VIOLATION_FILE")
    if [ "$v_count" -gt 0 ]; then
      echo "[Compliance] R010 violations this session: ${v_count}" >&2
    fi
  fi
fi

# Pass through
printf '%s\n' "$input"
HOOK_END=$(date +%s%N 2>/dev/null || echo 0)
if [ "$HOOK_START" != "0" ] && [ "$HOOK_END" != "0" ]; then
  HOOK_MS=$(( (HOOK_END - HOOK_START) / 1000000 ))
  state_append "$PERF_LOG" "[Hook Perf] $(basename "$0"): ${HOOK_MS}ms" || true
fi
exit 0
