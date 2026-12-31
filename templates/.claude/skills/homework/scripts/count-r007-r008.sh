#!/usr/bin/env bash
# count-r007-r008.sh — retrospective R007/R008 self-count that REUSES the advisor's own
# verdict logic instead of re-implementing it (#1683 찐빠 #2).
#
# WHY: a hand-rolled counting script drifts from the advisor's jq (regex/exclusion tweaks,
# Skill-exemption, spawn-notation dedup, etc.) and produces numbers that don't match what the
# hook itself would have fired — see R020 "자가 계수는 advisor 판정식을 재현한다". This script
# owns ONLY turn-boundary splitting; the actual R007/R008 verdict is always produced by
# INVOKING `.claude/hooks/scripts/r007-r008-drift-advisor.sh`, once per detected turn, so the
# self-count is guaranteed to match the hook 1:1 by construction (not by careful copying).
#
# Turn-boundary definition (R020 「자율 루프 세션의 턴 경계 정의」):
#   1. Pre-filter to JSONL records whose `.message.role` exists (drop meta/event lines).
#   2. Exclude `type == "api-request-blob"` records (#1876: request copies, not conversation
#      lines — mirrors the advisor's own blob filter) and `isSidechain: true` records from
#      boundary/assistant detection entirely — this
#      mirrors the advisor's own `map(select((.isSidechain // false) != true))` filter, applied
#      internally before its turn-boundary logic runs. A sidechain record is never treated as
#      an assistant record or as a boundary, so a sidechain `role=="user"` line cannot create a
#      spurious cutpoint that causes the advisor to be re-invoked on (and double-count) the
#      same preceding orchestrator turn.
#   3. A boundary = a `role == "user"` record whose content is a bare string, OR an array with
#      no `tool_result` block. Tool-result lines are role=="user" but are NOT boundaries — the
#      assistant turn continues across them.
#   4. A "turn" is the run of consecutive (non-sidechain, non-blob) assistant records between one
#      boundary (exclusive) and the next (exclusive), or end-of-file.
# This is boundary-DETECTION only. It is NOT the advisor's pass/fail logic — that stays
# entirely inside the advisor and is never duplicated here.
#
# Advisor input mechanism used: synthetic hook stdin JSON — `{session_id: "count",
# hook_event_name: "UserPromptSubmit"}` — with OMCUSTOM_TRANSCRIPT_BASE set to this script's own
# folder for that one call, so the advisor reads `<folder>/count.jsonl` and no path has to pass
# through JSON (#2137: a TMPDIR with a backslash, tab or newline). `agent_id` is deliberately
# OMITTED: an absent agent_id keeps the advisor's orchestrator-scope gate (`case "$hook_event_name"`) open;
# setting it would make the advisor silently exit 0 on every turn (#1650 D subagent-session
# gate), producing a false "0 violations" count.
#
# `count.jsonl` holds one window: the last 200 lines of the transcript up to the end of the turn
# (fewer when the turn ends before line 200). That is what the hook reads at that point, because it
# tails the last 200 lines of the file it is given — so per-turn results here are what the hook would
# actually have fired. The window is copied from the transcript itself, broken and blank lines
# included, because the advisor counts the lines of its 200-line window before it parses them.
# One pass over the transcript (`grep -b`) gives the byte offset of every line; each window is then
# cut out by its offsets, and the next turn overwrites it (#2143: the work folder and the run time no
# longer grow with the number of turns times the size of the transcript). `head` and `tail` get the
# transcript as standard input: they would read a file name such as `-log` as an option (#2148 L6).
#
# The numbers come from the advisor's counts mode (OMCUSTOM_R007_COUNTS=on, one line of four
# numbers), never from its advisory text: that text quotes tool names, which are transcript data
# (#2137). In that mode an empty output means that the advisor did not judge the turn: its 200-line
# window is full and holds no user boundary, or (rare) it gave no numbers for another reason, such as a
# failing jq. Such turns are in `turns_not_judged` and add 0 to the counts that come from the advisor.
#
# SEPARATE metric (#1907 P3 / #1906 C): `tool_use_after_tool_result_no_text`. It is computed by
# this script's own record-adjacency pass over the canonical lines (it never calls the advisor)
# and is NEVER added into `r007_missing` / `r008_missing`; the advisor hook is not changed
# (CC 2.1.251+ omits text blocks from some records even when text was written, so folding it
# into the advisor verdict would mix platform omissions with real misses). Definition, measured
# on a real transcript (one content block per JSONL record, so one response spans several
# records: thinking, text and tool_use each get their own `.message.role == "assistant"` line):
#   - Only conversation records count (same `$is_conv` filter as above: not isSidechain, not
#     api-request-blob) and only `.message.role` of "user"/"assistant"; lines without it are
#     ignored and never break a segment.
#   - A "segment" = the run of consecutive assistant records between two role=="user" records.
#     It is "after a tool_result" when the user record that opens it has at least one
#     `tool_result` block (the same test the boundary rule uses). A plain user prompt, or a
#     segment at the start of the file, is not. A user record with `isMeta: true` (e.g. the skill
#     body that follows a Skill tool_result) is a plain user prompt here, i.e. a segment boundary,
#     so the tool_use after it is not counted.
#   - Walk the segment's content blocks in order, ignoring every block that is neither `text` nor
#     `tool_use` (thinking etc.). If the FIRST remaining block is `tool_use`, the segment is ONE
#     counted event; if it is `text`, nothing is counted. A text block in an earlier record of the
#     same segment therefore suppresses the event (split records), and parallel tool_use blocks in
#     one segment count once, not once per tool_use.
#   - A `text` block counts as text only when `.text` is a string containing at least one
#     non-whitespace character (`test("\\S")`, #1910 item 4). A block whose `.text` is empty
#     (`""`) is treated as absent, i.e. ignored like `thinking`, so it neither suppresses the
#     event nor decides the segment; the next remaining block does. [해석] The #1910 decision
#     comment names `""` only. This script also treats a whitespace-only `.text` and a text block
#     with no `.text` key (or a non-string `.text`) as absent, on the reading that a block with no
#     non-whitespace character cannot carry an R007/R008 marker either. This applies to this
#     separate metric only: the advisor, `turns`, `r007_missing` and `r008_missing` are unchanged.
# Counted events sit INSIDE the turns defined above (a tool_result line is not a boundary), so the
# metric is not a turn-boundary claim; it only counts the adjacency shape. It reports the number
# as measured and makes no statement about why the text block is absent.
#
# SEPARATE metric (#1950): `r007_textless` — turns for which the advisor gives its text-less signal.
# Such a turn has NO text block, or (#1959) an empty first
# text block followed by a non-empty text block whose first line carries no R007 header (only the first
# line of the FIRST non-empty block is checked; a header there means the turn is not counted).
# `r007_missing` reads the first text block, which is absent or empty in both shapes, so the advisor
# cannot judge R007 from it. It is counted apart from `r007_missing` (a turn WITH text but no header)
# and is never folded into it. The count is the advisor's own, so it matches the hook 1:1.
# Sub-count `r007_textless_after_notification` (#1954 찐빠 #1): of those text-less turns, the ones whose
# opening boundary record is a notification. MEASURED on a real transcript (10170 lines): a
# notification is an ordinary boundary record — `type:"user"`, `.message.content` a bare string whose
# first non-space characters are `<task-notification>` (20 records) or `<system-reminder>` — so it is
# distinguishable by that anchored prefix on the boundary record. A text-block array content, or the
# marker appearing mid-string (e.g. a "session is being continued" summary quoting one), does not count.
#
# SEPARATE metric (#2137): `r008_unverifiable` — tool calls the advisor could not check, because their
# response (assistant records with one `.message.id`) has no text block. It is the advisor's own count
# and never added into `r008_missing`. A turn whose announced prefixes cover all its calls counts 0.
#
# Location: ships with the homework skill, so it reaches installed projects. The advisor is resolved
# from this file's own path (`<project>/.claude/hooks/scripts/`), whatever the current directory is.
#
# Usage: .claude/skills/homework/scripts/count-r007-r008.sh <transcript.jsonl> [--json]
#
# Output (default): human-readable summary.
# Output (--json):  {"turns":N,"r007_missing":N,"r008_missing":N,"tool_use_after_tool_result_no_text":N,
#                    "r007_textless":N,"r007_textless_after_notification":N,"r008_unverifiable":N,
#                    "turns_not_judged":N}
#
# macOS zsh-invoked bash: no GNU-only flags; `mktemp -d` uses the BSD-compatible template form.

