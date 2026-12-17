#!/usr/bin/env bash
# agy-answer.sh <terminal> --cwd DIR [--skip-signature SIG] [--agy-tool NAME]...
#
# OPT-IN part of herdr-delegate: answers ONE Antigravity (agy) permission
# dialog. Runs only with OMCUSTOM_HERDR_AGY_AUTOALLOW=1 (off by default).
# Called by hc-watch.sh; this is the only herdr-delegate script that presses keys.
#
# What it answers (agy-dialog.py decides; anything else -> a person decides):
#   - ONLY a tool dialog for an allow-listed tool (agy-allow.sh --list-tools
#     plus --agy-tool names): option 1, or option 3 (persist tool:<name>) only
#     with the second opt-in OMCUSTOM_HERDR_AGY_PERSIST=1 and an exact match.
# Command dialogs - read-only commands and this skill's own hc-report.sh call
# alike - are never answered: measured on hc 0.1.23, `hc read` strips trailing
# spaces, so a command padded with spaces and cut at the screen edge looks like
# a complete one. --cwd DIR (the delegation cwd) is required: without it
# nothing is pressed (exit 5, not answered; checked before hc is called), and a
# --cwd of /, $HOME or an ancestor of $HOME refuses every answer. The dialog must be the bottom of the screen, option 1 the
# one-time option under the cursor (`Yes` in the boxed layout, `Yes, grant
# permission` in the unboxed agy 1.5.x layout of issue #2087), and the screen different from
# --skip-signature (never twice into an unchanged dialog). Just before
# pressing, the screen is read again and the key is pressed only if the dialog
# signature is unchanged (narrows the read-to-keys window; it cannot close it).
# After pressing once it waits (bounded, HERDR_DELEGATE_AGY_SETTLE_SECONDS,
# default 5) until the status leaves `blocked`, the turn changes, or the
# screen changes.
# Version gate (issue #2087): the unboxed layout is answered only when the
# agy running in the terminal reports version 1.5.x. This script passes the
# terminal's foreground process id from `hc get --json` (.foreground.pid)
# and, only if AGY_BIN is set (a test seam / explicit choice), AGY_BIN;
# agy-dialog.py resolves the running executable from the process id (with
# AGY_BIN it must be the same file), refuses one inside the delegation cwd
# or replaceable by others (group/world-writable file or directory, other
# owner), and runs `<executable> --version` only for an unboxed screen that
# already matches. `agy` on PATH is not used. No process id, an unresolvable
# one, an untrusted file, unparseable output or another version refuses
# that layout and the reason names it. The boxed layout is not version-gated.
#
# Output (stdout, last line): "answered <sig> option<N> <what>" or
# "not-answered <reason>".
# Exit codes: 0 answered; 5 not answered (a person is needed); 2 usage or
#             hc/python3 missing; 8 disabled (OMCUSTOM_HERDR_ORCHESTRATION=off).
set -u

# shellcheck source-path=SCRIPTDIR
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=hc-lib.sh
. "$HERE/hc-lib.sh"

usage() {
  echo "usage: agy-answer.sh <terminal> --cwd DIR [--skip-signature SIG] [--agy-tool NAME]..." >&2
  exit "$HD_EXIT_USAGE"
}

not_answered() {
  echo "not-answered $1"
  exit "$HD_EXIT_NEEDS_PERSON"
}

if hd_disabled; then
  echo "not-answered herdr orchestration is disabled"
  exit "$HD_EXIT_DISABLED"
fi

TERMINAL=""
CWD_ROOT=""
CWD_GIVEN=0
SKIP_SIG="-"
AGY_TOOLS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --skip-signature) [ $# -ge 2 ] || usage; SKIP_SIG="$2"; shift 2 ;;
    --cwd) [ $# -ge 2 ] || usage; CWD_ROOT="$2"; CWD_GIVEN=1; shift 2 ;;
    --agy-tool) [ $# -ge 2 ] || usage; AGY_TOOLS+=("$2"); shift 2 ;;
    -h|--help) usage ;;
    -*) echo "agy-answer: unknown option $1" >&2; usage ;;
    *) [ -z "$TERMINAL" ] || usage; TERMINAL="$1"; shift ;;
  esac
done
[ -n "$TERMINAL" ] || usage
hd_valid_terminal "$TERMINAL" || { echo "agy-answer: invalid terminal name" >&2; usage; }

hd_agy_autoallow_on || not_answered "agy auto-allow is off (opt-in: OMCUSTOM_HERDR_AGY_AUTOALLOW=1)"
# Fail closed: no --cwd, no answer (agy-dialog.py refuses it as well).
[ "$CWD_GIVEN" -eq 1 ] || not_answered "no --cwd (the delegation cwd) was given; nothing is auto-answered"
hd_resolve_hc || { echo "agy-answer: herdr CLI not found" >&2; exit "$HD_EXIT_USAGE"; }
hd_require_python || { echo "agy-answer: python3 not found" >&2; exit "$HD_EXIT_USAGE"; }
SETTLE="$(hd_seam "${HERDR_DELEGATE_AGY_SETTLE_SECONDS:-}" 5)"

