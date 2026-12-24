# CLI Reference

## Commands

| Command | Description |
|---------|-------------|
| `omcustom init` | Initialize in current project |
| `omcustom init --lang ko` | Initialize with Korean language |
| `omcustom update` | Update to latest version |
| `omcustom list` | List all installed components |
| `omcustom list agents` | List agents only |
| `omcustom doctor` | Verify installation health |
| `omcustom doctor --fix` | Auto-fix common issues |

## What update changes and skips

`omcustom update` compares content, not only version numbers. A component is skipped when its recorded version is current and copying it would change nothing (same content and executable bits, recorded in the lockfile); a missing or changed file is written again, also at the same version. Files you keep do not count.

- A run with nothing to do writes nothing in the project, but it can still repair root files and `CLAUDE.md`, hook registrations, old hook commands and retired files.
- `--backup` makes the backup before the first write; a run that writes nothing makes none.
- `--dry-run` names the components, the preserved file count, the kept rules and the root files that would be written.
- A component that fails, or a repair that cannot be written (hook registration, an old hook command, a retired or root file, `CLAUDE.md`, the lockfile and the like), is listed as failed with the reason and not counted as updated; the exit code stays `0` and the next run tries again.
- `update --all` runs on every registered project, whatever version it states, and writes only to registered projects; projects found by folder search (empty registry) are only reported.
- A project newer than the CLI, judged by the highest version recorded in the config, lockfile and registry, is never written by `update`, not even with `--force` or `--force-overwrite-all`. `init` (also with `--from-snapshot`) refuses it with exit code `1` unless you pass `init --force`, which still makes a backup.
- Before writing, `update` checks the folder. Without a config or a lockfile it is not an installation: `update` installs into the current folder, `update --all` writes nothing. A lockfile that is unreadable or has no version is written again by `update` when another record gives a version; otherwise `update` stops. `update --all` fails such a project, and also one whose config version is not a version, without writing (`update` repairs the latter).
- If `.omcustomrc.json` exists but cannot be read or parsed, or a setting or preserve entry is of the wrong kind, `update` and `init` stop before any write, name the file and field, and exit non-zero, also with `--dry-run` and `init --from-snapshot`; with `--all` the other projects are still updated. A missing file is normal.
- An `init` that fails after it started, also on a single component, exits non-zero. `init --from-snapshot` first backs up what it overwrites: `.claude/`, and `guides/` with `CLAUDE.md`.

## What update keeps

`omcustom update` keeps the paths listed in `preserveFiles` in `.omcustomrc.json` and the customization manifest's preserve rules. An entry is a project-root-relative file, or a directory with everything below it; it is not a glob. `MUST-*.md` rules that the lockfile proves you edited are kept without being listed, and `update` names them because they stay on their old text. If the lockfile cannot tell, the rule is first copied to `.omcustom-backup-<timestamp>/retired/` and then updated. See [[Customization]].

## Hook registration

Claude Code runs only the hooks that a settings file registers. A full update (or `--hooks`) and `omcustom doctor --fix` register in `.claude/settings.local.json` the hooks of `.claude/hooks/hooks.json` that no project settings file registers. They only add; your own hooks and settings stay as they are. A settings file that is not valid JSON is left unchanged, with a warning.

To turn this off, set `{ "preferences": { "autoRegisterHooks": false } }` in `.omcustomrc.json`.

If `.omcustomrc.json` exists but cannot be read, `omcustom doctor` reports a failed `Config` check, and `--fix` does not register hooks or remove broken links until the file is fixed; it still creates missing directories and installs a missing Codex CLI.

---

**See also:** [[Quick Start]] | [[Built-in Commands]]
