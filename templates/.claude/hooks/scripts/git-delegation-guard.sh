#!/bin/bash
# git-delegation-guard.sh — PreToolUse(Task|Agent): R010 git 위임 감지 (advisory, #1885)
#
# Warns when a delegation prompt to a non-mgr-gitnerd agent mentions git write keywords.
# Advisory only: always exit 0, never blocks, never modifies tool input.
#
# Delivery (#1885): #1775 probe B (CC 2.1.310, `claude -p`, haiku, one PreToolUse Bash hook run; comment
#   6405197553) measured that exit-0 stderr did not reach the model; other events, modes and versions were not
#   measured. The warning is therefore emitted as ONE stdout JSON line
#   hookSpecificOutput.additionalContext; nothing is written to stderr and the input is
#   no longer echoed back. No warning -> no output.
#
# Precision (#1885): a keyword occurrence does NOT count when (case-insensitive, LC_ALL=C bytes;
#   U+2019 is folded to `'`; `git -C <path>` / `git -c k=v` option groups are stripped first so
#   `git -C /repo commit` is treated like `git commit`):
#   (a) a negation token appears BEFORE it on the same line. English tokens are whole words
#       (`-` and `_` stay inside words, so `--no-rebase`, `no-op`, `not_found` do not count):
#       not, never, no, don't, avoid, without, forbidden, prohibited (so "do not" is covered);
#       Korean substrings 금지, 말 것, 하지 마 (bare "않" was removed: too broad);
#   (b) it sits in a prohibition block. Header words (word-bounded, after list/markdown markers):
#       Forbidden, Prohibited, Do not, Don't, Never, Avoid, 금지, 하지 말 것.
#       - colon header: a line starting with a header word whose `:` or full-width `：` ends the
#         header phrase (at most 4 words before it). The block runs to the next blank line
#         or the next non-prohibition label line (`Allowed: …`, `Steps:`, `**Steps**:`); a
#         prohibition label (`Never: …`) continues it.
#       - markdown heading (`#`..`######` + space; `#1885` is not a heading) starting with a header
#         word (colon optional). The block covers only the FIRST paragraph or list after the
#         heading: blank lines directly after the heading are skipped, then it runs through
#         consecutive non-blank lines and ends at the next blank line, heading, or label line
#         (`**Bold**` or a non-list line ending in a colon);
#       - header colons count only when followed by whitespace/end of line (`https://x`, `10:30`
#         do not); Korean header words need a boundary (whitespace, colon or end: `금지어` is not
#         a header). Lines inside ``` fences never open or close blocks (fence lines themselves
#         count as block content);
#   (c) it is a read-only query:
#       - `git branch` followed by --list, -l, --show-current, --contains, --all, --merged,
#         --no-merged, -a, -r, -v or -vv, unless the same command also has -d/-D/--delete/-m/-M/
#         -c/-C (`git branch -r -d origin/x` is a write and fires);
#       - `git tag` followed by --list, -l, --contains, --points-at or --sort;
#       - bare `git tag` / `git branch` used as a noun: followed by end of line, punctuation, `+`,
#         a backtick, an opening bracket, or whitespace + a common prose word (is/the/and/...).
#         `git branch feature-x` / `git tag v1` are creations and still fire.
#   Keyword boundary: a keyword matches only if the next char is not [A-Za-z0-9_-] and the
#   previous char is not [A-Za-z0-9_] (`git merge-base` does not match `git merge`; "legit
#   commit" does not match `git commit`). Quoted `-C "/my repo"` / `-c 'k=v w'` arguments with
#   spaces are stripped like unquoted ones.
#   Warn only if at least one occurrence survives. The keyword set and the mgr-gitnerd
#   exemption are unchanged. A non-string prompt is treated as empty; a missing subagent_type
#   is shown as (unspecified).
#
# Measured precision: replay (8 newest main transcripts, dedup by tool_use id; subagent
#   transcripts carry no Agent calls): old 167 -> 23 of 752 inputs; 0 clear true positives found
#   in this repo's corpus. The hook stays model-visible (additionalContext, worded as a
#   conditional advisory) because the base rate in installed projects differs [가설].
#
# Known false negatives (accepted trade-offs; fixture-measured 2026-11-06, each bullet reproduced
#   with a silent positive and a warning control, one subagent_type `general-purpose` and the
#   keywords `git commit`/`git push`/`git tag` only):
#   - a real command after a negation word on the same line ("Do not skip this: git commit now"
#     is read as a colon header and skipped with its block; "Do not wait. Run git commit now"
#     is silent too);
#   - a real command inside a prohibition block not separated by a blank line (colon header) or
#     placed in the first paragraph/list under a Forbidden heading (a blank line ends a colon
#     block, and a second paragraph under the heading warns);
#   - prose "git tag"/"git branch" followed by a stop-listed word is treated as a noun (measured
#     with "git tag the release as v1.0"; the noun rows are pinned in hooks-scripts.test.ts).
#   Known false positive (SOV trade-off; fixture-measured 2026-11-06): Korean "git commit 금지"
#   (token after the keyword) is NOT excluded by (a) unless it sits in a block (b), so it still
#   warns (pinned row 'Korean SOV "git commit 금지" (documented trade-off)').
#
# State writes (violation file, threshold marker) are best-effort: failures are silent and never
#   abort or leak to stderr. The per-session count line is emitted once, when the count is >= 3
#   and the atomic marker dir ${OMC_STATE_DIR}/.claude-r010-threshold-${PPID} is created by this firing.
#
# PPID Scoping Convention:
#   All session-scoped temp files MUST use $PPID (Claude Code parent PID),
#   NOT $$ (subprocess PID which changes per hook invocation).
#   Pattern: ${OMC_STATE_DIR}/.claude-{purpose}-${PPID} (per-user state directory, #2048)
#   See also: agent-teams-advisor.sh, context-budget-advisor.sh, stuck-detector.sh

