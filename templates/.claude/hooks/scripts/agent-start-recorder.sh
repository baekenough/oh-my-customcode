#!/bin/bash
set -euo pipefail

# Agent Start Recorder
# Trigger: SubagentStart
# Purpose: Record agent spawn time for stall detection duration calculations
# Protocol: stdin JSON -> record start time -> stdout pass-through, exit 0 always (R021 advisory)

command -v jq >/dev/null 2>&1 || { cat; exit 0; }

input=$(cat)

# Guard: non-object stdin (non-JSON / JSON array / empty) — swallow and exit 0.
# Hooks must never crash (R021); jq parse errors would otherwise abort under `set -e`. (#1650)
printf '%s' "$input" | jq -e 'type=="object"' >/dev/null 2>&1 || exit 0

agent_type=$(printf '%s\n' "$input" | jq -r '.agent_type // "unknown"')
model=$(printf '%s\n' "$input" | jq -r '.model // "inherit"')
description=$(printf '%s\n' "$input" | jq -r '.description // ""' | head -c 80)

# OMCUSTOM_AGENT_STARTS_FILE overrides the path (tests; precedent #1800).
AGENT_START_FILE="${OMCUSTOM_AGENT_STARTS_FILE:-/tmp/.claude-agent-starts-${PPID}}"

timestamp=$(date +%s)

entry=$(jq -cn \
  --arg ts "$timestamp" \
  --arg agent "$agent_type" \
  --arg model "$model" \
  --arg desc "$description" \
  '{start_epoch: $ts, agent_type: $agent, model: $model, description: $desc}')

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

state_append "$AGENT_START_FILE" "$entry"

# Ring buffer: 50 max. Per-instance mktemp sibling + mv -f (#2009), never a shared
# fixed `.tmp` name; failures are benign (own temp removed).
if [ -f "$AGENT_START_FILE" ]; then
  line_count=$(wc -l < "$AGENT_START_FILE" | tr -d ' ')
  if [ "$line_count" -gt 50 ]; then
    ring_tmp=$(mktemp "${AGENT_START_FILE}.XXXXXX" 2>/dev/null) || ring_tmp=""
    if [ -n "$ring_tmp" ]; then
      if ! { tail -50 "$AGENT_START_FILE" > "$ring_tmp" && mv -f "$ring_tmp" "$AGENT_START_FILE"; } 2>/dev/null; then
        rm -f "$ring_tmp" 2>/dev/null || true
      fi
    fi
  fi
fi

printf '%s\n' "$input"
exit 0
