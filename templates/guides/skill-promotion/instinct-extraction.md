# Skill Promotion: Instinct Extraction 가이드

> **관련 자산**: `skill-extractor`, R016 (`MUST-continuous-improvement.md`)

## 분석 범위 선택

`skill-extractor`는 반복해서 성공한 작업이나 실패를 바로잡은 절차에서 재사용할 패턴을 찾습니다. 현재 프로젝트의 작업 결과와 피드백을 검토할 때는 `--days`를 생략하십시오. 여러 프로젝트에서 같은 실수가 반복되는지 확인할 때만 `--days N`을 지정하십시오.

| 호출 | 입력 범위 | 검토할 내용 |
|------|-----------|-------------|
| `/skill-extractor` | 현재 세션의 작업 결과 | 실제로 성공한 반복 작업 |
| `/skill-extractor --all` | 현재 프로젝트의 기록된 세션 | 여러 세션에서 성공한 작업 |
| `/skill-extractor --mode failure` | 누적된 피드백 메모리 전체 | Why와 How to apply 필드에 반복되는 원인과 교정 방법 |
| `/skill-extractor --days N` | 최근 N일 동안 수정된 **모든 프로젝트**의 메인 세션 기록 | 여러 세션에 걸친 실패와 교정 패턴 |

기간은 긴 옵션 `--days`로만 지정하십시오. **`-d`는 `--dry-run`**입니다. `--days`와 `--mode` 또는 `--all`을 함께 지정하면 조합 오류를 알리고 중단합니다. `--all`은 성공 패턴 분석에만 사용하십시오.

## `--days` 없이 분석할 때

```
/skill-extractor                 # 현재 세션의 성공 패턴
/skill-extractor --all           # 현재 프로젝트의 여러 세션
/skill-extractor --mode failure  # 누적된 실패 피드백
/skill-extractor -d              # 파일을 쓰지 않고 제안만 미리 보기
```

오늘 반복된 오류를 검토하거나 특정 피드백을 스킬로 만들 수 있는지 확인하려면 `--mode failure`를 사용하십시오. `.claude/agent-memory*/<agent>/feedback_*.md`, 프로젝트 자동 메모리의 `feedback_*.md`와 MEMORY.md의 Feedback Memories 절을 확인합니다. R016에 따라 두 번 관찰한 패턴은 후보 분석을 제안하고 세 번 이상 반복한 실패 패턴은 스킬 생성을 검토합니다.

## `--days N`으로 여러 세션을 분석할 때

```
/skill-extractor --days 14                 # 기본 기간인 14일을 명시
/skill-extractor --days 30                 # 기간을 30일로 확대
/skill-extractor --days 14 --min-repeat 2  # 두 번 반복된 패턴도 포함
/skill-extractor --days 14 --cluster-only  # 스킬 제안 없이 묶음만 확인
/skill-extractor --days 14 --dry-run       # 후보 목록만 미리 보기
```

한 프로젝트의 피드백만으로 반복 여부를 판단하기 어렵거나 릴리즈와 스프린트 회고를 준비할 때 사용하십시오. 분석 전에 [여러 세션 분석 절차](../../.claude/skills/skill-extractor/cross-session.md)를 읽고 그 문서의 검색 명령과 마스킹 절차를 따르십시오. 이 문서를 읽을 수 없으면 그 사실을 알리고 분석을 중단하십시오.

1. N일 전 00:00 이후에 수정된 `~/.claude/projects/<slug>/<uuid>.jsonl` 파일을 찾습니다. `<uuid>/subagents/` 아래의 파일은 제외합니다. 대상이 없으면 “분석 가능한 transcript 없음 (--days 범위 내)”을 알리고 중단합니다.
2. 원문을 출력하지 않는 목록에서 실패한 도구 호출과 사용자 피드백을 찾습니다. 신호 단어는 단서일 뿐이므로 앞뒤 레코드를 읽고 판단합니다. 피드백 메모리는 보조 자료로 사용합니다.
3. `(domain, action_verb, error_class)`별로 묶고 `--min-repeat` 이상 반복되었으며 마지막으로 관찰한 시점이 최근 7일 이내인 패턴을 추립니다. 기본 최소 반복 횟수는 3회입니다.
4. 각 묶음에서 교정 방법을 요약하고 적합한 반영 대상을 선택합니다. `--cluster-only`를 지정하면 SKILL.md를 제안하지 않습니다.

