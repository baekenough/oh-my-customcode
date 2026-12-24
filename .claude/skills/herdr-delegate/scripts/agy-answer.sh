#!/bin/bash
# agy-answer.sh <terminal> --cwd DIR [--skip-signature SIG] [--agy-tool NAME]...
#
# OPT-IN part of herdr-delegate: answers ONE Antigravity (agy) permission
# dialog. Runs only with OMCUSTOM_HERDR_AGY_AUTOALLOW=1 (off by default).
# Called by hc-watch.sh. The only other script that presses a key is
# hc-launch.sh, for the folder-trust dialog (#2118), which this one refuses.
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
# --cwd of /, $HOME or an ancestor of $HOME refuses every answer. DIR must also
# be the terminal's real working directory (#2119): `.foreground.cwd` of the
# same `hc get --json` answer, compared by device and inode (hc-lib.sh
# hd_same_cwd); missing, empty, relative, unreadable or different refuses, and
# the top-level `.cwd` is never used, because it can be stale. The dialog must be the bottom of the screen, option 1 the
# one-time option under the cursor (`Yes` in the boxed layout, `Yes, grant
# permission` in the unboxed agy 1.5.x layout of issue #2087), and the screen different from
# --skip-signature (never twice into an unchanged dialog). Just before
# pressing, the screen is read again and the terminal probed again: the key
# is pressed only if the dialog signature is unchanged and the terminal is
# still live, blocked, on the same turn, in the same working directory, with
# the same foreground pid and argv[0] (narrows the read-to-keys window; it cannot close it).
# After pressing once it waits (bounded, HERDR_DELEGATE_AGY_SETTLE_SECONDS,
# default 5) until the status leaves `blocked`, the turn changes, or the
# screen changes.
# Identity (issue #2087, every answer, boxed and unboxed): nothing is pressed
# unless the terminal runs the PINNED agy. The pinned agy is AGY_BIN if set,
# else `agy` resolved from the rebuilt PATH (hc-lib.sh hd_clean_path); it is never taken from the
# terminal, because the foreground program reports its own status (hc
# derives `blocked` from it) and so could be any binary. This script passes
# the pinned path, the terminal's foreground pid and the basename of its
# argv[0] from `hc get --json`; agy-dialog.py refuses a pinned path (as given
# or real) inside the delegation cwd or its git root (by inode), a pinned
# file replaceable by others (group/world-writable file or directory, other
# owner), an argv[0] other than agy/antigravity, a foreground executable
# whose real path is not the pinned real path, and a stopped or traced
# foreground process. Version gate (unboxed layout only, after that): it
# runs `<pinned> --version`, never the foreground binary, and requires 1.5.x.
# Any failure refuses and the reason names it.
#
# Output (stdout, last line): "answered <sig> option<N> <what>" or
# "not-answered <reason>".
# Exit codes: 0 answered; 5 not answered (a person is needed); 2 usage or
#             hc/python3 missing; 8 disabled (OMCUSTOM_HERDR_ORCHESTRATION=off).
set -u

