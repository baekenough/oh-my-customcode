---
title: "Token Efficiency — Five-Layer Defense Stack"
type: guide
updated: 2026-12-31
sources:
  - guides/claude-code/14-token-efficiency.md
  - guides/cc-token-saver/README.md
  - .claude/rules/SHOULD-ecomode.md
related:
  - [[cc-token-saver]]
  - [[R013]]
  - [[R012]]
  - [[R010]]
  - [[R001]]
  - [[guides/claude-code]]
---

# Token Efficiency — Five-Layer Defense Stack

Five complementary, non-overlapping layers that address token waste at different points in the session lifecycle. Each layer is independently deployable.

## The Stack

```
Layer 1: cc-token-saver  — before session  (cache TTL defense)
Layer 2: R013 Ecomode    — during session  (runtime compression)
Layer 3: Settings Gates  — config time     (pre-session prevention)
Layer 4: playwright-compress — after MCP calls (browser output summary, opt-in)
Layer 5: caveman         — output style    (English only, external plugin)
```

## Layer 1: cc-token-saver (Prompt Cache TTL Guard)

Detects when the 1-hour prompt cache TTL is about to expire due to idle time and warns before the cache invalidates. Key features: Token Guardian idle detection, `/continue` zero-cost context restore, `/usage-view` cost dashboard.

**When to use:** Always — install as a plugin and leave active.

See [[cc-token-saver]] for conflict resolution with R012 statusline.

## Layer 2: R013 Ecomode (Runtime Output Compression)

Compresses agent output at runtime. Auto-activates at 4+ parallel tasks, 80%+ context usage, or batch operations. Agents return `status + 1-2 sentence summary + key_data only`. File lists compressed to count; error traces to first/last 3 lines.

See [[R013]] for activation config and full behavior spec.

## Layer 3: Settings-Based Gates (Pre-Session Prevention)

Disables token-consuming injections before sessions start. Key levers:

| Setting | Default | Recommendation or option | Impact |
|---------|---------|--------------------------|--------|
| `includeGitInstructions` | `true` | `false` | Medium — removes git context injection |
| `attribution.commit` / `attribution.pr` | auto text | `""` | Low — removes attribution boilerplate |
| `autoConnectIde` (`~/.claude.json`, global) | `false` | set by hand if needed | Controls automatic IDE connection from an external terminal |
| `BASH_MAX_OUTPUT_LENGTH` | 30,000 characters (max 150,000) | `15000` (optional, not measured) | Long results may need another call |
| `CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS` | at least 25,000 tokens | `8000` (optional, not measured) | Large files may need multiple reads |
| `MAX_MCP_OUTPUT_TOKENS` | 25,000 tokens | `8000` (optional, not measured) | Long results may be incomplete |

`bashOutputMaxChars` takes precedence over `BASH_MAX_OUTPUT_LENGTH`. The `token-efficiency-audit` skill scores only `includeGitInstructions`, `attribution.commit` and `attribution.pr` (N/3); it writes an optional limit only when the user requests that variable by name, and leaves `autoConnectIde` to the user.

CI-only (destructive — disables oh-my-customcode; never apply to interactive sessions):

- `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` turns off all CLAUDE.md memory files (user, project, auto memory), so CLAUDE.md-delivered rules and routing go offline. "whether `.claude/rules/*.md` are also skipped is not documented".
- `CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS=1` removes built-in subagent types (e.g. Explore, Plan, `general-purpose`) in non-interactive `-p` mode only, so Agent calls without `subagent_type` fail. Project agents in `.claude/agents/` are not documented as affected.
- `ENABLE_CLAUDEAI_MCP_SERVERS=false` stops fetching claude.ai MCP servers (connectors); the settings-file equivalent is `disableClaudeAiConnectors`. Locally configured MCP servers are not documented as affected.

## Layers 4 and 5

- **Layer 4, playwright-compress**: a PostToolUse hook, **off by default** (`OMCUSTOM_PLAYWRIGHT_COMPRESS=1` turns it on). When on, output of 3,000 characters or more is sent to a Haiku model through `claude -p` with the user's login, pages with secrets included, and is replaced by a summary. A summary is not lossless; element references are kept, and the original stays when the summary fails or is not shorter.
- **Layer 5, caveman**: an external plugin that compresses response style. For English-only output; Korean-first sessions use Layer 2.

## Re-call Trap Guardrail

Low limits can force repeated calls that cost more than the original output. Warning thresholds (not measured): `BASH_MAX_OUTPUT_LENGTH` 10000 characters, file/MCP read tokens 4000.

## Cross-References

- [cc-token-saver guide](cc-token-saver.md) — Layer 1 detailed integration
- [13-cli-flags guide](/guides/claude-code/13-cli-flags.md) — CLI flags for CI/non-interactive invocation
- [[R013]] — Layer 2 Ecomode specification
- [[R012]] — HUD statusline (CTX% measures combined Layer 2+3 impact; CTX% is `used_percentage`, counted against the auto-compact window from Claude Code v2.1.336)
- [[R010]] — `CLAUDE_CODE_DISABLE_CLAUDE_MDS` may disable R010 enforcement (undocumented whether rule files are skipped) — CI-only
- [[R001]] — apply-ci mode is Risk Level High, requires user confirmation

## Change Log

- Content-drift resync 2026-12-08 (v2.0.35): `14-token-efficiency.md` narrowed its CI/Worker-Only lever rows to the documented effects, and the R010 row now says "may disable". This page's CI-only line and R010 cross-reference were updated.
