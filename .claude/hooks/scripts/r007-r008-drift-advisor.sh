#!/usr/bin/env bash
# r007-r008-drift-advisor.sh — PROACTIVE R007/R008 drift advisory (#1229, #1545, #1547, #1553)
#
# Wired to THREE trigger points:
#   1. UserPromptSubmit — fires before Claude responds to a user-typed prompt (#1229).
#   2. SubagentStop — fires when a background subagent (Agent tool) completes, covering
#      autonomous-loop re-entry (e.g. /fsd) where the orchestrator resumes WITHOUT a
#      UserPromptSubmit event. Prior to #1545, autonomous-loop re-entry had zero R007/R008
#      advisory coverage since UserPromptSubmit never fires in that path.
#   3. PostToolUse — fires after every tool call, covering the remaining structural gap
#      (#1553): an orchestrator-only stretch BEFORE the first subagent spawn satisfies
#      neither UserPromptSubmit (no user input) nor SubagentStop (no subagent yet).
#      Measured 2026-08-05: 7/8 responses in such a stretch had missing R007 headers with
#      zero advisory fires.
#
# Inspects the LAST completed assistant TURN in the session transcript for R007/R008
# compliance. If the turn drifted (missing identification header / tool prefix), delivers
# an advisory so the next response self-corrects.
#
# This is the PROACTIVE complement to the retroactive session-reflection.sh (Stop hook, #1190).
# Detection patterns are shared with session-reflection.sh, except the advisor-only ones.
#
# Advisory-only: NEVER blocks. Exit status: 0. MEASURED (bash 3.2, `set -euo pipefail`) in every probe
# (4 hook events x valid/corrupt/missing transcript, plus malformed JSON, empty stdin, array and scalar
# payloads); the EXIT trap below keeps it 0 when a command fails on an input nobody thought of. What
# was not printed by then is lost: no advisory for that turn.
#
# Scope gate (#1650 D): the advisor judges the ORCHESTRATOR's turns only. When the hook fires
# from INSIDE a subagent session (the payload carries `agent_id`) it exits immediately — see
# the measured rationale at the gate itself. SubagentStart/SubagentStop are exempt because
# `agent_id` is a required TARGET identifier there, not an in-subagent marker.
#
# ── Transcript schema (MEASURED 2026-08-05, #1553) ────────────────────────────────────
# Claude Code JSONL lines do NOT carry a TOP-LEVEL `role`/`content`. The measured top-level
# key set is:
#   attributionSkill, cwd, effort, entrypoint, gitBranch, isSidechain, message, parentUuid,
#   requestId, sessionId, session_id, timestamp, type, userType, uuid, version
# The role lives at `.message.role` and the content blocks at `.message.content`.
# The previous implementation selected `.role` / `.content`, which ALWAYS evaluated to empty
# — so this advisor exited before ever reaching its detection logic and had NEVER fired
# (verified: 0 occurrences of `"additionalContext":` across 771 transcripts; a live probe
# produced 0 bytes on both stdout and stderr).
#
# Additional measured facts that shape this implementation:
#   * ONE content block per JSONL line (867 assistant lines across 3 sessions, 0 multi-block).
#     A single assistant TURN therefore spans MULTIPLE consecutive lines. Treating "the last
#     assistant line" as "the last turn" makes the R008 adjacency test (`i > 0`) permanently
#     false — every tool call would be reported as a violation. Turn reconstruction is a
#     PRECONDITION for the PostToolUse wiring, not an optimization.
#   * `isSidechain: true` marks subagent turns. They MUST be excluded or a subagent's turn
#     is misattributed to the orchestrator. (Note: jq's `//` treats `false` as empty, so the
#     filter is written as `(.isSidechain // false) != true`.)
#   * User lines are NOT all turn boundaries — tool results arrive as `.message.role == "user"`
#     with `tool_result` content blocks. Only a genuine prompt (string content, or an array
#     with no tool_result block) ends a turn.
#   * `thinking` blocks are interleaved with text/tool_use and never carry an R008 prefix;
#     they are filtered out before analysis.
#   * NOTE (#1654, v1.1.63): narration 블록은 트랜스크립트에 type:"thinking"(signature 라벨
#     narration)으로 직렬화되므로 아래 select(.type? != "thinking")이 함께 배제한다 — 의도된
#     동작: narration에는 R007/R008 마커가 실리지 않는다(실측 47블록 0건).
#
# ── R008 verdict: TURN-LEVEL COUNTING, not block adjacency (#1563 찐빠 #1) ─────────────
# R008 (`.claude/rules/MUST-tool-identification.md`) says, verbatim:
#     "For parallel calls: list ALL identifications BEFORE the tool calls."
# The rule therefore requires the announce lines of a parallel BATCH to be grouped ahead of
# the batch — it does NOT require a text block wedged immediately before every single
# tool_use. The previous implementation tested block ADJACENCY (`$blocks[i-1]` is a text
# block matching the prefix), so in a compliant parallel batch `[text, tool_use, tool_use]`
# every tool_use after the first had a `tool_use` predecessor and was counted as a violation
# — R009 MANDATES those batches, so the advisor fired against rule-compliant behavior
# (measured: 212 bytes on a compliant live turn, 348 on a synthetic fixture; both must be 0).
#
# The verdict is now a per-turn count comparison (calls of text-less responses are left out, #2137):
#     violations = max(0, tool_use_blocks − announce_lines)
#
# Announce lines counted (over ALL text blocks of the turn, split into lines):
#   * `[agent][model] → Tool: X`   — the Core Rule form; ONE per tool call.
#   * `→ Target:` is NOT counted. It is the COMPANION line of `→ Tool:` (Core Rule prints the
#     pair), so counting it would score 2 per tool and silently mask real omissions.
#   * Spawn notation from R008 §"Parallel Spawn Prefix Rule", which documents parallel Agent
#     calls as a `[agent][model] → Spawning:` header followed by one indented
#     `[N] subagent_type:model → description` line per agent — with NO `→ Tool: Agent` line.
#     The per-agent unit is the numbered line, so those are counted when present; the bare
#     `→ Spawning:` header counts only when no numbered line exists (single-agent spawn, which
#     R008 explicitly exempts from the `[N]` prefix). Excluding this notation would recreate
#     exactly the false positive this fix removes (N Agent tool_use blocks, 0 `Tool:` lines).
#
# Tool calls EXCLUDED from the denominator:
#   * `Skill` — R008 §"Tier-3 Interaction Tool Prefix" exempts it verbatim:
#       "Skill | NO separate R008 prefix — identified via R007 `claude → {skill-name}`
#        integrated header instead"
#     A compliant skill invocation therefore emits a `┌─ Agent: claude → homework` header and
#     NO `→ Tool:` line, so counting the Skill tool_use scored `R008 접두사=1` against a turn
#     that follows the rule exactly (verified against the R008 table, #1569). The exclusion
#     lives in the SHARED verdict, so session-reflection.sh carries the identical select or
#     the next copy re-contaminates.
#
# R007 detection (first line of the turn's first text block) is unchanged.
#
# ── Performance ───────────────────────────────────────────────────────────────────────
# The previous implementation forked jq once PER LINE inside a `while read` loop (measured
# 2.80s and 8.64s on real transcripts). PostToolUse fires on EVERY tool call, so that cost
# would stall the session. This version reads a bounded `tail -n 200` window and forks jq
# exactly ONCE for the whole analysis.
#
# ── Dedup ─────────────────────────────────────────────────────────────────────────────
# PostToolUse fires repeatedly within a single turn. The turn's first assistant line `uuid`
# is recorded in a per-session marker file; the same turn never produces a second advisory.
# SubagentStop has a marker of its own: an advisory given there must not silence the one of the
# main turn. The marker is transcript content only (no `date`, no randomness), so it is testable.
#
# ── Delivery mechanism (#1547 fix) ────────────────────────────────────────────────────
#   Per the official Claude Code hook spec, stderr on exit 0 is NEVER fed into the model's
#   context for ANY hook event (it is only visible in transcript debug mode, i.e. to a human).
#   The confirmed non-blocking delivery path is `hookSpecificOutput.additionalContext` in
#   JSON stdout with exit 0:
#     {"hookSpecificOutput": {"hookEventName": "<event>", "additionalContext": "<text>"}}
#   `hookEventName` MUST echo the ACTUAL firing event — a wrong value invalidates the output,
#   so a missing `hook_event_name` field is a hard `exit 0` (no default is guessed).
#   This is NOT the same as `"decision": "block"` — that would force Stop/SubagentStop to
#   block, exactly the behavior R021 (advisory-first enforcement) forbids here. Exit code MUST
#   stay 0 — exit 2 causes Claude Code to discard JSON output and treat stderr as a blocking
#   error instead.
#   The stderr line is kept purely as a human-visible audit trail.
#
# 환경변수 override (테스트/디버깅용):
#   OMCUSTOM_R007_ADVISOR=off  — advisory 완전 비활성화 (pass-through)
#   OMCUSTOM_TRANSCRIPT_BASE   — transcript 디렉토리 경로 override (설정 시 최우선)
#   OMCUSTOM_R007_MARKER_DIR   — dedup 마커 디렉토리 override (기본 ${TMPDIR:-/tmp})
#   OMCUSTOM_R008_REVERSE=on   — 역방향 신호(예고했으나 도구 미호출) 활성화. 기본 off.
#   OMCUSTOM_R007_COUNTS=on    — 문장 대신 판정 숫자만 출력 (homework 스킬 계수 스크립트 전용). 기본 off.
set -euo pipefail
trap 'exit 0' EXIT
# ── stdin 읽기 ──
input=$(cat)

