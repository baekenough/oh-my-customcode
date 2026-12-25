#!/bin/bash
set -euo pipefail

# Session Environment Check Hook
# Trigger: SessionStart
# Purpose: Check availability of codex CLI and the Agent Teams env-var INTENT (#1588),
#          report via stderr
# Protocol: stdin JSON -> stdout pass-through (byte for byte), exit 0 always

# stdin waits on fd 3 and is copied to stdout at the end: a shell variable would drop NUL bytes and
# trailing newlines. Everything in between reads /dev/null.
{ exec 3<&0; } 2>/dev/null || exec 3</dev/null
exec </dev/null

# grep takes no options (colours, say) from the environment: neither the variable nor a function.
unset -v GREP_OPTIONS
unset -f grep

# The question of the drift check, asked before any `cd` because GIT_DIR may be relative: git's
# directory, the commit of HEAD and the top level (none in a bare repository), one per line. Asked a
# second time only for git's own words when something is missing.
start_dir=${CLAUDE_PROJECT_DIR:-$PWD}
ask_git() { git -C "$start_dir" rev-parse --absolute-git-dir 'HEAD^{commit}' --show-toplevel; }
git_answer=$(ask_git 2>/dev/null; echo .) # the dot keeps the line breaks that $(...) strips
git_answer=${git_answer%.}
git_answer=${git_answer%$'\n'}
git_reason=$(ask_git 2>&1 >/dev/null | head -1) || true

# Anchor cwd to the project root (#1770): hooks may be launched from a subdirectory.
# Fallback is the git toplevel (or pwd), NOT the script location: tests run these scripts
# from a tmp cwd with inherited env. (schema-validator.sh/skill-count-reminder.sh instead
# use a script-location fallback.) The guarded cd must not abort under set -e (e.g. mode-000 dir).
ROOT="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
{ [ -d "$ROOT" ] && cd -P -- "$ROOT"; } 2>/dev/null || true

echo "" >&2
echo "--- [Session Environment Check] ---" >&2

# Check codex CLI availability
CODEX_STATUS="unavailable"
if command -v codex >/dev/null 2>&1; then
  if [ -n "${OPENAI_API_KEY:-}" ]; then
    CODEX_STATUS="available (authenticated)"
  else
    CODEX_STATUS="installed but OPENAI_API_KEY not set"
  fi
fi

# Check Gemini CLI availability
GEMINI_STATUS="unavailable"
if command -v gemini >/dev/null 2>&1; then
  if [ -n "${GOOGLE_API_KEY:-}" ] || [ -n "${GEMINI_API_KEY:-}" ]; then
    GEMINI_STATUS="available (authenticated)"
  else
    GEMINI_STATUS="installed (gcloud auth may be available)"
  fi
fi

# Check Agent Teams ENV-VAR INTENT — NOT activation (#1588)
#
# R018 Detection (.claude/rules/MUST-agent-teams.md) resolves Agent Teams as ACTIVE only when
# CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1 AND TeamCreate is present in the tool list.
# A shell hook CANNOT observe the tool list. MEASURED against @anthropic-ai/claude-code 2.1.233:
#   * SessionStart stdin carries only
#     {session_id, transcript_path, cwd, permission_mode, agent_id, agent_type,
#      hook_event_name, source, model} — NO hook event carries a tool inventory.
#   * availability additionally requires a remote gate and a plan entitlement, neither of
#     which is cached on disk, so the shell cannot read them either.
# The env var is NECESSARY-BUT-NOT-SUFFICIENT. Reporting "enabled" here made
# agent-teams-advisor.sh recommend TeamCreate in an environment where that tool does not exist.
#
# VALUE CONTRACT: agent-teams-advisor.sh reads this via `grep "agent_teams=" | cut -d= -f2`,
# so the value MUST NOT contain '='.
AGENT_TEAMS_STATUS="disabled"
if [ "${CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS:-0}" = "1" ]; then
  AGENT_TEAMS_STATUS="env-set"
  # Escape hatch: the operator has MEASURED TeamCreate in the live tool list (R020 — "the tool
  # exists" is itself a claim requiring measurement). This is the only path that may report
  # activation, because only a human/model can see the tool list.
  if [ "${OMCUSTOM_AGENT_TEAMS_VERIFIED:-0}" = "1" ]; then
    AGENT_TEAMS_STATUS="enabled"
  fi
