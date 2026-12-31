---
title: Harness Engineering Guide
type: guide
updated: 2026-12-31
sources:
  - guides/harness-engineering/README.md
related:
  - [[skills/adaptive-harness]]
  - [[R006]]
  - [[R021]]
  - [[guides/skill-bundle-design]]
  - [[guides/worktree-lifecycle]]
  - [[guides/middleware-patterns]]
---

# Harness Engineering Guide

에이전트 행동 제어 + 인프라 격리를 설계 1급 시민으로 끌어올리는 실천 가이드. Deep Insight 3부작 (#973/#974/#976) 내재화 결과.

## Overview

하네스 엔지니어링은 에이전트가 (1) 자신의 능력을 선언하고 (2) 검증 가능한 경계 내에서 실행하며 (3) 상호 핸드오프할 수 있도록 하는 구조적 규율이다. 신규 프리미티브 도입이 아니라 기존 에이전트·스킬·규칙을 공통 언어로 연결하는 명문화다.

## 3-Layer Hierarchy

| 역할 | oh-my-customcode 매핑 |
|------|----------------------|
| **Coordinator** | 메인 대화 + routing skills (R010: 파일 수정 금지) |
| **Planner** | `deep-plan`, `release-plan`, `sdd-dev` |
| **Supervisor** | `mgr-sauron` (R017 구조 검증 관문) |
| **Executor** | 전문가 에이전트 (`lang-*`, `be-*`, `fe-*` 등) |

## Context Engineering

- Per-agent 컨텍스트 예산: R013 task-type-aware thresholds (research 40% / impl 50% / review 60% / management 70%)
- 아티팩트 핸드오프: `.claude/outputs/sessions/{날짜}/` 규약 (R006)
- 컨텍스트 압축 뒤에는 Claude Code가 CLAUDE.md와 상시 규칙(R007/R008/R009/R010)을 스스로 다시 로드합니다(R021). 조건부 규칙 R018은 CLAUDE.md 색인 행으로 안내합니다. `claude-md-reinject.sh`는 저장된 작업 상태의 복원 안내를 기본으로 내보내고, CLAUDE.md 재주입은 `OMCUSTOM_CLAUDEMD_REINJECT=1` 또는 `on`일 때만 합니다(#2133). PostCompact prompt 훅 등록은 v2.0.51에서 제거했습니다. 제안 단계는 컴팩션 감지 시 MEMORY.md 로드 추가입니다.
- 재주입을 켜고 CLAUDE.md를 주입할 때, 코드 펜스 밖에서 줄 첫머리(공백 3칸 이내)에 시작하는 블록 HTML 주석은 제거하고 판단이 모호하면 남깁니다.

## Harness Skill Stack

| 설계 또는 스킬 | 역할 |
|------|------|
| 도구 호출 검사 설계(**미구현**) | 호출 전 선언 범위 확인, 정책 캐시. 지금의 검토는 `adversarial-review`의 "Action-Space Legality" 체크리스트 |
| 검증 규칙 설계(**미구현**) | verifier/filter/policy YAML 예시와 2단계 격리(Base64 입력 + 별도 subprocess, #986). 별도 프로세스는 파일 시스템 접근을 막지 않음 |
| `adaptive-harness` | 프로젝트 분석 결과와 하네스 구성 권고 |
| `/omcustom:agent-eval-framework benchmark` | SE 과제 15개의 수동 수행·채점 |

이전의 `action-validator`, `harness-synthesizer` 스킬은 v2.0.52에서 없어졌고, 설계 내용만 가이드 3절에 남아 있습니다.

## v0.115.0 Extensions

Three new sections added in v0.115.0:

- **Doom Loop** — 에이전트가 동일 실패를 반복하는 루프 패턴과 탈출 전략 (adaptive-harness 학습 루프 연동)
- **Eval Hill-Climbing** — 벤치마크 점수 최적화 함정 회피: 실제 task 다양성 유지, 과적합 탐지
- **Anatomy of a Harness (6 components)** — policy layer / context budget / tool gate / handoff channel / eval loop / shutdown hook 6요소 명세

## Infrastructure Isolation

R006 `isolation: worktree` (유일한 문서화 값) + settings의 `sandbox` 블록 (`sandbox.enabled`, `sandbox.failIfUnavailable`; 세션 전체에 적용되며 배포 설정에는 없음) + R002 Permission Tiers + `.claude/` 센시티브 경로 처리 (#960/#961).

## Relationships

- **Rules**: [[R002]] (Permission Tiers), [[R006]] (agent design), [[R009]] (parallel), [[R010]] (orchestrator), [[R013]] (ecomode), [[R021]] (advisory-first)
- **Skills**: [[skills/adaptive-harness]], [[adversarial-review]], [[agent-eval-framework]]
- **Guides**: [[guides/skill-bundle-design]], [[guides/worktree-lifecycle]], [[guides/multi-model-routing]]

## Sources

- `guides/harness-engineering/README.md` — 하네스 엔지니어링 통합 가이드
- Content-drift resync 2026-12-25 (v2.0.45, #2078): the README renamed its R005 row to "Efficiency" and cites R013 「Behaviors」 and the R006 Artifact Channel Protocol for the context handoff pattern.
- Content-drift resync 2026-12-25 (v2.0.47, #2133): `CLAUDE.md` re-injection after compaction is opt-in; Claude Code reloads `CLAUDE.md` and the always-loaded rules itself.
- Sync check 2026-12-28: the guide README changed one table row (R010 delegation now names "agents", not "subagents"); this page has no statement that limits file writers to subagents, so no body change.
- Content-drift resync 2026-12-31 (v2.0.51): PostCompact prompt 훅 등록 제거를 반영했습니다.
- Sync check 2026-12-31 (v2.0.52, after review): the guide moved sandboxing to the settings `sandbox` block and states that the SubagentStop hook only records; this page already says the former and makes no SubagentStop claim.
- Sync check 2026-12-31 (v2.0.52, commit gate): the guide limited frontmatter `permissionMode` in one code comment; this page does not quote it.
