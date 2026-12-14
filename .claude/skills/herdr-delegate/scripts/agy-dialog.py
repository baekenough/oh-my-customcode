"""Classify an Antigravity (agy) permission dialog read from `hc read --lines 0`.

Part of the herdr-delegate OPT-IN agy auto-allow (OMCUSTOM_HERDR_AGY_AUTOALLOW=1).
Usage: python3 -I agy-dialog.py [--persist] < screen
       python3 -I agy-dialog.py --signature < screen   (prints `sig <sha256>`)

Prints exactly one line:
  answer <option> tool <name>      tool dialog; the caller checks <name>
                                   against its allowlist
  answer <option> command <cmd>    command dialog whose full single-line
                                   command is read-only (see read_only_reason)
  reject <reason>                  anything else; the caller must not press keys

Screen layout it accepts (fails closed on anything else). The dialog must be
the LAST thing on the screen: after its option block only blank or pure border
lines may follow, and its header must be within the last TAIL_LINES lines.
Each marker occurs exactly once on the whole screen, so text printed above the
dialog (by the agent, a file, a web page) cannot pose as the dialog:
  tool dialog     "Grant requested permission?" (once), the very next line is
                  exactly `tool:<name>` (the only such line on the screen),
                  then the option block.
  command dialog  "Requesting permission for: <cmd>" (once) and the next line
                  "Run this command?" (once); or the header alone, <cmd> on the
                  next line, then the question. The option block starts on the
                  line right after the question.
  option block    contiguous lines `[cursor] N. Yes...|No...`, numbered 1, 2,
                  3, ... with no blank or other line in between.

<option> is 1 (one-time "Yes", the default) or 3 (persist). Option 3 is chosen
only with --persist (the caller passes it only when OMCUSTOM_HERDR_AGY_PERSIST=1)
AND when what option 3 persists equals exactly what was classified: the tool
`tool:<name>`, or a command prefix equal to the full command. A shorter prefix
would also approve later commands that were never classified (e.g. `git` ->
`git push`), so it falls back to option 1. This deviates from the issue #2065
proposal (always option 3) for that security reason.

Required for any answer: option 1 is a plain one-time "Yes" (no "always",
"don't ask", "conversation", "session" or "persist") under a visible cursor
marker, and no other option is marked. The dialog text follows the issue
#2065 proposal (observed with agy 2026-12-14); re-measure after agy updates.
"""
import hashlib
import re
import shlex
import sys

# First word of every pipeline segment must be one of these (exact name, no path).
READ_ONLY = {"pgrep", "ps", "ls", "cat", "wc", "head", "tail", "grep", "find",
             "stat", "file", "sha256sum", "shasum"}
# Arguments that make an otherwise read-only command write or execute.
UNSAFE_ARGS = {
    "find": {"-exec", "-execdir", "-ok", "-okdir", "-delete", "-fprint",
             "-fprint0", "-fprintf", "-fls"},
    "file": {"-C", "--compile"},
}
# A read-only command can still read secrets. Any token containing one of
# these (case-insensitive) is refused; so is any glob, brace, variable or
# comment character, which could reach such a path without naming it.
SECRET_PARTS = (".ssh", ".aws", ".gnupg", ".config/gh", "id_rsa", "id_dsa",
                "id_ecdsa", "id_ed25519", ".netrc", ".pgpass", ".kube/config",
                ".docker/config.json", ".git-credentials")
SECRET_SUFFIXES = (".pem", ".key", ".p12", ".pfx")
# Plus every C0 control, DEL and C1 control (an ESC in a command could redraw the
# screen or hide text), and line/paragraph separators, zero-width and bidi controls.
FORBIDDEN_CHARS = (set("#$*?[]{}`\\") | {chr(c) for c in range(0, 32)} | {chr(127)}
                   | {chr(c) for c in range(128, 160)}
                   | set("\u2028\u2029\u200b\u200c\u200d\u200e\u200f\u2060\u2061\u2062\u2063\u2064\ufeff\u061c")
                   | {chr(c) for c in range(0x202A, 0x202F)} | {chr(c) for c in range(0x2066, 0x206A)})
BORDER = " \t│┃║|"
BORDER_ONLY = set(" \t─━═│┃║|╭╮╰╯┌┐└┘╔╗╚╝+-")
MARKS = "›❯>▶●*→"
TAIL_LINES = 14
ONE_TIME_EXCLUDES = ("always", "don't ask", "do not ask", "conversation", "session", "persist")
OPTION_RE = re.compile(r"(\d)[.)]\s*((?:Yes|No).*)")


