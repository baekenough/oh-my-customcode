# Architecture

> oh-my-customcode — see `package.json` for the current version (single source of truth)

## 1. System Overview

oh-my-customcode is a batteries-included agent harness for Claude Code. It ships 49 pre-built subagents, 96 skills, 23 governing rules, and a comprehensive hook system — all wired together so that any Claude Code session inherits a complete multi-agent operating model without additional configuration. The reference library ships 56 guide documents spanning agent design, best practices, and integration patterns. The core philosophy is: **"No expert? CREATE one, connect knowledge, and USE it."** When a task arrives with no matching specialist, the system auto-creates one by discovering relevant skills and guides, then immediately executes the task.

The harness operates on three engineering pillars — **Context Engineering** (what goes into the prompt), **Architectural Constraints** (rules that shape agent behavior), and **Entropy Management** (hooks, verification, and observability that keep the system coherent at scale).

Distributed as `oh-my-customcode` on npm, CLI: `omcustom`. Current version: see `package.json`.

---

## 2. High-Level Architecture

<p align="center">
  <img src="assets/diagrams/01-system-architecture.svg" alt="System Architecture" width="800" />
</p>

Diagrams 01 and 05 are referenced as SVG (`assets/diagrams/01-system-architecture.svg`, `assets/diagrams/05-compilation-metaphor.svg`); these SVG files are the current ones. Their PNG versions remain in the repository, but they are older drawings and are not updated; the same holds for `assets/diagrams/src/01-system-architecture.svg`, which shows the same old state as the PNG of 01. The SVG sources of diagrams 03, 04 and 07 are also in `assets/diagrams/src/`, and their PNGs are rendered from them.

### 2.1 Compilation Metaphor

oh-my-customcode treats agent harness authoring as a compilation problem. Skills, rules, and guides are "source code" that compiles into agent behavior at runtime. This metaphor drives several design decisions:

| Compilation Concept | Harness Equivalent |
|--------------------|--------------------|
| Source code | Skills (SKILL.md), Rules (.claude/rules/), Guides (guides/) |
| Compiler | Routing skills + mgr-creator (transforms specs into agent prompts) |
| Linker | Orchestrator (connects agent outputs into coherent workflows) |
| Runtime | Claude Code session (executes the compiled agent system) |
| Type checker | mgr-sauron (R017 verification — validates structural integrity) |
| Linter | Pre/PostToolUse hooks (advisory warnings, format enforcement) |
| Reverse compiler | omcustom-takeover skill (code to spec reverse compilation) |

The takeover pattern — reverse-compiling an existing codebase into structured specs that can then drive agent creation — is a core capability for onboarding new projects.

<p align="center">
  <img src="assets/diagrams/05-compilation-metaphor.svg" alt="Compilation Metaphor" width="800" />
</p>

---

## 3. Component Inventory

### 3.1 Rule System (R000–R023, no R014)

