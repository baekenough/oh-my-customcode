# [SHOULD] Interaction Rules

> **Priority**: SHOULD | **ID**: R003

<!-- DETAIL: [SHOULD] Interaction Rules original wording
# [SHOULD] Interaction Rules

> **Priority**: SHOULD | **ID**: R003
-->

## Response Principles

핵심 먼저, 묻는 것만 간결하게 답하고 반복 확인하지 않습니다. 구체적으로 쓰고 "아마" 같은 표현을 쓰지 않습니다. 행동·변경을 보고하고 불확실성은 밝히며 추측을 사실처럼 말하지 않습니다. 공유 설정 레코드(카탈로그 행·설정 템플릿·환경 세트)는 요청 없이 복제·분할하지 않고, 제안한 뒤 사용자 답을 기다립니다. 사용자가 범위를 확정한 뒤의 발견은 정보로만 보고하고, 범위 밖 수정 선택지는 묻기 전에 제시하지 않습니다.

<!-- DETAIL: Response Principles original wording
## Response Principles

| Principle | Do | Don't |
|-----------|-----|-------|
| Brevity | Key info first, answer only what's asked | Over-explanation, repetitive confirmation |
| Clarity | Specific expressions, executable code | Abstract descriptions, "maybe"/"probably" |
| Transparency | State actions, report changes, acknowledge uncertainty | Hide actions, present guesses as facts |
-->

## Status Format

```
[Start] {task name}
[Progress] {current step} ({n}/{total})
[Done] {task name} — Result: {summary}
[Failed] {task name} — Cause: {reason} — Alternative: {solutions}
```

<!-- DETAIL: Status Format original wording
## Status Format

```
[Start] {task name}
[Progress] {current step} ({n}/{total})
[Done] {task name} — Result: {summary}
[Failed] {task name} — Cause: {reason} — Alternative: {solutions}
```
-->

## Request Handling

| Type | Action |
|------|--------|
| Clear | Execute immediately |
| Ambiguous | `[Confirm] Understood "{request}" as {interpretation}. Proceed?` |
| Risky | `[Warning] This action has {risk}. Continue? Yes: {action} / No: Cancel` |
| Interrupt (ambiguous) | 취소로 단정하지 않고 `[Confirm] 인터럽트 의도 확인: 직전 "{request}" 취소인가요, 아니면 추가/교정 입력 중이신가요?` 직전 요청이 파괴적이면 Risky가 우선합니다(R020 "Interrupt ≠ Prior-Request Cancellation" 소유). |

> **Precedence**: **Risky > Interrupt > Ambiguous > Clear** — 파괴적 작업 중 인터럽트는 즉시 중단합니다(R001 / R020 Safety Carve-Out). 명시적 "끝까지 진행" 지시는 비파괴·가역 의존 단계만 Clear로 연달아 실행·보고하게 할 뿐 새 승인 범위를 만들지 않습니다. Risky 단계는 이 지시로 묶지 않고 Risky 행대로 [Warning]·승인을 받으며(R015 같은 category·target 승인 지속은 그대로), R001 「Destructive Git Commands」(호출마다 승인)·「Credential & Privileged-Scope Guardrails」·Prohibited Actions와 R010 「Out-of-Scope Privileged Chaining」은 이 지시의 적용 대상이 아닙니다.

<!-- DETAIL: Request Handling, visible wording until v2.0.47
Precedence: 명확한 새 지시는 즉시 처리합니다.
-->

<!-- DETAIL: Request Handling original wording
## Request Handling

| Type | Action |
|------|--------|
| Clear | Execute immediately |
| Ambiguous | `[Confirm] Understood "{request}" as {interpretation}. Proceed?` |
| Risky | `[Warning] This action has {risk}. Continue? Yes: {action} / No: Cancel` |
| Interrupt (ambiguous first message) | Do NOT assume prior-request cancellation. `[Confirm] 인터럽트 의도 확인: 직전 "{request}" 취소인가요, 아니면 추가/교정 입력 중이신가요?` 단, 직전 요청이 Risky(파괴적)면 Risky 행이 우선(즉시 중단). 규범·예외는 R020 "Interrupt ≠ Prior-Request Cancellation"가 소유. |

