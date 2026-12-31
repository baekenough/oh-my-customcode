---
title: "Token Efficiency — CRG Integration Guide"
type: guide
updated: 2026-12-31
sources:
  - guides/token-efficiency/crg.md
  - .claude/skills/crg-integration/SKILL.md
related:
  - [[token-efficiency]]
  - [[crg-integration]]
  - [[r013]]
  - [[r001]]
  - [[dev-review]]
  - [[adversarial-review]]
---

# Token Efficiency — CRG Integration Guide

code-review-graph(CRG) MCP 서버의 상세 설치·설정·워크플로우 통합 가이드. 기존 [[token-efficiency]] 5-layer stack에 CRG를 추가 절감 레이어로 통합하는 방법을 다룬다.

## CRG 개요

| 항목 | 값 |
|------|-----|
| 구현 | Python MCP server |
| 전체 도구 수 | 30개 (2026-12-31 확인) |
| oh-my-customcode 노출 | 4개 ([[crg-integration]] 스킬) |
| 토큰 절감 벤치마크 | **8.2×** (AST 검색 적합 작업 기준) |
| Precision | 0.38 (recall-우선 튜닝) |
| MRR | 0.35 |

**R001 정책**: auto-install 스크립트·hook 작성 금지. 아래 명령어는 개발자가 직접 실행한다.

## 설치

```bash
# 방법 A: pip
pip install code-review-graph

# 방법 B: pipx (격리 환경 권장)
pipx install code-review-graph

# Install with uv
uv tool install code-review-graph
```

사용자 범위는 `claude mcp add --scope user code-review-graph -- code-review-graph serve`로 등록합니다(`~/.claude.json`에 저장). 프로젝트에서만 공유하려면 루트 `.mcp.json`을 직접 편집합니다:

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

그래프를 처음 조회하기 전에 프로젝트 루트에서 `code-review-graph build`를 실행합니다. 그래프가 없거나 오래되면 `not_ready`가 반환될 수 있습니다. `.gitignore`에 `.code-review-graph/`를 추가합니다.

노출 도구는 `get_minimal_context_tool`, `get_impact_radius_tool`, `query_graph_tool`(고정 패턴만 받으며 자연어 질의는 받지 않음), `detect_changes_tool`입니다.

## Ecomode 통합 ([[r013]])

context ≥ 80%에서 파일 직접 읽기 대신 CRG 우선 사용:

| 기존 방식 | CRG 대체 |
|----------|---------|
| `Read(entire_file)` | `get_minimal_context_tool(task="Debug process_event", changed_files=["src/handler.py"])` |
| `Grep(pattern, recursive)` | `query_graph_tool(pattern="callers_of", target="process_event")` |
| `Read(affected_files[])` | `get_impact_radius_tool(changed_files=["src/handler.py"])` |

## 절감 효과 — 작업 유형별

| 작업 유형 | 절감 효과 |
|----------|----------|
| 함수 호출 그래프 탐색 | 높음 |
| 의존성 영향 분석 | 높음 |
| 특정 패턴 코드 검색 | 중간 |
| UI 컴포넌트 리뷰 | 낮음 |
| 설정 파일(YAML, JSON) 분석 | 낮음 |

## 핵심 경고

CRG는 recall-우선 도구다. "결과에 없으면 없는 것"이 아니다. precision 0.38은 recall trade-off의 결과이며, 누락 가능성을 항상 고려하고 grep/semantic search와 병행한다.

## Cross-References

- [[crg-integration]] — wrapper 스킬 (4개 도구 상세, 사용 패턴)
- [[token-efficiency]] — 기존 5-layer defense stack (CRG는 추가 레이어)
- [[r013]] — ecomode spec (context budget, 자동 활성화 임계값)
- [[r001]] — auto-install 금지 정책
- [[dev-review]], [[adversarial-review]] — CRG와 조합하는 리뷰 스킬

## Sources

- `guides/token-efficiency/crg.md` — 원본 (설치, 벤치마크, 트러블슈팅 전체)
- `.claude/skills/crg-integration/SKILL.md` — 스킬 정의