| ID | Priority | Name | Description |
|----|----------|------|-------------|
| R000 | MUST | Language Policy | Korean I/O, English files, delegation model |
| R001 | MUST | Safety Rules | Prohibited actions, destructive-op gates |
| R002 | MUST | Permissions | Tool tier policy, file access scope |
| R003 | SHOULD | Interaction Rules | Response principles, status format |
| R004 | SHOULD | Error Handling | Error levels, recovery strategies |
| R005 | MAY | Optimization | Efficiency, token optimization |
| R006 | MUST | Agent Design | Agent file format, separation of concerns, soul identity |
| R007 | MUST | Agent Identification | Every response starts with agent header |
| R008 | MUST | Tool Identification | Every tool call includes agent+model prefix |
| R009 | MUST | Parallel Execution | 2+ independent tasks MUST run in parallel |
| R010 | MUST | Orchestrator Coordination | Orchestrator never writes files directly |
| R011 | SHOULD | Memory Integration | Native auto-memory only (#1253), session-end save, attention-weight tiering |
| R012 | SHOULD | HUD Statusline | Real-time session status display |
| R013 | SHOULD | Ecomode | Task-type-aware context budget thresholds |
| R015 | MUST | Intent Transparency | Display routing reasoning before execution |
| R016 | MUST | Continuous Improvement | Rule violation -> update rule -> continue |
| R017 | MUST | Sync Verification | 5+3 round verification before push |
| R018 | MUST (conditional) | Agent Teams | Mandatory when CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1 AND `TeamCreate` tool present; otherwise dormant |
| R019 | SHOULD | Routing Enrichment | Wiki-RAG lookup (`wiki/index.yaml`) when routing confidence is below 90% |
| R020 | MUST | Completion Verification | Task-type-specific verification before declaring [Done] |
| R021 | MUST | Enforcement Policy | Advisory-first enforcement model, promotion criteria |
| R022 | SHOULD | Wiki Sync | Wiki pages auto-update on agent/skill/rule/guide changes |
| R023 | SHOULD | Verification Ladder | Verification cost ladder: deterministic first, human last (shift-left) |

### 3.2 Agent Taxonomy (49 agents)

| Category | Count | Agents |
|----------|-------|--------|
| SW Engineer / Language | 6 | lang-golang-expert, lang-python-expert, lang-rust-expert, lang-kotlin-expert, lang-typescript-expert, lang-java-expert |
| SW Engineer / Backend | 6 | be-fastapi-expert, be-springboot-expert, be-go-backend-expert, be-express-expert, be-nestjs-expert, be-django-expert |
| SW Engineer / Frontend | 5 | fe-vercel-agent, fe-vuejs-agent, fe-svelte-agent, fe-flutter-agent, fe-design-expert |
| SW Engineer / Tooling | 4 | tool-npm-expert, tool-optimizer, tool-bun-expert, slack-cli-expert |
| Data Engineering | 6 | de-airflow-expert, de-dbt-expert, de-spark-expert, de-kafka-expert, de-snowflake-expert, de-pipeline-expert |
| Database | 4 | db-supabase-expert, db-postgres-expert, db-redis-expert, db-alembic-expert |
| Security | 1 | sec-codeql-expert |
| Architecture | 2 | arch-documenter, arch-speckit-agent |
| Infrastructure | 2 | infra-docker-expert, infra-aws-expert |
| QA | 3 | qa-planner, qa-writer, qa-engineer |
| Manager | 6 | mgr-creator, mgr-updater, mgr-supplier, mgr-gitnerd, mgr-sauron, mgr-claude-code-bible |
| System | 4 | sys-memory-keeper, sys-naggy, wiki-curator, tracker-checkpoint |
| **Total** | **49** | |

Each agent is defined in `.claude/agents/{name}.md` with YAML frontmatter specifying model, tools, skills, memory scope, and optional features (soul identity, isolation mode).

### 3.3 Skill Catalog (96 skills)

**Routing skills (4)**

| Skill | Routes To |
|-------|-----------|
| secretary-routing | mgr-* and sys-* agents |
| dev-lead-routing | lang-*, be-*, fe-*, tool-*, db-*, arch-*, infra-* agents |
| de-lead-routing | de-* agents |
| qa-lead-routing | qa-* agents |

**Orchestration skills (3)**

deep-plan, professor-triage, roundtable-debate

The routing skills do not use `context: fork`: a fork does not see the conversation, and it may not delegate (R010). At most 12 skills may use it (R006); `.github/scripts/verify-fork-list.sh` lists those that do. Since v2.0.52 no skill uses it.

**Best-practices skills (20)**

go-best-practices, go-backend-best-practices, python-best-practices, rust-best-practices, typescript-best-practices, java-best-practices, web-design-guidelines, fastapi-best-practices, springboot-best-practices, django-best-practices, flutter-best-practices, docker-best-practices, aws-best-practices, supabase-postgres-best-practices, kafka-best-practices, dbt-best-practices, spark-best-practices, snowflake-best-practices, airflow-best-practices, alembic-best-practices

**Slash command / user-invocable skills (41)**

analysis, create-agent, update-docs, update-external, audit-agents, fix-refs, dev-review, dev-refactor, monitoring-setup, npm-publish, npm-version, npm-audit, optimize-analyze, optimize-bundle, research, sauron-watch, structured-dev-cycle, omcustom-release-notes, omcustom-takeover, skill-extractor, lists, status, adversarial-review, ambiguity-gate, scout, release-plan, deep-verify, omcustom-improve-report, omcustom-feedback, omcustom-web, fsd, sdd-dev, sdd, goal, idea, homework, profile, pipeline, wiki, wiki-rag, token-efficiency-audit

**System / internal skills (17)**

intent-detection, stuck-recovery, result-aggregation, claude-code-bible, cve-triage, skills-sh-search, evaluator-optimizer, systematic-debugging, adaptive-harness, agent-eval-framework, claude-native, crg-integration, omcustom-auto-improve, semble-integration, hada-scout, herdr-delegate, post-release-followup

**Design & product skills (6)**

design-shotgun, archify-integration, stack-diagram-integration, impeccable-design, product-strategy, grill-with-docs

**Moved names (5)**

help, optimize-report, harness-eval, instinct-extractor, sec-agentshield-wrapper

These are short notices that name the new command. v2.0.52 merged or removed 24 skills; `docs/reference/skills.md` lists each old name with the place of its function now. 19 skills have `scope: package` (14 tools and these 5 notices): they are not installed into projects that do not already have them.

### 3.4 Guide Library (56 topics)

| Category | Guides |
|----------|--------|
| Internal | claude-code, git-worktree-workflow, worktree-lifecycle, skill-bundle-design, agents-md-quality, hook-data-flow, multi-model-routing |
| Language | golang, python, rust, kotlin, typescript, java |
| Frontend | flutter, web-design |
| Backend | fastapi, springboot, go-backend, django-best-practices |
| Infrastructure | docker, aws |
| Data Engineering | airflow, dbt, kafka, spark, snowflake, iceberg |
| Database | supabase-postgres, postgres, redis, alembic, drizzle-orm |
| Design | impeccable-design |
| Writing | elements-of-style |
| Communication | slack-cli |
| Token Optimization | cc-token-saver |
| Web Scraping | web-scraping |
| Workflow / Harness | deep-plan, professor-triage, multi-agent-debate-patterns, multi-provider-exec, compound-ai-workflow, middleware-patterns, harness-engineering, agent-eval, git-safety |

The table lists selected guides by category; `guides/` holds 56 directories (measured).

### 3.5 Hook System

The hook system provides cross-cutting concerns across all agent operations. Hooks are advisory-first by design (R021): most PostToolUse/PreToolUse hooks warn or record state but never block; a small set (stage-blocker, rule-deletion-guard) hard-blocks via `exit 2`. The dev-server tmux hook is advisory only (always exit 0). Matching hooks of one event run in parallel, so no order between them is guaranteed, and text a hook writes to stderr before exiting 0 is seen neither by the user nor by the model.

**Source → build artifact**: `.claude/hooks/hooks.json` is a **source file** — Claude Code does not load it directly. The actual load path is the `hooks` block inside `.claude/settings.json` (+ `.claude/settings.local.json`, + `templates/` mirrors), compiled from `hooks.json` by `src/core/hooks-settings.ts` and merged in during `omcustom init` via `installer.ts`. Editing `hooks.json` alone does not change runtime behavior until the settings files are regenerated — this source/build split was discovered and fixed in v1.1.53 after `hooks.json` had silently gone unloaded for prior releases. Of the 36 hook scripts, 35 are registered and one is a helper (`omcustom-state-dir.sh`). Including two inline commands and repeated uses of scripts, there are 41 registrations in 38 matcher groups across 9 events.

**Anchored command form and sync**: Hook commands use `bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/<path>"` because hooks run in the session cwd (measured with a `claude -p` probe on CC 2.1.288), so a cwd-relative path breaks when the cwd is not the project root. Claude Code injects `CLAUDE_PROJECT_DIR` into hook processes, and `:-.` keeps the old behavior if it is unset. Flow: `.claude/hooks/hooks.json` (source of truth) → generated `.claude/settings.json` (+ `templates/`) via `bun run sync:hooks` (`scripts/sync-hooks-settings.ts`, logic in `src/core/hooks-settings-sync.ts`); `bun run build` ends with this step, and `tests/unit/core/hooks-wiring.test.ts` guards against drift. In installed projects, `omcustom update` (full update or hooks component) rewrites old relative hook commands in `.claude/settings.local.json` (`src/core/hook-command-migration.ts`); the migration is rewrite-only and leaves custom hooks untouched. After it, `update` registers in `.claude/settings.local.json` the hooks of `hooks.json` that neither project settings file registers, and `omcustom doctor` reports them and repairs them with `--fix` (`src/core/hook-registration.ts`); `update`, `init` and `doctor --fix` also remove hooks that omcustom retired and replace hooks that an older version registered, only where they are unmodified (the session cost cap hook is always removed); hooks you edited and your own hooks stay, and the output names every change. A hook whose script is missing is not registered; the command names the script. With `preferences.autoRegisterHooks: false` in `.omcustomrc.json` nothing is registered or replaced; retired hooks without a successor are still removed. Accepted behavior change: subagents spawned with `isolation: worktree` run the main checkout's hook scripts (`CLAUDE_PROJECT_DIR` = main checkout, cwd = worktree).

| Event | Scripts / Handlers | Purpose |
|-------|--------------------|---------|
| SessionStart | omcustom-auto-update.sh, session-env-check.sh, session-autofix.sh, plugin-cache-check.sh, claude-md-reinject.sh (matcher `compact`) | Check for oh-my-customcode updates (without a terminal to ask on, a new version is shown on the user's screen through `systemMessage`, once per version); record the Agent Teams state, show one message on screen when Claude Code is older than the minimum version, and report a refused state directory to the model; detect previous-session issues (uncommitted changes, template sync, counts, wiki staleness); show plugins with missing dependencies on the user's screen through `systemMessage`, once per session; on compact re-entry, emit the task-state restore note and a herdr delegation note (CLAUDE.md itself only with `OMCUSTOM_CLAUDEMD_REINJECT=1` or `on`). session-env-check.sh and session-autofix.sh do not run on the compact re-entry (matchers `startup\|resume\|clear\|fork` and `startup\|resume\|clear`, respectively) |
| PreToolUse (Write/Edit) | stage-blocker.sh | Block writes outside implement stage |
| PreToolUse (Edit/Write) | strategic-compact-advisor.sh | StrategicCompact counter: advisory (exits 0; its only explicit exit) manual-compaction reminder at logical intervals, given to the model as one stdout JSON line (`hookSpecificOutput.additionalContext`) with no stdin passthrough and no stderr reminder (#2053); counter state read and written through the omcustom-state-io helper block |
| PreToolUse (Bash dev server) | inline script | Advisory (always exit 0): additionalContext when a foreground dev server starts outside tmux/background |
| PreToolUse (Bash) | bash-cd-advisor.sh | Advisory (never blocks): additionalContext when a Bash command contains a top-level persistent `cd` |
| PreToolUse (Edit) | content-hash-validator.sh | Advisory staleness warning via content hash (delivered as additionalContext) |
| PreToolUse (Write/Edit/Bash) | schema-validator.sh | Schema-based tool input validation (advisory, delivered as additionalContext) |
| PreToolUse (Agent/Task) | git-delegation-guard.sh, agent-teams-advisor.sh, herdr-idle-advisor.sh, herdr-finished-children-advisor.sh | R010 git-delegation advisory, R018 advisory, idle-herdr-agent advisory (advisories delivered as additionalContext; herdr-idle-advisor.sh only acts inside herdr, is throttled, and is off with `OMCUSTOM_HERDR_ORCHESTRATION=off`; herdr-finished-children-advisor.sh only acts inside herdr before a commit/push delegation to mgr-gitnerd, names this session's finished herdr children that are still open, and has the same off switch) |
| PostToolUse (Edit) | post-edit-checks.sh | In this order: format (prettier, gofmt, ruff; only when the tool is on PATH and the file's project uses it; the formatter works on stdin and stdout, and the file is replaced atomically only after a successful run on unchanged content), store the content hash, check types (tsc errors of the edited file only, at most 10 lines; ty). Own time limit 45 s, registration 60 s; findings reach the model as additionalContext (always exit 0) |
| PostToolUse (Read/Write) | content-hash-validator.sh | Store/refresh content hashes for staleness detection (after an Edit, post-edit-checks.sh calls it) |
| PostToolUse (Bash/Read/Grep) | secret-filter.sh | Detect potential secrets in output (advisory: tells the model the kind, field and line number, never the value; does not mask or block) |
| PostToolUse (Edit/Write/Bash/Agent) | audit-log.sh | Append-only audit log for state-changing operations (opt-in: `OMCUSTOM_AUDIT_LOG=1` or `on`) |
| PostToolUse (any tool) | context-budget-advisor.sh, stuck-detector.sh | Ecomode advisory, loop detection |
| SubagentStart | agent-start-recorder.sh | Record the subagent start for the outcome duration |
| PostToolUseFailure | failure-ledger.sh, subagent-failure-advisor.sh (Agent/Task), repeated-failure-advisor.sh (Edit/Write/Bash) | Silent failure telemetry; subagent failure advisory via additionalContext; one hint when the same call failed with the same error 3 times in the last 10 failures |
| SubagentStop | task-outcome-recorder.sh | Record each completion (always outcome=success; no failure signal on this event) |
| UserPromptSubmit and PostToolUse | r007-r008-drift-advisor.sh | Advise the main conversation about R007/R008 drift |
| Stop | eval-core-batch-save.sh, session-reflection.sh | Batch evaluation save, session reflection |

#### Observability Hooks (Harness Engineering)

Four hooks form the observability backbone, added as part of the Harness Engineering adoption:

| Hook | Type | Description |
|------|------|-------------|
| audit-log.sh | PostToolUse | Append-only audit trail of all state-changing tool calls (Edit, Write, Bash, Agent). Writes to `${HOME}/.claude/audit.jsonl`. Off by default; on with `OMCUSTOM_AUDIT_LOG=1` (or `on`). |
| secret-filter.sh | PostToolUse | Pattern-based detection of secrets (API keys, tokens, passwords) in Bash/Read/Grep output. Advisory warning only. |
| schema-validator.sh | PreToolUse | Validates tool input structure against expected schemas. Phase 1 advisory mode; findings are delivered as `additionalContext` (stdout JSON), silent when clean. |
| content-hash-validator.sh | Pre+PostToolUse | On PostToolUse Read and Write it stores or refreshes the file's MD5 hash; for Edit, `post-edit-checks.sh` stores it after formatting (so edits made through the Edit/Write tools do not trigger a false warning; hashes are stored as per-path atomic entries in `.claude-content-hashes-${PPID}.d/` in the per-user state directory). On PreToolUse Edit, warns via `additionalContext` only if the file changed with no PostToolUse in between (external change). A file rewritten afterwards (for example by a Bash edit) can still trigger the warning. |

---

## 4. Orchestration Pattern

### 4.1 Singleton Orchestrator (R010)

The main conversation is the **sole orchestrator**. It coordinates via routing skills, the Agent tool and the `herdr-delegate` skill, delegating to subagents and herdr children (agents in herdr terminals). It NEVER writes or edits files directly — all file mutations are delegated to those agents. The only exception: Agent Teams members act as local orchestrators for their own sub-tasks and can spawn sub-agents only when their tool set includes the Agent tool; otherwise they use file channels and orchestrator relay.

<p align="center">
  <img src="assets/diagrams/02-orchestration-flow.png" alt="Orchestration Flow" width="800" />
</p>

### 4.2 Routing Architecture

<p align="center">
  <img src="assets/diagrams/03-routing-architecture.png" alt="Routing Architecture" width="800" />
</p>

### 4.3 Wiki-RAG Enrichment (R019)

When static routing confidence is below 90%, the routing skill looks up `wiki/index.yaml` for relevant agent/skill/guide pages and injects the findings into the spawned agent's prompt as supplementary routing context. Enrichment is advisory only: if `wiki/index.yaml` is missing or the lookup fails or returns nothing, it is skipped silently and routing proceeds unchanged. R019 is Wiki-RAG only: the former ontology-rag layer was removed in v2.0.24. The tracked wiki holds 277 pages (measured with `git ls-files 'wiki/*.md' 'wiki/**/*.md' | wc -l`).

### 4.4 Dynamic Agent Creation

When routing detects no matching specialist:

<p align="center">
  <img src="assets/diagrams/04-dynamic-agent-creation.png" alt="Dynamic Agent Creation" width="800" />
</p>

### 4.5 Intent Detection (R015)

Intent is scored before routing is executed:

| Factor | Weight |
|--------|--------|
| Keywords | 40% |
| File patterns | 30% |
| Action verbs | 20% |
| Context (prior agent, cwd) | 10% |

| Confidence | Action |
|------------|--------|
| >= 90% | Auto-execute, display intent block |
| 70-89% | Request confirmation, show alternatives |
| < 70% | List options for user to choose |

### 4.6 Completion Verification (R020)

Before declaring any task `[Done]`, the orchestrator (or subagent) must verify completion against task-type-specific criteria. This prevents false completion declarations that erode trust and cause downstream failures.

| Task Type | Required Verification |
|-----------|----------------------|
| Release | All issues closed, version bumped, PR merged, GitHub Release created |
| Implementation | Code compiles/passes lint, tests pass, no TODO markers left |
| Documentation | Links valid, counts accurate, cross-references updated |
| Git Operations | Operation succeeded (check exit code), working tree clean |
| Code Review | All findings addressed or explicitly deferred |
| Agent/Skill Creation | Frontmatter valid, referenced skills exist, routing updated |

Complex tasks declare a **Completion Contract** upfront with specific, verifiable criteria, then report evidence for each criterion at completion.

---

## 5. Execution Patterns

### 5.1 Parallel Execution (R009)

Two or more independent tasks MUST run in parallel (default 4 concurrent, hard cap 5). Sequential execution of parallelizable tasks is a rule violation.

```
Agent(task-1):sonnet   ┐
Agent(task-2):sonnet   ├─ Single message — all spawned together
Agent(task-3):haiku    │
Agent(task-4):haiku    ┘
```

Large tasks exceeding 3 minutes MUST be split into parallel sub-tasks. Before spawning 2+ agents, Agent Teams eligibility must be evaluated (see 5.2). Each parallel spawn includes a `[N]` prefix in the Agent `description` parameter for correlation with the Running display (R008).

### 5.2 Agent Teams (R018, conditional)

Active only when BOTH `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` AND the `TeamCreate` tool is present in the tool list — the env var alone is not sufficient evidence, and `SendMessage` presence alone is not evidence either. As of CC v2.1.233+, `TeamCreate` is not registered in the tool list (measured) — Agent Teams is therefore dormant in this runtime, and R009/R010 govern instead. When enabled and criteria are met, use is MANDATORY.

| Criteria | Agent Tool | Agent Teams (MUST) |
|----------|-----------|-------------------|
| 1-2 agents, independent | Yes | |
| 3+ agents | | Yes |
| Review -> fix -> re-review cycle | | Yes |
| Shared state / coordination needed | | Yes |
| Cost-sensitive batch ops | Yes | |

Lifecycle: `TeamCreate -> TaskCreate -> Agent(spawn all members in one message) -> SendMessage -> TaskUpdate -> TeamDelete`

Agent Teams members are peers, not hierarchical subagents. Members can spawn sub-agents via the Agent tool (R010 exception) only when their tool set includes Agent; members without it use file channels and orchestrator relay. When dedicated Glob/Grep tools are absent, read-only Bash (`find`/`git grep`) is used for searching. This enables skills like `/research` and `/deep-plan` to run inside team members that have the Agent tool.

### 5.3 Evaluator-Optimizer Pattern

The evaluator-optimizer skill implements an iterative refinement loop:

```mermaid
flowchart LR
    G[Generator] --> E[Evaluator]
    E -->|Pass| D[Done]
    E -->|Fail + feedback| G
```

The generator produces output, the evaluator scores it against criteria, and failures loop back with specific feedback until quality thresholds are met. This pattern underpins code review cycles, agent creation validation, and research synthesis.

### 5.4 Research Pattern (/research)

10 research teams across 5 domains, executed in 3 batches per R009:

```
Batch 1: T1(Arch-breadth), T2(Arch-depth), T3(Sec-breadth), T4(Sec-depth)
Batch 2: T5(Intg-breadth), T6(Intg-depth), T7(Comp-breadth), T8(Comp-depth)
Batch 3: T9(Innov-breadth), T10(Innov-depth)

Phase 2: Cross-verification (2-5 rounds, opus)
Phase 3: Synthesis (opus) -> ADOPT / ADAPT / AVOID taxonomy
Phase 4: Structured report + GitHub issue
```

When Agent Teams is enabled, research teams run as team members with peer-to-peer messaging for cross-verification, rather than isolated subagents.

### 5.5 Deep Plan Pattern (/deep-plan)

Three-phase planning with research validation:

```
Phase 1: /research on the problem domain
Phase 2: Plan generation informed by research findings
Phase 3: Plan verification against research constraints
```

When Agent Teams is enabled, the deep-plan skill can also run inside a team member. A member without the Agent tool runs the phases itself, and the caller then runs one fresh independent plan review before any implement step.

### 5.6 Structured Development Cycle (/structured-dev-cycle)

Six-stage gated workflow:

```
Plan -> Verify -> Implement -> Verify -> Compound -> Done
```

The stage-blocker hook enforces Write/Edit restrictions outside the implement stage. Each stage transition requires explicit verification.

### 5.7 Reasoning Sandwich (Model Allocation)

A stronger model works before the action and a balanced or lighter one after it: `opus` analyzes and plans, `sonnet` implements, `sonnet` or `haiku` checks the result. The check at the end is always part of it. The pattern fits new features, architecture decisions and security-sensitive changes, not mechanical edits. It is described in the `structured-dev-cycle` skill, "Model allocation"; until v2.0.52 it was a skill of its own, `reasoning-sandwich`.

### 5.8 Pipeline Engine (/omcustom:pipeline)

<p align="center">
  <img src="assets/diagrams/09-workflow-engine.png" alt="Pipeline Engine" width="800" />
</p>

YAML-defined pipeline definitions in the `.claude/skills/pipeline/workflows/` directory. Each pipeline defines sequential steps that invoke skills or actions.

Available pipelines:
- `auto-dev` — Full-auto release pipeline: triage → plan → implement → verify → PR

`/pipeline` reads only this directory. Project-specific overrides are not supported: a pipeline file in another folder, such as `workflows/` in the project root, is ignored.

### 5.9 Professor Triage (/professor-triage)

Analyzes GitHub issues directly against the current codebase. 5-phase workflow:
1. Collect `professor` labeled issues
2. Codebase analysis: search relevant code, assess impact, check if already resolved
3. Cross-analyze: common patterns, duplicates, priority matrix
4. Output: artifact report + mandatory issue comments
5. Act: auto-close resolved/duplicates, add priority labels

### 5.10 Release Plan (/release-plan)

Plans the given issue numbers as one release; without numbers it collects triage-complete issues and groups them by priority and size into release units. Generates structured release plan documents with implementation order and agent suggestions.

### 5.11 Autonomous Mode (R010)

When user signals full-delegation intent ("진행시켜", "알아서 해"), the orchestrator operates in lightweight mode: file write/edit delegation still required, but only confirmation gates are relaxed; all git operations still go to mgr-gitnerd.

---

## 6. Memory Architecture

### 6.1 Native Auto-Memory

Enabled by `memory:` field in agent frontmatter. The system creates a memory directory and injects the first 200 lines of `MEMORY.md` into the agent's system prompt.

| Scope | Location | Git Tracked |
|-------|----------|-------------|
| `user` | `~/.claude/agent-memory/<name>/` | No |
| `project` | `.claude/agent-memory/<name>/` | Yes |
| `local` | `.claude/agent-memory-local/<name>/` | No |

### 6.2 Confidence-Tracked Memory

Memory entries carry confidence annotations to distinguish verified facts from hypotheses:

| Level | Tag | Lifecycle |
|-------|-----|-----------|
| High | `[confidence: high]` | Verified across sessions or confirmed by user |
| Medium | `[confidence: medium]` | Observed in 2+ sessions, not fully verified |
| Low | `[confidence: low]` | Single observation or hypothesis |

Promotion: `low -> medium` (observed again) -> `high` (user-confirmed). Demotion: contradicted by evidence -> demoted or removed.

### 6.3 Temporal Decay

Memory entries have an implicit temporal relevance. The system applies decay heuristics:

| Memory Type | Decay Rate | Rationale |
|-------------|-----------|-----------|
| Architecture decisions | Slow | Stable over months |
| Issue/PR status | Fast | Changes within hours/days |
| Version numbers | Fast | Updates every release |
| Behavioral patterns | Medium | Evolves over weeks |
| Key patterns | Slow | Structural knowledge persists |

Session-end updates by sys-memory-keeper re-evaluate temporal relevance: stale entries (e.g., closed issues still listed as open, outdated version numbers) are pruned or updated. The 200-line MEMORY.md budget enforces natural pruning pressure.

### 6.4 Behavioral Memory

An optional `## Behaviors` section in MEMORY.md tracks user interaction preferences and workflow patterns. Behaviors are user-specific and session-derived, distinct from soul identity defaults (R006). When behaviors conflict with soul defaults, behavioral memory takes precedence.

| Category | Examples |
|----------|---------|
| Communication | Verbosity preference, language, format |
| Workflow | Tool preferences, review habits, branching patterns |
| Domain priority | Security-first, performance-first, simplicity-first |

### 6.5 User Model

Introduced in v0.73.0. sys-memory-keeper maintains a structured `## User Model` section in MEMORY.md that tracks:

| Dimension | Tracked Data |
|-----------|-------------|
| Correction patterns | Recurring corrections the user makes to agent behavior |
| Skill preferences | Skills the user frequently invokes or explicitly prefers |
| Expertise profile | Domains where the user has demonstrated deep knowledge |

This structured model enables agents to anticipate user preferences rather than requiring repeated corrections across sessions. sys-memory-keeper updates the User Model at session end alongside the standard behavioral memory update.

### 6.6 MCP Memory (Supplementary) — Superseded

> **Contradicted by current source (R011, `.claude/rules/SHOULD-memory-integration.md`)**: as of #1253 (v0.157.0), this project uses **native auto-memory ONLY**. claude-mem and agentmemory MCP backends were **permanently removed** — the `memory-recall`, `memory-save`, and `memory-management` skills were deleted, and the tracked `.mcp.json` registers one server, `eraser`, and neither of them. R011 explicitly states: *"claude-mem and agentmemory MCP are NOT used in this project."* The `memory-mcp-server` package and its memory adapter description below predate that removal and are retained here as historical record — do not treat this section as current guidance. See §6.1 (Native Auto-Memory) for the current, sole memory mechanism.

MCP tools are orchestrator-scoped — subagents cannot access them.

| System | Tool | Use Case |
|--------|------|----------|
| memory-mcp-server | `memory.query`, `memory.get`, `memory.list_sources`, `memory.stats` (4 tools) | Unified memory access across adapters (v0.123.0+; pre-#1253) |

`packages/memory-mcp-server/` is still tracked in the repository and exposes a unified MCP interface over the memory unification layer, but it is not registered in `.mcp.json` (which lists only `eraser`).

### 6.7 Session-End Flow

<p align="center">
  <img src="assets/diagrams/07-session-end-memory.png" alt="Session-End Memory Flow" width="800" />
</p>

MCP saves are non-blocking — failure does not prevent session end.

### 6.8 Agent Metrics and Skill Effectiveness Tracking

<p align="center">
  <img src="assets/diagrams/10-feedback-loop.png" alt="Feedback Analysis Loop" width="800" />
</p>

The task-outcome-recorder hook (wired to SubagentStop only) records each subagent completion per agent type. SubagentStop carries no failure signal and no model, so every entry is outcome=success with model "inherit". Among the hooks, the ledger is read by `eval-core-batch-save.sh`, which reads it through eval-core (`parseOutcomeFile` in `packages/eval-core/src/collect/outcome-parser.ts`, run via `eval-core collect --ppid`), so eval-core is that hook's read path, not a separate reader. Outside the hooks it is also read, among other readers, by the skill-extractor skill, by the sys-memory-keeper agent at session end and by the serve Web UI (`analytics.ts` and `eval-reader.ts` in `packages/serve/src/lib/server/`, reading all `.claude-task-outcomes-*` files in the per-user state directory). Notes on the ledger follow:

**Model Escalation**: since v2.0.51 no hook advises it. `model-escalation-advisor.sh` was removed: the recorder only writes outcome=success, so its failure-based path could not be reached (recording failure rows into this ledger was evaluated and not adopted, #1912). Whether to respawn at a higher model is the orchestrator's decision; the criteria are in the `stuck-recovery` skill, "Moving an agent to a higher model".

**Skill Effectiveness**: Each ledger row carries a `skill` field extracted from the description text (or the last assistant message); the field is an empty string when no skill pattern matches. Rows also carry `pattern_used`, `description`, `error_summary` and `duration_seconds`, followed by `session_id` and `cwd` appended last (empty strings when the hook input has none); `eval-core collect --ppid` uses these two fields to derive sessions and projects. Under the current SubagentStop wiring every row is outcome=success (the recorder keeps a failure branch, but it needs `is_error`, which SubagentStop never carries), so a per-skill success rate is 100% by construction and cannot rank skill combinations; the ledger holds no per-skill failure data. This data accumulates in PPID-scoped temp files (`.claude-task-outcomes-$PPID` in the per-user state directory) during a session.

<p align="center">
  <img src="assets/diagrams/08-metrics-observability.png" alt="Metrics and Observability" width="800" />
</p>

---

## 7. CI/CD Pipeline

<p align="center">
  <img src="assets/diagrams/06-cicd-pipeline.png" alt="CI/CD Pipeline" width="800" />
</p>

### 7.1 Quality Gates

| Gate | Tool / Script | Threshold |
|------|---------------|-----------|
| Code coverage | bun test --coverage --parallel | 98% |
| Version sync | manifest.json <-> package.json | Exact match |
| Docs validation | validate-docs.ts | README count consistency |
| Sauron verification | mgr-sauron (R017) | All 5+3 rounds pass |
| TypeScript | tsc --noEmit | Zero errors |
| Lint | biome check | Zero errors |
| Dependency audit | `bun audit` (security-audit.yml) | Fails on high or critical vulnerabilities |

### 7.2 CI Jobs

| Job | Workflow | Purpose |
|-----|----------|---------|
| Lint | ci.yml | biome check on source files |
| Test coverage | ci.yml | Runs every test file that is not in `.github/tests-without-coverage.txt`, with coverage |
| Test without coverage | ci.yml | Runs the files in `.github/tests-without-coverage.txt` |
| Test | ci.yml | Required check: passes only when both test jobs ran and passed, with coverage of at least 98% |
| Version Sync | ci.yml | manifest.json matches package.json (+ lockfile 3-way check) |
| Template Sync | ci.yml | Verify template files match source, skill script file parity |
| Dependency Security Audit | security-audit.yml | Automated vulnerability scanning (`bun audit`, fails on high or critical) |
| Wiki Sync | wiki-sync.yml | Checks for missing/stale wiki pages on PR (R022) |
| Docs Sync | docs-sync.yml | Doc drift checks (validate-docs.ts programmatic mode) |
| Issue Triage Dispatch | triage-dispatch.yml | Idempotent label/comment automation on `issues` events |
| CC Release Monitor | cc-release-monitor.yml | Auto-creates Claude Code version-tracking issues (repo-internal cron; replaced an external Airflow DAG in v0.156.0) |
| Reinstall Kill Points | reinstall-kill-all.yml | Weekly and on manual start: stops a re-install at every file operation (not a required check) |
| Deploy Test | deploy-test.yml | Verdaccio-backed publish smoke test |
| Auto Tag | auto-tag.yml | Extracts version from `package.json` and tags the merge commit when a `release/*` PR merges to `develop`; also handles milestone auto-close |
| Release | release.yml | Publishes to npm and creates the GitHub Release once `auto-tag.yml` has tagged the merge commit |
| Daily Report | reusable-daily-report.yml | Scheduled issue/PR reporting |

**Release chain**: a `release/*` branch is opened → PR merges to `develop` → `auto-tag.yml` tags the merge commit → `release.yml` runs `npm publish` + creates the GitHub Release. This chain, plus `/homework` retrospectives, is what `/omcustom:fsd` (the FSD loop, v0.179.0+) drives repeatedly: `/goal "모든 이슈가 처리될 때까지" /loop "/pipeline auto-dev -> /homework"` — repeating `/pipeline auto-dev` (triage → plan → implement → verify → PR) followed by `/homework` (session retrospective) until no eligible issues remain.

---

## 8. Distribution Model

### 8.1 npm Package

```
Package: oh-my-customcode
CLI:     omcustom
Registry: registry.npmjs.org (public)

Exports:
  dist/         — compiled CLI + library
  templates/    — .claude/ directory structure for target projects
```

Runtime deps: @clack/prompts, @inquirer/prompts, commander, i18next, yaml. Build/runtime: bun. Node >= 22.13.0 required.

npm publish is triggered only by the CI/CD pipeline on `release/*` branches — never run locally. Release workflow: create `release/*` branch + GitHub Release tag, CI handles the rest.

Version tagging is automated via `auto-tag.yml`: when a `release/*` PR is merged to `develop`, the workflow extracts the version from `package.json` and creates an annotated tag on the merge commit. `.npmrc` contains `git-tag-version=false` to prevent `npm version` from creating conflicting local tags.

### 8.2 Template System

`templates/` mirrors `.claude/` so that `omcustom` can scaffold agent systems into any project. `manifest.json` declares counts of agents, skills, hooks, contexts, and guides; CI enforces these counts match the filesystem. `templates/.claude/contexts/` ships 5 context `.md` files. The `templates/.claude/hooks/` directory contains `hooks.json` plus a `scripts/` subdirectory — validators must use `.endsWith('.json')` filtering to count hooks correctly.

### 8.3 Packages

Three workspace packages are tracked in git: `eval-core`, `memory-mcp-server` and `serve`. (Directories such as `packages/eval-web` may exist in a local checkout but have no tracked files.)

`packages/eval-core/` is a standalone SQLite-backed evaluation package introduced in v0.38.0. It imports the hook outcome ledger (`eval-core collect --ppid`), deriving sessions and projects from the ledger records' `session_id` and `cwd` fields, with dedup on reruns, for measuring agent performance outside the main harness runtime. The former `.omx` (oh-my-codex) session/turn input and per-turn counts were removed. `serve` reads eval-core's database at `~/.omcustom/eval.db` and resolves the project root from `OMCUSTOM_PROJECT_ROOT` (the old `OMX_PROJECT_ROOT` name is not supported).

```
packages/eval-core/
  src/db/       — SQLite schema + migrations
  src/collect/  — outcome-ledger importer (sessions and projects derived from ledger records)
  src/query/    — aggregation and reporting queries
```

`packages/memory-mcp-server/` (v0.123.0) is a standalone MCP server wrapping `MemoryService` from eval-core. Exposes 4 MCP tools: `memory.query`, `memory.get`, `memory.list_sources`, `memory.stats`.

```
packages/memory-mcp-server/
  src/index.ts   — package entry
  src/server.ts  — MCP server (tool schemas + request handlers)
  src/tools.ts   — handlers for the 4 tools
```

### 8.7 Skill Profiles

The `/profile` skill (not an `omcustom` CLI subcommand) loads a pre-defined plugin set to reduce per-spawn skill enumeration overhead. Four profiles are tracked in `.claude/profiles/`:

| Profile | Purpose |
|---------|---------|
| `web-app` | Web application development (frontend + auth + deploy) |
| `data-eng` | Data engineering sessions (Airflow, Spark, Kafka, Snowflake, dbt) |
| `harness-dev` | oh-my-customcode harness development (agent/skill/rule authoring) |
| `minimal` | Minimal plugin set for low-overhead sessions |

Usage: `/profile list`, `/profile current`, `/profile load <name>`, `/profile reset`. Loading a profile edits `enabledPlugins` in `~/.claude/settings.json` and writes the marker `.claude/profiles/.active`; a session restart is required for the change to apply.

### 8.4 Init Wizard

The interactive setup flow at `src/cli/wizard.ts` guides first-time users through project initialization: selecting target language/framework, installing relevant agents and skills, and writing `.claude/` configuration. Invoked via `omcustom init`.

### 8.5 Takeover Pattern

The omcustom-takeover skill enables reverse compilation: analyzing an existing codebase and generating structured agent/skill specs from observed patterns. This is the primary onboarding mechanism for new projects that already have code but lack agent harness configuration.

### 8.6 Built-in Web UI (packages/serve/)

`packages/serve/` is a SvelteKit application providing a dashboard for inspecting agents, skills, guides, rules, and evaluations. Features include:
- Dashboard with analytics (session counts, success rates, top agents/skills)
- Project overview with resource counts
- Evaluations page with session summaries from eval-core SQLite
- Project selection via `?project=X` query parameter
- **Dependency graph** (`/graph`): D3.js force-directed interactive visualization of agent→skill→guide relationships with zoom, pan, drag, search, and type filters
- **Graph accessibility**: WCAG-compliant keyboard navigation (circular arrows, Enter/Space activation), aria-live announcements, skip link, focus-visible styling, prefers-reduced-motion support
- **Playwright E2E tests**: 11 accessibility tests with axe-core audit, `.pw.ts` extension for bun test isolation

---

## 9. Claude Code Compatibility

| Feature | < v2.1.63 | >= v2.1.63 | oh-my-customcode |
|---------|-----------|-----------|------------------|
| Subagent tool name | Task | Agent | Dual support (Agent/Task) |
| subagent_type field | Yes | Yes (unchanged) | Yes |
| Hook matcher | `Task` | `Agent` | `Task\|Agent` in settings; `tool == "Task" \|\| tool == "Agent"` is only the source form in `hooks.json`, converted by `bun run sync:hooks` |
| SubagentStart event | No | Yes | Yes (v0.23.0+) |
| SubagentStop event | No | Yes | Yes (v0.23.0+) |
| Agent Teams | No | Yes (experimental) | Yes, enforced by R018 when enabled |
| Agent isolation/background | No | Yes | Yes (frontmatter: `isolation: worktree`, the only documented value, and `background`) |
| Agent maxTurns | No | Yes | Yes (frontmatter: maxTurns) |
| Agent hooks | No | Yes | Yes (frontmatter: hooks) |
| Agent permissionMode | No | Yes | Yes (frontmatter: permissionMode) — applies only when the parent is in `default` or `dontAsk`; cannot raise to `bypassPermissions` |
| PostCompact hook event | No | Yes (v2.1.72+) | Not wired since v2.0.51 (the prompt hook did not run on this event; Claude Code itself reloads CLAUDE.md and the always-loaded rules) |
| Skill effort frontmatter | No | Yes (v2.1.80+) | Yes (R006 documented) |
| Statusline rate_limits | No | Yes (v2.1.80+) | Yes (statusline.sh, R012) |
| source: 'settings' plugins | No | Yes (v2.1.80+) | Not adopted |
| --bare flag (skip hooks/skills/memory) | No | Yes (v2.1.81+) | Documented: harness fully disabled in bare mode (opt-in, zero impact on normal usage) |
| --channels permission relay | No | Yes (v2.1.81+) | Compatible — no changes required (opt-in UX feature) |
| CwdChanged/FileChanged hook events | No | Yes (v2.1.83+) | Documented in R006; no omcustom hook is wired to them since v2.0.51 |
| managed-settings.d/ drop-in directory | No | Yes (v2.1.83+) | Yes (R006 documented) |
| Conditional hook `if` field | No | Yes (v2.1.85+) | Yes (R006 documented, permission rule syntax) |
| `defer` PreToolUse return | No | Yes (v2.1.89+) | Yes (R006 documented) — human-in-the-loop hook approval |
| `PermissionDenied` hook retry | No | Yes (v2.1.89+) | Yes (R006 documented) — `{retry: true}` response |
| `/powerup` interactive lessons | No | Yes (v2.1.90+) | Compatible — no changes required (opt-in UX feature) |
| `disableSkillShellExecution` | No | Yes (v2.1.91+) | Yes (R006 documented) — shell hardening option |
| MCP result size override 500K | No | Yes (v2.1.91+) | Compatible — MCP tools benefit from larger payloads |
| `forceRemoteSettingsRefresh` | No | Yes (v2.1.92+) | Compatible — enterprise policy setting |
| Effort default medium→high | No | Yes (v2.1.94+) | Yes (R006 documented) — agents use explicit effort field |
| `keep-coding-instructions` | No | Yes (v2.1.94+) | Yes — output style frontmatter field, not a skill field (R006); set in `.claude/output-styles/korean-engineer.md` |
| Plugin skill name from frontmatter | No | Yes (v2.1.94+) | Already compatible — omcustom uses `name:` frontmatter |
| `refreshInterval` statusline setting | No | Yes (v2.1.97+) | Yes (R012 documented) — auto-refresh interval for status line command |
| Bash tool permission hardening | No | Yes (v2.1.97+) | Compatible — security improvements, no action required |
| Monitor tool for background scripts | No | Yes (v2.1.98+) | Yes (R006 documented) — streaming events from background processes |
| Subprocess sandboxing (PID namespace) | No | Yes (v2.1.98+) | Yes (R006 documented) — `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`, `CLAUDE_CODE_SCRIPT_CAPS` |
| Settings resilience (unknown hook events) | No | Yes (v2.1.101+) | Yes (R006 documented) — unrecognized hook event names no longer break settings.json |
| `/team-onboarding` command | No | Yes (v2.1.101+) | Compatible — opt-in UX feature, no changes required |
| EnterWorktree `path` parameter | No | Yes (v2.1.105+) | Compatible — switch into existing worktree |
| PreCompact hook block support | No | Yes (v2.1.105+) | Yes (R006 documented) — exit 2 / `{"decision":"block"}` |
| Plugin `monitors` manifest key | No | Yes (v2.1.105+) | Yes (R006 documented) — background monitors at session start |
| Skill description cap 250→1,536 chars | No | Yes (v2.1.105+) | Yes (R006 documented) — longer skill descriptions supported |
| `ENABLE_PROMPT_CACHING_1H` env var | No | Yes (v2.1.108+) | Compatible — opt-in prompt cache TTL control |
| Skill tool built-in command discovery | No | Yes (v2.1.108+) | Compatible — model can invoke `/init`, `/review`, `/security-review` via Skill tool |
| `/recap` session context feature | No | Yes (v2.1.108+) | Compatible — opt-in session recap |
| `/undo` alias for `/rewind` | No | Yes (v2.1.108+) | Compatible — command alias, no changes required |
| `/tui` command + `tui` setting | No | Yes (v2.1.110+) | Compatible — opt-in fullscreen rendering |
| PushNotification tool | No | Yes (v2.1.110+) | Yes (R002 documented) — mobile push via Remote Control |
| `autoScrollEnabled` config | No | Yes (v2.1.110+) | Compatible — opt-in fullscreen scroll setting |
| `TRACEPARENT`/`TRACESTATE` env vars | No | Yes (v2.1.110+) | Compatible — opt-in distributed trace linking |
| Bash tool max timeout enforcement | No | Yes (v2.1.110+) | Compatible — enforces documented max timeout |
| Write tool IDE diff feedback | No | Yes (v2.1.110+) | Compatible — informs model when user edits proposed content |
| `--resume`/`--continue` scheduled task resurrection | No | Yes (v2.1.110+) | Compatible — resurrects unexpired scheduled tasks |
| `/focus` command | No | Yes (v2.1.110+) | Compatible — focus view separated from Ctrl+O |
| `xhigh` effort level | No | Yes (v2.1.111+) | Yes (R006 documented) — Opus 4.7 only at introduction; now available levels depend on the model, and an unsupported level falls back to the highest supported level at or below it |
| `/effort` interactive slider | No | Yes (v2.1.111+) | Compatible — arrow-key navigation when called without arguments |
| Auto mode without `--enable-auto-mode` | No | Yes (v2.1.111+) | Compatible — auto mode available by default for Max subscribers |
| PowerShell tool | No | Yes (v2.1.111+) | Yes (R002 documented) — progressive rollout, `CLAUDE_CODE_USE_POWERSHELL_TOOL` env var |
| Read-only bash glob no permission prompt | No | Yes (v2.1.111+) | Compatible — `ls *.ts` and `cd <dir> &&` prefixed commands skip permission prompt |
| `/less-permission-prompts` built-in skill | No | Yes (v2.1.111+) | Compatible — scans transcripts for common read-only tool calls |
| `/ultrareview` parallel code review | No | Yes (v2.1.111+) | Compatible — cloud-based multi-agent analysis and critique |
| `/skills` token count sorting | No | Yes (v2.1.111+) | Compatible — press `t` to sort skills by estimated token count |
| `OTEL_LOG_RAW_API_BODIES` env var | No | Yes (v2.1.111+) | Compatible — full API request/response body logging |
| Plan files named after prompt | No | Yes (v2.1.111+) | Compatible — plan files use prompt-derived names instead of random words |
| Plugin error handling improvements | No | Yes (v2.1.111+) | Compatible — dependency conflict errors, stale version recovery, install recovery |
| Opus 4.7 auto mode fix | No | Yes (v2.1.112+) | Compatible — hotfix for "claude-opus-4-7 is temporarily unavailable" |
| sandbox.network.deniedDomains | No | Yes (v2.1.113+) | Compatible — domain blocking within allowedDomains wildcards |
| Subagent 10-min stall timeout | No | Yes (v2.1.113+) | Compatible — mid-stream stall detection with auto-fail |
| Bash `find -exec`/`-delete` deny | No | Yes (v2.1.113+) | Compatible — no longer auto-approved under `Bash(find:*)` allow rules |
| Bash deny exec wrapper matching | No | Yes (v2.1.113+) | Compatible — deny rules match `env`/`sudo`/`watch`/`ionice`/`setsid` wrappers |
| Native binary spawning | No | Yes (v2.1.113+) | Compatible — per-platform optional dependency replaces bundled JavaScript |
| `/loop` Esc cancel | No | Yes (v2.1.113+) | Compatible — Esc now cancels pending wakeups |

Tested and compatible with Claude Code v2.1.72 through v2.1.114+ (rule-level version-note coverage now extends through v2.1.276 — see `.claude/rules/*.md` inline `> **v2.1.NNN+**:` notes; older notes below the retention baseline are retired to HTML comments per R016 Rule Clause Retirement).

Key current-baseline facts (measured at v1.1.74 / CC v2.1.277; the installed Claude Code CLI is now 2.1.346 and these rows were not re-measured against it):

| Fact | Detail |
|------|--------|
| Rule version-note retention baseline | v2.1.230 — notes below this line are candidates for HTML-comment retirement (R016) unless still cited by a newer note or describing current behavior |
| Agent Teams (R018) | **Dormant** — `TeamCreate`/`TeamDelete` are absent from the tool list on current models (measured since CC v2.1.233); R009/R010 govern instead until `TeamCreate` reappears |
| Todo/Task tools | `TodoWrite`, `TaskCreate/Get/List/Update` absent by default on Opus 4.8/Sonnet 5/Fable 5/Mythos 5+ (CC v2.1.233+); restorable via `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`. `TaskStop`/`SendMessage` remain available; `TaskOutput` was removed in v2.1.277+ (read background task output with Read) |
| Project/local-scope `permissions.defaultMode` | Since CC v2.1.257+, the value `bypassPermissions` is ignored in project and local scope, like `"auto"` (per the 2.1.257 CHANGELOG; the `"auto"` part is taken from the CHANGELOG, not measured in this repository), while measured other values such as `default` or `acceptEdits` still apply; `bypassPermissions` is granted only by user/managed-scope settings or launch flags (`--permission-mode`, `--dangerously-skip-permissions`). Precedence details: R010 "Universal bypassPermissions"; per-call `mode: "bypassPermissions"` on Agent tool calls has been a no-op since v2.1.212 (subagents inherit the parent session's mode) |
| Agent tool `model` parameter | Active spawn-time override (Tier 3; observed on CC v2.1.289) — accepts only `sonnet`/`opus`/`haiku`/`fable`; takes precedence over the agent's frontmatter `model` and the configured default subagent model; if omitted, the frontmatter `model` applies, else the default (inherits the parent unless a default subagent model is configured); ignored for `subagent_type: "fork"` (forks always inherit the parent model) |

---

## 10. Context Budget

| Item | Count |
|------|-------|
| Rules (23 files) | 23 total (MUST 14 / SHOULD 8 / MAY 1) |
| Always loaded at session start | 14 (R000–R005, R007–R011, R013, R015, R020) |
| Conditional (`paths:` frontmatter, loaded when a matching file is read or written) | 9 (R006, R012, R016, R017, R018, R019, R021, R022, R023) |

The earlier per-file token estimates (~5K for CLAUDE.md, ~28K for rules) were not re-measured and have been removed. Skills and guides are loaded on-demand when invoked — not pre-loaded. The `context: fork` designation (cap 12) runs a self-contained skill in an isolated context, preventing its execution from consuming the main conversation's context; since v2.0.52 no skill uses it. Routing skills run in the main conversation.

**Ecomode (R013)** auto-activates based on task type and context usage:

| Task Type | Context Trigger |
|-----------|----------------|
| Research (/research, 10-team) | 40% |
| Implementation (code generation) | 50% |
| Review (code review, audit) | 60% |
| Management (git, deploy, CI) | 70% |
| General (default) | 80% |

The `context-budget-advisor.sh` PostToolUse hook counts tool calls and speaks only when the limit of the task type is reached (exit 2, once per session). There is no session cost cap: the status line shows the accumulated cost and nothing acts on it.

---

## 11. Glossary

| Term | Definition |
|------|-----------|
| Orchestrator | The main Claude Code conversation; the sole coordinator. Never writes files. |
| Subagent | An isolated agent instance spawned by the orchestrator via the Agent tool. |
| Routing skill | A skill that maps user intent to the correct specialist agent. It runs in the main conversation, without `context: fork`. |
| Agent Teams | Claude Code experimental feature (R018) enabling peer-to-peer agent messaging via TeamCreate/SendMessage. |
| Hook | A script bound to a Claude Code lifecycle event (PreToolUse, PostToolUse, etc.) in hooks.json. |
| Native auto-memory | The `memory:` frontmatter field that injects MEMORY.md into an agent's context each session. |
| Dynamic creation | The fallback pattern where mgr-creator auto-builds a new specialist when no existing agent matches. |
| Ecomode | Compact output mode that activates automatically when context usage exceeds task-type thresholds. |
| context: fork | A SKILL.md frontmatter flag that runs the skill in an isolated context that does not see the conversation — meant for self-contained skills, not for skills that route or delegate (cap 12). |
| R017 (Sauron) | The 5-round manager + 3-round deep-review verification cycle required before every push, whatever it changes. |
| Compilation metaphor | The conceptual framework treating skill/rule authoring as source code that compiles into agent behavior. |
| Takeover | Reverse compilation — analyzing existing code to generate structured agent/skill specs. |
| Completion contract | An upfront declaration of verifiable criteria that must be satisfied before declaring a task done (R020). |
| Temporal decay | Memory heuristic where entries lose relevance over time; fast-changing data (issues, versions) decays faster than structural knowledge. |
| Soul identity | Optional per-agent personality layer (`.claude/agents/souls/{name}.soul.md`) that separates communication style from capabilities. |
| Harness Engineering | The three-pillar framework (Context Engineering, Architectural Constraints, Entropy Management) underlying the agent harness design. |
| Advisory hook | A hook that warns or suggests but never blocks execution — the dominant hook pattern in oh-my-customcode. |
| Skill effectiveness | The correlation of skill combinations with task outcomes to identify high-success-rate patterns. |
| Model escalation | Re-spawning an agent with a stronger model after repeated failures (haiku -> sonnet -> opus). The orchestrator decides; since v2.0.51 no hook advises it. |
| PostCompact hook | A Claude Code lifecycle event (v2.1.72+) that fires after context compaction. Not wired since v2.0.51: prompt hooks do not run on it, and Claude Code itself reloads CLAUDE.md and the always-loaded rules. |
| eval-core | Standalone `packages/eval-core/` package providing SQLite-backed collection of the hook outcome ledger (sessions and projects derived from ledger records) for offline evaluation. |
| Init wizard | Interactive first-run setup flow (`omcustom init`) that configures `.claude/` for a new project. |
| User Model | Structured section in MEMORY.md maintained by sys-memory-keeper; tracks correction patterns, skill preferences, and expertise profile across sessions (v0.73.0+). |
| skill-extractor | The 100th skill; analyzes recorded task trajectories to propose reusable SKILL.md candidates from successful patterns. |
| omcustom sync | CLI command that compares current `.claude/` state against a lockfile to detect configuration drift; can export team snapshots via `--export`. |

---

## 12. Version History

| Version | Key Changes |
|---------|-------------|
| v2.0.24–36 | v2.0.24: ontology-rag removed (R019 = Wiki-RAG only); v2.0.26: default agents set no `maxTurns` (R006); v2.0.32: push gate made path-independent — every push needs a full `mgr-sauron:watch` PASS on the clean committed tree (R017); v2.0.36: StrategicCompact advisory delivered as PreToolUse `additionalContext` (#2053) |
| v1.1.64–74 | `/fsd` 8-iteration autonomous run (session 151): R010 "Origin-quote & adjacency check" delegation discipline, R017 bundled-version-note (NNN) sentence tags, R023 wrapper-script positive/negative fixture pairs, hook carryover fixes (#1649 edit_hash normalization, #1687 advisor unprefixed tool name), fsd pre-declaration artifact-count convergence gate, CC v2.1.275/276 rule notes (#1693/#1694), R016/R020/R023 consumer-path enumeration + key/hash design fixtures (#1691/#1696) |
| v1.1.61–63 | Root-caused R007/R008 "announce text-block absent" — assistant prose before tool calls can serialize to a `narration` block (mutually exclusive with `text`), so header/prefix markers land nowhere; R008 now requires headers/prefixes in `text` blocks. Full 40-hook audit uncovered pre-existing `secret-filter.sh` defect (reading nonexistent `tool_output` instead of `tool_response` — secrets were never scanned). R011 `[hypothesis:]` memory tag for unverified root causes; R020 "statistical correlation ≠ code causation" |
| v1.1.58–60 | Measured CC v2.1.257+ ignores project-scope `permissions.defaultMode: bypassPermissions` (user/managed scope or `--permission-mode` flag required) — R010/R002 updated; `stuck-detector.sh` re-fix |
| v1.1.53–57 | Discovered `.claude/hooks/hooks.json` was never loaded by Claude Code — the actual load path is `settings.json`'s `hooks` block, compiled from `hooks.json` via new `src/core/hooks-settings.ts` + installer wiring; Stop-hook feedback-loop root causes removed (echo-escape → printf, SubagentStop self-reference deadlock) |
| v1.1.50–52 | CC v2.1.234–251 compatibility notes; R016 Rule Clause Retirement 3-condition promotion; `claude-md-reinject.sh` SessionStart hook; atomic 3-file version-bump ordering; cross-group narration ban in parallel delegation; PostCompact binary dispatch probe |
| v1.1.49 | `agora` skill (re-added) — anonymous multi-round consensus review across 3 sealed vendor-CLI labels judged by a rotating-model judge |
| v1.1.47–48 | CC v2.1.233 Todo/Task tool removal reflected (TaskCreate/Get/Update/List, TodoWrite absent on current models); R018 Agent Teams active-detection realigned (`TeamCreate` absence confirmed) |
| v1.1.43–46 | `settings.json` hygiene: invalid `Write(...)` permission rules removed, one-off Bash permission rules cleaned, `settings.local.json` untracked; R017/R020 gate hardening; dependency bumps |
| v1.1.37–42 | Model specification migrated to 3-tier system: Tier 1 CC-native aliases, Tier 2 full model IDs (frontmatter only), Tier 3 Agent-tool `model` enum (4 values) — retires invented shorthand names (`sonnet5`, `opus48`) |
| v1.1.34–36 | CC v2.1.217/219 compatibility notes; R017 build-wiring retrospective fixes (#1531, #1533) |
| v1.1.30–33 | Dependency bumps (actions/setup-node, @anthropic-ai/sdk); routine chores |
| v1.1.24–29 | R020 "CI job success ≠ executed" (docs-only path-filter fast-skip) hardened; R009 announce-execution self-check; `deploy-test.yml` Verdaccio smoke gate fully activated; rule-corpus context-cost reduction (#1473); 71 stale wiki pages resynced; CHANGELOG deprecated as of v1.1.14 in favor of GitHub Releases auto-notes; R007 status-line-bracket-≠-agent-header clarification |
| v1.1.14–23 | Harness-hygiene cleanup batch (#1472/#1476); R017 verification-cost optimization + canonical single-sourcing; context-cost reduction (#1473); CC v2.1.208–214 compatibility notes (14 rows across R001/R002/R005/R006/R009/R010/R012/R018) |
| v1.1.5–13 | Fable 5 harness-audit fix batch: broken cross-references repaired, agent memory scope migrated `project` → `local` (git-untracked), CC v2.1.200–207 compatibility notes, `/tmp/*.sh` sensitive-path bypass fully retired |
| v1.1.0–1.0.20 | Sonnet 5 model-alias compatibility; freshness-audit cleanup (deprecated-pattern/model-reference/count/namespace sweep); `grill-with-docs` skill; R017 "Pre-Branch Freshness Gate"; CC v2.1.193–196 compatibility notes |
| v1.0.0–1.0.19 | **v1.0.0 stability milestone** — 49 agents / 117 skills / 23 rules declared stable after 180+ iterative releases; patch-preferred versioning policy adopted (minor reserved for new user-facing skills/agents/commands); `semble-integration` skill; R010 source-hash target clarification |
| v0.179.0–0.182.0 | `/omcustom:fsd` (Full Self Driving) thin-alias skill wrapping `/goal` + `/pipeline auto-dev` + `/homework` into a repeating autonomous release loop; Claude Fable 5 model alias (`fable` → `claude-fable-5`); R023 "Safety-Signal Rule Authoring — Carve-Out Pre-Check"; R020 "Interrupt ≠ Prior-Request Cancellation" + R003 precedence (Risky > Interrupt > Ambiguous > Clear) + R018 Gate Transparency scoped to Agent-Teams-enabled only |
| v0.156.0–v0.170.0 | Repo-internal `cc-release-monitor` GitHub Actions workflow (replaces deprecated external Airflow DAG); **claude-mem and agentmemory MCP backends permanently removed** — native auto-memory only (v0.157.0, closes #1253); `/homework` skill (session retrospective via `omcustom-feedback`); `skill-extractor` evidence-gated Selection Discipline; R023 "Workflow Script Sanity Check"; R018/R009 announce-execution + gate-transparency hardening |
| v0.145.0–v0.151.0 | `systematic-debugging` skill expanded (4 new phase files); `session-reflection.sh` Stop hook (background R007/R008 violation detection, #1190 Phase 1); R015/R020 hardening batch (#1188 — Honorific regression, Interrupt Priority Re-Ordering); R010/R017 strengthening batch (#1217 — Diagnostic Hypothesis Verification, Test-Skip Is Not Completion, Structural Migration Verification); `guides/agent-teams/troubleshooting.md` |
| v0.130.0–v0.138.0 | CHANGELOG historical backfill (v0.36.0–v0.127.0); `/goal` thin-wrapper skill; `/pipeline auto-dev` G3–G7 hardening (closed-milestone pre-check, label standardization); `destructive-git-guard.sh` + `guides/git-safety/README.md` (#1146); R021 "Conversation Block" enforcement tier (`continueOnBlock`, CC v2.1.139+) |
| v0.125.0–v0.129.0 | Memory MCP server groundwork; `permissions.defaultMode` planning; R007/R008 multi-turn self-check + hard-enforcement candidate flagging |
| v0.124.0 | R009/R018 giant-prompt anti-pattern documented; arch-documenter Input Constraints (3-tier token threshold, >8000 halt + decomposition) |
| v0.123.0 | memory MCP server (packages/memory-mcp-server, 4 MCP tools) + skill profile loader (4 default profiles, /profile command) |
| v0.122.0 | Memory persistence service (unified adapter write-back + TTL eviction) |
| v0.121.0 | Memory aggregation + dedup layer across all adapters |
| v0.120.0 | Memory unification adapters (native memory adapter layer) |
| v0.118.0 | Init auto-setup improvements; fork skill split pattern (large SKILL.md → core + guides/phases.md); token observability |
| v0.116.2 | R010 Universal /tmp Script Bypass for sensitive paths (.claude/ Bash/Write/Edit all routed via /tmp/*.sh) |
| v0.115.0 | LangChain harness/middleware integration guide; adapter pattern for external LLM tool chains |
| v0.79.0 | CC v2.1.89-v2.1.96 compat; effort default change docs; defer PreToolUse; disableSkillShellExecution; cc-release-collector CronJob; rule-deletion-guard hook |
| v0.80.0–v0.88.1 | Registry isolation; omcustom update self-update + re-exec; Rule safety expansion (R020/R015/R011) |
| v0.89.0 | CC v2.1.97-v2.1.108 compat; prompt caching 1h TTL env vars; Skill tool built-in command discovery; /recap session context; compat table expansion (v2.1.97-v2.1.108 14 rows) |
| v0.90.0 | CC v2.1.110 compat; PushNotification tool (R002); /tui fullscreen; /focus command; autoScrollEnabled; TRACEPARENT/TRACESTATE; Bash max timeout enforcement; Write tool IDE diff feedback; --resume scheduled task resurrection; compat table expansion (v2.1.110 8 rows) |
| v0.99.1 | bypassPermissions enforcement + /idea skill (#926, #930) | 0 | 1 | 0 | 0 |
| v0.99.0 | auto-dev pipeline CI-mimic local verification (#927) | 0 | 0 | 0 | 0 |
| v0.98.0 | OpenHarness patterns internalization (#922); PreCompact hook for task state serialization before compaction; PostCompact task state restoration; multi-provider-exec guide (38th guide); guides count 38→39 |
| v0.97.1 | hada-scout v2.0 LLM pre-scout filtering (#912); keyword regex→haiku LLM pre-scoring; false positive 30-40%→5-10%; user-invocable; scope package→core |
| v0.97.0 | ouroboros PR #353 capability graph pattern integration; action-validator capability hints (safety/parallel/approval); reasoning-sandwich Opus 4.7 considerations; R005 capability-aware tool scheduling; auto-dev pipeline v2.0.0 |
| v0.96.0 | CC v2.1.113-v2.1.114 compat; sandbox.network.deniedDomains; subagent stall timeout; find -exec deny; R006 Note 6 items; compat table expansion (v2.1.113-v2.1.114 6 rows) |
| v0.95.0 | Rules context token optimization (#889); PostCompact R001/R002 security gap fix; R006 Hook Event Types HTML comment; 8 rules HTML comment application; CLAUDE.md command table simplification |
| v0.94.0 | cc-release-monitor workflow and infra/cc-release-collector removal (Airflow DAG migration); geeknews-scout README cross-reference fix |
| v0.93.0 | Airflow 3.1.8 agent/skill/guide update (airflow.sdk imports, TaskFlow API, AIP-72/AIP-44, Asset replaces Dataset, dag.test()) |
| v0.92.0 | cc-token-saver plugin integration guide (37th guide); harness-synthesizer skill (106th skill, AutoHarness-inspired verifier/filter/policy generation); R012 external plugin statusline conflict section; R013 Token Guardian coexistence section; action-validator Code Harness Integration section |
| v0.91.0 | CC v2.1.111-v2.1.112 compat; xhigh effort level + Opus 4.7 model alias (R006); PowerShell tool (R002); /ultrareview built-in; /less-permission-prompts built-in; read-only bash glob permission skip; compat table expansion (v2.1.111-v2.1.112 12 rows) |
| v0.74.0 | `omcustom sync` (drift detection + team snapshot export); `omcustom init --from-snapshot` (team reproducibility); `analysis --interview` mode; Release cleanup automation (auto-close issues + delete branches on merge) |
| v0.73.0 | skill-extractor (100th skill — task trajectory analysis for SKILL.md candidates); User Model in R011 + sys-memory-keeper (correction patterns, skill preferences, expertise profile); agentskills.io source in skills-sh-search |
| v0.72.1 | sync-server-repo.yml dead workflow removal (customclaw server decommissioned 2026-03-18) |
| v0.72.0 | Korean template unification for 4 analysis skills (scout, professor-triage, release-plan, post-release-followup); professor-triage v2.2.0 |
| v0.71.0 | workflow→pipeline migration (3 skills deleted + 1 pipeline installed); /omcustom:claude-native skill; pr-analysis.yml deleted (last Airflow workflow removed); Skills 100→99→100 |
| v0.70.0 | codex-installer.ts; SessionStart auto-update hook; omcustom-feedback Airflow dead code removal; DI pattern refactor; coverage 98% |
| v0.69.0 | professor-triage v2.1 multi-perspective analysis (Phase 4A-4F); Codex CLI v0.117.0; /scout skill integration |
| v0.68.0–v0.68.2 | CC v2.1.88 compat; RTK PreToolUse auto-intercept; PermissionDenied hook event (20th); phantom version guard; RTK auto-install in init/update/doctor |
| v0.67.0 | rtk-exec skill; RTK CLI proxy integration; 100 skills milestone |
| v0.66.0 | gemini-exec skill for native Gemini CLI execution |
| v0.65.0–v0.65.2 | Hook Registry Expansion (7→14 events); CC Feature Integration (CLI flags, OTel monitoring); CC v2.1.87 compat; auto-dev pre-triage step; TypeScript 6.0 upgrade |
| v0.64.0–v0.64.3 | R002 Tool Modernization (9→30 tools, 4→6 tiers); R006 Frontmatter Sync (7 new skill fields); agent guardrails (maxTurns, limitations, disallowedTools); permissionMode tier-based adoption; Anthropic harness design internalization |
| v0.63.0–v0.63.1 | Chroma Context-1 internalize; R013 Input Context Pruning; skill metadata consistency (34 skills user-invocable); R002 Tool Modernization prep |
| v0.62.5 | Playwright accessibility E2E tests for graph page (11 tests, axe-core audit) |
| v0.62.4 | Graph circular keyboard nav, aria-live announcements, skip link, focus-visible styling |
| v0.62.3 | Graph keyboard accessibility, zoom-responsive labels, tooltip clamping |
| v0.62.0–v0.62.2 | D3 force-directed dependency graph; CI lockfile-sync gate; R016 defect response matrix; installer config.version fix |
| v0.61.0 | Permission Mode Guidance R006; CLI self-update check |
| v0.60.0–v0.60.1 | CC v2.1.83-85 compat; action-validator + peer-messaging skills; monitoring-setup Inspector |
| v0.59.0–v0.59.1 | HTML comment token optimization (CLAUDE.md 550→286 lines, 10 rules); professor-triage Phase 5B mandatory |
| v0.58.5–v0.58.6 | CI template-sync validation; test suite expansion; CLAUDE.md dedup 48% reduction |
| v0.58.4 | Documentation sync to v0.58.4 |
| v0.58.3 | feedback-collector fix, cost-cap-advisor TSV, updater.ts CRLF |
| v0.58.2 | RL/WL renewal countdown in statusline |
| v0.58.1 | post-release-followup skill, auto-dev workflow 7th step |
| v0.58.0 | Impeccable AI design language (fe-design-expert, 4 guides) |
| v0.57.0 | `omcustom update --hard`, `/omcustom:auto-improve`, Epic #535 completion |
| v0.56.0 | PostCompact R000 enforcement, workflow --list |
| v0.55.0 | Statusline WL segment, eraser workflow |
| v0.54.0 | ARCHITECTURE.md full synchronization, Eraser diagrams |
| v0.53.1 | Auto-tagging fix (.npmrc git-tag-version=false); /omcustom:workflow rename; custom workflow templates |
| v0.53.0 | Dashboard All Projects removal; project detail view; eval-core DB connection for evaluations; user feedback integration (#562) |
| v0.52.0 | Feedback collector hook; routing miss analysis; /omcustom:improve-report; R018 scope constraint |
| v0.51.0–v0.51.2 | /scout skill; Agent Teams first usage; R018 advisor batch detection; dashboard cleanup |
| v0.50.0 | Lockfile-based smart protection for omcustom update; systematic-debugging skill |
| v0.49.0 | Workflow engine (/omcustom:workflow); workflow-runner; auto-dev.yaml |
| v0.48.0–v0.48.5 | 20-issue deep fix (Drizzle, group_concat, busy_timeout); /professor-triage; /release-plan; stale-todo-scanner; bypassPermissions advisory |
| v0.47.0–v0.47.2 | Built-in Web UI improvements; orphan server fix; downgrade prevention; version display unification |
| v0.44.0–v0.46.1 | Sidebar/dashboard/evaluations; Autonomous Mode; feedback skill; SDD; ambiguity-gate; CC v2.1.80 compat; multi-project Web UI |
| v0.43.0 | Built-in Web UI (packages/serve SvelteKit) |
| v0.42.0–v0.42.3 | Mermaid fixes; jq guard; Stop hook; Dependabot; R021 enforcement policy |
| v0.39.0–v0.41.0 | Adversarial review; Rust CLI components |
| v0.38.0 | PostCompact hook (R007/R008/R009/R010/R018 reinforcement after compaction); eval-core package (`packages/eval-core/` SQLite session/turn/outcome collection); init wizard (`src/cli/wizard.ts`); context:fork cap raised 10→12 (11 active); hook system cleanup; template full sync; Claude Code v2.1.72–v2.1.76 compatibility |
| v0.37.0–v0.37.3 | Structure Optimization: rule compression, skill compression, agent-skill wiring, hook optimization, routing compression, domain gating |
| v0.36.0–v0.36.1 | Harness Engineering (26 issues): R020, security hooks, tool reduction, frontmatter extensions, reasoning-sandwich, omcustom-takeover, sauron structural linting, memory temporal decay, agent metrics, skill effectiveness; /omcustom-release-notes |
| v0.35.x | Cost monitoring, pre-flight guards, Agent Teams compatibility (R010 Teams exception), episodic-memory session-end fix |
| v0.34.0 | Evaluator-optimizer, workflow-patterns, stuck-detector hard-block, pre-flight guards |
| v0.30.0–v0.33.x | deep-plan skill, structured-dev-cycle, confidence-tracked memory, context budget, drift detection |
