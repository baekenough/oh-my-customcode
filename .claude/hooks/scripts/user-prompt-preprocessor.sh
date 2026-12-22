#!/usr/bin/env bash
# user-prompt-preprocessor.sh — UserPromptSubmit hook: advisory hints from the user's prompt
#
# Advisory-only: ALWAYS exits 0, NEVER blocks prompt submission.
#
# ── Two measured defects this file fixes (#1568) ──────────────────────────────────────
#
# 1. SELECTOR. The previous implementation read `.user_input`, but the Claude Code
#    UserPromptSubmit payload carries the text in `prompt`. The `[ -z "$user_input" ]` guard
#    on the next line therefore ALWAYS took the early-return branch, so the detection blocks
#    below were unreachable — the hook was a pure pass-through.
#    Live probe (2026-08-10):
#      platform-shaped {"prompt":"끝"}     → NO hint (defect)
#      script-shaped   {"user_input":"끝"} → "[Hook] Session-end signal detected"
#    `.prompt` is now read first, with `.user_input` retained as a fallback so any
#    script-shaped caller (and the pre-existing test corpus) keeps working.
#
# 2. DELIVERY CHANNEL. The hints were written to stderr only. Per the official hook spec,
#    stderr on exit 0 is NEVER fed into the model's context for ANY event — it is visible in
#    transcript debug mode, i.e. to a human, not to Claude. Fixing the selector alone would
#    have left the hook functionally silent. Hints are now delivered through
#    `hookSpecificOutput.additionalContext` (JSON on stdout, exit 0), the same contract used
#    by the sibling UserPromptSubmit advisors r007-r008-drift-advisor.sh and
#    fail-axis-cause-advisor.sh. The stderr line is kept purely as a human audit trail.
#
#    `hookEventName` MUST echo the ACTUAL firing event — a wrong value invalidates the
#    output — so a missing `hook_event_name` is a hard `exit 0` with no guessed default.
#    A top-level `decision` field is NEVER emitted: `"decision": "block"` would turn this
#    advisory into an enforcement gate, exactly what R021 (advisory-first) forbids.
#
# ── Why the stdin pass-through (`echo "$input"`) was removed ──────────────────────────
# It was never part of the UserPromptSubmit contract. For UserPromptSubmit, plain stdout on
# exit 0 is injected into the model's context, so echoing the payload back would inject the
# raw hook JSON as context noise. The repo's own convention agrees: of the four scripts wired
# to UserPromptSubmit in .claude/hooks/hooks.json, the three that were written or repaired
# against the measured spec — r007-r008-drift-advisor.sh, session-autofix-prompt.sh,
# fail-axis-cause-advisor.sh — all exit 0 WITHOUT echoing stdin. This file was the only
# hold-out. Pass-through echo is a Stop-hook idiom (see session-reflection.sh, which chains),
# not a UserPromptSubmit one.

set -euo pipefail

# ── stdin 읽기 ──
input=$(cat)

# ── jq 의존성 체크 (graceful degrade) ──
if ! command -v jq >/dev/null 2>&1; then
  exit 0
fi

# ── 입력 필드 추출 ──
# `.prompt`(플랫폼 실제 필드)를 우선 읽고 `.user_input`(스크립트형 호출자)로 폴백한다.
# prompt 본문은 탭/개행을 포함할 수 있으므로 @tsv 로 묶지 않고 개별 추출한다.
user_input=$(printf '%s' "$input" | jq -r '(.prompt // .user_input // "")' 2>/dev/null) || exit 0
hook_event_name=$(printf '%s' "$input" | jq -r '(.hook_event_name // "")' 2>/dev/null) || exit 0

if [ -z "$user_input" ]; then
  exit 0
fi

# ── 출처 필터 (#1692) ──
# session-end 트리거 단어("done"/"완료"/"마무리" 등)는 서브에이전트 hand-back 메시지나
# task-notification/system-reminder 프레임 안에도 나타날 수 있다. 그런 입력은 사용자 발화가
# 아니므로, 아래 프레임 마커가 프롬프트 어디에든 있으면 session-end 감지만 건너뛴다
# (slash-command 감지 등 다른 전처리는 영향받지 않는다).
is_non_user_frame=0
if printf '%s' "$user_input" | grep -qiE '(<agent-message|\[Subagent hand-back\]|<task-notification>|<system-reminder>|\[SYSTEM NOTIFICATION|⏺ Agent "|This session is being continued from a previous conversation|Base directory for this skill:)'; then
  is_non_user_frame=1
