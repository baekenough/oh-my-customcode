---
title: Omcustom Release Notes
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/omcustom-release-notes/SKILL.md
related:
  - [[mgr-gitnerd]]
  - [[release-plan]]
  - [[deep-verify]]
---

# Omcustom Release Notes

Generate structured release notes from git history and closed issues.

## Overview

Generates release notes (`/omcustom-release-notes <version> [--previous-tag <tag>]`) by reading git log between two refs and fetching closed GitHub issues. The previous tag is the given one or else the highest release tag below the version; a missing or not-older tag stops the run before `git log`, and the range ends at the version tag or at `HEAD`. For a project's first release, `FIRST_RELEASE=1` with no previous tag covers the whole history and all issues closed up to then. Closed issues are selected for every version in the range: from its milestone when that has closed issues, else by closing time, leaving out issues that belong to another version milestone. By time, each issue goes to one release only: the first tag whose limit is not before the closing time, where the limit is 10 minutes after the tag's commit but never later than the next tag (an untagged release takes what follows the last limit, with `HEAD` as the next tag). A list reaching 1000 issues stops the run. Organizes changes into sections: Breaking Changes, New Features, Bug Fixes, Improvements, and Internal. Supports conventional commit parsing and issue label filtering. Output formatted for GitHub Releases. Delegates git operations to `mgr-gitnerd`.

## Key Details

- **Scope**: harness
- **User-invocable**: yes
- **Command**: `/omcustom-release-notes`
- **Effort**: not specified

## File-Based Apply

The orchestrator hands the generated notes text to mgr-gitnerd, which writes it with its Write tool to a delegation-unique, git-ignored notes file and pass its path using `--notes-file` for release creation or editing. Never inline notes containing shell syntax. The tracked `release_notes.md` remains a review output and is not the apply input. See [source skill](../../.claude/skills/omcustom-release-notes/SKILL.md), [[pipeline]], and [[r010]].

## CHANGELOG Promotion and Backfill

The backfill script lives with the skill at `.claude/skills/omcustom-release-notes/scripts/backfill_changelog.py` (tests in `tests/unit/skills/test_backfill_changelog.py`, not installed with the skill). Phase 5 (promoting `## [Unreleased]` into a versioned section) and Backfill Mode (bulk history generation) both start with a deprecated-CHANGELOG precondition: count the lines matching `^## \[Deprecated` in CHANGELOG.md. A count of 1 or more means the CHANGELOG is deprecated (this repository, since v1.1.14, #1503), so both are skipped and CHANGELOG.md is not edited. A count of 0 means the CHANGELOG is maintained and they may run. A missing CHANGELOG.md yields no count, which also means skip.

Actors follow [[r010]] Root Meta-File Delegation: [[arch-documenter]] edits CHANGELOG.md; [[mgr-gitnerd]] commits, and for Backfill runs the script with `--output` naming a new file: the script only creates it, and exits with an error, leaving the file unchanged, when it already exists (CHANGELOG.md included). The orchestrator runs neither. In the release flow, Phase 5 is skipped when the CHANGELOG is deprecated.

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[release-plan]], [[mgr-gitnerd]]
- **See also**: [[R020]]

## Sources

- `.claude/skills/omcustom-release-notes/SKILL.md` — skill definition
- Content-drift resync 2026-11-05 (v2.0.14, #1906 A-3): the source now states that the notes file is written by mgr-gitnerd with its Write tool (Direct, File and Update apply paths); the orchestrator hands over the notes text and does not write the file itself (R010 "Exception: Simple Tasks").
- Content-drift resync 2026-11-06 (v2.0.16): Phase 5 and Backfill Mode gained the deprecated-CHANGELOG precondition (count of 1 or more skips; missing CHANGELOG.md skips) and named actors (arch-documenter edits CHANGELOG.md; mgr-gitnerd runs the backfill script with `--output` and commits).
- Content-drift resync 2026-11-09 (v2.0.18, #1917): the source `### Output` citation of `scripts/backfill_changelog.py` dropped its line numbers and keeps the content anchor; the page never cited those lines, so only `updated` changed.
- Content-drift resync 2026-12-31 (v2.0.52): milestone-based issue selection, `--previous-tag` checks and the new backfill script path.
- Content-drift resync 2026-12-31 (v2.0.52, after review): first release, issue limits between releases and the refusal of an existing `--output` file.
- Sync check 2026-12-31 (v2.0.52): the source changed only its sentence on agent frontmatter `permissionMode` (it applies under a `default` or `dontAsk` parent and never raises to bypass); no statement on this page changes.
