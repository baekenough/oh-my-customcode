---
name: pipeline
description: Invoke and resume YAML-defined pipelines by name — /pipeline auto-dev runs the full release pipeline
scope: harness
user-invocable: true
effort: high
argument-hint: "<pipeline-name> | status [name] | resume [name] | (no args to list available)"
source:
  type: external
  origin: github
  url: https://github.com/baekenough/baekenough-skills
  version: 1.0.0
---

# /pipeline — Pipeline Invocation

## Usage

```
/pipeline auto-dev          # Run the auto-dev pipeline
/pipeline                   # List available pipelines
/pipeline resume [name]     # Resume a halted pipeline
/pipeline status [name]     # Show pipeline state (read-only)
```

## Behavior

`status` and `resume` are reserved words: check the first argument for them before looking up a pipeline name. No workflow may be named `status` or `resume`.

### List Mode (no arguments or --list flag)

Pipelines are read only from this skill's own folder, `.claude/skills/pipeline/workflows/`. A `workflows/` folder in the project root is not read.

1. Read the top-level fields of each pipeline file, without its steps:
   ```bash
   # BEGIN list-pipelines (ONE Bash call)
   root=$(git rev-parse --show-toplevel 2>/dev/null) || root=.
   dir="$root/.claude/skills/pipeline/workflows"
   [ -d "$dir" ] || { echo "[pipeline] HALT: $dir does not exist, the installation is incomplete" >&2; exit 1; }
   files=$(find "$dir" -maxdepth 1 -type f -name '*.yaml') || exit 1
   files=$(printf '%s\n' "$files" | sort) || { echo "[pipeline] HALT: sort failed" >&2; exit 1; }
   printf '%s\n' "$files" | while IFS= read -r f; do
     [ -n "$f" ] || continue
     echo "== ${f##*/}"
     awk '/^[^ #-]/ { show = !/^steps:/ } show && !/^#/ && NF' "$f" || exit 1
   done
   # END list-pipelines
   ```
2. Under the heading `Available pipelines:` show one line `  {name} — {description}` for each file, read as YAML as in Run Mode. For a file without `name`: `  {filename} — (parse error, skipped)`
3. If it prints nothing, display: "No pipelines found in .claude/skills/pipeline/workflows/." A HALT line is a failed search, not an empty list: report it

### Run Mode (with pipeline name)

1. Validate pipeline exists: `.claude/skills/pipeline/workflows/{name}.yaml`
2. Load and validate YAML structure:
   - Required fields: `name`, `description`, `steps[]`
   - Each step has exactly one of `skill:`, `prompt:`, `prompt_file:` and `parallel:`. The steps inside `parallel:` follow the same rule, but have no `parallel:` of their own
   - Only a skill step may have `args:`
   - Any step may have `read:`, a list of `file:` and `when:`
   - The paths in `prompt_file:` and `read:` are relative to `workflows/`, neither absolute nor with `..`, and every file exists. Check all of them now: if one is missing, name it and stop, before any state file is written
   - Referenced skills exist in `.claude/skills/`
   - Skill names must match `^[a-z0-9-]+$` (kebab-case only) — reject path traversal attempts
3. Run the scan of Resume Mode step 1. If it shows an unfinished run of this pipeline in `this-session` or `ended-session`, ask whether to resume it, to start a new run or to stop. In an unattended run, start a new run and report the file. A new run never changes the file of another run
4. Announce: `[Pipeline] Starting {name} — {step_count} steps`, read the files of the first step (step 5), and save the state file (「State Tracking」) before the first step
5. Execute steps top-to-bottom, saving the state again before each step:
   - **Files of a step** (`prompt_file:`, `read:`): Read the file in `prompt_file:` and the files with `when: always` completely before the step does anything, the save of the state in front of it included, and each other file before its condition becomes true. After a compaction or a resume every condition counts as true: read `{name}.yaml`, then the file in `prompt_file:` and all files in `read:` of the step that goes on. Otherwise a file need not be read again only while its full text still stands in the conversation: a summary, shortened tool output or the memory of having read it is not enough. When in doubt, read it. If a file cannot be read, stop
   - **Skill steps** (`skill: name`): Invoke via Skill tool — `Skill(skill: "{name}")`, or `Skill(skill: "{name}", args: "{args}")` when the step has `args:`. Replace each `{outputs.<key>}` in it with the value from `outputs` (「State Tracking」), a list as numbers separated by spaces. If a value is missing or empty, the step fails: never call the skill without its arguments
   - **Prompt steps** (`prompt: text`, or `prompt_file: file` that holds the text): Execute the described action using appropriate agents/tools
   - **Foreach steps** (`foreach: collection`): Iterate over collection from previous step output
   - **Parallel steps** (`parallel: [step1, step2]`): Execute contained steps concurrently using Agent tool. Each parallel step runs as an independent Agent. Max 4 concurrent (R009 default; its hard cap is 5). Steps within a parallel block MUST be independent (no shared state, no sequential dependencies). Dependencies between parallel and non-parallel steps use `depends_on:` field.
   - **Agent mode**: Pass `mode: "bypassPermissions"` on Agent calls for compatibility: it is required on CC < 2.1.212 (the per-call default, `acceptEdits`, overrides agent frontmatter `permissionMode`) and ignored on 2.1.212+, where subagents inherit the parent session's permission mode (agent frontmatter `permissionMode` applies only when the parent is in `default` or `dontAsk`, and never raises the mode to `bypassPermissions`). Verify the effective mode before unattended runs: see R010 "Universal bypassPermissions".
