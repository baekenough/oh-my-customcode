#!/bin/bash
# hc-dispatch.sh [--force] [--no-watch] [--no-report] [--max-minutes M] [--agy-tool NAME]... <terminal> <brief-file> [<result-file>...]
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
#   blocked, error -> always refused (a person is needed; typed text could
#              answer a permission dialog). hc's own `send --force` is never
#              used.
#   no agent status -> always refused, and the message says which case it is
#              (hc-lib.sh hd_state, as in hc-watch.sh): a startup dialog, named
#              by its record; a shell in the foreground (the agent exited); or
#              not reported, which is no evidence of an exit.
# The terminal must be live and must not be this session's own terminal. All
# these refusals are exit 1 with nothing sent. The second look at a `done`
# terminal is judged by the same rule; when that hc get fails, the first answer
# is not used again.
#
# Codex without --no-daemon in its foreground argv: warning (the user opened
# that terminal; the dispatcher cannot relaunch it). Identify the report by
# its result path, not by its from= tag.
# Codex result files (#2116): one warning, never a refusal, when a brief
# `Result file:` path is outside what that terminal can write, or when that
# cannot be decided (hc-lib.sh hd_codex_dispatch_check).
# Result files: right before the send, the parent directory of each absolute
# <result-file> argument is created (0700) so the child does not stop at
# "create a directory outside Owned"; a relative one is skipped with a warning.
# Nothing is created when the dispatch is refused before the send. When the
# send itself fails (status_mismatch or another hc send error) the directories
# created for it are left in place and named on stderr.
# --no-report (#2077/#2079, the standard call): the line carries NO report
# command, no token and no mapping file are created, and the child writes the
# result file(s) and stops; nothing is typed back into this session.
# HC_TERMINAL_ID is still required (this session's own terminal is refused).
# The brief is the source of the result paths: its absolute `Result file:`
# lines (at least one; a malformed declaration refuses the brief, but prose
# after `Result file:` that is clearly a plain sentence, next to a valid line, is
# only warned about and ignored: hc-lib.sh hd_brief_result_files, #2110); given
# <result-file> arguments are only a cross-check and must be exactly that
# list, in order. A
# path that already exists (a dangling link too), is named twice, has a
# `.`/`..` component or a symlinked existing prefix, or a list mismatch: exit 2
# before any hc call, directory or send. The watcher gets every path.
# Both modes print the result paths and the collection rule (check them with
# `hc-watch.sh --results-only` on every return and after a dialog closes).
# A brief whose `## Trust contract (security reviews)` section is empty or
# still holds `{{` gets one warning (hc-lib.sh hd_trust_contract_warn; never
# blocks).
# Antigravity (app antigravity/agy): with the opt-in
# OMCUSTOM_HERDR_AGY_AUTOALLOW=1, `agy-allow.sh --check` (read-only) reports
# missing grants; it never writes while agy runs. It also warns (never refuses)
# when the terminal does not work in this shell's directory: the watcher then
# auto-answers nothing there (#2119).
#
# Exit codes: 1 refused or send failed (nothing resent), 2 usage error,
#             HC_TERMINAL_ID unset, or a --no-report result-file refusal
#             (nothing sent or created), 8 disabled; otherwise hc-watch.sh's exit
#             code (0/3/4/5/6/7/9), or 0 with --no-watch.
# Env: HC (hc binary; tests point it at a stub), HC_TERMINAL_ID (report
#      target, required), OMCUSTOM_STATE_DIR, OMCUSTOM_HERDR_ORCHESTRATION,
#      OMCUSTOM_HERDR_AGY_AUTOALLOW.
set -u

