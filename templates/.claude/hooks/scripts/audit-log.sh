#!/bin/bash
# Audit Log Hook — Append-only JSONL persistence
# Trigger: PostToolUse on Edit, Write, Bash, Agent
# Purpose: Persistent audit trail for security and compliance
# Protocol: stdin JSON -> log entry -> stdout pass-through
# Always exits 0 (advisory only)

set -euo pipefail
HOOK_START=$(date +%s%N 2>/dev/null || echo 0)

# Dependency check: exit silently if jq not available
command -v jq >/dev/null 2>&1 || exit 0

input=$(cat)

# Guard: non-object stdin (non-JSON / JSON array / empty) — swallow and exit 0.
# Hooks must never crash (R021); jq parse errors would otherwise abort under `set -e`. (#1650)
printf '%s' "$input" | jq -e 'type=="object"' >/dev/null 2>&1 || exit 0

# Extract fields from hook input
tool_name=$(printf '%s\n' "$input" | jq -r '.tool_name // "unknown"')
file_path=$(printf '%s\n' "$input" | jq -r '.tool_input.file_path? // .tool_input.command? // ""' | head -c 200)
# Agent identity and model. PostToolUse has NO top-level `model` at all, and its
# top-level `agent_type` is present only when the hook fires from inside a subagent
# (CC 2.1.259 schema: "Present when the hook fires from within a subagent") — so on
# the main thread both reads resolved to "unknown" on every single entry.
# Measured replacements (#1656 C): the Agent tool's result object carries
# `resolvedModel` (892 occurrences in this project's transcript corpus, e.g.
# "claude-sonnet-5" / "claude-opus-5[1m]") and, on the synchronous shape, `agentType`;
# the spawn arguments carry `subagent_type`.
# `?` keeps a scalar-shaped tool_input/tool_response from aborting under `set -euo pipefail`.
agent_type=$(printf '%s\n' "$input" | jq -r '
  (.agent_type?
    // .tool_input?.subagent_type?
    // .tool_response?.agentType?
    // "unknown") | tostring
' 2>/dev/null) || agent_type="unknown"
model=$(printf '%s\n' "$input" | jq -r '
  (.model?
    // .tool_response?.resolvedModel?
    // "unknown") | tostring
' 2>/dev/null) || model="unknown"
# Outcome signal. PostToolUse carries the result under `tool_response`, not
# `tool_output` (measured 2026-09-03: 1764/1764 PostToolUse payloads had
# `tool_response`, 0/1764 had `tool_output`), so the old `.tool_output.is_error`
# read was always absent and every entry was logged as outcome=success.
# Failure signals read below: `.tool_response.is_error` (generic) and
# `.tool_response.interrupted`. The latter is present on every Bash response but
# was never observed true in this corpus (0/1555), so it is defensive coverage —
# not a signal measured to fire.
# jq's `//` treats both null and false as absent, so this chain is an OR:
# the result is true iff at least one signal is true.
is_error=$(printf '%s\n' "$input" | jq -r '
  (.tool_response?.is_error?
    // .tool_response?.interrupted?
    // .tool_output?.is_error?
    // false) | tostring
' 2>/dev/null) || is_error="false"
timestamp=$(date -u +%Y-%m-%dT%H:%M:%SZ)

# Determine outcome
if [ "$is_error" = "true" ]; then
  outcome="error"
else
  outcome="success"
fi

# Audit log location
AUDIT_LOG="${HOME}/.claude/audit.jsonl"

# Ensure directory exists
mkdir -p "$(dirname "$AUDIT_LOG")"

# Write audit entry (append-only JSONL)
jq -cn \
  --arg ts "$timestamp" \
  --arg tool "$tool_name" \
  --arg path "$file_path" \
  --arg agent "$agent_type" \
  --arg model "$model" \
  --arg outcome "$outcome" \
  --arg ppid "${PPID}" \
  '{timestamp: $ts, tool: $tool, path: $path, agent_type: $agent, model: $model, outcome: $outcome, session_ppid: $ppid}' \
  >> "$AUDIT_LOG" 2>/dev/null || true

# Daily rotation check (rotate if > 10MB)
if [ -f "$AUDIT_LOG" ]; then
  file_size=$(stat -f%z "$AUDIT_LOG" 2>/dev/null || stat -c%s "$AUDIT_LOG" 2>/dev/null || echo "0")
  if [ "$file_size" -gt 10485760 ]; then
    mv "$AUDIT_LOG" "${AUDIT_LOG}.$(date -u +%Y%m%d%H%M%S)" 2>/dev/null || true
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

# Perf log (#2021): OMCUSTOM_STATE_DIR in place of /tmp; written only through state_append.
PERF_LOG="${OMCUSTOM_STATE_DIR:-/tmp}/.claude-hook-perf-${PPID}.log"

# Pass through
printf '%s\n' "$input"
HOOK_END=$(date +%s%N 2>/dev/null || echo 0)
if [ "$HOOK_START" != "0" ] && [ "$HOOK_END" != "0" ]; then
  HOOK_MS=$(( (HOOK_END - HOOK_START) / 1000000 ))
  state_append "$PERF_LOG" "[Hook Perf] $(basename "$0"): ${HOOK_MS}ms" || true
fi
exit 0
