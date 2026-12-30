#!/bin/bash
# hc-leftovers.sh <absolute folder>
#
# LISTS the orphaned processes whose arguments name <folder>, for example what a
# closed child left running in its scratch folder (#2145). It sends no signal to
# a listed process (only its own ps is ended when it runs past 30 seconds) and
# never calls hc; ending a listed process is a separate decision.
#
# A process is listed only when all of these hold:
#   - this user owns it and its parent is 1. On Linux an orphan under a
#     subreaper keeps another parent and is NOT listed: prctl(2) lets a process
#     read only its own subreaper flag, so such an orphan cannot be told from a
#     live child (from the manual page; not measured).
#   - it is not this script, one of its ancestors or a member of this script's
#     process group (its pipeline).
#   - its argument text names <folder> or something below it as a whole path:
#     the text before is the start, a blank, a quote or one of = : ( , ;
#     and the text after is the end, a slash, a blank, a quote or one of
#     ; : ) , & |. A ".." below <folder> that climbs out of it does not count.
#     On macOS /tmp, /var and /etc also match their /private spelling. A run of
#     slashes in the arguments counts as one (mktemp -d "$TMPDIR/x" prints //).
#   - both ps listings show it once, with the same uid, parent and process group
#     and an elapsed time that did not go back.
# A process that names the folder by a relative path or through a link is not
# found, so no rows is not proof that nothing is left.
# ps joins the arguments with blanks, so a blank inside a path cannot be told
# from one between arguments: "<folder> 2/x" is listed like <folder> itself. A
# ".." that would climb out is read across blanks, and then it is not listed.
# Check each listed command before ending a process.
#
# <folder> is plain data (quotes, blanks, dots, brackets) and need not exist.
# Refused: an empty or relative path, a ".." component, a control character, /,
# $HOME, /tmp, /var/tmp, $TMPDIR and every folder above one of these.
#
# Output (stdout): one "pid<TAB>elapsed<TAB>command" line per process (command
# cut at 200 characters, unprintable characters as code points), then
# "leftovers: N". Nothing on stdout on a failure.
#
# Exit codes: 0 listed (also N = 0), 1 ps or python3 failed, 2 usage error or
#             refused folder, 8 disabled (OMCUSTOM_HERDR_ORCHESTRATION=off).
set -u

