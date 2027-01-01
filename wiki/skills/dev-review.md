---
title: Dev Review
type: skill
updated: 2027-01-01
sources:
  - .claude/skills/dev-review/SKILL.md
  - .claude/skills/dev-review/multi-model.md
  - .claude/skills/dev-review/pull-request.md
related:
  - [[adversarial-review]]
  - [[dev-refactor]]
  - [[crg-integration]]
  - [[structured-dev-cycle]]
  - [[evaluator-optimizer]]
  - [[lang-golang-expert]]
  - [[lang-python-expert]]
  - [[lang-typescript-expert]]
---

# Dev Review

Review code against language-specific best practices; with several models or on a pull request on demand.

## Overview

The language expert for the file type reviews the target: Go, Python, Rust, TypeScript, Java and Spring Boot use their best-practices skill, Kotlin reads `guides/kotlin/`, and React uses [[web-design-guidelines]]. Pre-flight guards check for generated code (WARN), formatting-only changes, a single syntax error and an available linter. Target names go into a quoted here-document, never into a command. Findings may be saved under `.claude/outputs/sessions/`.

## Modes

| Mode | Behavior |
|------|----------|
| default | one expert agent reviews |
| `--multi` | opus (architecture), sonnet (quality) and haiku (style) review in parallel; findings are merged by severity (CRITICAL, WARNING, INFO) with a consensus list. Agent Teams when available, else parallel Agent calls (`multi-model.md`) |
| `--pr <number>` | reviews a pull request diff only when the user asks; report only by default, fixes and pushes need approval (`pull-request.md`) |

The two options are not combined; a mode file that cannot be read stops the run. They replace the removed multi-model-verification and pr-auto-improve skills.

`--pr` uses the value only when it consists of digits alone; anything else goes into no command, and the run stops and reports it. It reads `changedFiles` first and skips a pull request above 50 files with a warning. The diff comes from the git block for a pull request that is not checked out in [[deep-verify]] Round 1, which works for large diffs; `gh pr diff` is not used (HTTP 406).

With CRG connected, its tools narrow the review scope first ([[crg-integration]]), recommended at 80% context.

## Key Details

- **Scope**: core
- **User-invocable**: yes
- **Command**: `/dev-review`
- **Effort**: not specified
- **Argument hint**: `<file-or-directory> [--lang <language>] [--multi] | --pr <number>`

## Relationships

- **Used by agents**: language and framework experts
- **Related skills**: [[adversarial-review]] (attacker view), [[dev-refactor]], [[structured-dev-cycle]] (uses `--multi`), [[evaluator-optimizer]]
- **See also**: [[r010]], [[token-efficiency-crg]]

## Sources

- `.claude/skills/dev-review/SKILL.md`
- `.claude/skills/dev-review/multi-model.md`
- `.claude/skills/dev-review/pull-request.md`
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): added the `--multi` and `--pr` modes.
- Content-drift resync 2027-01-01 (v2.0.53): `--pr` takes digits only and fetches the diff with the deep-verify git block.
