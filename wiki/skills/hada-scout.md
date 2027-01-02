---
title: Hada Scout
type: skill
updated: 2027-01-02
sources:
  - .claude/skills/hada-scout/SKILL.md
related:
  - [[scout]]
  - [[R009]]
  - [[R010]]
  - [[R015]]
---

# Hada Scout

In-session pipeline that monitors the hada.io feedburner RSS feed, pre-scores article titles with a single haiku batch call, and dispatches full `/scout` analysis only for high-scoring candidates.

## Overview

hada-scout replaces the v1.0 keyword-regex filter with context-aware LLM pre-scoring. The source SKILL.md states that scoring all feed titles in one haiku call lowers the false-positive rate from about 30-40% to about 5-10%. It is user-invoked inside a session, so no external scheduler is involved. Tracked in GitHub Issue #841.

## Key Details

- **Scope**: package
- **Version**: 2.0.0
- **User-invocable**: yes (`/hada-scout`)
- **Arguments**: `[--limit N] [--threshold N]`

## Pipeline: 3 Phases

1. **Fetch and parse** - WebFetch the feed (`https://feeds.feedburner.com/geeknews-feed`), parse title, URL and date, default to the latest 50 items (`--limit` or `HADA_SCOUT_LIMIT`).
2. **Pre-scout (haiku batch)** - one haiku agent receives all titles, judges each against the project's domains (agent orchestration, harness/eval, Claude Code and MCP, workflow automation), and returns a 0-100 score with a one-line reason. Items scoring 60 or more pass (`--threshold` or `HADA_SCOUT_THRESHOLD`).
3. **Scout dispatch** - deduplicate against all `hada-scout` issues, closed SKIP ones included, by the hada topic id (`news.hada.io/topic?id=N`), or by the whole URL when an item has none (dispatch stops if the query fails or reaches 1000 issues), then run `/scout` (when installed; otherwise compare with WebFetch and report without an issue) on each passing item (max 5 per run, `MAX_SCOUT_PER_RUN`), 4 in parallel by default, hard cap 5 ([[R009]]). Scores and reasons are shown before dispatch ([[R015]]).

## Label Scheme

| Label | Purpose |
|-------|---------|
| `hada-scout` | Source identification for all created issues |
| `scout:internalize` | Verdict: adopt into project |
| `scout:integrate` | Verdict: use as external dependency |
| `scout:skip` | Verdict: not relevant |

## Cost Controls

Pre-scout costs about USD 0.01-0.05 per run (50 items, haiku). Each full `/scout` costs about USD 0.5-1.5 (sonnet), capped at 5 per run, for a stated maximum of about USD 8 per invocation. The orchestrator manages phases and delegates analysis to haiku/sonnet agents ([[R010]]).

## History

The v1.0 design ran as an external K8s CronJob with a keyword-regex layer. That deployment under `infra/hada-scout/` was removed in v2.0.27 (#1982); the skill is now invoked only by the user.

## Sources

- `.claude/skills/hada-scout/SKILL.md` - skill definition
- Related: [[scout]] performs the per-article analysis in phase 3.
- Content-drift resync 2026-12-02 (v2.0.32): the source's sample project description now reads "50 agents, 115 skills" (was 114); no behavior change.
- Content-drift resync 2026-12-31 (v2.0.52): duplicate check covers closed issues, compares exact URLs and fails closed.
- Content-drift resync 2026-12-31 (v2.0.52, after review): duplicates are found by topic id, else by the whole URL.
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): scope is `package`; `/scout` is used only when installed.
- Content-drift resync 2027-01-02 (v2.0.55): the source's sample project description reads 95 skills; no behavior change.