# shellcheck source-path=SCRIPTDIR
# Builtins only up to here: hc-lib.sh rebuilds PATH first (#2119).
case "${BASH_SOURCE[0]}" in */*) HERE="${BASH_SOURCE[0]%/*}/" ;; *) HERE=./ ;; esac
HERE="$(CDPATH='' cd -- "$HERE" && pwd)" || exit 2
# shellcheck source=hc-lib.sh
. "$HERE/hc-lib.sh" || exit 2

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
hd_cwd "$CWD_ROOT" || { echo "agy-answer: --cwd $HD_CWD_WHY" >&2; usage; }

hd_agy_autoallow_on || not_answered "agy auto-allow is off (opt-in: OMCUSTOM_HERDR_AGY_AUTOALLOW=1)"
# Fail closed: no --cwd, no answer (agy-dialog.py refuses it as well).
[ "$CWD_GIVEN" -eq 1 ] || not_answered "no --cwd (the delegation cwd) was given; nothing is auto-answered"
hd_resolve_hc || { echo "agy-answer: herdr CLI not found$HD_HC_WHY" >&2; exit "$HD_EXIT_USAGE"; }
hd_require_python || { echo "agy-answer: python3 not found: $HD_PYTHON_WHY" >&2; exit "$HD_EXIT_USAGE"; }
SETTLE="$(hd_seam "${HERDR_DELEGATE_AGY_SETTLE_SECONDS:-}" 5)"

STATUS="-"; TURN="0"; LIVE="-"; APP="-"; FG_PID="-"; FG_ARGV0="-"
FG_JSON=""
# probe: one `hc get --json` (kept in FG_JSON): status, turn, live state, app,
# foreground pid and the basename of the foreground argv[0].
probe() {
  local out rc
  FG_JSON=""
  out="$("$HC_BIN" get --json "$TERMINAL" 2>/dev/null)"
  rc=$?
  [ "$rc" -eq 0 ] || return 1
  FG_JSON="$out"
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
argv = fg.get("argv")
arg0 = argv[0] if isinstance(argv, list) and argv and isinstance(argv[0], str) else ""
print(f(state), turn, f(d.get("state")), f(app), pid, f(arg0.rsplit("/", 1)[-1]))
')" || return 1
  read -r STATUS TURN LIVE APP FG_PID FG_ARGV0 <<<"$out"
}
# require_same_cwd [<suffix>]: the last probe must show the terminal's
# foreground program working in --cwd, else nothing is answered.
require_same_cwd() {
  local why
  why="$(hd_same_cwd "$FG_JSON" "$CWD_ROOT")"
  [ "$why" = same ] || not_answered "$why${1:-}; nothing is auto-answered"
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
require_same_cwd

SCREEN="$(screen)"
SIG="$(printf '%s' "$SCREEN" | signature)"
[ -n "$SIG" ] || not_answered "could not hash the screen"
[ "$SIG" != "$SKIP_SIG" ] || not_answered "same dialog as the last answer; not pressing again"

DIALOG_ARGS=()
if hd_agy_persist_on; then DIALOG_ARGS=(--persist); fi
# The --cwd is always passed through, even empty, so agy-dialog.py refuses an
# empty/relative/nonexistent one. The pinned agy (even empty, then refused),
# the foreground pid of the first probe and its argv[0] basename feed the
# unboxed layout's version gate.
DIALOG_ARGS+=(--cwd "$CWD_ROOT" --agy-bin "$(hd_pinned_agy)" --agy-argv0 "$FG_ARGV0")
case "$FG_PID" in
  ''|*[!0-9]*) ;;
  *) DIALOG_ARGS+=(--agy-pid "$FG_PID") ;;
esac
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
P_PID="$FG_PID"
P_ARGV0="$FG_ARGV0"
# Re-read right before pressing: the dialog must still be the one classified,
# and the terminal still the one identified (same foreground process).
NOW_SCREEN="$(screen)"
NOW_SIG="$(printf '%s' "$NOW_SCREEN" | signature)"
[ "$NOW_SIG" = "$SIG" ] || not_answered "the dialog changed between classifying and pressing; not pressing"
probe || not_answered "hc get failed right before pressing; not pressing"
[ "$LIVE" = live ] || not_answered "terminal is no longer live right before pressing; not pressing"
[ "$STATUS" = blocked ] || not_answered "status is '$STATUS' right before pressing, not blocked; not pressing"
[ "$TURN" = "$T0" ] || not_answered "the turn changed between classifying and pressing; not pressing"
[ "$FG_PID" = "$P_PID" ] && [ "$FG_ARGV0" = "$P_ARGV0" ] ||
  not_answered "the terminal's foreground process changed between classifying and pressing; not pressing"
require_same_cwd " right before pressing"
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
