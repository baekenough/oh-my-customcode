#!/usr/bin/env bash
# shellcheck disable=SC2329 # the frozen omcustom-state-io block defines helpers this hook does not call
# herdr-idle-advisor.sh — PreToolUse(Agent|Task): advise delegating to idle herdr agents (#2065)
#
# Trigger: PreToolUse, tool == "Agent" || tool == "Task" (hooks.json). Advisory only: never blocks,
# always exits 0, never writes to stderr.
#
# Why (#2065, owner comment 2026-12-14 proposal 1): after several compactions a main session handed
# all new work to Claude subagents while Codex / agy terminals sat idle in herdr. This hook runs
# just before an Agent spawn and, when idle/done herdr agents exist in the same cwd, injects one
# advisory naming them and the herdr-delegate skill roles.
#
# Cost: outside herdr (HC_TERMINAL_ID unset) or when disabled (OMCUSTOM_HERDR_ORCHESTRATION =
# off/0/false/no, any case, the same values as hc-lib.sh hd_disabled) the hook only reads stdin to
# its end (one `cat`; else the writer gets a broken pipe) and starts nothing else. A closed stdin exits at once (#2146). Inside herdr it runs the
# skill's own detector,
# <project>/.claude/skills/herdr-delegate/scripts/hc-detect.sh --cwd <cwd>, in a new process group
# that is killed after 2 seconds (OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS may lower it, 1..2000). The
# project is CLAUDE_PROJECT_DIR when non-empty, else the git toplevel, else pwd; the cwd is the
# stdin .cwd when it is a directory, else pwd -P. Any failure (no jq or python3, no detector, hc
# missing or failing, timeout, a non-"active" answer, truncated output) is silent: exit 0, no
# output.
#
# Candidates: detector rows with cwd-match=yes and status idle or done whose agent is Codex
# (codex*), Antigravity (antigravity / agy) or Claude Code (claude / claude-code). The detector
# already skips this session's own terminal (HC_TERMINAL_ID).
#
# Throttle: the advisory is suppressed while the set of candidates (address + agent) is the same
# as the one last shown less than 600 seconds ago. A key longer than 1024 bytes is stored and
# compared as "cksum:<crc>-<length>" (POSIX cksum), so the stored line always fits the read limit
# and a set is compared in the same form it was written; if cksum fails the idle advisory is shown
# (fail open). State: one line "<epoch> <key>" in
# ${OMC_STATE_DIR}/.claude-herdr-idle-${PPID} (per-user state directory, #2048), read and replaced
# through the omcustom-state-io helpers (#2021). A seen-empty set is recorded too, so a set that
# comes back after a gap is shown again. Parallel Agent calls of one message serialize on a
# non-blocking exclusive flock(2) of the lock file ${OMC_STATE_DIR}/.claude-herdr-idle-${PPID}.lock
# (python3 fcntl on an fd the shell opened, so the lock lives as long as this shell and the kernel
# drops it when the hook exits or is killed; no `flock` binary is needed and no lock goes stale).
# A call that finds the lock held stays silent. The lock file is created with O_CREAT|O_EXCL
# (noclobber, mode 0600), must pass state_ok (regular, ours, one link) and is never removed. A claim directory left at that name by
# the earlier mkdir-based claim (#2065) is removed with rmdir once it is about a minute old (a
# younger one means an older hook still holds it: stay silent); rmdir cannot remove the lock file,
# so racing reclaims cannot drop a lock another call holds (#2097 re-verification). When the state
# directory is refused (_omc_state_refused=1), fails state_dir_ok (missing, not ours,
# world-writable), or the lock name is unusable (a symlink, FIFO, foreign or multi-link file, or a
# directory rmdir cannot remove), the advisory is emitted without throttling (fail open).
#
# Lane reminder (#2097): whenever the detector answers "active", the hook also reminds, even with
# no candidate, to re-run hc-detect.sh at this delegation point, to pick the lane from the skill's
# Roles table (project overrides in CLAUDE.md or .claude/rules/* win) and that git, R017 and memory
# work stay in-session, the rest per the table. It is appended to the idle advisory when both are
# due. Rate limit: at most once per 300 seconds per session; state is one line "<epoch>" in
# ${OMC_STATE_DIR}/.claude-herdr-lane-${PPID}, handled under the same lock and with the same
# fail-open cases as the idle throttle (a stamp in the future counts as none).
#
# Installed agy (#2117): when the detector lists no live agy terminal for this directory (any status
# counts as live) and an executable regular file named agy or antigravity sits in an absolute PATH
# entry, the lane reminder also says that agy can be started (Mode A, hc-launch.sh). The file is
# only looked up, never run; relative and empty PATH entries are ignored. No own throttle.
#
# State parsing: both state files are read through herdr_state_line, which reads at most a fixed
# number of bytes, turns every non-printable byte (NUL included) into "?" before the shell sees it,
# and accepts only a whole file that is one line of at most MAX bytes once one trailing newline is
# dropped (1037 for the idle line: a 12-digit epoch, a space, a key of at most 1024). The lane stamp must
# then be 1-12 decimal digits. Anything else (extra lines, NUL, overlong content) counts as no
# stamp: the advisory is due and the stamp is rewritten; exit 0, no stderr.
#
# Output: {"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"..."}}

