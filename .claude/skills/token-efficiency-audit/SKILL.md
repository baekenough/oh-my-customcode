---
name: token-efficiency-audit
description: Token defense stack — audit current settings, apply safe/CI levers, and monitor status
scope: package
user-invocable: true
argument-hint: "[audit|apply-interactive|apply-ci|status]"
version: 1.0.0
---

# Token Efficiency Audit Skill

Layer 3 of the five-layer token defense stack. Audits current Claude Code settings against the token efficiency lever reference table, applies safe interactive levers, and reports combined layer status.

Reference guide: `guides/claude-code/14-token-efficiency.md`

## Five-Layer Stack

```
Layer 1: cc-token-saver       cache defense (before session)
Layer 2: R013 Ecomode         runtime compression (during session)
Layer 3: this skill           settings gates (config time)
Layer 4: playwright-compress  MCP output compression
Layer 5: caveman              output style compression (English only)
```

Each layer is independently deployable and non-overlapping. Layer 3 (this skill) operates at config time — it prevents overhead from ever entering the context window.

## Modes

### audit (default)

1. Read `.claude/settings.json` (project-level, git-tracked)
2. Read `.claude/settings.local.json` (local, not git-tracked)
3. Check only these three recommended settings and count matches as N/3.
   - `includeGitInstructions`
   - `attribution.commit`
   - `attribution.pr`
4. Show the three optional output limits separately. Use the configured value when present and label any fallback as a documented default. If the `bashOutputMaxChars` setting is present, show it too, because it replaces `BASH_MAX_OUTPUT_LENGTH`. Exclude these limits from N/3.