6. After the last step delete the state file, after a failure save it as `halted`. Then report completion or failure

### Resume Mode (/pipeline resume [name])

1. Find the state files (`<state dir>` is the absolute path printed by `.claude/hooks/scripts/omcustom-state-dir.sh`; if the helper fails, report it and stop). Each line shows owner, status, pipeline name, index of the current step, start time and file:
   ```bash
   # BEGIN pipeline-state-scan (ONE Bash call, reads only)
   root=$(git rev-parse --show-toplevel 2>/dev/null) || root=$(pwd -P)
   d=$(bash "$root/.claude/hooks/scripts/omcustom-state-dir.sh") || exit 1
   find "$d/" -maxdepth 1 -type f -name '.claude-pipeline-*-*.json' | sort | while IFS= read -r f; do
     pid=${f##*-}; pid=${pid%.json}
     case "$pid" in '' | *[!0-9]*) continue ;; esac
     if ! jq -e '.project' "$f" >/dev/null 2>&1; then owner=no-project
     elif [ "$pid" = "$PPID" ]; then owner=this-session
     elif ! ps -p "$PPID" >/dev/null 2>&1; then owner=unknown
     elif ps -p "$pid" >/dev/null 2>&1; then owner=other-session
     else owner=ended-session; fi
     jq -r --arg owner "$owner" --arg root "$root" --arg file "$f" 'select($owner == "no-project" or .project == $root) | [$owner, .status, .pipeline, (.current_step | tostring), .started, $file] | @tsv' "$f" || printf 'unreadable\t%s\n' "$f"
   done
   # END pipeline-state-scan
   ```
2. Keep only the files whose owner is `this-session` or `ended-session` and whose status is `halted` or `running` and, when a name is given, whose pipeline name matches it. `running` here means that the run was cut off (a killed process or an interrupt). `other-session` and `unknown` files may belong to a live run, and a `no-project` file does not say which repository it belongs to: report them, never touch them
3. If none is left: report that no pipeline to resume (of that name) was found, and stop
4. If several are left, also several of one name: show file and start time of each and ask which one
5. Display pipeline name, status, the failed or interrupted step, and the error message if there is one
6. Options:
   - **Retry** — Re-execute that step. An interrupted step may have done part of its work: check its side effects (branches, commits, issue and PR changes) before you repeat it
   - **Skip** — Mark that step as skipped, continue to next. Offer it only for a step that contains no gate and whose result no later step needs (`depends_on:`, `{outputs.<key>}`); in `auto-dev` that is none
   - **Abort** — Delete state file, cancel pipeline
7. On resume, in this order:
   1. Read first, before any delegation, gate or query: load and check `{name}.yaml` (Run Mode step 2), then read all files of the step that goes on, whatever their `when:` says (Run Mode step 5)
   2. Take over an `ended-session` file: `tracker-checkpoint` renames it so that its name ends with this session's PPID, without overwriting anything. If that fails (the new name exists, or another session was faster), change nothing, report it and stop
   3. A gate that passed before the interruption does not count any more, also when its step is `completed`: tests, coverage, security audit, reviews, `mgr-sauron:watch`, trust and path checks, user confirmations. Run each of them again on the current tree before the first step that relies on it, with the text of the file that holds it, never from memory. The comment at the top of `{name}.yaml` names that file. If it does not, read all files of the step that the gate belongs to
   4. Determine again what the state file does not hold, for example the issue data behind the numbers in `outputs`. Issue text comes after its trust check
   5. Execute from that step

Never offer retry, skip, or abort for a pipeline other than the one asked for.

### Status Mode (/pipeline status [name])

Reads only: it changes no pipeline state and no checkpoint, although the helper may create the default state folder.

1. Find the state files as in Resume Mode step 1, limited to the given name if there is one
2. Report each file's owner, pipeline name, status, current step and, if halted, the failed step and error
3. Do not execute, retry, skip, or delete anything

If no file is found, report that no unfinished run was found. A save can fail (「State Tracking」), so a missing file does not prove that no pipeline is running.

## State Tracking

