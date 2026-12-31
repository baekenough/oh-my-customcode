---
title: Deep Plan
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/deep-plan/SKILL.md
related:
  - [[research]]
  - [[structured-dev-cycle]]
  - [[deep-verify]]
  - [[pipeline]]
  - [[r009]]
  - [[r018]]
  - [[r020]]
---

# Deep Plan

Research-validated planning — cross-references research findings against actual codebase to eliminate assumption-reality gaps before implementation commits.

## Overview

Three-phase planning workflow: (1) Discovery Research via 10-team parallel `/research`, (2) Reality-Check Planning with 3 Explore agents cross-referencing code, (3) Plan Verification via 3 focused verification teams. Produces a validated implementation plan before any code is written. Works from the main conversation (R010) and inside Agent Teams members. Full phase detail in `guides/deep-plan/phases.md`.

## Key Details

- **Scope**: core
- **Version**: 1.0.0
- **User-invocable**: yes
- **Command**: `/deep-plan`
- **In Agent Teams**: can also run inside a team member (no `teams-compatible` field since v2.0.52)

## Workflow Contract

| Phase | Name | Key Activity | Model |
|-------|------|-------------|-------|
| 1 | Discovery Research | 10-team parallel via `/research` | sonnet + opus |
| 2 | Reality-Check Planning | 3 Explore agents + gap analysis | haiku + opus |
| 3 | Plan Verification | 3 focused verification teams | sonnet + opus |

Max 2 REVISE cycles before escalation. At the limit the options include scope reduction (drop the non-converging item from this plan, register it as a follow-up issue, continue), applied automatically when `unattended_mode` is true (`pipeline auto-dev` pre-triage Phase 0.6) and offered to the user otherwise; a "don't ask, follow the recommendation" instruction never waives the cap (#1997).

The main conversation runs this skill and starts the agents of all phases; the skill no longer uses `context: fork`, because a fork may not delegate. Where it runs without the Agent tool (a member or subagent) and cannot start its research and verification teams, its report states that the phases ran in-agent, and the caller runs one fresh independent plan review before any implement step (#2017).

## Lightweight Mode (conditional, v1.1.81)

The full 3-phase pipeline MAY be substituted with a lightweight pass when the conditions defined in `workflows/auto-dev/03-compression-mode.yaml`'s `## Cross-tier — Lightweight Skill-Mode Substitution` section are met — this skill does not restate those conditions itself; they are read from that section (see [[pipeline]] "compression-mode-eval, triage, plan, deep-plan") before invoking lightweight mode. The resulting plan artifact or output MUST state which mode ran (`mode: full` or `mode: lightweight`) and MUST include the justification log required by that section.

## Positive-Control Gate (Search/Retrieval Experiment Plans, v1.1.81)

When a plan's Phase 1/2 measures a search or retrieval experiment (a new lane, ranking knob, or similar), a negative or neutral result is not trusted until a positive control confirms the measurement can detect an effect — the change must be verified to move candidates for at least one real query from the actual query distribution. If it does not, the result is reported as "measurement inconclusive", not "no effect".

## Differentiation

| Skill | Code Verification | Phases |
|-------|-------------------|--------|
| `/research` | None | 1 |
| `/deep-plan` | 3-pass cross-verification | 3 |
| `/structured-dev-cycle` | Stage-by-stage | 6 |

## Artifact Output (R006/R010)

Phase 3 verification reports written to `.claude/outputs/sessions/{date}/deep-plan-{HHmmss}.md` are written with the Write tool directly under the `bypassPermissions` permission mode — no `/tmp/*.sh` temp-script wrapping is needed (CC v2.1.121+, #1101). The directive must be included inline in synthesis agent prompts.

## Relationships

- **Used by agents**: orchestrator, Agent Teams members
- **Related skills**: [[research]], [[deep-verify]], [[structured-dev-cycle]], [[dev-review]]
- **See also**: [[R009]], [[R010]], [[R013]], [[R015]], [[R018]], [[guides/deep-plan]] (phase details)

## Sources

- `.claude/skills/deep-plan/SKILL.md` — skill definition (sensitive-path protocol added #1054)
- Content-drift resync 2026-09-24 (v1.1.81): added "Lightweight Mode (conditional)" — the cross-tier substitution defined in `auto-dev.yaml`, with mode-labeling in the output — and "Positive-Control Gate (Search/Retrieval Experiment Plans)" — a negative/neutral search-experiment result is not trusted without a positive control confirming the measurement can detect an effect.
- Content-drift resync 2026-12-02 (v2.0.32): REVISE-cap escalation gained scope reduction (#1997); forked-execution disclosure added (#2017).
- Content-drift resync 2026-12-31 (v2.0.52, after review): `context: fork` removed.
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): path of the lightweight-mode conditions.
