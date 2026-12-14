#!/usr/bin/env bash
# hc-lib.sh - shared helpers for the herdr-delegate scripts. Sourced, not run.
#
# Compatible with macOS /bin/bash 3.2: no associative arrays, no ${var,,},
# empty arrays expanded as ${a[@]+"${a[@]}"} under set -u.
#
# HC_TERMINAL_ID (this session's hc address) may be printed; it is an address,
# not a credential. Children report through hc-report.sh, whose target is fixed
# by the dispatcher in a 0600 file (never taken from the child's argv). The
# values of HC_SCOPE and HC_TERMINAL_SOCKET are never read or printed.

# Exit codes (herdr-core issue #2065 proposal, plus 8). See SKILL.md.
# shellcheck disable=SC2034  # used by the scripts that source this file
HD_EXIT_OK=0 HD_EXIT_REFUSED=1 HD_EXIT_USAGE=2 HD_EXIT_MAXTIME=3 HD_EXIT_GONE=4 \
  HD_EXIT_NEEDS_PERSON=5 HD_EXIT_NOT_STARTED=6 HD_EXIT_HC_FAILING=7 HD_EXIT_DISABLED=8

hd_lower() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

# hd_disabled: true when OMCUSTOM_HERDR_ORCHESTRATION turns the skill off
# (off, 0, false, no; case-insensitive).
hd_disabled() {
  case "$(hd_lower "${OMCUSTOM_HERDR_ORCHESTRATION:-}")" in
    off|0|false|no) return 0 ;;
  esac
  return 1
}

# hd_agy_autoallow_on: the agy permission auto-allow opt-in
# (OMCUSTOM_HERDR_AGY_AUTOALLOW = 1, on, true or yes). Off by default.
hd_agy_autoallow_on() {
  case "$(hd_lower "${OMCUSTOM_HERDR_AGY_AUTOALLOW:-}")" in
    1|on|true|yes) return 0 ;;
  esac
  return 1
}

# hd_agy_persist_on: the SECOND opt-in (OMCUSTOM_HERDR_AGY_PERSIST = 1, on,
# true or yes) that lets agy-answer.sh choose option 3 (persist) - and only
# for an exact match. Without it every answer is the one-time option 1.
hd_agy_persist_on() {
  hd_agy_autoallow_on || return 1
  case "$(hd_lower "${OMCUSTOM_HERDR_AGY_PERSIST:-}")" in
    1|on|true|yes) return 0 ;;
  esac
  return 1
}

# hd_inside_herdr: true when this process runs inside a herdr terminal.
hd_inside_herdr() {
  [ -n "${HC_TERMINAL_ID:-}" ]
}

# hd_resolve_hc: sets HC_BIN. Order: $HC (tests, stubs) > `command -v hc` >
# $HOME/.local/bin/herdr-core. An HC that is set but not executable is an
# error; it never falls through to PATH (a stub must not be bypassed).
hd_resolve_hc() {
  HC_BIN=""
  if [ -n "${HC:-}" ]; then
    if [ -x "$HC" ] && [ ! -d "$HC" ]; then
      HC_BIN="$HC"
      return 0
    fi
    return 1
  fi
  if command -v hc >/dev/null 2>&1; then
    HC_BIN="$(command -v hc)"
    return 0
  fi
  if [ -x "$HOME/.local/bin/herdr-core" ]; then
    HC_BIN="$HOME/.local/bin/herdr-core"
    return 0
  fi
  return 1
}

hd_require_python() {
  command -v python3 >/dev/null 2>&1
}

# hd_valid_terminal <t>: an hc address or name (t7, t1b, machine/t7, my-name).
# Must not start with '-' so it can never be read as an option.
hd_valid_terminal() {
  case "$1" in
    ''|-*) return 1 ;;
    *[!A-Za-z0-9_./:-]*) return 1 ;;
  esac
  return 0
}

# hd_uint <value>: non-negative decimal integer with at most 9 digits.
hd_uint() {
  case "$1" in
    ''|*[!0-9]*) return 1 ;;
  esac
  [ "${#1}" -le 9 ]
}

# hd_seam <value> <default>: prints <value> (a test-seam env value) if it is a
# valid non-negative integer, else <default>. Decimal even with leading zeros.
hd_seam() {
  if hd_uint "$1"; then
    printf '%s' "$((10#$1))"
  else
    printf '%s' "$2"
  fi
}

