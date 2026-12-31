---
title: Research
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/research/SKILL.md
related:
  - [[skills/deep-plan|deep-plan]]
  - [[result-aggregation]]
  - [[R018]]
---

# Research

10-team parallel deep analysis with cross-validation for complex research tasks.

## Overview

Spawns 10 parallel research agents (Agent Teams when available, R018) to analyze a topic from different angles simultaneously. Each team investigates a specific aspect (architecture, security, performance, ecosystem, etc.), then a synthesizer agent aggregates findings with cross-validation. Produces a comprehensive research report saved to `.claude/outputs/`. Designed for complex architectural decisions or technology evaluations. Team members use their own Agent tool access and deliver results via `SendMessage` only when their tool set includes them; otherwise they fall back to a file-channel handoff (artifact file path) relayed by the orchestrator ([[R018]] "멤버 도구 부재 시 대체 규약", #1817). Per-call `mode: "bypassPermissions"` is required on CC < 2.1.212 and ignored on 2.1.212+, where subagents inherit the parent session's permission mode (agent frontmatter `permissionMode` applies only under a `default` or `dontAsk` parent, never raising the mode to `bypassPermissions`); verify the effective mode before unattended runs ([[r010]] "Universal bypassPermissions", #1818).

## Key Details

- **Scope**: core
- **User-invocable**: yes
- **Command**: `/research`
- **Argument hint**: `<topic-or-url> [--force]`
- **Effort**: not specified

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[skills/deep-plan|deep-plan]], [[result-aggregation]], [[pipeline]]
- **See also**: [[R018]], [[R009]]

## Sources

- `.claude/skills/research/SKILL.md` — skill definition (sensitive-path bypass documented #1045; the `teams-compatible` flag added then was removed in v2.0.52)
- Content-drift resync 2026-10-25 (v2.0.6, #1879): source edited (shell-block arg placeholders / USD n wording); no wiki-stated claim changed.
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): the skill has no `context: fork`.
