---
name: model-escalation
description: Criteria for moving an agent to a higher model after failures; the orchestrator applies them and decides
scope: core
user-invocable: false
---

# Model Escalation Skill

Criteria for moving an agent to a higher model after failures. No hook advises this since v2.0.51; the orchestrator applies the criteria and decides (R010).

## Escalation Path

```
haiku → sonnet → opus
```

## Trigger Conditions

| Condition | Action |
|-----------|--------|
| 2+ recorded failures for the same agent type (any model; applies when the next spawn would use haiku or sonnet) | Escalate |
| 3+ consecutive failures across any agent type | Escalate (applies when the next spawn would use haiku or sonnet) |
| Sustained consecutive successes on an escalated model | Consider de-escalation |

## Thresholds

Criteria the orchestrator applies:

| Criterion | Value | Description |
|----------|-------|-------------|
| `FAILURE_THRESHOLD` | 2 | Failures of one agent type before escalation |
| `CONSECUTIVE_THRESHOLD` | 3 | Consecutive failures before escalation |
| `COOLDOWN` | 5 | Successes before considering de-escalation |

The outcome ledger records success only (SubagentStop carries no failure signal) and its rows carry model `inherit`, so count failures from the results you observe; consecutive ledger successes are no evidence for de-escalation.

## Architecture

```
SubagentStop → task-outcome-recorder.sh (the only wiring; not PostToolUse)
  Records: agent_type, model ("inherit"), outcome (as wired, always success)
  Storage: <state dir>/.claude-task-outcomes-$PPID (JSON lines, append-only for the session)
```

## Probe Record (#1912)

Measured on CC 2.1.318 with `claude -p` and a haiku model:

- `PostToolUseFailure` fired for a spawn error (unknown `subagent_type`) and for a subagent terminated by an API error after `SubagentStart`.
- It did not fire when the subagent exceeded its `maxTurns` (two runs, both `maxTurns=1`: foreground, `PostToolUse` reported `status=completed`; default run, `PostToolUse` reported `status=async_launched`).
- Not observed: a failure after several successful turns, and interactive sessions.
- Nothing writes these failures to the ledger (the proposal to add a failure-row writer was closed in #1912 without implementation).
