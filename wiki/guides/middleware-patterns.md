---
title: Middleware Patterns Guide
type: guide
updated: 2026-12-31
sources:
  - guides/middleware-patterns/README.md
related:
  - [[guides/harness-engineering]]
  - [[structured-dev-cycle]]
  - [[skills/result-aggregation]]
  - [[skills/evaluator-optimizer]]
  - [[R006]]
  - [[R009]]
  - [[R013]]
  - [[R021]]
---

# Middleware Patterns Guide

LangChain 6-stage lifecycle middleware 모델을 oh-my-customcode 기존 자산에 매핑한 통합 어휘 가이드. 신규 훅·스킬 작성 시 어느 lifecycle 단계에 속하는지 명시하는 관행 확립이 목적. (관련 이슈: #1022)

## Lifecycle 6단계 매핑

| LangChain Hook | oh-my-customcode 대응 | 예시 |
|---|---|---|
| `before_agent` | `SessionStart`, `UserPromptSubmit` | 세션 시작 컨텍스트 로드, R007 헤더 |
| `before_model` | `PreToolUse(Agent)`, `structured-dev-cycle`의 생성 전 아키텍처 검사 (작업자가 직접 확인, 훅 없음) | 아키텍처 경계 검사: WARN은 알리고 기록, BLOCK은 생성 전에 해결 |
| `wrap_model_call` | Tier 4 permission gate, `bypassPermissions` | Bash/WebFetch 승인 |
| `wrap_tool_call` | `PreToolUse(*) + PostToolUse(*)` | rule-deletion-guard (task-outcome-recorder는 SubagentStop으로 이동). 도구 호출 범위 검사는 하네스 가이드의 설계로 **미구현** |
| `after_model` | `PostToolUse(Agent)`, `result-aggregation` | 병렬 결과 합산, evaluator-optimizer |
| `after_agent` | `Stop`, `SubagentStop` | sys-memory-keeper, task-outcome-recorder.sh (SubagentStop의 유일한 훅, 기록만 하며 권고하지 않음; 항상 outcome=success) |

## 주요 패턴 3종

**PII 마스킹** — `UserPromptSubmit` 훅에서 입력 마스킹 + `PostToolUse`에서 감사. `before_agent` + `wrap_tool_call` 조합 권장.

**요약** — R013 ecomode(컨텍스트 80%+ 자동 압축) + result-aggregation(병렬 결과 합산) + PreCompact 훅(checkpoint). Deep Insight Context Handoff Pattern(R013 「Behaviors」, R006 Artifact Channel Protocol)과 연동.

**재시도** — R004의 3회 지수 백오프(1s/2s/4s) 정책이 `wrap_model_call` 단계에 명문화.

## 여러 훅의 실행 순서

한 이벤트에서 조건이 맞는 훅은 병렬로 실행되며 `hooks.json`의 선언 순서는 실행 순서가 아닙니다. 따라서 실행 순서에 의존하지 않고, 순서가 필요한 검사는 한 스크립트 안에서 차례로 처리합니다. `SubagentStart` 훅은 서브에이전트 시작을 기록합니다(`agent-start-recorder.sh`).

## Hook vs Skill 결정 기준

| 필요 요건 | Hook | Skill |
|---|---|---|
| 자동 실행 / 하드 블록(exit 2) | ✅ | — |
| 복잡한 로직 / 에이전트 스폰 | — | ✅ |
| 세션 전체 항상 실행 | ✅ | — |
| 사용자 직접 호출 | — | ✅ |

## 신규 Middleware 단계 결정 플로우

```
에이전트 시작/종료 → before_agent / after_agent
모델 추론 직전/직후 → before_model / after_model
개별 도구 전후 → wrap_tool_call
모델 호출 자체 제어 → wrap_model_call
```

SKILL.md `description` 첫 줄에 `[lifecycle: <단계>]` 명시 권장.

## git-delegation-guard 정정

`git-delegation-guard.sh`는 git 직접 실행 시도가 아니라 mgr-gitnerd 외 에이전트로 보내는 위임 프롬프트의 git 쓰기 키워드(commit, branch, checkout 등)를 감지해 `additionalContext` 어드바이저리로 전달합니다(차단 없음).

## 훅 등록·테스트 예시 (#1774)

가이드의 hooks.json 등록 예시는 illustrative(`your-middleware.sh`는 placeholder이며 배포 스크립트가 아님)로 표기되고, command는 `bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/scripts/your-middleware.sh"`처럼 프로젝트 루트에 고정(anchored)됩니다. 단위 테스트 예시 경로도 `.claude/hooks/scripts/`를 사용합니다.

## Related

- Guide: [[guides/harness-engineering]] — 3-Layer Hierarchy, 에이전트 구조 설계. middleware-patterns의 "어느 단계에" 문제의 구현 상세.
- Rules: [[R001]] (금지 행동), [[R002]] (Permission Tiers), [[R004]] (재시도 정책), [[R006]] (훅 선언)
- Skills: [[structured-dev-cycle]], [[evaluator-optimizer]] (code preset), [[pipeline]] (`reference/pipeline-guards.md`)
- Content-drift resync 2026-12-25 (v2.0.45, #2078): the context handoff pattern now cites R013 「Behaviors」 and the R006 Artifact Channel Protocol.
- Content-drift resync 2026-12-31 (v2.0.51): the source now says prompt hooks do not run on `PostCompact`; this page has no `PostCompact` statement, so no body change.
- Content-drift resync 2026-12-31 (v2.0.51, final sources): 훅은 병렬로 실행되고 선언 순서는 실행 순서가 아니며, `SubagentStart`는 HUD 이벤트가 아니라 시작 기록입니다.
- Sync check 2026-12-31 (v2.0.52, after review): the guide states that the SubagentStop hook only records and moved `failIfUnavailable` to the settings block; the page already matches, no body change.
- Sync check 2026-12-31 (v2.0.52, commit gate): the guide moved `SubagentStop` to `after_agent`, record only; this page already lists it so.
