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
  HD_EXIT_NEEDS_PERSON=5 HD_EXIT_NOT_STARTED=6 HD_EXIT_HC_FAILING=7 HD_EXIT_DISABLED=8 \
  HD_EXIT_UNCONFIRMED=9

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
# character outside [A-Za-z0-9_./-] (the path is sent unquoted in the
# report instruction the child copies).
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

# hd_task_line_noreport <brief-abs>: the task line of the no-report mode
# (hc-launch.sh --no-report). It carries NO report command: the child writes
# the result file(s) named in the brief and stops; the dispatcher judges
# completion from hc wait state changes plus the result file on disk.
hd_task_line_noreport() {
  printf 'Read "%s" and carry out the task in it exactly, within its boundaries. Do not start other agents. Write results to the result file(s) named in the brief, in Korean. Do not run any report command: when done or stuck, write that into the result file and stop.' "$1"
}

# hd_valid_name <name>: an hc run --name (hc 0.1.23 message: "use 1-32 of
# a-z 0-9 - _ . starting with a letter or digit, not shaped like an id (t7)"):
# ^[a-z0-9][a-z0-9._-]{0,31}$ and not t<digits>. Never lowercased for the caller.
# The letters are listed, not written as a range: in bash 3.2 under a UTF-8
# locale `[a-z]` also matches upper-case letters (measured: `case B in [a-z])`
# matches with LC_ALL=en_US.UTF-8).
hd_valid_name() {
  local lc='abcdefghijklmnopqrstuvwxyz0123456789'
  case "$1" in
    ''|[!$lc]*|*[!$lc._-]*) return 1 ;;
  esac
  [ "${#1}" -le 32 ] || return 1
  case "$1" in
    t*) case "${1#t}" in ''|*[!0123456789]*) ;; *) return 1 ;; esac ;;
  esac
  return 0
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
  hd_probe_json "$out"
}