# ── Opt-out 체크 ──
if [ "${OMCUSTOM_R007_ADVISOR:-}" = "off" ]; then
  exit 0
fi

# ── jq 의존성 체크 ──
if ! command -v jq >/dev/null 2>&1; then
  exit 0
fi

# ── 입력 필드 추출 (jq 1회 fork) ──
# stdin 가드: 비-JSON이면 jq가 실패해 `|| exit 0`으로 무음 종료하고, 유효 JSON이지만 객체가
# 아니면(배열/문자열/숫자) `select(type == "object")`가 걸러 빈 출력 → session_id 공백 → exit 0.
# 두 경로 모두 추가 fork 없이 기존 1회 fork 안에서 처리한다(PostToolUse는 매 도구 호출마다 발화).
meta=$(printf '%s' "$input" | jq -r 'select(type == "object") | [(.session_id // ""), (.hook_event_name // ""), (.transcript_path // ""), (.agent_id // "")] | @tsv' 2>/dev/null) || exit 0
session_id=$(printf '%s' "$meta" | cut -f1)
hook_event_name=$(printf '%s' "$meta" | cut -f2)
transcript_in=$(printf '%b' "$(printf '%s' "$meta" | cut -f3)") # %b undoes the escapes of @tsv (#2137)
agent_id=$(printf '%s' "$meta" | cut -f4)

