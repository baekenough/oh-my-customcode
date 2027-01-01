---
name: deep-verify
description: Multi-angle release quality verification using parallel expert review teams
scope: core
version: 1.1.0
user-invocable: true
effort: high
argument-hint: "[branch|PR]"
---

# /deep-verify — Multi-Angle Release Quality Verification

## Purpose

Performs deep cross-iterative verification of code changes before release, using multiple independent review perspectives to catch issues that single-pass review misses.

## Usage

```
/deep-verify [branch|PR]
```

If no argument, verifies the checked-out branch, including its uncommitted changes, against its base (usually `develop`).

## Workflow

### Round 1: Baseline Assessment
- Look at the argument before the first command. Use a pull request value only when it consists of digits alone, a branch name only when it is one line without spaces. Write anything else (spaces, several lines, options) into no command, the here-documents included: stop and report it
- Name the target and its base first. The base of a pull request is in `gh pr view {pr} --json baseRefName,headRefName` (`{pr}` is its number); otherwise it is the branch that the target will be merged into
- Gather the full diff of the target with the command below. Branch names go only into the lines between the two `END_OF_NAMES`, where the shell does not expand them; never write one into a command. If the command fails, for example because the base does not exist, stop and report it; do not review an empty or partial diff
- Run test suite, lint, and type check
- Collect results as baseline

Checked-out branch (no argument, or its own name or pull request), including uncommitted changes:

```bash
IFS= read -r base <<'END_OF_NAMES'
{base}
END_OF_NAMES
git diff --end-of-options "$(git merge-base --end-of-options "$base" HEAD)" --
```

This diff does not show new untracked files: list them with `git ls-files --others --exclude-standard` and hand the ones that belong to the change to the reviewers together with the diff.

Another branch:

```bash
{ IFS= read -r base; IFS= read -r branch; } <<'END_OF_NAMES'
{base}
{branch}
END_OF_NAMES
git diff --end-of-options "$base...$branch" --
```

Pull request that is not checked out, open or merged, of any size. Do not use `gh pr diff`: GitHub refuses it above 300 files (HTTP 406). The block asks GitHub for the two commits and lets git make the diff; it adds objects to the repository and changes no branch, no remote-tracking branch and no file:

```bash
IFS= read -r -d '' pr <<'END_OF_NUMBER'
{pr}
END_OF_NUMBER
pr=${pr%?} # without the line break at the end
case $pr in '' | *[!0-9]*) printf 'not a pull request number: %s\n' "$pr" >&2; false ;; esac &&
info=$(gh pr view "$pr" --json url,baseRefOid,headRefOid --jq '[.url, .baseRefOid, .headRefOid] | join(" ")') &&
IFS=' ' read -r url base head <<< "$info" &&
git -c credential.helper= -c credential.helper='!gh auth git-credential' fetch --quiet --no-tags --no-write-fetch-head "${url%/pull/*}" "$base" "refs/pull/$pr/head" &&
git diff --end-of-options "$base...$head" --
```

A large diff does not fit into one tool output: if the output was cut, read the rest from the saved file before you call it the full diff. Without a saved file, print it in parts: run the whole block again (its variables are gone in the next call) with `set -o pipefail` as its first line, so that a failure of git stays visible, and for example `| sed -n '501,1000p'` at the end of its last line.

If the target is not checked out, the working tree holds other code. Its test results say nothing about the target: skip the test, lint, and type check steps and Round 5, and give the verdict NEEDS REVIEW with the note "tests not run on the target".

### Round 2: Parallel Expert Review (6 agents in 2 batches)
Spawn 6 review agents, each with a different focus. Reviewers 1-4 run in parallel; reviewers 5-6 start when that batch has finished (R009: 4 concurrent agents by default, at most 5):

1. **Correctness Reviewer** — Logic errors, edge cases, off-by-one, null handling
2. **Security Reviewer** — Injection, auth bypass, data exposure, OWASP top 10
3. **Performance Reviewer** — O(n^2) loops, unbounded queries, memory leaks, missing indexes
4. **Integration Reviewer** — API contract breaks, migration safety, cross-module side effects
5. **Philosophy Reviewer** — Project concept/metaphor alignment, separation of concerns (R006), orchestrator rules (R010), advisory-first enforcement (R021), compilation metaphor integrity
6. **Regression & Performance Reviewer** — Feature regression risk, API contract preservation, query performance impact, index effectiveness, algorithm complexity at realistic scale

Each agent receives the full diff and returns findings as structured JSON:
```json
{
  "severity": "HIGH|MEDIUM|LOW",
  "file": "path/to/file",
  "line": 42,
  "finding": "description",
  "suggestion": "fix suggestion"
}
```

### Round 3: Cross-Verification
- Merge all findings from Round 2
- Deduplicate (same file+line+similar finding = 1 entry)
- For each HIGH finding: spawn a verification agent to confirm or dismiss as FALSE POSITIVE, at most 4 at a time (R009)
- Evidence-based: each confirmation must include proof (e.g., `toQuery()` output, test result)

### Round 4: FALSE POSITIVE Filter
- Remove confirmed false positives with evidence
- Remaining findings are CONFIRMED issues

### Round 5: Fix Application
- For each CONFIRMED HIGH/MEDIUM finding: spawn fix agent, one at a time. The next fix starts only when the tests have run and the previous fix is kept or undone: all fixes share the working tree and the tests, so they are not independent (R009)
- The fix agent saves its files with `fix-files.cjs` before and right after the fix, as shown below, and returns the id of the fix
- Run tests after each fix
- If a test fails that passed in the baseline: undo only this fix with `fix-files.cjs undo`, run the tests again, report as "needs manual review"
- `undo` puts the files back only if all of them are still exactly as the fix left them. If it ends with another exit code than 0, leave all files as they are and report its output
- Never undo a fix by hand, and never with `git restore`, `git checkout --` or `git reset --hard`: they also discard the uncommitted change under review and need explicit user approval (R001)