# Read stdin to its end also when there is nothing to do: else its writer gets a broken pipe.
quit() { command cat >/dev/null 2>&1; exit 0; }

case "${OMCUSTOM_HERDR_ORCHESTRATION:-}" in
  [Oo][Ff][Ff] | 0 | [Ff][Aa][Ll][Ss][Ee] | [Nn][Oo]) quit ;;
esac
if [ -z "${HC_TERMINAL_ID:-}" ]; then
  quit
fi

command -v jq >/dev/null 2>&1 || quit
command -v python3 >/dev/null 2>&1 || quit

# Closed stdin: a command substitution would then read its own output pipe and never end (observed
# with bash 3.2.57).
if ! { true 3<&0; } 2>/dev/null; then
  exit 0
fi

input=$(cat 2>/dev/null) || input=""
tool=$(printf '%s' "$input" | jq -r 'if type == "object" then (.tool_name // "") else "" end' 2>/dev/null) || tool=""
case "$tool" in
  Agent | Task) ;;
  *) exit 0 ;;
esac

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

HERDR_ROOT="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
HERDR_DETECT="$HERDR_ROOT/.claude/skills/herdr-delegate/scripts/hc-detect.sh"
[ -f "$HERDR_DETECT" ] || exit 0

herdr_cwd=$(printf '%s' "$input" | jq -r 'if type == "object" then (.cwd // "") else "" end' 2>/dev/null) || herdr_cwd=""
if [ -z "$herdr_cwd" ] || [ ! -d "$herdr_cwd" ]; then
  herdr_cwd=$(pwd -P 2>/dev/null) || exit 0
fi

