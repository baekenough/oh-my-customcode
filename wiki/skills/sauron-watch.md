---
title: Sauron Watch
type: skill
updated: 2027-01-02
sources:
  - .claude/skills/sauron-watch/SKILL.md
related:
  - [[mgr-sauron]]
  - [[audit-agents]]
  - [[fix-refs]]
  - [[update-docs]]
  - [[R017]]
  - [[R010]]
  - [[R023]]
---

# Sauron Watch

Full R017 structural verification — the all-seeing eye for system integrity.

## Overview

Runs the complete R017 verification before structural commits and right before every push (the push gate, #1993): Phase 1 (5 rounds of manager verification via `mgr-supplier:audit` and `mgr-updater:docs`), Phase 2 (3 rounds of deep review — workflow alignment, reference verification, philosophy compliance), Phase 2.5 (documentation accuracy), Phase 3 (fix issues), Phase 4 (commit ready). Delegated to `mgr-sauron`. Verification steps in every phase run only the read-only check form of a sync command (for example `bun run sync:hooks -- --check`), never the write-capable form (`bun run sync:hooks`); a write-capable sync is a fix and belongs only to the Round 1-4 "Fix" items and Phase 3 auto-fix, and only when the delegation allows edits. When the delegation forbids edits, no phase fixes in place and drift is reported instead. When a fix changes files, `mgr-sauron` neither commits nor re-dispatches itself ([[R010]] Core Rule): it reports the changed files and returns to the orchestrator, which delegates the commit to [[mgr-gitnerd]] and re-dispatches the watch — on the new HEAD for a push-gate run, on the final tree before the commit for a commit-gate run (Post-Gate Scope-Expansion Re-Run). Phase 3's checklist now says to re-run verification whenever a fix changed files, not only after major fixes. The report ends with `HEAD: <git rev-parse HEAD>` taken after Phase 3 auto-fixes, `Tree: clean|dirty` (`clean` only when `git status --porcelain --untracked-files=no` prints nothing) and `Verdict: PASS|FAIL`; `PASS` with `Tree: dirty` is not push-eligible. `mgr-sauron` writes the report to `.claude/outputs/sessions/{YYYY-MM-DD}/sauron-<short HEAD>.md` and returns that path, which a push delegation to [[mgr-gitnerd]] must cite ([[R017]]). "When the delegation names another location for the verdict file (for example a `mktemp -d` directory), mgr-sauron writes the report there instead and returns that path"; the `HEAD:`, `Tree:` and `Verdict:` lines stay the same (#2035). The workflow intro now points to the 「Output Format」 section for the verdict location. That directory stays until the push that cites it has read the verdict file; after that its maker removes it ([[r002]] 「File Access」, [[r009]]: only what the agent made itself, by exact path, through the safe wrapper). A directory of uncertain origin stays and is reported. The name references the "all-seeing eye" metaphor for system integrity.

The skill applies R023 shift-left to avoid redundant LLM re-spawns: Round 3-4 (re-verify) is **conditionally skipped** when Round 1-2 returned 0 issues, and Round 5's count/sync checks are **substituted by deterministic scripts** (`verify-template-sync.sh`, `verify-wiki-sync.sh`, `verify-version-sync.sh`, `validate-docs.ts`, `sync-source-lockfile.ts --check`, `security-audit.sh`, pre-commit count-coverage hook, `omcustom doctor`) instead of re-deriving the same check via an LLM.

Round 5 also checks that `.omcustom.lock.json` matches the tree (`bun run scripts/sync-source-lockfile.ts --check`, read-only, as CI's Version Sync job does; on failure `bun run build` and stage the lockfile; skipped where the script does not exist). Every report, whatever the verdict, carries the line `CI jobs whose local equivalent was not run:` listing the push/PR jobs from `.github/workflows/` whose local command the watch did not run (`none` or `no CI workflow` otherwise); a listed job does not by itself change the `Verdict:` (#2082), except a required check that has a local equivalent (below).

**Required checks (#2146)**: the required contexts are read with `gh api repos/{owner}/{repo}/branches/<base>/protection/required_status_checks --jq .contexts`. For a required job with a local equivalent, the verdict is not PASS unless every command of that job has passed on the verified tree at the CI standard or stricter (exit code, thresholds), run by the watch or supplied as evidence. At the commit gate only, a command the pre-commit hook will run on this commit at that standard does not block (listed as `<job> (left to the pre-commit hook)`); the push gate needs evidence for the same HEAD. What the hook skips or relaxes needs separate evidence. If the list cannot be read, every job with a local equivalent counts as required; a job needing a container, a local registry, a server or secrets has none.

**Dependency security audit (#2146)**: a Round 5 `[script]` item runs `bash .github/scripts/security-audit.sh` when the repository has it (needs the package registry). Any non-zero exit, a failed request or an unfinished audit included, is not a pass, and the commit-gate exception above does not apply to it.

Two Round 5 criteria were tightened. Memory checks follow R006: `memory` is an optional frontmatter field, its value (project|user|local) is validated only when present, and a missing field is not a finding. A new `[script]` item checks for template orphans in installed projects by consuming the `Orphans` result of `omcustom doctor`; "lock N/N match" alone is not evidence of no leftovers, since owned leftovers show up as matching lock entries. In the source repo this item is covered by `verify-template-sync.sh` mirror parity.

Phase 2 also runs four structural lints — Routing Coverage, Orphan Skill Detection, Circular Dependency Check, and Context Fork Cap Verification (ERROR at >12, WARN at ≥8; the count comes from the "Actual fork skill count" line of `.github/scripts/verify-fork-list.sh`, or, where the script does not exist, from the frontmatter only by the same rules; a failed count is reported as unknown) — plus an advisory Spec Density Check (agent body LOC vs referenced skill LOC ratio; WARN above 0.5). Lints are advisory except circular-dependency and fork-cap-exceeded, which are ERROR-level and should block commit. A cycle counts only when delegation really returns to its start. Wrong references in agent and skill files are reported for `mgr-creator`, not auto-fixed, and the three `verify-*.sh` sync scripts run with `CI=true`.

## Key Details

- **Scope**: harness
- **User-invocable**: yes
- **Command**: `/omcustom:sauron-watch`
- **Effort**: not specified

## Relationships

- **Used by agents**: [[mgr-sauron]]
- **Related skills**: [[audit-agents]], [[fix-refs]], [[update-docs]]
- **See also**: [[R017]] (verification phases this skill implements), [[R010]] (commit/push gating), [[R023]] (shift-left conditional-skip and deterministic-script substitution)

## Sources

- `.claude/skills/sauron-watch/SKILL.md` — skill definition
- Content-drift resync 2026-12-02 (v2.0.32, #1993): description and purpose now cover the push gate; the report format gained the `HEAD:`, `Tree:` and `Verdict:` lines and the verdict file path.
- Content-drift resync 2026-12-07 (v2.0.33): read-only check forms in all phases, fix-only write-capable syncs, no self-commit/re-dispatch after a fix, and re-run whenever a fix changed files.
- Content-drift resync 2026-12-08 (v2.0.34, #2035): the verdict file goes to a location the delegation names (for example a `mktemp -d` directory) when one is given, with the report lines unchanged; that directory is not removed by mgr-sauron or any agent before the push delegation has read it (R001); the workflow intro now points to 「Output Format」.
- Content-drift resync 2026-12-22 (v2.0.43): added the lockfile `--check` item and the fixed "CI jobs whose local equivalent was not run" report line (#2082).
- Content-drift resync 2026-12-30 (#2146): added the Round 5 dependency security audit item and the required-check verdict rule.
- Content-drift resync 2026-12-31 (v2.0.51): the maker removes a named verdict directory after the citing push has read it.
- Content-drift resync 2026-12-31 (v2.0.52): the fork count comes from `verify-fork-list.sh`.
- Content-drift resync 2026-12-31 (v2.0.52, after review): frontmatter-only fork count; wrong references go to `mgr-creator`.
- Content-drift resync 2027-01-02 (temp file exception): a verdict directory that the delegation named is removed by its maker after the push has read it, as the temp file exception of [[r001]] says.