# shellcheck source-path=SCRIPTDIR
# Builtins only up to here: hc-lib.sh rebuilds PATH first (#2119).
case "${BASH_SOURCE[0]}" in */*) HERE="${BASH_SOURCE[0]%/*}/" ;; *) HERE=./ ;; esac
HERE="$(CDPATH='' cd -- "$HERE" && pwd)" || exit 2
# shellcheck source=hc-lib.sh
. "$HERE/hc-lib.sh" || exit 2

usage() {
  echo "usage: hc-leftovers.sh <absolute folder>" >&2
  exit "$HD_EXIT_USAGE"
}

if hd_disabled; then
  echo "hc-leftovers: herdr orchestration is disabled (OMCUSTOM_HERDR_ORCHESTRATION=off); nothing listed" >&2
  exit "$HD_EXIT_DISABLED"
fi

[ $# -eq 1 ] && [ -n "$1" ] || usage
case "$1" in -h|--help) usage ;; esac
# No program is taken from the folder a child could write. A broad folder is refused below, and
# protecting it first would refuse python3 too.
if [ -d "$1" ] && ! hd_broad "$1"; then hd_protect "$1"; fi
hd_require_python || { echo "hc-leftovers: python3 not found: $HD_PYTHON_WHY" >&2; exit "$HD_EXIT_REFUSED"; }

python3 -I -c "$HD_PY_SHOWN"'
import os, pwd, re, subprocess, sys

CUT = 200
DARWIN = sys.platform == "darwin"
LEFT = frozenset(" \t\"\x27=:(,;")
END = frozenset(" \t\"\x27;:),&|")

def refuse(why):
    sys.stderr.write("hc-leftovers: refused folder: %s\n" % why)
    sys.exit(2)

def fail(why):
    sys.stderr.write("hc-leftovers: %s\n" % why)
    sys.exit(1)

def public(path):
    """The spelling without /private for the macOS links /tmp, /var and /etc."""
    if DARWIN and re.match(r"/private/(tmp|var|etc)(/|$)", path):
        return path[len("/private"):]
    return path

def forms(path):
    real = os.path.realpath(path)
    return {path, public(path), real, public(real)}

def checked(raw):
    if not raw.startswith("/"):
        refuse("not an absolute path")
    if any(ord(c) < 32 or 127 <= ord(c) < 160 for c in raw):
        refuse("holds a control character")
    parts = [c for c in raw.split("/") if c not in ("", ".")]
    if ".." in parts:
        refuse("holds a .. component")
    folder = "/" + "/".join(parts)
    try:
        home = pwd.getpwuid(os.getuid()).pw_dir
    except KeyError:  # a uid without a passwd entry
        home = ""
    broad = ["/", "/tmp", "/var/tmp"]
    broad += [v for v in (home, os.environ.get("HOME"), os.environ.get("TMPDIR")) if v and v.startswith("/")]
    for one in broad:
        for target in forms(os.path.normpath(one)):
            for mine in forms(folder):
                if target == mine or target.startswith(mine.rstrip("/") + "/"):
                    refuse("too broad: %s is or holds %s" % (shown(folder), shown(one)))
    return folder

def climbs_out(rest):
    """True when the path text that follows the folder leaves it through "..". A blank does not end
    that text, as it may belong to a name; each part counts up to its first blank, which errs
    towards not listing."""
    for i, c in enumerate(rest):
        if c in END and c not in " \t":
            rest = rest[:i]
            break
    depth = 0
    for part in rest.split("/"):
        head = re.split(r"[ \t]", part, maxsplit=1)[0]
        if head == "..":
            depth -= 1
            if depth < 0:
                return True
        elif head not in ("", "."):
            depth += 1
    return False

def names(args, spellings):
    args = re.sub(r"/{2,}", "/", args)
    for path in spellings:
        at = args.find(path)
        while at >= 0:
            end = at + len(path)
            if at == 0 or args[at - 1] in LEFT:
                if end == len(args) or args[end] in END:
                    return True
                if args[end] == "/" and not climbs_out(args[end:]):
                    return True
            at = args.find(path, at + 1)
    return False

def ps(columns):
    env = dict(os.environ, LC_ALL="en_US.UTF-8" if DARWIN else "C.UTF-8")
    argv = ["ps", "-A", "-ww"]
    for column in columns:
        argv += ["-o", column + "="]
    try:
        ran = subprocess.run(argv, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                             stderr=subprocess.DEVNULL, env=env, timeout=30)
    except Exception:
        fail("ps failed")
    if ran.returncode != 0:
        fail("ps failed")
    return ran.stdout.decode("utf-8", "surrogateescape").split("\n")

folder = checked(sys.argv[1])
spellings = {folder}
if DARWIN:
    short = public(folder)
    if re.match(r"/(tmp|var|etc)/", short):
        spellings = {short, "/private" + short}

NUMBERS = ["uid", "pid", "ppid", "pgid", "etime"]
# A row in the form ps prints it: four numbers, [[dd-]hh:]mm:ss (minutes and seconds up to 59, hours
# up to 23 after days), then the arguments when asked for.
ROW = re.compile(r" *([0-9]+) +([0-9]+) +([0-9]+) +([0-9]+) +"
                 r"((?:(?:[0-9]+-(?:[01][0-9]|2[0-3])|[0-9]{2}):)?[0-5][0-9]:[0-5][0-9])(?: (.*))?")

def listing(columns):
    """pid -> every row printed for it: (uid, ppid, pgid, elapsed, arguments)."""
    found = {}
    for line in ps(columns):
        m = ROW.fullmatch(line)
        # Without args asked for there are five columns: a row with a sixth is not one.
        if m and ("args" in columns or not (m.group(6) or "").strip()):
            uid, pid, ppid, pgid, elapsed, args = m.groups()
            found.setdefault(int(pid), []).append((int(uid), int(ppid), int(pgid), elapsed, args or ""))
    return found

def seconds(elapsed):
    parts = [int(v) for v in re.split("[-:]", elapsed)]
    return sum(v * unit for v, unit in zip(reversed(parts), (1, 60, 3600, 86400)))

# Two listings: a command with a line break in it can print a made-up row only in the second one,
# where it then stands next to the real row of the same pid or must repeat its numbers.
table = listing(NUMBERS)
if not table:
    fail("ps printed no process")
full = listing(NUMBERS + ["args"])
if not any(row[4].strip() for found in full.values() for row in found):
    fail("ps printed no command")

lineage = {os.getpid()}
todo = [os.getppid()]
while todo:
    pid = todo.pop()
    if pid > 1 and pid not in lineage:
        lineage.add(pid)
        todo.extend(row[1] for row in table.get(pid, []))

me, group = os.getuid(), os.getpgrp()
rows = []
for pid, first in sorted(table.items()):
    second = full.get(pid, [])
    if len(first) != 1 or len(second) != 1:
        continue
    uid, ppid, pgid, elapsed, _ = first[0]
    if uid != me or ppid != 1 or pgid == group or pid <= 1 or pid in lineage:
        continue
    now, args = second[0][3], second[0][4]
    if second[0][:3] != (uid, ppid, pgid) or seconds(now) < seconds(elapsed):
        continue
    if names(args, spellings):
        rows.append("%d\t%s\t%s" % (pid, now, shown(args)[:CUT]))
rows.append("leftovers: %d" % len(rows))
sys.stdout.buffer.write(("\n".join(rows) + "\n").encode("utf-8", "replace"))
' "$1"
