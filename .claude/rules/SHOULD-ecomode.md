# [SHOULD] Ecomode Rules

> **Priority**: SHOULD | **ID**: R013

<!-- DETAIL: # [SHOULD] Ecomode Rules original wording
# [SHOULD] Ecomode Rules
> **Priority**: SHOULD | **ID**: R013
-->

## Activation

병렬 작업 4개 이상, 배치 작업, 컨텍스트 사용률 80% 이상, 또는 명시적 "ecomode on"이면 자동 활성화됩니다. "ecomode off", "verbose mode", "show full details"로 해제합니다.

<!-- DETAIL: ## Activation original wording
## Activation
Auto-activates when: 4+ parallel tasks, batch operations, 80%+ context usage, or explicit "ecomode on".
-->

## Behaviors

에이전트는 `status + summary(1-2문장) + key_data`만 반환합니다(`max_result_length: 200`). 파일 목록은 5개 미만이 아니면 개수만, 오류 트레이스는 앞/뒤 3줄, 코드는 `path:line` 참조만 씁니다. 집계: `[Batch Complete] {n}/{total}` + 에이전트별 ✓/✗/⚠ 요약. 핸드오프 시 context window 한계는 per-agent budget과 artifact channel 전달로 극복합니다(R006).

<!-- DETAIL: ## Behaviors original wording
## Behaviors
**Compact Output**: Agents return `status + summary (1-2 sentences) + key_data only`. Skip intermediate steps, verbose explanations, repeated context, full file contents.

**Aggregation Format**:
```
[Batch Complete] {n}/{total}
├── {agent}: ✓/✗/⚠ {summary}
```

**Compression**: File lists -> count only (unless < 5), error traces -> first/last 3 lines, code -> path:line ref only.
-->

<!-- DETAIL: Config, Override and Pruning Transparency, visible wording until v2.0.44
```yaml
ecomode:
  threshold: 4
  result_format: summary
  max_result_length: 200
```

"ecomode off", "verbose mode", "show full details"로 해제합니다.

압축한 내용을 보고합니다: 입력 가지치기 후 `[Pruned] {n} chunks, ~{tokens} tokens saved | Retained: {m} | Summarized: {k} | Dropped: {j}`, 출력 압축 후 `[Compressed]` 줄, 요청 시 전체 원장. advisory이며 "hide pruning"으로 끕니다.
-->

<!-- DETAIL: ## Example original wording
## Example
Normal: Full agent header + step-by-step analysis + detailed results.
Ecomode: `[lang-golang-expert] ✓ src/main.go reviewed: 1 naming issue (handle_error -> handleError)`
-->

<!-- DETAIL: ## Override original wording
## Override
Disable with: "ecomode off", "verbose mode", or "show full details".
-->

<!-- DETAIL: ## Pruning Transparency original wording
## Pruning Transparency
When ecomode is active, report what was compressed so users can audit context decisions:

```
[Pruned] {n} chunks, ~{tokens} tokens saved | Retained: {m} | Summarized: {k} | Dropped: {j}
```

| When | Report |
|------|--------|
| After input context pruning | `[Pruned]` line in agent output |
| After output compression | `[Compressed]` line in batch summary |
| On request ("what was pruned?") | Full pruning ledger with chunk names |

Pruning transparency is advisory — it adds ~1 line per pruning event. Disable with "ecomode off" or "hide pruning".
-->

## Input Context Pruning

무관한 내용을 능동 제거하고(명세는 Read로 확인) 압축한 내용을 보고합니다: 가지치기 후 `[Pruned] {n} chunks, ~{tokens} tokens saved | Retained: {m} | Summarized: {k} | Dropped: {j}`, 출력 압축 후 `[Compressed]` 줄, 요청 시 전체 원장. advisory이며 "hide pruning"으로 끕니다.

<!-- DETAIL: Input Context Pruning

무관한 내용을 능동 제거합니다. 명세는 Read 도구로 확인하십시오. (visible until v2.0.44)

Active removal of irrelevant retrieved content from agent context. Complements output compression by managing the input side of token budget.

> **Terminology**: "Input Context Pruning" (R013) manages retrieved chunks during a task. "Memory Pruning" (R011) manages behavioral memory across sessions. These are distinct concepts.

### Pruning Triggers

| Trigger | Condition | Action |
|---------|-----------|--------|
| Search overflow | Retrieved chunks > 10 | Retain top-K by relevance, prune rest |
| Context pressure | Context usage > 50% | Summarize oldest/lowest-relevance chunks |
| Multi-hop intermediate | Between retrieval hops | Replace previous hop raw results with summary |

### Pruning Strategy