[Claude Code environment variables](https://code.claude.com/docs/en/env-vars) (checked 2026-12-31) give the defaults below. `bashOutputMaxChars` takes precedence over `BASH_MAX_OUTPUT_LENGTH`. The default file read limit is at least 25,000 tokens. You can override it with a lower value. With enough context, `allow_large` can exceed the limit.

5. Output a table:

```
[Token Efficiency Audit]
Reference: guides/claude-code/14-token-efficiency.md (CC v2.1.114+)

| Lever                  | Current   | Recommended | Gap   | Location      |
|------------------------|-----------|-------------|-------|---------------|
| includeGitInstructions | true      | false       | ⚠ SET | settings.json |
| attribution.commit     | auto text | ""          | ⚠ SET | settings.json |
| attribution.pr         | auto text | ""          | ⚠ SET | settings.json |

Recommended settings at target: 0/3

Optional output limits (env in settings.local.json, excluded from score)
| Variable                                | Current (defaults shown)         | Example                        |
|-----------------------------------------|----------------------------------|--------------------------------|
| BASH_MAX_OUTPUT_LENGTH                  | 30,000 characters (max 150,000)  | 15000 (optional, not measured) |
| CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS | at least 25,000 tokens           | 8000 (optional, not measured)  |
| MAX_MCP_OUTPUT_TOKENS                   | 25,000 tokens                    | 8000 (optional, not measured)  |

Run /token-efficiency-audit apply-interactive to apply the three recommended settings.
```

Gap column values:
- `OK` — already at recommended value
- `⚠ SET` — currently at default, recommended change available
- `CUSTOM` — non-default value that differs from recommendation (display actual value)

### apply-interactive

By default, apply only the three recommended settings.

1. Read `.claude/settings.json` and `.claude/settings.local.json` if present. Create a file only when writing a requested change.
2. Apply to `settings.json`:
   ```json
   {
     "includeGitInstructions": false,
     "attribution": {
       "commit": "",
       "pr": ""
     }
   }
   ```
3. Write an output limit to the `env` block of `settings.local.json` only when the user explicitly requests it by name. Leave every other limit untouched. Without a named request, skip this step and leave the local file unchanged. For example, if the user requests only `BASH_MAX_OUTPUT_LENGTH=15000` (optional, not measured), merge just this key:
   ```json
   {
     "env": {
       "BASH_MAX_OUTPUT_LENGTH": "15000"
     }
   }
   ```
4. Preserve all existing settings (merge, do not overwrite unrelated keys)
5. Report only the changes made. Include optional limits only if requested by name and applied. Example for the default run:
   ```
   [Done] Interactive levers applied

   settings.json:
     includeGitInstructions: true → false
     attribution.commit: (auto) → ""
     attribution.pr: (auto) → ""

   Note: settings.json is git-tracked. Commit if appropriate.
   Takes effect on next claude session restart.
   ```

### apply-ci

Applies CI/Worker-Only Levers. These disable core oh-my-customcode functionality.

**R001 Risk: HIGH** — Display this warning prominently BEFORE applying:

```
⚠ WARNING — CI/WORKER LEVERS

These settings disable core oh-my-customcode functionality:
  • CLAUDE_CODE_DISABLE_CLAUDE_MDS=1  → CLAUDE.md memory files not loaded (rules and routing delivered via CLAUDE.md offline; whether .claude/rules/*.md are also skipped is not documented)
  • CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS=1 → Built-in subagent types (e.g. Explore, Plan, general-purpose) removed in non-interactive mode; Agent calls without subagent_type fail
  • ENABLE_CLAUDEAI_MCP_SERVERS=false → claude.ai MCP servers (connectors) not fetched
  • CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 → No persistent memory across sessions

Only use for CI/worker pipelines. Never apply to interactive development sessions.

Type "yes" to confirm, or anything else to cancel:
```

1. Require explicit user confirmation ("yes") before proceeding
2. On confirmation, apply to `settings.local.json`:
   ```json
   {
     "env": {
       "CLAUDE_CODE_DISABLE_CLAUDE_MDS": "1",
       "CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS": "1",
       "ENABLE_CLAUDEAI_MCP_SERVERS": "false",
       "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1"
     }
   }
   ```
3. Report:
   ```
   [Done] CI/Worker levers applied to settings.local.json

   This file is NOT git-tracked.
   To undo: remove the four env keys or run /token-efficiency-audit status
   ```
4. On cancellation: `[Cancelled] No changes made.`

### status

Reports layers 1 to 3; layers 4 and 5 are not reported (see their sections in the reference guide).

1. Check Layer 1 — cc-token-saver:
   - Check if plugin is present (look for cc-token-saver in `.claude/` plugin config or known plugin markers)
   - Report: Installed / Not installed
2. Check Layer 2 — R013 Ecomode:
   - Read `.claude/settings.json` for ecomode config
   - Report: threshold, result_format, max_result_length if set; otherwise "auto-threshold (4 tasks)"
3. Check Layer 3 — Settings levers:
   - Run the same lever checks as `audit` mode
   - Summarize N/3 recommended settings at target. List output limits separately as optional, not measured, with no warning or score.
4. Check OTel availability:
   - Look for `CLAUDE_CODE_ENABLE_TELEMETRY` in settings
   - If present: report "OTel enabled — use /monitoring-setup status for metrics"
5. Output:

```
[Token Efficiency Status]

Layer 1: cc-token-saver    ✓ Installed / ✗ Not installed
Layer 2: R013 Ecomode      ✓ Active (threshold: 4) / ✗ Not configured
Layer 3: Settings levers   3/3 at recommended values

Layer 3 details:
  includeGitInstructions: false ✓
  attribution.commit: "" ✓
  attribution.pr: "" ✓

Optional output limits (excluded from score):
  BASH_MAX_OUTPUT_LENGTH: 30,000 characters (default, max 150,000) — 15000 optional, not measured
  CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS: at least 25,000 tokens (default) — 8000 optional, not measured
  MAX_MCP_OUTPUT_TOKENS: 25,000 tokens (default) — 8000 optional, not measured

All three recommended settings are at target.
OTel: not enabled — run /monitoring-setup enable to measure effectiveness.
```

## Codex Levers

When Codex CLI is in use (detected by presence of `~/.codex/config.toml`):

Place both top-level keys before the first table in `config.toml`. See the [Codex configuration reference](https://developers.openai.com/codex/config-reference) (checked 2026-12-31).

```toml
web_search = "disabled"
tool_output_token_limit = 10000

[features]
apps = false

[apps._default]
enabled = false
```

`10000` is an example value: the Codex configuration reference gives no numeric default for `tool_output_token_limit`.

Non-interactive Codex CLI flag reference: `guides/claude-code/13-cli-flags.md`

## Guardrails

### The Re-Call Trap

Low limits can trigger repeated calls such as `tail -n 50 output.txt` or reading a file in chunks. These extra calls can cost more tokens than the original output.

Use the figures below to flag possible repeated calls. The warning thresholds have not been measured.

| Variable | Warning threshold (not measured) | Example |
|----------|----------------------------------|---------|
| `BASH_MAX_OUTPUT_LENGTH` | 10000 characters | 15000 (optional, not measured) |
| `CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS` | 4000 tokens | 8000 (optional, not measured) |
| `MAX_MCP_OUTPUT_TOKENS` | 4000 tokens | 8000 (optional, not measured) |
| Codex `tool_output_token_limit` | 5000 tokens | 10000 (default unverified) |

If a user requests a value below a warning threshold, warn them about repeated calls before applying it.

### Version Drift

Settings defaults change with minor CC version releases. After each upgrade, re-run `/token-efficiency-audit audit` to verify active defaults. Reference baseline: CC v2.1.114+ / Codex v0.121.0+.

## Cross-References

- `guides/claude-code/14-token-efficiency.md` — Full five-layer stack guide and lever table
- `.claude/rules/SHOULD-ecomode.md` (R013) — Layer 2 specification
- `.claude/skills/monitoring-setup/SKILL.md` — Measure effectiveness via OTel metrics
- `guides/cc-token-saver/README.md` — Layer 1 detailed guide
- `guides/claude-code/13-cli-flags.md` — Non-interactive/CI CLI flags
