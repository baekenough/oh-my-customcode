#!/usr/bin/env bash
# agy-allow.sh [--check] [--list-tools] [<tool-name>...]
#
# OPT-IN part of herdr-delegate (off by default). Ensures the Antigravity CLI
# (agy) allow-list `permissions.allow` in its settings.json grants agy's
# routine internal tools, so delegated agy work does not stall on
# "Grant requested permission?".
#
# Entries it adds (nothing else, ever):
#   custom(tool:<name>)            for update_steps, manage_task, ask_question
#                                  and each <tool-name> argument (explicit
#                                  opt-in; search_web = external access and
#                                  invoke_subagent = spawns agents are NOT
#                                  defaults: pass them only on the user's
#                                  explicit decision)
#   command(<path of hc-report.sh>)  the physical absolute path of THIS skill's
#                                  report wrapper, so agy can report back.
#                                  The wrapper only sends one validated line to
#                                  the target fixed at dispatch time. No herdr-core
#                                  or hc grant and no other command prefix is added.
#
# Modes:
#   (default)     add the missing entries. Requires OMCUSTOM_HERDR_AGY_AUTOALLOW=1
#                 (else exit 2). Refuses to write while agy runs (`pgrep -x agy`;
#                 if pgrep is missing it assumes agy runs): warning, exit 3.
#                 Idempotent; only appends, never removes or reorders entries.
#                 Before the first write it creates <settings>.bak-herdr-delegate
#                 (O_CREAT|O_EXCL|O_NOFOLLOW, mode 600) once; an existing name
#                 (file or link) is never overwritten or followed. Atomic
#                 replace, indent 2, mode 600. Prints only what it added.
#   --check       read-only: prints missing entries (exit 1 if any) and a WARNING
#                 for each broad grant left over from older setups
#                 (command(<...>/herdr-core) or command(<...>/hc)). Also says which
#                 tool grants the most recent agy start loaded (cli.log).
#   --list-tools  prints the tool names (defaults + args), one per line; used
#                 by agy-answer.sh so both use the same allowlist.
#
# The settings file must be a regular file (not a symbolic link) whose real
# path is under the real path of $HOME/.gemini/; anything else is refused.
#
# Known agy behavior (issue #2065, measured 2026-12-14): a running agy does
# not re-read settings.json, and each time it persists a grant it rewrites the
# file from memory, dropping custom(...) entries it never loaded. Its own
# "Persist to settings.json" choice does not save custom(...) grants. So run
# this while agy is NOT running, then start agy; re-check with --check after
# an agy session that persisted grants.
#
# Exit codes: 0 ok (or nothing missing with --check), 1 missing (--check),
#             2 error, refused path or opt-in missing, 3 skipped because agy runs.
# Env: AGY_SETTINGS (settings path, must stay under $HOME/.gemini/), AGY_LOG
#      (agy cli.log), OMCUSTOM_HERDR_AGY_AUTOALLOW, HERDR_DELEGATE_AGY_PROCESS
#      (process name for pgrep -x, default agy).
set -u

# shellcheck source-path=SCRIPTDIR
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=hc-lib.sh
. "$HERE/hc-lib.sh"

DEFAULT_TOOLS=(update_steps manage_task ask_question)
SETTINGS="${AGY_SETTINGS:-$HOME/.gemini/antigravity-cli/settings.json}"
AGY_LOG_PATH="${AGY_LOG:-$HOME/.gemini/antigravity-cli/cli.log}"
AGY_PROC="${HERDR_DELEGATE_AGY_PROCESS:-agy}"

MODE=add
TOOLS=("${DEFAULT_TOOLS[@]}")
while [ $# -gt 0 ]; do
  case "$1" in
    --check) MODE=check; shift ;;
    --list-tools) MODE=list; shift ;;
    -h|--help) sed -n '2,52p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "agy-allow: unknown option $1" >&2; exit 2 ;;
    *)
      case "$1" in
        *[!A-Za-z0-9_.-]*) echo "agy-allow: invalid tool name: $1" >&2; exit 2 ;;
      esac
      TOOLS+=("$1"); shift ;;
  esac
done

if [ "$MODE" = list ]; then
  printf '%s\n' "${TOOLS[@]}" | awk '!seen[$0]++'
  exit 0
fi

hd_require_python || { echo "agy-allow: python3 not found" >&2; exit 2; }
if ! REPORT="$(hd_report_script)"; then
  echo "agy-allow: this skill's hc-report.sh is missing or its path has unsupported characters" >&2
  exit 2
fi

if [ "$MODE" = add ]; then
  if ! hd_agy_autoallow_on; then
    echo "agy-allow: the agy auto-allow is opt-in; set OMCUSTOM_HERDR_AGY_AUTOALLOW=1 to write $SETTINGS (--check is read-only)" >&2
    exit 2
  fi
fi

