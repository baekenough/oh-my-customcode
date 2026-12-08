#!/bin/bash
set -euo pipefail

# Consecutive-Completion Guard (file name kept for hook wiring)
# Trigger: SubagentStop
# Purpose: Count consecutive subagent completions and emit an advisory from the 4th consecutive completion on
# Protocol: stdin JSON -> count check -> stdout pass-through, the only explicit exit is exit 0 (R021);
#           a corrupt counter file reads as 0 (#2009), it is never evaluated as arithmetic

input=$(cat)

# OMCUSTOM_LOOP_COUNT_FILE overrides the counter path (tests; precedent #1800).
count_file="${OMCUSTOM_LOOP_COUNT_FILE:-${OMCUSTOM_STATE_DIR:-/tmp}/.claude-loop-count-${PPID}}"

# Atomic counter write (#2009): per-instance mktemp sibling + mv -f, never `>` to the
# predictable path. Failures are benign: remove our own temp and continue.
write_count() {
  local tmp
  # A directory (or a symlink to one) at the path would receive the temp via mv: skip.
  [ -d "$count_file" ] && return 0
  tmp=$(mktemp "${count_file}.XXXXXX" 2>/dev/null) || return 0
  if ! { printf '%s\n' "$1" > "$tmp" && mv -f "$tmp" "$count_file"; } 2>/dev/null; then
    rm -f "$tmp" 2>/dev/null || true
  fi
  return 0
}

# Reset counter if >60s idle since the LAST update (window chains per completion)
idle_reset=false
if [ -f "$count_file" ]; then
  last_mod=$(stat -c%Y "$count_file" 2>/dev/null || stat -f%m "$count_file" 2>/dev/null || echo 0)
  now=$(date +%s)
  if [ $((now - last_mod)) -gt 60 ]; then
    idle_reset=true
  fi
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

# Increment counter. The file text is validated BEFORE any arithmetic: bash evaluates
# text such as `a[$(cmd)]` inside $((...)) and runs the command substitution (#2009).
# Only a file state_ok accepts is read (#2021: a symlink, hard link, FIFO, directory or another
# user's file is never opened and counts as 0), and only its first 16 characters are used (bytes,
# for digits and newlines): a valid counter has at most 9 digits. Trailing newlines of that prefix
# are dropped, as the former `$(head -c 16 …)` did.
count=0
if [ "$idle_reset" = false ] && state_ok "$count_file"; then
  v=$(state_read "$count_file") || v=''
  v=${v:0:16}
  while [ "${v%$'\n'}" != "$v" ]; do v=${v%$'\n'}; done
  count=$v
fi
case "$count" in ''|*[!0-9]*|??????????*) count=0 ;; esac
count=$((10#$count))
count=$((count + 1))
write_count "$count"

# Advisory from the 4th consecutive completion (each within 60s of the previous)
if [ "$count" -ge 4 ]; then
  echo '[ConsecutiveCompletions] ADVISORY: 4+ consecutive subagent completions, each within 60s of the previous (advisory only; nothing is paused).' >&2
fi

printf '%s\n' "$input"
exit 0
