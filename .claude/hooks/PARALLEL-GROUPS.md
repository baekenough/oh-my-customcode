# Hook Parallel Execution Groups

> Issue #437: Hook chain serial execution bottleneck on Edit/Write tools

## Analysis of PostToolUse hooks (from hooks.json)

This document classifies each PostToolUse hook by its state dependencies to identify
which hooks are theoretically parallelizable and which require serial ordering.

---

## Hook Inventory

`<state>` below is the per-user state directory (#2048): `OMCUSTOM_STATE_DIR` when it is set and
non-empty, else `$(getconf DARWIN_USER_TEMP_DIR)omcustom-state-<uid>` on macOS and
`/tmp/omcustom-state-<uid>` elsewhere (mode 0700, owned by you). Print it with
`bash .claude/hooks/scripts/omcustom-state-dir.sh`.

| Hook script | Trigger (PostToolUse) | Reads | Writes | Blocks? |
|---|---|---|---|---|
| `audit-log.sh` | Edit, Write, Bash, Agent | none | `~/.claude/audit.jsonl`, only with `OMCUSTOM_AUDIT_LOG=1` or `on` (off by default) | never (exit 0) |
| `context-budget-advisor.sh` | Edit, Write, Agent, Task, Read, Glob, Grep, Bash | `<state>/.claude-context-budget-$PPID` | `<state>/.claude-context-budget-$PPID`, `<state>/.claude-budget-blocked-$PPID` | exits 2 once per session when the task-type threshold is first reached (continueOnBlock feedback); otherwise exit 0 |
| `stuck-detector.sh` | Edit, Write, Bash, Task, Agent | `<state>/.claude-tool-history-$PPID` | `<state>/.claude-tool-history-$PPID`, marker folder `<history file>-advised-<hash>` | exits 2 on hard-block only |
| `content-hash-validator.sh` (PostToolUse/Read+Write; for Edit it is called by `post-edit-checks.sh`) | Read, Write | none | `<state>/.claude-content-hashes-${PPID}.d/` | never (exit 0) |
| `content-hash-validator.sh` (PreToolUse/Edit) | Edit (PreToolUse) | `<state>/.claude-content-hashes-${PPID}.d/` | none | never (exit 0) |
| `secret-filter.sh` | Bash, Read, Grep | none (scans stdin output) | none | never (exit 0) |
| `post-edit-checks.sh` | Edit | the edited file (and tsconfig for tsc) | the edited file (formatters) and, through `content-hash-validator.sh`, the hash store | never (exit 0) |

`r007-r008-drift-advisor.sh` also runs on PostToolUse. It keeps a dedup marker under `${TMPDIR:-/tmp}`; the marker for SubagentStop is a separate one, ending in `-subagentstop`.

---

## Group Classification

### Group A: State-recording (independent, parallelizable)

These hooks only WRITE to independent, non-overlapping state files.
No other hook reads their output during the same tool invocation.

- **`audit-log.sh`** → writes `~/.claude/audit.jsonl` (append-only, independent path; opt-in with `OMCUSTOM_AUDIT_LOG=1` or `on`)
- **`content-hash-validator.sh` (PostToolUse/Read+Write store mode)** → writes `<state>/.claude-content-hashes-${PPID}.d/`
  - Written on PostToolUse Read/Write, and after an Edit by `post-edit-checks.sh`; read only by PreToolUse/Edit

**Parallelizable**: Yes — each writes to a distinct file; no hook in this group reads another's output.

---

### Group B: Advisory (independent, parallelizable)

These hooks report to the model, through `additionalContext` or exit 2. They do not write shared state
that other hooks depend on within the same invocation.

- **`context-budget-advisor.sh`** → reads+writes `<state>/.claude-context-budget-$PPID`
  (self-contained counter; no other hook reads this file). The file is parsed as allow-listed
  `key=value` data and replaced via a per-instance `mktemp` + `mv -f` (#2009), so concurrent
  instances never tear it; a concurrent instance may lose an increment (last rename wins),
  which is acceptable for an advisory counter
- **`stuck-detector.sh`** → reads+writes `<state>/.claude-tool-history-$PPID` (self-contained ring buffer);
  exits 2 on hard-block — this is the **only non-advisory hook in this group**
- **`secret-filter.sh`** → reads only from stdin JSON (no filesystem state)

**Parallelizable**: Yes for `context-budget-advisor.sh`, `secret-filter.sh`.
`stuck-detector.sh` is advisory but has a hard-block code path — treat as advisory for normal
operation, but note that its exit code matters for blocking.

---

### Group C: Format and check after an Edit (ordered inside one script)

Matching hooks run in parallel, so an order between separate hooks is not guaranteed.
`post-edit-checks.sh` therefore runs these steps itself:

1. format (`prettier` for TypeScript/JavaScript, `gofmt` for Go, `ruff format` then `ruff check --fix` for Python)
2. store the content hash of the formatted file
3. check types (`tsc --noEmit` for TypeScript, `ty` for Python)

---

### Group D: Sequential (ordering required)

These hooks have explicit ordering requirements with other hooks or with the tool itself.

- **`stage-blocker.sh`** (PreToolUse/Write+Edit) — MUST run before any Write/Edit tool
  executes; blocks the tool entirely if stage check fails.
- **`content-hash-validator.sh`** (PreToolUse/Edit) — MUST run after the hash has been stored (PostToolUse Read/Write, or
  `post-edit-checks.sh` after an Edit) (cross-invocation ordering: Read invocation → Edit invocation).
- **`schema-validator.sh`** (PreToolUse/Write+Edit+Bash) — MUST run before the tool executes
  to validate tool input structure.
- **`git-delegation-guard.sh`** (PreToolUse/Agent+Task) — MUST run before agent spawn.
- **`agent-teams-advisor.sh`** (PreToolUse/Agent+Task) — MUST run before agent spawn.

The order meant here is against the tool call: these PreToolUse hooks finish before it runs.
Among themselves they run in parallel.

---

## Dependency Graph (PostToolUse hooks only)

```
stdin JSON (hook input)
       │
       ├──[A: independent writers]──────────────────────── can be parallel
       │      audit-log.sh
       │      content-hash-validator.sh (store mode: Read/Write)
       │
       ├──[B: advisory readers]──────────────────────────── can be parallel
       │      context-budget-advisor.sh
       │      secret-filter.sh
       │      stuck-detector.sh (may exit 2)
       │
       └──[C: post-edit-checks.sh]────────────────────────── serial inside the script
              format → store hash → check
```

---

## Parallel Execution

| Group | Hooks | Behaviour |
|-------|-------|-----------|
| A (state-recording) | audit-log.sh, content-hash-validator.sh (Read/Write) | Run in parallel — no read dependencies between them |
| B (advisory) | context-budget-advisor.sh, secret-filter.sh | Run in parallel — no shared output |
| B+ (advisory+block) | stuck-detector.sh | Runs in parallel with Group B; its exit code matters |
| C (after an Edit) | post-edit-checks.sh | One hook; its steps are sequential |
| D (PreToolUse gates) | stage-blocker, content-hash-validator (Edit), schema-validator, git/teams advisors | Run before the tool executes; advisors do not gate it |

**Which of them run together**: the hooks of Groups A, B and B+ do not all match the same tool call. Read the matchers in
`.claude/settings.json` (the file Claude Code loads; `hooks.json` carries the same matchers as `tool == ...` expressions):
`jq -r '.hooks.PostToolUse[] | .matcher as $m | .hooks[] | "\($m)\t\(.command)"' .claude/settings.json`.
**How the runtime runs them**: matching hooks of one event run in parallel, and the order in `hooks.json`
is not an execution order. Steps that depend on each other belong in one script (Group C).

---

## Profiling Instrumentation

Three hooks have timing instrumentation added (Issue #437):

- `.claude/hooks/scripts/audit-log.sh` (only with `OMCUSTOM_AUDIT_LOG=1` or `on`)
- `.claude/hooks/scripts/context-budget-advisor.sh`
- `.claude/hooks/scripts/stuck-detector.sh`

Each records wall-clock time (nanoseconds via `date +%s%N`) before and after execution,
appending a line to `<state>/.claude-hook-perf-${PPID}.log`:

```
[Hook Perf] audit-log.sh: 12ms
[Hook Perf] context-budget-advisor.sh: 8ms
[Hook Perf] stuck-detector.sh: 23ms
```

**Reading the perf log**:
```bash
cat "$(bash .claude/hooks/scripts/omcustom-state-dir.sh)/.claude-hook-perf-${PPID}.log"
```

**macOS note**: `date +%s%N` is available on macOS via GNU coreutils (`gdate`). The scripts
use a graceful fallback: if `date +%s%N` returns a non-numeric "0", profiling is skipped
silently (no-op, no output written).
