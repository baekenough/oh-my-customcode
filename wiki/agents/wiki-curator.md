---
title: Wiki Curator
type: agent
updated: 2026-12-31
sources:
  - .claude/agents/wiki-curator.md
related:
  - [[wiki]]
  - [[wiki-rag]]
  - [[r022]]
  - [[r010]]
  - [[compilation-metaphor]]
---

# Wiki Curator

Dedicated agent for wiki file operations — creates, updates, and maintains wiki/ markdown pages.

## Overview

All wiki/ directory writes go through this agent per R010 delegation rules (Protected Paths excluded — wiki-curator is the standing specialist for the `wiki/` directory itself). The orchestrator reads wiki pages freely but never writes them directly. wiki-curator handles page CRUD, index.yaml/log.jsonl maintenance, cross-reference management (`[[wikilink]]` + standard markdown links), and lint fixes. It also generates synthesis pages (architecture, workflows, concepts) that summarize multiple sources rather than mirroring a single file.

## Workflow Patterns

| Pattern | Steps |
|---------|-------|
| Single Page Update | Read source → read existing page → diff → write with fresh `updated` date → propagate cross-refs |
| Batch Update (Category) | Glob category sources → find new, changed and deleted sources by content hash (SHA-256 in `wiki/.source-hashes.json`, not dates; `wiki` skill, full update, Step 2), unless the delegation gives the list and the snapshot path → write only changed/new pages, handle deleted ones by that step's table → batch-update index.yaml → manifest last |
| Parallel Batch Member | When the delegation says other curators work in parallel: write only the assigned category's pages and skip the index.yaml, log.jsonl and `.source-hashes.json` updates; one curator does all three after all have finished |
| Lint Fix | Receive findings from orchestrator → remove orphans, repair broken refs, refresh stale pages → append to log.jsonl |

## Manifest Reseed

The manifest written is the snapshot that the comparison (Step 2) made before the first source was read, never newly made hashes: a source that changed while its page was written would then look up to date. Without such a snapshot the comparison is run before starting. Step 6 records all sources at once, so it runs only when every printed source was handled; otherwise, or if the comparison failed, the curator reports the list and leaves `wiki/.source-hashes.json` as it is. On a first run there is no manifest: every source is printed as `new` and the snapshot becomes the first manifest. The same holds for a single page, a category, an ingest and a lint fix.

## Key Details

- **Model**: claude-sonnet-5-6 | **Domain**: universal | **Memory**: local (changed from `project` in v1.1.13, #1468)
- **Tools**: Read, Write, Edit, Glob, Grep, Bash
- **Effort**: medium
- **Quality bar**: valid frontmatter, 5-10 outbound cross-refs, 150-300 words (entity) / 200-400 (synthesis), purpose over enumeration
- **Limitations**: does not decide *what* to write (receives instructions from orchestrator/[[wiki]] skill), does not spawn subagents (leaf agent), never modifies source files — writes only to `wiki/`

## Relationships

- **Used by**: [[wiki]], [[wiki-rag]]
- **Related rules**: [[r010]] (delegation), [[r022]] (wiki sync)
- **See also**: [[compilation-metaphor]]

## Sources

- `.claude/agents/wiki-curator.md` — agent definition
