> Read by the main conversation before it runs a workflow with dependencies (`pipeline/SKILL.md`, 「Reference files」), and by the agent `tracker-checkpoint` in its first step.

# DAG Orchestration

> **Soft-deprecated — 신규 사용 비권장.** 신규 DAG/오케스트레이션 작업은 네이티브 Workflow tool을 우선 사용하십시오. 위상정렬·병렬 팬아웃·재개를 플랫폼이 직접 제공합니다.
> 이 문서는 기존 파이프라인 호환을 위해 유지됩니다 — `tracker-checkpoint` 에이전트가 이 파일을 읽고, `task-decomposition.md`로 만든 DAG를 이 문서의 절차로 실행합니다. 삭제 대상이 아니라 신규 사용만 비권장하는 상태입니다.
> Origin: #1474 (하네스 표면 정리 — 단계적 이행 결정).

Defines and executes directed acyclic graph (DAG) workflows. The orchestrator uses this file to plan multi-step tasks with dependencies, execute them in topologically-sorted order, and handle failures.

**Orchestrator-only** — only the main conversation uses this procedure (R010). Subagents execute individual nodes.

## Workflow Spec Format

```yaml
# .claude/workflows/<name>.yaml or inline in conversation
workflow:
  name: feature-implementation
  description: Implement a new feature with tests and docs

nodes:
  - id: analyze
    agent: Explore
    model: haiku
    prompt: "Analyze codebase for integration points"

  - id: implement
    agent: lang-typescript-expert
    model: sonnet
    prompt: "Implement the feature"
    depends_on: [analyze]

  - id: test
    agent: qa-engineer
    model: sonnet
    prompt: "Write and run tests"
    depends_on: [implement]

  - id: review
    agent: lang-typescript-expert
    model: opus
    prompt: "Code review"
    depends_on: [implement]

  - id: docs
    agent: arch-documenter
    model: sonnet
    prompt: "Update documentation"
    depends_on: [implement]

  - id: commit
    agent: mgr-gitnerd
    model: sonnet
    prompt: "Commit changes"
    depends_on: [test, review, docs]

config:
  max_parallel: 4          # R009 soft default (hard cap: 5)
  failure_strategy: stop   # stop | skip | retry
  retry_count: 2           # Max retries per node (if strategy=retry)
  timeout_per_node: 300    # Seconds per node (0 = no limit)
```

## Execution Algorithm — Kahn's Topological Sort

```
1. Parse workflow YAML
2. Build adjacency list and in-degree map
3. Validate: detect cycles (error if found)
4. Initialize queue with nodes where in-degree = 0
5. While queue is not empty:
   a. Dequeue up to max_parallel nodes
   b. Execute nodes in parallel via Task tool (R009)
   c. On completion:
      - Success → decrement in-degree of dependents
      - Failure → apply failure_strategy
   d. Stall check:
      - If running node duration > 2x average completed duration
      - AND pending nodes exist with in-degree = 0 (ignoring stalled node's edges)
      - THEN enqueue those independent nodes immediately (adaptive split)
   e. Enqueue newly-ready nodes (in-degree = 0)
6. Verify all nodes executed (detect unreachable nodes)
```

## Execution Rules

| Rule | Detail |
|------|--------|
| Max parallel | 5 concurrent nodes max, 4 default (R009) |
| Agent Teams gate | 3+ parallel nodes → check R018 eligibility |
| Orchestrator only | DAG scheduling runs in main conversation (R010) |
| Node execution | Each node = one Task tool call to specified agent |
| Stall detection | Running node > 2x avg completed duration → enqueue independent pending nodes early |

## Failure Strategies

| Strategy | Behavior |
|----------|----------|
| `stop` | Halt entire DAG on first failure (default) |
| `skip` | Mark failed node as skipped, continue dependents with warning |
| `retry` | Retry failed node up to `retry_count` times, then stop |

## State File Format

The schema is that of `pipeline/SKILL.md`, 「State Tracking」. `steps` has one entry per layer. A layer with several nodes has `"type": "parallel"` and `children`, as in its 「Parallel State Format」. Each node keeps its `depends_on`, so that the graph can be built again:

```json
{
  "pipeline": "feature-implementation",
  "project": "/absolute/path/of/the/repository",
  "started": "2026-03-07T10:00:00Z",
  "status": "running",
  "current_step": 2,
  "steps": [
    {"name": "analyze", "status": "completed", "duration_ms": 12000, "depends_on": []},
    {"name": "implement", "status": "completed", "duration_ms": 45000, "depends_on": ["analyze"]},
    {
      "name": "test, review, docs",
      "type": "parallel",
      "status": "running",
      "children": [
        {"name": "test", "status": "running", "depends_on": ["implement"]},
        {"name": "review", "status": "running", "depends_on": ["implement"]},
        {"name": "docs", "status": "running", "depends_on": ["implement"]}
      ]
    },
    {"name": "commit", "status": "pending", "depends_on": ["test", "review", "docs"]}
  ],
  "outputs": {},
  "error": "only when halted"
}
```

