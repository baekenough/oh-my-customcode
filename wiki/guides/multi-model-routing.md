---
title: "Multi-Model Routing Guide"
type: guide
updated: 2026-12-22
sources:
  - guides/multi-model-routing/README.md
related:
  - [[r006]]
  - [[r008]]
  - [[skill-bundle-design]]
---

# Multi-Model Routing Guide

Role-based model selection strategy that maps agent task types to cost-appropriate model tiers. Consolidates routing conventions from R006, R008, and agent frontmatter into a single reference.

## Overview

Model specification is 3-tier — see [[r006]] "3-tier model specification" (the canonical definition). WHERE a value is placed determines whether it is valid, and a single string can be correct in one position and rejected in another:

| Tier | Where valid | Values |
|------|-------------|--------|
| 1. CC native alias | Frontmatter `model:` AND Agent tool `model` param | `sonnet` \| `opus` \| `haiku` \| `opusplan` \| `inherit` — resolved by CC itself |
| 2. Full model ID | Frontmatter `model:` only (recommended) | `claude-sonnet-5-6` \| `claude-sonnet-5-5` \| `claude-sonnet-5` \| `claude-haiku-5-5` \| `claude-opus-5-6` \| `claude-opus-5-5` \| `claude-opus-5` \| `claude-haiku-4-5` \| `claude-opus-4-6` \| `claude-opus-4-8` \| `claude-fable-5` \| `claude-fable-5-1` (previous generation) \| `claude-fable-5-2` (default Fable model since v2.1.321; 1M context, $8/$40 per Mtok, $0.20/Mtok cache reads) (+ optional `[1m]` suffix) |
| 3. Agent tool `model` param (enum) | Agent tool call only | `sonnet` \| `opus` \| `haiku` \| `fable` — exactly these 4 |