fi

# Claude Code version detection
CLAUDE_VERSION="unknown"
if command -v claude >/dev/null 2>&1; then
  CLAUDE_VERSION=$(claude --version 2>/dev/null | head -1 | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' || echo "unknown")
fi

# version_at_least VERSION MINIMUM -> rc 0 when VERSION is MINIMUM or newer.
version_at_least() {
  [ "$(printf '%s\n' "$2" "$1" | sort -V | head -1)" = "$2" ]
}

# Version compatibility check
MIN_COMPAT_VERSION="2.1.63"
COMPAT_STATUS="unknown"
if [ "$CLAUDE_VERSION" != "unknown" ]; then
  if version_at_least "$CLAUDE_VERSION" "$MIN_COMPAT_VERSION"; then
    COMPAT_STATUS="compatible"
  else
    COMPAT_STATUS="outdated"
  fi
fi

# v2.1.88+ features notice
if [ "$CLAUDE_VERSION" != "unknown" ]; then
  if version_at_least "$CLAUDE_VERSION" 2.1.88; then
    if [ -z "${CLAUDE_CODE_NO_FLICKER:-}" ]; then
      echo "  [v2.1.88] Tip: CLAUDE_CODE_NO_FLICKER=1 for flicker-free rendering" >&2
    fi
  fi
fi

# Git workflow reminder
CURRENT_BRANCH="unknown"
if command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  CURRENT_BRANCH=$(git branch --show-current 2>/dev/null || echo "unknown")
fi

# When HOME is unset, empty or not an absolute path, nothing is kept under it (no mkdir, no file)
# instead of writing to "/.claude/..." (#1775; same rule as the self-update cache below).
HOME_ABSOLUTE=false
case "${HOME:-}" in
  /*) HOME_ABSOLUTE=true ;;
esac

# --- CI Status Check ---
# Check last CI run status if gh CLI is available.
# Skipped when HOME is not absolute (HOME_ABSOLUTE, set above): external CLIs keep state under
# $HOME and would write it into the cwd (the project dir) instead (#1775).
if [ "$HOME_ABSOLUTE" = true ] && command -v gh &>/dev/null; then
  ci_status=$(gh run list --limit 1 --json conclusion -q '.[0].conclusion' 2>/dev/null || echo "unknown")
  ci_name=$(gh run list --limit 1 --json name -q '.[0].name' 2>/dev/null || echo "unknown")
  if [ "$ci_status" = "failure" ]; then
    echo "[Session] ⚠ WARNING: Last CI run FAILED (${ci_name}) — check before pushing" >&2
  elif [ "$ci_status" = "success" ]; then
    echo "[Session] CI: last run passed (${ci_name})" >&2
  elif [ "$ci_status" != "unknown" ]; then
    echo "[Session] CI: last run status: ${ci_status} (${ci_name})" >&2
  fi
fi

# Update availability check (local cache only — no network calls)
OMCUSTOM_UPDATE_STATUS="unknown"
INSTALLED_VERSION=""
CACHED_LATEST=""

# Extract a "<key>": "<value>" pair from a JSON file using grep only (no jq dependency).
# EVERY grep here is guarded with `|| printf ''`: this script runs under `set -euo pipefail`,
# where an unmatched grep exits 1 and (via pipefail) kills the ENTIRE SessionStart hook —
# measured as exit 1 with 0 bytes of stdout and 11 failing tests, including the script's own
# "should always exit with code 0" contract (#1570).
json_string_field() {
  local file="$1" key="$2"
  grep -o "\"${key}\"[[:space:]]*:[[:space:]]*\"[^\"]*\"" "$file" 2>/dev/null \
    | head -1 \
    | grep -o '"[^"]*"$' \
    | tr -d '"' \
    || printf ''
}

# Read installed version from .omcustomrc.json
if [ -f ".omcustomrc.json" ]; then
  INSTALLED_VERSION=$(json_string_field ".omcustomrc.json" "version")
fi

# Read cached latest version (no network call).
#
# Schema note (MEASURED 2026-08-10, #1570): TWO writers produce this exact path with
# DIFFERENT key names, and BOTH are current — neither is a legacy schema:
#   * .claude/hooks/scripts/omcustom-auto-update.sh → {"version","timestamp","source"}
#   * src/core/self-update.ts  writeCache()         → {"checkedAt","latestVersion"}
# The live cache on this machine was the auto-update shape ({source,timestamp,version}), so
# the hard-coded "latestVersion" lookup matched nothing. Read `latestVersion` first, then fall
# back to `version`. The `"version"` pattern includes the opening quote, so it cannot
# accidentally match the tail of `"latestVersion"`.
# Deliberate difference from the TS resolver (src/utils/home.ts resolveHomeDir falls back to
# the OS/passwd home): when HOME is unset, empty or not an absolute path, skip the cache
# entirely instead of reading "/.oh-my-customcode/..." (#1775).
CACHE_FILE=""
case "${HOME:-}" in
  /*) CACHE_FILE="$HOME/.oh-my-customcode/self-update-cache.json" ;;
esac
if [ -n "$CACHE_FILE" ] && [ -f "$CACHE_FILE" ]; then
  CACHED_LATEST=$(json_string_field "$CACHE_FILE" "latestVersion")
  if [ -z "$CACHED_LATEST" ]; then
    CACHED_LATEST=$(json_string_field "$CACHE_FILE" "version")
  fi
fi

if [ -n "$INSTALLED_VERSION" ] && [ -n "$CACHED_LATEST" ]; then
  if [ "$INSTALLED_VERSION" != "$CACHED_LATEST" ]; then
    # Simple version comparison using sort -V
    OLDER=$(printf '%s\n' "$INSTALLED_VERSION" "$CACHED_LATEST" | sort -V | head -1)
    if [ "$OLDER" = "$INSTALLED_VERSION" ] && [ "$INSTALLED_VERSION" != "$CACHED_LATEST" ]; then
      OMCUSTOM_UPDATE_STATUS="available"
    else
      OMCUSTOM_UPDATE_STATUS="up-to-date"
    fi
  else
    OMCUSTOM_UPDATE_STATUS="up-to-date"
  fi
elif [ -n "$INSTALLED_VERSION" ]; then
  OMCUSTOM_UPDATE_STATUS="no-cache"
else
  OMCUSTOM_UPDATE_STATUS="not-installed"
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

# Drift Detection (#2130, #2134): compares HEAD of the repository that git opened with the one
# recorded at the last session, and says no more than git's answer and the record show:
#   same, changed  the record is a file that state_ok accepts, reads without error and holds exactly
#                  one commit id
#   no-record      the listing of the folder, read without error, lacks the name
#   not-compared   everything else, with the reason
# The record is named by the hash of git's directory, so no repository writes the record of another.
# state_write replaces it by rename and never follows a link; mktemp makes it 0600 on purpose (no
# other user needs it), and leaves a few bytes behind when the hook is killed in between (accepted).
DRIFT_STATUS="not-compared"
shown() { printf '%s' "${1//[[:cntrl:]]/?}"; }
nl=$'\n'
commit_id='[[:xdigit:]]{40}|[[:xdigit:]]{64}'
answer_form="^([^$nl]+)$nl($commit_id)($nl(.*))?\$"
commit_line="$nl($commit_id)($nl|\$)"
if [ -z "$git_answer" ]; then
  DRIFT_TEXT="git opened no repository from $(shown "$start_dir"): $(shown "$git_reason")"
elif ! [[ $git_answer =~ $commit_line ]]; then
  # git repeats what it cannot resolve.
  DRIFT_TEXT="HEAD of $(shown "${git_answer%"$nl"HEAD^*}") not compared: $(shown "$git_reason")"
elif ! [[ $git_answer =~ $answer_form ]]; then
  DRIFT_TEXT="HEAD of $(shown "$start_dir") not compared: the repository path contains a line break"
else
  REPO_DIR=${BASH_REMATCH[1]}
  CURRENT_HEAD=${BASH_REMATCH[2]}
  DRIFT_TEXT="HEAD of $(shown "${BASH_REMATCH[4]:-$REPO_DIR}")"
  # One name per directory: a GIT_DIR or .git file may spell it in another letter case, which only
  # /bin/pwd puts right (`pwd -P` of bash 3.2 repeats the spelling).
  real_dir=$(cd -P -- "$REPO_DIR" 2>/dev/null && /bin/pwd -P && echo .) && REPO_DIR=${real_dir%"$nl".}
  # `md5` on macOS, `md5sum` where there is no `md5`.
  digest=$(printf 'git-dir %s\n' "$REPO_DIR" | md5 2>/dev/null) ||
    digest=$(printf 'git-dir %s\n' "$REPO_DIR" | md5sum 2>/dev/null) || digest=""
  if [ "$HOME_ABSOLUTE" != true ]; then
    DRIFT_TEXT+=" not compared: HOME is not an absolute path"
  elif ! [[ $digest =~ [[:xdigit:]]{32} ]]; then
    DRIFT_TEXT+=" not compared: neither md5 nor md5sum gave a name for its record"
  else
    RECORD="$HOME/.claude/session-state/${BASH_REMATCH[0]}.last-head"
    mkdir -p "${RECORD%/*}" 2>/dev/null || true
    # A NUL byte becomes `?`, so it is not silently dropped; an upper-case id is the same commit.
    if state_ok "$RECORD" && LAST_HEAD=$(cat "$RECORD" 2>/dev/null | LC_ALL=C tr 'A-F\000' 'a-f?' 2>/dev/null) &&
      [[ $LAST_HEAD =~ ^($commit_id)$ ]]; then
      if [ "$LAST_HEAD" = "$CURRENT_HEAD" ]; then
        DRIFT_STATUS="same"
        DRIFT_TEXT+=" is the same as at the last recorded session"
      else
        DRIFT_STATUS="changed"
        DRIFT_TEXT+=" changed since the last recorded session"
        # Fails when the recorded commit no longer exists.
        new_commits=$(git --git-dir="$REPO_DIR" --work-tree="$REPO_DIR" rev-list --count "${LAST_HEAD}..${CURRENT_HEAD}" 2>/dev/null) &&
          DRIFT_TEXT+=" (new commits: ${new_commits})"
      fi
    # `find` matches whole names, whatever characters or colour settings are around; `-iname`,
    # because a file system that ignores letter case shows the name as it was created.
    elif listed=$(LC_ALL=C command find "${RECORD%/*}/" -maxdepth 1 -iname "${RECORD##*/}" 2>/dev/null) && [ -z "$listed" ]; then
      DRIFT_STATUS="no-record"
      DRIFT_TEXT="No recorded HEAD for ${DRIFT_TEXT#HEAD of }"
    else
      DRIFT_TEXT+=" not compared: the record ${RECORD} could not be read or verified"
    fi
    state_write "$RECORD" "$CURRENT_HEAD"
    [ "$(state_read "$RECORD")" = "$CURRENT_HEAD" ] ||
      echo "[Session] Could not save the current HEAD to ${RECORD}; the next session will not compare against this one" >&2
  fi
