---
title: Archify Integration
type: skill
updated: 2026-12-07
sources:
  - .claude/skills/archify-integration/SKILL.md
related:
  - [[skills/stack-diagram-integration]]
  - [[skills/dev-lead-routing]]
  - [[arch-documenter]]
  - [[fe-design-expert]]
  - [[mgr-updater]]
  - [[skills/design-shotgun]]
  - [[R001]]
  - [[R010]]
---

# Archify Integration

Thin wrapper that makes the external archify skill (`tt-a1i/archify`) the default tool for rendered diagrams.

## Overview

The wrapper holds routing rules and usage conventions only. archify itself is not vendored: the user installs it, pinned to `source.version` (v3.3.5 in the source), into `~/.claude/skills/archify/`. It renders architecture, workflow, sequence, data-flow, state, ERD and timeline diagrams as standalone interactive HTML. Tech-stack diagrams that need official vendor logos go to [[skills/stack-diagram-integration]]; Mermaid/PlantUML text diagrams stay with [[arch-documenter]].

Execution is delegated to `general-purpose` because [[arch-documenter]] and [[fe-design-expert]] have no Bash. The delegated agent first runs a read-only presence/version check and stops with a report if it fails; it never installs anything (R001). The install command is shown to the user, who runs it.

archify's `finalize` and `deliver` commands check for a newer release by fetching an update manifest (24-hour check interval, per the source's reading of archify v3.3.5). The delegation prompt for a delegated archify run MUST set `ARCHIFY_UPDATE_CHECK_DISABLED=1` so the run makes no external request. `ARCHIFY_UPDATE_NOTICE_DISABLED=1` and `--no-update-notice` only hide the notice on the page; they do not stop the manifest fetch. The source also records that at v3.3.5 the Viewer starts diagrams in Still when the reader has no saved preference.

## Key Details

- **Scope**: package (not installed by `init`/`update`); user-invocable
- **Output location**: the delegation prompt names `.claude/outputs/sessions/{YYYY-MM-DD}/archify-{slug}-{HHmmss}/`, because `.archify/` is not gitignored
- **Upgrade**: the upstream-release monitor opens an issue; [[mgr-updater]] bumps the pin in the SKILL.md and its templates mirror
- **License**: Apache-2.0 (checked 2026-12-02 against the default branch; the root `LICENSE` at tag v3.3.5 was read 2026-12-07); no archify files are redistributed
- **Origin**: #1990 (adoption), #1989 (replaced `diagram-design`)

## Relationships

- **Routing**: [[skills/dev-lead-routing]] carries the same split (diagram row, with Mermaid fallback when the skill is not installed)
- **Sibling**: [[skills/stack-diagram-integration]]
- **Rules**: [[R001]] (no automated install), [[R010]] (delegation)

## Sources

- `.claude/skills/archify-integration/SKILL.md` — skill definition