# Path checks (both modes): a regular file, not a link, under $HOME/.gemini/.
if ! WHY="$(python3 -I -c '
import os, stat, sys
path, home = sys.argv[1], sys.argv[2]
try:
    st = os.lstat(path)
except OSError:
    print(f"settings file not found: {path}"); sys.exit(1)
if stat.S_ISLNK(st.st_mode):
    print(f"refusing: settings file is a symbolic link: {path}"); sys.exit(1)
if not stat.S_ISREG(st.st_mode):
    print(f"refusing: settings file is not a regular file: {path}"); sys.exit(1)
root = os.path.realpath(os.path.join(home, ".gemini"))
real = os.path.realpath(path)
if not real.startswith(root + os.sep):
    print(f"refusing: settings file is not under {root}{os.sep} (real path {real})"); sys.exit(1)
' "$SETTINGS" "$HOME" 2>&1)"; then
  echo "agy-allow: $WHY" >&2
  exit 2
fi

if [ "$MODE" = add ]; then
  if ! command -v pgrep >/dev/null 2>&1; then
    echo "agy-allow: WARNING pgrep not found; cannot tell whether agy runs, so nothing was written" >&2
    exit 3
  fi
  if pgrep -x "$AGY_PROC" >/dev/null 2>&1; then
    echo "agy-allow: WARNING agy is running; it rewrites settings.json from memory and would drop the entries. Nothing written: quit agy, run this again, then start agy." >&2
    exit 3
  fi
fi

python3 -I - "$MODE" "$SETTINGS" "$AGY_LOG_PATH" "$REPORT" "${TOOLS[@]}" <<'PY'
import json, os, re, stat, sys, tempfile

mode, path, log_path, report = sys.argv[1:5]
tools = list(dict.fromkeys(sys.argv[5:]))
wanted = [f"custom(tool:{t})" for t in tools] + [f"command({report})"]

try:
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    with os.fdopen(fd, "rb") as fh:
        raw_bytes = fh.read()
    raw = raw_bytes.decode("utf-8")
    data = json.loads(raw)
except Exception as exc:
    print(f"agy-allow: cannot read or parse {path}: {type(exc).__name__}", file=sys.stderr)
    sys.exit(2)
if not isinstance(data, dict):
    print("agy-allow: settings root is not an object", file=sys.stderr)
    sys.exit(2)
perms = data.get("permissions")
if perms is None:
    perms = data["permissions"] = {}
if not isinstance(perms, dict):
    print("agy-allow: 'permissions' is not an object", file=sys.stderr)
    sys.exit(2)
allow = perms.get("allow")
if allow is None:
    allow = perms["allow"] = []
if not isinstance(allow, list):
    print("agy-allow: 'permissions.allow' is not a list", file=sys.stderr)
    sys.exit(2)

missing = [w for w in wanted if w not in allow]

if mode == "check":
    for w in missing:
        print(f"agy-allow: missing {w}")
    if not missing:
        print(f"agy-allow: all {len(wanted)} entries present")
    for e in allow:
        if isinstance(e, str) and re.fullmatch(r"command\((?:.*/)?(?:herdr-core|hc)\)", e):
            print(f"agy-allow: WARNING broad grant {e} lets agy run any hc subcommand without asking; remove it while agy is not running")
    loaded = None
    try:
        with open(log_path, encoding="utf-8", errors="replace") as fh:
            for line in fh:
                if "CLI settings initialized: permissions=" in line:
                    loaded = line
    except OSError:
        pass
    if loaded is None:
        print("agy-allow: last agy start: no startup line found (unknown)")
    else:
        got = [w for w in wanted if w.startswith("custom(") and w in loaded]
        print("agy-allow: last agy start loaded tool grants: " + (" ".join(got) if got else "none"))
    sys.exit(1 if missing else 0)

if not missing:
    sys.exit(0)

backup = f"{path}.bak-herdr-delegate"
try:
    bfd = os.open(backup, os.O_CREAT | os.O_EXCL | os.O_WRONLY | getattr(os, "O_NOFOLLOW", 0), 0o600)
except FileExistsError:
    bfd = None  # a backup (or anything else by that name) exists: never overwrite or follow it
if bfd is not None:
    with os.fdopen(bfd, "wb") as fh:
        fh.write(raw_bytes)
    print(f"agy-allow: backup {backup}")
allow.extend(missing)
text = json.dumps(data, indent=2, ensure_ascii=False)
if raw.endswith("\n"):
    text += "\n"
d = os.path.dirname(os.path.abspath(path))
fd, tmp = tempfile.mkstemp(prefix=".settings.", dir=d)
try:
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        fh.write(text)
    os.chmod(tmp, 0o600)
    if stat.S_ISLNK(os.lstat(path).st_mode):
        raise RuntimeError("settings file became a symbolic link")
    os.replace(tmp, path)
except BaseException:
    try:
        os.unlink(tmp)
    except OSError:
        pass
    raise
for w in missing:
    print(f"agy-allow: added {w}")
PY