if [ -z "$session_id" ]; then
  exit 0
fi

# ── 서브에이전트 세션이면 즉시 종료 (#1650 D) ────────────────────────────────────────────
# settings 훅은 서브에이전트 세션에서도 발화한다(서브에이전트의 매 도구 호출마다 PostToolUse).
# 그 발화가 남기는 advisory 피드백이 서브에이전트의 마지막 턴들을 잠식해 완료 보고를 대체하는
# 현상이 관측됐다(R020 8항 — 훅 피드백 잠식).
#
# 판별 신호 실측 (CC 2.1.259 바이너리의 훅 입력 zod 스키마 원문):
#   agent_id: optional — "Subagent identifier. Present only when the hook fires from within a
#   subagent (e.g., a tool called by an AgentTool worker). Absent for the main thread, even in
#   --agent sessions. Use this field (not agent_type) to distinguish subagent calls from
#   main-thread calls."
# 그리고 공통 페이로드 빌더가 모든 훅 이벤트에 `agent_id: o?.agentId`를 실어 보낸다.
# 즉 플랫폼이 명시적으로 지정한 판별 필드다. `agent_type`은 쓰지 않는다 — 같은 스키마가
# "--agent로 시작한 세션의 메인 스레드에도(agent_id 없이) 존재한다"고 못박고 있다.
#
# 다른 두 후보가 왜 작동하지 않는지(실측):
#   * 트랜스크립트의 isSidechain / agentId 레코드 필드 — 서브에이전트 전용 파일
#     agent-<hex>.jsonl의 전 레코드에 존재하지만(실측 65/65, 3/3), 공통 빌더는
#     `transcript_path: Lp(e.id)`로 **세션 id**에서 경로를 만들고 서브에이전트는 부모의
#     session id를 공유한다(실측: agent-*.jsonl의 sessionId == 부모 UUID). 따라서 서브에이전트
#     안에서 발화한 훅이 읽는 파일은 **부모의 메인 트랜스크립트**이고, 그 파일에는 isSidechain
#     true도 agentId도 없다. 이것이 바로 잠식 경로다.
#   * transcript_path의 `agent-*.jsonl` 경로 패턴 — 같은 이유로 그 경로가 오지 않는다
#     (`agent_transcript_path`는 SubagentStop 페이로드에만 추가되는 별도 필드다).
#
# SubagentStart/SubagentStop은 예외다: 두 이벤트의 스키마는 agent_id를 **필수**로 두고 그 값은
# "대상 서브에이전트"의 식별자다(`Ae().and({hook_event_name:"SubagentStop", agent_id, ...})`).
# 즉 이 두 이벤트에서 agent_id는 "서브에이전트 안에서 발화했다"는 표지가 아니므로, 여기서
# 게이트를 걸면 #1545 자율 루프 커버리지가 통째로 사라진다.
case "$hook_event_name" in
  SubagentStart|SubagentStop)
    : # agent_id는 대상 식별자 — 판별 신호로 쓰지 않는다
    ;;
  *)
    if [ -n "$agent_id" ]; then
      exit 0
    fi
    ;;
esac

# hook_event_name이 없으면 hookSpecificOutput.hookEventName을 정확히 채울 수 없다.
# 잘못된 기본값은 출력을 무효화하므로 추측하지 않고 즉시 종료한다 (fallback 제거).
if [ -z "$hook_event_name" ]; then
  exit 0
fi

# ── transcript 경로 결정 ──
# 우선순위: 테스트 override > 훅 페이로드의 transcript_path > 기본 경로(프로젝트 경로의 [A-Za-z0-9-] 밖 문자를 `-` 로, #2085)
if [ -n "${OMCUSTOM_TRANSCRIPT_BASE:-}" ]; then
  TRANSCRIPT_PATH="${OMCUSTOM_TRANSCRIPT_BASE}/${session_id}.jsonl"
elif [ -n "$transcript_in" ]; then
  TRANSCRIPT_PATH="$transcript_in"
else
  TRANSCRIPT_PATH="${HOME}/.claude/projects/$(jq -rn --arg p "${CLAUDE_PROJECT_DIR:-$PWD}" '$p | gsub("[^A-Za-z0-9-]"; "-")' 2>/dev/null)/${session_id}.jsonl" || exit 0
fi

if [ ! -f "$TRANSCRIPT_PATH" ]; then
  exit 0
fi

