---
title: Claude Code Bible
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/claude-code-bible/SKILL.md
related:
  - [[mgr-claude-code-bible]]
  - [[R006]]
---

# Claude Code Bible

Fetch Claude Code official documentation into local reference files.

## Overview

`/claude-code-bible update` runs `scripts/fetch-docs.cjs`, which reads `https://code.claude.com/docs/llms.txt` and saves each listed page as Markdown under `~/.claude/references/claude-code/` (`--output` changes the folder). The cache is fresh for 24 hours unless `--force` is given. `last-updated.txt` is written only when every page of a nonempty index was saved; a failed page or an empty index removes it. Exit code 0 means all pages were saved or the cache is fresh; 1 means a page failed, the index held no URL, or a fatal error stopped the run. Used by `mgr-claude-code-bible` for spec compliance checks.

## Key Details

- **Scope**: core
- **User-invocable**: yes
- **Command**: `/claude-code-bible`
- **Argument hint**: `update [--force]`
- **Effort**: not specified

## Relationships

- **Used by agents**: [[mgr-claude-code-bible]]
- **Related skills**: [[sauron-watch]], [[update-docs]]
- **See also**: [[R006]], [[R017]]

## Sources

- `.claude/skills/claude-code-bible/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): header fields match the frontmatter.
