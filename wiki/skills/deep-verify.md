---
title: Deep Verify
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/deep-verify/SKILL.md
related:
  - [[release-plan]]
  - [[skills/deep-plan|deep-plan]]
  - [[skills/professor-triage|professor-triage]]
---

# Deep Verify

Multi-angle release quality verification before merge or deployment.

## Overview

Performs comprehensive multi-perspective verification of a release: code quality, test coverage, documentation accuracy, security posture, and release readiness. It names the target and its base first (a PR's base from `gh pr view`); branch names go only into quoted heredocs, and the files of a fix are given to the helper as a JSON array in a heredoc, never in a command. The checked-out branch is reviewed with its uncommitted and new untracked files. For a target that is not checked out, tests and fixes are skipped and the verdict is NEEDS REVIEW. Six reviewer agents run in two batches (4, then 2; [[r009]]), verification agents at most 4 at a time. Fix agents run one at a time with tests after each, and save their files with `scripts/fix-files.cjs` before and after; a fix that breaks a passing test is undone with `fix-files.cjs undo`, never by hand or with `git restore`, `git checkout --` or `git reset --hard`, which would also discard the change under review ([[r001]]). Findings are categorized CRITICAL/HIGH/MEDIUM/LOW and written to `.claude/outputs/`; used as the final gate before PR creation.

## Key Details

- **Scope**: core
- **User-invocable**: yes
- **Command**: `/deep-verify`
- **Argument hint**: `[branch|PR]`
- **Effort**: high

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[release-plan]], [[skills/professor-triage|professor-triage]], [[post-release-followup]], [[dev-review]]
- **See also**: [[R020]]

## Sources

- `.claude/skills/deep-verify/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, after review): target and base are named first; fixes are serial and undone with `fix-files.cjs`.
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): header fields match the frontmatter.
- Sync check 2026-12-31 (v2.0.52): the source changed only its sentence on agent frontmatter `permissionMode` (it applies under a `default` or `dontAsk` parent and never raises to bypass); no statement on this page changes.