def out(kind, value):
    print(f"{kind} {value}")
    sys.exit(0)


def secret_reason(tok):
    low = tok.lower()
    base = low.rstrip("/").rsplit("/", 1)[-1]
    if any(p in low for p in SECRET_PARTS) or base.endswith(SECRET_SUFFIXES):
        return f"{tok!r} looks like a secret path"
    if base.startswith(".env"):
        return f"{tok!r} looks like an env file"
    return None


def read_only_reason(cmd):
    """None if every pipeline segment is a read-only command, else a reason."""
    if not cmd:
        return "empty command"
    bad = sorted(set(cmd) & FORBIDDEN_CHARS)
    if bad:
        return f"forbidden character {bad[0]!r} (comment, glob, brace, variable, escape or control)"
    try:
        lex = shlex.shlex(cmd, posix=True, punctuation_chars=True)
        lex.whitespace_split = True
        lex.commenters = ""
        tokens = list(lex)
    except ValueError as exc:
        return f"unparsable command ({exc})"
    segments = [[]]
    for tok in tokens:
        if tok == "|":
            segments.append([])
        elif tok and set(tok) <= set("();<>|&"):
            return f"shell operator {tok!r}"
        else:
            segments[-1].append(tok)
    for seg in segments:
        if not seg:
            return "empty pipeline segment"
        name = seg[0]
        if name not in READ_ONLY:
            return f"{name!r} is not in the read-only list"
        bad_args = UNSAFE_ARGS.get(name, set()) & set(seg[1:])
        if bad_args:
            return f"{name} with {sorted(bad_args)[0]}"
        for tok in seg[1:]:
            why = secret_reason(tok)
            if why:
                return why
    return None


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


def classify_command(text, lines):
    if text.count("Requesting permission for:") != 1 or text.count("Run this command?") != 1:
        out("reject", "the command dialog markers are not on the screen exactly once")
    head = only_index(lines, lambda ln: ln.startswith("Requesting permission for:"))
    question = only_index(lines, lambda ln: ln == "Run this command?")
    if head is None or question is None:
        out("reject", "the command dialog markers are not lines of their own")
    inline = lines[head][len("Requesting permission for:"):].strip()
    if inline and question == head + 1:
        cmd = inline
    elif not inline and question == head + 2:
        cmd = lines[head + 1]
    else:
        out("reject", "command is not on exactly one line right before 'Run this command?'")
    return cmd, head, question + 1


def main():
    args = sys.argv[1:]
    text = sys.stdin.read()
    if args == ["--signature"]:
        print("sig " + hashlib.sha256(text.encode("utf-8", "replace")).hexdigest())
        return
    if args not in ([], ["--persist"]):
        out("reject", "usage: agy-dialog.py [--persist] | --signature")
    persist = args == ["--persist"]
    lines = [ln.strip(BORDER) for ln in text.splitlines()]
    while lines and (not lines[-1] or set(lines[-1]) <= BORDER_ONLY):
        lines.pop()
    is_tool = "Grant requested permission?" in text
    is_cmd = "Run this command?" in text or "Requesting permission for:" in text
    if is_tool == is_cmd:
        out("reject", "not a recognized agy permission dialog")
    if is_tool:
        name, head, first_opt = classify_tool(text, lines, persist)
    else:
        cmd, head, first_opt = classify_command(text, lines)
    if head < len(lines) - TAIL_LINES:
        out("reject", "the dialog is not at the bottom of the screen")
    opts, why = option_block(lines, first_opt)
    if why:
        out("reject", why)
    why = one_time_reason(opts)
    if why:
        out("reject", why)
    if is_tool:
        option = 3 if persist and persist_matches(opts, f"'tool:{name}'") else 1
        out(f"answer {option} tool", name)
    why = read_only_reason(cmd)
    if why:
        out("reject", why)
    option = 1
    if persist and len(opts) >= 3:
        m = re.search(r"always allow for commands that start with '(.+?)' \(Persist to settings\.json\)", opts[2][2])
        if m and m.group(1) == cmd and persist_matches(opts, f"'{cmd}'"):
            option = 3
    out(f"answer {option} command", cmd)


if __name__ == "__main__":
    main()
