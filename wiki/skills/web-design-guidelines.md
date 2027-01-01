---
title: Web Design Guidelines
type: skill
updated: 2027-01-01
sources:
  - .claude/skills/web-design-guidelines/SKILL.md
related:
  - [[fe-design-expert]]
  - [[skills/impeccable-design|impeccable-design]]
---

# Web Design Guidelines

Use to check UI code for accessibility, keyboard use, contrast, performance and UX rules. Visual polish belongs to [[skills/impeccable-design|impeccable-design]].

## Overview

A checklist for UI code review in eleven categories: ARIA labels, focus states, form validation, animations, typography, images, performance, navigation, dark mode, touch interaction (44px minimum targets) and i18n. The flow is: scan the UI components, check them against the category rules, report violations and suggest fixes. It points to `guides/web-design/accessibility.md` (WCAG, color contrast, keyboard navigation, ARIA) and `guides/web-design/performance.md` (Core Web Vitals). Used by `fe-design-expert` during UI code review.

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified

## Relationships

- **Used by agents**: [[fe-design-expert]], [[fe-vercel-agent]] (React)
- **Related skills**: [[skills/impeccable-design|impeccable-design]], [[flutter-best-practices]]
- **See also**: guides/web-design/

## Sources

- `.claude/skills/web-design-guidelines/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): took the React role; the source points to `guides/web-design/` files.
- Content-drift resync 2027-01-01 (v2.0.53): new description; the overview now lists the categories the skill contains.
