---
title: Secretary Routing
type: skill
updated: 2027-01-01
sources:
  - .claude/skills/secretary-routing/SKILL.md
related:
  - [[mgr-creator]]
  - [[mgr-updater]]
  - [[mgr-supplier]]
  - [[mgr-gitnerd]]
  - [[mgr-sauron]]
  - [[sys-memory-keeper]]
---

# Secretary Routing

Use to route harness chores such as creating agents or skills, reference audits, git work and the full R017 check before a commit.

## Overview

Routes management tasks to the appropriate manager: `mgr-creator` (create), `mgr-updater` (update/sync), `mgr-supplier` (audit), `mgr-gitnerd` (git), `mgr-sauron` (verify), `mgr-claude-code-bible` (spec check), `sys-memory-keeper` (memory), `sys-naggy` (todos), `wiki-curator` (wiki page writes, R022; wiki generate/ingest/lint requests enter through the `wiki` skill). `tracker-checkpoint` is pipeline-internal and takes no user request: resume goes to `/pipeline resume [name]` and state questions to `/pipeline status [name]`. Evaluates Agent Teams eligibility before spawning (R018): Teams needs `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` **AND** `TeamCreate` in the tool list, else routing uses the Agent tool under R009/R010. Supports `improve-report` and `auto-improve` keywords for skill invocation when those package skills are installed (else it says they are not part of the installation). Includes Wiki-RAG enrichment (R019).

## herdr Delegation

Added 2026-12-14 (#2065): at session start and before every spawn or dispatch, not before or during a wait (only the result files are checked then), the skill runs `herdr-delegate`'s `scripts/hc-detect.sh`. Exit 0 (inside herdr) lists idle or done Codex, agy and claude-code terminals, and the orchestrator hands each independent work that fits its role or states why not; exit 1 (inactive) or 8 (`OMCUSTOM_HERDR_ORCHESTRATION=off`) changes nothing. Exit 2 (usage error) or any other value is not "inactive": it is reported, nothing is delegated to herdr until a run ends with 0, and the Claude agents take the work. Default roles (the `herdr-delegate` Roles table decides): manager agents implement, with Codex owning part of work that can be split by file and that the table does not keep from it (say why when you do not split); Codex repro/re-verifies an implementation or a fix in a real environment, or, for the parts Codex wrote, agy (else a Claude subagent); agy reviews independently. Checks go by part: the implementer and the verifier of a part come from different model families whenever one is usable, no lane judges a part it wrote, and the last resort when no other lane is usable is a fresh Claude subagent. [[r010]] and [[r009]] are unchanged: the orchestrator writes no file, managers own every file that is not Codex's share, a subagent writes each brief, and the orchestrator verifies every result file ([[r020]]). See [[herdr-delegate]].

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Invocation**: the main conversation may call it with the Skill tool before delegating; nothing triggers it automatically, and it does not use `context: fork`

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[dev-lead-routing]], [[de-lead-routing]], [[qa-lead-routing]], [[intent-detection]]
- **See also**: [[R010]], [[R015]], [[R018]], [[R019]], [[herdr-delegate]]

## Sources

- `.claude/skills/secretary-routing/SKILL.md` — skill definition
- Content-drift resync 2026-12-14 (#2065): added the herdr Delegation section (idle-agent check via `herdr-delegate`, default roles, R010/R009 unchanged).
- Content-drift resync 2026-12-28 (#2139): default roles let Codex own part of file-splittable work and check by part; the orchestrator writes no file.
- Content-drift resync 2026-12-31 (v2.0.52): Agent Teams availability condition.
- Content-drift resync 2026-12-31 (v2.0.52, after review): `context: fork` removed, automatic triggering claim dropped, herdr exit 2 handling.
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): package skills are invoked only when installed.
- Sync check 2026-12-31 (v2.0.52): the source changed only its sentence on agent frontmatter `permissionMode` (it applies under a `default` or `dontAsk` parent and never raises to bypass); no statement on this page changes.
- Content-drift resync 2027-01-01 (v2.0.53): the description changed; the routing table and behaviour are unchanged.
