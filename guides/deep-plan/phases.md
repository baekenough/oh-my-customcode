# deep-plan — Phase Implementation Detail

Companion to `guides/deep-plan/README.md`. Detailed workflow for each phase.

## Phase 1: Discovery Research

Invoke the `/research` skill internally for comprehensive topic analysis.

```
Phase 1: Discovery Research
├── Skill(research, args="<topic>")
├── 10-team parallel analysis (3 batches × 4/4/2)
├── Cross-verification loop (opus + codex)
├── ADOPT / ADAPT / AVOID taxonomy
└── Output: research report (artifact)
```

### Execution Modes

- **Orchestrator mode**: Delegates to `/research` skill via `Skill(research, args="<topic>")`.
- **Teams mode**: Executes the research workflow inline — the member spawns research teams directly as sub-agents when its tool set includes Agent (otherwise it reports the needed spawns and the orchestrator spawns them, R018). Does NOT use `Skill(research)`: the member's prompt already contains the research workflow (see "Prompt Embedding Pattern" below).

The executor waits for completion before proceeding to Phase 2.

**Output**: Full research report with ADOPT/ADAPT/AVOID taxonomy (persisted as artifact by `/research`).

## Phase 2: Reality-Check Planning

Ground-truth the research findings against the actual codebase.

```
Phase 2: Reality-Check Planning
├── EnterPlanMode
├── Explore agents (up to 3 parallel)
│   ├── Explore 1: Verify ADOPT items exist/don't exist
│   ├── Explore 2: Check ADAPT items for current state
│   └── Explore 3: Validate AVOID alternatives
├── Gap analysis table
├── Refined plan (real gaps only)
└── ExitPlanMode → user approval
```

### Steps

1. **Enter Plan Mode**: `EnterPlanMode` to activate planning context.

2. **Codebase Exploration**: Spawn up to 3 Explore agents in parallel to verify research assumptions:
   - Each ADOPT item: Does it already exist? Partially implemented?
   - Each ADAPT item: What is the current state to adapt from?
   - Each AVOID item: Are the alternatives already available?

3. **Deliverable Dependency Verification**: After exploration, verify inter-deliverable dependencies:
   - For each deliverable pair, check: do they share files, functions, or modules?
   - Classify each pair: `independent` (parallel-safe), `sequential` (order required), `shared-state` (synchronization needed)
   - **Default bias**: Assume `independent` unless exploration finds concrete shared state
   - Build dependency matrix:

   ```
   | Deliverable A | Deliverable B | Classification | Evidence |
   |---------------|---------------|----------------|----------|
   | D1: Auth      | D2: API       | independent    | No shared files |
   | D1: Auth      | D3: Tests     | sequential     | D3 tests D1 output |
   ```

   - **Orchestrator override**: The dependency classification is advisory. The orchestrator or user can reclassify pairs when automated analysis is overly conservative.

4. **Gap Analysis**: Build a reconciliation table:

   ```
   | Research Finding | Actual Code State | Gap Type | Action | Dependencies |
   |-----------------|-------------------|----------|--------|-------------|
   | "No caching"    | Redis client exists | Overestimate | Remove from plan | — |
   | "Need auth middleware" | No auth layer | Real gap | Keep in plan | D3 (sequential) |
   | "Migrate to v3" | Already on v3.1 | Overestimate | Remove from plan | — |
   | "Add rate limiting" | Basic limiter exists | Partial gap | Adapt existing | independent |
   ```

