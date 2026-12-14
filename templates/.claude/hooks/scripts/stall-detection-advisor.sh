#!/bin/bash
set -euo pipefail

# Stall Detection Advisor
# Trigger: SubagentStop
# Purpose: Detect stalled parallel agents and advise adaptive splitting (R009)
# Protocol: stdin JSON -> analyze durations -> stderr advisory, stdout pass-through (R021: advisory, never intends to block)
# Exit status (MEASURED, bash 3.2, `set -euo pipefail`): only explicit exit is `exit 0`, not guaranteed.
# With no AGENT_START_FILE the early exit below gives rc=0 for any stdin. With a start file present
# (the normal runtime state, written by agent-start-recorder.sh on SubagentStart): malformed JSON and
# array/scalar payloads gave rc=5 (unguarded `jq` agent_type extraction); a well-formed payload with a
# 300KB `.description` gave rc=141 (5/5; 70KB rc=0; boundary near 81,920 bytes here, platform-dependent; `| head -c 80` SIGPIPE under pipefail). CC sends objects and
# SubagentStop has no `.description`, so these paths are not reached at runtime.
# Start-record `start_epoch` (also the still-running-agent `running_start`): a value that is not a
# positive decimal integer without a leading zero ("", "0", "null", "abc", "1792939922.5", "09", "-5")
# is treated as no start record: rc=0, nothing recorded for the completing agent, and the loop skips
# that running entry (measured on bash 3.2; before this check "abc"/"1792939922.5"/"09" gave rc=1 and
# "" recorded now_epoch, about 1.79e9, as the duration).

# ORDERING: This hook MUST run AFTER task-outcome-recorder.sh in hooks.json SubagentStop array.
# Reason: This script removes consumed entries from AGENT_START_FILE; task-outcome-recorder reads them first.

command -v jq >/dev/null 2>&1 || { cat; exit 0; }

input=$(cat)

