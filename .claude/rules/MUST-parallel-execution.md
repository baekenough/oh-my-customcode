# [MUST] Parallel Execution Rules

> **Priority**: MUST | **ID**: R009

## Core Rule

**2+ independent tasks should execute in parallel.** 병렬화 가능한 작업의 순차 실행은 위반입니다.
<!-- DETAIL: Core Rule (line 7) original wording
**2+ independent tasks should execute in parallel.** Sequential execution of parallelizable tasks does not follow this rule.
-->

## Detection Criteria

공유 가변 상태·순차 의존이 없고 독립적으로 완료되면 병렬 필수입니다.
<!-- DETAIL: Detection Criteria (lines 11-16) original wording
Independent (MUST parallelize):
- No shared mutable state between tasks
- No sequential dependencies
- Each completes independently

Examples: creating multiple agents, reviewing multiple files, batch operations on different resources.
-->

### File-Disjoint ≠ Independent (Local Git State)

로컬 git 상태변경(`checkout`/`pull`/`branch`/`commit`/`stash`/`merge`/`rebase`)은 편집 파일이 disjoint해도 워킹트리·HEAD를 경합하므로 **직렬화**합니다 — 동시 git 상태변경 에이전트는 1개, 완료 후 나머지를 병렬화합니다. read-only 조회는 병렬 가능합니다.
<!-- DETAIL: File-Disjoint paragraph (line 20) original wording
로컬 git 상태변경 작업(`checkout`/`pull`/`branch`/`commit`/`stash`/`merge`/`rebase`)은 편집 파일이 disjoint해도 워킹트리·HEAD라는 공유 상태를 경합하므로 **직렬화**한다 — 동시 실행 git 상태변경 에이전트는 1개. read-only 조회는 병렬 가능. 상세는 Read 도구로 열람.
-->

<!-- DETAIL: File-Disjoint ≠ Independent — full paragraph
로컬 git 상태를 변경하는 작업(`checkout` / `pull` / `branch` 생성·삭제·rename / `commit` / `stash` / `merge` / `rebase`)은 편집 대상 파일이 disjoint하더라도 **워킹트리·브랜치 포인터·인덱스·HEAD**라는 프로세스 수준 단일 공유 가변 상태를 경합하므로 **직렬화**한다. 실무 규칙: **동시 실행하는 git 상태변경 에이전트는 1개**. git 단계를 먼저 직렬로 끝낸 뒤 나머지를 병렬화한다. read-only 조회(`git status`/`log`/`diff`, `gh` 조회)는 병렬 가능 — 제한 대상은 상태 변경뿐이다.
-->

<!-- DETAIL: git-state Anti-pattern table (lines 26-28) original wording
| Anti-pattern | Required |
|--------------|----------|
| 편집 파일 disjoint 이유로 git 상태변경 2+ 병렬 스폰 | 동시 1개로 직렬화; 완료 후 나머지 병렬화 |
-->

<!-- DETAIL: git-state Anti-pattern row — full text
| 편집 파일이 disjoint하다는 이유로 git 상태변경 에이전트 2개 이상을 병렬 스폰 | git 상태변경은 동시 1개로 직렬화; 완료 후 나머지 작업 병렬화 |
-->

<!-- DETAIL: File-Disjoint Origin (line 34) original wording
Origin: #1518 (찐빠 #1 — git 에이전트 2개 근접 실행으로 작업 브랜치 stale; 편집 파일은 disjoint였음).
-->

