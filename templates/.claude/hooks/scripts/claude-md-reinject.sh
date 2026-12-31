#!/usr/bin/env bash
# claude-md-reinject.sh — SessionStart(compact): task-state restore note, CLAUDE.md on opt-in (#1617, #2133)
#
# 배경:
#   #1617은 compact 이후 CLAUDE.md가 모델 컨텍스트에서 유실된다는 전제로 원문을 재주입했다. #2133: CC가
#   compact 뒤 CLAUDE.md를 스스로 다시 로드하므로(CC 2.1.332-2.1.355, 자동 compact 19회 중 19회 관측)
#   같은 내용이 두 번 들어간다. 그래서 원문 재주입은 기본으로 끄고, task-state 복원은 계속 켜 둔다.
#
# 배선 이벤트 (Phase 1 판단, #1617 / matcher 협소화 #1626):
#   R006 실측 기준(이 저장소 rules/MUST-agent-design.md) additionalContext 지원 이벤트 목록에
#   SessionStart는 있고 PostCompact는 없다. 공식 문서(hooks.md, 2026-12-31 재확인)의
#   SessionStart matcher는 startup / resume / clear / compact / fork 다섯 가지이며, "compact"는
#   auto/manual compact 직후를 가리킨다. PostCompact도 문서에 있으나(2026-08-29에는 없었다)
#   decision control이 없고 로그 같은 부수 작업용이라, 모델에 글을 전하는 이 훅에는 쓸 수 없다.
#
#   #1626 실측: startup 시점 재주입은 CC의 네이티브 CLAUDE.md 자동 로드와 중복(13,817 B/세션
#   순수 낭비)이며, resume/clear는 이전 컨텍스트가 그대로 복원되므로 재주입이 불요하다.
#   원 목적(#1617 — compact 후 규칙 amnesia 방지)은 "compact" 소스만으로 충분히 달성되므로,
#   hooks.json의 matcher를 "*" → "compact"로 좁혔다. 이 스크립트 자체는 source 필터링을
#   하지 않으므로(아래 source_field는 로그 헤더용) hooks.json matcher가 유일한 게이트다.
#
# 동작:
#   stdin JSON의 .source(startup/resume/clear/compact/기타)를 로그 헤더에 포함해
#   hookSpecificOutput.additionalContext로 CLAUDE.md를 재주입한다(opt-in). HTML 주석은 지운다(#2078 —
#   CC가 자동 로드할 때 모델에 숨기는 부분이 compact 뒤에만 보이지 않게 한다. 규칙은
#   strip_comments 머리말 참조). 주석 제거가 실패하면 원문을 그대로 주입한다(fail-open).
#   Task-state restore (#2048, moved here from the PostCompact prompt): when the PreCompact hook
#   (task-state-precompact.sh) left <state dir>/.claude-task-state-$PPID.json as this uid's own
#   regular file, its absolute path and a one-line pipeline / dev stage / autonomous summary are
#   emitted in the same additionalContext. The state dir is resolved by the frozen
#   omcustom-state-dir block below (same answer as omcustom-state-dir.sh).
#
# Subagents: their compaction starts this hook too, with their agent_id in the input (measured, see
#   context-pack-injector.sh). Everything here is meant for the main conversation, so nothing is printed.
#
# Opt-in: OMCUSTOM_CLAUDEMD_REINJECT=1 or =on adds the CLAUDE.md body (#2133). Unset or any other
#   value leaves it out; the task-state restore note and the herdr note do not depend on it.
# Graceful degradation (R021): jq 부재 → 무음 exit 0. CLAUDE.md 원문이 꺼져 있거나 부재 / 초과 크기이고
#   복원할 task state와 herdr note도 없으면 무음 exit 0. 절대 exit 2 금지.

input=$(cat 2>/dev/null || echo '{}')

if ! command -v jq >/dev/null 2>&1; then
  exit 0
fi

# Only a text names a subagent; without a usable agent_id the main conversation keeps its note.
if printf '%s' "$input" | jq -e 'objects | .agent_id | strings | length > 0' >/dev/null 2>&1; then
  exit 0
fi

# A label for the log header; Claude Code sends at most 7 characters, and a longer value is cut.
source_field=$(printf '%s' "$input" | jq -r '.source // "unknown" | tostring | .[0:64]' 2>/dev/null) || source_field="unknown"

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


