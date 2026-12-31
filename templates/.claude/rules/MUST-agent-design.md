---
paths:
  - ".claude/agents/**"
  - ".claude/skills/**"
  - ".claude/hooks/**"
  - ".claude/output-styles/**"
  - "templates/.claude/agents/**"
  - "templates/.claude/skills/**"
  - "templates/.claude/hooks/**"
---
# [MUST] Agent Design Rules

> **Priority**: MUST | **ID**: R006

## Agent File Format

Location: `.claude/agents/{name}.md` (single file, kebab-case)

### Required Frontmatter

```yaml
name: agent-name           # kebab-case, unique
description: Brief desc    # one-line summary, max 150 chars
model: sonnet              # Tier 1 alias or Tier 2 full ID
tools: [Read, Write, ...]  # allowed tools; Claude Code requires only name and description
```

<!-- DETAIL: BOM silent-skip (v2.1.239, historical)
> **v2.1.239+**: `.md` 파일이 UTF-8 BOM으로 시작하는 agent/skill/command 파일이 **조용히 무시**되던 결함이 수정되었습니다. 구버전에서는 BOM이 있는 `.claude/agents/*.md`, `.claude/skills/*/SKILL.md`가 에러 없이 로드에서 누락됐습니다 — "에이전트/스킬이 없다"는 관측이 실제로는 "BOM 때문에 무음 스킵"일 수 있었습니다. R017 Count Sync가 실측하는 카운트는 파일 **존재**를 세지만, BOM 파일은 CC가 실제로 **로드하지 않았으므로** 구버전에서는 카운트와 실제 로드된 에이전트/스킬 수가 어긋날 수 있었습니다(cross-ref R017 Count Sync).
-->

<!-- ARCHIVED CC version note (historical):
> **v2.1.208+**: The Agent tool no longer launches with no tools when a subagent's `tools:` list resolves to nothing — it now returns a clear error naming the unrecognized entries, catching frontmatter `tools:` typos that previously failed silently.
-->

### Model Specification — 3 Tiers

Tier를 섞으면 스폰 실패를 일으킵니다.

<!-- DETAIL: Tier-mixing example detail
Model values resolve differently depending on WHERE they are written. Mixing tiers causes a value that is valid in one place to silently fail spawn in another (measured this session: `sonnet5`/`opus5`/`opus48` are invented names this project had documented as if they were CC-recognized — CC v2.1.220 does not resolve them, and spawn fails immediately).
-->

#### Tier 1 — CC-native aliases (frontmatter `model:`; the four names also in the Agent tool `model` parameter)

`sonnet`, `opus`, `haiku`, `fable`, `inherit`. Without `model`: `CLAUDE_CODE_SUBAGENT_MODEL` if set, else the model of the conversation that starts the agent. **CC resolves these, not this project** (no pinning); "resolves to X" is a snapshot.

<!-- DETAIL: measured example — a frontmatter `model: sonnet` agent executed as `claude-sonnet-5` (the v2.1.197-era default), not a project-fixed `claude-sonnet-4-6`. -->

#### Tier 2 — Full model IDs (frontmatter `model:` ONLY — recommended for stability)

`claude-haiku-4-5`, `claude-haiku-5-5`, `claude-sonnet-5`, `claude-sonnet-5-5`, `claude-sonnet-5-6`, `claude-opus-4-6`, `claude-opus-4-8` (supports xhigh effort), `claude-opus-5`, `claude-opus-5-5`, `claude-opus-5-6`, `claude-fable-5`, `claude-fable-5-1`, `claude-fable-5-2` (Fable 5: tier above Opus 4.8 at GA; order against Opus 5 and later unconfirmed).

Full IDs are valid ONLY in agent frontmatter — the Agent tool's `model:` spawn parameter does NOT accept them (see Tier 3). Suffix `[1m]` (e.g., `claude-opus-4-6[1m]`) enables the 1M token context window.

<!-- DETAIL: opt-in advice (non-normative): This is the recommended way to opt into Haiku 5.5 / Sonnet 5.6 / Opus 5.6 / Fable 5 / 5.1 / 5.2 explicitly rather than riding CC's Tier-1 default resolution. -->

#### Tier 3 — Agent tool `model` parameter (spawn-time override, enum of exactly 4 values)

Accepts ONLY `sonnet` | `opus` | `haiku` | `fable` — not full IDs (Tier 2), not `sonnet5`/`opus5`/`opus48` (never valid). `fable` names the current Fable model; to pin Fable 5 use the Tier-2 full ID `claude-fable-5`. "spawn with `model: opus`" means this tier — the bare alias.

Fable 5: `xhigh` only for capability-sensitive work (R005).

<!-- DETAIL: Model-tier resolution CC version notes (historical/diagnostic)
> **v2.1.219+**: Claude Opus 5 (`claude-opus-5`) added. Opt in via the Tier-2 full ID in frontmatter; Tier-1 `opus`/`sonnet` alias resolution is CC-controlled (see Tier 1 above — this project does not pin it). Relative standing vs Fable 5 is not yet confirmed officially — do not assert an ordering.

> **v2.1.222+**: **org-restricted 환경에서** `model: opus` 계열 subagent/teammate의 family alias가 parent model로 떨어지던 문제가 수정되어, 이제 해당 family 내에서 org가 허용한 **최신 모델로 step-down**합니다. 이는 Tier 1의 "CC resolves these, not this project" 원칙을 강화하는 사례입니다 — Tier-1 alias 해석에는 **org 제한이라는 추가 변수**가 있어 프로젝트가 pin할 수 없으므로, 특정 모델을 확정하려면 frontmatter에 **Tier-2 full ID**를 씁니다. Agent 도구 spawn 파라미터(Tier 3)는 full ID를 받지 않으므로 이 경로에서는 alias 해석이 org 설정에 좌우됩니다. (본 저장소의 org 제한 여부는 미실측 — 위 조건절이 적용 범위입니다.)

> **v2.1.223+**: workflow agent · forked skill · slash command · 재개된 background agent가 **요청한 subagent 모델이 제한되어 parent model로 실행될 때 경고가 표시**됩니다. 위 v2.1.222 org step-down 노트의 직접 연장선으로, 이전에는 이 강등이 **무음**이었습니다 — 즉 "`model: opus`로 스폰했다"는 기록이 실제 실행 모델의 증거가 아니었습니다. 특정 모델을 확정하려면 frontmatter Tier-2 full ID를 쓰고, 실행 모델은 경고 표시 유무로 확인합니다(R020 "attempt ≠ outcome"의 모델 선택 각도).

> **v2.1.247+**: sub-agent가 첫 호출에서 model 404(인식 불가 model ID)를 만나면 죽던 결함이 수정되어, 이제 세션의 fallback model chain을 사용합니다. 부모 세션에 전달되는 에러에도 error type/status/request id/model이 포함됩니다. 위 v2.1.233 print모드 `unrecognized_model` 진단 노트가 관측성만 다뤘다면, 이 수정은 **실행 연속성**을 추가합니다 — 구버전에서는 서브에이전트 모델 해석 실패가 fallback 없이 그대로 죽음으로 이어졌습니다.

> **v2.1.233+**: print 모드(`-p`) 진단이 추가되어, Claude Code가 **인식하지 못하는 model ID**로 요청이 나가면 stderr에 `[claude-code:unrecognized_model]` 라인이 기록됩니다(`modelOverrides`로 매핑하면 억제). 구버전에서는 오타·폐기된 full ID가 **무음으로 fallback 해석**되어 "frontmatter에 적힌 모델 = 실제 실행 모델"이라는 전제가 검증 불가능했습니다 — 위 v2.1.223 강등 경고와 같은 계열의 **관측성 보강**이며, 이 저장소는 다수 에이전트가 Tier-2 full ID를 쓰므로 `-p` 실행 시 이 라인 유무가 model ID 유효성의 결정론적 증거입니다(R020 "attempt ≠ outcome"). 무인 루프(`/fsd`)의 stderr를 버리면 이 신호도 함께 사라집니다.

> **v2.1.223+**: `CLAUDE_CODE_DISABLE_1M_CONTEXT`가 **native 1M 창을 가진 모든 Claude 모델**을 auto-compaction으로 200K에 유지하도록 확대되었습니다(이전에는 고정 모델 목록). 미인식 model ID도 가정 컨텍스트 창 내로 유지되며 `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT=1`로 복원할 수 있습니다. 위 Tier-2 표의 `claude-sonnet-5`/`claude-opus-5`/`claude-sonnet-5-5`/`claude-opus-5-5`/`claude-sonnet-5-6`/`claude-opus-5-6`(native 1M)와 `[1m]` 접미사는 이 env가 설정된 환경에서 **실효 200K로 동작**하므로, 1M 전제의 대용량 컨텍스트 위임 전에 env 설정 여부를 확인합니다(cross-ref R013 context budget).

> **v2.1.251+**: `CLAUDE_CODE_SUBAGENT_MODEL`이 이제 "모든 것을 override"가 아니라 **기본 subagent 모델만 설정**합니다 — 에이전트 정의의 `model:`(Tier 1/2)과 spawn 시점 명시적 `model`(Tier 3)이 이 env보다 **우선**합니다. 이 저장소는 다수 에이전트가 Tier-2 full ID로 model을 pin하므로, v2.1.251부터는 이 env var가 project의 model pin을 더 이상 깨뜨릴 수 없습니다(단, 이전 버전에서 실행된 세션은 여전히 영향받았을 수 있습니다).

> **v2.1.257+**: `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`가 신설되어, 설정 시 `CLAUDE_CODE_SUBAGENT_MODEL`(또는 메인 모델)을 **모든** 서브에이전트에 강제 적용하며 per-spawn(Tier 3)과 agent-definition(Tier 1/2) model override를 무시합니다. 즉 위 v2.1.251 노트의 "이 env var가 project의 model pin을 더 이상 깨뜨릴 수 없다"는 서술은 **FORCE 미설정 시에 한해** 참으로 좁혀집니다. FORCE가 설정된 환경에서는 frontmatter의 model이 실행 모델의 증거가 아니므로(R020 "attempt ≠ outcome"의 모델 각도, v2.1.223 강등 경고 노트와 같은 계열) 무인 실행 전 `env | grep -c CLAUDE_CODE_SUBAGENT_MODEL_FORCE`처럼 값 노출 없이 **설정 여부만** 확인합니다.

