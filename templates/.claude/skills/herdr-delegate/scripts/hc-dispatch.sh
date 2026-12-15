#!/usr/bin/env bash
# hc-dispatch.sh [--force] [--no-watch] [--max-minutes M] [--agy-tool NAME]... <terminal> <brief-file> [<result-file>...]
#
# Mode B of herdr-delegate: dispatch a brief to a USER-OPENED hc terminal (one
# with no parent). Sends ONE line: a pointer to the brief plus the mandatory
# report command `hc-report.sh --token <T> "<result>" "<summary>"` (the target
# is fixed in a 0600 mapping file). The task itself stays in the brief file. Then (unless --no-watch) execs hc-watch.sh as a fallback,
# because a parentless terminal that blocks or crashes sends no note.
# Run it with Bash run_in_background=true.
#
# Readiness (from `hc get --json <t>`):
#   idle    -> `hc send --if idle`: hc refuses (exit 10 status_mismatch) if the
#              status changed meanwhile.
#   done    -> hc has no `--if done`: re-checked right before a plain send.
#   working -> refused unless --force (deliberate steering); the watch then
#              waits for one more turn.
#   blocked, error, no agent status -> always refused (a person is needed;
#              typed text could answer a permission dialog). hc's own
#              `send --force` is never used.
# The terminal must be live and must not be this session's own terminal.
#
# Codex without --no-daemon in its foreground argv: warning (the user opened
# that terminal; the dispatcher cannot relaunch it). Identify the report by
# its result path, not by its from= tag.
# Result files: right before the send, the parent directory of each absolute
# <result-file> argument is created (0700) so the child does not stop at
# "create a directory outside Owned"; a relative one is skipped with a warning.
# Nothing is created when the dispatch is refused before the send. When the
# send itself fails (status_mismatch or another hc send error) the directories
# created for it are left in place and named on stderr.
# Antigravity (app antigravity/agy): with the opt-in
# OMCUSTOM_HERDR_AGY_AUTOALLOW=1, `agy-allow.sh --check` (read-only) reports
# missing grants; it never writes while agy runs.
#
# Exit codes: 1 refused or send failed (nothing resent), 2 usage error or
#             HC_TERMINAL_ID unset, 8 disabled; otherwise hc-watch.sh's exit
#             code (0/3/4/5/6/7), or 0 with --no-watch.
# Env: HC (hc binary; tests point it at a stub), HC_TERMINAL_ID (report
#      target, required), OMCUSTOM_STATE_DIR, OMCUSTOM_HERDR_ORCHESTRATION,
#      OMCUSTOM_HERDR_AGY_AUTOALLOW.
set -u

# shellcheck source-path=SCRIPTDIR
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=hc-lib.sh
. "$HERE/hc-lib.sh"

usage() {
  echo "usage: hc-dispatch.sh [--force] [--no-watch] [--max-minutes M] [--agy-tool NAME]... <terminal> <brief-file> [<result-file>...]" >&2
  echo "       requires HC_TERMINAL_ID (this session's hc address, the report target)" >&2
  exit "$HD_EXIT_USAGE"
}

if hd_disabled; then
  echo "hc-dispatch: herdr orchestration is disabled (OMCUSTOM_HERDR_ORCHESTRATION=off); nothing sent" >&2
  exit "$HD_EXIT_DISABLED"
fi

FORCE=0
WATCH=1
MAX_MINUTES=180
POS=()
AGY_TOOLS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --force) FORCE=1; shift ;;
    --no-watch) WATCH=0; shift ;;
    --max-minutes) [ $# -ge 2 ] || usage; MAX_MINUTES="$2"; shift 2 ;;
    --agy-tool) [ $# -ge 2 ] || usage; AGY_TOOLS+=("$2"); shift 2 ;;
    -h|--help) usage ;;
    -*) echo "hc-dispatch: unknown option $1" >&2; usage ;;
    *) POS+=("$1"); shift ;;
  esac
