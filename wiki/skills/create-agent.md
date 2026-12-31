---
title: Create Agent
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/create-agent/SKILL.md
related:
  - [[mgr-creator]]
  - [[R006]]
  - [[R010]]
---

# Create Agent

Create a new agent definition with proper frontmatter and skill wiring.

## Overview

Guides the creation of a new agent file in `.claude/agents/`. Validates required frontmatter fields (name, description, model, tools), auto-discovers relevant skills and guides, writes the agent file via `mgr-creator`, and updates the routing table. The skill template now starts with that frontmatter (`name` equal to the file name; `tools` only what the agent needs). A listed skill with `disable-model-invocation: true` is not preloaded, so the agent body starts by reading its `SKILL.md`. The `mgr-supplier:audit` run is requested from the orchestrator (a subagent starts no agent), so the result is reported as audit pending. Enforces R006 separation of concerns — agent body describes purpose and workflow, not detailed instructions. All file writes go through `mgr-creator` (R010 Protected Paths).

## Key Details

- **Scope**: harness
- **User-invocable**: yes
- **Command**: `/omcustom:create-agent`
- **Effort**: not specified

## Relationships

- **Used by agents**: [[mgr-creator]]
- **Related skills**: [[audit-agents]], [[update-docs]], [[sauron-watch]]
- **See also**: [[R006]], [[R010]], [[mgr-creator]]

## Sources

- `.claude/skills/create-agent/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, after review): non-preloaded skills are read by the agent; the audit is requested from the orchestrator.
