---
title: "tracker-checkpoint"
type: agent
updated: 2026-12-25
sources:
  - .claude/agents/tracker-checkpoint.md
related:
  - [[r006]]
  - [[r010]]
  - [[r017]]
  - [[r011]]
  - [[dag-orchestration]]
---

# tracker-checkpoint

Pipeline execution state tracker that persists checkpoint files so failed pipelines can resume from the last successful step rather than restarting from scratch.

> **Soft-deprecated (since #1474)** — new DAG/orchestration work should prefer the native Workflow tool, which provides topological sort, parallel fan-out, and resume directly at the platform level. This agent is retained only for backward compatibility with `pipeline auto-dev.yaml` and the `/fsd` autonomous loop, which still depend on it. It is not slated for deletion — only new usage is discouraged as part of a staged migration.

## Overview

`tracker-checkpoint` owns the lifecycle of `<state-dir>/.claude-pipeline-{name}-{PPID}.json` state files. `<state-dir>` is the per-user directory printed by `.claude/hooks/scripts/omcustom-state-dir.sh` (#2048); the agent runs the helper with Bash first and uses the absolute path for every Read/Write/Edit, because those tools do not expand shell variables. If the helper fails (no stdout, exit 1), it reads and writes no state file and reports the failure to the caller. It creates the file on pipeline bootstrap, updates it atomically after each step, freezes state on failure, and serves the saved state back to the orchestrator on `/pipeline resume [name]`. It is pipeline-internal and has no user trigger: `dag-orchestration` and `pipeline-guards` delegate to it, while a user's resume request goes to `/pipeline resume [name]` and a state question to `/pipeline status [name]`. This design separates state persistence from pipeline logic — dag-orchestration resolves dependencies, pipeline-guards enforces quality gates, and tracker-checkpoint is the single writer of ground-truth execution state.

## State File Schema

```json
{
  "pipeline": "{name}",
  "started": "ISO-8601",
  "status": "running|completed|halted",
  "current_step": 0,
  "steps": [
    {"name": "triage", "status": "completed", "duration_ms": 5000, "artifacts": []},
    {"name": "plan", "status": "running"}
  ]
}
```

State transitions follow a strict machine: `pending → running → completed | failed`. On failure the status is set to `halted` and all partial artifact paths are preserved.

## Key Details

- **Model**: haiku
- **Effort**: medium
- **Tools**: Read, Write, Edit, Bash, Glob, Grep
- **Skills**: `dag-orchestration`, `pipeline-guards`
- **Memory**: local ([[r011]] — local scope, git-untracked; changed from `project` in v1.1.13/#1468)
- **Domain**: universal
- **Permission**: bypassPermissions

## Integration Points

| Integrator | How |
|-----------|-----|
| `dag-orchestration` skill | Step dependency resolution calls tracker to record per-step state |
| `pipeline-guards` skill | Gate-level snapshots written to state file for quality gate auditing |
| `pipeline` skill | `/pipeline resume [name]` reads last halted state and returns retry/skip/abort options to orchestrator |

## Rules Compliance

- **[[r006]]**: Skills (`dag-orchestration`, `pipeline-guards`) are source; agent body stays workflow-focused
- **[[r010]]**: File modifications go through Write/Edit (not Bash) to avoid `.claude/` sensitive-path prompts
- **[[r017]]**: Structural changes require `mgr-sauron:watch` before commit

## Sources

- `.claude/agents/tracker-checkpoint.md` — agent definition
