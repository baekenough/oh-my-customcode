---
title: "Multi-Provider Exec Guide"
type: guide
updated: 2026-12-31
sources:
  - guides/multi-provider-exec/README.md
related:
  - [[multi-model-routing]]
  - [[skill-bundle-design]]
  - [[r006]]
  - [[r009]]
---

# Multi-Provider Exec Guide

Unified reference for executing prompts through external LLM providers via exec skills. Complements the [[multi-model-routing]] guide (Claude model selection) with cross-provider execution capabilities, inspired by OpenHarness's provider profile switching pattern.

## Overview

In v1.1.107, project RTK integration and the public `/rtk-exec` skill are retired. Earlier RTK execution examples and recommendations no longer apply. This change does not uninstall a separately installed RTK binary on the user's machine.

## Availability and Provider Selection

No hook reports which provider CLIs are installed: since v2.0.51 `session-env-check.sh` no longer detects them. Check before use with `command -v codex` or `command -v gemini`; for a Codex, agy or claude-code terminal inside herdr, run `.claude/skills/herdr-delegate/scripts/hc-detect.sh`. RTK availability checks and status output are retired. Select providers using the available skill's actual contract and CLI configuration.

## Integration

[[structured-dev-cycle]] "Model allocation" (plan with opus, act with sonnet, verify with sonnet or haiku) combines with any exec skill. [[stuck-recovery]] "Moving an agent to a higher model" escalates within Claude model tiers, not across providers. The guide introduces no replacement RTK command or automatic provider fallback.

## Design Decisions

Cross-provider results are advisory — Claude remains the primary execution engine. Missing CLIs are silently skipped; providers are opt-in. Each skill reads its own CLI configuration. Removing RTK configuration connections does not delete other CLIs' user settings. Provider-specific rate limits and costs are not tracked by oh-my-customcode.

## Relationships

- **Complement**: [[multi-model-routing]] — Claude model tier selection (haiku/sonnet/opus)
- **Integration**: [[skill-bundle-design]]; `dev-review --multi` checks with several models
- **Rules**: [[r006]] (agent design, tool constraints), [[r009]] (parallel exec)
- **References**: [Multi-Model Routing](multi-model-routing.md), [Skill Bundle Design](skill-bundle-design.md)

## Sources

- `guides/multi-provider-exec/README.md` — provider matrix, availability detection, usage patterns, configuration
- Content-drift resync 2026-12-31 (v2.0.51): CLI detection moved from the SessionStart hook to an explicit check.
