---
name: stuck-recovery
description: Detect stuck loops and advise recovery strategies, including when to move an agent to a higher model
scope: core
user-invocable: false
---

# Stuck Recovery Skill

Detects when tasks are stuck in repetitive failure loops and advises recovery strategies. The hook blocks only identical operations in a row; everything else is advice, and the orchestrator decides the action (R010).

## Detection Signals

"In a row" counts `CLAUDE_STUCK_THRESHOLD` calls (default 3).

| Signal | Pattern | Hook |
|--------|---------|------|
| Edit loop | Identical edit of the same file, in a row | `stuck-detector.sh`: hard block (exit 2) |
| Tool loop | Same tool and target, in a row (read-only Bash excluded) | `stuck-detector.sh`: hard block (exit 2) |
| Repeated failure | Same call, same error, 3 times in the last 10 failures | `repeated-failure-advisor.sh`: one hint per error and session |
| Agent retry | Same agent_type fails 2+ times, or 3+ consecutive failures across any agent type | Nothing; the orchestrator watches the results (see "Moving an agent to a higher model") |

## Recovery Strategies

| Strategy | When | Action |
|----------|------|--------|
| Fresh context | Repeated same error | Suggest rephrasing the task |
| Model escalation | 2+ failures of the same agent_type, or 3+ consecutive failures across any agent type | Apply the criteria under "Moving an agent to a higher model" |
| Alternative approach | Edit loop detected | Suggest different file/method |
| Human intervention | All automated strategies exhausted | Ask user for guidance |
| Context reset | Long-running task (>30min) or context >80% | Structured handoff: save state to memory, create fresh session with task summary |

## Moving an agent to a higher model

```
haiku → sonnet → opus
```

No hook advises this since v2.0.51; the orchestrator applies the criteria and decides (R010).

| Criterion | Value | Action |
|-----------|-------|--------|
| Failures of the same agent type (any model) | 2 or more | Escalate; applies when the next spawn would use haiku or sonnet |
| Consecutive failures across any agent type | 3 or more | Escalate; applies when the next spawn would use haiku or sonnet |
| Consecutive successes on an escalated model | 5 | Consider de-escalation |

The outcome ledger records success only (SubagentStop carries no failure signal) and its rows carry model `inherit`, so count failures from the results you observe; consecutive ledger successes are no evidence for de-escalation. When a failed spawn is reported to the main conversation at all: `guides/hook-data-flow/README.md`, "Failure events".

## Architecture

```
PostToolUse (Edit, Write, Bash, Task, Agent) → stuck-detector.sh
  Tracks: tool, path (file path or Bash command), edit hash
  Storage: <state dir>/.claude-tool-history-$PPID (JSON lines, last 100)
  Output: exit 2 + stderr on a hard block; otherwise nothing

PostToolUseFailure (Edit, Write, Bash) → repeated-failure-advisor.sh
  Tracks: a checksum of tool, target and error text; neither text is stored
  Storage: <state dir>/.claude-failures-<checksum of the session id> (last 100)
  Output: one additionalContext per error and session; never blocks
```

## Hook Messages

A hard block prints `=== [Stuck Detection] HARD BLOCK ===` with the reason to stderr; exit 2 delivers it to the model. The repeated failure notice reads "[Repeated Failure] The same call failed with the same error 3 times in the last 10 failures. Change the approach instead of repeating it."

## Integration

- Moving to a higher model is one recovery strategy, see the section above
- Respects R010 (the orchestrator decides the recovery)
- `stuck-detector.sh` uses same PPID-scoped temp file pattern as other hooks; `repeated-failure-advisor.sh` uses the session id

## Context Reset Strategy

For long-running tasks (>30 minutes) or when context usage exceeds 80%, context reset is preferred over compaction:

1. **Save state**: Write current progress, decisions, and open items to native auto-memory
2. **Create handoff**: Generate structured task summary with:
   - Completed steps and their outcomes
   - Current step and its state
   - Remaining steps
   - Key decisions made and their rationale
3. **Reset**: Start fresh session with handoff document as input

Context reset preserves decision quality by avoiding the information loss inherent in compaction. Based on Anthropic's finding that models experience "context anxiety" — prematurely concluding tasks due to perceived token limits.

### When to Use

| Condition | Strategy |
|-----------|----------|
| Context < 60% | Continue normally |
| Context 60-80% | Consider `/compact` |
| Context > 80% OR duration > 30min | Context reset recommended |
| Repeated compaction in same session | Context reset required |