원문 확인이 필요한 경우에는 위 절차의 마스킹 명령을 사용하십시오.

transcript를 Read, `cat`, 가리지 않은 `jq`로 출력하지 않습니다. 이 명령은 자격 증명을 가리키는 단어가 있는 줄과 그다음 줄, 주소·URL·긴 코드가 있는 줄을 통째로 빼고 뺐다고 표시합니다. 그래도 값이 보이면 옮겨 적지 않습니다 (R001). 클러스터의 예시도 원문 인용이 아니라 요약으로 적습니다.

## 후보 검토와 승인

| 관찰한 패턴 | 권장 조치 |
|-------------|-----------|
| 같은 실수의 반복 | 피드백 메모리를 보강합니다. |
| 워크플로우 절차 누락 | 기존 스킬에 절을 추가합니다. |
| 규칙 미준수 | 해당 규칙의 자가 점검 항목을 보강합니다. |
| 재사용 가능한 절차 | 기존 스킬과의 중복을 확인하고 신규 SKILL.md 제안을 검토합니다. |

기존 스킬과 키워드가 80% 이상 겹치면 해당 스킬의 업데이트를 제안하십시오. 새 스킬을 제안하기 전에는 두 분석 방식 모두 `skill-extractor`의 “Selection Discipline”을 적용합니다. 두 가지 이상의 상황에서 재사용할 수 있고, 단일 명령보다 복잡하며, 기존 스킬이 다루지 않는 절차인지 확인하십시오. 반복 근거를 평가할 때는 `SKILL.md`와 `--days` 전용 절차의 선별 기준을 따르십시오. 근거가 부족하면 더 관찰하고 다음 점검 때 다시 평가하십시오.

사용자가 승인한 뒤에만 `mgr-creator`에 생성을 위임하십시오. `--dry-run` 또는 `-d`를 지정하면 결과를 대화에만 표시하며 파일을 만들거나 생성을 위임하지 않습니다.

## 호출 빈도 및 조건

명시적으로 호출할 때만 실행합니다. 자동 실행 훅이나 스케줄은 없습니다.

| 시나리오 | 권장 호출 | 주기 |
|----------|-----------|------|
| 일상 개발 세션 종료 | `/skill-extractor` | 필요 시 |
| 같은 도메인에서 피드백이 2건 이상 누적된 경우 | `/skill-extractor --mode failure` | R016 기록 시 |
| 주간 점검 | `/skill-extractor --days 7` | 주 1회 |
| 릴리즈 준비 | `/skill-extractor --days 30` | `/release-plan` 실행 전 |
| 스프린트 회고 | `/skill-extractor --days 14` | 스프린트 종료 시 |
| 신규 에이전트 설계 전 | `/skill-extractor --days 14 --cluster-only` | 필요 시 |

## 아티팩트 경로

```
# --mode failure
.claude/outputs/sessions/{YYYY-MM-DD}/skill-extractor-failure-{HHmmss}.md

# --days N
.claude/outputs/sessions/{YYYY-MM-DD}/skill-extractor-sessions-{HHmmss}.md
```

## 관련 자료

- `.claude/skills/skill-extractor/SKILL.md` — 호출 옵션과 후보 선별 기준
- `.claude/skills/skill-extractor/cross-session.md` — 여러 세션의 기록 검색, 마스킹, 분류 절차
- `.claude/rules/MUST-continuous-improvement.md` — R016 Defect Response Matrix
- `.claude/rules/MUST-agent-design.md` — 신규 스킬의 context fork 한도(12개)
- `guides/skill-bundle-design/README.md` — 스킬 설계 패턴
- Issue #1175 — 여러 세션의 반복 패턴 분석
- Issue #1169 — AgentMemory 마이그레이션 항목은 #1253에 의해 제거됨
