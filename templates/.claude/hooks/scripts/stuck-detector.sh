#!/bin/bash
set -euo pipefail
HOOK_START=$(date +%s%N 2>/dev/null || echo 0)

# Dependency check: exit silently if jq not available
command -v jq >/dev/null 2>&1 || exit 0

# Stuck Detector Hook
# Trigger: PostToolUse, tool matches "Edit|Write|Bash|Task|Agent"
# Purpose: Detect repetitive failure loops and advise recovery
# Protocol: stdin JSON -> process -> stdout pass-through
#   - exit 0: pass-through, or one JSON object for the model when an error keeps coming back
#   - exit 2: hard block (extreme stuck loops, >= HARD_BLOCK_THRESHOLD repetitions)

# Hard block threshold: consecutive identical operations before blocking
HARD_BLOCK_THRESHOLD=${CLAUDE_STUCK_THRESHOLD:-3}

# Determine if a Bash command is read-only (metadata/query only, no side effects).
# Conservative: any ambiguity (redirection, substitution, "||", or an
# unrecognized command/subcommand) is treated as NOT read-only (write).
# Compound commands chained with "&&", ";", or a single "|" are split into
# segments (#1629) — the whole command is read-only ONLY when EVERY segment
# is read-only; one write segment (or one unparseable/empty segment) makes
# the whole command a write.
# Used to exclude read-only Bash polling from Hard Block Checks 1 and 3
# (same-path / same-tool+target consecutive-repeat blocking). Hard Block
# Check 2 (same error hash) and the repeated-error advisory are intentionally
# unaffected: repeated errors are a genuine stuck signal regardless of
# read/write (issue #1625).

# Classify a SINGLE (non-compound) command segment as read-only. Callers
# (is_readonly_bash_command) are responsible for stripping ambiguous
# constructs and splitting compound commands before invoking this directly.
is_readonly_single_command() {
  local cmd="$1"
  if [ -z "$cmd" ]; then
    echo "false"
    return 0
  fi

  # A NEWLINE is a statement separator, so this function — which classifies a
  # SINGLE statement — must never see one: "read -ra" below stops at the first
  # newline, so "git status\nrm -rf build" used to be judged on "git status"
  # alone and came back read-only (#1647 M-5). Callers split on newlines
  # (Step 6); anything still multi-line here is ambiguous => write.
  case "$cmd" in
    *$'\n'*)
      echo "false"
      return 0
      ;;
  esac

  local parts=()
  read -ra parts <<< "$cmd"
  local w1="${parts[0]:-}"
  local w2="${parts[1]:-}"
  local w3="${parts[2]:-}"

  # Variable assignment prefix: "VAR=value" or "VAR=value cmd args".
  # A bare assignment has no side effect outside the shell; when followed by a
  # command, classify that command instead. Command substitutions inside the
  # RHS were already validated and replaced by is_readonly_bash_command (#1641).
  #
  # EXCEPTION (#1647 L-1): a few variables change WHICH program runs, or how it
  # is loaded, so the trailing command's NAME no longer describes what the
  # command does — "LD_PRELOAD=./evil.so ls" is not "ls", and "PATH=/tmp ls"
  # runs an arbitrary /tmp/ls. Assignments to those names are writes whether or
  # not a command follows them; an ordinary "FOO=1 ls" still defers to "ls".
  #
  # The git entry is the GLOB "GIT_*", not the three names GIT_DIR /
  # GIT_WORK_TREE / GIT_INDEX_FILE it replaced: git has many more variables
  # that run an arbitrary program (GIT_EXTERNAL_DIFF, GIT_PAGER, GIT_EDITOR,
  # GIT_SSH, GIT_*_COMMAND, ...) or relocate the repository, and enumerating
  # them one at a time keeps losing that race. GLOBIGNORE (changes which files
  # a glob expands to) and BASH_XTRACEFD (sends trace output to an arbitrary
  # descriptor, i.e. a file) are writes for the same reason.
  case "$w1" in
    [A-Za-z_]*=*)
      case "${w1%%=*}" in
        PATH|LD_*|DYLD_*|BASH_ENV|ENV|IFS|PROMPT_COMMAND|SHELLOPTS|BASHOPTS|GLOBIGNORE|BASH_XTRACEFD|GIT_*)
          echo "false"
          return 0
          ;;
      esac
      if [ "${#parts[@]}" -le 1 ]; then
        echo "true"
        return 0
      fi
      local rest_cmd="${cmd#*"$w1"}"
      rest_cmd="$(printf '%s' "$rest_cmd" | sed -e 's/^[[:space:]]*//')"
      is_readonly_single_command "$rest_cmd"
      return 0
      ;;
  esac

  case "$w1" in
    ls|cat|head|tail|grep|rg|wc|jq|md5|md5sum|type|which|echo|printf|pwd|date)
      echo "true"
      return 0
      ;;
    command)
      # "command" used to sit in the whitelist above, which made
      # "command rm -rf x" read-only (#1647 L-5) — it is a PREFIX around an
      # arbitrary program, not a program. Only the lookup forms ("command -v",
      # "command -V") are read-only. "builtin" and "exec" are deliberately
      # absent from the whitelist for the same reason: they fall through to the
      # "*)" write default below.
      case "$w2" in
        -v|-V)
          echo "true"
          ;;
        *)
          echo "false"
          ;;
      esac
      return 0
      ;;
    find)
      # Writing actions (#1647 L-5): -delete/-exec/-execdir remove or run
      # things, -ok/-okdir are the interactive forms of -exec, and
      # -fprint/-fprint0/-fprintf/-fls all CREATE a file. Each pattern is
      # wrapped in "*" on BOTH sides, so it matches the fragment ANYWHERE in
      # the command, not just as an option prefix: that is how the "dir"/"0"/
      # "f" variants ("-execdir", "-fprint0", "-okdir") are covered by a single
      # entry, and it also means an operand that merely CONTAINS the fragment
      # (e.g. "find . -name '*-exec*'") is classified as a write. That
      # over-match is the safe direction — a write verdict only ever tightens
      # blocking.
      case "$cmd" in
        *-delete*|*-exec*|*-fprint*|*-fls*|*-ok*)
          echo "false"
          ;;
        *)
          echo "true"
          ;;
      esac
      return 0
      ;;
    git)
      case "$w2" in
        status|log|diff|show|rev-parse|ls-files)
          echo "true"
          ;;
        tag|branch)
          # Only a bare query (no positional args, flags only) counts as read-only.
          # e.g. "git branch -a" / "git tag --sort=..." => read; "git branch foo"
          # or "git branch -D foo" => write (has a non-flag token).
          local ok="true"
          local i
          for ((i = 2; i < ${#parts[@]}; i++)); do
            case "${parts[$i]}" in
              -*) ;;
              *) ok="false" ;;
            esac
          done
          printf '%s\n' "$ok"
          ;;
        *)
          # fetch and all other subcommands (checkout/merge/rebase/push/...) => write
          echo "false"
          ;;
      esac
      return 0
      ;;
    gh)
      if [ "$w2" = "api" ]; then
        # GET-style only; any field/method-mutation flag => write
        case "$cmd" in
          *' -f '*|*' -F '*|*'--raw-field'*|*'--input'*|*' -X '*|*'--method'*)
            echo "false"
            ;;
          *)
            echo "true"
            ;;
        esac
      else
        case "$w3" in
          view|list)
            echo "true"
            ;;
          *)
            echo "false"
            ;;
        esac
      fi
      return 0
      ;;
    *)
      echo "false"
      return 0
      ;;
  esac
}