# shellcheck source-path=SCRIPTDIR
# Builtins only up to here: hc-lib.sh rebuilds PATH first (#2119).
case "${BASH_SOURCE[0]}" in */*) HERE="${BASH_SOURCE[0]%/*}/" ;; *) HERE=./ ;; esac
HERE="$(CDPATH='' cd -- "$HERE" && pwd)" || exit 2
# shellcheck source=hc-lib.sh
. "$HERE/hc-lib.sh" || exit 2

usage() {
  echo "usage: hc-dispatch.sh [--force] [--no-watch] [--no-report] [--max-minutes M] [--agy-tool NAME]... <terminal> <brief-file> [<result-file>...]" >&2
  echo "       requires HC_TERMINAL_ID (this session's hc address: the report target, and never a dispatch target)" >&2
  echo "       --no-report: result files from the brief's absolute 'Result file:' lines; none may exist yet (bump the name suffix: -02)" >&2
  exit "$HD_EXIT_USAGE"
}

if hd_disabled; then
  echo "hc-dispatch: herdr orchestration is disabled (OMCUSTOM_HERDR_ORCHESTRATION=off); nothing sent" >&2
  exit "$HD_EXIT_DISABLED"
fi

FORCE=0
WATCH=1
NO_REPORT=0
MAX_MINUTES=180
POS=()
AGY_TOOLS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --force) FORCE=1; shift ;;
    --no-watch) WATCH=0; shift ;;
    --no-report) NO_REPORT=1; shift ;;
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

hd_require_python || { echo "hc-dispatch: python3 not found: $HD_PYTHON_WHY" >&2; exit "$HD_EXIT_USAGE"; }
if ! hd_check_brief "${POS[1]}"; then
  echo "hc-dispatch: $HD_BRIEF_WHY; nothing sent" >&2
  exit "$HD_EXIT_REFUSED"
fi

hd_resolve_hc || { echo "hc-dispatch: herdr CLI not found (HC, hc on PATH, ~/.local/bin/herdr-core)$HD_HC_WHY" >&2; exit "$HD_EXIT_USAGE"; }
hd_trust_contract_warn hc-dispatch "$BRIEF_ABS"
if [ "$(grep -c '{{' "$BRIEF_ABS")" -gt "$HD_CONTRACT_OPEN" ]; then
  echo "hc-dispatch: WARNING brief still contains '{{' (an unfilled template placeholder?)" >&2
fi

# --no-report: the brief is the source of the result paths, read strictly
# (a malformed `Result file:` declaration refuses the brief); report mode
# reads them leniently, for the guidance only.
if [ "$NO_REPORT" -eq 1 ]; then
  if ! BRIEF_RESULT_LINES="$(hd_brief_result_files "$BRIEF_ABS" strict)"; then
    echo "hc-dispatch: --no-report: the brief's Result file lines could not be read (see above); nothing sent" >&2
    usage
  fi
else
  BRIEF_RESULT_LINES="$(hd_brief_result_files "$BRIEF_ABS")"
fi
BRIEF_RESULTS=()
while IFS= read -r rf; do
  [ -n "$rf" ] && BRIEF_RESULTS+=("$rf")
done <<EOF
$BRIEF_RESULT_LINES
EOF
if [ "$NO_REPORT" -eq 1 ]; then
  # Completion is judged from these files: checked before any hc call.
  if [ "${#BRIEF_RESULTS[@]}" -eq 0 ]; then
    echo "hc-dispatch: --no-report needs at least one absolute 'Result file: \`/abs/path\`' line in the brief (outside comments and code blocks). Nothing sent." >&2
    usage
  fi
  if [ "${#RESULTS[@]}" -gt 0 ]; then
    MISMATCH=0
    [ "${#RESULTS[@]}" -eq "${#BRIEF_RESULTS[@]}" ] || MISMATCH=1
    i=0
    while [ "$MISMATCH" -eq 0 ] && [ "$i" -lt "${#RESULTS[@]}" ]; do
      [ "${RESULTS[$i]}" = "${BRIEF_RESULTS[$i]}" ] || MISMATCH=1
      i=$((i + 1))
    done
    if [ "$MISMATCH" -eq 1 ]; then
      echo "hc-dispatch: --no-report: the <result-file> arguments must be exactly the brief's Result file paths, in order (or omit them). Nothing sent." >&2
      usage
    fi
  fi
  if ! hd_noreport_results_check hc-dispatch "${BRIEF_RESULTS[@]}"; then
    echo "hc-dispatch: --no-report refused; nothing sent, nothing created" >&2
    usage
  fi
  RESULTS=("${BRIEF_RESULTS[@]}")
fi

STATUS="-"; TURN="0"; LIVE="-"; EXITCODE="-"; APP="-"; P_SELF="0"; P_NODAEMON="0"; FG="-"
PROBE_JSON=""
read_probe() {
  local out json
  # One hc get; its answer is kept for the codex result-file check.
  json="$("$HC_BIN" get --json "$TERMINAL" 2>/dev/null)" || return 1
  out="$(hd_probe_json "$json")" || return 1
  [ -n "$out" ] || return 1
  PROBE_JSON="$json"
  # shellcheck disable=SC2034  # EXITCODE is part of the probe line
  read -r STATUS TURN LIVE EXITCODE APP P_SELF P_NODAEMON FG <<<"$out"
  hd_state "$json" "$LIVE" "$STATUS" "$FG"
}
# state_words: what the last answer of hc get says, for a refusal.
state_words() {
  case "$HD_STATE" in
    blocked|error) printf '%s' "status is '$STATUS': a person is needed" ;;
    working|idle|done) printf '%s' "status is '$STATUS'" ;;
    *) printf '%s' "$HD_STATE_WHY" ;;
  esac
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

# The delegation cwd: with the opt-in, the watcher auto-answers nothing when it
# is /, $HOME or an ancestor of $HOME, or not the terminal's own directory.
hd_cwd . || { echo "hc-dispatch: the current directory $HD_CWD_WHY; nothing sent" >&2; exit "$HD_EXIT_USAGE"; }
DISPATCH_CWD="$HD_CWD"
WATCH_AGY_ARGS=()
if hd_is_agy_app "$APP"; then
  for t in ${AGY_TOOLS[@]+"${AGY_TOOLS[@]}"}; do WATCH_AGY_ARGS+=(--agy-tool "$t"); done
  if hd_agy_autoallow_on; then
    if ! CHECK_OUT="$("$HERE/agy-allow.sh" --check ${AGY_TOOLS[@]+"${AGY_TOOLS[@]}"} 2>&1)"; then
      printf '%s\n' "$CHECK_OUT" | hd_sanitize >&2
      echo "hc-dispatch: WARNING agy grants are missing. The watcher may answer allow-listed dialogs one at a time (opt-in). Grants that agy-allow.sh writes are permanent: only if the user wants that, quit agy in $TERMINAL (it never writes while agy runs), run agy-allow.sh with OMCUSTOM_HERDR_AGY_AUTOALLOW=1 and OMCUSTOM_HERDR_AGY_PERSIST=1, restart agy." >&2
    fi
    CWD_WHY="$(hd_same_cwd "$PROBE_JSON" "$DISPATCH_CWD")"
    if [ "$CWD_WHY" != same ]; then
      echo "hc-dispatch: WARNING agy auto-answer will not happen for $TERMINAL: $CWD_WHY. A person must answer every dialog there; to use auto-answer, run this from the terminal's directory. The dispatch continues." >&2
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
    if ! read_probe; then
      echo "hc-dispatch: hc get $TERMINAL failed right before the send, so its state is unknown; nothing sent" >&2
      exit "$HD_EXIT_REFUSED"
    fi
    if [ "$HD_STATE" != "done" ]; then
      echo "hc-dispatch: terminal $TERMINAL ($APP) changed before the send: $(state_words). Refusing. Nothing sent." >&2
      exit "$HD_EXIT_REFUSED"
    fi ;;
  working)
    if [ "$FORCE" -ne 1 ]; then
      echo "hc-dispatch: terminal $TERMINAL ($APP) is 'working'; refusing to send (use --force only to steer it deliberately). Nothing sent." >&2
      exit "$HD_EXIT_REFUSED"
    fi
    echo "hc-dispatch: --force given; sending to a working terminal" >&2 ;;
  *)
    echo "hc-dispatch: terminal $TERMINAL ($APP): $(state_words). Refusing. Nothing sent. Inspect with: hc read $TERMINAL" >&2
    exit "$HD_EXIT_REFUSED" ;;
esac
PRE_STATUS="$STATUS"
# Codex: warn before the send when the terminal cannot write a result file of
# the brief or of the arguments (#2116; advisory, from the hc get answer above).
# A relative argument is read from this shell's directory.
if [ "$(hd_lower "$APP")" = codex ]; then
  CHECK_RESULTS=(${BRIEF_RESULTS[@]+"${BRIEF_RESULTS[@]}"})
  for rf in ${RESULTS[@]+"${RESULTS[@]}"}; do
    case "$rf" in /*) ;; *) rf="$PWD/$rf" ;; esac
    for seen in ${CHECK_RESULTS[@]+"${CHECK_RESULTS[@]}"}; do
      [ "$seen" != "$rf" ] || continue 2
    done
    CHECK_RESULTS+=("$rf")
  done
  hd_codex_dispatch_check hc-dispatch "$TERMINAL" "$PROBE_JSON" ${CHECK_RESULTS[@]+"${CHECK_RESULTS[@]}"}
fi

TOKEN=""
if [ "$NO_REPORT" -eq 1 ]; then
  # No report command, so no report script, token or mapping file.
  MSG="$(hd_task_line_noreport "$BRIEF_ABS")"
  REPORT_DESC="none (--no-report)"
else
  if ! REPORT_SCRIPT="$(hd_report_script)"; then
    echo "hc-dispatch: hc-report.sh is missing or its path has unsupported characters; nothing sent" >&2
    exit "$HD_EXIT_REFUSED"
  fi
  if ! TOKEN="$(hd_new_report_target "$SELF")" || [ -z "$TOKEN" ]; then
    echo "hc-dispatch: could not record the report target in the per-user state directory (omcustom-state-dir.sh); nothing sent" >&2
    exit "$HD_EXIT_REFUSED"
  fi
  MSG="$(hd_task_line "$BRIEF_ABS" "$REPORT_SCRIPT" "$TOKEN")"
  REPORT_DESC="$SELF"
  if [ "${#RESULTS[@]}" -eq 0 ] && [ "${#BRIEF_RESULTS[@]}" -eq 0 ]; then
    echo "hc-dispatch: WARNING no result file is named (no <result-file> argument, no absolute 'Result file:' line in the brief): if the report is lost (a dialog open here, or it lands in another conversation) nothing can be recovered automatically" >&2
  fi
fi
HD_CREATED_DIRS=""
for rf in ${RESULTS[@]+"${RESULTS[@]}"}; do
  hd_make_result_parent hc-dispatch "$rf"
done
echo "hc-dispatch: terminal=$TERMINAL agent=$APP status=$STATUS turn=$TURN brief=$BRIEF_ABS report_to=$REPORT_DESC"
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
if [ -n "$TOKEN" ]; then
  echo "hc-dispatch: sent (report token $TOKEN -> $SELF)"
else
  echo "hc-dispatch: sent (no-report mode: no token, no mapping file; no report will come)"
fi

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

COLLECT=()
for rf in ${RESULTS[@]+"${RESULTS[@]}"}; do
  case "$rf" in /*) COLLECT+=("$rf") ;; esac
done
# Report mode without <result-file> arguments: the brief's paths still guide.
if [ "${#COLLECT[@]}" -eq 0 ] && [ "${#BRIEF_RESULTS[@]}" -gt 0 ]; then
  COLLECT=("${BRIEF_RESULTS[@]}")
fi
hd_collect_first hc-dispatch - - ${COLLECT[@]+"${COLLECT[@]}"}
echo "hc-dispatch: status of $TERMINAL when the task line went in: ${SENT_STATUS:-$PRE_STATUS}; the watcher is the wait (one at a time): it exits when the agent stops, blocks, errors or exits."
hd_collect_rules hc-dispatch - ${COLLECT[@]+"${COLLECT[@]}"}
if [ "$WATCH" -eq 0 ]; then
  WCMD="$(hd_quote_cmd "$HERE/hc-watch.sh" "$TERMINAL" --since-turn "$SINCE" --max-minutes "$MAX_MINUTES" --cwd "$DISPATCH_CWD" ${WATCH_AGY_ARGS[@]+"${WATCH_AGY_ARGS[@]}"} ${RESULTS[@]+"${RESULTS[@]}"})"
  echo "hc-dispatch: --no-watch; start the fallback yourself with ONE background Bash call (every word is quoted): $WCMD"
  exit "$HD_EXIT_OK"
fi
exec "$HERE/hc-watch.sh" "$TERMINAL" --since-turn "$SINCE" --max-minutes "$MAX_MINUTES" --cwd "$DISPATCH_CWD" ${WATCH_AGY_ARGS[@]+"${WATCH_AGY_ARGS[@]}"} ${RESULTS[@]+"${RESULTS[@]}"}
