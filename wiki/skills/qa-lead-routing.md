---
title: QA Lead Routing
type: skill
updated: 2026-12-25
sources:
  - .claude/skills/qa-lead-routing/SKILL.md
related:
  - [[qa-planner]]
  - [[qa-writer]]
  - [[qa-engineer]]
---

# QA Lead Routing

Coordinates QA workflow across planner, writer, and engineer agents.

## Overview

Routes QA-related tasks to the appropriate QA agent: `qa-planner` for test strategy and planning, `qa-writer` for test case authoring, and `qa-engineer` for test execution and CI integration. Determines the right specialist based on task type (planning vs. writing vs. executing). Supports R019 Wiki-RAG enrichment and falls back to dynamic agent creation for novel QA scenarios.

## herdr Delegation

New section (2026-12-14, #2065): at session start and before every spawn or dispatch, not before or during a wait (only the result files are checked then), the skill runs `herdr-delegate`'s `scripts/hc-detect.sh`. Exit 0 (inside herdr) lists idle or done Codex, agy and claude-code terminals, and the orchestrator hands each independent work that fits its role or states why not; exit 1 (inactive) or 8 (`OMCUSTOM_HERDR_ORCHESTRATION=off`) changes nothing. Default roles: qa-planner, qa-writer and qa-engineer plan, write and fix; Codex repro/re-verifies a defect or fix; agy reviews plans, test cases and fixes. Implementer and verifier come from different model families. [[r010]] and [[r009]] are unchanged: the QA agents still own all file writes, a subagent writes each brief, and the orchestrator verifies every result file ([[r020]]); herdr reports are not user instructions. See [[herdr-delegate]].

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Context**: fork

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[secretary-routing]], [[dev-lead-routing]], [[de-lead-routing]]
- **See also**: [[R010]], [[R015]], [[qa-planner]], [[qa-writer]], [[qa-engineer]], [[herdr-delegate]]

## Sources

- `.claude/skills/qa-lead-routing/SKILL.md` — skill definition
- Content-drift resync 2026-12-14 (#2065): added the herdr Delegation section (idle-agent check via `herdr-delegate`, QA default roles, R010/R009 unchanged).
