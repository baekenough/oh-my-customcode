---
title: Update External
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/update-external/SKILL.md
related:
  - [[mgr-updater]]
  - [[skills-sh-search]]
  - [[audit-agents]]
---

# Update External

Sync agents and skills sourced from external repositories with their latest versions.

## Overview

Checks all agents and skills with `source:` frontmatter fields against their origin (GitHub, npm, skills.sh) for available updates. Fetches changelogs, presents version diffs, and applies updates with user confirmation. Self-update is decided first by how omcustom was started (only the global npm installation; npx and other package managers update themselves) and runs only when the installed version is older. A source whose query failed is reported as `CHECK FAILED`, never as up to date. `--check` installs and changes nothing: no self-update, no `npx` (skills.sh sources are compared with `git ls-remote`). Versions are recorded in the `source:` block (frontmatter for agents and skills, `index.yaml` for guides). Tracks source URLs and versions to enable `update-external` checks. Delegated to `mgr-updater`.

## Key Details

- **Scope**: harness
- **User-invocable**: yes
- **Command**: `/omcustom:update-external`
- **Effort**: not specified

## Relationships

- **Used by agents**: [[mgr-updater]]
- **Related skills**: [[skills-sh-search]], [[audit-agents]], [[scout]]
- **See also**: [[R006]], [[mgr-updater]]

## Sources

- `.claude/skills/update-external/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, after review): self-update depends on how omcustom was started; no verdict without successful queries.
- Sync check 2026-12-31 (v2.0.52, #2148 stage 2): only the example source changed (`web-design-guidelines`); no statement on this page changes.
