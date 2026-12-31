#!/bin/bash
# Session Auto-Fix — SessionStart command hook (#838)
# Detects previous session issues: uncommitted changes, template sync,
# CLAUDE.md counts, gitignore blocking, wiki staleness, broken skill refs.
# Protocol: stdin is read and not used; nothing on stdout, exit 0 always
# Time budget: <3s

# Read to the end: else the writer gets a broken pipe.
command cat >/dev/null

# Anchor cwd to the project root (#1770): hooks may be launched from a subdirectory.
# Fallback is the git toplevel (or pwd), NOT the script location: tests run these scripts
# from a tmp cwd with inherited env. (schema-validator.sh instead uses a
# script-location fallback.) The guarded cd must not abort under set -e (e.g. mode-000 dir).
ROOT="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
{ [ -d "$ROOT" ] && cd "$ROOT"; } 2>/dev/null || true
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

FIXES_FILE="${OMC_STATE_DIR}/.claude-session-fixes-${PPID}"
LOG_DIR=".claude/outputs/session-fixes"
ISSUES=()
FIXES=()
ISSUE_COUNT=0
FIX_COUNT=0

# Utility: add issue
add_issue() {
  ISSUES+=("$1")
  ISSUE_COUNT=$((ISSUE_COUNT + 1))
}

add_fix() {
  FIXES+=("$1")
  FIX_COUNT=$((FIX_COUNT + 1))
}

# ─── Check 1: Uncommitted changes ───
uncommitted=$(git status --porcelain 2>/dev/null | head -20)
if [ -n "$uncommitted" ]; then
  count=$(echo "$uncommitted" | wc -l | tr -d ' ')
  add_issue "uncommitted:${count} uncommitted changes detected"
fi

