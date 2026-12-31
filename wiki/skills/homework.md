---
title: Homework
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/homework/SKILL.md
related:
  - [[omcustom-feedback]]
  - [[R011]]
  - [[R016]]
  - [[R020]]
---

# Homework

On session cleanup ("세션 정리") or `/homework` invocation, analyze the current and linked previous sessions, extract mistakes (찐빠), and report them via `omcustom-feedback` with a confirmation gate.

## Overview

Dedicated entry point for [[R011]]'s model-drafted retrospective (「Session-End Self-Check (MANDATORY)」 item 2). Analyzes the current (and optionally previous) session transcripts to identify rule violations, scope-creep, hallucinations, premature hypotheses, and missed conventions. Categorizes findings by severity and drafts a structured feedback issue via [[omcustom-feedback]]'s Phase 4A preview + confirmation gate. The model can draft but cannot publish without explicit user approval.

Formalizes the retrospective workflow that produced issue #1266.

## Usage

```
/homework                          # Analyze current session, report findings
/homework --dry-run                # Analyze only, no omcustom-feedback invocation
/homework --days 3                 # Include linked sessions from last N days
/homework --severity high          # Filter to critical/high findings only
```

Activated by: "세션 정리" / "숙제" / "회고" / "homework" / "session cleanup" / "wrap up" / session-end signals ("끝", "종료", "마무리", "done", "end session").

Runs **before** `sys-memory-keeper`'s MEMORY.md update at session end (R011 order: homework → memory save).

## Key Details

- **Scope**: harness
- **User-invocable**: yes (`/homework`)
- **Version**: 0.2.0
- **Effort**: medium
- **Context fork**: no (single-agent orchestration, does not use `context: fork`)

## Workflow Phases

| Phase | Action |
|-------|--------|
| 1: Trigger Parsing | Parse `--dry-run`, `--days`, `--severity` arguments |
| 2: Session Gathering | Extract current session transcript; optionally scan linked sessions (`--days`) |
| 3: Mistake Analysis | Categorize findings: severity × category (rule violation, scope-creep, hallucination, premature hypothesis, missed convention, over-claim completion) |
| 4: Draft Feedback Issue | Assemble Korean-language issue using #1266 format |
| 5: Report via omcustom-feedback | Phase 4A preview gate — user confirms before any GitHub issue is created |
| 6: Output Summary | Report N findings, submission URL or dry-run status |

**Transcript file selection (v2.0.43)**: the JSONL fallbacks read only this project's main sessions (`~/.claude/projects/<slug>/<uuid>.jsonl`; subagent files sit deeper), with the slug derived from the project directory and a cut-off date that works with both BSD and GNU `date`. The direct JSONL source keeps the five newest; the `--days` fallback takes every file modified since that date.

**Transcript reading (v2.0.52)**: the transcript of this conversation is found by its session ID, not as the newest file; if it is missing, no other file is taken. Transcripts have no `error`, `correction` or `feedback` records, so the JSONL source lists failed tool calls and user messages without their text (line, time, kind, tool and exit code or signal words, length, repeat); a row is a lead. A record is read one line at a time with a command that leaves out lines naming credentials, URLs or long codes, never with Read or `cat` ([[r001]]). The draft is checked as public text (no secret, personal data or private project name). Feedback memories written in the analyzed period (agent memory and project auto memory) are read too.

**R020 read-before-characterize applies to the analysis itself**: do not characterize mistakes before reading the transcript evidence.

