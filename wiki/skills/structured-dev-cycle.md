---
title: Structured Dev Cycle
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/structured-dev-cycle/SKILL.md
related:
  - [[skills/deep-plan|deep-plan]]
  - [[dev-review]]
  - [[evaluator-optimizer]]
  - [[r018]]
  - [[r009]]
  - [[r010]]
---

# Structured Dev Cycle

6-stage development cycle with stage-based tool restrictions, inspired by the Pi Coding Agent Workflow Extension.

## Overview

Plan, Verify Plan, Implement, Verify Implementation, Compound, Done. Only stage 3 may Write or Edit: a `PreToolUse` hook reads the stage marker `<state-dir>/.claude-dev-stage-$PPID` and blocks them elsewhere. The hook does not see Bash, so the Bash limits (nothing modifying in stage 1, none in stages 2 and 6, only tests in 4 and 5) are instructions to follow. If the state-directory helper fails, no marker is written and the caller reports it.

Small fixes skip the cycle, 3 to 10 files use stages 1, 3, 4 and 6, and large, architectural or security-critical work uses all six, with [[dev-review]] `--multi` in the two verify stages.

## Model allocation

A stronger model before the action and a balanced or lighter one after it: opus for planning, sonnet for implementing, sonnet or haiku for checking. It can be used without the stages; [[evaluator-optimizer]] and [[skills/deep-plan|deep-plan]] use the same allocation. It replaces the removed reasoning-sandwich skill.

## Architecture check before generation

Stage 1 compares the request and target paths with patterns: skill logic in an agent, agent fields in a skill, reference prose in a skill, rule and code changes mixed (WARN), and writes across agents, skills and guides without `mgr-creator` or by the orchestrator itself (BLOCK). It is advice, without a hook, and replaces the removed pre-generation-arch-check skill.

## Key Details

- **Scope**: core
- **User-invocable**: yes
- **Version**: 1.0.0

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[skills/deep-plan|deep-plan]], [[dev-review]], [[evaluator-optimizer]]
- **See also**: [[r018]] (Agent Teams), [[r009]], [[r010]], [[guides/compound-ai-workflow]] (plan/work/review/compound workflow design)

## Sources

- `.claude/skills/structured-dev-cycle/SKILL.md`
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): took over model allocation and the architecture check.
- Sync check 2026-12-31 (v2.0.52): the source changed only its sentence on agent frontmatter `permissionMode` (it applies under a `default` or `dontAsk` parent and never raises to bypass); no statement on this page changes.
