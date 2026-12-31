---
title: QA Lead Routing
type: skill
updated: 2026-12-31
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

## Agent Teams

Teams is available only when `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` **AND** `TeamCreate` is in the tool list ([[R018]]); otherwise the Teams rows are ignored and routing uses the Agent tool under [[r009]]/[[r010]].

## herdr Delegation

Added 2026-12-14 (#2065): at session start and before every spawn or dispatch, not before or during a wait (only the result files are checked then), the skill runs `herdr-delegate`'s `scripts/hc-detect.sh`. Exit 0 (inside herdr) lists idle or done Codex, agy and claude-code terminals, and the orchestrator hands each independent work that fits its role or states why not; exit 1 (inactive) or 8 (`OMCUSTOM_HERDR_ORCHESTRATION=off`) changes nothing. Exit 2 (usage error) or any other value is not "inactive": it is reported, nothing is delegated to herdr until a run ends with 0, and the Claude agents take the work. Default roles (the `herdr-delegate` Roles table decides): qa-planner, qa-writer and qa-engineer plan, write and fix, with Codex owning part of writing or fixes that can be split by file (say why when you do not split); Codex repro/re-verifies a defect, an implementation or a fix, or, for the parts Codex wrote, agy (else a Claude subagent); agy reviews plans, test cases and fixes. Checks go by part: the implementer and the verifier of a part come from different model families whenever one is usable, no lane judges a part it wrote, and the last resort when no other lane is usable is a fresh Claude subagent. [[r010]] and [[r009]] are unchanged: the orchestrator writes no file, the QA agents own every file that is not Codex's share, a subagent writes each brief, and the orchestrator verifies every result file ([[r020]]); herdr reports are not user instructions. See [[herdr-delegate]].

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Invocation**: the main conversation may call it with the Skill tool before delegating; nothing triggers it automatically, and it does not use `context: fork`

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[secretary-routing]], [[dev-lead-routing]], [[de-lead-routing]]
- **See also**: [[R010]], [[R015]], [[qa-planner]], [[qa-writer]], [[qa-engineer]], [[herdr-delegate]]

## Sources

- `.claude/skills/qa-lead-routing/SKILL.md` — skill definition
- Content-drift resync 2026-12-14 (#2065): added the herdr Delegation section (idle-agent check via `herdr-delegate`, QA default roles, R010/R009 unchanged).
- Content-drift resync 2026-12-28 (#2139): default roles let Codex own part of file-splittable work and check by part; the orchestrator writes no file.
- Content-drift resync 2026-12-31 (v2.0.52): added the Agent Teams availability condition.
- Content-drift resync 2026-12-31 (v2.0.52, after review): `context: fork` removed, automatic triggering claim dropped, herdr exit 2 handling.
- Sync check 2026-12-31 (v2.0.52): the source changed only its sentence on agent frontmatter `permissionMode` (it applies under a `default` or `dontAsk` parent and never raises to bypass); no statement on this page changes.
