---
title: NPM Version
type: skill
updated: 2026-12-07
sources:
  - .claude/skills/npm-version/SKILL.md
related:
  - [[tool-npm-expert]]
  - [[npm-publish]]
  - [[omcustom-release-notes]]
---

# NPM Version

Semantic version management for npm packages.

## Overview

Manages semantic versions for npm packages. Its workflow reads the current version from `package.json`, determines the bump type (`major`, `minor` or `patch`), updates the `package.json` version field, updates `CHANGELOG.md` if it exists, creates a version commit and optionally creates a git tag. `--no-tag` skips the tag and `--no-commit` skips the commit (files only). Its failure output hints "Ensure clean git working directory".

When working with `auto-tag.yml` (automatic tag creation on release PR merge), `.npmrc` has `git-tag-version=false`, so `npm version` creates no local tag; `auto-tag.yml` creates the tag on the merge commit when a `release/*` PR is merged to `develop`, and tags are not pushed manually. `release.yml` then triggers on the tag for the GitHub Release and npm publish.

## Key Details

- **Scope**: package
- **User-invocable**: yes
- **Command**: `/omcustom:npm-version`
- **Effort**: not specified

## Relationships

- **Used by agents**: none declared — `.claude/agents/tool-npm-expert.md` has no `skills:` frontmatter and the skill source names no agent; [[tool-npm-expert]] covers the same Publish/Version/Audit modes separately
- **Related skills**: [[npm-publish]], [[omcustom-release-notes]]
- **See also**: [[R017]]

## Sources

- `.claude/skills/npm-version/SKILL.md` — skill definition
- Content-drift resync 2026-12-07 (#2022): removed clauses the source does not support (semver validation, uncommitted-change check, `mgr-gitnerd` delegation, publish-workflow trigger, generated changelog entry, unconditional tag).
