# Skill selection evaluation

Measures which skill Claude Code calls first for 42 requests, so that a change of skill descriptions
can be judged by numbers (#2148, bundle C1). It answers "is the right skill called?". It does not
answer "is the result better?".

**When to run it:** only for a release that changes the description, name or scope of a skill.
**Never in CI:** `run` refuses to start when `CI` is set, and `bun test` runs only the unit tests here,
which use a shell script in place of `claude`.

## Cost

| | |
|---|---|
| Runs | 42 requests x 3 repetitions = 126 per side, 252 for before and after |
| Paid by | the Claude subscription of the signed-in user; API keys are removed from the runs |
| Measured | 2027-01-01, Sonnet 5.6, Claude Code 2.1.358: 11 s per run, about 5 minutes per side with 4 in parallel. The 88 of 126 runs without a skill call report USD 0.05 each at list price; runs that were ended report no cost |

`run` stops at once when a usage limit is reached, when paid extra usage would start, or after three
failed runs in a row. It does not retry. The same command continues later with the runs that are missing.

## How to run

Use the same Claude Code version and model for both sides. `compare` refuses files that differ in them.

```bash
CLI=tests/evals/skill-selection/cli.ts
OUT=.claude/outputs/sessions/<date>/skill-eval

# the committed skills of a ref, so that open edits in the working tree do not get in
mkdir -p "$OUT/old" && git archive <ref> .claude/skills | tar -x -C "$OUT/old"

bun $CLI run --label before --out "$OUT/before.jsonl" --skills "$OUT/old/.claude/skills" --plan
bun $CLI run --label before --out "$OUT/before.jsonl" --skills "$OUT/old/.claude/skills"
bun $CLI run --label after --out "$OUT/after.jsonl"
bun $CLI report "$OUT/before.jsonl"
bun $CLI compare "$OUT/before.jsonl" "$OUT/after.jsonl"
```

| Option of `run` | Default | Meaning |
|---|---|---|
| `--plan` | | Shows the number of runs and starts none |
| `--model` | `sonnet` | The research for #2148 used Sonnet 5.6 |
| `--reps` | 3 | Repetitions of each request |
| `--only a,b` | all | Request ids, for a trial |
| `--max-runs` | all that are missing | Upper limit for this start |
| `--parallel` | 4 | 1 to 4 |
| `--timeout` | 180 | Seconds until a run without a decision is ended as an error |
| `--streams DIR` | off | Keeps the raw stream of every run, to check the detection |
| `--skills DIR` | `.claude/skills` | The skill folder to measure |
| `--claude PATH` | `claude` | Another Claude Code program, to stay on one version |

Exit codes: 0 done or accepted, 1 `compare` did not accept, 2 wrong use, 3 `run` stopped early.

## Acceptance

`compare` accepts a change when all of these hold:

- Not more requests got worse than better. One request is one vote, however often it was repeated.
- A wrong skill was called in at most 2 % of the runs that need a skill (2 of 102).
- No skill was called for the requests that need none.
- Both files are complete, have the same model, version, prompts and project files, and measured
  different skills.

## What a run does

1. A small project (`project-files.ts`) and the frontmatter of all skills are written to a new temporary
   folder. The skill bodies are left out, and so are `hooks` and `allowed-tools`.
2. `claude -p` starts there with the tools Skill, Read, Grep and Glob, without user settings, plugins,
   MCP servers, auto memory and transcript.
3. The first `Skill` call in the stream decides the run, and the run is ended. A run that finishes without
   such a call counts as "none". A run that breaks off is an error, is not counted and is repeated.
4. A hook in the temporary project blocks the Skill call too. Without it Claude Code adds the call to
   `skillUsage` in `~/.claude.json` before the run is ended (seen with 2.1.358).
5. The result is appended to the file. At the end the temporary folder is removed, and `claude purge`
   removes the empty folder that Claude Code can leave for it in `~/.claude/projects`.

## Requests

`requests.json`: 4 requests for each of the five skills that #2148 changes, 2 more for the
Supabase skill that name only PostgreSQL, 12 for skills that could be confused with them, 8 that need no
skill. `expected` lists the skills that count as right.

- Do not judge a new text with the requests that were used to choose it. `origin` says where a request
  comes from; the requests of the five skills are all new.
- Do not use a request that needs a file the project does not have. The model then asks for the file, and
  a missed skill call says nothing.
- Changing a prompt or a project file makes old results incomparable; changing `expected` does not.

## Limits

- One model. There is no CLAUDE.md, no rule and no agent in the project, so a missed call here is not
  always a loss in real use, where work goes to agents that load their skills in advance.
- The model cannot edit files or run commands and sometimes says so instead of calling a skill. This is the
  same on both sides: read the difference, not the rate.