Before the first edit, from the repository root. Between the two `END_OF_FILES` stands a JSON array with every file that the fix will change, create, delete or rename (old and new name). File names go only there, never into a command: the shell would change a name like `routes/$lang/index.tsx`.

```bash
node .claude/skills/deep-verify/scripts/fix-files.cjs before <<'END_OF_FILES'
{files}
END_OF_FILES
```

The output is the `{id}` for the other commands. If the fix needs one more file, run the same command with `before {id}` and that file before editing it. A fix that edited a file without saving it first cannot be undone completely: do not run `undo`, report it.

| Step | Command |
|------|---------|
| Right after the fix, before the tests | `node .claude/skills/deep-verify/scripts/fix-files.cjs after {id}` |
| Undo the fix | `node .claude/skills/deep-verify/scripts/fix-files.cjs undo {id}` |
| After Round 6, for each fix that was kept or completely undone: delete the saved copies | `node .claude/skills/deep-verify/scripts/fix-files.cjs drop {id}` |

### Round 6: Final Verification
- Re-run full test suite
- Re-run lint and type check
- Generate summary report

### Round 7: Philosophy & Regression Gate
- Verify all changes align with project's compilation metaphor (Skills=source, Agents=artifacts, Rules=spec)
- Check separation of concerns: no agents containing skill logic, no skills with agent definitions
- Verify orchestrator rules: no new file writes from orchestrator context
- Check advisory-first: no new hard-blocking hooks introduced
- Confirm no feature regressions: existing APIs preserved, test coverage maintained
- Performance sanity: no O(n^2) on large datasets, no missing indexes for new queries
- If any CONCERN or VIOLATION found: report for manual review before release

## Regression Guards

Run these checks before declaring release READY. Any match is a release blocker.

| Guard | Severity | Remediation |
|-------|----------|-------------|
| Residual deprecated `/tmp` sensitive-path bypass narrative | **BLOCK** | Remove the deprecated temp-script bypass narrative — it was retired in CC v2.1.121 (#1101). Under the `bypassPermissions` permission mode, write directly to `.claude/` with Write/Edit. See R006 "Sensitive Path Handling" |

Detection command, from the repository root:

```bash
set -- .claude/skills .claude/agents
# The copies exist only in the oh-my-customcode repository
[ -d templates/.claude ] && set -- "$@" "templates/${1}" "templates/${2}"
grep -rnE -e 'regardless of[[:space:]]+.?bypassPermissions' \
  -e '(MUST|MANDATORY|Mandatory).{0,80}/tmp/\*\.sh' \
  -e '/tmp/\*\.sh.{0,80}(MANDATORY|MUST be used|bypass script)' "$@"
```

- Exit code 0: the lines shown block the release
- Exit code 1: no match, the guard passes
- Any other exit code: the check itself failed, for example because a directory is missing. Report it and do not count the guard as passed

> **Why**: The temp-script sensitive-path bypass for `.claude/` paths was deprecated in CC v2.1.121 (2026-04-28, #1101). Direct Write/Edit/Bash on `.claude/**` works under the `bypassPermissions` permission mode; only catastrophic shell operations (`rm -rf /`) remain independently blocked. Residual bypass procedures or false "guard blocks bypassPermissions" claims in skills/agents are now defects — this guard catches them with a cheap deterministic grep (R023 shift-left: catch stale platform procedures before they reach expensive review).

## Output Format

```
╔══════════════════════════════════════════════════════╗
║  Deep Verification Report                            ║
╠══════════════════════════════════════════════════════╣
║  Branch: {branch}                                    ║
║  Commits: {count}                                    ║
║  Files changed: {count}                              ║
╠══════════════════════════════════════════════════════╣
║  Findings:                                           ║
║    HIGH:   {n} ({confirmed} confirmed, {fp} FP)      ║
║    MEDIUM: {n} ({confirmed} confirmed, {fp} FP)      ║
║    LOW:    {n}                                       ║
╠══════════════════════════════════════════════════════╣
║  Fixes Applied: {n}                                  ║
║  Tests: {pass}/{total} passing                       ║
║  Verdict: READY / NEEDS REVIEW / BLOCKED             ║
║  Philosophy: ALIGNED / {n} CONCERNS                  ║
║  Regression: CLEAN / {n} RISKS                       ║
╚══════════════════════════════════════════════════════╝
```

## Notes

- Round 2 agents use `model: sonnet` for cost efficiency
- Round 3 verification agents use `model: opus` for reasoning depth
- FALSE POSITIVE filtering is critical — previous releases showed 80%+ FP rate on automated review
- This skill replaces ad-hoc cross-verification with a repeatable process
- Round 7 philosophy check references CLAUDE.md architecture section and R006/R010/R021 rules
- Regression check compares function signatures, export lists, and test counts against develop baseline

## Permission Mode

Pass `mode: "bypassPermissions"` on Agent calls for compatibility: it is required on CC < 2.1.212 (the per-call default, `acceptEdits`, overrides agent frontmatter `permissionMode`) and ignored on 2.1.212+, where subagents inherit the parent session's permission mode (agent frontmatter `permissionMode` applies only when the parent is in `default` or `dontAsk`, and never raises the mode to `bypassPermissions`). Verify the effective mode before unattended runs: see R010 "Universal bypassPermissions".