# BEGIN omcustom-state-dir (#2048)
# Per-user state directory, identical in every caller and in omcustom-state-dir.sh (pinned by
# tests/unit/core/hooks-state-dir-2048.test.ts). A non-empty OMCUSTOM_STATE_DIR is used verbatim:
# not created, not checked (#2021). Otherwise the directory is <base>/omcustom-state-<uid>, with
# the uid from `id -u` (never the inherited UID/EUID). On darwin base is `getconf
# DARWIN_USER_TEMP_DIR` without its trailing slash and there is no /tmp fallback: a failed or
# non-absolute answer is a refusal. Elsewhere base is /tmp. The base must pass the
# omcustom-state-io parent rule (owned by this uid, or sticky and owned by root); on darwin it must
# be this uid's own (the per-user T/). Then `mkdir -m 700` (an existing name is left as it is) and
# ONE lstat (`find -P` never follows a link) must print the name back as a directory owned by this
# uid with owner rwx and no group or other bit; setuid, setgid and sticky are tolerated, as in
# context-pack-injector.sh. Off darwin an extended ACL (`ls -ld` mode string ending in `+`) is
# refused; this relies on an `ls` that marks ACLs with `+` (GNU coreutils does; busybox `ls` does
# not, so there an ACL goes undetected). On darwin that per-call ACL scan is skipped: the parent
# T/ is user-only, so no other user can reach the name. Accepted risk off darwin: another uid can
# pre-create /tmp/omcustom-state-<uid> (squat); that only forces a refusal, never a shared dir,
# so the state-backed gates fail open, session-env-check.sh tells the model at SessionStart, and
# the recovery is OMCUSTOM_STATE_DIR=<a dir you own, mode 0700>. Nothing is chmod-ed, followed,
# deleted or copied. Result: OMC_STATE_DIR; on refusal
# OMC_STATE_DIR=/dev/null/omcustom-state-refused (every path under it fails), _omc_state_refused=1,
# _omc_state_refused_reason says why and _omc_state_refused_path names the refused dir (empty when
# there was no usable base).
# shellcheck disable=SC2034 # each caller reads only the part of the result it needs
{
  _omc_state_refused=0
  _omc_state_refused_path=""
  _omc_state_refused_reason=""
  if [ -n "${OMCUSTOM_STATE_DIR:-}" ]; then
    OMC_STATE_DIR=$OMCUSTOM_STATE_DIR
  else
    OMC_STATE_DIR=""
    _omc_sd_uid=$(command id -u 2>/dev/null) || _omc_sd_uid=""
    case "$_omc_sd_uid" in '' | *[!0-9]*) _omc_sd_uid="" ;; esac
    _omc_sd_darwin=""
    _omc_sd_base=/tmp
    case "${OSTYPE:-}" in
      darwin*)
        _omc_sd_darwin=1
        _omc_sd_base=$(command getconf DARWIN_USER_TEMP_DIR 2>/dev/null) || _omc_sd_base=""
        while [ "${_omc_sd_base%/}" != "$_omc_sd_base" ]; do _omc_sd_base=${_omc_sd_base%/}; done
        ;;
    esac
    _omc_sd_d="$_omc_sd_base/omcustom-state-$_omc_sd_uid"
    case "$_omc_sd_base" in '' | [!/]* | *[[:cntrl:]]*) _omc_sd_base="" ;; esac
    if [ -z "$_omc_sd_uid" ]; then
      _omc_state_refused_reason='the uid is unavailable (id -u failed)'
    elif [ -z "$_omc_sd_base" ]; then
      _omc_state_refused_reason='getconf DARWIN_USER_TEMP_DIR failed or printed no absolute path'
    elif [ ! -O "$_omc_sd_base" ] && { [ -n "$_omc_sd_darwin" ] || [ ! -k "$_omc_sd_base" ] ||
      [ -z "$(command find "$_omc_sd_base/" -prune -user 0 2>/dev/null)" ]; }; then
      _omc_state_refused_reason="its parent is not owned by uid $_omc_sd_uid (nor, off darwin, sticky and owned by root)"
    else
      { command mkdir -m 700 "$_omc_sd_d"; } 2>/dev/null || true
      if [ "$(command find "$_omc_sd_d" -prune -type d -user "$_omc_sd_uid" -perm -0700 ! -perm -0040 \
        ! -perm -0020 ! -perm -0010 ! -perm -0004 ! -perm -0002 ! -perm -0001 2>/dev/null)" = "$_omc_sd_d" ]; then
        if [ -n "$_omc_sd_darwin" ]; then
          OMC_STATE_DIR=$_omc_sd_d
        else
          _omc_sd_ms=$(command ls -ld "$_omc_sd_d" 2>/dev/null) || _omc_sd_ms=""
          case "${_omc_sd_ms%% *}" in
            d?????????+*) _omc_state_refused_reason='carries an extended ACL' ;;
            d?????????*) OMC_STATE_DIR=$_omc_sd_d ;;
            *) _omc_state_refused_reason='its ACL state cannot be verified (ls -ld failed)' ;;
          esac
        fi
      elif [ -L "$_omc_sd_d" ]; then
        _omc_state_refused_reason='is a symbolic link'
      elif [ ! -e "$_omc_sd_d" ]; then
        _omc_state_refused_reason='does not exist and could not be created'
      elif [ ! -d "$_omc_sd_d" ]; then
        _omc_state_refused_reason='is not a directory'
      elif ! command -v find >/dev/null 2>&1; then
        _omc_state_refused_reason='cannot be verified (find is unavailable)'
      elif [ "$(command ls -ldn "$_omc_sd_d" 2>/dev/null | command awk '{ print $3 }')" != "$_omc_sd_uid" ]; then
        _omc_state_refused_reason="is not owned by uid $_omc_sd_uid"
      else
        _omc_state_refused_reason='has a mode other than owner-only (owner rwx missing or a group/other bit set)'
      fi
    fi
    if [ -z "$OMC_STATE_DIR" ]; then
      OMC_STATE_DIR=/dev/null/omcustom-state-refused
      _omc_state_refused=1
      [ -z "$_omc_sd_base" ] || _omc_state_refused_path=$_omc_sd_d
    fi
  fi
}
# END omcustom-state-dir