# Remove heredoc BODIES ("<<DELIM", "<<-'DELIM'") from a command, keeping the
# header line. A heredoc body is DATA, not statements: without this, the
# newline splitting in Step 6 (#1647 M-5) would classify every data line as a
# command and turn "cat <<'EOF' ... EOF" — read-only before #1647 — into a
# write. Herestrings ("<<<") are single-line and are NOT heredocs. An
# UNTERMINATED heredoc is unparseable, so a sentinel word is emitted instead
# and the caller classifies the command as a write. The same sentinel route is
# taken when the "<<" turns out to sit INSIDE a quoted string (see below).
_strip_heredoc_bodies() {
  local text="$1"
  local out="" line tok delim="" in_body=0
  local before_op dq sq
  # A literal single quote cannot be written inside the bracket expression of
  # the quote-counting expansion below, so hold one in a variable.
  local sq_char="'"
  # Same expression the extraction below used to hand to "sed -n -E", now fed
  # to bash's own "=~" (see the delimiter scan for why it moved).
  local delim_re="^.*[^<]<<-?[[:space:]]*[\"']?([A-Za-z_][A-Za-z0-9_]*)[\"']?.*\$"
  while IFS= read -r line; do
    if [ "$in_body" -eq 1 ]; then
      # "<<-" allows leading tabs before the terminator; accept leading
      # whitespace for either form. The trim is pure parameter expansion: as
      # "printf | sed" it cost TWO forks on every BODY line, which is the
      # dominant cost of a long heredoc (measured: a 1000-line body took
      # 1.8 s of hook latency, #1650 A).
      tok="${line#"${line%%[![:space:]]*}"}"
      tok="${tok%"${tok##*[![:space:]]}"}"
      if [ "$tok" = "$delim" ]; then
        in_body=0
      fi
      continue
    fi
    out="${out}${line}"$'\n'
    # A line with no "<<" can open no heredoc, so neither the forgery guard nor
    # the delimiter scan below has anything to find on it. Skipping them keeps
    # the extraction "sed" off every ordinary line, which used to run
    # unconditionally — two more forks per line (#1650 A). "delim" must still be
    # cleared here, or a delimiter captured on an EARLIER line would re-open a
    # body on this one.
    case "$line" in
      *'<<'*) ;;
      *) delim=""; continue ;;
    esac
    # A DELIMITER FORGERY guard: the extraction below has no idea whether the
    # "<<" it finds is shell syntax or literal text inside a quoted string, so
    # `echo "a << EOF"` followed by `rm -rf x` and a line reading `EOF` used to
    # hand the rm to the heredoc BODY — where it was dropped as data — and the
    # command came back read-only. Quote state is not tracked here, so rather
    # than guess, count the quotes preceding the "<<": an ODD number of " or '
    # means the "<<" is quoted, the command is unparseable by this function,
    # and the sentinel makes the CALLER classify the whole multi-line command
    # as a write. "${line%<<*}" strips the shortest matching suffix, i.e. it
    # yields the text before the LAST "<<" — the same occurrence the greedy
    # extraction regex below settles on.
    # The quote counts are parameter expansions rather than
    # "printf | tr | wc | tr" (four more forks per opener line): "${v//[^X]/}"
    # deletes everything that is not X, so the remaining LENGTH is the count.
    before_op="${line%<<*}"
    dq="${before_op//[^\"]/}"
    sq="${before_op//[^$sq_char]/}"
    if [ $(( ${#dq} % 2 )) -eq 1 ] || [ $(( ${#sq} % 2 )) -eq 1 ]; then
      printf '%s' "${out}__QUOTED_HEREDOC_OPENER__"$'\n'
      return 0
    fi
    # bash's "=~" runs the SAME POSIX ERE the "sed -n -E" here used to run —
    # both engines are leftmost-longest, so the greedy "^.*" still settles on
    # the LAST "<<" (verified against sed over 251 cases, #1656 E). Two forks
    # per opener line are saved, but the reason it moved is correctness: sed
    # aborts with "RE error: illegal byte sequence" on a line carrying invalid
    # UTF-8, and under "set -o pipefail" that non-zero pipeline killed the
    # whole hook. "=~" simply reports no match there.
    if [[ "$line" =~ $delim_re ]]; then
      delim="${BASH_REMATCH[1]}"
    else
      delim=""
    fi
    if [ -n "$delim" ]; then
      in_body=1
    fi
  done <<< "$text"
  if [ "$in_body" -eq 1 ]; then
    out="${out}__UNTERMINATED_HEREDOC__"$'\n'
  fi
  printf '%s' "$out"
}

# Maximum recursion depth for nested command substitution / loop bodies.
_RO_MAX_DEPTH=5
# Maximum command length that is parsed at all (see Step 0 below).
_RO_MAX_COMMAND_LEN=4000

is_readonly_bash_command() {
  local cmd="$1"
  local depth="${2:-0}"

  if [ "$depth" -gt "$_RO_MAX_DEPTH" ]; then
    echo "false"
    return 0
  fi

  # --- Step 0: length cap (M-4). The "$(...)" balance scan below walks the
  # remainder of the command ONE CHARACTER AT A TIME and rebuilds "$inner" on
  # every iteration, which is O(n^2) in the substitution's length (measured:
  # 5 KB => 0.9 s, 20 KB => 13.6 s of latency on a PostToolUse hook).
  # "$raw_command" is the only unbounded field left after the cap on
  # target_key, so cap it here. Nothing legitimately read-only is 4 KB long;
  # anything over the cap is classified as a write, i.e. the conservative side
  # (a read-only classification only ever RELAXES blocking).
  if [ "${#cmd}" -gt "$_RO_MAX_COMMAND_LEN" ]; then
    echo "false"
    return 0
  fi

  # sed applies "^" and "$" once PER LINE, so this trims every line of a
  # multi-line command — it is NOT the whole-string parameter-expansion trim
  # used in Step 6 and in _strip_heredoc_bodies, which is why it survived
  # #1650 A. The loop below reproduces the per-line form exactly: each line is
  # trimmed and re-terminated, then the trailing newlines are dropped the same
  # way the "$( )" around the old pipeline dropped them. Two forks are saved,
  # but the reason it changed (#1656 E) is correctness: sed aborts a multi-line
  # command with "RE error: illegal byte sequence" at the first invalid UTF-8
  # byte, and under "set -o pipefail" that non-zero pipeline killed the hook
  # outright — so a heredoc body carrying raw bytes could stop the classifier
  # before it ever reached a trailing "rm -rf". Parameter expansion has no
  # locale dependency.
  local trimmed="" tline
  while IFS= read -r tline; do
    tline="${tline#"${tline%%[![:space:]]*}"}"
    tline="${tline%"${tline##*[![:space:]]}"}"
    trimmed="${trimmed}${tline}"$'\n'
  done <<< "$cmd"
  while [ "${trimmed%$'\n'}" != "$trimmed" ]; do
    trimmed="${trimmed%$'\n'}"
  done
  cmd="$trimmed"
  if [ -z "$cmd" ]; then
    echo "false"
    return 0
  fi

  # --- Step 1: process substitution "<(...)" stays ambiguous => write. ---
  case "$cmd" in
    *'<('*)
      echo "false"
      return 0
      ;;
  esac

  # --- Step 2: command substitution "$(...)" / backticks.
  # Rather than treating them as an automatic write (#1641), extract the inner
  # command, classify it RECURSIVELY, and replace the substitution with the
  # inert placeholder "SUBST". A write inside the substitution (e.g.
  # "$(rm -rf /tmp/x)", "$(git push)") still makes the whole command a write.
  while :; do
    case "$cmd" in
      *'$('*)
        # The opener is held in a variable: bash 4.4-5.2 cannot parse a quoted
        # "$(" written inside a %%/# pattern (#2115).
        local sub_open='$('
        local before="${cmd%%"$sub_open"*}"
        local after="${cmd#*"$sub_open"}"
        # Balance-aware scan for the matching ")".
        local inner="" rest="" d=1 i ch
        for ((i = 0; i < ${#after}; i++)); do
          ch="${after:$i:1}"
          if [ "$ch" = "(" ]; then
            d=$((d + 1))
          elif [ "$ch" = ")" ]; then
            d=$((d - 1))
            if [ "$d" -eq 0 ]; then
              rest="${after:$((i + 1))}"
              break
            fi
          fi
          inner="${inner}${ch}"
        done
        if [ "$d" -ne 0 ]; then
          # Unbalanced => unparseable => conservative write.
          echo "false"
          return 0
        fi
        if [ "$(is_readonly_bash_command "$inner" $((depth + 1)))" != "true" ]; then
          echo "false"
          return 0
        fi
        cmd="${before}SUBST${rest}"
        ;;
      *'`'*)
        # Backticks do not nest; take the text between the first pair.
        local b_before="${cmd%%'`'*}"
        local b_after="${cmd#*'`'}"
        case "$b_after" in
          *'`'*) ;;
          *) echo "false"; return 0 ;;
        esac
        local b_inner="${b_after%%'`'*}"
        local b_rest="${b_after#*'`'}"
        if [ "$(is_readonly_bash_command "$b_inner" $((depth + 1)))" != "true" ]; then
          echo "false"
          return 0
        fi
        cmd="${b_before}SUBST${b_rest}"
        ;;
      *)
        break
        ;;
    esac
  done

  # --- Step 3: strip harmless redirections BEFORE the ">" write check.
  # "2>&1", ">/dev/null", "2>/dev/null", "1>/dev/null", "&>/dev/null" produce no
  # observable side effect. Any OTHER ">" (a real file write) remains a write.
  # ">&N" is stripped ONLY for N in {1,2} (stdout/stderr). An arbitrary
  # descriptor writes wherever that fd was opened, so "cat x >&3" stays a write
  # (#1647 L-2). The trailing "[^0-9]" / "$" guard stops ">&10" from being read
  # as ">&1" plus a stray "0"; the two expressions differ only in whether the
  # redirection is followed by another character or ends the command.
  local stripped
  stripped="$(printf '%s' "$cmd" \
    | sed -E 's/[0-9]?>&[12]([^0-9])/ \1/g; s/[0-9]?>&[12]$/ /; s#[0-9]?&?>[[:space:]]*/dev/null# #g')"
  case "$stripped" in
    *'>'*)
      echo "false"
      return 0
      ;;
  esac
  cmd="$stripped"

  # --- Step 4: "||" is still NOT decomposed (which branch runs depends on the
  # first segment's exit code) => write. Preserved from #1629.
  case "$cmd" in
    *'||'*)
      echo "false"
      return 0
      ;;
  esac

  # --- Step 5: for / while loops (#1641).
  # Normalize ";do" / ";done" spacing, then classify the header and the
  # "do ... done" body separately. Both must be read-only.
  case "$cmd" in
    for\ *|while\ *)
      local norm
      norm="$(printf '%s' "$cmd" | sed -E 's/;[[:space:]]*do([[:space:]]|$)/ ; do /g; s/;[[:space:]]*done/ ; done/g')"
      case "$norm" in
        *' do '*'done'*) ;;
        *) echo "false"; return 0 ;;
      esac
      local head="${norm%% do *}"
      local tail_part="${norm#* do }"
      local body="${tail_part%done*}"
      head="$(printf '%s' "$head" | sed -e 's/[[:space:]]*;[[:space:]]*$//')"
      body="$(printf '%s' "$body" | sed -e 's/[[:space:]]*;[[:space:]]*$//')"

      case "$head" in
        # "for VAR in <words>" — pure iteration, no side effect. The <words>
        # already had any substitution validated in Step 2.
        for\ [A-Za-z_]*\ in\ *)
          ;;
        while\ *)
          # The while CONDITION is a real command — classify it.
          local wcond="${head#while }"
          if [ "$(is_readonly_bash_command "$wcond" $((depth + 1)))" != "true" ]; then
            echo "false"
            return 0
          fi
          ;;
        *)
          echo "false"
          return 0
          ;;
      esac

      is_readonly_bash_command "$body" $((depth + 1))
      return 0
      ;;
  esac

  # --- Step 6: compound command — split on "&&", ";", a single "|", or a
  # NEWLINE and require EVERY segment to be read-only (#1629, #1647 M-5).
  # A newline separates statements exactly like ";"; before #1647 it was not a
  # separator at all, so a multi-line command fell through to
  # is_readonly_single_command, whose "read -ra" only ever saw the FIRST line
  # ("git status\nrm -rf build" => read-only).
  #
  # Order matters: the ">" (Step 3) and "||" (Step 4) checks above still ran
  # against the FULL text including any heredoc body, so those verdicts are
  # unchanged. Heredoc bodies are dropped only here, right before the split.
  # CR / CRLF are newlines too.
  cmd="${cmd//$'\r\n'/$'\n'}"
  cmd="${cmd//$'\r'/$'\n'}"
  if [[ "$cmd" == *$'\n'* ]]; then
    # A heredoc body needs a following line, so only a MULTI-LINE command can
    # have one — checking "<<" on a single-line command would misread a literal
    # "<<" (e.g. `echo "a << b"`) as an opener.
    case "$cmd" in
      *'<<'*)
        cmd="$(_strip_heredoc_bodies "$cmd")"
        ;;
    esac
    # A BLANK line is not a statement, so drop blank lines before splitting;
    # otherwise they would look like an empty — i.e. ambiguous — segment. A
    # genuinely empty segment from a trailing ";" or "&&" still means write.
    cmd="$(printf '%s' "$cmd" | sed -e '/^[[:space:]]*$/d')"
    if [ -z "$cmd" ]; then
      echo "false"
      return 0
    fi
  fi
  if [[ "$cmd" == *'&&'* || "$cmd" == *';'* || "$cmd" == *'|'* || "$cmd" == *$'\n'* ]]; then
    local normalized="$cmd"
    normalized="${normalized//&&/$'\n'}"
    normalized="${normalized//;/$'\n'}"
    normalized="${normalized//|/$'\n'}"
    local seg
    while IFS= read -r seg; do
      # Pure parameter expansion, not "printf | sed": each segment is a single
      # line, so the two forms trim identically, but the sed form spent two
      # forks on EVERY segment of a multi-line command (measured: 300
      # newline-separated segments took 0.8 s of hook latency, #1650 A).
      seg="${seg#"${seg%%[![:space:]]*}"}"
      seg="${seg%"${seg##*[![:space:]]}"}"
      if [ -z "$seg" ]; then
        echo "false"
        return 0
      fi
      if [ "$(is_readonly_single_command "$seg")" != "true" ]; then
        echo "false"
        return 0
      fi
    done <<< "$normalized"
    echo "true"
    return 0
  fi

  is_readonly_single_command "$cmd"
}