# Task-state restore note (#2048). The file counts only under the omcustom-state-io state_ok rule:
# its parent is owned by this uid, or sticky and owned by root, and one lstat (`find -P`) sees a
# regular file owned by this uid with link count 1. At most 4096 bytes are parsed; control
# characters in the summary become `?`.
TASK_STATE_FILE="${OMC_STATE_DIR}/.claude-task-state-$PPID.json"
task_ctx=""
task_uid=$(command id -u 2>/dev/null) || task_uid=""
case "$task_uid" in '' | *[!0-9]*) task_uid="" ;; esac
task_state_ok() {
  [ -n "$task_uid" ] || return 1
  { [ -O "$OMC_STATE_DIR" ] || { [ -k "$OMC_STATE_DIR" ] &&
    [ -n "$(command find "$OMC_STATE_DIR/" -prune -user 0 2>/dev/null)" ]; }; } || return 1
  [ -n "$(command find "$TASK_STATE_FILE" -prune -type f -user "$task_uid" -links 1 2>/dev/null)" ]
}
if task_state_ok; then
  task_summary=$(head -c 4096 -- "$TASK_STATE_FILE" 2>/dev/null | jq -r '
    def clean: tostring | gsub("[[:cntrl:]]"; "?");
    if type != "object" then empty else
      [ (if .pipeline != null then "pipeline: " + (.pipeline | tojson | .[0:300]) else empty end),
        (if .dev_stage != null then "dev stage: " + (.dev_stage | clean | .[0:60]) else empty end),
        (if .autonomous_mode == true then "autonomous mode: on" else empty end) ]
      | join("; ")
    end' 2>/dev/null) || task_summary=""
  # The command form is shell-quoted with %q, so a state dir with spaces, `$` or backticks stays
  # one safe word (#2048 review L2); jq --arg below keeps the JSON valid for any bytes.
  task_ctx="[task-state-restore] The PreCompact hook saved task state at ${TASK_STATE_FILE}. Read that file to restore the active pipeline, dev stage and autonomous mode before continuing: cat $(printf '%q' "$TASK_STATE_FILE")"
  if [ -n "$task_summary" ]; then
    task_ctx="${task_ctx}
Saved summary: ${task_summary}"
  fi
fi

# herdr note (#2065, owner comment 2026-12-14 proposal 2). Only inside a herdr terminal
# (HC_TERMINAL_ID set) and not disabled (OMCUSTOM_HERDR_ORCHESTRATION off/0/false/no, any case, as
# hc-lib.sh hd_disabled): the herdr-delegate detector
# <project>/.claude/skills/herdr-delegate/scripts/hc-detect.sh --cwd <stdin .cwd or pwd -P> runs
# in its own process group, killed after 2 seconds, and its candidate list (address, agent, state)
# plus one instruction line is appended. The project is CLAUDE_PROJECT_DIR when non-empty, else the
# git toplevel, else pwd. Any failure (no detector or python3, hc failing, timeout, a non-"active"
# answer, truncated output) appends nothing.
herdr_ctx=""
case "${OMCUSTOM_HERDR_ORCHESTRATION:-}" in
  [Oo][Ff][Ff] | 0 | [Ff][Aa][Ll][Ss][Ee] | [Nn][Oo]) herdr_on=0 ;;
  *) herdr_on=1 ;;
