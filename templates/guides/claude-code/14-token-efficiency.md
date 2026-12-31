# Token Efficiency — Five-Layer Defense Stack

> **Source**: [Claude Code & Codex token efficiency by settings adjustment](https://www.stdy.blog/increasing-token-efficiency-by-setting-adjustment-in-claude-and-codex/)
> **Reference baseline**: Claude Code v2.1.114+ / Codex v0.121.0+

## Why This Matters

Token spend in Claude Code is not purely a function of task complexity. A significant portion of token consumption occurs through structural overhead: auto-injected git instructions, IDE file listings, tool output that exceeds what the model actually needs, and session state reloaded unnecessarily across turns.

The five-layer defense stack addresses this overhead at distinct points in the session lifecycle:

```
┌─────────────────────────────────────────────────────────────────┐
│  Layer 1: cc-token-saver (CACHE DEFENSE)                        │
│  Before session — protect prompt cache TTL from idle expiry     │
├─────────────────────────────────────────────────────────────────┤
│  Layer 2: R013 Ecomode (RUNTIME COMPRESSION)                    │
│  During session — compact output, aggregate results, prune input│
├─────────────────────────────────────────────────────────────────┤
│  Layer 3: Settings-Based Gates (PRE-SESSION PREVENTION)         │
│  Config time — disable injections before they happen            │
├─────────────────────────────────────────────────────────────────┤
│  Layer 4: playwright-compress (MCP OUTPUT INTELLIGENCE)         │
│  Opt-in PostToolUse hook — Haiku summary of browser MCP output  │
├─────────────────────────────────────────────────────────────────┤
│  Layer 5: caveman (OUTPUT STYLE COMPRESSION)                    │
│  SessionStart hook — primitive-speech output reduces token spend│
│  English scenarios only — R000 Korean-first contexts use Layer 2│
└─────────────────────────────────────────────────────────────────┘
```

Each layer is independently deployable and non-overlapping. Together they form a complete defense.

---

## Layer 1: cc-token-saver (Prompt Cache TTL Guard)

**What it does:** Detects when the 1-hour prompt cache TTL is about to expire due to idle time. Warns before cache invalidates, preventing a full re-spend on the next turn.

**Why it matters:** Claude Code's prompt cache has a 1-hour TTL on idle. If you pause a long session, the entire cached context must be re-processed at full cost on the next message. cc-token-saver intercepts this.

**Key features:**
- Token Guardian: idle TTL detection and warning
- `/continue`: zero-cost context restore after session pause
- `/usage-view`: cost dashboard for session/cumulative spend

**When to use:** Always — install as a plugin and leave active.

**Reference:** `guides/cc-token-saver/README.md`

---

## Layer 2: R013 Ecomode (Runtime Behavior Compression)

**What it does:** Compresses agent output at runtime — compact result format, aggregated multi-agent results, and active pruning of irrelevant input context.

**Why it matters:** Without ecomode, subagents return verbose outputs that accumulate across parallel invocations. At 4+ concurrent agents, unchecked output grows the context window rapidly.

**Activation triggers:**
- 4+ parallel tasks running simultaneously
- Batch operations on independent targets
- Context usage approaching 80%
- Explicit "ecomode on"

**Key behaviors:**
- Agents return `status + 1-2 sentence summary + key_data only`
- File lists compressed to count (when > 5 files)
- Error traces: first/last 3 lines only
- Code references: `path:line` ref instead of full block

**When to use:** Auto-activates on threshold — configure threshold in ecomode config if needed.

**Reference:** `.claude/rules/SHOULD-ecomode.md` (R013)

---

## Layer 3: Settings-Based Gates (Pre-Session Prevention)

**What it does:** Disables token-consuming injections and sets output caps in configuration files before sessions start. These gates prevent overhead from ever entering the context window.

**Why it matters:** Claude Code can include Git workflow instructions, repository status and tool output in the context.
- `includeGitInstructions` defaults to `true` and controls the Git instructions and status snapshot.
- Bash output already has a default limit of 30,000 characters. A lower limit may require more calls.

**How to apply:** The `token-efficiency-audit` skill counts only `includeGitInstructions`, `attribution.commit` and `attribution.pr` toward the score (N/3). Its `apply-interactive` mode writes an optional limit only when the user requests that variable by name. See `.claude/skills/token-efficiency-audit/SKILL.md`.

---

## Lever Reference Table

### Interactive Session Levers

[Claude Code environment variables](https://code.claude.com/docs/en/env-vars) (checked 2026-12-31) give the defaults below. `bashOutputMaxChars` takes precedence over `BASH_MAX_OUTPUT_LENGTH`. The default file read limit is at least 25,000 tokens. You can override it with a lower value. With enough context, `allow_large` can exceed the limit. For MCP tools that specify `anthropic/maxResultSizeChars`, that character limit governs the text response.

The [Claude Code settings reference](https://code.claude.com/docs/en/settings-reference#autoconnectide) (checked 2026-12-31) lists `autoConnectIde` under global configuration. The audit skill leaves it to the user.

| Lever | Location | Default | Recommendation or option | Token Impact | Risk |
|-------|----------|---------|-------------|-------------|------|
| `includeGitInstructions` | settings.json | `true` | `false` | Medium — removes git workflow injection | None for most projects |
| `autoConnectIde` | `~/.claude.json` | `false` | Set by hand if needed | Controls automatic IDE connection from an external terminal | An IDE terminal or `--ide` can still connect |
| `attribution.commit` | settings.json | auto text | `""` | Low — removes attribution boilerplate | None |
| `attribution.pr` | settings.json | auto text | `""` | Low — removes attribution boilerplate | None |
| `BASH_MAX_OUTPUT_LENGTH` | env | 30,000 characters (maximum 150,000) | `15000` (optional, not measured) | Limits Bash output | Long results may require another call |
| `CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS` | env | At least 25,000 tokens | `8000` (optional, not measured) | Limits file reads | Large files may need multiple reads |
| `MAX_MCP_OUTPUT_TOKENS` | env | 25,000 tokens | `8000` (optional, not measured) | Limits MCP output | Long results may be incomplete |
| `CLAUDE_CODE_GLOB_NO_IGNORE` | env | `true` | `false` | Low — respects .gitignore | Fewer files visible in globs. The audit skill does not check it (not part of N/3) |

### CI/Worker-Only Levers (destructive — disables oh-my-customcode)

> These settings disable core oh-my-customcode functionality. **Never apply to interactive sessions.**

| Lever | What it disables | Token impact | oh-my-customcode impact |
|-------|-----------------|-------------|------------------------|
| `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` | All CLAUDE.md memory files (user, project, auto memory) | High | CLAUDE.md-delivered rules and routing offline (whether `.claude/rules/*.md` are also skipped is not documented) |
| `CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS=1` | Built-in subagent types (e.g. Explore, Plan, `general-purpose`); non-interactive `-p` mode only | High | Agent calls without `subagent_type` fail; project agents in `.claude/agents/` are not documented as affected |
| `ENABLE_CLAUDEAI_MCP_SERVERS=false` | Fetching of claude.ai MCP servers (connectors); settings-file equivalent is `disableClaudeAiConnectors` | Medium | Skills that depend on claude.ai connectors unavailable; locally configured MCP servers are not documented as affected |
| `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` | Agent auto-memory | Low | No persistent memory across sessions |

### Codex CLI Levers

| Lever | Location | Default | Recommended | Token Impact |
|-------|----------|---------|-------------|-------------|
| `features.apps` | config.toml | `true` | `false` | Medium |
| `apps._default.enabled` | config.toml | `true` | `false` | Medium |
| `web_search` | config.toml (top level) | `"cached"` (`"live"` with full access) | `"disabled"` | Medium — web search adds significant context |
| `tool_output_token_limit` | config.toml (top level) | `10000` (unverified) | `10000` | Values below 5000 may cause repeated calls (not measured) |

The [Codex configuration reference](https://developers.openai.com/codex/config-reference) (checked 2026-12-31) lists both keys at the top level. The `10000` default for `tool_output_token_limit` is unconfirmed: the reference gives no numeric default for that key.

---

## Tradeoffs and Guardrails

### The re-call trap

Low limits can trigger repeated calls such as `tail -n 50 output.txt` or reading a file in chunks. These extra calls can cost more tokens than the original output.

Use the figures below to flag possible repeated calls. The warning thresholds have not been measured.

| Variable | Warning threshold (not measured) | Example |
|----------|----------------------------------|---------|
| `BASH_MAX_OUTPUT_LENGTH` | 10000 characters | 15000 (optional, not measured) |
| `CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS` | 4000 tokens | 8000 (optional, not measured) |
| `MAX_MCP_OUTPUT_TOKENS` | 4000 tokens | 8000 (optional, not measured) |
| Codex `tool_output_token_limit` | 5000 tokens | 10000 (default unverified) |

### Version drift

Settings defaults change with minor CC version releases. After each upgrade, verify active defaults with `/token-efficiency-audit audit`. The reference baseline for this guide is CC v2.1.114+ / Codex v0.121.0+.

### includeGitInstructions tradeoff

Disabling `includeGitInstructions` removes git workflow guidance from the context. For projects with non-standard git workflows or junior contributors, this guidance may be worth keeping. For projects with experienced teams using `mgr-gitnerd` (R010), the injection is redundant.

---

## Interaction with Other Rules

| Rule / Component | Interaction |
|-----------------|-------------|
| R013 Ecomode | Layer 2 runtime compression. These layers are complementary — apply both. |
| cc-token-saver | Layer 1 protects the prompt cache. The optional `BASH_MAX_OUTPUT_LENGTH` setting controls how much Bash output enters the context. |
| R010 Orchestrator | `CLAUDE_CODE_DISABLE_CLAUDE_MDS` may disable R010 enforcement (undocumented whether rule files are skipped) — CI-only. |
| R001 Safety | `apply-ci` mode is Risk Level High — requires user confirmation before applying. |
| R012 HUD Statusline | Statusline shows CTX% — effective measure of Layer 2+3 combined impact. |
| playwright-compress | Layer 4 hook, off by default — complements Layer 3 `MAX_MCP_OUTPUT_TOKENS`: it replaces a long page with a summary instead of cutting it. A summary is not lossless. |
| caveman | Layer 5 style compression — orthogonal to Layer 2 (volume) and Layer 4 (MCP). R000 Korean-first: use Layer 2 as primary. |

---

## Layer 4: MCP Output Intelligence Compression

PostToolUse hook that replaces long Playwright and Chrome MCP tool output with a Haiku summary. **It is off by default.** Turn it on with `OMCUSTOM_PLAYWRIGHT_COMPRESS=1` (or `on`).

**When it is on, output of 3,000 characters or more is sent to a Haiku model through `claude -p`, with the login of the user. Pages with secrets are sent as well.** Each such page costs an extra Haiku call.

Up to v2.0.51 the hook was registered but had no effect (`guides/claude-code/15-version-compatibility.md`, section on v2.1.296). The figures below are the claim of the source, [treesoop/claude-native-plugin](https://github.com/treesoop/claude-native-plugin); they were not measured with this hook.

| Metric | Before | After | Reduction |
|--------|--------|-------|-----------|
| browser_navigate | 37,983 chars | 1,922 chars | -94% |
| browser_snapshot | 37,897 chars | 1,435 chars | -96% |

- Keeps the element references (`[ref=e12]`, `ref="e12"`, `ref_12`), so that the interactive flow can go on; those missing in the summary are added at its end
- A summary is not lossless: other text of the page can be missing
- Leaves output below 3,000 characters and output with something else than text (an image) as it is
- Keeps the original when the summary fails, is empty or is not shorter
- No API key needed (uses `claude -p` with the login of the user)

Configuration: `.claude/hooks/scripts/playwright-compress.sh`
Hook trigger: `mcp__playwright__.*` and `mcp__claude-in-chrome__.*`

---

## Layer 5: caveman (Output Style Compression)

External plugin (JuliusBrussee/caveman, 41.6k stars, MIT) that rewrites Claude responses into compressed "primitive speech" via a SessionStart hook.

**Measured savings:**
- ~75% output token reduction
- ~46% input token reduction (context accumulation effect)

**Intensity levels:**

| Level | Description | Recommendation |
|-------|-------------|----------------|
| `lite` | Light compression, high readability | Recommended |
| `full` | Moderate compression | Recommended |
| `ultra` | Heavy compression, reduced readability | Caution |
| `文言文` | Classical Chinese style | Avoid for shared sessions |

**Installation:** `/plugin install caveman` (requires marketplace access)

**When to use:**

| Scenario | Layer to apply |
|----------|---------------|
| English-only output sessions (code review, commit messages) | Layer 5 (caveman) |
| Korean-first sessions (R000 contexts) | Layer 2 (R013 ecomode) — caveman articles/prepositions not present in Korean |
| Mixed sessions | Layer 2 primary, Layer 5 optional |

**Coexistence with other layers:**

- Layer 5 compresses output style; Layer 2 (ecomode) compresses output volume. These are orthogonal — both can be active simultaneously.
- Layer 5 applies globally to all responses; Layer 2 activates conditionally (4+ tasks threshold).
- For Korean-first projects following R000, Layer 2 provides the primary compression benefit. Layer 5's article-removal compression is largely ineffective against Korean (article-free language).

**R000 compatibility note:** caveman's compression relies on English grammatical structure (removing articles, prepositions). Korean lacks these structures, so compression rates are significantly lower in Korean-dominant sessions. Use `lite` or `full` mode only; avoid `ultra`/`文言文` in shared or multilingual sessions.

---

## Cross-References

- `guides/claude-code/13-cli-flags.md` — CLI flags for non-interactive/CI invocation
- `guides/cc-token-saver/README.md` — Layer 1 detailed guide
- `.claude/rules/SHOULD-ecomode.md` — Layer 2 R013 specification
- `.claude/skills/token-efficiency-audit/SKILL.md` — Layer 3 HOW: audit and apply
- `.claude/skills/monitoring-setup/SKILL.md` — Measure effectiveness via OTel metrics
- CC bundled `update-config` skill — Generic settings.json manipulation (broader scope; not a project-local skill)
- `guides/hook-data-flow/README.md`, “Compression of browser output” — Layer 4 MCP output compression hook (opt-in)
- `.claude/hooks/scripts/playwright-compress.sh` — Layer 4 hook script
- `https://github.com/JuliusBrussee/caveman` — Layer 5 caveman plugin (external)
