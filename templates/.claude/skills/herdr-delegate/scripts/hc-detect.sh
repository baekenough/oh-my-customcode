#!/bin/bash
# hc-detect.sh [--cwd DIR] [--all] [--codex]
# hc-detect.sh --finished-children [--cwd DIR]
#
# Reports whether herdr orchestration is active for this session and lists
# the candidate terminals: live terminals other than this session's own whose
# working directory equals DIR (--cwd DIR; DIR defaults to the current
# directory; every terminal with --all). Read-only: calls only `hc ls --json` and,
# for a terminal whose row has no parent, `hc get --json <t>`.
#
# Active means: not disabled, inside a herdr terminal (HC_TERMINAL_ID is set;
# it is printed as "self", the report target for briefs), and the hc CLI was
# found. HC_SCOPE and HC_TERMINAL_SOCKET are never read or printed.
#
# Output (stdout):
#   herdr-delegate: active (hc: <path>; self: <address>) | inactive (<reason>) | disabled (<reason>)
#   then, when active, a tab-separated table:
#   address  agent  status  cwd-match  cwd
#   and a final "candidates: N" line (rows with cwd-match=yes, or all with --all).
#   herdr-idle-advisor.sh and claude-md-reinject.sh parse this: the active line
#   stays first and, without --codex, "candidates: N" stays last.
# The cwd of a terminal without a parent is its foreground program's cwd (`hc get`
# .foreground.cwd), else the terminal's .cwd. A child terminal (its `hc ls` row
# has a non-empty .parent: this session's children and other sessions') is read
# from that row alone, because `hc get` on your own child marks its news as seen
# and a later `hc wait --children any` then does not return it (for another
# session's child that is unmeasured; skipped to be safe). Its cwd is the row's
# .cwd, the folder it was launched in.
#
# --codex: also print the read-only codex pre-check for DIR (the current
#   directory when --cwd is not given; hc-lib.sh
#   hd_codex_check, the same check hc-launch.sh runs before a codex
#   launch): one stdout line "hc-detect: codex pre-check (read-only):
#   trusted=... sandbox_mode=... network_access=... approval_policy=...
#   approvals_reviewer=..." plus WARNING lines on stderr. Printed last, also
#   when inactive (not when disabled or python3 is missing); python older
#   than 3.11 falls back as hd_codex_python says (never uv; only trusted interpreters outside the cwd). Never writes a
#   config and does not change the exit code. Reads CODEX_HOME (default ~/.codex).
#
# --finished-children (#2143): instead of everything above, list this session's
#   children that have finished a turn and are still open. Read-only: one
#   `hc ls --json`, never `hc get` (see above). --cwd only protects the program
#   lookup, it does not filter; --all and --codex are usage errors with it. No
#   first status line and no hooks line. Stdout when active (exit 0):
#     address<TAB>agent<TAB>name<TAB>status        one line per child
#     finished-children: <number of lines above>   always last, also when 0
#   A row of `hc ls --json` is listed when its parent equals HC_TERMINAL_ID,
#   its state is "live", its turn is an integer of 1 or more, its status is
#   "done" or "idle", and its address is t<digits or a-z, at most 16> (a
#   "<machine>/t<n>" address is left out: how a child on another machine names
#   its parent is not measured). agent must match
#   [A-Za-z0-9][A-Za-z0-9_.-]{0,31}, and name what hd_valid_name (hc-lib.sh)
#   accepts for --name: [a-z0-9][a-z0-9._-]{0,31} and not t<digits>. Else the
#   field is "-".
#   turn counts the times a status left "working" (hc 0.1.23, measured
#   2026-12-30): 0 for a launched child that has only reported idle, so that
#   one is not listed. `hc get`, `read` and `wait` left "done" as "done", but a
#   program may itself report "idle" after a turn, hence both.
#   The inactive and disabled lines and their exit codes are the same as above.
#   The output of hc is read as bytes and must be strict UTF-8 JSON (no NaN or
#   Infinity, no raw NUL) holding a terminal list, else "inactive (hc ls --json
#   output is not a terminal list)"; a non-zero exit of hc, whatever it printed,
#   is "inactive (hc ls failed)". Both exit 1.
#
# Hooks line (#2117), printed right after the first line, active or inactive,
# and never with a tab (so no parser takes it for a table row): when the
# project (git root of DIR, else DIR) has .claude/hooks/hooks.json but some of
# the script file names it uses are missing from the `hooks` key of all of
# <project>/.claude/settings.json, <project>/.claude/settings.local.json and
# ~/.claude/settings.json, one line says how many:
#   hooks: not wired (<n> scripts in hooks.json, 0 registered); run ...
#   hooks: partly wired (<m> of <n> scripts in hooks.json not registered); run ...
# A file that is not a regular file, larger than 1 MiB or not valid JSON is
# named in the line, never its content. Nothing is printed when all are
# registered, hooks.json is absent, or <project>/.omcustomrc.json turns the
# registration off (preferences.autoRegisterHooks false). Read-only; never changes the exit code.
#
# Exit codes: 0 active, 1 inactive (not inside herdr, hc or python3 missing,
#             hc ls failed), 2 usage error, 8 disabled (OMCUSTOM_HERDR_ORCHESTRATION=off).
# Env: HC (hc binary; tests point it at a stub), OMCUSTOM_HERDR_ORCHESTRATION.
set -u

