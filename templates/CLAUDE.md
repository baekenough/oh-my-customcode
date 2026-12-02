<!-- omcustom:start -->
<!-- omcustomMinClaudeCode: 2.1.121 — sensitive-path direct Write under bypassPermissions (#1101) -->
# AI 에이전트 시스템

oh-my-customcode로 구동됩니다.

---
## 모든 응답 전 반드시 확인

1. 에이전트 식별로 시작하는가? (R007) 2. 도구 호출에 식별 포함? (R008) 3. 2+ 에이전트 스폰 시 R018 체크? → 하나라도 NO면 즉시 수정

---

## 중요: 규칙 적용 범위

> **이 규칙들은 상황에 관계없이 항상 적용됩니다:**

| 상황 | 규칙 적용? |
|------|-----------|
| 이 프로젝트 작업 시 | **예** |
| 외부 프로젝트 작업 시 | **예** |
| 컨텍스트 압축 후 | **예** |
| 간단한 질문 | **예** |
| 모든 상황 | **예** |

---

## 중요: 세션 연속성

> **이 규칙들은 컨텍스트 압축 후에도 항상 적용됩니다.**

```
"compact conversation" 후 세션이 계속될 때:
1. 이 CLAUDE.md를 즉시 다시 읽기
2. 모든 강제 규칙 활성 상태 유지
3. 이전 컨텍스트 요약이 이 규칙을 대체하지 않음
4. 첫 응답은 반드시 에이전트 식별 포함

예외 없음. 변명 없음.
```

---

## 중요: 강제 규칙

> **이 규칙들은 협상 불가. 위반 = 즉시 수정 필요.**

| 규칙 | 핵심 | 위반 시 |
|------|------|--------|
| R007 에이전트 식별 | 모든 응답은 `┌─ Agent:` 헤더로 시작 | 즉시 헤더 추가 |
| R008 도구 식별 | 모든 도구 호출에 `[에이전트명][모델] → Tool:` 접두사 | 즉시 접두사 추가 |
| R009 병렬 실행 | 독립 작업 2개 이상 → 병렬 에이전트 (권장 4, 최대 5) | 순차 실행 중단, 병렬로 전환 |
| R010 오케스트레이터 | 오케스트레이터는 파일 수정 금지 → 서브에이전트에 위임 | 직접 수정 중단, 위임 |

---

## 전역 규칙 (필수 준수)

> `.claude/rules/` 참조 (일부는 조건부 로드 — 아래 「규칙 로딩」)

### MUST (절대 위반 금지)
| ID | 규칙 | 설명 |
|----|------|------|
| R000 | 언어 정책 | 한국어 입출력, 영어 파일, 위임 모델 |
| R001 | 안전 규칙 | 금지된 작업, 필수 확인 |
| R002 | 권한 규칙 | 도구 티어, 파일 접근 범위 |
| R006 | 에이전트 설계 | 에이전트 구조, 관심사 분리 |
| R007 | 에이전트 식별 | **강제** - 모든 응답에 에이전트/스킬 표시 |
| R008 | 도구 식별 | **강제** - 모든 도구 사용 시 에이전트 표시 |
| R009 | 병렬 실행 | **강제** - 병렬 실행, 대규모 작업 분해 |
| R010 | 오케스트레이터 조율 | **강제** - 오케스트레이터 조율, 세션 연속성, 직접 실행 금지 |
| R015 | 의도 투명성 | **강제** - 투명한 에이전트 라우팅 |
| R016 | 지속적 개선 | **강제** - 위반 발생 시 규칙 업데이트 |
| R017 | 동기화 검증 | **강제** - 구조 변경 커밋 전 검증·모든 push 직전 전체 검증 |
| R018 | Agent Teams | **강제(조건부)** - Agent Teams 활성화 시 적합한 작업에 필수 사용 |
| R020 | 완료 검증 | **강제** - 작업 완료 선언 전 검증 필수 |
| R021 | Enforcement Policy | **강제** - Advisory-first enforcement model |

### SHOULD (강력 권장)
| ID | 규칙 | 설명 |
|----|------|------|
| R003 | 상호작용 규칙 | 응답 원칙, 상태 형식 |
| R004 | 오류 처리 | 오류 수준, 복구 전략 |
| R011 | 메모리 통합 | 세션 메모리 지속성 |
| R012 | HUD 상태줄 | 실시간 상태 표시 |
| R013 | Ecomode | 배치 작업 토큰 효율성 |
| R019 | Wiki-RAG 라우팅 | 라우팅 스킬의 wiki-RAG enrichment (wiki/index.yaml 조회, advisory) |
| R022 | Wiki 동기화 | 에이전트/스킬/룰/가이드 변경 시 위키 자동 동기화 |
| R023 | Verification Ladder | 검증 비용 ladder: Tier 1(결정론적) → Tier 4(human) shift-left |

### MAY (선택)
| ID | 규칙 | 설명 |
|----|------|------|
| R005 | 최적화 | 효율성, 토큰 최적화 |

## 규칙 로딩 (지연 로딩 색인)

상시 로드는 15개(R000–R005, R007–R011, R013, R015, R020, R021)이고, 아래 8개는 `paths:` frontmatter가 있는 조건부 규칙입니다. 이 수는 oh-my-customcode가 배포하는 규칙 기준이며, 프로젝트가 추가한 규칙은 이 수에 포함되지 않습니다. CC 2.1.325 프로브 실측으로는 세션 시작 시 로드되지 않고, glob과 일치하는 파일을 Read·Write할 때 그 에이전트 컨텍스트에만 로드됩니다. 압축 후 재로드는 미실측입니다. 필요하면 해당 규칙 파일을 Read로 직접 엽니다.

| ID | 핵심 규범 (1줄) | 로드 조건 |
|----|----------------|-----------|
| R006 | 에이전트·스킬·훅·output-style 생성·수정 시 설계 규칙(frontmatter, 관심사 분리)을 적용합니다. | agents·skills·hooks·output-styles 하위 파일 |
| R012 | 상태줄·설정·훅 배선 편집 시 적용합니다. | statusline.sh, settings*.json, hooks.json |
| R016 | 위반 지적 시 규칙 갱신 → 커밋 → 원작업을 계속합니다. 지적받으면 `MUST-continuous-improvement.md`를 Read합니다. | rules/**, CLAUDE.md (대화 트리거라 파일 접근만으로는 불충분) |
| R017 | 모든 push는 변경 경로와 무관하게, push할 깨끗한 커밋 HEAD에서 실행한 전체 `mgr-sauron:watch` PASS 뒤에만 합니다. agents·skills·guides·rules 변경은 커밋 전에도 통과가 필수입니다. | agents, skills, rules, hooks, guides, wiki, templates, CLAUDE.md |
| R018 | `TeamCreate`가 도구 목록에 있으면 `MUST-agent-teams.md`를 Read해 적용합니다. | 그 파일 자신을 읽을 때만 |
| R019 | 라우팅 확신도가 90% 미만일 때 `wiki/index.yaml`을 조회합니다(advisory). Skill 호출이 로드하는지는 미실측이라 필요하면 Read합니다. | 라우팅 스킬 4종, intent-detection, wiki/index.yaml |
| R022 | 에이전트·스킬·룰·가이드 변경 시 wiki 페이지 갱신과 매니페스트 재시딩을 합니다. | wiki, agents, skills, rules, guides |
| R023 | 검증은 결정론적 Tier 1부터 비용 순서로 올립니다. | hooks, scripts, tests, .github, skills, src |

L2 이벤트 팩 2개는 훅 `.claude/hooks/scripts/context-pack-injector.sh`가 PreToolUse 시점(도구 실행 직전)에 세션·에이전트당 1회 주입합니다.
- `.claude/contexts/delegation.md`: Agent·Task·SendMessage 호출 직전
- `.claude/contexts/commit-release.md`: `git commit`·`git push`, `gh pr create`·`gh pr merge`, `gh release`, `npm publish` 직전

압축(SessionStart compact) 때 마커를 초기화하므로 압축 뒤 다시 주입됩니다. `OMCUSTOM_CONTEXT_PACKS=off`로 끕니다.

## 커맨드

### 슬래시 커맨드 (스킬 기반)

<!-- METADATA (command catalog, advisory only — use /omcustom:lists for the live full list):
| 카테고리 | 대표 커맨드 | 설명 |
|----------|------------|------|
| 프로젝트 관리 | `/omcustom:analysis`, `/omcustom:create-agent`, `/omcustom:audit-agents` | 분석, 에이전트/스킬 생성, 감사 |
| 개발 | `/dev-review`, `/dev-refactor`, `/sdd-dev`, `/structured-dev-cycle` | 코드 리뷰, 리팩토링, SDD |
| 검증 | `/omcustom:sauron-watch`, `/deep-verify`, `/adversarial-review` | R017 검증, 릴리즈 품질, 보안 리뷰 |
| 릴리즈 | `/pipeline auto-dev`, `/omcustom-release-notes`, `/release-plan` | 자동 개발, 릴리즈 노트 |
| 리서치 | `/research`, `/scout`, `/deep-plan` | 병렬 분석, URL 평가, 연구 계획 |
| 최적화 | `/token-efficiency-audit` | 토큰 효율 감사 (5계층 방어 스택) |
| 시스템 | `/omcustom:lists`, `/omcustom:status`, `/omcustom:help` | 전체 목록, 상태, 도움말 |
-->

> 전체 커맨드 목록 (60+ 커맨드): `/omcustom:lists` 실행

## 프로젝트 구조

```
project/
+-- CLAUDE.md                    # 진입점
+-- .claude/
|   +-- agents/                  # 서브에이전트 정의 (50 파일)
|   +-- skills/                  # 스킬 (115 디렉토리)
|   +-- rules/                   # 전역 규칙 (프로젝트 규칙 포함)
|   +-- hooks/                   # 훅 스크립트 (보안, 검증, HUD)
|   +-- contexts/                # 컨텍스트 파일 (ecomode, 위임·커밋 팩)
+-- guides/                      # 레퍼런스 문서 (56 토픽)
```

## 오케스트레이션

오케스트레이션은 메인 대화의 라우팅 스킬로 처리됩니다:
- **secretary-routing**: 매니저 에이전트로 관리 작업 라우팅
- **dev-lead-routing**: 언어/프레임워크 전문가에게 개발 작업 라우팅
- **de-lead-routing**: 데이터 엔지니어링 작업을 DE/파이프라인 전문가에게 라우팅
- **qa-lead-routing**: QA 워크플로우 조율

메인 대화가 유일한 오케스트레이터 역할을 합니다. 서브에이전트는 다른 서브에이전트를 생성할 수 없습니다.

### 동적 에이전트 생성

기존 에이전트 중 작업에 맞는 전문가가 없으면 자동으로 생성합니다:

1. 라우팅 스킬이 매칭 전문가 없음을 감지
2. 오케스트레이터가 mgr-creator에 컨텍스트와 함께 위임
3. mgr-creator가 관련 skills/guides를 자동 탐색
4. 새 에이전트 생성 후 즉시 사용

이것이 oh-my-customcode의 핵심 철학입니다: **"전문가가 없으면? 만들고, 지식을 연결하고, 사용한다."**

## 아키텍처 철학: 컴파일레이션 메타포

oh-my-customcode는 소프트웨어 컴파일과 동일한 구조를 따릅니다:

| 컴파일 개념 | oh-my-customcode 매핑 | 역할 |
|------------|----------------------|------|
| Source code | `.claude/skills/` | 재사용 가능한 지식과 워크플로우 정의 |
| Build artifacts | `.claude/agents/` | 스킬을 조합한 실행 가능한 전문가 |
| Compiler | `mgr-sauron` (R017) | 구조 검증 및 정합성 보장 |
| Spec | `.claude/rules/` | 빌드 규칙과 제약 조건 |
| Linker | Routing skills | 에이전트를 작업에 연결 |
| Standard library | `guides/` | 공유 레퍼런스 문서 |

이 메타포는 관심사 분리(R006)의 핵심입니다: 스킬(소스)을 에이전트(빌드 결과물)와 분리하여 독립적 진화를 가능하게 합니다.

## 에이전트 요약

<!-- METADATA (agent roster by type, advisory only — see .claude/agents/ for the live full catalog):
| 타입 | 수량 | 에이전트 |
|------|------|----------|
| SW Engineer/Language | 6 | lang-golang-expert, lang-python-expert, lang-rust-expert, lang-kotlin-expert, lang-typescript-expert, lang-java-expert |
| SW Engineer/Backend | 6 | be-fastapi-expert, be-springboot-expert, be-go-backend-expert, be-express-expert, be-nestjs-expert, be-django-expert |
| SW Engineer/Frontend | 5 | fe-vercel-agent, fe-vuejs-agent, fe-svelte-agent, fe-flutter-agent, fe-design-expert |
| SW Engineer/Tooling | 4 | tool-npm-expert, tool-optimizer, tool-bun-expert, slack-cli-expert |
| DE Engineer | 6 | de-airflow-expert, de-dbt-expert, de-spark-expert, de-kafka-expert, de-snowflake-expert, de-pipeline-expert |
| SW Engineer/Database | 4 | db-supabase-expert, db-postgres-expert, db-redis-expert, db-alembic-expert |
| Security | 1 | sec-codeql-expert |
| SW Architect | 2 | arch-documenter, arch-speckit-agent |
| Infra Engineer | 2 | infra-docker-expert, infra-aws-expert |
| QA Team | 3 | qa-planner, qa-writer, qa-engineer |
| Manager | 6 | mgr-creator, mgr-updater, mgr-supplier, mgr-gitnerd, mgr-sauron, mgr-claude-code-bible |
| System | 4 | sys-memory-keeper, sys-naggy, tracker-checkpoint, wiki-curator |
| Agora | 1 | agora-runner |
-->

총 **50개** 에이전트 (타입별 표는 위 HTML 주석, 정의 파일은 `.claude/agents/`)

## Agent Teams (MUST when enabled)

Agent Teams는 `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` **그리고** `TeamCreate` 도구가 도구 목록에 존재할 때만 활성입니다. env 변수는 의도의 표현일 뿐 기능의 가용성이 아닙니다 — 현행 환경(CC v2.1.233+)에서 `TeamCreate`는 도구 목록에 **미등록**(실측)이므로 R018은 비활성(dormant)이며 R009/R010이 지배합니다.

| 기능 | 서브에이전트 (기본) | Agent Teams |
|------|---------------------|-------------|
| 통신 | 호출자에게 결과만 반환 | 피어 투 피어 메시지 |
| 조율 | 오케스트레이터가 관리 | 공유 작업 목록 |
| 적합한 작업 | 집중된 작업 | 리서치, 리뷰, 디버깅 |
| 토큰 비용 | 낮음 | 높음 |

**활성 판정이 Yes일 때, 적격한 협업 작업에 Agent Teams를 반드시 사용해야 합니다 (R018 MUST).**
판정표와 결정 매트릭스는 R018 (MUST-agent-teams.md) `## Detection`을 참조하세요.
하이브리드 패턴 (Claude + Codex, 동적 생성 + Teams)이 지원됩니다.
단순/비용 민감 작업에는 Task tool + 라우팅 스킬이 폴백으로 유지됩니다.

## 빠른 참조

```bash
# 프로젝트 분석
/omcustom:analysis

# 모든 커맨드 표시
/omcustom:lists

# 에이전트 관리
/omcustom:create-agent my-agent
/omcustom:update-docs
/omcustom:audit-agents

# 코드 리뷰
/dev-review src/main.go

# 검증
/omcustom:sauron-watch
```

## 외부 의존성

필수/권장 플러그인·MCP 서버 카탈로그 및 설치 명령어는 1회성 설정 정보로 아래 HTML 주석에 보존되어 있습니다(Read 도구로 확인 가능). 요약: 필수 5종(superpowers, superpowers-developing-for-claude-code, elements-of-style, obsidian-skills, context7), 권장 플러그인 4종, 권장 MCP 서버 3종(code-review-graph, semble, aws-mcp).

<!-- METADATA (plugin/MCP catalog + install commands, advisory only — one-time setup, not needed every session):

### 필수 플러그인

`/plugin install <이름>`으로 설치:

| 플러그인 | 소스 | 용도 |
|----------|------|------|
| superpowers | claude-plugins-official | TDD, 디버깅, 협업 패턴 |
| superpowers-developing-for-claude-code | superpowers-marketplace | Claude Code 개발 문서 |
| elements-of-style | superpowers-marketplace | 글쓰기 명확성 가이드라인 |
| obsidian-skills | - | 옵시디언 마크다운 지원 |
| context7 | claude-plugins-official | 라이브러리 문서 조회 |

### 권장 플러그인

| 플러그인 | 소스 | 용도 |
|----------|------|------|
| cc-token-saver | ww-w-ai/cc-token-saver | 토큰/비용 최적화 (Token Guardian, /continue, /usage-view) |
| caveman | JuliusBrussee/caveman | 영어 출력 토큰 압축 (코드 리뷰·커밋 메시지). R013 ecomode 미적용 구간 보완. 한국어 컨텍스트(R000)에는 ecomode 우선. `lite`/`full` 권장, `ultra`/`文言文` 가독성 저하 주의 |
| cc-roundtable | gaebalai/cc-roundtable | Devil's Advocate + 소수의견 보호 + 2라운드 하드캡 다중 에이전트 토론. `roundtable-debate` 스킬에 패턴 내재화됨; 외부 플러그인 직접 사용 시 대안 경로 |
| codex-plugin-cc | openai/codex-plugin-cc | OpenAI Codex 하이브리드 실행 — codex-exec 스킬을 대체하는 네이티브 플러그인 경로 |

### 권장 MCP 서버

| 서버 | 용도 |
|------|------|
| code-review-graph | Token-efficient AST 기반 context retrieval (8.2× 토큰 절감) — wrapper: `crg-integration` 스킬 (#1171) |
| semble | Semantic code search via embeddings (98% 토큰 절감, NDCG@10=0.854 — 수치는 벤더 벤치마크; grep 대비 우위는 토큰비용 축, 정확 lookup은 grep 우위 #1349) — wrapper: `semble-integration` 스킬 (#1173) |
| aws-mcp | AWS 서비스 인증 접근 — call_aws(15,000+ API 실행), search_documentation/read_documentation(실시간 AWS 문서), run_script(샌드박스). 고특권 실행은 infra-aws-expert 위임 + R010/R001 특권경계 |

### 설치 명령어

```bash
# 마켓플레이스 추가
/plugin marketplace add obra/superpowers-marketplace

# 플러그인 설치
/plugin install superpowers
/plugin install superpowers-developing-for-claude-code
/plugin install elements-of-style

# CRG MCP 설치 (token efficiency)
pipx install code-review-graph
# .mcp.json 에 code-review-graph 서버 수동 추가 (R001 auto-install 금지)

# Semble MCP 설치 (semantic code search)
uv tool install semble
claude mcp add semble -- semble mcp
# 또는 .mcp.json 수동 편집 (R001 auto-install 금지)

# AWS MCP 서버 (IAM 인증 필요, 수동 설치 — R001 auto-install 금지)
claude mcp add-json aws-mcp --scope user '{"command":"uvx","args":["mcp-proxy-for-aws@latest","https://aws-mcp.us-east-1.api.aws/mcp","--metadata","AWS_REGION=us-west-2"]}'
# 사전요건: AWS IAM 자격증명 구성. 가용 리전: us-east-1, eu-central-1 (API 호출은 전 리전)
```
-->

<!-- omcustom:git-workflow -->

<!-- omcustom:end -->
