---
title: Token Efficiency Audit
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/token-efficiency-audit/SKILL.md
related:
  - [[monitoring-setup]]
  - [[R013]]
  - [[pipeline]]
---

# Token Efficiency Audit

Layer 3 of the five-layer token defense stack — audit three recommended Claude Code settings, apply them interactively or for CI, and report combined stack status.

## Overview

Operates at config time to prevent token overhead before it enters the context window. Works alongside cc-token-saver (Layer 1, cache defense) and R013 Ecomode (Layer 2, runtime compression). Layer 4 is the playwright-compress hook (MCP output compression, off by default) and Layer 5 caveman (English output style compression). Each layer is independently deployable and non-overlapping.

## Key Details

- **Scope**: package
- **User-invocable**: yes
- **Command**: `/token-efficiency-audit`
- **Version**: 1.0.0
- **Argument hint**: `[audit|apply-interactive|apply-ci|status]`

## Modes

| Mode | Purpose |
|------|---------|
| `audit` (default) | Score three settings (`includeGitInstructions`, `attribution.commit`, `attribution.pr`) as N/3 and show the three output limits separately, unscored |
| `apply-interactive` | Apply the three recommended settings; an output limit is written only when the user names it |
| `apply-ci` | Apply CI/worker-only levers — **HIGH risk**, requires explicit confirmation; see "apply-ci levers" below for what each one turns off |
| `status` | Report layers 1 to 3 of the five (cc-token-saver installed?, Ecomode configured?, N/3 recommended settings at target); layers 4 and 5 are not reported |

## apply-ci levers

The `apply-ci` warning block lists what each CI/worker lever turns off. In v2.0.35 the wording was narrowed to the documented effects; where the effect on oh-my-customcode is not documented, the lines say so:

- `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1`: "CLAUDE.md memory files not loaded (rules and routing delivered via CLAUDE.md offline; whether .claude/rules/*.md are also skipped is not documented)".
- `CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS=1`: "Built-in subagent types (e.g. Explore, Plan, general-purpose) removed in non-interactive mode; Agent calls without subagent_type fail".
- `ENABLE_CLAUDEAI_MCP_SERVERS=false`: "claude.ai MCP servers (connectors) not fetched".
- `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`: no persistent memory across sessions (unchanged).

The earlier wording claimed all rules and routing went offline, all 50 agents became unavailable and MCP-dependent skills became unavailable.

## Guardrails

Low output limits can cause repeated calls (`tail`, chunked re-reads). Unmeasured warning thresholds are 10000 characters for `BASH_MAX_OUTPUT_LENGTH` and 4000 tokens for `CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS` and `MAX_MCP_OUTPUT_TOKENS`; a lower requested value triggers a warning. The documented defaults are 30,000 characters, at least 25,000 tokens and 25,000 tokens. `autoConnectIde` is no longer a lever.

## Relationships

- **Related skills**: [[monitoring-setup]] (OTel metrics to measure effectiveness)
- **Governed by**: [[R013]] (Layer 2 Ecomode specification)
- **See also**: `guides/claude-code/14-token-efficiency.md`, `guides/cc-token-saver/README.md`, `guides/claude-code/13-cli-flags.md`

## Sources

- `.claude/skills/token-efficiency-audit/SKILL.md` — skill definition
- Content-drift resync 2026-12-08 (v2.0.35): the `apply-ci` warning lines for `CLAUDE_CODE_DISABLE_CLAUDE_MDS`, `CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS` and `ENABLE_CLAUDEAI_MCP_SERVERS` were narrowed to the documented effects, marking undocumented effects as such (added "apply-ci levers"). The Modes row's "disables rules/agents/MCP/memory" was replaced.
- Content-drift resync 2026-12-31 (v2.0.52): three scored settings; output limits are optional and written only on request.
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): links to merged or removed skills point to their successors.