fi

# Write status to file for other hooks to reference. state_write replaces it through its own
# mktemp sibling and rename(2), never through a node planted at the predictable name (#2021);
# it adds the final newline, so the bytes match the former heredoc.
STATUS_FILE="${OMC_STATE_DIR}/.claude-env-status-${PPID}"
ENV_STATUS_CONTENT="codex=${CODEX_STATUS}
gemini=${GEMINI_STATUS}
agent_teams=${AGENT_TEAMS_STATUS}
git_branch=${CURRENT_BRANCH}
claude_version=${CLAUDE_VERSION}
compat_status=${COMPAT_STATUS}
drift_status=${DRIFT_STATUS}
omcustom_update=${OMCUSTOM_UPDATE_STATUS}"
state_write "$STATUS_FILE" "$ENV_STATUS_CONTENT"

# Report to stderr (visible in conversation)
echo "  codex CLI: ${CODEX_STATUS}" >&2
echo "  gemini CLI: ${GEMINI_STATUS}" >&2
echo "  Agent Teams: ${AGENT_TEAMS_STATUS}" >&2
if [ "$AGENT_TEAMS_STATUS" = "env-set" ]; then
  echo "    CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1 is set — this is INTENT, not activation." >&2
  echo "    R018 also requires TeamCreate in the tool list; a shell hook cannot observe it." >&2
  echo "    Confirm TeamCreate before treating R018 as active (OMCUSTOM_AGENT_TEAMS_VERIFIED=1)." >&2
