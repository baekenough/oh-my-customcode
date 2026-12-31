---
title: Omcustom Auto-Improve
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/omcustom-auto-improve/SKILL.md
related:
  - [[omcustom-improve-report]]
  - [[sauron-watch]]
  - [[r009]]
  - [[r010]]
  - [[r017]]
  - [[r020]]
---

# Omcustom Auto-Improve

`/omcustom:auto-improve` reads verified improvement suggestions produced by eval-core analysis, lets the user select which to apply, applies them in an isolated worktree, and opens a PR — it never pushes directly to `develop`.

## Overview

It runs only in the oh-my-customcode repository (the improve report is used when installed, else eval-core `analyze` shows the same; eval-core is a workspace package; the CLI is called by the main checkout's absolute path, also inside the worktree). Nothing is saved until the worktree exists. A 7-step workflow: (1) read current suggestions with `analyze --format json` (no `--save`) and leftovers with `actions list` (`approved`, `proposed`); (2) show one list and let the user select `[1,2,3]` / `all` / `cancel`, excluding items that target this skill; (3) isolated worktree (`auto-improve-{YYYYMMDD}`); (4) record the approval (`actions approve <key>...`, or `set-status approved` for proposed leftovers); (5) fan out by `targetType` (`agent`/`skill`/`routing` and model escalation to mgr-creator, `rule` to arch-documenter), per [[r009]] (default 4, hard cap 5); an item that cannot be applied is taken back and set `rejected`; (6) `mgr-sauron` full verification before the commit (PASS, or `fix` up to 2 cycles, `reject`, `manual`); (7) commit without push, a second sauron run on the clean committed tree ([[r017]]), then push and PR by `mgr-gitnerd`, and `set-status applied` for the applied items. A run that stops after step 4 leaves them `approved` for the next run.

## Key Details

- **Scope**: package
- **User-invocable**: yes
- **Command**: `/omcustom:auto-improve`
- **Effort**: high
- **Pipeline guards**: 20 items/run default, 50 hard cap; max 2 fix-retry cycles; rollback via `git revert` (mgr-gitnerd, post-merge)

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[omcustom-improve-report]] (upstream — supplies the analysis data this skill consumes), [[sauron-watch]] (verification pattern reused in Steps 6 and 7)
- **See also**: [[r009]] (parallel limit: default 4, hard cap 5), [[r010]] (Protected Paths delegation to mgr-creator), [[r017]] (full verification before the commit and before the push), [[r020]] (completion verification before PR)

## Sources

- `.claude/skills/omcustom-auto-improve/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): scope is `package`.
