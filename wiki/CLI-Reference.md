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

`omcustom update` compares content, not only version numbers. A component is skipped when its recorded version is current and copying it would change nothing (same content, no executable bit missing, recorded in the lockfile; an executable bit too many is no difference); a missing or changed file is written again, also at the same version. Files you keep do not count.

- A run with nothing to do writes nothing in the project, but it can still repair root files and `CLAUDE.md`, hook registrations, old hook commands and retired files.
- `--backup` makes the backup before the first write; a run that writes nothing makes none. With it, nothing is deleted from the backup folder at the end.
- `--dry-run` takes the same steps as the real run, without the writes. It lists the components, the files that stay, the root, settings and `.gitignore` changes, the files that would be moved, deleted, or saved and replaced, and names as `would fail` what could not be written. It does not list the unedited shipped files of a component it names, `.omcustomrc.json`, the lockfile (listed only in special cases) or the project registry. It exits `0` unless the preview itself fails.
- A component that fails, or a repair that cannot be written (hook registration, an old hook command, a retired or root file, `CLAUDE.md`, the lockfile and the like), is listed as failed with the reason and not counted as updated. The rest is still updated, the exit code is `1`, and the next run tries again. A `.gitignore` that cannot be changed is only a warning.
- `update --all` runs on every registered project, whatever version it states, and writes only to registered projects; projects found by folder search (empty registry) are only reported. If any project failed, the others are still updated and the exit code is `1`; a skipped project is no failure.
- In a terminal, `update` without `--all` lets you choose when it finds more than one project; if you select nothing, nothing is updated.
- A project newer than the CLI, judged by the highest version recorded in the config, lockfile and registry, is never written by `update`, not even with `--force` or `--force-overwrite-all`. `init` (also with `--from-snapshot`) refuses it with exit code `1` unless you pass `init --force`, which still makes a backup.
- Before writing, `update` checks the folder. Without a config or a lockfile it is not an installation: `update` installs into the current folder, `update --all` writes nothing. A lockfile that is unreadable or has no version is written again by `update` when another record gives a version; otherwise `update` stops. `update --all` fails such a project, and also one whose config version is not a version, without writing (`update` repairs the latter).
- If `.omcustomrc.json` exists but cannot be read or parsed, or a setting or preserve entry is of the wrong kind, `update` and `init` stop before any write, name the file and field, and exit non-zero, also with `--dry-run` and `init --from-snapshot`; with `--all` the other projects are still updated. A missing file is normal.
- An `init` that fails after it started, also on a single component, on the lockfile, or on restoring or writing a settings file, exits with code `1`; `init --from-snapshot` too. Over an existing installation, `init` moves `CLAUDE.md`, `.claude/`, `guides/`, `.omcustomrc.json`, `.omcustom.lock.json` and `tests/tsconfig.json` into `.claude-backup-<timestamp>/`, installs again, and puts back your settings, agent memory and every file or skill of yours that your hooks call. It stops before the first change when a settings file, a file your hooks call, or a file that a hook you wrote or edited names cannot be read, or the package is damaged; a failed step puts the old installation back. After a killed run the next command changes nothing and says so: `init` restores and installs again, `init --rollback` only restores.
- `init --from-snapshot` moves nothing and saves only the files the snapshot replaces; when it refuses a path, it prints why.
- Commands that write in a project (`init`, `update`, `doctor --fix`, `sync --export`) lock it; a second one writes nothing and exits with `1`.

## What update keeps

`omcustom update` keeps the paths listed in `preserveFiles` in `.omcustomrc.json` and the customization manifest's preserve rules. An entry is a project-root-relative file, or a directory with everything below it; it is not a glob. `MUST-*.md` rules that the lockfile proves you edited are kept without being listed, and `update` names them because they stay on their old text. If the lockfile cannot tell, the rule is first copied to `.omcustom-backup-<timestamp>/retired/` and then updated; the copy stays unless it equals a shipped version. See [[Customization]].

## Replaced files

Before `init`, `init --from-snapshot` or `update` replaces a file with different content, the previous version is saved in this run's backup folder and read back; a file that cannot be saved (or is read-only) is not written and is reported as failed. `init` saves to `.claude-backup-<timestamp>/` and keeps these copies; `update` saves to `.omcustom-backup-<timestamp>/retired/` and deletes at the end those that hold nothing of yours (see below). Only the owner can enter a backup folder, and no rewritten, merged, restored or replaced file or folder becomes accessible to more people than before; a new file gets the mode that your `umask` leaves. When a JSON or YAML file cannot be parsed, no message quotes it; messages about settings, the config, the lockfile and the rules index give the error kind and, when known, the line and column.

