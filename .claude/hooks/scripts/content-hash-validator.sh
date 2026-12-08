#!/bin/bash
# Content-Hash Validator — Detect stale file state for Edit operations
# Trigger: PostToolUse on Read/Edit/Write (stores or refreshes the hash), PreToolUse on Edit (validates)
# Purpose: Advisory warning when file content changed outside the model's own Read/Edit/Write
# Protocol (#1885, per event):
#   PostToolUse (Read|Edit|Write): store/refresh hash of .tool_input.file_path, stdin pass-through to stdout.
#   PreToolUse (Edit): validate; stdout is one JSON line (hookSpecificOutput.additionalContext) or nothing.
#     No stderr, no passthrough (#1775 probe B: exit-0 stderr did not reach the model in CC 2.1.310 `claude -p`, haiku, one PreToolUse Bash hook run; other events/modes/versions not measured).
#   Missing hook_event_name: Read and Write store, Edit VALIDATES (Edit was historically PreToolUse-only).
# Store: per-path atomic files in /tmp/.claude-content-hashes-${PPID}.d/<cksum of path>
#   (line 1 = hash, line 2 = path). Each entry is written to a unique temp file in the same dir, then
#   mv -f'd onto the entry, so parallel hook calls never share a read-modify-write file. No ring buffer:
#   the directory is session-scoped (PPID) and entries are tiny. Every state operation is wrapped so a
#   failure never aborts or leaks stderr.
# Known limitation: a file rewritten after its hash was stored (a parallel PostToolUse formatter hook such
#   as prettier/gofmt/ruff, or a Bash edit) can still trigger the warning on the next Edit.
# Always exits 0 (advisory only, never blocks)

set -uo pipefail

# Dependency check: exit silently if jq not available
command -v jq >/dev/null 2>&1 || exit 0

input=$(cat)

# Guard: non-object stdin (non-JSON / JSON array / empty) — swallow and exit 0.
# Hooks must never crash (R021). (#1650)
printf '%s' "$input" | jq -e 'type=="object"' >/dev/null 2>&1 || exit 0

# The store is used only when one lstat sees a directory owned by this uid, not world-writable,
# in an acceptable parent (state_dir_ok, #2021); otherwise both store and validate are skipped.
STORE_DIR="${OMCUSTOM_STATE_DIR:-/tmp}/.claude-content-hashes-${PPID}.d"

ctx=""
add() { if [ -z "$ctx" ]; then ctx="$1"; else ctx="${ctx}"$'\n'"$1"; fi; }

tool_name=$(printf '%s\n' "$input" | jq -r '.tool_name // "unknown"' 2>/dev/null || echo unknown)
event=$(printf '%s\n' "$input" | jq -r '.hook_event_name // ""' 2>/dev/null || echo "")
file_path=$(printf '%s\n' "$input" | jq -r '.tool_input.file_path? // ""' 2>/dev/null || echo "")

mode="other"
if [ "$event" = "PreToolUse" ]; then
  [ "$tool_name" = "Edit" ] && mode="validate"
elif [ "$event" = "" ]; then
  case "$tool_name" in
    Edit) mode="validate" ;;
    Read|Write) mode="store" ;;
  esac
else
  case "$tool_name" in Read|Edit|Write) mode="store" ;; esac
fi

file_hash() { md5 -q "$1" 2>/dev/null || md5sum "$1" 2>/dev/null | cut -d' ' -f1 || echo "unknown"; }
entry_for() { printf '%s' "$1" | cksum | cut -d' ' -f1; }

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

case "$mode" in
  "store")
    if [ -n "$file_path" ] && [ -f "$file_path" ]; then
      {
        content_hash=$(file_hash "$file_path")
        mkdir -p "$STORE_DIR"
        if state_dir_ok "$STORE_DIR"; then
          tmp=$(mktemp "$STORE_DIR/.tmp.XXXXXX")
          printf '%s\n%s\n' "$content_hash" "$file_path" > "$tmp"
          mv -f "$tmp" "$STORE_DIR/$(entry_for "$file_path")"
        fi
      } 2>/dev/null || true
    fi
    ;;

  "validate")
    if [ -n "$file_path" ] && [ -f "$file_path" ]; then
      entry="$STORE_DIR/$(entry_for "$file_path")"
      stored_hash=""
      stored_path=""
      if state_dir_ok "$STORE_DIR" && state_ok "$entry"; then
        entry_text=$(state_read "$entry") || entry_text=''
        { stored_hash=$(printf '%s\n' "$entry_text" | sed -n 1p); stored_path=$(printf '%s\n' "$entry_text" | sed -n 2p); } 2>/dev/null || true
      fi

      if [ -n "$stored_hash" ] && [ "$stored_hash" != "unknown" ] && [ "$stored_path" = "$file_path" ]; then
        current_hash=$(file_hash "$file_path")

        if [ "$current_hash" != "unknown" ] && [ "$stored_hash" != "$current_hash" ]; then
          add "[Content-Hash] WARNING: $(basename "$file_path") may have changed since last Read"
          add "[Content-Hash] Stored hash: ${stored_hash:0:8}... Current: ${current_hash:0:8}..."
          add "[Content-Hash] Advisory: re-read the file before editing if unsure"
        fi
      fi
    fi
    ;;
esac

if [ "$mode" = "validate" ]; then
  # Emit advisory to the model (#1885); silent when nothing to advise.
  if [ -n "$ctx" ]; then
    jq -cn --arg ctx "$ctx" '{hookSpecificOutput:{hookEventName:"PreToolUse",additionalContext:$ctx}}'
  fi
else
  # PostToolUse paths and others: unchanged pass-through
  printf '%s\n' "$input"
fi
exit 0