# Dependency check: exit silently if jq not available
# Read stdin to its end also when there is nothing to do: else its writer gets a broken pipe.
command -v jq >/dev/null 2>&1 || { command cat >/dev/null || true; exit 0; }

input=$(cat)

# Guard: non-object stdin (non-JSON / JSON array / empty) — swallow and exit 0. (#1656 F)
printf '%s' "$input" | jq -e 'type=="object"' >/dev/null 2>&1 || exit 0

# `?` suppresses jq errors when tool_input is a scalar/array (#1656 A).
agent_type=$(printf '%s\n' "$input" | jq -r '(.tool_input.subagent_type? | strings) // ""' 2>/dev/null || echo "")
prompt=$(printf '%s\n' "$input" | jq -r '(.tool_input.prompt? | strings) // ""' 2>/dev/null || echo "")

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

# R010 violation tracking file (PPID-scoped for session persistence; in the per-user state
# directory, #2021, #2048)
VIOLATION_FILE="${OMC_STATE_DIR}/.claude-r010-violations-${PPID}"

ctx=""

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
# except rc 0 and no stderr when the state directory was refused (#2048). The write runs in a subshell
# without stdout: when the disk is full, bash 3.2 keeps the text of the failed write and prints it with
# the next output of the same shell.
state_append() {
  state_create "$1"
  if state_ok "$1"; then
    (printf '%s\n' "$2" >> "$1") > /dev/null 2>&1 || true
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
# `mv -h`); rc 0, no stderr. Subshell: see state_append.
state_write() {
  local t
  _omc_parent_ok "$1" || return 0
  [ -d "$1" ] && return 0
  t=$(command mktemp "$1.XXXXXX" 2>/dev/null) || return 0
  if (printf '%s\n' "$2" > "$t") > /dev/null 2>&1; then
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

# Only warn when the delegated agent is NOT mgr-gitnerd
if [ "$agent_type" != "mgr-gitnerd" ]; then
  git_keywords=(
    "git add"
    "git commit"
    "git push"
    "git revert"
    "git merge"
    "git rebase"
    "git checkout"
    "git branch"
    "git reset"
    "git cherry-pick"
    "git tag"
  )
  kw_list=$(IFS='|'; printf '%s' "${git_keywords[*]}")

  # First keyword (in list order) with at least one surviving occurrence.
  keyword=$(printf '%s\n' "$prompt" | LC_ALL=C awk -v kws="$kw_list" '
    function hw(x) {
      return (x ~ /^(forbidden|prohibited|do not|don.t|never|avoid)([^a-z0-9_]|$)/ || x ~ /^(금지|하지 말 것)([ \t:]|$|\357\274\232)/)
    }
    # header colon: ":" or full-width "：" followed by whitespace/end of line, at most 4 words before it
    function colon_header(x,   i, len, ch, pre, k, tmp) {
      len = length(x)
      for (i = 1; i <= len; i++) {
        ch = substr(x, i, 1)
        if (ch == ":" && (i == len || substr(x, i + 1, 1) ~ /[ \t]/)) break
        if (substr(x, i, 3) == "\357\274\232" && (i + 2 == len || substr(x, i + 3, 1) ~ /[ \t]/)) break
      }
      if (i > len) return 0
      pre = substr(x, 1, i - 1)
      k = split(pre, tmp, /[ \t]+/)
      return (k <= 4)
    }
    BEGIN {
      n = split(kws, K, "|")
      inblock = 0; btype = ""; hstate = ""; infence = 0
      neg = " (not|never|no|don.t|avoid|without|forbidden|prohibited) "
      prose = "(is|was|are|and|or|the|a|an|to|of|in|on|at|for|with|before|after|then|that|which|when|if|as|from|by|name|names|first|output|result|state|you|we|it)"
    }
    {
      l = tolower($0)
      gsub(/\342\200\231/, "\047", l)
      gsub(/git[ \t]+(-[cC][ \t]+(["][^"]*["]|\047[^\047]*\047|[^ \t]+)[ \t]+)+/, "git ", l)
      isfence = (l ~ /^[ \t]*```/)
      if (isfence) infence = !infence
      if (l ~ /^[ \t\r]*$/) {
        if (inblock && !infence) {
          if (btype == "C") inblock = 0
          else if (hstate == "body") inblock = 0
        }
        next
      }
      s = l
      sub(/^[ \t>*#+_`-]+/, "", s)
      sub(/^[0-9]+[.)][ \t]+/, "", s)
      sub(/^[*_`]+/, "", s)
      if (!isfence && !infence) {
        if (l ~ /^[ \t]*(#|##|###|####|#####|######)[ \t]/) {
          # heading: ends any block; a prohibition heading opens an H block (first paragraph/list only)
          if (hw(s)) { inblock = 1; btype = "H"; hstate = "lead"; next }
          inblock = 0; btype = ""
        } else {
          # a NEW colon-header line that is not itself a prohibition header ends a colon block
          if (inblock && btype == "C" && colon_header(s) && !hw(s)) { inblock = 0; btype = "" }
          # a label line (**Bold** or "text:") ends an H block
          if (inblock && btype == "H" && (l ~ /^[ \t]*\*\*[^*]+\*\*[ \t]*[:：]?[ \t]*$/ || (l !~ /^[ \t]*([-*+]|[0-9]+[.)])[ \t]/ && l ~ /(:|\357\274\232)[ \t]*$/))) { inblock = 0; btype = "" }
          if (!inblock && hw(s) && colon_header(s)) { inblock = 1; btype = "C"; next }
        }
      }
      if (inblock) { if (btype == "H") hstate = "body"; next }
      for (i = 1; i <= n; i++) {
        kw = K[i]
        if (kw in surv) continue
        off = 0
        rest = l
        while ((p = index(rest, kw)) > 0) {
          pos = off + p
          pre = substr(l, 1, pos - 1)
          post = substr(l, pos + length(kw))
          rest = substr(l, pos + 1)
          off = pos
          if (post ~ /^[a-z0-9_-]/) continue
          if (pos > 1 && substr(l, pos - 1, 1) ~ /[a-z0-9_]/) continue
          w = pre
          gsub(/[^a-z0-9\047_-]/, " ", w)
          w = " " w " "
          if (w ~ neg) continue
          if (index(pre, "금지") || index(pre, "말 것") || index(pre, "하지 마")) continue
          if (kw == "git branch" || kw == "git tag") {
            cmd = post
            sub(/[;&|].*$/, "", cmd)
            if (kw == "git branch" && cmd ~ /(^|[ \t])(--delete|-[a-z]*[dmc][a-z]*)([ \t]|$)/) { surv[kw] = 1; break }
            if (kw == "git branch" && post ~ /^[ \t]+(--list|-l|--show-current|--contains|--all|--merged|--no-merged|-a|-r|-v|-vv)([^a-z0-9-]|$)/) continue
            if (kw == "git tag" && post ~ /^[ \t]+(--list|-l|--contains|--points-at|--sort)([^a-z0-9-]|$)/) continue
            if (post ~ /^[ \t]*$/ || post ~ /^[+`.,;:)\]\047"!?|\/]/ || post ~ /^[ \t]+[(\[]/ || post ~ ("^[ \t]+" prose "([^a-z0-9_-]|$)")) continue
          }
          surv[kw] = 1
          break
        }
      }
    }
    END {
      for (i = 1; i <= n; i++) if (K[i] in surv) { print K[i]; exit }
    }
  ')

  if [ -n "$keyword" ]; then
    if [ -n "$agent_type" ]; then shown="'$agent_type'"; else shown="(unspecified)"; fi
    ctx="[Hook] ADVISORY: delegation prompt to $shown mentions '$keyword' — if this delegates a git operation, route it to mgr-gitnerd (R010)."
    ctx="$ctx"$'\n'"[Hook] Per R010, all git operations (commit/push/branch/merge/etc.) MUST be delegated to mgr-gitnerd"

    # Record mention for R021 promotion tracking (best-effort, silent on failure; #2021: a
    # refused path is skipped and counts 0)
    state_append "$VIOLATION_FILE" "$(date -u +%Y-%m-%dT%H:%M:%SZ) $keyword ${agent_type:-(unspecified)}" 2>/dev/null || true
    violation_count=$(state_count_lines "$VIOLATION_FILE")
    # Count line once: count >= 3 AND the atomic marker dir is created by this firing.
    if [ "${violation_count:-0}" -ge 3 ] 2>/dev/null && claim_dir "${OMC_STATE_DIR}/.claude-r010-threshold-${PPID}"; then
      ctx="$ctx"$'\n'"[Hook] R010 git-keyword mentions: ${violation_count} this session (advisory telemetry; R021 promotion needs user approval)"
    fi
  fi
fi

if [ -n "$ctx" ]; then
  jq -cn --arg ctx "$ctx" '{hookSpecificOutput:{hookEventName:"PreToolUse",additionalContext:$ctx}}'
fi

exit 0
