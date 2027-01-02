---
name: omcustom:sauron-watch
description: Full R017 verification (5+3 rounds) before commit and every push
scope: harness
disable-model-invocation: true
user-invocable: true
---

# Sauron Watch Skill

Execute full R017 verification process with 5 rounds of manager agent verification and 3 rounds of deep review.

## Purpose

Ensure complete synchronization of agents, skills, documentation, and project structure before committing changes and before every push.

## Workflow

**Read-only check forms (all phases)**: verification steps run only the read-only check form of a sync command, for example `bun run sync:hooks -- --check` (exit 1 on drift or error; it writes no settings file, only a scratch copy under the OS temp directory that it removes), never the write-capable form (`bun run sync:hooks`). A write-capable sync is a fix, so it belongs only to the fix items (the Round 1-4 "Fix" items and Phase 3 auto-fix) and only when the delegation allows edits. When the delegation forbids edits, no phase fixes in place (Round 1-4 fix items and Phase 3 auto-fix): report drift instead. When edits are allowed and a fix changes files, mgr-sauron neither commits nor re-dispatches itself ("Subagents MUST NOT spawn other subagents", R010 Core Rule): it reports the changed files and returns to the orchestrator, which delegates the commit to mgr-gitnerd (R010) and re-dispatches the watch. On a push-gate run, the watch re-runs on the new HEAD after that commit (R017 push gate); on a commit-gate run, the watch re-runs on the final tree before the commit (R017 Post-Gate Scope-Expansion Re-Run). (Where the verdict file goes: see 「Output Format」 below.)

### Phase 1: Manager Agent Verification (5 rounds)

#### Round 1-2: Basic Checks
```
□ mgr-supplier:audit - Check all agent dependencies and skill refs
□ mgr-updater:docs - Verify documentation sync
□ Fix any issues found
```

#### Round 3-4: Re-verify + Update

**Conditional skip (R023 shift-left, no loss)**: If Round 1-2 returned **0 issues** (both `mgr-supplier:audit` and `mgr-updater:docs` clean), SKIP Round 3-4 entirely — there is nothing to re-verify. If Round 1-2 found ANY issue (including auto-fixed ones), Round 3-4 MUST run in full to confirm the fix.

```
□ mgr-supplier:audit - Re-verify after fixes
□ mgr-updater:docs - Re-run and apply any detected changes
□ Fix any remaining issues
```

#### Round 5: Final Count Verification

**Deterministic-script substitution (R023 shift-left, no loss)**: The items below marked `[script]` are already covered by existing deterministic scripts (each item names its own). For those items, RUN the script and consume its PASS/FAIL result instead of re-deriving the same check via an LLM re-spawn. Run `verify-template-sync.sh`, `verify-wiki-sync.sh` and `verify-version-sync.sh` with `CI=true` in front: without it, a check that could not run is only a warning and the script can still exit 0. Items without `[script]` have no deterministic equivalent (semantic/philosophy checks) and MUST still be verified directly.

```
□ [script] Agent count matches: CLAUDE.md vs actual .md files (pre-commit coverage / validate-docs.ts)
□ [script] Skill count matches: CLAUDE.md vs actual SKILL.md files (pre-commit coverage / validate-docs.ts)
□ Memory field distribution reported (informational; `memory` is optional per R006, a missing field is not a finding)
□ [script] Hook/context/guide/rule counts match (validate-docs.ts / verify-version-sync.sh)
□ All frontmatter valid
□ All skill refs exist
□ `memory` scope valid (project|user|local) when present; absence is not a finding (R006: optional)
□ Routing patterns updated
□ [script] R006 Context Fork Criteria list matches actual SKILL.md frontmatter
  (run `bash .github/scripts/verify-fork-list.sh`)
□ [script] templates/ mirror byte-identical to source (verify-template-sync.sh)
□ [script] `.omcustom.lock.json` matches the tree (`bun run scripts/sync-source-lockfile.ts --check`,
  read-only; CI's Version Sync job runs it). On failure the fix is `bun run build`, then stage
  `.omcustom.lock.json`. oh-my-customcode source repo only: skip when the script does not exist.
□ [script] Dependency security audit, if the repository has `.github/scripts/security-audit.sh`:
  run `bash .github/scripts/security-audit.sh` (needs the package registry). Any non-zero exit,
  including a failed request or an unfinished audit, is not a pass (#2146).
□ [script] wiki pages current vs source (verify-wiki-sync.sh)
□ [script] No template orphans in installed projects: consume the `Orphans` result of `omcustom doctor`
  (files on disk listed in `templates/retired-template-paths.json`; reports whether `omcustom update`
  removes them or manual review is needed). "lock N/N match" alone is NOT evidence of no leftovers —
  owned leftovers appear as matching entries (locks before v2.0.20 also list unowned ones), and unowned leftovers on v2.0.20+ locks are absent. In the oh-my-customcode source repo this item
  is covered by `verify-template-sync.sh` mirror parity.
```