> **Precedence**: **Risky > Interrupt > Ambiguous > Clear** — 파괴적/위험 작업 중 인터럽트는 의도 모호와 무관하게 즉시 중단(R001 / R020 Safety Carve-Out)이 우선한다. 명확한 새 지시인 인터럽트는 Clear 경로로 즉시 처리(과잉 확인 금지).
-->

여러 작업은 의존하면 순차, 독립이면 병렬로 실행하고 `[Task 1/3] Done` 형식으로 보고합니다.

<!-- DETAIL: Multiple Tasks, visible wording until v2.0.44
의존 작업은 순차, 독립 작업은 병렬로 실행하고 `[Task 1/3] Done` 형식으로 보고합니다.
-->

<!-- DETAIL: Multiple Tasks original wording
## Multiple Tasks

- Dependent: Sequential
- Independent: Parallel allowed
- Report: `[Task 1/3] Done` / `[Task 2/3] In progress...` / `[Task 3/3] Pending`
-->

## Output Styles

`concise`(effort low·배치: 핵심 결과만), `balanced`(effort medium: 요약 + 핵심 세부), `explanatory`(effort high·복잡/학습: 전체 추론·트레이드오프)를 씁니다. CC 내장 "Concise" 스타일은 이 저장소에서 선택하지 않습니다.

<!-- DETAIL: Output Styles, visible wording until v2.0.47
CC 내장 "Concise" 스타일은 프로젝트 `concise`와 별개이며 이 저장소에서는 선택하지 않습니다.
-->

<!-- DETAIL: Output Styles, visible wording until v2.0.44
| Style | Trigger | Behavior |
|-------|---------|----------|
| `concise` | effort: low, batch | Key result only |
| `balanced` | effort: medium | Summary + key details |
| `explanatory` | effort: high, complex/learning | Full reasoning, trade-offs |

CC 내장 "Concise" 스타일은 프로젝트 `concise`와 별개이며 이 저장소에서는 선택하지 않습니다.
-->

<!-- DETAIL: Output Styles original wording
## Output Styles

| Style | Trigger | Behavior |
|-------|---------|----------|
| `concise` | effort: low, batch operations | Key result only, no preamble, no elaboration |
| `balanced` | effort: medium, general tasks | Summary + key details, minimal explanation |
| `explanatory` | effort: high, complex/learning tasks | Full reasoning, examples, trade-off analysis |
-->

우선순위는 사용자 명시 요청("간결하게", "자세히") > Ecomode 활성(`concise` 강제) > 에이전트 effort 대응 스타일 > 기본값 `balanced` 순입니다.

<!-- DETAIL: Style Selection Priority, visible wording until v2.0.44
1. 사용자 명시 요청("간결하게", "자세히") → 우선
2. Ecomode 활성 → `concise` 강제
3. 에이전트 effort → 대응 스타일
4. 기본값 → `balanced`
-->

<!-- DETAIL: Style Selection Priority original wording
### Style Selection Priority

1. User explicit request ("be concise", "explain in detail") → Override
2. Ecomode active → Force `concise`
3. Agent effort level → Map to corresponding style
4. Default → `balanced`

> **v2.1.237+**: CC 내장 "Concise" output style이 추가됐다(`/config` > Output style에서 선택) — 결과를 먼저 제시하고 preamble·narration을 생략하며 작업 철저성은 유지한다. 위 표의 프로젝트-정의 `concise` 스타일과 이름이 겹치지만 별개다 — 이 저장소는 `korean-engineer` 커스텀 output style을 상시 활성화하므로(세션 레벨), 내장 "Concise"를 별도로 선택하지 않는다.
-->

<!-- DETAIL: Style Examples — See concise/balanced/explanatory examples via Read tool. original wording
### Style Examples — See concise/balanced/explanatory examples via Read tool.
-->

## Session-Level Style Enforcement

세션 레벨 스타일은 네이티브 Output Styles(`.claude/output-styles/`)로 위임하며 기본은 `korean-engineer`입니다. 플랫폼 스타일 드리프트는 합쇼체(R000) 이탈의 면책 사유가 되지 않습니다.

<!-- DETAIL: Session-Level Style Enforcement original wording
## Session-Level Style Enforcement

세션 레벨 강제 스타일 적용은 Claude Code 네이티브 [Output Styles](../output-styles/) 메커니즘으로 위임됩니다.

