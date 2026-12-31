---
title: Django Best Practices
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/django-best-practices/SKILL.md
related:
  - [[be-django-expert]]
  - [[python-best-practices]]
  - [[guides/postgres]]
---

# Django Best Practices

Django patterns for production-ready Python web applications.

## Overview

Reference patterns for Django applications: project structure (settings split by environment, app-per-feature layout), custom User model, model Meta conventions, query optimization (select_related, prefetch_related, bulk_create), CBV vs FBV guidance, DRF serializers, service layer, global exception handling, and profile-based configuration. Used by `be-django-expert`.

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified

## Relationships

- **Used by agents**: [[be-django-expert]]
- **Related skills**: [[python-best-practices]], [[guides/postgres]], [[alembic-best-practices]]
- **See also**: guides/django-best-practices/

## Sources

- `.claude/skills/django-best-practices/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): links to merged or removed skills point to their successors.
