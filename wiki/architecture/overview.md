---
title: System Architecture Overview
type: architecture
updated: 2027-01-02
sources:
  - CLAUDE.md
  - .claude/rules/MUST-agent-design.md
  - .claude/rules/MUST-orchestrator-coordination.md
related:
  - [[orchestration]]
  - [[rule-system]]
  - [[agent-taxonomy]]
  - [[skill-taxonomy]]
  - [[compilation-metaphor]]
---

# System Architecture Overview

oh-my-customcode is a meta-layer for Claude Code that structures AI agent behavior through a compilation-inspired architecture: rules define constraints, skills encode reusable knowledge, agents compose skills into specialists, and guides provide reference documentation.

## Overview

The system contains **49 agents**, **95 skills**, **23 rules**, and **56 guides** organized across four directories under `.claude/` and `guides/`. Every component has a single clear responsibility, and interactions between them are governed by explicit delegation rules.

The core philosophy is the **compilation metaphor**: skills are source code, agents are build artifacts, rules are the compiler spec, routing skills are the linker, and guides are the standard library. This isn't merely decorative — it drives every architectural decision about where knowledge lives and how components evolve.

## Three-Layer Structure

| Layer | Contents | Purpose |
|-------|----------|---------|
| **Rules** (`.claude/rules/`) | 23 files, IDs through R023 | Behavioral constraints and enforcement policy |
| **Skills** (`.claude/skills/`) | 95 skill definitions | Reusable, composable instructions |
| **Agents** (`.claude/agents/`) | 49 specialist definitions | Skills composed into executable experts |

Supporting this structure are `guides/` (56 reference topic directories) and `.claude/hooks/` (enforcement scripts).

## Component Roles

**Rules** enforce system-wide behavior. They are classified MUST/SHOULD/MAY and enforced through a combination of prompt injection (`CLAUDE.md` and the always-loaded rules, which Claude Code reloads after compaction) and a small number of hard-blocking PreToolUse hooks. 14 rules are always loaded; the other 9 carry `paths:` frontmatter and load only when a matching file is read or written. See [[rule-system]] for the enforcement model.

**Skills** are the "source code" of the system. A skill lives at `.claude/skills/{name}/SKILL.md` and contains reusable workflow instructions. Skills are stateless and domain-specific. Agents reference skills by name; the same skill can be used by multiple agents.

**Agents** are "compiled" specialists. An agent at `.claude/agents/{name}.md` declares its model, tools, skills, memory scope, and domain. Agents do not contain detailed workflow instructions — those live in skills. This separation allows skills to evolve without rebuilding agents.

**Guides** are reference documentation in `guides/`. They correspond to the compiler's standard library: stable, broadly referenced, not tied to any single agent.

## Orchestration Layer

The main Claude Code conversation acts as the **sole orchestrator**. It uses four routing skills — `secretary-routing`, `dev-lead-routing`, `de-lead-routing`, and `qa-lead-routing` — to delegate tasks to specialist agents: subagents through the Agent tool, or herdr children through [[herdr-delegate]]. When no expert matches, `mgr-creator` creates one. No subagent spawns other subagents. See [[orchestration]] for the full model.

## File System Map

```
.claude/
├── agents/          # 49 agent definitions
├── skills/          # 95 skill directories (each with SKILL.md)
├── rules/           # R000-R023 rule files
├── hooks/           # PreToolUse/PostToolUse enforcement scripts
├── contexts/        # 5 context files (dev, review, research; L2 packs: delegation, commit-release)
└── agent-memory*/   # Per-agent persistent memory

guides/              # 56 reference topic directories
```

## Relationships

- **Depends on**: [[compilation-metaphor]] (design philosophy), [[rule-system]] (constraints)
- **Used by**: All agents and skills operate within this structure
- **See also**: [[orchestration]], [[agent-taxonomy]], [[skill-taxonomy]]

## Sources

- `CLAUDE.md` — project structure, orchestration summary, component counts
- `.claude/rules/MUST-agent-design.md` — R006 separation of concerns
- `.claude/rules/MUST-orchestrator-coordination.md` — R010 delegation model
- Count resync 2026-08-05: "57 guides" corrected to "56 guides" (measured: `find guides -mindepth 1 -maxdepth 1 -type d` = 56 topic directories) and the File System Map's "R000-R021 rule files" comment corrected to "R000-R023" (measured highest rule ID). Other counts in this page (agent/skill/guide figures inside the Three-Layer Structure table and File System Map, e.g. "47 specialist definitions", "103 workflow definitions", "36 reference documents", "33 reference topic directories") were left untouched — out of scope for this pass, not re-verified here. This paragraph records that earlier limited update; the current counts above are resynchronized on 2026-10-06.

- Current file inventory on 2026-12-14: 49 agent definitions (the `agora-runner` agent was removed together with the `agora` skill, which `herdr-delegate` replaced in the skill count), 115 SKILL.md files, 23 rule files, and 56 direct guide topic directories. Highest rule ID R023 does not imply every number from R000 through R023 is present.
- Content-drift resync 2026-12-24 (v2.0.44): the `ecomode` context file was removed; `.claude/contexts/` holds 5 context files (plus `index.yaml`).
- Content-drift resync 2026-12-25 (v2.0.47, #2133): `CLAUDE.md` re-injection after compaction is opt-in; Claude Code reloads `CLAUDE.md` and the always-loaded rules itself.
- Content-drift resync 2026-12-28 (#2139): delegation covers subagents and herdr children.
- Inventory 2026-12-31 (v2.0.52, #2148): 96 skills; 77 of them (`core` and `harness`) go into a new installation.
- Inventory 2027-01-02 (v2.0.55, #2158): 95 skills after the web UI and its skill were removed; 77 of them go into a new installation.