fi
echo "  Claude Code: v${CLAUDE_VERSION} (${COMPAT_STATUS})" >&2
if [ "$COMPAT_STATUS" = "outdated" ]; then
  echo "  ⚠ Claude Code v${MIN_COMPAT_VERSION}+ recommended for full hook compatibility" >&2
fi
echo "" >&2
echo "  [Git Workflow Reminder]" >&2
echo "  Current branch: ${CURRENT_BRANCH}" >&2
if [ "$CURRENT_BRANCH" = "develop" ] || [ "$CURRENT_BRANCH" = "main" ] || [ "$CURRENT_BRANCH" = "master" ]; then
  echo "  ⚠ You are on a protected branch!" >&2
  echo "  ⚠ Create a feature branch before making changes:" >&2
  echo "    git checkout -b feat/your-feature develop" >&2
else
  echo "  ✓ Feature branch detected" >&2
fi
echo "  Rules: feature branch → commit → push → PR → merge" >&2
echo "" >&2

# Drift Detection report
echo "  [Drift Detection]" >&2
echo "  ${DRIFT_TEXT}" >&2
echo "" >&2
echo "  [Lockfile Drift]" >&2
echo "  Note: file-level lockfile drift (template hash changes) is checked via 'omcustom doctor'" >&2
echo "  Run 'omcustom doctor' to detect modified/removed template files since install." >&2
echo "------------------------------------" >&2

