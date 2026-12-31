---
title: Deep Plan Guide
type: guide
updated: 2026-12-31
sources:
  - guides/deep-plan/README.md
  - guides/deep-plan/phases.md
related:
  - [[skills/deep-plan]]
  - [[skills/research]]
  - [[skills/structured-dev-cycle]]
  - [[rules/r009]]
  - [[rules/r010]]
  - [[rules/r018]]
  - [[guides/harness-engineering]]
---

# Deep Plan Guide

Research-validated planning that eliminates the gap between research assumptions and actual code. Orchestrates a 3-phase cycle — Discovery Research → Reality-Check Planning → Plan Verification — before committing to an implementation plan.

## What this guide covers

- Phase-by-phase implementation detail for the `/deep-plan` skill
- Teams mode vs orchestrator mode differences (inline research vs `Skill(research)`)
- Deliverable dependency matrix construction and override semantics
- Sensitive-path artifact protocol for Phase 3 verification report
- REVISE loop limit (2 cycles before escalation; scope reduction is an option, automatic when `unattended_mode` is true and never waived by "don't ask", #1997)

## 3-Phase Architecture

| Phase | Name | Key Activity | Model |
|-------|------|-------------|-------|
| 1 | Discovery Research | 10-team parallel via `/research` | sonnet + opus |
| 2 | Reality-Check Planning | Up to 3 Explore agents + gap analysis | haiku + opus |
| 3 | Plan Verification | 3 focused verification teams | sonnet + opus |

## Problem Solved

Research-only analysis produces assumptions that often diverge from reality (e.g., "Feature X is missing" when it already exists). Phase 2 cross-references every ADOPT/ADAPT/AVOID research finding against actual code before the plan is finalized — removing overestimates, adapting partial gaps, and keeping only real gaps.

## Differentiation

| Skill | Phases | Code Verification |
|-------|--------|-------------------|
| `/research` | 1 | None |
| Plan mode | 1 | Yes (single pass) |
| `/structured-dev-cycle` | 6 | Yes (stage-by-stage) |
| **`/deep-plan`** | **3** | **3-pass cross-verification** |

## Teams Mode

When running inside an Agent Teams member, Phase 1 executes the research workflow inline (NOT via `Skill(research)`) because the member's prompt already contains the research workflow. Phase 3 delivers the verified plan via `SendMessage` to the team lead instead of returning to the main conversation. Sub-agent spawning and `SendMessage` delivery apply only when the member's tool set includes Agent and SendMessage respectively; when either is absent, the plan is written to an artifact file that the orchestrator relays (R018 "멤버 도구 부재 시 대체 규약", #1817).

## Companion skill

`.claude/skills/deep-plan/SKILL.md` carries the workflow contract and inline directives that must survive Agent-tool prompt synthesis. This guide carries phase implementation detail.

## See also

- [[skills/deep-plan]] — workflow contract (thin SKILL.md)
- [[skills/research]] — Phase 1 research engine (10-team parallel)
- [[skills/structured-dev-cycle]] — next step after a PASS verdict for complex implementations
- [R009](../rules/r009.md) — parallel execution for Phase 2 Explore agents and Phase 3 teams
- [R018](../rules/r018.md) — Agent Teams preferred for Phase 3 (3-team threshold)
- Content-drift resync 2026-12-02 (v2.0.32, #1997): `phases.md` REVISE-limit wording now includes the scope-reduction escalation option.
