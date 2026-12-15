r"""Classify an Antigravity (agy) permission dialog read from `hc read --lines 0`.

Part of the herdr-delegate OPT-IN agy auto-allow (OMCUSTOM_HERDR_AGY_AUTOALLOW=1).
Usage: python3 -I agy-dialog.py [--persist] --cwd ROOT < screen
       python3 -I agy-dialog.py --signature < screen   (prints `sig <sha256>`)

Only TOOL dialogs are ever answered. Command dialogs ("Requesting permission
for: <cmd>" ... "Run this command?") - read-only commands and this skill's own
hc-report.sh call alike - are always refused, so a person decides. Measured on
hc 0.1.23: `hc read` strips trailing spaces and does not pad lines to the
screen width, so a command padded with spaces and cut at the edge looks exactly
like a complete command; no screen check can tell them apart.

  --persist   allow option 3 (persist `tool:<name>`) only when option 3 is
              exactly "Yes, and always allow 'tool:<name>' (Persist to
              settings.json)"; otherwise option 1 (the caller passes it only
              with OMCUSTOM_HERDR_AGY_PERSIST=1)
  --cwd ROOT  required: the delegation cwd; ROOT must be an existing
              absolute directory, and ROOT equal to /, $HOME or an ancestor of
              $HOME refuses every answer (so does an empty, relative or
              nonexistent ROOT). Without --cwd every screen is refused (fail
              closed); only --signature runs without it

Prints exactly one line:
  answer <option> tool <name>   the caller checks <name> against its allowlist
  reject <reason>               anything else; the caller must not press keys

Screen layout it accepts (fails closed on anything else). Lines are separated
by "\n" only ("\r\n" counts as "\n"); a screen holding any other character
that str.splitlines() treats as a line break (a lone "\r", VT, FF, FS, GS, RS,
NEL U+0085, U+2028, U+2029) is refused. The dialog must be the LAST thing on
the screen: after its box only blank or pure border lines may follow, and its
header must be within the last TAIL_LINES lines. The header "Grant requested
permission?" occurs exactly once, the very next line is exactly `tool:<name>`
(the only such line on the screen), then the option block: contiguous lines
`[cursor] N. Yes...|No...`, numbered 1, 2, 3, ... with no blank or other line
in between. The dialog is one box, checked by structure:
  - the raw line right above the header is exactly a top border `╭─...─╮`
    and the raw line right after the last option is exactly a bottom border
    `╰─...─╯` (leading spaces/tabs and trailing ones allowed, no title or
    other text in them);
  - both borders start at the same column (identical leading whitespace) and
    have the same width;
  - every raw line between them (header, tool line, options) starts with that
    same leading whitespace followed by the left side border `│`, i.e. `│` at
    the box's left column, and the rest of the line is only the dialog text
    (no second side border, so a box nested inside another is refused);
  - a right side border `│` is optional, but then every one of those lines
    ends with `│` exactly at the box's right column (hc read keeps such a
    character; it only strips trailing spaces), else none may end with `│`.
So the box holds nothing but the header, the tool line and the options. Not
checked: whether an inner line without a right border runs past the box's
right column (the fixture layout this follows has a box narrower than its
text; the real agy box width is not measured). A screen that also carries
command dialog markers is refused; the markers are searched case-insensitively
on a copy of the whole screen without whitespace (NBSP and line breaks
included), format (Cf) characters, box-drawing characters and "|", so a marker
split across lines or broken up by such characters still counts. Option
numbers are ASCII 1-9. Option 1 must be exactly "Yes" (the
one-time option) under a visible cursor marker, and no other option may be
marked. The dialog text follows the issue #2065 proposal and the test
fixtures (agy 2026-12-14; no raw agy screen was recorded): side border `│`
on the inner lines, no right border. Re-measure after agy updates.
"""
import hashlib
import os
import pwd
import re
import sys
import unicodedata

BORDER = " \t│┃║|"
BORDER_ONLY = set(" \t─━═│┃║|╭╮╰╯┌┐└┘╔╗╚╝+-")
# group 1: leading whitespace (the box's left column), group 2: the border.
BOX_TOP_RE = re.compile(r"([ \t]*)(╭─+╮)[ \t]*")
BOX_BOTTOM_RE = re.compile(r"([ \t]*)(╰─+╯)[ \t]*")
SIDE = "│"
# Characters str.splitlines() splits on besides "\n" (checked after "\r\n"
# has become "\n", so a remaining "\r" is a lone carriage return).
OTHER_LINE_BREAKS = "\r\x0b\x0c\x1c\x1d\x1e\x85  "
MARKS = "›❯>▶●*→"
TAIL_LINES = 14
ONE_TIME = "Yes"
# ASCII digits only: \d and int() would also accept "１." or "١.".
OPTION_RE = re.compile(r"([1-9])[.)]\s*((?:Yes|No).*)")
# Command dialog markers, matched case-insensitively on a squeezed copy of the
# whole screen (see squeeze()), so a marker split across lines or with
# NBSP / zero-width characters or box borders inside is still found.
COMMAND_MARKERS = ("requestingpermissionfor:", "runthiscommand?")
BOX_DRAWING = range(0x2500, 0x2580)
PERSIST_OPTION = "Yes, and always allow 'tool:{name}' (Persist to settings.json)"


