r"""Classify an Antigravity (agy) permission dialog read from `hc read --lines 0`.

Part of the herdr-delegate OPT-IN agy auto-allow (OMCUSTOM_HERDR_AGY_AUTOALLOW=1).
Usage: python3 -I agy-dialog.py [--persist] [--agy-pid PID] [--agy-bin PATH]
                                --cwd ROOT < screen
       python3 -I agy-dialog.py --signature < screen   (prints `sig <sha256>`)

Only TOOL dialogs are ever answered. Command dialogs ("Requesting permission
for: <cmd>" ... "Run this command?") - read-only commands and this skill's own
hc-report.sh call alike - are always refused, so a person decides. Measured on
hc 0.1.23: `hc read` strips trailing spaces and does not pad lines to the
screen width, so a command padded with spaces and cut at the edge looks exactly
like a complete command; no screen check can tell them apart.

  --persist   press option 3 (persist `tool:<name>`) instead of option 1
              (the caller passes it only with OMCUSTOM_HERDR_AGY_PERSIST=1).
              Boxed layout: only when option 3 is exactly "Yes, and always
              allow 'tool:<name>' (Persist to settings.json)", otherwise
              option 1. Unboxed layout: option 3 must be exactly "Yes, and
              always grant permission for 'tool:<name>' (Persist to
              settings.json)" with or without --persist; any other option 3
              refuses the whole screen
  --agy-pid PID
              the process id of the program running in the terminal (`hc get
              --json` .foreground.pid); its executable is resolved from the
              running process and gates the unboxed layout (see below)
  --agy-bin PATH
              an explicit agy executable (AGY_BIN in agy-answer.sh, a test
              seam). With --agy-pid it must be the same file as the running
              executable; without --agy-pid it is checked instead. Neither
              given: the unboxed layout is refused. The boxed layout uses
              neither
  --cwd ROOT  required: the delegation cwd; ROOT must be an existing
              absolute directory, and ROOT equal to /, $HOME or an ancestor of
              $HOME refuses every answer (so does an empty, relative or
              nonexistent ROOT). Without --cwd every screen is refused (fail
              closed); only --signature runs without it

Prints exactly one line:
  answer <option> tool <name>   the caller checks <name> against its allowlist
  reject <reason>               anything else; the caller must not press keys

Two layouts are accepted, each checked on its own (fails closed on anything
else). Which one applies is decided by where the only `tool:<name>` line
sits: right BEFORE the header -> the unboxed layout below; anywhere else ->
the boxed layout (which then requires it right after the header).

Boxed layout (issue #2065 proposal and fixtures). Lines are separated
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

Unboxed layout (issue #2087: the first real screen, agy 1.5.31 on hc
0.1.23, recorded from the hc-watch.sh summary, which drops blank lines).
The same screen-wide rules apply: line breaks, command dialog markers,
"Grant requested permission?" exactly once, exactly one `tool:<name>` line,
the header within the last TAIL_LINES lines. In addition the whole screen
must hold no C0/C1 control character (U+0000-U+0008, U+000E-U+001F,
U+007F-U+009F; tab is allowed). Then, on the raw lines with trailing
spaces/tabs removed and trailing blank lines dropped, everything at column
0 as recorded (no indent):
  - the raw line two above the header is a horizontal rule: RULE_MIN or
    more `─` and nothing else (its full terminal width is not checked: hc
    read does not pad lines);
  - the line right above the header is exactly `tool:<name>`, so nothing
    stands between the rule and the tool line;
  - the header line is exactly "Grant requested permission?";
  - the next six lines are the options, exactly "> 1. " + option 1 and
    "  N. " + option N for N = 2..6, with the texts of UNBOXED_OPTIONS for
    this <name> (cursor `>` on option 1 only, ASCII numbers, no line in
    between, no seventh option);
  - after them only two non-empty lines remain, in this order: exactly
    "  ↑/↓ Navigate · tab Amend" and a status line "esc to cancel", alone or
    followed by a space and printable text only (str.isprintable(); the
    recorded one ends with the mode and model name); blank lines may stand
    before or between them (the recording cannot show whether the real
    screen has any; a blank line carries no text and changes no key).
Lines above the rule (the recorded `● ManageTask(...) (ctrl+o to expand)` and
`Tool`) may hold any text; they are covered only by the screen-wide rules.
Version gate (checked last, so agy runs only for a screen that matched):
the unboxed layout is answered only when the agy executable
(see --agy-pid / --agy-bin; on macOS the running one is resolved with
libproc proc_pidpath, on Linux /proc/PID/exe, elsewhere refused) is a
regular file owned by root or the current user, not group/world-writable,
in a directory that is not group/world-writable, and not inside the
delegation cwd, and `<executable> --version` exits 0 within
AGY_VERSION_SECONDS (env HERDR_DELEGATE_AGY_VERSION_SECONDS, decimal,
default 5) and prints exactly `<major>.<minor>.<patch>` (ASCII digits, one
optional trailing newline, measured `1.5.32\n` on agy 1.5.32) with
major.minor equal to UNBOXED_VERSION. The version run gets its own session;
on a timeout its process group is killed (SIGKILL) before it is reaped.
Anything else refuses the layout and says so. The version is that of the
file at the executable's path now; an agy upgraded on disk while it runs
reports the new version (not checked).
"""
import ctypes
import hashlib
import os
import pwd
import re
import signal
import stat
import subprocess
import sys
import tempfile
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
HEADER = "Grant requested permission?"
TOOL_NAME_RE = re.compile(r"tool:([A-Za-z0-9_.-]+)")