# SessionEnd hooks timeout (v2.1.74+)
if [ -z "${CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS:-}" ]; then
  echo "[SessionEnv] ⚠ CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS not set (default: 1500ms)" >&2
  echo "[SessionEnv] Recommend: export CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS=10000" >&2
fi

# Update Check report
echo "" >&2
echo "  [Update Check]" >&2
if [ -n "$INSTALLED_VERSION" ] && [ -n "$CACHED_LATEST" ]; then
  if [ "$OMCUSTOM_UPDATE_STATUS" = "available" ]; then
    echo "  ⚡ oh-my-customcode v${CACHED_LATEST} available (current: v${INSTALLED_VERSION})" >&2
    echo "     Run 'omcustom update' to apply" >&2
  else
    echo "  ✓ oh-my-customcode is up to date (v${INSTALLED_VERSION})" >&2
  fi
elif [ -n "$INSTALLED_VERSION" ]; then
  echo "  ℹ oh-my-customcode v${INSTALLED_VERSION} (run 'omcustom doctor --updates' to check for updates)" >&2
else
  echo "  ℹ oh-my-customcode not detected in this project" >&2
fi
echo "------------------------------------" >&2

# State directory refusal notice (#2048). The omcustom-state-dir block above refused the
# per-user state directory, so every hook that keeps state is running without it. Tell the model
# once per session through SessionStart additionalContext (the format claude-md-reinject.sh uses)
# instead of the stdin pass-through; the same text goes to stderr for the human.
if [ "$_omc_state_refused" = 1 ]; then
  state_notice="[omcustom-state-dir] The per-user state directory was refused: ${_omc_state_refused_path:+${_omc_state_refused_path}: }${_omc_state_refused_reason}.
Disabled until this is fixed (each fails open or stays silent, nothing blocks): the cost cap (cost-cap-advisor), the context budget gates (context-budget-advisor), the structured-dev-cycle stage gate (stage-blocker), and the state-backed advisories (stuck, stall, R010 and destructive-git counts, Agent Teams, model escalation, strategic compact, task-state restore after compaction).
Recovery: fix that directory, or start Claude Code with OMCUSTOM_STATE_DIR set to a directory you own with mode 0700. Nothing was chmod-ed, deleted or followed."
  case "$_omc_state_refused_reason" in
    'has a mode other than owner-only'*)
      state_notice="${state_notice}
Fix for this directory (it is yours, only its mode is wrong): chmod 700 $(printf '%q' "$_omc_state_refused_path")"
      ;;
  esac
  printf '%s\n' "$state_notice" >&2
  if jq -cn --arg ctx "$state_notice" \
    '{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $ctx}}' 2>/dev/null; then
    # Read stdin to its end all the same, so that the writer never meets a closed pipe.
    cat <&3 >/dev/null 2>&1 || true
    exit 0
  fi
fi

# Pass through
cat <&3 || true
exit 0
