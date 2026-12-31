#!/usr/bin/env bash
# source-hash.sh — file lists and SHA-256 hashes for the sync checks.
#
# list_files is used by verify-template-sync.sh and verify-wiki-sync.sh as well: a check that reads
# `find` through a pipe or a process substitution does not notice when `find` fails, and a partial
# list then passes as complete (#2148).
#
# generate_manifest is the single source of hashing truth for wiki content drift (#1325): the
# producer (the wiki skill) and the checker (verify-wiki-sync.sh) must compute the same hashes, or
# an unchanged source would be reported as drift.
#
# What the manifest records:
#   .claude/agents/*.md, .claude/rules/*.md   one entry per file, one wiki page each
#   .claude/skills/*/SKILL.md                 one entry per file, one wiki page each
#   guides/*/                                 one entry per folder, one wiki page each
#   other *.md files below a skill folder     one entry per file, no page of their own (#2148):
#                                             text that moves out of a SKILL.md stays tracked
#   .claude/skills/pipeline/workflows/**      the same (#1544); cited by wiki/skills/pipeline.md
#   CLAUDE.md                                 the same; cited by wiki/architecture/overview.md
# Scripts and other file types of a skill are not recorded. The copies in templates/ are compared by
# verify-template-sync.sh and are not recorded either.
#
# Source-able (functions) AND runnable:
#   bash .github/scripts/lib/source-hash.sh generate <file>   → writes the hashes of this moment to <file>
#   A wiki run does not write wiki/.source-hashes.json with it: it writes a snapshot to another place
#   before it reads the sources and installs that snapshot at the end (wiki skill, Steps 2 and 6).
#   Hashes made at the end would mark a source as current that changed during the run.
#   ⚠ The manifest is wiki/.source-hashes.json — NEVER templates/manifest.json. That file is a versioned
#     {version,lastUpdated,omcustomMinClaudeCode,components[]} manifest; overwriting it with this path→hash
#     map corrupts version-sync (verify-version-sync.sh checks .version). See issue #1423 incident.
#
# Works with bash 3.2 (macOS) and on Linux. Sourcing it defines functions and variables only.

# find arguments that leave out files which git ignores and tools create locally. They go before the
# tests for the wanted files.
NOT_GENERATED=(\( -name .DS_Store -o -name __pycache__ -o -name node_modules \) -prune -o)
# find arguments for files and links to files. A broken link then fails where the file is read.
FILES=(\( -type f -o -type l \))
MARKDOWN=("${FILES[@]}" -name '*.md' '!' -name '.*')

# ── list_files <out> <find arguments…>: complete, NUL-separated list ──────────
# Writes the list to <out>, in the order of find, and its length to LIST_COUNT. Fails when find
# fails, also when it already printed a part. The caller reads <out> only after success:
#   while IFS= read -r -d '' path; do …; done < "$out"
list_files() {
  local out="$1" entry
  shift
  LIST_COUNT=0
  if ! find "$@" -print0 > "$out"; then
    echo "ERROR: list_files: no complete list of $1" >&2
    return 1
  fi
  while IFS= read -r -d '' entry; do LIST_COUNT=$((LIST_COUNT + 1)); done < "$out"
}

# ── hash_list <list> <out>: one hex digest per line for the files of a NUL-separated list ──
# Fails when a file cannot be read, or when there is not exactly one digest per file.
hash_list() {
  local list="$1" out="$2" line entry names=0 digests=0 tool
  if command -v sha256sum >/dev/null 2>&1; then
    tool="sha256sum"
  elif command -v shasum >/dev/null 2>&1; then # older macOS; a Perl script, so it starts slowly
    tool="shasum -a 256"
  else
    echo "ERROR: hash_list: neither sha256sum nor shasum found" >&2
    return 1
  fi
  : > "$out" || return 1
  while IFS= read -r -d '' entry; do
    case "$entry" in
      *$'\t'* | *$'\n'*) # neither the digest list nor the manifest can hold such a name
        echo "ERROR: hash_list: a tab or line break in a file name: $entry" >&2
        return 1
        ;;
    esac
    names=$((names + 1))
  done < "$list"
  [ "$names" -gt 0 ] || return 0
  # shellcheck disable=SC2086 # $tool is a command with its options
  if ! xargs -0 $tool < "$list" > "$out.raw"; then
    echo "ERROR: hash_list: a file could not be hashed" >&2
    return 1
  fi
  while IFS= read -r line; do
    line="${line#\\}" # marks an escaped file name
    line="${line%% *}"
    case "$line" in
      *[!0-9a-f]* | '') line="" ;;
    esac
    if [ "${#line}" -ne 64 ]; then
      echo "ERROR: hash_list: no SHA-256 digest in the output of $tool" >&2
      return 1
    fi
    printf '%s\n' "$line" >> "$out" || return 1
    digests=$((digests + 1))
  done < "$out.raw"
  if [ "$digests" -ne "$names" ]; then
    echo "ERROR: hash_list: $digests digests for $names files" >&2
    return 1
  fi
}

