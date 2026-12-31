---
title: "Web Design Guide"
type: guide
updated: 2026-12-31
sources:
  - guides/web-design/accessibility.md
related:
  - [[fe-design-expert]]
  - [[web-design-guidelines]]
---

# Web Design Guide

Reference documentation for web accessibility, responsive design, and UI best practices. The `web-design-guidelines` skill that uses it checks 44 rules.

## Overview

Covers WCAG 2.1 compliance (Level AA standard), POUR principles (Perceivable, Operable, Understandable, Robust), color contrast ratios, keyboard navigation, ARIA landmarks and attributes, semantic HTML, responsive design patterns, and performance-conscious CSS. Referenced by `fe-design-expert` and the `web-design-guidelines` skill for UI code review.

## Key Topics

- WCAG 2.1 compliance levels and POUR principles
- Color contrast requirements: 4.5:1 normal text, 3:1 large text/UI components
- Keyboard navigation patterns and focus management
- ARIA landmarks, roles, and attributes (`aria-label`, `aria-live`, `aria-expanded`)
- Semantic HTML structure (`<header>`, `<nav>`, `<main>`, `<aside>`, `<footer>`)
- Responsive design with CSS Grid and Flexbox
- Testing tools for accessibility validation

## Relationships

- **Used by agents**: [[fe-design-expert]]
- **Related skills**: [[web-design-guidelines]]
- **See also**: [[guides/impeccable-design|impeccable-design]], [[elements-of-style]], [[typescript]]

## Sources

- `guides/web-design/accessibility.md` — WCAG principles, contrast ratios, ARIA reference
- Sync check 2026-12-31 (v2.0.52, #2148 stage 2): `performance.md` now names the `web-design-guidelines` skill; no statement on this page changes.