<!-- DETAIL: CC v2.1.246 note (/ultrareview shared-repo uncommitted-state bug)
> **★ v2.1.246+**: `/ultrareview` 실행과 클라우드 세션을 **같은 저장소(여러 worktree 포함)에서 동시에 시작**하면, 한 실행이 다른 실행의 **커밋되지 않은 변경분과 함께 시작**되던 결함이 수정되었습니다. 이는 위 조항이 경고하는 시나리오가 **CC 플랫폼 자체에서 실증된 사례**입니다 — 이 조항은 이 저장소의 경험(#1518)에서 나왔는데, 플랫폼이 독립적으로 같은 결함을 겪고 고쳤다는 사실이 조항의 일반성을 뒷받침합니다. 구버전에서는 병렬 실행이 **서로의 uncommitted 변경분을 상속**했으므로, 과거 세션의 설명되지 않는 오염을 이 원인으로 재해석할 수 있습니다.
-->

#### 파일 disjoint ≠ 자원 disjoint

<!-- DETAIL: 파일 disjoint ≠ 자원 disjoint — intro paragraph
git 상태 외에도 병렬 에이전트가 경합하는 공유 자원이 있다 — **검증 명령이 만지는 저장소 파일**, **CPU**, **`$TMPDIR`**. 편집 파일이 disjoint하다는 사실은 이 셋 중 어느 것도 보장하지 않는다.
-->

검증 명령·CPU·`$TMPDIR`도 공유 자원입니다 — 동일 `bun test`는 tracked 파일 이동이 없고 초 단위 타임아웃에 의존하지 않을 때만 병렬 가능하며, 아니면 직렬 1회로 회수합니다.
<!-- DETAIL: 자원 표 (lines 46-50) original wording
| 자원 | 병렬 가능 조건 |
|------|----------------|
| 검증 명령 | tracked 파일 이동 없고 초 단위 타임아웃 미의존 시만 — 아니면 오케스트레이터가 직렬 1회로 회수 |
| CPU | 초 단위 타임아웃 테스트는 동시 실행 금지 |
| `$TMPDIR` | 에이전트별 고유 경로 사용 시만 |
-->

<!-- DETAIL: 자원 표 원문 (3행)
| 검증 명령(`bun test` 등) | 스위트가 저장소 tracked 파일을 이동·삭제·복구하지 않고, 초 단위 타임아웃 예산에 의존하지 않을 때만. 아니면 오케스트레이터가 **직렬 1회**로 회수 |
| CPU | 타임아웃 예산이 초 단위인 테스트는 동시 실행 금지 — 포화 시 프로세스 기동만으로 예산을 넘긴다 |
| `$TMPDIR` | 에이전트별 고유 하위 경로를 쓸 때만. 고정 경로를 공유하면 "누수 N건" 같은 측정이 형제 잔여물을 계상한다 |
-->

<!-- DETAIL: tracked 파일 이동 금지 — intro paragraph
**테스트가 tracked 파일을 이동시키지 않는다**: `cp` → `rm` → `finally` 복구 패턴은 병렬 경합 위양성뿐 아니라 **프로세스 중단 시 tracked 파일이 사라진 채 남는다**. 픽스처는 고유 임시 디렉토리에 사본을 만들어 조작하고 원본은 읽기만 한다.
-->

<!-- DETAIL: 자원 Anti-pattern table (lines 62-65) original wording
| Anti-pattern | Required |
|--------------|----------|
| 편집 파일이 disjoint하므로 동일 `bun test`를 각 에이전트 완료조건에 넣어 병렬 발주 | 검증을 직렬 1회로 회수하거나 형제 경합을 먼저 배제 |
| 테스트가 tracked 파일을 `cp`→`rm`→`finally` 복구 | 고유 임시 디렉토리에 사본을 만들어 조작 — 원본은 읽기 전용 |
-->

<!-- DETAIL: 자원 disjoint Anti-pattern 표 원문 (2행)
| 편집 파일이 disjoint하므로 각 에이전트 완료 조건에 동일 `bun test`를 넣어 병렬 발주 | 검증을 직렬 1회로 회수하거나, 공유를 고지하고 결과 해석에서 형제 경합을 먼저 배제 |
| 테스트가 실제 저장소 tracked 파일을 `cp`→`rm`→`finally` 복구 | 고유 임시 디렉토리에 사본을 만들어 조작 — 원본은 읽기 전용 |
-->

<!-- DETAIL: 자원 Origin (line 72) original wording
Origin: #1598 (R010, R023).
-->

<!-- DETAIL: 파일 disjoint ≠ 자원 disjoint Origin line — full text
Origin: #1598. Cross-ref: R010 「Parallel Delegation — Sibling-Agent Disclosure」(고지에 담을 내용), R023(Delegated Verification Floor).
-->


## Agent Teams Gate (R018)

R018 기준을 확인한 뒤 스폰합니다 — 미확인은 위반입니다. 3+ 에이전트/리뷰사이클/2+이슈 배치 → Agent Teams. 3+ 배치는 게이트 결과를 announce하고, Agent Teams 부분 스폰은 R018 「Spawn Completeness Check」를 따릅니다.

<!-- DETAIL: Agent Teams Gate blockquote — full text
> Before spawning 2+ parallel agents, evaluate Agent Teams eligibility.
> Skipping this check does not follow R009 and R018.
>
> **See R018 (MUST-agent-teams.md) for the complete self-check and decision matrix.**
>
> Quick rule: **3+ agents OR review cycle OR 2+ issues in same batch → use Agent Teams**
-->

## Self-Check

다중 파일 편집이 독립적이면 병렬 에이전트를 씁니다(순차 Write/Edit 2+ 금지). 산문 announce는 N(announce)==N(tool_use)를 대조한 뒤 발화합니다.

<!-- DETAIL: Self-Check items 1-3 (lines 94-97) original wording
Before writing/editing multiple files:
1. Are files independent? → YES: spawn parallel agents
2. Using Write/Edit sequentially for 2+ files? → parallelize instead
3. Specialized agent available? → Use it (not general-purpose)
-->
<!-- DETAIL: Self-Check item 4 (line 98) original wording
4. Agent Teams available? → R018 확인 후 스폰; 3+ 배치는 게이트 결과 announce.
-->

<!-- DETAIL: Self-Check item 4 — full text
4. Agent Teams available? → **Check R018 criteria before spawning 2+ agents; for a 3+ agent batch, announce the gate result (Agent Tool fallback reason or Agent Teams choice) — see R018 Self-Check "Gate Transparency"**
-->
<!-- DETAIL: Self-Check items 5-6 (lines 103-104) original wording
5. Running agent stalled (2x+ duration)? → Spawn independent follow-up tasks immediately
6. Announced a parallel dispatch in prose? → N(announce)==N(tool_use) 대조 후 발화.
-->

<!-- DETAIL: Self-Check item 6 + sub-point — full text
6. Announced a parallel dispatch in prose? → **발화 직전 카운트 대조**: announce 산문이 명시한 도구 개수 N == 이 메시지에 실제 포함된 tool_use 블록 개수. 불일치면 보완한 뒤 발화 (announce-execution consistency)
   - 누락 방향은 무작위다 — verify Bash가 빠지기도(v1.1.22/23), action delegate가 빠지기도(v1.1.27 세션) 했다. 방향별 서술 강화는 3회 재발로 실패가 실증됐으므로, 유일한 실효 방어선은 N↔N 카운트 대조다. Origin: #1512, #1503.
-->

<!-- DETAIL: Common Violations (lines 111-113) original wording
### Common Violations to Avoid

See examples via Read tool.
-->

<!-- DETAIL: Common Violations to Avoid — examples + Token threshold heuristic

```
❌ WRONG: Write(file1.kt) → Write(file2.kt) → ... (sequential)
✓ CORRECT: Agent(agent1→file1.kt) + Agent(agent2→file2.kt) + ... (same message, parallel)

❌ WRONG: Single agent receives massive multi-domain prompt (>5000 tokens, e.g., M2 plan with 12 tasks across 7 areas)
   → Latency timeout, user cancellation, context waste, no review loop
✓ CORRECT: Pre-decompose by domain, spawn parallel agents per area (R009) or use Agent Teams (R018)

❌ WRONG: Announce N개 병렬 도구(예: verify Bash + action delegate)를 예고했으나 메시지에 tool_use가 N-1개만 포함 — 누락 방향은 무작위(Bash가 빠지기도, delegate가 빠지기도)
✓ CORRECT: 발화 직전 announce의 N과 tool_use 블록 개수를 대조해 일치시킨 뒤 같은 메시지로 발화
```

> **Token threshold heuristic**: When a delegated agent prompt exceeds ~5000 tokens or spans 3+ unrelated domains, decompose by domain and spawn parallel agents. See R018 for Agent Teams criteria when review cycles are needed. Reference: #1085.
-->

### LLM Batch Output Token Budget

출력 예산(N×항목당 토큰) 사전 계산, ≤40개 청크 분할이 불변 해법입니다.
<!-- DETAIL: LLM Batch line (line 134) original wording
출력 예산 사전 계산 필요 — N×항목당 토큰 계산, ≤40개 청크 분할이 불변 해법.
-->

<!-- DETAIL: LLM Batch Output Token Budget — full paragraph
The giant-prompt heuristic above governs INPUT tokens. The symmetric OUTPUT-side rule: when a single LLM call processes N items (scoring/classifying/extracting) and must emit structured output (e.g. JSON) per item, pre-compute the output budget = N × per-item output tokens BEFORE the call. Exceeding `max_tokens` truncates the response mid-structure → silent parse failure (the call "succeeds" but JSON.parse throws).
-->

<!-- DETAIL: LLM Batch Anti-pattern table (lines 140-143) original wording
| Anti-pattern | Required |
|--------------|----------|
| 가변 크기 리스트를 고정 소형 max_tokens로 단일 호출 | ≤40개 청크 분할 + 항목당 길이 제약 |
| max_tokens만 올림 | 불충분 — 청크 분할이 불변 해법 |
-->

<!-- DETAIL: LLM Batch Anti-pattern 표 원문 (2행)
| Single batch call over a variable-size list with a fixed small max_tokens | Chunk into ≤40-item batches; constrain per-item output length (e.g. reason ≤10 words); raise max_tokens to fit one chunk |
| Raising max_tokens alone | Insufficient — defers the failure as the list grows. Chunking is the invariant fix. |
-->

<!-- DETAIL: LLM Batch Reference (line 150) original wording
Reference: #1320, #1321, `feedback_llm_batch_truncation.md`.
-->

<!-- DETAIL: LLM Batch Output Token Budget Reference line — full text
Reference: #1320 (fix), #1321 (session 113 retrospective 찐빠 #1), `feedback_llm_batch_truncation.md`.
-->


<!-- DETAIL: Full violation examples (4 pairs)
❌ WRONG: Writing files one by one
   Write(file1.kt) → Write(file2.kt) → Write(file3.kt) → Write(file4.kt)
✓ CORRECT: Spawn parallel agents — all in single message

❌ WRONG: Project scaffolding sequentially
   Write(package.json) → Write(tsconfig.json) → Write(src/index.ts) → ...
✓ CORRECT: Agent(agent1→"Create package.json, tsconfig.json") + Agent(agent2→"Create src/cli.ts, src/index.ts") parallel

❌ WRONG: Secretary writes domain/, usecase/, infrastructure/ sequentially
✓ CORRECT: Agent(lang-kotlin-expert→domain) + Agent(be-springboot-expert→infrastructure) + Agent(lang-kotlin-expert→usecase)

❌ WRONG: Agent(dev-lead → "coordinate lang-kotlin-expert and be-springboot-expert") — creates SEQUENTIAL bottleneck
✓ CORRECT: Agent(lang-kotlin-expert→usecase commands) + Agent(lang-kotlin-expert→usecase queries) + Agent(be-springboot-expert→persistence) + Agent(be-springboot-expert→security) — all spawned together
-->

<!-- DETAIL: partial spawn (line 173) original wording
Agent Teams partial spawn → R018 (MUST-agent-teams.md) "Spawn Completeness Check".
-->

<!-- DETAIL: Agent Teams partial spawn note — full text
> **Agent Teams partial spawn** → See R018 (MUST-agent-teams.md) "Spawn Completeness Check".
-->

<!--
> **v2.1.161+**: Parallel tool calls in a single batch are now independent — a failed Bash command no longer cancels the other calls in the same batch; each tool returns its own result. This strengthens R009 batching: one failing call in a parallel dispatch no longer aborts its siblings, so independent work bundled in the same message completes regardless of a single failure. Lowers the safety cost of the announce-execution consistency self-check (#6).

> **v2.1.202+**: `/config`에 "Dynamic workflow size" 설정이 추가되었습니다(small/medium/large agent 수 — advisory 가이드, 강제 cap 아님) — Workflow tool의 agent 수 규모 조정에 관련. R009 병렬 규모 판단의 플랫폼 신호. R018 Agent Teams 규모 판단과도 관련(cross-ref).
-->


## Execution Rules

최대 5 동시(기본 4, hard cap 5); 인스턴스는 격리 컨텍스트·상태 비공유; 3분 초과 큰 작업은 병렬 하위 작업으로 분할(MUST). 이 상한은 Claude 서브에이전트 몫이며 세션 안의 짧은 git·검증·메모리 에이전트는 세지 않습니다. herdr 자식의 CLI별 기본 상한은 Codex 8, agy 4입니다.

<!-- DETAIL: Execution Rules, visible wording until v2.0.47
오케스트레이터는 싱글턴;
-->

<!-- DETAIL: Execution Rules table (lines 188-193) original wording
| Rule | Detail |
|------|--------|
| Max instances | 5 concurrent (soft default: 4) |
| Not parallelizable | Orchestrator (must stay singleton) |
| Instance independence | Isolated context, no shared state |
| Large tasks (>3 min) | MUST split into parallel sub-tasks |
-->

<!-- DETAIL: Fable 5 pointer (line 195) original wording
Fable 5는 long-lived subagent 재사용에 강함 — `guides/claude-code/16-fable5-prompting.md` 참조.
-->

<!-- DETAIL: CC version notes (v2.1.224-v2.1.273) + Fable 5 note
> **v2.1.224+**: **세션당 200 subagent spawn cap이 제거**되어 장기 세션이 신규 에이전트를 거부하지 않습니다(동시성 제한과 depth 제한은 유지). 위 표의 "Max instances 5 concurrent"는 **동시성** 제한이므로 그대로 유효합니다 — 제거된 것은 세션 누적 총량 cap입니다. `/fsd` 등 장기 무인 루프에서 후반 반복의 스폰 실패를 더 이상 누적 cap으로 진단하지 않습니다.

> **v2.1.232+**: subagent forking이 **기본 활성화**되어 `subagent_type: "fork"` 서브에이전트가 전체 대화와 prompt cache를 상속합니다. 위 표의 "Instance independence — Isolated context, no shared state"는 **fork에는 성립하지 않습니다** — fork는 격리된 병렬 인스턴스가 아니라 컨텍스트 사본이므로, 위 Detection Criteria의 독립성 전제로 병렬 배치를 설계할 때 fork를 일반 subagent와 동일하게 취급하지 않습니다(오케스트레이터 컨텍스트가 그대로 전달되므로 위임 프롬프트의 범위 서술이 유일한 경계가 아님). 구버전에서는 fork가 opt-in이라 이 상속이 예외 경로였습니다. 또한 interactive session의 **non-teammate 에이전트 스폰이 기본 background 실행**이므로 스폰 반환은 완료 신호가 아닙니다(R010/R020). **v2.1.246+**: 이미 fork되었거나 backgrounded된 세션에서 다시 `/fork`하면 빈 대화로 시작되던 결함이 수정되었습니다 — 구버전에서는 재fork 시 위 컨텍스트·prompt cache 상속조차 깨질 수 있었습니다.

> **v2.1.229+**: workflow fan-out이 같은 prefix를 공유하는 sibling agent를 **stagger**해 후속 에이전트가 prompt prefix 캐시를 재사용합니다(`CLAUDE_CODE_WORKFLOW_PREFIX_STAGGER_MS=0`으로 비활성). 즉 동일 접두사 병렬 배치는 동시 발사가 아니라 **의도적 시차 실행**이며, 스폰 직후 일부 에이전트의 시작 지연을 아래 Adaptive Parallel Splitting의 stall 신호로 오판하지 않습니다 — 구버전에서는 각 형제가 접두사 비용을 중복 지불했습니다. 또한 CPU 제한 컨테이너에서 dynamic workflow가 호스트 코어 수를 쓰던 문제가 수정되어, 컨테이너 실행 시 실효 동시성이 위 표의 cap보다 낮을 수 있습니다.

> **v2.1.265/267+**: 병렬/백그라운드 배치의 비용 모델에 영향을 주는 prompt-cache 안정성 수정 다수입니다. (265) 전경(foreground)으로 스폰된 subagent를 재개(resume)하면 그 에이전트의 tool 목록과 system prompt prefix가 바뀌어 prompt-cache 재사용이 깨지던 결함이 수정되었습니다. (267) 대화에서 fork된 background worker가 세션 도중 대화의 tool 블록에 `EnterWorktree`를 추가하던 결함(cache 단절), `ToolSearch`가 없는 세션에서 세션 도중 추가된 MCP/plugin tool이 tool 목록에 즉시 실려 cache가 단절되던 결함(지원 모델은 이제 deferred definition으로 전달받음), `/model`로 모델을 전환하면 모든 tool 정의를 다시 전송해 cache miss가 발생하던 결함이 수정되었습니다. 이 규칙의 비용 모델에 대한 함의: 구버전에서는 fork/resume이 prefix를 바꿀 때마다 위 v2.1.229 prefix-stagger 이점이 조용히 소실됐으므로, 그 시기 버전에서 측정된 "병렬 신규 스폰"과 "long-lived 재사용"(아래 Fable 5 노트) 간 비용 차이는 현행 동작과 비교 불가합니다. 또한 (261) background agent가 재개(resume)되지 못하고 wake-up이 tight loop로 재시도되며 CPU가 지속 고점유되던 결함이 수정되었습니다 — 구버전에서는 병렬 배치 중 CPU 포화가 배치 자체가 아니라 재개 불가한 background agent에서 비롯될 수 있었습니다(「파일 disjoint ≠ 자원 disjoint」 CPU 행과 교차 참조).

> **v2.1.269/271+**: (269) `CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS`가 신설되어 Workflow 스크립트가 한 번에 실행하는 agent 수를 상한할 수 있습니다. (271) dynamic workflow는 usage limit에 도달하면 이제 agent를 실패시키는 대신 **일시정지 후 한도 리셋 시 재개**합니다. 이 규칙의 "Max instances 5 concurrent (soft default 4)" cap과의 관계: 플랫폼 env var는 **Workflow-tool fan-out에만** 적용되므로, R009의 cap은 Agent-tool 스폰을 규율하고 이 env var는 Workflow 스크립트 내부의 `parallel()`/`pipeline()`을 규율합니다 — 둘 다 일관되게 설정합니다. 또한 (269) 응답이 output-token 절단에 걸린 뒤 prompt cache가 무효화되어 이어지는 턴이 전체 prefix 비용을 다시 지불하던 결함이 수정되었습니다 — 위 v2.1.229 stagger 노트와 결합하면, 병렬 형제는 이제 절단된 응답 이후에도 캐시 재사용을 유지합니다.

> **v2.1.273+**: (273) `scheduled_tasks.json`이 worktree-isolated 실행에 복사되어, 예약 작업이 **엉뚱한(worktree) 세션에서** 발동할 수 있던 결함이 수정되었습니다. worktree 병렬 위임(`isolation: "worktree"`)에 대한 함의: 273 이전에는 메인 세션에서 armed한 cron/예약 작업이 형제 worktree 에이전트의 컨텍스트에서 실행될 수 있었는데, 이는 이 규칙의 "Instance independence — Isolated context, no shared state" 행이 전제하지 않은 숨은 공유 상태 채널입니다 — 273+에서는 예약 작업에도 이 격리가 적용됩니다. ground-truth 원칙(R020)은 그대로 유지합니다 — 273 이전 버전에서 worktree 에이전트의 "예약 작업이 실행됐다"는 보고는 잘못 라우팅된 메인 세션 작업일 수 있습니다.

> **Fable 5 long-lived subagent reuse (Origin: #1435)**: Fable 5는 long-lived subagent 재사용(단일 subagent가 여러 단계를 이어서 수행)에 강함 — 현행 R009 병렬 실행 원칙과 상충하지 않으며, Fable 5 실행 시 short-lived 병렬 다수 대신 long-lived 재사용도 유효한 선택지. 상세는 `guides/claude-code/16-fable5-prompting.md`.
-->

## Adaptive Parallel Splitting

정체(2x+) 에이전트는 취소하지 말고 독립 후속 작업을 즉시 스폰하며(최대 5), 침묵·절단은 ground-truth로 판정합니다(R020). 정체가 아니어도 대기 중 남는 자리는 바로 채우고, 보고 수신·상태 질문·10분 대기 때마다 노는 레인을 셉니다. Hot-File Single Owner ≠ Single Lane: 단일 소유는 그 파일만 직렬화합니다 — 나머지는 병렬로 띄우고, 의존하면 소유자가 인터페이스 명세를 먼저 씁니다.

<!-- DETAIL: Adaptive Parallel Splitting (lines 215-217) original wording
Runtime detection and splitting of stalled parallel agents. Complements pre-execution parallelization.

cross-ref: R018 `maxTurns` partial 표시 — 침묵·중간 절단 시 먼저 의심.
-->

<!-- DETAIL: cross-ref (v1.1.50 실측) — full text
> **cross-ref (v1.1.50 실측)**: 병렬 위임 중 일부가 침묵·중간 절단되면, 재촉·재분할 전에 R018 `maxTurns` partial 표시(v2.1.246)를 먼저 의심한다 — 20턴 한도 절단이 v1.1.50 세션에서 병렬 4건 중 3건에 실증됐다. 상세는 R018 (MUST-agent-teams.md) Member Completion Verification 섹션.
-->

<!-- DETAIL: Adaptive pointer (line 223) original wording
See detection signals, splitting rules, and example via Read tool.
-->

<!-- DETAIL: Adaptive Parallel Splitting — Detection, Splitting Rules, Example
### Detection

| Signal | Threshold | Action |
|--------|-----------|--------|
| Duration imbalance | Agent takes 2x+ longer than completed peers | Evaluate independent follow-up tasks |
| Task granularity | Agent assigned 10+ files | Consider layer-based splitting (domain → adapter → handler) |
| Pipeline bottleneck | One agent blocking subsequent phases | Spawn dependency-free next tasks immediately |

### Splitting Rules

1. **Dependency analysis first**: Only spawn tasks with NO dependency on the stalled agent
2. **Don't cancel the stalled agent**: Let it continue — spawn new agents for independent work
3. **Respect max instances**: New spawns still obey the 5 hard cap
4. **Report the split**: `[Split] Stalled: {agent} | Spawned: {new-agents} | Reason: {signal}`

### Example

```
Before (sequential bottleneck):
  P3 ████████████████████░░░░░░░░░░░░  (stalled, 10+ files)
  P4                                    (waiting — no P3 dependency)
  P5                                    (waiting — no P3 dependency)

After (adaptive split):
  P3 ████████████████████████████████  (continuing)
  P4 ████████████████████████████████  (spawned immediately)
  P5 ████████████████████████████████  (spawned immediately)
```
-->

## Stability Testing Protocol

latency>2x/failure>10%/context error 시 4로 축소합니다.
<!-- DETAIL: Stability line (line 258) original wording
Soft default 4, hard cap 5; latency>2x/failure>10%/context error 시 4로 축소.
-->

<!-- DETAIL: Stability Testing Protocol intro — full text
Soft default: 4 concurrent agents; hard cap: 5. Reduce to 4 if latency >2x, failure rate >10%, or context errors. See full protocol via Read tool.
-->

<!-- DETAIL: Stability Testing Protocol
When testing 5 concurrent agents (above the soft default of 4):

| Observation | Threshold | Action |
|-------------|-----------|--------|
| Response latency | > 2x normal | Reduce to 4 |
| Agent failure rate | > 10% | Reduce to 4 |
| Context errors | Any | Reduce to 4 |

5-agent concurrency is supported but should be monitored during initial adoption. Fall back to 4 if instability is observed.
-->

## Agent Tool Requirements

- `subagent_type`은 구체적으로, `model`은 비용 최적화용, 독립 단위마다 같은 메시지에 별도 Agent 호출.
<!-- DETAIL: Agent Tool Requirements (lines 278-280) original wording
- Use specific `subagent_type` (not "general-purpose" when specialist exists)
- Use `model` parameter for cost optimization (haiku for search, sonnet for code, opus for reasoning)
- Each independent unit = separate Agent tool call in the SAME message
-->

## Display Format

<!-- DETAIL: Display Format code block (lines 284-288) original wording
```
[1] mgr-creator:sonnet → Create Go agent
[2] lang-python-expert:sonnet → Review Python code
[3] Explore:haiku → Search codebase
```
-->

`[N] {subagent_type}:{model}` — `[N]`은 Agent `description` 접두사와 일치하며, 세부는 R008 「Parallel Spawn Prefix Rule」을 따릅니다.

<!-- DETAIL: Display Format sentence (line 290) original wording
`[N] {subagent_type}:{model}` 형식 사용 — `[N]`은 1-indexed이며 Agent 도구 `description` 파라미터 접두사와 일치해야 Running display가 상관된다.
-->

<!-- DETAIL: Display Format explanatory sentence — full text
Must use `[N] {subagent_type}:{model}` format. `[N]` is 1-indexed and MUST match the `description` parameter prefix of the Agent tool call for Running display correlation.
-->

<!-- DETAIL: single spawn sentence (line 296) original wording
Single agent spawns do NOT use the `[N]` prefix.
-->

## Narrative Announcement Format (Before Spawn)

병렬 dispatch 산문 announce는 아래 리터럴 형식입니다(R008).

<!-- DETAIL: Narrative Announcement Format intro, visible wording until v2.0.47
병렬 dispatch 산문 announce는 줄 시작이 대괄호 숫자인 리터럴 형식이며 리스트 마커·백틱은 금지입니다(R008).
-->

<!-- DETAIL: Narrative intro (line 300) original wording
병렬 dispatch 산문 announce는 줄 시작에 대괄호 숫자가 오는 리터럴 형식을 쓴다 — 리스트 마커·백틱 금지(R008 판정 정규식 요구). 상세는 Read 도구로 열람.
-->

<!-- DETAIL: Narrative Announcement Format intro — full text
병렬 dispatch 산문 announce는 **줄 시작에 대괄호 숫자가 오는 리터럴 형식**을 쓴다. 마크다운 리스트 마커(`- `)나 백틱을 그 앞에 붙이지 않는다 — R008 판정 정규식이 줄 시작의 대괄호 숫자를 요구하므로, 리스트 형식은 **규칙을 지킨 응답이 위반으로 계상**된다.
-->

```
[secretary][opus] → Spawning:
[1] mgr-updater:sonnet → Group A 룰 파일 갱신
[2] lang-typescript-expert:sonnet → Group B 테스트 보강
```

<!-- DETAIL: Narrative Anti-pattern table (lines 312-316) original wording
| Anti-pattern | Required |
|--------------|----------|
| 리스트 마커나 백틱을 번호 앞에 붙임 | 줄 시작에 대괄호 숫자 — 앞에 공백 외 문자를 두지 않음 |
| 헤더에 콜론 생략 | Spawning 뒤에 **콜론 필수** |
| 화살표 없이 콜론만으로 연결 | 에이전트타입:모델 다음에 화살표 필수 |
-->

<!-- DETAIL: Narrative Announcement Format, last line, visible wording until v2.0.47
형식을 바꾸면 `r007-r008-drift-advisor.sh` 정규식도 같은 커밋에서 갱신합니다(R016).
-->

<!-- DETAIL: Narrative closing (line 318) original wording
형식을 바꿀 때는 advisor 정규식(`r007-r008-drift-advisor.sh`)을 같은 커밋에서 갱신한다(R016 Rule Wiring Check). 상세는 Read 도구로 열람.
-->

<!-- DETAIL: 정규식 정합 (Origin: #1595 #5) — full paragraph
**정규식 정합 (Origin: #1595 #5)**: 위 코드 블록의 형식은 `.claude/hooks/scripts/r007-r008-drift-advisor.sh`의 판정식과 1:1 대응한다. 화살표는 U+2192, ASCII 하이픈-부등호, U+2014-부등호 3종만 인식된다. 규칙 문구와 탐지기 정규식이 어긋나면 **규칙 준수 응답이 위반으로 계상되고, 그 계수를 근거로 다시 규칙을 고치는 악순환**이 생긴다. 형식을 바꿀 때는 advisor 정규식을 같은 커밋에서 갱신한다(R016 Rule Wiring Check). 이 형식은 위 「Display Format」 섹션과 동일하다 — 두 섹션이 서로 다른 형식을 요구하지 않도록 유지한다.
-->

<!-- DETAIL: Narrative Announcement Format (Before Spawn)
산문 announce(Agent 도구 호출 자체가 아니라 그 앞의 텍스트)는 advisor 정규식과 리터럴로 일치해야 한다.

### Correct

```
[secretary][opus] → Spawning:
[1] {agent-a}:{model} → {task-a}
[2] {agent-b}:{model} → {task-b}
```

### Incorrect — 리스트 마커/백틱을 번호 앞에 붙임 (spawn-item 미매칭)

```
병렬 실행:
- [1] {agent-a}:{model} → {task-a}
- [2] {agent-b}:{model} → {task-b}
```

### Incorrect — 헤더 콜론 누락 (spawn-header 미매칭)

```
[secretary][opus] → Spawning 2 agents
[1] {agent-a}:{model} → {task-a}
```

### Incorrect — 화살표 누락 (spawn-item 미매칭)

```
[secretary][opus] → Spawning:
[1] {agent-a}:{model}: {task-a}
```

세 Incorrect 변형 모두 advisor가 announce로 세지 못해, 규칙을 지킨 응답이 R008 위반으로 계상된다.
-->

## Result Aggregation

<!-- DETAIL: Result Aggregation code block (lines 362-366) original wording
```
[Summary] {succeeded}/{total} tasks completed
  ✓ agent-1: success
  ✗ agent-2: failed (reason)
```
-->

완료 알림에 보고 본문이 없으면 한 턴 기다린 뒤 산출물을 실측하고 SendMessage로 재요청합니다.
<!-- DETAIL: Result Aggregation sentence (line 368) original wording
완료 알림에 보고 본문이 없으면 한 턴 기다리고, 그래도 없으면 산출물을 실측(ground truth)한 뒤 SendMessage로 재요청합니다 — 모든 위임 결과 수집 단계에 적용됩니다.
-->

## Parallel Feature Integration Gate

병렬 각자의 "build green"은 통합 정합성 미보장 — 병합 후 통합 빌드+런타임 스모크 게이트 필수.

<!-- DETAIL: Parallel Feature Integration Gate — Origin + full paragraph
> Origin: #1335 ③ — parallel lang-kotlin-expert rounds each reported "build green", but the COMBINED runtime had a DataStore singleton crash, a Settings→Dashboard nav crash, a recording 400, and cursor pre-advance bugs — caught only by on-device testing.

Per-subagent "build green" does NOT guarantee integrated runtime correctness. When parallel feature subagents edit interdependent code, the orchestrator MUST run an INTEGRATION verification gate after the parallel work merges — a combined build PLUS a runtime/smoke check (or device test for apps) — before declaring the feature done. Independent green builds can still combine into runtime crashes (shared singletons, navigation, API contracts).
-->

<!-- DETAIL: Integration Gate Anti-pattern table (lines 380-382) original wording
| Anti-pattern | Required |
|--------------|----------|
| 각 병렬 subagent의 "build green"만 신뢰하고 완료 선언 | 병합 결과에 통합 빌드 + 런타임/스모크 게이트를 오케스트레이터가 먼저 실행 |
-->

<!-- DETAIL: Parallel Feature Integration Gate Anti-pattern row — full text
| Trust each parallel subagent's "build green" and declare done | Orchestrator runs a combined build + runtime/smoke gate on the merged result first |
-->

<!-- DETAIL: Cross-reference (line 388) original wording
Cross-reference: R020 (actual outcome ≠ attempt; completion verification).
-->

<!-- DETAIL: visible wording replaced in v2.0.45 (#2078)
- Heading tail removed: 「파일 disjoint ≠ 자원 disjoint (Origin: #1598)」
- 「Agent Teams Gate (R018)」: Agent Teams 기준 확인 후 스폰 — 미확인은 위반. 3+ 에이전트/리뷰사이클/2+이슈 배치 → Agent Teams(R018).
- 「Self-Check」: 다중 파일 편집 전 확인합니다: (1) 독립적이면 병렬 에이전트(순차 Write/Edit 2+ 금지) (2) 전문 에이전트가 있으면 general-purpose를 쓰지 않음 (3) R018 확인 후 스폰, 3+ 배치는 게이트 결과 announce (4) 대기·정체 시 남는 자리 즉시 채움 (5) 산문 announce는 N(announce)==N(tool_use) 대조 후 발화. Items (2), (3) and (4) stay visible in R010 「Delegation Rules」, 「Agent Teams Gate (R018)」 and 「Adaptive Parallel Splitting」.
- Line after 「LLM Batch Output Token Budget」: Agent Teams 부분 스폰: R018 「Spawn Completeness Check」.
- 「Execution Rules」 (sentence order only): 이 상한은 Claude 서브에이전트 몫이며, herdr 자식의 CLI별 기본 상한은 Codex 8, agy 4입니다. 세션 안의 짧은 git·검증·메모리 에이전트는 세지 않습니다.
- 「Adaptive Parallel Splitting」: 정체(2x+) 에이전트는 취소하지 말고 독립 후속 작업을 즉시 스폰하며(최대 5), 침묵·절단은 R020 「maxTurns 절단 실증」에 따라 ground-truth로 판정합니다.
- 「Display Format」: `[N] {subagent_type}:{model}` 형식(1-indexed, Agent `description` 접두사와 일치)을 쓰며 단일 스폰은 `[N]`을 쓰지 않습니다.
- 「Narrative Announcement Format (Before Spawn)」: 병렬 dispatch 산문 announce는 줄 시작에 대괄호 숫자가 오는 리터럴 형식이며 리스트 마커·백틱은 금지입니다(R008 정규식). … 형식을 바꿀 때는 advisor 정규식(`r007-r008-drift-advisor.sh`)을 같은 커밋에서 갱신합니다(R016 Rule Wiring Check).
-->
