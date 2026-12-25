#!/bin/bash
set -euo pipefail

# Session Environment Check Hook
# Trigger: SessionStart
# Purpose: Check availability of codex CLI and the Agent Teams env-var INTENT (#1588),
#          report via stderr
# Protocol: stdin JSON -> stdout pass-through, exit 0 always

input=$(cat)

# Anchor cwd to the project root (#1770): hooks may be launched from a subdirectory.
# Fallback is the git toplevel (or pwd), NOT the script location: tests run these scripts
# from a tmp cwd with inherited env. (schema-validator.sh/skill-count-reminder.sh instead
# use a script-location fallback.) The guarded cd must not abort under set -e (e.g. mode-000 dir).
ROOT="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
{ [ -d "$ROOT" ] && cd "$ROOT"; } 2>/dev/null || true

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

# Version compatibility check
MIN_COMPAT_VERSION="2.1.63"
COMPAT_STATUS="unknown"
if [ "$CLAUDE_VERSION" != "unknown" ]; then
  if printf '%s\n' "$MIN_COMPAT_VERSION" "$CLAUDE_VERSION" | sort -V | head -1 | grep -q "^${MIN_COMPAT_VERSION}$"; then
    COMPAT_STATUS="compatible"
  else
    COMPAT_STATUS="outdated"
  fi
fi

# v2.1.88+ features notice
if [ "$CLAUDE_VERSION" != "unknown" ]; then
  if printf '%s\n' "2.1.88" "$CLAUDE_VERSION" | sort -V | head -1 | grep -q "^2\.1\.88$"; then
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

