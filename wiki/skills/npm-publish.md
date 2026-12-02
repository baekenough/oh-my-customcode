---
title: NPM Publish
type: skill
updated: 2026-12-02
sources:
  - .claude/skills/npm-publish/SKILL.md
related:
  - [[tool-npm-expert]]
  - [[npm-version]]
  - [[npm-audit]]
---

# NPM Publish

Deploy packages to the npm registry with pre-publish checks.

## Overview

Automates npm package publishing: pre-publish checks (audit, tests, build), version bump confirmation, registry authentication, `npm publish` execution, and post-publish verification. Supports dry-run mode. Enforces that audit passes before publish.

## Key Details

- **Scope**: package
- **User-invocable**: yes
- **Command**: `/omcustom:npm-publish`
- **Effort**: not specified

## Relationships

- **Used by agents**: none declared — `.claude/agents/tool-npm-expert.md` has no `skills:` frontmatter and the skill source names no agent; [[tool-npm-expert]] covers the same Publish/Version/Audit modes separately
- **Related skills**: [[npm-version]], [[npm-audit]]
- **See also**: [[R001]]

## Sources

- `.claude/skills/npm-publish/SKILL.md` — skill definition
