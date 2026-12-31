#!/bin/bash
# plugin-cache-check.sh — SessionStart: tells the person which installed plugins lack their dependencies
# Issue: #1207 — a plugin whose node_modules is missing fails in every session (zod/v3 module error).
# Protocol: stdin JSON -> stdout is ONE JSON object with `systemMessage` (shown on the screen, not to
#   the model: only the person can repair ~/.claude), else nothing. Always exits 0.
#
# Reported: <cache>/<marketplace>/<plugin>/<version> whose package.json has `dependencies` and which
#   has no node_modules. Not reported: a version Claude Code gave up (.orphaned_at), its temp_* clones,
#   and a plugin that the user, project or local settings turn off.
# Said once per session: a marker in the state directory, named by the checksum of the session id. After /clear and
#   compaction the same terminal has seen it already.

set -uo pipefail

# Read stdin to its end also when there is nothing to do: else its writer gets a broken pipe.
command -v jq >/dev/null 2>&1 || { command cat >/dev/null || true; exit 0; }
exec 2>/dev/null # first: bash 4.4 and later warn about a NUL byte in $(cat)
input=$(cat)
exec </dev/null

case "${HOME:-}" in /*) ;; *) exit 0 ;; esac
field() { printf '%s' "$input" | jq -r "objects | .$1 | strings"; }
source=$(field source)
case "$source" in clear | compact) exit 0 ;; esac

# --- What is missing ---

# One line per plugin turned off: plugin@marketplace. The later file wins; a broken one counts as none.
off=$(for file in "$HOME/.claude/settings.json" "${CLAUDE_PROJECT_DIR:-.}/.claude/settings.json" \
  "${CLAUDE_PROJECT_DIR:-.}/.claude/settings.local.json"; do
  jq -c '.enabledPlugins | objects' "$file"
done | jq -rs 'add // {} | to_entries[] | select(.value == false) | .key')

shopt -s nullglob
missing=()
caches=("$HOME/.claude/plugins/cache" "$HOME/.claude/shared-plugins/cache")
[ ! "${caches[0]}" -ef "${caches[1]}" ] || unset 'caches[1]'
for cache in "${caches[@]}"; do
  for manifest in "$cache"/*/*/*/package.json; do
    dir=${manifest%/*}
    [ ! -d "$dir/node_modules" ] && [ ! -e "$dir/.orphaned_at" ] || continue
    path=${dir#"$cache"/}
    market=${path%%/*}
    plugin=${path#*/}
    plugin=${plugin%/*}
    case "$market" in temp_*) continue ;; esac
    case $'\n'$off$'\n' in *$'\n'"$plugin@$market"$'\n'*) continue ;; esac
    jq -e '.dependencies | objects | length > 0' "$manifest" >/dev/null || continue
    missing+=("${dir//[[:cntrl:]]/?}")
  done
done
[ ${#missing[@]} -gt 0 ] || exit 0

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

text="[omcustom] Plugins without their installed dependencies may fail. Run 'bun install' (or 'npm install') in:"
for dir in "${missing[@]:0:5}"; do text+=$'\n'"  - $dir"; done
[ ${#missing[@]} -le 5 ] || text+=$'\n'"  and $((${#missing[@]} - 5)) more"
notice=$(jq -cn --arg text "$text" '{systemMessage: $text}') || exit 0

# Once per session. Where nothing can be remembered, only the start of a session may speak.
state=$(bash "$(dirname "${BASH_SOURCE[0]}")/omcustom-state-dir.sh") || state=""
session=$(field session_id)
[ -z "$session" ] || session=$(printf '%s' "$session" | cksum | tr ' ' -)
marker=$state/.claude-plugin-cache-told-$session
if [ -z "$state" ] || [ -z "$session" ] || ! claim_dir "$marker"; then
  [ ! -d "$marker" ] && [ "${source:-startup}" = startup ] || exit 0
fi
printf '%s\n' "$notice"
exit 0