# hd_abs_file <path>: prints the absolute path of an existing regular file.
hd_abs_file() {
  case "$1" in
    /*) printf '%s' "$1" ;;
    *) printf '%s/%s' "$(cd "$(dirname "$1")" && pwd)" "$(basename "$1")" ;;
  esac
}

# hd_check_brief <path>: the brief file must be a non-empty regular file whose
# path has no line break or double quote, with the exact headings
# "## Resource isolation" and "## Report back" outside HTML comments and fenced
# code blocks (prompt-template.md). Sets BRIEF_ABS.
# Sets HD_BRIEF_WHY and returns 1 when the brief is refused.
hd_check_brief() {
  local nl cr
  nl='
'
  cr="$(printf '\r')"
  BRIEF_ABS=""
  HD_BRIEF_WHY=""
  case "$1" in
    *"$nl"*|*"$cr"*|*'"'*) HD_BRIEF_WHY="brief path contains a line break or a double quote"; return 1 ;;
  esac
  if [ ! -f "$1" ] || [ ! -s "$1" ]; then
    HD_BRIEF_WHY="brief file not found or empty: $1"
    return 1
  fi
  BRIEF_ABS="$(hd_abs_file "$1")"
  # Headings count only outside HTML comments and fenced code blocks, and only
  # as exact lines (trailing spaces allowed).
  if ! HD_BRIEF_WHY="$(python3 -I -c '
import re, sys
text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
text = re.sub(r"<!--.*?(?:-->|\Z)", "", text, flags=re.S)
kept, fence = [], None
for line in text.split("\n"):
    m = re.match(r" {0,3}(`{3,}|~{3,})", line)
    if fence is None:
        if m:
            fence = m.group(1)
            continue
        kept.append(line)
    elif m and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence) and not line.strip()[len(m.group(1)):].strip():
        fence = None
need = [("Resource isolation", "owned scope, forbidden scope, sibling agents, result file"),
        ("Report back", "the hc-report.sh report command")]
for name, what in need:
    if not any(re.fullmatch("## " + re.escape(name) + r"\s*", l) for l in kept):
        print(f"brief has no exact \"## {name}\" heading outside comments and code blocks ({what})")
        sys.exit(1)
' "$BRIEF_ABS" 2>&1)"; then
    [ -n "$HD_BRIEF_WHY" ] || HD_BRIEF_WHY="brief could not be checked"
    return 1
  fi
  HD_BRIEF_WHY=""
  return 0
}

# hd_report_script: prints the physical absolute path of this skill's
# hc-report.sh. Refuses (returns 1) if it is missing or its path has a
# character outside [A-Za-z0-9_./-] (the path is sent unquoted and granted
# verbatim to agy as command(<path>)).
hd_report_script() {
  local d p
  d="$(cd "$HERE" 2>/dev/null && pwd -P)" || return 1
  p="$d/hc-report.sh"
  [ -f "$p" ] && [ -x "$p" ] || return 1
  case "$p" in
    *[!A-Za-z0-9_./-]*) return 1 ;;
  esac
  printf '%s' "$p"
}

# hd_report_dir: prints <state dir>/herdr-delegate, created 0700. The state
# dir comes from the repo helper .claude/hooks/scripts/omcustom-state-dir.sh
# (OMCUSTOM_STATE_DIR overrides). The directory must be a real directory
# owned by this uid with no group/other permission bit, else returns 1.
hd_report_dir() {
  local helper base d
  helper="$HERE/../../../hooks/scripts/omcustom-state-dir.sh"
  [ -f "$helper" ] || return 1
  base="$(bash "$helper" 2>/dev/null)" || return 1
  case "$base" in
    /*) ;;
    *) return 1 ;;
  esac
  d="$base/herdr-delegate"
  { mkdir -m 700 "$d"; } 2>/dev/null || true
  python3 -I -c '
import os, stat, sys
for p in sys.argv[1:]:
    st = os.lstat(p)
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077:
        sys.exit(1)
' "$base" "$d" 2>/dev/null || return 1
  printf '%s' "$d"
}

# hd_new_report_target <target>: creates report-<token> (mode 0600, O_EXCL,
# never following a link) holding <target> in the report dir and prints the
# token (32 hex). Returns 1 on any failure.
hd_new_report_target() {
  local d
  hd_valid_terminal "$1" || return 1
  d="$(hd_report_dir)" || return 1
  python3 -I -c '
import os, secrets, sys
d, target = sys.argv[1], sys.argv[2]
token = secrets.token_hex(16)
fd = os.open(os.path.join(d, "report-" + token),
             os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0), 0o600)
with os.fdopen(fd, "w") as fh:
    fh.write(target + "\n")
print(token)
' "$d" "$1" 2>/dev/null
}

# hd_task_line <brief-abs> <report-script> <token>: the one line sent to (or
# launched with) a child. The brief holds the task; this line points at it and
# carries the mandatory report command (hc-report.sh with this dispatch's token).
hd_task_line() {
  printf 'Read "%s" and carry out the task in it exactly, within its boundaries. Do not start other agents. Write results to the file named in the brief. Write the report in Korean. Report with: %s --token %s "<result file absolute path>" "<short summary>" when done or stuck.' "$1" "$2" "$3"
}

# hd_sanitize: stdin -> stdout without ANSI escape sequences or other control
# characters (tab and newline are kept). Screen text is untrusted data.
hd_sanitize() {
  python3 -I -c '
import re, sys
data = sys.stdin.buffer.read().decode("utf-8", "replace")
data = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-_]?", "", data)
data = re.sub(r"[\x00-\x08\x0b-\x1f\x7f\x80-\x9f]", "", data)
sys.stdout.write(data)
'
}

# hd_model_id_ok <value>: a model id: 1-80 of [A-Za-z0-9._:/-], not starting with '-'.
hd_model_id_ok() {
  case "$1" in
    ''|-*) return 1 ;;
    *[!A-Za-z0-9._:/-]*) return 1 ;;
  esac
  [ "${#1}" -le 80 ]
}

# hd_argv_denied <word>...: the single decision for a Mode A launch argv
# (direct argv and template commands alike). True (refused, HD_DENY_REASON
# names the offending word) unless the argv is exactly
#   <program> [allowed option...]
# OPTION ALLOWLIST (anything else - any other flag in any spelling, a
# positional argument, a subcommand such as `codex exec`, `--`, an empty word -
# is refused):
#   program  the bare name claude, codex, gemini, agy or antigravity; no '/'
#            (a path cannot prove which binary it is)
#   claude   --model <id> | --model=<id>
#   codex    --no-daemon (required), --model <id> | -m <id> | --model=<id>
#   gemini, agy, antigravity   --model <id> | -m <id> | --model=<id>
#   <id>     hd_model_id_ok
# Extra flags are intentionally unsupported; extending this list is a
# deliberate change to this function.
hd_argv_denied() {
  local prog w need="" nodaemon=0
  HD_DENY_REASON=""
  if [ $# -eq 0 ]; then HD_DENY_REASON="(empty argv)"; return 0; fi
  prog="$1"
  case "$prog" in
    claude|codex|gemini|agy|antigravity) ;;
    *) HD_DENY_REASON="'$prog' (argv[0] must be the bare name claude, codex, gemini, agy or antigravity)"; return 0 ;;
  esac
  shift
  for w in "$@"; do
    if [ -n "$need" ]; then
      if ! hd_model_id_ok "$w"; then HD_DENY_REASON="'$w' (not a valid model id for $need)"; return 0; fi
      need=""
      continue
    fi
    case "$prog:$w" in
      codex:--no-daemon) nodaemon=1 ;;
      *:--model) need="--model" ;;
      codex:-m|gemini:-m|agy:-m|antigravity:-m) need="-m" ;;
      *:--model=*)
        if ! hd_model_id_ok "${w#--model=}"; then HD_DENY_REASON="'$w' (not a valid model id)"; return 0; fi ;;
      *) HD_DENY_REASON="'$w' (not an allowed option for $prog; Mode A allows only the model option$([ "$prog" = codex ] && printf ' and --no-daemon'))"; return 0 ;;
    esac
  done
  if [ -n "$need" ]; then HD_DENY_REASON="'$need' (missing model id)"; return 0; fi
  if [ "$prog" = codex ] && [ "$nodaemon" -ne 1 ]; then
    HD_DENY_REASON="'codex' without --no-daemon (required by hc: otherwise its commands run outside hc and its report can name another terminal)"
    return 0
  fi
  return 1
}

# hd_probe <terminal>: one `hc get --json <t>`. Prints
#   "<status> <turn> <live> <exit_code> <app> <self> <nodaemon>"
# <self> is 1 when the terminal's address equals HC_TERMINAL_ID; <nodaemon>
# is 1 when the foreground argv contains --no-daemon.
# Returns 0 ok, 3 not found (hc get exit 3), 2 other failure.
hd_probe() {
  local out rc
  out="$("$HC_BIN" get --json "$1" 2>/dev/null)"
  rc=$?
  [ "$rc" -eq 3 ] && return 3
  [ "$rc" -eq 0 ] || return 2
  printf '%s' "$out" | python3 -I -c '
import json, os, re, sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(2)
if not isinstance(d, dict):
    sys.exit(2)
st = d.get("status")
fg = d.get("foreground") if isinstance(d.get("foreground"), dict) else {}
if isinstance(st, dict):
    state, app = st.get("state"), st.get("app")
else:
    state, app = st, None
app = app or d.get("agent") or fg.get("name")
def f(v, default="-"):
    if v is None or v == "":
        return default
    return re.sub(r"\s+", "_", str(v))
turn = d.get("turn")
turn = str(turn) if isinstance(turn, int) and turn >= 0 else "0"
me = os.environ.get("HC_TERMINAL_ID") or ""
self_flag = "1" if me and str(d.get("address") or "") == me else "0"
argv = fg.get("argv") if isinstance(fg.get("argv"), list) else []
nd = "1" if "--no-daemon" in argv else "0"
print(f(state), turn, f(d.get("state")), f(d.get("exit_code")), f(app), self_flag, nd)
' || return 2
}

# hd_is_agy_app <app>: Antigravity CLI terminals report app antigravity or agy.
hd_is_agy_app() {
  case "$(hd_lower "$1")" in
    antigravity|agy) return 0 ;;
  esac
  return 1
}
