# 아키텍처

> oh-my-customcode — 현재 버전은 `package.json` 참조(단일 진실원)

## 1. 시스템 개요

oh-my-customcode는 Claude Code를 위한 배터리 포함형 에이전트 하네스입니다. 49개의 사전 구축된 서브에이전트, 96개의 스킬, 23개의 거버넌스 규칙, 훅 시스템이 모두 연결되어 있어 추가 설정 없이 Claude Code 세션에 완전한 멀티 에이전트 운영 모델이 적용됩니다. 레퍼런스 라이브러리에는 에이전트 설계, 베스트 프랙티스, 통합 패턴을 다루는 56개의 가이드 문서가 포함됩니다. 핵심 철학: **"전문가가 없으면? 만들고, 지식을 연결하고, 사용한다."** 매칭되는 전문가가 없는 작업이 들어오면 시스템이 자동으로 관련 스킬과 가이드를 탐색하여 새 에이전트를 생성한 뒤 즉시 작업을 실행합니다.

npm 패키지명 `oh-my-customcode`, CLI: `omcustom`. 현재 버전은 `package.json` 참조.

### 1.1 컴파일레이션 메타포

oh-my-customcode는 에이전트 시스템을 "소스 코드"로, 실행 중인 Claude Code 세션을 "컴파일된 런타임"으로 취급합니다. 규칙, 스킬, 에이전트 정의가 하네스 사양(spec)을 구성하고, `omcustom` CLI가 이를 대상 프로젝트의 `.claude/` 디렉토리로 컴파일합니다. 이 메타포는 세 가지 핵심 이점을 제공합니다:

1. **사양 밀도 (Spec Density)**: 각 규칙과 스킬은 에이전트 행동을 최대 정밀도로 제어하는 압축된 사양 단위입니다.
2. **Takeover (역컴파일)**: 기존 프로젝트의 `.claude/` 구성을 분석하여 oh-my-customcode 사양으로 역컴파일하는 패턴입니다 (`/omcustom-takeover`).
3. **결정론적 재현**: 동일한 사양 입력은 동일한 에이전트 행동을 재현합니다 -- 프로젝트 간, 세션 간 일관성을 보장합니다.

<p align="center">
  <img src="assets/diagrams/05-compilation-metaphor.svg" alt="Compilation Metaphor" width="800" />
</p>

---

## 2. 고수준 아키텍처

<p align="center">
  <img src="assets/diagrams/01-system-architecture.svg" alt="System Architecture" width="800" />
</p>

다이어그램 01과 05는 SVG(`assets/diagrams/01-system-architecture.svg`, `assets/diagrams/05-compilation-metaphor.svg`)로 참조하며, 이 SVG 파일이 현재 버전입니다. 해당 PNG 버전은 저장소에 그대로 남아 있지만 예전 그림이며 갱신하지 않습니다. `assets/diagrams/src/01-system-architecture.svg`도 마찬가지로, 01의 PNG와 같은 예전 상태를 보여 줍니다. 다이어그램 03, 04, 07의 SVG 원본도 `assets/diagrams/src/`에 있으며, 해당 PNG는 이 원본으로 렌더링됩니다.

---

## 3. 컴포넌트 인벤토리

### 3.1 규칙 시스템 (R000--R023, R014 없음)

