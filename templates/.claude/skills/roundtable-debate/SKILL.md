---
name: roundtable-debate
description: Multi-agent structured debate with Devil's Advocate, minority protection, 2-round cap. Use when divergent perspectives matter more than consensus.
scope: core
version: 1.0.0
argument-hint: "<topic>"
---

# roundtable-debate

발산 보존(divergence preservation)을 목표로 하는 다중 에이전트 구조화 토론 스킬.

## When to Use

| 상황 | 적합 여부 |
|------|-----------|
| 다각적 평가 필요 (리스크 발굴) | 적합 |
| 의도적 발산 + 소수의견 보존 | 적합 |
| 단일 결정 + 단일 답변 | 부적합 (단일 에이전트 사용) |
| 만장일치 합의 필요 (스펙 확정) | 부적합 (adversarial-review 참고) |

## Anti-Groupthink Mechanisms

다중 LLM 토론의 3대 고질병을 구조적으로 방지:

| 고질병 | 메커니즘 |
|--------|---------|
| 앵커링 효과 | Independent-first parallel analysis (라운드 0 — 다른 에이전트 의견 노출 전 독립 분석) |
| 집단사고 (Groupthink) | Devil's Advocate 강제 주입 (전담 페르소나 1명) |
| Degeneration of Thought | 2라운드 하드캡 (라운드 수 증가 시 다양성 감소 연구 기반) |
| 소수의견 묵살 | 기각 시 명시적 정당화 요구 프로토콜 |

## Workflow

### Phase 0: Independent Parallel Analysis

각 페르소나 에이전트가 다른 에이전트 의견을 보지 않고 **독립적으로** 분석. 앵커링 효과 차단.

```
TeamCreate("roundtable-{topic}")
  → Agent(architect): 독립 분석
  → Agent(critic-devil): 독립 분석 (Devil's Advocate)
  → Agent(implementer): 독립 분석
  → Agent(user-advocate): 독립 분석
  (R009 hard cap 5 준수)
```

**Agent Teams가 비활성일 때** (`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`이 아니거나 도구 목록에 `TeamCreate`가 없음 — R018 Detection): `TeamCreate`를 건너뛰고 같은 페르소나 4개를 한 메시지에서 Agent 도구로 병렬 실행합니다(R009). 라운드 1과 2에서는 페르소나마다 Agent를 다시 실행하고, 다른 페르소나의 아티팩트 경로를 프롬프트로 넘깁니다. 독립 분석, Devil's Advocate, 2라운드 상한은 그대로 적용합니다.

각 에이전트는 자신의 분석을 artifact로 저장 (R006 Artifact Channel Protocol).

각 에이전트에게 위임 시 다음 directive를 prompt에 포함:

```
**Artifact output (for this task)**

If your task involves writing artifacts under `.claude/outputs/`, write the file to
`.claude/outputs/sessions/<date>/<artifact>.md` using the Write tool directly (create the
directory if needed). If your session runs under the `bypassPermissions` permission mode, direct
Write/Edit on `.claude/` is permitted (CC v2.1.121+).
```

### Phase 1: Round 1 — Discussion

모든 독립 분석 공개 후 라운드 1 토론. SendMessage로 peer 의견 교환 (멤버 도구에 SendMessage가 없으면 의견을 아티팩트 파일에 쓰고 오케스트레이터가 경로를 중계 — R018 「멤버 도구 부재 시 대체 규약」, #1817).

규칙:
1. 다른 의견을 기각할 때 명시적 정당화 (3개 근거) 필수
2. Devil's Advocate는 합의에 동의하지 않음 — 항상 반대 입장 견지
3. 소수의견(1명만 주장)은 별도 트랙으로 보존

### Phase 2: Round 2 — Convergence Attempt (last round)

라운드 2가 마지막. 합의 도달 여부 무관하게 **종료**.

산출물:
1. 공통 합의 사항 (있을 경우)
2. 보존된 소수의견 + 정당화
3. Devil's Advocate 최종 반대 의견

### Phase 3: Synthesis

오케스트레이터가 3종 결과를 종합 보고. 합의가 없는 영역은 명시적으로 "합의 없음 — 사용자 결정 필요"로 표기.

## Persona Templates

기본 4 페르소나 (도메인에 따라 mgr-creator로 추가 가능):

| 페르소나 | 역할 |
|---------|------|
| architect | 구조적 일관성, R006 separation of concerns |
| critic-devil | Devil's Advocate — 모든 제안 반대 입장 |
| implementer | 구현 실현 가능성, 비용 |
| user-advocate | 사용자 경험, DX |

## Comparison with Existing Skills

| 스킬 | 목표 | 종료 조건 |
|------|------|----------|
| `roundtable-debate` | 발산 보존 | 2라운드 도달 |
| `adversarial-review` | 공격자 1인 시각 | 단일 라운드 |
| `evaluator-optimizer` | 평가-개선 루프 | 평가 통과 |

## Configuration

```yaml
# Skill arguments
personas: 4              # 기본 4명, 3-5명 권장
max_rounds: 2            # HARD CAP — 변경 금지 (research-based)
devil_advocate: required # Devil's Advocate 슬롯 강제
minority_protection: strict  # 기각 시 정당화 필수
```

## Integration

| Rule | How |
|------|-----|
| R009 | Phase 0 병렬 분석 (4-5 페르소나, hard cap 5 준수) |
| R010 | 오케스트레이터인 메인 대화가 이 스킬을 실행하고 페르소나를 dispatch, 페르소나 간 직접 파일 수정 금지 |
| R018 | Agent Teams 활성 시 자동 사용 (3+ 에이전트) |
| R006 | Phase 0/1/2 간 결과 핸드오프는 artifact channel 사용 |

## Attribution

Pattern source: [cc-roundtable](https://github.com/gaebalai/cc-roundtable) by gaebalai.