- Without a copy: files the lockfile proves unedited (a lockfile from before 2.0.46 proves nothing). In `CLAUDE.md`, `update` replaces the text between `<!-- omcustom:start -->` and `<!-- omcustom:end -->`, so write your own text outside the markers; `update --force` replaces the whole document. The previous document is saved in both cases; `update` keeps that copy only when it cannot prove that nothing of yours is lost with it. When the markers are not exactly one start and then one end, `CLAUDE.md` stays as it is and a warning names the lines. RTK leftovers go through the same backup folder.
- On exFAT and FAT32, macOS keeps extra data about `X` in a file `._X` beside it and overwrites or deletes it when `X` is made, replaced or deleted. When a `._X` is your own (for example `._CLAUDE.md`), a command does not touch `X` and names your file; the exit code is usually `1`. Rename your file and run again.
- Links to places inside the project are kept, and the target is saved and written. Nothing is written through a folder link that leads outside (the component fails); a file linked outside is replaced by a regular file, and the outside file stays as it is.

## The backup folder after update

At the end of a run without any failure, `update` deletes from its backup folder what it can prove oh-my-customcode shipped or generated, and removes the folder when nothing is left. A copy stays only when it holds something that was not shipped or generated; what cannot be proven stays too, and the output names the files that stay.

- Proof is a shipped version at the same path (`templates/shipped-content.json` lists the hashes of earlier releases; CRLF line ends count as the same). The lockfile, `.omcustomrc.json`, the settings files, `CLAUDE.md` and `.gitignore` have their own checks of what this omcustom writes.
- So copies stay for files you edited, for a `rules/index.yaml` with your entries, for `.mcp.json`, for a `CLAUDE.md` without markers or with your changes between them or (with `--force`) outside them, and for a settings, config or lockfile with something of yours that the new file does not have.
- Nothing is deleted when the run, a component or a repair failed, or with `--backup`. A killed run can leave files with `.checking-<random>` behind their names.
- A retired file that you had not changed has no copy afterwards; take it from the npm package of the version that shipped it (`npm pack oh-my-customcode@<version>` in an empty folder).
- Some changes are not noticed, for example: a changed number in the count lines of `CLAUDE.md`, and an old shipped version that you put back on purpose when no lockfile record says otherwise.
- Folders of earlier runs are not removed and may hold your edits; list and compare their files before you delete one. In a git project the `.omcustom-backup-*/` line can be added to `.gitignore` even when the folder is removed.

### Known limits

- Do not save `.claude/settings*.json` or `CLAUDE.md` in an editor in the very moment in which `update` replaces them; a save in that window (up to about 2 ms on exFAT and FAT32) is lost.
- On exFAT and FAT32, a killed run can leave a new file empty or cut. Check `.omcustomrc.json`, `.omcustom.lock.json`, `.claude/settings.json`, `.claude/settings.local.json` and `CLAUDE.md`, delete the empty or cut one and run the same command again.
- If `settings.json` and `settings.local.json` are one file through a hard link, a killed update can leave two files. No setting is lost; make the link again.
- A `._X` that you save on exFAT or FAT32 in the very moment in which a command writes `X` can be lost.
- On macOS, a drive with another format than the system drive (for example HFS+) is treated like exFAT: your `._X` stops the write of `X`.
- With the home folder on exFAT or FAT32, your file beside the project registry (`~/._.oh-my-customcode` or `~/.oh-my-customcode/._projects.json`) can keep `init` and `update` from registering a project, without a message; `update --all` then leaves it out. Rename the file and run `omcustom update` in the project.
- A killed run can leave `X.omcustom-<number>-<random>.tmp` beside `X`. The next `update` that handles `X` removes it; if `X` is no longer shipped, delete it yourself.
- Network drives (SMB, NFS) are not tested.

## sync --export

