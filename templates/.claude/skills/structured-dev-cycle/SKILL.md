---
name: structured-dev-cycle
description: 6-stage structured development cycle with stage-based tool restrictions
scope: core
version: 1.0.0
user-invocable: true
---

# Structured Development Cycle

A disciplined 6-stage development cycle that enforces quality through stage-based tool restrictions. Prevents premature implementation by requiring planning and verification phases.

## Background

Inspired by Pi Coding Agent Workflow Extension's structured development approach. The core insight: restricting file modification tools during planning phases forces thorough analysis before code changes.

## Stages

| # | Stage | Allowed Tools | Blocked Tools | Purpose |
|---|-------|---------------|---------------|---------|
| 1 | **Plan** | Read, Glob, Grep, WebSearch, WebFetch | Write, Edit | Define approach, analyze requirements |
| 2 | **Verify Plan** | Read, Glob, Grep | Write, Edit | Review plan from different perspective |
| 3 | **Implement** | All tools | None | Write code, create files |
| 4 | **Verify Implementation** | Read, Glob, Grep, Bash (tests only) | Write, Edit | Review code, run tests |
| 5 | **Compound** | Read, Bash (tests only) | Write, Edit | Integration testing, cross-module validation |
| 6 | **Done** | Read | Write, Edit | Summary and documentation |

The hook blocks only what the "Blocked Tools" column lists. It does not see Bash, so the Bash limits are instructions that you follow yourself: no modifying command in stage 1, no Bash in stages 2 and 6, only tests in stages 4 and 5. The marker commands under "Stage Tracking" are the only exception.

### Model allocation

Can be used without the six stages. A stronger model works before and a balanced or lighter one after the action, so that complex tasks get proper analysis before and verification after it.

| Phase | Recommended Model | Rationale |
|-------|------------------|-----------|
| Before (analyze/plan): requirements, edge cases, success criteria | opus | Complex architectural reasoning, edge case detection |
| Action (implement/generate) | sonnet | Optimized for code generation, balanced cost |
| Check afterwards (review/test): criteria, regressions, completeness | sonnet or haiku | Structural verification, checklist validation |

| Scenario | Apply? | Reason |
|----------|--------|--------|
| New feature implementation | Yes | Needs analysis → code → verification |
| Bug fix with clear root cause | No | Direct action sufficient |
| Architecture decision | Yes | Heavy pre-reasoning, lighter action |
| Batch file edits | No | Mechanical action, no reasoning needed |
| Security-sensitive changes | Yes | Extra verification phase critical |

- Always include post-verification phase: without it a false completion is likely
- Reserve opus for reasoning-heavy phases; do not plan with haiku

`evaluator-optimizer` (generator and evaluator) and `deep-plan` (research, plan, verify) use the same allocation.

### Stage Model Recommendations

The allocation above, per stage:

| Stage | Recommended Model | Rationale |
|-------|------------------|-----------|
| 1: Plan | opus | Architectural reasoning, requirement analysis |
| 2: Verify Plan | opus | Edge case detection, alternative evaluation |
| 3: Implement | sonnet | Code generation, file creation optimized |
| 4: Verify Implementation | sonnet | Test execution, structural review |
| 5: Compound | sonnet | Integration testing, cross-module validation |
| 6: Done | haiku | Checklist validation, summary generation |

Model selection is advisory — the orchestrator may override based on task complexity.

## Stage Tracking

Stage state is tracked via a marker file for hook enforcement:

```bash
# Set stage (used by orchestrator or skill). If the helper fails, the marker is not written
# and the caller reports it.
d=$(bash "$(git rev-parse --show-toplevel)/.claude/hooks/scripts/omcustom-state-dir.sh") && echo "plan" > "$d/.claude-dev-stage-$PPID"

# Valid stage values (all block Write/Edit except 'implement'):
# plan, verify-plan, implement, verify-impl, compound, done

# Clear stage (disable blocking). `rm` takes no option here: it can be an alias of a trash command
# that rejects -f, and then the marker would stay and keep blocking.
d=$(bash "$(git rev-parse --show-toplevel)/.claude/hooks/scripts/omcustom-state-dir.sh") && { [ ! -e "$d/.claude-dev-stage-$PPID" ] || rm "$d/.claude-dev-stage-$PPID"; }
```

A PreToolUse hook in `.claude/hooks/hooks.json` checks this marker and blocks Write/Edit tools during non-implementation stages.

## Workflow

