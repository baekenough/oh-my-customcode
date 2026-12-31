#!/usr/bin/env bash
# verify-wiki-sync.sh — canonical local and CI wiki verification entrypoint
# Read-only verification of pages, counts, source hashes, and local links.
# Works on macOS (bash 3.2) and Linux.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
cd "$REPO_ROOT"

# list_files, generate_manifest and the find arguments MARKDOWN and FILES. A missing library is a
# defective checkout, so the script stops here.
# shellcheck source=lib/source-hash.sh
. "$REPO_ROOT/.github/scripts/lib/source-hash.sh"

ERRORS=0
UNAVAILABLE=0
MANIFEST="wiki/.source-hashes.json"
INDEX_YAML="wiki/index.yaml"

WORK=$(mktemp -d "${TMPDIR:-/tmp}/omcustom-wiki-sync.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

# A check that could not run is a warning on a developer machine (graceful degradation) and a
# failure in CI (#2148): nobody reads the warning there and the skipped check would look passed.
check_unavailable() {
  if [ -n "${CI:-}" ]; then
    echo "::error::$1 — the check did not run, which is a failure in CI"
    UNAVAILABLE=$((UNAVAILABLE + 1))
  else
    echo "::warning::$1 — check skipped"
  fi
}

# list_or_report <label> <find arguments…>: LIST_COUNT and $WORK/list, or a report that the list is
# not available. An empty list is reported too: every category has entries.
list_or_report() {
  local label="$1"
  shift
  if ! list_files "$WORK/list" "$@"; then
    check_unavailable "the $label could not be listed"
    return 1
  fi
  if [ "$LIST_COUNT" -eq 0 ]; then
    check_unavailable "no $label found"
    return 1
  fi
}

if [ ! -d "wiki" ]; then
  echo "ERROR: wiki/ directory not found. Run '/omcustom:wiki' first."
  exit 1
fi

# ── Every source has a page, every page of an agent, skill or rule has a source ──
REQUIRED="|"
require_page() {
  REQUIRED="$REQUIRED$1|"
  if [ ! -f "$1" ]; then
    echo "MISSING: $1  (source: $2)"
    ERRORS=$((ERRORS + 1))
  fi
}

src_agents=0
if list_or_report "agents" .claude/agents -mindepth 1 -maxdepth 1 "${MARKDOWN[@]}"; then
  src_agents=$LIST_COUNT
  while IFS= read -r -d '' src; do
    require_page "wiki/agents/${src##*/}" "$src"
  done < "$WORK/list"
fi

src_skills=0
if list_or_report "skills" .claude/skills -mindepth 2 -maxdepth 2 "${FILES[@]}" -name SKILL.md; then
  src_skills=$LIST_COUNT
  while IFS= read -r -d '' src; do
    name="${src%/SKILL.md}"
    require_page "wiki/skills/${name##*/}.md" "$src"
  done < "$WORK/list"
fi

src_rules=0
if list_or_report "rules" .claude/rules -mindepth 1 -maxdepth 1 "${MARKDOWN[@]}"; then
  src_rules=$LIST_COUNT
  while IFS= read -r -d '' src; do
    # The number of the rule ID, for example "ID**: R007" → "7"
    if ! rule_id=$(sed -nE '/ID\*\*: R[0-9]/{s/.*ID\*\*: R([0-9]+).*/\1/p;q;}' "$src"); then
      check_unavailable "$src could not be read"
      src_rules=0
    elif [ -n "$rule_id" ]; then
      require_page "wiki/rules/r$(printf '%03d' "$((10#$rule_id))").md" "$src"
    fi
  done < "$WORK/list"
fi

src_guides=0
if list_or_report "guides" guides -mindepth 1 -maxdepth 1 -type d; then
  src_guides=$LIST_COUNT
  while IFS= read -r -d '' src; do
    require_page "wiki/guides/${src##*/}.md" "$src"
  done < "$WORK/list"
fi

# find_orphans <folder> <number of sources>: pages left behind after their source was removed or
# renamed (#2148). Without a complete list of the sources there is nothing to compare. Guides are
# left out: a guide topic can have several pages.
find_orphans() {
  [ "$2" -gt 0 ] || return 0
  list_or_report "pages in $1" "$1" -mindepth 1 -maxdepth 1 "${MARKDOWN[@]}" || return 0
  while IFS= read -r -d '' page; do
    case "$REQUIRED" in
      *"|$page|"*) ;;
      *)
        echo "ORPHAN: $page  (its source does not exist)"
        ERRORS=$((ERRORS + 1))
        ;;
    esac
  done < "$WORK/list"
}
find_orphans wiki/agents "$src_agents"
find_orphans wiki/skills "$src_skills"
find_orphans wiki/rules "$src_rules"

if [ ! -f "$INDEX_YAML" ]; then
  echo "MISSING: $INDEX_YAML"
  ERRORS=$((ERRORS + 1))
fi

echo "Source entities: agents=$src_agents skills=$src_skills rules=$src_rules guide_topics=$src_guides"
if [ "$ERRORS" -gt 0 ]; then
  echo ""
  echo "Fix: run '/omcustom:wiki' to regenerate wiki pages"
  exit 1
fi

# ── Count Consistency Check ──────────────────────────────────────────────────
echo ""
echo "=== Wiki Index Count Consistency ==="

# "<key> <value>" lines for meta.total_pages and the entries of meta.counts in index.yaml. A value
# that is not a whole number, apart from a comment, becomes "invalid". (No yq dependency.)
if ! INDEX_VALUES=$(awk '
  /^[^ #]/ { meta = ($0 ~ /^meta: *(#.*)?$/); counts = 0 }
  !meta { next }
  /^  [^ #]/ { counts = ($0 ~ /^  counts: *(#.*)?$/) }
  /^  total_pages:/ || (counts && /^    [^ #]/) {
    key = $1
    sub(/:$/, "", key)
    line = $0
    sub(/ +#.*$/, "", line)
    print key, (line ~ /^ +[a-z_]+: +[0-9]+ *$/ ? $2 : "invalid")
  }
' "$INDEX_YAML"); then
  check_unavailable "$INDEX_YAML could not be read"
  INDEX_VALUES=""
fi

# index_count <key>: sets DOCUMENTED, or leaves it empty when the key is absent, not a number or
# there twice.
index_count() {
  local key value
  DOCUMENTED=""
  while read -r key value; do
    [ "$key" = "$1" ] || continue
    case "$DOCUMENTED$value" in
      '' | *[!0-9]*) DOCUMENTED="" ; return 0 ;;
    esac
    [ -z "$DOCUMENTED" ] || { DOCUMENTED="" ; return 0; }
    DOCUMENTED="$value"
  done <<EOF
$INDEX_VALUES
EOF
}

# check_count <key> <label> <find arguments…>
check_count() {
  local key="$1" label="$2"
  shift 2
  index_count "$key"
  if [ -z "$DOCUMENTED" ]; then
    check_unavailable "$INDEX_YAML states no number for $key"
  elif list_or_report "$label" "$@"; then
    if [ "$DOCUMENTED" != "$LIST_COUNT" ]; then
      echo "::error::$INDEX_YAML $key drift: index.yaml $DOCUMENTED, actual $LIST_COUNT"
      ERRORS=$((ERRORS + 1))
    else
      echo "[OK] $key: $LIST_COUNT"
    fi
  fi
}

# total_pages counts indexed content pages only (navigation/landing pages at wiki/ root excluded, #1223).
# guides counts the PAGES in wiki/guides/. The number of guide topics above is a different one (#1589).
check_count total_pages "wiki pages" wiki -mindepth 2 "${MARKDOWN[@]}"
for category in skills agents rules guides; do
  check_count "$category" "wiki pages in $category" "wiki/$category" "${MARKDOWN[@]}"
done

if [ "$ERRORS" -gt 0 ]; then
  echo ""
  echo "Fix: run wiki-curator or '/omcustom:wiki' to regenerate index.yaml"
  exit 1
fi

# ── Content-Drift Check (blocking on genuine drift, #1330) ───────────────────
# Detects a changed SOURCE whose wiki page was not updated, even when no page was added or removed:
# the current hashes are compared with the manifest recorded at the last sync. A changed, new or
# deleted source fails the build. When the comparison cannot run (no manifest, no jq, no hashes),
# no drift was found, but the check is unavailable; see check_unavailable.
#
# The manifest also records files that have no page of their own (workflows, CLAUDE.md, other .md
# files of a skill; see lib/source-hash.sh). They are compared here but not in the page check above.
echo ""
echo "=== Wiki Content-Drift Check (blocking) ==="

# Prints one line per difference and, last, the number of compared entries on both sides. Without
# that line an empty output could mean "no difference" as well as "jq did not run".
# shellcheck disable=SC2016 # jq variables
COMPARE='
  if ($old | length) != 1 or ($old[0] | type) != "object" then error("not one JSON object") else . end
  | $old[0] as $o | $now[0] as $n
  | ( $n | keys[] | select($o[.] == null)
      | "NEW source not in manifest: \(.) — remedy: /omcustom:wiki ingest \(.)" ),
    ( $n | keys[] | select($o[.] != null and $o[.] != $n[.])
      | "STALE wiki page for changed source: \(.) — remedy: /omcustom:wiki ingest \(.)" ),
    ( $o | keys[] | select($n[.] == null)
      | "ORPHAN in manifest (source deleted?): \(.) — remedy: run \u0027/omcustom:wiki\u0027 to refresh the manifest" ),
    "COMPARED \($n | length) \($o | length)"
'

DRIFT=0
if ! command -v jq >/dev/null 2>&1; then
  check_unavailable "jq not available: content drift"
elif [ ! -f "$MANIFEST" ]; then
  check_unavailable "$MANIFEST absent (run '/omcustom:wiki' to seed it): content drift"
elif ! generate_manifest "$WORK/now.json"; then
  check_unavailable "no current source hashes: content drift"
elif ! jq -rn --slurpfile old "$MANIFEST" --slurpfile now "$WORK/now.json" "$COMPARE" > "$WORK/drift"; then
  check_unavailable "$MANIFEST unreadable: not one JSON object (run '/omcustom:wiki' to re-seed it): content drift"
elif ! grep -qE '^COMPARED [1-9][0-9]* [0-9]+$' "$WORK/drift"; then
  check_unavailable "jq returned no comparison: content drift"
else
  while IFS= read -r line; do
    case "$line" in
      "COMPARED "*) ;;
      *)
        echo "::warning::content-drift: $line"
        DRIFT=$((DRIFT + 1))
        ;;
    esac
  done < "$WORK/drift"
  if [ "$DRIFT" -eq 0 ]; then
    echo "[OK] no content drift detected (all source hashes match manifest)"
  fi
fi

if [ "$DRIFT" -gt 0 ]; then
  echo "::error::$DRIFT content-drift item(s) detected — wiki out of sync."
  echo ""
  echo "Fix: run '/omcustom:wiki ingest <path>' to re-sync stale wiki pages, then re-run."
  exit 1
fi
if [ "$UNAVAILABLE" -gt 0 ]; then
  exit 1
fi

# Link validation is mandatory; missing runtime/helper must not look like PASS.
if ! command -v bun >/dev/null 2>&1; then
  echo "ERROR: Bun is required for wiki link verification"
  exit 1
fi
if [ ! -f "$REPO_ROOT/scripts/verify-wiki-links.ts" ]; then
  echo "ERROR: scripts/verify-wiki-links.ts is missing"
  exit 1
fi
bun run "$REPO_ROOT/scripts/verify-wiki-links.ts" --root "$REPO_ROOT"