set -euo pipefail

# CDPATH is emptied: with an exported CDPATH, `cd <relative>` also prints the path it chose.
SCRIPT_DIR="$(CDPATH='' cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLAUDE_ROOT="$(CDPATH='' cd "${SCRIPT_DIR}/../../.." && pwd)"
ADVISOR="${CLAUDE_ROOT}/hooks/scripts/r007-r008-drift-advisor.sh"

usage() {
  echo "Usage: $(basename "$0") <transcript.jsonl> [--json]" >&2
}

if [ $# -lt 1 ]; then
  usage
  exit 1
fi

TRANSCRIPT="$1"
JSON_OUT=0
if [ "${2:-}" = "--json" ]; then
  JSON_OUT=1
elif [ $# -ge 2 ]; then
  usage
  exit 1
fi

if [ ! -f "$TRANSCRIPT" ]; then
  echo "count-r007-r008: transcript not found: $TRANSCRIPT" >&2
  exit 1
fi
if [ ! -f "$ADVISOR" ]; then
  echo "count-r007-r008: advisor script not found: $ADVISOR" >&2
  exit 1
fi
# An advisor without the counts mode would print its advisory text, or nothing: no numbers at all.
if ! grep -q 'OMCUSTOM_R007_COUNTS' "$ADVISOR"; then
  echo "count-r007-r008: the advisor script is older than this script (no counts mode): $ADVISOR" >&2
  exit 1
fi
if ! command -v jq >/dev/null 2>&1; then
  echo "count-r007-r008: jq is required" >&2
  exit 1
fi
if ! command -v bash >/dev/null 2>&1; then
  echo "count-r007-r008: bash is required to invoke the advisor" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/count-r007-r008.XXXXXX")"
cleanup() {
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

CANONICAL="${WORK_DIR}/canonical.jsonl"
META="${WORK_DIR}/meta.tsv"
CUTPOINTS_FILE="${WORK_DIR}/cutpoints.txt"
NOTIF_FILE="${WORK_DIR}/notification_boundaries.txt"
WINDOWS_FILE="${WORK_DIR}/windows.tsv"
WINDOW="${WORK_DIR}/count.jsonl"

# ── Canonicalize: one output line per line of the transcript, so that the index of a record is its
# line number in the file. A line that is not a JSON object (broken, blank, another JSON value)
# becomes `null`: the passes below see no role in it, as the advisor skips it. --rawfile and not -R, which
# breaks a character on the border of its 4,095-byte blocks. The newline at the end of the file gives one
# more `null`, which no pass counts.
# A jq that fails (out of memory, for example) may have written part of the lines: no counts then.
if ! jq -n -c --rawfile raw "$TRANSCRIPT" '
  $raw | split("\n")[]
  | (fromjson? // null) | if type == "object" then . else null end
' > "$CANONICAL" 2>/dev/null; then
  echo "count-r007-r008: jq could not read the transcript: $TRANSCRIPT" >&2
  exit 1
fi

if ! grep -qv '^null$' "$CANONICAL"; then
  echo "count-r007-r008: no parseable JSON records in $TRANSCRIPT" >&2
  exit 1
fi

# ── Turn-boundary metadata: per line index, is it an assistant record, and is it a boundary?
# `isSidechain: true` and `type == "api-request-blob"` records are excluded from both checks
# (`$is_conv` = a conversation line) — mirrors the advisor's sidechain and blob filters (see comment
# block above). Denylist chosen: in the review corpus, records with `.message.role` were type user
# 10606 / assistant 19846 / api-request-blob 351, none lacking `.type` (#1882 review). ──
jq -s -r '
  . as $L
  | range(0; ($L | length)) as $i
  | ((($L[$i].isSidechain? // false) != true) and (($L[$i].type? // "") != "api-request-blob")) as $is_conv
  | [ $i,
      (if $is_conv and ($L[$i].message.role? == "assistant") then 1 else 0 end),
      (if $is_conv and ($L[$i].message.role? == "user")
          and ( (($L[$i].message.content? // "" | type) == "string")
                or (([ $L[$i].message.content[]? | select(.type? == "tool_result") ] | length) == 0) )
       then 1 else 0 end)
    ] | @tsv
' "$CANONICAL" > "$META"

# ── Notification boundaries (#1954 찐빠 #1): 0-indexed canonical lines that are boundary records whose
# content is a bare string starting with a notification marker (see header). Same $is_conv and
# boundary test as the META pass above.
jq -s -r '
  . as $L
  | range(0; ($L | length)) as $i
  | $L[$i] as $r
  | select((($r.isSidechain? // false) != true) and (($r.type? // "") != "api-request-blob")
           and ($r.message.role? == "user")
           and (($r.message.content? | type) == "string")
           and ($r.message.content | test("^\\s*<(task-notification|system-reminder)>")))
  | $i
' "$CANONICAL" > "$NOTIF_FILE"

TOTAL_LINES=$(wc -l < "$CANONICAL" | tr -d '[:space:]')

# ── Derive cut points: the 0-indexed CANONICAL-line where each turn ENDS. A turn ends either
# right before the next boundary, or at end-of-file for a still-open trailing turn — in both
# cases only when the span since the previous cut contains at least one assistant record (a
# run of consecutive user-boundary lines with nothing in between is not a "turn").
: > "$CUTPOINTS_FILE"
seen_assistant=0
cur_boundary=-1
while IFS=$'\t' read -r idx is_assistant is_boundary; do
  if [ "$is_boundary" = "1" ] && [ "$idx" != "0" ] && [ "$seen_assistant" = "1" ]; then
    printf '%s\t%s\n' "$((idx - 1))" "$cur_boundary" >> "$CUTPOINTS_FILE"
    seen_assistant=0
  fi
  if [ "$is_boundary" = "1" ]; then
    cur_boundary="$idx"
  fi
  if [ "$is_assistant" = "1" ]; then
    seen_assistant=1
  fi
done < "$META"
if [ "$seen_assistant" = "1" ]; then
  printf '%s\t%s\n' "$((TOTAL_LINES - 1))" "$cur_boundary" >> "$CUTPOINTS_FILE"
fi

# ── Separate metric: tool_use right after a tool_result with no text block (see header). One
# reduce over the canonical records; state = {after_tr, decided, n}. A role=="user" record
# (re)opens a segment and sets after_tr from its tool_result blocks; the first tool_use block or
# non-whitespace text block of the following assistant records decides the segment exactly once.
tool_use_no_text_total=$(
  jq -s '
    def is_conv: ((.isSidechain? // false) != true) and ((.type? // "") != "api-request-blob");
    def blocks: if ((.message.content? // "" | type) == "array") then (.message.content[]?) else empty end;
    reduce (.[] | select(is_conv and ((.message.role? == "assistant") or (.message.role? == "user")))) as $r
      ({after_tr: false, decided: true, n: 0};
       if $r.message.role == "user" then
         .after_tr = (([$r | blocks | select(type == "object" and .type? == "tool_result")] | length) > 0)
         | .decided = false
       elif (.after_tr and (.decided | not)) then
         ([$r | blocks | select(type == "object" and (.type? == "tool_use" or (.type? == "text" and ((.text? // "") | type == "string" and test("\\S")))))] | first) as $f
         | if $f == null then .
           else .decided = true | (if $f.type == "tool_use" then .n += 1 else . end) end
       else . end)
    | .n
  ' "$CANONICAL"
)

# ── Windows: per cut point, where the last 200 lines up to it lie in the transcript. ──
# `grep -b` prints the byte offset of every line; `cut` keeps the offset only. Line E of the cut point
# ends where line E+1 starts, the last line at the end of the file. A file that ends with a newline
# gives the canonical file one line more than it has, so the cut point of its trailing turn may lie
# one past the last line: the window is then the last 200 lines of the file. `head -c` limits the pass
# to the size measured here, so a transcript that grows meanwhile does not move the end of the file.
# Output per turn: boundary line index, byte offset of the window, its length in bytes.
# awk reads the cut points through ENVIRON, not -v, which would interpret backslashes in the path.
SIZE=$(wc -c < "$TRANSCRIPT" | tr -d '[:space:]')
if ! head -c "$SIZE" < "$TRANSCRIPT" | LC_ALL=C grep -a -b '' | LC_ALL=C cut -d: -f1 \
  | CUTPOINTS="$CUTPOINTS_FILE" SIZE="$SIZE" LC_ALL=C awk '
    function emit(e, end,    first) {
      first = e > 199 ? e - 199 : 1
      printf "%s\t%d\t%d\n", boundary[k], start[first % 201], end - start[first % 201]
      k++
    }
    BEGIN {
      while ((getline row < ENVIRON["CUTPOINTS"]) > 0) {
        split(row, f, "\t")
        n++
        at[n] = f[1] + 1
        boundary[n] = f[2]
      }
      k = 1
    }
    { start[NR % 201] = $1 }
    k <= n && at[k] == NR - 1 { emit(NR - 1, $1) }
    END {
      while (k <= n && (at[k] == NR || at[k] == NR + 1)) emit(NR, ENVIRON["SIZE"] + 0)
      if (k <= n) exit 1
    }
  ' > "$WINDOWS_FILE" \
  || [ "$(wc -l < "$WINDOWS_FILE")" -ne "$(wc -l < "$CUTPOINTS_FILE")" ]; then
  echo "count-r007-r008: could not find the lines of every turn in $TRANSCRIPT" >&2
  exit 1
fi

turns_scanned=0
r007_missing_total=0
r008_missing_total=0
r007_textless_total=0
r007_textless_after_notification_total=0
r008_unverifiable_total=0
turns_not_judged=0
counts_re=$'^([0-9]+)\t([0-9]+)\t([0-9]+)\t([0-9]+)$'

turn_no=0
while IFS=$'\t' read -r boundary_idx window_start window_len; do
  [ -n "$window_len" ] || continue
  turn_no=$((turn_no + 1))
  # `head` leaves before `tail` reaches the end of the transcript, hence `|| true`; the size test
  # below is what catches a short or failed copy.
  { tail -c "+$((window_start + 1))" < "$TRANSCRIPT" 2>/dev/null || true; } \
    | head -c "$window_len" > "$WINDOW"
  if [ "$(($(wc -c < "$WINDOW")))" -ne "$window_len" ]; then
    echo "count-r007-r008: could not copy the lines of turn ${turn_no} from $TRANSCRIPT" >&2
    exit 1
  fi

  # Every OMCUSTOM_* variable the advisor reads is unset or set here: an inherited one would make it
  # read another file, stay silent, or use the marker folder of the session.
  counts=$(
    unset OMCUSTOM_R007_ADVISOR OMCUSTOM_R007_MARKER_DIR OMCUSTOM_R008_REVERSE
    printf '{"session_id":"count","hook_event_name":"UserPromptSubmit"}' \
      | OMCUSTOM_R007_COUNTS=on OMCUSTOM_TRANSCRIPT_BASE="$WORK_DIR" bash "$ADVISOR" 2>/dev/null
  ) || counts=""

  turns_scanned=$((turns_scanned + 1))

  if [ -z "$counts" ]; then
    turns_not_judged=$((turns_not_judged + 1))
    continue
  fi
  if [[ ! "$counts" =~ $counts_re ]]; then
    echo "count-r007-r008: the advisor gave no counts for turn ${turn_no}" >&2
    exit 1
  fi
  r007_n="${BASH_REMATCH[1]}"
  r008_n="${BASH_REMATCH[2]}"
  textless_n="${BASH_REMATCH[3]}"
  unverifiable_n="${BASH_REMATCH[4]}"

  r007_missing_total=$((r007_missing_total + r007_n))
  r008_missing_total=$((r008_missing_total + r008_n))
  r007_textless_total=$((r007_textless_total + textless_n))
  r008_unverifiable_total=$((r008_unverifiable_total + unverifiable_n))
  if [ "$textless_n" -gt 0 ] && [ "$boundary_idx" != "-1" ] && grep -qx "$boundary_idx" "$NOTIF_FILE"; then
    r007_textless_after_notification_total=$((r007_textless_after_notification_total + textless_n))
  fi
done < "$WINDOWS_FILE"

if [ "$JSON_OUT" = "1" ]; then
  jq -cn \
    --argjson turns "$turns_scanned" \
    --argjson r007 "$r007_missing_total" \
    --argjson r008 "$r008_missing_total" \
    --argjson notext "$tool_use_no_text_total" \
    --argjson textless "$r007_textless_total" \
    --argjson textless_notif "$r007_textless_after_notification_total" \
    --argjson r008_unv "$r008_unverifiable_total" \
    --argjson not_judged "$turns_not_judged" \
    '{turns: $turns, r007_missing: $r007, r008_missing: $r008, tool_use_after_tool_result_no_text: $notext, r007_textless: $textless, r007_textless_after_notification: $textless_notif, r008_unverifiable: $r008_unv, turns_not_judged: $not_judged}'
else
  echo "turns scanned:       $turns_scanned"
  echo "R007 header missing: $r007_missing_total"
  echo "R008 prefix missing: $r008_missing_total"
  echo "tool_use after tool_result, no text: $tool_use_no_text_total"
  echo "R007 unverifiable (text-less turns): $r007_textless_total"
  echo "  of which after a notification:     $r007_textless_after_notification_total"
  echo "R008 unverifiable (calls in text-less responses): $r008_unverifiable_total"
  echo "turns not judged by the advisor: $turns_not_judged"
fi
