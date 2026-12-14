"""Classify an Antigravity (agy) permission dialog read from `hc read --lines 0`.

Part of the herdr-delegate OPT-IN agy auto-allow (OMCUSTOM_HERDR_AGY_AUTOALLOW=1).
Usage: python3 -I agy-dialog.py [--persist] [--cwd ROOT] < screen
       python3 -I agy-dialog.py --signature < screen   (prints `sig <sha256>`)

Only TOOL dialogs are ever answered. Command dialogs ("Requesting permission
for: <cmd>" ... "Run this command?") - read-only commands and this skill's own
hc-report.sh call alike - are always refused, so a person decides. Measured on
hc 0.1.23: `hc read` strips trailing spaces and does not pad lines to the
screen width, so a command padded with spaces and cut at the edge looks exactly
like a complete command; no screen check can tell them apart.

  --persist   allow option 3 (persist `tool:<name>`) when option 3 names
              exactly that tool (the caller passes it only with
              OMCUSTOM_HERDR_AGY_PERSIST=1)
  --cwd ROOT  the delegation cwd; ROOT equal to /, $HOME or an ancestor of
              $HOME refuses every answer

Prints exactly one line:
  answer <option> tool <name>   the caller checks <name> against its allowlist
  reject <reason>               anything else; the caller must not press keys

Screen layout it accepts (fails closed on anything else). The dialog must be
the LAST thing on the screen: after its option block only blank or pure border
lines may follow, and its header must be within the last TAIL_LINES lines.
The header "Grant requested permission?" occurs exactly once, the very next
line is exactly `tool:<name>` (the only such line on the screen), then the
option block: contiguous lines `[cursor] N. Yes...|No...`, numbered 1, 2, 3,
... with no blank or other line in between. A screen that also carries command
dialog markers is refused. Option 1 must be a plain one-time "Yes" (no
"always", "don't ask", "conversation", "session" or "persist") under a visible
cursor marker, and no other option may be marked. The dialog text follows the
issue #2065 proposal (observed with agy 2026-12-14); re-measure after agy updates.
"""
import hashlib
import os
import pwd
import re
import sys

BORDER = " \t│┃║|"
BORDER_ONLY = set(" \t─━═│┃║|╭╮╰╯┌┐└┘╔╗╚╝+-")
MARKS = "›❯>▶●*→"
TAIL_LINES = 14
ONE_TIME_EXCLUDES = ("always", "don't ask", "do not ask", "conversation", "session", "persist")
OPTION_RE = re.compile(r"(\d)[.)]\s*((?:Yes|No).*)")
COMMAND_MARKERS = ("Requesting permission for:", "Run this command?")


def out(kind, value):
    print(f"{kind} {value}")
    sys.exit(0)


def option_block(lines, start):
    """Options from lines[start:] while each line is an option line; then the
    rest of the screen must be blank or pure border. Returns (opts, reason)."""
    opts = []  # [number, marked, text]
    i = start
    while i < len(lines):
        ln = lines[i]
        marked = ln[:1] in MARKS
        body = ln[1:].strip() if marked else ln
        m = OPTION_RE.fullmatch(body)
        if not m:
            break
        opts.append([int(m.group(1)), marked, m.group(2)])
        i += 1
    if not opts:
        return None, "no option block right after the dialog text"
    if [o[0] for o in opts] != list(range(1, len(opts) + 1)):
        return None, "options are not numbered 1, 2, 3, ... contiguously"
    if any(ln and not set(ln) <= BORDER_ONLY for ln in lines[i:]):
        return None, "text after the option block (the dialog is not the last thing on the screen)"
    return opts, None


def one_time_reason(opts):
    """None if option 1 is a plain one-time Yes under the cursor, else a reason."""
    first = opts[0][2]
    if not first.startswith("Yes") or any(x in first.lower() for x in ONE_TIME_EXCLUDES):
        return "option 1 is not a one-time Yes"
    if not opts[0][1]:
        return "cursor is not visibly on option 1"
    if any(o[1] for o in opts[1:]):
        return "cursor is not on option 1"
    return None


def persist_matches(opts, needle):
    """True if option 3 is the Yes ... (Persist to settings.json) option for needle."""
    if len(opts) < 3:
        return False
    third = opts[2][2]
    return third.startswith("Yes") and "Persist to settings.json" in third and needle in third


def only_index(lines, pred):
    hits = [i for i, ln in enumerate(lines) if pred(ln)]
    return hits[0] if len(hits) == 1 else None


def classify_tool(text, lines, persist):
    if text.count("Grant requested permission?") != 1:
        out("reject", "'Grant requested permission?' is not on the screen exactly once")
    head = only_index(lines, lambda ln: ln == "Grant requested permission?")
    if head is None:
        out("reject", "'Grant requested permission?' is not a line of its own")
    tool_lines = [i for i, ln in enumerate(lines) if re.fullmatch(r"tool:\S*", ln)]
    if tool_lines != [head + 1]:
        out("reject", "the tool:<name> line is not exactly once, right after the header")
    m = re.fullmatch(r"tool:([A-Za-z0-9_.-]+)", lines[head + 1])
    if not m:
        out("reject", "malformed tool:<name> line")
    name = m.group(1)
    return name, head, head + 2


def home_dir():
    home = os.environ.get("HOME") or ""
    if not os.path.isabs(home):
        try:
            home = pwd.getpwuid(os.getuid()).pw_dir
        except KeyError:
            home = "/"
    return os.path.realpath(home)


def parse_args(args):
    persist, cwd = False, None
    i = 0
    while i < len(args):
        if args[i] == "--persist":
            persist = True
            i += 1
        elif args[i] == "--cwd" and i + 1 < len(args):
            cwd = args[i + 1]
            i += 2
        else:
            out("reject", "usage: agy-dialog.py [--persist] [--cwd D] | --signature")
    if cwd and os.path.isabs(cwd) and os.path.isdir(cwd):
        cwd = os.path.realpath(cwd)
        home = home_dir()
        if cwd == "/" or cwd == home or home.startswith(cwd.rstrip("/") + os.sep):
            out("reject", f"the delegation cwd {cwd} is /, $HOME or an ancestor of $HOME; nothing is auto-approved")
    return persist


def main():
    args = sys.argv[1:]
    text = sys.stdin.read()
    if args == ["--signature"]:
        print("sig " + hashlib.sha256(text.encode("utf-8", "replace")).hexdigest())
        return
    persist = parse_args(args)
    if any(m in text for m in COMMAND_MARKERS):
        out("reject", "command dialogs are never auto-answered (hc read cannot show whether the command was cut); a person decides")
    if "Grant requested permission?" not in text:
        out("reject", "not a recognized agy permission dialog")
    lines = [ln.strip(BORDER) for ln in text.splitlines()]
    while lines and (not lines[-1] or set(lines[-1]) <= BORDER_ONLY):
        lines.pop()
    name, head, first_opt = classify_tool(text, lines, persist)
    if head < len(lines) - TAIL_LINES:
        out("reject", "the dialog is not at the bottom of the screen")
    opts, why = option_block(lines, first_opt)
    if why:
        out("reject", why)
    why = one_time_reason(opts)
    if why:
        out("reject", why)
    option = 3 if persist and persist_matches(opts, f"'tool:{name}'") else 1
    out(f"answer {option} tool", name)


if __name__ == "__main__":
    main()
