---
title: Evaluator Optimizer
type: skill
updated: 2027-01-01
sources:
  - .claude/skills/evaluator-optimizer/SKILL.md
  - .claude/skills/evaluator-optimizer/test-coverage.md
related:
  - [[structured-dev-cycle]]
  - [[agent-eval-framework]]
  - [[dev-review]]
  - [[stuck-recovery]]
  - [[pipeline]]
  - [[skills/impeccable-design|impeccable-design]]
---

# Evaluator Optimizer

Use to score and rewrite any output such as docs, plans or drafts until it passes a rubric, or to loop critical code through review until it is clean.

## Overview

A generator agent produces output, a different evaluator agent scores it against a weighted rubric, and the loop repeats with the feedback until the quality gate passes or `max_iterations` (default 3, hard cap 5) is reached. Only the main conversation starts it ([[r010]]); it is not nested.

| Gate | Passes when |
|------|-------------|
| `all_pass` | every criterion passes |
| `majority_pass` | more than half of the weight passes |
| `score_threshold` (default 0.8) | the weighted score reaches it |
| `severity_gate` | no Critical or Major issue (other limits only if set) |

The verdict is structured JSON; with `severity_gate` it must list `issues` with severity and place, and the evaluator is never skipped. Defaults are a sonnet generator and an opus evaluator, following [[structured-dev-cycle]]'s model allocation. Calibration against lenient evaluators uses skepticism prompts and `fail_example` entries; an optional pre-negotiation aligns the rubric first.

## Code Preset

The preset replaces the removed worker-reviewer-pipeline skill: one agent implements, another reviews, with `severity_gate` at zero Critical and Major. Without a pass at the limit the result is reported as partial with its open issues. Nothing is committed automatically. With Agent Teams active both are members; otherwise sequential Agent calls.

Other presets cover documentation, test coverage (configuration and parameters in `test-coverage.md`, read before such a loop) and UI generation (originality over craft over functionality). The SE benchmark rubric of [[agent-eval-framework]] can be loaded as criteria.

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[dev-review]], [[agent-eval-framework]], [[stuck-recovery]], [[skills/impeccable-design|impeccable-design]]
- **See also**: [[r009]] (sequential dependency), [[r018]]

## Sources

- `.claude/skills/evaluator-optimizer/SKILL.md`
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): gained the code preset with `severity_gate` in place of worker-reviewer-pipeline.
- Content-drift resync 2027-01-01 (v2.0.53): new description.
