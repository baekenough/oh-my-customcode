#!/bin/bash
# cost-cap-advisor.sh — Advisory hook for session cost monitoring
# Trigger: PostToolUse (Edit/Write/Bash/Task/Agent), with continueOnBlock enabled
# Purpose: Warn once per threshold for the current numeric cost cap
# Protocol: stdin JSON -> stdout pass-through; first 100% warning exits 2, otherwise 0

input=$(command cat)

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

# Cost bridge file written by statusline.sh; both files belong to the caller's PPID.
COST_FILE="${OMC_STATE_DIR}/.claude-cost-${PPID}"
ADVISORY_FILE="${OMC_STATE_DIR}/.claude-cost-advisory-${PPID}"
COST_CAP="${CLAUDE_COST_CAP:-5.00}"

pass_through() {
  printf '%s\n' "$input"
  exit 0
}

# Decimal grammar excludes signs, exponents, whitespace and calculator expressions.
# Normalize strings without floating-point rounding: 005.00 and 5 share identity 5.
normalize_decimal() {
  printf '%s\n' "$1" | LC_ALL=C awk 'END {
    if (NR != 1) exit 1
    value = $0
    if (value !~ /^([0-9]+([.][0-9]*)?|[.][0-9]+)$/) exit 1
    split(value, parts, "[.]")
    whole = parts[1]
    sub(/^0+/, "", whole)
    if (whole == "") whole = "0"
    fraction = parts[2]
    sub(/0+$/, "", fraction)
    if (fraction == "") printf "%s\n", whole
    else printf "%s.%s\n", whole, fraction
  }' 2>/dev/null
}

cap_identity=$(normalize_decimal "$COST_CAP") || pass_through
[ "$cap_identity" != "0" ] || pass_through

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

# Missing/unreadable/non-regular bridge data cannot mutate the advisory state; a node that is not
# this uid's own regular file (link, FIFO, another uid's file) counts as missing (#2021).
state_ok "$COST_FILE" && [ -r "$COST_FILE" ] || pass_through
# TSV: cost_usd, ctx_pct, timestamp, rl_5h_pct, rl_7d_pct, rl_5h_resets, rl_7d_resets
cost_line=$(state_read "$COST_FILE") || cost_line=''
IFS=$'\t' read -r cost_usd ctx_pct timestamp _rl_5h _rl_7d _rl_5h_resets _rl_7d_resets <<< "$cost_line" 2>/dev/null || pass_through
cost_identity=$(normalize_decimal "$cost_usd") || pass_through

# Validate timestamps outside shell arithmetic, including oversized numeric input.
# Preserve the existing policy: skip samples older than 60 seconds.
now=$(date +%s 2>/dev/null) || pass_through
printf '%s\t%s\n' "$timestamp" "$now" | LC_ALL=C awk -F '\t' 'END {
  if (NR != 1 || NF != 2) exit 1
  stamp = $1
  now = $2
  if (stamp !~ /^[0-9]+$/ || now !~ /^[0-9]+$/) exit 1
  if (sprintf("%f", stamp + 0) !~ /^[0-9]+[.][0-9]+$/) exit 1
  if (now - stamp > 60) exit 1
}' 2>/dev/null || pass_through

# bc preserves decimal identity/thresholds without a floating-point cap comparison.
# Remove bc's long-number line wrapping; reject any non-integer result.
cost_pct=$(printf 'scale=0; (%s * 100) / %s\n' "$cost_identity" "$cap_identity" | bc 2>/dev/null) || pass_through
cost_pct=$(printf '%s' "$cost_pct" | tr -d '\\\n')
[[ "$cost_pct" =~ ^[0-9]+$ ]] || pass_through

level=0
# Three or more decimal digits imply >=100; avoid shell integer overflow.
if [ "${#cost_pct}" -ge 3 ]; then
  level=100
elif [ "$cost_pct" -ge 90 ]; then
  level=90
elif [ "$cost_pct" -ge 75 ]; then
  level=75
elif [ "$cost_pct" -ge 50 ]; then
  level=50
fi

last_level=0
state_matches=false
# State is one TSV line: normalized cap, high-water level (0/50/75/90/100).
# A legacy level-only or corrupt state has unknown cap and starts a fresh comparison.
# The state counts only when it is this uid's own regular file (state_ok/state_read, #2021).
# Anything else (link, FIFO, directory, another uid's file) or an unreadable file reads as "no
# advisory shown yet", so a planted advisory state cannot suppress a warning or the 100% gate; a
# bridge file held by another uid still silences cost-cap (deferred to the 0700-directory follow-up).
if state_ok "$ADVISORY_FILE"; then
  state=$(state_read "$ADVISORY_FILE") || state=''
  IFS=$'\t' read -r state_cap state_level state_extra <<< "$state"
  if [ "$state" = "$state_cap"$'\t'"$state_level" ]; then
    case "$state_level" in
      0|50|75|90|100)
        old_cap_identity=$(normalize_decimal "$state_cap") || old_cap_identity=""
        if [ "$old_cap_identity" = "$cap_identity" ]; then
          last_level="$state_level"
          state_matches=true
        fi
        ;;
    esac
  fi
fi

if [ "$state_matches" = true ] && [ "$level" -le "$last_level" ]; then
  pass_through
fi

# Persist cap changes even below 50%, so returning to an earlier cap resets correctly.
# Publish a complete state before warning. A failed publication never suppresses the warning or
# the 100% gate (#2021): it only leaves no state behind, so the warning shows again next call.
# Residual: if another uid already holds the name (only under a shared sticky OMCUSTOM_STATE_DIR override, mv gets EPERM) the warning repeats on every later call.
advisory_tmp=$(mktemp "${ADVISORY_FILE}.tmp.XXXXXX" 2>/dev/null) || advisory_tmp=""
if [ -n "$advisory_tmp" ]; then
  if [ -d "$ADVISORY_FILE" ] || ! { printf '%s\t%s\n' "$cap_identity" "$level" > "$advisory_tmp" && mv -f "$advisory_tmp" "$ADVISORY_FILE"; } 2>/dev/null; then
    command rm -f "$advisory_tmp" 2>/dev/null
  fi
fi

case "$level" in
  100)
    echo "[Cost Cap] Session cost \$${cost_usd} has reached cap \$${COST_CAP} (${cost_pct}%)" >&2
    echo "[Cost Cap] Consider wrapping up or increasing CLAUDE_COST_CAP" >&2
    printf '%s\n' "$input"
    exit 2
    ;;
  90)
    echo "[Cost Cap] Session cost \$${cost_usd} at 90% of cap \$${COST_CAP}" >&2
    echo "[Cost Cap] Ecomode recommended — consider /compact" >&2
    ;;
  75)
    echo "[Cost Cap] Session cost \$${cost_usd} at 75% of cap \$${COST_CAP}" >&2
    ;;
  50)
    echo "[Cost Cap] Session cost \$${cost_usd} at 50% of cap \$${COST_CAP}" >&2
    ;;
esac

pass_through
