---
title: Ecomode and Context Management
type: concept
updated: 2026-12-25
sources:
  - .claude/rules/SHOULD-ecomode.md
  - .claude/rules/MAY-optimization.md
  - CLAUDE.md
related:
  - [[memory-workflow]]
  - [[wiki/rules/r013]]
  - [[wiki/rules/r005]]
  - [[development-workflow]]
---

# Ecomode and Context Management

Context management in oh-my-customcode operates on two axes: **output compression** (ecomode) and **input pruning** (context budget management). Together they maintain token efficiency across long sessions and large parallel operations without losing critical information.

## Overview

Every Claude Code session has a finite context window. oh-my-customcode manages this through:
1. **Ecomode** — compressed output format for agents in batch/parallel operations
2. **Input context pruning** — active removal of irrelevant retrieved content
3. **Context budget management** — task-type-aware activation thresholds
4. **HTML comment optimization** — hiding metadata from model context (R005)

## Ecomode (R013)

### Auto-Activation Triggers

Ecomode activates automatically when any of these conditions are met:
- 4+ parallel tasks running simultaneously
- Batch operations (processing multiple files/items)
- Context usage reaches the task-type threshold
- Explicit user command: "ecomode on"

### Output Format Change

**Normal mode**: Full agent header + step-by-step analysis + detailed results.

**Ecomode**: `[agent-name] ✓/✗/⚠ {one-sentence summary} — {key finding}`

Aggregation format:
```
[Batch Complete] {n}/{total}
├── agent-1: ✓ {summary}
├── agent-2: ✗ {failure reason}
└── agent-3: ⚠ {warning}
```

Compressions applied: file lists → count only (< 5 files shown individually), error traces → first/last 3 lines, code references → `path:line` only.

### Deactivation

- "ecomode off"
- "verbose mode"
- "show full details"

## Context Budget Management

Task type determines when ecomode activates, not a single global threshold:

| Task Type | Context Trigger | Rationale |
|-----------|----------------|-----------|
| Research (`/research`, multi-team) | 40% | High consumption from parallel team results |
| Implementation (code generation) | 50% | Moderate context for code + test output |
| Review (code review, audit) | 60% | Moderate context for diff analysis |
| Management (git, deploy, CI) | 70% | Lower context needs |
| General (default) | 80% | Standard threshold |

The thresholds are percentages of the window, so absolute token amounts depend on the window-size setting. When they are read from the statusline CTX%, from Claude Code v2.1.336 they are relative to the auto-compact window, because CTX% is `used_percentage` and v2.1.336 counts it against the auto-compact window like `/context` ([[r012]], #2026).

The `context-budget-advisor.sh` hook monitors usage and emits warnings as thresholds approach:
```
[Context Budget] Task: research | Threshold: 40% | Current: 38%
[Context Budget] ⚠ Approaching budget limit — consider /compact or ecomode
```

Since v2.0.32 (#2009) the hook reads its state file as allow-listed `key=value` data instead of sourcing it, replaces the file atomically (per-instance `mktemp` then `mv -f`), and exits 2 once per session when the task-type threshold is first reached, so the feedback reaches the conversation (`continueOnBlock`); otherwise it exits 0. The once-per-session marker is `.claude-budget-blocked-$PPID` in the per-user state directory (`<state-dir>`, #2048; see [[hook-data-flow]]); if that directory is refused the gate fails open.

## Input Context Pruning

Ecomode manages output; pruning manages the input side. When retrieved chunks accumulate (from multiple Grep/Read operations), pruning maintains relevance:

| Strategy | When Applied | Behavior |
|----------|-------------|----------|
| **Retain** | Directly relevant code/docs | Keep as-is |
| **Summarize** | Background context, prior hop results | Replace with 1–2 line summary |
| **Drop** | Search noise, duplicates, already-reflected info | Remove entirely |

### Pruning Triggers

| Trigger | Condition | Action |
|---------|-----------|--------|
| Search overflow | Retrieved chunks > 10 | Retain top-K by relevance |
| Context pressure | Usage > 50% | Summarize oldest/lowest-relevance chunks |
| Multi-hop intermediate | Between retrieval hops | Replace previous hop raw results with summary |

**Rule**: Generate summary BEFORE dropping original content. Pruning is irreversible.

Track decisions: `[Pruned] {N} chunks → {M} retained, {K} summarized, {J} dropped`

## HTML Comment Optimization (R005)

CLAUDE.md and rules/*.md files are auto-injected into context. Only a comment that opens at the start of a line is hidden from the model; one that opens mid-line, inside a code fence, or on a line that closes another comment and runs on is delivered. Keep comments on their own lines (validate-docs fails otherwise). Hidden comments remain visible via the Read tool.

Use cases:
- Metadata tags: `<!-- agents: 44, skills: 74 -->`
- Validation checksums: `<!-- validate-docs: hash=abc123 -->`
- Conditional context: `<!-- detailed-architecture: see guides/architecture/ -->`

This allows metadata to live alongside content without inflating the model's context window. Since v2.0.26 the same mechanism carries the rule rewrite: each rule keeps a short visible norm and its original wording moves losslessly into `<!-- DETAIL: … -->` comments (readable via Read). Loading is also tiered — 14 rules and `CLAUDE.md` always load, 9 rules with `paths:` frontmatter load only when a matching file is touched, and two event packs are injected on demand — and the R016 budget gate is two-stage (always-loaded 38,000 warn / 40,000 error; total 120,000 warn / 140,000 error).

In v2.0.45 (#2078) the always-loaded text went from 57,708 to about 39,700 characters, measured with the corrected validator. Comments that started mid-line had been delivered to the model, although they were meant to be hidden. `validate-docs` now fails on them.

## Memory vs Context Pruning

A common confusion worth clarifying:

| Concept | Rule | Scope | Mechanism |
|---------|------|-------|-----------|
| **Context pruning** (R013) | Intra-session | Within a task | Drop/summarize retrieved chunks |
| **Memory pruning** (R011) | Cross-session | Across tasks | MEMORY.md maintenance under 200 lines |

Context pruning happens during retrieval in a single task. Memory pruning happens at session end when [[wiki/agents/sys-memory-keeper]] condenses session learnings into MEMORY.md.

## Relationships

- **Depends on**: [[wiki/rules/r013]] (ecomode rules), [[wiki/rules/r005]] (HTML comment optimization)
- **Used by**: [[development-workflow]] (50% threshold), [[release-workflow]] (research 40% threshold), [[memory-workflow]] (memory vs context distinction)
- **See also**: [[memory-workflow]], [[wiki/rules/r011]]

## Sources

- `.claude/rules/SHOULD-ecomode.md` — R013 full activation triggers, pruning strategies, budget management
- `.claude/rules/MAY-optimization.md` — R005 HTML comment optimization
- Content-drift resync 2026-12-25 (v2.0.45, #2078): updated the budget limits and the hidden-comment condition.
