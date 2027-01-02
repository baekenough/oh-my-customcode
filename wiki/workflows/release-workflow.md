---
title: Release Workflow
type: workflow
updated: 2027-01-02
sources:
  - CLAUDE.md
  - .claude/rules/MUST-completion-verification.md
  - .claude/rules/MUST-sync-verification.md
related:
  - [[development-workflow]]
  - [[quality-workflow]]
  - [[wiki/rules/r017]]
  - [[wiki/rules/r020]]
  - [[wiki/agents/mgr-gitnerd]]
  - [[wiki/agents/mgr-sauron]]
---

# Release Workflow

Releases follow a structured pipeline from issue triage through GitHub Release creation. Every step is delegated to specialist agents; the orchestrator coordinates but never executes git commands or writes files directly.

## Overview

A release progresses through seven phases: triage → planning → implementation planning → implementation → verification → release → followup. The `professor-triage`, `release-plan`, `deep-plan`, `deep-verify`, and `post-release-followup` skills orchestrate each phase.

## Phase 1: Professor Triage

`/professor-triage` analyzes open GitHub issues against the current codebase state. It cross-references issue labels, `omc_issue_analyzer` comments, and current code to classify issues as:
- **triage-complete** (label renamed v1.1.83, #1734): triaged, but not selected into an auto-dev scope — standalone triage or deferred; collected by `/release-plan`. When `professor-triage` runs inside `pipeline auto-dev`'s triage step against a scope-selection manifest, manifest issues get `verify-ready` instead.
- **needs-work**: requires additional implementation
- **blocked**: external dependency pending

## Phase 2: Release Planning

`/release-plan` takes the given issue numbers, or all `triage-complete` issues, and groups them into release units. A release unit is a coherent set of changes that can ship together with a consistent version bump.

Output: a structured release plan with issue groupings, version number, and implementation sequence.

## Phase 3: Implementation Planning (deep-plan)

`/deep-plan` runs a research → plan → verify cycle for each release unit:
1. Research phase: parallel analysis of affected code areas
2. Plan phase: implementation steps with dependency ordering
3. Verify phase: plan validation against codebase state

## Phase 4: Implementation

Development work proceeds via the [[development-workflow]]. For release-sized changes, Agent Teams is typically required (multiple agents, review cycles).

## Phase 5: Verification (deep-verify)

`/deep-verify` runs multi-angle quality verification:
- Code correctness (compilation, tests)
- Documentation accuracy (counts, links, cross-references)
- Release criteria completeness (all issues addressed)

### R017 Sauron Verification

If the release includes structural changes (new agents, skills, guides), `mgr-sauron:watch` must pass before the commit. Separately, every push (branch, tag, or fix commit) needs its own full watch on the clean committed tree right before it (v2.0.32, #1993). The full verification protocol:

```
Phase 1: 5 manager rounds (mgr-supplier:audit + mgr-updater:docs + mgr-claude-code-bible:verify)
Phase 2: 3 deep review rounds (workflow alignment, reference integrity, philosophy compliance)
Phase 3: Fix all discovered issues
Phase 4: Commit via mgr-gitnerd
Phase 5: Push via mgr-gitnerd (only after a full sauron PASS whose verdict HEAD equals the HEAD being pushed)
```

## Phase 6: Release Execution

> **Release step 0** (#1141): a mandatory pre-check, delegated to mgr-gitnerd, moves a stale local `release` branch out of the way of `release/v*`. Since v2.0.51 it deletes the branch only when none of its commits is missing from origin, and only with `git branch -d`; otherwise it keeps the branch, reports reversible ways and stops.

> **v1.1.83 (#1733)**: before item 0, the release step now runs step **0a**, a user-execution constraint check — it reads CLAUDE.md / session memory / the entry card for any "must be run by the user, not the agent" constraint (e.g. merge/tag/publish). A covered command is NOT executed; it is presented to the user and the step stops. In an unattended run, the loop HALTS at the first covered command and holds convergence until the user runs it and confirms.

All git operations are delegated to [[wiki/agents/mgr-gitnerd]]:
1. Version bump in `manifest.json` and `package.json`
   - Where `scripts/generate-retired-template-paths.ts` exists (v2.0.54): after this bump and before the build, the tags of origin are fetched and the list `templates/shipped-content.json` is generated again. A failed fetch or generator (any exit code but 0) stops the release; the generator is not run without the fetch. Its `--check` has to give exit code 0 before the commit, and after a repeated generation the list is staged again.
2. Commit: `chore: bump version to X.Y.Z`
   - Push gate (v2.0.32, #1993): after the bump commit lands and before the push delegation, run a full `mgr-sauron:watch` on the clean committed tree. The verdict records `HEAD:`, `Tree: clean` and `Verdict: PASS`; mgr-gitnerd pushes only when it matches `git rev-parse HEAD` and the tracked tree is clean. The tag push and any CI fix-commit push pass the same gate on the new HEAD.
3. PR creation with structured body (summary, test plan)
4. PR merge after CI passes
5. GitHub Release creation with generated release notes

Release notes are generated by `/omcustom-release-notes` (git history based).

## Phase 7: Post-Release Followup

`/post-release-followup` analyzes the release workflow findings:
- Documents what worked and what didn't
- Updates process memory in `sys-memory-keeper`
- Registers genuine defects and process gaps of Medium severity or higher as GitHub issues; lower ones stay in the retrospective

**ci-check `verify-ready` cleanup (v1.1.83, #1734)**: the `ci-check` step now removes a lingering `verify-ready` label from each scoped issue closed by THIS release. This is scoped to the current release's closed issues only — bulk-removing `verify-ready` from previously closed issues is explicitly excluded (user decision).

## Completion Verification (R020)

Per [[wiki/rules/r020]], a release is only `[Done]` when:

| Criterion | Verification |
|-----------|-------------|
| All issues closed | Check GitHub issue status |
| Version bumped | Read `manifest.json` and `package.json` |
| PR merged | `gh pr view --json state` |
| GitHub Release created | `release.yml` completed AND `gh release view vX.Y.Z` shows `isDraft=false`; external automation checked (R020 matrix; details in `.claude/contexts/commit-release.md`) |

## Relationships

- **Depends on**: [[quality-workflow]] (R017 verification), [[wiki/agents/mgr-gitnerd]] (git ops), [[wiki/rules/r020]]
- **Used by**: Every version release
- **See also**: [[development-workflow]], [[wiki/agents/mgr-sauron]]

## Sources

- `.claude/rules/MUST-completion-verification.md` — R020 release criteria
- `.claude/rules/MUST-sync-verification.md` — R017 sauron verification phases
- `CLAUDE.md` — slash command descriptions for release skills
- Content-drift resync 2026-09-25 (v1.1.83, #1733/#1734): renamed the triage label to `triage-complete` in Phase 1/Phase 2 (meaning unchanged); added release step 0a (user-execution constraint check, holds an unattended loop at the first covered merge/tag/publish command) and the `ci-check` scoped `verify-ready` cleanup for this release's closed issues.
- Content-drift resync 2026-11-14 (v2.0.26, #1970)
- Content-drift resync 2026-12-02 (v2.0.32, #1993): R017 split into a commit gate and a push gate; the release flow gained the push-gate watch after the bump commit.
- Content-drift resync 2027-01-02 (v2.0.54): the list of shipped content is generated and checked after the version bump (`.claude/skills/pipeline/workflows/auto-dev/17-release.yaml`, `.claude/skills/npm-version/SKILL.md`).
- Content-drift resync 2027-01-02 (v2.0.55): a failed tag fetch or generator stops the release.
