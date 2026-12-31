---
title: Skills
type: architecture
updated: 2026-12-31
sources:
  - .claude/skills/
  - .claude/rules/MUST-agent-design.md
  - CLAUDE.md
related:
  - [[skill-taxonomy]]
  - [[Agents]]
  - [[Built-in Commands]]
  - [[orchestration]]
  - [[compilation-metaphor]]
---

# Skills

oh-my-customcode includes **96 skills**. Skills hold reusable instructions for development, review, research, orchestration, and maintenance. Agents compose these instructions into specialist roles; a skill can serve several agents.

## Scope Inventory

| Declared scope | Current SKILL.md files | Purpose |
|----------------|------------------------|---------|
| `core` | 57 | Universal development tools |
| `harness` | 20 | Agent, skill, and rule maintenance |
| `package` | 19 | Package-specific and opt-in workflows, not installed |

The rows sum to 96; a new installation gets the 77 `core` and `harness` skills. These are repository metadata counts, not measurements of runtime availability.

`context: fork` is limited to 12 skills and is not used by skills that route or delegate. Functional groupings such as routing, best practices, workflows, and utilities overlap; the [Skill Taxonomy](architecture/skill-taxonomy.md) explains them without an unsupported count breakdown.

## Finding a Skill

Use `/omcustom:lists` for the live command catalog and `/omcustom:lists --help` for guidance. Skills with `user-invocable: false` are not ordinary user slash commands, so the total skill count is not a command count.

## Relationships

- **Depends on**: [[skill-taxonomy]] — [Skill Taxonomy](architecture/skill-taxonomy.md)
- **Used by**: [[Agents]] — [Agents](Agents.md)
- **See also**: [[Built-in Commands]] — [Built-in Commands](Built-in-Commands.md), [[orchestration]] — [Orchestration](architecture/orchestration.md), [[compilation-metaphor]] — [Compilation Metaphor](concepts/compilation-metaphor.md)

## Sources

- `.claude/skills/*/SKILL.md` — scope and context declarations, counted 2026-12-31
- `.claude/rules/MUST-agent-design.md` — scope semantics and fork limit
- `CLAUDE.md` — skill and command navigation