| Strategy | When | Behavior |
|----------|------|----------|
| **Retain** | Directly relevant code/docs | Keep as-is |
| **Summarize** | Background context, prior hop results | Replace with 1-2 line summary |
| **Drop** | Search noise, duplicates, already-reflected info | Remove entirely |

### Rules

- Pruning is irreversible — generate summary BEFORE dropping original
- Prune at document/chunk level, not mid-sentence
- When in doubt, Summarize rather than Drop
- Track pruning decisions: `[Pruned] {N} chunks → {M} retained, {K} summarized, {J} dropped`
-->

<!-- DETAIL: ## Input Context Pruning — Active removal of irrelevant content. See full spec via Read tool. original wording
## Input Context Pruning — Active removal of irrelevant content. See full spec via Read tool.
-->

## Context Budget Management

작업 유형별 임계값(창 대비 백분율)은 research 40%, implementation 50%, review 60%, management 70%, general 80%입니다. 절대 토큰량은 창 크기 설정에 따라 달라지므로 창 크기를 먼저 확인합니다(상태줄 CTX%는 v2.1.336+에서 auto-compact 창 대비). auto-compact 창 수치(`guides/claude-code/15-version-compatibility.md`)는 의존하기 전에 실측합니다. `bashOutputMaxChars`는 pass/fail 라인이 잘리는 검증에서만 올립니다(R005 #1492). 전체 명세는 Read로 확인합니다.

<!-- DETAIL: Context Budget Management, visible wording until v2.0.44
작업 유형별 임계값은 research 40%, implementation 50%, review 60%, management 70%, general 80%입니다. 임계값은 창 대비 백분율이므로(상태줄 CTX%로 읽으면 v2.1.336+는 auto-compact 창 대비) 절대 토큰량은 창 크기 설정에 따라 달라집니다 — 창 크기를 먼저 확인하십시오. auto-compact 창 수치는 `guides/claude-code/15-version-compatibility.md`의 「R013 — SHOULD-ecomode.md」에 CHANGELOG 근거로 기록되어 있으므로 의존하기 전에 실측합니다. `bashOutputMaxChars`는 pass/fail 라인이 잘리는 검증에서만 올립니다(R005 #1492). 전체 명세는 Read 도구로 확인하십시오.
-->

<!-- DETAIL: v2.1.269/273/274+ compaction/meter fix notes (version narration)
> **v2.1.269/273+**: (269) auto-compaction이 요약할 완전한 이전 대화 교환이 없을 때(주로 매우 큰 프롬프트를 쓰는 SDK 세션) "Prompt is too long"으로 세션이 영구적으로 멈추던 결함이 수정되었습니다. (273) context meter와 auto-compact가 advisor-tool 턴을 실제 컨텍스트 크기의 약 **2배**로 계산해 auto-compact가 실제 창의 약 **절반** 지점에서 발동하던 결함이 수정되었습니다 — 이 규칙의 백분율 임계값에 대한 함의: 273 이전 2.1.2xx에서 advisor tool을 쓴 세션은 CTX% 수치와 auto-compact 시점이 최대 2배 부풀려져, 그 수치에 근거한 예산 판단이 의도치 않게 보수적이었습니다; 273+에서는 미터를 다시 신뢰할 수 있습니다(cross-ref R012 statusline CTX 세그먼트).

> **v2.1.274+**: (274) 훅 주도 세션(활성 `/goal` 등)이 컨텍스트가 다시 넘칠 때 reactive compaction 후 compact 대신 "Prompt is too long"으로 종료되던 결함이 수정되었고, compact된 세션을 재개할 때 활성 `/goal`이 더 이상 소실되지 않습니다(둘 다 `/goal`을 감싸는 `/fsd`와 직결). (274) 메모리 사용량이 치명적일 때 메모리를 확보하거나 안전하게 재시작하는 절차와 함께 가시적 경고가 표시됩니다 — 위 v2.1.238 unbounded-memory 노트와 짝짓습니다: 이제 메모리 압박이 느려짐으로만 암시되지 않고 표면화됩니다. (274) headless/SDK 세션이 완료된 background task마다 별도 모델 호출을 하던 것이, 이제 이미 큐에 쌓인 완료분을 한 번의 호출로 응답합니다(`-p` 아래에서 도는 R009 fan-out의 직접적인 토큰 절감).
-->

<!-- DETAIL: Context Budget Management

Task-type-aware context thresholds that trigger ecomode earlier for context-heavy operations.

### Task Type Thresholds

| Task Type | Context Trigger | Rationale |
|-----------|----------------|-----------|
| Research (/research, multi-team) | 40% | High context consumption from parallel team results |
| Implementation (code generation) | 50% | Moderate context for code + test output |
| Review (code review, audit) | 60% | Moderate context for diff analysis |
| Management (git, deploy, CI) | 70% | Lower context needs |
| General (default) | 80% | Standard threshold |

### Detection

Task type is inferred from active context:
- **Research**: `/research` skill active, 4+ parallel agents
- **Implementation**: Write/Edit tools dominant, code files targeted
- **Review**: Read/Grep dominant, review/audit skill active
- **Management**: git/gh commands, CI/CD operations
- **General**: No specific pattern detected

### Budget Advisor Hook

The `context-budget-advisor.sh` hook monitors context usage and emits warnings when task-specific thresholds are approached:

```
[Context Budget] Task: research | Threshold: 40% | Current: 38%
[Context Budget] ⚠ Approaching budget limit — consider /compact or ecomode
```

### Integration

- Works with existing ecomode activation (R013)
- Does NOT override explicit user settings
- Advisory only — never blocks operations
- Context percentage from statusline data when available
-->

<!-- DETAIL: ## Context Budget Management — Task-type-aware thresholds (research 40%, implementation 50%, review 60%, management 70%, general 80%). See full spec via Read tool. original wording
## Context Budget Management — Task-type-aware thresholds (research 40%, implementation 50%, review 60%, management 70%, general 80%). See full spec via Read tool.
> **v2.1.238+**: 장시간 대화형 세션에서 subagent tool 결과가 최근 표시 윈도우를 벗어나면 이제 메모리에서 해제되는 unbounded memory growth 결함이 수정되었습니다. 구버전 장기 세션(`/fsd` 등 자율 루프 포함)에서는 subagent tool 결과가 무한 누적되어 컨텍스트/메모리 예산 관리가 왜곡될 수 있었습니다 — 위 Context Budget Management의 task-type 임계값 계산이 이 결함으로 인해 부정확했을 가능성을 회고적으로 시사합니다.

> **v2.1.223+**: `CLAUDE_CODE_DISABLE_1M_CONTEXT`가 native 1M 창을 가진 **모든** Claude 모델을 auto-compaction으로 200K에 유지하도록 확대되었고(이전에는 고정 모델 목록), 미인식 model ID도 가정 컨텍스트 창 내로 유지됩니다(`CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT=1`로 복원). 위 임계값은 **창 대비 백분율**이므로 절대 토큰량은 이 env 설정에 따라 5배까지 달라집니다 — 1M 전제로 예산을 잡기 전 env 설정 여부를 확인합니다(cross-ref R006).

> **v2.1.251+**: Sonnet 5의 기본 auto-compact 창이 **전체 1M 컨텍스트로 변경**되어, 1M 창 세션이 이제 ~934K가 아니라 ~967K 토큰에서 auto-compact됩니다. 위 `CLAUDE_CODE_DISABLE_1M_CONTEXT` 노트와 **직접 상호작용**합니다 — 그 env가 **설정된 환경**에서는 여전히 200K로 강제 유지되지만, **비활성 환경**(기본값)에서는 이번 변경으로 실효 auto-compact 임계값 자체가 상향됩니다. 위 임계값 표의 백분율 계산은 env 설정 여부에 더해 이 CC 버전 여부까지 함께 확인해야 절대 토큰량이 정확합니다. **현재 정정**: 이 노트는 Sonnet 5에 대한 CHANGELOG 항목("Changed Sonnet 5's default auto-compact window to its full 1M context")에 근거하며 실측이 아닙니다. 이 저장소의 Sonnet 에이전트는 `claude-sonnet-5-5`(#1755)를 거쳐 이제 `claude-sonnet-5-6`으로 고정되어 있습니다. v2.1.354 CHANGELOG는 5.5용으로 저장한 auto-compact 창이 5.6으로 이월되지 않는다고만 하고 5.6의 창 크기는 명시하지 않으므로, 의존하기 전에 실측합니다.

> **v2.1.260+**: 1M 컨텍스트를 가진 모델의 auto-compact 시점이 확대되어, Opus·Fable 세션도 이제 1M 토큰 한도 직전에 compact되고 매우 큰 컨텍스트에서의 recovery compaction이 더 이상 10분 타임아웃으로 실패하지 않습니다 — 위 v2.1.251 Sonnet 5 노트를 Opus/Fable 계열로 확장하는 것이므로, `CLAUDE_CODE_DISABLE_1M_CONTEXT`가 설정되지 않은 한 이 섹션의 백분율 임계값은 이제 세 모델군 전체에서 절대 토큰량 ~1M에 대응합니다. 같은 릴리즈에서 `/cost`와 statusline의 `prompt_cache` 필드가 prompt-cache miss의 **가능성 있는 원인**(도구 정의·시스템 프롬프트 변경, TTL 경과 idle)을 표시하도록 개선되어, 이 규칙이 다루는 캐시 관련 비용 이상 징후를 진단할 때 그 원인 후보를 출발점으로 삼을 수 있습니다 — 후보이지 확정 원인이 아니므로 R020 Proxy Signal 원칙대로 실측으로 확정합니다(cross-ref R012 statusline).

> **v2.1.261+**: 컨텍스트 비용 진단 도구 2종이 추가되었습니다. `/skill-doctor`는 로드된 스킬 중 사용되지 않는 것과 그 컨텍스트 비용을 표시해 가지치기 대상을 알려줍니다 — 이 저장소의 115개 스킬 열거 블록과 `profile` 스킬의 플러그인 세트 전환에 직접 관련됩니다. `bashOutputMaxChars`/`taskOutputMaxChars` 설정은 command·background-task 출력이 파일로 저장되기 전 모델에 인라인 전달되는 상한을 올릴 수 있습니다(최대 128K자). **v2.1.277+**: `taskOutputMaxChars`는 `TaskOutput` 도구 제거로 더 이상 효과가 없습니다(상세는 `guides/claude-code/15-version-compatibility.md`). 지침: `bashOutputMaxChars`는 기본값으로 올리지 않습니다 — 이 규칙의 압축 원칙(파일 목록 → 개수, 오류 트레이스 → 앞/뒤 줄)이 작은 인라인 출력을 선호하므로, pass/fail 라인이 잘리는 특정 검증에 한해서만 올리고 그 외에는 독립적인 exit-code 조회(R005 #1492)를 우선합니다.
-->

<!-- DETAIL: Deep Insight Context Handoff Pattern

per-agent budget + artifact channel 전달로 핸드오프 시 context window 한계를 극복합니다. (visible until v2.0.44)

에이전트 간 핸드오프 시 context window 한계를 극복하기 위한 패턴. 기존 task-type threshold에 **per-agent budget** 차원을 추가합니다.

### Per-Agent Budget

| 상황 | 권장 할당 |
|------|----------|
| 오케스트레이터 (메인 대화) | 총 컨텍스트 40-50% |
| 전문가 서브에이전트 | 총 컨텍스트 20-30% per instance |
| 리서치 에이전트 (Explore) | 총 컨텍스트 10-20% per instance |

task-type threshold와 곱연산 — 예: research 40% × 전문가 30% = 실질 12% 할당.

### Handoff Protocol

1. **Inline transfer 금지** — 에이전트 간 결과 전달 시 본문을 직접 다음 에이전트 프롬프트에 포함하지 않음
2. **Artifact channel 사용** — 결과를 `.claude/outputs/sessions/{date}/{skill}-{HH}.md`에 저장, 다음 에이전트에는 경로만 전달 (R006 Artifact Channel Protocol)
3. **result-aggregation 스킬** — N개 에이전트 결과를 단일 요약으로 압축 후 후속 에이전트에 전달

### 참조

- R006 `MUST-agent-design.md` Artifact Channel Protocol (R013과 쌍으로 작동)
- `result-aggregation` 스킬 — channel 읽기 패턴
- `ecomode` + `cc-token-saver` Token Guardian 공존 (기존 섹션)
-->

<!-- DETAIL: ## Deep Insight Context Handoff Pattern — 에이전트 간 핸드오프 시 context window 한계를 극복하는 패턴. per-agent budget 할당 + artifact channel 전달. See full spec via Read tool. original wording
## Deep Insight Context Handoff Pattern — 에이전트 간 핸드오프 시 context window 한계를 극복하는 패턴. per-agent budget 할당 + artifact channel 전달. See full spec via Read tool.
-->

## Token Guardian Coexistence

cc-token-saver(시간 기반)와 함께 쓸 수 있습니다.

<!-- DETAIL: Token Guardian Coexistence, visible wording until v2.0.47
cc-token-saver Token Guardian(시간 기반)과 함께 실행될 수 있습니다.
-->

<!-- DETAIL: Token Guardian Coexistence (cc-token-saver)

R013 context budget(사용량 기반)과 cc-token-saver Token Guardian(시간 기반)은 동시에 실행될 수 있습니다. (visible until v2.0.44)

| Component | Trigger | Scope |
|-----------|---------|-------|
| `context-budget-advisor.sh` (R013) | Context usage % approaching threshold | In-session budget |
| Token Guardian (cc-token-saver) | 1h cache TTL idle detection | Cross-session cost |

Both can run simultaneously — different triggers, complementary coverage. R013's context budget is usage-based (approaching limit), Token Guardian is time-based (idle cache expiry).
-->

<!-- DETAIL: ## Token Guardian Coexistence — R013 context budget (usage-based) + cc-token-saver Token Guardian (time-based) can run simultaneously. original wording
## Token Guardian Coexistence — R013 context budget (usage-based) + cc-token-saver Token Guardian (time-based) can run simultaneously.
-->
