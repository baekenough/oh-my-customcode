r"""Classify an Antigravity (agy) permission dialog read from `hc read --lines 0`.

Part of the herdr-delegate OPT-IN agy auto-allow (OMCUSTOM_HERDR_AGY_AUTOALLOW=1).
Usage: python3 -I agy-dialog.py [--persist] [--agy-pid PID] [--agy-argv0 NAME]
                                [--agy-bin PATH] --cwd ROOT < screen
       python3 -I agy-dialog.py --trust agy|codex --agy-pid PID --cwd ROOT
                                [--trust-root DIR] [--script PATH] < screen
                                (folder-trust dialogs)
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
              the process id of the terminal's foreground program (`hc get
              --json` .foreground.pid); its executable is resolved only to
              compare it with the pinned one, it is never run
  --agy-argv0 NAME
              the basename of that program's argv[0] (.foreground.argv[0]);
              must be `agy` or `antigravity`
  --agy-bin PATH
              the PINNED agy executable: AGY_BIN if set, else the absolute
              `agy` found on PATH (agy-answer.sh resolves it). The only file
              ever run (for the unboxed version gate). --agy-pid,
              --agy-argv0 and --agy-bin are required for EVERY answer, boxed
              and unboxed (see "Identity" below)
  --cwd ROOT  required: the delegation cwd; ROOT must be an existing
              absolute directory, and ROOT equal to /, $HOME or an ancestor of
              $HOME refuses every answer (so does an empty, relative or
              nonexistent ROOT). Without --cwd every screen is refused (fail
              closed); only --signature runs without it

  --trust agy|codex
              classify that program's folder-trust dialog instead (#2118;
              only hc-launch.sh passes it, for the child it has just started;
              see "Folder-trust dialogs" below). Without it such a dialog is
              refused like any other unknown screen, and with it every other
              dialog is
  --trust-root DIR
              codex only: the folder codex trusts when it is not ROOT itself
              (worktree.py root): the checkout root, or the main checkout of
              a linked worktree
  --script PATH
              with --trust: the script that the terminal's process, an
              interpreter, was started with (#!/bin/sh wrappers); it must pass
              the same file checks as an executable

Prints exactly one line:
  answer <option> tool <name>   the caller checks <name> against its allowlist
  answer trust <path>           only with --trust: the folder that gets trusted
  reject <reason>               anything else; the caller must not press keys
The word is the answer, not the exit code: `reject` exits 0 as well. A caller
acts only on a line that starts with `answer`; no line (a crash) is a refusal.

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
Identity (every answer, boxed and unboxed; checked after the screen
matched, before anything is run; only ps and hc-lib.sh are run for it):
  - the pinned executable (--agy-bin) is absolute, and no step of its path,
    links included, is a folder a child in the delegation cwd can write
    (hc-lib.sh hd_child_folders: the cwd, its checkout root, its git
    directory and common git directory) or any git directory; compared by
    st_dev/st_ino, so letter case and symlinked components cannot hide it;
  - its real path is a regular file owned by root or the current user, not
    group/world-writable, in a directory that is not group/world-writable;
  - the terminal's foreground argv[0] basename is `agy` or `antigravity`;
  - the real path of the terminal's foreground executable (--agy-pid; macOS
    libproc proc_pidpath, Linux /proc/PID/exe, elsewhere refused) equals
    the pinned real path. A program in the terminal foreground can report
    its own status (hc derives `blocked` from it), so its binary is never
    run merely because it is running;
  - that process is not stopped or traced (macOS `ps -o stat=` without T or
    X; Linux /proc/PID/stat state not T or t).
Not covered (outside the trust model: a same-user shell): writable
ancestor directories of the pinned file outside the cwd, and a file
replaced between these checks and the run.
Version gate (unboxed layout only, after Identity): `<pinned> --version`
(run from /) exits 0 within AGY_VERSION_SECONDS (env
HERDR_DELEGATE_AGY_VERSION_SECONDS, decimal, default 5) and prints exactly
`<major>.<minor>.<patch>` (ASCII digits, one optional trailing newline,
measured `1.5.32\n` on agy 1.5.32) with major.minor equal to
UNBOXED_VERSION. The version run gets its own session; on a timeout its
process group is killed (SIGKILL) before it is reaped. Anything else
refuses and says so. The version is that of the file at the pinned path
now; an agy upgraded on disk while it runs reports the new version (not
checked).

Folder-trust dialogs (--trust, issue #2118). Recorded 2026-12-24, hc 0.1.23:
agy 1.6.2 and 1.6.4 (1.6.6, 2026-12-31: the same; 1.6.7, 2027-01-01: the same
but for the key hints, which are in lower case), codex 0.180.0 (its text is the same in the source of
0.178.0 to 0.180.0, codex-rs/tui/src/onboarding/trust_directory.rs). The WHOLE
screen must be the dialog, block by block in the recorded order (a block: the
rows between two blank rows):
  - a fixed sentence equals the recorded one after its rows are joined with
    one space (a narrow terminal wraps them) and runs of blanks count as one;
  - the folder is what stands in the path's own place, and nowhere else: one
    row equal to it, or several rows that give it when each row break is read
    as nothing or as one space. Not a blank more or less is accepted. The
    joined text is compared after Unicode normalisation (NFD) as a whole;
  - the row of the option that trusts itself starts with the cursor; every
    other row is a fixed sentence without one, or the folder;
  - agy may add one status line right below: blanks, then at least two fields
    joined by " · ", each starting with a letter or a decimal digit, and no
    "?".
Where a wrapped row ends in a space cannot be seen; the caller compares the
folder the program works in by device and inode as well (hd_same_cwd). codex
names a second folder when it will trust that one instead of ROOT: it must be
--trust-root, and neither may be /, $HOME or an ancestor of $HOME.
The process that gets the key (--agy-pid) must itself run an executable that
no child in ROOT can write (hc-lib.sh hd_walk), owned, like its directory, by
root or this user and not writable by everyone (group-writable Homebrew
folders are normal), and must not be stopped or traced; a script it interprets
(--script) must pass the same file checks. hc-launch.sh requires that it was
started under the program's name, and compares pid and argv[0]. The file is
named agy or antigravity, or codex; or it is a wrapper that waits (a shell, a
version manager), and then exactly one member of its process group must in
addition run such a file under the same rules. The program is identified by
the executable the kernel runs, not by a PATH lookup: hc may have found it on
another PATH.
There is no version gate: these programs update themselves, and no text
outside the recorded screens is accepted anyway.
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
# Basenames of the terminal's foreground argv[0] that count as agy.
AGY_ARGV0 = ("agy", "antigravity")
# ps STAT / /proc state letters of a stopped or traced process (macOS: T
# stopped, X traced; Linux: T stopped, t tracing stop).
STOPPED_STATES = "TtX"
DELETED = " (deleted)"
PS = "/bin/ps"
PS_SECONDS = 5
# Containment (#2119): hd_walk of hc-lib.sh, with the folders of --cwd protected.
BASH = "/bin/bash"
LIB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "hc-lib.sh")
CONTAINMENT = """. "$1" || exit 9
hd_protect "$2"
if hd_walk "$3"; then printf ok; else printf %s "$HD_WHY"; fi"""
CONTAINMENT_SECONDS = 10
# Folder-trust dialogs (#2118): the fixed sentences, with single blanks.
AGY_TRUST_QUESTION = "Do you trust the contents of this project?"
AGY_TRUST_EXPLAINS = "Antigravity CLI requires permission to read, edit, and execute files here."
AGY_TRUST_YES = "> Yes, I trust this folder"
# The key hints as recorded: up to agy 1.6.6, then of 1.6.7. The dot between
# them is missing on a very narrow screen.
AGY_TRUST_HINTS = (
    "↑/↓ Navigate · enter Confirm",
    "↑/↓ Navigate enter Confirm",
    "↑/↓ navigate · enter confirm",
    "↑/↓ navigate enter confirm",
)
CODEX_TRUST_NOTE = (
    "Note: You’re in a subdirectory of a Git project. Trusting will apply to the "
    "repository root:"
)
CODEX_TRUST_QUESTION = (
    "Trust this folder? Codex can read, edit, and run files here, subject to your "
    "permission settings. Folder settings can run code automatically, even without a "
    "model request. Continue only if you trust these files. Your trust decision will be "
    "saved."
)
CODEX_TRUST_YES = "› 1. Trust and continue"
CODEX_INDENT = "  "
# The last option and the key hints: depend on how codex was started, on the
# width, and on the platform (⌃c on macOS, ^c on Linux).
CODEX_TRUST_ENDS = (
    ("2. Back to Agent Command Center", "enter continue · esc back · ⌃c quit"),
    ("2. Back to Agent Command Center", "enter continue · esc back · ^c quit"),
    ("2. Back to Agent Command Center", "enter continue · esc back"),
    ("2. Quit", "enter continue · esc quit"),
)
# File names of the real executables: also codex-<target> (release archives)
# and .<name>-wrapped (Nix).
TRUST_PROGRAMS = {
    "agy": re.compile(r"(agy|antigravity)|\.(agy|antigravity)-wrapped"),
    "codex": re.compile(r"codex(-(x86_64|aarch64)-[a-z0-9_-]+)?|\.codex-wrapped"),
}
PROCESS_LIST_MAX = 1 << 20
IDENTITY_OFF = "; nothing is auto-answered unless the terminal runs the pinned agy"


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
            # A program that updated itself while it runs: judge the new file.
            if path.endswith(DELETED) and not os.path.lexists(path):
                path = path[: -len(DELETED)]
        except OSError:
            return None
    else:
        return None
    return os.path.realpath(path) if os.path.isabs(path) else None


def pinned_executable(agy_bin):
    """(given absolute path, its real path, None) of the pinned agy, or (None, None, reason).

    The pinned path comes from the caller (AGY_BIN, else `agy` on PATH),
    never from the terminal: a program in the terminal foreground can
    report its own status, so its binary is not trusted for running."""
    if agy_bin is None or not agy_bin:
        return None, None, "no pinned agy executable (AGY_BIN unset and no absolute `agy` on PATH)"
    if not os.path.isabs(agy_bin):
        return None, None, f"the pinned agy executable {agy_bin!r} is not an absolute path"
    given = os.path.normpath(agy_bin)
    return given, os.path.realpath(given), None


def file_id(path):
    """(st_dev, st_ino) of `path` (symlinks followed), or None."""
    try:
        st = os.stat(path)
    except OSError:
        return None
    return st.st_dev, st.st_ino


def chain_ids(path):
    """(st_dev, st_ino) of `path` and of every parent directory up to /,
    walking the path as written (each component's symlinks followed)."""
    ids = []
    d = path
    while True:
        ident = file_id(d)
        if ident is not None:
            ids.append(ident)
        up = os.path.dirname(d)
        if up == d:
            return ids
        d = up


def containment_reason(given, cwd):
    """None unless a step of the pinned path, links included, is a folder that
    a child working in `cwd` can write, or a git directory.

    hc-lib.sh owns both the definition (hd_child_folders) and the check
    (hd_walk), so this runs them instead of keeping a second copy. Anything
    but its `ok` refuses."""
    try:
        done = subprocess.run(
            [BASH, "-c", CONTAINMENT, "agy-dialog", LIB, cwd, given],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            cwd=cwd,
            env={"PATH": "/usr/bin:/bin", "HOME": home_dir()},
            timeout=CONTAINMENT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return "the folders a child can write could not be determined"
    said = done.stdout.decode("utf-8", "replace")
    if done.returncode == 0 and said == "ok":
        return None
    if said.startswith("inside "):
        return f"the pinned agy executable {given} is {said}"
    return f"the pinned agy executable {given} is not accepted: {said or 'hc-lib.sh failed'}"


def trusted_executable_reason(path):
    """None if `path` (a real path) is a file nobody else can replace, else a reason."""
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


def process_state(pid):
    """The process state letters of `pid` (ps STAT on macOS, /proc state on
    Linux), or None if they cannot be read."""
    if sys.platform == "darwin":
        try:
            done = subprocess.run(
                [PS, "-o", "stat=", "-p", str(pid)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=PS_SECONDS,
                check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            return None
        state = done.stdout.decode("ascii", "replace").strip()
        return state if done.returncode == 0 and state else None
    if sys.platform.startswith("linux"):
        try:
            with open(f"/proc/{pid}/stat", encoding="ascii", errors="replace") as fh:
                fields = fh.read().rsplit(")", 1)[1].split()
        except (OSError, IndexError):
            return None
        return fields[0] if fields else None
    return None


def running_matches_reason(agy_pid, agy_argv0, pinned):
    """None if the terminal's foreground process is the pinned agy, running
    (not stopped or traced), else a reason."""
    if agy_argv0 not in AGY_ARGV0:
        shown = "none" if agy_argv0 is None else repr(agy_argv0)
        return f"the terminal's foreground argv[0] basename is {shown}, not agy or antigravity"
    if agy_pid is None:
        return "no terminal process id (hc get --json .foreground.pid)"
    if not re.fullmatch(r"[1-9][0-9]{0,8}", agy_pid):
        return f"the terminal's process id {agy_pid!r} is not a process id"
    running = running_executable(int(agy_pid))
    if running is None:
        return f"the executable of the terminal's process {agy_pid} could not be resolved"
    if running != pinned:
        return f"the terminal runs {running}, not the pinned agy executable {pinned}"
    state = process_state(int(agy_pid))
    if state is None:
        return f"the state of the terminal's process {agy_pid} could not be read"
    if any(letter in state for letter in STOPPED_STATES):
        return f"the terminal's process {agy_pid} is stopped or traced (state {state})"
    return None


def identity_reason(agy_pid, agy_argv0, agy_bin, cwd):
    """(pinned real path, None) if the terminal runs the pinned, trusted agy,
    else (None, reason). Nothing is run except ps (macOS process state) and hc-lib.sh."""
    given, pinned, why = pinned_executable(agy_bin)
    why = (
        why
        or trusted_executable_reason(pinned)
        or containment_reason(given, cwd)
        or running_matches_reason(agy_pid, agy_argv0, pinned)
    )
    if why:
        return None, why + IDENTITY_OFF
    return pinned, None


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
                    cwd="/",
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


def agy_version_reason(pinned):
    """None if the pinned agy (already identified as the running one)
    reports UNBOXED_VERSION major.minor, else a reason."""
    off = f"; auto-answer is off for the unboxed agy layout (recorded on agy {UNBOXED_RECORDED})"
    stdout, why = run_version(pinned)
    if why:
        return why + off
    try:
        printed = stdout.decode("utf-8") if len(stdout) <= VERSION_MAX_BYTES else None
    except UnicodeDecodeError:
        printed = None
    m = VERSION_RE.fullmatch(printed) if printed is not None else None
    if not m:
        return f"`{pinned} --version` printed something other than <major>.<minor>.<patch>" + off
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


def classify_unboxed(text, raw, lines, head):
    """Unboxed agy 1.5.x layout at column 0: rule, tool line, header,
    options 1..6, hint, status. `gate` is (agy_pid, agy_argv0, agy_bin,
    cwd) for the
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
    return name


def blocks_of(rows):
    """The runs of rows between blank rows, in order."""
    blocks = [[]]
    for row in rows:
        if row.strip():
            blocks[-1].append(row)
        elif blocks[-1]:
            blocks.append([])
    return blocks if blocks[-1] else blocks[:-1]


def says(rows, sentence):
    """True if the rows, joined with one space, are the fixed sentence."""
    return " ".join(" ".join(rows).split()) == sentence


def after(rows, sentence):
    """The rows below the ones that hold the fixed sentence, or None."""
    return next((rows[n:] for n in range(1, len(rows) + 1) if says(rows[:n], sentence)), None)


def without_last_marks(text):
    """The text up to its last base character: marks that follow may still change their order."""
    end = len(text)
    while end and unicodedata.combining(text[end - 1]):
        end -= 1
    return text[:end]


def shows_folder(rows, folder, indent=""):
    """True if the rows are exactly `folder`: each starts with `indent`, and a
    row break stands for nothing or for one space of it. Compared decomposed
    (macOS keeps names so, a terminal may compose them), always the joined text
    as a whole: marks of one letter may stand on both sides of a row break, and
    normalising puts them in order."""
    folder = unicodedata.normalize("NFD", folder)
    texts = {""}  # what the rows so far may read as
    for n, row in enumerate(rows):
        if not row.startswith(indent):
            return False
        breaks = ("", " ") if n else ("",)
        part = row[len(indent):]
        joined = {unicodedata.normalize("NFD", text + gap + part) for text in texts for gap in breaks}
        texts = {text for text in joined if folder.startswith(without_last_marks(text))}
    return folder in texts


def options_say(rows, trusts, other):
    """True for the two options, the cursor in the row of the first."""
    first_word = " ".join(trusts.split(" ")[:2])  # the cursor and the word after it
    return rows[0].startswith(first_word) and says(after(rows, trusts) or [], other)


def is_status(row):
    """True for the line agy shows below: the mode, the model and its effort."""
    fields = row.lstrip(" ").split(" · ")
    # Not isalnum(): that is also true for a fraction or a Roman numeral sign.
    starts = [f[:1] for f in fields]
    return len(fields) > 1 and "?" not in row and all(c.isalpha() or c.isdecimal() for c in starts)


def agy_trust_reason(rows, cwd):
    """None if the rows are agy's folder-trust dialog for `cwd`, else a reason."""
    why = f"the screen is not exactly agy's folder-trust dialog for {cwd} with the cursor on Yes"
    blocks = blocks_of(rows)
    if len(blocks) != 6:
        return why
    title, path, question, explains, options, hints = blocks
    below = next((b for b in (after(hints, hint) for hint in AGY_TRUST_HINTS) if b is not None), None)
    if below is None or len(below) > 1 or not all(map(is_status, below)):
        return "the screen does not end with the key hints of agy's folder-trust dialog and one status line"
    # agy was not measured in a folder below $HOME: accept its ~ form as well.
    spellings = [cwd]
    home = home_dir()
    if cwd.startswith(home + "/"):
        spellings.append("~" + cwd[len(home):])
    if (
        says(title, "Accessing workspace:")
        and any(shows_folder(path, folder) for folder in spellings)
        and says(question, AGY_TRUST_QUESTION)
        and says(explains, AGY_TRUST_EXPLAINS)
        and options_say(options, AGY_TRUST_YES, "No, exit")
    ):
        return None
    return why


def codex_trust_reason(rows, cwd, root):
    """None if the rows are codex's folder-trust dialog for `cwd`, trusting `root`, else a reason."""
    where = cwd if root == cwd else f"{cwd}, trusting {root},"
    why = f"the screen is not exactly codex's folder-trust dialog for {where} with the cursor on 'Trust and continue'"
    blocks = blocks_of(rows)
    noted = root != cwd
    if len(blocks) != 4 + noted:
        return why
    folder, *note, question, options, hints = blocks
    if (
        shows_folder(after(folder, "Folder access") or [], cwd, CODEX_INDENT)
        and all(shows_folder(after(b, CODEX_TRUST_NOTE) or [], root, CODEX_INDENT) for b in note)
        and says(question, CODEX_TRUST_QUESTION)
        and any(options_say(options, CODEX_TRUST_YES, other) and says(hints, hint) for other, hint in CODEX_TRUST_ENDS)
    ):
        return None
    return why


def process_group(pid):
    """The process ids in the group led by `pid` (itself first)."""
    try:
        done = subprocess.run(
            [PS, "-A", "-o", "pid=,pgid="],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=PS_SECONDS,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return [pid]
    pairs = re.findall(rb"^\s*([0-9]+)\s+([0-9]+)\s*$", done.stdout[:PROCESS_LIST_MAX], re.M)
    return [pid] + [int(p) for p, group in pairs if int(group) == pid and int(p) != pid]


def trust_file_reason(exe, cwd):
    """None if nobody but root and this user can replace `exe`, and no child in `cwd`, else a reason."""
    for path in (exe, os.path.dirname(exe)):
        try:
            st = os.stat(path)
        except OSError:
            return f"{path} could not be inspected"
        if st.st_uid not in (0, os.getuid()):
            return f"{path} is owned by another user"
        if st.st_mode & stat.S_IWOTH:
            return f"{path} is writable by everyone"
    why = containment_reason(exe, cwd)
    if why:
        return why.replace("the pinned agy executable", "the program", 1)
    return None


def trust_process_reason(pid, exe, cwd):
    """None if `exe`, which `pid` runs, passes trust_file_reason and `pid` is not stopped, else a reason."""
    why = trust_file_reason(exe, cwd)
    if why:
        return why
    state = process_state(pid)
    if state is None or any(letter in state for letter in STOPPED_STATES):
        return f"the terminal's process {pid} is stopped or traced, or its state could not be read"
    return None


def trust_program_reason(program, agy_pid, script, cwd):
    """None if the process that gets the key is, or wraps, a genuine `program`, else a reason."""
    if agy_pid is None or not re.fullmatch(r"[1-9][0-9]{0,8}", agy_pid):
        return "no terminal process id (hc get --json .foreground.pid)"
    pid = int(agy_pid)
    own = running_executable(pid)
    if own is None:
        return f"the executable of the terminal's process {pid} could not be resolved"
    why = trust_process_reason(pid, own, cwd)
    if script and not why:
        why = trust_file_reason(script, cwd)
    named = TRUST_PROGRAMS[program]
    if why or named.fullmatch(os.path.basename(own)):
        return why
    # A wrapper that waits for the real program instead of becoming it.
    members = [(p, running_executable(p)) for p in process_group(pid)[1:]]
    found = [(p, exe) for p, exe in members if exe and named.fullmatch(os.path.basename(exe))]
    if len(found) != 1:
        return f"the terminal runs {own}, not {program}"
    return trust_process_reason(*found[0], cwd)


def trust_verdict(program, text, cwd, root, agy_pid, script):
    """Prints the answer for a folder-trust dialog, or rejects (exits)."""
    if CONTROL_RE.search(text):
        out("reject", "the screen contains a C0/C1 control character")
    if not (cwd + root).isprintable():
        out("reject", "the folder name holds a character that is not printable")
    refuse_broad(root, "folder that would be trusted")
    rows = text.split("\n")
    if not all(row.isprintable() for row in rows):
        out("reject", "the screen contains a character that is not printable")
    if program == "agy":
        why = agy_trust_reason(rows, cwd)
    else:
        why = codex_trust_reason(rows, cwd, root)
    why = why or trust_program_reason(program, agy_pid, script, cwd)
    if why:
        out("reject", why)
    out("answer trust", cwd if program == "agy" else root)


def refuse_broad(folder, what):
    """Rejects (exits) when `folder` is /, $HOME or an ancestor of $HOME."""
    ident = file_id(folder)
    if ident is None or ident == file_id("/") or ident in chain_ids(home_dir()):
        out("reject", f"the {what} {folder} is /, $HOME or an ancestor of $HOME; nothing is auto-approved")


def home_dir():
    home = os.environ.get("HOME") or ""
    if not os.path.isabs(home):
        try:
            home = pwd.getpwuid(os.getuid()).pw_dir
        except KeyError:
            home = "/"
    return os.path.realpath(home)


def parse_args(args):
    """((persist, trust, trust_root, script), (agy_pid, agy_argv0, agy_bin), cwd) from argv, or reject (also on a refused --cwd)."""
    persist, trust, trust_root, script = False, None, None, None
    cwd, agy_pid, agy_argv0, agy_bin = None, None, None, None
    i = 0
    while i < len(args):
        if args[i] == "--persist":
            persist = True
            i += 1
        elif args[i] == "--trust" and i + 1 < len(args) and args[i + 1] in TRUST_PROGRAMS:
            trust = args[i + 1]
            i += 2
        elif args[i] == "--trust-root" and i + 1 < len(args):
            trust_root = args[i + 1]
            i += 2
        elif args[i] == "--script" and i + 1 < len(args) and os.path.isabs(args[i + 1]):
            script = args[i + 1]
            i += 2
        elif args[i] == "--cwd" and i + 1 < len(args):
            cwd = args[i + 1]
            i += 2
        elif args[i] == "--agy-pid" and i + 1 < len(args):
            agy_pid = args[i + 1]
            i += 2
        elif args[i] == "--agy-argv0" and i + 1 < len(args):
            agy_argv0 = args[i + 1]
            i += 2
        elif args[i] == "--agy-bin" and i + 1 < len(args):
            agy_bin = args[i + 1]
            i += 2
        else:
            out("reject", "usage: agy-dialog.py [--persist | --trust agy|codex [--trust-root DIR] [--script PATH]] [--agy-pid PID] [--agy-argv0 NAME] [--agy-bin PATH] --cwd D | --signature")
    if cwd is None:
        out("reject", "no --cwd (the delegation cwd) was given; nothing is auto-approved")
    if not (cwd and os.path.isabs(cwd) and os.path.isdir(cwd)):
        out("reject", "the delegation cwd is not an existing absolute directory; nothing is auto-approved")
    if trust and (persist or cwd != os.path.realpath(cwd)):
        out("reject", "--trust takes a physical --cwd and no --persist")
    cwd = os.path.realpath(cwd)
    refuse_broad(cwd, "delegation cwd")
    return (persist, trust, trust_root or cwd, script), (agy_pid, agy_argv0, agy_bin), cwd


def identified(agy, cwd):
    """The pinned agy real path if the terminal runs it, else reject (exits).
    Required for every answer, boxed and unboxed alike."""
    pinned, why = identity_reason(*agy, cwd)
    if why:
        out("reject", why)
    return pinned


def main():
    args = sys.argv[1:]
    text = sys.stdin.read()
    if args == ["--signature"]:
        print("sig " + hashlib.sha256(text.encode("utf-8", "replace")).hexdigest())
        return
    (persist, trust, trust_root, script), agy, cwd = parse_args(args)
    text = text.replace("\r\n", "\n")
    if any(c in text for c in OTHER_LINE_BREAKS):
        out("reject", "the screen contains a line break other than \\n or \\r\\n (\\r, VT, FF, FS, GS, RS, U+0085, U+2028 or U+2029)")
    if trust:
        trust_verdict(trust, text, cwd, trust_root, agy[0], script)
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
        name = classify_unboxed(text, raw, lines, head)
        pinned = identified(agy, cwd)
        why = agy_version_reason(pinned)
        if why:
            out("reject", why)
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
    identified(agy, cwd)
    option = 3 if persist and persist_matches(opts, name) else 1
    out(f"answer {option} tool", name)


if __name__ == "__main__":
    main()
