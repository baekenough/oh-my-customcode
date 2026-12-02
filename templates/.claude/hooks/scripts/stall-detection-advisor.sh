#!/bin/bash
set -euo pipefail

# Stall Detection Advisor
# Trigger: SubagentStop
# Purpose: Detect stalled parallel agents and advise adaptive splitting (R009)
# Protocol: stdin JSON -> analyze durations -> stderr advisory, stdout pass-through (R021: advisory, never intends to block)
# Exit status (MEASURED, bash 3.2, `set -euo pipefail`): only explicit exit is `exit 0`, not guaranteed.
# With no AGENT_START_FILE the early exit below gives rc=0 for any stdin. With a start file present
# (the normal runtime state, written by agent-start-recorder.sh on SubagentStart): malformed JSON and
# array/scalar payloads gave rc=5 (unguarded `jq` agent_type extraction); a well-formed payload with a
# 300KB `.description` gave rc=141 (5/5; 70KB rc=0; boundary near 81,920 bytes here, platform-dependent; `| head -c 80` SIGPIPE under pipefail). CC sends objects and
# SubagentStop has no `.description`, so these paths are not reached at runtime.
# Start-record `start_epoch` (also the still-running-agent `running_start`): a value that is not a
# positive decimal integer without a leading zero ("", "0", "null", "abc", "1792939922.5", "09", "-5")
# is treated as no start record: rc=0, nothing recorded for the completing agent, and the loop skips
# that running entry (measured on bash 3.2; before this check "abc"/"1792939922.5"/"09" gave rc=1 and
# "" recorded now_epoch, about 1.79e9, as the duration).

# ORDERING: This hook MUST run AFTER task-outcome-recorder.sh in hooks.json SubagentStop array.
# Reason: This script removes consumed entries from AGENT_START_FILE; task-outcome-recorder reads them first.

command -v jq >/dev/null 2>&1 || { cat; exit 0; }

input=$(cat)

# OMCUSTOM_AGENT_STARTS_FILE / OMCUSTOM_AGENT_DURATIONS_FILE override the paths (tests; precedent #1800).
AGENT_START_FILE="${OMCUSTOM_AGENT_STARTS_FILE:-/tmp/.claude-agent-starts-${PPID}}"
DURATION_FILE="${OMCUSTOM_AGENT_DURATIONS_FILE:-/tmp/.claude-agent-durations-${PPID}}"

# Skip if no start records exist
[ -f "$AGENT_START_FILE" ] || { printf '%s\n' "$input"; exit 0; }

# --- 1. Extract completed agent info ---
agent_type=$(printf '%s\n' "$input" | jq -r '.agent_type // "unknown"')
model=$(printf '%s\n' "$input" | jq -r '.model // "inherit"')
description=$(printf '%s\n' "$input" | jq -r '.description // ""' | head -c 80)

# --- 2. Calculate duration from start record ---
start_epoch=$(grep -F "\"agent_type\":\"${agent_type}\"" "$AGENT_START_FILE" 2>/dev/null | tail -1 | jq -r '.start_epoch // "0"' 2>/dev/null || echo "0")

# Only a positive decimal integer without a leading zero is a usable epoch; anything else
# ("", "0", "null", "abc", "1792939922.5", "09", negatives) is treated as no start record.
if ! [[ "$start_epoch" =~ ^[1-9][0-9]*$ ]]; then
  printf '%s\n' "$input"
  exit 0
fi

now_epoch=$(date +%s)
duration_seconds=$((now_epoch - start_epoch))

# Guard against negative duration (NTP adjustment, clock skew)
if [ "$duration_seconds" -lt 0 ]; then duration_seconds=0; fi

# --- 3. Stall detection (BEFORE recording this agent's duration, so self is excluded from average) ---
# Need at least 1 completed peer to calculate average
if [ -f "$DURATION_FILE" ]; then
  completed_count=$(wc -l < "$DURATION_FILE" | tr -d ' ')
else
  completed_count=0
fi

