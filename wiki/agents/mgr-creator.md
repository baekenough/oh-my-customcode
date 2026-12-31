---
title: mgr-creator
type: agent
updated: 2026-12-31
sources:
  - .claude/agents/mgr-creator.md
related:
  - [[mgr-sauron]]
  - [[mgr-supplier]]
  - [[mgr-updater]]
  - [[arch-documenter]]
---

# mgr-creator

Agent creation specialist that follows R006 design guidelines, auto-researches authoritative references before creating agents, and supports dynamic agent creation as a routing fallback.

## Overview

`mgr-creator` is the **only** agent permitted to create files in `.claude/agents/*.md`, `.claude/skills/*/SKILL.md`, and `guides/*/` (new directories) per R010 Protected Paths. It operates in two modes:

- **Explicit mode** (`/omcustom:create-agent`): Follows a full research-driven workflow (Research → Create → Generate content → Auto-discover → Validate)
- **Dynamic mode** (routing fallback): When no existing agent matches a task, receives detected domain/keywords, auto-discovers relevant skills and guides, and creates a minimal viable agent immediately without user confirmation


**First step:** the agent Reads `.claude/skills/create-agent/SKILL.md` before anything else and follows it together with its workflow. Claude Code does not preload a skill that sets `disable-model-invocation: true`, even when `skills:` lists it. If the file cannot be read, it says so in its report and does not rebuild the procedure from memory.

## Key Details

- **Model**: claude-sonnet-5-6
- **Domain**: universal
- **Tools**: Read, Write, Edit, Grep, Glob, Bash
- **Skills**: `create-agent`
- **Memory**: local (own agent memory; changed from `project` in v1.1.13 / #1468)
- **Effort**: high

## Creation Workflow

1. Research authoritative references (official docs, style guides)
2. Create `.claude/agents/{name}.md` with proper R006 frontmatter
3. Auto-discover and link relevant skills from `.claude/skills/`
4. Agent auto-discovered by routing; no registry update needed
5. Validate the frontmatter and that every listed skill and guide exists. It cannot start other agents: where the skill says to run `mgr-supplier:audit`, it asks the orchestrator for it in its report and does not report it as passed

## Relationships

- **Depends on**: `create-agent` skill, `.claude/skills/` and `guides/` for auto-discovery
- **Used by**: R010 (Protected Paths rule), routing skills (dynamic fallback), `/omcustom:create-agent` command
- **See also**: [[mgr-supplier]] (post-creation validation), [[mgr-sauron]] (structural integrity check), [[mgr-updater]] (external agent updates), [[guides/agents-md-quality]] (quality criteria for agent files)

## Sources

- `.claude/agents/mgr-creator.md` — agent definition
