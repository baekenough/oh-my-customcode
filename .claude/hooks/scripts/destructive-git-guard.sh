#!/bin/bash
# R001/R021 destructive git guard hook
# Warns before commands that can discard working tree, untracked files, or branches.
# Advisory tier only: emits guidance, records PPID-scoped warnings, exits 0.
# Channel (#1885): #1775 probe B measured CC 2.1.310, `claude -p`, haiku, bypassPermissions, project setting
# sources, one run, a PreToolUse Bash hook: exit-0 stderr did not reach the model, stdout JSON
# hookSpecificOutput.additionalContext did. Interactive sessions, other models and other versions were not
# measured. This guard delivers advice via stdout JSON hookSpecificOutput.additionalContext. No stdin passthrough, no stderr.
#
# PPID Scoping Convention:
#   Session-scoped temp files MUST use $PPID (Claude Code parent PID), not $$.
#   Pattern: ${OMC_STATE_DIR}/.claude-{purpose}-${PPID} (per-user state directory, #2048)

# Ignore SIGXFSZ: under `ulimit -f 0` the default action kills the shell (measured rc 153, advisory lost); ignored, a failed state write only returns EFBIG and the guard still exits 0.
trap '' XFSZ
input=$(cat)
if command -v jq >/dev/null 2>&1; then
  command_text=$(printf '%s\n' "$input" | jq -r '.tool_input.command // ""' 2>/dev/null)
elif command -v python3 >/dev/null 2>&1; then
  # python3 -c, not a here-doc: bash 3.2 backs a here-doc with a temp file, which fails under `ulimit -f 0`
  # ("cannot create temp file for here document: File too large", measured) and loses the advisory.
  command_text=$(INPUT_JSON="$input" python3 -c 'import json, os
try:
    data = json.loads(os.environ.get("INPUT_JSON", ""))
    print(data.get("tool_input", {}).get("command", ""))
except Exception:
    print("")' 2>/dev/null)
else
  command_text=""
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

VIOLATION_FILE="${OMC_STATE_DIR}/.claude-destructive-git-guard-${PPID}"
matched=""
ctx=""
add() { if [ -z "$ctx" ]; then ctx="$1"; else ctx="${ctx}"$'\n'"$1"; fi; }
# has <ERE>: does any line match? POSIX classes only (BSD/GNU differ on \b, \s). `>/dev/null`, not -q: -q stops at the first match and, with SIGPIPE ignored, printf then writes "write error" to stderr (bash 3.2.57, >64 KB).
has() { printf '%s\n' "$command_text" | grep -E "$1" >/dev/null; }
# kw <word>: cheap literal pre-filter (no grep spawn) - every pattern below needs its subcommand word.
kw() { case "$command_text" in *"$1"*) return 0 ;; esac; return 1; }

# Tier 1 (modelled forms). The `git` token may follow start-of-line, a shell separator, whitespace,
# `/` (path-qualified binary), `(` (subshell / `$(`), a backtick or a quote (`sh -c "git ..."`,
# `ssh host 'git ...'`); letters before it (xgit, legit) do not count. Between `git` and the subcommand: the global options GIT_OPT models (#1887 A2).
GIT_BOUND='(^|[;&|/(`"'"'"'[:space:]])'
GIT_VAL='("[^"]*"|'"'"'[^'"'"']*'"'"'|[^[:space:]]+)'
GIT_OPT="(-C[[:space:]]+${GIT_VAL}|-c[[:space:]]+${GIT_VAL}|--(git-dir|work-tree|namespace|super-prefix|config-env|attr-source)[[:space:]]+${GIT_VAL}|--[A-Za-z][-A-Za-z0-9]*(=${GIT_VAL})?|-[pP])"
GIT_PFX="${GIT_BOUND}git([[:space:]]+${GIT_OPT})*[[:space:]]+"
# Right edge of the last token: whitespace, end of line, a separator, `)` or a closing quote/backtick,
# so `(git reset --hard)`, `$(git clean -fd)` and `git reset --hard;` are seen.
GIT_END='([[:space:];&|)`"'"'"']|$)'

# Tier 2 (fail-closed, unmodelled forms): a boundary-delimited `git` token, the destructive
# subcommand word (optionally quoted) and its destructive flag later in the same simple command
# (no ; & | in between). Over-warning is acceptable for this advisory guard.
T2_EDGE='[[:space:]"'"'"']'
T2_QUOTE='["'"'"']?'
T2_HEAD="${GIT_BOUND}git[[:space:]]+([^;&|]*${T2_EDGE})?${T2_QUOTE}"
T2_GAP="${T2_QUOTE}[[:space:]]+([^;&|]*${T2_EDGE})?"
T2_END="$GIT_END"
# `restore` has no discriminating flag, so its tier-2 form is narrower: only option-like, $-expanded,
# quoted or backtick tokens may sit between `git` and `restore` (keeps `git commit -m "restore x"` silent).
T2_RESTORE="${GIT_BOUND}git([[:space:]]+[-\$\"'\`][^[:space:]]*)*[[:space:]]+${T2_QUOTE}restore${T2_QUOTE}${T2_END}"

