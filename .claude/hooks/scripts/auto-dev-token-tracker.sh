#!/usr/bin/env bash
set -euo pipefail

# auto-dev Token Spend Tracker (Issue #1057, Option 1)
# Trigger: PostToolUse on Agent/Task during auto-dev pipeline
# Purpose: Estimate token spend per phase from byte counts (÷4 heuristic)
# Protocol: stdin JSON -> log -> stdout pass-through, exit 0 always
# Gate: only logs when ${OMCUSTOM_STATE_DIR:-/tmp}/.claude-pipeline-auto-dev-${PPID}.json is usable (#2021)

# Always pass through input no matter what
input=$(cat)
trap 'printf "%s\n" "$input"' EXIT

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

# Gate: only active during auto-dev pipeline (OMCUSTOM_STATE_DIR replaces /tmp; a refused
# path counts as absent, #2021)
PIPELINE_STATE="${OMCUSTOM_STATE_DIR:-/tmp}/.claude-pipeline-auto-dev-${PPID}.json"
state_ok "$PIPELINE_STATE" || exit 0

# Dependency check
command -v jq >/dev/null 2>&1 || exit 0

# Default name kept (read by auto-dev-token-summary.sh with the same expression)
LOG_FILE="${OMCUSTOM_STATE_DIR:-/tmp}/auto-dev-spend-${PPID}.json"

# Extract fields (PostToolUse Agent shape)
agent_type=$(printf '%s\n' "$input" | jq -r '.tool_input.subagent_type // "unknown"' 2>/dev/null || echo "unknown")
description=$(printf '%s\n' "$input" | jq -r '.tool_input.description // ""' 2>/dev/null || echo "")
prompt_text=$(printf '%s\n' "$input" | jq -r '.tool_input.prompt // ""' 2>/dev/null || echo "")
# PostToolUse carries "tool_response", not "tool_output" (#1775; probe: CC 2.1.310,
# "claude -p", one run, haiku). Measured async Agent launch shape: object {agentId,
# canContinueAgent, canReadOutputFile, description, isAsync, outputFile, prompt,
# resolvedModel, status:"async_launched"} - it has NO subagent result text, so the
# tokens_out estimate is 0 for async launches. A synchronous Agent result shape was
# NOT measured [가설]; a string tool_response or an object .stdout/.output string is
# used when present, then the legacy .tool_output fallback.
output_text=$(printf '%s\n' "$input" | jq -r '
  (.tool_response) as $r
  | if ($r | type) == "string" then $r
    elif ($r | type) == "object" and (($r.stdout // $r.output | type) == "string") then ($r.stdout // $r.output)
    else (.tool_output.output // .tool_output // "") end' 2>/dev/null || echo "")

# Derive phase from pipeline state (current_phase) or fallback to description prefix
phase=$(jq -r '.current_phase // .phase // "unknown"' "$PIPELINE_STATE" 2>/dev/null || echo "unknown")
if [ "$phase" = "unknown" ] || [ "$phase" = "null" ]; then
  # Fallback: extract [N] prefix or first word from description
  phase=$(echo "$description" | grep -oE '^\[[0-9]+\][^|]*' | head -c 40 || true)
  [ -z "$phase" ] && phase=$(echo "$description" | head -c 30)
  [ -z "$phase" ] && phase="unknown"
fi

# Byte counts -> token estimate (÷4 heuristic)
in_bytes=$(printf '%s' "$prompt_text" | wc -c | tr -d ' ')
out_bytes=$(printf '%s' "$output_text" | wc -c | tr -d ' ')
tokens_in=$((in_bytes / 4))
tokens_out=$((out_bytes / 4))

ts=$(date -u +%Y-%m-%dT%H:%M:%SZ)

# Append JSONL entry
entry=$(jq -n -c \
  --arg ts "$ts" \
  --arg phase "$phase" \
  --arg agent "$agent_type" \
  --argjson tin "$tokens_in" \
  --argjson tout "$tokens_out" \
  '{ts: $ts, phase: $phase, agent: $agent, tokens_in: $tin, tokens_out: $tout}' 2>/dev/null) || exit 0

state_append "$LOG_FILE" "$entry" 2>/dev/null || true

exit 0