# Drift Detection: compare git HEAD between sessions
DRIFT_STATUS="not-git"
# When HOME is unset, empty or not an absolute path, skip the session-state write entirely
# (no mkdir, no state file; drift stays "not-git") instead of aborting under set -eu or
# writing to "/.claude/..." (#1775; same rule as the self-update cache below).
HOME_ABSOLUTE=false
case "${HOME:-}" in
  /*) HOME_ABSOLUTE=true ;;
esac
if [ "$HOME_ABSOLUTE" = true ] && command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  SESSION_STATE_DIR="$HOME/.claude/session-state"
  # Drift state is best-effort and never ends the hook. One rule decides what may be claimed
  # (#2130, #2134):
  #   clean, drifted  a hash, and at the state path this user's own regular file (not a link, one
  #                   name) that reads without error and holds exactly one commit id
  #   first-session   a hash, a folder this user can search and write, and no such name in it
  #   not-compared    everything else in a repository that has a commit
  # A repository without any commit keeps "not-git". A linked ~/.claude or session-state folder is
  # followed; a linked state file is not.
  mkdir -p "$SESSION_STATE_DIR" 2>/dev/null || true

  # The hash is the first 8 hex characters of the md5 of `pwd` plus a newline: `md5` on macOS,
  # `md5sum` where there is no `md5`. The 32-hex digest is picked out of the output first and cut
  # afterwards. Without a hash no state file is used, so projects never share a nameless one.
  PROJECT_HASH=$(echo "$(pwd)" | md5 2>/dev/null) ||
    PROJECT_HASH=$(echo "$(pwd)" | md5sum 2>/dev/null) || PROJECT_HASH=""
  PROJECT_HASH=$(printf '%s\n' "$PROJECT_HASH" | grep -oE '[a-f0-9]{32}' | cut -c1-8) || PROJECT_HASH=""
  [[ $PROJECT_HASH =~ ^[a-f0-9]{8}$ ]] || PROJECT_HASH=""
  STATE_FILE="${SESSION_STATE_DIR}/${PROJECT_HASH}.last-head"

  CURRENT_HEAD=$(git log -1 --format="%H" 2>/dev/null || echo "")

  if [ -n "$CURRENT_HEAD" ]; then
    DRIFT_STATUS="not-compared"
  elif [ -n "$(git for-each-ref --count=1 --format='%(refname)' 2>/dev/null)" ]; then
    # There are commits, but HEAD cannot be read.
    DRIFT_STATUS="not-compared"
  fi

  if [ -n "$CURRENT_HEAD" ] && [ -n "$PROJECT_HASH" ]; then
    # `find` does not follow a link, so -type f refuses one.
    if [ -n "$(command find "$STATE_FILE" -prune -type f -user "$(command id -u 2>/dev/null)" -links 1 2>/dev/null)" ]; then
      if LAST_HEAD=$(cat "$STATE_FILE" 2>/dev/null) && [[ $LAST_HEAD =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]]; then
        if [ "$LAST_HEAD" = "$CURRENT_HEAD" ]; then
          DRIFT_STATUS="clean"
        else
          DRIFT_STATUS="drifted"
          NEW_COMMITS=$(git rev-list --count "${LAST_HEAD}..${CURRENT_HEAD}" 2>/dev/null || echo "?")
          # git diff fails when LAST_HEAD no longer exists, and takes SIGPIPE when head closes a
          # long list; neither may end the hook.
          CHANGED_FILES=$({ git diff --name-only "${LAST_HEAD}..${CURRENT_HEAD}" 2>/dev/null || true; } | head -10)
        fi
      fi
    elif [ -d "$SESSION_STATE_DIR" ] && [ -w "$SESSION_STATE_DIR" ] && [ -x "$SESSION_STATE_DIR" ] &&
      # A failed lookup is not absence (`! -e` is true then too): the folder's listing, read
      # without an error, must lack the name.
      state_names=$(command ls -A "$SESSION_STATE_DIR" 2>/dev/null) &&
      [[ $'\n'$state_names$'\n' != *$'\n'"${PROJECT_HASH}.last-head"$'\n'* ]]; then
      DRIFT_STATUS="first-session"
    fi

    # Save the current HEAD: a temporary file renamed over the state path, so nothing already there
    # is opened or written through (GNU `mv -T`, else BSD `mv -h`: a link is replaced, not
    # followed). A directory there is left alone. The temporary name ends in a random suffix, so it
    # is never read as a state file.
    head_saved=false
    if { [ -L "$STATE_FILE" ] || [ ! -d "$STATE_FILE" ]; } &&
      state_tmp=$(command mktemp "${STATE_FILE}.XXXXXX" 2>/dev/null); then
      if { printf '%s\n' "$CURRENT_HEAD" >"$state_tmp"; } 2>/dev/null &&
        { command mv -fT "$state_tmp" "$STATE_FILE" 2>/dev/null ||
          command mv -fh "$state_tmp" "$STATE_FILE" 2>/dev/null; }; then
        head_saved=true
      else
        command rm -f "$state_tmp" 2>/dev/null || true
      fi
    fi
    [ "$head_saved" = true ] ||
      echo "[Session] Could not save the current HEAD to ${STATE_FILE}; the next session will not compare against this one" >&2
  fi
fi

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
case "$DRIFT_STATUS" in
  drifted)
    echo "  ⚠ Repository changed since last session" >&2
    echo "  New commits: ${NEW_COMMITS}" >&2
    if [ -n "${CHANGED_FILES:-}" ]; then
      echo "  Changed files:" >&2
      echo "$CHANGED_FILES" | while IFS= read -r file; do
        echo "    - ${file}" >&2
      done
    fi
    ;;
  clean)
    echo "  ✓ No changes since last session" >&2
    ;;
  not-compared)
    echo "  ⚠ Could not read the last session's HEAD; changes since then are unknown" >&2
    ;;
  first-session)
    echo "  First session for this project" >&2
    ;;
  not-git)
    echo "  Skipped (not a git repository)" >&2
    ;;
esac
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
    exit 0
  fi
fi

# Pass through
printf '%s\n' "$input"
exit 0
