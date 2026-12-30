---
title: Rule Enforcement System
type: architecture
updated: 2026-12-31
sources:
  - .claude/rules/MUST-enforcement-policy.md
  - .claude/rules/MUST-continuous-improvement.md
  - CLAUDE.md
related:
  - [[overview]]
  - [[wiki/rules/r021]]
  - [[wiki/rules/r016]]
  - [[wiki/rules/r007]]
  - [[wiki/rules/r008]]
  - [[quality-workflow]]
---

# Rule Enforcement System

oh-my-customcode uses an **advisory-first enforcement model**: most behavioral rules are enforced through prompt engineering (`CLAUDE.md` and rules, reloaded by Claude Code after compaction) rather than hard-blocking hooks. This preserves agent flexibility while maintaining behavioral standards.

## Overview

23 rules span three priority levels:

| Priority | Count | Enforcement Mechanism |
|----------|-------|-----------------------|
| **MUST** | 14 | Prompt (reloaded after compaction for always-loaded rules); selective hard blocks |
| **SHOULD** | 8 | Prompt injection only |
| **MAY** | 1 | Optional guidance |

Rules live in `.claude/rules/` and load in three tiers (v2.0.26): **L0** — 14 rules plus `CLAUDE.md` are always loaded; **L1** — 9 rules (R006, R012, R016, R017, R018, R019, R021, R022, R023) carry `paths:` frontmatter, are not loaded at session start, and load into an agent's context only when it reads or writes a file matching the glob (CC 2.1.325 probe; reload after compaction not measured); **L2** — two event packs (`.claude/contexts/delegation.md`, `.claude/contexts/commit-release.md`) injected once per session and agent by `context-pack-injector.sh` just before Agent/Task/SendMessage calls and commit/PR/release/publish commands, reset on compaction, disabled with `OMCUSTOM_CONTEXT_PACKS=off`. `CLAUDE.md` carries a lazy-loading index (「규칙 로딩 (지연 로딩 색인)」). Rule bodies keep only short visible norms; the original wording is preserved losslessly in `<!-- DETAIL: … -->` comments, and version narratives moved to `guides/claude-code/15-version-compatibility.md`. The R016 budget gate (enforced by validate-docs) is two-stage: always-loaded (`CLAUDE.md` + rules without `paths:`) warns at 38,000 and errors at 40,000; total warns at 120,000 and errors at 140,000. After context compaction, Claude Code reloads `CLAUDE.md` and the always-loaded rules itself (reported for CC 2.1.332–2.1.355). The `PostCompact` prompt hook was removed in v2.0.51, since prompt hooks do not run on that event ([[r021]]). The `SessionStart` (matcher `compact`) hook `claude-md-reinject.sh` still adds the task-state restore note and the herdr note by default; re-injecting the project `CLAUDE.md` (minus block HTML comments) is off unless `OMCUSTOM_CLAUDEMD_REINJECT=1` or `on` (#2133). It degrades silently if `jq` is missing.

