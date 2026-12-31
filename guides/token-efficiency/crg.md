# CRG (code-review-graph) 통합 가이드

> **출처**: [tirth8205/code-review-graph](https://github.com/tirth8205/code-review-graph)
> **관련 이슈**: #1171 (scout:integrate)
> **wrapper 스킬**: `.claude/skills/crg-integration/SKILL.md`

## CRG 개요

code-review-graph(CRG)는 Python 기반 MCP(Model Context Protocol) 서버로, 코드베이스를 AST(Abstract Syntax Tree) 기반 지식 그래프로 변환하여 token-efficient한 컨텍스트 검색을 제공한다.

### 핵심 특성

| 항목 | 값 |
|------|-----|
| 구현 | Python MCP server |
| 전체 도구 수 | 30개([공식 도구 목록](https://github.com/tirth8205/code-review-graph/blob/main/docs/COMMANDS.md#all-30-tools), 2026-12-31 확인) |
| oh-my-customcode 노출 | 4개 (crg-integration 스킬) |
| 토큰 절감 벤치마크 | **8.2×** (AST 검색이 적합한 작업 기준) |
| Precision | 0.38 (recall-우선 튜닝 결과) |
| MRR | 0.35 |

### R013 Ecomode 정합성

CRG의 8.2× 토큰 절감은 R013 ecomode의 목표와 직접 정합한다. ecomode가 context 사용량 ≥ 80%에서 자동 활성화될 때, CRG 호출로 추가 파일 읽기 비용을 대폭 줄일 수 있다.

## ⚠️ Recall과 Precision — 검색 결과의 누락 가능성

> **CRG는 누락을 줄이도록 조정됐지만, 결과에 없다고 코드에 없는 것은 아니다. 일부 결과가 누락되면 보조 도구(grep, semantic search)를 병행하라.**

CRG는 누락(false negative)보다 잡음(false positive)을 선호하도록 튜닝되어 있다:

- precision 0.38은 "결과의 38%만 정확"이라는 의미가 **아니다**
- recall-우선 튜닝의 trade-off — 관련 없는 노드가 포함될 수 있다
- 결과에 없다고 해서 코드베이스에 없다는 뜻이 아니다
- **항상** grep 또는 semantic search로 교차 검증을 권장한다

## 설치

> **R001 정책**: auto-install 스크립트 또는 hook 작성 금지. 아래 명령어는 개발자가 직접 실행한다.

### 패키지 설치

```bash
# 방법 A: pip (기본)
pip install code-review-graph

# 방법 B: pipx (격리 환경 권장)
pipx install code-review-graph

# Install with uv
uv tool install code-review-graph
```

### MCP 서버 등록

[사용자 범위](https://code.claude.com/docs/en/mcp)는 `claude mcp add --scope user code-review-graph -- code-review-graph serve`로 등록하면 `~/.claude.json`에 저장된다. 프로젝트에서만 공유하려면 루트의 `.mcp.json`을 **직접 편집**한다.

```json
{
  "mcpServers": {
    "code-review-graph": {
      "command": "code-review-graph",
      "args": ["serve"]
    }
  }
}
```

**주의**: `.mcp.json`이나 `~/.claude.json`을 자동으로 수정하는 스크립트나 hook은 R001 위반이다. 사용자가 직접 편집하거나 `claude mcp add`를 실행한다.

설정 후 Claude Code를 재시작하면 MCP 도구가 활성화된다.

### 설치 확인

```bash
# 바이너리 확인
which code-review-graph

# 버전 확인
code-review-graph --version
```

## 초기 인덱싱

[CRG 명령 문서](https://github.com/tirth8205/code-review-graph/blob/main/docs/COMMANDS.md#cli-commands)에 따라 그래프를 처음 조회하기 전에 프로젝트 루트에서 전체 그래프를 구축한다.

```bash
code-review-graph build
```

인덱싱은 `.code-review-graph/` 캐시 디렉토리에 저장된다. `.gitignore`에 추가를 권장한다:

```
.code-review-graph/
```

## 노출 도구 4종 상세

### `get_minimal_context_tool`

작업 설명과 변경 파일에 맞는 최소 컨텍스트를 반환한다. 그래프가 없거나 비어 있거나 오래된 경우 `not_ready`를 반환할 수 있다.

```
입력: task(작업 설명), changed_files(변경 파일 경로 목록, 생략하면 버전 관리 시스템에서 감지)
출력: 짧은 요약과 후속 도구 제안
용도: 디버깅, 특정 함수 컨텍스트 파악
```

### `get_impact_radius_tool`

변경 시 영향 받는 함수/모듈을 recall-우선으로 반환한다.

```
입력: changed_files(변경 파일 경로 목록) 또는 targets(함수·클래스 등 심볼 목록)
출력: 영향 범위와 관련 파일 (detail_level="compact"이면 순위별 파일 경로)
용도: PR 리뷰 전 변경 폭 파악, 리팩토링 위험도 평가
```

### `query_graph_tool`

[지원하는 패턴](https://github.com/tirth8205/code-review-graph/blob/main/docs/COMMANDS.md#query_graph_tool)을 골라 대상 노드나 파일의 관계를 조회한다. 자연어 질의는 받지 않는다.

```
입력: pattern(고정 패턴), target(노드 이름, 정규화된 이름 또는 파일 경로)
예시: query_graph_tool(pattern="callers_of", target="process_event")
출력: 패턴에 맞는 결과 목록 (예: 호출자와 호출 위치)
용도: 코드 검색, 의존성 파악
```

### `detect_changes_tool`

기준 리비전 대비 변경된 파일을 함수와 실행 흐름에 연결하고 리뷰 우선순위를 제시한다.

```
입력: base(기준 Git 리비전), changed_files(선택 사항인 변경 파일 경로 목록)
예시: detect_changes_tool(base="HEAD~1")
출력: 변경 함수, 영향받는 실행 흐름, 테스트 공백, 위험 점수
용도: 리팩토링 검증, 의도치 않은 변경 감지
```

## 워크플로우 통합

### /dev-review와 조합

```
1. get_impact_radius_tool(changed_files=["src/handler.py"]) → 영향 범위 확인
2. get_minimal_context_tool(task="Review process_event", changed_files=["src/handler.py"]) → 핵심 컨텍스트 추출
3. /dev-review {focused_files} → 범위를 좁힌 상세 리뷰
```

전체 디렉토리 리뷰 대신 CRG로 영향 범위를 먼저 파악하면 dev-review의 토큰 비용을 줄일 수 있다.

### /adversarial-review와 조합

```
1. get_minimal_context_tool(task="Check process_event for security risks", changed_files=["src/handler.py"]) → 최소 컨텍스트
2. /adversarial-review {minimal_context} → 보안/논리 취약점 검토
```

> **Cross-ref**: `dev-review` 및 `adversarial-review` 스킬에 CRG 호출 패턴 통합됨 (v0.140.0, #1180).

### R013 Ecomode 활성 시

context ≥ 80%에서 파일 직접 읽기 대신 CRG를 우선 사용한다:

| 기존 방식 | CRG 대체 |
|----------|---------|
| `Read(entire_file)` | `get_minimal_context_tool(task="Debug process_event", changed_files=["src/handler.py"])` |
| `Grep(pattern, recursive)` | `query_graph_tool(pattern="callers_of", target="process_event")` |
| `Read(affected_files[])` | `get_impact_radius_tool(changed_files=["src/handler.py"])` |

## 벤치마크 사용 시 주의

**8.2× 토큰 절감은 조건부다.**

| 작업 유형 | 절감 효과 |
|----------|----------|
| 함수 호출 그래프 탐색 | **높음** (AST 최적화 대상) |
| 의존성 영향 분석 | **높음** |
| 특정 패턴 코드 검색 | **중간** |
| UI 컴포넌트 리뷰 | **낮음** (자연어 설명 기반) |
| 자연어 검색 ("이 기능 어디에 있나") | **낮음** (semantic search 선호) |
| 설정 파일, YAML, JSON 분석 | **낮음** (AST 비적합) |

## 기존 자산 마이그레이션 매핑

CRG는 코드베이스 탐색 패턴의 일부를 대체할 수 있다.

| 기존 패턴 | CRG 대체 도구 |
|----------|--------------|
| 전체 파일 Read 후 함수 탐색 | `query_graph_tool` |
| 변경 영향 범위 수동 파악 | `get_impact_radius_tool` |

CRG를 우선 시도하고, 결과가 불충분하면 Grep/Glob 등 기존 도구를 사용한다.

## 트러블슈팅

| 증상 | 원인 | 해결 방법 |
|------|------|---------|
| MCP 도구가 Claude Code에 보이지 않음 | `.mcp.json` 또는 `~/.claude.json` 등록 누락·경로 오류 | `claude mcp list`로 등록 확인(`.mcp.json`은 위치와 JSON 문법 확인) 후 Claude Code 재시작 |
| `command not found: code-review-graph` | 패키지 미설치 또는 PATH 누락 | `pip install code-review-graph`, `which code-review-graph` 확인 |
| 첫 조회 시 `not_ready` 반환 | 그래프 누락 또는 갱신 필요 | 프로젝트 루트에서 `code-review-graph build` 실행 |
| 결과에 예상 함수가 없음 | recall-tuned — false negative 가능 | grep 또는 semantic search로 교차 검증 |
| 인덱싱 오류 | 그래프가 비어 있거나 불완전함 | `code-review-graph build` 실행 |
| MCP 연결 실패 | CRG 서버 미실행 | MCP 서버 로그 확인, `code-review-graph --version` 으로 바이너리 확인 |

## 참고 자료

- **GitHub**: [tirth8205/code-review-graph](https://github.com/tirth8205/code-review-graph)
- **wrapper 스킬**: `.claude/skills/crg-integration/SKILL.md`
- **관련 이슈**:
  - #1171: scout:integrate CRG (이 가이드의 origin)
- **관련 규칙**:
  - R001 (MUST-safety.md): auto-install 금지 정책
  - R013 (SHOULD-ecomode.md): context budget 관리, ecomode 통합
