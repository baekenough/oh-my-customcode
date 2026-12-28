# Rules Reference

Rules define coding standards, workflow patterns, and agent behavior. oh-my-customcode includes 23 pre-built rules (R000-R023, with no R014).

## Overview

| Priority | Count | Purpose |
|----------|-------|---------|
| MUST | 14 | Required - never violate |
| SHOULD | 8 | Recommended - strongly encouraged |
| MAY | 1 | Optional - guidelines |

Some rules carry a `paths:` frontmatter and load only when files matching those paths are read or written (for example R006, R017, R019, R021, R022, R023); the others are always loaded.

## MUST Rules

MUST rules are required and should never be violated.

### MUST-language-policy

**ID**: R000

Language and delegation policy:

- Korean for user communication
- Code, file contents, and commits in English
- Delegation model for file operations

### MUST-safety

**ID**: R001

Safety rules for agent operations:

- No exposure of secrets/API keys
- No system file modifications
- No dangerous command execution
- Explicit approval for destructive git commands
- Required checks before destructive operations

### MUST-permissions

**ID**: R002

Permission rules for tool usage (tiers):

- Tier 1: Always allowed, read-only (Read, Glob, Grep, ToolSearch)
- Tier 2: Default (Write, Edit, NotebookEdit)
- Tier 3: Context-dependent (Agent, Skill, plan mode, and similar)
- Tier 4: Approval on first use (Bash, WebFetch, WebSearch)
- Tier 5: Conditional (Agent Teams tools, SendMessage)
- Tier 6: MCP and extension tools

### MUST-agent-design

**ID**: R006

Agent structure requirements:

- One file per agent: `.claude/agents/{name}.md` (kebab-case)
- Required frontmatter: `name`, `description`, `model`, `tools`
- Separation of concerns (skills are reusable knowledge, agents are compiled from them)
- Model specification tiers

### MUST-agent-identification

**ID**: R007

Agent identification in responses:

- Every response must start with agent identification
- Format: Agent name, type, and task
- No exceptions

### MUST-tool-identification

**ID**: R008

Tool usage identification:

- Every tool call must be prefixed with agent and model
- Format: `[agent-name][model] → Tool: <tool-name>`
- Clear tracking of operations

### MUST-parallel-execution

**ID**: R009

Parallel execution requirements:

- Independent tasks must run in parallel
- Default 4 parallel instances, hard cap 5
- Large tasks must be decomposed

### MUST-orchestrator-coordination

**ID**: R010

Orchestrator coordination:

- The main conversation is the only orchestrator
- The orchestrator must not write or edit files directly; it delegates to subagents and herdr children (agents in herdr terminals)
- Subagents do not spawn other subagents
- Clear delegation patterns

### MUST-intent-transparency

**ID**: R015

Intent detection transparency:

- Display reasoning when auto-routing
- Confidence thresholds for confirmation
- Override syntax for explicit routing

### MUST-continuous-improvement

**ID**: R016

Continuous improvement:

- Update rules when violations occur
- Learn from feedback
- Retire stale clauses into HTML comments
- Document changes

### MUST-sync-verification

**ID**: R017

Synchronization verification:

- Full `mgr-sauron:watch` verification before committing agent, skill, or guide changes
- Every `git push` needs a full verification pass on the committed tree right before it
- Report discrepancies

### MUST-agent-teams

**ID**: R018

Agent Teams integration (conditional - when `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` AND the `TeamCreate` tool is present in the tool list; the env var alone is not sufficient, and `SendMessage` presence alone is not evidence either):

- Detection: as of CC v2.1.233+, `TeamCreate` is not registered in the tool list (measured) — Agent Teams is dormant in this runtime, and R009/R010 govern instead
- Mandatory use of Agent Teams for qualifying coordinated tasks
- Decision matrix for Task tool vs Agent Teams
- Team composition patterns
- Graceful fallback to Task tool when disabled

### MUST-completion-verification

**ID**: R020

Completion verification:

