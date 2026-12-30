# Brief: {{short task title}}

<!--
herdr-delegate brief template. A subagent (not the main session, R010) copies
this file, fills every {{placeholder}} and deletes this comment block.
The receiving agent (Codex, agy, claude-code) knows NOTHING about the
dispatching conversation: every section must stand on its own.
Write measured facts (branch, HEAD, paths, status) with the command that
produced them and the time. Never paste secret values: name the variable and
the file that holds it. One goal per brief.
Name the real purpose accurately. Call a correctness or isolation test exactly
that: such a brief, phrased as attack or bypass research, was cut off by the
provider's content filter (#2110). Never reword a brief to hide security work:
if the task is security testing, say so. If the provider refuses it, the main
session reports that to the user and, without a resend, gives the work to the
next lane (SKILL.md Roles).
hc-launch.sh and hc-dispatch.sh refuse a brief without the two headings
"Resource isolation" and "Report back" (level-2 headings below).
Store filled briefs under sessions/<task>/briefs/<agent>-<topic>.md.
Never reuse a brief or result file name within a session: bump the suffix
(-02, -03) for a re-delegation, so an earlier result never reads as this one.
-->

## Goal

You are {{role, e.g. "an independent reviewer" / "a real-environment verifier" / "the implementer of the files listed as Owned"}}.
Goal: {{one sentence}}.
Done looks like: {{the observable end state, e.g. "the result file exists and every row has PASS/FAIL with evidence"}}.

## Context (measured facts)

- {{fact, with the command and the time it was measured}}
- Decisions already made by the user (fixed requirements): {{decisions, or "none"}}

Read first, in this order:

1. `{{absolute path}}` - {{why it matters}}

## Resource isolation

| Kind | Resources |
|------|-----------|
| Owned (you may create or modify) | {{worktree / folder / cluster / namespace you own; for an implementer, the exact files, which no other implementer owns}}; the result file and its parent directory (create the directory if it is missing). For Codex, every path to be written here must be inside the launch `--cwd` or a temp directory |
| Read-only | {{paths, clusters, services you may inspect but not change}} |
| Forbidden | {{everything else: other worktrees, other kube contexts, git state changes (commit, branch, stash, reset, push), publishing, external services}} |

If an action is not clearly inside "Owned", treat it as forbidden.

Sibling agents working at the same time (do not touch their resources):

| Agent | Working on | Its resources |
|-------|-----------|---------------|
| {{agent, e.g. "Claude subagent" / "herdr:t3 codex"}} | {{task}} | {{paths / contexts}} |

Concurrent agents: {{N}}. Report only on your own scope; do not attribute a
failure to a sibling without evidence.

