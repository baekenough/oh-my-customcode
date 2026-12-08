#!/bin/bash
set -euo pipefail

# StrategicCompact counter (#2040; replaces the former inline command in hooks.json)
# Trigger: PreToolUse, matcher `tool == "Edit" || tool == "Write"`
#          (group description "Suggest manual compaction at logical intervals")
# Purpose: count Edit/Write calls and, when the count reaches COMPACT_THRESHOLD (default 50)
#          and every 25 calls after it, give the model a /compact reminder
# Protocol: stdout is one JSON line {"hookSpecificOutput":{"hookEventName":"PreToolUse",
#           "additionalContext":...}} at those counts and nothing otherwise; stdin is read and
#           discarded (no passthrough); the reminder is not written to stderr, which the model
#           does not see for a PreToolUse hook that exits 0 (#1775 probe B, CC 2.1.310; #2053);
#           SIGPIPE is ignored so a reader that closes early still ends in exit 0; the only
#           explicit exit is exit 0 (R021); no jq
# State: the counter is read and written only through the omcustom-state-io block below; a path
#        that state_ok refuses reads as 0. Reader: task-state-precompact.sh (same path expression).

# OMCUSTOM_COMPACT_COUNTER_FILE overrides the counter path (tests; precedent #1800).
COUNTER_FILE="${OMCUSTOM_COMPACT_COUNTER_FILE:-${OMCUSTOM_STATE_DIR:-/tmp}/claude-tool-count-${PPID}}"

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

THRESHOLD=${COMPACT_THRESHOLD:-50}
case "$THRESHOLD" in ''|*[!0-9]*|??????????*) THRESHOLD=50 ;; esac
THRESHOLD=${THRESHOLD#"${THRESHOLD%%[!0]*}"}; THRESHOLD=${THRESHOLD:-0}

# The file text is validated BEFORE any arithmetic (#2009). Only a file state_ok accepts is read
# (a symlink, hard link, FIFO, directory or another user's file counts as 0), and only its first
# 16 characters are used: a valid counter has at most 9 digits. Trailing newlines of that prefix
# are dropped, as the former `$(head -c 16 …)` did.
v=$(state_read "$COUNTER_FILE") || v=''
v=${v:0:16}
while [ "${v%$'\n'}" != "$v" ]; do v=${v%$'\n'}; done
COUNT=$v
case "$COUNT" in ''|*[!0-9]*|??????????*) COUNT=0 ;; esac
COUNT=$((10#$COUNT + 1))
state_write "$COUNTER_FILE" "$COUNT"

# A reader that closes stdout early must not turn the exit into 141 (SIGPIPE).
trap '' PIPE
# COUNT and THRESHOLD hold decimal digits only (validated above), so the JSON needs no escaping
# and no jq; a failed write still ends in exit 0.
emit() { printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"%s"}}\n' "$1" 2>/dev/null || true; }
if [ "$COUNT" -eq "$THRESHOLD" ]; then
  emit "[StrategicCompact] Reached $THRESHOLD tool calls. Consider /compact if at a logical breakpoint"
elif [ "$COUNT" -gt "$THRESHOLD" ] && [ $(((COUNT - THRESHOLD) % 25)) -eq 0 ]; then
  emit "[StrategicCompact] $COUNT tool calls - /compact reminder"
fi

# Read and discard stdin instead of passing it through (#2053).
command cat > /dev/null 2>&1 || true
exit 0
