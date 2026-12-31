#!/bin/bash
# Schema Validator Hook — PreToolUse input validation
# Trigger: PreToolUse on Write, Edit, Bash
# Purpose: Validate tool inputs against JSON Schema definitions
# Phase 1: Advisory only (exit 0; warnings via stdout JSON additionalContext, #1885)
# Protocol: stdin JSON -> validate -> exit 0
# Channel (#1885): #1775 probe B (CC 2.1.310, `claude -p`, haiku, one PreToolUse Bash hook run) measured that
#   exit-0 stderr did not reach the model; other events, modes and versions were not measured (#1775 comment 6405197553);
#   warnings are delivered as stdout JSON hookSpecificOutput.additionalContext. No stdin passthrough.

set -euo pipefail

# Dependency check: exit silently if jq not available
# Read stdin to its end also when there is nothing to do: else its writer gets a broken pipe.
command -v jq >/dev/null 2>&1 || { command cat >/dev/null || true; exit 0; }

input=$(cat)

# Non-object stdin guard (#1650 B): a hook must never crash on garbage stdin.
# jq's parse error propagates through `set -euo pipefail` as rc=5 without this.
printf '%s' "$input" | jq -e 'type=="object"' >/dev/null 2>&1 || exit 0

# Extract tool info — `?` suppresses errors when tool_input arrives as a scalar
tool_name=$(printf '%s\n' "$input" | jq -r '.tool_name? // "unknown"')
tool_input=$(printf '%s\n' "$input" | jq -c 'if (.tool_input? | type) == "object" then .tool_input else {} end' 2>/dev/null) || tool_input='{}'
[ -n "$tool_input" ] || tool_input='{}'

# Locate the repo root ourselves (#1767): hooks run in the session cwd, which may be
# a subdirectory. Prefer CLAUDE_PROJECT_DIR; fall back to this script's own location
# (<root>/.claude/hooks/scripts/ -> three levels up).
ROOT="${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)}"
SCHEMA_FILE="$ROOT/.claude/schemas/tool-inputs.json"

# Skip if schema file doesn't exist
if [ ! -f "$SCHEMA_FILE" ]; then
  exit 0
fi

warnings=()

case "$tool_name" in
  "Write")
    file_path=$(printf '%s\n' "$tool_input" | jq -r '.file_path? // ""')
    content=$(printf '%s\n' "$tool_input" | jq -r '.content? // ""')

    if [ -z "$file_path" ]; then
      warnings+=("[Schema] Write: file_path is empty or missing")
    fi
    if [ -z "$content" ]; then
      warnings+=("[Schema] Write: content is empty — creating empty file?")
    fi
    ;;

  "Edit")
    file_path=$(printf '%s\n' "$tool_input" | jq -r '.file_path? // ""')
    old_string=$(printf '%s\n' "$tool_input" | jq -r '.old_string? // ""')
    new_string=$(printf '%s\n' "$tool_input" | jq -r '.new_string? // ""')

    if [ -z "$file_path" ]; then
      warnings+=("[Schema] Edit: file_path is empty or missing")
    fi
    if [ -z "$old_string" ]; then
      warnings+=("[Schema] Edit: old_string is empty")
    fi
    if [ "$old_string" = "$new_string" ]; then
      warnings+=("[Schema] Edit: old_string equals new_string — no-op edit")
    fi
    ;;

  "Bash")
    command=$(printf '%s\n' "$tool_input" | jq -r '.command? // ""')

    if [ -z "$command" ]; then
      warnings+=("[Schema] Bash: command is empty")
    fi

    # Check dangerous patterns (#1887): `printf | grep ... >/dev/null`, never `grep -q` — grep reads all input, so printf gets no SIGPIPE under pipefail (tests: schema-validator-1887.test.ts, 320 KB tail)
    # No here-string: bash 3.2.57 writes a temp file for it and the warning is lost when that write fails (`ulimit -f 0`, same test file)
    if printf '%s\n' "$command" | grep -E 'rm\s+-rf\s+["'"'"']?/["'"'"']?(\s|\*|[;&|)]|$)' >/dev/null; then
      warnings+=("[Schema] Bash: DANGER — recursive delete from root detected")
    fi
    if printf '%s\n' "$command" | grep -E '^\s*sudo\s+' >/dev/null; then
      warnings+=("[Schema] Bash: elevated privilege command detected")
    fi
    if printf '%s\n' "$command" | grep -E '> /dev/sd' >/dev/null; then
      warnings+=("[Schema] Bash: direct disk write detected")
    fi
    if printf '%s\n' "$command" | grep -E 'mkfs\.' >/dev/null; then
      warnings+=("[Schema] Bash: filesystem format command detected")
    fi
    # Remote code execution via pipe
    if printf '%s\n' "$command" | grep -E 'curl\s+.*\|\s*(ba)?sh' >/dev/null; then
      warnings+=("[Schema] Bash: remote code execution pattern (curl | bash) detected")
    fi
    if printf '%s\n' "$command" | grep -E 'wget\s+.*\|\s*(ba)?sh' >/dev/null; then
      warnings+=("[Schema] Bash: remote code execution pattern (wget | sh) detected")
    fi
    # Dynamic code execution
    if printf '%s\n' "$command" | grep -E 'eval\s+\$\(' >/dev/null; then
      warnings+=("[Schema] Bash: dynamic code execution (eval) detected")
    fi
    # Broad permission grant
    if printf '%s\n' "$command" | grep -E 'chmod\s+777' >/dev/null; then
      warnings+=("[Schema] Bash: broad permission grant (chmod 777) detected")
    fi
    ;;
esac

# Output warnings (advisory only) via additionalContext
if [ ${#warnings[@]} -gt 0 ]; then
  ctx=$(printf '%s\n' "${warnings[@]}"; printf '%s' "[Schema] Phase 1: advisory only — not blocking")
  jq -cn --arg ctx "$ctx" '{hookSpecificOutput:{hookEventName:"PreToolUse",additionalContext:$ctx}}'
fi

exit 0