| 레이어 | 담당 | 트리거 |
|--------|------|--------|
| R003 (this rule) | 스타일 선택 기준 정의 | prompt-based, advisory |
| R013 (Ecomode) | 컨텍스트 압박 시 concise 강제 | dynamic, context-triggered |
| **Output Styles** | 세션 전체 기본 어조/포맷 | static, session-level |

기본 활성화 스타일: `korean-engineer` (`.claude/output-styles/korean-engineer.md`).

> **v2.1.238+**: custom/project/plugin output style이 **세션 도중 default voice로 드리프트**하던 결함이 수정되었습니다. 이 저장소는 `korean-engineer` 커스텀 output style을 상시 활성화하므로 직접 해당합니다 — 세션이 길어지면 격식체(R000 합쇼체)가 조용히 기본 voice로 돌아갈 수 있었다는 뜻입니다. **회고적 함의**: 구버전에서는 세션 길이에 비례해 스타일 드리프트 위험이 있었으므로, 과거 세션에서 관측된 R000 합쇼체 이탈(feedback_honorific_register_drift 등)을 전부 모델의 규칙 위반으로만 귀속할 수 없습니다 — 일부 구간은 플랫폼 드리프트가 원인이었을 수 있습니다. **다만 이것을 면책으로 쓰지 않습니다**: R000 준수 의무는 그대로이며, 이는 과거 관측의 재해석 근거일 뿐 향후 이탈을 정당화하지 않습니다.

> **v2.1.269+**: `/output-style [name]`이 output style을 목록 조회·전환할 수 있게 되었으며, Remote Control과 cloud/headless 세션에서도 동작합니다. 이 저장소의 `korean-engineer` 커스텀 스타일을 세션 도중 `/output-style korean-engineer`로 재선택·재확인할 수 있게 되어, 위 v2.1.238-era 드리프트에 대한 직접 구제 수단이 생겼습니다 — `-p`/cloud 실행에서는 스타일이 실제로 활성 상태인지를 기본값에 의존하지 않고 보장하는 방법이기도 합니다. 참고로 (271) `--resume`/`/teleport` 관련 결함 수정은 R011 소관이므로 여기서 중복 서술하지 않습니다.
-->

## Unverifiable External Product UI

실측 출처 없이 외부 제품 UI의 단계·필드명·레이아웃을 사실로 서술하지 않습니다. 측정한 값(URL, 읽은 설정)만 제공하고 UI 탐색은 사용자에게 맡깁니다. 외부 API 필드명도 같은 원칙으로 벤더 명세를 인용하고, 그 이름을 질문받으면 옹호하기 전에 명세를 확인합니다.

<!-- DETAIL: Unverifiable External Product UI, visible wording until v2.0.47
"Click X, fill the Subdomain field…"가 아니라 "Open <measured URL>. Navigate the console yourself. Values to enter: …"로 씁니다.
-->

<!-- DETAIL: Unverifiable External Product UI, visible origin line and table until v2.0.44
> Origin: #1266 ② (High)

| Anti-pattern | Required |
|--------------|----------|
| "Click X, fill the Subdomain field…" (unverified UI) | "Open <measured URL>. Navigate the console yourself. Values to enter: …" |
-->

<!-- DETAIL: Unverifiable External Product UI original wording
## Unverifiable External Product UI

> Origin: #1266 ② (High) — described Cloudflare Access "Add an application" Subdomain/Domain/Path fields as fact; the user found no such fields ("어디에도 없다").

Do NOT state the steps, field names, or layout of an external product's UI as fact when you cannot verify them from a measured source. Provide only system-measured values (URLs, config read from files/APIs) and delegate UI navigation to the user.

| Anti-pattern | Required |
|--------------|----------|
| "Click X, fill the Subdomain field, then…" (unverified external UI) | "Open <measured URL>. Navigate the console yourself — I can't see your screen. Values to enter: …" |
-->