An export needs a path. An empty or missing folder, or an earlier export, is accepted (changed files are saved in the target's `.omcustom-backup-<timestamp>/` first). A project with oh-my-customcode, another folder with files, or a link to a folder needs `--force`, which saves every replaced file first. A file, a broken link, a folder that cannot be read, the current project and folders in its `.claude/` or `guides/` are refused even with `--force`. Snapshots made before 2.0.46 are not recognised as exports; export into them once with `--force`.

A snapshot holds `.claude/` and `guides/`. Left out at any depth and in any upper or lower case, also when a link leads through them, are local files below `.claude/` (`agent-memory`, `agent-memory-local`, `outputs`, names with `settings.local`) and secrets and git data (`.git`, `.env` and `.env.*` except `.env.example`, `.env.sample` and `.env.template`, `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`); each secret is named. Everything else below the two folders is exported, also files that git ignores, so look at a snapshot before you share it. Its lockfile lists only files that are in the snapshot. What the export writes is as closed as in the project: when the project folder is private, `.claude/`, `guides/` and the lockfile in the snapshot are too; a target folder that already exists keeps its mode.

No link in a snapshot leads out of it: a link below `.claude/` or `guides/` gets in only when it leads to something exported, as a relative link. Otherwise it is left out and named: also a link to other project content, including a linked folder such as `.claude/skills`, and links that lead outside the project, are broken or point to local files. A `.claude/` or `guides/` that is itself a link to another folder of the project is exported as a folder, except for what is always left out. A `guides/` link to the project folder, to a folder that holds `.claude/`, or into `.git` is left out and named; a `.claude/` link like that stops the export. What a link named `agent-memory` or `outputs` leads to is local too (unless it holds `.claude/` or `guides/`), and content left out for that reason is named. When `.claude/` or `guides/` has files and all of them are local or secret, nothing is written and the exit code is `1`. An export deletes nothing in the target; old files that the project no longer has are named. A link in the target that leads outside it and is not written by the export is left alone, and the exit code is `1`.

## Codex CLI

`init` and `update` install the Codex CLI with `npm install -g @openai/codex` when there is no `codex` on the PATH. It is the last step, once per command (also for `update --all`), when no project is locked any more. `init --from-snapshot`, `init --rollback`, a dry run and a CI run leave it out, and so does a command that got through no project without a failure. On systems other than macOS and Linux, the command only says how to install it.

- There is no time limit; the download has about 150 MB.
- Ctrl+C stops only this step: the command waits until npm has cleaned up and says how to install it yourself.
- The step never changes the exit code.

## Web UI (removed)

The web UI was removed in 2.0.55, with `omcustom web`, `serve` and `serve-stop`. A server that still runs can be ended with the process number in `~/.omcustom-serve.pid`. Files in `~/.omcustom/evaluations` are kept.

## Hook registration

Claude Code runs only the hooks that a settings file registers. A full update (or `--hooks`) and `omcustom doctor --fix` register in `.claude/settings.local.json` the hooks of `.claude/hooks/hooks.json` that no project settings file registers. They also replace, in both settings files, what an older version registered and this one no longer ships in that form; `init`, `update` and `doctor --fix` name each hook.

- A hook is replaced or removed only when it is exactly what a release wrote. Your own hooks, hooks you edited and other settings keys stay.
- A plain call of a hook script that is no longer shipped is removed, and `update` retires the script like other retired files; an edited script, or one your preserve settings name, stays with its call. The session cost cap and RTK hooks are always removed.
- A script that a settings file still names is not moved; `update`, its dry run and `doctor` name the settings file and the files on the way. In hooks as omcustom ships them, only the scripts that they run count as calls; in a hook of yours, or one you edited, every word counts: a file that it names is read, and what that file names stays too. When a settings file, or any file that the hooks call, cannot be read, no hook script is moved. A hook whose script is missing is not registered, and the hook it would replace stays; the output names the script.
- When one hook replaced several and you had edited one of those, yours stays next to the new one and `update` names it. With a preserved `hooks.json`, the hooks it declares stay in its version; only hooks without a successor go. A hook you replaced inside an omcustom hook group (one that keeps its omcustom `description`) leaves the group yours; delete the group and run `update` again to get the omcustom hook back.
- `init` over an existing `.claude/` puts back every file that a settings file still names.
- `--dry-run` prints what would be registered, replaced and removed. A settings file that is not valid JSON or cannot be read or written is left unchanged and counts as a failed repair (exit code `1`).
- `doctor` also warns about outdated omcustom hooks and hooks that call a missing script.

With `{ "preferences": { "autoRegisterHooks": false } }` in `.omcustomrc.json` nothing is registered or replaced; hooks without a successor are still removed, because their scripts are gone.

The audit log (`~/.claude/audit.jsonl`) is off by default since v2.0.51; `OMCUSTOM_AUDIT_LOG=1` (or `on`) keeps recording. An `update` that moves a project from an older version to 2.0.51 or later says so once per run when the log file exists and the variable is not set; existing log files are left as they are.

`omcustom doctor` exits with `1` when at least one check still fails at the end; a check that `--fix` repaired and a warning do not count. `--fix` writes inside the project only and removes no link.

If `.omcustomrc.json` exists but cannot be read, `omcustom doctor` reports a failed `Config` check, and `--fix` does not register hooks until the file is fixed; it still creates missing directories. `doctor --fix` does not install the Codex CLI.

---

**See also:** [[Quick Start]] | [[Built-in Commands]]
