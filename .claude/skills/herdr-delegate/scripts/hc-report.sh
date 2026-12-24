#!/bin/bash
# hc-report.sh --token TOKEN <result-file> <summary>
#
# The ONLY report path for a delegated child (Codex, agy, claude-code): sends
# one line "[herdr-delegate report] <result-file> - <summary>" with `hc send`
# (never --force) to the report target that hc-dispatch.sh / hc-launch.sh fixed
# at dispatch time. The fixed prefix means the text never starts with "/" (no
# slash command in the receiving session) and marks it as a child report.
#
# The target is NOT taken from the command line or the environment: the
# dispatcher wrote it into <state dir>/herdr-delegate/report-<TOKEN> (mode 0600,
# created with O_EXCL, never through a link), and this script reads it from
# there. <state dir> comes from .claude/hooks/scripts/omcustom-state-dir.sh
# (OMCUSTOM_STATE_DIR overrides). A missing, foreign-owned, group/other
# readable, linked or malformed mapping file is refused.
#
# Validation:
#   TOKEN        exactly 32 lowercase hex characters
#   result-file  absolute path, at most 1024 characters
#   summary      1-300 characters
#   both         no control character (C0, DEL, C1, newline), no U+2028/U+2029,
#                no zero-width or bidi control character
#
# agy gets no stored grant for this script and the watcher never answers its
# command dialog: in agy a person approves each report call.
# The fixed target protects against agy choosing a target through that call; it does not
# protect against a child that already has a shell or can write files as this
# user (it could plant a mapping or set OMCUSTOM_STATE_DIR/HC). Verifying the
# result files (R020) stays the safeguard.
#
# hc send refused because the target is blocked (exit 9, empty stdout, one
# JSON object with error.kind "blocked" on stderr): exit 1 with a fixed
# "target blocked, nothing typed" message. Never retried, never --force.
#
# Exit codes: 0 sent; 1 refused (no valid mapping) or hc send failed;
#             2 usage or invalid argument, hc/python3 missing;
#             8 disabled (OMCUSTOM_HERDR_ORCHESTRATION=off).
# Env: HC (hc binary; tests point it at a stub), OMCUSTOM_STATE_DIR,
#      OMCUSTOM_HERDR_ORCHESTRATION.
set -u

