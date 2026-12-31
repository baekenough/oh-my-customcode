---
title: Optimize Bundle
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/optimize-bundle/SKILL.md
related:
  - [[tool-optimizer]]
  - [[optimize-analyze]]
---

# Optimize Bundle

Reduce bundle size through code splitting, tree shaking, and dependency optimization.

## Overview

Applies bundle size optimizations based on analysis findings: dynamic imports for code splitting, tree shaking configuration, dependency replacement (lighter alternatives), lazy loading for routes and components, image optimization, and dead code elimination. Works from `optimize-analyze` output. Delegates file modifications to `lang-typescript-expert` or `fe-vercel-agent`.

## Key Details

- **Scope**: core
- **User-invocable**: yes
- **Command**: `/optimize-bundle`
- **Effort**: not specified

## Relationships

- **Used by agents**: [[tool-optimizer]]
- **Related skills**: [[optimize-analyze]] (also the `--report` mode), [[web-design-guidelines]]
- **See also**: [[R005]]

## Sources

- `.claude/skills/optimize-bundle/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): links to merged or removed skills point to their successors.
- Sync check 2026-12-31 (v2.0.52): the source now says tool-optimizer must not modify source code, an instruction and not a technical limit; no statement on this page changes.