### Phase 2: Deep Review (3 rounds)

#### Deep Round 1: Workflow Alignment
```
□ Agent workflows match purpose
□ Command definitions match implementations
□ Routing skill patterns are valid
□ All routing skills have complete agent mappings
```

#### Structural Lint Rules

In addition to workflow alignment checks, verify these structural invariants:

**Lint 1: Routing Coverage**
```
For each agent in .claude/agents/*.md:
  Check if agent name appears in at least one routing skill:
    - secretary-routing/SKILL.md
    - dev-lead-routing/SKILL.md
    - de-lead-routing/SKILL.md
    - qa-lead-routing/SKILL.md

  If not found in any routing skill:
    WARN: "{agent} is unreachable — not referenced in any routing skill"
```

**Lint 2: Orphan Skill Detection**
```
For each skill in .claude/skills/*/SKILL.md:
  Check if skill name appears in:
    - Any agent's skills: [] frontmatter field
    - Any routing skill's content
    - CLAUDE.md command table (for user-invocable skills)

  If not referenced anywhere:
    WARN: "{skill} is orphaned — not referenced by any agent or routing skill"
```

**Lint 3: Circular Dependency Check**
```
Build dependency graph:
  For each agent → extract skills: [] references
  For each skill → extract only agents that the skill really starts or delegates work to.
    A name is no edge when the text only introduces an owner, forbids or returns work, or
    gives an example.

  Detect cycles: agent-A → skill-X → agent-A
  If a cycle is found, read both texts: it is an ERROR only when the delegation really comes
  back to its start.
    ERROR: "Circular dependency: {cycle path}"
```

**Lint 4: Context Fork Cap Verification**
```
Run `bash .github/scripts/verify-fork-list.sh` and take the count from its line
"Actual fork skill count: N". Do not search the skill texts for the words: several
skills mention them in the body without being fork skills.
  If the script does not exist (projects other than the oh-my-customcode source repo):
    awk '{ sub(/\r$/, "") } FNR == 1 { inside = ($(0) == "---"); next } inside && /^---[ \t]*$/ { inside = 0 } inside && /^context:[ \t]*["\047]?fork["\047]?[ \t]*(#.*)?$/ { inside = 0; n++ } END { print n + 0 }' .claude/skills/*/SKILL.md
    It reads the frontmatter only, by the same rules as the script. If it prints an error, the
    count is unknown: report that, not 0.

  Exit 1 of the script with the count line means that R006 states another count (Round 5 item
  above). Without that line the script itself failed: report its error, the count is unknown.
  If count > 12:
    ERROR: "Context fork cap exceeded: {count}/12"
  If count >= 8:
    WARN: "Context fork usage high: {count}/12 — only {12-count} slots remaining"
```

All structural lints are **advisory** (WARN level) except circular dependencies and fork cap exceeded (ERROR level — should block commit).

#### Deep Round 2: Reference Verification
```
□ All skill references exist
□ All agent frontmatter valid
□ memory field value valid (user | project | local) when present; missing `memory` is not a finding (R006: optional)
□ No orphaned agents
□ No circular references
```

#### Deep Round 3: Philosophy Compliance
```
□ R006: Agent design rules (`memory` is an optional field)
□ R007: Agent identification rules
□ R008: Tool identification rules
□ R009: Parallel execution rules
□ R010: Orchestrator coordination rules
□ R011: Memory integration (native-first architecture)
□ All MUST rules enforced, SHOULD rules recommended
```

#### Spec Density Check (Advisory)

Check each agent's body-to-skill ratio to detect agents with too much inline implementation detail:

```
For each agent in .claude/agents/*.md:
  agent_body_LOC = count non-frontmatter, non-blank lines in agent body
  referenced_skills = extract skills from frontmatter skills: field
  total_skill_LOC = sum of LOC in each referenced SKILL.md

  if total_skill_LOC > 0:
    spec_density = agent_body_LOC / total_skill_LOC
    if spec_density > 0.5:
      WARN: "{agent} has spec density {spec_density:.2f} — consider extracting inline details to skills"
  else:
    if agent_body_LOC > 50:
      INFO: "{agent} has {agent_body_LOC} LOC with no skill references — consider creating skills"
```

**Thresholds**:
| Density | Status | Meaning |
|---------|--------|---------|
| ≤ 0.3 | Good | Agent properly delegates to skills |
| 0.3-0.5 | OK | Acceptable inline detail |
| > 0.5 | WARNING | Too much implementation in agent body |

This check is **advisory only** — it does not block commits.

