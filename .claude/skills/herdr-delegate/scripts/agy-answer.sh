#!/usr/bin/env bash
# agy-answer.sh <terminal> [--skip-signature SIG] [--agy-tool NAME]...
#
# OPT-IN part of herdr-delegate: answers ONE Antigravity (agy) permission
# dialog. Runs only with OMCUSTOM_HERDR_AGY_AUTOALLOW=1 (off by default).
# Called by hc-watch.sh; this is the only herdr-delegate script that presses keys.
#
# Default answer: option 1, the ONE-TIME "Yes" (key: enter). Option 3
# "Yes, and always ... (Persist to settings.json)" (keys: down down enter) only
# with the second opt-in OMCUSTOM_HERDR_AGY_PERSIST=1 AND when what it persists
# equals exactly what was classified (the tool, or a prefix equal to the full
# command); a shorter prefix would approve unclassified later commands, so it
# falls back to option 1. (The issue #2065 proposal always chose option 3;
# changed for that security reason.)
#
# It answers only when ALL hold:
#   - the terminal is live, its status is `blocked`, its app is antigravity/agy;
#   - agy-dialog.py classifies the visible screen (`hc read --lines 0`) as a
#     tool dialog whose tool is in the allowlist (`agy-allow.sh --list-tools`
#     plus --agy-tool names), or as a command dialog whose full command is
#     read-only; option 1 is a plain one-time Yes and the cursor is visibly on it;
#   - the screen differs from --skip-signature (never twice into an unchanged
#     dialog).
# It presses once, then waits (bounded, HERDR_DELEGATE_AGY_SETTLE_SECONDS,
# default 5) until the status leaves `blocked`, the turn changes, or the
# screen changes.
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
  echo "usage: agy-answer.sh <terminal> [--skip-signature SIG] [--agy-tool NAME]..." >&2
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
SKIP_SIG="-"
AGY_TOOLS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --skip-signature) [ $# -ge 2 ] || usage; SKIP_SIG="$2"; shift 2 ;;
    --agy-tool) [ $# -ge 2 ] || usage; AGY_TOOLS+=("$2"); shift 2 ;;
    -h|--help) usage ;;
    -*) echo "agy-answer: unknown option $1" >&2; usage ;;
    *) [ -z "$TERMINAL" ] || usage; TERMINAL="$1"; shift ;;
  esac
done
[ -n "$TERMINAL" ] || usage
hd_valid_terminal "$TERMINAL" || { echo "agy-answer: invalid terminal name" >&2; usage; }

hd_agy_autoallow_on || not_answered "agy auto-allow is off (opt-in: OMCUSTOM_HERDR_AGY_AUTOALLOW=1)"
hd_resolve_hc || { echo "agy-answer: herdr CLI not found" >&2; exit "$HD_EXIT_USAGE"; }
hd_require_python || { echo "agy-answer: python3 not found" >&2; exit "$HD_EXIT_USAGE"; }
SETTLE="$(hd_seam "${HERDR_DELEGATE_AGY_SETTLE_SECONDS:-}" 5)"

STATUS="-"; TURN="0"; LIVE="-"; APP="-"
probe() {
  local out
  out="$(hd_probe "$TERMINAL")" || return 1
  # shellcheck disable=SC2034  # unused probe fields
  read -r STATUS TURN LIVE P_EXIT APP P_SELF P_NODAEMON <<<"$out"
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
VERDICT="$(printf '%s' "$SCREEN" | python3 -I "$HERE/agy-dialog.py" ${DIALOG_ARGS[@]+"${DIALOG_ARGS[@]}"} 2>/dev/null)" || VERDICT="reject screen could not be classified"
read -r V_KIND V_OPT V_TYPE V_WHAT <<<"$VERDICT"
[ "$V_KIND" = answer ] || not_answered "not auto-answerable: ${VERDICT#reject }"
case "$V_TYPE" in
  tool)
    ALLOWED="$("$HERE/agy-allow.sh" --list-tools ${AGY_TOOLS[@]+"${AGY_TOOLS[@]}"} 2>/dev/null)"
    printf '%s\n' "$ALLOWED" | grep -qxF -- "$V_WHAT" || not_answered "agy asks for tool:$V_WHAT, not in the auto-allow list"
    WHAT="tool:$V_WHAT" ;;
  command) WHAT="read-only command '$V_WHAT'" ;;
  *) not_answered "unexpected classifier output" ;;
esac
case "$V_OPT" in
  1) KEYS=(enter) ;;
  3) KEYS=(down down enter) ;;
  *) not_answered "unexpected option '$V_OPT'" ;;
esac

T0="$TURN"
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
