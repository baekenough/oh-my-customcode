---
title: Secretary Routing
type: skill
updated: 2026-12-25
sources:
  - .claude/skills/secretary-routing/SKILL.md
related:
  - [[mgr-creator]]
  - [[mgr-updater]]
  - [[mgr-supplier]]
  - [[mgr-gitnerd]]
  - [[mgr-sauron]]
  - [[sys-memory-keeper]]
---

# Secretary Routing

Routes agent management tasks to the correct manager agent.

## Overview

Routes management tasks to the appropriate manager: `mgr-creator` (create), `mgr-updater` (update/sync), `mgr-supplier` (audit), `mgr-gitnerd` (git), `mgr-sauron` (verify), `mgr-claude-code-bible` (spec check), `sys-memory-keeper` (memory), `sys-naggy` (todos), `wiki-curator` (wiki page writes, R022; wiki generate/ingest/lint requests enter through the `wiki` skill). `tracker-checkpoint` is pipeline-internal and takes no user request: resume goes to `/pipeline resume [name]` and state questions to `/pipeline status [name]`. Evaluates Agent Teams eligibility before spawning (R018). Supports `improve-report` and `auto-improve` keywords for skill invocation. Includes Wiki-RAG enrichment (R019).

## herdr Delegation

New section (2026-12-14, #2065): at session start and before every spawn or dispatch, not before or during a wait (only the result files are checked then), the skill runs `herdr-delegate`'s `scripts/hc-detect.sh`. Exit 0 (inside herdr) lists idle or done Codex, agy and claude-code terminals, and the orchestrator hands each independent work that fits its role or states why not; exit 1 (inactive) or 8 (`OMCUSTOM_HERDR_ORCHESTRATION=off`) changes nothing. Default roles: manager agents implement, Codex re-verifies after a fix, agy reviews independently, so implementer and verifier come from different model families. [[r010]] and [[r009]] are unchanged: managers still own all file writes, a subagent writes each brief, and the orchestrator verifies every result file ([[r020]]). See [[herdr-delegate]].

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Context**: fork

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[dev-lead-routing]], [[de-lead-routing]], [[qa-lead-routing]], [[intent-detection]]
- **See also**: [[R010]], [[R015]], [[R018]], [[R019]], [[herdr-delegate]]

## Sources

- `.claude/skills/secretary-routing/SKILL.md` — skill definition
- Content-drift resync 2026-12-14 (#2065): added the herdr Delegation section (idle-agent check via `herdr-delegate`, default roles, R010/R009 unchanged).
