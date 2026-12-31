---
name: omcustom:update-docs
description: Sync documentation with project structure
scope: harness
argument-hint: "[--check] [--target <path>]"
disable-model-invocation: true
user-invocable: true
---

# Update Documentation Skill

Ensures all documentation (AGENT.md, SKILL.md, index.yaml, CLAUDE.md) accurately reflects the current project state and that agents work together organically.

## Options

```
--check, -c      Check only, don't modify
--verbose, -v    Show detailed changes
--target, -t     Specific target to update
```

## Workflow

```
1. Scan project structure
   ├── .claude/agents/
   ├── .claude/skills/ (user-invocable skills are the slash commands)
   └── guides/

2. Validate consistency
   ├── Check agent files exist
   ├── Check skill references exist
   ├── Check guide references exist
   └── Check that every documented command has a skill

3. Update documentation
   ├── Verify all .claude/agents/*.md files
   ├── Verify all .claude/skills/*/SKILL.md files
   ├── Update the counts in CLAUDE.md (report other text changes for arch-documenter)
   └── Report wrong references in agent and skill files for mgr-creator (R010)

4. Ensure organic integration
   ├── Verify agent → skill mappings
   ├── Verify agent → guide mappings
   ├── Verify command → agent mappings
   └── Check for orphaned resources
```

## What Gets Updated

### Agent Files
- All .claude/agents/*.md files exist and are valid
- No orphaned or missing agents
- Metadata is consistent

### Skill Files
- All .claude/skills/*/SKILL.md files exist
- Skill categories reflect actual structure
- References are valid

### CLAUDE.md
- Agent/skill/guide counts
- Only reported, for arch-documenter (R010): the project structure diagram, the command list, summary tables and other text

### Individual Agent/Skill Files
Only reported, for mgr-creator (R010 Protected Paths):
- Skill references in agent files
- Guide references in agent files
- Cross-agent references

## Organic Integration Checks

```yaml
agent_skill_mapping:
  - Each agent declares valid skills
  - Skills are in correct category
  - No duplicate skill declarations

agent_guide_mapping:
  - Each agent declares valid guides
  - Guides exist in guides/
  - Paths are relative and correct

command_agent_mapping:
  - Commands reference valid agents
  - Agent capabilities match commands
  - Workflow is documented
```

## Output Format

### Check Mode
```
[/update-docs --check]

Scanning project structure...

Agents:
  ✓ 15 agents found in .claude/agents/
  ✗ Missing: lang-java-expert.md (referenced but not found)

Skills:
  ✓ 13 skills found in .claude/skills/
  ✓ All SKILL.md files valid

Guides:
  ✓ 12 guides declared
  ✗ Orphan: guides/old-guide/ (exists but not referenced)

CLAUDE.md:
  ✗ Agent count outdated (shows 14, actual 15)

Issues Found: 3
Run "/update-docs" to fix the count. For mgr-creator: 1 reference, 1 orphan.
```

### Update Mode
```
[/update-docs]

Syncing documentation with project structure...

[1/3] Verifying agents
  ! For mgr-creator: the reference to lang-java-expert (not found)
  ✓ 15 agents

[2/3] Verifying skills
  ✓ No changes needed

[3/3] Updating CLAUDE.md
  - Updated agent count: 14 → 15
  ! For arch-documenter: the summary table lists lang-java-expert
  ✓ Counts synced

Summary:
  Modified: 1 file
  For mgr-creator: 1 reference
  For arch-documenter: 1 text change
```
