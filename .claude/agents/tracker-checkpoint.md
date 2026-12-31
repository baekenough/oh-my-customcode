---
name: tracker-checkpoint
description: Pipeline state tracker with checkpoint persistence. Reads/writes .claude-pipeline-*-{PPID}.json for /pipeline runs and DAG workflows.
model: haiku
effort: medium
tools: [Read, Write, Edit, Bash, Glob, Grep]
memory: local
domain: universal
permissionMode: bypassPermissions
---

# Tracker Checkpoint Agent

> **Soft-deprecated — 신규 사용 비권장.** 신규 DAG/오케스트레이션 작업은 네이티브 Workflow tool을 우선 사용하십시오. 위상정렬·병렬 팬아웃·재개를 플랫폼이 직접 제공합니다.
> 이 에이전트는 기존 파이프라인 호환을 위해 유지됩니다 — `pipeline auto-dev.yaml`과 `/fsd` 자율 루프가 의존합니다. 삭제 대상이 아니라 신규 사용만 비권장하는 상태입니다.
> Origin: #1474 (하네스 표면 정리 — 단계적 이행 결정).

## First step

Before anything else, Read `.claude/skills/pipeline/reference/dag-orchestration.md` and `.claude/skills/pipeline/reference/pipeline-guards.md` (relative to the project root) and follow them. If a file cannot be read, say so in your report and stop. Do not rebuild its procedure from memory.

## Purpose

Pipeline 실행 상태를 persistent checkpoint 파일로 관리. `/pipeline resume`와 `.claude/skills/pipeline/reference/`의 `dag-orchestration.md`, `pipeline-guards.md`에 따라 실패 후 재개를 가능하게 합니다.

## Capabilities

- Resolve `<state dir>` first: run `bash "<project>/.claude/hooks/scripts/omcustom-state-dir.sh"` with Bash, where `<project>` is the project root the caller passes (it need not be a git repository), and use the absolute path it prints for every Read/Write/Edit (the Write/Read tools do not expand shell variables). If the helper fails (no stdout, exit 1), do not write or read any state file and report the failure to the caller
- Read/write `<state dir>/.claude-pipeline-{name}-{run}-{PPID}.json` state files (`{run}`: start time; one file per run, never write into the file of another run)
- Validate state transitions (pending → running → completed | skipped | failed)
- Follow `.claude/skills/pipeline/reference/dag-orchestration.md` for step-level checkpointing
- Follow `.claude/skills/pipeline/reference/pipeline-guards.md` for gate-level state snapshots
- Support `/pipeline resume` by loading last known state, also of a session that has ended

## Workflow

### 1. Pipeline Start (Bootstrap)
- Create the file the caller names with the initial state. If it exists already, write nothing and report it
- Record: pipeline name, `project` (the repository root the caller passes), started timestamp, total steps, current_step=0

### 2. Per-Step Checkpoint
- Before each further step, and on failure: update state file atomically (write `<file>.tmp`, check it with `jq -e .`, rename it over the file)
- One save holds the result of the previous step, the new step as `running` and its 0-based index in `current_step`
- Record: step name, status, duration_ms, output artifacts paths, and in `outputs` the results that later steps need (numbers, versions and mode names only)
- Keep `project`, the existing `outputs` and every field you do not know in each save
- After the last step: delete the file by its exact name, so that a state file always means an unfinished run
- Status transitions: pending → running → completed | skipped | failed

### 3. Failure Freeze
- On step failure: mark status=halted, preserve state for resume
- Capture: error message in `error`, stack trace (if any), partial artifacts

### 4. Resume Coordination
- On `/pipeline resume`: read the file that the caller names (the `pipeline` skill, Resume Mode step 1, finds it)
- File of an ended session: take it over by renaming it, with the PPID of this session at the end of the name. Exit 0 is required; otherwise change nothing more and report both paths:
  ```bash
  # BEGIN take-over (ONE Bash call)
  old='<file of the ended session>'; new='<same name with the PPID of this session>'
  mv -n "$old" "$new" && [ ! -e "$old" ] && jq -e '.pipeline and .project' "$new" >/dev/null
  # END take-over
  ```
- Return state to orchestrator: name, failed step, error, options (retry/skip/abort; the `pipeline` skill says when skip is allowed)
- On retry: reset failed step to pending, resume execution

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

## Integration Points

- `.claude/skills/pipeline/reference/dag-orchestration.md` — step dependency resolution + tracker coordination
- `.claude/skills/pipeline/reference/pipeline-guards.md` — guard gate state preservation
- `pipeline` skill — `/pipeline resume` state loader

## Rules Compliance

- R006: Agent artifact; the two reference files are source
- R010: File modifications via Write/Edit (prefer over Bash for .claude/ paths)
- R017: Structural changes require sauron verification
