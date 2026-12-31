---
title: "Skill Promotion Guide"
type: guide
updated: 2026-12-31
sources:
  - guides/skill-promotion/instinct-extraction.md
related:
  - [[skill-promotion-instinct-extraction]]
  - [[skill-extractor]]
  - [[R016]]
  - [[R006]]
---

# Skill Promotion Guide

Reference documentation for promoting recurring failure patterns and successful workflows into permanent skill definitions. The core mechanism of R016 Continuous Improvement.

## Contents

| File | Description |
|------|-------------|
| [instinct-extraction.md](skill-promotion-instinct-extraction.md) | How to choose the analysis range of `skill-extractor` |

## One Mining Tool, Two Ranges

[[skill-extractor]] proposes skills from repeated work. Without `--days` it looks at this session, the current project (`--all`) or the accumulated feedback (`--mode failure`). With `--days N` it mines the main-session transcripts of all projects for recurring failures; this replaced `instinct-extractor` in v2.0.52. No hook or schedule runs it.

## Promotion Workflow

1. Feedback memory accumulates (`feedback_*.md`) via R016 violation responses
2. A pattern seen twice is proposed for candidate analysis; at 3+ repeats it is promoted to a failure pattern and skill creation is considered
3. Run `/skill-extractor --mode failure` or `/skill-extractor --days N`
4. Review the candidates — user approval is required
5. Check the `context: fork` rules: no fork for skills that route or delegate; cap 12
6. Delegate creation to `mgr-creator` (R010 Protected Paths)

## Cross-References

- [instinct-extraction guide](skill-promotion-instinct-extraction.md)
- [[R016]] — Continuous Improvement rule that triggers promotion
- [[R006]] — Agent and skill design rules

## Sources

- `guides/skill-promotion/instinct-extraction.md` — source guide