# shellcheck source-path=SCRIPTDIR
# Builtins only up to here: hc-lib.sh rebuilds PATH first (#2119).
case "${BASH_SOURCE[0]}" in */*) HERE="${BASH_SOURCE[0]%/*}/" ;; *) HERE=./ ;; esac
HERE="$(CDPATH='' cd -- "$HERE" && pwd)" || exit 2
# shellcheck source=hc-lib.sh
. "$HERE/hc-lib.sh" || exit 2

usage() {
  echo "usage: hc-report.sh --token TOKEN <result-file> <summary>" >&2
  exit "$HD_EXIT_USAGE"
}

if hd_disabled; then
  echo "hc-report: herdr orchestration is disabled (OMCUSTOM_HERDR_ORCHESTRATION=off); nothing sent" >&2
  exit "$HD_EXIT_DISABLED"
fi

[ $# -eq 4 ] && [ "$1" = --token ] || usage
TOKEN="$2"
RESULT="$3"
SUMMARY="$4"

case "$TOKEN" in
  *[!0-9a-f]*) echo "hc-report: invalid token" >&2; usage ;;
esac
[ "${#TOKEN}" -eq 32 ] || { echo "hc-report: invalid token" >&2; usage; }
hd_require_python || { echo "hc-report: python3 not found: $HD_PYTHON_WHY" >&2; exit "$HD_EXIT_USAGE"; }

if ! WHY="$(python3 -I -c '
import sys
CTRL = {*range(0, 32), 127, *range(128, 160), 0x2028, 0x2029, 0x061C, 0xFEFF,
        *range(0x200B, 0x2010), *range(0x2060, 0x2065), *range(0x202A, 0x202F),
        *range(0x2066, 0x206A)}
def bad(s):
    return any(ord(c) in CTRL for c in s)
result, summary = sys.argv[1], sys.argv[2]
try:
    result.encode("utf-8"); summary.encode("utf-8")
except UnicodeEncodeError:
    print("arguments are not valid UTF-8"); sys.exit(1)
if not result.startswith("/") or len(result) > 1024 or bad(result):
    print("result file must be an absolute path (<= 1024 characters, no control, separator, zero-width or bidi characters)"); sys.exit(1)
if not 1 <= len(summary) <= 300 or bad(summary):
    print("summary must be 1-300 characters without control, separator, zero-width or bidi characters"); sys.exit(1)
' "$RESULT" "$SUMMARY" 2>&1)"; then
  echo "hc-report: ${WHY:-invalid arguments}" >&2
  usage
fi

if ! DIR="$(hd_report_dir)"; then
  echo "hc-report: the per-user state directory is unavailable or unsafe; nothing sent" >&2
  exit "$HD_EXIT_REFUSED"
fi

if ! TARGET="$(python3 -I -c '
import os, re, stat, sys
p = os.path.join(sys.argv[1], "report-" + sys.argv[2])
try:
    st = os.lstat(p)
except OSError:
    sys.exit(1)
if not stat.S_ISREG(st.st_mode) or st.st_uid != os.getuid() or st.st_mode & 0o077 or st.st_size > 256:
    sys.exit(1)
fd = os.open(p, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
with os.fdopen(fd, "rb") as fh:
    data = fh.read(257).decode("ascii", "strict")
lines = data.split("\n")
if len(lines) != 2 or lines[1] != "" or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_./:-]{0,63}", lines[0]):
    sys.exit(1)
print(lines[0])
' "$DIR" "$TOKEN" 2>/dev/null)"; then
  echo "hc-report: no valid report target for this token (not dispatched by herdr-delegate, or the mapping file is unsafe); nothing sent" >&2
  exit "$HD_EXIT_REFUSED"
fi
hd_valid_terminal "$TARGET" || { echo "hc-report: invalid report target; nothing sent" >&2; exit "$HD_EXIT_REFUSED"; }

hd_resolve_hc || { echo "hc-report: herdr CLI not found (HC, hc on PATH, ~/.local/bin/herdr-core)$HD_HC_WHY" >&2; exit "$HD_EXIT_USAGE"; }

# ONE send, never retried, never forced. hc's stdout and stderr are captured
# separately (argv list, no shell) so a refusal can be told apart (#2077):
# only exit 9 with an empty stdout (zero bytes; whitespace is not empty) and a stderr that is one JSON object with
# .error.kind == "blocked" (hc 0.1.23, measured: nothing was typed) prints the
# "blocked" diagnostic. Every other failure keeps "it may have arrived". hc's
# raw stderr is never printed; on success its stdout is passed through.
python3 -I -c '
import json, subprocess, sys
hc, target, payload = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    p = subprocess.run([hc, "send", target, payload], stdin=subprocess.DEVNULL, capture_output=True)
except OSError:
    print("hc-report: hc send could not be started; nothing sent. Do not resend: the dispatcher checks the result file.", file=sys.stderr)
    sys.exit(1)
if p.returncode == 0:
    sys.stdout.buffer.write(p.stdout)
    sys.exit(0)
blocked = False
if p.returncode == 9 and p.stdout == b"":
    try:
        def pairs(kv):
            keys = [k for k, _ in kv]
            if len(keys) != len(set(keys)):
                raise ValueError("duplicate key")
            return dict(kv)
        def no_const(c):
            raise ValueError("non-standard number " + c)
        err = json.loads(p.stderr.decode("utf-8", "strict"), object_pairs_hook=pairs, parse_constant=no_const)
    except Exception:
        err = None
    blocked = (isinstance(err, dict) and isinstance(err.get("error"), dict)
               and err["error"].get("kind") == "blocked")
if blocked:
    print("hc-report: the report target is blocked (a dialog or question is open there); hc typed nothing. Do not resend and do not force it: the dispatcher checks the result file when it resumes. Stop here.", file=sys.stderr)
else:
    print("hc-report: hc send failed (exit %d); do not resend blindly (it may have arrived). The dispatcher checks the result file." % p.returncode, file=sys.stderr)
sys.exit(1)
' "$HC_BIN" "$TARGET" "[herdr-delegate report] $RESULT - $SUMMARY"
SEND_RC=$?
if [ "$SEND_RC" -ne 0 ]; then
  exit "$HD_EXIT_REFUSED"
fi
exit "$HD_EXIT_OK"
