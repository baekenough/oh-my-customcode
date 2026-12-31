---
title: Wiki
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/wiki/SKILL.md
related:
  - [[arch-documenter]]
  - [[update-docs]]
---

# Wiki

Generate and maintain a persistent wiki from agents, skills, rules, and guides.

## Overview

Generates and maintains the `wiki/` directory from agent definitions, skills (with the other `*.md` files of each skill folder), rules, every file of a guide folder, pipeline workflows and `CLAUDE.md`, which belongs to `wiki/architecture/overview.md`. Pages have frontmatter, overview, key details, relationships and sources, cross-linked with wikilinks. Updates are incremental: before any source is read, a snapshot of all source hashes is compared with `wiki/.source-hashes.json` (new, changed, deleted); dates do not decide. A page is deleted only after checking that its source really does not exist.

All `wiki/` writes go through the [[wiki-curator]] agent ([[r010]], [[r022]]). A full update splits the categories across parallel curators (default 4, hard cap 5), each writing only its own pages; one curator then updates `index.yaml` and appends to `wiki/log.jsonl`, the append-only operation log with one JSON object per line, then records the snapshot of the start of the run in `wiki/.source-hashes.json` as the last write ([[r022]]), never newly made hashes; the comparison runs once more afterwards. On a first run every source is new; a damaged manifest is no first run and fails. Ingest records only when no printed source is left uningested, and lint judges staleness by the same hashes. Projects without the hash script compare against the last commit of each page.

## Key Details

- **Scope**: core
- **User-invocable**: yes
- **Command**: `/omcustom:wiki`
- **Effort**: high

## Relationships

- **Used by agents**: [[wiki-curator]] (all writes), orchestrator
- **Related skills**: [[update-docs]], [[audit-agents]]
- **See also**: [[R006]]

## Sources

- `.claude/skills/wiki/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, after review): snapshot from the start of the run, first run, checked page deletion and the `CLAUDE.md` page.
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): header fields match the frontmatter.
