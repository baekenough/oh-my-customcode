---
title: fe-vercel-agent
type: agent
updated: 2026-12-31
sources:
  - .claude/agents/fe-vercel-agent.md
related:
  - [[lang-typescript-expert]]
  - [[fe-design-expert]]
  - [[fe-vuejs-agent]]
  - [[fe-svelte-agent]]
  - [[tool-optimizer]]
  - [[db-supabase-expert]]
---

# fe-vercel-agent

Frontend specialist for React/Next.js optimization, web design review (accessibility, UX), and Vercel deployment automation.

## Overview

`fe-vercel-agent` is an external agent derived from [vercel-labs/agent-skills](https://github.com/vercel-labs/agent-skills) (v1.0.0). It covers React/Next.js optimization (32 rules), web design review for accessibility (44 rules) and UX/UI (ARIA, dark mode, i18n), and Vercel deployment with the Vercel CLI, on request.

The agent uses two skills: `web-design-guidelines` for UI/UX review and `impeccable-design` (AI design language covering typography, color, motion, layout, UX writing) for UI steering.

## Key Details

- **Model**: claude-sonnet-5-6
- **Domain**: frontend
- **Tools**: Read, Write, Edit, Grep, Glob, Bash
- **Skills**: `web-design-guidelines`, `impeccable-design`
- **Memory**: local
- **Effort**: medium
- **Permission mode**: bypassPermissions
- **Source**: external from https://github.com/vercel-labs/agent-skills (v1.0.0)

## Relationships

- **Depends on**: `web-design-guidelines` skill, `impeccable-design` skill
- **Used by**: `dev-lead-routing` skill (React/Next.js/Vercel task routing), R010 delegation table
- **See also**: [[lang-typescript-expert]] (TypeScript), [[fe-design-expert]] (aesthetic quality), [[tool-optimizer]] (bundle size), [[db-supabase-expert]] (Supabase backend)

## Sources

- `.claude/agents/fe-vercel-agent.md` — agent definition
