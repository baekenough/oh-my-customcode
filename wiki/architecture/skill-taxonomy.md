---
title: Skill Taxonomy
type: architecture
updated: 2027-01-02
sources:
  - .claude/rules/MUST-agent-design.md
  - CLAUDE.md
  - .claude/skills/
related:
  - [[overview]]
  - [[agent-taxonomy]]
  - [[separation-of-concerns]]
  - [[wiki/rules/r006]]
---

# Skill Taxonomy

95 skills are the "source code" of the system — reusable, composable instruction sets that agents reference. Skills are organized by scope (core/harness/package) and functional type (routing, best-practice, workflow, utility).

## Overview

Skills live at `.claude/skills/{name}/SKILL.md`. They define HOW to perform tasks, while agents define WHAT role performs them. The same skill can be referenced by multiple agents. Skills evolve independently of agents — changing a skill immediately updates all agents that reference it.

## Scope Classification

| Declared Scope | Count | Purpose | Deployed via init? | Example Skills |
|----------------|-------|---------|--------------------|----------------|
| `core` | 57 | Universal development tools | Yes | `dev-review`, `research`, `deep-plan` |
| `harness` | 20 | Agent/skill/rule maintenance | Yes | `sauron-watch`, `create-agent`, `audit-agents` |
| `package` | 18 | Package-specific and opt-in workflows | No | `npm-publish`, `monitoring-setup`, `scout` |

The counts are those of the SKILL.md frontmatters and sum to 95; a new installation gets the 77 `core` and `harness` skills. Five `package` skills are only notices for a moved command: `harness-eval`, `help`, `instinct-extractor`, `optimize-report`, `sec-agentshield-wrapper`.

## Functional Types

### Routing Skills
These orchestrate agent selection and are invoked by the main conversation:
- `secretary-routing` — management task routing
- `dev-lead-routing` — development task routing
- `de-lead-routing` — data engineering routing
- `qa-lead-routing` — QA workflow coordination
- `intent-detection` — pre-routing ambiguity analysis

Skills that route or delegate, including the four routing skills, do not declare `context: fork`: a fork does not see the conversation, and it may not delegate. R006 caps forked skills at 12; `.github/scripts/verify-fork-list.sh` checks the number and prints the names.

### Best-Practice Skills
Domain knowledge encoded as instructions. Named `{language/framework}-best-practices`:
`go-best-practices`, `python-best-practices`, `typescript-best-practices`, `rust-best-practices`, `java-best-practices`, `fastapi-best-practices`, `springboot-best-practices`, and more.

These skills are the primary knowledge inputs when agents are "compiled" — mgr-creator auto-discovers them based on domain keywords.

### Workflow Skills
Multi-step process orchestration:
- `deep-plan` — research → plan → verify cycle
- `research` — 10-team parallel analysis
- `structured-dev-cycle` — 6-stage development loop
- `release-plan` — release unit planning
- `professor-triage` — issue cross-analysis
- `pipeline` — YAML-defined pipeline execution
- `evaluator-optimizer` — evaluate-and-improve loop; its code preset is implement-and-review
- `herdr-delegate` — delegation of independent work to Codex, agy and claude-code terminals inside herdr, with token-based reports (added 2026-12-14)

### Quality and Verification Skills
- `dev-review` — code review against language-specific best practices
- `dev-refactor` — code refactoring
- `adversarial-review` — security-focused adversarial review
- `deep-verify` — multi-angle release quality verification
- `sauron-watch` — R017 structural verification

### Memory and Session Skills
Memory persistence uses native auto-memory (per-agent MEMORY.md files) handled by the `sys-memory-keeper` agent. There are no dedicated memory skills — the claude-mem and agentmemory MCP backends were permanently removed (#1253).

### Utility Skills
- `result-aggregation` — parallel agent result synthesis
- `stuck-recovery` — stuck loops and when to move an agent to a higher model

## Skill-Agent-Guide Triad Pattern

Each domain typically forms a triad:

```
Guide (guides/{domain}/)        ← reference documentation
    ↓ referenced by
Skill (.claude/skills/{domain}-best-practices/)  ← how-to instructions
    ↓ referenced by
Agent (.claude/agents/{domain}-expert.md)        ← executable specialist
```

This triad is the unit of "compilation." When `mgr-creator` builds a new agent, it auto-discovers the relevant skill and guide to form the complete triad.

## Frontmatter Key Fields

Skills support optional fields that control behavior:
- `scope` — `core` | `harness` | `package`
- `context: fork` — isolated context for self-contained work that starts no agent
- `effort` — overrides agent effort level when invoked
- `model` — override spawned model
- `agent` — preferred agent to execute the skill
- `paths` — conditional loading based on open file patterns

## Relationships

- **Depends on**: [[wiki/rules/r006]] (skill frontmatter standards), [[separation-of-concerns]]
- **Used by**: [[agent-taxonomy]] (agents reference skills), [[orchestration]] (routing skills)
- **See also**: [[compilation-metaphor]], [[dynamic-creation]]

## Sources

- `.claude/rules/MUST-agent-design.md` — R006 skill frontmatter, scope table, context fork criteria
- `CLAUDE.md` — slash command list reflects available skills

- `.claude/skills/*/SKILL.md` — current scope and fork declarations
- Content-drift resync 2026-12-24 (v2.0.44): removed the `ecomode` contexts entry; that context file no longer exists, and ecomode is defined by rule R013.
- Content-drift resync 2027-01-02 (v2.0.55): the `omcustom-web` skill was removed with the web UI (#2158); 95 skills, 18 of them `package`.