# shellcheck source-path=SCRIPTDIR
# Builtins only up to here: hc-lib.sh rebuilds PATH first (#2119).
case "${BASH_SOURCE[0]}" in */*) HERE="${BASH_SOURCE[0]%/*}/" ;; *) HERE=./ ;; esac
HERE="$(CDPATH='' cd -- "$HERE" && pwd)" || exit 2
# shellcheck source=hc-lib.sh
. "$HERE/hc-lib.sh" || exit 2

usage() {
  echo "usage: hc-detect.sh [--cwd DIR] [--all] [--codex]   (DIR defaults to the current directory)" >&2
  echo "       hc-detect.sh --finished-children [--cwd DIR]" >&2
  exit "$HD_EXIT_USAGE"
}

CWD=""
ALL=0
CODEX=0
FINISHED=0
while [ $# -gt 0 ]; do
  case "$1" in
    --cwd) [ $# -ge 2 ] || usage; CWD="$2"; shift 2 ;;
    --all) ALL=1; shift ;;
    --codex) CODEX=1; shift ;;
    --finished-children) FINISHED=1; shift ;;
    -h|--help) usage ;;
    *) echo "hc-detect: unknown argument $1" >&2; usage ;;
  esac
done
if [ "$FINISHED" -eq 1 ] && [ "$((ALL + CODEX))" -ne 0 ]; then
  echo "hc-detect: --finished-children takes only --cwd" >&2
  usage
fi
hd_cwd "${CWD:-.}" || { echo "hc-detect: --cwd $HD_CWD_WHY" >&2; usage; }
[ -n "$HD_CWD" ] || { echo "hc-detect: --cwd is not a directory: $CWD" >&2; usage; }
CWD="${CWD:-$HD_CWD}"

if hd_disabled; then
  echo "herdr-delegate: disabled (OMCUSTOM_HERDR_ORCHESTRATION=off)"
  exit "$HD_EXIT_DISABLED"
fi

# hooks_line: the "hooks: ..." line, or nothing (see the header).
hooks_line() {
  hd_require_python || return 0
  python3 -I -c '
import json, os, re, stat, sys
CAP = 1 << 20
SCRIPT = re.compile(r"hooks/(?:[\w.-]+/)*([\w.-]+\.(?:sh|py|js|mjs|cjs|ts))(?![\w.-])")
root = d = os.path.realpath(sys.argv[1])
while True:
    if os.path.lexists(os.path.join(d, ".git")):
        root = d
        break
    up = os.path.dirname(d)
    if up == d:
        break
    d = up
def load(path):
    """(the JSON object, None), (None, None) without a file, or (None, why)."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK)
    except (FileNotFoundError, NotADirectoryError):
        return None, None
    except OSError:
        return None, "cannot be opened"
    with os.fdopen(fd, "rb") as fh:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            return None, "is not a regular file"
        raw = fh.read(CAP + 1)
    if len(raw) > CAP:
        return None, "is larger than 1 MiB"
    try:
        return dict(json.loads(raw.decode("utf-8"))), None
    except Exception:
        return None, "is not valid hooks JSON"
def names(path):
    """(script file names in the hooks key, None), or (empty set, why)."""
    data, why = load(path)
    if data is None:
        return set(), why
    try:
        hooks = data.get("hooks") or {}
        found = set()
        for groups in hooks.values():
            for group in groups:
                for hook in group.get("hooks") or []:
                    words = [hook.get("command")] + list(hook.get("args") or [])
                    for word in words:
                        if isinstance(word, str):
                            found.update(SCRIPT.findall(word))
        return found, None
    except Exception:
        return set(), "is not valid hooks JSON"
# The user turned the registration off: the repair below would do nothing.
config = load(os.path.join(root, ".omcustomrc.json"))[0] or {}
preferences = config.get("preferences")
if isinstance(preferences, dict) and preferences.get("autoRegisterHooks") is False:
    sys.exit(0)
wanted, why = names(os.path.join(root, ".claude/hooks/hooks.json"))
if why:
    print(f"hooks: cannot check the wiring: .claude/hooks/hooks.json {why}")
if why or not wanted:
    sys.exit(0)
have, bad = set(), []
for shown, path in ((".claude/settings.json", os.path.join(root, ".claude/settings.json")),
                    (".claude/settings.local.json", os.path.join(root, ".claude/settings.local.json")),
                    ("~/.claude/settings.json", os.path.expanduser("~/.claude/settings.json"))):
    got, why = names(path)
    have |= got or set()
    if why:
        bad.append(f"{shown} {why}")
missing = len(wanted - have)
if missing:
    note = " [not counted: " + ", ".join(bad) + "]" if bad else ""
    what = (f"not wired ({len(wanted)} scripts in hooks.json, 0 registered)" if missing == len(wanted)
            else f"partly wired ({missing} of {len(wanted)} scripts in hooks.json not registered)")
    print(f"hooks: {what}{note}; run omcustom update or omcustom doctor --fix")
' "$CWD" 2>/dev/null || return 0
}

# finish <exit-code>: the hooks line unless active (exit 0) already printed
# it, the --codex summary (when asked and python3 exists), then exit.
finish() {
  [ "$1" -eq "$HD_EXIT_OK" ] || [ "$FINISHED" -eq 1 ] || hooks_line
  if [ "$CODEX" -eq 1 ] && hd_require_python; then
    hd_codex_check hc-detect "$CWD"
  fi
  exit "$1"
}
if ! hd_inside_herdr; then
  echo "herdr-delegate: inactive (not inside a herdr terminal: HC_TERMINAL_ID is not set)"
  finish "$HD_EXIT_REFUSED"
fi
if ! hd_resolve_hc; then
  echo "herdr-delegate: inactive (herdr CLI not found: HC, hc on PATH, ~/.local/bin/herdr-core$HD_HC_WHY)"
  finish "$HD_EXIT_REFUSED"
fi
if ! hd_require_python; then
  echo "herdr-delegate: inactive (python3 not found: $HD_PYTHON_WHY)"
  exit "$HD_EXIT_REFUSED"
fi

# --finished-children: python runs hc and reads its bytes itself. A $(...) like LS_OUT below drops NUL
# bytes, which turns corrupt output into a valid row.
if [ "$FINISHED" -eq 1 ]; then
  python3 -I -c '
import json, os, re, subprocess, sys

me = os.environ.get("HC_TERMINAL_ID") or ""
ADDR = re.compile(r"t[0-9a-z]{1,16}")
AGENT = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,31}")
NAME = re.compile(r"(?!t[0-9]+\Z)[a-z0-9][a-z0-9._-]{0,31}")  # hd_valid_name

def field(value, rx):
    return value if isinstance(value, str) and rx.fullmatch(value) else "-"

def inactive(why):
    print("herdr-delegate: inactive (%s)" % why)
    sys.exit(1)

def reject(constant):
    raise ValueError(constant)

try:
    ran = subprocess.run([sys.argv[1], "ls", "--json"], stdin=subprocess.DEVNULL,
                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
except OSError:
    inactive("hc ls failed")
if ran.returncode != 0:
    inactive("hc ls failed")
# One rule: the bytes are strict UTF-8 JSON. json refuses a raw NUL anywhere; NaN and Infinity,
# which it would take, are rejected too.
try:
    data = json.loads(ran.stdout.decode("utf-8"), parse_constant=reject)
except Exception:
    data = None
terms = data.get("terminals") if isinstance(data, dict) else data
if not isinstance(terms, list):
    inactive("hc ls --json output is not a terminal list")

n = 0
for t in terms:
    if not isinstance(t, dict) or t.get("parent") != me or t.get("state") != "live":
        continue
    addr, turn, status = t.get("address"), t.get("turn"), t.get("status")
    if not isinstance(addr, str) or not ADDR.fullmatch(addr) or addr == me:
        continue
    if status not in ("done", "idle") or type(turn) is not int or turn < 1:
        continue
    n += 1
    print("\t".join([addr, field(t.get("agent"), AGENT), field(t.get("name"), NAME), status]))
print(f"finished-children: {n}")
' "$HC_BIN"
  finish "$?"
fi

if ! LS_OUT="$("$HC_BIN" ls --json 2>/dev/null)"; then
  echo "herdr-delegate: inactive (hc ls failed)"
  finish "$HD_EXIT_REFUSED"
fi

echo "herdr-delegate: active (hc: $HC_BIN; self: $HC_TERMINAL_ID)"
hooks_line
printf '%s' "$LS_OUT" | python3 -I -c "$HD_PY_SHOWN"'
import json, os, re, subprocess, sys

hc, cwd, show_all = sys.argv[1], os.path.realpath(sys.argv[2]), sys.argv[3] == "1"
me = os.environ.get("HC_TERMINAL_ID") or ""
ADDR = re.compile(r"[A-Za-z0-9][A-Za-z0-9_./:-]*")

def text(v):
    if v is None or v == "":
        return "-"
    return re.sub(r"\s+", "_", shown(v)) or "-"

def status_of(d):
    st = d.get("status")
    return st.get("state") if isinstance(st, dict) else st

def app_of(d):
    st = d.get("status")
    fg = d.get("foreground") if isinstance(d.get("foreground"), dict) else {}
    app = st.get("app") if isinstance(st, dict) else None
    return app or d.get("agent") or fg.get("name")

try:
    data = json.load(sys.stdin)
except Exception:
    print("hc-detect: hc ls --json output is not JSON", file=sys.stderr)
    sys.exit(0)
terms = data.get("terminals") if isinstance(data, dict) else data
if not isinstance(terms, list):
    terms = []

print("address\tagent\tstatus\tcwd-match\tcwd")
n = 0
for t in terms:
    if not isinstance(t, dict):
        continue
    addr = str(t.get("address") or "")
    if not ADDR.fullmatch(addr) or (me and addr == me):
        continue
    if t.get("state") not in (None, "live"):
        continue
    info = {}
    # No hc get for a child (see the header). Only a missing, null or empty
    # parent means "no parent": a value of another type counts as a child too.
    if t.get("parent") in (None, ""):
        try:
            p = subprocess.run([hc, "get", "--json", addr], capture_output=True,
                               text=True, timeout=10, stdin=subprocess.DEVNULL)
            if p.returncode == 0:
                got = json.loads(p.stdout)
                if isinstance(got, dict):
                    info = got
        except Exception:
            info = {}
    if info.get("state") not in (None, "live"):
        continue
    fg = info.get("foreground") if isinstance(info.get("foreground"), dict) else {}
    tcwd = fg.get("cwd") or info.get("cwd") or t.get("cwd")
    match = bool(tcwd) and os.path.realpath(str(tcwd)) == cwd
    if not (match or show_all):
        continue
    n += 1
    print("\t".join([addr, text(app_of(info) or app_of(t)),
                     text(status_of(info) or status_of(t)),
                     "yes" if match else "no", text(tcwd)]))
print(f"candidates: {n}")
' "$HC_BIN" "$CWD" "$ALL"
finish "$HD_EXIT_OK"