# hd_probe_json <json>: the parser of hd_probe for an `hc get --json` output
# already read (hc-launch.sh reuses its post-grace hc get). Same output;
# returns 0 ok, 2 unparsable.
hd_probe_json() {
  printf '%s' "$1" | python3 -I -c '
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

# hd_make_result_parent <label> <result-file>: creates the parent directory of
# an absolute result-file path (umask 077: every created level is 0700) so
# the child does not stop at "create a directory outside Owned". A relative
# path is skipped with a warning; a failure is a warning. Never fatal.
# Skipped too (warning, nothing created): a path with a `..` component, and a
# path whose nearest existing ancestor is not its own physical path (a symlink
# or `.` component in the existing prefix, e.g. /tmp -> /private/tmp on macOS):
# mkdir -p would otherwise create directories somewhere the brief does not
# name. Each created directory is appended to HD_CREATED_DIRS (newline-separated).
hd_make_result_parent() {
  local label="$1" f="$2" dir anc real
  case "$f" in
    /*) ;;
    *) echo "$label: WARNING result file is not an absolute path; its parent directory is not created: $f" >&2; return 0 ;;
  esac
  case "/$f/" in
    */../*) echo "$label: WARNING result file path has a '..' component; its parent directory is not created: $f" >&2; return 0 ;;
  esac
  dir="$(dirname "$f")"
  [ -d "$dir" ] && return 0
  anc="$dir"
  while [ ! -e "$anc" ] && [ ! -L "$anc" ]; do anc="$(dirname "$anc")"; done
  if ! real="$(cd "$anc" 2>/dev/null && pwd -P)" || [ "$real" != "$anc" ]; then
    echo "$label: WARNING the existing part of the result file's directory ($anc) is not a plain directory path (symlink, '.' component or not a directory${real:+; physical path $real}); its parent directory is not created: $dir" >&2
    return 0
  fi
  if ( umask 077 && mkdir -p -- "$dir" ) 2>/dev/null; then
    echo "$label: created the result file's parent directory (0700): $dir"
    HD_CREATED_DIRS="${HD_CREATED_DIRS:+$HD_CREATED_DIRS
}$dir"
  else
    echo "$label: WARNING could not create the result file's parent directory: $dir" >&2
  fi
  return 0
}

# hd_brief_result_files <brief-abs> [strict]: prints, one per line, the
# absolute paths of the brief's `Result file: `<path>`` lines
# (prompt-template.md), outside HTML comments and fenced code blocks, in order.
# Lenient (default, report mode): other declarations are skipped silently.
# strict (--no-report, #2077/#2079): a line that starts with `Result file:`
# (optionally as a list item) outside comments and fences but is not exactly
# that form refuses the whole brief: a message on stderr and exit 1, so a
# mistyped path is never dropped and a later valid line never becomes the
# primary result file. The one exception (#2110): when the brief has at least
# one valid line, a further line that is CLEARLY prose is ignored with a
# warning. Clearly prose, judged on the raw text after the colon split at any
# Unicode whitespace: at least 3 words, the first one purely letters (any
# script), and every word plain - only letters, digits and punctuation, with no
# `/`, `\`, `~`, `$` and no `.` except at its end. Only and/or, n/a, e.g, i.e
# and numbers such as v1.2 are exempt. This is an allowlist: anything else, and
# so any path shape not thought of here, refuses. A failure of the extractor
# itself also returns non-zero in strict mode.
hd_brief_result_files() {
  # shellcheck disable=SC2016  # backticks are part of the python regex
  if [ "${2:-}" = strict ]; then
    python3 -I -c '
import re, sys, unicodedata
strict = True
'"$HD_BRIEF_RESULTS_PY" "$1"
  else
    python3 -I -c '
import re, sys, unicodedata
strict = False
'"$HD_BRIEF_RESULTS_PY" "$1" 2>/dev/null
  fi
}
# shellcheck disable=SC2016  # backticks are part of the python regex
HD_BRIEF_RESULTS_PY='
text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
text = re.sub(r"<!--.*?(?:-->|\Z)", "", text, flags=re.S)
fence = None
out, bad = [], []
KNOWN = re.compile(r"and/or|n/a|e\.g|i\.e|v?\d+(\.\d+)+", re.I)
def plain_char(c):
    return c.isalnum() or c in "=+|<>`" or (unicodedata.category(c)[0] in "MP" and c not in "/\\.")
def plain(word):
    lead, core, tail = re.fullmatch(r"(\W*)(.*?)(\W*)", word, re.S).groups()
    if core:  # a sentence may end in dots; a word of dots only is no sentence
        tail = tail.replace(".", "")
    if KNOWN.fullmatch(core):
        core = ""
    return all(plain_char(c) for c in lead + core + tail)
def clearly_prose(line):
    words = unicodedata.normalize("NFKC", line.split("Result file:", 1)[1]).split()
    if sum(any(c.isalnum() for c in w) for w in words) < 3:
        return False
    first = re.sub(r"\W+$", "", words[0])
    letters = all(c.isalpha() or unicodedata.category(c)[0] == "M" for c in first)
    return bool(first) and letters and all(plain(w) for w in words)
for n, line in enumerate(text.split("\n"), 1):
    m = re.match(r" {0,3}(`{3,}|~{3,})", line)
    if fence is None:
        if m:
            fence = m.group(1)
            continue
        r = re.match(r"\s*(?:[-*]\s+)?Result file:\s*`(/[^`]+)`", line)
        if r:
            out.append(r.group(1))
        elif strict and re.match(r"\s*(?:[-*]\s+)?Result file:", line):
            bad.append(line)  # raw: judged before it is sanitized for printing
    elif m and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence) and not line.strip()[len(m.group(1)):].strip():
        fence = None
def shown(line):
    return "".join(c if c.isprintable() else "?" for c in line.strip())[:200]
refused = [b for b in bad if not out or not clearly_prose(b)]
if refused:
    print("malformed Result file declaration (want: Result file: `/absolute/path`; anything else is accepted only as a plain sentence next to a valid line, so reword a sentence that names a file or holds a slash): " + shown(refused[0]), file=sys.stderr)
    sys.exit(1)
for b in bad:
    print("WARNING ignored a line that starts with Result file: but names no path (prose?): " + shown(b), file=sys.stderr)
for p in out:
    print(p)
'

# hd_trust_contract_warn <label> <brief-abs>: advisory (#2102). When the brief
# has the exact heading "## Trust contract (security reviews)" outside HTML
# comments and fenced code blocks, but its section (up to the next level 1-2
# heading) has no text or still holds `{{` outside a fence, prints one WARNING
# on stderr naming what is missing. No heading: nothing. Whether a filled
# section makes sense is not checked. Sets HD_CONTRACT_OPEN to the number of
# `{{` lines it warned about (hc-dispatch.sh does not warn twice about them).
# Never blocks: always returns 0.
hd_trust_contract_warn() {
  HD_CONTRACT_OPEN="$(python3 -I -c '
import re, sys
label, path = sys.argv[1:3]
text = open(path, encoding="utf-8", errors="replace").read()
text = re.sub(r"<!--.*?(?:-->|\Z)", "", text, flags=re.S)
fence, inside, found, filled, todo = None, False, False, False, []
for line in text.split("\n"):
    m = re.match(r" {0,3}(`{3,}|~{3,})", line)
    if fence is None and m:
        fence = m.group(1)
    elif fence is not None:
        if m and m.group(1)[0] == fence[0] and len(m.group(1)) >= len(fence) and not line.strip()[len(m.group(1)):].strip():
            fence = None
    elif re.match(r"#{1,2}\s", line):
        inside = re.fullmatch(r"## Trust contract \(security reviews\)\s*", line) is not None
        found = found or inside
        continue
    elif inside and "{{" in line:
        name = re.sub(r"^\s*[-*]\s+", "", line).split("{{")[0].split("(")[0].strip(" :")
        todo.append("".join(c for c in name if c.isprintable())[:60] or "a placeholder line")
    if inside and line.strip():
        filled = True
if found and (todo or not filled):
    why = ("still holds {{...}} placeholders: " + ", ".join(todo)) if todo else "is empty: in scope, out of scope, cost of a miss and release criterion are missing"
    print(f"{label}: WARNING the trust contract section of the brief {why}. A security review without them has no agreed threat model; fill the section, or delete it if this is not a security review.", file=sys.stderr)
print(len(todo))
' "$1" "$2")" || HD_CONTRACT_OPEN=0
  return 0
}

# hd_noreport_results_check <label> [--allow-existing] <path>...: the result
# paths of a --no-report delegation (#2077/#2079), where completion is judged
# from these files; the one check of hc-launch.sh and hc-dispatch.sh. Returns 1
# (a message names the path) when a path is not absolute, has a control
# character, an empty, `.` or `..` component, repeats an earlier path, has a
# symlink (or a non-directory) among its existing directory components (e.g.
# macOS /tmp -> /private/tmp: name the physical path, pwd -P), or already
# exists. --allow-existing relaxes only the last rule, and only for a regular
# file owned by this user with one link; a link (dangling too), any other
# file type, a duplicate or a `..` is refused even then. Read-only.
hd_noreport_results_check() {
  local label="$1" allow=0
  shift
  if [ "${1:-}" = --allow-existing ]; then allow=1; shift; fi
  [ $# -gt 0 ] || { echo "$label: no result file" >&2; return 1; }
  python3 -I -c '
import os, stat, sys
label, allow = sys.argv[1], sys.argv[2] == "1"
seen = set()
for p in sys.argv[3:]:
    shown = "".join(c if c.isprintable() else "?" for c in p)
    def bad(why):
        print(f"{label}: result file {shown}: {why}", file=sys.stderr)
        sys.exit(1)
    if not p.startswith("/"):
        bad("not an absolute path")
    if any(not c.isprintable() for c in p):
        bad("has a control or separator character")
    parts = p[1:].split("/")
    if any(part in ("", ".", "..") for part in parts):
        bad("has an empty, . or .. component")
    if p in seen:
        bad("is named twice")
    seen.add(p)
    cur = ""
    for part in parts[:-1]:
        cur += "/" + part
        try:
            st = os.lstat(cur)
        except FileNotFoundError:
            break
        except OSError as e:
            bad(f"its directory {cur} cannot be checked ({e.strerror})")
        if stat.S_ISLNK(st.st_mode):
            bad(f"its directory component {cur} is a symlink; name the physical path (pwd -P)")
        if not stat.S_ISDIR(st.st_mode):
            bad(f"its directory component {cur} is not a directory")
    try:
        st = os.lstat(p)
    except FileNotFoundError:
        continue
    except OSError as e:
        bad(f"cannot be checked ({e.strerror})")
    if stat.S_ISLNK(st.st_mode):
        bad("is a symlink (dangling or not); refused even with --allow-existing-result")
    if not allow:
        bad(f"already exists: {shown} - an earlier result would read as this one; bump the name suffix of the brief and its result file (for example -02), or pass --allow-existing-result (hc-launch.sh only) if overwriting is intended")
    if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_nlink != 1:
        bad("exists and is not a regular file of this user with one link; refused even with --allow-existing-result")
' "$label" "$allow" "$@"
}

# hd_quote_cmd <word>...: prints a command to copy, every word shell-quoted
# (printf %q) and separated by one space; every command these scripts print for
# copying with a path or free text in it goes through here. ASCII only
# (LC_ALL=C, in a subshell): under a UTF-8 locale bash 3.2 %q prints part of a
# multibyte character raw, which breaks when the command is copied.
hd_quote_cmd() (
  LC_ALL=C
  out=""
  for w in ${@+"$@"}; do out="$out${out:+ }$(printf '%q' "$w")"; done
  printf '%s' "$out"
)

# hd_results_cmd <path>...: prints the read-only collection command
# `<this skill>/scripts/hc-watch.sh --results-only <path>...`, ready to copy.
hd_results_cmd() {
  hd_quote_cmd "$HERE/hc-watch.sh" --results-only ${@+"$@"}
}

# hd_collect_first <label> <address|-> <last status|-> <path>...: the first
# part of the collection rule printed after a launch or dispatch, in both
# modes (#2077/#2079), BEFORE the caller's wait line: check every pending
# result file first, and handle a stop or block already observed at once.
# A report is not guaranteed to arrive (the target can be blocked by a
# dialog) nor to reach the main conversation; the result files decide.
hd_collect_first() {
  local label="$1" addr="$2" st="$3" rf
  shift 3
  if [ $# -gt 0 ]; then
    echo "$label: result files to check:"
    for rf in "$@"; do echo "$label:   result file: $rf"; done
    echo "$label: first, before any wait: check every pending result file now (read-only): $(hd_results_cmd "$@")"
  fi
  if [ "$addr" != "-" ]; then
    case "$st" in
      blocked|error)
        echo "$label: last observed status of $addr: $st - handle it now: hc read $addr and ask the user (never answer a dialog by typing); do not wait for news hc already gave" ;;
      done)
        echo "$label: last observed status of $addr: done - it already stopped: judge the result files now (finished, or stopped early)" ;;
      idle)
        # Right after a launch or send, idle is not completion: the task may
        # not have started yet (hc counts it as working until its turn
        # advances past the delivery).
        echo "$label: last observed status of $addr: idle - the task may not have started yet (idle right after delivery is not completion): check the result files now, then start ONE wait if work remains and no wait runs; never resend the task" ;;
      working)
        echo "$label: last observed status of $addr: working" ;;
      *)
        echo "$label: last observed status of $addr: unknown ($st) - hc get $addr before waiting" ;;
    esac
  fi
}

# hd_collect_rules <label> <address|-> <path>...: the rest of the collection
# rule, printed after the caller's wait line.
hd_collect_rules() {
  local label="$1" addr="$2"
  shift 2
  if [ $# -gt 0 ]; then
    echo "$label: collect: check them again on EVERY return of the wait or watcher (message, timeout, turn end, blocked, error, exit, another child's news, a late report) and on the first turn after a dialog or question closes, before starting a new wait: $(hd_results_cmd "$@")"
  fi
  if [ "$addr" != "-" ]; then
    echo "$label: note: hc get $addr marks that child's news as seen, so a later hc wait --children any may not return for it: handle a stop or a block that hc get shows right away and check the files again."
  fi
  echo "$label: read the primary result file first: a last line HERDR_STATUS=stuck means the child stopped (its blocker and the decision needed are there, even when other result files are missing); HERDR_STATUS=done counts only with every result file complete; MISSING, EMPTY or no status line means not done yet. Paths must be physical (pwd -P): a symlinked directory component is UNSAFE. Verify the content yourself (R020); never resend the task or a report."
}

# hd_codex_python <cwd>: sets the array HD_CODEX_PY to the absolute path of
# the interpreter that runs the codex pre-check (#2096 item 3), and
# HD_CODEX_PY3 to the vetted python3 (or empty). Nothing is installed or
# downloaded, and uv is never used: uv's interpreter discovery can pick a
# `.venv` or VIRTUAL_ENV inside the delegation cwd, which a sandboxed child can
# write, and the pre-check runs on the host. Order, first that can
# `import tomllib` (or, for python3 only, `import tomli`):
#   1. python3 (tomllib, then tomli);
#   2. python3.13, python3.12, python3.11 on PATH.
# Each name is the first match in the ABSOLUTE PATH entries (relative or empty
# entries are ignored), resolved to its real path, and used only when that
# real path is outside <cwd> and its git root (compared by device and inode
# along every parent of both the PATH-given path and the real path, never by
# string), is a regular file, and the
# file and its directory are owned by root or this user and are not group or
# world writable (the rule of agy-dialog.py trusted_executable_reason); an
# untrusted name is skipped, never searched further. Returns 1 (HD_CODEX_PY
# empty) when none works. The vetting itself runs in the python3 every
# script of this skill already uses.
hd_codex_python() {
  local c line name path
  HD_CODEX_PY=()
  HD_CODEX_PY3=""
  HD_CODEX_SKIPPED=""
  local vetted
  vetted="$(python3 -I -c '
import os, stat, sys
cwd = os.path.realpath(sys.argv[1] or os.getcwd())
roots = [cwd]
d = cwd
while True:
    if os.path.lexists(os.path.join(d, ".git")):
        roots.append(d)
        break
    up = os.path.dirname(d)
    if up == d:
        break
    d = up
def file_id(path):
    try:
        st = os.stat(path)
    except OSError:
        return None
    return st.st_dev, st.st_ino
def chain_ids(path):
    ids, d = [], path
    while True:
        ident = file_id(d)
        if ident is not None:
            ids.append(ident)
        up = os.path.dirname(d)
        if up == d:
            return ids
        d = up
# Containment by (st_dev, st_ino), not by string (agy-dialog.py
# containment_reason): a different letter case on a case-insensitive file
# system or a symlinked component cannot hide that a candidate lives in the
# cwd or its git root. Both the PATH-given path and its real path are walked.
FORBIDDEN = {file_id(r) for r in roots} - {None}
def inside(given, real):
    return any(FORBIDDEN.intersection(chain_ids(x)) for x in (given, real))
def find(name):
    for entry in os.environ.get("PATH", "").split(":"):
        if not entry.startswith("/"):
            continue
        p = os.path.join(entry, name)
        if os.path.isfile(p) and os.access(p, os.X_OK):
            return p
    return None
def why_not(given, real):
    if inside(given, real):
        return "inside the delegation cwd or its git root"
    try:
        fst = os.stat(real)
        dst = os.stat(os.path.dirname(real))
    except OSError:
        return "could not be inspected"
    if not stat.S_ISREG(fst.st_mode):
        return "not a regular file"
    for what, st in (("file", fst), ("directory", dst)):
        if st.st_uid not in (0, os.getuid()):
            return what + " owned by another user"
        if st.st_mode & (stat.S_IWGRP | stat.S_IWOTH):
            return what + " is group or world writable"
    return None
for name in sys.argv[2:]:
    p = find(name)
    if p is None:
        print(name, "-", "-")
        continue
    real = os.path.realpath(p)
    why = why_not(p, real)
    if why or any(c in real for c in "\n\t "):
        print(name, "-", (why or "path has a blank").replace(" ", "_"))
    else:
        print(name, real, "ok")
' "$1" python3 python3.13 python3.12 python3.11 2>/dev/null)" || return 1
  while read -r name path line; do
    [ -n "$name" ] || continue
    if [ "$path" = - ]; then
      [ "$line" = - ] || HD_CODEX_SKIPPED="${HD_CODEX_SKIPPED:+$HD_CODEX_SKIPPED; }$name (${line//_/ })"
      continue
    fi
    if [ "$name" = python3 ]; then
      HD_CODEX_PY3="$path"
      if "$path" -I -c 'import importlib.util as u, sys
sys.exit(0 if u.find_spec("tomllib") or u.find_spec("tomli") else 1)
' >/dev/null 2>&1 </dev/null; then
        HD_CODEX_PY=("$path")
        return 0
      fi
    elif "$path" -I -c 'import tomllib' >/dev/null 2>&1 </dev/null; then
      HD_CODEX_PY=("$path")
      return 0
    fi
  done <<EOF
$vetted
EOF
  return 1
}

# hd_codex_check <label> <cwd> [<result-file>...]: the entry point for the
# codex pre-check; the result files are checked against what a workspace-write
# sandbox can write (#2116, see hd_codex_precheck).
# Runs hd_codex_precheck with the interpreter hd_codex_python picked: in a
# subshell, `python3` is a function that runs that absolute path, so the
# embedded python block stays one literal. With no candidate that has a TOML
# parser, the vetted python3 runs it (it prints the "needs python >= 3.11"
# warning); with no vetted python3 at all, one warning and no check. Never
# blocks; returns 0.
# HD_CODEX_MODE: full, or results (only the result-file warnings; set by
# hd_codex_dispatch_check). Assigned here so an inherited value has no effect.
HD_CODEX_MODE=full
hd_codex_check() {
  local py
  if hd_codex_python "$2"; then
    py="${HD_CODEX_PY[0]}"
  else
    py="$HD_CODEX_PY3"
  fi
  if [ -n "${HD_CODEX_SKIPPED:-}" ]; then
    echo "$1: WARNING codex pre-check: skipped untrusted interpreter(s): $HD_CODEX_SKIPPED" >&2
  fi
  if [ -z "$py" ]; then
    echo "$1: WARNING codex: no trusted python3 for the codex pre-check (outside the delegation cwd, owned by root or you, not group/world writable); the trust, network and approval settings were not checked" >&2
    if [ $# -gt 2 ]; then
      echo "$1: WARNING codex: the result file locations were not checked either; for codex each must be inside the working directory or a temp directory" >&2
    fi
    return 0
  fi
  (
    HD_CODEX_PY_ABS="$py"
    python3() { "$HD_CODEX_PY_ABS" "$@"; }
    hd_codex_precheck "$1" "$2" ${@+"${@:3}"}
  )
  return 0
}

# hd_codex_dispatch_check <label> <terminal> <hc-get-json> <result-file>...:
# the result-file location check for a user-opened codex terminal (mode B,
# #2116), from the `hc get --json` answer the dispatcher already has (no hc
# call). The folders such a terminal can write depend on how the user started
# it, so: with only --no-daemon and a model option in its foreground argv the
# paths are checked against its working directory, the temp directories and
# writable_roots of THIS session's codex config; any other word (the options
# that turn the sandbox off or move it are not told apart), an unreadable argv
# or an unknown directory is one "cannot decide" warning.
# Never blocks: always returns 0.
hd_codex_dispatch_check() {
  local label="$1" term="$2" json="$3" info kind tcwd why
  shift 3
  [ $# -gt 0 ] || return 0
  info="$(printf '%s' "$json" | python3 -I -c '
import json, sys
try:
    d = json.load(sys.stdin)
    fg = d.get("foreground") if isinstance(d.get("foreground"), dict) else {}
    argv = fg.get("argv")
    cwd = fg.get("cwd") or d.get("cwd")
except Exception:
    argv = cwd = None
kind = "other"
if isinstance(argv, list) and argv and all(isinstance(a, str) for a in argv):
    words = iter(argv[1:])
    kind = "plain"
    for w in words:
        if w in ("--model", "-m"):
            next(words, None)
        elif w != "--no-daemon" and not w.startswith("--model="):
            kind = "other"
            break
print(kind)
if isinstance(cwd, str) and cwd.startswith("/") and cwd.isprintable():
    print(cwd)
' 2>/dev/null)"
  kind="$(printf '%s\n' "$info" | sed -n 1p)"
  tcwd="$(printf '%s\n' "$info" | sed -n 2p)"
  why=""
  if [ "$kind" != plain ]; then
    why="it was started with options this check does not evaluate (or its command line could not be read)"
  elif [ -z "$tcwd" ]; then
    why="its working directory could not be read"
  fi
  if [ -n "$why" ]; then
    printf '%s\n' "$label: WARNING codex: cannot decide whether $term can write the result file(s) $*: $why. If it runs sandboxed, make sure each is inside a folder it can write (its working directory or a temp directory); the dispatch continues." | hd_sanitize >&2
    return 0
  fi
  (
    HD_CODEX_MODE=results
    hd_codex_check "$label" "$tcwd" "$@"
  )
  return 0
}

# hd_codex_precheck <label> <cwd> [<result-file>...]: READ-ONLY, advisory.
# Warns on stderr when a codex child started in <cwd> would stop for a person:
# the trust dialog, its workspace-write sandbox without network (dependency
# installs then stop at approval prompts), an approval policy that asks a
# person, or a result file the sandbox cannot write (#2116). A minimal
# check: it reads $CODEX_HOME/config.toml (default ~/.codex) for
# `[projects."<path>"] trust_level` of <cwd> or its git root and for
# `sandbox_workspace_write.network_access`, `.writable_roots`,
# `.exclude_slash_tmp`, `.exclude_tmpdir_env_var`, `sandbox_mode`,
# `approval_policy` and `approvals_reviewer` (the sandbox_workspace_write key
# names are those in the config schema of codex-cli 0.178.0, `codex app-server
# generate-json-schema`); only when the project is trusted, it also reads ONE
# project config, the .codex/config.toml nearest to <cwd> (searched from <cwd>
# up to the git root, stopping at the first one found), whose values override
# the global ones. Project configs at other levels are not read (a known
# limitation), nor are codex profiles or command-line overrides. A config file
# is opened non-blocking and read only when it is a regular file of at most
# 64 KiB (a project config is child-writable: a FIFO or a link to /dev/zero
# would otherwise hang or read without bound); anything else prints one
# warning and the check stops. Parsing is limited to 3 s in total (deadline
# set once; each tomllib parse gets only the remaining time via setitimer;
# opening, reading the files and the .git search are outside this limit):
# tomllib time grows quadratically with dotted-key/table-header depth, so a
# crafted config could stall the launch for minutes; when the budget runs out
# one warning is printed and the check stops (test seam
# HERDR_DELEGATE_CODEX_PARSE_SECONDS: 1-3, only lowers the budget). Text from a
# config is never printed as free text: sandbox_mode, approval_policy,
# approvals_reviewer and trust_level print only as a known value (sandbox_mode:
# read-only, workspace-write, danger-full-access; approval_policy: untrusted,
# on-failure, on-request, never; approvals_reviewer: auto_review; trust_level:
# trusted, untrusted), anything else as `unrecognized(<n> chars)` (a project
# config is child-writable, so a value could otherwise spoof the summary or a
# warning); network_access and trust print as on/off and yes/no. All printed
# text is also sanitized: control, format and line/paragraph separator
# characters (Unicode Cc, Cf, Zl, Zp) are replaced by `?`. Needs a TOML
# parser: python >= 3.11 (tomllib) or the tomli module. The interpreter is
# picked by hd_codex_check (hd_codex_python; nothing is installed or
# downloaded); when none has a parser, python3 prints one warning and the
# launch continues. Callers use hd_codex_check, not this function. The
# embedded python must parse on python 3.9 (macOS /usr/bin/python3): no
# f-string reuses its own quote character. Never writes a config, never
# blocks: always returns 0. Prints one summary line on stdout.
#
# Result files (#2116): each gets one warning, naming the path and the remedy,
# unless its physical path is, component by component, inside the physical
# <cwd>, /tmp (unless exclude_slash_tmp), $TMPDIR of THIS process (unless
# exclude_tmpdir_env_var; a child does not inherit this shell, so its TMPDIR
# is assumed to be the same) or an absolute writable_roots entry (the first
# 100 of at most 4096 characters; others, relative and ~ entries included,
# are not evaluated, and root values are never printed). sandbox_mode
# danger-full-access: no warning; read-only: every path warns; unset counts as
# workspace-write. A warning too when it cannot be decided: a config that was
# not read (then only <cwd> counts), an unrecognized sandbox_mode, a `..`
# component, a symlink loop or a component that cannot be inspected. Read-only
# subfolders inside a writable folder are not evaluated.
hd_codex_precheck() {
  python3 -I -c '
import os, signal, stat, sys, time, unicodedata
label, cwd = sys.argv[1], os.path.realpath(sys.argv[2])
full = sys.argv[3:4] != ["results"]
results = sys.argv[4:]
def clean(s):
    return "".join("?" if unicodedata.category(ch) in ("Cc", "Cf", "Zl", "Zp") else ch for ch in str(s))
def warn(m):
    print(label + ": WARNING codex: " + clean(m), file=sys.stderr)
ROOTS_MAX, ROOT_CHARS = 100, 4096
def parts(p):
    return [x for x in p.split("/") if x]
def inside(p, base):
    b = parts(base)
    return parts(p)[:len(b)] == b
def physical(p):
    # None: where the path leads cannot be decided
    if not p.startswith("/") or ".." in p.split("/"):
        return None
    try:
        real = os.path.realpath(p)
        cur = "/"
        for part in parts(real):
            cur = os.path.join(cur, part)
            try:
                st = os.lstat(cur)
            except FileNotFoundError:
                break
            if stat.S_ISLNK(st.st_mode):
                return None
    except (OSError, ValueError):
        return None
    return real
def locate(sandbox, box):
    # box: the effective sandbox_workspace_write keys; None when a config was
    # not read, so that only the working directory is known to be writable.
    allowed, temps, used, unused = [cwd], [], 0, 0
    if box is not None:
        if box.get("exclude_slash_tmp") is not True:
            temps.append("/tmp")
        if box.get("exclude_tmpdir_env_var") is not True:
            temps.append(os.environ.get("TMPDIR", ""))
        temps = [t for t in map(physical, temps) if t]
        listed = box.get("writable_roots", [])
        for r in listed[:ROOTS_MAX]:
            real = physical(r) if isinstance(r, str) and len(r) <= ROOT_CHARS else None
            if real:
                allowed.append(real)
                used += 1
            else:
                unused += 1
        unused += max(0, len(listed) - ROOTS_MAX)
    allowed += temps
    what = "--cwd" if full else "the working directory of the terminal"
    end = "the launch continues" if full else "the dispatch continues"
    home = os.path.realpath(os.path.expanduser("~"))
    other = "a temp directory" if temps or box is None else "a configured writable root"
    for p in results:
        real = physical(p)
        shown = p if real in (None, p) else "%s (physical path %s)" % (p, real)
        put = "put the result file under %s or %s" % (what, other)
        common = os.path.commonpath([cwd, os.path.dirname(real)]) if real else None
        if common is None:
            fix = put
        elif inside(home, common):
            fix = "%s (their common parent %s is too broad to use as %s)" % (put, common, what)
        elif full:
            fix = "raise --cwd to a common parent of the work and result folders (%s), or %s" % (common, put)
        else:
            fix = "open the terminal in a common parent of the work and result folders (%s), or %s" % (common, put)
        stop = "writing it needs an approval: a prompt stops the child until a person answers, and with approval_policy never the write fails"
        if sandbox == "read-only":
            warn("sandbox_mode is read-only, so no path is writable, the result file %s included; %s. No location avoids this: the user chooses sandbox_mode (workspace-write); %s." % (shown, stop, end))
            continue
        why = None
        if real is None:
            why = "the path cannot be resolved (a .. component, a symlink loop or a component that cannot be inspected)"
        elif sandbox not in (None, "workspace-write"):
            why = "sandbox_mode is not a recognized value"
        elif any(inside(real, a) for a in allowed):
            continue
        elif box is None:
            why = "the codex config was not read and it is not inside %s %s" % (what, cwd)
        if why:
            warn("cannot decide whether the result file %s is writable: %s. If it is not, %s. Remedy: %s; %s." % (shown, why, stop, fix, end))
        else:
            skipped = ", %d writable_roots entries not evaluated" % unused if unused else ""
            warn("result file %s is outside what a workspace-write sandbox can write (%s %s%s, %d configured writable_roots%s): %s. Remedy: %s; %s." % (shown, what, cwd, ", the temp directories" if temps else "", used, skipped, stop, fix, end))
def check_results(sandbox, box):
    if not results or sandbox == "danger-full-access":
        return
    try:
        locate(sandbox, box)
    except Exception as e:
        warn("the result file locations could not be checked (%s): keep each inside the working directory or a temp directory" % type(e).__name__)
def unread():
    check_results(None, None)
    sys.exit(0)
try:
    import tomllib
except Exception:
    try:
        import tomli as tomllib
    except Exception:
        tomllib = None
if tomllib is None:
    warn("the codex pre-check needs python >= 3.11 (tomllib); this python3 is %d.%d, so the trust, network and approval settings were not checked" % sys.version_info[:2])
    unread()
home = os.environ.get("CODEX_HOME") or os.path.join(os.path.expanduser("~"), ".codex")
gpath = os.path.join(home, "config.toml")
CAP = 65536
sec = os.environ.get("HERDR_DELEGATE_CODEX_PARSE_SECONDS", "")
BUDGET = min(int(sec), 3) if sec.isdigit() and int(sec) >= 1 else 3
DEADLINE = time.monotonic() + BUDGET
class ParseTimeout(Exception):
    pass
def on_alarm(signum, frame):
    raise ParseTimeout()
signal.signal(signal.SIGALRM, on_alarm)
def out_of_time(p):
    warn("%s took too long to parse, so the trust, network and approval settings were not checked (parsing is limited to %d s in total)" % (p, BUDGET))
    unread()
def skip(p, why):
    warn("%s %s; it was not read, so the trust, network and approval settings were not checked" % (p, why))
    unread()
def load(p):
    try:
        fd = os.open(p, os.O_RDONLY | os.O_NONBLOCK)
    except FileNotFoundError:
        return {}
    except Exception as e:
        skip(p, "cannot be opened (%s)" % type(e).__name__)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            skip(p, "is not a regular file (a FIFO, device or directory)")
        chunks, size = [], 0
        while size <= CAP:
            b = os.read(fd, CAP + 1 - size)
            if not b:
                break
            chunks.append(b)
            size += len(b)
        if size > CAP:
            skip(p, "is larger than 64 KiB")
        data = b"".join(chunks)
    except OSError as e:
        skip(p, "cannot be read (%s)" % type(e).__name__)
    finally:
        os.close(fd)
    left = DEADLINE - time.monotonic()
    if left <= 0:
        out_of_time(p)
    try:
        try:
            signal.setitimer(signal.ITIMER_REAL, left)
            return tomllib.loads(data.decode("utf-8"))
        finally:
            signal.setitimer(signal.ITIMER_REAL, 0)
    except ParseTimeout:
        out_of_time(p)
    except Exception as e:
        warn("cannot parse %s (%s); the trust, network and approval settings were not checked" % (p, type(e).__name__))
        unread()
g = load(gpath)
root, d = None, cwd
while True:
    if os.path.exists(os.path.join(d, ".git")):
        root = d
        break
    up = os.path.dirname(d)
    if up == d:
        break
    d = up
levels = {}
projects = g.get("projects")
if isinstance(projects, dict):
    for k, v in projects.items():
        if isinstance(k, str) and isinstance(v, dict):
            levels[os.path.realpath(os.path.expanduser(k))] = v.get("trust_level")
level = next((levels[c] for c in [cwd, root] if c and c in levels), None)
trusted = level == "trusted"
def net(c):
    s = c.get("sandbox_workspace_write")
    return s.get("network_access") if isinstance(s, dict) and isinstance(s.get("network_access"), bool) else None
def text(c, key):
    v = c.get(key)
    return v if isinstance(v, str) and v else None
def box_of(c):
    s = c.get("sandbox_workspace_write")
    if not isinstance(s, dict):
        return {}
    out = dict((k, s[k]) for k in ("exclude_slash_tmp", "exclude_tmpdir_env_var") if isinstance(s.get(k), bool))
    if isinstance(s.get("writable_roots"), list):
        out["writable_roots"] = s["writable_roots"]
    return out
box = box_of(g)
eff_net, src = net(g), gpath
eff = {"sandbox_mode": text(g, "sandbox_mode"), "approval_policy": text(g, "approval_policy"),
       "approvals_reviewer": text(g, "approvals_reviewer")}
where = dict((k, gpath) for k in eff if eff[k])
proj = os.path.join(root or cwd, ".codex", "config.toml")
if trusted:
    d = cwd
    while True:
        p = os.path.join(d, ".codex", "config.toml")
        if os.path.lexists(p):
            proj = p
            c = load(p)
            box.update(box_of(c))
            if net(c) is not None:
                eff_net, src = net(c), p
            for k in eff:
                if text(c, k):
                    eff[k], where[k] = text(c, k), p
            break
        up = os.path.dirname(d)
        if d == (root or cwd) or up == d:
            break
        d = up
KNOWN = {"sandbox_mode": ("read-only", "workspace-write", "danger-full-access"),
         "approval_policy": ("untrusted", "on-failure", "on-request", "never"),
         "approvals_reviewer": ("auto_review",), "trust_level": ("trusted", "untrusted")}
def show(key, v):
    if v is None:
        return "default"
    if isinstance(v, str) and v in KNOWN[key]:
        return v
    return "unrecognized(%d chars)" % len(str(v))
q = chr(34)
eff_mode = eff["sandbox_mode"]
if not full:
    check_results(eff_mode, box)
    sys.exit(0)
if not trusted:
    key = "[projects." + q + (root or cwd) + q + "] trust_level = " + q + "trusted" + q
    warn("%s is not trusted in %s (trust_level: %s): codex shows a trust dialog that a person must answer, and it ignores %s. User choice: add %s to %s." % (cwd, gpath, "none" if level is None else show("trust_level", level), proj, key, gpath))
if isinstance(g.get("profile"), str):
    warn(gpath + " selects a profile; profiles are not evaluated by this check")
if eff_mode == "read-only":
    warn("sandbox_mode is read-only: the child cannot write files or use the network without approval")
elif eff_mode != "danger-full-access" and eff_net is not True:
    w = src if eff_net is not None else "default"
    warn("sandbox_workspace_write.network_access is off (%s): dependency installs (cargo, uv, pnpm) stop at approval prompts. User choice: set [sandbox_workspace_write] network_access = true in %s (recommended; applies only to a trusted project) rather than in %s." % (w, proj, gpath))
policy, reviewer = eff["approval_policy"], eff["approvals_reviewer"]
if policy != "never" and reviewer != "auto_review":
    warn("approval_policy is %s and approvals_reviewer is %s: an approval prompt (Would you like to run the following command?) stops the child until a person answers it in that terminal; the dispatcher must not answer it with hc keys. User choice (codex reads its config only at start: restart the child after a change): keep human approval and answer in the terminal; or approvals_reviewer = %sauto_review%s in %s (requests go to automatic review, the workspace-write sandbox stays; codex-cli 0.177.4 help: Route approval requests through automatic review using the workspace-write sandbox); or approval_policy = %snever%s (no prompts: a command that needs approval fails back to the model)." % (show("approval_policy", policy), show("approvals_reviewer", reviewer), q, q, proj, q, q))
summary = "trusted=%s sandbox_mode=%s network_access=%s approval_policy=%s approvals_reviewer=%s" % (
    "yes" if trusted else "no", show("sandbox_mode", eff_mode), "on" if eff_net is True else "off",
    show("approval_policy", policy), show("approvals_reviewer", reviewer))
print(label + ": codex pre-check (read-only): " + clean(summary))
check_results(eff_mode, box)
' "$1" "$2" "$HD_CODEX_MODE" ${@+"${@:3}"} || echo "$1: WARNING codex: the trust, network and approval pre-check failed to run" >&2
  return 0
}