### Phase 2.5: Documentation Accuracy
```
□ Every agent name in CLAUDE.md matches actual filename
□ All counts cross-verified against filesystem
□ Every slash command has corresponding skill
□ Every agent reachable through routing skills
```

### Phase 3: Fix Issues
```
□ Auto-fix: count mismatches, missing fields
□ Report for mgr-creator (R010 Protected Paths): wrong references in agent and skill files
□ Report: missing files, invalid scopes, philosophy violations
□ Re-run verification whenever a fix changed files (see the Workflow paragraph)
```

### Phase 4: Commit Ready
```
□ All verification passed
□ Ready to delegate to mgr-gitnerd for commit
```

## Output Format

```
[mgr-sauron:watch]

Starting full R017 verification...

═══════════════════════════════════════════════════════════
 PHASE 1: Manager Agent Verification (5 rounds)
═══════════════════════════════════════════════════════════

[Round 1/5] mgr-supplier:audit
  ✓ 49 agents checked, 0 issues

[Round 2/5] mgr-updater:docs
  ✓ Documentation sync: OK

[Round 3/5] Re-verify: mgr-supplier:audit
  ✓ All dependencies valid

[Round 4/5] Re-verify: mgr-updater:docs
  ✓ No changes needed

[Round 5/5] Final count verification
  ✓ Agents: 41/41 match
  ✓ Skills: 55/55 match
  ✓ All frontmatter valid
  ✓ All skill refs valid
  ✓ memory scopes valid where present
  ✓ No template orphans (omcustom doctor: Orphans)
  ✓ .omcustom.lock.json up to date (source repo only)

═══════════════════════════════════════════════════════════
 PHASE 2: Deep Review (3 rounds)
═══════════════════════════════════════════════════════════

[Round 1/3] Workflow alignment
  ✓ All routing skills have complete agent mappings
  ✓ Command definitions match implementations

[Round 2/3] Reference verification
  ✓ All skill references valid
  ✓ No orphaned agents

[Round 3/3] Philosophy compliance
  ✓ R006 separation enforced
  ✓ R009 parallel execution enabled
  ✓ R010 orchestrator coordination documented
  ✓ R007/R008 identification rules present

═══════════════════════════════════════════════════════════
 VERIFICATION COMPLETE
═══════════════════════════════════════════════════════════

CI jobs whose local equivalent was not run: <job names>|none|no CI workflow
Status: ✓ ALL CHECKS PASSED
HEAD: <git rev-parse HEAD>
Tree: clean|dirty
Verdict: PASS|FAIL

Ready to commit (or, for a push-gate run, to push this HEAD). 진행할까요?
```

The `CI jobs whose local equivalent was not run:` line is a fixed report item: every report carries it, whatever the verdict. Read the job names from the project's CI workflow files (`.github/workflows/`), and list each job a push or pull request runs whose local equivalent command this watch did not run. Write `none` when every job's equivalent ran, and `no CI workflow` when the project has no workflow. A listed job does not change the `Verdict:` by itself (#2082), except a required check (read with `gh api repos/{owner}/{repo}/branches/<base>/protection/required_status_checks --jq .contexts`) that has a local equivalent: unless every command of that job has passed on the verified tree at the CI standard or stricter (exit code, thresholds), run by this watch or supplied as evidence, the verdict is not PASS (#2146). At the commit gate only, a command the pre-commit hook will run on this commit at that standard does not block (list the job as `<job> (left to the pre-commit hook)`); the push gate needs evidence for the same HEAD (the hook's log or a run). What the hook skips or relaxes needs separate evidence, for example a sub-project check it never calls, a worktree's typecheck-only mode, a test exit code it tolerates, or a lowered coverage floor (comparing the log's coverage with the CI floor suffices for that). The Round 5 audit item has no such exception. If the list cannot be read, treat every job with a local equivalent as required; a job that needs a container, a local registry, a server or secrets has none.

`HEAD:` is `git rev-parse HEAD` taken after 「Phase 3: Fix Issues」, and `Tree:` is `clean` only when `git status --porcelain --untracked-files=no` prints nothing (tracked changes only). `Verdict: PASS` with `Tree: dirty` is not push-eligible. mgr-sauron writes this report to `.claude/outputs/sessions/{YYYY-MM-DD}/sauron-<short HEAD>.md` and returns that path, which a push delegation to mgr-gitnerd must cite (R017, #1993). When the delegation names another location for the verdict file (for example a `mktemp -d` directory), mgr-sauron writes the report there instead and returns that path; the `HEAD:`, `Tree:` and `Verdict:` lines are unchanged (#2035). That directory stays until the push that cites it has read the verdict file; after that its maker removes it (R002 「File Access」, R009: only what the agent made itself, by exact path, deleted as the temp file exception of R001 says). A directory of uncertain origin stays and is reported.

## Related

- R017: Sync Verification Rules
- mgr-gitnerd: Git operations agent
