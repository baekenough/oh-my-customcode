---
name: omcustom:auto-improve
description: Apply verified improvement suggestions from eval-core analysis to omcustom configuration
scope: package
user-invocable: true
effort: high
---

# /omcustom:auto-improve — Automated Improvement Workflow

## Purpose

Reads improvement suggestions from eval-core analysis, lets the user select which to apply, applies changes in an isolated worktree with sauron verification, and creates a PR for review.

## Usage

```
/omcustom:auto-improve              # Interactive selection from pending suggestions
```

## Prerequisites

- The oh-my-customcode repository: eval-core is a workspace package that other projects do not have. If `packages/eval-core/src/cli/index.ts` is missing, say so and exit
- eval-core analysis data exists (if empty, run `/omcustom-improve-report` first when installed; otherwise `bun run packages/eval-core/src/cli/index.ts analyze --format markdown` shows the same report). Without `packages/` neither works: the line above applies
- At least one improvement suggestion, or an action that an earlier run left unfinished

## Workflow

`{root}` below is the absolute path of the main checkout (`git rev-parse --show-toplevel` before Step 3). Keep using it inside the worktree: a worktree has no `node_modules`, so its own copy of the CLI does not start.

### Step 1: Read Suggestions

Nothing is saved in Steps 1 to 3.

1. Run `bun run {root}/packages/eval-core/src/cli/index.ts analyze --format json` via Bash. Its stdout is one JSON document; notices go to stderr, so do not merge the two (`2>&1`). The `suggestions` are the current ones, each with its `key`
2. Run `bun run {root}/packages/eval-core/src/cli/index.ts actions list --status approved --format json` and the same with `--status proposed`: these are leftovers of earlier runs, each with its `id` and `key`
3. If both are empty: display "No improvement suggestions available" and exit

### Step 2: Display & Select

Display numbered list:
```
[Auto-Improve] Available suggestions:
  1. [HIGH] agent:lang-golang-expert — Escalate model sonnet→opus (3 failures in 5 uses)
  2. [MED]  routing:dev-lead-routing — Add Flutter keyword mapping (2 routing misses)
  3. [LOW]  skill:systematic-debugging — Add timeout guard (1 timeout in 10 uses)
Left over from earlier runs:
  4. [MED]  skill:dev-review — approved 2026-12-01, not finished

Select items: [1,2,3] / "all" / "cancel"
```

**Self-reference filter**: Exclude items where targetName matches:
- `omcustom-auto-improve`, `auto-improve`
- `pipeline/reference/pipeline-guards.md`, `evaluator-optimizer`
- Any item targeting this skill itself

A leftover and a current suggestion with the same `key` are the same item: show it once, as the leftover. Everything else is its own entry, also when target and action are the same: the source or the reported issue differs.

### Step 3: Worktree Isolation

- Use `EnterWorktree` tool with name `auto-improve-{YYYYMMDD}`
- Creates isolated branch from HEAD

### Step 4: Record the Approval

Only now, with the worktree in place, save what the user selected:
1. Current suggestions: `bun run {root}/packages/eval-core/src/cli/index.ts actions approve <key>...`. It saves these and no others, as `approved`, and prints a JSON array with the `id` of each `key`
2. Leftovers in `proposed` status: `bun run {root}/packages/eval-core/src/cli/index.ts actions set-status approved <id>...`. Leftovers in `approved` status need no change
3. Display: `[Approved] {N} items selected for application`

Both commands change all given items or none, and exit with 1 on an error. If a key is no longer known, go back to Step 1 and ask again. `set-status` allows `proposed` → `approved` and `approved` → `applied` or `rejected`.

### Step 5: Apply Changes

Map each approved item to the appropriate subagent by `targetType`:

