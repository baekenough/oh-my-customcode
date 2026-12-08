#!/bin/bash
# PreCompact hook: serialize active task state before context compaction
# Pairs with PostCompact prompt that restores this state

STATE_FILE="${OMCUSTOM_STATE_DIR:-/tmp}/.claude-task-state-$PPID.json"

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

# Every state file below is read only when it is this uid's own regular file (#2021); anything
# else reads as absent. Each path uses the same expression as its writer.
collect_state() {
  local pipeline_state=""
  local autonomous=""
  local dev_stage=""
  local tool_count=""
  local loop_count=""
  local raw=""

  # Pipeline state (a planted name that sorts first is skipped)
  for f in "${OMCUSTOM_STATE_DIR:-/tmp}"/.claude-pipeline-*-$PPID.json; do
    if state_ok "$f"; then
      raw=$(state_read "$f") || raw=''
      pipeline_state=$(printf '%s\n' "$raw" | jq -c '.' 2>/dev/null) && break
    fi
  done

  # Autonomous mode
  state_ok "${OMCUSTOM_STATE_DIR:-/tmp}/.claude-autonomous-$PPID" && autonomous="true"

  # Dev stage (structured-dev-cycle)
  dev_stage=$(state_read "${OMCUSTOM_STATE_DIR:-/tmp}/.claude-dev-stage-$PPID") || dev_stage=''

  # Tool call counter (writer: strategic-compact-advisor.sh, same path expression)
  tool_count=$(state_read "${OMCUSTOM_COMPACT_COUNTER_FILE:-${OMCUSTOM_STATE_DIR:-/tmp}/claude-tool-count-$PPID}") || tool_count=''

  # Auto-continue loop count (writer: auto-continue-guard.sh)
  loop_count=$(state_read "${OMCUSTOM_LOOP_COUNT_FILE:-${OMCUSTOM_STATE_DIR:-/tmp}/.claude-loop-count-${PPID}}") || loop_count=''

  # Build JSON (keep under 500 bytes for context efficiency)
  jq -n \
    --arg ts "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --arg pipeline "$pipeline_state" \
    --arg auto "$autonomous" \
    --arg stage "$dev_stage" \
    --arg tools "$tool_count" \
    --arg loops "$loop_count" \
    '{
      captured_at: $ts,
      pipeline: (if $pipeline != "" then ($pipeline | fromjson? // null) else null end),
      autonomous_mode: ($auto == "true"),
      dev_stage: (if $stage != "" then $stage else null end),
      tool_calls: (if $tools != "" then ($tools | tonumber? // null) else null end),
      loop_count: (if $loops != "" then ($loops | tonumber? // null) else null end)
    } | del(.[] | nulls)'
}

state=$(collect_state 2>/dev/null)

if [ -n "$state" ] && [ "$state" != "{}" ]; then
  state_write "$STATE_FILE" "$state"
  echo "[PreCompact] Task state saved to $STATE_FILE" >&2
else
  echo "[PreCompact] No active task state to save" >&2
fi

cat
