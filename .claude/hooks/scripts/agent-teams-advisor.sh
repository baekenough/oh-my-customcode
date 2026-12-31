#!/bin/bash
set -euo pipefail

# Dependency check: exit silently if jq not available
# Read stdin to its end also when there is nothing to do: else its writer gets a broken pipe.
command -v jq >/dev/null 2>&1 || { command cat >/dev/null || true; exit 0; }

# Agent Teams Advisor Hook
# Trigger: PreToolUse, tool == "Task" || tool == "Agent"
# Purpose: Track Agent/Task tool usage count per session and warn when Agent Teams may be more appropriate
# Protocol: stdin JSON -> process -> exit 0 always (advisory only)
# Once per session (#1885): each distinct advisory key is shown at most once, claimed atomically via a
# per-key marker dir under ${OMC_STATE_DIR}/.claude-teams-advisory-shown-${PPID}.d/
# (parallel-hook safe). That marker dir is used only when state_dir_ok accepts it (#2040); otherwise
# the advisory is emitted (fail open).
# Channel (#1885): #1775 probe B (CC 2.1.310, `claude -p`, haiku, one PreToolUse Bash hook run) measured that
#   exit-0 stderr did not reach the model; other events, modes and versions were not measured (#1775 comment 6405197553);
#   the advisory is delivered as stdout JSON hookSpecificOutput.additionalContext. No stdin passthrough.

input=$(cat)

# Guard: non-object stdin (non-JSON / JSON array / empty) — swallow and exit 0.
# Hooks must never crash (R021); jq parse errors would otherwise abort under `set -e`. (#1650)
printf '%s' "$input" | jq -e 'type=="object"' >/dev/null 2>&1 || exit 0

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
# except rc 0 and no stderr when the state directory was refused (#2048). The write runs in a subshell
# without stdout: when the disk is full, bash 3.2 keeps the text of the failed write and prints it with
# the next output of the same shell.
state_append() {
  state_create "$1"
  if state_ok "$1"; then
    (printf '%s\n' "$2" >> "$1") > /dev/null 2>&1 || true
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
# `mv -h`); rc 0, no stderr. Subshell: see state_append.
state_write() {
  local t
  _omc_parent_ok "$1" || return 0
  [ -d "$1" ] && return 0
  t=$(command mktemp "$1.XXXXXX" 2>/dev/null) || return 0
  if (printf '%s\n' "$2" > "$t") > /dev/null 2>&1; then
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

# Skip unless Agent Teams is CONFIRMED active.
# session-env-check.sh writes one of: disabled | env-set | enabled (#1588).
#   `env-set` = the env var is set but TeamCreate presence is UNVERIFIED — R018 is dormant,
#              so recommending TeamCreate here would be unactionable advice.
# Check the status before touching the counter used for outcome inference.
ENV_STATUS="${OMC_STATE_DIR}/.claude-env-status-${PPID}"
teams_status=$(state_read "$ENV_STATUS" | grep '^agent_teams=' 2>/dev/null) || exit 0
[ "$teams_status" = "agent_teams=enabled" ] || exit 0

# No batch-context detection (#2048): the workflow and release-plan state files it read had no
# writer anywhere in the repository, so that branch could never fire outside tests.

# Extract task info from input
agent_type=$(printf '%s\n' "$input" | jq -r '.tool_input.subagent_type? // "unknown"')
prompt_preview=$(printf '%s\n' "$input" | jq -r '(.tool_input.description? // "") | tostring | .[0:60]')

# Session-scoped counter using parent PID as session identifier. task-outcome-recorder.sh reads
# the same file through the same expression (OMCUSTOM_TASK_COUNT_FILE, #2021).
COUNTER_FILE="${OMCUSTOM_TASK_COUNT_FILE:-${OMC_STATE_DIR}/.claude-task-count-${PPID}}"

# Read and increment counter
if state_ok "$COUNTER_FILE"; then
  COUNT=$(state_read "$COUNTER_FILE") || COUNT=''
  case "$COUNT" in ''|*[!0-9]*|??????????*) COUNT=0 ;; esac
  COUNT=$((10#$COUNT))
  COUNT=$((COUNT + 1))
else
  COUNT=1
fi
state_write "$COUNTER_FILE" "$COUNT"

SHOWN_DIR="${OMC_STATE_DIR}/.claude-teams-advisory-shown-${PPID}.d"
# BEGIN omcustom-claim-dir
# claim_dir PATH: rc 0 only for the caller whose mkdir(2) created PATH (identical in every marker claim).
# uutils `mkdir` (Ubuntu 26.04) looks, calls mkdir(2), then accepts "exists" when PATH is a directory, so
# concurrent callers all got rc 0 (#2115). perl returns the system call's own result; without perl, `mkdir`.
claim_dir() {
  [ ! -e "$1" ] && [ ! -L "$1" ] || return 1
  if command -v perl >/dev/null 2>&1; then
    PERL5OPT='' PERL5LIB='' command perl -e 'exit(mkdir($ARGV[0], 0700) ? 0 : 1)' -- "$1" >/dev/null 2>&1
  else
    command mkdir -m 700 "$1" >/dev/null 2>&1
  fi
}
# END omcustom-claim-dir
# fresh KEY: atomic claim via claim_dir of a per-key marker dir (hash of KEY; no shared file, so no
# check-then-append race and no newline pollution). Success => emit. State failures are silent.
# The marker dir is created mode 0700 (no -p) and used only when state_dir_ok accepts it (#2040):
# a link, FIFO, file, another uid's dir or a world-writable dir at that name fails open (emit)
# rather than lose the advisory. A failed key claim stays silent only when the key dir exists.
fresh() {
  { mkdir -m 700 "$SHOWN_DIR"; } 2>/dev/null || true
  state_dir_ok "$SHOWN_DIR" || return 0
  local h
  h=$(printf '%s' "$1" | cksum | cut -d' ' -f1) || h=""
  [ -n "$h" ] || return 0
  if claim_dir "$SHOWN_DIR/$h"; then return 0; fi
  if [ -d "$SHOWN_DIR/$h" ]; then return 1; fi
  return 0
}

# Warn from the 2nd call onward
ctx=""
if [ "$COUNT" -ge 2 ] && fresh "repeat"; then
  ctx="
--- [R018 Advisor] Agent/Task tool call #${COUNT} in this session ---
  WARNING: Multiple Task calls detected. Consider Agent Teams if:
    * 3+ agents needed for this work
    * Review -> fix -> re-review cycle exists
    * Agents need shared state or coordination
  Current: Agent(${agent_type}) -- ${prompt_preview}
-----------------------------------------------------------"
fi

# Advisory only, never blocks: emit additionalContext when there is something to say
if [ -n "$ctx" ]; then
  jq -cn --arg ctx "$ctx" '{hookSpecificOutput:{hookEventName:"PreToolUse",additionalContext:$ctx}}'
fi
exit 0
