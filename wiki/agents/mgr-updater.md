---
title: mgr-updater
type: agent
updated: 2026-12-31
sources:
  - .claude/agents/mgr-updater.md
related:
  - [[mgr-creator]]
  - [[mgr-supplier]]
  - [[mgr-sauron]]
---

# mgr-updater

External source synchronization specialist for updating agents, skills, and guides from their upstream sources by checking versions and applying updates safely with backup/rollback.

## Overview

`mgr-updater` keeps externally-sourced components (agents/skills/guides with `source.type: external` in frontmatter) in sync with their upstream repositories. It scans for external sources, reads current version metadata, checks the upstream for newer versions, fetches and applies updates, and records the new version and timestamp. All updates are done with backup creation and rollback capability on failure.

That flow is only for external sources; a documentation sync follows `update-docs` alone (also used for the R017 verification workflow). With `--check`, or when only a check was asked for, it compares, reports and stops without fetching, installing or writing. In the root `CLAUDE.md` it changes only the counts and reports other text changes for [[arch-documenter]]. It cannot start other agents, so a needed `mgr-supplier:audit` is requested from the orchestrator.

**First step:** the agent Reads the SKILL.md the task uses and follows it: `update-external` for external sources, `update-docs` for documentation sync, both when the task covers both, none when neither describes it (for example dependency or root config files). Claude Code does not preload a skill that sets `disable-model-invocation: true`, even when `skills:` lists it. If a needed file cannot be read, it says so in its report and does not rebuild the procedure from memory.

## Key Details

- **Model**: claude-sonnet-5-6
- **Domain**: universal
- **Tools**: Read, Write, Edit, Grep, Glob, Bash
- **Skills**: `update-external`, `update-docs`
- **Memory**: local (`.claude/agent-memory-local/mgr-updater/`, git-untracked; migrated from `project` scope in v1.1.13 / #1468, CC v2.1.202~207 compat pass)
- **Effort**: medium
- **Limitations**: cannot create new agents, cannot modify rules

## Relationships

- **Depends on**: `update-external` skill, `update-docs` skill, upstream source URLs in agent/skill frontmatter
- **Used by**: [[mgr-sauron]] (Phase 1 docs sync check), `/omcustom:update-external` command, `/omcustom:update-docs` command
- **See also**: [[mgr-creator]] (creates new external agents), [[mgr-supplier]] (post-update validation), [[mgr-sauron]] (verification pipeline)

## Sources

- `.claude/agents/mgr-updater.md` — agent definition