| ID | 우선순위 | 이름 | 설명 |
|----|----------|------|------|
| R000 | MUST | 언어 정책 | 한국어 I/O, 영어 파일, 위임 모델 |
| R001 | MUST | 안전 규칙 | 금지 행위, 파괴적 작업 승인 게이트 |
| R002 | MUST | 권한 규칙 | 도구 티어 정책, 파일 접근 범위 |
| R003 | SHOULD | 상호작용 규칙 | 응답 원칙, 상태 포맷 |
| R004 | SHOULD | 오류 처리 | 오류 등급, 복구 전략 |
| R005 | MAY | 최적화 | 효율성, 토큰 최적화 |
| R006 | MUST | 에이전트 설계 | 에이전트 파일 포맷, 관심사 분리 |
| R007 | MUST | 에이전트 식별 | 모든 응답은 에이전트 헤더로 시작 |
| R008 | MUST | 도구 식별 | 모든 도구 호출에 에이전트+모델 접두사 포함 |
| R009 | MUST | 병렬 실행 | 독립 작업 2개 이상은 반드시 병렬 실행 |
| R010 | MUST | 오케스트레이터 조율 | 오케스트레이터는 절대 파일을 직접 작성하지 않음 |
| R011 | SHOULD | 메모리 통합 | 네이티브 자동 메모리 전용(#1253), 세션 종료 저장, attention-weight 티어링 |
| R012 | SHOULD | HUD 상태줄 | 실시간 세션 상태 표시 |
| R013 | SHOULD | Ecomode | 작업 유형별 컨텍스트 예산 임계값 |
| R015 | MUST | 의도 투명성 | 라우팅 실행 전 reasoning 표시 |
| R016 | MUST | 지속적 개선 | 규칙 위반 시 -> 규칙 업데이트 -> 계속 |
| R017 | MUST | 동기화 검증 | 푸시 전 5+3 라운드 검증 |
| R018 | MUST (조건부) | Agent Teams | CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1 AND `TeamCreate` 도구 실재 시 필수; 아니면 dormant |
| R019 | SHOULD | 라우팅 Enrichment | 라우팅 신뢰도 90% 미만 시 Wiki-RAG 조회 (`wiki/index.yaml`) |
| R020 | MUST | 완료 검증 | 작업 완료 선언 전 task-type-specific 검증 |
| R021 | MUST | Enforcement Policy | Advisory-first 시행 모델, 강화 승격 기준 |
| R022 | SHOULD | Wiki 동기화 | 에이전트/스킬/규칙/가이드 변경 시 위키 자동 동기화 |
| R023 | SHOULD | 검증 래더 | 검증 비용 래더: 결정론적 검증 우선, human 최후 (shift-left) |

### 3.2 에이전트 분류 (49개)

| 카테고리 | 수량 | 에이전트 |
|----------|------|----------|
| SW Engineer / 언어 | 6 | lang-golang-expert, lang-python-expert, lang-rust-expert, lang-kotlin-expert, lang-typescript-expert, lang-java-expert |
| SW Engineer / 백엔드 | 6 | be-fastapi-expert, be-springboot-expert, be-go-backend-expert, be-express-expert, be-nestjs-expert, be-django-expert |
| SW Engineer / 프론트엔드 | 5 | fe-vercel-agent, fe-vuejs-agent, fe-svelte-agent, fe-flutter-agent, fe-design-expert |
| SW Engineer / 툴링 | 4 | tool-npm-expert, tool-optimizer, tool-bun-expert, slack-cli-expert |
| 데이터 엔지니어링 | 6 | de-airflow-expert, de-dbt-expert, de-spark-expert, de-kafka-expert, de-snowflake-expert, de-pipeline-expert |
| 데이터베이스 | 4 | db-supabase-expert, db-postgres-expert, db-redis-expert, db-alembic-expert |
| 보안 | 1 | sec-codeql-expert |
| 아키텍처 | 2 | arch-documenter, arch-speckit-agent |
| 인프라 | 2 | infra-docker-expert, infra-aws-expert |
| QA | 3 | qa-planner, qa-writer, qa-engineer |
| 매니저 | 6 | mgr-creator, mgr-updater, mgr-supplier, mgr-gitnerd, mgr-sauron, mgr-claude-code-bible |
| 시스템 | 4 | sys-memory-keeper, sys-naggy, wiki-curator, tracker-checkpoint |
| **합계** | **49** | |

### 3.3 스킬 카탈로그 (96개)

**라우팅 스킬 (4개)**

| 스킬 | 라우팅 대상 |
|------|------------|
| secretary-routing | mgr-* 및 sys-* 에이전트 |
| dev-lead-routing | lang-*, be-*, fe-*, tool-*, db-*, arch-*, infra-* 에이전트 |
| de-lead-routing | de-* 에이전트 |
| qa-lead-routing | qa-* 에이전트 |

**오케스트레이션 스킬 (3개)**

deep-plan, professor-triage, roundtable-debate

라우팅 스킬은 `context: fork`를 쓰지 않습니다. fork는 대화를 보지 못하고 위임도 할 수 없기 때문입니다(R010). 이 플래그를 쓰는 스킬은 최대 12개이며(R006), `.github/scripts/verify-fork-list.sh`가 해당 스킬을 보여 줍니다. v2.0.52부터 이 플래그를 쓰는 스킬은 없습니다.

**베스트 프랙티스 스킬 (20개)**

go-best-practices, go-backend-best-practices, python-best-practices, rust-best-practices, typescript-best-practices, java-best-practices, web-design-guidelines, fastapi-best-practices, springboot-best-practices, django-best-practices, flutter-best-practices, docker-best-practices, aws-best-practices, supabase-postgres-best-practices, kafka-best-practices, dbt-best-practices, spark-best-practices, snowflake-best-practices, airflow-best-practices, alembic-best-practices

**슬래시 커맨드 / 사용자 직접 호출 스킬 (41개)**

analysis, create-agent, update-docs, update-external, audit-agents, fix-refs, dev-review, dev-refactor, monitoring-setup, npm-publish, npm-version, npm-audit, optimize-analyze, optimize-bundle, research, sauron-watch, structured-dev-cycle, omcustom-release-notes, omcustom-takeover, skill-extractor, lists, status, adversarial-review, ambiguity-gate, scout, release-plan, deep-verify, omcustom-improve-report, omcustom-feedback, omcustom-web, fsd, sdd-dev, sdd, goal, idea, homework, profile, pipeline, wiki, wiki-rag, token-efficiency-audit

**시스템 / 내부 스킬 (17개)**

intent-detection, stuck-recovery, result-aggregation, claude-code-bible, cve-triage, skills-sh-search, evaluator-optimizer, systematic-debugging, adaptive-harness, agent-eval-framework, claude-native, crg-integration, omcustom-auto-improve, semble-integration, hada-scout, herdr-delegate, post-release-followup

**디자인 & 제품 스킬 (6개)**

design-shotgun, archify-integration, stack-diagram-integration, impeccable-design, product-strategy, grill-with-docs

**옮긴 이름 (5개)**

help, optimize-report, harness-eval, instinct-extractor, sec-agentshield-wrapper

새 명령을 알려 주는 짧은 안내입니다. v2.0.52에서 스킬 24개를 통합하거나 제거했으며, 옛 이름마다 그 기능의 현재 위치는 `docs/reference/skills.md`에 있습니다. `scope: package` 스킬은 19개(도구 14개와 이 안내 5개)이며, 아직 없는 프로젝트에는 설치되지 않습니다.

### 3.4 가이드 라이브러리 (56개 토픽)

| 카테고리 | 가이드 |
|----------|--------|
| 내부 | claude-code, git-worktree-workflow, worktree-lifecycle, skill-bundle-design, agents-md-quality, hook-data-flow, multi-model-routing |
| 언어 | golang, python, rust, kotlin, typescript, java |
| 프론트엔드 | flutter, web-design |
| 백엔드 | fastapi, springboot, go-backend, django-best-practices |
| 인프라 | docker, aws |
| 데이터 엔지니어링 | airflow, dbt, kafka, spark, snowflake, iceberg |
| 데이터베이스 | supabase-postgres, postgres, redis, alembic, drizzle-orm |
| 디자인 | impeccable-design |
| 글쓰기 | elements-of-style |
| 커뮤니케이션 | slack-cli |
| 토큰 최적화 | cc-token-saver |
| 웹 스크래핑 | web-scraping |
| 워크플로 / 하네스 | deep-plan, professor-triage, multi-agent-debate-patterns, multi-provider-exec, compound-ai-workflow, middleware-patterns, harness-engineering, agent-eval, git-safety |

표는 카테고리별로 일부 가이드만 나열하며, `guides/`에는 디렉토리 56개가 있습니다(실측값입니다).

### 3.5 훅 시스템

훅 시스템은 모든 에이전트 작업에 횡단 관심사(cross-cutting concerns)를 제공합니다. 훅은 설계상 어드바이저리 우선(R021)입니다: 대부분의 PostToolUse/PreToolUse 훅은 경고하거나 상태를 기록할 뿐 차단하지 않으며, 소수(stage-blocker, rule-deletion-guard)만 `exit 2`로 하드 블록합니다. dev 서버 tmux 훅은 어드바이저리 전용입니다(항상 exit 0). 한 이벤트에 일치하는 훅들은 병렬로 실행되므로 훅 사이의 순서는 보장되지 않으며, exit 0으로 끝나는 훅의 stderr 문구는 사용자에게도 모델에게도 보이지 않습니다.

**소스 → 빌드 산출물**: `.claude/hooks/hooks.json`은 **소스 파일**입니다 — Claude Code가 이 파일을 직접 로드하지 않습니다. 실제 로드 경로는 `.claude/settings.json`(+ `.claude/settings.local.json`, + `templates/` 미러) 내부의 `hooks` 블록이며, `src/core/hooks-settings.ts`가 `hooks.json`으로부터 컴파일하고 `omcustom init` 시 `installer.ts`가 병합합니다. `hooks.json`만 편집하면 settings 파일이 재생성되기 전까지 런타임 동작이 바뀌지 않습니다 — 이 소스/빌드 분리는 v1.1.53에서 발견·수정되었으며, 그 이전 릴리즈들에서는 `hooks.json`이 조용히 미로드 상태였습니다. 훅 스크립트 36개 중 35개가 등록되어 있고, `omcustom-state-dir.sh`는 보조 스크립트입니다. 인라인 명령 2개와 여러 번 쓰이는 스크립트의 등록을 합하면 9개 이벤트의 matcher 그룹 38개에 총 41건입니다.

**앵커된 명령 형식과 동기화**: 훅 명령은 `bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/<path>"` 형식을 사용합니다. 훅이 세션 cwd에서 실행되므로(CC 2.1.288에서 `claude -p` 프로브로 실측), cwd 상대 경로는 cwd가 프로젝트 루트가 아닐 때 깨지기 때문입니다. Claude Code가 훅 프로세스에 `CLAUDE_PROJECT_DIR`을 주입하며, 미설정 시 `:-.`가 기존 동작을 유지합니다. 흐름: `.claude/hooks/hooks.json`(단일 소스) → `bun run sync:hooks`(`scripts/sync-hooks-settings.ts`, 로직은 `src/core/hooks-settings-sync.ts`)로 생성되는 `.claude/settings.json`(+ `templates/`)이며, `bun run build`는 이 단계로 끝나고 `tests/unit/core/hooks-wiring.test.ts`가 드리프트를 감시합니다. 설치된 프로젝트에서는 `omcustom update`(전체 업데이트 또는 hooks 컴포넌트)가 `.claude/settings.local.json`의 기존 상대 경로 훅 명령을 재작성합니다(`src/core/hook-command-migration.ts`). 이 마이그레이션은 재작성 전용이며 사용자 정의 훅은 건드리지 않습니다. 이어서 `update`는 `hooks.json`의 훅 중 프로젝트 settings 파일 어디에도 등록되지 않은 훅을 `.claude/settings.local.json`에 등록하고, `omcustom doctor`는 이를 보고하며 `--fix`로 복구합니다(`src/core/hook-registration.ts`). `update`, `init`, `doctor --fix`는 omcustom이 은퇴시킨 훅을 제거하고 이전 버전이 등록한 훅을 교체하되 수정하지 않은 것만 대상으로 합니다(세션 비용 상한 훅은 항상 제거). 직접 수정한 훅과 사용자의 훅은 남고, 출력에 모든 변경의 이름이 나옵니다. 스크립트가 없는 훅은 등록하지 않으며, 명령이 그 스크립트 이름을 알려 줍니다. `.omcustomrc.json`의 `preferences.autoRegisterHooks: false`이면 등록과 교체를 하지 않으며, 후속이 없는 은퇴 훅은 그래도 제거합니다. 수용된 동작 변경: `isolation: worktree`로 스폰된 서브에이전트는 메인 체크아웃의 훅 스크립트를 실행합니다(`CLAUDE_PROJECT_DIR` = 메인 체크아웃, cwd = 워크트리).

| 이벤트 | 스크립트 / 핸들러 | 목적 |
|--------|------------------|------|
| SessionStart | omcustom-auto-update.sh, session-env-check.sh, session-autofix.sh, plugin-cache-check.sh, claude-md-reinject.sh (matcher `compact`) | oh-my-customcode 업데이트 확인(물어볼 터미널이 없으면 새 버전을 `systemMessage`로 사용자 화면에 버전당 한 번 표시); Agent Teams 상태 기록, Claude Code가 최소 버전보다 낮으면 화면에 메시지 하나 표시, 거부된 상태 디렉터리는 모델에 알림; 이전 세션 문제 감지(미커밋 변경, 템플릿 동기화, 카운트, 위키 스탈); 의존성이 빠진 플러그인을 `systemMessage`로 사용자 화면에 세션당 한 번 표시; 압축 재진입 시 작업 상태 복원 안내와 herdr 위임 안내 출력(CLAUDE.md 재주입은 `OMCUSTOM_CLAUDEMD_REINJECT=1` 또는 `on`일 때만). session-env-check.sh와 session-autofix.sh는 압축 재진입에서는 실행하지 않음(각각 matcher `startup\|resume\|clear\|fork`, `startup\|resume\|clear`) |
| PreToolUse (Write/Edit) | stage-blocker.sh | implement 단계 외 쓰기 차단 |
| PreToolUse (Edit/Write) | strategic-compact-advisor.sh | StrategicCompact 카운터: 어드바이저리(exit 0), 논리적 간격마다 수동 compaction 알림을 stdout JSON 한 줄(`hookSpecificOutput.additionalContext`)로 모델에 전달하며 stdin 패스스루와 stderr 알림은 없음(#2053) |
| PreToolUse (Bash dev server) | 인라인 스크립트 | 어드바이저리(항상 exit 0): tmux/백그라운드 밖에서 포그라운드 dev 서버 시작 시 additionalContext 전달 |
| PreToolUse (Bash) | bash-cd-advisor.sh | 어드바이저리(차단 없음): Bash 명령에 최상위 지속 `cd`가 있으면 additionalContext 전달 |
| PreToolUse (Edit) | content-hash-validator.sh | 콘텐츠 해시 기반 스탈 편집 경고 (어드바이저리, additionalContext로 전달) |
| PreToolUse (Write/Edit/Bash) | schema-validator.sh | 도구 입력 구조 스키마 검증 (어드바이저리, additionalContext로 전달) |
| PreToolUse (Agent/Task) | git-delegation-guard.sh, agent-teams-advisor.sh, herdr-idle-advisor.sh, herdr-finished-children-advisor.sh | R010 git 위임 어드바이저리, R018 어드바이저리, 유휴 herdr 에이전트 어드바이저리 (어드바이저리는 additionalContext로 전달하며, herdr-idle-advisor.sh는 herdr 안에서만 동작하고 호출이 제한되며 `OMCUSTOM_HERDR_ORCHESTRATION=off`로 끕니다. herdr-finished-children-advisor.sh는 herdr 안에서 mgr-gitnerd에 commit/push를 위임하기 전에만 동작해, 이 세션이 띄운 herdr 자식 중 끝났는데 열려 있는 것을 알리며 같은 방법으로 끕니다) |
| PostToolUse (Edit) | post-edit-checks.sh | 포맷(prettier, gofmt, ruff. 도구가 PATH에 있고 그 파일의 프로젝트가 쓸 때만. 포매터는 표준 입출력으로 동작하며, 실행이 성공하고 파일 내용이 그대로일 때만 원자적으로 교체) → 콘텐츠 해시 저장 → 타입 검사(편집한 파일의 tsc 오류만 최대 10줄, ty) 순서로 실행. 자체 시간 제한 45초, 등록 60초이며 결과는 additionalContext로 모델에 전달(항상 exit 0) |
| PostToolUse (Read/Write) | content-hash-validator.sh | 스탈 감지를 위한 콘텐츠 해시 저장·갱신 (Edit 뒤에는 post-edit-checks.sh가 호출) |
| PostToolUse (Bash/Read/Grep) | secret-filter.sh | 출력에서 잠재적 시크릿 탐지 (어드바이저리: 종류, 필드, 줄 번호를 모델에 알리고 값은 알리지 않으며 가리거나 차단하지 않음) |
| PostToolUse (Edit/Write/Bash/Agent) | audit-log.sh | 상태 변경 작업의 추가 전용 감사 로그 (선택 사용: `OMCUSTOM_AUDIT_LOG=1` 또는 `on`) |
| PostToolUse (모든 도구) | context-budget-advisor.sh, stuck-detector.sh | Ecomode 어드바이저리, 반복 루프 감지 |
| SubagentStart | agent-start-recorder.sh | 결과의 소요 시간 계산용 시작 기록 |
| PostToolUseFailure | failure-ledger.sh, subagent-failure-advisor.sh (Agent/Task), repeated-failure-advisor.sh (Edit/Write/Bash) | 무출력 실패 계측; additionalContext로 서브에이전트 실패 어드바이저리; 최근 실패 10건 안에서 같은 호출이 같은 오류로 3번 실패하면 한 번 알림 |
| SubagentStop | task-outcome-recorder.sh | 완료 기록(항상 outcome=success, 이 이벤트에는 실패 신호 없음) |
| UserPromptSubmit 및 PostToolUse | r007-r008-drift-advisor.sh | 메인 대화에 R007/R008 드리프트 알림 |
| Stop | eval-core-batch-save.sh, session-reflection.sh | 배치 평가 저장, 세션 회고 |

#### 관측성 훅 (Harness Engineering)

네 가지 훅이 관측성 백본을 구성합니다:

| 훅 | 타입 | 설명 |
|----|------|------|
| audit-log.sh | PostToolUse | 모든 상태 변경 도구 호출(Edit, Write, Bash, Agent)의 추가 전용 감사 추적. `${HOME}/.claude/audit.jsonl`에 기록. 기본으로 꺼짐, `OMCUSTOM_AUDIT_LOG=1`(또는 `on`)로 켬. |
| secret-filter.sh | PostToolUse | Bash/Read/Grep 출력에서 시크릿(API 키, 토큰, 패스워드) 패턴 기반 탐지. 어드바이저리 경고만 출력. |
| schema-validator.sh | PreToolUse | 도구 입력 구조를 예상 스키마와 대조 검증. Phase 1 어드바이저리 모드. 결과는 `additionalContext`(stdout JSON)로 전달되며 문제가 없으면 출력하지 않음. |
| content-hash-validator.sh | Pre+PostToolUse | PostToolUse Read와 Write에서 파일의 MD5 해시를 저장·갱신하며, Edit은 `post-edit-checks.sh`가 포맷 뒤에 저장(Edit/Write 도구로 한 편집은 오경고를 유발하지 않음; 해시는 사용자 전용 상태 디렉터리의 `.claude-content-hashes-${PPID}.d/`에 경로별 원자적 항목으로 저장). PreToolUse Edit에서는 그 사이 PostToolUse 없이 파일이 바뀐 경우(외부 변경)에만 `additionalContext`로 경고. 이후 파일이 다시 쓰이면(예: Bash 편집) 경고가 여전히 발생할 수 있음. |

---

## 4. 오케스트레이션 패턴

### 4.1 싱글톤 오케스트레이터 (R010)

메인 대화가 **유일한 오케스트레이터**입니다. 라우팅 스킬과 Agent 도구, `herdr-delegate` 스킬을 통해 조율하며 서브에이전트와 herdr 자식(herdr 터미널의 에이전트)에 위임합니다. **절대 직접 파일을 작성하거나 편집하지 않습니다** -- 모든 파일 변경은 해당 에이전트에 위임합니다.

<p align="center">
  <img src="assets/diagrams/02-orchestration-flow.png" alt="Orchestration Flow" width="800" />
</p>

### 4.2 라우팅 아키텍처

<p align="center">
  <img src="assets/diagrams/03-routing-architecture.png" alt="Routing Architecture" width="800" />
</p>

### 4.3 동적 에이전트 생성

라우팅에서 매칭되는 전문가를 찾지 못할 경우:

<p align="center">
  <img src="assets/diagrams/04-dynamic-agent-creation.png" alt="Dynamic Agent Creation" width="800" />
</p>

### 4.4 의도 감지

라우팅 실행 전 의도 점수가 산출됩니다 (R015):

| 요소 | 가중치 |
|------|--------|
| 키워드 | 40% |
| 파일 패턴 | 30% |
| 동작 동사 | 20% |
| 컨텍스트 (이전 에이전트, 작업 디렉토리) | 10% |

| 신뢰도 | 동작 |
|--------|------|
| >= 90% | 자동 실행, 의도 블록 표시 |
| 70--89% | 확인 요청, 대안 표시 |
| < 70% | 사용자가 선택할 수 있는 옵션 목록 표시 |

### 4.5 Wiki-RAG Enrichment (R019)

정적 라우팅 신뢰도가 90% 미만이면 라우팅 스킬이 `wiki/index.yaml`에서 관련 에이전트/스킬/가이드 페이지를 조회하고, 그 결과를 스폰되는 에이전트의 프롬프트에 보조 라우팅 컨텍스트로 주입합니다. Enrichment는 advisory 전용입니다: `wiki/index.yaml`이 없거나 조회가 실패하거나 결과가 비어 있으면 무음 스킵하고 라우팅은 그대로 진행됩니다. R019는 Wiki-RAG 전용이며, 이전의 ontology-rag 계층은 v2.0.24에서 제거되었습니다. 추적되는 위키는 277페이지입니다(`git ls-files 'wiki/*.md' 'wiki/**/*.md' | wc -l`로 실측했습니다).

---

## 5. 실행 패턴

### 5.1 병렬 실행 (R009)

독립적인 작업이 2개 이상이면 반드시 병렬 실행합니다 (기본 4개 동시, 상한 5개). 병렬 가능한 작업을 순차 실행하는 것은 규칙 위반입니다.

```
Agent(task-1):sonnet   ┐
Agent(task-2):sonnet   ├─ 단일 메시지 -- 모두 동시에 스폰
Agent(task-3):haiku    │
Agent(task-4):haiku    ┘
```

3분을 초과하는 대형 작업은 반드시 병렬 서브 태스크로 분할합니다. 에이전트 2개 이상 스폰 전에 Agent Teams 적격성을 평가해야 합니다 (5.2 참조).

### 5.2 Agent Teams (R018, 조건부)

`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` **그리고** `TeamCreate` 도구가 도구 목록에 실재할 때만 활성화됩니다 — env 변수 단독은 활성 근거가 아니며, `SendMessage` 존재도 증거가 아닙니다. CC v2.1.233+ 기준 `TeamCreate`는 도구 목록에 미등록(실측)이므로 현행 런타임에서 R018은 dormant이며 R009/R010이 지배합니다. 활성화 상태에서 기준을 충족하면 사용이 **의무**입니다.

| 기준 | Agent 도구 | Agent Teams (MUST) |
|------|-----------|-------------------|
| 1--2개 에이전트, 독립적 | 예 | |
| 3개 이상 에이전트 | | 예 |
| 리뷰 -> 수정 -> 재리뷰 사이클 | | 예 |
| 공유 상태 / 에이전트 간 조율 필요 | | 예 |
| 비용 민감 배치 작업 | 예 | |

Agent Teams 멤버는 도구 구성에 Agent 도구가 있을 때만 서브에이전트를 스폰할 수 있습니다 (R010 예외). Agent 도구가 없는 멤버는 파일 채널과 오케스트레이터 중계를 사용합니다. 전용 Glob/Grep 도구가 없으면 읽기 전용 Bash(`find`/`git grep`)로 검색합니다. `/research`, `/deep-plan` 같은 스킬은 Agent 도구가 있는 Teams 멤버 내부에서 실행 가능합니다.

라이프사이클: `TeamCreate -> TaskCreate -> Agent(모든 멤버를 한 메시지에 스폰) -> SendMessage -> TaskUpdate -> TeamDelete`

### 5.3 리서치 패턴 (/research)

5개 도메인에 걸친 10개 리서치 팀, R009에 따라 3개 배치로 실행:

```
배치 1: T1(아키텍처 광역), T2(아키텍처 심층), T3(보안 광역), T4(보안 심층)
배치 2: T5(통합 광역), T6(통합 심층), T7(비교 광역), T8(비교 심층)
배치 3: T9(혁신 광역), T10(혁신 심층)

Phase 2: 교차 검증 (2--5 라운드, opus)
Phase 3: 종합 (opus) -> ADOPT / ADAPT / AVOID 분류
Phase 4: 구조화된 리포트 + GitHub 이슈 생성
```

### 5.4 완료 검증 (R020)

모든 작업은 `[Done]` 선언 전에 task-type-specific 완료 기준을 충족해야 합니다. 거짓 완료 선언은 다운스트림 장애를 유발하며 신뢰를 훼손합니다.

```mermaid
flowchart LR
    A[작업 실행 완료] --> B{완료 기준 충족?}
    B -- 예 --> C["Done 선언"]
    B -- 아니오 --> D[미충족 기준 식별]
    D --> E[추가 작업 실행]
    E --> B
```

### 5.5 Evaluator-Optimizer 패턴

반복적 품질 개선이 필요한 작업에 evaluator-optimizer 패턴을 적용합니다. 구현 에이전트가 초안을 생성하고, 평가 에이전트가 품질을 측정한 뒤, 기준 미달 시 구현 에이전트에 피드백을 반환하는 루프입니다.

### 5.6 파이프라인 엔진 (/pipeline)

<p align="center">
  <img src="assets/diagrams/09-workflow-engine.png" alt="Pipeline Engine" width="800" />
</p>

`.claude/skills/pipeline/workflows/` 디렉토리에 정의된 YAML 기반 파이프라인입니다. 각 파이프라인은 스킬 또는 프롬프트를 호출하는 순차 단계를 정의합니다.

사용 가능한 파이프라인:
- `auto-dev` — 완전 자동 릴리즈 파이프라인: triage → plan → implement → verify → PR

`/pipeline`은 이 디렉토리만 읽습니다. 프로젝트별 재정의는 지원하지 않으며, 프로젝트 루트의 `workflows/` 등 다른 폴더에 있는 파이프라인 파일은 무시됩니다.

### 5.7 Professor Triage (/professor-triage)

GitHub 이슈를 현재 코드베이스 기반으로 직접 분석합니다. 5단계 워크플로우:
1. `professor` 라벨이 붙은 이슈 수집
2. 코드베이스 분석: 관련 코드 검색, 영향도 평가, 이미 해결 여부 확인
3. 교차 분석: 공통 패턴, 중복 감지, 우선순위 매트릭스
4. 출력: 아티팩트 리포트 + 필수 이슈 댓글
5. 실행: 해결됨/중복 자동 종료, 우선순위 라벨 부여

### 5.8 Release Plan (/release-plan)

이슈 번호를 받으면 그 이슈를 한 릴리즈로 계획합니다. 번호가 없으면 triage-complete 이슈를 수집하고 우선순위와 크기에 따라 릴리즈 유닛으로 그룹화합니다. 구현 순서와 에이전트 추천이 포함된 구조화된 릴리즈 계획 문서를 생성합니다.

### 5.9 자율 모드 (R010)

사용자가 전체 위임 의도를 신호할 때("진행시켜", "알아서 해"), 오케스트레이터는 경량 모드로 작동합니다: 파일 쓰기/편집 위임은 여전히 필수이지만, 확인 게이트만 완화되며, 모든 git 작업은 계속 mgr-gitnerd에 위임합니다.

---

## 6. 메모리 아키텍처

### 6.1 네이티브 자동 메모리

에이전트 프론트매터의 `memory:` 필드로 활성화됩니다. 시스템이 메모리 디렉토리를 생성하고 `MEMORY.md`의 앞 200줄을 에이전트 시스템 프롬프트에 주입합니다.

| 스코프 | 위치 | Git 추적 |
|--------|------|----------|
| `user` | `~/.claude/agent-memory/<name>/` | 아니오 |
| `project` | `.claude/agent-memory/<name>/` | 예 |
| `local` | `.claude/agent-memory-local/<name>/` | 아니오 |

메모리 항목에는 신뢰도 어노테이션(`[confidence: low/medium/high]`)이 포함됩니다. 새로운 발견은 `low`에서 시작하며, 사용자 확인 또는 교차 세션 검증 시 승급됩니다.

### 6.2 시간 감쇠 (Temporal Decay)

메모리 항목은 시간이 지남에 따라 관련성이 감소합니다. 신뢰도 수명 주기는 다음과 같습니다:

```
[low] -> 재관찰 시 -> [medium] -> 사용자 확인/테스트 통과 시 -> [high]
[any] -> 증거에 의해 반박 시 -> 강등 또는 제거
```

MEMORY.md 200줄 예산에 근접하면 다음 순서로 정리합니다:
1. `[confidence: low]` 항목 우선 정리
2. `[confidence: medium]` 항목 정리
3. `[confidence: high]` 항목은 자동 정리하지 않음

오래된 `[confidence: low]` 항목은 2개 세션 이상 재관찰되지 않으면 자동 정리 대상입니다.

### 6.3 행동 메모리 (Behavioral Memory)

MEMORY.md는 선택적 `## Behaviors` 섹션을 지원하여 사용자 상호작용 선호도와 워크플로우 패턴을 추적합니다. 행동 관찰은 SOUL.md 기본값보다 우선합니다 (R006).

### 6.4 MCP 메모리 (보조) — Superseded

> **현재 소스와 상충함 (R011, `.claude/rules/SHOULD-memory-integration.md`)**: #1253(v0.157.0) 기준으로 이 프로젝트는 **네이티브 자동 메모리만** 사용합니다. claude-mem과 agentmemory MCP 백엔드는 **영구 제거**되었습니다 — `memory-recall`, `memory-save`, `memory-management` 스킬이 삭제되었고, 추적되는 `.mcp.json`은 서버 `eraser` 하나만 등록하며 두 서버는 등록하지 않습니다. R011은 명시적으로 규정합니다: *"claude-mem and agentmemory MCP are NOT used in this project."* 아래의 `memory-mcp-server` 패키지 및 메모리 어댑터 서술은 그 제거 이전 시점의 서술이며, 역사적 기록으로만 유지됩니다 — 이 절을 현행 가이드로 취급하지 마십시오. 현행 유일한 메모리 메커니즘은 §6.1(네이티브 자동 메모리)을 참조하십시오.

MCP 도구는 오케스트레이터 스코프이며, 서브에이전트는 접근할 수 없습니다.

| 시스템 | 도구 | 사용 사례 |
|--------|------|-----------|
| memory-mcp-server | `memory.query`, `memory.get`, `memory.list_sources`, `memory.stats` (4개 MCP 도구) | 어댑터 전반의 통합 메모리 액세스 (v0.123.0+; #1253 이전) |

`packages/memory-mcp-server/`는 현재도 저장소에 추적되며 메모리 통합 계층 위에 통합 MCP 인터페이스를 제공하지만, `.mcp.json`에는 등록되어 있지 않습니다(`eraser`만 등록되어 있습니다).

### 6.5 세션 종료 흐름

<p align="center">
  <img src="assets/diagrams/07-session-end-memory.png" alt="Session-End Memory Flow" width="800" />
</p>

MCP 저장은 논블로킹 -- 실패해도 세션 종료를 막지 않습니다.

---

## 7. 관측성 (Observability)

### 7.1 에이전트 메트릭

<p align="center">
  <img src="assets/diagrams/10-feedback-loop.png" alt="Feedback Analysis Loop" width="800" />
</p>

`task-outcome-recorder.sh` 훅(SubagentStop에만 배선)이 서브에이전트 완료를 에이전트 타입별로 기록합니다. SubagentStop에는 실패 신호와 모델 정보가 없으므로 모든 항목은 outcome=success, model "inherit"입니다. 훅 중에서는 `eval-core-batch-save.sh`가 이 원장을 읽습니다. 이 훅은 eval-core(`packages/eval-core/src/collect/outcome-parser.ts`의 `parseOutcomeFile`, `eval-core collect --ppid`로 실행)를 통해 읽으므로, eval-core는 별도 독자가 아니라 이 훅의 읽기 경로입니다. 훅 외에도 skill-extractor 스킬, 세션 종료 시 sys-memory-keeper 에이전트, serve 웹 UI(`packages/serve/src/lib/server/`의 `analytics.ts`와 `eval-reader.ts`, 사용자 전용 상태 디렉터리의 `.claude-task-outcomes-*` 파일 전체를 읽음) 등이 읽습니다. 아래는 원장에 관한 설명입니다.

v2.0.51부터 모델 에스컬레이션을 자동으로 권고하는 훅은 없습니다. `model-escalation-advisor.sh`는 제거했습니다: 레코더가 outcome=success만 기록하므로 그 훅의 실패 기반 경로에는 도달할 수 없었습니다(원장에 실패 행을 기록하는 방안은 채택하지 않았습니다, #1912). 상위 모델로 다시 스폰할지는 오케스트레이터가 결정하며, 기준은 `stuck-recovery` 스킬의 "Moving an agent to a higher model"에 있습니다.

```
haiku -> sonnet -> opus (에스컬레이션 경로)
```

| 메트릭 | 기록 위치 | 용도 |
|--------|----------|------|
| 에이전트별 완료 기록(현재는 항상 success) | 사용자 전용 상태 디렉터리의 `.claude-task-outcomes-$PPID` | eval-core 수집, serve 화면, skill-extractor 스킬 |
| 비용 누적량 | statusline API | 상태줄 표시 (비용 상한 없음) |
| 컨텍스트 사용량 | statusline API | Ecomode 트리거 |

### 7.2 스킬 효과성 추적

원장의 각 행에는 설명 텍스트(또는 마지막 어시스턴트 메시지)에서 추출한 `skill` 필드가 있으며, 일치하는 스킬 패턴이 없으면 이 필드는 빈 문자열입니다. 행에는 `pattern_used`, `description`, `error_summary`, `duration_seconds`도 담기며, 그 뒤에 `session_id`와 `cwd`가 마지막으로 추가됩니다(훅 입력에 없으면 빈 문자열). `eval-core collect --ppid`는 이 두 필드로 세션과 프로젝트를 도출합니다. 현재 SubagentStop 배선에서는 모든 행이 outcome=success이므로(레코더에 실패 분기가 남아 있지만 SubagentStop에는 없는 `is_error`가 필요합니다), 스킬별 성공률은 구조상 100%이며 스킬 조합의 순위를 매길 수 없고, 스킬별 실패 데이터는 원장에 없습니다. 이 데이터는 세션 중 PPID 범위 임시 파일(사용자 전용 상태 디렉터리의 `.claude-task-outcomes-$PPID`)에 누적됩니다.

<p align="center">
  <img src="assets/diagrams/08-metrics-observability.png" alt="Metrics and Observability" width="800" />
</p>

### 7.3 감사 로그

`audit-log.sh` 훅은 `OMCUSTOM_AUDIT_LOG=1`(또는 `on`)일 때만(기본은 꺼짐) 상태 변경 도구 호출(Edit, Write, Bash, Agent)을 추가 전용 감사 로그(`${HOME}/.claude/audit.jsonl`)에 기록합니다. `secret-filter.sh`는 Bash/Read/Grep 출력에서 시크릿 패턴을 탐지하며 어드바이저리 경고만 출력합니다(차단하지 않습니다).

---

## 8. CI/CD 파이프라인

<p align="center">
  <img src="assets/diagrams/06-cicd-pipeline.png" alt="CI/CD Pipeline" width="800" />
</p>

### 8.1 품질 게이트

| 게이트 | 도구 / 스크립트 | 임계값 |
|--------|----------------|--------|
| 코드 커버리지 | bun test --coverage --parallel | 98% |
| 버전 동기화 | manifest.json <-> package.json | 정확히 일치 |
| 문서 검증 | validate-docs.ts | README 카운트 일관성 |
| Sauron 검증 | mgr-sauron (R017) | 5+3 라운드 모두 통과 |
| TypeScript | tsc --noEmit | 오류 없음 |
| 린트 | biome check | 오류 없음 |

### 8.2 CI 잡

| 잡 | 워크플로우 | 목적 |
|----|-----------|------|
| Lint | ci.yml | 소스 파일 biome check |
| Test coverage | ci.yml | `.github/tests-without-coverage.txt`에 없는 모든 테스트 파일을 커버리지와 함께 실행 |
| Test without coverage | ci.yml | `.github/tests-without-coverage.txt`의 파일 실행 |
| Test | ci.yml | 필수 검사: 두 테스트 잡이 모두 실행되어 통과하고 커버리지가 98% 이상일 때만 통과 |
| Version Sync | ci.yml | manifest.json과 package.json 일치 여부 (+ lockfile 3-way 검사) |
| Template Sync | ci.yml | 템플릿 파일과 소스 일치 검증, 스킬 스크립트 파일 패리티 |
| Dependency Security Audit | security-audit.yml | 자동 취약점 스캔 (`bun audit`, high 또는 critical 시 실패) |
| Wiki Sync | wiki-sync.yml | PR에서 위키 페이지 부재/stale 여부 확인 (R022) |
| Docs Sync | docs-sync.yml | 문서 drift 검사 (validate-docs.ts programmatic 모드) |
| Issue Triage Dispatch | triage-dispatch.yml | `issues` 이벤트에 대한 라벨/코멘트 자동화(idempotent) |
| CC Release Monitor | cc-release-monitor.yml | Claude Code 버전 추적 이슈 자동 생성 (저장소 내부 cron; v0.156.0에서 외부 Airflow DAG를 대체) |
| Reinstall Kill Points | reinstall-kill-all.yml | 매주 및 수동 실행: 재설치를 모든 파일 작업 지점에서 중단시켜 확인 (필수 검사 아님) |
| Deploy Test | deploy-test.yml | Verdaccio 기반 publish 스모크 테스트 |
| Auto Tag | auto-tag.yml | `release/*` PR이 `develop`에 머지될 때 `package.json`에서 버전을 추출해 머지 커밋에 태그; 마일스톤 자동 종료도 처리 |
| Release | release.yml | `auto-tag.yml`이 머지 커밋에 태그를 단 후 npm 배포 + GitHub Release 생성 |
| Daily Report | reusable-daily-report.yml | 이슈/PR 일일 리포트 |

**릴리즈 체인**: `release/*` 브랜치를 열어 → PR을 `develop`에 머지하면 → `auto-tag.yml`이 머지 커밋에 태그를 달고 → `release.yml`이 `npm publish` + GitHub Release 생성을 수행합니다. 이 체인과 `/homework` 회고를 반복 구동하는 것이 `/omcustom:fsd`(FSD 루프, v0.179.0+)입니다: `/goal "모든 이슈가 처리될 때까지" /loop "/pipeline auto-dev -> /homework"` — 적격 이슈가 남지 않을 때까지 `/pipeline auto-dev`(triage → plan → implement → verify → PR)와 `/homework`(세션 회고)를 반복합니다.

---

## 9. 배포 모델

### 9.1 npm 패키지

```
패키지: oh-my-customcode
CLI:    omcustom
레지스트리: registry.npmjs.org (public)

배포 파일:
  dist/         -- 컴파일된 CLI + 라이브러리
  templates/    -- 대상 프로젝트용 .claude/ 디렉토리 구조
```

런타임 의존성: @clack/prompts, @inquirer/prompts, commander, i18next, yaml. 빌드/런타임: bun. Node >= 22.13.0 필요.

npm 배포는 CI/CD 파이프라인의 `release/*` 브랜치에서만 트리거되며, 로컬에서 직접 실행하지 않습니다.

버전 태깅은 `auto-tag.yml`로 자동화됩니다: `release/*` PR이 `develop`에 머지되면 `package.json`에서 버전을 추출하여 머지 커밋에 어노테이션 태그를 생성합니다. `.npmrc`에 `git-tag-version=false`가 설정되어 `npm version`이 충돌하는 로컬 태그를 생성하지 않도록 합니다.

### 9.2 템플릿 시스템

`templates/`는 `omcustom`이 모든 프로젝트에 에이전트 시스템을 스캐폴딩할 수 있도록 `.claude/`를 미러링합니다. `manifest.json`은 에이전트, 스킬, 훅, 컨텍스트, 가이드의 카운트를 선언하며, CI가 이 카운트가 파일시스템과 일치하는지 강제합니다. `templates/.claude/contexts/`에는 컨텍스트 `.md` 파일 5개가 포함됩니다.

### 9.3 패키지

git에 추적되는 워크스페이스 패키지는 `eval-core`, `memory-mcp-server`, `serve` 3개입니다. (`packages/eval-web` 등의 디렉토리는 로컬 체크아웃에 있을 수 있으나 추적되는 파일이 없습니다.)

`packages/eval-core/`는 v0.38.0에서 추가된 독립형 SQLite 기반 평가 패키지입니다. 메인 하네스 런타임 외부에서 에이전트 성능을 측정하기 위해 훅 결과 원장을 가져오며(`eval-core collect --ppid`), 원장 레코드의 `session_id`와 `cwd` 필드에서 세션과 프로젝트를 도출하고 재실행 시 중복을 제거합니다. 기존 `.omx`(oh-my-codex) 세션/턴 입력과 턴 수 집계는 제거되었습니다. `serve`는 `~/.omcustom/eval.db`의 eval-core 데이터베이스를 읽고, 프로젝트 루트는 `OMCUSTOM_PROJECT_ROOT`로 정합니다(이전 `OMX_PROJECT_ROOT` 이름은 지원하지 않습니다).

```
packages/eval-core/
  src/db/       — SQLite 스키마 + 마이그레이션
  src/collect/  — 결과 원장 가져오기(원장 레코드에서 세션과 프로젝트 도출)
  src/query/    — 집계 및 리포팅 쿼리
```

`packages/memory-mcp-server/`는 v0.123.0에서 추가된 독립형 MCP 서버로, eval-core의 `MemoryService`를 감쌉니다. 4개의 MCP 도구(`memory.query`, `memory.get`, `memory.list_sources`, `memory.stats`)를 노출합니다.

```
packages/memory-mcp-server/
  src/index.ts   — 패키지 진입점
  src/server.ts  — MCP 서버 (도구 스키마 + 요청 핸들러)
  src/tools.ts   — 4개 도구 핸들러
```

### 9.3a Skill Profiles

`/profile` 스킬(`omcustom` CLI 하위 커맨드가 아닙니다)은 사전 정의된 플러그인 세트를 로드하여 스폰당 스킬 열거 오버헤드를 줄입니다. `.claude/profiles/`에 추적되는 프로필은 4개입니다: `web-app`(웹 애플리케이션 개발), `data-eng`(데이터 엔지니어링 세션), `harness-dev`(oh-my-customcode 하네스 개발), `minimal`(저오버헤드 세션용 최소 플러그인 세트).

사용법: `/profile list`, `/profile current`, `/profile load <name>`, `/profile reset`. 프로필을 로드하면 `~/.claude/settings.json`의 `enabledPlugins`를 수정하고 마커 `.claude/profiles/.active`를 기록하며, 적용하려면 세션 재시작이 필요합니다.

### 9.4 Init 위자드

`src/cli/wizard.ts`의 대화형 설정 플로우는 첫 사용자가 프로젝트를 초기화할 수 있도록 안내합니다: 대상 언어/프레임워크 선택, 관련 에이전트 및 스킬 설치, `.claude/` 설정 작성. `omcustom init`으로 실행합니다.

### 9.5 내장 Web UI (packages/serve/)

`packages/serve/`는 에이전트, 스킬, 가이드, 규칙, 평가를 검사할 수 있는 대시보드를 제공하는 SvelteKit 애플리케이션입니다. 주요 기능:
- 분석 포함 대시보드 (세션 수, 성공률, 상위 에이전트/스킬)
- 리소스 카운트 포함 프로젝트 개요
- eval-core SQLite 기반 세션 요약 평가 페이지
- `?project=X` 쿼리 파라미터를 통한 프로젝트 선택
- **의존성 그래프** (`/graph`): D3.js force-directed 인터랙티브 시각화 — 에이전트→스킬→가이드 관계를 줌, 팬, 드래그, 검색, 타입 필터로 탐색
- **그래프 접근성**: WCAG 키보드 탐색 (순환 화살표, Enter/Space 활성화), aria-live 알림, 스킵 링크, focus-visible 스타일링, prefers-reduced-motion 지원
- **Playwright E2E 테스트**: axe-core 감사 포함 11개 접근성 테스트, bun test 격리를 위한 `.pw.ts` 확장자

---

## 10. 컨텍스트 예산

| 항목 | 수량 |
|------|------|
| 규칙 (23개 파일) | 총 23개 (MUST 14 / SHOULD 8 / MAY 1) |
| 세션 시작 시 상시 로드 | 14개 (R000–R005, R007–R011, R013, R015, R020) |
| 조건부 (`paths:` frontmatter, 일치하는 파일을 읽거나 쓸 때 로드) | 9개 (R006, R012, R016, R017, R018, R019, R021, R022, R023) |

이전의 파일별 토큰 추정치(CLAUDE.md 약 5K, 규칙 약 29K)는 다시 측정하지 않았으므로 삭제했습니다. 스킬과 가이드는 호출될 때만 온디맨드로 로드됩니다 -- 사전 로드하지 않습니다.

**Ecomode (R013)** 는 작업 유형과 컨텍스트 사용량에 따라 자동으로 활성화됩니다:

| 작업 유형 | 컨텍스트 트리거 |
|-----------|----------------|
| 리서치 (/research, 10팀) | 40% |
| 구현 (코드 생성) | 50% |
| 리뷰 (코드 리뷰, 감사) | 60% |
| 관리 (git, 배포, CI) | 70% |
| 일반 (기본값) | 80% |

`context-budget-advisor.sh` PostToolUse 훅은 도구 호출 수를 세며 작업 유형의 한도에 도달했을 때만 알립니다(exit 2, 세션당 한 번).

---

## 11. Claude Code 호환성

| 기능 | < v2.1.63 | >= v2.1.63 | oh-my-customcode |
|------|-----------|-----------|------------------|
| 서브에이전트 도구명 | Task | Agent | 듀얼 지원 (Agent/Task) |
| subagent_type 필드 | 예 | 예 (변경 없음) | 예 |
| 훅 매처 | `Task` | `Agent` | settings에서는 `Task\|Agent`. `tool == "Task" \|\| tool == "Agent"`는 `hooks.json`의 원본 형식일 뿐이며 `bun run sync:hooks`가 변환 |
| SubagentStart 이벤트 | 아니오 | 예 | 예 (v0.23.0+) |
| SubagentStop 이벤트 | 아니오 | 예 | 예 (v0.23.0+) |
| Agent Teams | 아니오 | 예 (실험적) | 예, R018 활성화 시 강제 |
| Agent isolation/background | 아니오 | 예 | 예 (프론트매터: 문서화된 유일한 값인 `isolation: worktree`, 그리고 `background`) |
| Agent maxTurns | 아니오 | 예 | 예 (프론트매터: maxTurns) |
| Agent hooks | 아니오 | 예 | 예 (프론트매터: hooks) |
| Agent permissionMode | 아니오 | 예 | 예 (프론트매터: permissionMode) -- 부모가 `default` 또는 `dontAsk`일 때만 적용, `bypassPermissions`로 올리기 불가 |
| PostCompact 훅 이벤트 | 아니오 | 예 (v2.1.72+) | v2.0.51부터 배선하지 않음 (이 이벤트에서 prompt 훅은 실행되지 않았음; CLAUDE.md와 상시 규칙은 Claude Code가 스스로 다시 로드) |
| 스킬 effort 프론트매터 | 아니오 | 예 (v2.1.80+) | 예 (R006 문서화) |
| 상태줄 rate_limits | 아니오 | 예 (v2.1.80+) | 예 (statusline.sh, R012) |
| source: 'settings' 플러그인 | 아니오 | 예 (v2.1.80+) | 미채택 |
| --bare 플래그 (훅/스킬/메모리 스킵) | 아니오 | 예 (v2.1.81+) | 문서화됨: bare 모드에서 하네스 완전 비활성화 (opt-in, 일반 사용에 영향 없음) |
| --channels 권한 릴레이 | 아니오 | 예 (v2.1.81+) | 호환 -- 변경 불필요 (opt-in UX 기능) |
| CwdChanged/FileChanged 훅 이벤트 | 아니오 | 예 (v2.1.83+) | R006에 문서화. v2.0.51부터 이 이벤트에 배선한 omcustom 훅은 없음 |
| managed-settings.d/ 드롭인 디렉토리 | 아니오 | 예 (v2.1.83+) | 예 (R006 문서화) |
| 조건부 훅 `if` 필드 | 아니오 | 예 (v2.1.85+) | 예 (R006 문서화, 권한 규칙 구문) |
| `defer` PreToolUse 반환값 | 아니오 | 예 (v2.1.89+) | 예 (R006 문서화) — 휴먼 인 더 루프 훅 승인 |
| `PermissionDenied` 훅 재시도 | 아니오 | 예 (v2.1.89+) | 예 (R006 문서화) — `{retry: true}` 응답 |
| `/powerup` 인터랙티브 레슨 | 아니오 | 예 (v2.1.90+) | 호환 -- 변경 불필요 (opt-in UX 기능) |
| `disableSkillShellExecution` | 아니오 | 예 (v2.1.91+) | 예 (R006 문서화) — 쉘 보안 강화 옵션 |
| MCP 결과 크기 오버라이드 500K | 아니오 | 예 (v2.1.91+) | 호환 -- MCP 도구 대용량 페이로드 지원 |
| `forceRemoteSettingsRefresh` | 아니오 | 예 (v2.1.92+) | 호환 -- 엔터프라이즈 정책 설정 |
| Effort 기본값 medium→high | 아니오 | 예 (v2.1.94+) | 예 (R006 문서화) -- 에이전트에 명시적 effort 필드 사용 |
| `keep-coding-instructions` | 아니오 | 예 (v2.1.94+) | 예 -- 스킬이 아닌 출력 스타일의 프론트매터 필드 (R006), `.claude/output-styles/korean-engineer.md`에서 사용 |
| 프론트매터 기반 플러그인 스킬 이름 | 아니오 | 예 (v2.1.94+) | 이미 호환 -- omcustom은 `name:` 프론트매터 사용 |
| `refreshInterval` 상태줄 설정 | 아니오 | 예 (v2.1.97+) | 예 (R012 문서화) — 상태줄 커맨드 자동 새로고침 간격 |
| Bash 도구 권한 강화 | 아니오 | 예 (v2.1.97+) | 호환 — 보안 개선, 조치 불필요 |
| Monitor 도구 (백그라운드 스크립트) | 아니오 | 예 (v2.1.98+) | 예 (R006 문서화) — 백그라운드 프로세스 이벤트 스트리밍 |
| 서브프로세스 샌드박싱 (PID 네임스페이스) | 아니오 | 예 (v2.1.98+) | 예 (R006 문서화) — `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`, `CLAUDE_CODE_SCRIPT_CAPS` |
| 설정 복원력 (알 수 없는 훅 이벤트) | 아니오 | 예 (v2.1.101+) | 예 (R006 문서화) — 인식되지 않는 훅 이벤트 이름이 settings.json을 무시하지 않음 |
| `/team-onboarding` 커맨드 | 아니오 | 예 (v2.1.101+) | 호환 — opt-in UX 기능, 변경 불필요 |
| EnterWorktree `path` 파라미터 | 아니오 | 예 (v2.1.105+) | 호환 — 기존 워크트리로 전환 |
| PreCompact 훅 차단 지원 | 아니오 | 예 (v2.1.105+) | 예 (R006 문서화) — exit 2 / `{"decision":"block"}` |
| 플러그인 `monitors` 매니페스트 키 | 아니오 | 예 (v2.1.105+) | 예 (R006 문서화) — 세션 시작 시 백그라운드 모니터 |
| 스킬 설명 캡 250→1,536자 | 아니오 | 예 (v2.1.105+) | 예 (R006 문서화) — 더 긴 스킬 설명 지원 |
| `ENABLE_PROMPT_CACHING_1H` 환경 변수 | 아니오 | 예 (v2.1.108+) | 호환 — opt-in 프롬프트 캐시 TTL 제어 |
| Skill 도구 내장 커맨드 검색 | 아니오 | 예 (v2.1.108+) | 호환 — 모델이 `/init`, `/review`, `/security-review`를 Skill 도구로 호출 가능 |
| `/recap` 세션 컨텍스트 기능 | 아니오 | 예 (v2.1.108+) | 호환 — opt-in 세션 리캡 |
| `/undo` 별칭 (`/rewind`) | 아니오 | 예 (v2.1.108+) | 호환 — 커맨드 별칭, 변경 불필요 |
| `/tui` 커맨드 + `tui` 설정 | 아니오 | 예 (v2.1.110+) | 호환 — opt-in 풀스크린 렌더링 |
| PushNotification 도구 | 아니오 | 예 (v2.1.110+) | 예 (R002 문서화) — Remote Control을 통한 모바일 푸시 |
| `autoScrollEnabled` 설정 | 아니오 | 예 (v2.1.110+) | 호환 — opt-in 풀스크린 스크롤 설정 |
| `TRACEPARENT`/`TRACESTATE` 환경 변수 | 아니오 | 예 (v2.1.110+) | 호환 — opt-in 분산 추적 연결 |
| Bash 도구 최대 타임아웃 강제 | 아니오 | 예 (v2.1.110+) | 호환 — 문서화된 최대 타임아웃 강제 |
| Write 도구 IDE diff 피드백 | 아니오 | 예 (v2.1.110+) | 호환 — 사용자가 제안된 콘텐츠를 편집할 때 모델에 알림 |
| `--resume`/`--continue` 스케줄 작업 부활 | 아니오 | 예 (v2.1.110+) | 호환 — 만료되지 않은 스케줄 작업 재개 |
| `/focus` 커맨드 | 아니오 | 예 (v2.1.110+) | 호환 — 포커스 뷰가 Ctrl+O에서 분리 |
| `xhigh` effort 레벨 | 아니오 | 예 (v2.1.111+) | 예 (R006 문서화) — 도입 당시 Opus 4.7 전용. 현재는 모델마다 사용 가능한 레벨이 다르며, 지원하지 않는 레벨은 그 이하에서 지원되는 가장 높은 레벨로 폴백 |
| `/effort` 인터랙티브 슬라이더 | 아니오 | 예 (v2.1.111+) | 호환 — 인자 없이 호출 시 화살표 키 탐색 |
| Auto mode `--enable-auto-mode` 불필요 | 아니오 | 예 (v2.1.111+) | 호환 — Max 구독자에게 기본 제공 |
| PowerShell 도구 | 아니오 | 예 (v2.1.111+) | 예 (R002 문서화) — 점진적 롤아웃, `CLAUDE_CODE_USE_POWERSHELL_TOOL` 환경 변수 |
| 읽기 전용 bash glob 권한 프롬프트 제거 | 아니오 | 예 (v2.1.111+) | 호환 — `ls *.ts` 및 `cd <dir> &&` 접두 커맨드 권한 프롬프트 생략 |
| `/less-permission-prompts` 내장 스킬 | 아니오 | 예 (v2.1.111+) | 호환 — 일반 읽기 전용 도구 호출 스캔 |
| `/ultrareview` 병렬 코드 리뷰 | 아니오 | 예 (v2.1.111+) | 호환 — 클라우드 기반 다중 에이전트 분석 및 비평 |
| `/skills` 토큰 수 정렬 | 아니오 | 예 (v2.1.111+) | 호환 — `t` 키로 예상 토큰 수 기준 정렬 |
| `OTEL_LOG_RAW_API_BODIES` 환경 변수 | 아니오 | 예 (v2.1.111+) | 호환 — 전체 API 요청/응답 본문 로깅 |
| 플랜 파일 프롬프트 기반 이름 | 아니오 | 예 (v2.1.111+) | 호환 — 플랜 파일이 무작위 단어 대신 프롬프트에서 파생된 이름 사용 |
| 플러그인 오류 처리 개선 | 아니오 | 예 (v2.1.111+) | 호환 — 의존성 충돌 오류, 오래된 버전 복구, 설치 복구 |
| Opus 4.7 auto mode 수정 | 아니오 | 예 (v2.1.112+) | 호환 — "claude-opus-4-7 is temporarily unavailable" 핫픽스 |
| sandbox.network.deniedDomains | 아니오 | 예 (v2.1.113+) | 호환 — allowedDomains 와일드카드 내 도메인 차단 |
| 서브에이전트 10분 스톨 타임아웃 | 아니오 | 예 (v2.1.113+) | 호환 — 미드스트림 스톨 감지 및 자동 실패 |
| Bash `find -exec`/`-delete` 거부 | 아니오 | 예 (v2.1.113+) | 호환 — `Bash(find:*)` 허용 규칙에서 자동 승인 제외 |
| Bash 거부 exec 래퍼 매칭 | 아니오 | 예 (v2.1.113+) | 호환 — 거부 규칙이 `env`/`sudo`/`watch`/`ionice`/`setsid` 래퍼 매칭 |
| 네이티브 바이너리 스포닝 | 아니오 | 예 (v2.1.113+) | 호환 — 플랫폼별 옵셔널 의존성이 번들 JavaScript 대체 |
| `/loop` Esc 취소 | 아니오 | 예 (v2.1.113+) | 호환 — Esc로 대기 중인 웨이크업 취소 |

Claude Code v2.1.72 ~ v2.1.114+ 테스트 및 호환 확인 (규칙 레벨 버전-노트 커버리지는 이제 v2.1.276까지 확장됨 — `.claude/rules/*.md`의 인라인 `> **v2.1.NNN+**:` 노트 참조; 보존 기준선 미만의 구노트는 R016 Rule Clause Retirement에 따라 HTML 주석으로 은퇴됨).

현행 기준선 사실 (v1.1.74 / CC v2.1.277 기준으로 측정했으며, 설치된 Claude Code CLI는 현재 2.1.346이고 아래 행은 이 버전으로 다시 측정하지 않았습니다):

| 사실 | 상세 |
|------|------|
| 규칙 버전-노트 보존 기준선 | v2.1.230 — 이 선 미만 노트는 더 최신 노트가 인용하거나 현행 동작을 서술하는 경우가 아니면 HTML-comment 은퇴 후보(R016) |
| Agent Teams (R018) | **Dormant** — 현행 모델의 도구 목록에 `TeamCreate`/`TeamDelete`가 부재함(CC v2.1.233부터 실측) — `TeamCreate`가 재등장하기 전까지는 R009/R010이 대신 지배 |
| Todo/Task 도구 | Opus 4.8/Sonnet 5/Fable 5/Mythos 5+ 에서 `TodoWrite`, `TaskCreate/Get/List/Update`가 기본 부재(CC v2.1.233+); `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`로 복원 가능. `TaskStop`/`SendMessage`는 여전히 사용 가능; `TaskOutput`은 v2.1.277+에서 제거됨(background task 출력은 Read로 직접 읽음) |
| 프로젝트/로컬 스코프 `permissions.defaultMode` | CC v2.1.257+부터 프로젝트·로컬 스코프에서 `bypassPermissions` 값이 무시됨(2.1.257 CHANGELOG상 `"auto"`와 마찬가지로; `"auto"` 부분은 CHANGELOG에 근거하며 이 저장소에서 측정한 것이 아님), 측정된 다른 값(`default`, `acceptEdits` 등)은 그대로 적용됨; `bypassPermissions`는 user/managed 스코프 설정 또는 실행 플래그(`--permission-mode`, `--dangerously-skip-permissions`)로만 부여됨. 우선순위 상세: R010 "Universal bypassPermissions"; Agent 도구 호출의 per-call `mode: "bypassPermissions"`는 v2.1.212부터 no-op(서브에이전트가 부모 세션의 모드를 상속) |
| Agent 도구 `model` 파라미터 | 유효한 스폰 시점 override(Tier 3; CC v2.1.289에서 관측) — `sonnet`/`opus`/`haiku`/`fable`만 허용; 에이전트 프론트매터 `model` 및 설정된 기본 서브에이전트 모델보다 우선; 생략 시 프론트매터 `model`, 없으면 기본값(기본 서브에이전트 모델이 설정되지 않았으면 부모 상속) 적용; `subagent_type: "fork"`에서는 무시됨(fork는 항상 부모 모델 상속) |

---

## 12. 용어 정의

| 용어 | 정의 |
|------|------|
| 오케스트레이터 (Orchestrator) | 메인 Claude Code 대화; 유일한 조율자. 파일을 직접 작성하지 않음. |
| 서브에이전트 (Subagent) | 오케스트레이터가 Agent 도구를 통해 스폰하는 격리된 에이전트 인스턴스. |
| 라우팅 스킬 (Routing Skill) | 사용자 의도를 올바른 전문가 에이전트로 매핑하는 스킬. `context: fork` 없이 메인 대화에서 실행됨. |
| Agent Teams | 피어 투 피어 에이전트 메시징을 가능하게 하는 Claude Code 실험적 기능 (R018). TeamCreate/SendMessage 활용. |
| 훅 (Hook) | hooks.json에서 Claude Code 라이프사이클 이벤트에 바인딩된 스크립트 (PreToolUse, PostToolUse 등). |
| 네이티브 자동 메모리 | 에이전트 프론트매터의 `memory:` 필드로 MEMORY.md를 매 세션 컨텍스트에 주입하는 기능. |
| 동적 생성 (Dynamic Creation) | 매칭되는 에이전트가 없을 때 mgr-creator가 자동으로 새 전문가를 생성하는 폴백 패턴. |
| Ecomode | 컨텍스트 사용량이 작업 유형별 임계값을 초과할 때 자동 활성화되는 압축 출력 모드. |
| context: fork | 대화를 보지 못하는 격리된 컨텍스트에서 스킬을 실행하는 SKILL.md 프론트매터 플래그. 라우팅·위임 스킬이 아니라 자체 완결형 스킬용이며 캡은 12. v2.0.52부터 쓰는 스킬은 없음. |
| R017 (Sauron) | 변경 내용과 무관하게 모든 푸시 직전에 필요한 5라운드 매니저 + 3라운드 심층 리뷰 검증 사이클. |
| R020 (완료 검증) | 작업 완료 선언 전 task-type-specific 기준을 검증하는 규칙. 거짓 완료 방지. |
| 컴파일레이션 메타포 | 에이전트 사양을 소스 코드로, 실행 세션을 컴파일된 런타임으로 취급하는 설계 철학. |
| Takeover | 기존 프로젝트의 `.claude/` 구성을 oh-my-customcode 사양으로 역컴파일하는 패턴. |
| Evaluator-Optimizer | 구현-평가-피드백 루프를 통한 반복적 품질 개선 패턴. |
| 시간 감쇠 (Temporal Decay) | 메모리 항목의 관련성이 시간 경과에 따라 감소하는 수명 주기 모델. |
| PostCompact 훅 | 컨텍스트 압축 후 발생하는 Claude Code 라이프사이클 이벤트 (v2.1.72+). v2.0.51부터 배선하지 않음: 이 이벤트에서는 prompt 훅이 실행되지 않으며, CLAUDE.md와 상시 규칙은 Claude Code가 스스로 다시 로드합니다. |
| eval-core | `packages/eval-core/` 독립형 패키지. SQLite 기반 훅 결과 원장 수집(원장 레코드에서 세션과 프로젝트 도출)으로 오프라인 평가를 지원. |
| Init 위자드 | 새 프로젝트에 `.claude/`를 구성하는 대화형 최초 설정 플로우 (`omcustom init`). |

---

## 13. 버전 히스토리

| 버전 | 주요 변경 사항 |
|------|--------------|
| v2.0.24–36 | v2.0.24: ontology-rag 제거 (R019 = Wiki-RAG 전용); v2.0.26: 기본 에이전트에 `maxTurns` 미설정 (R006); v2.0.32: push 게이트를 경로 무관으로 변경 — 모든 push는 깨끗한 커밋 트리에서 실행한 전체 `mgr-sauron:watch` PASS가 필요 (R017); v2.0.36: StrategicCompact 어드바이저리를 PreToolUse `additionalContext`로 전달 (#2053) |
| v1.1.64–74 | `/fsd` 8회 반복 자율 실행(세션 151): R010 "출처 인용 및 인접성 점검" 위임 규율, R017 묶음 버전-노트 (NNN) 문장 태그, R023 래퍼 스크립트 양성/음성 픽스처 짝, 훅 후속 수정(#1649 edit_hash 정규화, #1687 advisor 미접두 도구명), fsd 사전선언 아티팩트 카운트 수렴 게이트, CC v2.1.275/276 규칙 노트(#1693/#1694), R016/R020/R023 소비자-경로 열거 + 키/해시 설계 픽스처(#1691/#1696) |
| v1.1.61–63 | R007/R008 "announce text-block 부재" 근본원인 확정 — 도구 호출 전 산문이 `narration` 블록(text와 상호 배타)으로 직렬화될 수 있어 헤더/접두사 마커가 어디에도 남지 않음; R008이 이제 헤더/접두사를 text 블록에 요구. 훅 40개 전수 감사에서 선재 결함 발견(`secret-filter.sh`가 존재하지 않는 `tool_output`을 읽음 — 시크릿 미스캔). R011 `[hypothesis:]` 메모리 태그; R020 "통계적 상관 ≠ 코드 인과" |
| v1.1.58–60 | CC v2.1.257+부터 프로젝트 스코프 `permissions.defaultMode: bypassPermissions` 무시(user/managed 스코프 또는 `--permission-mode` 플래그 필요) 실측 — R010/R002 갱신; `stuck-detector.sh` 재수정 |
| v1.1.53–57 | `.claude/hooks/hooks.json`이 Claude Code에 로드된 적이 없었음을 발견 — 실제 로드 경로는 `settings.json`의 `hooks` 블록이며 신규 `src/core/hooks-settings.ts` + installer 배선으로 `hooks.json`에서 컴파일됨; Stop-훅 피드백-루프 근본 원인 제거(echo-escape → printf, SubagentStop 자기참조 데드락) |
| v1.1.50–52 | CC v2.1.234–251 호환성 노트; R016 Rule Clause Retirement 3조건 승격; `claude-md-reinject.sh` SessionStart 훅; 3파일 버전 범프 원자적 순서; 병렬 위임 크로스그룹 narration 금지; PostCompact 바이너리 dispatch 프로브 |
| v1.1.49 | `agora` 스킬(재추가) — 3개 봉인된 vendor-CLI 라벨에 걸쳐 로테이션 모델 심판이 판정하는 익명 다중 라운드 합의 리뷰 |
| v1.1.47–48 | CC v2.1.233 Todo/Task 도구 제거 반영(TaskCreate/Get/Update/List, TodoWrite가 현행 모델에서 부재); R018 Agent Teams 활성-판정 재정렬(`TeamCreate` 부재 확인) |
| v1.1.43–46 | `settings.json` 위생 정리: 무효 `Write(...)` 권한 규칙 제거, 일회성 Bash 권한 규칙 정리, `settings.local.json` untrack; R017/R020 게이트 하드닝; 의존성 범프 |
| v1.1.37–42 | 모델 지정을 3-tier 체계로 이관: Tier 1 CC-네이티브 alias, Tier 2 풀 모델 ID(프론트매터 전용), Tier 3 Agent-도구 `model` enum(4값) — 자체 발명 명칭(`sonnet5`, `opus48`) 은퇴 |
| v1.1.34–36 | CC v2.1.217/219 호환성 노트; R017 빌드-배선 회고 수정(#1531, #1533) |
| v1.1.30–33 | 의존성 범프(actions/setup-node, @anthropic-ai/sdk); 정기 유지보수 |
| v1.1.24–29 | R020 "CI 잡 성공 ≠ 실행됨"(docs-only path-filter fast-skip) 강화; R009 announce-execution 자가점검; `deploy-test.yml` Verdaccio 스모크 게이트 완전 활성화; 규칙 코퍼스 컨텍스트 비용 절감(#1473); stale 위키 페이지 71개 재동기화; CHANGELOG를 v1.1.14부터 GitHub Releases 자동 노트로 대체 폐기; R007 status-line-bracket-≠-agent-header 명확화 |
| v1.1.14–23 | 하네스 위생 정리 배치(#1472/#1476); R017 검증 비용 최적화 + canonical 단일소싱; 컨텍스트 비용 절감(#1473); CC v2.1.208–214 호환성 노트(R001/R002/R005/R006/R009/R010/R012/R018 전반 14행) |
| v1.1.5–13 | Fable 5 하네스-감사 수정 배치: 깨진 상호참조 복구, 에이전트 메모리 스코프 `project` → `local`(git-untracked) 이관, CC v2.1.200–207 호환성 노트, `/tmp/*.sh` 민감경로 우회 완전 은퇴 |
| v1.1.0–1.0.20 | Sonnet 5 모델-alias 호환성; freshness-audit 정리(폐기 패턴/모델 참조/카운트/네임스페이스 전수 점검); `grill-with-docs` 스킬; R017 "Pre-Branch Freshness Gate"; CC v2.1.193–196 호환성 노트 |
| v1.0.0–1.0.19 | **v1.0.0 안정성 마일스톤** — 180+회 반복 릴리즈 후 49 에이전트 / 117 스킬 / 23 규칙 안정 선언; patch-우선 버전 정책 채택(minor는 신규 사용자-대상 스킬/에이전트/커맨드용으로 예약); `semble-integration` 스킬; R010 source-hash 대상 명확화 |
| v0.179.0–0.182.0 | `/omcustom:fsd`(Full Self Driving) 씬-alias 스킬 — `/goal` + `/pipeline auto-dev` + `/homework`를 반복 자율 릴리즈 루프로 래핑; Claude Fable 5 모델 alias(`fable` → `claude-fable-5`); R023 "Safety-Signal Rule Authoring — Carve-Out Pre-Check"; R020 "Interrupt ≠ Prior-Request Cancellation" + R003 우선순위(Risky > Interrupt > Ambiguous > Clear) + R018 Gate Transparency를 Agent-Teams-활성 환경으로 범위 한정 |
| v0.156.0–v0.170.0 | 저장소 내부 `cc-release-monitor` GitHub Actions 워크플로우(폐기된 외부 Airflow DAG 대체); **claude-mem 및 agentmemory MCP 백엔드 영구 제거** — 네이티브 자동 메모리만 사용(v0.157.0, #1253 종료); `/homework` 스킬(`omcustom-feedback` 경유 세션 회고); `skill-extractor` 증거-게이트 Selection Discipline; R023 "Workflow Script Sanity Check"; R018/R009 announce-execution + gate-transparency 하드닝 |
| v0.145.0–v0.151.0 | `systematic-debugging` 스킬 확장(신규 phase 파일 4개); `session-reflection.sh` Stop 훅(백그라운드 R007/R008 위반 감지, #1190 Phase 1); R015/R020 하드닝 배치(#1188 — Honorific 회귀, Interrupt Priority Re-Ordering); R010/R017 강화 배치(#1217 — Diagnostic Hypothesis Verification, Test-Skip Is Not Completion, Structural Migration Verification); `guides/agent-teams/troubleshooting.md` |
| v0.130.0–v0.138.0 | CHANGELOG 역사적 백필(v0.36.0–v0.127.0); `/goal` 씬-래퍼 스킬; `/pipeline auto-dev` G3–G7 하드닝(closed-milestone 사전 점검, 라벨 표준화); `destructive-git-guard.sh` + `guides/git-safety/README.md`(#1146); R021 "Conversation Block" enforcement tier(`continueOnBlock`, CC v2.1.139+) |
| v0.125.0–v0.129.0 | Memory MCP 서버 기반 작업; `permissions.defaultMode` 설계; R007/R008 multi-turn 자가점검 + hard-enforcement 후보 플래깅 |
| v0.124.0 | R009/R018 단일 에이전트 거대 프롬프트 안티패턴 명문화; arch-documenter Input Constraints 3단계 임계치 (<5000 / 5000-8000 / >8000 토큰) |
| v0.123.0 | memory MCP 서버 (4 MCP 도구: memory.query/get/list_sources/stats) + skill profile loader (/profile) |
| v0.122.0 | 메모리 영속성 서비스; MemoryRecord 영속화 계층 |
| v0.121.0 | 메모리 집계 + 중복 제거 계층; 다중 어댑터 통합 |
| v0.120.0 | 메모리 통합 어댑터 (네이티브 메모리 어댑터 계층); MemoryRecord TypeScript 인터페이스 |
| v0.118.0 | init 자동 설정; context:fork 스킬 분할 (대형 SKILL.md → 핵심 + phases.md); 토큰 관측성 개선 |
| v0.116.2 | R010 Universal /tmp Script Bypass; .claude/ 경로 Bash/Write/Edit 모두 /tmp/*.sh 경유 필수 (민감 경로 처리) |
| v0.115.0 | LangChain harness/middleware 통합 가이드; 에이전트 평가 프레임워크 확장 |
| v0.79.0 | CC v2.1.89-v2.1.96 호환성; effort 기본값 변경 문서화; defer PreToolUse; disableSkillShellExecution; cc-release-collector CronJob; rule-deletion-guard 훅 |
| v0.80.0–v0.88.1 | 레지스트리 격리; omcustom update 자체 업데이트 + re-exec; 규칙 안전성 확장 (R020/R015/R011) |
| v0.89.0 | CC v2.1.97-v2.1.108 호환성; 프롬프트 캐싱 1h TTL 환경 변수; Skill 도구 내장 커맨드 검색; /recap 세션 컨텍스트; 호환성 테이블 확장 (v2.1.97-v2.1.108 14행) |
| v0.90.0 | CC v2.1.110 호환성; PushNotification 도구 (R002); /tui 풀스크린; /focus 커맨드; autoScrollEnabled; TRACEPARENT/TRACESTATE; Bash 최대 타임아웃 강제; Write 도구 IDE diff 피드백; --resume 스케줄 작업 부활; 호환성 테이블 확장 (v2.1.110 8행) |
| v0.99.1 | bypassPermissions enforcement + /idea 스킬 (#926, #930) |
| v0.99.0 | auto-dev 파이프라인 CI-mimic 로컬 검증 (#927) |
| v0.98.0 | OpenHarness 패턴 내재화 (#922); PreCompact 훅 (컴팩션 전 태스크 상태 직렬화); PostCompact 태스크 상태 복원; multi-provider-exec 가이드 (38번째 가이드); 가이드 카운트 38→39 |
| v0.97.1 | hada-scout v2.0 LLM pre-scout 필터링 (#912); 키워드 regex→haiku LLM pre-scoring; false positive 30-40%→5-10%; user-invocable; scope package→core |
| v0.97.0 | ouroboros PR #353 capability graph 패턴 통합; action-validator capability hints (safety/parallel/approval); reasoning-sandwich Opus 4.7 고려사항; R005 capability-aware tool scheduling; auto-dev 파이프라인 v2.0.0 |
| v0.96.0 | CC v2.1.113-v2.1.114 호환성; sandbox.network.deniedDomains; 서브에이전트 stall timeout; find -exec deny; R006 Note 6항목; 호환성 테이블 확장 (v2.1.113-v2.1.114 6행) |
| v0.95.0 | 규칙 컨텍스트 토큰 최적화 (#889); PostCompact R001/R002 보안 갭 수정; R006 Hook Event Types HTML 주석; 8개 규칙 HTML 주석 적용; CLAUDE.md 커맨드 테이블 간소화 |
| v0.94.0 | cc-release-monitor 워크플로우 및 infra/cc-release-collector 제거 (Airflow DAG 이관); geeknews-scout README 교차 참조 수정 |
| v0.93.0 | Airflow 3.1.8 에이전트/스킬/가이드 업데이트 (airflow.sdk 임포트, TaskFlow API, AIP-72/AIP-44, Asset이 Dataset 대체, dag.test()) |
| v0.92.0 | cc-token-saver 플러그인 통합 가이드 (37번째 가이드); harness-synthesizer 스킬 (106번째 스킬, AutoHarness 기반 verifier/filter/policy 생성); R012 외부 플러그인 상태줄 충돌 섹션; R013 Token Guardian 공존 섹션; action-validator Code Harness Integration 섹션 |
| v0.91.0 | CC v2.1.111-v2.1.112 호환성; xhigh effort 레벨 + Opus 4.7 모델 alias (R006); PowerShell 도구 (R002); /ultrareview 내장; /less-permission-prompts 내장; 읽기 전용 bash glob 권한 프롬프트 생략; 호환성 테이블 확장 (v2.1.111-v2.1.112 12행) |
| v0.62.5 | Playwright 접근성 E2E 테스트 (11개 테스트, axe-core 감사) |
| v0.62.4 | Graph 순환 키보드 탐색, aria-live 알림, 스킵 링크, focus-visible 스타일링 |
| v0.62.3 | Graph 키보드 접근성, 줌 반응형 레이블, 툴팁 경계 보정 |
| v0.62.0–v0.62.2 | D3 force-directed 의존성 그래프; CI lockfile-sync 게이트; R016 결함 대응 매트릭스; installer config.version 수정 |
| v0.61.0 | Permission Mode Guidance R006; CLI 자체 업데이트 체크 |
| v0.60.0–v0.60.1 | CC v2.1.83-85 호환; action-validator + peer-messaging 스킬; monitoring-setup Inspector |
| v0.59.0–v0.59.1 | HTML 주석 토큰 최적화 (CLAUDE.md 550→286줄, 10 rules); professor-triage Phase 5B 필수화 |
| v0.58.5–v0.58.6 | CI template-sync 검증; 테스트 스위트 확장; CLAUDE.md 중복 제거 48% 감소 |
| v0.58.4 | 문서 v0.58.4 동기화 |
| v0.58.3 | feedback-collector 수정, cost-cap-advisor TSV, updater.ts CRLF |
| v0.58.2 | RL/WL 리뉴얼 카운트다운 statusline 표시 |
| v0.58.1 | post-release-followup 스킬, auto-dev 워크플로우 7단계 |
| v0.58.0 | Impeccable AI 디자인 언어 (fe-design-expert, 가이드 4개) |
| v0.57.0 | `omcustom update --hard`, `/omcustom:auto-improve`, Epic #535 완결 |
| v0.56.0 | PostCompact R000 enforcement, workflow --list |
| v0.55.0 | Statusline WL 세그먼트, eraser 워크플로우 |
| v0.54.0 | ARCHITECTURE.md 전면 동기화, Eraser 다이어그램 |
| v0.53.1 | 자동 태깅 수정 (.npmrc git-tag-version=false); /omcustom:workflow 이름 변경; 커스텀 워크플로우 템플릿 |
| v0.53.0 | 대시보드 All Projects 제거; 프로젝트 상세 페이지; eval-core DB 연결; 사용자 피드백 통합 (#562) |
| v0.52.0 | feedback-collector 훅; 라우팅 미스 분석; /omcustom:improve-report; R018 스코프 제약 |
| v0.51.0–v0.51.2 | /scout 스킬; Agent Teams 최초 사용; R018 어드바이저 배치 감지; 대시보드 정리 |
| v0.50.0 | lockfile 기반 스마트 보호; systematic-debugging 스킬 |
| v0.49.0 | 워크플로우 엔진 (/omcustom:workflow); workflow-runner; auto-dev.yaml |
| v0.48.0–v0.48.5 | 20개 이슈 심층 수정 (Drizzle, group_concat, busy_timeout); /professor-triage; /release-plan; stale-todo-scanner; bypassPermissions 어드바이저리 |
| v0.47.0–v0.47.2 | 내장 Web UI 개선; 고아 서버 수정; 다운그레이드 방지; 버전 표시 통일 |
| v0.44.0–v0.46.1 | 사이드바/대시보드/평가; 자율 모드; 피드백 스킬; SDD; ambiguity-gate; CC v2.1.80 호환; 멀티 프로젝트 Web UI |
| v0.43.0 | 내장 Web UI (packages/serve SvelteKit) |
| v0.42.0–v0.42.3 | Mermaid 수정; jq 가드; Stop 훅; Dependabot; R021 시행 정책 |
| v0.39.0–v0.41.0 | Adversarial review; Rust CLI 컴포넌트 |
| v0.38.0 | PostCompact 훅; eval-core 패키지; init 위자드; context:fork 캡 상향; 훅 시스템 정리; 템플릿 완전 동기화; Claude Code v2.1.72–v2.1.76 호환성 |
| v0.37.0–v0.37.3 | 구조 최적화: 규칙/스킬 압축, 에이전트-스킬 와이어링, 훅 최적화, 도메인 게이팅 |
| v0.36.0–v0.36.1 | Harness Engineering (26개 이슈): R020, 보안 훅, 도구 축소, 프론트매터 확장, reasoning-sandwich, omcustom-takeover, 메모리 시간 감쇠, 에이전트 메트릭, 스킬 효과성; /omcustom-release-notes |
| v0.35.x | 비용 모니터링, pre-flight 가드, Agent Teams 호환성, episodic-memory 수정 |
| v0.34.0 | Evaluator-optimizer, 워크플로우 패턴, stuck-detector 하드 블록, pre-flight 가드 |
| v0.30.0–v0.33.x | deep-plan 스킬, structured-dev-cycle, 신뢰도 추적 메모리, 컨텍스트 예산, 드리프트 감지 |
