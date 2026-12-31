#!/usr/bin/env bash
# session-reflection.sh — Stop hook: transcript-based self-reflection for R007/R008 violations
# Phase 1 MVP: detects header absence (R007) and tool prefix absence (R008)
# Advisory-only: always exits 0, prints nothing, never blocks session end
#
# 환경변수 override (테스트/디버깅용):
#   OMCUSTOM_SESSION_REFLECTION=off  — 분석 완전 비활성화
#   OMCUSTOM_TRANSCRIPT_BASE        — transcript 디렉토리 경로 override
#   OMCUSTOM_PROJECT_ROOT           — 프로젝트 루트 override (.claude/outputs/reflections 기준)

set -euo pipefail

# ── Stop hook 프로토콜: stdin을 먼저 읽음 ──
input=$(cat)

# ── 비객체 stdin 가드 (#1650 B) — 없으면 jq 파싱 오류가 pipefail로 rc=5 전파.
# worker의 `.message.role` 트랜스크립트 파서 경로는 그대로 유지된다.
printf '%s' "$input" | jq -e 'type=="object"' >/dev/null 2>&1 || exit 0

# ── Opt-out 체크 ──
if [ "${OMCUSTOM_SESSION_REFLECTION:-}" = "off" ]; then
  exit 0
fi

# ── jq 의존성 체크 ──
command -v jq >/dev/null 2>&1 || exit 0

# ── State-file helpers (#2021); the worker temp file below is checked with state_ok (#2040) ──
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