## Display Format

```
[DAG] feature-implementation — 6 nodes
[Layer 0] analyze ← running
[Layer 1] implement ← pending (depends: analyze)
[Layer 2] test, review, docs ← pending (parallel, depends: implement)
[Layer 3] commit ← blocked (depends: test, review, docs)
```

Progress:
```
[DAG Progress] 3/6 nodes completed
  ✓ analyze (12s)
  ✓ implement (45s)
  → test (running)
  → review (running)
  → docs (running)
  ○ commit (blocked)
```

## Common Workflow Templates

### Feature Implementation
```yaml
nodes: [analyze → implement → [test, review, docs] → commit]
```

### Code Review + Fix
```yaml
nodes: [review → fix → re-review → commit]
failure_strategy: retry
```

### Multi-Language Project
```yaml
nodes: [
  analyze → [impl-frontend, impl-backend, impl-db] → integration-test → commit
]
```

### Refactoring
```yaml
nodes: [
  analyze → plan → [refactor-1, refactor-2, refactor-3] → test → review → commit
]
```

## Integration

| Rule | Integration |
|------|-------------|
| R009 | 4 parallel nodes by default, hard cap 5; independent nodes MUST parallelize |
| R010 | DAG scheduler runs only in orchestrator |
| R015 | Display DAG plan before execution |
| R018 | 3+ parallel nodes → check Agent Teams eligibility |
| stuck-recovery (「Moving an agent to a higher model」) | Count node failures from observed results; the outcome file records successes only |
| stuck-recovery | Repeated node failures trigger stuck detection |

## Inline DAG

For ad-hoc workflows without a YAML file:

```
[DAG Plan]
1. analyze (Explore:haiku)
2. implement (lang-typescript-expert:sonnet) ← depends: 1
3. test (qa-engineer:sonnet) ← depends: 2
4. review (lang-typescript-expert:opus) ← depends: 2
5. commit (mgr-gitnerd:sonnet) ← depends: 3, 4

Execute? [Y/n]
```

The orchestrator builds the DAG from this inline format and executes using the same algorithm.

## State Management via tracker-checkpoint

Pipeline 상태는 `tracker-checkpoint` 에이전트로 위임됩니다.

### Flow

Each save goes to `tracker-checkpoint`, which writes atomically.

1. Name of the file: `<state dir>/.claude-pipeline-{name}-{run}-{PPID}.json`. `{run}` is the start time from `date -u +%Y%m%dT%H%M%SZ`, `{PPID}` is the value of `$PPID` in a Bash call of the main conversation. Each run has its own file, so no run overwrites the record of another. If the name exists already, take a new `{run}`.
2. Before the first layer: `running`, all names, `current_step` 0.
3. Before each further layer: the previous layer `completed` or `skipped`, this one `running`, its index in `current_step`.
4. A node fails under `stop`, or a guard stops the run: `halted` and `error`.
5. After the last layer: delete the file. A state file always means an unfinished run.
6. `/pipeline resume` → tracker-checkpoint가 state 로드 → orchestrator에 복원 옵션 제공

### Integration

- `<state dir>`은 헬퍼 `.claude/hooks/scripts/omcustom-state-dir.sh`가 출력하는 절대 경로이며, 헬퍼가 실패하면 state 파일을 쓰지 않고 호출자에게 보고
- tracker-checkpoint delegation: before each layer, on failure and at the end
- resume 시 checkpoint → dag 재빌드 → 미완료 step부터 재개

See `.claude/agents/tracker-checkpoint.md` for agent spec.

## Limitations

- No cycles allowed (DAG = acyclic)
- Max 20 nodes per workflow (complexity guard)
- Nested DAGs not supported (flatten instead)
- Cross-workflow dependencies not supported

## External References

### Multica — Managed Agent Platform

> Reference: [Multica](https://github.com/multica-ai/multica) — managed agent platform for Claude Code/Codex.
> Verdict: INTEGRATE (external reference, not internalize)

Multica's task lifecycle pattern (enqueue → claim → start → complete/fail) is a useful reference for DAG node state management:

| Multica State | DAG Equivalent | Notes |
|---------------|---------------|-------|
| enqueue | pending | Node waiting for dependencies |
| claim | ready | Dependencies resolved, ready to execute |
| start | running | Agent spawned and executing |
| complete | completed | Node finished successfully |
| fail | failed | Node execution failed |

Consider this pattern when extending DAG node state tracking or implementing retry logic.
