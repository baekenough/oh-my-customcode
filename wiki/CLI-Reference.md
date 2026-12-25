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
| `omcustom sync --export <path>` | Export `.claude/` as a reusable snapshot |

## What update changes and skips

`omcustom update` compares content, not only version numbers. A component is skipped when its recorded version is current and copying it would change nothing (same content and executable bits, recorded in the lockfile); a missing or changed file is written again, also at the same version. Files you keep do not count.

- A run with nothing to do writes nothing in the project, but it can still repair root files and `CLAUDE.md`, hook registrations, old hook commands and retired files.
- `--backup` makes the backup before the first write; a run that writes nothing makes none.
- `--dry-run` takes the same steps as the real run, without the writes. It lists the components, the files that stay, the root, settings and `.gitignore` changes, the files that would be moved, deleted, or saved and replaced, and names as `would fail` what could not be written. It does not list the unedited shipped files of a component it names, `.omcustomrc.json`, the lockfile (listed only in special cases) or the project registry. It exits `0` unless the preview itself fails.
- A component that fails, or a repair that cannot be written (hook registration, an old hook command, a retired or root file, `CLAUDE.md`, the lockfile and the like), is listed as failed with the reason and not counted as updated. The rest is still updated, the exit code is `1`, and the next run tries again. A `.gitignore` that cannot be changed is only a warning.
- `update --all` runs on every registered project, whatever version it states, and writes only to registered projects; projects found by folder search (empty registry) are only reported. If any project failed, the others are still updated and the exit code is `1`; a skipped project is no failure.
- In a terminal, `update` without `--all` lets you choose when it finds more than one project; if you select nothing, nothing is updated.
- A project newer than the CLI, judged by the highest version recorded in the config, lockfile and registry, is never written by `update`, not even with `--force` or `--force-overwrite-all`. `init` (also with `--from-snapshot`) refuses it with exit code `1` unless you pass `init --force`, which still makes a backup.
- Before writing, `update` checks the folder. Without a config or a lockfile it is not an installation: `update` installs into the current folder, `update --all` writes nothing. A lockfile that is unreadable or has no version is written again by `update` when another record gives a version; otherwise `update` stops. `update --all` fails such a project, and also one whose config version is not a version, without writing (`update` repairs the latter).
- If `.omcustomrc.json` exists but cannot be read or parsed, or a setting or preserve entry is of the wrong kind, `update` and `init` stop before any write, name the file and field, and exit non-zero, also with `--dry-run` and `init --from-snapshot`; with `--all` the other projects are still updated. A missing file is normal.
- An `init` that fails after it started, also on a single component, on the lockfile, or on restoring or writing a settings file, exits with code `1`; `init --from-snapshot` too. Over an existing `.claude/`, `init` first moves `.claude/`, `guides/` and `CLAUDE.md` into `.claude-backup-<timestamp>/` and restores settings and agent memory; `init --from-snapshot` moves nothing and saves only the files the snapshot replaces there; when it refuses a path, it prints why.

## What update keeps

`omcustom update` keeps the paths listed in `preserveFiles` in `.omcustomrc.json` and the customization manifest's preserve rules. An entry is a project-root-relative file, or a directory with everything below it; it is not a glob. `MUST-*.md` rules that the lockfile proves you edited are kept without being listed, and `update` names them because they stay on their old text. If the lockfile cannot tell, the rule is first copied to `.omcustom-backup-<timestamp>/retired/` and then updated. See [[Customization]].

## Replaced files

Before `init`, `init --from-snapshot` or `update` replaces a file with different content, the previous version is saved in this run's backup folder and read back; a file that cannot be saved (or is read-only) is not written and is reported as failed. `init` saves to `.claude-backup-<timestamp>/`, `update` to `.omcustom-backup-<timestamp>/retired/`. Only the owner can enter a backup folder, and no rewritten, merged, restored or replaced file or folder becomes accessible to more people than before; a new file gets the mode that your `umask` leaves. When a JSON or YAML file cannot be parsed, no message quotes it; messages about settings, the config, the lockfile and the rules index give the error kind and, when known, the line and column.

- Without a copy: files the lockfile proves unedited (a lockfile from before 2.0.46 proves nothing), RTK leftovers that `update` deletes, and the text of `CLAUDE.md` between `<!-- omcustom:start -->` and `<!-- omcustom:end -->`, so write your own text outside the markers. `update --force` replaces the whole `CLAUDE.md` and saves it, as does `update` without a lockfile when there is text between the markers.
- Links to places inside the project are kept, and the target is saved and written. Nothing is written through a folder link that leads outside (the component fails); a file linked outside is replaced by a regular file, and the outside file stays as it is.

## sync --export

An export needs a path. An empty or missing folder, or an earlier export, is accepted (changed files are saved in the target's `.omcustom-backup-<timestamp>/` first). A project with oh-my-customcode, another folder with files, or a link to a folder needs `--force`, which saves every replaced file first. A file, a broken link, a folder that cannot be read, the current project and folders in its `.claude/` or `guides/` are refused even with `--force`. Snapshots made before 2.0.46 are not recognised as exports; export into them once with `--force`.

A snapshot holds `.claude/` and `guides/`. Left out at any depth and in any upper or lower case, also when a link leads through them, are local files below `.claude/` (`agent-memory`, `agent-memory-local`, `outputs`, names with `settings.local`) and secrets and git data (`.git`, `.env` and `.env.*` except `.env.example`, `.env.sample` and `.env.template`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`); each secret is named. Everything else below the two folders is exported, also files that git ignores, so look at a snapshot before you share it. Its lockfile lists only files that are in the snapshot. What the export writes is as closed as in the project: when the project folder is private, `.claude/`, `guides/` and the lockfile in the snapshot are too; a target folder that already exists keeps its mode.

No link in a snapshot leads out of it: a link below `.claude/` or `guides/` gets in only when it leads to something exported, as a relative link. Otherwise it is left out and named: also a link to other project content, including a linked folder such as `.claude/skills`, and links that lead outside the project, are broken or point to local files. A `.claude/` or `guides/` that is itself a link to another folder of the project is exported as a folder, except for what is always left out. A `guides/` link to the project folder, to a folder that holds `.claude/`, or into `.git` is left out and named; a `.claude/` link like that stops the export. What a link named `agent-memory` or `outputs` leads to is local too (unless it holds `.claude/` or `guides/`), and content left out for that reason is named. When `.claude/` or `guides/` has files and all of them are local or secret, nothing is written and the exit code is `1`. An export deletes nothing in the target; old files that the project no longer has are named. A link in the target that leads outside it and is not written by the export is left alone, and the exit code is `1`.

## Hook registration

Claude Code runs only the hooks that a settings file registers. A full update (or `--hooks`) and `omcustom doctor --fix` register in `.claude/settings.local.json` the hooks of `.claude/hooks/hooks.json` that no project settings file registers. They only add; your own hooks and settings stay as they are. A settings file that is not valid JSON is left unchanged and counts as a failed repair (exit code `1`).

To turn this off, set `{ "preferences": { "autoRegisterHooks": false } }` in `.omcustomrc.json`.

`omcustom doctor` exits with `1` when at least one check still fails at the end; a check that `--fix` repaired and a warning do not count. `--fix` does not remove a broken link in a folder that is really outside the project (for example behind a linked `.claude/skills`); the check fails and names it.

If `.omcustomrc.json` exists but cannot be read, `omcustom doctor` reports a failed `Config` check, and `--fix` does not register hooks or remove broken links until the file is fixed; it still creates missing directories and installs a missing Codex CLI.

---

**See also:** [[Quick Start]] | [[Built-in Commands]]