| targetType | Agent | Action |
|------------|-------|--------|
| agent | mgr-creator | Modify agent frontmatter/body |
| skill | mgr-creator | Revise skill SKILL.md (R010 Protected Paths) |
| routing | mgr-creator | Update routing patterns (R010 Protected Paths) |
| agent with `actionType: escalate` | mgr-creator | Update model field in agent frontmatter (R010 Protected Paths) |
| rule | arch-documenter | Revise the rule file in `.claude/rules/` (R010: `mgr-updater` cannot edit rules). It has no Bash, so collect the evidence for it first |

Spawn agents in parallel (R009: default 4, hard cap 5). Each agent receives:
- Action description and evidence data
- Target file path
- Specific modification instructions

If an item cannot be applied, have the same agent take back its partial edits, set the item to `rejected` (`bun run {root}/packages/eval-core/src/cli/index.ts actions set-status rejected <id>`) and continue with the others. From here on, "the applied items" are the remaining ones. If none remains, `ExitWorktree(remove)` and report.

### Step 6: Verification (before the commit)

1. Delegate to mgr-sauron: full R017 verification
2. If **PASS**: proceed to Step 7
3. If **FAIL**: display failures, offer options:
   - `fix` → re-apply with sauron feedback (max 2 cycles)
   - `reject` → transition the applied items to `rejected` (`actions set-status rejected <id>...`), ExitWorktree(remove)
   - `manual` → keep worktree for user inspection

### Step 7: PR & Finalize

1. Delegate to mgr-gitnerd: commit in the worktree branch, no push yet
2. Delegate to mgr-sauron: a second full verification, on the clean committed tree (R017: every push). Continue only when its verdict says `Verdict: PASS` and `Tree: clean`, and its `HEAD:` equals `git rev-parse HEAD`. On FAIL, go back to the options of Step 6 (same limit of 2 cycles); a fix is a new commit and needs a new verification
3. Delegate to mgr-gitnerd, with the path of the verdict file and its Verdict line: push that HEAD + create PR
   - Title: `chore(auto-improve): apply {N} improvement suggestions`
   - Body: table of applied items with evidence
4. Transition the applied items, without the rejected ones, to `applied`: `bun run {root}/packages/eval-core/src/cli/index.ts actions set-status applied <id>...` (it records the `appliedAt` timestamp; the table has no field for the PR URL)
5. `ExitWorktree(action: "keep")` — keep branch for PR
6. Display PR URL to user

## Safety Guards

| Guard | Implementation |
|-------|---------------|
| Self-reference prevention | Blocklist filter in Step 2 |
| User approval gate | Step 2 interactive selection |
| Worktree isolation | Step 3 EnterWorktree |
| Sauron verification | Mandatory pass twice: Step 6 before the commit, Step 7 on the commit before the push |
| PR-based merge | Step 7 — no direct push to develop |
| Max items per run | 20 default, 50 hard cap |
| Max fix cycles | 2 retries before rejection |
| Rollback | `git revert` via mgr-gitnerd post-merge |

## Error Handling

| Scenario | Action |
|----------|--------|
| No suggestions available | Display message, exit |
| User cancels selection | Exit, nothing was saved |
| Sauron verification fails 2x | Reject the applied items, cleanup worktree |
| Agent application error | Mark individual item as rejected, continue others |
| EnterWorktree fails | Report error, exit, nothing was saved |
| Run stops after Step 4 | The items stay `approved`; the next run offers them as leftovers |

## Display Format

```
[Auto-Improve] Starting improvement workflow
├── Suggestions: {N} available ({high}H/{medium}M/{low}L confidence)
├── Self-reference filtered: {count} items excluded
└── Select items to apply: [1,2,3] or "all" or "cancel"

[Auto-Improve] Applying {N} improvements in worktree
├── Worktree: auto-improve-{date}
├── Agents: {count} parallel
└── Pipeline guards: max 20 items, 2 retry cycles

[Auto-Improve] Verification
├── Sauron before commit: {PASS|FAIL}
├── Sauron before push: {PASS|FAIL} (HEAD {sha})
├── PR: #{number} created
└── Status: {N} items → applied
```