STATUS="-"; TURN="0"; LIVE="-"; APP="-"; FG_PID="-"
# probe: one `hc get --json`: status, turn, live state, app and foreground pid.
probe() {
  local out rc
  out="$("$HC_BIN" get --json "$TERMINAL" 2>/dev/null)"
  rc=$?
  [ "$rc" -eq 0 ] || return 1
  out="$(printf '%s' "$out" | python3 -I -c '
import json, re, sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(1)
if not isinstance(d, dict):
    sys.exit(1)
st = d.get("status")
fg = d.get("foreground") if isinstance(d.get("foreground"), dict) else {}
state, app = (st.get("state"), st.get("app")) if isinstance(st, dict) else (st, None)
app = app or d.get("agent") or fg.get("name")
def f(v):
    return "-" if v is None or v == "" else re.sub(r"\s+", "_", str(v))
turn = d.get("turn")
turn = str(turn) if isinstance(turn, int) and turn >= 0 else "0"
pid = fg.get("pid")
pid = str(pid) if isinstance(pid, int) and not isinstance(pid, bool) and 0 < pid < 10**9 else "-"
print(f(state), turn, f(d.get("state")), f(app), pid)
')" || return 1
  read -r STATUS TURN LIVE APP FG_PID <<<"$out"
}
screen() {
  "$HC_BIN" read --lines 0 "$TERMINAL" 2>/dev/null
}
signature() {
  python3 -I "$HERE/agy-dialog.py" --signature | sed -n 's/^sig //p'
}

probe || not_answered "terminal not found or hc get failed"
[ "$LIVE" = live ] || not_answered "terminal is not live"
[ "$STATUS" = blocked ] || not_answered "status is '$STATUS', not blocked"
hd_is_agy_app "$APP" || not_answered "app is '$APP', not antigravity/agy"

SCREEN="$(screen)"
SIG="$(printf '%s' "$SCREEN" | signature)"
[ -n "$SIG" ] || not_answered "could not hash the screen"
[ "$SIG" != "$SKIP_SIG" ] || not_answered "same dialog as the last answer; not pressing again"

DIALOG_ARGS=()
if hd_agy_persist_on; then DIALOG_ARGS=(--persist); fi
# The --cwd is always passed through, even empty, so agy-dialog.py refuses an
# empty/relative/nonexistent one. The foreground pid of the first probe and
# AGY_BIN (even empty, then refused) feed the unboxed layout's version gate.
DIALOG_ARGS+=(--cwd "$CWD_ROOT")
case "$FG_PID" in
  ''|*[!0-9]*) ;;
  *) DIALOG_ARGS+=(--agy-pid "$FG_PID") ;;
esac
if [ -n "${AGY_BIN+set}" ]; then DIALOG_ARGS+=(--agy-bin "$AGY_BIN"); fi
VERDICT="$(printf '%s' "$SCREEN" | python3 -I "$HERE/agy-dialog.py" ${DIALOG_ARGS[@]+"${DIALOG_ARGS[@]}"} 2>/dev/null)" || VERDICT="reject screen could not be classified"
read -r V_KIND V_OPT V_TYPE V_WHAT <<<"$VERDICT"
[ "$V_KIND" = answer ] || not_answered "not auto-answerable: ${VERDICT#reject }"
case "$V_TYPE" in
  tool)
    ALLOWED="$("$HERE/agy-allow.sh" --list-tools ${AGY_TOOLS[@]+"${AGY_TOOLS[@]}"} 2>/dev/null)"
    printf '%s\n' "$ALLOWED" | grep -qxF -- "$V_WHAT" || not_answered "agy asks for tool:$V_WHAT, not in the auto-allow list"
    WHAT="tool:$V_WHAT" ;;
  *) not_answered "unexpected classifier output" ;;
esac
case "$V_OPT" in
  1) KEYS=(enter) ;;
  3) KEYS=(down down enter) ;;
  *) not_answered "unexpected option '$V_OPT'" ;;
esac

T0="$TURN"
# Re-read right before pressing: the dialog must still be the one classified.
NOW_SCREEN="$(screen)"
NOW_SIG="$(printf '%s' "$NOW_SCREEN" | signature)"
[ "$NOW_SIG" = "$SIG" ] || not_answered "the dialog changed between classifying and pressing; not pressing"
"$HC_BIN" keys "$TERMINAL" "${KEYS[@]}" >/dev/null 2>&1 || not_answered "hc keys failed for $WHAT"

i=0
LIMIT=$((SETTLE * 2))
while :; do
  if ! probe; then break; fi
  if [ "$STATUS" != blocked ] || [ "$TURN" != "$T0" ]; then break; fi
  NEW_SCREEN="$(screen)"
  NEW_SIG="$(printf '%s' "$NEW_SCREEN" | signature)"
  [ "$NEW_SIG" != "$SIG" ] && break
  if [ "$i" -ge "$LIMIT" ]; then
    echo "agy-answer: pressed option $V_OPT for $WHAT" >&2
    not_answered "still blocked on the same dialog ${SETTLE}s after answering $WHAT; not pressing again"
  fi
  i=$((i + 1))
  sleep 0.5
done
echo "answered $SIG option$V_OPT $WHAT"
exit "$HD_EXIT_OK"
