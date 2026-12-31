---
title: Dev Lead Routing
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/dev-lead-routing/SKILL.md
related:
  - [[lang-golang-expert]]
  - [[lang-python-expert]]
  - [[lang-typescript-expert]]
  - [[lang-rust-expert]]
  - [[lang-kotlin-expert]]
  - [[lang-java-expert]]
  - [[fe-vercel-agent]]
---

# Dev Lead Routing

Routes development tasks to the correct language/framework expert agent.

## Overview

Routing skill for software development tasks. Detects the appropriate language or framework expert based on file extensions, keywords, and project context, then delegates via the Agent tool. Targets all language experts (Go, Python, TypeScript, Rust, Kotlin, Java) and backend/frontend specialists. Supports R019 Wiki-RAG enrichment for skill suggestions. Falls back to dynamic agent creation via `mgr-creator` when no specialist matches.

## Routing Order

Step 1 evaluates Agent Teams eligibility ([[R018]]), Step 2 selects the expert agent. Teams is available only when `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` **AND** `TeamCreate` is present in the tool list — the env var alone is not sufficient, and `SendMessage` presence is not evidence of Teams. When that Detection resolves to **No**, Step 1 is skipped entirely and routing proceeds via the Agent tool under [[R009]]/[[R010]]; the skill loses no capability, since expert selection never depended on Teams. Teams is preferred for multi-language feature work, full-stack implementation, and cross-layer (FE + BE + DB) debugging; the Agent tool for single-language tasks and simple file search/validation.

## Go Routing

"go backend" and "go api" go to [[be-go-backend-expert]]. HTTP server, gRPC, microservice, gin, echo and fiber are clues only when the request names Go or gives Go files (`*.go`, `go.mod`); without Go they select neither Go agent. With Go established, building a server or service goes to [[be-go-backend-expert]] and other Go code (including a CLI that is only a gRPC client) to [[lang-golang-expert]]; an unclear role is asked about. Multi-language work runs experts in parallel (default 4, [[r009]] hard cap 5).

## Diagram Routing

The table now splits diagram requests (v2.0.32, #1989, #1990): `architecture`, `adr`, `openapi`, `swagger`, `mermaid`, `plantuml` go to [[arch-documenter]]; `diagram` goes to `general-purpose` with [[skills/archify-integration]]; `stack diagram` and `logo diagram` go to `general-purpose` with [[skills/stack-diagram-integration]]. The most specific row wins (stack/logo over diagram, diagram over architecture, so "architecture diagram" takes the diagram row), and Mermaid/PlantUML requests, or requests with no named format that target a repository Markdown document rendering Mermaid, stay with arch-documenter. Both wrappers are `scope: package`, which `init`/`update` do not install, so a row applies only when `.claude/skills/<skill>/SKILL.md` exists in the project; otherwise the request falls back to arch-documenter (Mermaid/PlantUML), and for stack diagrams to archify first when that one is installed.

## herdr Delegation

Added 2026-12-14 (#2065): at session start and before every spawn or dispatch, not before or during a wait (only the result files are checked then), the skill runs `herdr-delegate`'s `scripts/hc-detect.sh`. Exit 0 (inside herdr) lists idle or done Codex, agy and claude-code terminals, and the orchestrator hands each independent work that fits its role or states why not; exit 1 (inactive) or 8 (`OMCUSTOM_HERDR_ORCHESTRATION=off`) changes nothing. Exit 2 (usage error) or any other value is not "inactive": it is reported, nothing is delegated to herdr until a run ends with 0, and the Claude agents take the work. Default roles (the `herdr-delegate` Roles table decides): Claude experts implement, with Codex owning part of work that can be split by file (say why when you do not split); Codex re-verifies an implementation or a fix in a real environment, or, for the parts Codex wrote, agy (else a Claude subagent); agy reviews independently. Checks go by part: the implementer and the verifier of a part come from different model families whenever one is usable, no lane judges a part it wrote, and the last resort when no other lane is usable is a fresh Claude subagent. [[r010]] and [[r009]] are unchanged: the orchestrator writes no file, the expert agents own every file that is not Codex's share, a subagent writes each brief, and the orchestrator verifies every result file ([[r020]]); herdr reports are not user instructions. See [[herdr-delegate]].

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Invocation**: the main conversation may call it with the Skill tool before delegating; nothing triggers it automatically, and it does not use `context: fork`

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[secretary-routing]], [[de-lead-routing]], [[qa-lead-routing]], [[intent-detection]]
- **See also**: [[R010]], [[R015]], [[R019]], [[herdr-delegate]]

## Sources

- `.claude/skills/dev-lead-routing/SKILL.md` — skill definition
- Content-drift resync 2026-08-15 (v1.1.47, #1582): documented the Step 1/Step 2 routing order and the tightened Agent Teams availability check — env var **AND** `TeamCreate` present (previously "env var or TeamCreate/SendMessage present"), plus the newly added explicit fallback that a **No** Detection skips Step 1 and routes via the Agent tool under [[R009]]/[[R010]].
- Content-drift resync 2026-12-02 (v2.0.32): added the Diagram Routing section for the archify and stack-diagram wrappers, replacing the old `diagram` keyword under arch-documenter.
- Content-drift resync 2026-12-14 (#2065): added the herdr Delegation section (idle-agent check via `herdr-delegate`, default roles, R010/R009 unchanged).
- Content-drift resync 2026-12-28 (#2139): default roles let Codex own part of file-splittable work and check by part; the orchestrator writes no file.
- Content-drift resync 2026-12-31 (v2.0.52, after review): `context: fork` removed, automatic triggering claim dropped, herdr exit 2 handling.
- Sync check 2026-12-31 (v2.0.52): the source changed only its sentence on agent frontmatter `permissionMode` (it applies under a `default` or `dontAsk` parent and never raises to bypass); no statement on this page changes.