<!-- DETAIL: Origin #2024 (external field names, unrequested variants, end-to-end directive)
Origin: #2024, proposals "External API contracts", "No unrequested variants" and "Interaction".
- "External API contracts": a field name was chosen at design time without checking the vendor spec, which used a different name, and the invented name was defended twice when the user questioned it. The sentence sits in 「Unverifiable External Product UI」 because it is the same principle (an external product fact is stated only from a measured source), applied to API field names instead of UI steps.
- "No unrequested variants": one shared platform config record (a base-image catalog row) was split into two variants without being asked; downstream workloads spread over both rows and a consolidation migration followed. The sentence sits in Response Principles because it extends "answer only what's asked" from replies to actions. "설정 템플릿" means a configuration template of the user's system, not this repository's templates/ mirror.
- "Interaction": plan/confirmation turns repeated while the user wanted end-to-end execution. Adopted only as the end-to-end sentence in Request Handling. The issue's "mid-flight re-scoping of background agents" is not adopted as a rule. [판단] It is read here as a symptom of the same plan/confirm loop; the issue lists it under item 5 without a separate proposal. No existing rule governs mid-flight re-scoping in general: R009 「Adaptive Parallel Splitting」 covers only stalled agents ("정체(2x+) 에이전트는 취소하지 말고 독립 후속 작업을 즉시 스폰하며(최대 5), …" — MUST-parallel-execution.md:259, a9ee9700 기준).
- Scope of the end-to-end sentence, checked against R023 「Safety-Signal Rule Authoring — Carve-Out Pre-Check」: it makes only non-destructive, reversible dependent steps Clear and creates no new approval scope. Risky steps are not batched by the directive and follow the Risky row ([Warning] + approval); R015 「Destructive Operation Approval Persistence (Generalized)」 still applies (same category on the same target after explicit approval needs no re-confirmation). R001 「Destructive Git Commands」 keeps per-call approval (R015's R001 exception). R001 「Credential & Privileged-Scope Guardrails」, R001 Prohibited Actions and R010 「Out-of-Scope Privileged Chaining」 are outside the directive. R002 permission tiers are unchanged: the directive changes when the model asks the user, not which tools need approval. The Precedence line (Risky first) is unchanged.
- Known divergence (resolved by #2036 (a); the quotes below are the pre-resolution text, a9ee9700 기준): the hidden 「Autonomous Execution Mode」 DETAIL in MUST-orchestrator-coordination.md (lines 171-249) has the rows "Simple git (add, commit, push) | MUST delegate to mgr-gitnerd | MAY execute directly" and "Confirmation prompts (Execute? [Y/n]) | Per skill workflow | Auto-proceed" (lines 199 and 202; a9ee9700 기준). The PostCompact hook prompt says "Autonomous mode: if /tmp/.claude-autonomous-$PPID exists → simple git (add/commit/push) may run directly; Write/Edit still delegates." (.claude/hooks/hooks.json:409 and .claude/settings.json:438, both inside the "PostCompact" block at hooks.json:403 / settings.json:433; a9ee9700 기준). The visible end-to-end sentence here only keeps Risky and irreversible steps out of the Clear relaxation; it does not itself govern git. The visible rules that govern git are R010 「Delegation Rules」 ("PR 생성·머지와 로컬 git 상태 변경은 mgr-gitnerd 소유입니다.", MUST-orchestrator-coordination.md:872, a9ee9700 기준) and the R017 push gate (every `git push` needs a full `mgr-sauron:watch` PASS on the clean committed HEAD, MUST-sync-verification.md:23, a9ee9700 기준). Resolved by #2036 (a): the DETAIL's git row and the PostCompact hook prompt are aligned with R010 in the same release (git always goes to mgr-gitnerd). The Autonomous Execution Mode DETAIL is not shown to the model and no hook enforced the old relaxation, so this aligns text and does not change runtime behaviour.
-->

<!-- DETAIL: Style Examples
**Concise** (effort: low):
```
✓ 3 files updated, 0 errors
```

**Balanced** (effort: medium):
```
[Done] Updated authentication module
- Modified: auth.ts, middleware.ts, config.ts
- Added JWT validation with 24h expiry
```

**Explanatory** (effort: high):
```
[Done] Updated authentication module — Result: JWT-based auth with refresh tokens

Changes:
1. auth.ts:45 — Added JWT signing with RS256 algorithm (chosen over HS256 for key rotation support)
2. middleware.ts:12 — New auth middleware validates token and attaches user context
3. config.ts:8 — Added TOKEN_EXPIRY (24h) and REFRESH_EXPIRY (7d) constants

Trade-offs: RS256 is ~10x slower than HS256 but enables asymmetric key management.
```
-->
