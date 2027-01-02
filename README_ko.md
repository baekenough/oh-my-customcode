<div align="center">
  <img src="assets/banner.webp" alt="oh-my-customcode banner" width="800" />
</div>

# oh-my-customcode

> **AI 에이전트 스택. 설정이 아닌 컴파일.**

[![npm version](https://img.shields.io/npm/v/oh-my-customcode.svg)](https://www.npmjs.com/package/oh-my-customcode)
[![License: PolyForm NC 1.0.0](https://img.shields.io/badge/License-PolyForm%20Noncommercial%201.0.0-blue.svg)](https://polyformproject.org/licenses/noncommercial/1.0.0/)
[![CI](https://github.com/baekenough/oh-my-customcode/actions/workflows/ci.yml/badge.svg)](https://github.com/baekenough/oh-my-customcode/actions/workflows/ci.yml)
[![Security Audit](https://github.com/baekenough/oh-my-customcode/actions/workflows/security-audit.yml/badge.svg)](https://github.com/baekenough/oh-my-customcode/actions/workflows/security-audit.yml)

**[English Documentation](./README.md)**

49개 에이전트. 96개 스킬. 23개 규칙. 명령어 하나.

```bash
npm install -g oh-my-customcode && cd your-project && omcustom init
```

---

## 철학

oh-my-customcode는 두 가지 아이디어 위에 세워졌습니다.

**1. 에이전트 시스템은 설정하는 게 아니라 컴파일한다.**

| 컴파일 개념 | oh-my-customcode |
|------------|-----------------|
| 소스코드 | `.claude/skills/` — 재사용 가능한 지식과 워크플로우 |
| 빌드 결과물 | `.claude/agents/` — 스킬을 조합한 실행 가능한 전문가 |
| 컴파일러 | `mgr-sauron` (R017) — 구조 검증과 정합성 보장 |
| 스펙 | `.claude/rules/` — 제약 조건과 빌드 규칙 |
| 링커 | Routing skills — 에이전트를 작업에 연결 |
| 표준 라이브러리 | `guides/` — 공유 레퍼런스 문서 |

스킬이 소스이고, 에이전트가 빌드 결과물이며, Sauron이 빌드를 검증합니다. 이 분리 덕분에 스킬은 에이전트와 독립적으로 진화하고, 에이전트는 갱신된 스킬로 언제든 재컴파일할 수 있습니다.

<p align="center">
  <img src="assets/diagrams/05-compilation-metaphor.svg" alt="Compilation Metaphor" width="700" />
</p>

**2. 안 되면 되게 한다.**

작업에 맞는 전문가가 없을 때, oh-my-customcode는 실패하지 않습니다. 만듭니다.

```
사용자: "이 Terraform 모듈을 리뷰해줘"
  → 라우팅: terraform 전문가 없음
  → mgr-creator가 탐색: infra-aws-expert 스킬 + docker-best-practices 가이드
  → 생성: infra-terraform-expert.md
  → 즉시 리뷰 실행
  → 에이전트는 이후 재사용을 위해 영속 저장
```

이것은 폴백이 아닙니다. 설계입니다. 시스템은 부족한 전문성을 빌드 문제로 취급합니다 — 적합한 스킬을 찾고, 새 에이전트를 컴파일하고, 실행합니다.

---

## 동작 방식

### 오케스트레이션

메인 대화가 싱글톤 오케스트레이터입니다 (R010). 파일을 직접 작성하지 않습니다. 모든 작업은 라우팅 스킬과 Agent 도구를 통해 전문 서브에이전트에, `herdr-delegate`를 통해 herdr 자식(herdr 터미널의 에이전트)에 위임합니다.

```
사용자 (자연어)
  → 라우팅 스킬 (의도 감지, 신뢰도 산출)
    → 전문 에이전트 (격리 실행)
      → 오케스트레이터에 결과 반환
        → 사용자에게 응답
```

4개의 라우팅 스킬이 전체 도메인을 커버합니다:

<p align="center">
  <img src="assets/diagrams/01-system-architecture.svg" alt="System Architecture" width="700" />
</p>

| 라우팅 스킬 | 라우팅 대상 |
|------------|-----------|
| secretary-routing | 매니저 에이전트 (mgr-*), 시스템 에이전트 (sys-*) |
| dev-lead-routing | 언어, 백엔드, 프론트엔드, 툴링, DB, 인프라, 아키텍처 에이전트 |
| de-lead-routing | 데이터 엔지니어링 에이전트 (de-*) |
| qa-lead-routing | QA 팀 (qa-planner, qa-writer, qa-engineer) |

### 모델 선택

각 에이전트는 작업에 최적화된 모델로 실행됩니다:

| 모델 | 사용 시점 | 예시 |
|------|---------|------|
| `opus` | 복잡한 추론, 아키텍처 | 설계 리뷰, 리서치 종합 |
| `sonnet` | 구현, 일반 작업 | 코드 생성, 에이전트 생성 |
| `haiku` | 빠른 검증, 검색 | 파일 검색, 카운트 확인 |

Reasoning sandwich 패턴이 이를 공식화합니다: opus로 사전 분석, sonnet으로 구현, haiku로 사후 검증.

### 병렬 실행

독립 작업은 병렬로 실행됩니다 (R009). 메시지당 기본 4개 동시 에이전트:

```
Agent(lang-golang-expert):sonnet  ┐
Agent(lang-python-expert):sonnet  ├─ 하나의 메시지에서 동시 스폰
Agent(qa-engineer):sonnet         │
Agent(arch-documenter):haiku      ┘
```

소프트 기본값은 동시 에이전트 4개, 하드 캡은 5개입니다. Agent Teams(공유 작업 목록, 피어 메시징)를 사용할 수 있다면 단순 병렬 에이전트 대신 사용되지만, Claude Code가 `TeamCreate` 도구를 노출해야 하며 현재 기본 설치에는 이 도구가 존재하지 않습니다. 그전까지는 위의 oh-my-customcode 표준 Agent 도구 병렬 모델이 실제로 실행되는 방식입니다.

---

### 에이전트 (49개)

| 카테고리 | 수 | 에이전트 |
|---------|-----|---------|
| 언어 | 6 | lang-golang, lang-python, lang-rust, lang-kotlin, lang-typescript, lang-java |
| 백엔드 | 6 | be-fastapi, be-springboot, be-go-backend, be-express, be-nestjs, be-django |
| 프론트엔드 | 5 | fe-vercel, fe-vuejs, fe-svelte, fe-flutter, fe-design |
| 데이터 엔지니어링 | 6 | de-airflow, de-dbt, de-spark, de-kafka, de-snowflake, de-pipeline |
| 데이터베이스 | 4 | db-supabase, db-postgres, db-redis, db-alembic |
| 툴링 | 4 | tool-npm, tool-optimizer, tool-bun, slack-cli |
| 아키텍처 | 2 | arch-documenter, arch-speckit |
| 인프라 | 2 | infra-docker, infra-aws |
| QA | 3 | qa-planner, qa-writer, qa-engineer |
| 보안 | 1 | sec-codeql |
| 매니저 | 6 | mgr-creator, mgr-updater, mgr-supplier, mgr-gitnerd, mgr-sauron, mgr-claude-code-bible |
| 시스템 | 4 | sys-memory-keeper, sys-naggy, tracker-checkpoint, wiki-curator |

각 에이전트는 YAML 프론트매터에 도구, 모델, 메모리 스코프, 한계를 선언합니다. 에이전트 유형별 도구 예산이 정확도를 위해 강제됩니다.

---

### 스킬 (96개)

| 카테고리 | 수 | 포함 |
|---------|-----|------|
| 베스트 프랙티스 | 19 | airflow, alembic, aws, dbt, django, docker, fastapi, flutter, go, go-backend, java, kafka, python, rust, snowflake, spark, springboot, supabase-postgres, typescript (각각 `<name>-best-practices`) |
| 라우팅 | 4 | secretary-routing, dev-lead-routing, de-lead-routing, qa-lead-routing |
| 워크플로우 | 12 | structured-dev-cycle, deep-plan, research, evaluator-optimizer, pipeline, result-aggregation, fsd, goal, sdd-dev, sdd, roundtable-debate, herdr-delegate (herdr 안의 Codex/agy/claude-code 터미널에 독립 작업을 위임하며, `OMCUSTOM_HERDR_ORCHESTRATION=off`로 끕니다) |
| 개발 | 8 | dev-review, dev-refactor, analysis, create-agent, intent-detection, web-design-guidelines, omcustom-takeover, skill-extractor |
| 운영 | 16 | update-docs, audit-agents, sauron-watch, fix-refs, omcustom-release-notes, update-external, lists, status, homework, omcustom-feedback, post-release-followup, professor-triage, release-plan, adaptive-harness, agent-eval-framework, claude-code-bible |
| 품질 & 가드레일 | 4 | ambiguity-gate, deep-verify, stuck-recovery, systematic-debugging |
| 지식 & 탐색 | 5 | wiki, wiki-rag, crg-integration, semble-integration, skills-sh-search |
| 제품 & 디자인 | 5 | idea, grill-with-docs, product-strategy, design-shotgun, impeccable-design |
| 패키지 | 14 | npm-publish, npm-version, npm-audit, monitoring-setup, token-efficiency-audit, claude-native, hada-scout, scout, omcustom-auto-improve, omcustom-improve-report, omcustom-web, profile, archify-integration, stack-diagram-integration — 두 다이어그램 스킬은 얇은 래퍼이며, 이들이 연결하는 외부 도구의 설치는 사용자가 직접 실행하고 oh-my-customcode는 설치하지 않습니다 |
| 최적화 | 2 | optimize-analyze, optimize-bundle |
| 보안 | 2 | adversarial-review, cve-triage |
| 옮긴 이름 | 5 | help, optimize-report, harness-eval, instinct-extractor, sec-agentshield-wrapper — 새 명령만 알려 주는 짧은 안내이며, 이후 릴리즈에서 없어집니다 |

스킬은 3-tier scope 시스템을 사용합니다: `core` (범용), `harness` (에이전트/스킬 관리), `package` (위 패키지 스킬 14개와 옮긴 이름 5개이며, 아직 없는 프로젝트에는 설치되지 않습니다).

v2.0.52에서 스킬 24개를 통합하거나 제거했습니다. 옛 이름마다 그 기능을 지금 어디에서 찾는지는 [바뀐 이름 표](docs/reference/skills.md)(영어)에 있습니다.

200K 컨텍스트 창을 쓰고 계십니까? [200K 창에서의 스킬 설명](docs/skill-budget/200k-window.md)(영어)을 참고하십시오.

---

## 커맨드

모든 커맨드는 Claude Code 대화 내에서 호출합니다.

### 개발

| 커맨드 | 기능 |
|--------|------|
| `/dev-review` | 베스트 프랙티스 기반 코드 리뷰 |
| `/dev-refactor` | 구조와 패턴 개선 리팩토링 |
| `/structured-dev-cycle` | 6단계 개발: plan → verify → implement → verify → compound → done |
| `/deep-plan` | 연구 검증 기반 계획 수립 |
| `/research` | 10-team 병렬 분석 및 교차 검증 |
| `/sdd-dev` | Spec-Driven Development 워크플로우 |
| `/ambiguity-gate` | 사전 라우팅 모호성 분석 |
| `/adversarial-review` | 공격자 관점 보안 코드 리뷰 |
| `/pipeline` | YAML 파이프라인 실행 |
| `/pipeline resume [name]` | 마지막 실패 지점부터 중단된 파이프라인 재개 |
| `/pipeline status [name]` | 파이프라인 상태 조회 (아무것도 바꾸지 않음) |
| `/omcustom:fsd` | Full Self Driving — 자율 릴리즈 루프: 적격 이슈가 남지 않을 때까지 `/pipeline auto-dev`(이슈 → 구현 → 검증 → 릴리즈)와 `/homework`(회고 감사)를 반복 실행 |
| `/homework` | 현재 세션에 대한 회고 감사 — 프로세스 공백을 피드백/이슈로 표면화 |

### 에이전트 관리

| 커맨드 | 기능 |
|--------|------|
| `/omcustom:analysis` | 프로젝트 분석, 에이전트·스킬 자동 구성 |
| `/omcustom:create-agent` | 새 에이전트 생성 |
| `/omcustom-takeover` | 기존 에이전트/스킬에서 canonical spec 추출 |
| `/omcustom:audit-agents` | 에이전트 의존성 감사 |
| `/omcustom:update-docs` | 프로젝트 구조와 문서 동기화 |
| `/omcustom:sauron-watch` | 전체 구조 검증 (5+3 라운드) |
| `/omcustom-feedback` | 피드백을 GitHub 이슈로 등록 |

### Web UI

| 커맨드 | 기능 |
|--------|------|
| `/omcustom:web` | 내장 Web UI 제어 (start, stop, status, open). 새 프로젝트에는 설치되지 않음 |

### 패키지 & 릴리즈

| 커맨드 | 기능 |
|--------|------|
| `/omcustom:npm-publish` | npm 배포 |
| `/omcustom:npm-version` | 시맨틱 버전 관리 |
| `/omcustom:npm-audit` | 의존성 보안 감사 |
| `/omcustom-release-notes` | git 히스토리 기반 릴리즈 노트 생성 |

### 메모리 & 시스템

| 커맨드 | 기능 |
|--------|------|
| `/omcustom:monitoring-setup` | OTel 모니터링 토글 |
| `/omcustom:lists` | 전체 커맨드 표시, `--help <커맨드>`로 커맨드 하나의 도움말 표시 |
| `/omcustom:status` | 시스템 상태 확인 |

---

### 규칙 (23개)

| 우선순위 | 수 | 목적 |
|---------|-----|------|
| **MUST** | 14 | 안전, 권한, 에이전트 설계, 식별, 오케스트레이션, 검증, 완료 검증, 집행 정책 |
| **SHOULD** | 8 | 상호작용, 오류 처리, 메모리, HUD, ecomode, Wiki-RAG 라우팅, 위키 동기화, 검증 사다리 |
| **MAY** | 1 | 최적화 |

핵심 규칙: R010 (오케스트레이터는 파일을 직접 쓰지 않음), R009 (병렬 실행 의무), R017 (푸시 전 sauron 검증), R020 (완료 선언 전 검증 의무), R021 (어드바이저리 우선 집행 — 대부분의 규칙은 프롬프트 기반이며 하드 블록되지 않음), R016 (지속적 개선 — 위반은 규칙을 갱신시키고, 낡은 조항은 무한히 누적되는 대신 HTML 주석으로 은퇴함), R023 (검증 사다리 — 가장 저렴한 검사부터: 결정론적 훅/린터 → 저비용 모델 리뷰 → 고비용 모델 리뷰 → 사람).

R018 (Agent Teams)은 조건부입니다: `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`이 설정되어 있고 동시에 `TeamCreate` 도구가 도구 목록에 존재할 때만 효력을 갖습니다. 현재 기본 Claude Code 설치에서는 `TeamCreate`가 등록되어 있지 않으므로 R018은 비활성 상태이며, 그 대신 R009/R010(표준 Agent 도구 병렬 실행 모델)이 적용됩니다.

---

### 가이드 (56개)

베스트 프랙티스, 아키텍처 결정, 통합 패턴을 다루는 레퍼런스 문서입니다. 프로젝트 루트의 `guides/`에 위치하며, 에이전트 설계부터 CI/CD, 관측성까지 다양한 주제를 다룹니다.

---

## 보안

oh-my-customcode는 보안, 드리프트 감지, 규칙 강화를 다루는 36개의 라이프사이클 훅 스크립트를 제공하며, 훅 등록은 총 41건입니다. 몇 가지 예시:

| 훅 | 트리거 | 동작 |
|----|--------|------|
| secret-filter | Bash, Read, Grep 출력 | AWS 키, API 토큰, 개인 키, bearer 토큰 감지 |
| audit-log | Edit, Write, Bash, Agent | `~/.claude/audit.jsonl`에 append-only JSONL 기록. 기본으로 꺼짐, `OMCUSTOM_AUDIT_LOG=1`(또는 `on`)로 켬 |
| schema-validator | Write, Edit, Bash 입력 | 도구 입력 검증, 위험 패턴 플래그 |
| session-env-check | SessionStart (startup, resume, clear, fork) | Claude Code 버전을 확인하고 Agent Teams 상태를 기록합니다 |
| claude-md-reinject | SessionStart (compact 재진입 시에만) | 압축 후 저장된 작업 상태의 복원 안내. CLAUDE.md 재주입은 Claude Code가 스스로 다시 로드하므로 기본으로 꺼짐, `OMCUSTOM_CLAUDEMD_REINJECT=1`(또는 `on`)로 켬 |
| stuck-detector | PostToolUse (Edit, Write, Bash, Task, Agent) | 같은 작업(같은 편집, 같은 도구와 대상)이 연달아 반복되면 하드 블록(exit 2). 편집이나 도구가 단순히 반복되는 것에는 아무 말도 하지 않습니다 |
| repeated-failure-advisor | PostToolUseFailure (Edit, Write, Bash) | 최근 실패 10건 안에서 같은 호출이 같은 오류로 3번 실패하면 모델에 한 번 알립니다. 차단하지 않습니다 |
| r007-r008-drift-advisor | UserPromptSubmit, PostToolUse | 직전 턴이 필수 에이전트/도구 식별 헤더를 포함했는지 확인하는 어드바이저리 체크 |
| herdr-idle-advisor | PreToolUse (Agent, Task), herdr 안에서만 | 서브에이전트 스폰 전에 같은 디렉토리의 유휴 Codex/agy/claude-code 터미널을 알려 주는 어드바이저리이며, `OMCUSTOM_HERDR_ORCHESTRATION=off`로 끕니다 |
| herdr-finished-children-advisor | PreToolUse (Agent, Task), herdr 안에서만 | mgr-gitnerd에 commit/push를 위임하기 전에, 이 세션이 띄운 herdr 자식 중 턴을 마치고도 열려 있는 것을 알려 주는 어드바이저리입니다. 아무것도 닫지 않으며, `OMCUSTOM_HERDR_ORCHESTRATION=off`로 끕니다 |

omcustom이 herdr 안에서 Codex나 Antigravity(agy) 자식을 띄우면 그 프로그램의 폴더 신뢰 창에 자동으로 답합니다. 세션이 직접 고른 폴더이므로 사람이 키를 누를 필요가 없으며, 프로그램은 그 폴더(Codex는 저장소 전체)를 계속 신뢰합니다. 로그인·업데이트·명령 실행 창에는 답하지 않고, `/`와 홈 폴더는 자동으로 신뢰하지 않습니다. 화면이 정확히 그 창인지 omcustom이 확신할 수 없으면 아무 키도 누르지 않고 사람에게 맡깁니다(자세한 내용: herdr-delegate `SKILL.md`의 "Known limits of the automatic trust answer"). 끄려면 `OMCUSTOM_HERDR_TRUST=0`을 설정하십시오.

대부분의 훅은 어드바이저리(exit 0)입니다 — 경고만 하고 절대 차단하지 않습니다. 소수의 하드 블록 훅(예: `stage-blocker`, `rule-deletion-guard`)은 도구 호출 자체를 거부합니다(exit 2). 세 번째 그룹인 `stuck-detector`, `context-budget-advisor`는 `continueOnBlock`이 설정된 PostToolUse 훅으로 실행됩니다. 임계값에 도달하면 exit 2로 종료하지만 도구 호출은 이미 실행된 뒤이므로, 사유가 대화로 피드백되고 세션은 계속됩니다. oh-my-customcode 자체의 거버넌스 규칙(`.claude/rules/`)은 **어드바이저리 우선 집행 모델**을 따릅니다: 프롬프트 기반 가이드가 기본이며, 규칙이 차단 훅으로 승격되는 것은 반복적으로 관측된 위반이 있을 때뿐입니다. 규칙은 은퇴하기도 합니다 — 이미 수정된 플랫폼 버그에 묶인 조항이나 두 마이너 릴리즈 동안 발동되지 않은 조항은 무한히 누적되는 대신 HTML 주석으로 감싸집니다(소스 파일을 통해 여전히 읽을 수 있지만 에이전트의 컨텍스트에는 보이지 않음).

훅의 소스 오브 트루스는 `.claude/hooks/hooks.json`입니다. `omcustom init`은 이를 `src/core/hooks-settings.ts`를 통해 `.claude/settings.local.json`의 `hooks` 블록으로 병합하며, 이 파일은 Claude Code가 실제로 로드하는 settings 파일 중 하나입니다. 이 저장소가 자체적으로 추적하는 `.claude/settings.json`(및 `templates/` 미러)은 `sync:hooks` 생성기가 별도로 생성합니다. 훅 명령은 `bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/<path>"` 형태로 고정되어 있으므로, 세션의 작업 디렉터리가 하위 디렉터리로 이동해도 훅이 계속 동작합니다. 기여자는 settings의 `hooks` 블록을 직접 수정하지 말고, `hooks.json`을 수정한 뒤 `bun run sync:hooks`(`bun run build` 마지막에도 실행됨)로 재생성해야 합니다. 기존 설치본은 별도 조치가 필요 없습니다. `omcustom update`(전체 또는 hooks 컴포넌트)와 기존 설치본 위에서 실행하는 `omcustom init`(자동으로 백업합니다)이 `.claude/settings.local.json`의 이전 상대 경로 훅 명령을 자동으로 마이그레이션하며, 사용자 정의 훅은 건드리지 않습니다. `omcustom update`(전체 또는 hooks 컴포넌트)와 `omcustom doctor --fix`는 `hooks.json`의 훅 중 프로젝트 settings 파일 어디에도 등록되지 않은 훅을 `.claude/settings.local.json`에 등록합니다. `update`, `init`, `doctor --fix`는 omcustom이 은퇴시킨 훅을 제거하고 이전 버전이 등록한 훅을 교체하되 수정하지 않은 것만 대상으로 합니다(세션 비용 상한 훅은 항상 제거). 직접 수정한 훅과 사용자의 훅은 남고, 출력에 모든 변경의 이름이 나옵니다. 스크립트가 없는 훅은 등록하지 않으며, 명령이 그 스크립트 이름을 알려 줍니다. `preferences.autoRegisterHooks`가 `false`이면 등록과 교체를 하지 않으며, 후속이 없는 은퇴 훅은 그래도 제거합니다. 이 설정은 `.omcustomrc.json`에 둡니다. 기존 `.claude/settings.local.json`에 대해 `omcustom init`을 다시 실행하면 훅을 교체하지 않고 병합합니다. omcustom 소유 훅 그룹은 갱신되고, 사용자 고유의 훅 그룹, 사용자 전용 훅 이벤트, 그 밖의 모든 settings 키는 보존됩니다(선행 BOM은 유지되며, 훅 병합 단계는 2칸 들여쓰기로 파일을 쓰고 항상 끝 개행으로 마무리하며, 기존 설치본 위에서 `init`이 복원된 파일의 이전 상대 경로 훅 명령을 다시 고정할 때는 명령이 하나라도 바뀐 경우에만 다시 쓰고 파일 고유의 BOM과 끝 개행 관례를 유지합니다). 기존 파일을 JSON 객체로 파싱할 수 없으면 바이트 단위로 그대로 두며, `init`은 훅이 설치되지 않았다는 경고를 출력합니다.

---

## CLI

```bash
omcustom init                  # 인터랙티브 설정 마법사 (언어, 프레임워크, 팀 모드)
omcustom init --lang ko        # 한국어로 초기화
omcustom init --from-snapshot ./team-snapshot  # 사전 구성된 팀 스냅샷에서 설치
omcustom init --no-agent-teams # Agent Teams env 플래그를 기록하지 않음
omcustom sync                  # .claude/ 상태와 lockfile 간 드리프트 감지
omcustom sync --check          # 변경 없이 드리프트 확인
omcustom sync --export ./team-snapshot  # 현재 상태를 팀 스냅샷으로 내보내기
omcustom update                # 최신 버전 업데이트
omcustom update --yes          # 잔존 파일을 묻지 않고 업데이트 (orphan retirement)
omcustom list                  # 컴포넌트 목록
omcustom doctor                # 설치 상태 검사
omcustom doctor --fix          # 문제 자동 수정
omcustom security              # 보안 이슈 스캔
omcustom projects              # 관리 프로젝트 목록 및 버전 상태
omcustom update --all          # 등록된 모든 설치를 확인하고, 차이가 있는 곳에만 씁니다
omcustom web start             # 내장 Web UI 시작 (oh-my-customcode 소스 저장소에서만 동작)
omcustom web stop              # Web UI 중지
```

- **Agent Teams 플래그**: 기본적으로 `init`은 프로젝트 `.claude/settings.json`에 `env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS = "1"`을 기록합니다. 다른 키와 env 항목은 유지되며, 해당 키의 기존 값은 절대 덮어쓰지 않습니다. 파일이 JSON 객체가 아니면 `init`은 파일 이름을 알리고 첫 변경 전에 중단합니다. `--no-agent-teams`는 아무것도 기록하지 않으며, `--from-snapshot`에는 적용되지 않습니다(팀의 settings를 그대로 복사). 이는 기본값이 `false`인 `.omcustomrc.json`의 `teamMode`와 별개입니다. 이 변수는 의도만 표현합니다. Agent Teams는 사용 중인 Claude Code 버전이 Agent Teams 도구를 제공할 때만 동작합니다.
- **init 배너와 자체 업데이트**: init 배너에 CLI 버전(`oh-my-customcode vX.Y.Z`)이 표시됩니다. `omcustom init`과 `omcustom update`는 작업을 시작하기 전에 항상 npm에서 최신 CLI를 확인합니다. 매번 새로 조회하며(24시간 캐시 없음), 프롬프트 없이 TTY와 비TTY에서 동일하게 동작합니다. 더 새로운 버전이 있으면 `npm install -g oh-my-customcode@<latest>`를 실행하고 설치된 바이너리의 버전을 확인한 뒤, `OMCUSTOM_SKIP_SELF_UPDATE=true`를 설정해 같은 명령을 다시 실행합니다. 종료 코드는 자식 프로세스의 것입니다. 새 버전을 `--version`으로 실행해 기대한 버전이 보고될 때만 다시 실행하며, 그렇지 않으면 다시 실행하지 않고 `npm install -g oh-my-customcode@latest`를 언급하는 안내를 한 줄 출력한 뒤 현재 버전으로 계속 진행합니다. npx로 실행한 경우에는 전역 설치 대신 확인된 버전(`npx -y oh-my-customcode@<version>`)으로 다시 실행합니다. 실행 중인 CLI가 `npm root -g` 아래에 있지 않으면(pnpm/bun/volta로 설치했거나 bunx/pnpm dlx로 실행한 경우) 설치하지 않고 설치한 도구로 업데이트하라는 안내를 한 줄 출력합니다(npm 명령이 아니라 `--skip-self`를 언급합니다). 조회, 설치 또는 재실행이 실패하면 `npm install -g oh-my-customcode@latest`와 `--skip-self`를 언급하는 안내를 한 줄 출력하고 계속 진행합니다(치명적 오류가 아닙니다). 비어 있지 않은 `CI`, `GITHUB_ACTIONS`, `TF_BUILD` 중 값이 `false`/`0`이 아닌 것이 있으면(`CI=1`, `CI=True`도 해당하며 `CI=false`/`CI=0`은 CI가 아닙니다), 또는 `OMCUSTOM_SKIP_SELF_UPDATE=true`, 전역 `--skip-version-check`, `--skip-self`(`init`과 `update` 모두에서 사용 가능)인 경우에는 자체 업데이트를 건너뜁니다. `update --dry-run`도 자체 업데이트를 건너뛰며 그 사실을 알립니다.
- **백업(`--backup`)**: 백업은 `.claude`를 `claude/`로, `CLAUDE.md`를 `CLAUDE.md.backup`으로 저장하므로 백업의 최상위 `.claude`와 `CLAUDE.md`는 더 이상 활성 Claude Code 설정으로 로드되지 않습니다. 백업(`--backup` 사본과 `retired/` 폴더 모두) 안의 모든 깊이에 있는 `CLAUDE.md`, `CLAUDE.local.md`, `AGENTS.md`에는 대소문자를 구분하지 않고 `.backup` 접미사가 붙습니다. `--backup` 사본에서는 같은 폴더에 그 이름이 이미 있으면 아무것도 덮어쓰지 않고 `.backup-1`, `.backup-2`, …로 저장하며, `retired/`에서는 이름이 충돌하면 해당 이동이 실패하고 원본은 제자리에 남으며 경고가 출력됩니다. 복원할 때는 충돌하지 않은 파일에 한해 접미사 전체를 제거하십시오. CLI는 복원용 이름 변경(`CLAUDE.md.backup -> CLAUDE.md`, `claude -> .claude`)을 출력하며 중첩된 `*.md.backup` 파일도 안내합니다. 충돌한 `--backup` 파일(`.backup-1` 등으로 저장된 파일)은 안내가 각각 `<path>.backup-N -> <path>`로 명시하며, 바로 옆의 기존 `.backup` 파일은 사용자의 것이므로 그대로 남는다고 알려줍니다. `update` 백업은 `.omcustom-backup-<timestamp>/`, `init` 백업은 `.claude-backup-<timestamp>/`를 사용합니다. 이러한 디렉터리가 git 작업 트리 안에 있고 무시되지 않으면, `init`/`update`가 `# oh-my-customcode backups`와 `.omcustom-backup-*/`(init 백업은 `.claude-backup-*/`도)를 `.gitignore`에 추가하며, 파일이 없으면 생성합니다. 백업 디렉터리가 무시되는지는 git 자체(`git check-ignore`)가 판단하므로 `.gitignore`, `.git/info/exclude`, 전역 excludes 파일의 `!` 부정 규칙이 존중됩니다. 접두사(`.omcustom-backup-`, `.claude-backup-`)마다 따로 판단하며, git이 답하지 못하면 `.gitignore` 텍스트를 대신 검사합니다. 여러 번 실행해도 결과는 같고 `--dry-run`에서는 아무것도 기록하지 않습니다. CRLF `.gitignore`는 CRLF를 유지하며, 마지막 줄바꿈이 없으면 같은 줄바꿈 형식으로 추가합니다.
- **`update` 뒤에 남는 것**: 실패 없이 끝난 실행은 마지막에 백업 폴더에서 oh-my-customcode가 배포했거나 생성했다고 확인한 내용을 지우고, 남는 것이 없으면 폴더도 없앱니다. 사본은 oh-my-customcode가 배포하지도 생성하지도 않은 것이 들어 있을 때만 남으며, 확인할 수 없는 것도 남깁니다. 따라서 직접 수정한 파일이 교체되거나 옮겨졌을 때, 실행이 실패하거나 끊겼을 때, `--backup`을 썼을 때, 직접 만든 항목이 있는 규칙 색인이나 `.mcp.json`처럼 확인하지 못한 파일이 있을 때 폴더가 남습니다. 수정하지 않은 폐기 파일은 사본이 남지 않으므로 이전 npm 버전에서 가져오십시오. 이전 실행의 폴더는 지우지 않으며 직접 수정한 내용이 들어 있을 수 있습니다. [확인하는 방법](docs/guide/commands.md#folders-of-earlier-runs)(영어)을 보십시오. 마지막에 폴더를 없애는 경우에도 `.gitignore`에 줄이 추가될 수 있습니다. 전체 경우는 [The backup folder after update](docs/guide/commands.md#the-backup-folder-after-update)(영어)에 있습니다.
- **스킬 범위**: `update`는 `init`과 같은 범위 규칙을 따릅니다. package 범위 스킬 14개(`archify-integration`, `claude-native`, `hada-scout`, `monitoring-setup`, `npm-audit`, `npm-publish`, `npm-version`, `omcustom-auto-improve`, `omcustom-improve-report`, `omcustom-web`, `profile`, `scout`, `stack-diagram-integration`, `token-efficiency-audit`)와 옮긴 이름의 안내 5개는 아직 없는 프로젝트에 설치되지 않으며, 이미 설치된 스킬은 유지되고 계속 업데이트됩니다. 설치된 `CLAUDE.md`에는 `.claude/skills` 아래에서 `SKILL.md` 파일이 있는 폴더 수를 표시합니다. 숨김 폴더는 제외하고 사용자가 만든 스킬과 심볼릭 링크로 연결한 스킬 폴더도 셉니다. 수가 틀렸다는 이유만으로는 업데이트를 시작하지 않습니다. 다른 변경으로 전체 업데이트를 실행하면 `CLAUDE.md`를 보존하도록 지정한 경우를 제외하고 다시 계산합니다. 기존 설치본 위에서 실행하는 `init`은 보존된 파일을 복원한 뒤 다시 계산합니다. 이 수를 갱신하지 못해도 설치는 경고와 함께 성공합니다.
- **ontology-rag 제거 (v2.0.24)**: ontology-rag를 완전히 제거했습니다. Python 패키지, ontology-rag MCP 서버와 `.mcp.json` 항목, `.claude/ontology/` 그래프 데이터, `.venv`를 만들고 ontology-rag를 설치하던 `init` 단계, update 시 재설치 단계가 모두 없어집니다. R019는 이제 Wiki-RAG enrichment만 다룹니다(라우팅 신뢰도가 90% 미만이면 라우팅 스킬이 `wiki/index.yaml`을 조회하며, advisory입니다). 이유: 이 저장소 자체의 개발 세션 트랜스크립트 5,055건(서브에이전트 포함, 사용자 텔레메트리 아님; 2026-06-21 ~ 2026-11-11)에서 ontology-rag MCP 호출이 0건이었고, 실제 프로브에서 라우팅 질의 4건 중 2건만 정답이었습니다. 새 설치(`omcustom init`)는 더 이상 `.venv`, `.mcp.json`, `.claude/ontology`를 만들지 않습니다. 기존 프로젝트에서는 전체 `omcustom update`(`--rules` 같은 부분 update 제외)가 다음을 수행합니다: 배포본 `.claude/ontology/**` 파일은 아래 "잔존 파일"에 설명된 것과 같은 경로로 퇴역 처리되므로, 이전 lockfile이 같은 hash로 소유하고 수정되지 않은 파일만 폐기합니다(`.omcustom-backup-<timestamp>/retired/claude/ontology/`를 거치며, 수정되지 않은 것은 성공한 실행의 끝에 지웁니다). 대화형 터미널에서는 update가 먼저 확인을 요청합니다(기본 답은 아니오이므로 파일이 유지되고 다음 update에서 다시 묻습니다). 유지되는 파일과 omcustom이 배포한 적 없는 파일(예: `.claude/ontology/.cache/`)은 제자리에 남으며, update가 `.claude/ontology`가 아직 남아 있고 더 이상 사용되지 않으니 직접 삭제해도 된다고 출력합니다. `.mcp.json` 항목 제거는 이 확인 질문을 거치지 않고 전체 update마다 실행되며, `ontology-rag` 항목은 omcustom이 기록한 형태(`.venv/bin/python` 또는 `python`으로 `-m ontology_rag.mcp_server` 실행)와 정확히 일치할 때만 제거되며, 원본 파일은 `.omcustom-backup-<timestamp>/retired/mcp.json`에 백업되고, 다른 서버는 유지되며, omcustom이 안전하게 다시 쓸 수 없는 항목(직접 수정, preserve 설정 적용, 심볼릭 링크, 읽을 수 없음)은 유지되고 보고됩니다. `.venv`는 삭제하지 않으며 ontology-rag가 들어 있으면 update가 한 줄 안내를 출력합니다. `--dry-run`은 제거 대상을 보고하고 아무것도 쓰지 않습니다.
- **잔존 파일**: `omcustom update`는 이전 버전에서 남은 파일을 다음 조건을 모두 만족할 때만 폐기합니다: 경로가 `templates/retired-template-paths.json`(oh-my-customcode가 과거에 배포한 파일)에 있고, 내용이 배포된 버전과 일치하며, 이전 lockfile이 같은 hash로 해당 파일을 소유하고(lockfile 기록이 전혀 없으면 내용만으로 판단합니다), 어떤 settings 파일도 부르지 않으며, 경로가 preserve 설정에 없어야 합니다. 그렇지 않으면 파일은 유지됩니다. 폐기된 스킬이나 가이드 토픽은 폴더 전체가 폐기되거나 남습니다. 사용자의 내용이 있는 잔존 파일은 사용자 파일로 나열하고, settings 파일이 부르거나 소유권을 증명할 수 없는 파일은 경고와 함께 유지하며, settings 파일이나 훅이 부르는 파일 중 하나라도 읽을 수 없으면 모든 잔존 파일을 유지합니다. omcustom이 배포한 그대로의 훅에서는 훅이 실행하는 스크립트만 호출로 봅니다. 사용자의 훅이나 수정한 훅에서는 모든 단어를 봅니다. 따라서 그 훅에 이름이 적힌 파일은 읽고, 그 파일에 이름이 적힌 것도 남깁니다. `update`, `update --dry-run`, `doctor`는 settings 파일과 거기서 이어지는 파일의 이름을 알려 줍니다. preserve 설정이나 customization manifest의 `modifiedFiles`에 포함된 파일, 그리고 확인 질문에서 거절한 파일은 조용히 유지되며, `update`가 개수를 한 줄로 출력합니다. `templates/deprecated-files.json`에 나열된 파일도 내용이 배포된 버전과 일치하면 같은 방식으로 처리합니다. customization manifest를 읽을 수 없으면 모든 잔존 파일을 경고와 함께 유지합니다. 파일은 먼저 그 실행의 백업 폴더로 옮기고, 수정하지 않은 것은 끝에 거기서 지웁니다(위 "`update` 뒤에 남는 것" 참조). `--dry-run`은 실제 실행이 폐기할 대상을 나열합니다(preserve된 항목, 없는 항목, 안전하지 않은 위치의 항목은 제외). 한 번의 update 실행은 첫 이동 시 만들어지는 프로젝트 루트의 백업 폴더 하나 `.omcustom-backup-<timestamp>/retired/`를 사용하며, 이동은 기존 파일을 덮어쓰지 않고 실패하면 원본을 유지합니다. 이미 최신인 프로젝트라도 여러 프로젝트가 등록되어 있을 때 해당 프로젝트 디렉터리에서 `omcustom update`를 실행하면 이 정리가 수행됩니다. 폴더 안에서 맨 앞의 `.claude/` 폴더는 `claude/`로 저장되므로 Claude Code가 백업된 스킬이나 에이전트를 로드하지 않습니다. 폴더에 남아 있는 파일을 복원하려면 같은 경로로 다시 옮기십시오(백업의 `claude/`는 `.claude/`를 뜻하며 CLAUDE.md / CLAUDE.local.md / AGENTS.md는 `.backup` 접미사를 제거합니다. CLI 안내도 같은 내용입니다). 복원한 파일은 더 이상 oh-my-customcode가 설치한 파일로 추적되지 않으므로 업데이트할 때마다, 그리고 `omcustom doctor`에서 이름이 표시됩니다. 계속 사용하려면 `.omcustomrc.json`의 `preserveFiles`에 해당 경로를 추가하십시오. 그러면 업데이트가 조용히 유지합니다. 아래 확인 질문에 아니오로 답하고 다시 묻지 않게 하면서 파일을 유지하려는 경우에도 같은 곳에 경로를 추가하십시오. 같은 실행에서 `--backup`도 사용하면 파일은 해당 실행의 백업 폴더 안 `retired/`로 이동됩니다. 사용하지 않은 경우(예: 업데이트할 구성 요소가 없을 때) 백업 폴더에는 `retired/`만 들어 있습니다. `--dry-run`은 폐기 대상을 나열하며 아무것도 생성하지 않고, 이동으로 비게 된 디렉터리는 삭제됩니다. 대화형 터미널에서는 `omcustom update`가 파일을 나열하고 제거할지 확인을 요청합니다. 기본 답은 아니오이므로 파일은 유지되며 다음 업데이트에서 다시 묻습니다. `--yes`, `--all`, 비대화형 실행(TTY 없음), CI에서는 묻지 않고 폐기합니다. `--dry-run`은 묻지 않습니다. `.omcustom-backup-*` 폴더는 `.gitignore`에 자동으로 추가됩니다(위 백업 항목 참조).
- **Orphans 검사**: `omcustom doctor`는 이러한 잔존 파일을 나열하고, 각 파일마다 `omcustom update`가 폐기하는지 직접 처리해야 하는지(lockfile 미소유, preserve 지정, 수정됨)를 알려줍니다. lockfile은 템플릿 파일과 이미 소유하던 retired 파일을 기록하지만, 소유한 적 없는 잔존 파일(예: 이전 설치 위에 init을 다시 실행해 남은 파일)은 기록하지 않으므로, "lockfile OK"만으로는 잔존 파일이 없다는 증거가 되지 않습니다.
- **규칙 색인(`.claude/rules/index.yaml`)**: `omcustom update`는 템플릿 색인을 덮어쓰지 않고 사용자 색인과 병합하므로, 프로젝트가 추가한 규칙 항목은 유지됩니다. 색인이 읽기 전용이거나 심볼릭 링크이면 update는 색인을 그대로 두고 경고를 출력하며, 나머지 규칙 파일은 계속 업데이트됩니다. 병합하면 내용이 유실되거나, 색인을 지난 업데이트 이후 직접 편집했거나, lockfile에 기록이 없는 경우, update는 먼저 이전 색인을 그 실행의 백업 폴더 `.omcustom-backup-<timestamp>/retired/claude/rules/index.yaml`에 저장한 뒤 병합한 색인을 씁니다. 백업을 쓸 수 없으면 색인은 그대로 유지됩니다. 배포한 색인과 같은 사본은 성공한 실행의 끝에 지우고, 그 밖의 사본은 남깁니다. 직접 터미널에서 삭제하거나 `cp`로 복원하십시오(예: `cp .omcustom-backup-<timestamp>/retired/claude/rules/index.yaml .claude/rules/index.yaml`).

### 문제 해결: `init`이 구버전을 설치하는 경우

매우 오래된 CLI(예: 0.148.0, 또는 1.0.16보다 오래된 버전)는 1.x 이상 릴리스를 감지하지 못하고 이번 변경을 넘어 스스로 업데이트할 수도 없으므로, `omcustom init`이 조용히 구버전을 설치합니다. `npm install -g oh-my-customcode@latest`를 한 번 실행하십시오. 이번 릴리스부터는 `init`과 `update`가 스스로 최신 상태를 유지합니다. 그런 다음 `omcustom --version`으로 확인하십시오. 버전이 바뀌지 않으면 PATH의 `omcustom`이 다른 npm prefix에서 온 것입니다. `which -a omcustom`과 `npm prefix -g`를 비교하십시오.

---

## 프로젝트 구조

```
your-project/
├── CLAUDE.md                   # 진입점
├── .claude/
│   ├── agents/                 # 49개 에이전트 정의
│   ├── skills/                 # 96개 스킬 모듈
│   ├── rules/                  # 23개 거버넌스 규칙 (R000-R023)
│   ├── hooks/                  # 36개 라이프사이클 훅 스크립트 (hooks.json이 소스; settings.json으로 컴파일됨)
│   ├── schemas/                # 도구 입력 검증 스키마
│   ├── specs/                  # 추출된 canonical spec
│   └── contexts/               # 5개 공유 컨텍스트 파일
└── guides/                     # 56개 레퍼런스 문서
```

---

## 외부 도구 통합

v1.1.107부터 프로젝트 RTK 통합을 퇴역합니다. 공개 `/rtk-exec` 스킬, 자동 설치, doctor 연결 및 RTK 훅을 제거하며 머신에 별도로 설치한 RTK 바이너리는 유지합니다. `omcustom update`는 선택한 구성 요소와 관계없이 실행할 때마다 남은 파일을 `.omcustom-backup-<timestamp>/retired/`를 거쳐 폐기합니다. 성공한 실행의 끝에 배포본 그대로인 파일은 거기서 지우고, 수정한 파일은 남깁니다. 대상은 `.claude/skills/rtk-exec/` 디렉터리 전체와 `.claude/hooks/scripts/rtk-intercept.sh`이며, 직접 고친 파일도 옮깁니다. 2.0.52 이전 버전은 백업 없이 삭제했습니다. preserve 설정(`preserveFiles`, customization manifest, 사용자 정의 구성 요소)에 있거나, settings 파일이 아직 부르거나, settings 파일이나 훅이 부르는 파일을 읽을 수 없으면 둘 다 남겨 두고 이유를 출력합니다. 옮기기 전에 `.claude/settings.json`과 `.claude/settings.local.json`에서 프로젝트 RTK 스크립트만 실행하는 훅을 이벤트나 matcher와 관계없이 제거하고 다른 설정은 모두 유지합니다. 프로젝트 스크립트를 다른 것(다른 명령, 인자, 파이프, 환경 변수 할당)과 함께 실행하는 훅은 유지하며, 실행할 때마다 이벤트, 스크립트 경로, settings 파일을 알려 줍니다. 명령 내용은 표시하지 않습니다. 다른 위치의 `rtk-intercept.sh`만 실행하는 훅은 유지되며, 파일이 변경된 실행에서 한 번 안내합니다. 심볼릭 링크는 링크 자체를 옮기고 링크가 가리키는 대상은 건드리지 않습니다. `--dry-run`은 옮길 대상을 나열합니다. 다른 도구는 선택입니다:

| 도구 | 용도 | 설치 | 상태 |
|------|------|------|------|
| [Codex CLI](https://github.com/openai/codex) | OpenAI Codex 하이브리드 워크플로우 | `npm i -g @openai/codex` | 선택 |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | Google Gemini 하이브리드 워크플로우 | `npm i -g @google/gemini-cli` | 선택 |

설치된 도구는 세션 시작 시 **자동 감지**되며 관련 기능이 활성화됩니다. 미설치 시 모든 명령어는 Claude 네이티브 대안으로 자연스럽게 폴백됩니다.

렌더링 다이어그램은 외부 도구용 얇은 래퍼 스킬 2개를 사용합니다. 설치는 사용자가 직접 실행하며 oh-my-customcode는 설치하지 않습니다(각 SKILL.md의 "Install (user runs — never automated)" 참조):

| 스킬 | 외부 도구 | 용도 |
|------|----------|------|
| `archify-integration` | [archify](https://github.com/tt-a1i/archify) (SKILL.md에 버전 고정) | 렌더링 다이어그램(아키텍처, 워크플로우, 시퀀스, 데이터 흐름, ERD, 상태, 타임라인)을 독립 실행형 인터랙티브 HTML로 만드는 기본 도구 |
| `stack-diagram-integration` | [stack-diagram](https://github.com/caru-ini/stack-diagram) (SKILL.md에 버전 고정) | 공식 벤더 로고가 들어간 기술 스택, 인프라, 서비스 토폴로지 다이어그램(HTML/PNG 또는 편집 가능한 draw.io 파일) |

Mermaid와 PlantUML 다이어그램은 `arch-documenter` 에이전트가 계속 담당합니다.

---

## 개발

```bash
bun install          # 의존성 설치
bun run dev          # 개발 모드
bun test             # 테스트 실행
bun run build        # 프로덕션 빌드
```

요구사항: Node.js >= 22.13.0, Claude Code CLI (Claude Code v2.1.346 기준으로 개발했으며, 이는 이 릴리즈를 준비할 때 설치되어 있던 CLI입니다).

릴리즈는 2단계 자동화로 이루어집니다: 머지된 `release/vX.Y.Z` PR이 `auto-tag.yml`을 트리거해 git 태그를 생성하고, 그 태그 푸시가 다시 `release.yml`을 트리거해 빌드·검증·npm 배포를 수행합니다. 이 프로젝트 자체의 기여자 지식 베이스 — 에이전트, 스킬, 규칙, 워크플로우를 다루는 저장소 내 `wiki/` 디렉토리 — 는 모든 PR에서 source-hash 매니페스트와 대조하여 CI로 검증되므로, 위키 페이지가 그것이 설명하는 코드로부터 조용히 drift될 수 없습니다.

---

## 후원

oh-my-customcode가 시간을 아껴드렸거나 방향이 마음에 드신다면, 개발을 후원해 주세요:

[![GitHub Sponsors](https://img.shields.io/badge/Sponsor-GitHub-ea4aaa?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/baekenough)

여러분의 후원이 컴파일러를 계속 돌아가게 합니다. ☕

---

## 라이선스

이 프로젝트는 **[PolyForm Noncommercial License 1.0.0](LICENSE)** 라이선스를 따릅니다.

**비상업적** 목적(개인 프로젝트, 연구, 교육, 비영리/정부 용도)에 한해 자유롭게 **사용·수정·배포**할 수 있습니다. 본 라이선스에서 **상업적 이용은 허용되지 않습니다**.

상업용 라이선스가 필요하시면 이슈를 열거나 작성자에게 문의해 주세요.

---

<p align="center">
  <strong>전문가가 없으면? 만들고, 지식을 연결하고, 실행한다.</strong>
</p>

<p align="center">
  Made with care by <a href="https://github.com/baekenough">baekenough</a>
</p>