# ── 부모 필드 추출: 한 jq 생산자, 독립 오류 fallback 유지 ──
# jq -j는 session_id의 원래 raw/pretty 출력을 유지한다. 문자열의 실제 NUL만
# 제거하여 필드 구분자와 충돌하지 않게 하고, 각 필드의 끝 LF는 기존 command
# substitution처럼 제거한다. JSON 문자열 안의 escaped NUL은 그대로 유지한다.
# slurp 후에도 입력별 출력 순서와 오류 전 부분 출력 + fallback을 유지한다.
# process substitution의 jq 실패를 잃지 않도록 별도 종료 상태 필드를 보낸다.
parent_fields=()
while IFS= read -r -d '' parent_field; do
  parent_fields[${#parent_fields[@]}]="$parent_field"
done < <(
  if printf '%s\n' "$input" | jq -sj '
    . as $inputs
    | [try ($inputs[] | .background_tasks // [] | tojson) catch "[]"] as $bg
    | [try ($inputs[] | .session_crons // [] | tojson) catch "[]"] as $crons
    | [try ($bg[] | fromjson | length) catch 0] as $bg_count
    | [try ($crons[] | fromjson | length) catch 0] as $cron_count
    | [try ($bg[] | fromjson
        | [.[] | select(.status? == "running" or .status? == "pending" or .status? == "in_progress")]
        | length) catch 0] as $dangling
    | ($inputs[] | .session_id // empty
        | if type == "string" then gsub("\u0000"; "") else . end
        | (., "\n")),
      "\u0000",
      ($bg | join("\n")), "\u0000",
      ($crons | join("\n")), "\u0000",
      ($bg_count | map(tostring) | join("\n")), "\u0000",
      ($cron_count | map(tostring) | join("\n")), "\u0000",
      ($dangling | map(tostring) | join("\n")), "\u0000"
  ' 2>/dev/null; then
    parent_status=0
  else
    parent_status=$?
  fi
  # An extra separator terminates partial last fields from a failed producer.
  printf '\0%s\0' "$parent_status"
)
parent_status="${parent_fields[${#parent_fields[@]}-1]}"
if [ "$parent_status" -ne 0 ]; then
  exit "$parent_status"
fi
if [ "${#parent_fields[@]}" -ne 8 ] || [ -n "${parent_fields[6]}" ]; then
  exit 1
fi
for parent_index in 0 1 2 3 4 5; do
  while [[ "${parent_fields[$parent_index]}" == *$'\n' ]]; do
    parent_fields[$parent_index]="${parent_fields[$parent_index]%$'\n'}"
  done
done
session_id="${parent_fields[0]}"
if [ -z "$session_id" ]; then
  exit 0
fi

# ── Phase 2 (#1196): background_tasks / session_crons (CC v2.1.145+) ──
# Missing/null/false fields retain [], and each count retains its own fallback.
bg_tasks_json="${parent_fields[1]}"
session_crons_json="${parent_fields[2]}"
bg_tasks_count="${parent_fields[3]}"
session_crons_count="${parent_fields[4]}"
bg_dangling_count="${parent_fields[5]}"

# ── 경로 결정 (환경변수 override 지원) ──
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# transcript 기본 경로: 프로젝트 경로의 [A-Za-z0-9-] 밖 문자를 `-` 로 (#2085). OMCUSTOM_TRANSCRIPT_BASE 로 override 가능
TRANSCRIPT_BASE="${OMCUSTOM_TRANSCRIPT_BASE:-${HOME}/.claude/projects/$(jq -rn --arg p "${CLAUDE_PROJECT_DIR:-$PWD}" '$p | gsub("[^A-Za-z0-9-]"; "-")' 2>/dev/null)}" || true
TRANSCRIPT_PATH="${TRANSCRIPT_BASE}/${session_id}.jsonl"

if [ ! -f "$TRANSCRIPT_PATH" ]; then
  exit 0
fi

# 프로젝트 루트 (OMCUSTOM_PROJECT_ROOT 로 override 가능)
PROJECT_ROOT="${OMCUSTOM_PROJECT_ROOT:-$(cd "${SCRIPT_DIR}/../../.." && pwd)}"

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

# ── 백그라운드 분석 스크립트를 임시 파일로 생성 ──
# nohup bash -c "..." 또는 heredoc 방식은 글로브 확장/shell escape/stdin 충돌 문제 발생.
# 임시 파일 방식은 이 문제를 완전히 회피한다.
# The worker file is written and then executed, so it is created under the state dir and used only
# when state_ok accepts it (an own regular file with link count 1 under an acceptable parent, #2040);
# otherwise reflection is skipped for this stop.
WORKER_SCRIPT=$(mktemp "${OMC_STATE_DIR}/.claude-reflection-worker-${PPID}-$$.XXXXXX" 2>/dev/null) || exit 0
if ! state_ok "$WORKER_SCRIPT"; then rm -f "$WORKER_SCRIPT" 2>/dev/null || true; exit 0; fi

cat > "$WORKER_SCRIPT" <<'WORKER_EOF'
#!/usr/bin/env bash
# Background worker: transcript analysis for R007/R008 violations

set -euo pipefail

TRANSCRIPT_PATH="$1"
PROJECT_ROOT="$2"
SESSION_ID="$3"
SCRIPT_DIR="$4"
BG_DANGLING_COUNT="${5:-0}"
# The two lists come through stdin, each ended by a NUL: as an argument a long one stopped the worker
# from starting ("Argument list too long", #2137).
IFS= read -r -d '' BG_TASKS_JSON || true
IFS= read -r -d '' SESSION_CRONS_JSON || true
BG_TASKS_JSON="${BG_TASKS_JSON:-[]}"
SESSION_CRONS_JSON="${SESSION_CRONS_JSON:-[]}"

OUTPUT_DIR="${PROJECT_ROOT}/.claude/outputs/reflections"
LOG_FILE="${OUTPUT_DIR}/$(date +%Y-%m-%d).md"
ISO8601="$(date -u +"%Y-%m-%dT%H:%M:%SZ")"

# ── transcript 파싱 ──
#
# 스키마 주의 (MEASURED 2026-08-05, #1553): Claude Code JSONL 라인에는 최상위 `role`/`content`가
# 없다. 실제 경로는 `.message.role` / `.message.content`다. 종전 구현은 `.role`을 읽어 항상 빈 값을
# 얻었고, 그 결과 assistant 라인이 하나도 매칭되지 않아 이 분석기는 사실상 0계층 탐지였다.
#
# 그리고 content 블록은 라인당 1개다 — 한 assistant 턴이 여러 줄에 걸친다. 따라서 턴을 먼저
# 복원한 뒤 판정한다. 턴 경계는 "진짜 user 프롬프트"(문자열 content 또는 tool_result가 없는
# 배열)이며, tool_result user 라인은 경계가 아니다. `isSidechain: true`(서브에이전트 턴)은
# 제외한다. `thinking` 블록은 R008 접두사를 가질 수 없으므로 판정 전에 제거한다.
#
# R008 판정은 블록 인접성이 아니라 **턴 단위 개수 비교**다 (#1563 찐빠 #1). R008 원문은
# "For parallel calls: list ALL identifications BEFORE the tool calls." 즉 병렬 배치의 식별을
# 배치 앞에 모아 나열하라는 규칙이지, 매 tool_use 직전에 text 블록을 끼우라는 요구가 아니다.
# 인접성 판정은 R009가 MUST로 요구하는 병렬 배치 `[text, tool_use, tool_use]`에서 2번째 이후
# tool_use를 무조건 위반으로 집계했다. 새 판정: violations = max(0, tool_use 수 − announce 수).
# announce 인정 범위: `[agent][model] → Tool:` 라인(도구당 1개). `→ Target:`은 `→ Tool:`의
# 동반 라인이라 중복 계수 금지(도구당 2로 세어 누락을 놓침). R008 §"Parallel Spawn Prefix Rule"이
# 규정한 spawn 표기(`→ Spawning:` 헤더 + 에이전트당 `[N] type:model → desc` 라인, `→ Tool: Agent`
# 없음)도 포함 — 에이전트당 단위는 번호 라인이고, 번호 라인이 없을 때만(단일 spawn) 헤더를 1로 센다.
# 위반 샘플은 announce가 모자란 만큼 턴의 마지막 tool_use들을 보고한다(결손 개수 기준).
#
# 분모에서 제외하는 도구: `Skill` (#1569). R008 §"Tier-3 Interaction Tool Prefix" 표는 Skill을
# 명시 면제한다 — "Skill | NO separate R008 prefix — identified via R007 `claude → {skill-name}`
# integrated header instead". 즉 준수한 스킬 호출은 `┌─ Agent: claude → homework` 통합 헤더만
# 남기고 `→ Tool:` 라인을 쓰지 않으므로, Skill tool_use를 세면 규칙을 정확히 지킨 턴에
# `R008 접두사=1` 오탐이 찍힌다.
#
# 이 판정(턴 단위 개수 비교, Skill 제외, 아래 응답 단위 제외)은 r007-r008-drift-advisor.sh와
# 공유된다 — 한쪽만 고치면 재오염된다. 비문자열 `.text`를 빈 문자열로 세는 처리도 같다. 단일 spawn 표기, 역방향 신호 등
# advisor에만 있는 판정은 여기에 없다.
#
# Per-response exclusion (#2137, same rules as the advisor): a response = the assistant records of
# the turn with the same `.message.id`. CC can record a response written with prefixes without its
# text block, so tool calls of a response without text are "cannot be checked", not missing. Text =
# a non-empty string `.text`. A record without a usable string id, and a response with non-array
# content, keep the old verdict. Known trade-off: a response that really had no text is no longer
# reported as missing.
#
# 성능: 줄마다 jq를 포크하던 구조를 jq 1회 포크로 교체.
JQ_REFLECT='
split("\n")
| map(select(length > 0) | (fromjson? // empty))
| map(select(type == "object" and (.message | type) == "object" and (.isSidechain // false) != true))
# (#2137) A line that is no object and a record whose .message is no object are ignored like a broken
# line, as in the advisor. The first is a jq error; the second makes `.message.role?` empty, and an
# empty update resets the turn counter of the foreach below.
# (#1876) api-request-blob records are request copies, not conversation lines — same filter as
# r007-r008-drift-advisor.sh (shared verdict; fixing one side only re-contaminates).
# Denylist chosen: in the review corpus, records with `.message.role` were type user 10606 /
# assistant 19846 / api-request-blob 351, none lacking `.type` (#1882 review).
| map(select((.type? // "") != "api-request-blob"))
| [ foreach .[] as $l (0;
      (if ($l.message.role? == "user")
          and ( (($l.message.content | type) == "string")
                or (([ $l.message.content[]? | select(.type? == "tool_result") ] | length) == 0) )
       then . + 1 else . end);
      {g: ., l: $l}) ]
| map(select(.l.message.role? == "assistant"))
| group_by(.g)
| map(
    (reduce (.[] | .l | select((.message.id? | type) == "string" and (.message.id | length) > 0)) as $m ({};
       .[$m.message.id] = ((.[$m.message.id] // false)
         or (($m.message.content | type) != "array")
         or (([ $m.message.content[]? | select(.type? == "text") | .text? | strings | select(length > 0) ] | length) > 0))
     )) as $has_text
    | { blocks: [ .[].l.message.content[]? | select(.type? != "thinking") ],
        checkable: [ .[].l
                     | select(.message.id? | if type == "string" and length > 0 then $has_text[.] else true end)
                     | .message.content[]? | select((.type? == "tool_use") and ((.name? // "") != "Skill")) ] })
| . as $turns
| ($turns | length) as $total
| [ range(0; $total)
    | . as $ti
    | ($turns[$ti].blocks) as $blocks
    # A non-string `.text` counts as "", as in the advisor (#1962): only strings reach split and join.
    | ([ $blocks[] | select(.type? == "text") ][0] | ((.text? | strings) // "")) as $ftext
    | (($ftext | split("\n") | .[0]) // "") as $fline
    | ( if ($ftext | length) > 0
           and ((($fline | test("^┌─ Agent:")) or ($fline | test("^\\[.+\\]"))) | not)
        then [ {k: "R007", turn: ($ti + 1), s: ($fline[0:120])} ]
        else [] end )
      + ( ([ $blocks[] | select(.type? == "text") | ((.text? | strings) // "") ] | join("\n") | split("\n")) as $lines
          | ([ $lines[] | select(test("\\[.+\\]\\[.+\\] ?(→|->|—>) ?Tool:")) ] | length) as $an_tool
          | ([ $lines[] | select(test("^[[:space:]]*\\[[0-9]+\\][[:space:]].*(→|->|—>)")) ] | length) as $an_spawn_item
          | ([ $lines[] | select(test("\\[.+\\]\\[.+\\] ?(→|->|—>) ?Spawning:")) ] | length) as $an_spawn_hdr
          | ($an_tool + (if $an_spawn_item > 0 then $an_spawn_item else $an_spawn_hdr end)) as $announce
          | ([ $blocks[] | select((.type? == "tool_use") and ((.name? // "") != "Skill")) ] | length) as $ntools
          | ($turns[$ti].checkable) as $tus
          | (if ($tus | length) > $announce then ($tus | length) - $announce else 0 end) as $r008n
          # 0 when the announces cover every call of the turn: that turn was clean before (#2137).
          | (if $ntools > $announce then $ntools - ($tus | length) else 0 end) as $unver
          | (if $r008n > 0
             then [ $tus[(($tus | length) - $r008n):][]
                    | {k: "R008", turn: ($ti + 1),
                       # cut like the names of the advisor
                       s: (.name? // "" | tostring | if length > 128 then .[0:128] + "…" else . end)} ]
             else [] end)
            + (if $unver > 0 then [ {k: "UNVER", n: $unver} ] else [] end) )
  ]
| flatten
| . as $all
| [ $all[] | select(.k != "UNVER") ] as $viol
| ( [ ($total | tostring),
      ([ $viol[] | select(.k == "R007") ] | length | tostring),
      ([ $viol[] | select(.k == "R008") ] | length | tostring),
      ([ $all[] | select(.k == "UNVER") | .n ] | add // 0 | tostring) ] | @tsv ),
  ( $viol[0:3][]
    | if .k == "R007" then "- [R007 turn \(.turn)]: \(.s)"
      else "- [R008 turn \(.turn)]: \(.s), missing prefix" end )
'

# --rawfile, not `jq -Rs`: that one breaks a character on the border of its 4,095-byte blocks, so that
# a correct header or arrow no longer matched (#2137).
analysis=$(jq -nr --rawfile raw "$TRANSCRIPT_PATH" "\$raw | $JQ_REFLECT" 2>/dev/null) || analysis=""
# The program always prints a counts line, so no output means that it failed. The log then says so:
# "0 violations in 0 turns" would read as a clean session.
analysis_failed=0
[ -n "$analysis" ] || analysis_failed=1

counts_line=$(printf '%s\n' "$analysis" | head -1)
total_turns=$(printf '%s' "$counts_line" | cut -f1)
r007_violations=$(printf '%s' "$counts_line" | cut -f2)
r008_violations=$(printf '%s' "$counts_line" | cut -f3)
r008_unverifiable=$(printf '%s' "$counts_line" | cut -f4)
sample_lines=$(printf '%s\n' "$analysis" | tail -n +2)

[ -n "$total_turns" ] || total_turns=0
[ -n "$r007_violations" ] || r007_violations=0
[ -n "$r008_violations" ] || r008_violations=0
[ -n "$r008_unverifiable" ] || r008_unverifiable=0

if [ -n "$sample_lines" ]; then
  sample_count=$(printf '%s\n' "$sample_lines" | grep -c . || true)
else
  sample_count=0
fi

# ── Phase 2 (#1196): background_tasks / session_crons 분석 ──
bg_total=$(printf '%s\n' "$BG_TASKS_JSON" | jq 'length' 2>/dev/null || echo 0)
cron_total=$(printf '%s\n' "$SESSION_CRONS_JSON" | jq 'length' 2>/dev/null || echo 0)
bg_dangling_lines=""
cron_lines=""

if [ "$bg_total" -gt 0 ]; then
  # dangling 태스크 목록 (최대 5개): id + status + description (60자 truncate)
  bg_dangling_lines=$(printf '%s\n' "$BG_TASKS_JSON" | jq -r '
    [.[] | select(.status == "running" or .status == "pending" or .status == "in_progress")]
    | .[0:5]
    | map("  - id=\(.id // "?") status=\(.status // "?") desc=\((.description // "") | .[0:60])")
    | join("\n")
  ' 2>/dev/null || echo "")
fi

if [ "$cron_total" -gt 0 ]; then
  cron_lines=$(printf '%s\n' "$SESSION_CRONS_JSON" | jq -r '
    .[0:5]
    | map("  - id=\(.id // "?") schedule=\(.schedule // "?") prompt=\((.prompt // "") | .[0:60])")
    | join("\n")
  ' 2>/dev/null || echo "")
fi

# ── 로그 작성 ──
# Looked at here, after the analysis and right before the first write: while an `omcustom init` is
# unfinished nothing is written into the project.
marker="${PROJECT_ROOT}/.omcustom-init-unfinished.json"
if [ -e "$marker" ] || [ -L "$marker" ]; then exit 0; fi
mkdir -p "${OUTPUT_DIR}"
{
  echo ""
  echo "## Session ${SESSION_ID} — ${ISO8601}"
  echo ""
  if [ "$analysis_failed" -eq 1 ]; then
    echo "- **Analysis failed**: the transcript could not be analyzed, so R007/R008 violations and turns are not known"
  else
    echo "- **R007 violations**: ${r007_violations}"
    echo "- **R008 violations**: ${r008_violations}"
  fi
  if [ "$r008_unverifiable" -gt 0 ]; then
    echo "- **R008 cannot be checked**: ${r008_unverifiable} (tool calls in responses without a text block; not counted as violations)"
  fi
  if [ "$analysis_failed" -eq 0 ]; then
    echo "- Total assistant turns analyzed: ${total_turns}"
  fi
  echo "- **Background tasks (#1196)**: total=${bg_total}, dangling=${BG_DANGLING_COUNT}"
  echo "- **Session crons (#1196)**: total=${cron_total}"
  if [ $sample_count -gt 0 ]; then
    echo ""
    echo "### Sample violations (최대 3개)"
    printf '%s\n' "${sample_lines}"
  fi
  if [ -n "$bg_dangling_lines" ]; then
    echo ""
    echo "### Dangling background tasks (최대 5개)"
    printf '%s\n' "${bg_dangling_lines}"
  fi
  if [ -n "$cron_lines" ]; then
    echo ""
    echo "### Session crons (최대 5개)"
    printf '%s\n' "${cron_lines}"
  fi
} >> "${LOG_FILE}"

if [ "$analysis_failed" -eq 1 ]; then
  echo "[session-reflection] Analysis failed: no counts bg_dangling=${BG_DANGLING_COUNT} crons=${cron_total}" >&2
  exit 0
fi
echo "[session-reflection] Analysis complete: R007=${r007_violations} R008=${r008_violations} turns=${total_turns} bg_dangling=${BG_DANGLING_COUNT} crons=${cron_total}" >&2
WORKER_EOF

# ── 백그라운드로 실행 (Stop hook 시간 예산 <3s 준수) ──
# 전체 subshell의 표준 입출력을 분리하여 부모의 파이프를 붙들지 않는다.
# 분석은 비동기이며 완료 후 임시 파일을 제거한다. setsid/session 생존 보장은 없다.
WORKER_ERR_LOG="${OMC_STATE_DIR}/.claude-reflection-err-${PPID}.log"
# Create the log on first run; a FIFO, symlink or foreign file at that path goes to /dev/null (#2021).
state_create "$WORKER_ERR_LOG"
if state_ok "$WORKER_ERR_LOG"; then
  _err_log=$WORKER_ERR_LOG
else
  _err_log=/dev/null
fi

(
  # `|| true`: the worker script is removed also when the worker fails.
  printf '%s\0%s\0' "$bg_tasks_json" "$session_crons_json" | bash "$WORKER_SCRIPT" \
    "$TRANSCRIPT_PATH" \
    "$PROJECT_ROOT" \
    "$session_id" \
    "$SCRIPT_DIR" \
    "$bg_dangling_count" || true
  rm -f "$WORKER_SCRIPT"
) </dev/null >/dev/null 2>>"$_err_log" &
disown $! 2>/dev/null || true

# ── 출력 없이 즉시 종료 ──
exit 0
