#!/usr/bin/env bash
# hc-detect.sh [--cwd DIR] [--all] [--codex]
#
# Reports whether herdr orchestration is active for this session and lists
# the candidate terminals: live terminals other than this session's own whose
# working directory equals DIR (--cwd DIR; DIR defaults to the current
# directory; every terminal with --all). Read-only: calls only `hc ls --json` and `hc get --json <t>`.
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
# The cwd of a terminal is its foreground program's cwd (`hc get`
# .foreground.cwd), else the terminal's .cwd.
#
# --codex: also print the read-only codex pre-check for DIR (the current
#   directory when --cwd is not given; hc-lib.sh
#   hd_codex_check, the same check hc-launch.sh runs before a codex
#   launch): one stdout line "hc-detect: codex pre-check (read-only):
#   trusted=... sandbox_mode=... network_access=... approval_policy=...
#   approvals_reviewer=..." plus WARNING lines on stderr. Printed last, also
#   when inactive (not when disabled or python3 is missing); python older
#   than 3.11 falls back as hd_codex_python says (never uv; only vetted interpreters outside the cwd). Never writes a
#   config and does not change the exit code. Reads CODEX_HOME (default ~/.codex).
#
# Exit codes: 0 active, 1 inactive (not inside herdr, hc or python3 missing,
#             hc ls failed), 2 usage error, 8 disabled (OMCUSTOM_HERDR_ORCHESTRATION=off).
# Env: HC (hc binary; tests point it at a stub), OMCUSTOM_HERDR_ORCHESTRATION.
set -u

# shellcheck source-path=SCRIPTDIR
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=hc-lib.sh
. "$HERE/hc-lib.sh"

usage() {
  echo "usage: hc-detect.sh [--cwd DIR] [--all] [--codex]   (DIR defaults to the current directory)" >&2
  exit "$HD_EXIT_USAGE"
}

CWD=""
ALL=0
CODEX=0
while [ $# -gt 0 ]; do
  case "$1" in
    --cwd) [ $# -ge 2 ] || usage; CWD="$2"; shift 2 ;;
    --all) ALL=1; shift ;;
    --codex) CODEX=1; shift ;;
    -h|--help) usage ;;
    *) echo "hc-detect: unknown argument $1" >&2; usage ;;
  esac
done
if [ -z "$CWD" ]; then
  CWD="$(pwd -P)"
elif [ ! -d "$CWD" ]; then
  echo "hc-detect: --cwd is not a directory: $CWD" >&2
  usage
fi

if hd_disabled; then
  echo "herdr-delegate: disabled (OMCUSTOM_HERDR_ORCHESTRATION=off)"
  exit "$HD_EXIT_DISABLED"
fi

# finish <exit-code>: the --codex summary (when asked and python3 exists), then exit.
finish() {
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
  echo "herdr-delegate: inactive (herdr CLI not found: HC, hc on PATH, ~/.local/bin/herdr-core)"
  finish "$HD_EXIT_REFUSED"
fi
if ! hd_require_python; then
  echo "herdr-delegate: inactive (python3 not found)"
  exit "$HD_EXIT_REFUSED"
fi

if ! LS_OUT="$("$HC_BIN" ls --json 2>/dev/null)"; then
  echo "herdr-delegate: inactive (hc ls failed)"
  finish "$HD_EXIT_REFUSED"
fi

echo "herdr-delegate: active (hc: $HC_BIN; self: $HC_TERMINAL_ID)"
printf '%s' "$LS_OUT" | python3 -I -c '
import json, os, re, subprocess, sys

hc, cwd, show_all = sys.argv[1], os.path.realpath(sys.argv[2]), sys.argv[3] == "1"
me = os.environ.get("HC_TERMINAL_ID") or ""
ADDR = re.compile(r"[A-Za-z0-9][A-Za-z0-9_./:-]*")

def text(v):
    if v is None or v == "":
        return "-"
    v = re.sub(r"[\x00-\x1f\x7f-\x9f]", "", str(v))
    return re.sub(r"\s+", "_", v) or "-"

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
