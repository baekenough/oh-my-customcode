---
title: Stack Diagram Integration
type: skill
updated: 2026-12-14
sources:
  - .claude/skills/stack-diagram-integration/SKILL.md
related:
  - [[skills/archify-integration]]
  - [[skills/dev-lead-routing]]
  - [[arch-documenter]]
  - [[fe-design-expert]]
  - [[mgr-updater]]
  - [[R001]]
  - [[R010]]
---

# Stack Diagram Integration

Thin wrapper for the external stack-diagram skill (`caru-ini/stack-diagram`): tech-stack, infra and service-topology diagrams with official vendor logos.

## Overview

It runs alongside [[skills/archify-integration]], which stays the default for every other rendered diagram. stack-diagram is chosen only when the request needs official logos or a stack overview. The skill is not vendored; the user installs it, pinned to `source.version` (v0.10.0 in the source), into `~/.claude/skills/stack-diagram/`. Output is self-contained HTML/PNG.

Execution goes to `general-purpose` (Bash available), as [[arch-documenter]] and [[fe-design-expert]] have none. The delegated agent checks presence and version read-only and never installs (R001). Upstream needs Python 3.9+, and PNG output also needs Playwright with Chromium; the agent reports what is missing.

## Key Details

- **Scope**: package (not installed by `init`/`update`); user-invocable
- **Network (R001)**: each run fetches logos from vendor and third-party icon sources (the v0.10.0 host list now includes Tencent Cloud and Alibaba Cloud icon hosts alongside the AWS, Google Cloud, Azure and Databricks ones), so a delegation runs it only when the user's request allows that access; the built HTML embeds data URIs and needs no network to view
- **No gallery upload**: the upstream public-gallery offer is not made by the agent, since it sends user content externally
- **Output location**: `.claude/outputs/sessions/{YYYY-MM-DD}/stack-diagram-{slug}-{HHmmss}/`
- **License**: MIT; bundled fonts SIL OFL 1.1; vendor logos belong to their owners
- **Origin**: #1989 (adoption, `diagram-design` removal), #1990

## Relationships

- **Routing**: [[skills/dev-lead-routing]] (stack/logo diagram row wins over the plain diagram row)
- **Sibling**: [[skills/archify-integration]]
- **Upgrade**: [[mgr-updater]] bumps the pin in the SKILL.md and its templates mirror

## Sources

- `.claude/skills/stack-diagram-integration/SKILL.md` — skill definition