# ─── Check 2: Template sync (lightweight count comparison) ───
if [ -d "templates/.claude/agents" ] && [ -d ".claude/agents" ]; then
  src_agents=$(ls .claude/agents/*.md 2>/dev/null | wc -l | tr -d ' ')
  tpl_agents=$(ls templates/.claude/agents/*.md 2>/dev/null | wc -l | tr -d ' ')
  if [ "$src_agents" != "$tpl_agents" ]; then
    add_issue "template-sync:Agent count mismatch (source:${src_agents} vs template:${tpl_agents})"
  fi

  src_skills=$(find .claude/skills -name "SKILL.md" 2>/dev/null | wc -l | tr -d ' ')
  tpl_skills=$(find templates/.claude/skills -name "SKILL.md" 2>/dev/null | wc -l | tr -d ' ')
  if [ "$src_skills" != "$tpl_skills" ]; then
    add_issue "template-sync:Skill count mismatch (source:${src_skills} vs template:${tpl_skills})"
  fi

  src_rules=$(ls .claude/rules/*.md 2>/dev/null | wc -l | tr -d ' ')
  tpl_rules=$(ls templates/.claude/rules/*.md 2>/dev/null | wc -l | tr -d ' ')
  if [ "$src_rules" != "$tpl_rules" ]; then
    add_issue "template-sync:Rule count mismatch (source:${src_rules} vs template:${tpl_rules})"
  fi

  src_guides=$(find guides -mindepth 1 -maxdepth 1 -type d 2>/dev/null | wc -l | tr -d ' ')
  tpl_guides=$(find templates/guides -mindepth 1 -maxdepth 1 -type d 2>/dev/null | wc -l | tr -d ' ')
  if [ "$src_guides" != "$tpl_guides" ]; then
    add_issue "template-sync:Guide count mismatch (source:${src_guides} vs template:${tpl_guides})"
  fi
fi

# ─── Check 3: CLAUDE.md count validation ───
if [ -f "CLAUDE.md" ]; then
  actual_agents=$(ls .claude/agents/*.md 2>/dev/null | wc -l | tr -d ' ')
  doc_agents=$(grep -oE '[0-9]+ 파일\)' CLAUDE.md | head -1 | grep -oE '[0-9]+' || echo "0")
  if [ "$actual_agents" != "$doc_agents" ] && [ "$doc_agents" != "0" ]; then
    add_issue "claude-md:Agent count in CLAUDE.md ($doc_agents) != actual ($actual_agents)"
  fi
fi

# ─── Check 4: Gitignore blocking new .claude/ files ───
new_files=$(git ls-files --others --exclude-standard .claude/ 2>/dev/null | head -5)
ignored_new=""
if [ -n "$new_files" ]; then
  while IFS= read -r f; do
    if git check-ignore --quiet "$f" 2>/dev/null; then
      ignored_new="${ignored_new}${f}\n"
    fi
  done <<< "$new_files"
fi
if [ -n "$ignored_new" ]; then
  add_issue "gitignore:New .claude/ files blocked by .gitignore"
fi

# ─── Check 5: Wiki staleness (lightweight) ───
if [ -d "wiki" ]; then
  missing_wiki=0
  for agent in .claude/agents/*.md; do
    name=$(basename "$agent" .md)
    if [ ! -f "wiki/agents/${name}.md" ]; then
      missing_wiki=$((missing_wiki + 1))
    fi
  done
  if [ "$missing_wiki" -gt 0 ]; then
    add_issue "wiki-stale:${missing_wiki} agent(s) missing wiki pages"
  fi
fi

# ─── Check 6: Broken skill references (lightweight) ───
# Parses BOTH frontmatter forms (#1640):
#   inline : skills: [a, b]
#   block  : skills:
#              - a
#              - b
# Emits one skill name per line. Scans the YAML frontmatter only (stops at the
# closing "---"), so a "skills:" line in the agent body is never parsed.
parse_agent_skills() {
  awk '
    BEGIN {
      SQ = sprintf("%c", 39); DQ = sprintf("%c", 34)
      infm = 0; inskills = 0
    }
    function clean(s) {
      sub(/[[:space:]]*#.*$/, "", s)
      gsub(SQ, "", s); gsub(DQ, "", s)
      gsub(/[[:space:]]/, "", s)
      return s
    }
    NR == 1 { if ($0 ~ /^---[[:space:]]*$/) infm = 1; next }
    infm == 0 { exit }
    /^---[[:space:]]*$/ { exit }
    inskills == 1 {
      if ($0 ~ /^[[:space:]]+-[[:space:]]*/) {
        item = $0
        sub(/^[[:space:]]+-[[:space:]]*/, "", item)
        item = clean(item)
        if (item != "") print item
        next
      }
      if ($0 ~ /^[[:space:]]*$/) next
      inskills = 0
    }
    /^skills:/ {
      rest = $0
      sub(/^skills:[[:space:]]*/, "", rest)
      sub(/[[:space:]]*#.*$/, "", rest)
      if (rest ~ /^\[/) {
        sub(/^\[/, "", rest); sub(/\][[:space:]]*$/, "", rest)
        n = split(rest, arr, ",")
        for (i = 1; i <= n; i++) {
          s = clean(arr[i])
          if (s != "") print s
        }
      } else if (rest == "") {
        inskills = 1
      }
      next
    }
  ' "$1"
}

broken_refs=0
for agent in .claude/agents/*.md; do
  [ -f "$agent" ] || continue
  while IFS= read -r skill; do
    if [ -n "$skill" ] && [ ! -f ".claude/skills/${skill}/SKILL.md" ]; then
      broken_refs=$((broken_refs + 1))
    fi
  done <<< "$(parse_agent_skills "$agent")"
done
if [ "$broken_refs" -gt 0 ]; then
  add_issue "broken-refs:${broken_refs} broken skill reference(s) in agent frontmatter"
fi

# ─── Report ───
if [ "$ISSUE_COUNT" -gt 0 ]; then
  echo "[Session Auto-Fix] ${ISSUE_COUNT} issue(s) detected:" >&2
  for issue in "${ISSUES[@]}"; do
    type="${issue%%:*}"
    msg="${issue#*:}"
    echo "  ⚠ [${type}] ${msg}" >&2
  done
  if [ "$FIX_COUNT" -gt 0 ]; then
    echo "[Session Auto-Fix] Auto-fixed ${FIX_COUNT} item(s):" >&2
    for fix in "${FIXES[@]}"; do
      echo "  ✓ ${fix}" >&2
    done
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

# ─── Write findings for prompt hook ───
# state_write replaces the file through its own mktemp sibling and rename(2), never through a
# node planted at the predictable name (#2021).
if command -v jq >/dev/null 2>&1; then
  issues_json=$(printf '%s\n' "${ISSUES[@]}" | jq -R . | jq -s .)
  fixes_json=$(printf '%s\n' "${FIXES[@]}" | jq -R . | jq -s .)
  state_write "$FIXES_FILE" "{\"issue_count\":${ISSUE_COUNT},\"fix_count\":${FIX_COUNT},\"issues\":${issues_json},\"fixes\":${fixes_json}}"
else
  state_write "$FIXES_FILE" "{\"issue_count\":${ISSUE_COUNT},\"fix_count\":${FIX_COUNT}}"
fi

# ─── JSONL log ───
# Not while an `omcustom init` is unfinished: nothing is written into the project then.
marker=.omcustom-init-unfinished.json
if [ -e "$marker" ] || [ -L "$marker" ]; then exit 0; fi
mkdir -p "$LOG_DIR" 2>/dev/null
# Subshell: see state_append.
(echo "{\"date\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"issue_count\":${ISSUE_COUNT},\"fix_count\":${FIX_COUNT}}" >> "${LOG_DIR}/$(date +%Y-%m-%d).jsonl") >/dev/null 2>&1

exit 0