### Stage 1: Plan
```
[Stage 1/6: Plan]
├── Analyze requirements and constraints
├── Read existing code for context
├── Search for related patterns
├── Define approach with rationale
├── Run the architecture check below
└── Output: Implementation plan document
```

**Exit criteria**: Clear plan with file list, approach description, and risk assessment.

### Stage 2: Verify Plan
```
[Stage 2/6: Verify Plan]
├── Review plan for completeness
├── Check for missing edge cases
├── Validate against existing patterns
├── Consider alternative approaches
└── Output: Plan approval or revision requests
```

**Exit criteria**: Plan verified by different perspective (ideally different model via `dev-review --multi`).

### Stage 3: Implement
```
[Stage 3/6: Implement]
├── Follow verified plan
├── Create/modify files as specified
├── Write tests alongside code
├── Track deviations from plan
└── Output: Implementation complete
```

**Exit criteria**: All planned files created/modified, tests written.

### Stage 4: Verify Implementation
```
[Stage 4/6: Verify Implementation]
├── Run test suite
├── Review code quality
├── Check for plan deviations
├── Validate error handling
└── Output: Verification report
```

**Exit criteria**: All tests pass, no critical issues found. If issues found, return to Stage 3.

### Stage 5: Compound
```
[Stage 5/6: Compound]
├── Run integration tests
├── Cross-module validation
├── Check for side effects
├── Verify documentation accuracy
└── Output: Integration report
```

**Exit criteria**: No integration issues. If issues found, return to Stage 3.

### Stage 6: Done
```
[Stage 6/6: Done]
├── Summarize changes made
├── List files modified
├── Note any deviations from plan
├── Suggest follow-up tasks
└── Output: Completion summary
```

## Architecture check before generation

Finds design violations before any file is generated. Stage 1 runs it. Use it alone for a single new agent, skill or guide.

Compare the request (what is to be generated) and the target paths (where) with these patterns:

| Pattern | Severity | Signal | Suggestion |
|---------|----------|--------|------------|
| Skill-in-Agent | WARN | An agent file (`.claude/agents/*.md`) with detailed step-by-step instructions, scripts or workflow logic: body exceeds ~50 lines OR contains code blocks / numbered step sequences | Extract instructions into `.claude/skills/{name}/SKILL.md`, reference from agent `skills:` frontmatter |
| Agent-in-Skill | WARN | Proposed SKILL.md frontmatter contains agent-only fields (`tools:`, `memory:`, `permissionMode:`); a skill may set `model:` for itself (R006) | Move agent configuration to `.claude/agents/{name}.md`; keep skill focused on instructions |
| Guide-in-Skill | WARN | Proposed SKILL.md body contains reference documentation, tutorials or conceptual explanations: "## Background", "## Concepts", or sections > 100 lines of prose | Move reference content to `guides/{topic}/`, link from skill |
| Cross-Concern Write Without mgr-creator | BLOCK | Target paths include files in 2+ of `.claude/agents/`, `.claude/skills/`, `guides/` in the same request, without routing through mgr-creator | Route the request through mgr-creator (R010 protected path rule) |
| Direct Orchestrator Write | BLOCK | Request implies "I will write X" from orchestrator context rather than "delegate to specialist" | Delegate file writes to appropriate specialist agent per R010 delegation table |
| Spec-Build Confusion | WARN | Target paths include both `.claude/rules/*.md` and any code or `.claude/agents/` or `.claude/skills/` files | Separate rule updates (spec changes) from agent/skill/code changes (build changes) into distinct commits |

- **BLOCK**: requires architectural redesign before proceeding. BLOCK violations must be resolved before generation continues.
- **WARN**: proceed with caution, note in generation plan and show it to the user.
- No hook enforces this; you apply it (advisory-first, R021).

Output without a violation:

```
[ARCH-CHECK] No violations detected — proceed with generation
```

Output with violations:

```
[ARCH-WARNING] {count} potential violation(s) detected:
├── {pattern-name} ({severity}): {description}
│   └── Suggestion: {fix}
```

