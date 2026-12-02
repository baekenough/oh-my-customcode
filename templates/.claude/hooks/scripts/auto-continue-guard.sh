#!/bin/bash
set -euo pipefail

# Consecutive-Completion Guard (file name kept for hook wiring)
# Trigger: SubagentStop
# Purpose: Count consecutive subagent completions and emit an advisory from the 4th consecutive completion on
# Protocol: stdin JSON -> count check -> stdout pass-through, the only explicit exit is exit 0 (R021);
#           a corrupt counter file reads as 0 (#2009), it is never evaluated as arithmetic

input=$(cat)

# OMCUSTOM_LOOP_COUNT_FILE overrides the counter path (tests; precedent #1800).
count_file="${OMCUSTOM_LOOP_COUNT_FILE:-/tmp/.claude-loop-count-${PPID}}"

# Atomic counter write (#2009): per-instance mktemp sibling + mv -f, never `>` to the
# predictable path. Failures are benign: remove our own temp and continue.
write_count() {
  local tmp
  # A directory (or a symlink to one) at the path would receive the temp via mv: skip.
  [ -d "$count_file" ] && return 0
  tmp=$(mktemp "${count_file}.XXXXXX" 2>/dev/null) || return 0
  if ! { printf '%s\n' "$1" > "$tmp" && mv -f "$tmp" "$count_file"; } 2>/dev/null; then
    rm -f "$tmp" 2>/dev/null || true
  fi
  return 0
}

# Reset counter if >60s idle since the LAST update (window chains per completion)
idle_reset=false
if [ -f "$count_file" ]; then
  last_mod=$(stat -c%Y "$count_file" 2>/dev/null || stat -f%m "$count_file" 2>/dev/null || echo 0)
  now=$(date +%s)
  if [ $((now - last_mod)) -gt 60 ]; then
    idle_reset=true
  fi
fi

# Increment counter. The file text is validated BEFORE any arithmetic: bash evaluates
# text such as `a[$(cmd)]` inside $((...)) and runs the command substitution (#2009).
# Only a regular, non-symlink file is read (no FIFO/device opens, no symlink follow), and only
# its first 16 bytes: a valid counter has at most 9 digits, so a huge planted file costs nothing.
count=0
if [ "$idle_reset" = false ] && [ -f "$count_file" ] && [ ! -L "$count_file" ]; then
  count=$(head -c 16 "$count_file" 2>/dev/null || echo 0)
fi
case "$count" in ''|*[!0-9]*|??????????*) count=0 ;; esac
count=$((10#$count))
count=$((count + 1))
write_count "$count"

# Advisory from the 4th consecutive completion (each within 60s of the previous)
if [ "$count" -ge 4 ]; then
  echo '[ConsecutiveCompletions] ADVISORY: 4+ consecutive subagent completions, each within 60s of the previous (advisory only; nothing is paused).' >&2
fi

printf '%s\n' "$input"
exit 0