input=$(cat)

# A hook must never crash the tool call it observes. stdin that is not a JSON
# OBJECT — empty, a bare scalar, a JSON array, truncated, or not JSON at all —
# carries no tool record, and the very first "jq -r" below died on it; with
# "set -euo pipefail" that took the WHOLE hook down with rc=5 (#1650 B).
# Swallow it instead: exit 0 with no stdout, exactly as if the hook had not
# run: such a payload has the extraction mode "none" below, or makes jq fail.
# Common string fields can share one jq producer. Unusual types and embedded
# NUL retain the original extraction path: command substitution has platform-
# specific NUL handling, and independent jq failures are part of the contract.
JQ_EXTRACTION_MODE='(if type != "object" then "none"
  elif any(.. | strings; contains("\u0000")) then "legacy"
  elif ((.tool_name // "unknown" | type) != "string") then "legacy"
  elif ((.tool_input != null) and ((.tool_input | type) != "object")) then "legacy"
  elif ((.tool_output != null) and ((.tool_output | type) != "object")) then "legacy"
  elif ((.tool_response != null) and ((.tool_response | type) != "object")) then "legacy"
  elif ((.tool_input.file_path // "" | type) != "string")
    or ((.tool_input.command // "" | type) != "string")
    or ((.tool_input.old_string // .tool_input.content // .tool_input.new_string // "" | type) != "string")
  then "legacy" else "batched" end)'

# NUL-delimited fields are safe only after the guard above excludes embedded
# NUL. A final producer-status record makes jq failures observable; process
# substitution alone would discard its exit status. jq -j preserves -r scalar
# rendering without an added newline; trim actual trailing LF just as $(...) did.
_read_stuck_fields() {
  local filter="$1" field status
  STUCK_FIELDS=()
  while IFS= read -r -d '' field; do
    while [[ "$field" == *$'\n' ]]; do field="${field%$'\n'}"; done
    STUCK_FIELDS[${#STUCK_FIELDS[@]}]="$field"
  done < <(
    if printf '%s' "$input" | jq -j "$filter"; then
      printf '%s\0' '__OMCUSTOM_JQ_STATUS__0'
    else
      printf '__OMCUSTOM_JQ_STATUS__%s\0' "$?"
    fi
  )
  status="${STUCK_FIELDS[${#STUCK_FIELDS[@]}-1]:-}"
  case "$status" in
    __OMCUSTOM_JQ_STATUS__*) status="${status#__OMCUSTOM_JQ_STATUS__}" ;;
    *) return 1 ;;
  esac
  unset "STUCK_FIELDS[$((${#STUCK_FIELDS[@]} - 1))]"
  return "$status"
}

TARGET_KEY_CAP=1000

# PostToolUse carries "tool_response", never "tool_output" (#1775; probe: CC
# 2.1.310, "claude -p", one run, model haiku). Measured Bash shape: object
# {interrupted,isImage,noOutputExpected,stderr,stdout}; no measured PostToolUse
# shape has is_error. Bash failures arrive via PostToolUseFailure (a Bash exit 3
# produced PostToolUseFailure with error "Exit code 3"), which this hook is not
# wired to, so the is_error path stays inert for Bash. Read tool_response first;
# ".tool_output" is a legacy fallback only. A non-object tool_response routes to
# the "legacy" extraction path (see extraction_mode) and is used as text only
# when it is a string.
JQ_IS_ERROR='((.tool_response | if type == "object" then .is_error else null end) // .tool_output.is_error // false)'
# The preview holds at most 200 bytes and ends on a character border: of 200 characters, those over the
# limit go (a character has at most 4 bytes, so the number removed per round is never too high).
JQ_OUTPUT_PREVIEW='(((.tool_response) as $r
  | if ($r | type) == "object" and (($r.stdout | type) == "string") then $r.stdout
    elif ($r | type) == "string" then $r
    else (.tool_output.output // "") end
  | tostring)[0:200]
  | until(utf8bytelength <= 200; .[0:length - ((utf8bytelength - 200) / 4 | ceil)]))'

truncate_key() {
  local v="$1"
  if [ "${#v}" -gt "$TARGET_KEY_CAP" ]; then
    printf '%s' "${v:0:$TARGET_KEY_CAP}#len=${#v}"
  else
    printf '%s' "$v"
  fi
}

# One jq call decides the mode and prints every field: the mode, then (batched only) tool name,
# target, error flag, output preview, command and edit hash. Batched extraction changes no
# classifier or detector inputs. JQ_OUTPUT_PREVIEW caps the preview at 200 bytes.
extraction_mode=""
if _read_stuck_fields "$JQ_EXTRACTION_MODE"' as $mode
  | if $mode != "batched" then $mode, "\u0000" else
    $mode, "\u0000",
    (.tool_name // "unknown"), "\u0000",
    (if (.tool_name // "unknown") == "Bash"
      then (.tool_input.command // .tool_input.file_path // "")
      else (.tool_input.file_path // "") end), "\u0000",
    '"$JQ_IS_ERROR"', "\u0000",
    '"$JQ_OUTPUT_PREVIEW"', "\u0000",
    (.tool_input.command // ""), "\u0000",
    (if (.tool_name == "Edit" or .tool_name == "Write")
     then ((.tool_input.old_string // .tool_input.content // .tool_input.new_string // "")
       | gsub("[[:space:]]+"; " ") | ltrimstr(" ") | rtrimstr(" ")
       | (length as $l | if $l <= 120 then "\($l)#\(.)"
          else ((explode | add // 0) as $sum
            | "\($l)#\($sum)#\(.[0:80])#\(.[-40:])") end))
     else "" end), "\u0000" end' 2>/dev/null; then
  case "${#STUCK_FIELDS[@]}:${STUCK_FIELDS[0]:-none}" in
    7:batched) extraction_mode="batched" ;;
    1:legacy) extraction_mode="legacy" ;;
    0:none | 1:none) exit 0 ;;
  esac
fi
if [ -z "$extraction_mode" ]; then
  # jq failed, or stdin holds more than one JSON document. The guard alone tells a payload that is
  # not a record (exit 0) from a jq that failed on a good one: the latter must not switch the
  # detection off, so it goes through the separate calls, which stop the hook when they fail too.
  printf '%s' "$input" \
    | jq -er "$JQ_EXTRACTION_MODE"' | if . == "none" then false else . end' >/dev/null 2>&1 || exit 0
  extraction_mode="legacy"
fi

if [ "$extraction_mode" = "batched" ]; then
  tool_name="${STUCK_FIELDS[1]}"
  if [ "$tool_name" = "Bash" ]; then
    file_path=""
    target_key=$(truncate_key "${STUCK_FIELDS[2]}")
  else
    file_path_full="${STUCK_FIELDS[2]}"
    file_path=$(printf '%s' "$file_path_full" | head -c "$TARGET_KEY_CAP" || true)
    target_key=$(truncate_key "$file_path_full")
  fi
  is_error="${STUCK_FIELDS[3]}"
  output_preview="${STUCK_FIELDS[4]}"
  raw_command="${STUCK_FIELDS[5]}"
  edit_hash="${STUCK_FIELDS[6]}"
else
# Extract tool info
tool_name=$(printf '%s' "$input" | jq -r '.tool_name // "unknown"')
# Bash commands are NOT files. Feeding tool_input.command into file_path made
# the hard-block message report a command fragment as a "file" and let Check 1
# ("Same file ... edited") fire on Bash at all (#1641). Keep the command text in
# a SEPARATE field (target_key) so tool+target repetition detection (Check 3 /
# Signal 3) still works, while the file-oriented checks see nothing for Bash.
#
# 1000 (was 300, originally 120): a short cutoff let two genuinely different
# long Bash commands collide on their shared prefix, causing a false-positive
# same-path/same-tool+target hard-block (#1629). Truncation alone can never
# remove that collision class, so truncate_key() ALSO appends the ORIGINAL
# length: two values that share the capped prefix but differ in total length
# no longer produce the same key (M-3).

if [ "$tool_name" = "Bash" ]; then
  file_path=""
  # ".tool_input.file_path" is a defensive fallback only: the real Bash tool has
  # no file_path parameter, but a caller (or a test fixture) may still supply one
  # as the target identifier. The command text wins whenever it is present.
  target_key=$(truncate_key "$(printf '%s' "$input" | jq -r '.tool_input.command // .tool_input.file_path // ""')")
else
  file_path_full=$(printf '%s' "$input" | jq -r '.tool_input.file_path // ""')
  # file_path is display/guard only (basename in the messages); target_key is
  # the value matched against history, so only it carries the length tag.
  # "|| true": same broken-pipe class as output_preview below (#1647 M-6) —
  # an over-cap file_path would make head close the pipe and take the hook
  # down through pipefail. The captured bytes are unaffected.
  file_path=$(printf '%s' "$file_path_full" | head -c "$TARGET_KEY_CAP" || true)
  target_key=$(truncate_key "$file_path_full")
fi
is_error=$(printf '%s' "$input" | jq -r "$JQ_IS_ERROR")
# "head -c 200" closes the pipe after 200 bytes. Once tool_output.output is
# larger than the pipe buffer (~64 KB), jq keeps writing, dies of SIGPIPE
# (exit 141), and "set -o pipefail" + "set -e" aborted the ENTIRE hook before
# the history entry was ever appended — a 300 KB tool output silently erased
# the record it was supposed to create (#1647 M-6). Two independent guards:
# (a) slice inside jq so nothing large is piped at all, and (b) "|| true" so a
# broken pipe can never again take the hook down. jq already caps one
# document at 200 bytes; head limits the sum when stdin holds several.
output_preview=$(printf '%s' "$input" \
  | jq -r "$JQ_OUTPUT_PREVIEW" \
  | head -c 200 || true)
raw_command=$(printf '%s' "$input" | jq -r '.tool_input.command // ""')

# Distinguish "the same file edited 3 times with DIFFERENT content" (a normal
# incremental-edit workflow — the #1641 false positive) from "the same edit
# repeated 3 times" (a genuine stuck loop). Only the latter should hard-block.
# #1649: the original alphanumerics-only + 120-char-cut key had two defects —
# (M-1) edits differing only in punctuation/whitespace (e.g. re-aligning a
# markdown table) collapsed to the SAME key and were falsely blocked as
# "identical", and (M-2) Write calls sharing a long identical prefix (e.g.
# frontmatter) collided after the 120-char cut even when the body differed.
# New spec: collapse whitespace runs to one space (still deterministic,
# platform-independent, no md5sum) but PRESERVE punctuation, then key on
# "<len>#<full>" when the normalized string is <=120 chars (short strings fit
# whole, so no sum is needed), else "<len>#<codepoint sum>#<first 80 chars>
# #<last 40 chars>" — length + codepoint sum + head/tail. Adversarial review
# found the length+head+tail-only key (no sum) still collides when a
# same-length middle-only substitution falls entirely outside both the head
# and tail windows (e.g. this repo's own count/version-bump Writes: 80 "A"s +
# "version-115-count" + 40 "Z"s vs "...-116-..." vs "...-117-..." — all 137
# chars, identical head/tail). The codepoint sum changes whenever the changed
# substring's characters change, so a substitution is now caught by the sum;
# a same-sum transposition of the middle segment can still collide — an
# accepted residual risk, not fully eliminated.
edit_hash=""
if [ "$tool_name" = "Edit" ] || [ "$tool_name" = "Write" ]; then
  edit_hash=$(printf '%s' "$input" \
    | jq -r '(.tool_input.old_string // .tool_input.content // .tool_input.new_string // "")
             | gsub("[[:space:]]+"; " ") | ltrimstr(" ") | rtrimstr(" ")
             | (length as $l
                | if $l <= 120 then "\($l)#\(.)"
                  else ((explode | add // 0) as $sum
                        | "\($l)#\($sum)#\(.[0:80])#\(.[-40:])")
                  end)')
fi

fi

# History entries are written by jq, so their "path" values are JSON-ENCODED.
# Matching them requires the SAME encoding, not the raw text: a raw value
# containing a quote (common in Bash commands) can never match the encoded
# form. The previous BRE escaping was doubly broken — in POSIX BRE "( ) + ? { |"
# are literals, so escaping them turned them INTO operators and silently
# stopped matching. Encode once here and match with grep -F (fixed string).
# JSON-encoded literals contain no raw NUL or LF, including legacy fields.
encoded_matches=()
while IFS= read -r -d '' encoded_match; do
  encoded_matches[${#encoded_matches[@]}]="$encoded_match"
done < <(
  if jq -nj --arg path "$target_key" --arg edit "$edit_hash" \
    '($path | tojson), "\u0000", ($edit | tojson), "\u0000"'; then
    printf '%s\0' '__OMCUSTOM_JQ_STATUS__0'
  else
    printf '__OMCUSTOM_JQ_STATUS__%s\0' "$?"
  fi
)
encoded_status="${encoded_matches[${#encoded_matches[@]}-1]:-}"
case "$encoded_status" in
  __OMCUSTOM_JQ_STATUS__0) ;;
  __OMCUSTOM_JQ_STATUS__*) exit "${encoded_status#__OMCUSTOM_JQ_STATUS__}" ;;
  *) exit 1 ;;
esac
[ "${#encoded_matches[@]}" -eq 3 ] || exit 1
target_key_json="${encoded_matches[0]}"
edit_hash_json="${encoded_matches[1]}"
path_match="\"path\":${target_key_json}"

# #1649 follow-up: edit_hash now preserves punctuation (see the edit_hash
# comment above), so it can contain quotes/backslashes just like a Bash
# command can. It is written to history the same JSON-encoded way "path" is
# (--arg ehash "$edit_hash" -> jq serializes it), so Check 1 / Check 3 below
# must match it with the SAME JSON-encoded literal, not the raw string — same
# fix as path_match above, applied to edit_hash.
# edit_hash_json was encoded together with target_key_json above.
edit_hash_match="\"edit_hash\":${edit_hash_json}"

is_readonly="false"
if [ "$tool_name" = "Bash" ]; then
  is_readonly=$(is_readonly_bash_command "$raw_command")
fi

# BEGIN omcustom-state-dir (#2048)
# Per-user state directory, identical in every caller and in omcustom-state-dir.sh (pinned by
# tests/unit/core/hooks-state-dir-2048.test.ts). A non-empty OMCUSTOM_STATE_DIR is used verbatim:
# not created, not checked (#2021). Otherwise the directory is <base>/omcustom-state-<uid>, with
# the uid from `id -u` (never the inherited UID/EUID). On darwin base is `getconf
# DARWIN_USER_TEMP_DIR` without its trailing slash and there is no /tmp fallback: a failed or
# non-absolute answer is a refusal. Elsewhere base is /tmp. The base must pass the
# omcustom-state-io parent rule (owned by this uid, or sticky and owned by root); on darwin it must
# be this uid's own (the per-user T/). Then `mkdir -m 700` (an existing name is left as it is) and
# ONE lstat (`find -P` never follows a link) must print the name back as a directory owned by this
# uid with owner rwx and no group or other bit; setuid, setgid and sticky are tolerated, as in
# context-pack-injector.sh. Off darwin an extended ACL (`ls -ld` mode string ending in `+`) is
# refused; this relies on an `ls` that marks ACLs with `+` (GNU coreutils does; busybox `ls` does
# not, so there an ACL goes undetected). On darwin that per-call ACL scan is skipped: the parent
# T/ is user-only, so no other user can reach the name. Accepted risk off darwin: another uid can
# pre-create /tmp/omcustom-state-<uid> (squat); that only forces a refusal, never a shared dir,
# so the state-backed gates fail open, session-env-check.sh tells the model at SessionStart, and
# the recovery is OMCUSTOM_STATE_DIR=<a dir you own, mode 0700>. Nothing is chmod-ed, followed,
# deleted or copied. Result: OMC_STATE_DIR; on refusal
# OMC_STATE_DIR=/dev/null/omcustom-state-refused (every path under it fails), _omc_state_refused=1,
# _omc_state_refused_reason says why and _omc_state_refused_path names the refused dir (empty when
# there was no usable base).
# shellcheck disable=SC2034 # each caller reads only the part of the result it needs
{
  _omc_state_refused=0
  _omc_state_refused_path=""
  _omc_state_refused_reason=""
  if [ -n "${OMCUSTOM_STATE_DIR:-}" ]; then
    OMC_STATE_DIR=$OMCUSTOM_STATE_DIR
  else
    OMC_STATE_DIR=""
    _omc_sd_uid=$(command id -u 2>/dev/null) || _omc_sd_uid=""
    case "$_omc_sd_uid" in '' | *[!0-9]*) _omc_sd_uid="" ;; esac
    _omc_sd_darwin=""
    _omc_sd_base=/tmp
    case "${OSTYPE:-}" in
      darwin*)
        _omc_sd_darwin=1
        _omc_sd_base=$(command getconf DARWIN_USER_TEMP_DIR 2>/dev/null) || _omc_sd_base=""
        while [ "${_omc_sd_base%/}" != "$_omc_sd_base" ]; do _omc_sd_base=${_omc_sd_base%/}; done
        ;;
    esac
    _omc_sd_d="$_omc_sd_base/omcustom-state-$_omc_sd_uid"
    case "$_omc_sd_base" in '' | [!/]* | *[[:cntrl:]]*) _omc_sd_base="" ;; esac
    if [ -z "$_omc_sd_uid" ]; then
      _omc_state_refused_reason='the uid is unavailable (id -u failed)'
    elif [ -z "$_omc_sd_base" ]; then
      _omc_state_refused_reason='getconf DARWIN_USER_TEMP_DIR failed or printed no absolute path'
    elif [ ! -O "$_omc_sd_base" ] && { [ -n "$_omc_sd_darwin" ] || [ ! -k "$_omc_sd_base" ] ||
      [ -z "$(command find "$_omc_sd_base/" -prune -user 0 2>/dev/null)" ]; }; then
      _omc_state_refused_reason="its parent is not owned by uid $_omc_sd_uid (nor, off darwin, sticky and owned by root)"
    else
      { command mkdir -m 700 "$_omc_sd_d"; } 2>/dev/null || true
      if [ "$(command find "$_omc_sd_d" -prune -type d -user "$_omc_sd_uid" -perm -0700 ! -perm -0040 \
        ! -perm -0020 ! -perm -0010 ! -perm -0004 ! -perm -0002 ! -perm -0001 2>/dev/null)" = "$_omc_sd_d" ]; then
        if [ -n "$_omc_sd_darwin" ]; then
          OMC_STATE_DIR=$_omc_sd_d
        else
          _omc_sd_ms=$(command ls -ld "$_omc_sd_d" 2>/dev/null) || _omc_sd_ms=""
          case "${_omc_sd_ms%% *}" in
            d?????????+*) _omc_state_refused_reason='carries an extended ACL' ;;
            d?????????*) OMC_STATE_DIR=$_omc_sd_d ;;
            *) _omc_state_refused_reason='its ACL state cannot be verified (ls -ld failed)' ;;
          esac
        fi
      elif [ -L "$_omc_sd_d" ]; then
        _omc_state_refused_reason='is a symbolic link'
      elif [ ! -e "$_omc_sd_d" ]; then
        _omc_state_refused_reason='does not exist and could not be created'
      elif [ ! -d "$_omc_sd_d" ]; then
        _omc_state_refused_reason='is not a directory'
      elif ! command -v find >/dev/null 2>&1; then
        _omc_state_refused_reason='cannot be verified (find is unavailable)'
      elif [ "$(command ls -ldn "$_omc_sd_d" 2>/dev/null | command awk '{ print $3 }')" != "$_omc_sd_uid" ]; then
        _omc_state_refused_reason="is not owned by uid $_omc_sd_uid"
      else
        _omc_state_refused_reason='has a mode other than owner-only (owner rwx missing or a group/other bit set)'
      fi
    fi
    if [ -z "$OMC_STATE_DIR" ]; then
      OMC_STATE_DIR=/dev/null/omcustom-state-refused
      _omc_state_refused=1
      [ -z "$_omc_sd_base" ] || _omc_state_refused_path=$_omc_sd_d
    fi
  fi
}
# END omcustom-state-dir

# Session-scoped history. Path precedence (#2021): OMCUSTOM_STUCK_HISTORY_FILE, else
# the per-user state directory (OMC_STATE_DIR, #2048). The perf log is always in the state directory.
HISTORY_FILE="${OMCUSTOM_STUCK_HISTORY_FILE:-${OMC_STATE_DIR}/.claude-tool-history-${PPID}}"
PERF_LOG="${OMC_STATE_DIR}/.claude-hook-perf-${PPID}.log"

# Create entry
timestamp=$(date -u +%Y-%m-%dT%H:%M:%SZ)

# Generate error hash for deduplication (first 50 chars of error)
error_hash=""
if [ "$is_error" = "true" ]; then
  error_hash=$(printf '%s' "$output_preview" | head -c 50 | md5sum 2>/dev/null | cut -d' ' -f1 || printf '%s\n' "unknown")
fi

# "path" holds $target_key — a file path for file tools, the command text for
# Bash (#1641). Keeping Bash commands in this field preserves Check 3 / Signal 3
# repetition detection while file_path stays empty for Bash.
entry=$(jq -cn \
  --arg ts "$timestamp" \
  --arg tool "$tool_name" \
  --arg path "$target_key" \
  --arg err "$is_error" \
  --arg hash "$error_hash" \
  --arg ehash "$edit_hash" \
  --arg preview "$output_preview" \
  --arg readonly "$is_readonly" \
  '{timestamp: $ts, tool: $tool, path: $path, is_error: $err, error_hash: $hash, edit_hash: $ehash, preview: $preview, readonly: $readonly}')

# BEGIN omcustom-state-io (#2021)
# Predictable state-file I/O, identical in every caller (pinned by
# tests/unit/core/hooks-state-io-2021-append.test.ts). A path is usable only when its parent is
# owned by this uid, or is sticky and owned by root, and one lstat (`find -P`, never following a
# link) sees a regular file owned by this uid with link count 1; then only root or this uid can
# rename or unlink that name before we use it. Nothing is created, written or read under any other
# parent. The uid comes from `id -u`, never from the inherited UID/EUID. Refusals are silent and
# return 0; only state_append returns non-zero (1, missing parent, #1800), and not even that after
# the omcustom-state-dir block refused the state directory (_omc_state_refused=1, #2048). Nothing
# here opens a FIFO, device or directory, follows a final symlink, or exits the hook. Without `id`
# or `find` on PATH every helper refuses.
_omc_uid=$(command id -u 2>/dev/null) || _omc_uid=""
case "$_omc_uid" in '' | *[!0-9]*) _omc_uid="" ;; esac
_omc_parent() {
  case "$1" in
    */*) _omc_d=${1%/*}; [ -n "$_omc_d" ] || _omc_d=/ ;;
    *) _omc_d=. ;;
  esac
}
# _omc_parent_ok PATH -> rc 0 when the parent of PATH is owned by this uid, or is sticky and
# owned by root (condition only).
_omc_parent_ok() {
  [ -n "$_omc_uid" ] || return 1
  _omc_parent "$1"
  [ -O "$_omc_d" ] && return 0
  [ -k "$_omc_d" ] && [ -n "$(command find "$_omc_d/" -prune -user 0 2>/dev/null)" ]
}
# state_ok PATH -> rc 0 usable, rc 1 not usable (use only as a condition). No output.
state_ok() {
  _omc_parent_ok "$1" || return 1
  [ -n "$(command find "$1" -prune -type f -user "$_omc_uid" -links 1 2>/dev/null)" ]
}
# state_dir_ok DIR (no trailing slash) -> rc 0 when DIR passes the parent test and one lstat sees a
# directory owned by this uid that is not world-writable.
state_dir_ok() {
  _omc_parent_ok "$1" || return 1
  [ -n "$(command find "$1" -prune -type d -user "$_omc_uid" ! -perm -0002 2>/dev/null)" ]
}
# state_create PATH -> creates a missing PATH by link(2) from our own mktemp name, which never opens
# or follows a node planted meanwhile; nothing when the parent test fails; rc 0, no stderr.
state_create() {
  local t
  _omc_parent_ok "$1" || return 0
  if [ ! -e "$1" ] && [ ! -L "$1" ]; then
    t=$(command mktemp "$1.XXXXXX" 2>/dev/null) || return 0
    command ln -n "$t" "$1" 2>/dev/null || true
    command rm -f "$t" 2>/dev/null || true
  fi
  return 0
}
# state_append PATH LINE -> appends LINE plus newline when usable; rc 0 (refused or failed
# silently), rc 1 with "PATH: No such file or directory" on stderr when the parent is missing,
# except rc 0 and no stderr when the state directory was refused (#2048).
state_append() {
  state_create "$1"
  if state_ok "$1"; then
    { printf '%s\n' "$2" >> "$1"; } 2>/dev/null || true
    return 0
  fi
  _omc_parent "$1"
  if [ ! -d "$_omc_d" ]; then
    [ "${_omc_state_refused:-0}" != 1 ] || return 0
    printf '%s: No such file or directory\n' "$1" >&2
    return 1
  fi
  return 0
}
# state_write PATH CONTENT -> when the parent test passes, replaces PATH with CONTENT plus newline
# via a mktemp sibling and rename(2), never following a final symlink (GNU `mv -T`, else BSD
# `mv -h`); rc 0, no stderr.
state_write() {
  local t
  _omc_parent_ok "$1" || return 0
  [ -d "$1" ] && return 0
  t=$(command mktemp "$1.XXXXXX" 2>/dev/null) || return 0
  if { printf '%s\n' "$2" > "$t"; } 2>/dev/null; then
    command mv -fT "$t" "$1" 2>/dev/null || command mv -fh "$t" "$1" 2>/dev/null ||
      command rm -f "$t" 2>/dev/null || true
  else
    command rm -f "$t" 2>/dev/null || true
  fi
  return 0
}
# state_read PATH -> prints PATH when usable, else nothing; rc 0, no stderr.
state_read() {
  if state_ok "$1"; then command cat -- "$1" 2>/dev/null || true; fi
  return 0
}
# state_count_lines PATH -> prints the line count when usable, else 0; rc 0, no stderr.
state_count_lines() {
  local n=0
  if state_ok "$1"; then n=$({ command wc -l < "$1"; } 2>/dev/null) || n=0; fi
  n=${n//[!0-9]/}
  printf '%s\n' "${n:-0}"
  return 0
}
# END omcustom-state-io

# Append the record (#2009 H1, #2021): a planted symlink, hard link, FIFO or directory is
# skipped silently; a missing parent directory fails the hook as an unguarded append did (#1800).
state_append "$HISTORY_FILE" "$entry"

# Ring buffer: keep last 100 entries. Per-instance mktemp sibling + mv -f (#2009): a
# shared fixed `.tmp` name let a concurrent instance rename it away first (mv: No such
# file). An append racing the trim may be lost — acceptable for this advisory history.
# A refused or vanished file counts 0 lines (#2021), so it is never trimmed.
if [ -f "$HISTORY_FILE" ]; then
  line_count=$(state_count_lines "$HISTORY_FILE")
  if [ "$line_count" -gt 100 ]; then
    history_tmp=$(mktemp "${HISTORY_FILE}.XXXXXX" 2>/dev/null) || history_tmp=""
    if [ -n "$history_tmp" ]; then
      if ! { tail -100 "$HISTORY_FILE" > "$history_tmp" && mv -f "$history_tmp" "$HISTORY_FILE"; } 2>/dev/null; then
        rm -f "$history_tmp" 2>/dev/null || true
      fi
    fi
  fi
fi

# --- Detection Logic ---

# Only check for patterns if we have enough history (a refused path counts as absent, #2021)
if ! state_ok "$HISTORY_FILE"; then
  printf '%s\n' "$input"
  exit 0
fi

recent_count=$(state_count_lines "$HISTORY_FILE")
if [ "$recent_count" -lt 3 ]; then
  printf '%s\n' "$input"
  exit 0
fi

# --- Hard Block Detection (extreme stuck loops) ---
# Check if the same operation has been repeated HARD_BLOCK_THRESHOLD+ times consecutively.
# The block text on stderr reaches the model because of exit 2. The former stderr advisories at exit 0
# ("same file edited 3 of the last 8 calls", "same tool 5 of the last 8") reached nobody and also
# fired in normal work: removed in v2.0.51.

hard_block=false
hard_block_reason=""

if [ -f "$HISTORY_FILE" ]; then
  last_n=$(tail -"$HARD_BLOCK_THRESHOLD" "$HISTORY_FILE" 2>/dev/null)
  last_n_count=$(printf '%s\n' "$last_n" | wc -l | tr -d ' ')

  if [ "$last_n_count" -ge "$HARD_BLOCK_THRESHOLD" ]; then
    # Check 1: Same file edited with the SAME content HARD_BLOCK_THRESHOLD+
    # times consecutively. Narrowed in #1641: three DIFFERENT edits to one file
    # is a normal incremental workflow (observed repeatedly on wiki/rule/doc
    # files), not a stuck loop — only an IDENTICAL repeated edit blocks. Both
    # the path AND the edit_hash must match.
    # (skip when current call is a read-only Bash command — repeated read-only
    # polling of the same target is not a stuck-loop signal; see #1625)
    # Bash never reaches here — file_path is empty for Bash (#1641), and
    # edit_hash is empty too; repeated Bash commands are handled by Check 3
    # via target_key instead.
    if [ "$is_readonly" != "true" ] && [ -n "$file_path" ]; then
      consecutive_file=$(printf '%s\n' "$last_n" \
        | grep -F -e "$path_match" \
        | grep -cF -e "$edit_hash_match" 2>/dev/null || true)
      [ -n "$consecutive_file" ] || consecutive_file=0
      if [ "$consecutive_file" -ge "$HARD_BLOCK_THRESHOLD" ]; then
        hard_block=true
        hard_block_reason="Same file ($(basename -- "$file_path")) received the identical edit ${consecutive_file} consecutive times"
      fi
    fi

    # Check 2: Same error repeated HARD_BLOCK_THRESHOLD+ times consecutively
    if [ "$hard_block" = false ] && [ "$is_error" = "true" ] && [ -n "$error_hash" ]; then
      consecutive_error=$(printf '%s\n' "$last_n" | grep -c "\"error_hash\":\"${error_hash}\"" 2>/dev/null || printf '%s\n' "0")
      if [ "$consecutive_error" -ge "$HARD_BLOCK_THRESHOLD" ]; then
        hard_block=true
        hard_block_reason="Same error repeated ${consecutive_error} consecutive times"
      fi
    fi

    # Check 3: Same tool+target combination HARD_BLOCK_THRESHOLD+ times
    # consecutively. Uses target_key (a file path for file tools, the command
    # text for Bash) so repeated identical Bash commands are still blocked
    # after file_path was emptied for Bash (#1641).
    # (skip when current call is a read-only Bash command — see Check 1 note)
    # The edit_hash filter mirrors Check 1's #1641 narrowing: without it this
    # check re-creates the very false positive Check 1 was narrowed to remove
    # (tool=Edit + same path fires at 3 regardless of content). For Bash the
    # filter is a no-op — every Bash history entry carries edit_hash "".
    if [ "$hard_block" = false ] && [ "$is_readonly" != "true" ] && [ -n "$target_key" ]; then
      consecutive_tool_target=$(printf '%s\n' "$last_n" \
        | grep -F -e "\"tool\":\"${tool_name}\"" \
        | grep -F -e "$path_match" \
        | grep -cF -e "$edit_hash_match" 2>/dev/null || true)
      [ -n "$consecutive_tool_target" ] || consecutive_tool_target=0
      if [ "$consecutive_tool_target" -ge "$HARD_BLOCK_THRESHOLD" ]; then
        hard_block=true
        # Do NOT call basename() on a Bash target: a command is not a path, and
        # basename() on command text produced the misleading "Same file (pr)"
        # style message reported in #1641.
        if [ "$tool_name" = "Bash" ]; then
          hard_block_reason="Identical Bash command repeated ${consecutive_tool_target} times: $(printf '%s' "$target_key" | head -c 60)"
        else
          hard_block_reason="${tool_name} called on $(basename -- "$target_key") ${consecutive_tool_target} consecutive times"
        fi
      fi
    fi
  fi
fi

if [ "$hard_block" = true ]; then
  echo "" >&2
  echo "=== [Stuck Detection] HARD BLOCK ===" >&2
  echo "  ${hard_block_reason}" >&2
  echo "  Threshold: ${HARD_BLOCK_THRESHOLD} consecutive identical operations" >&2
  echo "  Action: Blocking this tool call to break the stuck loop." >&2
  echo "  Recovery: Step back, re-read the error, and try a fundamentally different approach." >&2
  echo "=====================================" >&2
  printf '%s\n' "$input"
  HOOK_END=$(date +%s%N 2>/dev/null || echo 0)
  if [ "$HOOK_START" != "0" ] && [ "$HOOK_END" != "0" ]; then
    HOOK_MS=$(( (HOOK_END - HOOK_START) / 1000000 ))
    state_append "$PERF_LOG" "[Hook Perf] $(basename "$0"): ${HOOK_MS}ms" || true
  fi
  exit 2
fi

# BEGIN omcustom-claim-dir
# claim_dir PATH: rc 0 only for the caller whose mkdir(2) created PATH (identical in every marker claim).
# uutils `mkdir` (Ubuntu 26.04) looks, calls mkdir(2), then accepts "exists" when PATH is a directory, so
# concurrent callers all got rc 0 (#2115). perl returns the system call's own result; without perl, `mkdir`.
claim_dir() {
  [ ! -e "$1" ] && [ ! -L "$1" ] || return 1
  if command -v perl >/dev/null 2>&1; then
    PERL5OPT='' PERL5LIB='' command perl -e 'exit(mkdir($ARGV[0], 0700) ? 0 : 1)' -- "$1" >/dev/null 2>&1
  else
    command mkdir -m 700 "$1" >/dev/null 2>&1
  fi
}
# END omcustom-claim-dir

# Repeated error: the same error_hash 3+ times in the last 10 calls, but not in a row (that is the
# block above). The model reads it from additionalContext, once per error and session: the marker sits
# next to the history and has its PPID scope. When jq or the marker fails, the input passes as usual.
advice=""
if [ "$is_error" = "true" ] && [ -n "$error_hash" ]; then
  error_repeat=$(tail -10 "$HISTORY_FILE" | grep -c "\"error_hash\":\"${error_hash}\"" 2>/dev/null) || error_repeat=0
  error_marker="${HISTORY_FILE}-advised-${error_hash}"
  if [ "$error_repeat" -ge 3 ] && _omc_parent_ok "$error_marker"; then
    advice=$(jq -cn --arg text "[Stuck Detection] The same error appeared ${error_repeat} times in the last 10 tool calls. Rephrase the task or try a different approach." \
      '{hookSpecificOutput: {hookEventName: "PostToolUse", additionalContext: $text}}' 2>/dev/null) || advice=""
    [ -z "$advice" ] || claim_dir "$error_marker" || advice=""
  fi
fi

# Pass through, or the advisory: stdout holds one of them, so that it stays one JSON object
printf '%s\n' "${advice:-$input}"
HOOK_END=$(date +%s%N 2>/dev/null || echo 0)
if [ "$HOOK_START" != "0" ] && [ "$HOOK_END" != "0" ]; then
  HOOK_MS=$(( (HOOK_END - HOOK_START) / 1000000 ))
  state_append "$PERF_LOG" "[Hook Perf] $(basename "$0"): ${HOOK_MS}ms" || true
fi
exit 0
