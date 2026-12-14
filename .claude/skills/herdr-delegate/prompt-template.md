# Brief: {{short task title}}

<!--
herdr-delegate brief template. A subagent (not the main session, R010) copies
this file, fills every {{placeholder}} and deletes this comment block.
The receiving agent (Codex, agy, claude-code) knows NOTHING about the
dispatching conversation: every section must stand on its own.
Write measured facts (branch, HEAD, paths, status) with the command that
produced them and the time. Never paste secret values: name the variable and
the file that holds it. One goal per brief.
hc-launch.sh and hc-dispatch.sh refuse a brief without the two headings
"Resource isolation" and "Report back" (level-2 headings below).
Store filled briefs under sessions/<task>/briefs/<agent>-<topic>.md.
-->

## Goal

You are {{role, e.g. "an independent reviewer" / "a real-environment verifier"}}.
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
| Owned (you may create or modify) | {{worktree / folder / cluster / namespace you own}} |
| Read-only | {{paths, clusters, services you may inspect but not change}} |
| Forbidden | {{everything else: other worktrees, other kube contexts, git state changes (commit, branch, stash, reset, push), publishing, external services}} |

If an action is not clearly inside "Owned", treat it as forbidden.

Sibling agents working at the same time (do not touch their resources):

| Agent | Working on | Its resources |
|-------|-----------|---------------|
| {{agent, e.g. "Claude subagent" / "herdr:t3 codex"}} | {{task}} | {{paths / contexts}} |

Concurrent agents: {{N}}. Report only on your own scope; do not attribute a
failure to a sibling without evidence.

Result file: `{{absolute path}}` (write your results here and nowhere else).

## Constraints

- Do not start other agents or terminals.
- Never use or add flags that disable approvals or the sandbox. If a permission prompt blocks you, stop and report (see "Stop conditions").
- Secrets: refer to them by name only. Never print, log, copy or write their values.
- {{task-specific constraints: time box, call budget, platform notes such as macOS bash 3.2}}

## Deliverables

- Result file (above), structure: {{e.g. "table: item / expected / observed / PASS-FAIL / evidence"}}.
- At the top of the result file: a 5-10 line summary in Korean (합쇼체): verdict, key counts, and what you could not verify and why. Long answers belong in the result file, never in the report message.

## Stop conditions

Stop and write what you did, what blocked you and the exact decision needed into the result file, then report back, when:

- required access is missing, or a command is denied or blocked by a permission or safety prompt;
- the next step needs an action outside "Owned" or breaks a constraint;
- the inputs contradict each other or the goal is ambiguous;
- {{task-specific stop condition, or "none"}}.

## Report back

Mandatory last step, when done OR stuck. The one-line instruction you received ends with your report command; run exactly that command, filling in the two quoted parts. It has this form (the token is unique to this task):

```sh
<skill>/scripts/hc-report.sh --token <token> "<result file absolute path>" "<one-line Korean summary: verdict, key counts, or the blocker>"
```

- Write the report (the summary) in Korean.
- The report goes to the dispatcher fixed for that token; you cannot and need not name a target.
- Summary: at most 300 characters on one line, no control characters. Long answers belong in the result file.
- Put the result file's absolute path in the first argument: the dispatcher matches your report to this task by that path.
- Report once per finished or stopped task, not to acknowledge receipt.