done
[ "${#POS[@]}" -ge 2 ] || usage
hd_uint "$MAX_MINUTES" || { echo "hc-dispatch: --max-minutes must be a non-negative integer" >&2; usage; }
MAX_MINUTES=$((10#$MAX_MINUTES))
SELF="${HC_TERMINAL_ID:-}"
if [ -z "$SELF" ]; then
  echo "hc-dispatch: HC_TERMINAL_ID is not set; run this from inside an hc terminal (the report target)" >&2
  usage
fi
hd_valid_terminal "$SELF" || { echo "hc-dispatch: HC_TERMINAL_ID is not a valid hc address" >&2; usage; }
TERMINAL="${POS[0]}"
hd_valid_terminal "$TERMINAL" || { echo "hc-dispatch: invalid terminal name" >&2; usage; }
RESULTS=()
if [ "${#POS[@]}" -gt 2 ]; then RESULTS=("${POS[@]:2}"); fi

if ! hd_check_brief "${POS[1]}"; then
  echo "hc-dispatch: $HD_BRIEF_WHY; nothing sent" >&2
  exit "$HD_EXIT_REFUSED"
fi
if grep -q '{{' "$BRIEF_ABS"; then
  echo "hc-dispatch: WARNING brief still contains '{{' (an unfilled template placeholder?)" >&2
fi

hd_resolve_hc || { echo "hc-dispatch: herdr CLI not found (HC, hc on PATH, ~/.local/bin/herdr-core)" >&2; exit "$HD_EXIT_USAGE"; }
hd_require_python || { echo "hc-dispatch: python3 not found" >&2; exit "$HD_EXIT_USAGE"; }

STATUS="-"; TURN="0"; LIVE="-"; EXITCODE="-"; APP="-"; P_SELF="0"; P_NODAEMON="0"
read_probe() {
  local out
  out="$(hd_probe "$TERMINAL")" || return 1
  [ -n "$out" ] || return 1
  # shellcheck disable=SC2034  # EXITCODE is part of the probe line
  read -r STATUS TURN LIVE EXITCODE APP P_SELF P_NODAEMON <<<"$out"
}

if ! read_probe; then
  echo "hc-dispatch: terminal not found or hc get failed: $TERMINAL; nothing sent" >&2
  exit "$HD_EXIT_REFUSED"
fi
if [ "$LIVE" != "live" ]; then
  echo "hc-dispatch: terminal $TERMINAL is not live ($LIVE); nothing sent" >&2
  exit "$HD_EXIT_REFUSED"
fi
if [ "$P_SELF" = 1 ] || [ "$TERMINAL" = "$SELF" ]; then
  echo "hc-dispatch: $TERMINAL is this session's own terminal ($SELF); nothing sent" >&2
  exit "$HD_EXIT_REFUSED"
fi

WATCH_AGY_ARGS=()
if hd_is_agy_app "$APP"; then
  for t in ${AGY_TOOLS[@]+"${AGY_TOOLS[@]}"}; do WATCH_AGY_ARGS+=(--agy-tool "$t"); done
  if hd_agy_autoallow_on; then
    if ! CHECK_OUT="$("$HERE/agy-allow.sh" --check ${AGY_TOOLS[@]+"${AGY_TOOLS[@]}"} 2>&1)"; then
      printf '%s\n' "$CHECK_OUT" | hd_sanitize >&2
      echo "hc-dispatch: WARNING agy grants are missing. agy-allow.sh never writes while agy runs: quit agy in $TERMINAL, run agy-allow.sh, restart agy. Until then the watcher may answer allow-listed dialogs (opt-in)." >&2
    fi
  fi
fi
if [ "$(hd_lower "$APP")" = codex ] && [ "$P_NODAEMON" != 1 ]; then
  echo "hc-dispatch: WARNING $TERMINAL runs codex without --no-daemon; hc's manual requires it, or its commands run outside hc and a report's from= may name another terminal. Identify the report by its result path." >&2
fi

IF_ARGS=()
case "$STATUS" in
  idle)
    IF_ARGS=(--if idle) ;;
  done)
    if ! read_probe || [ "$LIVE" != "live" ] || [ "$STATUS" != "done" ]; then
      echo "hc-dispatch: terminal $TERMINAL changed before the send (now '$STATUS', $LIVE); nothing sent" >&2
      exit "$HD_EXIT_REFUSED"
    fi ;;
  working)
    if [ "$FORCE" -ne 1 ]; then
      echo "hc-dispatch: terminal $TERMINAL ($APP) is 'working'; refusing to send (use --force only to steer it deliberately). Nothing sent." >&2
      exit "$HD_EXIT_REFUSED"
    fi
    echo "hc-dispatch: --force given; sending to a working terminal" >&2 ;;
  *)
    echo "hc-dispatch: terminal $TERMINAL ($APP) status is '$STATUS' (blocked/error need a person; '-' = no agent status); refusing. Nothing sent. Inspect with: hc read $TERMINAL" >&2
    exit "$HD_EXIT_REFUSED" ;;
