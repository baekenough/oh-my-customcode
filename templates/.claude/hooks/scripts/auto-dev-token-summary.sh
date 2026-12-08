#!/usr/bin/env bash
set -euo pipefail

# auto-dev Token Spend Summary (Issue #1057, Option 1)
# Trigger: Stop event
# Purpose: Print phase-by-phase token spend table to stderr
# Protocol: stdin pass-through, stderr summary, exit 0 always

input=$(cat 2>/dev/null || true)
trap 'printf "%s" "$input"' EXIT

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

# Same path expression as the writer, auto-dev-token-tracker.sh; a refused path counts as
# absent (#2021).
LOG_FILE="${OMCUSTOM_STATE_DIR:-/tmp}/auto-dev-spend-${PPID}.json"
state_ok "$LOG_FILE" || exit 0
[ -s "$LOG_FILE" ] || exit 0

command -v jq >/dev/null 2>&1 || exit 0

# Aggregate per phase: sum tokens_in, tokens_out, count entries
summary=$(jq -s -r '
  group_by(.phase)
  | map({
      phase: .[0].phase,
      calls: length,
      tokens_in: (map(.tokens_in) | add),
      tokens_out: (map(.tokens_out) | add),
      total: (map(.tokens_in + .tokens_out) | add)
    })
  | sort_by(-.total)
' "$LOG_FILE" 2>/dev/null) || exit 0

[ -z "$summary" ] && exit 0
[ "$summary" = "[]" ] && exit 0

# Totals
totals=$(printf '%s\n' "$summary" | jq -r '
  {
    total_calls: (map(.calls) | add),
    total_in: (map(.tokens_in) | add),
    total_out: (map(.tokens_out) | add),
    grand: (map(.total) | add)
  }
')
total_calls=$(printf '%s\n' "$totals" | jq -r '.total_calls')
total_in=$(printf '%s\n' "$totals" | jq -r '.total_in')
total_out=$(printf '%s\n' "$totals" | jq -r '.total_out')
grand=$(printf '%s\n' "$totals" | jq -r '.grand')

{
  echo ""
  echo "=== [auto-dev Token Spend Summary] (Issue #1057, advisory) ==="
  echo "Source: $LOG_FILE  |  Heuristic: bytes ÷ 4"
  echo ""
  printf "| %-32s | %5s | %10s | %10s | %10s |\n" "Phase" "Calls" "Tokens In" "Tokens Out" "Total"
  printf "| %-32s | %5s | %10s | %10s | %10s |\n" "--------------------------------" "-----" "----------" "----------" "----------"
  printf '%s\n' "$summary" | jq -r '.[] | "\(.phase)\t\(.calls)\t\(.tokens_in)\t\(.tokens_out)\t\(.total)"' | \
    while IFS=$'\t' read -r phase calls tin tout tot; do
      phase_trunc=$(printf "%s" "$phase" | head -c 32)
      printf "| %-32s | %5s | %10s | %10s | %10s |\n" "$phase_trunc" "$calls" "$tin" "$tout" "$tot"
    done
  printf "| %-32s | %5s | %10s | %10s | %10s |\n" "TOTAL" "$total_calls" "$total_in" "$total_out" "$grand"
  echo ""
  echo "Note: Estimates only. For exact usage, integrate Anthropic API usage events (Option 2, separate issue)."
  echo "================================================================"
  echo ""
} >&2

exit 0
