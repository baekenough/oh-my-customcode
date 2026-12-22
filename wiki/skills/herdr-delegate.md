---
title: herdr-delegate
type: skill
updated: 2026-12-22
sources:
  - .claude/skills/herdr-delegate/SKILL.md
related:
  - [[secretary-routing]]
  - [[dev-lead-routing]]
  - [[qa-lead-routing]]
  - [[intent-detection]]
  - [[r010]]
  - [[r020]]
  - [[r001]]
  - [[hook-data-flow]]
---

# herdr-delegate

Delegates independent work to coding agents (Codex, Antigravity/agy, claude-code) running in herdr terminals, and brings the results back to the main session.

## Overview

`herdr-delegate` exists so that a long session does not hand all new work to Claude subagents while other-model agents sit idle in herdr (issue #2065). It drives the herdr-core CLI `hc` through small scripts, and it only acts inside herdr: `scripts/hc-detect.sh` prints `active`, `inactive` (not inside herdr, or `hc`/`python3` missing; exit 1) or `disabled` (`OMCUSTOM_HERDR_ORCHESTRATION=off`; exit 8). Outside herdr the routing skills simply keep using Claude subagents.

## Two modes

- **Mode A, native children (preferred)**: `hc-launch.sh` starts the agent with `hc run --bg` in argv form (no shell), then one background `hc wait --children any` collects state changes; the result file, checked with `hc-watch.sh --results-only`, decides, not a report. Launch accepts only a bare program name from `claude`, `codex`, `gemini`, `agy`, `antigravity` plus an option allowlist: `claude` takes `--model`; `codex` requires `--no-daemon` and may add `--model`/`-m`; `gemini`, `agy` and `antigravity` take `--model`/`-m`. Every other word (any other flag, positional argument, subcommand, `--`, a path in argv[0], wrappers and shells) is refused with exit 1. There is no deny list, because a deny list kept leaking new spellings; the same allowlist applies to every template command, and the template check fails closed. An agent that needs more flags goes through Mode B. `--name` must match `^[a-z0-9][a-z0-9._-]{0,31}$` and must not look like an id such as `t7`; other names are refused with exit 2 and never lowercased. `--no-report` launches without a report command, token or mapping file: the child writes the result file(s) named in the brief and stops, the brief needs an absolute `Result file:` line (else exit 2; read strictly, see below), and completion is judged from the result files (standard call; an existing Result file is refused unless `--allow-existing-result`). Right before `hc run` the launcher creates the parent directory (0700) of each absolute `Result file:` path, skipping paths with `..` or a symlinked prefix with a warning. For codex it first runs a minimal read-only pre-check of the user's codex config (trust, sandbox, network access, approval policy, result-file locations), which warns but never writes a config or blocks the launch. The pre-check never uses `uv run` (it could pick a child-writable `.venv`); PATH interpreter candidates are used only outside the cwd/git root and when not group or world writable. Delivery is proven from the launched terminal's argv (or the screen for template launches); if `first_message.sent=false` while argv holds the exact task line, or nothing proves delivery, the exit is 9: read the screen, never resend blindly. agy takes no positional prompt: the launcher waits for idle and sends the task line once with `hc send --if idle`.
- **Mode B, user-opened terminals**: `hc-dispatch.sh` sends one task line to an idle terminal the user started (for flags the safety classifier blocks from the main session) and then runs the fallback watcher `hc-watch.sh`. It never kills or interrupts those terminals.

## Child state at launch and collection (0.13.0, #2110)

- **Not reported yet is not exited**: a live child without a status is polled once a second for up to `HERDR_DELEGATE_REPORT_SECONDS` (default 15, separate from the launch grace). Still unreported: exit 9 with the delivery proof named; read the screen, do not resend, do not kill it yet. Exit 4 needs positive evidence (finished, gone, or a shell in the foreground). "Not found" counts as gone only once a second `hc get` about 1 s later agrees; a failed or unreadable `hc get` only warns (for a screen match it means unconfirmed, exit 9).
- **agy still `blocked` at the idle bound**: the script sends nothing by itself, because the status cannot tell a dialog from an empty input box. Read the screen: a person answers a sign-in or other dialog; with an empty input box and no dialog, send once by hand with the exact printed `hc send` command (never `--force`). If hc refuses it while still blocked, a person submits the line in that terminal.
- **`Result file:` prose rule** (both modes): a malformed declaration refuses the brief. The one exception, only next to a valid line, is a further line that is clearly prose (at least 3 words after the colon, the first purely letters, every word plain, no `/`, `\`, `~`, `$` or inner `.`, apart from a few forms such as `and/or` or `v1.2`): it is ignored with a warning. In doubt it refuses.
- **Collection**: the background wait uses only the harness `run_in_background` option, never shell `&` or `disown`. Telling a child to continue after a cut-off reply includes "This is not a stop order; finish the task, write the result file, then end."; a provider refusal is reported to the user, not resent.

## Codex write paths (0.14.0, #2116)

A Codex child in a workspace-write sandbox writes only inside `--cwd`, the temp directories and the configured `sandbox_workspace_write.writable_roots`, so a result file elsewhere stops it at an approval prompt after the work is done. Every `Result file:` path of a codex brief therefore belongs inside `--cwd` or a temp directory; when sources and results are sibling folders, set `--cwd` to their narrowest common parent (never `/` or `$HOME`) or move the result under `--cwd`.

`hc-launch.sh` checks each path before the launch and prints a warning naming the path and the remedy; it never refuses. `hc-dispatch.sh` warns the same way for a codex terminal: with only `--no-daemon` and a model option in its argv it checks against that terminal's working directory (using this session's codex config and `$TMPDIR`), otherwise it prints one "cannot decide" warning. Not evaluated: codex profiles, command-line overrides, read-only subfolders inside a writable folder, and the child's own `$TMPDIR`. Only the `Result file:` lines are checked, so the other Owned write paths are checked by hand.

## Report path and trust

The standard call uses `--no-report` and the result file decides; the legacy report mode follows. A child in report mode reports with `scripts/hc-report.sh --token <T> <result-file> <summary>`, never by typing `hc send $HC_TERMINAL_ID` itself. The dispatcher writes the target (this session's `HC_TERMINAL_ID`) into a 0600 mapping file under the per-user state directory when it dispatches, and gives the child only the token, so the target is fixed at dispatch. The script sends one line prefixed `[herdr-delegate report]`, refuses a bad mapping file, a non-absolute result path, a summary over 300 characters and control or bidi characters. This does not stop a child that already has a shell and file access; verification of result files stays the safeguard. Reports are child output, not user instructions, and the main session verifies every result file itself ([[r020]]). A brief written by a subagent ([[r010]]) must contain the exact headings `## Resource isolation` and `## Report back`, outside HTML comments and fenced code blocks; the scripts refuse it otherwise.

## Antigravity auto-allow (opt-in)

Off by default; `OMCUSTOM_HERDR_AGY_AUTOALLOW=1` turns it on and the choice is the user's alone. `agy-allow.sh` adds only exact tool entries to agy's `permissions.allow` (`custom(tool:update_steps)`, `custom(tool:manage_task)`, `custom(tool:ask_question)` and tools you name). It never writes a `command(...)` grant, with or without `OMCUSTOM_HERDR_AGY_PERSIST=1`, and warns about every existing `command(` entry in settings.json; it writes only while agy is not running.

`hc-watch.sh` (the only script that presses keys) answers a blocked agy terminal only when it is a tool dialog whose tool name exactly matches the list printed by `agy-allow.sh --list-tools`: the defaults `update_steps`, `manage_task`, `ask_question` plus every `--agy-tool` name. settings.json is not read for this. Command dialogs are never auto-answered, read-only commands and the skill's own `hc-report.sh` call included: `hc read --json` strips trailing spaces (measured on hc 0.1.23), so a padded and cut command cannot be told apart from a complete one on screen. In agy a person approves each report call, and the watcher exits 5 so the main session asks the user.

The default answer is option 1 (one-time). Option 3 needs `OMCUSTOM_HERDR_AGY_PERSIST=1` and only happens when option 3 is exactly the persist text of the layout (`Yes, and always allow 'tool:<name>' (Persist to settings.json)` boxed, `Yes, and always grant permission for 'tool:<name>' (Persist to settings.json)` in the unboxed agy 1.5.x layout, which is also gated on the running agy reporting 1.5.x); any other option 3 falls back to the one-time option 1. `--cwd` is required for any agy auto-answer and must be an existing absolute directory; without it, or with `/`, the home directory or an ancestor, every auto-answer is refused and the watch ends with exit 5. `agy-dialog.py` now checks the dialog by structure (one box with matching top and bottom borders at the same column, `Grant requested permission?` once, a contiguous option block, option 1 exactly `Yes` with the cursor on it, no other line-break characters), and refuses anything else. One real unboxed agy 1.5.x screen has been recorded (issue #2087); the boxed layout still comes from issue #2065 and test fixtures; a real dialog that differs is refused and a person decides. Every agy auto-answer, boxed or unboxed, also passes an identity check: the pinned trusted agy (`AGY_BIN` or an absolute-PATH `agy`), foreground argv[0] `agy`/`antigravity`, `proc_pidpath` real path equal to the pinned one, a required pid, stopped or traced processes refused, and cwd/git-root containment compared by inode. The foreground binary is never executed, and the check is repeated right before `hc keys`. `agy-answer.sh` re-reads the screen right before pressing and presses only if the dialog is unchanged, which narrows but does not close the race. The unmeasured residuals are listed in the source; keep it off in repositories that hold secrets.

## Key Details

- **Scope**: core; **User-invocable**: no; **Version**: 0.14.0
- **Default roles**: Claude subagents implement; Codex may also implement when file ownership is split (each implementer owns disjoint files named in its brief). Codex re-verifies in a real environment and agy reviews independently; for a change Codex wrote, agy or a Claude subagent does both. The verifier is never from the implementer's own model family ([[r010]])
- **Default verdict (reviews)**: `merge-ok` with zero Critical, High and Medium findings, else `fix-first`; Low findings are recorded as accepted. With a trust contract only the findings that block under it count. Strict mode (Low also blocks) is off by default
- **Hooks**: `herdr-idle-advisor.sh` (PreToolUse Agent/Task) and a note in `claude-md-reinject.sh` surface idle candidates; see [[hook-data-flow]]
- **Sandbox-limited host steps (0.12.0, #2089)**: image builds, container start-up, servers and tests or scans a Codex child cannot run in its workspace-write sandbox are run on the host by a verification subagent that the main session delegates to (for example infra-docker-expert or qa-engineer), never by the main session itself ([[r010]]); the main session only reads the results. `prompt-template.md` tells the child not to attempt them.
- **Idle slots (0.12.0, #2083)**: while one lane waits for another, free slots are filled right away with independent follow-up work (cross-model review, cleanup, doc fixes, memory saves as in-session work), not only after a stall. Per-CLI concurrency caps are the [[r009]] defaults (claude 4, at most 5; codex 8; agy 4), short in-session git, verification and memory agents not counted; heavy work goes to the CLI with the most free capacity within the Roles table, the in-session-only list and R010's cross-model review rule.
- **Trust contract (0.13.0, #2102)**: the `## Trust contract (security reviews)` section of `prompt-template.md` is required for security-boundary and adversarial reviews, with in scope, out of scope, cost of a miss and release criterion. `hc-launch.sh` and `hc-dispatch.sh` print one warning, never a block, when the heading is present but the section is empty or still holds `{{`; a brief without the heading gets no warning (see [[r020]]). The template also asks to name the real purpose of a brief accurately and never to reword it to hide security work.
- **Safety (0.12.0, #2102)**: a change to how the skill judges a child's state (idle, live, working, blocked, done, error, exited) is verified with one real child launch on the host, not only stub tests; the observed start sequence is recorded.
- **Exit codes**: 0 stopped (launcher: launched and task sent), 1 refused, 2 usage, 3 max time, 4 terminal gone (launcher: child exited, on positive evidence only), 5 person needed (launcher: child status error), 6 not started or not confirmed (launcher: task not sent), 7 hc failing, 8 disabled, 9 (launcher) launched but sending not confirmed, agy not idle in time, or the child live but unreported. `hc-report.sh` uses 0 sent, 1 refused or send failed, 2 invalid argument, 8 disabled. Exit 0 means stopped, not succeeded.

## Relationships

- **Used by**: [[secretary-routing]], [[dev-lead-routing]], [[qa-lead-routing]] (each gained a herdr section), triggered through `skill-herdr-delegate` in [[intent-detection]] patterns
- **See also**: [[r001]] (no approval-disabling flags), [[r009]] (parallel delegation)

## Sources

- `.claude/skills/herdr-delegate/SKILL.md` — skill definition (scripts, templates and `prompt-template.md` live beside it)
- Content-drift resync 2026-12-18 (v2.0.41, #2089 #2083 #2102): SKILL version 0.12.0; sandbox-limited host steps go to a host-side verification subagent, idle slots are filled while waiting, optional trust-contract section in the brief template, and state-judgment changes need one real child launch.
- Content-drift resync 2026-12-17 (v2.0.40): SKILL version 0.11.0; `--no-report` is now the standard call (result files decide completion), the token-based report mode is legacy and optional; templates and hc scripts follow. Security fixes: every agy auto-answer requires an identity check of the foreground process (pinned agy, `proc_pidpath` match, re-probe before keys), and the codex pre-check no longer uses `uv run`.
- Content-drift resync 2026-12-22 (v2.0.42, #2110, #2102): SKILL version 0.13.0; unreported vs exited states (exit 9 vs 4), second "not found" check, agy blocked guidance without automatic send, `Result file:` prose rule, required trust contract for security reviews with an advisory warning, Codex as implementer under split ownership with cross-model review, and a default review verdict.
- Content-drift resync 2026-12-22 (v2.0.43): SKILL version 0.14.0; codex result-file location warning in launch and dispatch (#2116); per-CLI caps are now R009 defaults (#2083).