# ── guide_records <work>: one record file per guide folder ────────────────────
# A record holds, for each file of the folder, its path in the folder and its digest, each ended by
# NUL. So a renamed file and text that moves between two files change the hash of the folder.
# Writes the folders to <work>/topics and the record files to <work>/records, both NUL-separated.
guide_records() {
  local work="$1" path digest rel topic current="" count=0
  list_files "$work/unsorted" guides -mindepth 2 "${NOT_GENERATED[@]}" "${FILES[@]}" || return 1
  LC_ALL=C sort -z "$work/unsorted" > "$work/guides" || return 1
  hash_list "$work/guides" "$work/guides.hash" || return 1
  : > "$work/topics" && : > "$work/records" || return 1
  # The list is sorted, so the files of one folder follow each other.
  while IFS= read -r -d '' path <&3 && IFS= read -r digest <&4; do
    rel="${path#guides/}"
    topic="${rel%%/*}"
    if [ "$topic" != "$current" ]; then
      current="$topic"
      count=$((count + 1))
      : > "$work/record.$count" || return 1
      printf 'guides/%s\0' "$topic" >> "$work/topics" || return 1
      printf '%s\0' "$work/record.$count" >> "$work/records" || return 1
    fi
    printf '%s\0%s\0' "${rel#*/}" "$digest" >> "$work/record.$count" || return 1
  done 3< "$work/guides" 4< "$work/guides.hash"
  LIST_COUNT=$count
}

# ── add_entries <paths> <digests> <entries>: append "path<TAB>digest" lines ───
add_entries() {
  local path digest
  while IFS= read -r -d '' path <&3 && IFS= read -r digest <&4; do
    printf '%s\t%s\n' "$path" "$digest" >> "$3" || return 1
  done 3< "$1" 4< "$2"
}

# ── generate_manifest <output_path>: emit {source_path: hash, ...} JSON ───────
# Keys are sorted. The target is replaced only after every step succeeded, so a failed run neither
# empties nor shortens the committed manifest. The body is a subshell: its trap and variables stay
# inside.
generate_manifest() (
  out="${1:-}"
  fail() {
    echo "ERROR: generate_manifest: $1, $out not written" >&2
    exit 1
  }
  [ -n "$out" ] || fail "output path required"
  if [ -e "$out" ] && [ ! -f "$out" ]; then # mv would move the file into a folder (#2148)
    fail "the target is not a regular file"
  fi
  command -v jq >/dev/null 2>&1 || fail "jq not found"
  work=$(mktemp -d "${TMPDIR:-/tmp}/omcustom-source-hash.XXXXXX") || fail "no temporary directory"
  trap 'rm -rf "$work"' EXIT

  # Collects a list into $work/files. An empty or absent source folder is a defective checkout.
  add_list() {
    list_files "$work/list" "$@" || fail "the list of $1 is incomplete"
    [ "$LIST_COUNT" -gt 0 ] || fail "no source files found in $1"
    cat "$work/list" >> "$work/files" || fail "the list of $1 is incomplete"
  }
  : > "$work/files" && : > "$work/entries" || fail "no temporary file"
  add_list CLAUDE.md -maxdepth 0 "${FILES[@]}"
  add_list .claude/agents -mindepth 1 -maxdepth 1 "${MARKDOWN[@]}"
  add_list .claude/rules -mindepth 1 -maxdepth 1 "${MARKDOWN[@]}"
  add_list .claude/skills -mindepth 2 "${NOT_GENERATED[@]}" "${MARKDOWN[@]}"
  if [ -d .claude/skills/pipeline/workflows ]; then # its .md files are listed with the skills
    add_list .claude/skills/pipeline/workflows "${NOT_GENERATED[@]}" "${FILES[@]}" '!' -name '*.md' '!' -name '.*'
  fi
  hash_list "$work/files" "$work/files.hash" || fail "a source could not be hashed"
  add_entries "$work/files" "$work/files.hash" "$work/entries" || fail "a source could not be recorded"

  guide_records "$work" || fail "the guides could not be hashed"
  [ "$LIST_COUNT" -gt 0 ] || fail "no source files found in guides"
  hash_list "$work/records" "$work/records.hash" || fail "the guides could not be hashed"
  add_entries "$work/topics" "$work/records.hash" "$work/entries" || fail "the guides could not be recorded"

  LC_ALL=C sort "$work/entries" > "$work/sorted" || fail "sort failed"
  jq -R -s '
    split("\n")
    | map(select(length > 0) | split("\t") | {key: .[0], value: .[1]})
    | from_entries
  ' "$work/sorted" > "$work/json" || fail "jq failed"
  recorded=$(jq -r length "$work/json") || fail "jq failed"
  entries=$(wc -l < "$work/entries") || fail "wc failed"
  [ -n "$recorded" ] && [ "$recorded" -eq "$entries" ] || fail "jq returned ${recorded:-no} entries for $((entries)) sources"

  tmp="$out.tmp.$$"
  if ! cat "$work/json" > "$tmp" || ! mv -f "$tmp" "$out"; then
    rm -f "$tmp"
    fail "the target could not be replaced"
  fi
  if [ ! -f "$out" ] || ! cmp -s "$work/json" "$out"; then
    rm -f "$tmp"
    fail "the target does not hold the new manifest"
  fi
)

# ── CLI entrypoint (only when executed, not when sourced) ─────────────────────
# BASH_SOURCE[0] != $0  → sourced; equal → executed directly.
if [ "${BASH_SOURCE[0]:-$0}" = "$0" ]; then
  cmd="${1:-}"
  case "$cmd" in
    generate)
      shift
      generate_manifest "${1:-}"
      ;;
    *)
      echo "Usage: bash $0 generate <output_path>" >&2
      echo "       (or 'source $0' to use list_files / hash_list / generate_manifest)" >&2
      exit 1
      ;;
  esac
fi