fi

# ── 세션 종료 판정 (#2093) ──
# Allow-list with a safe default: the hint fires only when the message AS A WHOLE is an end
# intent. A question mark, a word outside the list below, or a message longer than 200 means no
# signal, so questions (끝났냐, is it done) and sentences about another subject (테스트 끝나면
# 알려줘, mark the task done) stay silent. The model still applies R011 itself to anything else.
#
# Grammar (after normalization): (filler )* end-phrase ( filler)*
# Korean syllables are grouped before `?`, so the pattern reads the same in any regex engine.
SE_FILLER='(이제|그럼|그러면|자|좋아|좋아요|오케이|오늘|오늘은|여기까지|여기서|이만|수고|수고했어|수고했어요|수고했습니다|고생했어|고생했어요|고생했습니다|고마워|고마워요|감사합니다|ok|okay|alright|all right|great|thanks|thank you|please)'
# Korean: an end phrase, the same with 세션 named (which also allows 끝내줘-type requests), or 오늘 여기까지.
SE_ASK='부탁( ?(해|해요|해 줘|드려|드려요|드립니다|합니다))?'
SE_KO_VERB="(하자|해|해요|해 ?줘|해 ?주세요|해 ?줄래|해 ?주라|해라|합시다|하죠|하겠습니다|합니다|할게|할게요|${SE_ASK})"
SE_KO_END="(끝|(종료|마무리)( ?${SE_KO_VERB})?|끝(내자|낼게|낼게요|내겠습니다|냅시다))"
SE_KO_SESSION="세션((을|은|도)? )?(이만 )?(${SE_KO_END}|끝 ?${SE_ASK}|끝내( ?(줘|주세요|줄래|주라)|라)?)"
SE_KO="${SE_KO_END}|${SE_KO_SESSION}|오늘(은)? 여기까지(만)?( ?(하자|해요|할게|할게요|합시다|하죠|하겠습니다|야|입니다))?"
SE_DAY='( for (today|now|the day))'
SE_EN="(((let's|lets|let us) )?(wrap( it)? up( (the |this )?session)?|end (the |this )?session)${SE_DAY}?|done${SE_DAY}?|(i'm|im|i am|we're|we are|all) done${SE_DAY})"
SE_PATTERN="(${SE_FILLER} )*(${SE_KO}|${SE_EN})( ${SE_FILLER})*"

is_session_end() {
  [ "${#1}" -le 200 ] || return 1
  case "$1" in *'?'* | *'？'*) return 1 ;; esac
  # jq, not grep: macOS /usr/bin/grep -E segfaults on some runs of a pattern this size.
  # ASCII lower case; typographic apostrophe folded; line breaks and `, . ! ~ …` become one space.
  jq -en --arg text "$1" --arg re "^(?:${SE_PATTERN})\$" '$text | ascii_downcase
    | gsub("’"; "\u0027") | gsub("[ \n\r\t,.!~…]+"; " ") | sub("^ "; "") | sub(" $"; "")
    | test($re)' >/dev/null 2>&1
}

# ── 패턴 탐지 ──
hints=""

# Korean and English session-end signals (genuine user utterances only — see 출처 필터 above)
if [ "$is_non_user_frame" -eq 0 ] && is_session_end "$user_input"; then
  hints="${hints}[Hook] Session-end signal detected — R011 memory saves will be triggered"$'\n'
fi

# Workflow invocation
if printf '%s\n' "$user_input" | grep -qE '^/'; then
  hints="${hints}[Hook] Slash command detected"$'\n'
fi

if [ -z "$hints" ]; then
  exit 0
fi

# 사람이 보는 감사 추적용 (exit 0에서는 모델에 전달되지 않음 — 위 주석 2번 참고)
printf '%s' "$hints" >&2

# hook_event_name 이 없으면 hookSpecificOutput.hookEventName 을 정확히 채울 수 없다.
# 잘못된 기본값은 출력을 무효화하므로 추측하지 않는다.
if [ -z "$hook_event_name" ]; then
  exit 0
fi

# 실제 전달 경로: additionalContext. decision 필드는 절대 포함하지 않는다 (R021).
jq -cn --arg event "$hook_event_name" --arg ctx "$hints" \
  '{hookSpecificOutput: {hookEventName: $event, additionalContext: $ctx}}'

exit 0
