---
title: Intent Detection
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/intent-detection/SKILL.md
related:
  - [[secretary-routing]]
  - [[dev-lead-routing]]
  - [[R015]]
---

# Intent Detection

Automatically detect user intent and route to the appropriate agent or skill.

## Overview

Pattern-based intent detection for routing decisions. Analyzes user input using keyword matching (40%), file pattern detection (30%), action verbs (20%), and conversational context (10%) to identify the most appropriate agent. These are the only score: each category counts once per entry however many words or files match, the keyword lists of all languages are joined (case-insensitive), and there is no `base_confidence` start value. Confidence thresholds determine routing behavior: ≥90% auto-route, 70-89% confirm, <70% present options. Patterns defined in `.claude/skills/intent-detection/patterns/agent-triggers.yaml`.

Skill triggers follow the same thresholds (>= 90% invoke, 70-89% confirm, < 70% list). For a routing rule that says "when installed" (the package-scope `token-efficiency-audit`, `npm-audit` and `monitoring-setup` skills), the candidate is settled first: a missing skill is replaced by the alternative the rule names before anything is shown, offered or invoked.

Since v2.0.52 the code review loop routes to [[evaluator-optimizer]] (code preset), scout routing falls back to WebFetch when the skill is not installed, `deploy` is an action verb, and the vercel-deploy trigger is gone.

## Precedence Rules

- **Pipeline resume and state** are decided before scoring. Data-engineering pipelines (Airflow, dbt, Spark, Kafka, "data pipeline") are excluded first and go to the data-engineering agents. A request to resume a named or so-called `/pipeline` workflow invokes `pipeline` with `resume [name]`; a question about its state uses `status [name]`. A bare "resume" or "재개" with no pipeline context asks what to resume.
- **Language vs framework agent**: when both match, the framework or service agent wins only if the request matches something the language agent does not list (or otherwise asks for such a service).
- **Go service clues** (HTTP server, gRPC, microservice, gin, echo, fiber) count for `be-go-backend-expert` only when the request names Go or gives Go files and a server or service is being built. A CLI that is only a gRPC client and plain `*.go` work go to `lang-golang-expert`; an unclear role is asked about; without Go neither Go agent is selected.

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[secretary-routing]], [[dev-lead-routing]], [[de-lead-routing]], [[qa-lead-routing]], [[ambiguity-gate]]
- **See also**: [[R015]], [[herdr-delegate]]

## Sources

- `.claude/skills/intent-detection/SKILL.md` — skill definition
- Content-drift resync 2026-12-14 (#2065): `patterns/agent-triggers.yaml` gained a `skill-herdr-delegate` entry (keywords such as herdr, hc, agy, antigravity, "delegate to codex"; actions delegate/dispatch/review/verify; base confidence 80; routing rule: run `hc-detect.sh` first, exit 1 inactive or 8 disabled means Claude subagents only). SKILL.md itself did not change.
- Content-drift resync 2026-12-31 (v2.0.52): skill triggers follow the R015 thresholds; package-scope skill rules name an alternative.
- Content-drift resync 2026-12-31 (v2.0.52, after review): one count per category, joined keyword lists, no `base_confidence`, missing skills replaced before display.
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): action verbs extended and two trigger targets changed.
- Sync check 2026-12-31 (v2.0.52): the source changed only its sentence on agent frontmatter `permissionMode` (it applies under a `default` or `dontAsk` parent and never raises to bypass); no statement on this page changes.
