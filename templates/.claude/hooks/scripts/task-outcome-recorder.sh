#!/bin/bash
set -euo pipefail

# Dependency check: without jq read stdin to its end (else its writer gets a broken pipe) and stop
command -v jq >/dev/null 2>&1 || { command cat >/dev/null || true; exit 0; }

# Task/Agent Outcome Recorder Hook
# Trigger: SubagentStop
# Record a compact JSONL outcome. Prints nothing.
# SubagentStop provides last_assistant_message but no error signal (#1656 B, #1656 G).
# Its outcome defaults to success. The tool fields below also support PostToolUse payloads.
# With SubagentHandback, last_assistant_message is not always the delivered report. hooks.md (2026-12-31)
#   says it holds only the closing text; the changelog of 2.1.353 says that it holds the report. Measured
#   (498 rows with an agent type, 2026-12-22 to 12-31, mainly 2.1.355 and 2.1.358): 359 begin with a
#   delivered report, 14 with a text written after one. `tool_input.message` of that call is the report.
# Internal agents of Claude Code (prompt suggestions, /btw) also end with this event, with an empty
#   agent_type when the session has no --agent. They get no row. Up to v2.0.51 they had one, always a
#   success: 312 of 810 rows. With --agent they have the name of that agent and still get a row.

input=$(cat)

# Non-object stdin guard (#1650 B): a hook must never crash on garbage stdin.
# jq's parse error propagates through `set -euo pipefail` as rc=5 without this.
printf '%s' "$input" | jq -e 'type=="object"' >/dev/null 2>&1 || exit 0