Rules behind the patterns: R006 (separation of concerns, compilation metaphor) and R010 (protected paths, delegation). Source concept: Contexty AASM (https://github.com/ttalkkak-lab/opencode-contexty). `adversarial-review` and `deep-verify` check the result after generation.

## Integration

### With EnterPlanMode
Stage 1 (Plan) maps to Claude Code's `EnterPlanMode`. When the structured cycle is active:
- EnterPlanMode triggers Stage 1
- ExitPlanMode transitions to Stage 2 (Verify Plan), not directly to implementation

### With Review by Several Models
Stage 2 (Verify Plan) and Stage 4 (Verify Implementation) can invoke `dev-review --multi` for comprehensive review.

### With PreToolUse Hooks
The stage marker file (`<state dir>/.claude-dev-stage-$PPID`, where `<state dir>` is the path printed by `.claude/hooks/scripts/omcustom-state-dir.sh`) is read by a PreToolUse hook that blocks Write and Edit outside stage 3. This provides a safety net beyond instruction-based compliance.

### With Agent Teams
For complex tasks, Agent Teams is **preferred** when available (R018):
- Plan: architect agent
- Verify: reviewer agent(s) — `dev-review --multi` via Agent Teams
- Implement: domain expert agent
- Compound: QA agent

When Agent Teams is enabled AND task involves 3+ agents or review→fix cycles, using Agent Teams is MANDATORY per R018.

## When to Use

| Task Complexity | Recommended Cycle |
|----------------|-------------------|
| Simple fix (< 3 files) | Skip — direct implementation |
| Medium feature (3-10 files) | Stages 1, 3, 4, 6 (skip verify plan, compound) |
| Complex feature (10+ files) | Full 6-stage cycle |
| Architecture change | Full 6-stage cycle with `dev-review --multi` |
| Security-critical code | Full 6-stage cycle (mandatory) |

## Stage Transition Commands

```bash
# Orchestrator manages transitions (if the helper fails, nothing is written and the caller reports it):
d=$(bash "$(git rev-parse --show-toplevel)/.claude/hooks/scripts/omcustom-state-dir.sh") && echo "plan" > "$d/.claude-dev-stage-$PPID"   # Enter planning
d=$(bash "$(git rev-parse --show-toplevel)/.claude/hooks/scripts/omcustom-state-dir.sh") && echo "verify-plan" > "$d/.claude-dev-stage-$PPID"   # Enter plan verification
d=$(bash "$(git rev-parse --show-toplevel)/.claude/hooks/scripts/omcustom-state-dir.sh") && echo "implement" > "$d/.claude-dev-stage-$PPID"   # Enter implementation
d=$(bash "$(git rev-parse --show-toplevel)/.claude/hooks/scripts/omcustom-state-dir.sh") && echo "verify-impl" > "$d/.claude-dev-stage-$PPID"   # Enter impl verification
d=$(bash "$(git rev-parse --show-toplevel)/.claude/hooks/scripts/omcustom-state-dir.sh") && echo "compound" > "$d/.claude-dev-stage-$PPID"   # Enter compound testing
d=$(bash "$(git rev-parse --show-toplevel)/.claude/hooks/scripts/omcustom-state-dir.sh") && echo "done" > "$d/.claude-dev-stage-$PPID"   # Mark done
d=$(bash "$(git rev-parse --show-toplevel)/.claude/hooks/scripts/omcustom-state-dir.sh") && { [ ! -e "$d/.claude-dev-stage-$PPID" ] || rm "$d/.claude-dev-stage-$PPID"; }   # Clear (disable blocking)
```

## Limitations

- **Session scoping**: The marker path is scoped by parent PID (`<state dir>/.claude-dev-stage-$PPID`), so concurrent Claude Code sessions use distinct markers and do not conflict. The reader hooks (`stage-blocker.sh`, `task-state-precompact.sh`) and the writer commands above all resolve `$PPID` to the same Claude Code process, keeping the gate consistent.
- **Per-user state directory**: The marker lives in the user-private state directory printed by the helper, not in a shared directory. If the helper fails, the marker is not written (no fallback to a shared path) and the caller reports it; avoid storing sensitive data in the marker file.

## Permission Mode

Pass `mode: "bypassPermissions"` on Agent calls for compatibility: it is required on CC < 2.1.212 (the per-call default, `acceptEdits`, overrides agent frontmatter `permissionMode`) and ignored on 2.1.212+, where subagents inherit the parent session's permission mode (agent frontmatter `permissionMode` applies only when the parent is in `default` or `dontAsk`, and never raises the mode to `bypassPermissions`). Verify the effective mode before unattended runs: see R010 "Universal bypassPermissions".

## Display Format

```
═══ Structured Dev Cycle ═══════════════════════════
 [■■□□□□] Stage 2/6: Verify Plan
 Files planned: 5 | Risks identified: 2
═════════════════════════════════════════════════════
```
