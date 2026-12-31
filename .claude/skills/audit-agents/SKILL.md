---
name: omcustom:audit-agents
description: Audit agent dependencies and references
scope: harness
argument-hint: "[agent-name] [--all] [--fix]"
user-invocable: true
---

# Audit Agents Skill

Audit agent dependencies to ensure all skill and guide references are valid.

## Options

```
--all, -a        Audit all agents
--verbose, -v    Show detailed results
--fix            After the audit, fix the issues with the steps of
                 .claude/skills/fix-refs/SKILL.md (Read it; mgr-creator edits the agent files)
```

## Workflow

```
1. Load agent configuration
   └── Read agent .md file

2. Check skills
   ├── Skill exists in .claude/skills/
   └── Skill path is valid

3. Check guides
   ├── Guide exists in guides/
   └── Guide path is valid

4. Report results
```

The audit only reads. mgr-supplier has no Write, Edit or Bash, so it never fixes what it finds: `/omcustom:fix-refs` does that, and mgr-creator makes the edits.

## Output Format

### Single Agent
```
[mgr-supplier:audit lang-golang-expert]

Auditing: lang-golang-expert

Skills:
  ✓ go-best-practices
    Path: .claude/skills/go-best-practices/
    Status: Valid

Guides:
  ✓ golang
    Path: guides/golang/
    Status: Valid

Summary:
  Skills: 1/1 valid
  Guides: 1/1 valid
  Status: HEALTHY
```

### All Agents
```
[mgr-supplier:audit --all]

Auditing all agents...

sw-engineer:
  ✓ lang-golang-expert      (2/2 deps valid)
  ✓ lang-python-expert      (2/2 deps valid)
  ✓ lang-rust-expert        (2/2 deps valid)
  ✗ lang-kotlin-expert      (1/2 deps valid)
    └─ Missing: kotlin guide

sw-engineer/backend:
  ✓ be-fastapi-expert     (2/2 deps valid)
  ✓ be-springboot-expert  (2/2 deps valid)
  ✓ be-go-backend-expert  (2/2 deps valid)

infra-engineer:
  ✓ infra-docker-expert      (2/2 deps valid)
  ✓ infra-aws-expert         (2/2 deps valid)

Summary:
  Total agents: 15
  Healthy: 14
  Issues: 1

Run "/omcustom:fix-refs lang-kotlin-expert" to fix issues.
```

### Verbose Output
```
[mgr-supplier:audit lang-golang-expert --verbose]

Auditing: lang-golang-expert

Configuration:
  Path: .claude/agents/lang-golang-expert.md
  Type: sw-engineer
  Source: internal

Declared Skills:
  [1] go-best-practices
      Path: .claude/skills/go-best-practices/
      Exists: ✓

Declared Guides:
  [1] golang
      Path: guides/golang/
      Exists: ✓

Status: HEALTHY (all checks passed)
```
