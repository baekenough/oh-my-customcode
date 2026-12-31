---
title: "tracker-checkpoint"
type: agent
updated: 2026-12-31
sources:
  - .claude/agents/tracker-checkpoint.md
related:
  - [[r006]]
  - [[r010]]
  - [[r017]]
  - [[r011]]
  - [[pipeline]]
---

# tracker-checkpoint

Pipeline execution state tracker that persists checkpoint files so failed pipelines can resume from the last successful step rather than restarting from scratch.

> **Soft-deprecated (since #1474)** — new DAG/orchestration work should prefer the native Workflow tool, which provides topological sort, parallel fan-out, and resume directly at the platform level. This agent is retained only for backward compatibility with `pipeline auto-dev.yaml` and the `/fsd` autonomous loop, which still depend on it. It is not slated for deletion — only new usage is discouraged as part of a staged migration.

## Overview

`tracker-checkpoint` owns the lifecycle of `<state-dir>/.claude-pipeline-{name}-{run}-{PPID}.json` state files (`{run}` is the start time: one file per run, never written into another run's file). `<state-dir>` is the per-user directory printed by `.claude/hooks/scripts/omcustom-state-dir.sh` (#2048); the agent runs the helper under the project root the caller passes (it need not be a git repository) with Bash first and uses the absolute path for every Read/Write/Edit, because those tools do not expand shell variables. If the helper fails (no stdout, exit 1), it reads and writes no state file and reports the failure to the caller. It creates the file the caller names on pipeline bootstrap (recording `project`, the repository root the caller passes; if the file exists it writes nothing and reports), saves atomically before each further step and on failure (`<file>.tmp`, `jq -e .`, rename; `project`, `outputs` and unknown fields are kept), deletes the file after the last step so that a remaining file always means an unfinished run, freezes state on failure, and serves the saved state back to the orchestrator on `/pipeline resume [name]`, also for a session that has ended. It reads the file the caller names (found by the `pipeline` skill, Resume Mode step 1); a file of an ended session is taken over by renaming it (`mv -n`) so that the name ends with the current PPID; if that does not exit 0, nothing more is changed and both paths are reported. It is pipeline-internal and has no user trigger: the reference files `dag-orchestration.md` and `pipeline-guards.md` of the `pipeline` skill delegate to it, while a user's resume request goes to `/pipeline resume [name]` and a state question to `/pipeline status [name]`. This design separates state persistence from pipeline logic — DAG orchestration resolves dependencies, the pipeline guards enforce quality gates, and tracker-checkpoint is the single writer of ground-truth execution state.

**First step:** the agent Reads `.claude/skills/pipeline/reference/dag-orchestration.md` and `pipeline-guards.md` in the same folder and follows them. If a file cannot be read, it says so and stops.

## State File Schema

```json
{
  "pipeline": "{name}",
  "project": "repository root (git rev-parse --show-toplevel, else pwd -P)",
  "started": "ISO-8601",
  "status": "running|halted",
  "current_step": 1,
  "steps": [
    {"name": "triage", "status": "completed", "duration_ms": 5000, "artifacts": []},
    {"name": "plan", "status": "running"}
  ],
  "outputs": {"version": "vX.Y.Z", "issues": [1, 2], "compression_mode": "standard"},
  "error": "only when halted"
}
```

State transitions follow a strict machine: `pending → running → completed | skipped | failed`. `outputs` holds the results later steps need (numbers, versions and mode names only). On failure the status is set to `halted`, the message goes into `error`, and partial artifact paths are preserved.

## Key Details

- **Model**: haiku
- **Effort**: medium
- **Tools**: Read, Write, Edit, Bash, Glob, Grep
- **Memory**: local ([[r011]] — local scope, git-untracked; changed from `project` in v1.1.13/#1468)
- **Domain**: universal
- **Permission**: bypassPermissions

## Integration Points

| Integrator | How |
|-----------|-----|
| `pipeline/reference/dag-orchestration.md` | Step dependency resolution calls tracker to record per-step state |
| `pipeline/reference/pipeline-guards.md` | Gate-level snapshots written to state file for quality gate auditing |
| `pipeline` skill | `/pipeline resume [name]` reads last halted state and returns retry/skip/abort options to orchestrator (the skill says when skip is allowed) |

## Rules Compliance

- **[[r006]]**: The two reference files are source; agent body stays workflow-focused
- **[[r010]]**: File modifications go through Write/Edit (not Bash) to avoid `.claude/` sensitive-path prompts
- **[[r017]]**: Structural changes require `mgr-sauron:watch` before commit

## Sources

- `.claude/agents/tracker-checkpoint.md` — agent definition
