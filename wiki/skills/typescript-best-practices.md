---
title: TypeScript Best Practices
type: skill
updated: 2027-01-01
sources:
  - .claude/skills/typescript-best-practices/SKILL.md
related:
  - [[lang-typescript-expert]]
  - [[web-design-guidelines]]
  - [[fe-vercel-agent]]
  - [[guides/typescript]]
---

# TypeScript Best Practices

Type-safe TypeScript patterns: project decisions where the language allows more than one form.

## Overview

The project's own settings, linters and code win where they differ, except that `eval` and other dynamic code evaluation are never used. Longer examples are in `guides/typescript/`.

- **Compiler and types**: strict mode; `unknown` with narrowing rather than `any`; explicit return types on public APIs; `interface` for object types, `type` for unions, intersections and mapped types; `field?: T`.
- **Declarations**: `const` over `let`, never `var`; function declarations for named functions, arrows for callbacks; explicit `public`/`private`/`protected` rather than `#private`.
- **Naming**: `UpperCamelCase` types, `lowerCamelCase` values, `CONSTANT_CASE` constants; acronyms as words (`loadHttpUrl`).
- **Control flow and errors**: braces always, `===`; throw only `Error`, catch as `unknown`, comment any empty catch.
- **Modules**: named imports and exports, no default exports.
- **Never**: `with`, `const enum`, changes to built-in prototypes, wrapper objects.

Used by [[lang-typescript-expert]] and [[fe-vercel-agent]].

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified

## Relationships

- **Used by agents**: [[lang-typescript-expert]], [[fe-vercel-agent]]
- **Related skills**: [[web-design-guidelines]]
- **See also**: [[guides/typescript]]

## Sources

- `.claude/skills/typescript-best-practices/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): links to merged or removed skills point to their successors.
- Content-drift resync 2027-01-01 (v2.0.53): the skill body was shortened; topics the skill does not cover were removed.
