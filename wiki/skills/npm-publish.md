---
title: NPM Publish
type: skill
updated: 2026-12-07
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

Publishes a package to the npm registry with pre-publish checks. Its workflow validates the `package.json` configuration, checks the version against the registry, runs pre-publish checks (tests, lint, build), executes `npm pack` as a dry run, publishes with the appropriate dist-tag and verifies publication success. Options: `--tag` (npm dist-tag, default `latest`), `--dry-run` (run all checks without publishing), `--skip-tests` (skip test execution).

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
- Content-drift resync 2026-12-07 (#2022): removed clauses the source does not support (audit as a pre-check or publish gate, version bump confirmation, registry authentication).
