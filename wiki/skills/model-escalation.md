---
title: Model Escalation
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/model-escalation/SKILL.md
related:
  - [[stuck-recovery]]
  - [[pipeline-guards]]
  - [[R006]]
---

# Model Escalation

Criteria for moving an agent to a higher model after failures; the orchestrator applies them and decides.

## Overview

No hook advises escalation since v2.0.51; the orchestrator applies the criteria and decides ([[R010]]). Escalation path: `haiku → sonnet → opus` (values of the Agent tool's `model` parameter, see [[r006]] "3-tier model specification"; `opus` is the top tier).

| Condition | Action |
|-----------|--------|
| 2+ failures of one agent type, when the next spawn would use haiku or sonnet | Escalate |
| 3+ consecutive failures across any agent type, same condition | Escalate |
| Sustained successes on an escalated model (5) | Consider de-escalation |

The outcome ledger records success only and its rows carry model `inherit`, so failures are counted from observed results, and consecutive ledger successes are no evidence for de-escalation.

## Probe Record (#1912)

Measured on CC 2.1.318 with `claude -p` and a haiku model: `PostToolUseFailure` fired for a spawn error and for a subagent ended by an API error, but not when a subagent exceeded `maxTurns` (two runs). A failure after several successful turns and interactive sessions were not observed. Nothing writes these failures to the ledger; the failure-row writer proposal was closed without implementation.

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[stuck-recovery]], [[pipeline-guards]]
- **See also**: [[R006]], [[R010]], [[R021]]

## Sources

- `.claude/skills/model-escalation/SKILL.md` — skill definition
- Content-drift resync 2026-11-06 (v2.0.16): ledger writer described as recording success only as wired (escalation advisory unreachable), de-escalation tied to consecutive success rows, cost multiplier derived from the model tier (no ledger cost field), corrected Advisory Format, and the #1912 Probe Record.
- Content-drift resync 2026-11-09 (v2.0.18, #1917): the source Cost Guard sentence now limits the de-escalation advisory to spawn `model` values `opus` or `sonnet` (gate vs. `case` distinction, `fable` example); the page did not state the gate before, so the Overview gained one sentence.
- Content-drift resync 2026-12-31 (v2.0.51): `model-escalation-advisor.sh` was removed; the source is now criteria the orchestrator applies.
