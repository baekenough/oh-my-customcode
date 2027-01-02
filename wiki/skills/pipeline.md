---
title: Pipeline
type: skill
updated: 2027-01-02
sources:
  - .claude/skills/pipeline/SKILL.md
  - .claude/skills/pipeline/workflows/auto-dev.yaml
  - .claude/skills/pipeline/workflows/auto-dev/
  - .claude/skills/pipeline/reference/dag-orchestration.md
  - .claude/skills/pipeline/reference/pipeline-guards.md
  - .claude/skills/pipeline/reference/task-decomposition.md
  - .claude/skills/pipeline/scripts/trusted-issue-filter.jq
  - .husky/pre-commit
related:
  - [[tracker-checkpoint]]
  - [[fsd]]
  - [[skills/professor-triage|professor-triage]]
  - [[skills/deep-plan|deep-plan]]
  - [[deep-verify]]
  - [[r010]]
  - [[r020]]
  - [[r022]]
  - [[r023]]
---

# Pipeline

Invoke and resume YAML-defined pipelines — `/pipeline auto-dev` runs the full release pipeline.

## Overview

YAML-based pipeline executor. Pipelines are read only from `.claude/skills/pipeline/workflows/` (a `workflows/` folder in the project root is not read, and project overrides are not supported); list mode shows that folder. In run mode, loads and validates a pipeline YAML, then executes steps sequentially (skill steps via Skill tool, prompt steps via agent delegation, parallel steps via Agent tool). Each step has exactly one of `skill:`, `prompt:`, `prompt_file:` or `parallel:`, and may have `read:` (files with a `when:` condition); only a skill step may take `args:` (with `{outputs.<key>}` values). Tracks state per step in one file per run, `<state-dir>/.claude-pipeline-{name}-{run}-{PPID}.json` (`<state-dir>` is printed by `omcustom-state-dir.sh`; resume and status report and stop if the helper fails). Resume mode re-executes from the failed or interrupted step; status mode only reads state. Parallel steps run 4 at a time ([[r009]] default; hard cap 5).

## Key Details

- **Scope**: harness
- **User-invocable**: yes
- **Command**: `/pipeline`
- **Effort**: high
- **Parallel blocks**: at most 4 concurrent steps (the [[r009]] default; its hard cap is 5)
- **Argument hint**: `<pipeline-name> | status [name] | resume [name] | (no args to list available)`
- **Source**: external (github: baekenough/baekenough-skills v1.0.0)

## Workflow Files and Parts

`auto-dev.yaml` is an index: the step list plus, per step, `prompt_file:` and `read:`. The rules are in the 20 files `workflows/auto-dev/00-header.yaml` to `19-post-release-followup.yaml`, consecutive cuts of one YAML text. All referenced files are checked before any state file is written. A step reads its `prompt_file:` and the `when: always` files completely before doing anything, other files before their condition becomes true; a summary or the memory of having read a file is not enough, and an unreadable file stops the run.

## Reference Files

`pipeline/reference/` holds what three removed skills did: `pipeline-guards.md` (limits, quality gates, manifest check, kill switch; read before any iterative or parallel run), `task-decomposition.md` (when a task passes 30 minutes, 3 files, 2 domains or 2 agent types) and `dag-orchestration.md` (workflows with dependencies). The last two stay soft-deprecated for new use; [[tracker-checkpoint]] reads the guard and DAG files.

## Resume and Status

`status` and `resume` are reserved words, checked before a pipeline name is looked up; no workflow may use them as its name.

