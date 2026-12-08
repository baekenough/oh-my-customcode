#!/bin/bash
# Session Auto-Fix — SessionStart command hook (#838)
# Detects previous session issues: uncommitted changes, template sync,
# CLAUDE.md counts, gitignore blocking, wiki staleness, broken skill refs.
# Protocol: stdin JSON -> stdout pass-through, exit 0 always
# Time budget: <3s

input=$(cat)

# Anchor cwd to the project root (#1770): hooks may be launched from a subdirectory.
# Fallback is the git toplevel (or pwd), NOT the script location: tests run these scripts
# from a tmp cwd with inherited env. (schema-validator.sh/skill-count-reminder.sh instead
# use a script-location fallback.) The guarded cd must not abort under set -e (e.g. mode-000 dir).
ROOT="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
{ [ -d "$ROOT" ] && cd "$ROOT"; } 2>/dev/null || true
FIXES_FILE="${OMCUSTOM_STATE_DIR:-/tmp}/.claude-session-fixes-${PPID}"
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
mkdir -p "$LOG_DIR" 2>/dev/null
echo "{\"date\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\",\"issue_count\":${ISSUE_COUNT},\"fix_count\":${FIX_COUNT}}" >> "${LOG_DIR}/$(date +%Y-%m-%d).jsonl" 2>/dev/null

printf '%s\n' "$input"
exit 0
