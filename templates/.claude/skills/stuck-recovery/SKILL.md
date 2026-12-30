---
name: stuck-recovery
description: Detect stuck loops and advise recovery strategies
scope: core
user-invocable: false
---

# Stuck Recovery Skill

Detects when tasks are stuck in repetitive failure loops and advises recovery strategies. The hook blocks only identical operations in a row; everything else is advice, and the orchestrator decides the action (R010).

## Detection Signals

"In a row" counts `CLAUDE_STUCK_THRESHOLD` calls (default 3).

| Signal | Pattern | `stuck-detector.sh` |
|--------|---------|---------------------|
| Edit loop | Identical edit of the same file, in a row | Hard block (exit 2) |
| Tool loop | Same tool and target, in a row (read-only Bash excluded) | Hard block (exit 2) |
| Repeated error | Same error, in a row | Hard block (exit 2) |
| Repeated error, spread out | Same error 3 times within the last 10 calls | One `additionalContext` per error and session |
| Agent retry | Same agent_type fails 3+ times in a row | Nothing; the orchestrator watches the results |

Both error signals need `is_error: true` in the PostToolUse input. That field did not occur in 391 recorded events, so do not count on them.

## Recovery Strategies

| Strategy | When | Action |
|----------|------|--------|
| Fresh context | Repeated same error | Suggest rephrasing the task |
| Model escalation | Agent retry loop | Apply the model-escalation criteria |
| Alternative approach | Edit loop detected | Suggest different file/method |
| Human intervention | All automated strategies exhausted | Ask user for guidance |
| Context reset | Long-running task (>30min) or context >80% | Structured handoff: save state to memory, create fresh session with task summary |

## Architecture

```
PostToolUse (Edit, Write, Bash, Task, Agent) → stuck-detector.sh
  Tracks: tool, path (file path or Bash command), error hash, edit hash
  Storage: <state dir>/.claude-tool-history-$PPID (JSON lines, last 100)
  Output: exit 2 + stderr on a hard block; otherwise at most one additionalContext
```

## Hook Messages

A hard block prints `=== [Stuck Detection] HARD BLOCK ===` with the reason to stderr; exit 2 delivers it to the model. The spread-out error notice reads "The same error appeared {n} times in the last 10 tool calls. Rephrase the task or try a different approach."

## Integration

- Complements model-escalation skill (escalation is one recovery strategy)
- Respects R010 (the orchestrator decides the recovery)
- Uses same PPID-scoped temp file pattern as other hooks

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
