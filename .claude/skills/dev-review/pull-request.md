# Review of a pull request (`dev-review --pr <number>`)

Analyzes a pull request and suggests targeted improvements.

## Opt-In Safeguards

**Strictly opt-in** — never runs automatically. User must explicitly request PR improvement.

- **NEVER** auto-activates on PR creation
- **NEVER** pushes changes without user approval
- **NEVER** modifies PR description or labels without approval
- Report mode is default; changes require explicit "apply" command
- All git operations go through mgr-gitnerd (R010)

**Advisory-only** — suggests improvements, never force-pushes or modifies PRs without approval (R010).

## Activation

| Trigger | Behavior |
|---------|----------|
| User says "improve this PR" | Activate analysis |
| User says "review PR #N" | Activate analysis |
| PR created automatically | Do NOT activate (opt-in only) |
| CI fails on PR | Suggest activation, do not auto-run |

## Limits

- Analyzes only the PR diff, not the entire codebase
- Max 50 files per analysis (skip larger PRs with warning)
- At most 20 findings in a report; the user can ask for more, up to 50
- Does not run tests (delegates to qa-engineer if needed)
- Cannot detect architectural issues (review the files with `dev-review` for that)

## Workflow

```
1. Look at the value of --pr before the first command. Use it only when it consists of
   digits alone. Write anything else (spaces, several lines, options) into no command,
   here-documents included: stop and report it.
   Then read the size: gh pr view <number> --json changedFiles. Above the file limit (see
   "Limits"): warn and stop. Then fetch the PR diff (via mgr-gitnerd) with the block for
   a pull request that is not checked out, in Round 1 of
   .claude/skills/deep-verify/SKILL.md. Not with gh pr diff: GitHub refuses large
   diffs (HTTP 406)
2. Run the pre-flight guards of SKILL.md. If the PR is not checked out, judge them on
   the diff: the files on disk are another state
3. Categorize changes by type:
   - New code → check patterns, naming, structure
   - Modified code → check consistency, regression risk
   - Deleted code → check for orphaned references
4. Run improvement checks (see checklist below), with the expert agents of
   "Agent Selection" in SKILL.md
5. Generate improvement report
6. Only after the user has said what to apply: delegate the fixes to specialist agents
   (R010), then mgr-gitnerd creates the follow-up commit(s)
```

## Improvement Checklist

| Category | Checks |
|----------|--------|
| **Code Quality** | Naming consistency, dead code, duplication, complexity |
| **Type Safety** | Missing types, `any` usage, assertion safety |
| **Error Handling** | Unhandled promises, missing try-catch, error propagation |
| **Testing** | Missing test coverage for new functions, edge cases |
| **Documentation** | Missing JSDoc for public APIs, outdated README refs |
| **Security** | Hardcoded values, injection risks, permission checks |
| **Performance** | Unnecessary re-renders, N+1 queries, missing indexes |

## Improvement Modes

| Mode | Behavior |
|------|----------|
| `all` | Apply all suggested improvements |
| `select` | User picks which improvements to apply |
| `report` | Report only, no changes (default) |

## Report Format

```
[PR Auto-Improve] PR #{number} — {title}
├── Files analyzed: {count}
├── Improvements found: {count}
│
├── [Code Quality] ({count} items)
│   ├── {file:line} — {description}
│   └── {file:line} — {description}
│
├── [Testing] ({count} items)
│   └── {file} — Missing test for {function}
│
├── [Documentation] ({count} items)
│   └── {file:line} — {description}
│
└── Estimated effort: {low|medium|high}

No changes made. To apply them, say "apply all" or "apply" with the numbers or files you select.
```

## Fixes

- Agents: the table "Agent Selection" in `SKILL.md`; test files go to `qa-engineer`, docs and README to `arch-documenter`
- Multiple file fixes execute in parallel (R009); 3+ fix agents → Agent Teams for coordination, when it is available (R018)
- Critical fixes can go through the code preset of `evaluator-optimizer`
- Full transparency on what improvements are suggested and why (R015)
