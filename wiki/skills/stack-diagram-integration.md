---
title: Stack Diagram Integration
type: skill
updated: 2026-12-24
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

It runs alongside [[skills/archify-integration]], which stays the default for every other rendered diagram. stack-diagram is chosen only when the request needs official logos or a stack overview. The skill is not vendored; the user installs it, pinned to `source.version` (v0.12.0 in the source), into `~/.claude/skills/stack-diagram/`. Output is self-contained HTML/PNG, or an editable draw.io file.

Execution goes to `general-purpose` (Bash available), as [[arch-documenter]] and [[fe-design-expert]] have none. The delegated agent checks presence and version read-only and never installs (R001). Upstream needs Python 3.9+, and PNG and draw.io output also need Playwright with Chromium; the agent reports what is missing.

## Key Details

- **Scope**: package (not installed by `init`/`update`); user-invocable
- **Network (R001)**: each run fetches logos from vendor and third-party icon sources (the v0.12.0 host list includes Tencent Cloud and Alibaba Cloud icon hosts alongside the AWS, Google Cloud, Azure and Databricks ones), so a delegation runs it only when the user's request allows that access; the built HTML embeds data URIs and needs no network to view
- **draw.io output (new since v0.10.0)**: `scripts/to_drawio.py` converts the built HTML into a `.drawio` file for hand editing. Unlike the HTML, that file loads fonts from Google Fonts when opened; opening it in an editor is left to the user
- **Codebase diagrams (new since v0.10.0)**: upstream reads manifests, deploy/infra config, CI workflows and env variable names; the delegation prompt adds that `.env` files are never opened and secret values from any config are never printed (R001)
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
- Content-drift resync 2026-12-22 (v2.0.43): pin v0.12.0; draw.io output and codebase-diagram secret handling.
- Content-drift resync 2026-12-24 (v2.0.44): the SKILL.md frontmatter `description` was shortened to fit the 150-character cap ([[r006]]); no behaviour change.