# ── 마지막 assistant 턴 재구성 + R007/R008 판정 (jq 1회 fork) ──
# 출력(TSV, 턴이 없으면 무출력): turn-uuid, r007, r008, r008-reverse, 도구 이름, r007-textless, r008-unverifiable
#
# ── 역방향 신호는 이 advisor 전용 (session-reflection.sh에 복제하지 않는다) ────────────
# forward 판정식은 session-reflection.sh(Stop 훅)와 공유되지만(#2137 응답 단위 제외 포함), 역방향 신호는 의도적으로
# 여기에만 둔다. 근거: 역방향이 잡는 결함 턴은 tool_use가 0건이라 PostToolUse/SubagentStop이
# 애초에 발화하지 않고, Stop 훅은 세션이 끝난 뒤라 그 턴을 교정할 기회가 이미 없다. 두
# 파일에 복제하면 같은 결함을 두 번 보고하면서 교정 기회는 여전히 0인 상태가 된다.
# 기본 off(OMCUSTOM_R008_REVERSE)인 실험 신호를 복제하면 되돌릴 지점도 두 곳이 된다.
JQ_LAST_TURN='
split("\n") | (length - (if .[-1] == "" then 1 else 0 end)) as $wlc
| map(select(length > 0) | (fromjson? // empty))
| map(select(type == "object" and (.message | type) == "object" and (.isSidechain // false) != true))
# (#2137) A line that is no object (7, "x", []) and a record whose .message is no object are ignored like
# a broken line. Indexing the first is a jq error, which would leave the whole transcript unjudged.
# (#1876) api-request-blob records carry a copy of the request message (role=assistant/user,
# no isSidechain) — they are NOT conversation lines. Left in, a trailing assistant blob is picked
# as $last and double-counts tool_use/announce blocks, and a user blob acts as a turn boundary.
# Denylist (not an allowlist on .type): in the review corpus, records with `.message.role` were type
# user 10606 / assistant 19846 / api-request-blob 351, none lacking `.type` (#1882 review).
# NOTE: this filter runs AFTER `tail -n 200`, so blob lines occupy part of the 200-line window. Review
# measurement: no false positives, only #1628 saturation-guard silence (judgment skipped when the
# window has no boundary). Do not reorder without re-measuring.
| map(select((.type? // "") != "api-request-blob"))
| . as $L
| ($L | length) as $n
| [ range(0; $n) | select($L[.].message.role? == "assistant") ] as $ai
| if ($ai | length) == 0 then empty
  else
    ($ai[-1]) as $last
    # (#1625 찐빠 #3 조사 메모) `<task-notification>` / `Stop hook feedback:`를 role=user
    # string content 경계 판정에서 제외하는 방안을 시도했으나, 실측(200ee7fe /fsd 자율 루프
    # 세션, tail-200 윈도우 시뮬레이션)에서 **역효과가 확정**되어 반려한다. 이 마커들은
    # UserPromptSubmit이 발생하지 않는 자율 루프 재진입에서 사실상 유일한 턴 경계 신호다
    # (파일 상단 header 주석 참조) — 제외하면 $bi가 통째로 비어 $b=-1로 폴백해, 서로
    # 독립적이고 각각 컴플라이언트한 후속 응답들이 하나의 거대 turn으로 계속 병합되고
    # r008 드리프트가 6→10→9로 오히려 커졌다(제외 적용 전에는 각 응답이 새 turn으로
    # 올바르게 분리되어 0/0이었음). 이 조사에서 확정된 실제 원인은 별도 메커니즘이다:
    # tail -n 200 윈도우 안에 경계가 전혀 없을 때 $b=-1로 폴백해 슬라이딩 윈도우 전체를
    # 하나의 turn으로 병합하는 구조 — 본 수정의 승인 범위(0-tool-use 가드 1건) 밖이므로
    # 별도 이슈로 보고한다(오케스트레이터 완료 보고 참조). → #1628로 등록·수정 완료:
    # 아래 $b 바인딩 직후의 "(#1628)" 주석 및 $wlc 포화 가드 참조.
    | [ range(0; $last + 1)
        | select( ($L[.].message.role? == "user")
                  and ( (($L[.].message.content | type) == "string")
                        or (([ $L[.].message.content[]? | select(.type? == "tool_result") ] | length) == 0) ) ) ] as $bi
    | (if ($bi | length) > 0 then $bi[-1] else -1 end) as $b
    # (#1628) 경계가 전혀 없는 경우($bi 비어있음)를 두 케이스로 나눈다:
    #   (a) 윈도우가 포화($wlc >= 200 — tail -n 200이 실제로 200줄을 반환) — 윈도우 밖에
    #       진짜 경계가 있었을 수 있다. 이 경우 $b=-1로 윈도우 전체를 하나의 turn으로
    #       병합하면, 서로 독립적이고 각각 컴플라이언트한 여러 응답이 합쳐져 announce/
    #       tool_use 카운트가 어긋나 R008 위양성이 5~10건대로 요동친다(#1628 실측). 판정
    #       자체를 스킵한다(empty — 아래에서 result가 비어 exit 0으로 이어진다).
    #   (b) 윈도우가 포화되지 않음($wlc < 200 — tail이 transcript 전체를 다 읽었다는 뜻) —
    #       세션이 정말로 짧아 첫 턴부터 지금까지 경계가 없는 것이므로, 기존 $b=-1 폴백을
    #       그대로 유지한다(#1625 찐빠 #3이 확정한 자율 루프 경계 대체 신호와 동일 로직).
    | if ($bi | length) == 0 and $wlc >= 200 then empty
      else
      (
      [ range($b + 1; $last + 1) | $L[.] | select(.message.role? == "assistant") ] as $turn
    | [ $turn[] | .message.content[]? | select(.type? != "thinking") ] as $blocks
    | ($turn[0].uuid? // "" | if type == "array" or type == "object" then "" else . end) as $tuuid
    # (#1962) A non-string `.text` (number/array/object) counts as an EMPTY text block (same as
    # text: ""): only string values reach split/join, so one malformed block cannot silence the turn.
    | ([ $blocks[] | select(.type? == "text") ][0] | ((.text? | strings) // "")) as $ftext
    | (($ftext | split("\n") | .[0]) // "") as $fline
    | (if ($ftext | length) == 0 then 0
       elif ($fline | test("^┌─ Agent:")) or ($fline | test("^\\[.+\\]")) then 0
       else 1 end) as $r007
    | ([ $blocks[] | select(.type? == "text") | ((.text? | strings) // "") ] | join("\n") | split("\n")) as $lines
    # (#1950) TEXT-LESS turn: ZERO non-empty text blocks in the whole turn, while the turn has at
    # least one block that is neither `thinking` nor `redacted_thinking` (a thinking-only stub is not a
    # response). Counted over ALL text blocks, independent of the $r007 predicate (which looks at the
    # first text block only): `[text(""), text("┌─ Agent: …"), tool_use]` is NOT text-less. $r007 itself
    # is unchanged; this separate signal lets the advisory SAY the header could not be checked, without
    # asserting a violation — CC 2.1.251+ may not record text blocks (#1706).
    | (if ([ $blocks[] | select((.type? // "") != "redacted_thinking") ] | length) > 0
          and ([ $blocks[] | select((.type? == "text") and ((.text? // "") | type == "string" and length > 0)) ] | length) == 0
       then 1 else 0 end) as $textless_old
    # (#1959 ①) Empty-first-block turn: the FIRST text block is empty ($ftext, the same operand $r007
    # reads, so $r007 stays 0 and unchanged) while a LATER non-empty text block exists and its first line
    # carries no R007 header (same two header regexes as $r007). The header cannot be checked on the
    # first block, so it joins the r007_textless signal instead of being silently passed. Only the first
    # line of the FIRST non-empty text block is checked: if that line carries a header the turn is not
    # counted, whatever later blocks contain. Turns with no non-empty text block at all are already
    # covered by $textless_old. Whitespace-only first blocks have length > 0 and stay on the $r007 path.
    | ([ $blocks[] | select(.type? == "text") | (.text? // "") | select(type == "string" and length > 0) ][0] // "") as $ntext
    | (($ntext | split("\n") | .[0]) // "") as $nline
    | (if ($ftext | length) == 0 and ($ntext | length) > 0
          and (($nline | test("^┌─ Agent:")) or ($nline | test("^\\[.+\\]"))) == false
       then 1 else 0 end) as $textless_empty_first
    | (if $textless_old == 1 or $textless_empty_first == 1 then 1 else 0 end) as $textless
    | ([ $lines[] | select(test("\\[.+\\]\\[.+\\] ?(→|->|—>) ?Tool:")) ] | length) as $an_tool
    # Core Rule 접두사 중 Agent 스폰을 가리키는 것만 따로 센다 — 아래 스폰 표기 중복 차감용.
    | ([ $lines[] | select(test("\\[.+\\]\\[.+\\] ?(→|->|—>) ?Tool: ?Agent")) ] | length) as $an_tool_agent
    | ([ $lines[] | select(test("^[[:space:]]*\\[[0-9]+\\][[:space:]].*(→|->|—>)")) ] | length) as $an_spawn_item
    # 단일 스폰 표기 (#1650 E): R008 §"Agent Tool Format"이 규정하는 `subagent_type:model → desc`
    # 라인. 같은 절의 Parallel Spawn Prefix Rule은 **단일 스폰을 `[N]` 접두사에서 명시적으로
    # 면제**하므로, 번호 없는 이 형태가 단일 스폰의 정규 표기다. $an_spawn_item은 번호 형태만
    # 세므로 이 라인은 announce에 0을 기여했고, Agent tool_use가 그대로 위반으로 계상됐다.
    # 줄 시작 앵커(선행 공백만 허용)는 필수다 — `- mgr-x:sonnet → ...` 같은 리스트 산문이나
    # 문장 중간 인용이 announce로 계상되면 forward 판정(max(0, ntools - announce))에서 실제
    # 누락을 가려버린다.
    | ([ $lines[] | select(test("^[[:space:]]*[a-z][a-z0-9-]*:(haiku|sonnet|opus|fable|inherit)[[:space:]]*(→|->|—>)")) ] | length) as $an_spawn_single
    | ([ $lines[] | select(test("\\[.+\\]\\[.+\\] ?(→|->|—>) ?Spawning:")) ] | length) as $an_spawn_hdr
    # 스폰 표기의 단위는 세분화된 것 우선: 번호 라인 > 단일 스폰 라인 > Spawning 헤더.
    | (if $an_spawn_item > 0 then $an_spawn_item
       elif $an_spawn_single > 0 then $an_spawn_single
       else $an_spawn_hdr end) as $an_spawn
    # 중복 계수 차감 (#1650 E): 같은 턴에 Core Rule `→ Tool: Agent` 접두사가 함께 있으면 스폰
    # 표기 라인은 **같은 호출의 동반 라인**이다 — `→ Target:`이 `→ Tool:`의 동반 라인이라 세지
    # 않는 것과 동일한 논리다. 더해버리면 한 호출이 2로 계상돼, 같은 턴의 다른 진짜 누락을
    # 가린다(forward는 max(0, ntools - announce)라 과대 announce는 조용한 마스킹이 된다).
    # 그래서 스폰 기여분에서 `→ Tool: Agent` 라인 수를 빼되 0에서 바닥을 친다 — 빼기만 하므로
    # announce가 늘지 않아 신규 오탐은 생기지 않는다. 대신 구식의 과대 announce(접두사 +
    # 항목 이중 계수)가 가리던 진짜 누락 — 예: 접두사 1 + [1] 항목 1 + tools=(Agent, Read)에서
    # 미announce Read — 은 새로 발화한다(의도된 동작, v1.1.62 적대적 리뷰 재현 C1/C2).
    | ($an_tool + (if $an_spawn > $an_tool_agent then $an_spawn - $an_tool_agent else 0 end)) as $announce
    | ([ $blocks[] | select((.type? == "tool_use") and ((.name? // "") != "Skill")) ] | length) as $ntools
    # (#2137) A tool call can be checked only when its RESPONSE has text. A response = the assistant
    # records of this turn with the same `.message.id` (one content block per record, so one response
    # spans several records). Measured on CC 2.1.358: responses written with prefixes were recorded
    # with thinking and tool_use blocks only, so their calls are "cannot be checked", not missing.
    #   * Text = a non-empty string `.text`, the same test as $textless_old.
    #   * No usable string id (absent, empty, not a string): the response cannot be rebuilt, so each
    #     such record counts as having text and its calls keep the old verdict. A response with a
    #     record whose `.content` is not an array keeps it too.
    #   * Known trade-off: a response that really had no text is no longer reported as missing.
    | (reduce ($turn[] | select((.message.id? | type) == "string" and (.message.id | length) > 0)) as $m ({};
         .[$m.message.id] = ((.[$m.message.id] // false)
           or (($m.message.content | type) != "array")
           or (([ $m.message.content[]? | select(.type? == "text") | .text? | strings | select(length > 0) ] | length) > 0))
       )) as $has_text
    # 미접두 도구 이름 (#1687): 확인할 수 있는 non-Skill tool_use의 이름을 순서대로 뽑는다. $r008(누락
    # 건수)이 어떤 도구인지 shell에서 드러내는 데 쓰고, 그 개수($nchk)가 $r008의 분모다. A name is cut
    # after 128 characters: Claude Code leaves out an MCP tool with a longer one (CHANGELOG 2.1.292).
    | ([ $turn[] | select(.message.id? | if type == "string" and length > 0 then $has_text[.] else true end)
         | .message.content[]? | select((.type? == "tool_use") and ((.name? // "") != "Skill")) | (.name? // "" | if type == "array" or type == "object" then "" else tostring | if length > 128 then .[0:128] + "…" else . end end) ]) as $tool_names_list
    | ($tool_names_list | length) as $nchk
    # 전체 tool_use(Skill 포함)가 0건인 턴은 forward 판정을 무조건 0으로 고정한다(#1625
    # 찐빠 #3, 이슈 제안 그대로). $ntools(Skill 제외) 기반 산식은 정상 입력에서는 이미
    # 0을 내지만, 명시 가드로 불변식을 코드에 못박아 향후 산식 변경이 이 보장을 조용히
    # 깨뜨리지 않게 한다. $nall_tools는 아래 REVERSE 신호와 공유하는 단일 바인딩이다.
    | ($blocks | map(select(.type? == "tool_use")) | length) as $nall_tools
    | (if $nall_tools == 0 then 0
       elif $nchk > $announce then $nchk - $announce
       else 0 end) as $r008
    # (#2137) Calls that cannot be checked. 0 when the pooled announces cover every call of the turn:
    # that turn was clean before, so this signal never makes the advisor speak where it was silent.
    | (if $ntools > $announce then $ntools - $nchk else 0 end) as $unver
    # REVERSE signal (#1595 제안 #6): announced a tool call, then ended the turn without
    # emitting ANY tool_use block (R009 Self-Check #6). Uses its OWN ANCHORED counter — do NOT
    # reuse $announce. MEASURED over 482 orchestrator turns:
    #   * naive `announce - ntools > 0` fires on 36/482 and DOUBLES the advisory rate; 16 are
    #     pure Skill-exclusion artifacts and 15 more are prose matching the UNANCHORED regexes.
    #   * narrowing to "no tool_use at all" + ANCHORED `→ Tool:` yields 3/3 true positives,
    #     0 false positives; the anchor costs 1 of 969 real announce lines corpus-wide (0.1%).
    # The anchor MUST NOT be applied to $an_tool: forward is max(0, ntools - announce), so
    # under-counting announce INCREASES reported violations.
    # Condition uses ALL tool_use blocks (Skill included) — using the Skill-excluded $ntools
    # would fire on compliant turns that only invoked Skill. This deliberately differs from
    # the $ntools denominator above; it is a separate variable, not a weakening of the Skill
    # exemption (#1569), which still governs the forward verdict.
    | ([ $lines[] | select(test("^\\[[^\\]]+\\]\\[[^\\]]+\\] ?(→|->|—>) ?Tool:")) ] | length) as $an_anchored
    # $nall_tools는 위 forward r008 가드에서 이미 바인딩됨 — 재바인딩하지 않고 재사용한다.
    | (if $nall_tools == 0 and $an_anchored > 0 then $an_anchored else 0 end) as $r008rev
    | [$tuuid, ($r007 | tostring), ($r008 | tostring), ($r008rev | tostring), ($tool_names_list | join(",")), ($textless | tostring), ($unver | tostring)] | @tsv
      )
      end
  end
'

# ── 윈도우 읽기와 포화 여부 (#1628) ──
# $wlc = tail -n 200이 실제로 반환한 줄 수(200이면 포화 — 윈도우 밖에 잘려나간 내용이 있을 수 있음).
# 위 필터의 첫 줄이 판정하는 바로 그 본문에서 센다: 끝의 빈 줄(#2137)과 개행 없는 마지막 줄도 한 줄이다.
# ONE read for the count and the content: the transcript grows all the time, and with two reads a window
# of 199 lines that became 200 in between was judged although it was full (v2.0.51 review). No shell
# variable in between either: bash 3.2 on macOS needed about 34 ms to take 500 KB of UTF-8 in and cut it.
# Not `jq -Rs`: it reads a line in blocks of 4,095 bytes and breaks a character that lies on the border
# (measured on jq 1.7.1 and 1.8.1), so that a correct header or arrow no longer matched (#2137).
# NUL bytes (a transcript cut off by a crash) are dropped before the count, as a shell variable did.
result=$(tail -n 200 "$TRANSCRIPT_PATH" 2>/dev/null \
  | jq -nr --rawfile raw /dev/stdin "\$raw | split(\"\\u0000\") | join(\"\") | $JQ_LAST_TURN" 2>/dev/null) || result=""

if [ -z "$result" ]; then
  exit 0
fi

turn_uuid=$(printf '%s' "$result" | cut -f1)
r007_violations=$(printf '%s' "$result" | cut -f2)
r008_violations=$(printf '%s' "$result" | cut -f3)
r008_reverse=$(printf '%s' "$result" | cut -f4)
# 미접두 도구 이름 목록 (#1687) — text 있는 응답의 non-Skill 도구만, 순서 보존, "," join.
tool_names=$(printf '%s' "$result" | cut -f5)
# text 블록 없는 턴 (#1950) — r007 판정과 별개 신호(필드 6)
r007_textless=$(printf '%s' "$result" | cut -f6)
# text 블록 없는 응답의 도구 호출 수 (#2137) — r008 누락과 별개 신호(필드 7)
r008_unverifiable=$(printf '%s' "$result" | cut -f7)

: "${r007_violations:=0}"
: "${r008_violations:=0}"
: "${r008_reverse:=0}"
: "${r007_textless:=0}"
: "${r008_unverifiable:=0}"

# Counts mode (#2137): the counting script of the homework skill reads the numbers here and not in the
# advisory text, because that text quotes tool names of the transcript. One line: r007, r008,
# r007-textless and r008-unverifiable, separated by tabs. No marker is read or written.
if [ "${OMCUSTOM_R007_COUNTS:-}" = "on" ]; then
  printf '%s\t%s\t%s\t%s\n' \
    "$r007_violations" "$r008_violations" "$r007_textless" "$r008_unverifiable"
  exit 0
fi

# 역방향 신호는 OPT-IN, 기본 off.
# 측정 정밀도는 3/3이지만 표본이 3건뿐이고, 배선 구조상 "예방"이 불가능하다:
# 결함 턴은 tool_use가 0이라 PostToolUse/SubagentStop이 발화하지 않고, UserPromptSubmit은
# 사용자가 이미 개입한 뒤에 발화한다. 기본 on 전환 전에 Stop 배선을 별도로 실측해야 한다.
if [ "${OMCUSTOM_R008_REVERSE:-off}" != "on" ]; then
  r008_reverse=0
fi

# ── 위반이 없으면 아무것도 출력하지 않는다 (오탐 방지) ──
if [ "$r007_violations" -eq 0 ] && [ "$r008_violations" -eq 0 ] && [ "$r008_reverse" -eq 0 ] \
  && [ "$r007_textless" -eq 0 ] && [ "$r008_unverifiable" -eq 0 ]; then
  exit 0
fi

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

# ── dedup: 같은 턴에 대해 두 번 발화하지 않는다 ──
# 마커 키는 transcript 내용(턴의 첫 assistant uuid)에서만 파생 — date/랜덤 사용 금지.
MARKER_DIR="${OMCUSTOM_R007_MARKER_DIR:-${TMPDIR:-/tmp}}"
marker_key=$(printf '%s' "$session_id" | tr -c 'A-Za-z0-9._-' '_')
MARKER_FILE="${MARKER_DIR}/.omcustom-r007-advisor-${marker_key}"
if [ "$hook_event_name" = "SubagentStop" ]; then
  MARKER_FILE="${MARKER_FILE}-subagentstop"
fi

# Only this uid's own regular marker counts (#2021); the trailing newline state_write adds is
# dropped by the command substitution.
if [ -n "$turn_uuid" ] && state_ok "$MARKER_FILE"; then
  prev_uuid=$(state_read "$MARKER_FILE") || prev_uuid=''
  if [ "$prev_uuid" = "$turn_uuid" ]; then
    exit 0
  fi
fi

# ── 위반 문구 조립 (#1643 — 판정 로직 불변, 레이블 의미를 문구 자체가 드러내도록 정정) ──
# 이전 문구 "R007 헤더=%s, R008 접두사=%s"의 %s는 위반 "건수"(0=컴플라이언트)였는데, 레이블
# "헤더"/"접두사"가 "개수"로 오독되어 "R007 헤더=0"이 "헤더가 없다"로 잘못 읽혔다(#1643 진단
# 확정 — 실제로는 헤더가 정상 존재하는 컴플라이언트 상태였다). 값이 위반 건수라는 것을 문구
# 자체가 드러내도록 "누락 N건"으로 표현하고, 위반이 없는 차원은 문구에서 아예 제외한다 — 0건인
# 차원을 언급하면 그 차원도 위반처럼 오독될 수 있기 때문이다.
violation_desc=""
instruction=""
if [ "$r007_violations" -gt 0 ]; then
  violation_desc="R007 에이전트 식별 헤더 누락 ${r007_violations}건"
  instruction="이번 응답은 ┌─ Agent: 헤더로 시작하십시오."
fi
if [ "$r008_violations" -gt 0 ]; then
  if [ -n "$violation_desc" ]; then
    violation_desc="${violation_desc}, R008 도구 식별 접두사 누락 ${r008_violations}건"
    instruction="이번 응답은 ┌─ Agent: 헤더로 시작하고, 이번 메시지에서 호출할 모든 도구의 [agent][model] → Tool: 접두사를 첫 호출 전에 모두 나열하십시오. 다음 호출 하나에만 붙이면 부족합니다."
  else
    violation_desc="R008 도구 식별 접두사 누락 ${r008_violations}건"
    instruction="이번 메시지에서 호출할 모든 도구의 [agent][model] → Tool: 접두사를 첫 호출 전에 모두 나열하십시오. 다음 호출 하나에만 붙이면 부족합니다."
  fi
  # 미접두 도구 이름 귀속 (#1687): announce는 턴 단위로 매칭되므로, $tool_names(순서 보존,
  # 확인 가능한 non-Skill tool_use)의 마지막 r008_violations개를 부족분으로 귀속한다. 카운트 문구
  # "R008 도구 식별 접두사 누락 N건"은 위에서 이미 확정되어 바이트 동일 유지 — 이 접미사는
  # 항상 그 뒤에 이어붙인다. The list stops at 8,000 characters and says how many names it leaves out:
  # Claude Code cuts the output of a hook at 10,000 characters (CHANGELOG 2.1.314).
  if [ -n "$tool_names" ]; then
    r008_missing_tools=$(printf '%s' "$tool_names" | awk -F',' -v n="$r008_violations" '{
      total = NF
      start = total - n + 1
      if (start < 1) start = 1
      out = ""
      for (i = start; i <= total; i++) {
        if (length(out) + length($i) > 8000) {
          out = out " 외 " (total - i + 1) "건"
          break
        }
        if (out != "") out = out ", "
        out = out $i
      }
      print out
    }') || r008_missing_tools=""
    if [ -n "$r008_missing_tools" ]; then
      violation_desc="${violation_desc} (미접두 도구: ${r008_missing_tools})"
    fi
  fi
fi

if [ -n "$violation_desc" ]; then
  advisory_text="[R007/R008 Advisory] 직전 응답에서 ${violation_desc} 감지. ${instruction}"
else
  advisory_text="[R007/R008 Advisory]"
fi

# text 블록이 없는 턴 (#1950): 위반 단정이 아니다 — 헤더 유무를 확인할 수 없다는 사실만 전한다.
# 플랫폼이 text 블록을 기록하지 않는 경우(CC 2.1.251+, #1706 [가설])와 실제 헤더 생략을 이 신호만으로
# 구분할 수 없으므로 문구는 "확인 불가"로 한정하고 r007_missing 문구와 겹치지 않게 분리한다.
# 집계 대상 턴에는 첫 text 블록이 비어 있고 첫 비어있지 않은 블록의 첫 줄에 헤더가 없는 턴(#1959)도 포함된다.
if [ "$r007_textless" -gt 0 ]; then
  advisory_text="${advisory_text} [R007 확인 불가] text 블록이 없는 응답 턴 ${r007_textless}건 — R007 헤더 확인 불가 (플랫폼 미기록일 수 있어 위반으로 단정하지 않습니다). 이번 응답은 text 블록에 ┌─ Agent: 헤더를 먼저 쓰십시오."
fi

# text 블록이 없는 응답의 도구 호출 (#2137): 접두사를 확인할 수 없다는 사실만 전하며 위반 단정이 아니다.
if [ "$r008_unverifiable" -gt 0 ]; then
  advisory_text="${advisory_text} [R008 확인 불가] text 블록이 없는 응답의 도구 호출 ${r008_unverifiable}건 — R008 접두사 확인 불가 (플랫폼 미기록일 수 있어 위반으로 단정하지 않습니다). 도구 접두사는 text 블록에 쓰십시오."
fi

if [ "$r008_reverse" -gt 0 ]; then
  advisory_text="${advisory_text} [R009 Self-Check #6] 직전 턴은 도구 호출 ${r008_reverse}건을 예고하고도 tool_use 블록 없이 종료했습니다 — 예고한 호출을 지금 실행하거나, 실행하지 않기로 한 사유를 명시하십시오."
fi

# 사람이 보는 감사 추적용 (exit 0에서는 모델에 전달되지 않음 — #1547 참고)
printf '%s\n' "$advisory_text" >&2

# #1547 fix: hookSpecificOutput.additionalContext로 모델 컨텍스트에 실제 전달.
# decision 필드는 절대 포함하지 않는다 — "block"을 쓰면 Stop/SubagentStop 정지를
# 강제로 막아버려 advisory-only 원칙(R021)을 위반하게 된다. exit code는 반드시 0.
# The text goes through stdin: an argument has a size limit (128 KiB on Linux). --rawfile: see above.
printf '%s' "$advisory_text" | jq -cn --rawfile ctx /dev/stdin --arg event "$hook_event_name" \
  '{hookSpecificOutput: {hookEventName: $event, additionalContext: $ctx}}'

if [ -n "$turn_uuid" ]; then
  state_write "$MARKER_FILE" "$turn_uuid"
fi

# ── 항상 exit 0 (advisory는 절대 차단 금지) ──
exit 0