Track per-step state:
```json
{
  "pipeline": "{name}",
  "project": "output of git rev-parse --show-toplevel (else pwd -P)",
  "started": "ISO-8601",
  "status": "running|halted",
  "current_step": 1,
  "steps": [
    {"name": "triage", "status": "completed", "duration_ms": 5000, "artifacts": ["path of a report"]},
    {"name": "plan", "status": "running"}
  ],
  "outputs": {"version": "vX.Y.Z", "issues": [1, 2], "compression_mode": "standard"},
  "error": "only when halted"
}
```

State file: `<state dir>/.claude-pipeline-{name}-{run}-{PPID}.json`, the name that Resume Mode looks for. `{run}` is the start time from `date -u +%Y%m%dT%H%M%SZ`, `{PPID}` is the value of `$PPID` in a Bash call of the main conversation. Each run has its own file, so no run overwrites the record of another. If the name exists already, take a new `{run}`.

Save at each of these moments, so that a killed run can be resumed as well:

| Moment | `status` | Content |
|--------|----------|---------|
| Before the first step | `running` | all step names, `current_step` 0 |
| Before each further step | `running` | previous step `completed` or `skipped`, this step `running`, its index in `current_step` |
| A step fails or a guard stops the run | `halted` | the failed step and `error` |
| After the last step | — | delete the file: a state file always means an unfinished run |

- The orchestrator delegates each save to `tracker-checkpoint` with the full path and the JSON content (R010: the orchestrator does not write this file).
- `outputs` holds the results that later steps need, as numbers, versions and mode names only, never issue titles or bodies. Reports are named by their path in `artifacts` of the step.
- A save that fails does not stop the pipeline. Report once that the run cannot be resumed from this point.

## Parallel Execution

Pipeline steps can be grouped for parallel execution:

```yaml
steps:
  - name: phase-1
    parallel:
      - name: task-a
        skill: skill-a
        description: First independent task
      - name: task-b
        skill: skill-b
        description: Second independent task
  - name: phase-2
    skill: next-step
    depends_on: phase-1
```

### Parallel Rules

- Max 4 concurrent steps per parallel block (R009 default; its hard cap is 5)
- Steps within a parallel block MUST be independent
- `depends_on` enforces ordering between blocks
- Each parallel step is spawned as a separate Agent tool call in the SAME message
- If any parallel step fails with `error: halt-and-report`, all remaining steps in the block are cancelled
- State tracking records each parallel step individually

### Parallel State Format

```json
{
  "name": "phase-1",
  "type": "parallel",
  "status": "running",
  "children": [
    {"name": "task-a", "status": "completed", "duration_ms": 5000},
    {"name": "task-b", "status": "running"}
  ]
}
```

## Reference files

Read the file in `.claude/skills/pipeline/reference/` completely before the moment that its line names. If it cannot be read, say so and stop.

- `pipeline-guards.md`: before any iterative or parallel run. Limits, quality gates, manifest check, kill switch
- `task-decomposition.md`: when a task passes one of its thresholds (more than 30 minutes, 3 files, 2 domains or 2 agent types)
- `dag-orchestration.md`: when a workflow has dependencies between its nodes. Order, failure strategies, state

## Workflow File Locations

A workflow file such as `auto-dev.yaml` exists in **2 locations**. The folder `auto-dev/` next to it belongs to it: `auto-dev.yaml` is the index, and the folder holds its parts, in both locations.

| Path | Role | Used by |
|------|------|---------|
| `.claude/skills/pipeline/workflows/auto-dev.yaml` | **Runtime source (실행본)** — `/pipeline` reads only this file and the parts it names | `/pipeline` skill at runtime |
| `templates/.claude/skills/pipeline/workflows/auto-dev.yaml` | Init deployment mirror — copied to the runtime location when `omcustom init` runs | `omcustom init` |

**Key rules:**
- The parts of `auto-dev/` are cuts of one YAML text. Joined in the order of their names they must parse, with the same step names, order, `skill`, `args` and `depends_on` as the index. The index must name every part.
- A workflow file without parts, with its texts in `prompt:`, runs as well.
- Project-specific overrides are not supported: a file with the same name in another folder is ignored.
- When modifying any workflow YAML, update the mirror as well to prevent drift. `verify-template-sync.sh` (#1286) detects drift automatically on CI.
- Repo-root `workflows/` is a legacy `/omcustom:workflow` remnant that `/pipeline` does not read. It contains `eraser.yaml`, **deprecated as of v0.167.0 (#1289)** — retained but unmaintained: its ARCHITECTURE.md-sync function moved to the release workflow + validate-docs, and its diagram generation to the `eraser-diagrams` plugin skill. Do not delete without checking for other references.

## Error Handling

- Pipeline not found → list available pipelines with suggestion
- YAML parse error → report with line number
- Missing or unreadable part of a workflow → stop and name the file
- Step failure (error: halt-and-report) → stop execution, save state, report failure with context
- All file writes delegated to agents per R010
