---
title: Wiki RAG
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/wiki-rag/SKILL.md
related:
  - [[wiki]]
  - [[wiki-curator]]
---

# Wiki RAG

Use the project wiki as a RAG knowledge source — search wiki pages to answer codebase questions before exploring raw files.

## Overview

When users ask about project architecture, agent roles, or rule behavior, wiki-rag searches wiki/index.yaml for relevant pages, reads them in parallel, and synthesizes an answer with citations. Intent detection proposes it by the confidence of its own calculation (R015; a keyword alone is 40): >= 90% invoke, 70-89% confirm first, below 70% list options. Falls back to raw codebase exploration when wiki coverage is insufficient.

Each query is logged: the orchestrator delegates to [[wiki-curator]], which appends one `jq`-built line to `wiki/log.jsonl` ([[r010]]).

## Key Details

- **Scope**: core
- **User-invocable**: yes
- **Effort**: medium
- **Command**: `/omcustom:wiki-rag`

## Relationships

- **Depends on**: [[wiki]], [[wiki-curator]]
- **Related**: [[intent-detection]]
- **See also**: [[r022]]

## Sources

- `.claude/skills/wiki-rag/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, after review): the trigger table carries no confidence values.
