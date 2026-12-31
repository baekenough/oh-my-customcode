---
name: profile
description: Load a skill profile to switch the plugin set (web-app/data-eng/harness-dev/minimal). Use to focus a workflow and shrink the skill list (#1041).
scope: package
user-invocable: true
argument-hint: "<profile-name> | list | current"
---

# Profile Loader

Switch the active plugin set to match a workflow profile, reducing per-spawn skill enumeration overhead (see #1041, #1080).

## Usage

```
/profile list                   # Show all available profiles
/profile current                # Show currently active profile
/profile load <name>            # Activate a profile (requires session restart)
/profile reset                  # Remove the active profile marker only (plugins stay as they are)
```

## Where this works

The profiles are in the oh-my-customcode source repository only. `omcustom init` and `omcustom update` do not install `.claude/profiles/`, so in another project `/profile list` finds nothing. Say so there and stop; do not create profiles.

## Implementation rules

> **User-wide file: ask first (R002)**
> `~/.claude/settings.json` applies to every project of the user. `/profile load` writes it only after the user has seen the diff and approved it in this call. No permission mode replaces this approval, and an unattended run stops at the diff.

> **.claude/ path handling (CC v2.1.121+)**
> Direct Write/Edit on `.claude/profiles/.active` is permitted under the `bypassPermissions` permission mode (CC v2.1.121+, #1101). The legacy `/tmp/*.sh` bypass is deprecated. For CC < v2.1.121, see git history for the legacy pattern.

## Profiles directory

Profiles live in `.claude/profiles/*.json`. Active profile marker: `.claude/profiles/.active` (plain text, contains profile name).

Global plugin state is stored in `~/.claude/settings.json` under `enabledPlugins` (object: plugin-key → boolean).

## Workflow: `/profile list`

1. `Read .claude/profiles/` — glob `*.json`
2. For each JSON file: read `name` and `description` fields
3. Check `.claude/profiles/.active` for currently active profile
4. Print table:

```
Available profiles:
  web-app      Web application development (frontend + auth + deploy)
  data-eng     Data engineering sessions (Airflow, Spark, Kafka, Snowflake, dbt)
  harness-dev  oh-my-customcode harness development (agent/skill/rule authoring)
  minimal      Minimal plugin set for low-overhead sessions (memory + core only)

Active: web-app  (restart required to apply plugin changes)
```

## Workflow: `/profile current`

1. Read `.claude/profiles/.active`
2. If exists: print `Active profile: <name>`
3. If missing: print `No profile marker. The plugins in use are those in enabledPlugins of ~/.claude/settings.json`

## Workflow: `/profile load <name>`

1. Locate `.claude/profiles/<name>.json`
2. Read profile JSON — extract `plugins.enabled` and `plugins.disabled`
3. Read `~/.claude/settings.json` — extract current `enabledPlugins` object
4. Compute diff:
   - Plugins to enable: in `plugins.enabled` but currently `false` or absent
   - Plugins to disable: in `plugins.disabled` but currently `true`
5. Show diff to user:

```
Profile: web-app
  Enable:  context7, superpowers, vercel, ui-design, ...
  Disable: codex, ralph-wiggum, agent-sdk-dev, ...
```

6. Ask for approval with AskUserQuestion, and wait for the answer:

```
[Permission Request]
Action: change enabledPlugins in ~/.claude/settings.json (applies to all your projects)
Required: Write | Reason: load profile 'web-app' | Risk: Medium
Approve?
```

   - Approved: go on with step 7.
   - Declined, no answer, or nobody to ask: write nothing, neither the settings file nor the marker. Print `[Cancelled] No file changed` and stop.

7. Apply the approved changes to `~/.claude/settings.json`:
   - Read `~/.claude/settings.json` again. If a plugin of this profile has another value than when the diff was shown, write nothing: show the new diff and go back to step 6.
   - Merge the diff into `enabledPlugins` (set enabled plugins to `true`, disabled plugins to `false`), then Write the updated JSON back.
   - Read the file once more. Go on only if it is valid JSON and every plugin of the diff has its new value. Otherwise print `[Failed] ~/.claude/settings.json was not changed as shown` with the plugins that differ, write no marker, and stop.

8. Write active marker via direct Write on `.claude/profiles/.active` (under `bypassPermissions` permission mode):
   - Write the profile `<name>` as plain text content to `.claude/profiles/.active`, and read it back.
   - If that fails: print `[Partly done] The plugins were changed in ~/.claude/settings.json, but the marker .claude/profiles/.active was not written`, and stop.

9. Confirm:

```
[Done] Profile 'web-app' applied to ~/.claude/settings.json
Active marker written to .claude/profiles/.active
IMPORTANT: Restart this Claude Code session for plugin changes to take effect.
```

## Workflow: `/profile reset`

1. Remove `.claude/profiles/.active` marker via direct `Bash: [ -e .claude/profiles/.active ] && rm .claude/profiles/.active` (no `-f`, no `/bin/rm`; an `rm` that resolves to a safety wrapper is used as is) (under `bypassPermissions` permission mode)
2. Check that `.claude/profiles/.active` is gone. If it still exists, print `[Failed] The marker could not be removed` with the error, and stop.
3. Print: `[Done] Profile marker removed. ~/.claude/settings.json is unchanged, so the plugins stay as they are.`
4. Note: does NOT revert `~/.claude/settings.json` — user should re-run `/profile load <other>` or manually restore

## Notes

- Profile changes to `~/.claude/settings.json` take effect only after session restart
- Profiles define a subset: plugins not listed in `enabled` or `disabled` keep their current state
- Profile JSON `enabled`/`disabled` lists use full plugin keys: `<name>@<marketplace>` format
- All writes in the project's `.claude/` use direct Write/Edit/Bash (CC v2.1.121+, no `/tmp` wrapping — see Implementation rules above)
