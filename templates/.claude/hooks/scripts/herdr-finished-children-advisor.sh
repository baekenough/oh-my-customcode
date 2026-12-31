#!/usr/bin/env bash
# herdr-finished-children-advisor.sh — PreToolUse(Agent|Task): before a commit/push delegation, name
# the herdr children that finished a turn and are still open (#2143)
#
# Advisory only: every exit is `exit 0`, the detector's stderr is discarded, and the only hc call is
# the one hc-detect.sh makes to list terminals; nothing is closed here. The rule it repeats is Mode A
# step 5 of the herdr-delegate SKILL.md (close an accepted child; before a commit none is left over).
#
# Fires only when all of these hold: OMCUSTOM_HERDR_ORCHESTRATION is not off/0/false/no (any case),
# HC_TERMINAL_ID is set (without these two stdin is only read to its end), the payload has no agent_id (the hook is
# then not inside a subagent), tool_input.subagent_type is "mgr-gitnerd", and tool_input.prompt or
# .description holds commit or push (also -s, -ed, -ing forms; or their Korean spellings). A closed
# stdin exits at once.
#
# The list comes from <project>/.claude/skills/herdr-delegate/scripts/hc-detect.sh
# --finished-children (format and selection rule in that header), run in a new process group that is
# killed after 2 seconds (OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS may lower it, 1..2000, as in
# herdr-idle-advisor.sh). The project is CLAUDE_PROJECT_DIR when non-empty, else the git toplevel,
# else pwd; the --cwd passed on is the stdin .cwd when it is a string naming a directory, else
# pwd -P. The fields of each row are matched against the same character sets again before they reach
# the model. At most 30 children are named and the rest are counted, so the text stays well under
# 10,000 characters (guides/claude-code/15-version-compatibility.md, v2.1.314 note: hook output is
# cut there; recorded for PreCompact, not measured for PreToolUse).
#
# No throttle and no state file: the trigger is one delegation kind, and repeating the list while the
# children are still open is what the reminder is for.
#
# Output: {"hookSpecificOutput":{"hookEventName":"PreToolUse","additionalContext":"..."}}

# Read stdin to its end also when there is nothing to do: else its writer gets a broken pipe.
quit() { command cat >/dev/null 2>&1; exit 0; }

case "${OMCUSTOM_HERDR_ORCHESTRATION:-}" in
  [Oo][Ff][Ff] | 0 | [Ff][Aa][Ll][Ss][Ee] | [Nn][Oo]) quit ;;
esac
if [ -z "${HC_TERMINAL_ID:-}" ]; then
  quit
fi

command -v jq >/dev/null 2>&1 || quit
command -v python3 >/dev/null 2>&1 || quit

# Closed stdin: a command substitution would then read its own output pipe and never end (observed
# with bash 3.2.57).
if ! { true 3<&0; } 2>/dev/null; then
  exit 0
fi

# One jq pass over stdin. It prints "y<cwd>" when the advisory applies (<cwd> is empty unless .cwd is
# a string) and nothing otherwise. -s with length == 1: two JSON documents on stdin print nothing.
fire=$(jq -rs '
  if length == 1 then .[0] else empty end
  | if type == "object"
    and (.tool_name == "Agent" or .tool_name == "Task")
    and .agent_id == null
    and (.tool_input | type) == "object"
    and .tool_input.subagent_type == "mgr-gitnerd"
    and ([.tool_input.prompt, .tool_input.description] | map(strings) | join("\n")
         | test("\\b(commit(s|ted|ting)?|push(es|ed|ing)?)\\b|커밋|푸시|푸쉬"; "i"))
    then "y" + ((.cwd | strings) // "") else empty end' 2>/dev/null) || quit
case "$fire" in
  y*) herdr_cwd=${fire#y} ;;
  *) exit 0 ;;
esac

HERDR_ROOT="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
HERDR_DETECT="$HERDR_ROOT/.claude/skills/herdr-delegate/scripts/hc-detect.sh"
[ -f "$HERDR_DETECT" ] || exit 0

if [ -z "$herdr_cwd" ] || [ ! -d "$herdr_cwd" ]; then
  herdr_cwd=$(pwd -P 2>/dev/null) || exit 0
fi

herdr_limit_ms=2000
case "${OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS:-}" in
  '' | *[!0123456789]*) ;; # listed: in bash 3.2 under en_US.UTF-8, [0-9] also matches U+2185
  ?????*) ;;
  *)
    if [ "$((10#$OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS))" -ge 1 ] &&
      [ "$((10#$OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS))" -le 2000 ]; then
      herdr_limit_ms=$((10#$OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS))
    fi
    ;;
esac

# Runs the detector in its own process group (killed as a whole at the deadline, so no hc child
# outlives the hook and keeps the pipe open) and prints the child list on one line. Exit 1 on any
# failure, including output whose count line does not match the rows.
list=$(python3 -I -c '
import os, re, signal, subprocess, sys
limit = int(sys.argv[1]) / 1000.0
try:
    p = subprocess.Popen(sys.argv[2:], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, start_new_session=True)
except Exception:
    sys.exit(1)
try:
    out, _ = p.communicate(timeout=limit)
except subprocess.TimeoutExpired:
    try:
        os.killpg(p.pid, signal.SIGKILL)
    except Exception:
        pass
    sys.exit(1)
if p.returncode != 0:
    sys.exit(1)
lines = out.decode("utf-8", "replace").split("\n")
if lines and lines[-1] == "":
    lines.pop()
if not lines or lines[-1] != "finished-children: %d" % (len(lines) - 1):
    sys.exit(1)

def field(value, pattern):
    return value if re.fullmatch(pattern, value) else ""

items = []
for line in lines[:-1]:
    f = line.split("\t")
    if len(f) != 4 or f[3] not in ("done", "idle") or not field(f[0], r"t[0-9a-z]{1,16}"):
        continue
    agent = field(f[1], r"[A-Za-z0-9][A-Za-z0-9_.-]{0,31}")
    name = field(f[2], r"(?!t[0-9]+\Z)[a-z0-9][a-z0-9._-]{0,31}")  # hd_valid_name (hc-lib.sh)
    agent = "agent " + agent if agent not in ("", "-") else "agent unknown"
    name = "name " + name if name not in ("", "-") else "no name"
    items.append("%s (%s, %s, %s)" % (f[0], agent, name, f[3]))
shown = "; ".join(items[:30])
if len(items) > 30:
    shown += "; and %d more not named here (see hc ls)" % (len(items) - 30)
print(shown)
' "$herdr_limit_ms" bash "$HERDR_DETECT" --finished-children --cwd "$herdr_cwd" 2>/dev/null) || exit 0
[ -n "$list" ] || exit 0

ctx="[herdr-finished-children-advisor] herdr children this session started have finished a turn and are still open (#2143): ${list}.
Before this commit/push delegation, read each result, then accept the work or give that child its next piece. Close every child whose work you accept with \`hc kill <addr>; hc rm <addr>\` (only terminals this session started). Advisory only. Off: OMCUSTOM_HERDR_ORCHESTRATION=off."

# The text goes through stdin, not an argument (an argument has a size limit), and through --rawfile,
# as in r007-r008-drift-advisor.sh.
printf '%s' "$ctx" | jq -cn --rawfile ctx /dev/stdin \
  '{hookSpecificOutput: {hookEventName: "PreToolUse", additionalContext: $ctx}}' 2>/dev/null || true
exit 0