esac
if [ "$herdr_on" = 1 ] && [ -n "${HC_TERMINAL_ID:-}" ] && command -v python3 >/dev/null 2>&1; then
  herdr_root="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
  herdr_detect="$herdr_root/.claude/skills/herdr-delegate/scripts/hc-detect.sh"
  herdr_cwd=$(printf '%s' "$input" | jq -r 'if type == "object" then (.cwd // "") else "" end' 2>/dev/null) || herdr_cwd=""
  if [ -z "$herdr_cwd" ] || [ ! -d "$herdr_cwd" ]; then
    herdr_cwd=$(pwd -P 2>/dev/null) || herdr_cwd=""
  fi
  if [ -f "$herdr_detect" ] && [ -n "$herdr_cwd" ]; then
    if herdr_rows=$(python3 -I -c '
import os, re, signal, subprocess, sys
try:
    p = subprocess.Popen(sys.argv[1:], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                         stderr=subprocess.DEVNULL, start_new_session=True)
except Exception:
    sys.exit(1)
try:
    out, _ = p.communicate(timeout=2.0)
except subprocess.TimeoutExpired:
    try:
        os.killpg(p.pid, signal.SIGKILL)
    except Exception:
        pass
    sys.exit(1)
if p.returncode != 0:
    sys.exit(1)
lines = out.decode("utf-8", "replace").splitlines()
if not lines or not lines[0].startswith("herdr-delegate: active ") or not lines[-1].startswith("candidates: "):
    sys.exit(1)
addr_re = re.compile(r"[A-Za-z0-9][A-Za-z0-9_./:-]{0,63}")
for line in lines[1:-1]:
    f = line.split("\t")
    if len(f) == 5 and f[3] == "yes" and addr_re.fullmatch(f[0]):
        print("- %s %s %s" % (f[0], f[1][:40], f[2][:40]))
' bash "$herdr_detect" --cwd "$herdr_cwd" 2>/dev/null); then
      [ -n "$herdr_rows" ] || herdr_rows="- (none in this directory)"
      herdr_ctx="[herdr-delegate] This session runs inside herdr. Terminals in this directory (address agent state):
${herdr_rows}
Use herdr-delegate: check idle herdr agents before every spawn/dispatch, not a wait; verification/review by another model family."
    fi
  fi
fi

# Prints file $1 without its BLOCK comments (#2078); leading and trailing blank lines are dropped.
# A comment opens only on a line outside a fenced block that has 0-3 spaces and then `<!--` as its
# first characters, and ends at the first `-->`. That `<!--` is text when written `<!-->` or
# `<!--->`, when no `-->` follows, when another line-start `<!--` comes first, or when it is
# indented 2-3 spaces under a possible list and a less indented line comes first. Everything else
# stays. Inline code does not protect such a line: in CommonMark it starts an HTML block and
# interrupts the paragraph, so removing it is correct. A UTF-8 BOM at the very start of the file is
# dropped from the output, so the first line is classified like any other.
# Contract: visible text must not be lost, so in a doubtful layout a comment stays. Known gap: fence
# characters inside an HTML block such as `<pre>` are taken for a fence.
strip_comments() {
  LC_ALL=C awk '
    # Returns 1 when line s belongs to a fenced block; a doubtful line counts as inside. Fences on
    # list items and quoted lines are tracked too. A fence can sit in a list item (held) only when it
    # starts in column 2 or later with a list marker on its line or above, and no unindented text
    # after a blank line since; a start beyond column 3 is doubtful and treated the same. Other
    # fences close by CommonMark: 0-3 spaces, whatever the indentation of the content. Once a line
    # suggests that the container may have ended (less indented than a held fence, or less quoted),
    # nothing closes the fence any more. Tab columns are not computed: a tab before the run of an
    # opener or of a possible closer, or before the text of a line in a held fence, is such a doubt.
    function fenced(s,   q, t, ind, col, c, n, rest, run, deepest, tab) {
      if (s ~ /^[ \t>]*([-*+]|[0-9]+[.)])([ \t\r]|$)/) listed = 1
      else if (gap && s ~ /^[^ \t\r]/) listed = 0
      gap = s ~ /^[ \t\r]*$/
      if (!len && !index(s, "```") && !index(s, "~~~")) return 0
      tab = s ~ /^[-+*>.)0-9 \t]*\t/
      gsub(/\t/, "    ", s)
      q = 0
      while (match(s, /^ *> ?/)) { s = substr(s, RLENGTH + 1); q++ }
      t = s
      sub(/^ +/, "", t)
      ind = length(s) - length(t)
      while (match(t, /^([-*+]|[0-9]+[.)]) +/)) t = substr(t, RLENGTH + 1)
      col = length(s) - length(t)
      c = substr(t, 1, 1)
      n = 0
      if (c == "`" || c == "~") while (substr(t, n + 1, 1) == c) n++
      rest = substr(t, n + 1)
      if (len) {
        # A run that could close the block. Beyond column 3 (or the opener, when that is deeper) a
        # held one may close it or be code, so nothing closes the block after it.
        run = q == quote && c == mark && n >= len && col == ind && rest ~ /^[ \r]*$/
        deepest = column > 3 ? column : 3
        if (tab && c == mark && n >= len) stuck = 1
        else if (!stuck && run && col <= deepest && (!held || col >= column)) len = 0
        else if (held && run && col > deepest && col <= column + 3) stuck = 1
        else if (s !~ /^[ \r]*$/ && (q < quote || (held && (tab || ind < column)))) stuck = 1
        return 1
      }
      if (n < 3 || (c == "`" && index(rest, "`"))) return 0
      mark = c
      len = n
      quote = q
      column = col
      held = col > 3 || (col > 1 && listed)
      stuck = doubt || tab
      return 1
    }
    NR == 1 { sub(/^\357\273\277/, "") }
    { L[NR] = $0 }
    END {
      for (i = 1; i <= NR; i++) {
        s = L[i]
        if (!fenced(s) && s ~ /^ ? ? ?<!--/) {
          at = index(s, "<!--")
          if (substr(s, at + 4, 1) != ">" && substr(s, at + 4, 2) != "->") {
            from = at + 4
            for (j = i; j <= NR; j++) {
              # CommonMark reads on as an HTML block here, so later fences are doubtful.
              if (j > i && L[j] ~ /^ ? ? ?<!--/) { doubt = 1; break }
              # Indented in a possible list item: a less indented line ends the item and the
              # HTML block with it, so what follows may be code.
              if (j > i && listed && at > 2 && L[j] !~ /^[ \t\r]*$/ && match(L[j], /[^ ]/) &&
                  (RSTART < at || L[j] ~ /^ *\t/)) { doubt = 1; break }
              c = index(substr(L[j], from), "-->")
              if (c) { s = substr(s, 1, at - 1) substr(L[j], from + c + 2); i = j; break }
              from = 1
            }
          }
        }
        out = out s "\n"
      }
      sub(/^([ \t\r]*\n)+/, "", out)
      sub(/[ \t\r\n]+$/, "", out)
      printf "%s", out
    }
  ' < "$1" 2>/dev/null
}