# Unboxed layout (issue #2087, recorded on agy 1.5.31). Option texts in
# order 1..6; {name} is the tool name of the `tool:<name>` line.
UNBOXED_OPTIONS = (
    "Yes, grant permission",
    "Yes, and always grant permission for 'tool:{name}' in this conversation",
    "Yes, and always grant permission for 'tool:{name}' (Persist to settings.json)",
    "No, deny permission",
    "No, and always deny permission for 'tool:{name}' in this conversation",
    "No, and always deny permission for 'tool:{name}' (Persist to settings.json)",
)
UNBOXED_PERSIST = 3
UNBOXED_CURSOR = "> "
UNBOXED_HINT = "  ↑/↓ Navigate · tab Amend"
UNBOXED_STATUS = "esc to cancel"
RULE_MIN = 10
RULE_RE = re.compile(r"─{%d,}" % RULE_MIN)
UNBOXED_OPTION_RE = re.compile(r"(> |  )([1-9])\. (.*)")
# C0/C1 control characters refused anywhere on an unboxed screen (tab and
# the line breaks are handled elsewhere).
CONTROL_RE = re.compile(r"[\x00-\x08\x0e-\x1f\x7f-\x9f]")
# Version gate of the unboxed layout: agy major.minor it was recorded on.
UNBOXED_VERSION = (1, 5)
UNBOXED_RECORDED = "1.5.31"
VERSION_RE = re.compile(r"([0-9]+)\.([0-9]+)\.([0-9]+)\n?")
AGY_VERSION_SECONDS = 5
VERSION_MAX_BYTES = 64
PROC_PIDPATH_MAX = 4096  # PROC_PIDPATHINFO_MAXSIZE (4 * MAXPATHLEN)
LIBPROC = "/usr/lib/libproc.dylib"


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


def header_index(text, lines):
    """Index of the only header line, or reject."""
    if text.count(HEADER) != 1:
        out("reject", "'Grant requested permission?' is not on the screen exactly once")
    head = only_index(lines, lambda ln: ln == HEADER)
    if head is None:
        out("reject", "'Grant requested permission?' is not a line of its own")
    return head


def tool_line_indexes(lines):
    return [i for i, ln in enumerate(lines) if re.fullmatch(r"tool:\S*", ln)]


def classify_tool(lines, head):
    """Boxed layout: the tool line right after the header."""
    if tool_line_indexes(lines) != [head + 1]:
        out("reject", "the tool:<name> line is not exactly once, right after the header")
    m = TOOL_NAME_RE.fullmatch(lines[head + 1])
    if not m:
        out("reject", "malformed tool:<name> line")
    name = m.group(1)
    return name, head + 2


def version_seconds():
    """HERDR_DELEGATE_AGY_VERSION_SECONDS like hd_seam: 1-9 ASCII digits, else the default."""
    raw = os.environ.get("HERDR_DELEGATE_AGY_VERSION_SECONDS", "")
    if re.fullmatch(r"[0-9]{1,9}", raw):
        return int(raw)
    return AGY_VERSION_SECONDS


def running_executable(pid):
    """Absolute real path of the executable of process `pid`, or None."""
    if sys.platform == "darwin":
        try:
            libproc = ctypes.CDLL(LIBPROC, use_errno=True)
            buf = ctypes.create_string_buffer(PROC_PIDPATH_MAX)
            size = libproc.proc_pidpath(ctypes.c_int(pid), buf, ctypes.c_uint32(PROC_PIDPATH_MAX))
        except (OSError, AttributeError):
            return None
        path = os.fsdecode(buf.value) if size > 0 else ""
    elif sys.platform.startswith("linux"):
        try:
            path = os.readlink(f"/proc/{pid}/exe")
        except OSError:
            return None
    else:
        return None
    return os.path.realpath(path) if os.path.isabs(path) else None


