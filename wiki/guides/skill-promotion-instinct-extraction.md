---
title: Skill Promotion — Instinct Extraction Guide
type: guide
updated: 2026-12-31
sources:
  - guides/skill-promotion/instinct-extraction.md
  - .claude/skills/skill-extractor/cross-session.md
related:
  - [[skill-extractor]]
  - [[r016]]
  - [[mgr-creator]]
  - [[sys-memory-keeper]]
  - [[skill-promotion]]
---

# Skill Promotion — Instinct Extraction Guide

R016 연속 개선 루프의 Skill Promotion 단계에서 [[skill-extractor]]의 분석 범위를 고르는 가이드. 이전의 `instinct-extractor`는 v2.0.52에서 `skill-extractor --days N`으로 통합됐다.

## 분석 범위

| 호출 | 입력 | 검토할 내용 |
|------|------|-------------|
| `/skill-extractor` | 현재 세션 | 성공한 반복 작업 |
| `/skill-extractor --all` | 현재 프로젝트의 기록된 세션 | 여러 세션의 성공 패턴 |
| `/skill-extractor --mode failure` | 누적 피드백 메모리 | 반복되는 원인과 교정 |
| `/skill-extractor --days N` | 최근 N일에 수정된 모든 프로젝트의 메인 세션 기록 | 세션을 넘는 실패·교정 패턴 |

`--days`는 긴 옵션만 쓰고(`-d`는 `--dry-run`), `--mode`·`--all`과 함께 지정하면 중단한다.

## `--days N` 절차

`skill-extractor/cross-session.md`를 먼저 읽고 따르며, 읽을 수 없으면 알리고 중단한다. 서브에이전트 기록은 제외하고, `(domain, action_verb, error_class)`로 묶어 `--min-repeat`(기본 3) 이상이며 최근 7일 안에 관찰된 패턴만 남긴다. `--cluster-only`는 묶음만 보인다. 기록 원문은 Read·`cat`·가리지 않은 `jq`로 출력하지 않고 문서의 마스킹 명령을 쓴다.

## 승인과 빈도

실행은 명시 호출뿐이며 훅이나 스케줄은 없다. R016에 따라 2회 관찰이면 후보 분석을 제안하고 3회 이상이면 스킬 생성을 검토한다. `mgr-creator` 위임은 사용자 승인 뒤에만 하며, `--dry-run`은 파일을 만들거나 위임하지 않는다. 릴리즈 전에는 `--days 30`, 주간 점검에는 `--days 7`을 쓴다.

## Sources

- `guides/skill-promotion/instinct-extraction.md` — 전체 가이드
- `.claude/skills/skill-extractor/cross-session.md` — 검색·마스킹·분류 절차