> **v2.1.259+**: 프론트매터 `model:` 관련 결함 2건이 수정되었습니다 — (a) 커스텀 커맨드와 **스킬**의 프론트매터 `model:`이 interactive 세션에서 **무시**되던 결함이 수정되어, 259 이전에는 이 파일 「Skill Frontmatter」의 선택적 `model` 필드가 interactive 실행에서 **효과가 없었고**, 스킬의 실제 실행 모델은 스킬이 무엇을 선언했든 세션 모델 그대로였습니다(R020 "attempt ≠ outcome"의 스킬 model pin 각도). (b) auto mode가 커맨드·스킬 프론트매터 `model:`이 명명한, 지원하지 않는 모델로 turn을 실행하던 결함이 수정되어 이제 세션 모델을 유지합니다 — 즉 auto mode에서는 스킬 `model:` pin이 세션 모델에 조용히 override될 수 있으므로, 실제 실행 모델은 프론트매터가 아니라 v2.1.223 강등 경고로 확인합니다.

> **v2.1.274+**: `claude agents` CLI가 auto-update 재실행 이후 `--model`, `--effort`, `--permission-mode`, `--allow-dangerously-skip-permissions`, `--agent` 플래그를 잃던 결함이 수정되었습니다 — 구버전에서는 `claude agents` 백그라운드 세션이 auto-update 재실행 후 시작 당시 지정한 permission mode·model을 **조용히 잃을 수 있었습니다**(R010 「Universal bypassPermissions」의 "유효 모드는 실측해야 한다"는 원칙과 직결). 또한 (274) Bedrock/Vertex/Foundry에서 `model: "opus"` 서브에이전트가 세션 model id에서 인식 가능한 model family를 찾지 못하면(`ANTHROPIC_DEFAULT_OPUS_MODEL` 미설정 시) 세션 모델을 **벗어나던** 결함이 수정되어 이제 세션 모델을 유지합니다 — 이 저장소 환경은 아니지만 "CC가 alias를 해석한다"는 위 Tier-1 원칙의 또 다른 경계 사례로 기록합니다.
-->