- Verify the actual outcome before declaring a task done
- Completion criteria per task type (release, implementation, documentation, git operations, and more)
- Subagent reports are verified, not assumed

### MUST-enforcement-policy

**ID**: R021

Enforcement policy:

- Advisory-first model: most rules are prompt-based, not hard-blocked
- Enforcement tiers from hard block to prompt-based guidance
- Promotion to a hard block needs measured violations, user approval, and a rollback plan

## SHOULD Rules

SHOULD rules are strongly recommended but may have exceptions.

### SHOULD-interaction

**ID**: R003

Interaction guidelines:

- Brevity in responses
- Clarity in instructions
- Transparency about actions
- Status report format

### SHOULD-error-handling

**ID**: R004

Error handling patterns:

- Error classification (Warning, Error, Critical)
- Error report format
- Recovery strategies
- Preventive validation

### SHOULD-memory-integration

**ID**: R011

Memory integration using native auto memory only (`memory/MEMORY.md` + agent frontmatter `memory:`):

- Mid-session immediate save
- Session-end auto-save
- Memory scopes (`user` / `project` / `local`)
- Consult memory before starting work

### SHOULD-hud-statusline

**ID**: R012

HUD statusline display:

- Real-time status information
- Progress tracking
- Update triggers
- Component format

### SHOULD-ecomode

**ID**: R013

Ecomode for efficiency:

- Compact output format
- Aggregation patterns
- Result compression
- Activation conditions

### SHOULD-ontology-rag-routing

**ID**: R019

Routing enrichment (the file name is kept from an earlier version; ontology-rag itself was removed in v2.0.24):

- Routing skills look up `wiki/index.yaml` when routing confidence is below 90%
- Advisory only; R015 thresholds and display do not change

### SHOULD-wiki-sync

**ID**: R022

Wiki sync:

- Update the matching `wiki/` pages when agents, skills, rules, or guides change
- Architecture changes update `wiki/architecture/`

### SHOULD-verification-ladder

**ID**: R023

Verification ladder:

- Verify in cost order: deterministic checks, then a cheap LLM, then an expensive LLM, then a human
- Proceed to the next tier only after the cheaper tier passes

## MAY Rules

MAY rules are optional guidelines.

### MAY-optimization

**ID**: R005

Optimization guidelines:

- Parallel processing when appropriate
- Caching strategies
- Lazy loading
- Token optimization

## Rule Structure

Rules follow this structure:

```markdown
# [PRIORITY] Rule Name

> **Priority**: MUST/SHOULD/MAY | **ID**: R0XX

## Core Rule

What the rule requires.

## Details

Subsections, tables, and examples.
```

## Rule Locations

Rules are stored in `.claude/rules/`:

```
.claude/rules/
├── MUST-language-policy.md
├── MUST-safety.md
├── MUST-permissions.md
├── MUST-agent-design.md
├── MUST-agent-identification.md
├── MUST-tool-identification.md
├── MUST-parallel-execution.md
├── MUST-orchestrator-coordination.md
├── MUST-intent-transparency.md
├── MUST-continuous-improvement.md
├── MUST-sync-verification.md
├── MUST-agent-teams.md
├── MUST-completion-verification.md
├── MUST-enforcement-policy.md
├── SHOULD-interaction.md
├── SHOULD-error-handling.md
├── SHOULD-memory-integration.md
├── SHOULD-hud-statusline.md
├── SHOULD-ecomode.md
├── SHOULD-ontology-rag-routing.md
├── SHOULD-wiki-sync.md
├── SHOULD-verification-ladder.md
├── MAY-optimization.md
└── index.yaml
```

## Modifying Rules

Edit rules directly or create new ones:

```bash
# Edit existing rule
code .claude/rules/MUST-safety.md

# Create new rule
code .claude/rules/SHOULD-my-rule.md
```

## Rule Enforcement

Enforcement is advisory-first (R021): most rules are applied through prompts, a few are backed by hooks, and only a small number of hooks block a tool call.

See [Customization](/guide/customization) for creating your own rules.