**Hook wiring path (v1.1.53, #1623):** `.claude/hooks/hooks.json` is a **source** file, not something CC loads directly — the CC 2.1.251 binary has zero references to a `.claude/hooks` path, and `settings.json` has never historically carried a `hooks` key. What CC actually loads is the official `hooks` block inside `.claude/settings.json` (+ `.local.json`, + the `templates/` mirror), a **build artifact** produced by `src/core/hooks-settings.ts` (its matcher-condition DSL's 12 cases become 3 self-guarding scripts + 9 stdin-guard wrapper cases). `omcustom init` merges the result via `installHooksSettings()`. Editing only `hooks.json` without regenerating settings means the change never fires; regenerate with `bun run sync:hooks` (or `bun run build`), confirm settings.json (+local+templates) were regenerated, then commit. A fresh-session probe (2026-08-29) is the first confirmed session-level firing: 9 SessionStart `hook_success` events, 5 `[claude-md-reinject]` marker hits, and UserPromptSubmit/Stop firing observed.

## Enforcement Tiers

| Tier | Mechanism | Rules Covered | Behavior |
|------|-----------|---------------|----------|
| **Hard Block** | PreToolUse hook, `exit 2` | `stage-blocker`, `rule-deletion-guard` | Prevents tool execution entirely |
| **Soft Block** | Stop hook prompt | R011 session-end saves | Auto-performs required action, then approves |
| **Advisory** | PostToolUse hooks | R007, R008, R009, R010, R018 | Warns through `additionalContext` or stderr, never blocks; stderr of an exit-0 hook does not reach the model |
| **Prompt-based** | CLAUDE.md + rules/, reloaded by Claude Code after compaction | All MUST rules | Behavioral guidance injected into model context |

### Why Advisory-First

1. **Agent flexibility**: Hard blocks can trap agents in unrecoverable states when dependencies (e.g., `jq`) are missing
2. **Graceful degradation**: Missing tools don't break sessions
3. **Composability**: External skills and internal rules can coexist without deadlocks
4. **Post-compact continuity**: Claude Code reloads `CLAUDE.md` and the always-loaded rules (R007/R008/R009/R010) after compaction; the conditional R018 is reached through the `CLAUDE.md` index

## MUST Rules Reference

| ID | Rule | Core Requirement |
|----|------|-----------------|
| R000 | Language Policy | Korean I/O, English files |
| R001 | Safety | No destructive operations without approval |
| R002 | Permissions | Tool tier access control |
| R006 | Agent Design | Frontmatter standards, separation of concerns |
| R007 | Agent Identification | Every response starts with `┌─ Agent:` header |
| R008 | Tool Identification | Every tool call prefixed with `[agent][model]` |
| R009 | Parallel Execution | 2+ independent tasks must parallelize |
| R010 | Orchestrator Coordination | Orchestrator never writes files directly |
| R015 | Intent Transparency | Display routing decisions with confidence % |
| R016 | Continuous Improvement | Rule violations trigger rule updates |
| R017 | Sync Verification | mgr-sauron passes before any git push |
| R018 | Agent Teams | Required for qualifying tasks when enabled |
| R020 | Completion Verification | Verify actual outcomes before declaring done |
| R021 | Enforcement Policy | Advisory-first model |

## Continuous Improvement (R016)

When a rule violation is identified, the workflow is:
1. Acknowledge the violation
2. Identify which rule was weak or unclear
3. **Update the rule before continuing the original task**
4. **Rule Wiring Check** — confirm the new/edited clause is actually wired into an execution path (workflow step, hook, CI check), not just described in prose; if no execution path applies, state "wiring not required" explicitly (see [[wiki/rules/r016]] #1533)
5. Commit the rule change
6. Resume original work

Rule updates are never deferred to a TODO. They happen in the same session as the violation.

## Hard Enforcement Candidates

Rules that may be promoted to hard-block if advisory enforcement proves insufficient:

| Rule | Candidate Hook | Promotion Condition |
|------|---------------|---------------------|
| R010 | `git-delegation-guard.sh` | Advisory, not a candidate: no clear true positive in transcript replays (#1885) |
| R007/R008 | (new hook) | Identification omission rate > 20% |

## Relationships

- **Depends on**: [[wiki/rules/r021]] (enforcement policy), [[wiki/rules/r016]] (improvement loop)
- **Used by**: All agents operate within this rule system
- **See also**: [[quality-workflow]], [[wiki/rules/r017]] (sync verification)

## Sources

- `.claude/rules/MUST-enforcement-policy.md` — R021 full enforcement tiers
- `.claude/rules/MUST-continuous-improvement.md` — R016 improvement workflow
- `CLAUDE.md` — enforced-rule summary and conditional rule loading index
- Count resync 2026-08-05: rule count corrected 21→23, SHOULD count corrected 6→8 (measured: `ls .claude/rules/*.md` = 23 total, MUST=14, SHOULD=8, MAY=1). MUST/MAY counts were already accurate and left unchanged.
- Content-drift resync 2026-08-29 (v1.1.50, #1617): documented the new `claude-md-reinject.sh` SessionStart hook (full CLAUDE.md re-injection on startup/resume/clear/compact) alongside the existing PostCompact summary re-injection.
- Content-drift resync 2026-08-29 (v1.1.53, #1623): documented the hooks.json (source) → settings.json `hooks` block (build artifact) conversion pipeline (`src/core/hooks-settings.ts`) — CC never loads `.claude/hooks/hooks.json` directly; only the converted `settings.json`/`.local.json`/`templates/` mirror is loaded. First session-level firing measurement recorded.
- Content-drift resync 2026-10-26 (v2.0.8, #1856): the Hard Block row of the enforcement-tiers table now lists `stage-blocker` and `rule-deletion-guard` only (the dev-server tmux hook is an advisory).
- Content-drift resync 2026-11-05 (v2.0.14): the `claude-md-reinject.sh` SessionStart matcher is now stated as `compact` (the source's R021 `[^postcompact]` footnote and Prompt-based row changed from `*`); the Overview paragraph was corrected. The same paragraph's "every session start (startup/resume/clear)" claim was also corrected to "compact re-entry only", per the hook description in `.claude/hooks/hooks.json` :207 (and the matcher in the R021 footnote).
- Content-drift resync 2026-11-06 (v2.0.16, #1910 item 5): PostCompact is no longer presented as the re-injection mechanism; aligned with the R021 `[^postcompact]` footnote (guaranteed path = `SessionStart` matcher `compact`, `claude-md-reinject.sh`; PostCompact wiring kept, effect not guaranteed). Overview sentence aligned too.
- Content-drift resync 2026-11-14 (v2.0.26, #1970): documented the three-tier rule loading (L0/L1/L2), DETAIL-comment convention and the two-stage R016 budget gate; the previous "all rules auto-injected" statement was corrected.
- Content-drift resync 2026-12-25 (v2.0.45, #2078): budget limits are 38,000 / 40,000 for the always-loaded tier; re-injection removes block HTML comments.
- Content-drift resync 2026-12-25 (v2.0.47, #2133): `CLAUDE.md` re-injection after compaction is opt-in; Claude Code reloads `CLAUDE.md` and the always-loaded rules itself.
- Content-drift resync 2026-12-25 (v2.0.48): R021 became a conditional rule; 14 always-loaded and 9 conditional rules.
- Content-drift resync 2026-12-31 (v2.0.51): removed the `PostCompact` wiring statements.