<!-- DETAIL: Fable 5 GA description (redundant with Tier-2 table row)
> **Claude Fable 5 (access via CC v2.1.170+)**: Mythos-class model, GA on the Claude API and positioned as a tier above Opus — its capabilities exceed any previously GA model. CC v2.1.170 is the client version that adds access (the model's GA is an API/platform property, not a CC-release milestone). Available via frontmatter full ID `claude-fable-5` (Tier 2) or Agent tool `model: fable` (Tier 3); the docs of 2026-12-31 (sub-agents, "Choose a model") also list `fable` as a frontmatter alias. Reserve for the most complex reasoning where its capability premium is warranted; `sonnet` remains the default for general tasks and `opus` for architecture (cost/latency awareness, R005). CC v2.1.170 also fixes session transcripts not saving (and not appearing in `--resume`) when launched from a VS Code integrated terminal or any shell inheriting Claude Code env vars — relevant to transcript-dependent skills (`homework`, `episodic-memory`). Closes #1352.
-->

<!-- DETAIL: Fable 5.1 default-model note (historical; redundant with Tier-2 table rows)
> **History**: Fable 5.1은 v2.1.257부터 v2.1.321 전까지 기본 Fable 모델이었고, v2.1.321부터는 `claude-fable-5-2`가 기본입니다(위 Tier-2 표 참조). 아래는 v2.1.257 당시 서술입니다. **v2.1.257+**: Claude Fable 5.1(`claude-fable-5-1`)이 추가되어 **기본 Fable 모델**이 되었습니다 — 1M context, $10/$50 per Mtok(캐시 읽기 $0.25/Mtok). 당시 Tier-3 `model: fable` alias는 Fable 5.1로 해석됐습니다(단 Claude apps gateway 세션은 게이트웨이가 아직 Fable 5.1을 미지원해 당분간 Fable 5로 유지됩니다 — `/model`에서 명시 선택해야 Fable 5.1 사용 가능). frontmatter에서 확정하려면 Tier-2 full ID `claude-fable-5-1`을 쓰고, 기존 `claude-fable-5` pin은 그대로 Fable 5에 남습니다 — Tier-1 alias 해석 주체는 CC라는 위 원칙(v2.1.219/222 노트와 동일 계열)의 재확인입니다.
-->

<!-- DETAIL: Fable 5.1 defect-fix notes (historical)
> **v2.1.260+**: Fable 5.1 관련 결함 3건이 수정되고 개선 1건이 적용되었습니다 — `model: fable` 에이전트가 `ANTHROPIC_DEFAULT_FABLE_MODEL` pin에 `[1m]` 태그를 붙여도 이를 무시하고 200K 컨텍스트 창으로 조용히 실행되던 결함(즉 260 이전에는 Fable에 붙인 Tier-2 `[1m]` 접미사가 이 env pin 경로에서 **존중되지 않았습니다**); `/model` 피커가 Fable 5.1을 표시하지 않던 결함(`/model claude-fable-5-1` 직접 입력만 동작); Fable 5.1의 prompt caching이 도구 결과 이후 첨부된 컨텍스트를 커버하지 못해 매 도구-호출 turn마다 uncached 입력으로 재전송되던 결함; 그리고 세션 중 `/effort` 변경이 이제 Fable 5.1의 prompt cache를 무효화하지 않도록 개선되었습니다. 또한 (260) 1M-컨텍스트 모델의 auto-compact가 강화되어 Opus·Fable 세션이 1M-token 한도 직전에 compact하며, 초대형 컨텍스트의 복구 compaction이 10분 타임아웃으로 끊기지 않습니다 — 위 R013 v2.1.251 Sonnet 5 1M auto-compact 노트를 Opus/Fable로 확장합니다(cross-ref R013).
-->

<!-- ARCHIVED CC version notes (historical):
> **v2.1.173+**: Fable 5 model IDs carrying a `[1m]` suffix are now auto-normalized (the suffix is stripped) because Fable 5 includes 1M context by default. Use `claude-fable-5` / `model: fable` WITHOUT a `[1m]` suffix — appending it is redundant and normalized away. (The `[1m]` suffix remains meaningful for Opus/Sonnet IDs.)

> **v2.1.197+**: Claude Sonnet 5가 Claude Code의 **기본 모델**로 도입되었습니다 — 네이티브 1M-token 컨텍스트, 프로모션 가격 $2/$10 per Mtok(2026-08-31까지). frontmatter에서 명시 opt-in하려면 Tier-2 full ID `claude-sonnet-5`를 사용합니다(`sonnet5`는 어느 계층에서도 유효한 값이 아님 — 위 3-Tier 구분 참조). **정정(실측)**: 이 조항이 이전에 "oh-my-customcode의 base `sonnet` alias는 안정성을 위해 `claude-sonnet-4-6`에 고정 유지"라고 서술했으나 사실이 아니다 — `sonnet` alias 해석 주체는 CC이며 프로젝트가 pin할 수 없다(Tier 1 참조); frontmatter `model: sonnet` 에이전트가 실측상 `claude-sonnet-5`로 실행되었다. Sonnet 5가 CC 신규 기본값이므로 명시 모델 없는 세션은 이제 Sonnet 5에서 동작합니다.

RETIRED (은퇴 릴리즈 v1.1.50, 보존 기준 v2.1.230 미만): > **v2.1.201+**: Claude Sonnet 5 세션이 harness reminder를 mid-conversation system role로 주입하지 않도록 변경되었습니다 — Sonnet 5 실행 시 하니스 리마인더(규칙 재주입 등) 전달 방식이 조정되었으며, PostCompact 규칙 재주입(R021)·세션 연속성 동작 자체에는 영향이 없습니다. Sonnet 5가 CC 기본 모델(v2.1.197+)이므로 명시 모델 없는 세션에 적용됩니다.
-->

<!-- DETAIL: Fable 5 Effort strategy (full rationale)
> **Fable 5 Effort 전략**: Fable 5는 **high effort가 기본값**이며, `xhigh`는 capability-sensitive 작업(최고난도 아키텍처/추론)에 한정해야 합니다. Fable 5의 `low`/`medium` effort조차 이전 세대 모델의 `xhigh`를 상회하는 품질을 보이므로, Fable 5를 사용하는 실행 에이전트는 `effort` 필드를 신중히 명시하고 불필요한 `xhigh` 남용을 지양합니다(R005 비용/지연 인식과 정합).
-->

<!-- DETAIL: effort frontmatter CC version notes (historical)
> **v2.1.267+**: `effort:` 프론트매터 관련 결함·신규 상한 3건 — (a) 커스텀 커맨드·스킬·서브에이전트의 `effort:` 프론트매터가, 기본 effort가 여전히 고정된 모델(Opus 4.7, Opus 4.8, Fable 5)에서 **무시**되던 결함이 수정되었습니다. 즉 267 이전에는 이 파일의 "스킬 `effort`가 에이전트 `effort`보다 우선한다"는 서술과 위 「Fable 5 Effort 전략」의 `effort` 명시 지침이 Fable 5 / Opus 4.8 에이전트에서 **런타임 효과가 없었습니다** — 프론트매터 effort는 실제 실행된 effort의 증거가 아니었습니다. (b) 신규 `maxEffortLevel` 설정(최상위 또는 `modelSettings` 하위 모델별)이 모든 provider에서 effort 레벨 상한을 강제합니다 — 사용자는 여전히 더 낮은 레벨을 선택할 수 있습니다. 이는 프론트매터 `effort`보다 **상위에 위치하는 설정 레벨 상한**이므로, `xhigh`를 선언한 에이전트도 상한이 설정돼 있으면 그 상한에서 실행됩니다(프론트매터로 유추하지 말고 실효 effort를 확인). (c) `/model opusplan[1m]`이 "Model not found"로 거부되던 결함이 265에서 수정되어, `/model` 명령에서 이 표기가 이제 수용됩니다 — 프론트매터 `model: opusplan[1m]` 경로는 릴리즈 노트가 언급하지 않으므로 미실측입니다.
>
> **후속 (v2.1.280+)**: CHANGELOG 원문 — "Changed Opus 4.7, Opus 4.8 and Fable 5 to stop holding their launch-default effort over `/effort` in `-p` or the Agent SDK, a project, managed or `--settings` `effortLevel`, or a per-model level." 이는 위 (a) 프론트매터 결함(267에서 이미 수정됨)과는 별개로, `-p`/Agent SDK의 `/effort`·프로젝트/managed/`--settings`의 `effortLevel`·모델별 레벨이 launch-default effort에 눌리던 문제를 해소한 후속 조치입니다 — 프론트매터·스킬/에이전트 effort 우선순위에 대한 영향은 릴리즈 노트가 언급하지 않아 미실측이며, 위 (b) `maxEffortLevel` 상한 원칙은 이 후속 조치와 무관하게 그대로 유효합니다.
-->

<!-- DETAIL: Mythos 5 (non-GA, not registered — reference only)
> **Mythos 5 (`claude-mythos-5`)**: Project Glasswing 한정 공급 모델로, **GA가 아닙니다** — Fable 5(GA, 위 "Model Specification — 3 Tiers"의 `claude-fable-5`/`fable`)와 구분해야 합니다. 특성: adaptive-thinking 전용 아키텍처 + 안전 분류기가 개입 시 `stop_reason: "refusal"`로 fallback하는 체계를 가집니다. oh-my-customcode 에이전트 frontmatter에는 아직 alias를 등록하지 않습니다(비-GA, 공급 제한).
-->

<!-- DETAIL: 프롬프팅 패턴 상호참조 full text
> **프롬프팅 패턴 상호참조**: Fable 5/Mythos 5 대상 프롬프팅 패턴(effort 조합, adaptive-thinking 활용, refusal fallback 대응)의 상세 가이드는 `guides/claude-code/16-fable5-prompting.md`를 참조하세요.
-->

<!-- DETAIL: Fallback Models (non-normative, moved from visible body)
Settings-level 가용성/과부하 failover — per-agent `model:` frontmatter와는 별개이며 `stuck-recovery` 스킬의 상위 모델 전환 기준(「Moving an agent to a higher model」)을 보완합니다. Fable 5/Mythos 5 프롬프팅 상세: `guides/claude-code/16-fable5-prompting.md`.
-->

<!-- ARCHIVED CC version note (historical):
> **v2.1.166+**: The `fallbackModel` setting configures up to three fallback models tried in order when the primary model is overloaded or unavailable. `--fallback-model` now also applies to interactive sessions. CC additionally retries a turn once on the fallback model when the API rejects an unexpected non-retryable error (auth, rate-limit, request-size, and transport errors still surface immediately).
-->

<!-- DETAIL: Fallback Models rationale
This is a settings-level resilience mechanism, distinct from the per-agent `model:` frontmatter. It complements the `stuck-recovery` skill, "Moving an agent to a higher model" (escalation after failures), by handling availability/overload failover at the platform level.
-->

<!-- ARCHIVED CC version note (historical): > **v2.1.178+**: Compaction now honors the `fallbackModel` chain — on overload or model-availability errors during context compaction, CC falls back to the configured fallback model instead of failing the compaction. Extends the v2.1.166 `fallbackModel` resilience to the compaction path. -->

<!-- ARCHIVED CC version note (historical):
> **v2.1.166+**: `MAX_THINKING_TOKENS=0`, `--thinking disabled`, and the per-model thinking toggle disable thinking on models that think by default via the Claude API (3rd-party providers unchanged). Relevant when an agent's `effort` is low and thinking overhead is undesirable.
-->

<!-- ARCHIVED CC version notes (historical):
> **v2.1.183+**: CC now warns (stderr, in `-p` print mode) when the requested model is deprecated or auto-updated to a newer model — and this warning now ALSO covers models set in agent frontmatter (`model:`). Relevant to "Model Specification — 3 Tiers" above: a stale/deprecated `model:` value in agent frontmatter now surfaces a deprecation warning instead of silently resolving. Separately, v2.1.183 fixes `thinking.disabled.display: Extra inputs are not permitted` 400 errors on subagent spawns and session-title generation — extends the v2.1.166 toggle above; subagent spawns with thinking disabled no longer 400.

> **v2.1.187+**: Org-configured model restrictions now apply to the model picker, `--model`, `/model`, and `ANTHROPIC_MODEL` (a restricted model shows "restricted by your organization's settings"). Extends the v2.1.175 `enforceAvailableModels` scope to per-agent `model:` override entry points — a managed model allowlist now also constrains the picker/env paths. Also fixed `--json-schema` / workflow `agent({schema})` structured output: the model can no longer re-call `StructuredOutput` indefinitely after a successful call, and follow-up turns reliably return structured output — relevant to schema-constrained subagent spawns.

> **v2.1.196+**: 조직 기본 모델(org default models)이 추가되어 관리자가 org 콘솔에서 조직 전체 기본 모델을 설정하며, 사용자가 직접 선택하지 않으면 `/model`에 "Org default"(또는 "Role default")로 표시됩니다. v2.1.175 `enforceAvailableModels`/v2.1.187 org model restriction의 연장선 — 조직 관리 설정이 기본 모델 해석까지 관여합니다. 또한 백그라운드 세션 turn 이후 중복 recap 라인 문제를 수정 — schema-rejected된 StructuredOutput 시도가 재시도와 나란히 렌더되지 않습니다(schema-constrained subagent spawn / Workflow `agent({schema})`에 관련).

> **v2.1.198+**: 내장 Explore 에이전트가 이제 main session의 모델을 상속합니다(opus로 cap; 이전에는 haiku 고정) — Explore 기반 검색 subagent의 추론 품질이 향상됩니다. 또한 subagent와 context compaction이 session의 extended thinking 설정을 상속하여, 위임된 작업의 출력 품질이 세션 설정과 정합됩니다. R009/R018 병렬 subagent 위임 품질에 관련.
-->

<!-- ARCHIVED CC version note (historical):
> **v2.1.169+**: `--safe-mode` (and `CLAUDE_CODE_SAFE_MODE`) starts Claude Code with ALL customizations disabled (CLAUDE.md, plugins, skills, hooks, MCP servers) — use it to isolate whether a project customization (agent/skill/hook) causes a regression. The `disableBundledSkills` setting (and `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS` env) hides bundled skills, workflows, and built-in slash commands from the model — useful when bundled skills conflict with or duplicate project skills (R006 skill-surface management). Note: `disableBundledSkills` hides skills from the model but is a CC platform setting, distinct from the `skills:` frontmatter field (which preloads the listed skills into the subagent but is not a runtime allowlist).
-->

<!-- ARCHIVED CC version notes (historical):
> **v2.1.172+**: `availableModels` restrictions now apply to subagent `model:` overrides, the agent dispatch model picker, and the advisor model. `availableModels` allowlists using version-specific IDs (e.g. `claude-opus-4-8`) no longer hide the Opus/Sonnet 1M picker rows, and model IDs no longer receive a doubled 1M suffix (`[1M][1m]`) when `ANTHROPIC_DEFAULT_OPUS_MODEL` already includes one. Relevant when restricting per-agent model overrides via `availableModels`.

> **v2.1.175+**: The `enforceAvailableModels` managed setting — when enabled, the `availableModels` allowlist also constrains the **Default** model: a Default that would resolve to a disallowed model now falls back to the first allowed model (v2.1.354+: the previous default model is kept instead when the list allows it but not the new one), and user or project settings can no longer widen a managed `availableModels` list. Extends the v2.1.172 `availableModels` scope (subagent `model:` overrides, dispatch picker, advisor model) to the Default model itself. Relevant when an enterprise/managed config pins the allowed model set — per-agent `model:` overrides AND the resolved Default both honor it.
-->

### Optional Frontmatter

Key optional fields: `memory`, `effort`, `skills`, `isolation`, `background`, `maxTurns`, `mcpServers`, `hooks`, `permissionMode`, `disallowedTools`. Project fields, which Claude Code ignores: `domain`, `limitations`, `soul`, `source`.
oh-my-customcode 기본 에이전트는 `maxTurns`를 설정하지 않습니다(v2.0.26, 턴 한도 절단 방지).

`omitClaudeMd: true` — 서브에이전트가 CLAUDE.md/룰을 전혀 로드하지 않고 실행(managed policy 파일은 계속 로드); 그렇게 스폰된 에이전트는 R007/R008/R010을 보지 못하므로 오케스트레이터는 그 출력을 rule-unaware로 취급합니다.

<!-- DETAIL: Subagent/skill runtime CC version notes (historical)
> **v2.1.261/265/267+**: 서브에이전트/스킬 런타임 관련 3건 — (261) `--append-subagent-system-prompt-file`이 신설되어 커맨드라인에 담기 힘들 만큼 큰 서브에이전트 시스템 프롬프트를 파일에서 읽습니다(R009의 ~5000-token 프롬프트 휴리스틱과 정합 — 대형 프롬프트는 단순 파일 로드가 아니라 우선 분할의 신호입니다). (265) forked 스킬(`context: fork`)이 착수(kickoff) 프롬프트를 스트리밍하지 않고, `--forward-subagent-text`와 함께 쓸 때 그 텍스트 turn을 stream-json progress 이벤트로 내보내지 않던 결함이 수정되었습니다 — 아래 「Context Fork Criteria」의 10/12 `context: fork` 스킬을 `-p --output-format stream-json`으로 실행할 때 관련되며, 구버전에서는 fork progress 이벤트 부재가 fork가 실행되지 않았다는 증거가 아니었습니다. (267) `--system-prompt`/`--append-system-prompt`로 시작한 서브에이전트·세션이 이제 시스템 프롬프트와 도구 정의를 매 요청마다 재렌더링하는 대신 한 번만 기록합니다(prompt-cache 안정성) — `--system-prompt-snapshot off`는 프롬프트 반복 작업을 위해 매 요청 새로 렌더링합니다.
-->

<!-- DETAIL: context:fork message-forwarding CC version note (historical)
> **v2.1.275+**: (275) "Fixed `--forward-subagent-text` stream-json and SDK output dropping the messages of subagents spawned by a `context: fork` skill, and of forked skills invoked by a subagent or another forked skill" — 위 v2.1.265 노트의 연장선입니다. (275) 「Context Fork Criteria」의 10/12 `context: fork` 스킬을 `-p --output-format stream-json`으로 실행할 때, 275 이전에는 fork 내부 서브에이전트 메시지 부재가 미실행의 증거가 아니었습니다.
-->

<!-- DETAIL: omitClaudeMd CC version note (full rationale)
> **v2.1.271+**: 신규 에이전트 프론트매터 필드 `omitClaudeMd`(및 `--agents` JSON에도 동일 필드)가 추가되어, 커스텀·플러그인 서브에이전트가 user/project/local CLAUDE.md 파일을 **전혀 로드하지 않고** 실행할 수 있습니다(managed policy 파일은 계속 로드됩니다). 이 저장소는 오늘 스폰되는 모든 서브에이전트가 프로젝트 CLAUDE.md + 23개 룰(고정 주입 ~49.5k 토큰, R016 코퍼스 비용 cross-ref)을 그대로 상속하므로, `omitClaudeMd: true`는 `Explore`나 `tracker-checkpoint`처럼 좁고 비용에 민감한 에이전트에 새로운 레버가 됩니다 — 단 그렇게 스폰된 에이전트는 R007/R008/R010을 보지 못하므로, 오케스트레이터는 그 출력을 **rule-unaware**로 취급해야 합니다. 위 「Optional Frontmatter」 필드 목록에 추가할 때는 이 무규칙 특성을 함께 명시합니다. 또한 (271) `--resume` 시 재개 세션의 모델 패밀리가 설정된 기본값과 다르면 1M 컨텍스트 창(`[1m]`)이 소실되던 결함이 수정되었습니다(Tier-2 `[1m]` 접미사 각도, cross-ref R013).
-->

### Note on `skills:` field

`skills:` frontmatter는 **runtime allowlist가 아닙니다** — access control로 의존하지 마세요(나열 스킬은 사전 로드, 최대 32개). `disable-model-invocation: true` 스킬은 나열해도 사전 로드되지 않으므로, 에이전트 본문 첫 단계에 그 `SKILL.md` 경로를 Read하라고 적습니다.

<!-- DETAIL: skills: field full rationale
The `skills:` frontmatter field is read by oh-my-customcode tooling (graph-builder, mgr-sauron) for documentation and validation, and Claude Code itself PRELOADS the listed skills into the subagent, except skills that set `disable-model-invocation: true` (official docs: "You can't preload skills that set `disable-model-invocation: true`"; #2148 X1: 0 arrivals in every run record checked, and no message) (context cost; v2.1.295: "Changed subagents to preload at most 32 skills from the `skills` field, each once; a subagent with the Skill tool can still invoke the rest" — preloading predates 2.1.295: the 2.0.43 CHANGELOG entry is the primary source — "Added skills frontmatter field to declare skills to auto-load for subagents" — and the 2.1.265 entry also refers to "preloaded skills"). It is **NOT a runtime allowlist** — Claude Code does not restrict skill access based on this field, so do not rely on it for access control.
-->

<!-- DETAIL: skills: field issue reference
Reference: research findings on issue #1055 (closed not-planned).
-->

<!-- DETAIL: Optional Frontmatter (full yaml block)
```yaml
memory: project            # user | project | local
effort: high               # low | medium | high | xhigh | max (available levels depend on the model)
skills: [skill-1, ...]     # Skill name references
source:                    # Project field (update-external, mgr-updater): external agents
  type: external
  origin: github | npm
  url: https://...
  version: 1.0.0
soul: true                 # Project field: SOUL.md identity injection by the routing skills
isolation: worktree        # temporary git worktree; the only documented value
background: true           # Stay in the background even when asked to wait (custom agents already start there)
maxTurns: 10               # Max conversation turns
autoCompactWindow: 100000  # Lower auto-compact window in tokens, 100000 or more (v2.1.296+)
mcpServers: [server-1]     # MCP servers available
hooks:                     # Agent-specific hooks
  PreToolUse:
    - matcher: "Edit"
      hooks:
        - type: command
          if: "Edit(*.md)"  # Conditional filter (permission rule syntax, v2.1.85+)
          command: "echo hook"
permissionMode: bypassPermissions  # default | acceptEdits | auto | dontAsk | bypassPermissions | plan (manual = default); used only under a default or dontAsk parent, never raises to bypass
disallowedTools: [Bash]    # Tools to disallow
omitClaudeMd: true         # Start without user, project and local CLAUDE.md (v2.1.271+)
color: blue                # red | blue | green | yellow | purple | orange | pink | cyan
initialPrompt: "..."       # First user turn when run as the main session agent (--agent)
limitations:               # Project field: negative capability declarations
  - "cannot execute tests"
  - "cannot modify code"
domain: backend            # Project field (installer, --domain): backend | frontend | data-engineering | devops | universal
experimental:
  cacheTtl: "5m"           # "5m" | "1h" — subagent prompt cache TTL when not otherwise set (v2.1.248+)
```

The list follows the docs table (sub-agents "Supported frontmatter fields", 2026-12-31). Claude Code ignores a field it does not know without an error, so a misspelled name has no effect.

> **Note**: `disableSkillShellExecution` (v2.1.91+) is a setting (`settings.json`), not an agent field. When it is on, the inline shell blocks of skills and custom commands do not run. This is a security hardening option.
-->

<!-- DETAIL: CC Version Compatibility History
`isolation`, `background`, `maxTurns`, `mcpServers`, `hooks`, `permissionMode`, `disallowedTools` are supported in Claude Code v2.1.63+. Hook types `PostCompact`, `Elicitation`, `ElicitationResult` require v2.1.76+. `CwdChanged`, `FileChanged` hook events and `managed-settings.d/` drop-in directory require v2.1.83+. Conditional `if` field for hooks requires v2.1.85+. `PermissionDenied` hook event requires v2.1.88+. `refreshInterval` setting for status line auto-refresh interval added in v2.1.97+. Monitor tool and subprocess sandboxing (`CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`, `CLAUDE_CODE_SCRIPT_CAPS`) added in v2.1.98+. Settings resilience (unrecognized hook event names no longer cause settings.json to be ignored) improved in v2.1.101+. PreCompact hook block support (exit 2 / `{"decision":"block"}`) added in v2.1.105+. Skill description listing cap raised from 250 to 1,536 characters in v2.1.105+. Plugin `monitors` manifest key for background monitors added in v2.1.105+. `ENABLE_PROMPT_CACHING_1H` and `FORCE_PROMPT_CACHING_5M` env vars for prompt cache TTL control added in v2.1.108+. Skill tool can now discover and invoke built-in slash commands (`/init`, `/review`, `/security-review`) in v2.1.108+. `/recap` session context feature and `/undo` alias for `/rewind` added in v2.1.108+. `/tui` command and `tui` setting for fullscreen rendering added in v2.1.110+. PushNotification tool for mobile push notifications (Remote Control + config required) added in v2.1.110+. `autoScrollEnabled` config for fullscreen mode added in v2.1.110+. SDK/headless `TRACEPARENT`/`TRACESTATE` distributed trace linking added in v2.1.110+. Bash tool maximum timeout enforcement added in v2.1.110+. Write tool IDE diff feedback (informs model when user edits proposed content) added in v2.1.110+. `--resume`/`--continue` now resurrects unexpired scheduled tasks in v2.1.110+. `/focus` command (separated from Ctrl+O) added in v2.1.110+. `xhigh` effort level for Opus 4.7 (between `high` and `max`; other models fall back to `high`) added in v2.1.111+. `/effort` interactive slider with arrow-key navigation (when called without arguments) added in v2.1.111+. Auto mode no longer requires `--enable-auto-mode` in v2.1.111+. PowerShell tool progressive rollout (`CLAUDE_CODE_USE_POWERSHELL_TOOL` env var) added in v2.1.111+. Read-only bash commands with glob patterns (`ls *.ts`) and `cd <project-dir> &&` prefix no longer trigger permission prompt in v2.1.111+. `/less-permission-prompts` built-in skill for permission allowlist scanning added in v2.1.111+. `/ultrareview` parallel multi-agent cloud code review added in v2.1.111+. `/skills` menu sorting by estimated token count (press `t`) added in v2.1.111+. `OTEL_LOG_RAW_API_BODIES` env var for full API request/response body logging added in v2.1.111+. Plan files named after prompt content (not random words) in v2.1.111+. Plugin error handling improvements (dependency conflict errors, stale version recovery, install recovery) in v2.1.111+.
`sandbox.network.deniedDomains` setting for domain blocking within `allowedDomains` wildcards added in v2.1.113+. Subagent mid-stream stall detection with auto-fail after 10 minutes added in v2.1.113+. Bash `find -exec`/`-delete` no longer auto-approved under `Bash(find:*)` allow rules in v2.1.113+. Bash deny rules now match exec wrappers (`env`/`sudo`/`watch`/`ionice`/`setsid`) in v2.1.113+. Native binary spawning (per-platform optional dependency) replaces bundled JavaScript in v2.1.113+. `/loop` Esc now cancels pending wakeups in v2.1.113+.
Agent frontmatter `hooks:` fire when agent runs as main-thread agent via `--agent` flag (previously subagent-only) in v2.1.116+. `/reload-plugins` auto-installs missing plugin dependencies from added marketplaces in v2.1.116+.
Hook JSON output `terminalSequence` field for desktop notifications, window title changes, and terminal bells without controlling terminal added in v2.1.141+. `claude agents --cwd <path>` flag to scope session list to a directory added in v2.1.141+. Background agents launched via `/bg` now preserve current permission mode (no longer revert to default) in v2.1.141+. `CLAUDE_CODE_PLUGIN_PREFER_HTTPS` env var to clone GitHub plugin sources over HTTPS instead of SSH added in v2.1.141+. `ANTHROPIC_WORKSPACE_ID` env var for workload identity federation workspace scoping added in v2.1.141+.
-->

## Hook Event Types

`MessageDisplay`는 표시 전용(`additionalContext` 미지원, 모델 미도달) — advisory 훅은 SessionStart/SubagentStart/UserPromptSubmit/UserPromptExpansion/PreToolUse/PostToolUse류·Stop·PostModelSwitch에 배선하세요(`Setup`의 JSON 출력은 버려지고, SubagentStop의 문구는 종료하는 서브에이전트에게 갑니다).

`PreSkillShellCommand`(v2.1.332+)는 v2.1.331 이하에서 이 이름을 적은 settings 파일이 시작 시 대화상자를 열게 하므로, 배선 전에 설치된 CC 버전(`claude --version`)을 확인하십시오.

<!-- DETAIL: full 34-event-name enumeration (35 names since v2.1.335; guide 15 cites this title; see full reference table via Read tool)
35 event types supported: SessionStart, Setup, UserPromptSubmit, UserPromptExpansion, PreToolUse, PermissionRequest, PermissionDenied, PostToolUse, PostToolUseFailure, PostToolBatch, Notification, MessageDisplay, SubagentStart, SubagentStop, TaskCreated, TaskCompleted, Stop, StopFailure, TeammateIdle, InstructionsLoaded, ConfigChange, CwdChanged, DirectoryAdded, FileChanged, WorktreeCreate, WorktreeRemove, PreCompact, PostCompact, Elicitation, ElicitationResult, SessionEnd, PreModelSwitch, PostModelSwitch (v2.1.251+), PreSkillShellCommand (v2.1.332+), Interrupt (v2.1.335+). 5 handler types: command, http, mcp_tool, prompt, agent. See full reference table via Read tool.
-->

<!-- DETAIL: PreModelSwitch/PostModelSwitch CC version note (historical)
> **v2.1.251+**: 신규 훅 이벤트 `PreModelSwitch`/`PostModelSwitch`가 추가되어 model switch를 block/confirm/annotate할 수 있습니다. 또한 `SessionStart` resume 훅이 이제 session staleness와 예상 re-cache 비용을 인자로 받습니다.
-->

<!-- DETAIL: MessageDisplay full rationale + historical PostMessage note
> **`MessageDisplay`는 표시 전용 — `additionalContext` 미지원**: `MessageDisplay`는 `hookSpecificOutput.displayContent`로 **화면 표시 텍스트만** 교체하며, 트랜스크립트와 Claude가 보는 내용은 원본이 유지된다. 따라서 advisory 훅을 `MessageDisplay`에 배선하면 **모델에 도달하지 않는다**. `additionalContext`(모델 컨텍스트 주입)를 지원하는 이벤트는 SessionStart, SubagentStart, UserPromptSubmit, UserPromptExpansion, PreToolUse, PostToolUse, PostToolUseFailure, PostToolBatch, Stop, SubagentStop, PostModelSwitch이다. `Setup`은 아니다: Claude Code가 그 훅의 JSON 출력을 모두 버린다(공식 문서 2026-12-31). (이전 판이 나열하던 `PostMessage`는 문서화된 이벤트가 아니다 — 실제 이벤트명은 `MessageDisplay`.)
-->

<!-- DETAIL: hooks.md doc-lag diagnostic note
> **문서 시차 노트 — `PreModelSwitch`/`PostModelSwitch` 및 `PostCompact`** (2026-12-31 재확인: 두 모델 전환 이벤트 모두 이제 hooks.md에 절이 있으며, 아래 시차 서술은 당시 기록이다): 33종 중 `PreModelSwitch`/`PostModelSwitch`(v2.1.251)는 CHANGELOG(2026-08-28)에는 명시되나 공식 hooks.md "Hook events" 카탈로그 페이지에는 실측일(2026-08-29) 기준 헤더가 없다 — changelog→hooks.md 반영 시차로 판단(오류 아님, hook-events-audit 2026-08-29 실측). 또한 `PostCompact`는 공식 문서상 `additionalContext`/decision-control이 정의돼 있지 않다 — 재주입(compact 후 규칙 재주입) 용도로는 `PostCompact`가 아니라 `SessionStart`(matcher `compact`)를 쓸 것(cross-ref R021 「Prompt-based」 각주). PostCompact dispatch 경로는 바이너리 실측으로 실재 확인(2026-08-29 probe) — 상세는 R021 각주.
-->

<!-- DETAIL: hook event trigger-timing detail
> **신규 이벤트 발동 시점**: `Setup` — `--init-only`, 또는 `-p` 모드에서 `--init`/`--maintenance`로 시작할 때. `UserPromptExpansion` — 사용자가 입력한 커맨드가 프롬프트로 확장될 때(모델 도달 전; 확장 차단 가능). `PostToolUseFailure` — 도구 호출이 실패한 뒤. `PostToolBatch` — 병렬 도구 호출 배치 전체가 끝난 뒤, 다음 모델 호출 전. `MessageDisplay` — assistant 메시지 텍스트가 표시되는 동안(실시간 스트리밍). `DirectoryAdded` (v2.1.219+) — `/add-dir` 또는 SDK `register_repo_root`로 작업 디렉토리가 세션 중 추가될 때. (그 밖의 이벤트의 발동 시점은 아래 표에 공식 문서 기준으로 적는다. 이 저장소에서 실측한 것은 아니다.)
-->

<!-- DETAIL: Hook Event Types Full Reference

All 35 events, from the docs of 2026-12-31 (hooks "Hook events"). "Data Available" leaves out the common fields (`session_id`, `transcript_path`, `cwd`, `hook_event_name` and others). "all five" = command, http, mcp_tool, prompt, agent. In the last column, `—` means that this project has no version on record.

| Event | Trigger | Data Available | Handler Types | CC Version |
|-------|---------|---------------|---------------|------------|
| `SessionStart` | Session begins or resumes (source: startup, resume, clear, compact, fork) | source; model, agent_type, session_title (optional); on resume/fork cache fields (v2.1.251+) | command, mcp_tool | v2.1.63+ |
| `Setup` | `--init-only`, or `--init`/`--maintenance` with `-p`; its JSON output is discarded | trigger | command | — |
| `InstructionsLoaded` | A CLAUDE.md or `.claude/rules/*.md` file is loaded, at the start or lazily | file_path, memory_type, load_reason; globs, trigger_file_path, parent_file_path | command, http, mcp_tool | — |
| `UserPromptSubmit` | User submits prompt | prompt (read first by the repo preprocessor), user_input (fallback of the preprocessor; not in the docs), session_title (optional), attachments (v2.1.348+: images and documents sent with the prompt, a file path for each image) | all five | v2.1.76+ |
| `UserPromptExpansion` | A typed command expands into a prompt; can block | expansion_type, command_name, command_args, command_source, prompt | all five | — |
| `PreSkillShellCommand` | Before an injected shell command of a skill; can block | tool_name, tool_use_id, command_name, command_source, invoked_by | command, http, mcp_tool | v2.1.332+ |
| `MessageDisplay` | While assistant message text is displayed (live streaming); `displayContent` only — does NOT support `additionalContext` | turn_id, message_id, index, final, delta | command, http, mcp_tool | not stated |
| `PreToolUse` | Before tool execution | tool_name, tool_input, tool_use_id | all five | v2.1.63+ |
| `PermissionRequest` | A tool call needs a permission decision | tool_name, tool_input, permission_suggestions (optional); no tool_use_id | all but agent | — |
| `PermissionDenied` | Auto mode classifier denial | tool_name, tool_input, tool_use_id, reason | all five | v2.1.88+ |
| `PostToolUse` | After a tool call succeeds | tool_name, tool_input, tool_response, tool_use_id, duration_ms (optional) | all five | v2.1.63+ |
| `PostToolUseFailure` | After a tool call fails | tool_name, tool_input, error, is_interrupt, duration_ms | all five | — |
| `PostToolBatch` | After a batch of parallel tool calls, before the next model call | tool_calls | all five | — |
| `Notification` | Claude Code sends a notification | message, title (optional), notification_type | command, http, mcp_tool | v2.1.76+ |
| `SubagentStart` | Subagent spawned or resumed | agent_id, agent_type; no model or description | command, http, mcp_tool | v2.1.63+ |
| `SubagentStop` | Subagent completed | stop_hook_active, agent_id, agent_type, agent_transcript_path, last_assistant_message (optional); no model, description or error signal | all five | v2.1.63+ |
| `TaskCreated` | Task created with `TaskCreate` | task_id, task_subject; task_description, teammate_name, team_name (optional) | all five | v2.1.83+ |
| `TaskCompleted` | Task marked as completed | task_id, task_subject; task_description, teammate_name, team_name (optional) | all five | v2.1.83+ |
| `Stop` | Claude finishes responding (end of a turn, not of the session) | stop_hook_active, last_assistant_message, background_tasks, session_crons | all five | v2.1.63+ |
| `StopFailure` | The turn ends with an API error; output is ignored | error; error_details, last_assistant_message (optional) | command, http, mcp_tool | — |
| `Interrupt` | An interrupt ends the turn of the main conversation (e.g. `Esc`); output and exit code are ignored | source, reason, via (optional) | command, http, mcp_tool | v2.1.335+ |
| `TeammateIdle` | Agent Teams member about to go idle | teammate_name, team_name | all five | v2.1.83+ |
| `ConfigChange` | A configuration file changes during the session | source, file_path (optional) | command, http, mcp_tool | — |
| `CwdChanged` | Working directory changes | old_cwd, new_cwd | command, http, mcp_tool | v2.1.83+ |
| `DirectoryAdded` | New working directory registered mid-session (`/add-dir` or SDK `register_repo_root`) | directory, source | command, http, mcp_tool | v2.1.219+ |
| `FileChanged` | A watched file changes on disk (`matcher` names the files) | file_path, event | command, http, mcp_tool | v2.1.83+ |
| `WorktreeCreate` | A worktree is created; replaces the git default | name | command, http, mcp_tool | — |
| `WorktreeRemove` | A worktree made by a `WorktreeCreate` hook is removed | worktree_path | command, http, mcp_tool | — |
| `PreCompact` | Before context compaction | trigger, custom_instructions | command, http, mcp_tool | v2.1.76+ |
| `PostCompact` | After context compaction | trigger, compact_summary | command, http, mcp_tool (prompt hooks do not run) | v2.1.76+ |
| `PreModelSwitch` | Before a requested model switch; can block | from_model, to_model, requested_model, source, cache and cost fields | command, http, mcp_tool | v2.1.251+ |
| `PostModelSwitch` | After the model changed | as PreModelSwitch | command, http, mcp_tool | v2.1.251+ |
| `Elicitation` | An MCP server asks the user during a tool call | mcp_server_name, message; mode, url, elicitation_id, requested_schema (optional) | command, http, mcp_tool | v2.1.76+ |
| `ElicitationResult` | The user answered an MCP elicitation | mcp_server_name, action; mode, elicitation_id, content (optional) | command, http, mcp_tool | v2.1.76+ |
| `SessionEnd` | Session terminates | reason | command, http, mcp_tool | v2.1.76+ |

### Hook Handler Types

| Type | Behavior | Use Case |
|------|----------|----------|
| `command` | Execute shell command, stdin receives JSON context | Scripts, validation, logging |
| `prompt` | Send the prompt and the hook input to a Claude model for one evaluation; it returns a JSON decision. It adds no text to the context (that is `additionalContext`) | Checks that need judgement |
| `http` | POST to HTTP endpoint | External integrations, webhooks |
| `mcp_tool` | Call a tool of a configured MCP server | Checks an MCP server already offers |
| `agent` | Spawn a subagent that checks conditions with tools such as Read and Grep and returns a decision (experimental) | Checks that need to look at files |

### PreToolUse Hook Return Values

| Return | Behavior | CC Version |
|--------|----------|------------|
| `exit 0` | No decision: the normal permission flow applies; it does not allow the call. Valid JSON on stdout can decide (`permissionDecision`) | All |
| `exit 1` (any code but 0 and 2) | Does NOT block: a non-blocking error, the call goes ahead. Exceptions: valid JSON on stdout decides instead, and a hook with `onFailure: "block"` blocks. To enforce a policy, use `exit 2` | All |
| `exit 2` + stderr | Block with message | All |
| `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "defer"}}` | Pause execution; resume with `-p --resume` | v2.1.89+ |

The `defer` decision allows headless (`-p`) sessions to pause at a tool call for human review. In the main conversation of an interactive terminal session the call goes through the normal permission flow instead.

### PreCompact Hook Return Values

| Return | Behavior | CC Version |
|--------|----------|------------|
| `exit 0` | Allow compaction | All |
| `exit 2` + stderr | Block compaction with message | v2.1.105+ |
| `{"decision": "block"}` | Block compaction (JSON response) | v2.1.105+ |

PreCompact hooks can now prevent context compaction, useful for preserving critical context during multi-step workflows.

### Hook Matcher Syntax

```yaml
hooks:
  PreToolUse:
    - matcher: "Edit"                    # Match specific tool ("Edit|Write": either)
      hooks:
        - type: command
          if: "Edit(*.md)"               # Conditional filter (v2.1.85+)
          command: "echo hook"
    - matcher: "*"                       # Match all
      hooks:
        - type: command
          command: "echo hook"
```

This is the form Claude Code reads (settings, agent and skill frontmatter). `tool == "Edit"` is only the source form of this project's `.claude/hooks/hooks.json`; `bun run sync:hooks` converts it. Claude Code would take it as a regular expression that matches no tool name.

> **v2.1.85+**: `if` field supports permission rule syntax for conditional hook execution. **v2.1.88** extended `if` matching to support compound commands (`ls && git push`) and commands with env-var prefixes (`FOO=bar git push`).

> **v2.1.214+**: 단일 세그먼트 `dir/**` 형태의 hook `if:` 조건이 이제 `<cwd>/dir`에만 매칭됩니다(any-depth 아님) — 모든 깊이를 매칭하려면 `**/dir/**`로 작성. 같은 버전에서 `allow` 규칙도 `<cwd>/dir`로 좁혀져 hook `if:`와 정렬되었지만, `deny`/`ask` 규칙은 any-depth 매칭을 유지합니다. 파일명 glob(예: `Edit(*.md)`)은 영향 없음. (위 v2.1.85+ `if:` 노트의 연장.)
-->

<!-- DETAIL: Main-Thread Agent Hooks rationale (v2.1.116, historical)
Agent frontmatter `hooks:` now fire when the agent runs as a main-thread agent via `--agent` flag. Previously, frontmatter hooks only fired when spawned as subagents via the Agent tool.
-->

<!-- DETAIL: reload-plugins CC version note (historical)
> **Note**: `/reload-plugins` now auto-installs missing plugin dependencies from added marketplaces (v2.1.116+).
-->

<!-- ARCHIVED CC version notes (historical):
> **v2.1.157+**: `settings.json` `agent` field is now honored for dispatched sessions (with `--agent <name>` override). `EnterWorktree` can switch between Claude-managed worktrees mid-session, and worktrees are left unlocked when the agent finishes (enabling `git worktree remove`/`prune` cleanup).

> **v2.1.191+**: Hooks with comma-separated matchers (e.g. `"Bash,PowerShell"`) now fire correctly — previously such matchers silently never fired. Relevant when authoring `.claude/hooks/` entries that target multiple tools in one matcher.

> **v2.1.195+**: 하이픈이 포함된 hook matcher 식별자(예: `code-reviewer`, `mcp__brave-search`)가 이제 substring이 아니라 exact-match됩니다(이전에는 부분 문자열로 우연히 매칭). 하이픈 포함 MCP 서버의 모든 tool을 매칭하려면 `mcp__brave-search__.*` 형식을 사용하세요. 참고: oh-my-customcode의 `hooks.json`은 `*` / `mcp_tool_name matches "..."` / `tool == "..."` 형식을 사용하므로 이 변경의 영향을 받지 않습니다 — 다만 하이픈 포함 tool-name matcher를 새로 추가할 때 exact-match 시맨틱을 고려해야 합니다.

> **v2.1.199+**: SessionStart/Setup/SubagentStart hook이 exit code 2로 종료할 때 stderr를 조용히 숨기던 문제가 수정되어 이제 오류가 표시됩니다. `.claude/hooks.json`의 hard-block/advisory hook 디버깅 가시성이 향상됩니다(R021 Enforcement Tiers 관측성과 정합).
-->

<!-- ARCHIVED CC version note (historical):
RETIRED (은퇴 릴리즈 v1.1.50, 보존 기준 v2.1.230 미만): > **v2.1.204+**: headless 세션의 SessionStart hook 중 hook 이벤트가 스트리밍되지 않아 remote worker가 hook 도중 idle-reap되던 문제가 수정되었습니다. Hook Event Types/SessionStart 관련.
-->

## Permission Mode Guidance

Canonical source: R010 「Universal bypassPermissions」(per-call `mode`는 CC 2.1.212 미만 필수, 이후 무시 — 부모 모드 상속). Frontmatter `permissionMode`는 부모가 `default`·`dontAsk`일 때만 적용되며, `bypassPermissions`로 올리지는 못합니다.

<!-- DETAIL: pre-compression wording — Below CC 2.1.212, CC defaults per-call `mode` to `acceptEdits` — pass `mode: "bypassPermissions"` explicitly. From 2.1.212 the parameter is ignored: subagents inherit the parent session's mode, and frontmatter `permissionMode` applies only when the parent is in `default` or `dontAsk`; `bypassPermissions` there never raises the mode (docs sub-agents "Permission modes", 2026-12-31: that exception requires v2.1.267+). Keep passing `mode` for compatibility; see R010 for the version table and self-check. -->

<!-- ARCHIVED CC version note (historical):
> **v2.1.200+**: `default` 모드가 CLI·`--help`·VS Code·JetBrains에서 "Manual"로 표기됩니다 — `--permission-mode manual` / `"defaultMode": "manual"`이 `default`와 병행 허용(동일 동작). 위 표의 `default` row는 그대로 유효하며 UI 라벨만 "Manual"로 노출됩니다. cross-ref R002.
-->

<!-- DETAIL: Agent tool mode deprecation rationale (canonical: R010)
> **v2.1.212+**: Agent(구 Task) tool의 `mode` 파라미터가 **deprecated되어 무시됩니다** — subagent는 **기본적으로** 부모(오케스트레이터) 세션의 permission mode를 상속합니다. 위 "CC defaults `mode` to `acceptEdits`" 서술과 R010 Universal bypassPermissions의 per-call `mode: "bypassPermissions"` 지정은 플랫폼 레벨에서 no-op가 됩니다(명시 지정 자체는 무해). 무인 실행의 실제 bypass 여부는 이제 부모 세션 mode가 결정하므로, 오케스트레이터 세션을 bypassPermissions로 유지하는 것이 핵심입니다. Canonical owner는 R010.
-->

<!-- DETAIL (applies to CC < 2.1.212 only, #1818): Permission Mode Guidance (reasoning)
When spawning agents via the Agent tool, CC applies a default `mode` of `acceptEdits` if not explicitly specified. To maintain consistent permission behavior:

1. **Agent frontmatter `permissionMode`**: Declares the agent's intended permission level. Below CC 2.1.212 the per-call `mode` overrides it; on 2.1.212+ it applies only when the parent is in `default` or `dontAsk`, and never raises the mode to `bypassPermissions`.
2. **Agent tool `mode` parameter**: Overrides frontmatter at spawn time. Routing skills should pass this explicitly.
3. **Recommendation**: For agents that modify files, set `permissionMode: bypassPermissions` in frontmatter if the project uses `bypassPermissions` mode. On 2.1.212+ this grants nothing: the agent runs in bypass only when the parent does.
-->

<!-- DETAIL: Isolation/Token/Limitations/Escalation details
### Isolation Modes

| Mode | Behavior | Use Case |
|------|----------|----------|
| `worktree` | Isolated git worktree copy | Code changes that need rollback safety |

A Bash sandbox is no agent field: it is the `sandbox` block of the settings (`sandbox.enabled`, `sandbox.failIfUnavailable`) and holds for the session.

### Negative Capabilities (Limitations)

The `limitations` field declares what an agent explicitly CANNOT or SHOULD NOT do. It is a project field: Claude Code enforces nothing from it (only `tools` and `disallowedTools` do). This enables:
1. **Clearer routing**: Orchestrator knows agent boundaries
2. **Safer delegation**: Prevents accidental capability overreach
3. **Better documentation**: Makes agent scope explicit

### Escalation Policy

Model escalation is not configured via agent frontmatter, and no hook advises it since v2.0.51; see the stuck-recovery skill, "Moving an agent to a higher model".
-->

## Memory Scopes

`user`: `~/.claude/agent-memory/<name>/`; `project`: `.claude/agent-memory/<name>/` (git-tracked); `local`: `.claude/agent-memory-local/<name>/`.

## Soul Identity

`soul: true` enables per-agent style via `.claude/agents/souls/{name}.soul.md`. Behavioral memory (R011) overrides soul defaults.

<!-- DETAIL: Soul Identity full spec
| Aspect | Location | Purpose |
|--------|----------|---------|
| Capabilities | `.claude/agents/{name}.md` | WHAT the agent does |
| Identity | `.claude/agents/souls/{name}.soul.md` | HOW the agent communicates |

### Soul File Format: agent: {name}, version: 1.0.0 — Sections: Personality, Style, Anti-patterns
### Activation: frontmatter soul:true → routing skill reads souls/{name}.soul.md at spawn (Step 4) → prepend to prompt → missing file = graceful fallback
-->

## Artifact Output Convention

Output goes to `.claude/outputs/sessions/{YYYY-MM-DD}/{skill-name}-{HHmmss}.md` (opt-in, git-untracked, final subagent writes — R010). A report-named subagent Write was refused before Claude Code 2.1.347 (#1858; fixed in 2.1.347+, measured on 2.1.351, 2026-12-17); on older versions return the content as text; the orchestrator confirms every file deliverable with its own `ls -la`.

<!-- DETAIL: #1858 measurement (CC 2.1.310, 2026-10-25, mgr-updater subagent, scratchpad dir): Write `report-probe.md` → refused "Subagents should return findings as text, not write report files. Include this content in your final response instead."; `homework-probe.md` and `result-probe.md` → created; `ls -la` showed only the latter two. Trigger observed for a report-named file; whether filename, path, or content decides is unmeasured [가설]. 2.1.296 also saw a subagent falsely report a refused write as success, hence the orchestrator `ls -la` check. -->

### Sensitive Path Handling

CC v2.1.121+: `bypassPermissions`에서 `.claude/**` 직접 Write/Edit/Bash 허용(#1101).

<!-- DETAIL: Sensitive Path Handling — full rationale + numbered practice
> **Status (CC v2.1.121+)**: `.claude/`, `.git/`, `.vscode/` direct Write/Edit/Bash works without prompts under `mode: "bypassPermissions"`. The historical `/tmp/*.sh` bypass pattern is deprecated. See #1101.

Current CC behavior: under `bypassPermissions`, all `.claude/**` paths (including `.claude/outputs/**`, `.claude/agents/**`, `.claude/skills/**`, `.claude/rules/**`, `templates/.claude/**`) accept Write/Edit/Bash directly. Catastrophic shell operations remain blocked by independent safety guards.

**Recommended practice**:
1. Pass `mode: "bypassPermissions"` on every Agent tool call (R010 Universal bypassPermissions)
2. Use Write/Edit directly for `.claude/**` paths — no `/tmp/*.sh` wrapping needed
3. For CC < v2.1.121: see git history of this section (pre-v0.126.0) for the legacy bypass pattern
-->

<!-- DETAIL: Pre-v2.1.121 sensitive path behavior (historical)
| Path | Tool | Allow rule | Result (CC < v2.1.121) |
|------|------|-----------|--------|
| `.claude/**` | Bash (`cp`, `mkdir`, `rm`) | `Bash(*)` allowed | Prompt (sensitive-path overrode) |
| `.claude/**` | Write, Edit | `Write(.claude/**)` allowed | Prompt (sensitive-path overrode) |
| `templates/.claude/**` | Write, Edit | `Write(templates/.claude/**)` allowed | Prompt (#960, #961, #981) |
| `.claude/outputs/**` | Write, Edit | `Write(.claude/outputs/**)` | Prompt (#1043) |
| `.claude/outputs/**` | Bash via `/tmp/*.sh` | — | Allowed (legacy bypass) |
-->

<!-- DETAIL: Cross-references
- `feedback_sensitive_path*.md` — historical (pre-v2.1.121) memories, marked with status: historical (#1101)
- `feedback_templates_claude_glob.md` — `.claude/**` glob does not cover `templates/.claude/**`, separate allow rules required (still applies for non-bypassPermissions modes)
-->

### Artifact Channel Protocol

핸드오프 채널은 아티팩트 파일: path-only transfer(본문 inline 금지 — 거부 중계 시 별도 writer 1회 제외), read-write 분리, session-scoped, single-writer.

<!-- DETAIL: Artifact Output Convention 경로 규약의 통신 계약 승격. -->

<!-- DETAIL: Artifact Channel Protocol usage contexts + related rules
#### 사용 맥락

1. **Parallel agents → Aggregator**: N 병렬 에이전트가 각자 `skill-HHmmss.md` 작성 → aggregator가 N개 경로를 받아 단일 요약 생성
2. **Research → Planner**: research 에이전트가 findings를 아티팩트로 저장 → planner가 경로 참조로 계획 수립
3. **Pipeline steps**: 단계별 state를 파일 기반으로 체크포인트 (Tracker 패턴의 전단계)

#### 관련 규약

- R013 SHOULD-ecomode.md 「Behaviors」 (per-agent budget + handoff; protocol in its DETAIL 「Deep Insight Context Handoff Pattern」)
- `result-aggregation` 스킬 (channel read pattern 구현)
- R011 SHOULD-memory-integration.md (장기 persistence는 memory, 세션 handoff는 channel)
-->

<!-- DETAIL: Artifact Output full spec
**Format**: Metadata header with `skill`, `date`, `query` fields, followed by skill output content.
**Rules**: Opt-in per skill, final subagent writes (R010 compliance), Write tool auto-creates parent directory (no Bash `mkdir` required — avoids `.claude/` sensitive-path prompt per #960/#961/#978), .claude/outputs/ is git-untracked, no indexing required.
-->

## Separation of Concerns

`.claude/agents/` = WHAT; `.claude/skills/` = HOW; `guides/` = reference docs. Agent body: purpose, capabilities overview, workflow. NOT detailed instructions or reference docs.

## Fast Mode

Fast Mode normally keeps the configured model: ~2.5x faster output, reduced reasoning depth. From v2.1.354 the model can differ by provider: check `guides/multi-model-routing/README.md` 「Fast Mode Interaction」 before enabling it.

<!-- DETAIL: former table
| Aspect | Normal | Fast Mode |
|--------|--------|-----------|
| Model | As configured | Same model (v2.1.354+: exceptions by provider, see above) |
| Output speed | Standard | ~2.5x faster |
| Reasoning depth | Full | Reduced | -->

<!-- DETAIL: Fast Mode Activation, Effort Interaction, Default Effort Change
### Activation

- `/fast` — toggle in current session
- `fastMode: true` in settings.json
- `CLAUDE_CODE_DISABLE_FAST_MODE=1` — env var to disable

### Interaction with Effort

When Fast Mode is active, it reduces effective reasoning depth but does NOT override the `effort` frontmatter field. The effort field controls task complexity allocation; Fast Mode controls output generation speed.

### Default Effort Change (CC v2.1.94+)

Starting with Claude Code v2.1.94, the default effort level changed from `medium` to `high` for API-key, Bedrock/Vertex/Foundry, Team, and Enterprise users. Console (free-tier) users retain `medium` as the default.

For models before the 5.6 generation, this means agents WITHOUT an explicit `effort` field run at `high` effort by default on paid tiers; to maintain previous behavior, set `effort: medium` explicitly in agent frontmatter. On Opus 5.6 and Sonnet 5.6, effort starts at `medium` (v2.1.354+), and a level saved for Opus 5.5 or Sonnet 5.5 does not carry over.
-->

## Skill Frontmatter

Location: `.claude/skills/{name}/SKILL.md`

### Required Fields

`name`, `description`. `description`은 에이전트·스킬 모두 150자 이하입니다(`validate-docs.ts` 검사).

### Optional Fields

Key optional fields: `context`, `effort`, `model`, `agent`, `hooks`, `paths`, `shell`, `allowed-tools`, `disallowed-tools`. Project fields, which Claude Code ignores: `scope`, `version`, `source`. Skill `effort` takes precedence over agent `effort` when both specified.

인자 값을 지시문에 그대로 끼워 넣는 스킬은 샘플 값으로 조립 결과를 실제 확인해 검증합니다(R023 Sample-Value Assembly).

<!-- DETAIL: claude plugin eval CC version note (historical)
> **v2.1.269+**: `claude plugin eval`이 신설되어 플러그인의 eval suite를 실행하고 채점된 재현 가능 결과(JSON + HTML report)를 생성합니다 — 스킬/플러그인 품질을 위한 결정론적 Tier-1/2 계측 도구입니다(cross-ref R023, `skill-creator`의 eval 워크플로우). 또한 (269) Skill 도구의 "Unknown skill" 오류가 bare name이 정확히 하나의 플러그인 스킬과 일치할 때 그 플러그인 스킬의 전체 이름을 명시하도록 개선되었고, cloud 세션에서 claude.ai로부터 동기화된 스킬은 `anthropic-skills:<name>`으로 명명됩니다(bare name이 유일하면 여전히 동작) — 위 v2.1.228 동기화-스킬 하드닝 노트와 관련됩니다.
-->

<!-- ARCHIVED CC version note (historical):
> **v2.1.163+**: In skill `command` bodies, use `\$` to emit a literal `$` before a number (e.g., `\$1`) — previously ambiguous with shell variable expansion. Relevant when authoring skills with `shell:` or inline command steps that include dollar signs not intended as variables.
-->

<!-- ARCHIVED CC version notes (historical):
> **v2.1.178+**: Skills in nested `.claude/skills` directories now load when working on files in that subtree; on a name clash with a higher-scope skill, the nested skill is surfaced as `<dir>:<name>` so both remain invokable. Directory-qualified nested skills also no longer trigger permission prompts in non-interactive runs. Additionally, MCP-spec entries (`mcp__server`, `mcp__server__*`, `mcp__*`) in a subagent's `disallowedTools` are now honored (previously silently ignored) — relevant to the Optional Frontmatter `disallowedTools` field. oh-my-customcode keeps a flat `.claude/skills/` layout, but the `<dir>:<name>` disambiguation matters if a nested project subtree introduces a same-named skill.

> **v2.1.178+**: When names collide across nested `.claude/` directories, the agent, workflow, and output-style CLOSEST to the working directory now wins; project-scope workflow saves target the closest existing `.claude/workflows/`. Relevant to multi-`.claude/` layouts — project-root `.claude/` definitions are overridden by a nested `.claude/` when working inside that subtree.

> **v2.1.199+**: 스택된 slash-skill 호출(`/skill-a /skill-b do XYZ`)이 이제 leading skill을 최대 5개까지 모두 로드합니다(이전에는 첫 번째만 로드). oh-my-customcode의 라우팅 스킬 체이닝(예: `/omcustom:fsd`가 여러 스킬을 연쇄 호출하는 패턴)에서 다중 스킬 스택 호출 시 컨텍스트 손실이 줄어듭니다. 또한 subagent 조회 중 `/model`·`/fast`를 입력하면 lead의 model picker가 열리며 notice가 표시됩니다.
-->

<!-- RETIRED (은퇴 릴리즈 v1.1.45, 보존 기준 v2.1.212 미만): > **v2.1.210+**: 스킬/커맨드 본문에서 인자 없이 호출된(unmatched) `$1`/`$2` positional placeholder가 조용히 제거되던(silently stripped) 동작이 수정되어 이제 리터럴 `$1`로 verbatim 보존됩니다 — 인자 부재 시 `$1`이 확장된 프롬프트에 그대로 남아 지시가 깨지므로, silent stripping에 옵션-인자 처리를 의존하지 말고 인자 부재 케이스를 명시 처리(default text / `$ARGUMENTS` guard / `argument-hint`)해야 합니다. (위 v2.1.163+ `\$1` escape는 항상 리터럴 `$` 출력용 별개 메커니즘으로 이번 변경 대상이 아니며, 이번 수정은 치환 의도의 bare `$1`이 unmatched일 때만 적용됩니다.) -->

<!-- DETAIL: disable-model-invocation CC version note (full rationale)
> **v2.1.222+**: 스킬 frontmatter의 `disable-model-invocation: true`(모델이 스스로 그 스킬을 호출하지 못하게 막고 사용자/파이프라인의 명시적 호출만 허용하는 필드)가 설정된 스킬을 모델이 호출하려 할 때의 refusal 문구가 개선되어, 모델에게 **워크플로우를 스스로 복제하지 말고 사용자에게 실행을 요청하라**고 지시합니다. 무인 루프(`/fsd` 등)가 이런 스킬을 모델 호출 경로에 두면 실행 대신 refusal이 반환되므로, 해당 스킬은 **사용자/파이프라인 명시 호출**로 설계합니다.
-->

<!-- DETAIL: argument re-expansion CC version note (full rationale)
> **v2.1.233+**: 스킬/커맨드의 인자 치환이 **인자 값을 다시 템플릿 마커로 재확장하던** 문제가 수정되었습니다 — 인자에 `$ARGUMENTS`·`$1` 같은 문자열이 들어오면 2차 확장돼 프롬프트가 변형될 수 있었습니다. 즉 구버전에서 **인자 값은 신뢰 입력이 아니었으므로**, 인자를 지시문에 그대로 끼워 넣는 스킬은 샘플 값으로 조립 결과를 실제 확인해 검증합니다(R023 Sample-Value Assembly — 문법 검증만으로는 드러나지 않는 계열).
-->

<!-- DETAIL: claude.ai synced-skill hardening CC version note (historical)
> **v2.1.228+**: claude.ai에서 동기화된 스킬이 하드닝되었습니다 — 로컬 커맨드·MCP prompt를 **shadow하지 않고**, description이 sanitize·labeling되며, 로컬 머신에서 그 본문이 `!` 명령을 실행하거나 `@` 파일 참조를 확장하지 **않습니다**. 즉 외부 출처 스킬은 로컬 `.claude/skills/` 스킬과 **동일한 실행 능력을 갖지 않으므로**, 동기화 스킬에 `!`/`@` 동작을 전제한 본문을 작성하면 무음 미실행이 됩니다. 구버전에서는 동기화 스킬이 로컬 커맨드를 가릴 수 있어 같은 이름 호출이 어느 정의로 해소되는지 결정론적이지 않았습니다.
-->

<!-- DETAIL: synced-skill opt-out CC version note (historical)
> **v2.1.275+**: (275) "Added syncing of the skills and plugins enabled on your claude.ai account to terminal sessions signed in with it; opt out with `syncClaudeAiSkills: false` or `syncClaudeAiPlugins: false`" — 위 v2.1.228 동기화-스킬 하드닝 노트의 연장선입니다. (275) 동기화 스킬은 로컬 `.claude/skills/`와 실행 능력이 다르므로, 이 저장소 세션에서 예상 밖 스킬이 보이면 계정 동기화 여부를 먼저 확인하고 필요 시 `syncClaudeAiSkills: false`/`syncClaudeAiPlugins: false`로 opt-out합니다.
-->

<!-- DETAIL: /add-dir subdirectory CC version note (historical)
> **v2.1.257+**: `/add-dir`이 현재 작업 디렉토리 **내부**의 디렉토리를 거부하던 문제가 수정되어, 이제 startup 시 `--add-dir`와 동일하게 그 디렉토리의 skills/commands/agents를 로드합니다. 구버전에서는 세션 중 `/add-dir`로 하위 디렉토리의 스킬 트리를 추가 로드할 수 없었으므로, 서브디렉토리 단위 스킬 확장 워크플로우가 이 버전부터 가능해집니다.
-->

<!-- DETAIL: Skill Optional Fields (full yaml block)
```yaml
scope: core                # Project field (installer): core | harness | package (default: core)
context: fork              # Forked context for isolated execution
version: 1.0.0             # Project field: semantic version
user-invocable: false      # Hidden from the / menu and not run by /name (default true)
disable-model-invocation: true  # Prevent model from auto-invoking; also excluded from preloading via an agent's skills: field
effort: medium              # low | medium | high | xhigh | max — overrides model effort level when invoked
argument-hint: "<arg> [--flag]"  # CLI-style usage hint displayed in /help and command listings
model: sonnet                      # Model for the turn when the user runs /name; when Claude runs the skill, the session keeps its model. With context: fork: model of the fork
agent: mgr-creator                 # Agent type of the fork; only with context: fork
background: false                  # Only with context: fork: wait for the result in the same turn (default true)
when_to_use: "..."                 # Added to description in the listing (together at most 1,536 characters)
arguments: [issue, branch]         # Names for $issue, $branch in the body, by position
hooks:                             # Skill-specific hooks (same syntax as agent hooks)
  PreToolUse:
    - matcher: "Bash"
      hooks:
        - type: command
          command: "echo hook"
paths: ["src/**/*.ts"]             # Conditional loading — skill auto-injected when matching files are open
shell: "bash"                      # bash | powershell, for injected `!` commands
allowed-tools: [Read, Grep]        # Tools Claude can use WITHOUT asking permission while the skill is active; does not restrict other tools
disallowed-tools: [WebFetch]       # Tools denied while the skill is active
metadata: {}                       # Own key-value data; also license, compatibility: accepted, no effect
source:                            # Project field, external skill: update-external (Step 1) and mgr-updater read it
  type: external
  origin: github
  url: https://...
  version: 1.0.0
```

The list follows the docs table (skills "Frontmatter reference", 2026-12-31). There all fields are optional and `description` is recommended; this project requires `name` and `description`. `keep-coding-instructions` is no skill field: it belongs to the frontmatter of an output style (`.claude/output-styles/*.md`, v2.1.94+; default `false`).

When both an agent and its invoked skill specify `effort`, the skill's value takes precedence (more specific invocation-time setting).
-->

<!-- DETAIL: Skill Effectiveness Tracking
Skills can optionally track effectiveness metrics via auto-populated fields (project fields; no skill has them as of 2026-12-31):
  effectiveness.invocations, effectiveness.success_rate (0.0-1.0), effectiveness.last_invoked (ISO-8601)
Read-only from skill perspective — sys-memory-keeper updates at session end via task-outcome-recorder data.
-->

## Skill Scope

`core` and `harness` deployed via init; `package` (package-specific) NOT deployed. Default: `core`.

### Context Fork Criteria

No `context: fork` for skills that route or delegate: a fork does not see the conversation, and it may not delegate (R010). Cap: **12 total**. Current: 0/12 (list: `verify-fork-list.sh`).

<!-- DETAIL: Context Fork decision table
| Use context:fork | Do NOT use context:fork |
| Self-contained work that gets everything it needs in its arguments and starts no agent | Routing skills, skills that delegate or coordinate agents, skills that need the conversation, best-practices skills, hook/command skills, single-agent reference, external tool integrations |

Measured 2026-12-31 on CC 2.1.358 (#2148, decision 7), `dev-lead-routing`, 24 runs with the fork and 24 without: of the 21 forked runs that should delegate, the fork delegated itself in 16 (against R010) and did the work itself in 2; the main conversation delegated in 3. Without the fork the main conversation delegated in 21 of 21. A probe fork reported the earlier user messages as not visible.
The other forks were not measured. Since v2.0.52 no skill has a fork: the last three were merged into other skills. Check this rule before adding one.
The number above is compared with the skills by `.github/scripts/verify-fork-list.sh`, which also prints their names, or "(none)".
-->

## Naming

Agent file `kebab-case.md`, skill dir `kebab-case/`, skill file `SKILL.md`.
