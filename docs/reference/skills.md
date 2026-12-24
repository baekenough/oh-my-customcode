# Skills Reference

Skills encapsulate knowledge and workflows that agents can use. oh-my-customcode includes 115 pre-built skills, one directory each under `.claude/skills/`.

To add your own skill and invoke it, see [Adding Custom Skills](/guide/customization#adding-custom-skills) in the customization guide.

## Overview

| Category | Count | Skills |
|----------|-------|--------|
| Best Practices | 24 | airflow, alembic, aws, dbt, django, docker, fastapi, flutter, go, go-backend, java, kafka, kotlin, pipeline-architecture-patterns, postgres, python, react, redis, rust, snowflake, spark, springboot, supabase-postgres, typescript (each as `<name>-best-practices`, except pipeline-architecture-patterns) |
| Routing | 4 | secretary-routing, dev-lead-routing, de-lead-routing, qa-lead-routing |
| Workflow | 17 | structured-dev-cycle, deep-plan, research, evaluator-optimizer, dag-orchestration, worker-reviewer-pipeline, reasoning-sandwich, pipeline, pipeline-guards, task-decomposition, result-aggregation, fsd, goal, sdd-dev, sdd, roundtable-debate, herdr-delegate |
| Development | 8 | dev-review, dev-refactor, analysis, create-agent, intent-detection, web-design-guidelines, omcustom-takeover, skill-extractor |
| Operations | 25 | update-docs, audit-agents, sauron-watch, fix-refs, omcustom-release-notes, update-external, help, lists, status, omcustom-web, homework, omcustom-feedback, omcustom-auto-improve, omcustom-improve-report, omcustom-loop, post-release-followup, professor-triage, release-plan, adaptive-harness, profile, agent-eval-framework, harness-eval, claude-code-bible, claude-native, vercel-deploy |
| Quality & Guardrails | 11 | action-validator, ambiguity-gate, deep-verify, harness-synthesizer, model-escalation, multi-model-verification, pr-auto-improve, pre-generation-arch-check, sec-agentshield-wrapper, stuck-recovery, systematic-debugging |
| Knowledge & Discovery | 9 | wiki, wiki-rag, crg-integration, semble-integration, playwright-compress, skills-sh-search, hada-scout, scout, instinct-extractor |
| Product & Design | 5 | idea, grill-with-docs, product-strategy, design-shotgun, impeccable-design |
| Package | 7 | npm-publish, npm-version, npm-audit, monitoring-setup, token-efficiency-audit, archify-integration, stack-diagram-integration |
| Optimization | 3 | optimize-analyze, optimize-bundle, optimize-report |
| Security | 2 | adversarial-review, cve-triage |

The categories are a documentation grouping; the skill files carry no category field.

## Scope

Each skill declares a `scope` in its frontmatter: `core` (universal), `harness` (agent/skill maintenance), or `package`. The 7 Package skills above are the ones with `scope: package`; they are not installed into projects that do not already have them.

## Diagram skills (user-installed tools)

`archify-integration` and `stack-diagram-integration` are thin wrappers (routing, install pin, version check, output location, upgrade procedure). The external tools they route to are installed by the user, never by oh-my-customcode (see "Install (user runs — never automated)" in each SKILL.md).

| Skill | Use |
|-------|-----|
| `archify-integration` | Default tool for rendered diagrams (architecture, workflow, sequence, data-flow, ERD, state, timeline) as standalone interactive HTML |
| `stack-diagram-integration` | Tech-stack, infra, and service-topology diagrams with official vendor logos (HTML/PNG, or an editable draw.io file) |

Mermaid and PlantUML diagrams are written by the `arch-documenter` agent.

## herdr delegation

`herdr-delegate` (`scope: core`, `user-invocable: false`) delegates independent work to coding agents (Codex, Antigravity/agy, claude-code) running in herdr terminals through the `hc` CLI, and collects their reports. It is inactive outside herdr. The `herdr-idle-advisor.sh` hook (PreToolUse on Agent/Task) only advises, naming idle terminals in the same directory before a subagent spawn. Set `OMCUSTOM_HERDR_ORCHESTRATION=off` to disable both.

When omcustom starts a Codex or Antigravity (agy) child in herdr, it answers that program's folder-trust dialog automatically, so nobody has to press a key for a folder the session itself chose; the program remembers the folder (Codex: its repository). Sign-in, update and command dialogs are never answered, and `/` and your home folder are never trusted automatically. If omcustom cannot be sure that the screen is exactly that dialog, it presses nothing and leaves it to a person (details: herdr-delegate `SKILL.md`, "Known limits of the automatic trust answer"). Set `OMCUSTOM_HERDR_TRUST=0` to turn this off.

## Skill Structure

Each skill is a directory with one required file:

```
.claude/skills/{skill-name}/
└── SKILL.md       # YAML frontmatter + instructions
```

### SKILL.md Example

```markdown
---
name: my-skill
description: One-line summary of what the skill does
scope: core
user-invocable: true
---

# My Skill

## When NOT to Use

...
```

`name` is the invocation name: a skill whose `name:` is `omcustom:npm-publish` is invoked as `/omcustom:npm-publish`. Other frontmatter fields seen in the repository include `argument-hint` and `context: fork`.

## Using Skills

Skills with `user-invocable: true` are run as slash commands inside the Claude Code conversation. The routing skills and the best-practices skills declare `user-invocable: false`.

## Creating Custom Skills

See [Customization](/guide/customization) for creating your own skills.