# CLAUDE.md body (opt-in; skipped, not fatal, when missing, oversized or unreadable).
claude_md_content=""
if [ "${OMCUSTOM_CLAUDEMD_REINJECT:-}" = "1" ] || [ "${OMCUSTOM_CLAUDEMD_REINJECT:-}" = "on" ]; then

# #1770 / B-L1: nonempty CLAUDE_PROJECT_DIR selects the anchor. When manually
# running inside a Git monorepo package, set it to that package to select its
# CLAUDE.md; unset/empty instead selects the Git toplevel, then pwd if Git fails.
# The script location is never the fallback project anchor.
# B-L2: a nonempty invalid anchor is authoritative; there is no Git/cwd retry.
# If its CLAUDE.md is missing (including a missing directory or a file anchor),
# the file check below skips the body silently, preserving advisory behavior.
PROJECT_ROOT="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
CLAUDE_MD="$PROJECT_ROOT/CLAUDE.md"

if [ -f "$CLAUDE_MD" ]; then
  # 크기 가드 — 훅 출력 폭주로 세션을 wedge시키는 실패 클래스 방지 (R021).
  MAX_BYTES=${OMCUSTOM_CLAUDEMD_REINJECT_MAX_BYTES:-102400}
  file_size=$(wc -c < "$CLAUDE_MD" 2>/dev/null | tr -d ' ') || file_size=0
  if [ -n "$file_size" ] && ! [ "$file_size" -gt "$MAX_BYTES" ] 2>/dev/null; then
    claude_md_content=$(strip_comments "$CLAUDE_MD") ||
      claude_md_content=$(cat "$CLAUDE_MD" 2>/dev/null) || claude_md_content=""
  fi
fi
fi

if [ -n "$claude_md_content" ]; then
  header="[claude-md-reinject] CLAUDE.md re-injection (source: ${source_field})"
  context="${header}

${claude_md_content}"
  if [ -n "$task_ctx" ]; then
    context="${context}

${task_ctx}"
  fi
elif [ -n "$task_ctx" ]; then
  header="[claude-md-reinject] task-state restore note (source: ${source_field})"
  context=$task_ctx
elif [ -n "$herdr_ctx" ]; then
  header="[claude-md-reinject] herdr note (source: ${source_field})"
  context=""
else
  exit 0
fi
if [ -n "$herdr_ctx" ]; then
  context="${context:+${context}

}${herdr_ctx}"
fi

# 사람이 보는 감사 추적용 (SessionStart의 stdout 자체가 컨텍스트로 들어가므로, 사람용 로그는
# stderr로만 남긴다 — additionalContext 본문에는 섞지 않는다).
printf '%s\n' "$header" >&2

# An argument has a length limit (128 KiB on Linux, about 1 MB for all of them on macOS); a longer
# text goes through stdin. Not always, because --rawfile needs jq 1.6. A plain `jq -Rs` would break
# characters that straddle its 64 KiB reads.
to_json='{hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $ctx}}'
jq -cn --arg ctx "$context" "$to_json" 2>/dev/null ||
  printf '%s' "$context" | jq -cn --rawfile ctx /dev/stdin "$to_json" 2>/dev/null || exit 0

exit 0
