---
title: Omcustom Improve Report
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/omcustom-improve-report/SKILL.md
related:
  - [[omcustom-auto-improve]]
  - [[r010]]
  - [[r011]]
  - [[r016]]
---

# Omcustom Improve Report

Read-only report of improvement suggestions gathered by the eval-core analysis engine — no file modifications, no GitHub mutations.

## Overview

Works only in the oh-my-customcode repository: eval-core is a workspace package that the npm package does not contain. It checks for `packages/eval-core/src/cli/index.ts`, then runs `bun run packages/eval-core/src/cli/index.ts analyze --format markdown` without `--save`, so no database is created or changed. It reads the `Sessions recorded: {N}` line and prepends a confidence annotation: under 5 sessions `[confidence: low]`, 5 to 20 `[confidence: medium]`, over 20 `[confidence: high]`. It shows a "데이터 없음" message when eval-core is absent or when no session and no suggestion exists; a failed command shows its error instead. It is a side-effect-free look before the mutating [[omcustom-auto-improve]] pipeline.

## Key Details

- **Scope**: package
- **User-invocable**: yes
- **Command**: `/omcustom-improve-report` (hyphenated — the frontmatter `name:` carries no colon; corrected from `/omcustom:improve-report` in #1469/v1.1.10 to fix a skill-name-vs-invocation-command namespace mismatch)
- **Effort**: not specified
- **Read-only**: no file modifications, no GitHub issue creation, no external mutations

## Relationships

- **Used by agents**: orchestrator (invoked directly as a user-facing slash command)
- **Upstream of**: [[omcustom-auto-improve]] — its own prerequisites instruct running this report first when the suggestion queue is empty
- **See also**: [[r010]] (read-only Bash only, no delegated writes required), [[r011]] (confidence-tiered reporting convention), [[r016]] (feeds the broader continuous-improvement loop that eval-core suggestions ultimately serve)

## Sources

- `.claude/skills/omcustom-improve-report/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): scope is `package`.