def squeeze(text):
    """text without whitespace (incl. NBSP and line breaks), format (Cf)
    characters, box-drawing characters and "|", case-folded."""
    return "".join(
        ch
        for ch in text
        if not ch.isspace()
        and ch != "|"
        and ord(ch) not in BOX_DRAWING
        and unicodedata.category(ch) != "Cf"
    ).casefold()


def out(kind, value):
    print(f"{kind} {value}")
    sys.exit(0)


def option_block(lines, start):
    """Options from lines[start:] while each line is an option line; then the
    rest of the screen must be blank or pure border.

    Returns (opts, end, reason); end is the index of the first line after
    the option block.
    """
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
        return None, i, "no option block right after the dialog text"
    if [o[0] for o in opts] != list(range(1, len(opts) + 1)):
        return None, i, "options are not numbered 1, 2, 3, ... contiguously"
    if any(ln and not set(ln) <= BORDER_ONLY for ln in lines[i:]):
        return None, i, "text after the option block (the dialog is not the last thing on the screen)"
    return opts, i, None


def box_border(raw, index, pattern):
    """The match of `pattern` on raw[index], or None if there is no such line.

    Raw lines are used because stripping side borders would make a top
    border indistinguishable from other box-drawing-only lines.
    """
    if not 0 <= index < len(raw):
        return None
    return pattern.fullmatch(raw[index])


def box_reason(raw, lines, top, bottom):
    """None if raw[top..bottom] is one box around lines[top+1:bottom].

    Both borders must exist (the caller checked them), start at the same
    column and have the same width; every line between them must carry the
    left side border at that column and, optionally, a right side border
    at the box's right column on every line.
    """
    top_m = box_border(raw, top, BOX_TOP_RE)
    bottom_m = box_border(raw, bottom, BOX_BOTTOM_RE)
    indent, width = top_m.group(1), len(top_m.group(2))
    if (bottom_m.group(1), len(bottom_m.group(2))) != (indent, width):
        return "the top and bottom borders differ in column or width (they are not one box)"
    left = indent + SIDE
    right_col = len(indent) + width
    with_right = 0
    for i in range(top + 1, bottom):
        ln = raw[i]
        if not ln.startswith(left):
            return "a dialog line does not start with the side border │ at the box's left column (it is not inside the box)"
        rest = ln[len(left):].rstrip(" \t")
        if rest.endswith(SIDE):
            if len(left) + len(rest) != right_col:
                return "a dialog line ends with │ that is not at the box's right column"
            rest = rest[:-1]
            with_right += 1
        if rest.strip(" \t") != lines[i]:
            return "a dialog line holds more than the box's side borders and its text (a box nested inside another?)"
    if with_right not in (0, bottom - top - 1):
        return "only some dialog lines end with the box's right border"
    return None


def one_time_reason(opts):
    """None if option 1 is exactly the one-time Yes under the cursor, else a reason."""
    if opts[0][2] != ONE_TIME:
        return f"option 1 is not exactly {ONE_TIME!r} (the one-time option)"
    if not opts[0][1]:
        return "cursor is not visibly on option 1"
    if any(o[1] for o in opts[1:]):
        return "cursor is not on option 1"
    return None


def persist_matches(opts, name):
    """True if option 3 is exactly the persist option for tool `name`."""
    return len(opts) >= 3 and opts[2][2] == PERSIST_OPTION.format(name=name)


def only_index(lines, pred):
    hits = [i for i, ln in enumerate(lines) if pred(ln)]
    return hits[0] if len(hits) == 1 else None


def classify_tool(text, lines):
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
            out("reject", "usage: agy-dialog.py [--persist] --cwd D | --signature")
    if cwd is None:
        out("reject", "no --cwd (the delegation cwd) was given; nothing is auto-approved")
    if not (cwd and os.path.isabs(cwd) and os.path.isdir(cwd)):
        out("reject", "the delegation cwd is not an existing absolute directory; nothing is auto-approved")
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
    text = text.replace("\r\n", "\n")
    if any(c in text for c in OTHER_LINE_BREAKS):
        out("reject", "the screen contains a line break other than \\n or \\r\\n (\\r, VT, FF, FS, GS, RS, U+0085, U+2028 or U+2029)")
    squeezed = squeeze(text)
    if any(m in squeezed for m in COMMAND_MARKERS):
        out("reject", "command dialogs are never auto-answered (hc read cannot show whether the command was cut); a person decides")
    if "Grant requested permission?" not in text:
        out("reject", "not a recognized agy permission dialog")
    raw = text.split("\n")
    lines = [ln.strip(BORDER) for ln in raw]
    while lines and (not lines[-1] or set(lines[-1]) <= BORDER_ONLY):
        lines.pop()
    name, head, first_opt = classify_tool(text, lines)
    if head < len(lines) - TAIL_LINES:
        out("reject", "the dialog is not at the bottom of the screen")
    if box_border(raw, head - 1, BOX_TOP_RE) is None:
        out("reject", "the line above 'Grant requested permission?' is not the top border of its box")
    opts, end, why = option_block(lines, first_opt)
    if why:
        out("reject", why)
    if box_border(raw, end, BOX_BOTTOM_RE) is None:
        out("reject", "the box does not close right after the option block")
    why = box_reason(raw, lines, head - 1, end)
    if why:
        out("reject", why)
    why = one_time_reason(opts)
    if why:
        out("reject", why)
    option = 3 if persist and persist_matches(opts, name) else 1
    out(f"answer {option} tool", name)


if __name__ == "__main__":
    main()
