# Skills Reference

Skills encapsulate knowledge and workflows that agents can use. oh-my-customcode includes 96 pre-built skills, one directory each under `.claude/skills/`.

To add your own skill and invoke it, see [Adding Custom Skills](/guide/customization#adding-custom-skills) in the customization guide.

## Overview

| Category | Count | Skills |
|----------|-------|--------|
| Best Practices | 19 | airflow, alembic, aws, dbt, django, docker, fastapi, flutter, go, go-backend, java, kafka, python, rust, snowflake, spark, springboot, supabase-postgres, typescript (each as `<name>-best-practices`) |
| Routing | 4 | secretary-routing, dev-lead-routing, de-lead-routing, qa-lead-routing |
| Workflow | 12 | structured-dev-cycle, deep-plan, research, evaluator-optimizer, pipeline, result-aggregation, fsd, goal, sdd-dev, sdd, roundtable-debate, herdr-delegate |
| Development | 8 | dev-review, dev-refactor, analysis, create-agent, intent-detection, web-design-guidelines, omcustom-takeover, skill-extractor |
| Operations | 16 | update-docs, audit-agents, sauron-watch, fix-refs, omcustom-release-notes, update-external, lists, status, homework, omcustom-feedback, post-release-followup, professor-triage, release-plan, adaptive-harness, agent-eval-framework, claude-code-bible |
| Quality & Guardrails | 4 | ambiguity-gate, deep-verify, stuck-recovery, systematic-debugging |
| Knowledge & Discovery | 5 | wiki, wiki-rag, crg-integration, semble-integration, skills-sh-search |
| Product & Design | 5 | idea, grill-with-docs, product-strategy, design-shotgun, impeccable-design |
| Package | 14 | npm-publish, npm-version, npm-audit, monitoring-setup, token-efficiency-audit, archify-integration, stack-diagram-integration, claude-native, hada-scout, scout, omcustom-auto-improve, omcustom-improve-report, omcustom-web, profile |
| Optimization | 2 | optimize-analyze, optimize-bundle |
| Security | 2 | adversarial-review, cve-triage |
| Moved names | 5 | harness-eval, help, instinct-extractor, optimize-report, sec-agentshield-wrapper |

The categories are a documentation grouping; the skill files carry no category field.

## Scope

Each skill declares a `scope` in its frontmatter: `core` (universal), `harness` (agent/skill maintenance), or `package`. The 14 Package skills and the 5 moved names above are the ones with `scope: package`; they are not installed into projects that do not already have them, so a new installation has 77 skills.

### Skills that a new installation leaves out

| Command | What happens to the 19 skills with `scope: package` |
|---------|------------------------------------------------------|
| `omcustom init` in a new project | Not installed |
| `omcustom update` | The ones that the project has stay and are updated; no others are added |
| `omcustom init` over an existing project | Moved to the backup folder and not installed again. The output names the folder, but not each skill |

To get one of the 14 Package skills, copy its whole folder into `.claude/skills/`. From then on `update` keeps it current. You find it in one of these places:

- `claude/skills/<name>/` in the backup folder that `init` named (`.claude-backup-<timestamp>/`)
- `templates/.claude/skills/<name>/` in the installed package; for a global npm installation, the package is in `$(npm root -g)/oh-my-customcode`

The 5 moved names need no copy: use the new command from the table below.

## Names that changed in v2.0.52

24 skills were merged into others or removed. Run a full `omcustom update`: with `--skills` alone, the agents still point to the old names. If an agent of your own lists an old name in `skills:`, change it by hand.

**Old commands that tell you the new one.** A moved name holds only a notice that names its successor. The five notices go in a later release:

| Old command | Now |
|-------------|-----|
| `/omcustom:help` | `/omcustom:lists --help <command>` |
| `/optimize-report` | `/optimize-analyze --report` |
| `/harness-eval` | `/omcustom:agent-eval-framework benchmark` |
| `/instinct-extractor` | `/skill-extractor --days 14` |
| `/sec-agentshield-wrapper "<target> — <intent>"` | `/adversarial-review --pre "<target> — <intent>"` |

**Old commands that no longer work:**

| Old command | Now |
|-------------|-----|
| `/harness-synthesizer` | No successor. The design is described in `guides/harness-engineering` |
| `/omcustom-loop` | The hooks work as before; `guides/hook-data-flow` describes them |
| `/vercel-deploy` | No successor; the skill had no deploy command. Ask `fe-vercel-agent` to deploy with the Vercel CLI |

**Skills that agents and other skills used:**

| Old skill | Where its function is now |
|-----------|---------------------------|
| `action-validator` | `guides/harness-engineering` (a design; the checks were never built) |
| `playwright-compress` | `guides/hook-data-flow`. The hook of this name stays; it is off by default |
| `model-escalation` | `stuck-recovery`, "Moving an agent to a higher model" |
| `worker-reviewer-pipeline` | `evaluator-optimizer`, code preset |
| `multi-model-verification` | `dev-review --multi` |
| `pr-auto-improve` | `dev-review --pr <number>`, only on request |
| `pre-generation-arch-check` | `structured-dev-cycle`, "Architecture check before generation" |
| `reasoning-sandwich` | `structured-dev-cycle`, "Model allocation" |
| `task-decomposition`, `pipeline-guards`, `dag-orchestration` | reference files of the `pipeline` skill, in `.claude/skills/pipeline/reference/` |
| `kotlin-best-practices` | `guides/kotlin`, which `lang-kotlin-expert` reads |
| `postgres-best-practices` | `guides/postgres`, which `db-postgres-expert` reads |
| `redis-best-practices` | `guides/redis`, which `db-redis-expert` reads |
| `pipeline-architecture-patterns` | the agent `de-pipeline-expert` itself |
| `react-best-practices` | No successor; it held general knowledge only |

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

`name` is the invocation name: a skill whose `name:` is `omcustom:npm-publish` is invoked as `/omcustom:npm-publish`. Other frontmatter fields seen in the repository include `argument-hint` and `effort`. Claude Code also knows `context: fork`; no skill of this repository uses it.

## Using Skills

Skills with `user-invocable: true` are run as slash commands inside the Claude Code conversation. The routing skills and the best-practices skills declare `user-invocable: false`.

## Creating Custom Skills

See [Customization](/guide/customization) for creating your own skills.
