<!-- omcustom:start -->
<!-- omcustomMinClaudeCode: 2.1.121 — sensitive-path direct Write under bypassPermissions (#1101) -->
# AI 에이전트 시스템

oh-my-customcode로 구동됩니다.

---
## 모든 응답 전 반드시 확인

에이전트 헤더(R007)·도구 접두사(R008)·병렬 실행(R009)·위임(R010: 오케스트레이터 파일 수정 금지)은 협상 불가이며, 위반은 즉시 수정합니다. 외부 프로젝트와 간단한 질문을 포함한 모든 상황에 적용됩니다. 압축 뒤에는 이 CLAUDE.md를 다시 읽고 첫 응답부터 헤더를 붙이며, 이전 컨텍스트 요약은 이 규칙을 대체하지 않습니다.

---

## 전역 규칙 (필수 준수)와 규칙 로딩

규칙은 `.claude/rules/`에 있고 파일명 접두사(MUST·SHOULD·MAY)가 강도입니다. 상시 로드는 14개(R000–R005, R007–R011, R013, R015, R020)이고, 아래 9개는 `paths:` frontmatter가 있는 조건부 규칙입니다(oh-my-customcode 배포분 기준이며 프로젝트가 추가한 규칙은 세지 않습니다). 조건부 규칙은 세션 시작 시 로드되지 않고, glob과 일치하는 파일을 Read·Write할 때 그 에이전트 컨텍스트에만 로드됩니다(CC 2.1.325 실측). 압축 뒤에는 다시 로드되지 않을 수 있으므로, 필요하면 해당 규칙 파일을 다시 Read합니다.

| ID | 핵심 규범 (1줄) | 로드 조건 |
|----|----------------|-----------|
| R006 | 에이전트·스킬·훅·output-style 생성·수정 시 설계 규칙(frontmatter, 관심사 분리)을 적용합니다. | agents·skills·hooks·output-styles 하위 파일 |
| R012 | 상태줄·설정·훅 배선 편집 시 적용합니다. | statusline.sh, settings*.json, hooks.json |
| R016 | 위반 지적 시 규칙 갱신 → 커밋 → 원작업을 계속합니다. 지적받으면 `MUST-continuous-improvement.md`를 Read합니다. | rules/**, CLAUDE.md (대화 트리거라 파일 접근만으로는 불충분) |
| R017 | 모든 push는 변경 경로와 무관하게, push할 깨끗한 커밋 HEAD에서 실행한 전체 `mgr-sauron:watch` PASS 뒤에만 합니다. agents·skills·guides·rules 변경은 커밋 전에도 통과가 필수입니다. | agents, skills, rules, hooks, guides, wiki, templates, CLAUDE.md |
| R018 | `TeamCreate`가 도구 목록에 있으면 `MUST-agent-teams.md`를 Read합니다. `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`까지 충족할 때만 활성이며, 그때 적격 작업에 필수입니다. 아니면 R009/R010을 따릅니다. | 그 파일 자신을 읽을 때만 |
| R019 | 라우팅 확신도가 90% 미만일 때 `wiki/index.yaml`을 조회합니다(advisory). Skill 호출이 로드하는지는 미실측이라 필요하면 Read합니다. | 라우팅 스킬 4종, intent-detection, wiki/index.yaml |
| R021 | 규칙 강제는 advisory가 기본이며 훅 경고는 실행을 막지 않습니다. `hooks.json`을 고치면 `bun run sync:hooks`로 settings를 재생성합니다. 차단 훅 승격에는 위반율 실측·사용자 승인·롤백 계획이 필요합니다. | `.claude/hooks/**`와 `.claude/settings.json`(각각 `templates/` 사본 포함), `.claude/settings.local.json` |
| R022 | 에이전트·스킬·룰·가이드 변경 시 wiki 페이지 갱신과 매니페스트 재시딩을 합니다. | wiki, agents, skills, rules, guides |
| R023 | 검증은 결정론적 Tier 1부터 비용 순서로 올립니다. | hooks, scripts, tests, .github, skills, src |

이벤트 팩 2개는 훅 `context-pack-injector.sh`가 도구 실행 직전(PreToolUse)에 세션·에이전트당 1회 주입하며, 압축 뒤 다시 주입됩니다. `OMCUSTOM_CONTEXT_PACKS=off`로 끕니다.
- `.claude/contexts/delegation.md`: Agent·Task·SendMessage 호출
- `.claude/contexts/commit-release.md`: `git commit`·`git push`, `gh pr create`·`gh pr merge`, `gh release`, `npm publish`

## 커맨드

<!-- METADATA (command catalog, advisory only — use /omcustom:lists for the live full list):
| 카테고리 | 대표 커맨드 | 설명 |
|----------|------------|------|
| 프로젝트 관리 | `/omcustom:analysis`, `/omcustom:create-agent`, `/omcustom:update-docs`, `/omcustom:audit-agents` | 분석, 에이전트/스킬 생성, 감사 |
| 개발 | `/dev-review`, `/dev-refactor`, `/sdd-dev`, `/structured-dev-cycle` | 코드 리뷰, 리팩토링, SDD |
| 검증 | `/omcustom:sauron-watch`, `/deep-verify`, `/adversarial-review` | R017 검증, 릴리즈 품질, 보안 리뷰 |
| 릴리즈 | `/pipeline auto-dev`, `/omcustom-release-notes`, `/release-plan` | 자동 개발, 릴리즈 노트 |
| 리서치 | `/research`, `/scout`, `/deep-plan` | 병렬 분석, URL 평가, 연구 계획 |
| 최적화 | `/token-efficiency-audit` | 토큰 효율 감사 (5계층 방어 스택) |
| 시스템 | `/omcustom:lists`, `/omcustom:status`, `/omcustom:help` | 전체 목록, 상태, 도움말 |
-->

전체 커맨드 목록(60개 이상)은 `/omcustom:lists`로 봅니다.

## 프로젝트 구조

```
.claude/agents/    # 서브에이전트 정의 (49 파일)
.claude/skills/    # 스킬 (115 디렉토리)
.claude/rules/     # 규칙, hooks/ 훅, contexts/ 컨텍스트 팩
guides/            # 레퍼런스 문서 (56 토픽)
```

## 오케스트레이션

유일한 오케스트레이터인 메인 대화가 라우팅 스킬(secretary·dev-lead·de-lead·qa-lead-routing)로 위임하고, 맞는 전문가가 없으면 mgr-creator로 생성합니다(R010). 스킬(소스)과 에이전트(빌드 결과물)는 분리합니다(R006).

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
-->

## 외부 의존성

필수 플러그인 5종, 권장 플러그인·MCP 서버와 설치 명령어는 아래 HTML 주석에 있습니다(Read로 확인).

<!-- METADATA (plugin/MCP catalog + install commands, advisory only — one-time setup, not needed every session):

### 필수 플러그인

`/plugin install <이름>`으로 설치:

| 플러그인 | 소스 | 용도 |
|----------|------|------|
| superpowers | claude-plugins-official | TDD, 디버깅, 협업 패턴 |
| superpowers-developing-for-claude-code | superpowers-marketplace | Claude Code 개발 문서 |
| elements-of-style | superpowers-marketplace | 글쓰기 명확성 가이드라인 |
| obsidian | obsidianmd/obsidian-skills | 옵시디언 마크다운 지원 |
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
/plugin marketplace add obsidianmd/obsidian-skills

# 플러그인 설치
/plugin install superpowers
/plugin install superpowers-developing-for-claude-code
/plugin install elements-of-style
/plugin install obsidian@obsidian-skills
/plugin install context7

# CRG MCP 설치 (token efficiency)
pipx install code-review-graph
# .mcp.json 에 code-review-graph 서버 수동 추가 (R001 auto-install 금지)

# Semble MCP 설치 (semantic code search, uv 필요)
claude mcp add semble -s user -- uvx --from "semble[mcp]" semble
# 또는 .mcp.json 수동 편집 (R001 auto-install 금지)
# 독립 CLI를 쓸 때만: uv tool install semble

# AWS MCP 서버 (IAM 인증 필요, 수동 설치 — R001 auto-install 금지)
claude mcp add-json aws-mcp --scope user '{"command":"uvx","args":["mcp-proxy-for-aws@latest","https://aws-mcp.us-east-1.api.aws/mcp","--metadata","AWS_REGION=us-west-2"]}'
# 사전요건: AWS IAM 자격증명 구성. 가용 리전: us-east-1, eu-central-1 (API 호출은 전 리전)
```
-->

<!-- omcustom:git-workflow -->

<!-- omcustom:end -->