Result file: `{{absolute path}}` (write your results here and nowhere else; you may create its parent directory. hc-launch.sh and hc-dispatch.sh create the parent directory before sending when the path is a physical absolute path: no `..` and no symlinked existing prefix such as macOS `$TMPDIR`. They take the path from this line; only hc-dispatch.sh in report mode takes it from its result-file arguments, and with `--no-report` those arguments are only a cross-check against this line). For Codex, this path must be inside the launch `--cwd` (in mode B, the terminal's working directory) or a temp directory: elsewhere the child stops at an approval prompt when it saves the result.

The first `Result file:` line is the primary result file: it holds the summary and the status. Further `Result file:` lines, if any, name extra files. The dispatcher collects these exact paths; it does not rely on a report message. Every `Result file:` line must have the form shown above (backticks, absolute physical path): with `--no-report` a malformed one refuses the brief.

## Trust contract (security reviews)

<!-- Required for security-boundary and adversarial reviews: fill every line, then delete this comment. For any other brief delete the whole section. -->

- In scope (attacker capabilities the code must withstand): {{e.g. "the child can write files in its work folder"}}
- Out of scope (capabilities not defended against): {{e.g. "a process that already has a shell as this user"}}
- Cost of a miss: {{what breaks if a finding in scope is missed}}
- Release criterion: {{what must hold to ship, e.g. "no in-scope write reaches another task's result on the standard deployment path"}}

Do not widen the threat model beyond this contract. Put out-of-scope findings in a separate list. Findings outside the release criterion are recorded, not blocking.

## Constraints

- Do not start other agents or terminals.
- Never use or add flags that disable approvals or the sandbox. If a permission prompt blocks you, stop and report (see "Stop conditions").
- Secrets: refer to them by name only. Never print, log, copy or write their values.
- External sites: after a 401, 403 or 429 from a host, send no further request to that host (no retry, HEAD, other path or other tool); record the host, status and time and report it.
- Release: at the end of each step, end the processes you started (test runs, servers, watchers, background jobs) and remove the containers, clones and temporary folders you made (never result files). End or remove only your own; report what you released and what you could not. Run one test process at a time (`nice` if allowed, else go on without it); no artificial CPU load unless the task is about load.
- Sandbox limits (Codex workspace-write): writes are limited to the work folder and temp folders, so `docker build` / `docker compose up` (Buildx writes under ~/.docker) cannot complete here. Container image builds, container start-up, local servers (local port binding fails in this sandbox) and tests or scans that need host access are not your job: the dispatching session has a subagent run them on the host. Do not try them yourself. Fetch dependencies and run tests with host tools, not inside containers (container network is separate from the sandbox network allowance).
- {{task-specific constraints: time box, call budget, platform notes such as macOS bash 3.2}}

## Deliverables

- Result file (above), structure: {{e.g. "table: item / expected / observed / PASS-FAIL / evidence"}}.
- Review verdict (reviews only; delete this line otherwise): `merge-ok` when there are zero Critical, High and Medium findings, else `fix-first`. Record Low findings as accepted. If this brief has a trust contract, count only the findings that block under it. Strict mode (Low also blocks): {{off (default) / on}}.
- At the top of the result file: a 5-10 line summary in Korean (합쇼체): verdict, key counts, and what you could not verify and why. Long answers belong in the result file, never in the report message.
- Last write: end the primary result file with one status line as its last non-empty line, and write nothing to any result file after it:
  - `HERDR_STATUS=done` only when finished, after every result file is complete;
  - `HERDR_STATUS=stuck` when you stopped (see "Stop conditions"): first write the blocker and the decision needed into the primary result file, even when the other result files do not exist.

## Stop conditions

Stop and write what you did, what blocked you and the exact decision needed into the result file, end it with `HERDR_STATUS=stuck`, then follow "Report back", when:

- required access is missing, or a command is denied or blocked by a permission or safety prompt;
- the next step needs an action outside "Owned" or breaks a constraint;
- the inputs contradict each other or the goal is ambiguous;
- {{task-specific stop condition, or "none"}}.

## Report back

If your instruction line carries no report command (`--no-report`), do not run any command to report: write your status and summary into the result file and stop. Everything below applies only when it carries one.

Mandatory last step, when done OR stuck, and only after the primary result file ends with its `HERDR_STATUS=` line. The one-line instruction you received ends with your report command; run exactly that command, filling in the two quoted parts. It has this form (the token is unique to this task):

```sh
<skill>/scripts/hc-report.sh --token <token> "<result file absolute path>" "<one-line Korean summary: verdict, key counts, or the blocker>"
```

- Write the report (the summary) in Korean.
- The report goes to the dispatcher fixed for that token; you cannot and need not name a target.
- Summary: at most 300 characters on one line, no control characters. Long answers belong in the result file.
- Put the result file's absolute path in the first argument: the dispatcher matches your report to this task by that path.
- Report once per finished or stopped task, not to acknowledge receipt.
- If the report command fails (for example "the report target is blocked"), do not run it again and do not try another way to reach the dispatcher: the dispatcher reads the result file.
