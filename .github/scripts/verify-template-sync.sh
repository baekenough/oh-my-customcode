#!/usr/bin/env bash
# verify-template-sync.sh — compares the repository with the copies in templates/.
# Runs in the "Template Sync" job of ci.yml and in release.yml. Read-only; reports all errors
# before it exits. Works on macOS (bash 3.2) and Linux.
set -euo pipefail

# list_files and the find arguments NOT_GENERATED and FILES
# shellcheck source=lib/source-hash.sh
. "$(dirname "${BASH_SOURCE[0]}")/lib/source-hash.sh"

errors=0
drift=0
skipped=0

WORK=$(mktemp -d "${TMPDIR:-/tmp}/omcustom-template-sync.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

error() {
  echo "::error::$1"
  errors=$((errors + 1))
}

content_drift() {
  echo "::error::$1"
  drift=$((drift + 1))
}

# A check that could not run is a warning on a developer machine and a failure in CI (#2148):
# there a skipped comparison would look like a passed one.
check_unavailable() {
  if [ -n "${CI:-}" ]; then
    error "$1 — the check did not run, which is a failure in CI"
  else
    echo "::warning::$1 — check skipped"
    skipped=$((skipped + 1))
  fi
}

# compare_trees <label> <source> <copy>: every file below a folder, in both directions. Counts alone
# miss changed text (#1234), nested and non-Markdown files (#1537, #1543) and a rename on one side
# (#2148). Sets TREE_COUNT to the number of source files. Files that git ignores and tools create
# locally are left out.
compare_trees() {
  local label="$1" src="$2" copy="$3" path rel
  TREE_COUNT=0
  if [ ! -d "$src" ] || [ ! -d "$copy" ]; then
    error "$label: $src or $copy does not exist"
    return 0
  fi
  if ! list_files "$WORK/src" "$src" "${NOT_GENERATED[@]}" "${FILES[@]}"; then
    check_unavailable "$label: the files of $src could not be listed"
    return 0
  fi
  TREE_COUNT=$LIST_COUNT
  if ! list_files "$WORK/copy" "$copy" "${NOT_GENERATED[@]}" "${FILES[@]}"; then
    check_unavailable "$label: the files of $copy could not be listed"
    return 0
  fi
  if [ "$TREE_COUNT" -eq 0 ] || [ "$LIST_COUNT" -eq 0 ]; then
    error "$label: no files in $src ($TREE_COUNT) or $copy ($LIST_COUNT)"
    return 0
  fi
  while IFS= read -r -d '' path; do
    rel="${path#"$src"/}"
    if [ ! -f "$copy/$rel" ]; then
      content_drift "Template missing for $label: $rel (source exists, template absent)"
    elif ! cmp -s "$path" "$copy/$rel"; then
      content_drift "Content drift in $label: $rel (source != template)"
    fi
  done < "$WORK/src"
  while IFS= read -r -d '' path; do
    rel="${path#"$copy"/}"
    if [ ! -f "$src/$rel" ]; then
      content_drift "Orphan template file in $label: $rel (template exists, source absent)"
    fi
  done < "$WORK/copy"
}

# compare_partial <label> <source> <copy>: the copy holds only some of the files by design, so a
# file without a copy is no error (#1286, #1552). A copy without a source is an orphan.
compare_partial() {
  local label="$1" src="$2" copy="$3" path rel
  if ! list_files "$WORK/copy" "$copy" "${NOT_GENERATED[@]}" "${FILES[@]}"; then
    check_unavailable "$label: the files of $copy could not be listed"
    return 0
  fi
  while IFS= read -r -d '' path; do
    rel="${path#"$copy"/}"
    if [ ! -f "$src/$rel" ]; then
      content_drift "Orphan template file in $label: $rel (template exists, source absent)"
    elif ! cmp -s "$src/$rel" "$path"; then
      content_drift "Content drift in $label: $rel ($src != $copy)"
    fi
  done < "$WORK/copy"
}

# compare_file <path>: one file that must exist on both sides (#2148).
compare_file() {
  if [ ! -f "$1" ] || [ ! -f "templates/$1" ]; then
    content_drift "$1 or templates/$1 is missing. Both must exist and be equal"
  elif ! cmp -s "$1" "templates/$1"; then
    content_drift "templates/$1 differs from $1. Fix: cp $1 templates/$1"
  fi
}

# count_of <label> <find arguments…>: sets COUNT, or reports that the list is not available.
count_of() {
  local label="$1"
  shift
  COUNT=0
  if ! list_files "$WORK/count" "$@"; then
    check_unavailable "the number of $label is not known"
    return 1
  fi
  COUNT=$LIST_COUNT
}

echo "=== Copies in templates/ ==="
compare_trees "agents" .claude/agents templates/.claude/agents
compare_trees "rules" .claude/rules templates/.claude/rules
compare_trees "skills" .claude/skills templates/.claude/skills
compare_trees "schemas" .claude/schemas templates/.claude/schemas
compare_trees "output-styles" .claude/output-styles templates/.claude/output-styles
compare_trees "guides" guides templates/guides
compare_trees "hooks/scripts" .claude/hooks/scripts templates/.claude/hooks/scripts
hook_count=$TREE_COUNT
compare_file .claude/hooks/hooks.json
compare_file .claude/statusline.sh
# No installer path reads templates/CLAUDE.md (init and update read CLAUDE.md.en and .ko), so
# nothing else notices when it is stale.
compare_file CLAUDE.md
compare_partial ".github/workflows" .github/workflows templates/.github/workflows
compare_partial ".github/scripts" .github/scripts templates/.github/scripts

# ── Documented counts ────────────────────────────────────────────────────────
echo ""
echo "=== Documented counts ==="

# check_documented <label> <actual> <documented>
check_documented() {
  if [ -z "$3" ]; then
    check_unavailable "CLAUDE.md states no number of $1"
  elif [ "$3" != "$2" ]; then
    error "CLAUDE.md states $3 $1, the repository has $2"
  else
    echo "[OK] CLAUDE.md: $2 $1"
  fi
}

# read_documented <folder> <unit>: sets DOCUMENTED to the first match in CLAUDE.md, for example
# "(48 파일)" or "(106 디렉토리)", or to nothing when there is none.
read_documented() {
  if ! DOCUMENTED=$(sed -nE "/$1\/[^(]*\([0-9]+ $2\)/{s/.*$1\/[^(]*\(([0-9]+) $2\).*/\1/p;q;}" CLAUDE.md); then
    check_unavailable "CLAUDE.md could not be read: number of $1"
    return 1
  fi
}

if count_of agents .claude/agents -mindepth 1 -maxdepth 1 "${MARKDOWN[@]}" && read_documented agents 파일; then
  check_documented agents "$COUNT" "$DOCUMENTED"
fi
if count_of skills .claude/skills -mindepth 2 -maxdepth 2 "${FILES[@]}" -name SKILL.md && read_documented skills 디렉토리; then
  check_documented skills "$COUNT" "$DOCUMENTED"
fi

if ! command -v jq >/dev/null 2>&1; then
  check_unavailable "jq not installed: templates/manifest.json guides count not verified (apt-get install jq | brew install jq)"
elif ! MANIFEST_GUIDES=$(jq '.components[] | select(.name == "guides") | .files' templates/manifest.json); then
  error "templates/manifest.json is missing or not readable by jq"
elif [ -z "$MANIFEST_GUIDES" ] || [ "$MANIFEST_GUIDES" = "null" ]; then
  check_unavailable "jq found no components[name=guides].files entry in templates/manifest.json"
elif count_of guides guides -mindepth 1 -maxdepth 1 -type d; then
  if [ "$MANIFEST_GUIDES" != "$COUNT" ]; then
    error "templates/manifest.json states $MANIFEST_GUIDES guides, the repository has $COUNT"
    echo "Run: jq '(.components[] | select(.name == \"guides\") | .files) = $COUNT' templates/manifest.json > templates/manifest.json.tmp && mv templates/manifest.json.tmp templates/manifest.json"
  else
    echo "[OK] manifest.json: $COUNT guides"
  fi
fi

# ── skillOverrides name existing skills (#2148) ──────────────────────────────
# A key is a skill folder name, here with the "templates:" prefix. A key with any other prefix
# belongs to a plugin and cannot be checked against this repository. No key at all is valid.
if [ -f ".claude/settings.json" ]; then
  if ! command -v jq >/dev/null 2>&1; then
    check_unavailable "jq not installed: skillOverrides in .claude/settings.json not verified"
  elif ! override_names=$(jq -r '.skillOverrides // {} | keys[] | sub("^templates:"; "")' .claude/settings.json); then
    error ".claude/settings.json is not readable by jq"
  else
    while IFS= read -r override; do
      case "$override" in
        '' | *:*) continue ;;
      esac
      if [ ! -f ".claude/skills/$override/SKILL.md" ]; then
        error "skillOverrides in .claude/settings.json names a skill that does not exist: $override"
      fi
    done <<EOF
$override_names
EOF
  fi
fi

# ── Result ───────────────────────────────────────────────────────────────────
echo ""
if [ "$drift" -gt 0 ] || [ "$errors" -gt 0 ]; then
  echo "::error::Template sync failed: $drift content drift(s), $errors other error(s)"
  if [ "$drift" -gt 0 ]; then
    echo "Fix: copy each named source file to the same path below templates/ (cp source template)"
  fi
  exit 1
fi
if [ "$skipped" -gt 0 ]; then
  echo "No difference found, but $skipped check(s) did not run (see the warnings above)"
  exit 0
fi
echo "[OK] Template sync verified: agents, rules, skills, schemas, output styles, guides, $hook_count hook scripts and single files"
