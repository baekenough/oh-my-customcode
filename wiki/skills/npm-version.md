---
title: NPM Version
type: skill
updated: 2027-01-02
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

Manages semantic versions for npm packages. Its workflow reads the current version from `package.json`, determines the bump type (`major`, `minor` or `patch`), updates every version file, updates `CHANGELOG.md` only if the project still keeps it (this repository deprecated it in v1.1.14), creates a version commit and optionally creates a git tag. `--no-tag` skips the tag and `--no-commit` only updates files (no commit, no tag). A tag is created only after a successful commit, and not where a workflow creates it. A tag that already exists on the remote is never deleted or moved: the skill stops and reports. Its failure output hints "Ensure clean git working directory".

This repository has three version files that must agree: `package.json`, `templates/manifest.json` (the `.version` field only) and `.omcustom.lock.json` (rebuilt by `bun run build`, never by hand); `CI=true bash .github/scripts/verify-version-sync.sh` must exit 0 before the commit (without `CI=true` a missing `jq` or lock file only warns). The skill does not push: a push follows a full `mgr-sauron:watch` PASS on the committed tree ([[R017]]).

Where `scripts/generate-retired-template-paths.ts` exists, `templates/shipped-content.json` belongs to the bump too: the new version makes this list stale, and the version check does not read it. After the bump of `package.json` and `templates/manifest.json` and before the build, `git fetch --tags origin && bun run scripts/generate-retired-template-paths.ts` generates it again (the generator reads the local tags). If this command exits with any code but 0 (fetch or generator), the skill stops and reports, and never runs the generator without the fetch: a list made with missing tags is wrong. `bun run scripts/generate-retired-template-paths.ts --check` must exit 0 before the version commit; otherwise there is no commit and the generation is repeated. The list is staged with the version files, and again after a repeated generation.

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
- Content-drift resync 2026-12-31 (v2.0.52): three version files, CHANGELOG check and no push.
- Content-drift resync 2026-12-31 (v2.0.52, after review): `--no-commit`, `CI=true` for the check and no remote tag deletion.
- Content-drift resync 2027-01-02 (v2.0.54): the list of shipped content belongs to the bump where its generator exists.
- Content-drift resync 2027-01-02 (v2.0.55): a failed tag fetch or generator stops the bump.
