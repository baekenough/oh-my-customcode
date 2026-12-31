---
title: Adversarial Review
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/adversarial-review/SKILL.md
  - .claude/skills/adversarial-review/pre-flight.md
related:
  - [[dev-review]]
  - [[sec-codeql-expert]]
  - [[cve-triage]]
  - [[crg-integration]]
  - [[security-agentshield-pre-flight]]
---

# Adversarial Review

Security review with an attacker's mindset, on existing code or on a planned change.

## Overview

The review uses STRIDE and OWASP in four phases: trust boundaries, attack surface, business logic, and defenses. `--depth quick` runs the first two, `thorough` all four with exploitation scenarios. Each finding has category, severity, location, attack and fix. A checklist also asks whether agents stay inside their declared tools, file scope and domain.

## Before the code exists: `--pre`

`--pre "<files or area> — <intent>"` needs no existing file (`pre-flight.md`). It classifies the trust-boundary area, matches risk keywords (token, upload, eval, admin and more) and answers PROCEED, CAUTION or BLOCK with a checklist. It is advice only and blocks no tool; its recall is heuristic, so a review after implementation is still needed. It replaces the removed sec-agentshield-wrapper skill.

Recommended order: `--pre`, implementation, review, then [[sec-codeql-expert]].

With CRG connected, `get_impact_radius_tool`, `query_graph_tool`, `get_minimal_context_tool` and `detect_changes_tool` map the boundaries first (recommended for large changes or at 80% context); otherwise grep and the CodeQL expert.

## Key Details

- **Scope**: core
- **User-invocable**: yes
- **Command**: `/adversarial-review`
- **Effort**: not specified
- **Argument hint**: `<file-or-directory> [--depth quick|thorough] | --pre "<files or area> — <intent>"`

## Relationships

- **Used by agents**: [[sec-codeql-expert]]
- **Related skills**: [[dev-review]], [[cve-triage]], [[crg-integration]]
- **See also**: [[r002]], [[security-agentshield-pre-flight]], [[token-efficiency-crg]]
- **Old name**: [[skills/sec-agentshield-wrapper|sec-agentshield-wrapper]] (moved-name notice)

## Sources

- `.claude/skills/adversarial-review/SKILL.md`
- `.claude/skills/adversarial-review/pre-flight.md`
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): gained the `--pre` mode.
- Sync check 2026-12-31 (v2.0.52): the source changed only its sentence on agent frontmatter `permissionMode` (it applies under a `default` or `dontAsk` parent and never raises to bypass); no statement on this page changes.
