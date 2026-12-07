---
title: NPM Audit
type: skill
updated: 2026-12-07
sources:
  - .claude/skills/npm-audit/SKILL.md
related:
  - [[tool-npm-expert]]
  - [[npm-publish]]
---

# NPM Audit

Audit npm dependencies for security vulnerabilities and outdated packages.

## Overview

Runs `npm audit` for security vulnerabilities, analyzes vulnerability severity, checks for outdated dependencies, generates a health report and suggests remediation steps. The report counts vulnerabilities by severity (critical/high/moderate/low) and outdated packages by major/minor/patch update, and its recommendations take the form of update commands (e.g. `npm update lodash`). Options: `--fix` (fix vulnerabilities where possible), `--production` (production dependencies only), `--json` (JSON output). Its failure output hints "Ensure package-lock.json exists".

## Key Details

- **Scope**: package
- **User-invocable**: yes
- **Command**: `/omcustom:npm-audit`
- **Effort**: not specified

## Relationships

- **Used by agents**: none declared — `.claude/agents/tool-npm-expert.md` has no `skills:` frontmatter and the skill source names no agent; [[tool-npm-expert]] covers the same Publish/Version/Audit modes separately
- **Related skills**: [[npm-publish]], [[npm-version]]
- **See also**: [[R001]]

## Sources

- `.claude/skills/npm-audit/SKILL.md` — skill definition
- Content-drift resync 2026-12-07 (#2022): removed clauses the source does not support (`npm outdated` as a named command, direct vs. transitive classification, `cve-triage` integration).