def agy_executable(agy_pid, agy_bin):
    """(path, None) for the agy executable to check, or (None, reason)."""
    running = None
    if agy_pid is not None:
        if not re.fullmatch(r"[1-9][0-9]{0,8}", agy_pid):
            return None, f"the terminal's process id {agy_pid!r} is not a process id"
        running = running_executable(int(agy_pid))
        if running is None:
            return None, f"the executable of the terminal's process {agy_pid} could not be resolved"
    explicit = None
    if agy_bin is not None:
        if not (agy_bin and os.path.isabs(agy_bin)):
            return None, "AGY_BIN is not an absolute path"
        explicit = os.path.realpath(agy_bin)
    if running and explicit and running != explicit:
        return None, f"AGY_BIN {explicit} is not the running agy executable {running}"
    path = running or explicit
    if path is None:
        return None, "the installed agy version is unknown (no terminal process id and no AGY_BIN)"
    return path, None


def trusted_executable_reason(path, cwd):
    """None if `path` (a real path) is a file nobody else can replace, else a reason."""
    if path == cwd or path.startswith(cwd.rstrip("/") + os.sep):
        return f"the agy executable {path} is inside the delegation cwd"
    try:
        file_st = os.stat(path)
        dir_st = os.stat(os.path.dirname(path))
    except OSError:
        return f"the agy executable {path} could not be inspected"
    if not stat.S_ISREG(file_st.st_mode):
        return f"the agy executable {path} is not a regular file"
    for what, st in (("file", file_st), ("directory", dir_st)):
        if st.st_uid not in (0, os.getuid()):
            return f"the agy executable's {what} is owned by another user"
        if st.st_mode & (stat.S_IWGRP | stat.S_IWOTH):
            return f"the agy executable's {what} is group or world writable"
    return None


def run_version(path):
    """(stdout bytes, None) of `path --version`, or (None, reason)."""
    shown = f"`{path} --version`"
    try:
        # stdout goes to an unlinked temporary file, not a pipe, so no child
        # can hold the wait open by keeping a pipe.
        with tempfile.TemporaryFile() as captured:
            try:
                proc = subprocess.Popen(
                    [path, "--version"],
                    stdin=subprocess.DEVNULL,
                    stdout=captured,
                    stderr=subprocess.DEVNULL,
                    start_new_session=True,
                )
            except OSError:
                return None, f"{shown} could not be run"
            try:
                returncode = proc.wait(timeout=version_seconds())
            except subprocess.TimeoutExpired:
                # Its own session, not yet reaped: the group id cannot have
                # been reused, so this reaches only that run and its children.
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                proc.wait()
                return None, f"{shown} did not finish in time"
            if returncode != 0:
                return None, f"{shown} exited {returncode}"
            captured.seek(0)
            return captured.read(VERSION_MAX_BYTES + 1), None
    except OSError:
        return None, f"{shown} could not capture its output"


def agy_version_reason(agy_pid, agy_bin, cwd):
    """None if the agy executable reports UNBOXED_VERSION major.minor, else a reason."""
    off = f"; auto-answer is off for the unboxed agy layout (recorded on agy {UNBOXED_RECORDED})"
    path, why = agy_executable(agy_pid, agy_bin)
    why = why or trusted_executable_reason(path, cwd)
    if why:
        return why + off
    stdout, why = run_version(path)
    if why:
        return why + off
    try:
        printed = stdout.decode("utf-8") if len(stdout) <= VERSION_MAX_BYTES else None
    except UnicodeDecodeError:
        printed = None
    m = VERSION_RE.fullmatch(printed) if printed is not None else None
    if not m:
        return f"`{path} --version` printed something other than <major>.<minor>.<patch>" + off
    version = tuple(int(g) for g in m.groups())
    if version[:2] != UNBOXED_VERSION:
        shown = ".".join(str(v) for v in version)
        major, minor = UNBOXED_VERSION
        return f"installed agy is {shown}, not {major}.{minor}.x" + off
    return None


def unboxed_options_reason(rows, first, name):
    """None if rows[first:first+6] are exactly the six unboxed options."""
    expected = [text.format(name=name) for text in UNBOXED_OPTIONS]
    if len(rows) < first + len(expected):
        return "the unboxed dialog has fewer than six option lines"
    for number, want in enumerate(expected, start=1):
        m = UNBOXED_OPTION_RE.fullmatch(rows[first + number - 1])
        if not m:
            return f"line {number} of the option block is not an option line of the unboxed layout"
        marker, digit, text = m.groups()
        if digit != str(number):
            return "options are not numbered 1, 2, 3, ... contiguously"
        if (marker == UNBOXED_CURSOR) != (number == 1):
            return "cursor is not on option 1"
        if text != want:
            return f"option {number} is not exactly {want!r}"
    return None