**Phase 2a now leads with an advisor-reuse counting script (#1683 #2)**: when the transcript path is known, homework first runs `bash .claude/skills/homework/scripts/count-r007-r008.sh "$TRANSCRIPT" --json` (the script ships with the skill), which drives `.claude/hooks/scripts/r007-r008-drift-advisor.sh` turn-by-turn so self-counted R007/R008 findings reproduce the hook's own verdict instead of a separately re-implemented regex. This follows [[R020]]'s "self-counting reproduces the advisor's judgment formula" principle — v1.1.64 saw self-counting fail three sessions in a row from ad-hoc method errors (record-boundary confusion, merge-key mismatch, nested double-counting) before this script was introduced. The script's separate `tool_use_after_tool_result_no_text` count counts a block as text only when its `.text` is a string containing at least one non-whitespace character (an empty string is no text; widening that to whitespace-only or absent `.text` is an interpretation beyond the decision). The prior sources (rule-violation-marker grep, JSONL transcript scan, model recall) are renumbered 2–4 and remain the fallback chain when the script is unavailable or fails — in which case the retrospective must explicitly note that advisor-reuse counting was not performed.

**Cannot-be-checked counts (#2137)**: the script reads its numbers from the advisor's counts mode (`OMCUSTOM_R007_COUNTS=on`), not from the advisory text. `r008_unverifiable` counts tool calls of responses without a text block (0 when the turn's announced prefixes cover all its calls) and `r007_textless` counts turns whose R007 header cannot be checked. Neither is a violation: they are not added to `r008_missing`/`r007_missing` and are recorded separately. The hook reads only the last 200 lines of the transcript; a turn whose full window holds no user boundary is not judged, so the other values can be lower than the truth. `turns_not_judged` counts such turns, together with turns for which the hook gave no numbers for another reason. The issue template's counts line carries these three keys as "확인 불가".

**One window per turn (#2143)**: for each turn the script hands the advisor only the last 200 lines of the transcript up to the end of that turn (fewer for an early turn), cut by byte offsets from one pass and overwritten by the next turn, so the work folder and run time no longer grow with turns times transcript size. When `jq` cannot read the transcript, the lines of a turn cannot be found, or a window copy comes out short, the script now exits 1 instead of reporting low counts.

**Draft-time command check (#1781 찐빠 #1)**: when a 하네스 제안 item contains a runnable command, it is run once at draft time (positive and negative fixture where applicable) and the observed exit code/output is recorded next to that proposal, so a command that only reports failure is caught at drafting, not in review. Example: `bunx biome check` exits 0 inside biome's `files.includes` scope and 1 outside it, so a norm requiring it for all TS/JS would report failure for out-of-scope files regardless of formatting.

**Scratch cleanup list (#2044)**: each maker releases its own scratch during the work ([[r009]]); after the summary, homework prints what is left. The list has every exact path outside the project that the session's delegation prompts or hand-backs named as a scratch, probe or verdict location and that still exists (`command ls -d <path>`). It ends with one command for the user to run with `!` that names each path explicitly, without wildcards (`! trash <path-1> <path-2>` with no options when `command -v trash` succeeds, otherwise `! rm -r -- <path-1> <path-2>`; never `command rm`, `\rm` or `/bin/rm`, [[R001]] #1947). Each maker removes what it made itself ([[r002]] 「File Access」); what is left over, or of uncertain origin, is only listed for the user. A verdict directory stays until the push that cites it has read it, then its maker removes it, and it is left out of the list until then. The list is printed even when no findings were made or `--dry-run` is active; when no such path was named, it says the list is empty.

## Artifact Output

Every run writes exactly one artifact, a new file that never overwrites an existing one and whose path the summary reports, with or without `--dry-run`, whether the issue is submitted, cancelled or gated later, and also when no 찐빠 was found ([[fsd]] counts one file per iteration). It is written at the end of Phase 4, before the Phase 5 gate; the result (issue URL, cancelled, not submitted) is added to the same file afterwards, and the output summary names its path.

## Severity Scale

| Level | Criteria |
|-------|----------|
| Critical | Safety classifier trip, credential exposure, scope-creep into privileged domains, working-tree loss |
| High | Rule violation with downstream impact, hallucinated fact acted upon, premature hypothesis causing permanent change |
| Medium | Process gap, missed convention, advisory rule ignored |
| Low | Minor style drift, non-impactful oversight |

## Cross-Project Import Compatibility

When `homework` is imported into a project where `omcustom-feedback` has model invocation **disabled** (`disable-model-invocation`), Phase 5's automatic filing fails. Fall back to **manual submission**: present the drafted findings to the user and ask them to file or run `omcustom-feedback` manually.

| Condition | Behavior |
|-----------|----------|
| `omcustom-feedback` model-invocable (default in oh-my-customcode) | Auto-invoke files the retrospective normally |
| `omcustom-feedback` model invocation DISABLED in importing project | Fall back to manual: present draft, ask user to file |

Origin: #1336 — second-brain project had model invocation disabled; retrospective was filed manually. Ensures cross-project imports degrade gracefully rather than silently failing Phase 5.

## Artifact Delegation

A delegation that writes the artifact or draft issue body must carry the Standard delegation-prompt block from the [auto-dev workflow](../../.claude/skills/pipeline/workflows/auto-dev.yaml), including the target agent’s Known Limitations lookup. This applies to artifact writers as well as implementation agents. See [[pipeline]] and [[r010]].

## Relationships

- **Used by**: orchestrator (session-end retrospective)
- **Related skills**: [[omcustom-feedback]] (reporting channel, Phase 5 — requires model-invocable), [[skill-extractor]] `--days` (multi-session failure patterns), sys-memory-keeper (runs after homework at session end)
- **Rules**: [[R011]] (dedicated entry point), [[R020]] (read-before-characterize), [[R016]] (continuous improvement loop), R010 (orchestrator coordination), R001 (no credential dumps)

## Sources

- `.claude/skills/homework/SKILL.md` — skill definition
- Content-drift resync 2026-09-18 (v1.1.67, #1683): Phase 2a gained the advisor-reuse counting script (`scripts/count-r007-r008.sh`) as its first source, renumbering prior sources 2–4, and Limitations gained a "Count fidelity" note that only the advisor-reuse script reproduces the hook verdict.
- Content resync 2026-10-03 (#1781): draft-time run-once norm for commands inside 하네스 제안 items, with observed result recorded beside the proposal.
- Content-drift resync 2026-11-05 (v2.0.14, #1907 P1): Phase 2a records the `tool_use_after_tool_result_no_text` key of the `--json` output of `scripts/count-r007-r008.sh` as a separate adjacency count (not added to `r007_missing`/`r008_missing`, cause not recorded, "미측정" when absent); the issue template gained a counts line carrying it; a 하네스 제안 item that prescribes rule or workflow wording is compared before submission with the MUST rule sentence it touches, and that sentence is recorded beside the proposal.
- Content-drift resync 2026-11-06 (v2.0.16): the `tool_use_after_tool_result_no_text` count treats a text block as text only when `.text` is a string with at least one non-whitespace character; an empty string counts as no text, and extending that to whitespace-only or absent `.text` is marked as an interpretation in the source.
- Content-drift resync 2026-12-08 (v2.0.35, #2044): added the post-summary scratch cleanup list (existing outside-project scratch/probe/verdict paths, one explicit user-run `!` command, no agent deletion per R001, R001 #1947 conditions for user-chosen delegated deletion, verdict directories held until the push delegation reads them).
- Content-drift resync 2026-12-14 (#2068): the scratch cleanup example in the source now branches on `command -v trash` (`! trash <path-1> <path-2>` with no options; otherwise `! rm -r -- <path-1> <path-2>`) and forbids `command rm`, `\rm` and `/bin/rm`.
- Content-drift resync 2026-12-22 (v2.0.43): transcript search targets this project's `<slug>/<uuid>.jsonl` main sessions instead of `session-*` names, with a BSD/GNU-compatible cut-off.
- Content-drift resync 2026-12-25 (v2.0.45, #2078): the R011 citation follows the renamed section.
- Content-drift resync 2026-12-28 (#2137): the counting script moved from `scripts/` to `.claude/skills/homework/scripts/`; added `r008_unverifiable`, `r007_textless` and `turns_not_judged`.
- Content-drift resync 2026-12-30 (#2143): one 200-line window per turn, and exit 1 on a failed read. Both come from `scripts/count-r007-r008.sh`.
- Content-drift resync 2026-12-31 (v2.0.51): makers release their own scratch; the list holds what is left (SKILL 0.2.0).
- Content-drift resync 2026-12-31 (v2.0.52): transcript extraction reads real record types; one artifact per run, written before the gate (SKILL.md).
- Content-drift resync 2026-12-31 (v2.0.52, after review): session-ID transcript, text-free row list with masked record reads, non-overwriting artifact.
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): multi-session mining moved to `skill-extractor --days`.
- Sync check 2026-12-31 (v2.0.52): the source changed only its sentence on agent frontmatter `permissionMode` (it applies under a `default` or `dontAsk` parent and never raises to bypass); no statement on this page changes.
