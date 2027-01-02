---
title: "Architecture Patterns"
type: guide
updated: 2027-01-02
sources:
  - guides/architecture/
related:
  - wiki/rules/r006.md
  - wiki/rules/r010.md
  - wiki/architecture/overview.md
  - wiki/architecture/orchestration.md
  - wiki/concepts/compilation-metaphor.md
---

# Architecture Patterns

아키텍처 관련 패턴 레퍼런스.

## Patterns

### sample-deep-insight Patterns

AWS aws-samples/sample-deep-insight 레퍼런스 구현 분석 (#975). Coordinator/Planner/Supervisor/Tool 계층형 multi-agent 아키텍처.

→ `guides/architecture/sample-deep-insight-patterns.md`

## Sources

- `guides/architecture/sample-deep-insight-patterns.md` — v0.108.0 via #975

## Relationships

- **Related**: [[r006]] (agent design), [[r010]] (orchestrator)
- **Source issues**: #975
- Sync check 2026-12-31 (v2.0.52, #2148 stage 2): the sample patterns file now points to the `pipeline` DAG reference and the harness guide's design section; no statement on this page changes.
- Sync check 2027-01-02 (v2.0.55, #2158): the sample patterns file lost its row on a web front end; no statement on this page changes.
