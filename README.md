<div align="center">
  <img src="assets/banner.webp" alt="oh-my-customcode banner" width="800" />
</div>

# oh-my-customcode

> **Your AI Agent Stack. Compiled, Not Configured.**

[![npm version](https://img.shields.io/npm/v/oh-my-customcode.svg)](https://www.npmjs.com/package/oh-my-customcode)
[![License: PolyForm NC 1.0.0](https://img.shields.io/badge/License-PolyForm%20Noncommercial%201.0.0-blue.svg)](https://polyformproject.org/licenses/noncommercial/1.0.0/)
[![CI](https://github.com/baekenough/oh-my-customcode/actions/workflows/ci.yml/badge.svg)](https://github.com/baekenough/oh-my-customcode/actions/workflows/ci.yml)
[![Security Audit](https://github.com/baekenough/oh-my-customcode/actions/workflows/security-audit.yml/badge.svg)](https://github.com/baekenough/oh-my-customcode/actions/workflows/security-audit.yml)

**[한국어 문서 (Korean)](./README_ko.md)**

49 agents. 96 skills. 23 rules. One command.

```bash
npm install -g oh-my-customcode && cd your-project && omcustom init
```

---

## Philosophy

oh-my-customcode is built on two ideas:

**1. Agent systems are compiled, not configured.**

| Compile Concept | oh-my-customcode |
|----------------|-----------------|
| Source code | `.claude/skills/` — reusable knowledge and workflows |
| Build artifacts | `.claude/agents/` — executable specialists assembled from skills |
| Compiler | `mgr-sauron` (R017) — structural verification and integrity |
| Spec | `.claude/rules/` — constraints and build rules |
| Linker | Routing skills — connect agents to tasks |
| Standard library | `guides/` — shared reference documentation |

Skills are source. Agents are compiled output. Sauron verifies the build. This separation means skills evolve independently of agents, and agents can be recompiled from updated skills at any time.

<p align="center">
  <img src="assets/diagrams/05-compilation-metaphor.svg" alt="Compilation Metaphor" width="700" />
</p>

**2. If it can't be done, make it work.**

When no specialist exists for a task, oh-my-customcode does not fail. It creates one.

```
User: "Review this Terraform module"
  → Routing: no terraform expert found
  → mgr-creator discovers: infra-aws-expert skills + docker-best-practices guide
  → Creates: infra-terraform-expert.md
  → Executes the review immediately
  → Agent persists for future use
```

This is not a fallback. It is the design. The system treats missing expertise as a build problem — find the right skills, compile a new agent, execute.

---

## How It Works

### Orchestration

The main conversation acts as a singleton orchestrator (R010). It never writes files directly. All work is delegated through routing skills and the Agent tool to specialized subagents, and through `herdr-delegate` to herdr children (agents in herdr terminals).

```
User (natural language)
  → Routing skill (intent detection, confidence scoring)
    → Specialized agent (isolated execution)
      → Result returned to orchestrator
        → Response to user
```

Four routing skills cover the full domain:

<p align="center">
  <img src="assets/diagrams/01-system-architecture.svg" alt="System Architecture" width="700" />
</p>

| Routing Skill | Routes To |
|--------------|-----------|
| secretary-routing | Manager agents (mgr-*), system agents (sys-*) |
| dev-lead-routing | Language, backend, frontend, tooling, DB, infra, arch agents |
| de-lead-routing | Data engineering agents (de-*) |
| qa-lead-routing | QA team (qa-planner, qa-writer, qa-engineer) |

### Model Selection

Each agent runs on the model optimized for its task:

| Model | When | Examples |
|-------|------|---------|
| `opus` | Complex reasoning, architecture | Design review, research synthesis |
| `sonnet` | Implementation, general tasks | Code generation, agent creation |
| `haiku` | Fast validation, search | File search, count verification |

The reasoning-sandwich pattern formalizes this: opus for pre-analysis, sonnet for implementation, haiku for post-verification.

### Parallel Execution

Independent tasks run in parallel (R009). By default, 4 concurrent agents per message:

```
Agent(lang-golang-expert):sonnet  ┐
Agent(lang-python-expert):sonnet  ├─ All spawned in one message
Agent(qa-engineer):sonnet         │
Agent(arch-documenter):haiku      ┘
```

Soft default is 4 concurrent agents, hard cap 5. Agent Teams (shared task list, peer messaging) is used instead of plain parallel agents when it's available — but it requires Claude Code to expose a `TeamCreate` tool, which is not present on a stock install today. Until then, oh-my-customcode's standard Agent-tool parallel model above is what actually runs.

---

### Agents (49)

| Category | Count | Agents |
|----------|-------|--------|
| Languages | 6 | lang-golang, lang-python, lang-rust, lang-kotlin, lang-typescript, lang-java |
| Backend | 6 | be-fastapi, be-springboot, be-go-backend, be-express, be-nestjs, be-django |
| Frontend | 5 | fe-vercel, fe-vuejs, fe-svelte, fe-flutter, fe-design |
| Data Engineering | 6 | de-airflow, de-dbt, de-spark, de-kafka, de-snowflake, de-pipeline |
| Database | 4 | db-supabase, db-postgres, db-redis, db-alembic |
| Tooling | 4 | tool-npm, tool-optimizer, tool-bun, slack-cli |
| Architecture | 2 | arch-documenter, arch-speckit |
| Infrastructure | 2 | infra-docker, infra-aws |
| QA | 3 | qa-planner, qa-writer, qa-engineer |
| Security | 1 | sec-codeql |
| Managers | 6 | mgr-creator, mgr-updater, mgr-supplier, mgr-gitnerd, mgr-sauron, mgr-claude-code-bible |
| System | 4 | sys-memory-keeper, sys-naggy, tracker-checkpoint, wiki-curator |

Each agent declares its tools, model, memory scope, and limitations in YAML frontmatter. Tool budgets are enforced per agent type for accuracy.

---

### Skills (96)

| Category | Count | Includes |
|----------|-------|----------|
| Best Practices | 19 | airflow, alembic, aws, dbt, django, docker, fastapi, flutter, go, go-backend, java, kafka, python, rust, snowflake, spark, springboot, supabase-postgres, typescript (each as `<name>-best-practices`) |
| Routing | 4 | secretary-routing, dev-lead-routing, de-lead-routing, qa-lead-routing |
| Workflow | 12 | structured-dev-cycle, deep-plan, research, evaluator-optimizer, pipeline, result-aggregation, fsd, goal, sdd-dev, sdd, roundtable-debate, herdr-delegate (delegates independent work to Codex/agy/claude-code terminals inside herdr; off with `OMCUSTOM_HERDR_ORCHESTRATION=off`) |
| Development | 8 | dev-review, dev-refactor, analysis, create-agent, intent-detection, web-design-guidelines, omcustom-takeover, skill-extractor |
| Operations | 16 | update-docs, audit-agents, sauron-watch, fix-refs, omcustom-release-notes, update-external, lists, status, homework, omcustom-feedback, post-release-followup, professor-triage, release-plan, adaptive-harness, agent-eval-framework, claude-code-bible |
| Quality & Guardrails | 4 | ambiguity-gate, deep-verify, stuck-recovery, systematic-debugging |
| Knowledge & Discovery | 5 | wiki, wiki-rag, crg-integration, semble-integration, skills-sh-search |
| Product & Design | 5 | idea, grill-with-docs, product-strategy, design-shotgun, impeccable-design |
| Package | 14 | npm-publish, npm-version, npm-audit, monitoring-setup, token-efficiency-audit, claude-native, hada-scout, scout, omcustom-auto-improve, omcustom-improve-report, omcustom-web, profile, archify-integration, stack-diagram-integration — the two diagram skills are thin wrappers; the external tools they route to are installed by the user, never by oh-my-customcode |
| Optimization | 2 | optimize-analyze, optimize-bundle |
| Security | 2 | adversarial-review, cve-triage |
| Moved names | 5 | help, optimize-report, harness-eval, instinct-extractor, sec-agentshield-wrapper — short notices that only tell you the new command; they go in a later release |

Skills use a 3-tier scope system: `core` (universal), `harness` (agent/skill maintenance), `package` (the 14 Package skills and the 5 moved names above; not installed into projects that do not already have them).

v2.0.52 merged or removed 24 skills. [Names that changed](docs/reference/skills.md) lists each old name with the place where you find its function now.

Using a 200K context window? See [Skill descriptions in a 200K window](docs/skill-budget/200k-window.md).

---

## Commands

All commands are invoked inside the Claude Code conversation.

### Development

| Command | What it does |
|---------|-------------|
| `/dev-review` | Code review against best practices |
| `/dev-refactor` | Refactor for structure and patterns |
| `/structured-dev-cycle` | 6-stage development: plan → verify → implement → verify → compound → done |
| `/deep-plan` | Research-validated planning |
| `/research` | 10-team parallel analysis with cross-verification |
| `/sdd-dev` | Spec-Driven Development workflow |
| `/ambiguity-gate` | Pre-routing ambiguity analysis |
| `/adversarial-review` | Attacker-mindset security code review |
| `/pipeline` | Execute YAML-defined pipelines |
| `/pipeline resume [name]` | Resume a halted pipeline from last failure point |
| `/pipeline status [name]` | Show pipeline state (changes nothing) |
| `/omcustom:fsd` | Full Self Driving — autonomous release loop: repeats `/pipeline auto-dev` (issue → implement → verify → release) then `/homework` (retrospective audit) until no eligible issues remain |
| `/homework` | Retrospective audit of the current session, surfacing process gaps as feedback/issues |

### Agent Management

| Command | What it does |
|---------|-------------|
| `/omcustom:analysis` | Analyze project, auto-configure agents and skills |
| `/omcustom:create-agent` | Create a new agent |
| `/omcustom-takeover` | Extract canonical spec from existing agent or skill |
| `/omcustom:audit-agents` | Audit agent dependencies |
| `/omcustom:update-docs` | Sync project structure and documentation |
| `/omcustom:sauron-watch` | Full structural verification (5+3 rounds) |
| `/omcustom-feedback` | Submit feedback as GitHub issue |

### Web UI

| Command | What it does |
|---------|-------------|
| `/omcustom:web` | Control built-in Web UI (start, stop, status, open). Not installed in new projects |

### Package & Release

| Command | What it does |
|---------|-------------|
| `/omcustom:npm-publish` | Publish to npm |
| `/omcustom:npm-version` | Semantic versioning |
| `/omcustom:npm-audit` | Dependency security audit |
| `/omcustom-release-notes` | Generate release notes from git history |

### Memory & System

| Command | What it does |
|---------|-------------|
| `/omcustom:monitoring-setup` | OTel monitoring toggle |
| `/omcustom:lists` | Show all commands; `--help <command>` explains one of them |
| `/omcustom:status` | System health check |

---

### Rules (23)

| Priority | Count | Purpose |
|----------|-------|---------|
| **MUST** | 14 | Safety, permissions, agent design, identification, orchestration, verification, completion, enforcement |
| **SHOULD** | 8 | Interaction, error handling, memory, HUD, ecomode, Wiki-RAG routing, wiki sync, verification ladder |
| **MAY** | 1 | Optimization |

Key rules: R010 (orchestrator never writes files), R009 (parallel execution mandatory), R017 (sauron verification before push), R020 (completion verification before declaring done), R021 (advisory-first enforcement — most rules are prompt-based, not hard-blocked), R016 (continuous improvement — violations update the rule, and stale clauses are retired into HTML comments rather than accumulating forever), R023 (verification ladder — cheapest check first: deterministic hooks/linters, then cheap-model review, then expensive-model review, then human).

R018 (Agent Teams) is conditional: it only takes effect when both `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` is set AND the `TeamCreate` tool is present in the tool list. On a stock Claude Code install today, `TeamCreate` is not registered, so R018 is dormant and R009/R010 (the standard Agent-tool parallel-execution model) govern instead.

---

### Guides (56)

Reference documentation covering best practices, architecture decisions, and integration patterns. Located in `guides/` at project root, covering topics from agent design to CI/CD to observability.

---

## Safety

oh-my-customcode ships 36 lifecycle hook scripts. Its 41 registrations cover security, drift detection, and rule reinforcement. A few examples:

| Hook | Trigger | Action |
|------|---------|--------|
| secret-filter | Bash, Read, Grep output | Detects AWS keys, API tokens, private keys, bearer tokens |
| audit-log | Edit, Write, Bash, Agent | Append-only JSONL at `~/.claude/audit.jsonl`. Off by default; on with `OMCUSTOM_AUDIT_LOG=1` (or `on`) |
| schema-validator | Write, Edit, Bash input | Validates tool inputs, flags dangerous patterns |
| session-env-check | SessionStart (startup, resume, clear, fork) | Checks the Claude Code version and records the Agent Teams state |
| claude-md-reinject | SessionStart (compact re-entry only) | Points the model to the saved task state after compaction. Re-injecting CLAUDE.md is off by default, because Claude Code reloads it itself; on with `OMCUSTOM_CLAUDEMD_REINJECT=1` (or `on`) |
| stuck-detector | PostToolUse (Edit, Write, Bash, Task, Agent) | Hard block (exit 2) on an identical operation repeated in a row (same edit, or same tool and target). No text for merely repeated edits or tools |
| repeated-failure-advisor | PostToolUseFailure (Edit, Write, Bash) | One hint to the model when the same call failed with the same error 3 times in the last 10 failures; never blocks |
| r007-r008-drift-advisor | UserPromptSubmit, PostToolUse | Advisory check that the last turn carried the required agent/tool identification headers |
| herdr-idle-advisor | PreToolUse (Agent, Task), only inside herdr | Advisory naming idle Codex/agy/claude-code terminals in the same directory before a subagent spawn; off with `OMCUSTOM_HERDR_ORCHESTRATION=off` |
| herdr-finished-children-advisor | PreToolUse (Agent, Task), only inside herdr | Before a commit/push delegation to mgr-gitnerd, advisory naming this session's herdr children that finished a turn and are still open; closes nothing; off with `OMCUSTOM_HERDR_ORCHESTRATION=off` |

When omcustom starts a Codex or Antigravity (agy) child in herdr, it answers that program's folder-trust dialog automatically, so nobody has to press a key for a folder the session itself chose; the program remembers the folder (Codex: its repository). Sign-in, update and command dialogs are never answered, and `/` and your home folder are never trusted automatically. If omcustom cannot be sure that the screen is exactly that dialog, it presses nothing and leaves it to a person (details: herdr-delegate `SKILL.md`, "Known limits of the automatic trust answer"). Set `OMCUSTOM_HERDR_TRUST=0` to turn this off.

Most hooks are advisory (exit 0) — they warn but never block. A small number of hard-block hooks (e.g. `stage-blocker`, `rule-deletion-guard`) reject the tool call outright (exit 2). A third group — `stuck-detector` and `context-budget-advisor` — runs as PostToolUse hooks with `continueOnBlock`: when their threshold is reached they exit 2, but the tool call has already executed, so the reason is fed back into the conversation and the session continues. oh-my-customcode's own governance rules (`.claude/rules/`) follow an **advisory-first enforcement model**: prompt-based guidance is the default, and a rule is only promoted to a blocking hook after repeated, observed violations. Rules also retire — clauses tied to since-fixed platform bugs or that go unused for two minor releases are wrapped in HTML comments (still readable via the source file, invisible to the agent's context) rather than left to accumulate indefinitely.

The hook source of truth is `.claude/hooks/hooks.json`; `omcustom init` merges it into the `hooks` block of `.claude/settings.local.json` (via `src/core/hooks-settings.ts`), one of the settings files Claude Code actually loads. This repository's own tracked `.claude/settings.json` (and its `templates/` mirror) is produced separately by the `sync:hooks` generator. Hook commands are anchored as `bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/<path>"`, so hooks keep working when the session's working directory moves to a subdirectory. Contributors: do not hand-edit the `hooks` blocks in settings; edit `hooks.json` and run `bun run sync:hooks` (also run at the end of `bun run build`) to regenerate them. Existing installs need no manual step: `omcustom update` (full or hooks component) and `omcustom init` over an existing install (which backs up automatically) migrate old relative hook commands in `.claude/settings.local.json`, and custom hooks are left untouched. `omcustom update` (full or hooks component) and `omcustom doctor --fix` also register in `.claude/settings.local.json` every hook of `hooks.json` that neither project settings file registers; `update`, `init` and `doctor --fix` also remove hooks that omcustom retired and replace hooks that an older version registered, only where they are unmodified (the session cost cap hook is always removed); hooks you edited and your own hooks stay, and the output names every change. A hook whose script is missing is not registered; the command names the script. With `preferences.autoRegisterHooks` set to `false` in `.omcustomrc.json`, nothing is registered or replaced; retired hooks without a successor are still removed. Re-running `omcustom init` against an existing `.claude/settings.local.json` merges the hooks instead of replacing them: omcustom-owned hook groups are refreshed, while your own hook groups, user-only hook events, and all other settings keys are preserved (a leading BOM is kept; the hooks merge step writes the file with 2-space indentation and always ends it with a newline, and when `init` over an existing install later re-anchors old relative hook commands in the restored file, that rewrite happens only if a command changed and keeps the file's own BOM and trailing-newline convention). If the existing file cannot be parsed as a JSON object, it is left byte-identical and `init` prints a warning that the hooks were not installed.

---

## CLI

```bash
omcustom init                  # Interactive setup wizard (language, framework, team mode)
omcustom init --lang ko        # Initialize with Korean
omcustom init --from-snapshot ./team-snapshot  # Install from pre-configured team snapshot
omcustom init --no-agent-teams # Do not write the Agent Teams env flag
omcustom sync                  # Detect drift between .claude/ state and lockfile
omcustom sync --check          # Check for drift without applying changes
omcustom sync --export ./team-snapshot  # Export current state as team snapshot
omcustom update                # Update to latest
omcustom update --yes          # Update without the prompt about leftover files (orphan retirement)
omcustom list                  # List components
omcustom doctor                # Verify installation
omcustom doctor --fix          # Auto-fix issues
omcustom security              # Scan for security issues
omcustom projects              # List managed projects with version status
omcustom update --all          # Check every registered installation, write only where something differs
omcustom web start             # Start built-in Web UI (only in the oh-my-customcode source repository)
omcustom web stop              # Stop Web UI
```

- **Agent Teams flag**: by default `init` writes `env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS = "1"` to the project `.claude/settings.json`. Other keys and env entries are kept, and an existing value for that key is never overwritten. When the file is not a JSON object, `init` names it and stops before the first change. `--no-agent-teams` writes nothing, and `--from-snapshot` does not apply it (the team's settings are copied verbatim). This is separate from `teamMode` in `.omcustomrc.json`, which stays `false` by default. The variable only expresses intent: Agent Teams works only if your Claude Code version exposes the Agent Teams tools.
- **Init banner and self-update**: the init banner shows the CLI version (`oh-my-customcode vX.Y.Z`). `omcustom init` and `omcustom update` always check npm for the latest CLI before doing any work: a fresh lookup each time (no 24h cache), with no prompt, in a TTY and non-TTY alike. If a newer version exists, they run `npm install -g oh-my-customcode@<latest>`, verify the installed binary's version, and re-run the same command with `OMCUSTOM_SKIP_SELF_UPDATE=true`; the exit code is the child's. They re-run only if the new version, run with `--version`, reports the expected version; otherwise they do not re-run, print one notice naming `npm install -g oh-my-customcode@latest`, and continue with the current version. Under npx they re-run the resolved version (`npx -y oh-my-customcode@<version>`) instead of installing globally. If the running CLI is not under `npm root -g` (installed by pnpm/bun/volta, or run via bunx/pnpm dlx), it does not install and prints one line telling you to update it with the tool that installed it (it mentions `--skip-self`, not an npm command). Lookup, install or re-run failures print one line naming `npm install -g oh-my-customcode@latest` and `--skip-self`, and continue (never fatal). Self-update is skipped when any non-empty `CI`, `GITHUB_ACTIONS` or `TF_BUILD` other than `false`/`0` is set (so `CI=1` and `CI=True` skip; `CI=false`/`CI=0` are not CI), `OMCUSTOM_SKIP_SELF_UPDATE=true`, the global `--skip-version-check`, or `--skip-self` (available on both `init` and `update`). `update --dry-run` also skips self-update and says so.
- **Backups (`--backup`)**: backups store `.claude` as `claude/` and `CLAUDE.md` as `CLAUDE.md.backup`, so the top-level `.claude` and `CLAUDE.md` in a backup no longer load as active Claude Code configuration; `CLAUDE.md`, `CLAUDE.local.md` and `AGENTS.md` at any depth inside a backup (both `--backup` copies and the `retired/` folder) get a `.backup` suffix (matched case-insensitively). In `--backup` copies, if that name already exists in the same folder nothing is overwritten and the file is stored as `.backup-1`, `.backup-2`, …; in `retired/`, a name collision makes that move fail, the original stays in place, and a warning is printed. When restoring, drop the whole suffix for files that did not collide. The CLI prints the restore renames (`CLAUDE.md.backup -> CLAUDE.md`, `claude -> .claude`) and mentions nested `*.md.backup` files; for each `--backup` file that collided (stored as `.backup-1`, …), the hint lists it explicitly as `<path>.backup-N -> <path>` and notes that the pre-existing `.backup` file next to it is yours and stays. `update` backups use `.omcustom-backup-<timestamp>/`, `init` backups `.claude-backup-<timestamp>/`. When such a directory exists inside a git work tree and is not ignored, `init`/`update` append `# oh-my-customcode backups` plus `.omcustom-backup-*/` (and `.claude-backup-*/` for init backups) to `.gitignore`, creating it if absent. Whether a backup directory is ignored is decided by git itself (`git check-ignore`), so a `!` negation in `.gitignore`, `.git/info/exclude` or the global excludes file is respected; each prefix (`.omcustom-backup-`, `.claude-backup-`) is decided separately, and if git cannot answer, the `.gitignore` text is scanned instead. This is idempotent and nothing is written in `--dry-run`. A CRLF `.gitignore` keeps CRLF, and a missing final newline is added in the same line ending.
- **What stays after `update`**: at the end of a run without any failure, `update` deletes from its backup folder what it can prove oh-my-customcode shipped or generated, and removes the folder when nothing is left. A copy stays only if it holds something that oh-my-customcode did not ship or generate; what cannot be proven stays too. So a folder stays when a file you edited was replaced or moved, when the run failed or was interrupted, with `--backup`, or for an unproven file such as a rules index with your entries or `.mcp.json`. A retired file that you had not changed has no copy afterwards; take it from the older npm version. Folders of earlier runs are not removed, and may hold your edits: see [how to check one](docs/guide/commands.md#folders-of-earlier-runs). The `.gitignore` line can be added also when the folder is removed at the end. Full list of cases: [The backup folder after update](docs/guide/commands.md#the-backup-folder-after-update).
- **Skill scope**: `update` follows the same scope rule as `init`. The 14 package-scope skills (`archify-integration`, `claude-native`, `hada-scout`, `monitoring-setup`, `npm-audit`, `npm-publish`, `npm-version`, `omcustom-auto-improve`, `omcustom-improve-report`, `omcustom-web`, `profile`, `scout`, `stack-diagram-integration`, `token-efficiency-audit`) and the 5 notices for moved names are not installed into projects that do not already have them; ones already installed stay and keep being updated. The skill count in the installed `CLAUDE.md` states the number of non-hidden folders in `.claude/skills` that contain a `SKILL.md` file, including your own skills and symlinked skill folders. An incorrect count alone does not trigger an update. A full update with other changes recalculates it unless you preserve `CLAUDE.md`. Running `init` over an existing install recounts after restoring preserved files. If updating that count fails, the install still succeeds with a warning.
- **ontology-rag removed (v2.0.24)**: ontology-rag is removed completely: the Python package, the ontology-rag MCP server and its `.mcp.json` entry, the `.claude/ontology/` graph data, the `init` step that created `.venv` and installed ontology-rag, and the update-time refresh. R019 now covers only Wiki-RAG enrichment (routing skills look up `wiki/index.yaml` when routing confidence is below 90%; advisory). Reason: 0 ontology-rag MCP calls in 5,055 of this repository's own development session transcripts (subagents included; not user telemetry; 2026-06-21 to 2026-11-11), and a live probe answered 2 of 4 routing queries correctly. New installs (`omcustom init`) no longer create `.venv`, `.mcp.json` or `.claude/ontology`. In existing projects, a full `omcustom update` (not partial updates such as `--rules`) does the following: the shipped `.claude/ontology/**` files are retired through the same leftover-file path described under "Leftover files" below, so they are retired (through `.omcustom-backup-<timestamp>/retired/claude/ontology/`, where unchanged ones are deleted at the end of a successful run) only when the previous lockfile owned them with the same hash and they are unmodified, and in an interactive terminal update asks first (default No, so they stay and the next update asks again); files that stay, including files omcustom never shipped (for example `.claude/ontology/.cache/`), remain in place, and update then prints that `.claude/ontology` is still there and no longer used, so you can delete it yourself. The `.mcp.json` entry removal does not go through that prompt: it runs on every full update, and the `ontology-rag` entry is removed only when it exactly matches a shape omcustom wrote (`.venv/bin/python` or `python` running `-m ontology_rag.mcp_server`), with the original file backed up to `.omcustom-backup-<timestamp>/retired/mcp.json`, other servers kept, and an entry omcustom cannot safely rewrite (edited, covered by preserve settings, symlinked or unreadable) kept and reported; `.venv` is never deleted, and if it contains ontology-rag, update prints a one-line notice. `--dry-run` reports what would be removed and writes nothing.
- **Leftover files**: `omcustom update` retires files left over from older versions only when all of these hold: the path is in `templates/retired-template-paths.json` (files oh-my-customcode once shipped), the content matches a shipped version, the previous lockfile owned the file with the same hash (without any lockfile record, the content alone is proof), no settings file calls it, and the path is not in your preserve settings. Otherwise the file is kept. A retired skill or guide topic is retired or stays as a whole folder. Leftovers with content of your own are listed as yours; ones that a settings file calls, or whose ownership cannot be proven, are kept with a warning, and so is every leftover when a settings file, or any file that the hooks call, cannot be read. In hooks as omcustom ships them, only the scripts that they run count as calls; in a hook of yours, or one you edited, every word counts, so a file that it names is read and what that file names stays too. `update`, its dry run and `doctor` name the settings file and the files on the way. Leftovers covered by your preserve settings or the customization manifest's `modifiedFiles`, and ones you decline at the prompt, are kept quietly; `update` prints a single count line instead. Files listed in `templates/deprecated-files.json` are treated in the same way when their content is a shipped one; an unreadable customization manifest keeps every leftover with a warning. The files are first moved into the run's backup folder, and what is unchanged is deleted there at the end (see "What stays after `update`" above); `--dry-run` lists what the real run would retire (preserved, absent or unsafely located entries are left out). One update run uses one backup folder at the project root, `.omcustom-backup-<timestamp>/retired/`, created on the first move; moves never overwrite an existing file and keep the original on any failure. In a project that is already up to date, running `omcustom update` in that project's directory reaches this cleanup even when several projects are registered. Inside the folder, the leading `.claude/` folder is stored as `claude/`, so Claude Code does not load backed-up skills or agents. To restore a file that is still in the folder, move it back to the same path (`claude/` in the backup stands for `.claude/`, and CLAUDE.md / CLAUDE.local.md / AGENTS.md lose their `.backup` suffix; the CLI hint says the same). A restored file is no longer tracked as installed by oh-my-customcode, so every update and `omcustom doctor` name it; to keep using it, add its path to `preserveFiles` in `.omcustomrc.json` and update will keep it quietly. Add paths there too if you decline the prompt below and want to keep the files without being asked again. If `--backup` is also used in the same run, the files go to `retired/` inside that run's backup folder; without it (for example when no component needs updating), the backup folder holds only `retired/`. `--dry-run` lists what would be retired and creates nothing, and directories emptied by the move are deleted. In an interactive terminal, `omcustom update` lists the files and asks whether to remove them; the default answer is no, so the files are kept and the next update asks again. It does not ask, and retires them without asking, with `--yes`, with `--all`, in non-interactive runs (no TTY), or in CI. `--dry-run` never asks. `.omcustom-backup-*` folders are added to `.gitignore` automatically (see Backups above).
- **Orphans check**: `omcustom doctor` lists those leftover files and says, for each one, whether `omcustom update` retires it or whether you must handle it yourself (not owned by the lockfile, preserved, or modified). The lockfile records template files plus retired files it already owned, but not leftovers it never owned (for example, ones left by re-running init over an old install), so "lockfile OK" alone does not prove there are no leftovers.
- **Rules index (`.claude/rules/index.yaml`)**: `omcustom update` merges the template index with your index instead of overwriting it, so rule entries your project added are kept. If the index is read-only or a symlink, update keeps it unchanged and prints a warning; the other rule files are still updated. When the merge would lose content, when the index was edited since the last update, or when the index is not recorded in the lockfile, update first saves the previous index in the backup folder of the run, `.omcustom-backup-<timestamp>/retired/claude/rules/index.yaml`, and then writes the merged index. If the backup cannot be written, the index is kept unchanged. A copy that equals a shipped index is deleted at the end of a successful run; any other copy stays. Delete it yourself from your own terminal, or restore it with `cp` (for example `cp .omcustom-backup-<timestamp>/retired/claude/rules/index.yaml .claude/rules/index.yaml`).

### Troubleshooting: `init` installs an old version

Very old CLIs (for example 0.148.0, or anything older than 1.0.16) cannot detect 1.x or newer releases and cannot update themselves across this change, so `omcustom init` silently installs the old version. Run `npm install -g oh-my-customcode@latest` once; from this release on, `init` and `update` keep themselves current automatically. Then check with `omcustom --version`. If the version does not change, the `omcustom` on your PATH comes from a different npm prefix: compare `which -a omcustom` with `npm prefix -g`.

---

## Project Structure

```
your-project/
├── CLAUDE.md                   # Entry point
├── .claude/
│   ├── agents/                 # 49 agent definitions
│   ├── skills/                 # 96 skill modules
│   ├── rules/                  # 23 governance rules (R000-R023)
│   ├── hooks/                  # 36 lifecycle hook scripts (hooks.json source; compiled into settings.json)
│   ├── schemas/                # Tool input validation schemas
│   ├── specs/                  # Extracted canonical specs
│   └── contexts/               # 5 shared context files
└── guides/                     # 56 reference documents
```

---

## External Tool Integrations

Starting with v1.1.107, project RTK integration is retired: the public `/rtk-exec` skill, automatic installation, doctor integration, and RTK hooks are removed. Separately installed RTK binaries remain on your machine. Every `omcustom update`, whatever components you select, retires what is left of it through `.omcustom-backup-<timestamp>/retired/`: the whole `.claude/skills/rtk-exec/` directory and `.claude/hooks/scripts/rtk-intercept.sh`, also when you edited them. At the end of a successful run, unchanged shipped files are deleted there; your versions stay. Versions before 2.0.52 deleted them without a backup. Both stay when your preserve settings name them (`preserveFiles`, customization manifest, custom components), or when a settings file still calls them, or when a settings file or any file that the hooks call cannot be read; `update` then says why. Before the move, it removes from `.claude/settings.json` and `.claude/settings.local.json` any hook that runs only the project RTK script, whatever the event or matcher, and keeps every other setting. A hook that runs the script together with anything else (other commands, arguments, pipes, env assignments) stays, and every run names it with event, script path and settings file, never with its command. A hook that only runs an `rtk-intercept.sh` elsewhere is kept, with a one-time notice in a run that changed the file. A symlink moves as a link; what it leads to is not touched. `--dry-run` lists what would move. Other tools are optional:

| Tool | Purpose | Install | Status |
|------|---------|---------|--------|
| [Codex CLI](https://github.com/openai/codex) | OpenAI Codex hybrid workflows | `npm i -g @openai/codex` | Optional |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | Google Gemini hybrid workflows | `npm i -g @google/gemini-cli` | Optional |

When installed, each tool is **auto-detected** at session start and its features become available. When not installed, all commands gracefully fall back to Claude-native alternatives.

Rendered diagrams use two thin wrapper skills for external tools. Installation is run by the user; oh-my-customcode never installs them (see "Install (user runs — never automated)" in each SKILL.md):

| Skill | External tool | Use |
|-------|---------------|-----|
| `archify-integration` | [archify](https://github.com/tt-a1i/archify) (pinned in the SKILL.md) | Default tool for rendered diagrams (architecture, workflow, sequence, data-flow, ERD, state, timeline) as standalone interactive HTML |
| `stack-diagram-integration` | [stack-diagram](https://github.com/caru-ini/stack-diagram) (pinned in the SKILL.md) | Tech-stack, infra, and service-topology diagrams with official vendor logos (HTML/PNG, or an editable draw.io file) |

Mermaid and PlantUML diagrams stay with the `arch-documenter` agent.

---

## Development

```bash
bun install          # Install dependencies
bun run dev          # Development mode
bun test             # Run tests
bun run build        # Production build
```

Requirements: Node.js >= 22.13.0, Claude Code CLI (developed against Claude Code v2.1.346, the CLI installed when this release was prepared).

Releases are two-stage automation: a merged `release/vX.Y.Z` PR triggers `auto-tag.yml`, which creates the git tag; the tag push then triggers `release.yml`, which builds, verifies, and publishes to npm. The project's own contributor knowledge base — the in-repo wiki at `wiki/` (covering agents, skills, rules, and workflows) — is CI-verified on every PR against a source-hash manifest, so wiki pages cannot silently drift from the code they document.

---

## Support

If oh-my-customcode saves you time or you like where it's heading, consider supporting development:

[![GitHub Sponsors](https://img.shields.io/badge/Sponsor-GitHub-ea4aaa?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/baekenough)

Every contribution keeps the compiler running. ☕

---

## License

This project is licensed under the **[PolyForm Noncommercial License 1.0.0](LICENSE)**.

You are free to **use, modify, and distribute** oh-my-customcode for any **noncommercial** purpose — personal projects, research, education, and nonprofit/government use. **Commercial use is not permitted** under this license.

Need a commercial license? Open an issue or reach out to the author.

---

<p align="center">
  <strong>No expert? Create one. Connect knowledge. Execute.</strong>
</p>

<p align="center">
  Made with care by <a href="https://github.com/baekenough">baekenough</a>
</p>
