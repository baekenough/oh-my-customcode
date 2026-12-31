# Harness Engineering

> Deep Insight 3부작 교훈을 oh-my-customcode 컴파일레이션 메타포와 정렬한 내재화 가이드
> 출처 내재화: #973 (Part 1), #974 (Part 2), #976 (Part 3)

## 목적

하네스 엔지니어링은 **에이전트의 행동 제어 + 인프라 격리**를 설계 1급 시민으로 끌어올리는 실천입니다. 단순 프롬프트 튜닝을 넘어, 에이전트가 (1) 자신의 능력을 선언하고 (2) 검증 가능한 경계 내에서 실행하며 (3) 상호 핸드오프할 수 있도록 하는 구조적 규율입니다.

oh-my-customcode는 이미 이 규율의 핵심 자산을 보유하고 있습니다. 본 가이드는 새 프리미티브를 도입하는 것이 아니라, 기존 에이전트·스킬·규칙이 하네스 엔지니어링이라는 공통 언어로 어떻게 연결되는지를 명문화합니다.

---

## 1. 3-Layer Hierarchy (Part 1 내재화)

### 프로덕션 Multi-Agent 시스템의 5가지 반복 문제

외부 연구(Deep Insight #973)에서 추출한 패턴을 oh-my-customcode 맥락으로 재해석합니다.

| # | 문제 | oh-my-customcode 매핑 |
|---|------|----------------------|
| 1 | **오케스트레이터 오염** — 조율자가 직접 작업을 실행해 단일 책임 원칙 붕괴 | R010: 오케스트레이터는 파일 수정 금지. 에이전트에 위임 |
| 2 | **컨텍스트 압축 시 규칙 망각** — 컨텍스트 창 한계에서 MUST 규칙이 증발 | 압축 뒤 Claude Code가 CLAUDE.md와 상시 규칙(R007/R008/R009/R010)을 다시 로드 (R021). 조건부인 R018은 CLAUDE.md 색인 행으로 안내 |
| 3 | **비구조적 병렬 실행** — 독립 작업을 순차 실행해 지연 누적 | R009: 2+ 독립 태스크는 반드시 병렬. 최대 5 동시 인스턴스 |
| 4 | **핸드오프 불투명** — 에이전트 간 결과 전달 경로 불명확 | R015: 라우팅 의도 투명화. `[Intent Detected]` 형식 표시 |
| 5 | **능력 초과 행동** — 에이전트가 선언된 도구 범위 밖을 실행 | `adversarial-review`의 “Action-Space Legality” 체크리스트로 검토합니다. 자동 검사는 3절의 미구현 설계입니다. |

### Coordinator / Planner / Supervisor / Executor 계층

Deep Insight가 제안하는 4계층 구조는 oh-my-customcode에 이미 구현되어 있습니다.

| 역할 | oh-my-customcode 매핑 | 핵심 책임 |
|------|----------------------|----------|
| **Coordinator** | 메인 대화 + routing skills | 요청 수신 → 에이전트 라우팅 → 결과 집약. R010에 따라 파일 수정 금지 |
| **Planner** | `deep-plan`, `release-plan`, `sdd-dev` | 작업 분해 → 의존성 분석 → 실행 순서 계획 |
| **Supervisor** | `mgr-sauron` (R017 검증) | 구조 정합성 검증. 커밋/푸시 전 필수 통과 관문 |
| **Executor** | 전문가 에이전트 (`lang-*`, `be-*`, `fe-*`, `infra-*` 등) | 단일 도메인 실행. 선언된 `tools` 프리미티브만 사용 |

계층 위반의 대표 패턴과 교정:

```
# 위반: Coordinator가 직접 파일 수정
메인 대화 → Write(".claude/agents/new.md", content)  ← R010 위반

# 교정: Executor에게 위임
# mode: CC < 2.1.212에서 필요; 2.1.212+에서는 무시되고 부모 세션 모드를 상속함(에이전트 frontmatter `permissionMode`는 부모가 `default`·`dontAsk`일 때만 적용되며 `bypassPermissions`로 올리지 못함)
메인 대화 → Agent(mgr-creator, mode: "bypassPermissions") → Write(".claude/agents/new.md", content)
```

### Tracker 체크포인트 패턴

현재 파이프라인 상태 추적은 사용자 전용 상태 디렉터리의 `.claude-pipeline-{name}-{run}-{PPID}.json` 파일(`{run}`은 실행 시작 시각, `hook-data-flow` 가이드 참조)과 `.claude/outputs/sessions/{YYYY-MM-DD}/` 아티팩트 규약으로 구현되어 있습니다. 실행마다 파일이 따로 있고 마지막 단계가 끝나면 삭제되므로, 남아 있는 파일은 끝나지 않은 실행을 뜻합니다. 재개할 때는 중단 전에 통과한 게이트도 다시 실행합니다(`pipeline` 스킬의 Resume Mode). ✅ 구현 완료 (v0.106.1 via #983 — `.claude/agents/tracker-checkpoint.md`): 전용 Tracker 에이전트가 `.claude/skills/pipeline/reference/`의 DAG 실행 및 가드 문서를 읽고 checkpoint persistence, resume-after-failure, gate state 기록을 담당합니다.

---

## 2. Context Engineering (Part 2 내재화)

### Context Window 한계 극복 원칙

| 원칙 | 설명 | oh-my-customcode 구현 |
|------|------|----------------------|
| **Per-agent budget allocation** | 태스크 유형별 컨텍스트 예산 분리 | R013 task-type-aware thresholds (research 40% / impl 50% / review 60% / management 70%) |
| **Artifact handoff over inline transfer** | 대용량 결과는 메모리 전달 대신 파일 아티팩트로 핸드오프 | R006 Artifact Output Convention: `.claude/outputs/sessions/{날짜}/` |
| **Result aggregation as compression** | 하위 에이전트 결과를 집약·압축해 상위 컨텍스트에 전달 | `result-aggregation` 스킬, R013 ecomode `[Batch Complete]` 형식 |
| **SessionStart (compact) rule re-injection** | 컨텍스트 압축 후 핵심 규칙 재주입 | 기본 꺼짐 (#2133): 압축 뒤 Claude Code가 CLAUDE.md와 상시 규칙을 스스로 다시 로드하므로(CC 2.1.332–2.1.355, 자동 압축 19회 중 19회 관측) 같은 내용이 두 번 들어감. `OMCUSTOM_CLAUDEMD_REINJECT=1` 또는 `on`이면 SessionStart hook(matcher `compact`, `claude-md-reinject.sh`)이 CLAUDE.md를 재주입 (PostCompact prompt 훅 등록은 v2.0.51에서 제거) |

### oh-my-customcode 구현 현황

| 기법 | 현재 위치 | Deep Insight 보강 포인트 |
|------|----------|------------------------|
| Task-type budget | R013 SHOULD-ecomode.md | Per-agent dimension 추가 — 동일 태스크라도 에이전트 모델(haiku vs opus)에 따라 예산 차등 적용 검토 |
| Artifact transfer | R006 Artifact Output Convention | "Channel Protocol" 용어 명문화 — 스킬 간 핸드오프 규약 표준화 |
| Compression | `result-aggregation` + ecomode `concise` 출력 스타일 | Channel read pattern 추가 — 아티팩트 파일을 직접 읽는 패턴과 집약된 요약만 수신하는 패턴 구분 |
| Compaction guard | SessionStart hook (matcher `compact`) | 구현됨 (`claude-md-reinject.sh`: 컴팩션 직후 저장된 작업 상태의 복원 안내; CLAUDE.md 재주입(#1617, 블록 HTML 주석은 제거)은 `OMCUSTOM_CLAUDEMD_REINJECT=1` 또는 `on`일 때만) — 제안: 컴팩션 감지 시 MEMORY.md 로드 추가 (해당 스크립트의 `MEMORY` 문자열 `grep -c` = 0건) |

---

## 3. Harness Engineering (Part 3 내재화)

### 행동 제어 (Behavior Control)

에이전트가 선언된 능력의 경계 안에서 동작하도록 도구 범위를 명시합니다. 사전 검증, 합성 하네스, 정책 캐시는 미구현 설계입니다.

| 레이어 | 선언 또는 설계 | 목적 |
|--------|--------|----------|
| 선언적 경계 | R006 agent frontmatter `tools`, `domain`, `limitations` | 에이전트 정의 시점에 허용 도구 범위를 명시 |
| 사전 검증 | 도구 호출 검사 설계 | 호출 전 선언 범위 이탈 경고 |
| 합성 하네스 | YAML 규칙 설계 | verifier/filter/policy로 검증 조건 표현 |
| 정책 캐시 | 결정 경로 재사용 설계 | 반복 워크플로우(mgr-gitnerd git-commit 등)의 검증 결정 재사용 |

### Design: checks of agent tool calls (not implemented)

이 절은 AutoHarness(Google DeepMind, arXiv 2603.03329)에서 착안한 설계안입니다. 도구 호출을 자동 검사하는 기능은 구현되어 있지 않습니다. 아래 규칙과 예제는 설계 검토용입니다. 실제 검토에는 `adversarial-review`의 “Action-Space Legality” 체크리스트를 사용하십시오.

#### 검사 범위와 권고

사전 검사 스킬을 설계할 때 지켜야 할 원칙입니다.

> This skill does NOT block actions (R021 advisory-first model).

- **Does**: Emit warnings, log scope violations, suggest corrections
- **Does NOT**: Block tool execution, modify agent behavior, override R021

| Check | What | Against |
|-------|------|---------|
| Tool scope | Tool being called | Agent's `tools` frontmatter list |
| File scope | File path in Write/Edit | R002 file access rules |
| Domain scope | Target file extension | Agent's `domain` frontmatter |
| Task contract | Operation type | Task description constraints |

범위를 벗어난 호출에 대한 경고 형식은 다음과 같습니다.

```
--- [Action Validator] Scope warning ---
  Agent: {agent-name}
  Tool: {tool-name}
  Target: {file-path}
  Issue: {description}
  Declared scope: {agent's declared tools/domain}
  💡 Suggestion: {recommended action}
---
```

R010에 따라 오케스트레이터가 하위 에이전트의 작업 범위를 확인합니다. `PreToolUse` 훅과의 연동은 R021의 승격 기준을 검토해야 하는 설계 선택지입니다.

#### 검증 규칙 설계

대상 에이전트의 `tools`, `domain`, `limitations`를 읽고, 이전 세션 기록이 있으면 `.claude/outputs/`에서 최근 도구 호출 패턴을 확인하십시오. 선언한 능력에 맞춰 YAML 규칙을 작성하고 `evaluator-optimizer`로 경계 사례를 검토하십시오(3 rounds max). 검토 결과에는 규칙 요약과 연동 방법을 포함하십시오. 코드 검증은 프롬프트 기반 검사를 보완하는 용도입니다.

**Verifier**는 실행 결과를 사후 검토하는 기본 설계입니다.

- Default `verifier` mode: advisory only — never blocks tool execution

```yaml
# Example verifier harness output
harness:
  agent: lang-golang-expert
  mode: verifier
  rules:
    - tool: Write
      checks:
        - field: file_path
          pattern: ".*\\.go$"
          on_fail: warn  # advisory
        - field: content
          must_not_contain: "TODO:"
          on_fail: warn
    - tool: Bash
      checks:
        - command_pattern: "^(go build|go test|go fmt|go vet)"
          on_fail: warn
```

**Filter**는 실행 전에 호출을 검토하는 설계입니다. 경고만으로 부족하고 잘못된 호출의 위험이 클 때에도 차단하려면 사용자가 명시적으로 결정해야 합니다. 아래는 해당 결정을 전제로 한 예시입니다.

- `filter` mode without `--hard-enforce`: advisory only — emits warnings
- Blocking needs an explicit decision of the user (R021)

```yaml
# Example filter harness output (--hard-enforce)
harness:
  agent: mgr-gitnerd
  mode: filter
  enforcement: hard
  rules:
    - tool: Bash
      blocks:
        - pattern: "git push --force"
          reason: "Force push to protected branch"
        - pattern: "git reset --hard"
          reason: "Destructive reset without confirmation"
```

**Policy**는 같은 목표에 도달하는 유효한 행동이 여러 개일 때 우선순위를 매겨 권장 순서를 제안하는 설계입니다.

```yaml
# Example policy harness output
harness:
  agent: qa-engineer
  mode: policy
  policies:
    - scenario: "test file modification"
      preferred_sequence:
        - tool: Read
          reason: "Read before modifying"
        - tool: Edit
          reason: "Edit is safer than Write for existing files"
      avoid:
        - tool: Write
          on_existing_file: true
          reason: "Overwrites without diff"
```

#### 정책 캐시

반복 작업에서는 검증한 결정 경로를 재사용하도록 설계해 중복 모델 호출을 줄일 수 있습니다. 다음 예시에서 `git push`는 확인을 권고합니다. 힌트는 일정 계획에 참고하는 권고 사항입니다.

> Policies are advisory — the orchestrator may override.

```yaml
policy_cache:
  agent: mgr-gitnerd
  action: git-commit
  validated_steps:
    - tool: Bash
      pattern: "git add *"
      verdict: allow
      hints: { safety: normal, parallel: false, approval: auto }
    - tool: Bash
      pattern: "git commit *"
      verdict: allow
      hints: { safety: normal, parallel: false, approval: auto }
    - tool: Bash
      pattern: "git push *"
      verdict: warn_confirm
      hints: { safety: low, parallel: false, approval: needs_approval }
```

#### 2단계 격리 예시 (#986)

설계의 기본 격리 수준은 두 단계입니다.

- verifier/filter/policy 커스텀 시 Stage 1/2 모두 유지 (한 단계 건너뛰지 말 것)

**Stage 1 — Base64 Encoding (input isolation)**

셸 메타문자, 인용 부호, 여러 줄의 입력을 처리할 때는 다음 원칙을 지키십시오.

> 에이전트 작업 입력 (특히 외부 소스에서 온 데이터)을 직접 shell/Python 컨텍스트에 주입하지 않고 Base64 인코딩한 후 runtime에서 디코드:

```python
import base64

# Before (unsafe): 직접 삽입
# subprocess_run(["python", "-c", f"process('{user_input}')"])

# After (Stage 1): Base64 격리
encoded = base64.b64encode(user_input.encode()).decode()
subprocess_run([
    "python", "-c",
    f"import base64; process(base64.b64decode('{encoded}').decode())"
])
```

**Stage 2 — Subprocess Isolation (execution isolation)**

> Stage 1 인코딩 후에도, 실제 실행은 **격리된 subprocess**에서 수행. 메인 에이전트 context에서 직접 eval/exec 금지:

```python
# Before (unsafe): 메인 프로세스에서 직접 실행
# exec(decoded_code)  # 에이전트 메모리 오염 가능

# After (Stage 2): subprocess + 리소스 제한
result = subprocess_run(
    ["python", "-c", safe_runner_script, encoded],
    timeout=30,
    capture_output=True,
    env={"PATH": "/usr/bin"},  # PATH 제한
)
```

별도 프로세스로 실행하면 코드가 부모 에이전트의 상태를 오염시키지 못하고, 30초 제한은 무한 루프를 끊습니다. 환경 변수는 `PATH`만 전달하므로 부모의 다른 환경 변수가 넘어가지 않습니다. 이 설정은 파일 시스템 접근을 막지 않으므로, 접근을 제한하려면 샌드박스나 컨테이너가 따로 필요합니다.

### 인프라 격리 (Infrastructure Isolation)

에이전트 실행 환경을 프로젝트 기본값으로부터 격리해 사이드 이펙트를 방지합니다.

| 격리 수준 | 프리미티브 | 활성화 방법 |
|----------|-----------|-----------|
| **Git worktree** | R006 `isolation: worktree` | 별도 브랜치에서 에이전트 실행 → 메인 브랜치 오염 방지 |
| **Sandbox** | settings의 `sandbox` 블록 (`sandbox.enabled: true` + `sandbox.failIfUnavailable: true`) | Bash 명령을 샌드박스에서 실행 (에이전트별 필드가 아니라 세션 전체에 적용) |
| **Tool tier 제한** | R002 Permission Tiers (Tier 1-6) | `disallowedTools` 프리미티브로 티어별 도구 차단 |
| **Sensitive path guard** | CC sensitive path 처리 | `.claude/` 하위 Bash 사용 시 Write/Edit 도구로 우회 (#960, #961) |

### 언어적 명문화 vs 신규 도입

본 가이드는 **신규 프리미티브 도입이 아니라 기존 자산의 언어적 승격**입니다. R006의 `isolation`, R021 advisory enforcement, `.claude/outputs/` 아티팩트 규약은 모두 하네스 엔지니어링의 실체입니다. "Harness Engineering"이라는 용어로 이들을 통합 지칭하는 것이 이 가이드의 기여입니다.

---

## 4. oh-my-customcode 하네스 설계와 스킬 매핑

| 설계 또는 스킬 | 하네스 차원 | 주요 책임 |
|------|-----------|----------|
| 검증 규칙 설계(미구현) | 합성 | AutoHarness 기반 verifier/filter/policy YAML 예시(3절) |
| 도구 호출 검사 설계(미구현) | 사전 검증 | 선언 범위 확인 및 정책 캐시로 반복 작업의 결정 경로 재사용(3절) |
| `adaptive-harness` | 진화 | 프로젝트 프로파일(`.claude/project-profile.yaml`) 학습. `--learn`으로 실패 패턴 추출 → R016 연동 |
| `/omcustom:agent-eval-framework benchmark` | 평가 | 15개 SE 과제를 수동으로 수행하고 채점합니다. 원 연구(revfactory/claude-code-harness)의 기준선과 개선 결과는 49.5 → 79.3점(60% 개선)입니다. |

### 관련 조율·라우팅 스킬과 참조 문서

| 스킬 또는 참조 문서 | 연관성 |
|------|--------|
| `.claude/skills/pipeline/reference/dag-orchestration.md` | Coordinator 계층의 DAG 실행 흐름 제어 |
| `evaluator-optimizer`의 Code Preset | Worker/Reviewer 역할 분리로 Supervisor 패턴 구현 |
| `evaluator-optimizer` | `agent-eval-framework`의 SE 벤치마크 루브릭을 입력으로 반복 최적화 루프 실행 |
| `.claude/skills/pipeline/reference/pipeline-guards.md` | 파이프라인 품질 게이트와 도구 호출 검사 설계의 연동은 미구현입니다. |

### 스킬 간 통합 흐름

```
/omcustom:adaptive-harness --learn
  → .claude/outputs/ + .claude/agent-memory/ 분석
  → 실패 패턴 발견 → R016 규칙 업데이트 권고
```

---

## 5. 교차 참조

### 내부 가이드

| 가이드 | 연관성 |
|--------|--------|
| `guides/multi-provider-exec/` | OpenHarness의 provider profile switching 패턴 채용. 멀티 프로바이더 실행 시 각 프로바이더별 하네스 고려 |
| `guides/multi-model-routing/` | Claude 모델 선택 전략. 하네스 비용-품질 트레이드오프(haiku 검증 vs opus 실행)와 연결 |
| `guides/skill-bundle-design/` | Author/Test/Troubleshoot tri-pattern이 하네스 Verifier/Filter/Policy 3-mode와 구조적으로 대응 |
| `guides/worktree-lifecycle/` | Git worktree 격리 패턴. R006 `isolation: worktree` 실제 운영 참조 |

### 규칙

| 규칙 | 연관 포인트 |
|------|-----------|
| R002 (Permission Tiers) | Tier 1-6 도구 분류와 파일 접근 규칙을 3절의 파일 범위 검사 설계에 적용 |
| R005 (Efficiency) | 겹치는 쓰기 병렬 금지·요청 한도 조절. ouroboros PR #353 capability graph 패턴은 3절 정책 캐시의 힌트 설계에 참고 |
| R006 (Agent Design) | `tools`, `domain`, `limitations`, `isolation` 필드가 하네스 행동 제어의 선언 계층 |
| R009 (Parallel Execution) | Executor 병렬화 원칙. adaptive-harness `--scan`의 병렬 Glob/Grep 호출 근거 |
| R010 (Orchestrator Coordination) | Coordinator 계층의 파일 수정 금지 + CC < 2.1.212에서는 호출별 `mode: "bypassPermissions"` 필요, 2.1.212+에서는 부모 세션 권한 모드 상속(R010 Universal bypassPermissions 절) |
| R013 (Ecomode) | Context budget thresholds가 Context Engineering 섹션의 per-agent 예산 할당 기반 |
| R017 (Sync Verification) | mgr-sauron이 Supervisor 계층 역할. 하네스 구조 변경 후 R017 검증 필수 |
| R018 (Agent Teams) | 3+ 에이전트 또는 review cycle → Agent Teams. 하네스 설계 검토에도 적용 |
| R021 (Enforcement Policy) | Advisory-first 모델. 3절 설계에서 차단은 사용자가 명시적으로 결정한 경우에만 허용 |

### 스킬

`token-efficiency-audit` — 하네스 컨텍스트 예산 감사에 활용. 스킬 실행 비용 최적화.

---

## 6. Deferred (v0.106.0+)

향후 릴리즈로 이관된 항목들입니다. 현재 구조가 안정화된 후 순차 구현합니다.

| 항목 | 이관 이유 | 예상 릴리즈 |
|------|----------|-----------|
| **Tracker 체크포인트 에이전트** — `.claude/skills/pipeline/reference/`의 DAG 실행 및 가드 문서를 읽는 전용 Tracker | ✅ 구현 완료 (v0.106.1 via #983 — `.claude/agents/tracker-checkpoint.md`) | — |
| **hierarchical-agent-topology 스킬** — 4계층 구조를 자동 검증하는 전용 스킬 | fork 스킬 cap 해소 후 추가 | v0.106.0+ |
| **sdd-dev Harness Decision Record 템플릿** — 하네스 설계 결정을 ADR 형식으로 기록 | sdd-dev 스킬 업데이트와 병행 | v0.107.0+ |
| **2단계 격리 구현 예시** — Base64 인코딩 + subprocess 격리 | 3절에 Python 예시 수록 완료(검사 설계는 미구현) | — |

---

## 7. Doom Loop 탐지 / Pre-completion Checklist (#1021 내재화)

> 출처: LangChain "Improving Deep Agents with Harness Engineering" — deepagents-cli가 Terminal Bench 2.0에서 52.8% → 66.5%를 달성한 핵심 패턴.

### Build-Verify 루프

"단계마다 자체 검증"은 단순한 QA 게이트가 아닙니다. 에이전트가 다음 단계로 진행하기 전 현재 상태가 기대값과 일치하는지 **구조적으로 확인**하는 루틴입니다.

oh-my-customcode 매핑:

| 패턴 | 구현체 |
|------|--------|
| 단계별 자체 검증 | `.claude/skills/pipeline/reference/pipeline-guards.md`의 품질 게이트 + R020 완료 검증 매트릭스 |
| 검증 실패 시 중단 | `deep-verify` 스킬의 다각도 검증 → 회귀 차단 |
| 결과 기록 | tracker-checkpoint 에이전트의 `<state-dir>/.claude-pipeline-{name}-{run}-{PPID}.json` checkpoint (실행이 완료되면 삭제) |

### Doom Loop 탐지

**동일 실패를 3회 이상 반복하는 "Doom Loop"**는 에이전트 자율 실행 품질의 최대 위협 중 하나입니다. LangChain은 동일 동작 감지 → break-out 메커니즘을 핵심 하네스 컴포넌트로 지정했습니다.

oh-my-customcode에서의 현황:

- `stuck-recovery` 스킬이 부분 내재화 — 단발성 행착 상황에서 대안 경로 제시
- **갭**: same-action 3회 감지 + 자동 에스컬레이션 로직 부재

권장 보강 방향 (`stuck-recovery` 스킬):

```
# 감지 조건 (pseudo-pattern)
이전 3 액션이 동일한 도구·파라미터 패턴 → doom-loop 판정

# Break-out 시퀀스
1. 현재 상태를 tracker-checkpoint에 기록
2. [Warning] Doom loop detected — {action} × {n}회 반복
3. 에스컬레이션: haiku → sonnet → opus 순서로 모델 전환 (Agent 도구 model 파라미터 — Tier 3 enum만 허용, sonnet5/opus5 등 전체 ID는 스폰 실패)
4. 메모리 저장: feedback_doom_loop_{날짜}.md → 세션 간 패턴 누적
```

크로스-세션 패턴 감지에는 `adaptive-harness --learn` + native auto-memory(R011)를 연동해 동일 실패 패턴이 반복 보고되는 에이전트를 자동 플래그합니다.

### Pre-completion Checklist

LangChain deepagents-cli는 [Done] 선언 전 명시적 체크리스트 실행을 필수화합니다. oh-my-customcode의 R020 완료 검증 매트릭스와 정합하지만, **표준화된 체크리스트 형식**은 아직 별도 문서화되어 있지 않습니다.

권장 형식 (R020 `Completion Contract Format` 확장안):

```
[Pre-completion Checklist]
□ 실제 결과 확인 (명령 실행 ≠ 성공)
□ 태스크 유형별 기준 충족 (R020 매트릭스)
□ 사이드 이펙트 없음 (타 에이전트 범위 미침범)
□ Doom loop 미발생 (동일 액션 3회 미만)
□ 아티팩트 핸드오프 완료 (필요 시)
→ 전항 체크 완료 후 [Done] 선언
```

> R020에 pre-completion checklist 표준 형식 추가는 별도 followup 이슈(#1036+)로 관리를 권장합니다.

### Local Context Auto-discovery

deepagents-cli는 README / CONTRIBUTING.md / .cursorrules를 자동 로드합니다. 이는 oh-my-customcode의 **CLAUDE.md auto-injection 패턴**과 구조적으로 동형입니다.

| LangChain | oh-my-customcode |
|-----------|-----------------|
| README / CONTRIBUTING 자동 로드 | CLAUDE.md 자동 주입 (시스템 프롬프트 선두) |
| .cursorrules 프로젝트 지시어 | `.claude/rules/*.md` 전역 규칙 |
| Per-run 컨텍스트 디스커버리 | `paths:` 필드로 조건부 스킬 자동 주입 |

---

## 8. Eval Hill-Climbing 6단계 워크플로우 (#1024 내재화)

> 출처: LangChain "Better Harness — A Recipe for Harness Hill-climbing with Evals"

"Eval을 ML 훈련 데이터처럼 취급하라"는 핵심 통찰에서 출발하는 6단계 레시피입니다.

### 6단계 레시피와 oh-my-customcode 매핑

| # | LangChain 단계 | 설명 | oh-my-customcode 대응 |
|---|--------------|------|----------------------|
| 1 | **Source/tag evals** | eval 데이터를 수집·레이블링. 태그로 분류 | `/omcustom:agent-eval-framework benchmark` — 15개 SE 과제와 4개 평가 지표. 과제별 이상적 실행 경로는 아직 없습니다. |
| 2 | **Optimization/Holdout split** | 보통 80/20으로 분할 — holdout은 일반화 프록시 | **(갭)** 현재 분할 메커니즘 미구현 |
| 3 | **Baseline** | 현재 하네스의 측정값 기록 | `omcustom-improve-report`로 정량 데이터를 수집합니다. 이 스킬은 새 설치에 포함되지 않습니다. |
| 4 | **Optimize** | 진단 → 가설 → 실험 → 검증 반복 | `adaptive-harness --learn` 패턴 |
| 5 | **Validate** | holdout 통과 필수 — 회귀 차단 | `deep-verify` 다각도 검증 |
| 6 | **Human review** | 최종 sanity check | `mgr-sauron` R017 검증 |

### 핵심 통찰

**"Quality > Quantity"**: eval 케이스 수보다 케이스의 명확성·대표성이 중요합니다. `/omcustom:agent-eval-framework benchmark`의 15개 SE 과제는 이 원칙의 반영입니다 — 수백 개 케이스보다 정밀하게 선별된 소수가 유의미한 개선 신호를 제공합니다.

**"통과한 evals = 회귀 테스트"**: 한번 통과한 eval 케이스는 변경 불가 지식으로 보존해야 합니다. 새 하네스 버전이 기존 통과 케이스를 실패시키면 퇴행으로 판정합니다.

**"Spring cleaning"**: 포화(saturated)되거나 폐기된(obsolete) 케이스는 정기적으로 제거합니다. 오래된 케이스 누적은 eval 집합을 노이즈화하고 개선 신호를 희석합니다.

**"Holdout = 일반화 프록시"**: Optimization split으로 개선하더라도 holdout pass 없이는 배포 금지. `deep-verify`의 다각도 검증이 이 역할을 부분 수행합니다.

### 식별된 갭

**Eval data governance** — 태깅·분할·spring-cleaning을 담당하는 메커니즘이 현재 부재합니다.

| 갭 | 현황 | 권장 방향 |
|----|------|----------|
| Optimization/Holdout split | 미구현 | `eval-core` schema에 `split: optimization|holdout` metadata column 추가 |
| Pass-as-regression-test | 미구현 | 통과 eval을 자동으로 `.claude/outputs/eval-regressions/`에 보존하는 로직 |
| Spring cleaning | 미구현 | `agent-eval-framework`의 SE 벤치마크에서 포화·폐기된 케이스를 감지하는 기능 제안 |

> 이 갭들은 #1036 별도 이슈로 추적을 권장합니다 (eval-core schema 확장).

### Optimize 단계 세부 패턴

LangChain이 권장하는 반복 주기: **진단 → 가설 → 실험 → 검증**

oh-my-customcode에서 이 주기를 적용하는 예시는 다음과 같습니다.

```
1. 진단: /omcustom:agent-eval-framework benchmark → 수동 평가로 점수가 하락한 과제 식별
2. 가설: adaptive-harness --learn → 실패 패턴 → 원인 후보 제시
3. 실험: 3절의 verifier YAML 예시를 바탕으로 새 검증 규칙 설계 및 검토(미구현)
4. 검증: deep-verify → holdout 역할로 회귀 차단
```

---

## 9. Agent Harness 6 컴포넌트 해부학 (#1026 내재화)

> 출처: LangChain "The Anatomy of an Agent Harness"
> 핵심 명제: **Agent = Model + Harness**

모델이 "무엇을 할 수 있는가"를 결정한다면, 하네스는 "어떻게, 어디서, 얼마나 실행하는가"를 결정합니다. 하네스 없이 모델 단독으로는 프로덕션 수준의 신뢰성을 달성할 수 없습니다.

### 6 컴포넌트와 oh-my-customcode 매핑

| # | 컴포넌트 | LangChain 정의 | oh-my-customcode 구현 | 상태 |
|---|---------|--------------|----------------------|------|
| 1 | **Filesystems** | 파일 읽기/쓰기/탐색 도구 | Read / Write / Edit / Glob / Grep | ✅ 완비 |
| 2 | **Bash/Code Execution** | 코드 실행 + 에이전트 격리 | Bash 도구 + agent isolation (`isolation: worktree`) | ✅ 완비 |
| 3 | **Sandboxes** | 실행 환경 격리 | settings의 `sandbox` 블록 (`sandbox.enabled`, `sandbox.failIfUnavailable`) — 배포되는 설정에는 없으므로 사용자가 직접 추가 | 선택 설정 |
| 4 | **Memory & Search** | 세션 간 지식 유지 + 검색 | native auto-memory + `.claude/agent-memory/` (R011) | ✅ 완비 |
| 5 | **Context Management** | 컨텍스트 예산 관리 + 압축 | R013 ecomode + auto-injection + Deep Insight Context Handoff Pattern | ✅ 완비 |
| 6 | **Long-Horizon Execution** | 장기 실행 + 복수 에이전트 조율 | Agent Teams + `evaluator-optimizer`의 Code Preset + SubagentStop 기록 훅(결과만 기록하며, 권고하거나 오케스트레이터의 작업을 자동으로 이어 가지 않습니다) | ✅ 완비 |

5개 컴포넌트는 완전히 매핑되며, Sandboxes는 플랫폼 설정을 켜야 동작합니다. 이와 별도로 1개의 갭(아래 "Progressive Disclosure of Skills")이 식별됩니다.

### 핵심 설계 원칙

**Working Backward Method**: 원하는 에이전트 행동에서 거꾸로 하네스를 설계합니다. "에이전트가 이 단계에서 X를 해야 한다"라는 요구사항에서 시작해, 그 행동을 가능하게 하는 하네스 컴포넌트를 역방향으로 도출합니다.

이는 oh-my-customcode의 **mgr-creator dynamic agent creation 철학**과 구조적으로 동형입니다: 작업이 먼저 정의되고, 필요한 전문가 에이전트(하네스 포함)가 그 다음에 생성됩니다.

**Context as Scarce Resource**: 하네스의 역할은 모델에게 필요한 정보를 정확한 시점에, 최소한의 토큰으로 전달하는 것입니다. 모든 스킬 메타데이터를 매 세션에 주입하는 방식은 이 원칙에 반합니다.

- R013 ecomode: 컨텍스트 예산 임계값으로 과잉 주입 억제
- `paths:` 필드: 관련 파일이 열릴 때만 스킬 자동 주입 (조건부 lazy-load 부분 구현)
- Deep Insight Context Handoff Pattern(R013 「Behaviors」, R006 Artifact Channel Protocol): 에이전트 간 대용량 결과를 아티팩트 파일로 전달, 인라인 전달 금지

**Model-Harness 공진화**: 모델이 업그레이드되면 하네스도 재최적화가 필요합니다. 새 모델이 이전 하네스의 제약을 우회하거나, 반대로 새 능력을 활용하지 못할 수 있습니다.

```
모델 업그레이드 시 권장 워크플로우:
1. adaptive-harness --learn → 기존 실패 패턴 재분석
2. /omcustom:agent-eval-framework benchmark → 새 모델의 벤치마크 수동 재측정
3. 3절의 설계안을 참고해 새 모델 특성에 맞는 검증 규칙 검토(미구현)
4. deep-verify → 회귀 차단 검증
```

### 식별된 갭: Progressive Disclosure of Skills

현재 oh-my-customcode는 모든 스킬 메타데이터를 매 세션 컨텍스트에 주입합니다. LangChain의 권고는 **필요 시점까지 스킬 로딩을 지연(lazy-load)**하는 것입니다.

| 접근 방식 | 현황 | 토큰 영향 |
|----------|------|----------|
| 전체 주입 | CLAUDE.md + 모든 rules/ 자동 로드 | 고정 비용 (세션당 수천 토큰) |
| 조건부 주입 | `paths:` 필드로 부분 구현 | 파일 오픈 시점에만 주입 |
| 완전 lazy-load | 미구현 | 온-디맨드 → 최소 컨텍스트 |

권장 방향: 빈번히 사용되지 않는 스킬(package scope 등)을 `paths:` 조건부 로딩으로 전환합니다. `scope: package` 스킬은 이미 init 자동 배포 대상에서 제외되어 있어 부분적으로 이 원칙을 반영합니다.

### Long-Horizon Execution 심화

컴포넌트 6은 oh-my-customcode에서 가장 풍부하게 구현된 영역입니다.

```
단기 실행 (< 3분):      Agent Tool + R009 병렬 실행
중기 실행 (3-10분):     Agent Teams + shared task list (R018)
장기 실행 (> 10분):     SubagentStop 기록 훅 + tracker-checkpoint
장기 + 재시작 필요:     <state-dir>/.claude-pipeline-{name}-{run}-{PPID}.json checkpoint → resume
```

---

## 참고

이 가이드는 Deep Insight 시리즈 (#973/#974/#976) 내재화 결과입니다. 원본 외부 자료 링크는 각 이슈 본문을 참조하세요.

설계와 실행 절차를 확인할 위치입니다.

- 이 가이드 3절의 “Design: checks of agent tool calls (not implemented)”
- `.claude/skills/adversarial-review/SKILL.md`의 “Action-Space Legality”
- `.claude/skills/adaptive-harness/SKILL.md`
- `.claude/skills/agent-eval-framework/se-benchmark.md`
- `guides/hook-data-flow/README.md`의 [“What the SubagentStop hook does not do”](../hook-data-flow/README.md#what-the-subagentstop-hook-does-not-do)