The Tier-1 base `sonnet` and `opus` aliases are **resolved by CC itself, not pinned by this project** — a spawn using the bare alias runs whatever CC currently maps that alias to, and this can and does drift as CC ships new defaults (measured: a frontmatter `model: sonnet` agent executed as `claude-sonnet-5`, the v2.1.197-era default, not a project-fixed `claude-sonnet-4-6`). Documentation claiming otherwise does not change what CC actually runs — see [[r006]] Tier 1. `claude-sonnet-5-6` and `claude-opus-5-6` (v2.1.354+, default Sonnet and Opus on most plans and providers; 1M context, $2/$10 and $4/$20 per Mtok; see the availability limits below) are the current defaults; `claude-sonnet-5-5` (the default Sonnet model on the Anthropic API before Sonnet 5.6; $0.10/Mtok cache reads in Claude Code's cost figures since v2.1.296, was $0.20) and `claude-opus-5-5` (made the default Opus model by the v2.1.280 release notes, and still the default on Enterprise plans for now) are previous-generation, as are `claude-sonnet-5` and `claude-opus-5` (native 1M context, fast mode at $10/$50 per Mtok); `claude-haiku-5-5` (v2.1.293+, now the default Haiku model on the Anthropic API; 1M context, $0.10/$0.50 per Mtok, $0.50/$2.50 for prompts over 100K) joins the Tier-2 catalog; agents that need a version-stable model regardless of future CC default changes MUST opt in via the explicit Tier-2 full ID in frontmatter — **not** via `sonnet5`/`opus5` shorthand aliases, which CC does not interpret (a spawn using them fails; this was confirmed by a same-session incident). `opus48`/`claude-opus-4-8` is now the previous-generation Opus tier. `claude-fable-5-2` (Fable 5.2, the default Fable model since v2.1.321 per the #1953 release notes; 1M context) pins Fable 5.2; bare `fable` resolved to the default Fable model in the v2.1.257 note, so it presumably resolves to Fable 5.2 now [inference — not stated in #1953]; `claude-fable-5-1` pins the previous-generation Fable 5.1, which bare `fable` resolved to from v2.1.257 until v2.1.321 (except Claude apps gateway sessions, which stayed on Fable 5 then); `claude-fable-5` pins Fable 5. Haiku 5.5, Sonnet 5, Sonnet 5.5, Sonnet 5.6, Opus 5, Opus 5.5, Opus 5.6, Fable 5, Fable 5.1, and Fable 5.2 include 1M context by default (no `[1m]` suffix needed). Fable 5 (`fable`) remains a tier above Opus 4.8, but its relative standing versus Opus 5, Opus 5.5, and Opus 5.6 is not officially confirmed and is not asserted here.

### Claude 5.6 Availability and Rollback

As of the v2.1.354 release notes, these limits apply to both models unless one is named:

- **Enterprise plans**: off at first; an admin can turn them on. The default stays on Opus 5.5 for now.
- **Amazon Bedrock, Mantle endpoint** (`bedrock-mantle`): not available yet.
- **Amazon Bedrock in the EU, Japan, and Australia**: defaults stay on an older Opus and Sonnet while these regions have no 5.6 profile. A full model ID can go to the `global.` profile if your region has none; to stay in your region, map the ID to a regional profile in `modelOverrides`.
- **Claude apps gateway**: 5.6 models are refused until an admin lists them under `models`; `auto_include_builtin_models` leaves them out.
- **Microsoft Foundry (Sonnet)**: the default model is now Sonnet 5.6. Deploy `claude-sonnet-5-6`, or set `ANTHROPIC_DEFAULT_SONNET_MODEL` to a model you have deployed. The notes say this about the default model; they do not state how the variable treats a full-ID pin there.
- **Data retention (Opus)**: the new default Opus requires data retention, unless your organization is confirmed for zero data retention with it.
- **Effort**: starts at medium. An effort level or auto-compact window saved for Opus 5.5 or Sonnet 5.5 does not carry over; set it again with `/effort` or `/autocompact`.

To go back to 5.5, edit `model:` in the frontmatter of each affected `.claude/agents/*.md` file. The release notes offer `ANTHROPIC_DEFAULT_OPUS_MODEL` for keeping the default Opus on 5.5. For self-hosted runners, they say that `ANTHROPIC_DEFAULT_OPUS_MODEL` and `ANTHROPIC_DEFAULT_SONNET_MODEL` don't cover a session sent `claude-opus-5-6` by name; outside self-hosted runners, they do not state how these variables treat a full-ID pin.

## Role-Based Routing (frontmatter, Tier 2)

| Role | Model (frontmatter) | Rationale |
|------|----------------------|-----------|
| File discovery / search | `haiku` | Fast, cheap, sufficient |
| Code review / generation | `claude-sonnet-5-6` | Balance of quality and speed (default Sonnet on most plans and providers, v2.1.354+) |
| Bug fix (complex), architecture | `claude-opus-5-6` | Deep cross-module reasoning (default Opus on most plans and providers, v2.1.354+) |
| Release verification, orchestration | `claude-opus-5-6` | Holistic validation |

## Escalation Pattern (Agent-tool spawn, Tier 3)

When a lower-tier model fails, escalate: `haiku → sonnet → opus` (de-escalation: `opus → sonnet → haiku`; `opus` is the top tier, so no further escalation target exists above it). This operates at Agent-tool spawn time, so it uses the Tier-3 enum (`sonnet`\|`opus`\|`haiku`\|`fable`) — not full model IDs, and not `sonnet5`/`opus5`. There is no agent-frontmatter switch for escalation: `model-escalation-advisor.sh` reads no frontmatter, its thresholds are hard-coded, and "it exits early unless the session outcome ledger file" exists (`.claude-task-outcomes-${PPID}` in the per-user state directory, see [[hook-data-flow]]), then evaluates the escalation advisory only for haiku and sonnet spawns. That escalation advisory is currently unreachable because the outcome recorder writes success only ("it records success only") and never failures. The de-escalation advisory (`opus → sonnet → haiku`) is separate and opt-in via `OMCUSTOM_MODEL_DEESCALATION=on`; see [[model-escalation]] skill.

## PROJECT Override (frontmatter, Tier 2)

A `MODEL_ROUTING.md` file in the project root or `.claude/` directory can override default routing per agent pattern:

```markdown
| Agent Pattern | Model | Override Reason |
|---------------|-------|-----------------|
| lang-*-expert | claude-sonnet-5-6 | Default sufficient |
| mgr-sauron    | claude-opus-5-6 | Deep verification |
```

## Fast Mode Interaction

Fast Mode (`/fast`) normally uses the same model at ~2.5x output speed by reducing reasoning depth. The v2.1.354 release notes list provider exceptions, so check the active model: terminal and VS Code sessions that start with fast mode on stay on Opus 5.5 where Opus 5.6 cannot run fast; on Google Cloud's Agent Platform, `/fast` in the terminal switches to Opus 5.6 where it can run fast, and `"fastMode": true` in `--settings`, which Opus 5.5 ignored there, runs Opus 5.6 fast at double the price (`global`, `us`, and `eu` regions; no notice in `-p`).

## Relationships

- **Rules**: [[r006]] (model aliases, frontmatter), [[r008]] (agent:model format in tool identification)
- **See also**: [[skill-bundle-design]], model-escalation skill

## Sources

- `guides/multi-model-routing/README.md` — routing table, cost-quality matrix, escalation config, Fast Mode interaction, Opus 5 / Fable 5 alias and hierarchy notes
- Content-drift resync 2026-11-06 (v2.0.16): the Escalation Pattern paragraph now follows the source: the advisor exits early unless the ledger file exists (the page previously said it evaluated every haiku/sonnet spawn), the escalation advisory is unreachable because the recorder writes success only, and de-escalation is separate and opt-in.
- Content-drift resync 2026-09-29 (#1755, CC v2.1.284): Tier-2 value list and the role/override recommendation tables now use `claude-sonnet-5-5`/`claude-opus-5-5`; `claude-sonnet-5`/`claude-opus-5` described as previous-generation; "v2.1.197+ default" reworded to a dated snapshot.
- Content-drift resync 2026-07-29 (false-green fix): removed the retracted claim that the Tier-1 base `sonnet`/`opus` aliases "stay pinned" to `claude-sonnet-4-6`/`claude-opus-4-6` — this contradicted the Tier table three lines above it ("resolved by CC itself"), and the source guide explicitly retracts the pin claim. Alias resolution is CC-controlled and drifts with platform defaults; version stability requires the Tier-2 full model ID.
- Content-drift resync 2026-12-22 (v2.0.42, CC v2.1.354): added `claude-sonnet-5-6`/`claude-opus-5-6` as current defaults and agent pins, marked 5.5 previous-generation, added availability/rollback limits and Fast Mode provider exceptions.