esac
PRE_STATUS="$STATUS"
# The delegation cwd: with the opt-in, the watcher auto-answers nothing when it
# is /, $HOME or an ancestor of $HOME.
DISPATCH_CWD="$(pwd -P)"

if ! REPORT_SCRIPT="$(hd_report_script)"; then
  echo "hc-dispatch: hc-report.sh is missing or its path has unsupported characters; nothing sent" >&2
  exit "$HD_EXIT_REFUSED"
fi
if ! TOKEN="$(hd_new_report_target "$SELF")" || [ -z "$TOKEN" ]; then
  echo "hc-dispatch: could not record the report target in the per-user state directory (omcustom-state-dir.sh); nothing sent" >&2
  exit "$HD_EXIT_REFUSED"
fi
MSG="$(hd_task_line "$BRIEF_ABS" "$REPORT_SCRIPT" "$TOKEN")"
HD_CREATED_DIRS=""
for rf in ${RESULTS[@]+"${RESULTS[@]}"}; do
  hd_make_result_parent hc-dispatch "$rf"
done
echo "hc-dispatch: terminal=$TERMINAL agent=$APP status=$STATUS turn=$TURN brief=$BRIEF_ABS report_to=$SELF"
# stdout (the send result JSON) is captured; hc's stderr passes through.
SEND_OUT="$("$HC_BIN" send --json ${IF_ARGS[@]+"${IF_ARGS[@]}"} "$TERMINAL" "$MSG")"
SEND_RC=$?
if [ "$SEND_RC" -ne 0 ]; then
  if [ "$SEND_RC" -eq 10 ]; then
    echo "hc-dispatch: status changed before the send (status_mismatch); nothing sent: $(printf '%s' "$SEND_OUT" | hd_sanitize)" >&2
  else
    echo "hc-dispatch: hc send failed (exit $SEND_RC): $(printf '%s' "$SEND_OUT" | hd_sanitize)" >&2
    echo "hc-dispatch: do NOT resend blindly; it may have arrived. Check with: hc read $TERMINAL" >&2
  fi
  if [ -n "${HD_CREATED_DIRS:-}" ]; then
    while IFS= read -r cd_; do
      [ -n "$cd_" ] && echo "hc-dispatch: the result directory created before the send was left in place: $cd_" >&2
    done <<<"$HD_CREATED_DIRS"
  fi
  exit "$HD_EXIT_REFUSED"
fi
echo "hc-dispatch: sent (report token $TOKEN -> $SELF)"

# The send result carries the turn and the program's status when the text went in.
SENT_TURN="-"; SENT_STATUS="-"
read -r SENT_TURN SENT_STATUS <<<"$(printf '%s' "$SEND_OUT" | python3 -I -c '
import json, sys
try:
    d = json.load(sys.stdin)
    t = d.get("turn") if isinstance(d, dict) else None
    s = d.get("status") if isinstance(d, dict) else None
    if isinstance(s, dict):
        s = s.get("state")
    print(t if isinstance(t, int) and t >= 0 else "-", s if isinstance(s, str) and s else "-")
except Exception:
    print("- -")
' 2>/dev/null)"
if hd_uint "${SENT_TURN:-}"; then
  SINCE=$((10#$SENT_TURN))
else
  echo "hc-dispatch: WARNING could not read the turn from the hc send output; using the turn probed before the send ($TURN)" >&2
  SINCE="$TURN"
fi
if [ "$PRE_STATUS" = working ] || [ "${SENT_STATUS:-}" = working ]; then
  # A turn was already running when the text went in: wait for one more turn.
  SINCE=$((SINCE + 1))
  echo "hc-dispatch: WARNING the agent was working when the text went in; watching for one more turn (since-turn $SINCE). hc read $TERMINAL to confirm the task started." >&2
fi

if [ "$WATCH" -eq 0 ]; then
  echo "hc-dispatch: --no-watch; start the fallback yourself in background: hc-watch.sh $TERMINAL --since-turn $SINCE --cwd $DISPATCH_CWD${WATCH_AGY_ARGS[*]:+ ${WATCH_AGY_ARGS[*]}}"
  exit "$HD_EXIT_OK"
fi
exec "$HERE/hc-watch.sh" "$TERMINAL" --since-turn "$SINCE" --max-minutes "$MAX_MINUTES" --cwd "$DISPATCH_CWD" ${WATCH_AGY_ARGS[@]+"${WATCH_AGY_ARGS[@]}"} ${RESULTS[@]+"${RESULTS[@]}"}