# OMCUSTOM_AGENT_STARTS_FILE / OMCUSTOM_AGENT_DURATIONS_FILE override the paths (tests; precedent
# #1800, #2021), else the per-user state directory (OMC_STATE_DIR, #2048).
AGENT_START_FILE="${OMCUSTOM_AGENT_STARTS_FILE:-${OMC_STATE_DIR}/.claude-agent-starts-${PPID}}"
DURATION_FILE="${OMCUSTOM_AGENT_DURATIONS_FILE:-${OMC_STATE_DIR}/.claude-agent-durations-${PPID}}"

# BEGIN omcustom-state-io (#2021)
# Predictable state-file I/O, identical in every caller (pinned by
# tests/unit/core/hooks-state-io-2021-append.test.ts). A path is usable only when its parent is
# owned by this uid, or is sticky and owned by root, and one lstat (`find -P`, never following a
# link) sees a regular file owned by this uid with link count 1; then only root or this uid can
# rename or unlink that name before we use it. Nothing is created, written or read under any other
# parent. The uid comes from `id -u`, never from the inherited UID/EUID. Refusals are silent and
# return 0; only state_append returns non-zero (1, missing parent, #1800), and not even that after
# the omcustom-state-dir block refused the state directory (_omc_state_refused=1, #2048). Nothing
# here opens a FIFO, device or directory, follows a final symlink, or exits the hook. Without `id`
# or `find` on PATH every helper refuses.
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
# silently), rc 1 with "PATH: No such file or directory" on stderr when the parent is missing,
# except rc 0 and no stderr when the state directory was refused (#2048).
state_append() {
  state_create "$1"
  if state_ok "$1"; then
    { printf '%s\n' "$2" >> "$1"; } 2>/dev/null || true
    return 0
  fi
  _omc_parent "$1"
  if [ ! -d "$_omc_d" ]; then
    [ "${_omc_state_refused:-0}" != 1 ] || return 0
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

# Skip if no usable start records exist (#2021: a refused path counts as absent)
state_ok "$AGENT_START_FILE" || { printf '%s\n' "$input"; exit 0; }

# --- 1. Extract completed agent info ---
agent_type=$(printf '%s\n' "$input" | jq -r '.agent_type // "unknown"')
model=$(printf '%s\n' "$input" | jq -r '.model // "inherit"')
description=$(printf '%s\n' "$input" | jq -r '.description // ""' | head -c 80)

# --- 2. Calculate duration from start record ---
start_epoch=$(grep -F "\"agent_type\":\"${agent_type}\"" "$AGENT_START_FILE" 2>/dev/null | tail -1 | jq -r '.start_epoch // "0"' 2>/dev/null || echo "0")

# Only a positive decimal integer without a leading zero is a usable epoch; anything else
# ("", "0", "null", "abc", "1792939922.5", "09", negatives) is treated as no start record.
if ! [[ "$start_epoch" =~ ^[1-9][0-9]*$ ]]; then
  printf '%s\n' "$input"
  exit 0
fi

now_epoch=$(date +%s)
duration_seconds=$((now_epoch - start_epoch))

# Guard against negative duration (NTP adjustment, clock skew)
if [ "$duration_seconds" -lt 0 ]; then duration_seconds=0; fi

# --- 3. Stall detection (BEFORE recording this agent's duration, so self is excluded from average) ---
# Need at least 1 completed peer to calculate average
if state_ok "$DURATION_FILE"; then
  completed_count=$(state_count_lines "$DURATION_FILE")
else
  completed_count=0
fi

if [ "$completed_count" -ge 1 ]; then
  # Calculate average duration of completed agents (null-safe)
  avg_duration=$(jq -s '[.[].duration_seconds | numbers] | if length == 0 then 0 else add / length | floor end' "$DURATION_FILE" 2>/dev/null || echo "0")

  if [ "$avg_duration" -gt 0 ]; then
    stall_threshold=$((avg_duration * 2))

    # Check for still-running agents (in start file but not in duration file)
    if state_ok "$AGENT_START_FILE" && [ -s "$AGENT_START_FILE" ]; then
      while IFS= read -r line; do
        running_agent=$(printf '%s\n' "$line" | jq -r '.agent_type // ""' 2>/dev/null || true)
        running_start=$(printf '%s\n' "$line" | jq -r '.start_epoch // "0"' 2>/dev/null || echo "0")
        running_desc=$(printf '%s\n' "$line" | jq -r '.description // ""' 2>/dev/null || true)
        running_model=$(printf '%s\n' "$line" | jq -r '.model // "inherit"' 2>/dev/null || true)

        if ! [[ "$running_start" =~ ^[1-9][0-9]*$ ]]; then continue; fi

        elapsed=$((now_epoch - running_start))

        if [ "$elapsed" -gt "$stall_threshold" ]; then
          # --- Emit advisory (stderr) ---
          echo "" >&2
          echo "─── [Stall Detection Advisory] ───────────────────────────" >&2
          echo "  Stalled: ${running_agent}:${running_model} (${elapsed}s elapsed, 2x avg ${avg_duration}s)" >&2
          echo "  Description: ${running_desc}" >&2
          echo "  ⚡ Consider spawning independent pending tasks immediately" >&2
          echo "  R009 Adaptive Parallel Splitting applies" >&2
          echo "──────────────────────────────────────────────────────────" >&2
          echo "" >&2
        fi
      done < "$AGENT_START_FILE"
    fi
  fi
fi

# --- 4. Record duration (AFTER stall detection so self is excluded from average) ---
duration_entry=$(jq -cn \
  --arg agent "$agent_type" \
  --arg model "$model" \
  --arg desc "$description" \
  --arg dur "$duration_seconds" \
  --arg ts "$now_epoch" \
  '{agent_type: $agent, model: $model, description: $desc, duration_seconds: ($dur | tonumber), timestamp: $ts}')

# Append the record (#2009 H1, #2021) through the omcustom-state-io block above: a planted
# symlink, hard link, FIFO or directory is skipped silently; a missing parent directory fails
# the hook as an unguarded append did (#1800).
state_append "$DURATION_FILE" "$duration_entry"

# Remove only first consumed start entry (preserve siblings for parallel same-type agents).
# Rewrites use a per-instance mktemp sibling + mv -f (#2009), never a shared fixed `.tmp`
# name; failures are benign (own temp removed).
if state_ok "$AGENT_START_FILE"; then
  start_tmp=$(mktemp "${AGENT_START_FILE}.XXXXXX" 2>/dev/null) || start_tmp=""
  if [ -n "$start_tmp" ]; then
    if ! { awk -v pat="\"agent_type\":\"${agent_type}\"" 'found || $0 !~ pat { print; next } { found=1 }' "$AGENT_START_FILE" > "$start_tmp" && mv -f "$start_tmp" "$AGENT_START_FILE"; } 2>/dev/null; then
      rm -f "$start_tmp" 2>/dev/null || true
    fi
  fi
fi

# Ring buffer: 50 max (a refused file counts 0 lines, so it is never trimmed, #2021)
if [ -f "$DURATION_FILE" ]; then
  line_count=$(state_count_lines "$DURATION_FILE")
  if [ "$line_count" -gt 50 ]; then
    ring_tmp=$(mktemp "${DURATION_FILE}.XXXXXX" 2>/dev/null) || ring_tmp=""
    if [ -n "$ring_tmp" ]; then
      if ! { tail -50 "$DURATION_FILE" > "$ring_tmp" && mv -f "$ring_tmp" "$DURATION_FILE"; } 2>/dev/null; then
        rm -f "$ring_tmp" 2>/dev/null || true
      fi
    fi
  fi
fi

# Pass through
printf '%s\n' "$input"
exit 0
