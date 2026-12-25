---
title: Wiki
type: skill
updated: 2026-12-25
sources:
  - .claude/skills/wiki/SKILL.md
related:
  - [[arch-documenter]]
  - [[update-docs]]
---

# Wiki

Generate and maintain a persistent wiki from agents, skills, rules, and guides.

## Overview

Generates and maintains the `wiki/` directory by reading agent definitions, skill SKILL.md files, rules, and guides, then producing structured markdown wiki pages. Each page follows a standard template with frontmatter, overview, key details, relationships, and sources sections. Supports incremental updates (only regenerate changed files) and cross-linking via wikilinks.

All `wiki/` writes go through the [[wiki-curator]] agent ([[r010]], [[r022]]). A full update splits the categories across parallel curators (default 4, hard cap 5), each writing only its own pages; one curator then updates `index.yaml` and appends to `wiki/log.jsonl`, the append-only operation log with one JSON object per line.

## Key Details

- **Scope**: harness
- **User-invocable**: yes
- **Command**: `/omcustom:wiki`
- **Effort**: not specified

## Relationships

- **Used by agents**: [[wiki-curator]] (all writes), orchestrator
- **Related skills**: [[update-docs]], [[audit-agents]]
- **See also**: [[R006]]

## Sources

- `.claude/skills/wiki/SKILL.md` — skill definition
