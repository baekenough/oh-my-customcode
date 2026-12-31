---
title: Profile
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/profile/SKILL.md
related:
  - [[sys-memory-keeper]]
  - [[token-efficiency-audit]]
  - [[r006]]
  - [[r010]]
  - [[r013]]
---

# Profile

Load a skill profile to switch active plugin set for a specific workflow context.

## Overview

Switches the active plugin set in `~/.claude/settings.json` to match a named workflow profile, reducing per-spawn skill enumeration overhead. Four profiles cover common contexts: web-app, data-eng, harness-dev, and minimal. They exist only in the oh-my-customcode source repository (`omcustom init` and `update` do not install `.claude/profiles/`). Profile changes take effect after session restart. Addresses #1041 hypothesis A (token overhead from full plugin enumeration).

## Key Details

- **Scope**: package
- **User-invocable**: yes
- **Command**: `/profile <profile-name> | list | current`
- **Argument hint**: `<profile-name> | list | current`

## Commands

| Command | Action |
|---------|--------|
| `/profile list` | Show all available profiles and currently active one |
| `/profile current` | Show currently active profile |
| `/profile load <name>` | Activate a profile (requires session restart) |
| `/profile reset` | Remove the active profile marker only (plugins stay as they are) |

## Built-in Profiles

| Profile | Purpose |
|---------|---------|
| `web-app` | Web application development (frontend + auth + deploy) |
| `data-eng` | Data engineering sessions (Airflow, Spark, Kafka, Snowflake, dbt) |
| `harness-dev` | oh-my-customcode harness development (agent/skill/rule authoring) |
| `minimal` | Minimal plugin set for low-overhead sessions (memory + core only) |

## Implementation Notes

- Profile JSON files live in `.claude/profiles/*.json`
- Active profile marker stored in `.claude/profiles/.active`
- Writes in the project's `.claude/` use direct Write/Edit/Bash under the `bypassPermissions` permission mode (CC v2.1.121+, [[r010]] sensitive-path relaxation) — the legacy `/tmp/*.sh` bypass wrapper is deprecated
- `/profile reset` deletes the marker via `Bash: [ -e .claude/profiles/.active ] && rm .claude/profiles/.active` (no `-f`, no `/bin/rm`; an `rm` that resolves to a safety wrapper is used as is)
- `~/.claude/settings.json` applies to every project, so `/profile load` writes it only after the user has seen the diff and approved it in that call ([[r002]]); declined or unattended runs write nothing. The file is read again before writing (a changed value shows a new diff) and after writing; the marker is read back too, and a partial result is reported as such
- `enabledPlugins` there is updated with per-plugin boolean flags
- Plugins not listed in a profile retain their current state; changes apply only after session restart

## Relationships

- **Related issues**: #1041 (token overhead), #1080 (skill implementation), #1101 (bypassPermissions relaxation), #1484 (manifest profiles removal — see [[external-tools]])
- **See also**: [[r010]], [[r013]], [[r006]]

> **Note**: An earlier, separate "manifest profiles" system (`templates/manifest.json#profiles`, `omcustom install --profile`) existed alongside this plugin-profile skill but was never wired into the CLI. It was removed as vestigial in v1.1.29 (#1484) — see [[external-tools]] for the absorption/removal history. This skill (`.claude/profiles/*.json` + `~/.claude/settings.json`) is the only profile system currently in use.

## Sources

- `.claude/skills/profile/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, after review): settings and marker are verified after writing.
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): scope is `package`.