herdr_limit_ms=2000
case "${OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS:-}" in
  '' | *[!0123456789]*) ;; # listed: in bash 3.2 under en_US.UTF-8, [0-9] also matches U+2185
  ?????*) ;;
  *) [ "$((10#$OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS))" -ge 1 ] && [ "$((10#$OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS))" -le 2000 ] &&
    herdr_limit_ms=$((10#$OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS)) ;;
esac

# Runs the detector in its own process group (killed as a whole at the deadline, so no hc child
# outlives the hook and keeps the pipe open) and prints "address<TAB>family<TAB>status" per
# candidate, sorted, then "+agy-startable" when agy is installed and none is live (no address can
# start with "+"). Exit 1 on any failure.
idle=$(python3 -I -c '
import os, re, signal, subprocess, sys
limit = int(sys.argv[1]) / 1000.0
try:
    p = subprocess.Popen(sys.argv[2:], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, start_new_session=True)
except Exception:
    sys.exit(1)
try:
    out, _ = p.communicate(timeout=limit)
except subprocess.TimeoutExpired:
    try:
        os.killpg(p.pid, signal.SIGKILL)
    except Exception:
        pass
    sys.exit(1)
if p.returncode != 0:
    sys.exit(1)
lines = out.decode("utf-8", "replace").splitlines()
if not lines or not lines[0].startswith("herdr-delegate: active "):
    sys.exit(1)
if not lines[-1].startswith("candidates: "):
    sys.exit(1)
addr_re = re.compile(r"[A-Za-z0-9][A-Za-z0-9_./:-]{0,63}")
rows = set()
agy_live = False
for line in lines[1:-1]:
    f = line.split("\t")
    if len(f) != 5 or f[3] != "yes":
        continue
    addr, app, st = f[0], f[1].lower(), f[2].lower()
    agy_live = agy_live or app in ("antigravity", "agy")
    if not addr_re.fullmatch(addr) or st not in ("idle", "done"):
        continue
    if app.startswith("codex"):
        fam = "codex"
    elif app in ("antigravity", "agy"):
        fam = "agy"
    elif app in ("claude", "claude-code", "claude_code"):
        fam = "claude-code"
    else:
        continue
    rows.add((addr, fam, st))
for r in sorted(rows):
    print("\t".join(r))
dirs = [d for d in os.environ.get("PATH", "").split(os.pathsep) if os.path.isabs(d)]
exes = (os.path.join(d, n) for d in dirs for n in ("agy", "antigravity"))
if not agy_live and any(os.path.isfile(x) and os.access(x, os.X_OK) for x in exes):
    print("+agy-startable")
' "$herdr_limit_ms" bash "$HERDR_DETECT" --cwd "$herdr_cwd" 2>/dev/null) || exit 0

key=""
shown=""
agy_hint=""
while IFS="$(printf '\t')" read -r h_addr h_fam h_st; do
  [ -n "$h_addr" ] || continue
  if [ "$h_addr" = "+agy-startable" ]; then
    agy_hint=" agy is installed but no agy terminal is live here: start one in Mode A (hc-launch.sh) for an independent review, especially of a change Codex wrote."
    continue
  fi
  key="${key:+$key,}$h_addr:$h_fam"
  shown="${shown:+$shown, }$h_addr $h_fam ($h_st)"
done <<EOF
$idle
EOF
[ -n "$key" ] || key="-"
# The form stored in and compared with the idle state line (see the header): the key itself up to
# 1024 bytes, else "cksum:<crc>-<length>". If cksum fails the set cannot be compared: the idle
# advisory is not suppressed on this call and "!" is stored, which no later key can equal (keys use
# only address characters, ":", "," and "-"). The lock and the lane throttle are unaffected.
store_key=$key
herdr_unhashed=0
if [ "${#key}" -gt 1024 ]; then
  herdr_ck=$(printf '%s' "$key" | LC_ALL=C command cksum 2>/dev/null) || herdr_ck=""
  herdr_ck=${herdr_ck%% *}
  case "$herdr_ck" in
    '' | *[!0-9]*) store_key="!" herdr_unhashed=1 ;;
    *) store_key="cksum:$herdr_ck-${#key}" ;;
  esac
fi

# herdr_state_line PATH MAX -> prints the content of a usable state file (state_ok) when the whole
# file is one line of at most MAX bytes after one optional trailing newline is dropped, with every
# non-printable byte shown as "?"; prints nothing otherwise. Reads at most MAX+2 bytes; rc 0, no
# stderr.
herdr_state_line() {
  local raw tab
  tab=$(printf '\t')
  state_ok "$1" || return 0
  raw=$({ LC_ALL=C command head -c "$(($2 + 2))" < "$1" | LC_ALL=C command tr -c '[:print:]\n' '?' |
    LC_ALL=C command tr '\n' '\t'; } 2>/dev/null) || return 0
  raw=${raw%"$tab"}
  [ "${#raw}" -le "$2" ] || return 0
  case "$raw" in '' | *"$tab"*) return 0 ;; esac
  printf '%s\n' "$raw"
  return 0
}

THROTTLE_FILE="${OMC_STATE_DIR}/.claude-herdr-idle-${PPID}"
LANE_FILE="${OMC_STATE_DIR}/.claude-herdr-lane-${PPID}"
LOCK_FILE="${THROTTLE_FILE}.lock"
show_idle=1
[ "$key" != "-" ] || show_idle=0
show_lane=1
throttled=1
[ "${_omc_state_refused:-0}" = 1 ] && throttled=0
# An unusable state directory (missing, not ours, world-writable): no throttling, fail open.
if [ "$throttled" = 1 ] && ! state_dir_ok "$OMC_STATE_DIR"; then
  throttled=0
fi

if [ "$throttled" = 1 ]; then
  if [ -d "$LOCK_FILE" ] && [ ! -L "$LOCK_FILE" ]; then
    # A claim dir of the earlier mkdir-based claim: a young one is still held, stay silent; one
    # older than about a minute (`find -mmin +1`, one lstat) is a leftover, drop it. rmdir never
    # removes the lock file, so a racing call cannot drop a lock another call holds.
    [ -n "$(command find "$LOCK_FILE" -prune -type d -mmin +1 2>/dev/null)" ] || exit 0
    { command rmdir "$LOCK_FILE"; } 2>/dev/null || true
  fi
  # Not state_create: its link(2) step leaves the name with two links for a moment, and a racing
  # call would then fail state_ok and fail open. noclobber opens with O_CREAT|O_EXCL, so the name
  # appears with one link and a planted symlink is never followed; concurrent creators get EEXIST.
  if [ ! -e "$LOCK_FILE" ] && [ ! -L "$LOCK_FILE" ] && _omc_parent_ok "$LOCK_FILE"; then
    (umask 077 && set -C && : >"$LOCK_FILE") 2>/dev/null || true
  fi
  locked=0
  # O_RDWR: never blocks, even if a FIFO were swapped in after state_ok (fstat then refuses it).
  if state_ok "$LOCK_FILE" && { exec 9<>"$LOCK_FILE"; } 2>/dev/null; then
    # rc collected in the condition: under an inherited errexit (SHELLOPTS) a bare non-zero
    # exit here would end the hook before the case below maps it.
    lock_rc=0
    python3 -I -c '