# Limit text inside jq so that it finishes writing even with pipefail and a long input.
# Slice characters first, then remove whole characters until the preview fits the byte limit.
fields=$(printf '%s\n' "$input" | jq -c '
  def preview($limit):
    (map(strings | select(length > 0)) | first // "")
    | .[:$limit] | until(utf8bytelength <= $limit; .[:-1]);
  select(.agent_type? != "")
  | ((.tool_response?.is_error? // .tool_output?.is_error? // false | tostring) == "true") as $failed
  | {
      agent_type: ((.agent_type? // .tool_input?.subagent_type? // "unknown") | tostring),
      model: ((.model? // .tool_input?.model? // "inherit") | tostring),
      session_id: ((.session_id | strings) // ""),
      agent_id: ((.agent_id | strings) // ""),
      cwd: ((.cwd | strings) // ""),
      description: ([.tool_input?.description?, .description?, .last_assistant_message?] | preview(200)),
      prompt: ([.tool_input?.prompt?, .last_assistant_message?] | preview(500)),
      pattern_source: ([.tool_input?.description?] | preview(200)),
      outcome: (if $failed then "failure" else "success" end),
      error_summary: (if $failed then [.tool_response?.output?, .tool_output?.output?] | preview(200) else "" end)
    }')
[ -n "$fields" ] || exit 0 # an internal agent

description=$(printf '%s\n' "$fields" | jq -r '.description')
skill_name=""
if echo "$description" | grep -qiE '(skill:|routing|→.*skill)'; then
  skill_name=$(echo "$description" | grep -oiE '[a-z]+-[a-z]+(-[a-z]+)*-?(routing|skill|practices|detection|decomposition|orchestration|pipeline|guards|cycle|plan|review|refactor|publish|version|audit|exec|analyze|bundle|report|setup|watch|lists|status|help|save|recall)' | head -n 1 || true)
fi
# Fallback: check the prompt / last assistant message for a "Skill: {name}" pattern.
# SubagentStop has no `prompt`, so `last_assistant_message` is the live source here.
if [ -z "$skill_name" ]; then
  prompt=$(printf '%s\n' "$fields" | jq -r '.prompt')
  skill_name=$(echo "$prompt" | grep -oiE 'Skill:[[:space:]]*[a-z]+-[a-z]+(-[a-z]+)*' | sed 's/[Ss]kill:[[:space:]]*//' | head -n 1 || true)
fi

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

# Session-scoped outcome log and agent count tracker
# Path precedence (#2021): the file-specific env (OMCUSTOM_TASK_OUTCOMES_FILE,
# OMCUSTOM_TASK_COUNT_FILE; tests, precedent #1800), else the per-user state directory (#2048).
OUTCOME_FILE="${OMCUSTOM_TASK_OUTCOMES_FILE:-${OMC_STATE_DIR}/.claude-task-outcomes-${PPID}}"
TASK_COUNT_FILE="${OMCUSTOM_TASK_COUNT_FILE:-${OMC_STATE_DIR}/.claude-task-count-${PPID}}"

# Only the spawn description can specify the workflow. Ignore free-form closing prose (#1656 D).
pattern_source=$(printf '%s\n' "$fields" | jq -r '.pattern_source')
if [ -n "$pattern_source" ]; then
  pattern="sequential"
else
  pattern="unknown"
fi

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

desc_lower=$(printf '%s' "$pattern_source" | tr '[:upper:]' '[:lower:]')

if echo "$desc_lower" | grep -qE '(evaluator.optimizer|evaluator_optimizer)'; then
  pattern="evaluator-optimizer"
elif echo "$desc_lower" | grep -qE '(worker.reviewer|worker_reviewer)'; then
  pattern="worker-reviewer"
elif echo "$desc_lower" | grep -qE '(dag.orchestrat|dag_orchestrat|multi.phase|orchestrat)'; then
  pattern="orchestrator"
elif echo "$desc_lower" | grep -qE '(parallel|\[1\]|\[2\]|\[3\]|\[4\])'; then
  pattern="parallel"
else
  # Infer parallel from agent count: if 2+ agents spawned this session, mark as parallel
  if state_ok "$TASK_COUNT_FILE"; then
    session_agent_count=$(state_read "$TASK_COUNT_FILE")
    if [ "$session_agent_count" -ge 2 ] 2>/dev/null; then
      pattern="parallel"
    fi
  fi
fi

AGENT_START_FILE="${OMCUSTOM_AGENT_STARTS_FILE:-${OMC_STATE_DIR}/.claude-agent-starts-${PPID}}"
duration_seconds=0
ids=$(printf '%s\n' "$fields" | jq -c 'select(.session_id != "" and .agent_id != "") | [.session_id, .agent_id]')
if [ -n "$ids" ]; then
  # A resumed agent uses the latest matching row. Validate its epoch after selecting it.
  start_epoch=$(state_read "$AGENT_START_FILE" | jq -Rnr --argjson ids "$ids" '
    last(inputs | fromjson? | objects | select([.session_id, .agent_id] == $ids))
    | .start_epoch | tostring | select(test("^[1-9][0-9]{0,17}\\z"))' 2>/dev/null) || start_epoch=""
  if [ -n "$start_epoch" ]; then
    now_epoch=$(date +%s)
    if [ "$now_epoch" -gt "$start_epoch" ]; then duration_seconds=$((now_epoch - start_epoch)); fi
  fi
fi

# Keep the ledger key order and one complete JSON object per line for eval-core.
timestamp=$(date -u +%Y-%m-%dT%H:%M:%SZ)
entry=$(printf '%s\n' "$fields" | jq -c \
  --arg ts "$timestamp" --arg pattern "$pattern" --arg skill "$skill_name" --arg dur "$duration_seconds" '
  {timestamp: $ts, agent_type, model, outcome, pattern_used: $pattern, skill: $skill,
   description, error_summary, duration_seconds: ($dur | tonumber), session_id, cwd}')

# state_create links a temporary name, so a new file has two links until its creator removes that
# name, and state_ok refuses it. Remove the name here instead of waiting for the creator: only when
# our empty file has exactly two links, and only a name of the same inode. -ef opens nothing.
if [ ! -s "$OUTCOME_FILE" ]; then
  state_create "$OUTCOME_FILE"
  if _omc_parent_ok "$OUTCOME_FILE" && [ -n "$(command find "$OUTCOME_FILE" -prune -type f \
    -user "$_omc_uid" -size 0 -links 2 2>/dev/null)" ]; then
    for name in "$OUTCOME_FILE".??????; do
      [ -L "$name" ] || [ ! "$name" -ef "$OUTCOME_FILE" ] || command rm -f -- "$name" 2>/dev/null || true
    done
  fi
fi
state_append "$OUTCOME_FILE" "$entry"

exit 0
