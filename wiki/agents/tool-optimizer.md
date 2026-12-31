---
title: tool-optimizer
type: agent
updated: 2026-12-31
sources:
  - .claude/agents/tool-optimizer.md
related:
  - [[fe-vercel-agent]]
  - [[lang-typescript-expert]]
  - [[tool-npm-expert]]
  - [[fe-design-expert]]
---

# tool-optimizer

Bundle size and performance analysis specialist for detecting dead code, verifying tree-shaking, profiling application performance, and providing actionable optimization recommendations — without modifying source code.

## Overview

`tool-optimizer` analyzes application bundles, dependency graphs, and performance characteristics across all major bundlers (Webpack, Rollup, Vite, esbuild). It operates in three modes: Analyze (bundle composition, size metrics, unused code), Optimize (identify opportunities, prioritize by impact, return the change list to the orchestrator; the specialist it names changes the source, and the agent rebuilds and verifies when sent back), and Report (`optimize-analyze --report`: collect metrics, compare baselines, generate recommendations). It must not change source or project files and only reports; it writes build output, reports and its own memory. This is an instruction, not a technical limit, since `memory` gives it Write and Edit and Bash can write too.

Uses two skills: `optimize-analyze` and `optimize-bundle`.

**First step:** when the task is to optimize, the agent first Reads `.claude/skills/optimize-bundle/SKILL.md` and follows it. Claude Code does not preload a skill that sets `disable-model-invocation: true`, even when `skills:` lists it. If the file cannot be read, it says so in its report and does not rebuild the procedure from memory.

## Key Details

- **Model**: claude-sonnet-5-6
- **Domain**: universal
- **Tools**: Read, Grep, Glob, Bash
- **Skills**: `optimize-analyze`, `optimize-bundle`
- **Memory**: local (`.claude/agent-memory-local/tool-optimizer/`, git-untracked — since v1.1.13, #1468)
- **Effort**: medium
- **Permission Mode**: bypassPermissions
- **Limitations**: must not modify source code (instruction only)

## Relationships

- **Depends on**: `optimize-analyze` skill, `optimize-bundle` skill
- **Used by**: `/optimize-analyze` (with `--report`) and `/optimize-bundle` commands, `dev-lead-routing` (performance optimization tasks)
- **See also**: [[fe-vercel-agent]] (React/Next.js optimization), [[lang-typescript-expert]] (TS build configuration), [[tool-npm-expert]] (dependency audits), [[fe-design-expert]] (use tool-optimizer for performance, not fe-design-expert)

## Sources

- `.claude/agents/tool-optimizer.md` — agent definition