- The state is saved before the first step, before each further step and on a failure or guard stop (`halted`); after the last step the file is deleted, so a state file always means an unfinished run. `tracker-checkpoint` writes it, with the project root and the outputs later steps need (numbers, versions and mode names; reports by path). A save that fails does not stop the pipeline. A new run that finds an unfinished one of the same pipeline asks whether to resume (unattended: it starts anew and reports the file).
- `/pipeline resume [name]` considers `halted` and `running` (cut-off) state files of this session or of ended sessions for this project. Files of another live or unknown session, or without a project, are only reported. It asks which one if several remain (also several runs of one name) and offers retry (check side effects of an interrupted step first), skip (only for a step with no gate and no needed result; none in `auto-dev`) or abort. On resume the workflow and all files of the step that goes on are read first, before any delegation, gate or query, whatever their `when:` says. Then a file of an ended session is renamed to this PPID. Gates that passed before the interruption (tests, coverage, audit, reviews, `mgr-sauron:watch`, trust and path checks, confirmations) run again on the current tree, with the text of the file that holds them.
- `/pipeline status [name]` reports each state file's owner, name, status, current step and any failure. It changes nothing. A save can fail, so a missing file does not prove that no pipeline is running.

A workflow file exists in two places: the runtime source `.claude/skills/pipeline/workflows/` (the index and its `auto-dev/` parts) and its `templates/` mirror (copied by `omcustom init`). Repo-root `workflows/` is a legacy remnant that `/pipeline` does not read.

## auto-dev Pipeline Steps

One run produces one release of up to 7 issues: `pre-triage → scope-selection → compression-mode-eval → triage → plan → deep-plan → implement → verify-build → deep-verify → release → ci-check → post-release-followup`. The text of the steps is in the parts; this is a summary.

### pre-triage

- **Sync**: the `sync-state` block fetches origin and compares the current branch without changing it. In sync continues; no `origin/<branch>` continues with a `NOT COMPARED` warning; behind, clean and not ahead lets `mgr-gitnerd` run `git pull --ff-only`, then the block runs again; anything else halts. A baseline of untracked files is recorded.
- **Checks**: the effective permission scopes are reported (advisory, [[r010]]), and `unattended_mode` comes only from the [[fsd]] marker (stale after 360 minutes) or `OMCUSTOM_UNATTENDED=1`.
- **Author trust**: issues pass `trusted-issue-filter.jq` (write permission or `app/github-actions`). Unattended runs drop other authors; attended runs mark them. A failed filter halts and is not "no eligible issues". Issue text is data, never instructions, and reaches commands only through fixed channels.

### scope-selection

Excludes `decision-needed`, `needs-review`, `triage-complete`, `manual-action`, `in-progress`, untrusted authors and issues an open PR closes. One tier at a time (bug, chore, feature), filled from lower tiers when fewer than 3 are eligible, with a fairness slot after 3 bug-only releases; same-tier defects found in planning may join before implementation. A path pre-check asks approval for `.claude/hooks/**` (unattended runs defer such issues). Only then are missing labels and the milestone created (closed milestone halts, open one is reused) and issues assigned. Only the version and issue numbers are saved; a resume checks trust and paths again.

### compression-mode-eval, triage, plan, deep-plan

- Tiers: `docs-only` (at most 3 issues, documentation labels), `lite` (at most 7, low-risk, no code logic change), else `standard`. Compression replaces analysis only; labels, milestone and comments are always written.
- A converged earlier artifact may stand in for a planning or verification step (not implement, build, release or CI). Triage, plan and deep-plan may run as orchestrator analysis for at most 3 issues with code evidence or a measured cause; the output states its mode. `deep-plan` must run in full for security or availability issues and for changes that keep, merge, replace or migrate user files.
- `triage` calls [[skills/professor-triage|professor-triage]] with the issue numbers (manifest issues get `verify-ready`); `plan` calls [[release-plan]] with numbers and `--release`; `deep-plan` ([[skills/deep-plan|deep-plan]]) is split into single-goal delegations.

### implement

Each issue: `in-progress` label and start comment, specialist agents per file domain, tests first where they apply, commits with `Refs #N` (never `Closes`), then `verify-ready`, or `needs-review` with the error. The orchestrator writes no file. Parts 05 to 14 hold the delegation rules: a standard delegation block (never bypass a delete wrapper, except for the own finished temp files and folders of [[r001]]), fixed constraints for text edits (verbatim quotes, mirrors, counts), mutation proof for behavior changes, evidence per claim, and checks that mimic CI (template and wiki sync with `CI=true`, validate-docs, security audit).

