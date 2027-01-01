# Customization

oh-my-customcode is designed for full customization. You can create, modify, and extend agents, skills, and rules to fit your workflow.

## Creating Custom Agents

### Using the Creator Skill

The easiest way to create a new agent is the built-in skill, run inside the Claude Code conversation:

```
/omcustom:create-agent my-custom-agent
```

### Manual Creation

An agent is a single file, `.claude/agents/{agent-name}.md` (kebab-case), with YAML frontmatter followed by the agent's instructions:

```markdown
---
name: my-custom-agent
description: Short description of when to use this agent
model: sonnet
skills:
  - my-skill
tools:
  - Read
  - Write
  - Edit
  - Grep
  - Glob
---

You are an expert in a specific domain.

## Capabilities

- Capability 1
- Capability 2

## Workflow

1. Step 1
2. Step 2
```

`name`, `description`, `model`, and `tools` are the required frontmatter fields (R006). Other fields used by the bundled agents include `skills`, `memory`, `effort`, `limitations`, `disallowedTools`, and `permissionMode`. See `.claude/agents/arch-documenter.md` and `.claude/agents/lang-golang-expert.md` for complete examples.

## Modifying Rules

Rules are stored in `.claude/rules/` with priority prefixes:

| Prefix | Priority | Description |
|--------|----------|-------------|
| `MUST-` | Required | Never violate |
| `SHOULD-` | Recommended | Strongly encouraged |
| `MAY-` | Optional | Guidelines only |

### Editing Rules

Edit any rule file directly:

```bash
# Edit the safety rules
code .claude/rules/MUST-safety.md
```

### Creating New Rules

Create a new file with the appropriate prefix:

```markdown
# [MUST] My Custom Rule

> **Priority**: MUST | **ID**: R100

## Core Rule

State what the rule requires and why it exists.
```

Use an ID that does not collide with the bundled rules (R000-R023).

## Adding Custom Skills

A skill is a directory with a `SKILL.md` file: `.claude/skills/{skill-name}/SKILL.md`.

```markdown
---
name: my-skill
description: One-line summary of what the skill does
scope: core
user-invocable: true
---

# My Custom Skill

## Instructions

### Step 1: Do This

Details and examples.

### Step 2: Do That

More details and examples.
```

`name` is the invocation name (a skill named `omcustom:npm-publish` is invoked as `/omcustom:npm-publish`). A skill with `user-invocable: true` can be run as a slash command. See [Skills Reference](/reference/skills).

## Customizing Workflows

The `/pipeline` skill runs YAML-defined pipelines by name. Bundled pipeline definitions live in `.claude/skills/pipeline/workflows/`:

```
/pipeline auto-dev          # Run the auto-dev pipeline
/pipeline                   # List available pipelines
/pipeline resume [name]     # Resume a halted pipeline
/pipeline status [name]     # Show pipeline state (changes nothing)
```

Use `.claude/skills/pipeline/workflows/auto-dev.yaml` (index) and its parts in `auto-dev/` as the reference for the file format. A small pipeline can hold its texts in `prompt:` and needs no parts.

## Linking Skills to Agents

List the skills an agent uses in its frontmatter `skills:` field:

```yaml
skills:
  - go-best-practices
```

Agents reference skills and guides instead of embedding them (R006).

## Customizing CLAUDE.md

The main `CLAUDE.md` file is the entry point for Claude. Customize it to:

- Add project-specific instructions
- Modify command references
- Change agent behavior
- Add custom sections

::: warning
Be careful when editing CLAUDE.md. Breaking changes may affect agent behavior.
:::

## Best Practices

### Agent Design

1. **Single Responsibility** - Each agent should have one clear purpose
2. **Clear Description** - Say when the agent should be used so routing can pick it
3. **Skill References** - Link to skills instead of duplicating instructions

### Rule Design

1. **Prioritize Correctly** - Use MUST only when violation is unacceptable
2. **Be Specific** - Vague rules are hard to follow
3. **Include Examples** - Show correct and incorrect patterns

### Skill Design

1. **Reusable** - Skills should apply to multiple agents
2. **Complete** - Include all necessary instructions
3. **Scoped** - Set `scope` in the frontmatter (`core`, `harness`, or `package`)

## Preserving Customizations

When running `omcustom update`, paths listed in `preserveFiles` in `.omcustomrc.json` and the customization manifest's preserve rules are kept. An entry is the path of a file, or of a directory with everything below it, relative to the project root; it is not a glob pattern. `MUST-*.md` rules that you edited are kept without being listed; `update` names them, because they stay on their old text. If the lockfile cannot tell whether you edited such a rule, `update` first copies it to `.omcustom-backup-<timestamp>/retired/` and then updates it; the copy stays unless it equals a shipped version. See [the backup folder after update](/guide/commands#the-backup-folder-after-update) and the retired-file handling.

`update` also registers omcustom hooks that no project settings file registers, and replaces hooks that an older version registered, without changing your own hooks or hooks you edited (see [Hook registration](/guide/commands#hook-registration)). A hook whose script is missing is not registered; the command names the script. To keep hooks you removed from coming back, set `preferences.autoRegisterHooks` to `false` in `.omcustomrc.json`.

From 2.0.51 the audit log hook (`audit-log.sh`) is off by default; to have it write `~/.claude/audit.jsonl`, set the environment variable `OMCUSTOM_AUDIT_LOG` to `1` or `on`.

To get the shipped version of files that these settings keep, and of `MUST-*.md` rules that you edited:

```bash
omcustom update --force-overwrite-all
```

This is not a full overwrite:

- Every file that may hold your edits is first saved in `.omcustom-backup-<timestamp>/retired/`, and a copy with your edits stays there.
- `CLAUDE.md` is merged: only the text between the `omcustom:start` and `omcustom:end` markers is replaced, and your text outside them stays. When you changed the text between the markers, the previous document stays in the backup folder. Add `--force` to replace the whole document; it is then saved first.
- `.claude/rules/index.yaml` and the settings files are merged as well.
- Your own files, and paths in `customComponents` of `.omcustomrc.json`, are not touched.

`omcustom update --force-overwrite-all --dry-run` lists the files that would be replaced.

::: tip
Always use version control (git) so you can revert if needed.
:::
