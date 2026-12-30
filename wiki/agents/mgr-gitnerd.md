---
title: mgr-gitnerd
type: agent
updated: 2026-12-31
sources:
  - .claude/agents/mgr-gitnerd.md
  - .claude/skills/pipeline/workflows/auto-dev.yaml
  - .github/workflows/auto-tag.yml
related:
  - [[mgr-sauron]]
  - [[tool-npm-expert]]
  - [[mgr-creator]]
  - [[r001]]
  - [[r017]]
  - [[git-safety]]
---

# mgr-gitnerd

Git operations and GitHub workflow specialist for commits, branches, PRs, and history management following GitHub flow best practices and conventional commits.

## Overview

`mgr-gitnerd` is the **required** agent for ALL git operations per R010 and R017. The orchestrator must never run git commands directly — all commits, pushes, branch operations, and PRs are delegated here. A critical safety rule: pushes are refused if `mgr-sauron:watch` has not been run first (R017 enforcement).

Capabilities include conventional commit messages, branch naming enforcement, PR creation with structured descriptions, GPG/SSH signing, cherry-pick/squash/history cleanup, and conflict resolution.

## Key Details

- **Model**: claude-sonnet-5-6
- **Domain**: universal
- **Tools**: Read, Write, Edit, Grep, Glob, Bash
- **Memory**: local (`.claude/agent-memory-local/mgr-gitnerd/`, git-untracked — changed from `project` scope in v1.1.13 / #1468)
- **Effort**: medium
- **Permission Mode**: bypassPermissions
- **Limitations**: cannot modify source code, cannot create agents

## Commit Message Format

```
<type>(<scope>): <subject>

<trailer string from delegation>
```

Example trailer line: `Co-Authored-By: <model from delegation> <noreply@anthropic.com>`

Trailer rules (#1779):

- The trailer comes from the delegation prompt (which takes it from the session's attribution guidance). The agent definition and its examples never contain a model-name literal; the commit carries whatever model name the delegation's trailer string contains.
- When the delegation gives a trailer string, use it verbatim, even if the agent's own environment suggests a different attribution.
- When the delegation gives no trailer string, do not commit; stop and report that no trailer string was provided. Never invent one.

Types: feat, fix, docs, style, refactor, test, chore

## Safety Rules

- Destructive git needs an explicit approval at every call, naming command and target in the delegation ([[r001]] Destructive Git Commands): `reset --hard`, `checkout --`/`restore <path>`, `clean -fd`/`-fdx`, `branch -D` of unmerged work, any force push. A clean tree or a shown `git log` is not approval.
- Without it: stop, list what would be lost and name a reversible way (backup branch, rename, `git stash -u`).
- Never force push to main/master; elsewhere `--force-with-lease` only.
- `gh pr merge --delete-branch` runs `git branch -D` (gh 2.86.0): same rule.
- Never skip hooks without the orchestrator's prior approval ([[r010]]); create new commits, not `--amend`; check `git reflog` before declaring work lost. Origin: #1146.

For full pre-flight checks and recovery procedures, see [[git-safety]].

## Push Rules (R017)

Every push, whatever paths it changes, requires a full `mgr-sauron:watch` PASS run on the clean committed tree right before it (#1993). `mgr-gitnerd` pushes only when the delegation prompt gives the verdict file path and that file shows `HEAD:`, `Tree: clean` and `Verdict: PASS`, its `HEAD:` equals `git rev-parse "<ref>^{commit}"` of the ref being pushed (a branch's HEAD, or the commit a tag points to), and `git status --porcelain --untracked-files=no` is empty. Otherwise it refuses the push and asks for a new full watch. One ref per push delegation; `--all`, `--mirror`, `--tags` and multi-refspec pushes are refused. The section previously cited the wrong rule number (R016); the push gate belongs to [[r017]].

**Push log and pre-push hook check (#2038 #6):** in auto-dev, every push delegation (the release step 1.h push, the tag push on the non-npm path and a fix-commit push in ci-check) follows the commit rule 「Commit hook diagnostics」. The delegated agent "redirects the full `git push` stdout/stderr without a pipe to its own log file under a default-location `mktemp -d` directory", reads the exit code directly, and reports the log path and that exit code. Before pushing, it looks for a `pre-push` hook in the effective hooks directory (`git rev-parse --git-path hooks`). If one exists, the push runs like a commit (background call, wait for its end). The source notes: "In the oh-my-customcode repository only `.husky/pre-commit` exists (`git ls-files .husky`), so no pre-push hook runs". The `git push` row of the timeout table below therefore applies only when no pre-push hook exists. From v2.0.35 (#2046 P3), every delegated command, push and PR creation included, reports its exit code as a number in the subshell form `( <명령>; rc=$?; echo "rc=$rc"; exit "$rc" )`, because a command that fails without output may show no exit code in the tool result.

## Milestone Query Robustness (#1287)

When verifying milestone state (e.g., confirming closure after a release), `mgr-gitnerd` prefers a **number-based direct query** over title-matching list lookup:

- Preferred: `gh api repos/{owner}/{repo}/milestones/<number> --jq '.title, .state, .open_issues'` (deterministic)
- Fallback: title-matching `gh api "repos/{owner}/{repo}/milestones?state=all&per_page=100"` list lookup (can fail transiently)

If title-matching returns no results, do NOT immediately report the milestone as absent — retry once (transient jq/pagination timing), then fall back to number-based direct query before declaring "milestone does not exist." False "not found" reports can mislead the release milestone-close verification step (cf. [[r017]] Sync Verification).

Origin: #1287 (v0.164.0 session retrospective — milestone reported absent but confirmed present via direct re-query).

## PR Body Closes-Keyword Requirement (#1531)

`auto-tag.yml` closes issues by grep'ing `Closes|Fixes|Resolves #N` keywords in the merged PR body — NOT by milestone membership. When creating a release PR, `mgr-gitnerd` MUST include a `Closes #N` line for every issue the release resolves; a missing keyword lets the workflow report `success` while closing zero issues.

After merge, `mgr-gitnerd` verifies each targeted issue is actually `CLOSED` via `gh issue view` — workflow conclusion=success is not evidence of close (cf. [[r020]] "actual outcome ≠ attempt"). If an issue is still open, close it manually.

Origin: #1531 (v1.1.34 Closes-keyword omission left 5 issues open despite a green workflow; PR-body requirement + post-merge verification added in response).

## Branch-Before-Bump Ordering (#1542)

The version-bump commit MUST be created **on** `release/v{NEW}`, never pushed to `develop` directly. `mgr-gitnerd` refreshes `develop` (`git pull`, [[r017]] Pre-Branch Freshness Gate), creates and checks out `release/v{NEW}`, and only then does the bump edits, `bun run build`, drift staging, commit, and push of the release branch.

Pushing the bump to `develop` before branching leaves both refs at the same commit → PR diff=0 → `gh pr create` fails with `GraphQL: No commits between develop and release/v{NEW}`.

Complementing the PR-body requirement above: close keywords (`Closes`/`Fixes`/`Resolves`) are **forbidden in commit messages** — both in feature commits during the `implement` stage and in the bump commit. `auto-tag.yml` greps the PR body, not commit trailers; a close keyword on a develop-bound commit auto-closes the issue on push, before tag/publish. Use `Refs #N` for a cross-reference instead.

Origin: #1542 (v1.1.38 — bump pushed to develop first produced a diff=0 PR; feature-commit `Fixes #N` trailer closed the issue pre-release).

## Lockfile-Generation Mechanism + 3-Way Version Assertion (#1593)

`bun run build` (run by `mgr-gitnerd` as part of the branch-before-bump sequence) invokes `scripts/sync-source-lockfile.ts` → `generateAndWriteLockfileForDir` (`src/core/lockfile.ts`), which reads `generatorVersion` from `package.json` and `templateVersion` from `templates/manifest.json` via `loadVersions()` (`src/core/sync.ts`) and writes both into `.omcustom.lock.json`. If `templates/manifest.json` has not yet been bumped when `bun run build` runs, the lockfile **silently records the previous `templateVersion`** — no warning, no error. `mgr-gitnerd` observed this contamination in v1.1.47 (`generatorVersion=1.1.47` / `templateVersion=1.1.46`) when the bump commit created `package.json` + the lockfile together while `manifest.json` was bumped in a later commit.

`mgr-gitnerd` now runs a standalone (no-pipe) 3-way assertion on `release/v{NEW}` after the existing `verify-version-sync.sh` 2-way check (which does not catch this pattern):

```
jq -e --arg v "<NEW>" '.generatorVersion==$v and .templateVersion==$v' .omcustom.lock.json
```

Failure halts the release step; the fix is re-running the `templates/manifest.json` bump, then `bun run build`, re-staging, and re-running the assertion.

Origin: #1593 (2026-08-15 — undocumented mechanism + observed version-mismatch contamination in v1.1.47).

## Commit Timeout Budget (#1645)

`.husky/pre-commit` runs on the **main worktree** only: typecheck, `bun run lint`, the full `bun test --coverage --parallel` suite, the coverage threshold and the CLAUDE.md count check. A foreground Bash call is cut off at its timeout (default 120000 ms, at most 600000 ms) with **exit 143 (SIGTERM)**, and the hook can take longer (574-606 s in this repository, 2026-12-30). No fixed number is promised: read the test time in the last commit log or time one run.

| Situation | How to run |
|---|---|
| `git commit` on the main worktree | `run_in_background: true`, output saved to a file with the exit code, waited for, never cut off |
| `git commit` in a git worktree | default is enough (typecheck only; the full suite is CI's job there) |
| `git push` / `gh pr` (no hook) | default |

**Forbidden**: using `--no-verify` to route around the timeout — bypassing a quality gate is a standing prohibition, permitted only with prior orchestrator approval ([[r010]] "Git Operations — No Quality-Gate Bypass"). A blocked hook is reported and waited on, not bypassed.

**When the timeout cuts a commit off**: exit 143 is **not** evidence of commit failure — the hook may have passed and the commit may have landed before the SIGTERM. Before retrying, measure the actual HEAD with `git log -1 --format=%H%n%s` (cf. [[r020]] "Failure/Interrupt Report ≠ Actual Failure").

## Release-PR Merge: No `--admin` (measured, #1591)

`mgr-gitnerd` merges the release PR with `gh pr merge {n} --merge` — **explicitly NOT `--admin`**, and without `--delete-branch` since v2.0.51 (`auto-tag.yml` deletes the remote branch). Ground-truth measurement (`gh api repos/{owner}/{repo}/branches/develop/protection`, 2026-08-15) found `develop` protection requires exactly **6** status checks (`Test`, `Lint`, `Template Sync`, `Version Sync`, `Dependency Security Audit`, `Rust Tests`), `enforce_admins=false`, and **no** `required_pull_request_reviews` block — no reviewer-approval gate exists to bypass. v1.1.47 merged cleanly via a plain `gh pr merge 1585 --merge --delete-branch`. If a merge is rejected, `mgr-gitnerd` re-runs the protection query to re-measure the actual blocker rather than reflexively adding `--admin` ([[r010]] bypass-flag pre-check — name what a flag bypasses, measured, before using it). A prior version of this guidance carried forward an unverified "10 required checks" / "`--admin` bypasses reviewer-approval" description across sessions without re-measuring — both details were wrong.

Origin: #1591 (2026-08-15 — re-measurement found the carried-forward protection description did not match actual config; `--admin` proved unnecessary).

**Merge only on a required-checks PASS (#2023 #5):** before the merge, auto-dev runs the ci-check 「required-checks-verdict」 block on the PR and merges only when it exits 0 (PASS: every required check `pass`; SKIPPED-REQUIRED, FAIL, pending and HALT are not green). "green" is never read from a watch exit code: a `gh pr checks --watch` wrapper printed `watch_rc=0` while 3 checks were `fail`. The block reads the required-check names at run time from branch protection (`.contexts`; 5 names on 2026-12-07) instead of hard-coding them, so the 6-check list above is the 2026-08-15 measurement, not the current set. A release run with no PR (tag-triggered `release.yml`) is judged with `gh run view <run-id> --json attempt,conclusion,jobs`. When a job was not acquired by a hosted runner (empty `runner_name`, 0 steps, `cancelled`), the procedure is `gh run rerun <run-id> --failed` with no fix commit, then a check that the attempt incremented before trusting any verdict.

## Relationships

- **Depends on**: mgr-sauron verification (prerequisite for push)
- **Used by**: R010 delegation table ("Git operations"), R016 (push gate), R017 (milestone-close verification), all agents needing git operations
- **See also**: [[mgr-sauron]] (verification prerequisite), [[tool-npm-expert]] (version commits/tags), [[git-safety]] (destructive op guide), [[r001]] (safety rules), [[r017]] (sync verification, milestone-close gate)

## Learned Patterns

### Release branch namespace conflict (#1141, v0.136.0)

The local `release` branch (file ref) conflicts with `release/v*` directory ref namespace creation.

- **Detection**: `fatal: cannot lock ref 'refs/heads/release/vX.Y.Z': 'refs/heads/release' exists`
- **Mitigation**: auto-dev.yaml release step 0 deletes the stale local branch only when none of its commits is missing from origin, and only with `git branch -d`; otherwise it keeps the branch, names reversible ways and stops. It never uses `git branch -D`.
- **Memory**: see `.claude/agent-memory-local/mgr-gitnerd/MEMORY.md` (local scope, git-untracked since v1.1.13 / #1468).

### rustup symlink multiplexer is not cache poisoning (#1148, v0.137.0)

`readlink -f $(which cargo) | grep -q "rustup-init"` returning true is **normal** rustup behavior — NOT an indicator of cache poisoning or misconfiguration.

- **Why**: rustup uses a single binary (`rustup-init`) with argv[0]-based multiplexing. All tool symlinks (`cargo`, `rustc`, etc.) resolve to `rustup-init` by design.
- **Anti-pattern**: Binary identity checks (`readlink`) for cargo verification — these produce false positives and caused PR #1143 CI failure (v0.136.0).
- **Correct approach**: Functional verification — `cargo --list | grep test` (subcommand existence). The actual #1140 regression symptom was `cargo test` returning `error: unexpected argument 'test' found`, not symlink mismatch.
- **Rule**: Use functional output verification, never binary identity path checks, for tool environment guards.

### Version selection: skill/agent addition is patch (v1.1.49)

The release step's semver rule reserves **minor** for a new user-facing capability that changes *how the harness is used* (a new workflow axis, a new command surface, a contract other components depend on) — **not** for "a file appeared under `.claude/skills/` or `.claude/agents/`".

- **Counter-example**: adding one skill plus one agent (agora — skills 114→115, agents 49→50) was initially scoped as a v1.2.0 minor from a literal reading of the old wording. Wrong: the skill count reached 115 while the version stayed at v1.1.48, so skill/agent addition is **established as patch** (corrected to v1.1.49).
- **Rule**: if a version bump would follow mechanically from "a new file exists", it is patch. Count growth is this repo's baseline rate of change, not a minor signal. Ask instead whether a user's workflow changes.

## commit 결과와 최종 wiki reader

[auto-dev Commit hook diagnostics 및 Post-wiki deterministic verification](../../.claude/skills/pipeline/workflows/auto-dev.yaml)을 읽고 raw unique commit log·실제 exit code·실제 HEAD를 보고하십시오. 각 실패 줄과 앞 40줄을 원본에서 추출하십시오. timeout이나 외부 green만으로 commit 실패 또는 intermittent를 단정하지 말고 재시도 전에 실제 HEAD를 확인하십시오. 백그라운드 commit 실행·통합 commit·release branch-before-bump·실제 precommit 규율을 유지하십시오.

commit dispatcher는 source 정정·영향 재검증 뒤 mandatory source Sauron, wiki-curator의 분류된 문서 drift 정정, QA의 link/quote/residual/hash 및 현재 유효한 실제 CI 전체 대응 PASS를 차례로 읽어 전달하십시오. early pending 표의 미해결 행·검사 실패·증거 누락은 commit/release를 차단하십시오. source 변경과 precommit auto-fix는 기존 evidence 유효성을 다시 확인해야 합니다. 같은 source의 full Sauron을 wiki-only 작업 때문에 중복하지 마십시오.

## Sources

- `.claude/agents/mgr-gitnerd.md` — agent definition
- `.claude/skills/pipeline/workflows/auto-dev.yaml` — release-step lockfile mechanism (step 1.e/1.j) and PR-merge instruction (step 3.c) corrected 2026-08-15 per #1593/#1591; semver minor definition tightened and the multi-Phase `deep-plan`/`deep-verify` split instruction wired into the step descriptions 2026-08-17 (v1.1.49, #1595 #4)
- Issue #1146 — v0.136.0 working tree loss incident (origin of expanded Safety Rules)
- Issue #1148 — rustup symlink false-positive CI failure (v0.137.0)
- Issue #1287 — milestone query false-negative retrospective (v0.164.0, origin of Milestone Query Robustness)
- Issue #1468 — memory scope migration to `local` (v1.1.13)
- Issue #1531 — PR-body Closes-keyword omission left 5 issues open despite green workflow (v1.1.34)
- Issue #1542 — branch-before-bump ordering + commit-message close-keyword prohibition (v1.1.38 diff=0 PR failure)
- Issue #1591 — release-PR merge instruction carried an unverified `--admin` flag across sessions; ground-truth measurement found no reviewer-approval gate exists (2026-08-15)
- Issue #1593 — lockfile-generation mechanism undocumented, caused silent stale `templateVersion` in v1.1.47; 3-way assertion added (2026-08-15)
- Content-drift resync 2026-09-03 (v1.1.59, #1645): added the "Commit Timeout Budget" section — the main-worktree `.husky/pre-commit` hook runs the full test suite (~165s measured), so `git commit` delegations require Bash `timeout: ≥400000`; the default 120000ms is killed mid-hook with exit 143, which is not evidence of commit failure.
- Content-drift resync 2026-10-03 (#1779): replaced the hardcoded `Co-Authored-By` model-name trailer with a delegation-supplied trailer (used verbatim; no trailer given means do not commit and report).
- Sync check 2026-10-25 (#1858): `auto-dev.yaml` (a source here) changed its artifact-reporting rule at `:1012` at commit 10a6ff48 (line numbers have since moved; orchestrator re-runs `ls -la` itself); this page does not state that rule, so no body change.
- Sync check 2026-11-04 (v2.0.11, #1897): `auto-dev.yaml` (a source here) gained delegation-prompt clauses (redirect-target temp files, reported-verdict re-read, `claude-code-release` pinned measuring commit, correction-writer first-pass requirements); this page does not state them, so no body change.
- Sync check 2026-11-04 (#1901): `auto-dev.yaml` (a source here) gained a count-sentence sweep for CC-note drafts and reviews, a `continuation-anchor-sweep` block for re-deriving `file:line` anchors, and a dispatcher rule to count wiki target pages from `sources:`; this page does not state these, so no body change.
- Sync check 2026-11-04 (#1904): `auto-dev.yaml` (a source here) gained a runnable-block verification bullet, an in-process verification-output rule, and a release PR-body Closes-line check that names `mgr-gitnerd` as the writer; this page does not state these, so no body change.
- Sync check 2026-11-05 (v2.0.14, #1906 A-3): `auto-dev.yaml` (a source here) now states that `mgr-gitnerd` writes the release-notes file with its Write tool (release step 2 and the non-npm `gh release create --notes-file` path) and that the orchestrator does not write it (R010 "Exception: Simple Tasks"), plus a `rule-deletion-guard.sh` Bash-command caution and `--body-file` delegation guidance (#1900); this page does not state the notes-file writer or those clauses, so no body change. The dated `:1012` anchor above is commit-pinned and unchanged.
- Sync check 2026-11-06 (v2.0.16, #1910, #1911): `auto-dev.yaml` (a source here) gained a persistent-`cd` substitute-forms bullet, a decision-comment clause, `verify-text-edit.sh` pointers, a separate CC-note comparison delegation, a verify-build omission condition with `/tmp/` counting, Standard block item (5) and a deep-verify platform axis; this page does not state these, so no body change. The dated `:1012` anchor above is commit-pinned and unchanged.
- Sync check 2026-11-09 (v2.0.18, #1917): `auto-dev.yaml` (a source here) reworded its decision-comment bullet, the `--comments` clause, the `verify-text-edit.sh` input-difference note, the cc-note-compare file location, Standard block item (5), the marker-count block and the `docker run` measurement wording; this page does not state these, so no body change. The dated `:1012` anchor above is commit-pinned and unchanged.
- Sync check 2026-11-10 (v2.0.22, #1930, #1933): `auto-dev.yaml` (a source here) now states that a "[Merge Without Review]" safety-classifier denial at the spawn delegating the release PR merge to this agent is the expected path: the orchestrator stops, does not retry or reroute the delegation, and shows the user `! gh pr merge <N> --merge` (no `--admin`, no `--delete-branch`, because auto-tag.yml deletes the merged release branch). It also requires delegation prompts to report the count of top-level `cd` used (#1922 P3).
- Content-drift resync 2026-12-07 (v2.0.33, #2023 #5/#6): `auto-dev.yaml` now gates the release-PR merge on the required-checks-verdict block (exit 0 only), reads required-check names from branch protection at run time, and adds the runner-not-acquired rerun procedure.
- Content-drift resync 2026-12-08 (v2.0.34, #2038 #6/#8, #2034): `auto-dev.yaml` now requires a push log file and a pre-push hook check for every push delegation (added under Push Rules). The verdict block's `<polls>` sizing, its re-run limit, the scratch-copy link stop rule (#2034) and the standing-rules acknowledgement (#2038 #7) are summarized on [[pipeline]]. This page states only the merge gate, so it does not restate them.
- Content-drift resync 2026-12-08 (v2.0.35, #2046 P3): added the numeric exit-code subshell form for every delegated command, push and PR creation included, under Push Rules. The `printf '%s\n'` HALT lines (#2041), `<polls>` sizing (#2045) and the other #2046 items are summarized on [[pipeline]]; this page's merge-gate paragraph does not state them.
- Sync check 2026-12-28 (#2137, #2139): `auto-dev.yaml` (a source here) gained herdr lane bullets and a requirement-sentence comparison for document delegations; this page does not state them, so no body change.
- Content-drift resync 2026-12-31 (v2.0.51): destructive git needs approval at every call, commits run in the background, merge without `--delete-branch`, and the stale `release` branch is no longer force-deleted.