def status_line_ok(line):
    """True for "esc to cancel", alone or followed by a space and printable text."""
    rest = line[len(UNBOXED_STATUS):] if line.startswith(UNBOXED_STATUS) else None
    return rest is not None and (not rest or (rest[0] == " " and rest.isprintable()))


def unboxed_tail_reason(rows, start):
    """None if rows[start:] are only the hint line, then the status line (blanks allowed)."""
    rest = [row for row in rows[start:] if row]
    if not rest:
        return "nothing follows the option block (no hint or status line)"
    if rest[0] != UNBOXED_HINT:
        if UNBOXED_OPTION_RE.fullmatch(rest[0]):
            return "the unboxed dialog has more than six options"
        return f"the line after the options is not exactly {UNBOXED_HINT.strip()!r}"
    if len(rest) != 2:
        return "the hint line is not followed by exactly one status line as the last line"
    if not status_line_ok(rest[1]):
        return "the last line is not the 'esc to cancel' status line (printable text only after it)"
    return None


def classify_unboxed(text, raw, lines, head, gate):
    """Unboxed agy 1.5.x layout at column 0: rule, tool line, header,
    options 1..6, hint, status. `gate` is (agy_pid, agy_bin, cwd) for the
    version gate, checked last so that agy is run only for a screen that
    already matches. Returns the tool name; rejects (exits) otherwise."""
    if CONTROL_RE.search(text):
        out("reject", "the screen contains a C0/C1 control character")
    if head < len(lines) - TAIL_LINES:
        out("reject", "the dialog is not at the bottom of the screen")
    rows = [row.rstrip(" \t") for row in raw]
    while rows and not rows[-1]:
        rows.pop()
    if rows[head] != HEADER:
        out("reject", "the header line is not exactly 'Grant requested permission?' at column 0")
    m = TOOL_NAME_RE.fullmatch(rows[head - 1])
    if not m:
        out("reject", "the line right above the header is not exactly tool:<name> at column 0")
    name = m.group(1)
    if head < 2 or not RULE_RE.fullmatch(rows[head - 2]):
        out("reject", "the line right above tool:<name> is not a horizontal rule of ─ only at column 0")
    why = unboxed_options_reason(rows, head + 1, name) or unboxed_tail_reason(
        rows, head + 1 + len(UNBOXED_OPTIONS)
    )
    if why:
        out("reject", why)
    why = agy_version_reason(*gate)
    if why:
        out("reject", why)
    return name


def home_dir():
    home = os.environ.get("HOME") or ""
    if not os.path.isabs(home):
        try:
            home = pwd.getpwuid(os.getuid()).pw_dir
        except KeyError:
            home = "/"
    return os.path.realpath(home)


def parse_args(args):
    """(persist, agy_pid, agy_bin, cwd) from argv, or reject (also on a refused --cwd)."""
    persist, cwd, agy_pid, agy_bin = False, None, None, None
    i = 0
    while i < len(args):
        if args[i] == "--persist":
            persist = True
            i += 1
        elif args[i] == "--cwd" and i + 1 < len(args):
            cwd = args[i + 1]
            i += 2
        elif args[i] == "--agy-pid" and i + 1 < len(args):
            agy_pid = args[i + 1]
            i += 2
        elif args[i] == "--agy-bin" and i + 1 < len(args):
            agy_bin = args[i + 1]
            i += 2
        else:
            out("reject", "usage: agy-dialog.py [--persist] [--agy-pid PID] [--agy-bin PATH] --cwd D | --signature")
    if cwd is None:
        out("reject", "no --cwd (the delegation cwd) was given; nothing is auto-approved")
    if not (cwd and os.path.isabs(cwd) and os.path.isdir(cwd)):
        out("reject", "the delegation cwd is not an existing absolute directory; nothing is auto-approved")
    cwd = os.path.realpath(cwd)
    home = home_dir()
    if cwd == "/" or cwd == home or home.startswith(cwd.rstrip("/") + os.sep):
        out("reject", f"the delegation cwd {cwd} is /, $HOME or an ancestor of $HOME; nothing is auto-approved")
    return persist, agy_pid, agy_bin, cwd


def main():
    args = sys.argv[1:]
    text = sys.stdin.read()
    if args == ["--signature"]:
        print("sig " + hashlib.sha256(text.encode("utf-8", "replace")).hexdigest())
        return
    persist, agy_pid, agy_bin, cwd = parse_args(args)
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
    head = header_index(text, lines)
    if head > 0 and tool_line_indexes(lines) == [head - 1]:
        name = classify_unboxed(text, raw, lines, head, (agy_pid, agy_bin, cwd))
        # classify_unboxed accepted option 3 only with exactly its persist
        # text; any other option 3 already refused the whole screen.
        option = UNBOXED_PERSIST if persist else 1
        out(f"answer {option} tool", name)
    name, first_opt = classify_tool(lines, head)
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