import errno, fcntl, os, stat, sys
try:
    st = os.fstat(9)
    if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_nlink != 1:
        sys.exit(1)
    fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError as e:
    sys.exit(75 if e.errno in (errno.EWOULDBLOCK, errno.EAGAIN) else 1)
' 2>/dev/null || lock_rc=$?
    case "$lock_rc" in
      0) locked=1 ;;
      75) exit 0 ;; # another call of this session holds the lock: stay silent
      *) exec 9<&- ;;
    esac
  fi
  # The lock name is unusable: no throttling, fail open.
  [ "$locked" = 1 ] || throttled=0
fi

if [ "$throttled" = 1 ]; then
  now=$(command date +%s 2>/dev/null) || now=""
  case "$now" in '' | *[!0-9]*) exit 0 ;; esac
  prev=$(herdr_state_line "$THROTTLE_FILE" 1037)
  prev_ts=${prev%% *}
  prev_key=${prev#* }
  case "$prev_ts" in '' | *[!0-9]* | ?????????????*) prev_ts="" ;; esac
  suppress=0
  if [ -n "$prev_ts" ] && [ "$herdr_unhashed" = 0 ] && [ "$prev_key" = "$store_key" ]; then
    age=$((now - 10#$prev_ts))
    if [ "$age" -ge 0 ] && [ "$age" -lt 600 ]; then
      suppress=1
    fi
  fi
  if [ "$key" = "-" ]; then
    # Nothing to show; remember the empty set only when it differs from the stored one.
    [ "$prev_key" = "-" ] || state_write "$THROTTLE_FILE" "$now -"
    suppress=1
  elif [ "$suppress" = 0 ]; then
    state_write "$THROTTLE_FILE" "$now $store_key"
  fi
  [ "$suppress" = 0 ] || show_idle=0
  # Lane reminder (#2097): due when the stored stamp is missing, malformed, in the future or 300 s
  # or more old.
  lane_ts=$(herdr_state_line "$LANE_FILE" 12)
  case "$lane_ts" in '' | *[!0-9]* | ?????????????*) lane_ts="" ;; esac
  if [ -n "$lane_ts" ]; then
    lane_age=$((now - 10#$lane_ts))
    if [ "$lane_age" -ge 0 ] && [ "$lane_age" -lt 300 ]; then
      show_lane=0
    fi
  fi
  [ "$show_lane" = 0 ] || state_write "$LANE_FILE" "$now"
  exec 9<&- # release the lock
fi
[ "$show_idle" = 1 ] || [ "$show_lane" = 1 ] || exit 0

lane="[herdr-idle-advisor] herdr-delegate is active (#2097): re-run hc-detect.sh at this delegation point before spawning an in-process Agent.
Lane: the herdr-delegate Roles table, but project overrides in CLAUDE.md or .claude/rules/* win (read them first); review / re-review -> agy; real-environment repro / re-verification / research -> Codex; implementation that can be split by file -> Codex owns part of it, within the table's limits, else say why; no lane judges a part it wrote; last resort when no other lane is usable: a fresh Claude subagent.${agy_hint}
Stays in-session: git operations, R017 verification (mgr-sauron), memory work; other delegated work goes to an hc child when the roles assign it.
Advisory only; at most once per 5 minutes. Off: OMCUSTOM_HERDR_ORCHESTRATION=off."

ctx="[herdr-idle-advisor] Idle herdr agents in this project directory (#2065): ${shown}.
Before this Agent spawn, check which part of the work fits them and delegate it with the herdr-delegate skill (hc-detect.sh, then hc-dispatch.sh or hc-launch.sh; a subagent writes the brief). Roles: Codex = real-environment repro / re-verification of an implementation or a fix, and part of an implementation that can be split by file (else say why; limits: the herdr-delegate Roles table); agy (Antigravity) = independent review / re-review. Keep the implementer and the verifier or reviewer of each part in different model families: Claude-written parts go to Codex or agy, Codex-written parts to agy, else a Claude subagent; no lane judges a part it wrote; last resort when no other lane is usable: a fresh Claude subagent. Advisory only; shown again when this set changes or after 10 minutes. Off: OMCUSTOM_HERDR_ORCHESTRATION=off."

if [ "$show_idle" = 0 ]; then
  ctx=$lane
elif [ "$show_lane" = 1 ]; then
  ctx="$ctx
$lane"
fi

jq -cn --arg ctx "$ctx" '{hookSpecificOutput: {hookEventName: "PreToolUse", additionalContext: $ctx}}' 2>/dev/null || true
exit 0
