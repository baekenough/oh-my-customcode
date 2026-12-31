# Semble 통합 가이드

> **출처**: [MinishLab/semble](https://github.com/MinishLab/semble)
> **관련 이슈**: #1173 (scout:integrate Semble)
> **wrapper 스킬**: `.claude/skills/semble-integration/SKILL.md`

## Semble 개요

Semble은 [MinishLab](https://github.com/MinishLab)이 개발한 MCP(Model Context Protocol) 서버로, 코드 인식 청킹(Chonkie) + 정적 임베딩(Model2Vec potion-code-16M) + BM25 + RRF 조합으로 의미 기반 코드 검색을 제공한다.

### 핵심 특성

| 항목 | 값 |
|------|-----|
| 구현 | Python MCP server |
| 청킹 엔진 | Chonkie (code-aware chunking) |
| 임베딩 모델 | Model2Vec potion-code-16M (정적 임베딩) |
| 검색 방식 | BM25 + RRF + embedding fusion |
| GitHub | ~1.5k stars (2026-05 기준) |
| 토큰 절감 | **~98%** (grep+Read 대비) |
| 정확도 | NDCG@10 = **0.854** (transformer 모델 수준) |

### R013 Ecomode 정합성

Semble의 ~98% 토큰 절감은 R013 ecomode의 목표와 직접 정합한다. ecomode가 context 사용량 ≥ 80%에서 자동 활성화될 때, Semble 호출로 광범위한 grep+Read 비용을 대폭 줄일 수 있다.

## 벤치마크 요약

| 지표 | 값 | 비고 |
|------|-----|------|
| CPU 인덱싱 | ~250ms (레포당 평균) | GPU 불필요 |
| 쿼리 응답 | ~1.5ms | 실시간 응답 수준 |
| NDCG@10 | 0.854 | transformer 모델 대비 동급 |
| 토큰 사용량 | ~98% 절감 | grep+Read 전략 대비 |

> **출처**: #1173 이슈 본문 및 MinishLab/semble 공식 벤치마크

### CRG와의 비교

| 항목 | Semble | CRG (code-review-graph) |
|------|--------|------------------------|
| 검색 방식 | 의미 기반 (임베딩) | 구조 기반 (AST) |
| 강점 | 자연어 쿼리, 패턴 유사성 | 호출 그래프, 의존성 분석 |
| 약점 | 구조 정보 없음 | 의미 검색 약함 |
| 토큰 절감 | ~98% (grep+Read 대비) | 8.2× |
| 정확도 | NDCG@10 = 0.854 | precision 0.38 (recall-우선) |

두 도구는 서로 다른 검색 축을 담당하며 결합 시 시너지 효과가 크다.

## 설치

> **R001 정책**: auto-install 스크립트 또는 hook 작성 금지. 아래 명령어는 개발자가 직접 실행한다.

### uv 준비 및 선택적 CLI 설치

[MCP 수동 등록](https://github.com/MinishLab/semble/blob/main/docs/installation.md#mcp-server)에는 uv가 필요하다. 아래 명령은 독립 CLI를 사용할 때만 실행한다. 기본 CLI 설치에는 MCP 의존성이 포함되지 않으므로 서버 등록 시 `uvx`에 `semble[mcp]`를 지정한다.

```bash
# Optional standalone CLI
uv tool install semble
```

uv가 없는 경우 먼저 설치한다 (사용자 직접 실행):

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh
```

### MCP 서버 등록

[사용자 범위](https://code.claude.com/docs/en/mcp)는 `claude mcp add --scope user`(단축형 `-s user`)로 등록하면 `~/.claude.json`에 저장된다.

```bash
# Register for the current user
claude mcp add semble -s user -- uvx --from "semble[mcp]" semble
```

프로젝트에서만 공유하려면 프로젝트 루트의 `.mcp.json`을 직접 편집한다.

```json
{
  "mcpServers": {
    "semble": {
      "command": "uvx",
      "args": ["--from", "semble[mcp]", "semble"]
    }
  }
}
```

**주의**: `.mcp.json`을 자동으로 수정하는 스크립트나 hook은 R001 위반이다. 반드시 수동 편집한다.

설정 후 Claude Code를 재시작하면 MCP 도구가 활성화된다.

### 설치 확인

MCP 등록에 필요한 `uvx` 경로를 확인한다. `which semble`과 [`semble --version`](https://github.com/MinishLab/semble/blob/main/src/semble/cli.py)은 독립 CLI를 설치한 경우에만 사용한다.

```bash
which uvx

# Only for the optional standalone CLI
which semble
semble --version
```

## 인덱싱

[Semble MCP](https://github.com/MinishLab/semble/blob/main/src/semble/mcp.py)는 처음 검색할 때 `repo`로 지정한 저장소의 인덱스를 만들고 캐시한다. [CLI](https://github.com/MinishLab/semble/blob/main/src/semble/cli.py)에 별도 인덱싱 명령은 없다(2026-12-31 확인).

## 사용 시나리오

### 의미 검색 → Semble

자연어 쿼리로 코드 의미를 파악해야 할 때 Semble을 사용한다:

| 작업 | 도구 | 이유 |
|------|------|------|
| "인증 관련 코드 전부 찾기" | Semble | 자연어 의미 검색 |
| "에러 핸들링 컨벤션 파악" | Semble | 패턴 유사성 검색 |
| "이 로직과 비슷한 코드 찾기" | Semble | 의미 유사성 |
| "데이터 직렬화 예시 수집" | Semble | 코드 패턴 검색 |

### 구조 분석 → CRG

코드 구조와 의존성을 파악해야 할 때 CRG를 사용한다:

| 작업 | 도구 | 이유 |
|------|------|------|
| "이 함수의 caller는?" | CRG (`query_graph_tool`) | AST 기반 호출 그래프 |
| "변경 영향 범위 파악" | CRG (`get_impact_radius_tool`) | 변경 파일과 심볼의 영향 분석 |
| "PR 리뷰 전 변경 폭 파악" | CRG (`detect_changes_tool`) | 변경 함수와 위험 점수 확인 |

### 결합 사용 예시

두 도구를 결합하면 의미 + 구조 양면에서 완전한 코드 이해가 가능하다:

```
1. Semble "authentication middleware" → 관련 파일 목록 식별
2. CRG get_impact_radius_tool(changed_files=identified_files) → 영향 범위 확인
3. Semble "auth error handling" → 에러 처리 패턴 수집
4. /dev-review {focused_files} → 좁혀진 범위의 상세 리뷰
```

## R013 Ecomode 통합

context ≥ 80%에서 광범위한 파일 읽기 대신 Semble을 우선 사용한다:

| 기존 방식 | Semble 대체 |
|----------|-----------|
| `Grep(pattern, recursive)` + `Read(file)` | Semble 의미 검색 단일 호출 |
| `Read(multiple_files[])` 패턴 파악 목적 | Semble 쿼리 → 관련 청크만 수신 |
| grep으로 키워드 검색 후 파일 읽기 | Semble 자연어 쿼리로 직접 청크 추출 |

## Explore 에이전트 힌트

Explore 에이전트가 Semble MCP를 사용 가능한 환경에서는, 코드베이스 탐색 시 grep+Read 조합보다 Semble 의미 검색을 우선 호출하는 것을 권장한다.

> Explore 에이전트 description 갱신은 별도 이슈로 추적 가능 (본 PR scope 외).

## 트러블슈팅

| 증상 | 원인 | 해결 방법 |
|------|------|---------|
| MCP 도구가 Claude Code에 보이지 않음 | `.mcp.json` 미설정 또는 `claude mcp add` 미실행 | MCP 등록 확인 후 Claude Code 재시작 |
| `command not found: semble` | 독립 CLI 미설치 또는 PATH 누락 | CLI가 필요하면 `uv tool install semble` 실행 후 `which semble` 확인 |
| uv 명령어 없음 | uv 미설치 | `curl -LsSf https://astral.sh/uv/install.sh \| sh` 실행 |
| 첫 호출이 느림 | 최초 검색 시 인덱싱 진행 중 | 인덱싱이 끝날 때까지 기다린 후 같은 저장소에서 캐시 재사용 |
| 검색 결과 없음 | 검색 범위 외 또는 쿼리 불명확 | `repo` 확인, 쿼리 구체화 |
| MCP 연결 실패 | uvx 경로 또는 MCP 의존성 문제 | MCP 서버 로그와 `uvx --from "semble[mcp]" semble` 등록 내용 확인 |
| 인덱싱 실패 | 권한 문제 또는 코드베이스 경로 오류 | `repo` 경로와 읽기 권한 확인 후 검색 재시도 |

## 참고 자료

- **GitHub**: [MinishLab/semble](https://github.com/MinishLab/semble)
- **wrapper 스킬**: `.claude/skills/semble-integration/SKILL.md`
- **관련 이슈**: #1173 (scout:integrate Semble)
- **보완 도구**: `guides/token-efficiency/crg.md` (구조 기반 검색)
- **관련 규칙**:
  - [[r001]] (MUST-safety.md): auto-install 금지 정책
  - [[r013]] (SHOULD-ecomode.md): context budget 관리, ecomode 통합
  - [[crg-integration]]: 구조 기반 검색 — 의미 검색 보완 대상
