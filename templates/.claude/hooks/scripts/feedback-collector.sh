#!/usr/bin/env bash
# feedback-collector.sh — Auto-extract failure patterns from session outcomes
# Advisory-only: always exits 0, never blocks session end

set -euo pipefail

# Pass through stdin (Stop hook protocol)
input=$(cat)

# Dependencies check
command -v jq >/dev/null 2>&1 || { printf '%s\n' "$input"; exit 0; }
command -v sqlite3 >/dev/null 2>&1 || { printf '%s\n' "$input"; exit 0; }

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

# PID scoping. Same path expression as the writer, task-outcome-recorder.sh (#2021): a refused
# path counts as absent.
OUTCOMES_FILE="${OMCUSTOM_TASK_OUTCOMES_FILE:-${OMCUSTOM_STATE_DIR:-/tmp}/.claude-task-outcomes-${PPID}}"
state_ok "$OUTCOMES_FILE" || { printf '%s\n' "$input"; exit 0; }

# DB path
DB_PATH="${HOME}/.config/oh-my-customcode/eval-core.sqlite"
[ -f "$DB_PATH" ] || { printf '%s\n' "$input"; exit 0; }

# Log file for error diagnostics (OMCUSTOM_STATE_DIR replaces /tmp; written only through
# state_append, #2021)
LOG_FILE="${OMCUSTOM_STATE_DIR:-/tmp}/.claude-feedback-collector-${PPID}.log"

# SQL injection safety: escape single quotes
# The quote is held in a variable: `${1//\'/\'\'}` keeps the backslashes under bash 3.2 (measured: the INSERT
# then fails with 'unrecognized token "\"'), while bash 5 drops them.
_sql_escape() { local q="'"; printf '%s' "${1//$q/$q$q}"; }

# Count failures per agent type. No associative arrays: `declare -A` needs bash 4, and this hook
# runs under whatever `bash` is first on PATH (bash 3.2 on macOS fails with rc=2 on `declare -A`).
# One jq pass emits "<agent_type><TAB><0|1>" per valid record (malformed lines are skipped); awk
# aggregates and keeps only agent types with 3+ failures.
STATS=$(jq -R -r 'fromjson? | select(type=="object") | select((.agent_type // "") != "") | [.agent_type, (if .outcome == "failure" then 1 else 0 end)] | @tsv' "$OUTCOMES_FILE" 2>/dev/null \
  | awk -F'\t' '{ t[$1]++; f[$1] += $2 } END { for (a in t) if (f[a] >= 3) printf "%s\t%d\t%d\n", a, f[a], t[a] }') || {
  # Under pipefail a jq/awk failure would otherwise drop every stat silently; record it (log file only).
  state_append "$LOG_FILE" "[feedback-collector] stats aggregation failed (jq/awk); no failure patterns evaluated" 2>/dev/null || true
  STATS=""
}

# Detect repeated failure agents (3+ failures)
TIMESTAMP=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
INSERTED=0

while IFS=$'\t' read -r agent_type count total; do
  [ -z "$agent_type" ] && continue
  [ "$count" -lt 3 ] && continue

  # Determine confidence
  if [ "$count" -ge 5 ]; then
    confidence="high"
  elif [ "$count" -ge 3 ]; then
    confidence="medium"
  else
    confidence="low"
  fi

  # Determine action type
  if [ "$count" -ge 5 ]; then
    action_type="escalate"
  else
    action_type="augment"
  fi

  failure_rate=$(awk "BEGIN {printf \"%.2f\", $count/$total}" 2>/dev/null || echo "0.00")
  description="Agent '${agent_type}' failed ${count}/${total} times (${failure_rate} failure rate) in session"

  escaped_agent_type=$(_sql_escape "$agent_type")
  escaped_action_type=$(_sql_escape "$action_type")
  escaped_description=$(_sql_escape "$description")
  escaped_confidence=$(_sql_escape "$confidence")
  escaped_timestamp=$(_sql_escape "$TIMESTAMP")

  # sqlite3 stderr is captured and logged through state_append, never redirected to the log
  # path directly (#2021: a redirect would open a planted FIFO or follow a planted link).
  sql_rc=0
  sql_err=$(sqlite3 "$DB_PATH" "INSERT INTO improvement_actions (target_type, target_name, action_type, description, confidence, feedback_source, status, created_at) VALUES ('agent', '${escaped_agent_type}', '${escaped_action_type}', '${escaped_description}', '${escaped_confidence}', 'outcome_derived', 'proposed', '${escaped_timestamp}');" \
  2>&1 >/dev/null) || sql_rc=$?
  if [ -n "$sql_err" ]; then state_append "$LOG_FILE" "$sql_err" || true; fi
  if [ "$sql_rc" -ne 0 ]; then
    state_append "$LOG_FILE" "[feedback-collector] INSERT failed for ${agent_type}" || true
  fi

  INSERTED=$((INSERTED + 1))
done <<< "$STATS"

if [ "$INSERTED" -gt 0 ]; then
  echo "[feedback-collector] Extracted ${INSERTED} failure pattern(s) from session outcomes" >&2
fi

# CRITICAL: Always pass through input and exit 0
# This hook MUST NEVER block session termination
printf '%s\n' "$input"
exit 0
