---
name: omcustom:create-agent
description: Create a new agent with complete structure
scope: harness
argument-hint: "<name> --type <type>"
disable-model-invocation: true
user-invocable: true
---

# Create Agent Skill

Create a new agent with complete directory structure, files, and registration.

## Parameters

| Name | Type | Required | Description |
|------|------|----------|-------------|
| name | string | yes | Agent name (kebab-case) |

## Options

```
--type, -t       Agent type (required)
                 Values: sw-engineer, sw-engineer/backend, infra-engineer, manager
--source, -s     External source URL (for external agents)
--desc, -d       Description
--skills         Comma-separated skills to include
--dynamic        Auto-discover skills and guides from context (used by routing fallback)
```

## Workflow

```
1. Validate input
   ├── Name is unique
   ├── Name is kebab-case
   └── Type is valid

2. Create agent file
   └── .claude/agents/{name}.md

3. Validate
   └── Ask the orchestrator for mgr-supplier:audit (a subagent starts no agent, R010)
```

## Templates

### Agent File Template

The frontmatter is required: Claude Code loads an agent only with `name` and `description`, and R006 also requires `model` and `tools`.

```markdown
---
name: {name}
description: {Description, one line, at most 150 characters}
model: claude-sonnet-5-6
domain: universal
memory: local
effort: medium
skills:
  - {skill-name}
tools:
  - Read
  - Write
  - Edit
  - Grep
  - Glob
  - Bash
permissionMode: bypassPermissions
---

# {Name} Agent

> **Type**: {Type}
> **Source**: Internal

## Purpose

{Description}

## Capabilities

1.
2.

## Guides

| Guide | Purpose |
|-------|---------|
```

- `name` equals the file name without `.md`.
- `domain`: `backend`, `frontend`, `data-engineering`, `devops` or `universal`.
- `tools`: only what the agent needs. An agent that only reads gets no Write, Edit or Bash.
- `skills`: names of existing folders in `.claude/skills/`. Leave the field out when there is none.
- A listed skill with `disable-model-invocation: true` is not preloaded. For each one, make this the first step of the agent body: "Read `.claude/skills/{skill-name}/SKILL.md`. If that fails, stop and report it."
- With `--source`, add a `source:` block (`type: external`, `origin`, `url`, `version`) and write `External` in the Source line.

## Output Format

```
[mgr-creator:agent lang-golang-expert --type sw-engineer]

Creating agent: lang-golang-expert

[1/3] Validating...
  ✓ Name available
  ✓ Type valid: sw-engineer

[2/3] Creating agent file...
  ✓ .claude/agents/lang-golang-expert.md

[3/3] Validating...
  → Asked the orchestrator for mgr-supplier:audit lang-golang-expert

Agent created: .claude/agents/lang-golang-expert.md (audit pending)
```