5. **Refined Plan**: Write implementation plan containing ONLY real gaps:
   - Remove overestimates (already implemented)
   - Adjust partial gaps (adapt, don't rebuild)
   - Prioritize real gaps by impact

6. **User Approval**: `ExitPlanMode` presents the refined plan for user review.
   - Include dependency matrix in plan output
   - Display override option: "Dependency classifications are advisory. Reply with reclassifications if needed."

## Phase 3: Plan Verification Research

Validate the refined plan with focused research before implementation begins.

```
Phase 3: Plan Verification Research
├── 3-team focused verification
│   ├── T1: Technical feasibility
│   ├── T2: Conflict/duplication check
│   └── T3: Test strategy & risk
├── Verdict: PASS or REVISE
├── PASS → implementation advisory
└── REVISE → return to Phase 2
```

### Teams (3 parallel, NOT full 10-team)

| Team | Focus | Verifies |
|------|-------|----------|
| T1 | Technical feasibility | Can the plan be implemented with current stack/deps? |
| T2 | Conflict & duplication | Does the plan conflict with in-flight work or duplicate existing code? |
| T3 | Test strategy & risk | Is the plan testable? What are the failure modes? |

**Invocation**: Phase 3 teams are spawned directly as parallel agents (NOT via `Skill(research)`). The orchestrator creates 3 focused agents, each with a specific verification mandate derived from the Phase 2 plan.

**Model selection**: sonnet for teams, opus for synthesis (Agent-tool Tier 3 enum — see `guides/multi-model-routing/README.md`).

### Verdict

| Verdict | Condition | Action |
|---------|-----------|--------|
| **PASS** | All 3 teams verify without critical issues | Display implementation advisory |
| **REVISE** | Any team finds blocking issues | Return to Phase 2 with feedback for plan refinement |

**REVISE limit**: After 2 REVISE cycles, escalate; the options include scope reduction (drop the non-converging item, register a follow-up issue, continue), applied automatically when `unattended_mode` is true and offered to the user otherwise, and a "don't ask" instruction never waives the cap (#1997).

## Artifact Persistence

Phase 1 research artifact is persisted by the `/research` skill.

Phase 3 verification report path: `.claude/outputs/sessions/{YYYY-MM-DD}/deep-plan-{HHmmss}.md`

**Artifact write protocol**: Under `bypassPermissions` (CC < 2.1.212: pass `mode: "bypassPermissions"` per call; CC >= 2.1.212: `mode` is ignored and the parent session's mode is inherited — verify the effective mode per R010 「Universal bypassPermissions」), write artifacts under `.claude/outputs/` directly with the Write tool (create the dated directory first if needed). Direct `Write`/`Edit`/`Bash` on `.claude/` is permitted since CC v2.1.121 — no `/tmp/*.sh` wrapping is needed (R006/R010). Only catastrophic shell operations (`rm -rf /`) remain blocked by independent safety guards.

When spawning the final synthesis agent to write this artifact, include these instructions verbatim in the agent prompt:

```
**Artifact write protocol (mandatory for this task)**

Write the artifact under `.claude/outputs/` directly with the Write tool:
1. Ensure the dated directory exists: .claude/outputs/sessions/<date>/
2. Write .claude/outputs/sessions/<date>/deep-plan-<HHmmss>.md with the Write tool.
This Agent call needs `mode: "bypassPermissions"` on CC < 2.1.212 and inherits the parent session's mode on CC >= 2.1.212; under bypassPermissions, direct Write/Edit/Bash on `.claude/` is permitted (CC v2.1.121+) — no /tmp/*.sh wrapping needed.
```

Artifact metadata header:

```markdown
---
skill: deep-plan
date: {ISO-8601 with timezone}
query: "{original user query}"
phases_completed: 3
verdict: PASS|REVISE
---
```

## Display Format

Before execution:

```
[Deep Plan] {topic}
├── Phase 1: Discovery Research (10 teams, 3 batches)
├── Phase 2: Reality-Check Planning (up to 3 Explore agents)
└── Phase 3: Plan Verification (3 focused teams)

Estimated phases: 3 | Models: sonnet → opus
Execute? [Y/n]
```

Phase transitions:

```
[Deep Plan] Phase 1/3 — Discovery Research
├── Research skill active...
└── Awaiting 10-team results

[Deep Plan] Phase 2/3 — Reality-Check Planning
├── Gap analysis: 6 ADOPT items → 2 real gaps, 4 overestimates
└── Refined plan: 5 action items (down from 12)

[Deep Plan] Phase 3/3 — Plan Verification
├── T1 (feasibility): ✓ PASS
├── T2 (conflicts): ✓ PASS
├── T3 (test/risk): ✓ PASS
└── Verdict: PASS — ready for implementation
```

## Post-Completion Advisory

After PASS verdict:

```
[Advisory] Verified plan ready for implementation.
├── For complex implementations (10+ files): /structured-dev-cycle
├── For parallel task execution: superpowers:subagent-driven-development
└── For simple tasks (< 3 files): proceed directly
```

## Teams Mode (Agent Teams)

When running inside an Agent Teams member (not via Skill tool), the deep-plan workflow operates identically with these adaptations. Sub-agent spawning and `SendMessage` delivery below apply only when the member's tool set includes Agent and SendMessage respectively; when either is absent, follow R018 "멤버 도구 부재 시 대체 규약" — file channels and orchestrator relay (#1817):

1. Phase 1: Executes research workflow inline (not via `Skill(research)`) — spawns 10 research teams as sub-agents (requires Agent)
2. Phase 2: Uses EnterPlanMode/ExitPlanMode and Explore agents normally
3. Phase 3: Spawns 3 verification teams as sub-agents (requires Agent)
4. Delivers final verified plan via `SendMessage` to team lead (if SendMessage is absent: artifact file relayed by orchestrator)

### Prompt Embedding Pattern

```
# When spawning a Teams member for deep-plan:
Agent(
  name: "planner-1",
  team_name: "my-team",
  prompt: """
  You are a deep-plan agent. Follow the deep-plan skill workflow:
  {contents of deep-plan/SKILL.md}

  Also follow this research workflow for Phase 1:
  {contents of research/SKILL.md}

  Topic: {user's planning topic}
  Deliver verified plan via SendMessage to team lead when complete.
  If SendMessage is not in your tool set, write the plan to an artifact
  file and report its path for the orchestrator to relay.
  """
)
```

### Orchestrator vs Teams Mode Differences

| Aspect | Orchestrator Mode | Teams Mode |
|--------|------------------|------------|
| Invocation | `Skill(deep-plan)` | Prompt embedding |
| Phase 1 research | `Skill(research)` | Inline execution |
| Result delivery | Return to main conversation | `SendMessage` to team lead (if absent: artifact file relayed by orchestrator) |
| Plan approval | User via ExitPlanMode | Team lead via SendMessage (if absent: via orchestrator-relayed artifact file) |

## Fallback Behavior

| Scenario | Fallback |
|----------|----------|
| Phase 1 `/research` fails | Manual analysis, then proceed to Phase 2 |
| Phase 2 EnterPlanMode unavailable | Perform analysis without plan mode context |
| Phase 3 REVISE ≥ 2 times | Escalate with scope reduction as an option (automatic when `unattended_mode` is true, offered to the user otherwise; never waived by "don't ask") |
| Explore agent failure | Reduce parallel count, retry with remaining |
| Partial team failure | Synthesize from available results, note gaps |

## Agent Teams (R018) Decisions

| Phase | Without Agent Teams | With Agent Teams |
|-------|--------------------|--------------------|
| Phase 1 | Delegates to `/research` (handles internally) | Delegates to `/research` (handles internally) |
| Phase 2 | Up to 3 Explore agents via Agent tool | Up to 3 Explore agents via Agent tool (below threshold) |
| Phase 3 | 3 agents via Agent tool | 3 agents — at threshold, prefer Agent Teams for coordination |

Phase 3's 3-team verification is at the Agent Teams threshold (3+ agents) and benefits from peer messaging for cross-verification.

## Model Selection

| Phase | Component | Model | Rationale |
|-------|-----------|-------|-----------|
| Phase 1 | Research teams | sonnet | Delegated to /research skill |
| Phase 1 | Verification | opus | Delegated to /research skill |
| Phase 2 | Explore agents | haiku | Fast codebase search |
| Phase 2 | Gap analysis | opus | Complex reconciliation reasoning |
| Phase 3 | Verification teams | sonnet | Balanced analysis |
| Phase 3 | Synthesis/verdict | opus | Final judgment |
