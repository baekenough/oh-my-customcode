# Skill Promotion: Instinct Extraction 가이드

> **관련 자산**: `skill-extractor`, `instinct-extractor`, R016 (MUST-continuous-improvement.md)

## 개요

oh-my-customcode는 두 개의 보완적인 skill 채굴 도구를 제공한다.
두 스킬은 **동일한 목표** (실패 패턴 → 영구 구조 전환)를 **다른 범위와 트리거**로 달성한다.

## 두 스킬 비교

| 속성 | `skill-extractor --mode failure` | `instinct-extractor` |
|------|----------------------------------|----------------------|
| **scope** | 단일 세션 | 다중 세션 시계열 (N일) |
| **trigger** | 명시 호출 | 명시 호출 (R016 반복 조건이 보일 때) |
| **input** | `.claude/agent-memory*/<agent>/feedback_*.md`, 프로젝트 auto memory | `~/.claude/projects/*/<uuid>.jsonl` (보조: feedback memory) |
| **clustering** | feedback memory의 Why/How to apply 필드 | (domain, action_verb, error_class) 튜플 |
| **output** | 기존 skill 확장 / rule 강화 / 신규 SKILL.md | failure pattern 클러스터 + instinct 후보 → SKILL.md candidate |
| **사용자 승인** | 필수 | 필수 |
| **context fork** | 신규 skill 전 cap 확인 | 신규 skill 전 cap 확인 |

`instinct-extractor`가 읽는 transcript는 모든 프로젝트의 메인 세션 파일(`~/.claude/projects/<slug>/<uuid>.jsonl`)입니다. 서브에이전트 파일(`<uuid>/subagents/` 하위)은 제외합니다. 분석 범위는 파일 수정 시각 기준이며, `--days`(기본 14일) 전 날짜의 00:00 이후에 수정된 파일이 대상입니다. 실제 검색 명령은 `.claude/skills/instinct-extractor/SKILL.md`의 「Phase 1: Transcript 스캔」을 따릅니다.

## 언제 어떤 스킬을 쓸까

### skill-extractor 사용 시나리오

```
/skill-extractor               # 현재 세션 성공 패턴 추출
/skill-extractor --mode failure  # 현재 세션 누적 실패 패턴 분석
```

- 오늘 세션에서 반복된 오류를 즉시 구조화하고 싶을 때
- 특정 feedback memory 항목이 skill로 전환될 준비가 됐다고 느낄 때
- 명시적·즉각적 분석이 필요할 때

### instinct-extractor 사용 시나리오

```
/instinct-extractor                # 최근 14일 cross-session 채굴
/instinct-extractor --days 30      # 한 달 범위 확장
/instinct-extractor --dry-run      # 후보 목록만 확인
```

- R016 조건: 동일 패턴이 여러 세션에 걸쳐 2회 이상 관찰될 때 (2회인 패턴도 보려면 `--min-repeat 2`)
- 주기적 시스템 점검 (예: 릴리즈 전, 스프린트 종료 시)
- `skill-extractor`가 탐지하지 못한 cross-session 패턴이 의심될 때

## R016 연계 패턴

R016 Defect Response Matrix에서 **Skill Promotion** 조건:
> 동일 패턴이 **2회** 관찰되면 후보 분석을 제안합니다. **3회 이상** 반복되면 실패 패턴으로 승격하고 실제 스킬 생성을 검토합니다.

### 권장 실행 순서

```
1. skill-extractor --mode failure
   → 현재 세션 feedback memory 분석
   → 즉각적 후보 식별

2. instinct-extractor --days 14
   → cross-session 시계열 검증
   → skill-extractor 결과와 교차 검증

3. 교차 검증: 두 스킬이 동일 패턴 발견 시 → high confidence → 3회 이상 반복이면 사용자 승인 뒤 mgr-creator 위임
4. 한쪽만 발견 시 → medium confidence → 추가 관찰 권장
```

### 호출 조건

`instinct-extractor`는 호출할 때만 실행됩니다. 이 스킬을 실행하는 훅이나 스케줄은 없습니다. 오케스트레이터는 다음 조건에서 호출을 고려합니다.

- R016 Defect Response Matrix 기록 시 동일 domain의 feedback memory가 2개 이상일 때
- 릴리즈 준비 단계 (`/release-plan` 실행 전)
- 스프린트 회고 (수동 트리거: `/instinct-extractor`)

## 호출 빈도 및 조건

| 시나리오 | 권장 스킬 | 주기 |
|----------|----------|------|
| 일상 개발 세션 종료 | `skill-extractor` | 필요 시 (알림 훅 없음) |
| 주간 점검 | `instinct-extractor --days 7` | 주 1회 |
| 릴리즈 전 | `instinct-extractor --days 30` | 릴리즈마다 |
| R016 트리거 감지 | 두 스킬 순차 실행 | 즉시 |
| 신규 에이전트 설계 전 | `instinct-extractor --cluster-only` | 필요 시 |

## Confidence 교차 검증 매트릭스

| skill-extractor 결과 | instinct-extractor 결과 | 종합 Confidence | 권장 행동 |
|---------------------|------------------------|----------------|----------|
| 후보 있음 | 동일 패턴 발견 | **high** | 3회 이상 반복이면 사용자 승인 뒤 mgr-creator 위임 |
| 후보 있음 | 패턴 없음 | medium | 추가 세션 관찰 후 재분석 |
| 후보 없음 | 패턴 발견 | medium | skill-extractor --mode failure 재실행 |
| 후보 없음 | 패턴 없음 | low | 현재 구조 유지, 다음 주기에 재검토 |

## 아티팩트 경로

```
# skill-extractor 출력
.claude/outputs/sessions/{date}/skill-extractor-failure-{HHmmss}.md

# instinct-extractor 출력
.claude/outputs/sessions/{date}/instinct-extractor-{HHmmss}.md

# 교차 검증 요약 (선택)
.claude/outputs/sessions/{date}/skill-promotion-summary-{HHmmss}.md
```

## 관련 자료

- `.claude/skills/skill-extractor/SKILL.md` — 명시 호출 skill 채굴
- `.claude/skills/instinct-extractor/SKILL.md` — cross-session instinct 채굴
- `.claude/rules/MUST-continuous-improvement.md` — R016 Defect Response Matrix
- `.claude/rules/MUST-agent-design.md` — context fork cap (12개)
- `guides/skill-bundle-design/README.md` — skill 설계 패턴
- Issue #1175 — instinct-extractor 흡수 결정 맥락
- (Issue #1169 AgentMemory 마이그레이션 항목은 #1253에 의해 제거됨)