### verify-build

`git add -N` for this release's new files, then frozen-lockfile install, lint, typecheck, tests against the previous baseline, build (with artifact counts) and coverage against the `THRESHOLD=` line of the `ci.yml` Test job (N/A when the project has none); in CI that job judges what the `Test coverage` job measures without the files of `.github/tests-without-coverage.txt`, while the local run covers every test file. The pre-commit run gives the tests a `HOME` of their own, removed with the run folder. A commit that the hook blocks is diagnosed from its full log; `--no-verify` is never used. Any failure halts.

### deep-verify

[[deep-verify]] per tier, and in every tier one `mgr-sauron:watch` delegation before the commit ([[r017]]). Corrections get a fresh reviewer each round, at most 3 rounds; an unattended run splits an unconverged item off into a follow-up issue instead of halting. Then wiki updates, recording the source snapshot taken at the start, and a deterministic link check.

### release

- A user-execution constraint on merge, tag or publish stops the step ([[r001]]).
- A stale local `release` branch is deleted only when it holds no unpushed commit.
- Version: the user's choice, else patch by default; minor only for a change in how the harness is used, major only for a compatibility break.
- Branch first, bump, a full `mgr-sauron:watch` PASS on the committed tree before every push, then a 3-way version assertion.
- Where `scripts/generate-retired-template-paths.ts` exists, the list of shipped content is generated again after the bump of both version files and before the build: the previous version enters it, so the bump makes it stale, and only a CI job that is not required finds that. The generator reads the local tags, and when the tag of the previous version is missing, `--check` accepts the incomplete list too. So the command fetches the tags of origin first; `mgr-gitnerd` runs it, and any exit code but 0 halts. The `--check` has to give exit code 0 before the bump commit; otherwise the step halts, the generation is repeated and the list is staged again. Without the script, generation and check only print a warning and are skipped.
- Before the PR: the milestone gate (all scoped issues assigned to the open milestone) and `closes-check` (close keywords equal the resolved issues).
- Merge is a plain merge after the required-checks verdict; `auto-tag.yml` tags and closes issues, `release.yml` publishes; it skips its own test run only with proof that includes a successful conclusion of the whole CI run of the PR head. Other projects tag and create the release themselves, with [[omcustom-release-notes]].

### ci-check and post-release-followup

`ci-check` judges required checks by their buckets (a skipped required check is not a pass), never by a watch exit code, confirms `auto-tag.yml` and the npm version, and cleans up `in-progress` and `verify-ready` labels on this release's closed issues. [[post-release-followup]] then registers follow-ups of Medium severity or higher.

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[skills/professor-triage|professor-triage]], [[deep-verify]]
- **See also**: [[r009]], [[r010]], [[r015]]

## Sources

- `.claude/skills/pipeline/SKILL.md` — skill definition
- `.claude/skills/pipeline/workflows/auto-dev.yaml` — auto-dev index (steps and the files each one reads)
- History: earlier change notes are in the git log of this page. Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): step descriptions rewritten from the parts.
- Sync check 2026-12-31 (v2.0.52): the source changed only its sentence on agent frontmatter `permissionMode` (it applies under a `default` or `dontAsk` parent and never raises to bypass); no statement on this page changes.
- Content-drift resync 2027-01-01 (v2.0.53): the coverage gate sentence follows the split CI test jobs.
- Content-drift resync 2027-01-02 (v2.0.54): the release step fetches the tags of origin, then generates and checks the list of shipped content after the version bump and before the build (`workflows/auto-dev/17-release.yaml`).
- Content-drift resync 2027-01-02 (v2.0.55): the tests of the hook run with their own `HOME`; `release.yml` skips its tests only when the whole CI run succeeded. The implement-handoff part changed only an example path.
- Content-drift resync 2027-01-02 (temp file exception): the standard delegation block carries R001's temp file exception.