# tier records which pass produced the match; it is written to the state line as a trailing ` tier=<1|2>`.
tier=1
# Pass 1: tier 1, original branch order and labels.
if kw reset && has "${GIT_PFX}reset[[:space:]]+--hard${GIT_END}"; then
  matched="git reset --hard"
elif kw clean && has "${GIT_PFX}clean[[:space:]]+([^;&|]*[[:space:]])?(-[A-Za-z]*f[A-Za-z]*|--force)${GIT_END}"; then
  matched="git clean"
elif kw restore && has "${GIT_PFX}restore([[:space:]]+--[^;&|[:space:]]+)*([[:space:]]+(\.|\*|/|--worktree|--staged))*${GIT_END}"; then
  matched="git restore"
elif kw checkout && has "${GIT_PFX}checkout[[:space:]]+--[[:space:]]+(\.|\*|/)${GIT_END}"; then
  matched="git checkout -- ."
elif kw branch && has "${GIT_PFX}branch[[:space:]]+-D${GIT_END}"; then
  matched="git branch -D"
fi

# Pass 2: tier 2, only when tier 1 found nothing and the text has a `git` token at all.
if [ -z "$matched" ] && kw git; then
  tier=2
  if kw reset && has "${T2_HEAD}reset${T2_GAP}--hard${T2_END}"; then
    matched="git reset --hard"
  elif kw clean && has "${T2_HEAD}clean${T2_GAP}(-[A-Za-z]*f[A-Za-z]*|--force)${T2_END}"; then
    matched="git clean"
  elif kw restore && has "$T2_RESTORE"; then
    matched="git restore"
  elif kw checkout && has "${T2_HEAD}checkout${T2_GAP}--[[:space:]]+(\.|\*|/)${T2_END}"; then
    matched="git checkout -- ."
  elif kw branch && has "${T2_HEAD}branch${T2_GAP}-D${T2_END}"; then
    matched="git branch -D"
  fi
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

if [ -n "$matched" ]; then
  add "[Hook] DESTRUCTIVE GIT WARNING: detected '$matched' in Bash command"
  add "[Hook] Advisory only (R021): command is not blocked, but it may discard local work."
  add "[Hook] Before proceeding, verify git status and preserve work with git stash or a WIP commit."
  add "[Hook] Recovery: use 'git reflog' to find prior HEADs; for deleted branches, check 'git reflog --all'."

  if kw branch && { has "${GIT_PFX}branch[[:space:]]+-D${GIT_END}" || has "${T2_HEAD}branch${T2_GAP}-D${T2_END}"; }; then
    add "[Hook] Branch deletion note: prefer 'git branch -d' first so Git checks for unmerged commits."
  fi

  # State writes are silent and non-fatal (no stderr, no abort). #2021: the state file is used only
  # when state_ok accepts it; a refused path is skipped and counts 0.
  state_append "$VIOLATION_FILE" "$(date -u +%Y-%m-%dT%H:%M:%SZ) $matched tier=$tier" 2>/dev/null || true
  # Count only lines NOT ending ` tier=2`: tier-1 lines and legacy untiered lines (written before the suffix existed) count; tier-2 warnings are still emitted and recorded but not counted.
  violation_count=0
  if state_ok "$VIOLATION_FILE"; then violation_count=$(grep -c -v ' tier=2$' "$VIOLATION_FILE" 2>/dev/null); fi
  # Sanitize to the first line, digits only, else 0: after a failed write (EFBIG) the shell's unflushed printf buffer can leak into the substitution and make `[` print "integer expression expected".
  violation_count=${violation_count%%$'\n'*}
  case "$violation_count" in ''|*[!0-9]*) violation_count=0 ;; esac
  # Count line once per session: count >= 3 AND the atomic marker claim wins (parallel-safe).
  if [ "${violation_count:-0}" -ge 3 ] && claim_dir "${OMC_STATE_DIR}/.claude-destructive-git-threshold-${PPID}"; then
    add "[Hook] First-tier destructive git warnings: ${violation_count} this session (second-tier warnings are emitted and recorded but not counted; advisory telemetry; R021 promotion needs user approval)"
  fi
fi

# Emit advisory to the model (#1885); silent when nothing matched.
if [ -n "$ctx" ]; then
  if command -v jq >/dev/null 2>&1; then
    jq -cn --arg ctx "$ctx" '{hookSpecificOutput:{hookEventName:"PreToolUse",additionalContext:$ctx}}'
  elif command -v python3 >/dev/null 2>&1; then
    CTX="$ctx" python3 -c 'import json,os; print(json.dumps({"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":os.environ["CTX"]}}))'
  fi
fi
exit 0