if [ "$completed_count" -ge 1 ]; then
  # Calculate average duration of completed agents (null-safe)
  avg_duration=$(jq -s '[.[].duration_seconds | numbers] | if length == 0 then 0 else add / length | floor end' "$DURATION_FILE" 2>/dev/null || echo "0")

  if [ "$avg_duration" -gt 0 ]; then
    stall_threshold=$((avg_duration * 2))

    # Check for still-running agents (in start file but not in duration file)
    if [ -f "$AGENT_START_FILE" ] && [ -s "$AGENT_START_FILE" ]; then
      while IFS= read -r line; do
        running_agent=$(printf '%s\n' "$line" | jq -r '.agent_type // ""' 2>/dev/null || true)
        running_start=$(printf '%s\n' "$line" | jq -r '.start_epoch // "0"' 2>/dev/null || echo "0")
        running_desc=$(printf '%s\n' "$line" | jq -r '.description // ""' 2>/dev/null || true)
        running_model=$(printf '%s\n' "$line" | jq -r '.model // "inherit"' 2>/dev/null || true)

        if ! [[ "$running_start" =~ ^[1-9][0-9]*$ ]]; then continue; fi

        elapsed=$((now_epoch - running_start))

        if [ "$elapsed" -gt "$stall_threshold" ]; then
          # --- Emit advisory (stderr) ---
          echo "" >&2
          echo "─── [Stall Detection Advisory] ───────────────────────────" >&2
          echo "  Stalled: ${running_agent}:${running_model} (${elapsed}s elapsed, 2x avg ${avg_duration}s)" >&2
          echo "  Description: ${running_desc}" >&2
          echo "  ⚡ Consider spawning independent pending tasks immediately" >&2
          echo "  R009 Adaptive Parallel Splitting applies" >&2
          echo "──────────────────────────────────────────────────────────" >&2
          echo "" >&2
        fi
      done < "$AGENT_START_FILE"
    fi
  fi
fi

# --- 4. Record duration (AFTER stall detection so self is excluded from average) ---
duration_entry=$(jq -cn \
  --arg agent "$agent_type" \
  --arg model "$model" \
  --arg desc "$description" \
  --arg dur "$duration_seconds" \
  --arg ts "$now_epoch" \
  '{agent_type: $agent, model: $model, description: $desc, duration_seconds: ($dur | tonumber), timestamp: $ts}')

# Append to a predictable state path (#2009 H1). Append only to a regular, non-symlink
# file this user owns that has no other name (link count 1), so a planted symlink, hard link
# (e.g. to a shell rc file), FIFO or directory is skipped silently and never opened.
# A missing file is created with link(2) from our own mktemp name, which never opens or
# follows a node planted in the meantime (a noclobber redirect opened a racing FIFO and hung;
# review r2 measured 0 hangs for the ln form without the rm; the rm only unlinks our own temp
# name and opens nothing). `|| true`: losing that race must not exit under set -e. The temp
# name is removed before the check below, so the new file has link count 1. `ln -n` (BSD and
# GNU coreutils): a symlink to a directory planted in that window is not followed (File exists).
# A missing parent directory is reported and fails the hook as an unguarded append did (#1800).
state_append() {
  local t
  if [ ! -e "$1" ] && [ ! -L "$1" ]; then
    t=$(mktemp "$1.XXXXXX" 2>/dev/null) && { ln -n "$t" "$1" 2>/dev/null || true; rm -f "$t"; }
  fi
  if [ -f "$1" ] && [ ! -L "$1" ] && [ -O "$1" ] && [ -n "$(find "$1" -prune -type f -links 1 2>/dev/null)" ]; then
    printf '%s\n' "$2" >> "$1"
  elif [ ! -d "$(dirname -- "$1")" ]; then
    printf '%s: No such file or directory\n' "$1" >&2
    return 1
  fi
}

state_append "$DURATION_FILE" "$duration_entry"

# Remove only first consumed start entry (preserve siblings for parallel same-type agents).
# Rewrites use a per-instance mktemp sibling + mv -f (#2009), never a shared fixed `.tmp`
# name; failures are benign (own temp removed).
if [ -f "$AGENT_START_FILE" ]; then
  start_tmp=$(mktemp "${AGENT_START_FILE}.XXXXXX" 2>/dev/null) || start_tmp=""
  if [ -n "$start_tmp" ]; then
    if ! { awk -v pat="\"agent_type\":\"${agent_type}\"" 'found || $0 !~ pat { print; next } { found=1 }' "$AGENT_START_FILE" > "$start_tmp" && mv -f "$start_tmp" "$AGENT_START_FILE"; } 2>/dev/null; then
      rm -f "$start_tmp" 2>/dev/null || true
    fi
  fi
fi

# Ring buffer: 50 max
if [ -f "$DURATION_FILE" ]; then
  line_count=$(wc -l < "$DURATION_FILE" | tr -d ' ')
  if [ "$line_count" -gt 50 ]; then
    ring_tmp=$(mktemp "${DURATION_FILE}.XXXXXX" 2>/dev/null) || ring_tmp=""
    if [ -n "$ring_tmp" ]; then
      if ! { tail -50 "$DURATION_FILE" > "$ring_tmp" && mv -f "$ring_tmp" "$DURATION_FILE"; } 2>/dev/null; then
        rm -f "$ring_tmp" 2>/dev/null || true
      fi
    fi
  fi
fi

# Pass through
printf '%s\n' "$input"
exit 0
