---
title: Archify Integration
type: skill
updated: 2026-12-30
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

The wrapper holds routing rules and usage conventions only. archify itself is not vendored: the user installs it, pinned to `source.version` (v3.5.0 in the source), into `~/.claude/skills/archify/`. It renders architecture, workflow, sequence, data-flow, state, ERD and timeline diagrams as standalone interactive HTML. Tech-stack diagrams that need official vendor logos go to [[skills/stack-diagram-integration]]; Mermaid/PlantUML text diagrams stay with [[arch-documenter]].

Execution is delegated to `general-purpose` because [[arch-documenter]] and [[fe-design-expert]] have no Bash. The delegated agent first runs a read-only presence/version check and stops with a report if it fails; it never installs anything (R001). The install command is shown to the user, who runs it.

archify's `finalize` and `deliver` commands check for a newer release by fetching an update manifest (24-hour check interval, per the source's reading of archify v3.5.0). The delegation prompt for a delegated archify run MUST set `ARCHIFY_UPDATE_CHECK_DISABLED=1` so the run makes no external request. `ARCHIFY_UPDATE_NOTICE_DISABLED=1` and `--no-update-notice` only hide the notice on the page; they do not stop the manifest fetch. The source also records that at v3.5.0 the Viewer starts diagrams in Still when the reader has no saved preference.

**Runtime**: the entry point is `bin/archify.mjs` in the installed package (about 800 files), whose `package.json` declares Node.js `>=18`.

**Repository drafts**: `draft <type> --repo-root <checkout>` reads the pinned Git tree and writes a session with source excerpts. It skips `.env*`, key files and paths named like credentials or secrets, but not secrets written inside other committed files, so the delegated agent never prints secret values (R001). The delegation prompt passes `--out-dir` under the output location and sets `ARCHIFY_INDEX_CACHE=off`, which disables the index cache under `~/.cache`.

**Global rules file**: archify's instructions can write an `[archify explainer: <mode>]` line into a file such as `~/.claude/CLAUDE.md` when the user asks to switch modes; a delegated agent never does this.

**v3.5.0 notes**:

- **Outbound links**: generated HTML, Explainers, SVGs, Story decks and PR packs link to `archify.si` and GitHub. `meta.feedback_links: false` in the candidate JSON turns them off, but not completely: the Viewer's Guide dialog keeps a GitHub credit link and `.excalidraw` exports keep `source: https://archify.si`.
- **Direct Edit**: `⌘S`/`Ctrl+S` saves the edited page as HTML. That file is no longer the one `finalize` checked and the candidate JSON is not updated, so it is reviewed again before publishing.
- **MCP server**: v3.5.0 adds a stdio server (`bin/archify.mjs mcp`); the wrapper uses the CLI only and a delegated agent does not register it.
- **Install route**: not from npm. At v3.5.0 upstream only prepares its `@tt-a1i` packages, and the unscoped names `archify` and `archify-cli` belong to unrelated third parties. The source records that the user ran the pinned `npx skills add` command on 2026-12-30 and the installed `SKILL.md` matched the v3.5.0 tag.

## Key Details

- **Scope**: package (not installed by `init`/`update`); user-invocable
- **Output location**: the delegation prompt names `.claude/outputs/sessions/{YYYY-MM-DD}/archify-{slug}-{HHmmss}/`, because `.archify/` is not gitignored
- **Upgrade**: the upstream-release monitor opens an issue; [[mgr-updater]] bumps the pin in the SKILL.md and its templates mirror
- **License**: Apache-2.0 (checked 2026-12-02 against the default branch; the root `LICENSE` at tag v3.5.0 was read 2026-12-30); no archify files are redistributed
- **Origin**: #1990 (adoption), #1989 (replaced `diagram-design`)

## Relationships

- **Routing**: [[skills/dev-lead-routing]] carries the same split (diagram row, with Mermaid fallback when the skill is not installed)
- **Sibling**: [[skills/stack-diagram-integration]]
- **Rules**: [[R001]] (no automated install), [[R010]] (delegation)

## Sources

- `.claude/skills/archify-integration/SKILL.md` — skill definition
- Content-drift resync 2026-12-22 (v2.0.43): pin v3.4.0; Node.js `>=18`, repository `draft` command with its secret and cache conditions, and the global-rules-file caveat.
- Content-drift resync 2026-12-24 (v2.0.44): the SKILL.md frontmatter `description` was shortened to fit the 150-character cap ([[r006]]); no behaviour change.
- Content-drift resync 2026-12-30 (SKILL 0.2.0): pin v3.5.0; outbound links and their incomplete opt-out, Direct Edit HTML save, the MCP server left unregistered, the npm warning and the measured install.
