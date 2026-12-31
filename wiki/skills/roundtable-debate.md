---
title: roundtable-debate
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/roundtable-debate/SKILL.md
related:
  - [[adversarial-review]]
  - [[evaluator-optimizer]]
  - [[R009]]
  - [[R018]]
---

# roundtable-debate

Multi-agent structured debate with anti-groupthink mechanisms — divergence preservation over consensus.

## Overview

Designed for situations where diverse perspectives matter more than a single answer. Runs 4–5 persona agents through a 2-round hard-capped debate. Produces three outputs: shared consensus (if any), preserved minority opinions, and Devil's Advocate final dissent. Uses Agent Teams (R018) and artifact channel protocol (R006) for inter-phase handoff.

## Key Details

- **Scope**: core
- **Run by**: the main conversation, which dispatches the personas ([[r010]]); no `context: fork`
- **Version**: 1.0.0
- **Argument hint**: `<topic>`
- **Source**: cc-roundtable pattern (github.com/gaebalai/cc-roundtable)

## Anti-Groupthink Mechanisms

| Problem | Mechanism |
|---------|-----------|
| Anchoring | Round 0 — independent parallel analysis before any peer exposure |
| Groupthink | Devil's Advocate persona (mandatory dissenter slot) |
| Degeneration of Thought | 2-round hard cap (research-based: diversity drops sharply after round 3) |
| Minority opinion suppression | Explicit 3-justification requirement to reject minority views |

## Workflow Phases

1. **Phase 0** — Independent parallel analysis (4–5 personas, no peer visibility)
2. **Phase 1** — Round 1 discussion via SendMessage (if a member's tool set lacks SendMessage, opinions go to artifact files whose paths the orchestrator relays — [[R018]] "멤버 도구 부재 시 대체 규약", #1817); minority opinions tracked separately
3. **Phase 2** — Round 2 convergence attempt; terminates regardless of consensus
4. **Phase 3** — Orchestrator synthesizes 3-part report; unresolved areas marked "합의 없음 — 사용자 결정 필요"

When Agent Teams is inactive (R018 Detection), `TeamCreate` is skipped and the same four personas run in parallel through the Agent tool; each later round runs them again with the other personas' artifact paths.

## Default Personas

| Persona | Role |
|---------|------|
| architect | Structural consistency, R006 separation of concerns |
| critic-devil | Devil's Advocate — always holds opposing position |
| implementer | Feasibility, cost |
| user-advocate | UX, developer experience |

## When to Use

| Situation | Recommended skill |
|-----------|------------------|
| Need diverse risk discovery | `roundtable-debate` |
| Intentional divergence + minority protection | `roundtable-debate` |
| Single-verdict validation | `dev-review --multi` |

## Relationships

- **Complements**: [[adversarial-review]], [[evaluator-optimizer]]
- **Requires**: R018 (Agent Teams when enabled), R009 (parallel Phase 0), R006 (artifact channel)
- **See also**: [multi-agent-debate-patterns](../guides/multi-agent-debate-patterns.md)

## Sources

- `.claude/skills/roundtable-debate/SKILL.md` — skill definition
- `guides/multi-agent-debate-patterns/README.md` — pattern theory and selection matrix
