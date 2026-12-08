#!/bin/bash
set -euo pipefail

# Agent Start Recorder
# Trigger: SubagentStart
# Purpose: Record agent spawn time for stall detection duration calculations
# Protocol: stdin JSON -> record start time -> stdout pass-through, exit 0 always (R021 advisory)

command -v jq >/dev/null 2>&1 || { cat; exit 0; }

input=$(cat)

# Guard: non-object stdin (non-JSON / JSON array / empty) — swallow and exit 0.
# Hooks must never crash (R021); jq parse errors would otherwise abort under `set -e`. (#1650)
printf '%s' "$input" | jq -e 'type=="object"' >/dev/null 2>&1 || exit 0

agent_type=$(printf '%s\n' "$input" | jq -r '.agent_type // "unknown"')
model=$(printf '%s\n' "$input" | jq -r '.model // "inherit"')
description=$(printf '%s\n' "$input" | jq -r '.description // ""' | head -c 80)

# Path precedence (#2021): OMCUSTOM_AGENT_STARTS_FILE, else OMCUSTOM_STATE_DIR in place of /tmp
# (tests; precedent #1800). The readers use the same expression.
AGENT_START_FILE="${OMCUSTOM_AGENT_STARTS_FILE:-${OMCUSTOM_STATE_DIR:-/tmp}/.claude-agent-starts-${PPID}}"

timestamp=$(date +%s)

entry=$(jq -cn \
  --arg ts "$timestamp" \
  --arg agent "$agent_type" \
  --arg model "$model" \
  --arg desc "$description" \
  '{start_epoch: $ts, agent_type: $agent, model: $model, description: $desc}')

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

# Append the record (#2009 H1, #2021): a planted symlink, hard link, FIFO or directory is
# skipped silently; a missing parent directory fails the hook as an unguarded append did (#1800).
state_append "$AGENT_START_FILE" "$entry"

# Ring buffer: 50 max. Per-instance mktemp sibling + mv -f (#2009), never a shared
# fixed `.tmp` name; failures are benign (own temp removed). A refused file counts 0
# lines (#2021), so it is never trimmed (tail never opens it).
if [ -f "$AGENT_START_FILE" ]; then
  line_count=$(state_count_lines "$AGENT_START_FILE")
  if [ "$line_count" -gt 50 ]; then
    ring_tmp=$(mktemp "${AGENT_START_FILE}.XXXXXX" 2>/dev/null) || ring_tmp=""
    if [ -n "$ring_tmp" ]; then
      if ! { tail -50 "$AGENT_START_FILE" > "$ring_tmp" && mv -f "$ring_tmp" "$AGENT_START_FILE"; } 2>/dev/null; then
        rm -f "$ring_tmp" 2>/dev/null || true
      fi
    fi
  fi
fi

printf '%s\n' "$input"
exit 0
