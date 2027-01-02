# CLI Commands

oh-my-customcode provides a CLI tool (`omcustom`) for managing Claude agent system templates.

The option tables below follow `omcustom <command> --help`. Run it for the text in your installed version.

## Overview

| Command | Description |
|---------|-------------|
| `omcustom init` | Initialize agent system |
| `omcustom update` | Update managed components to latest templates |
| `omcustom list` | List installed components |
| `omcustom sync` | Check `.claude/` configuration drift or export a snapshot |
| `omcustom doctor` | Verify installation health |
| `omcustom security` | Scan hooks, settings, and templates for security issues |
| `omcustom projects` | List projects on this machine where oh-my-customcode is installed |
| `omcustom unregister` | Remove a project from the local registry |

## Self-update

`init` and `update` update the CLI itself to the latest published version before doing any work:

- There is no prompt, in a terminal or not. npm is queried fresh on every run.
- After installing, the new version is started with `--version`. The CLI re-runs the same command on it only if it reports the expected version; otherwise it prints one notice and continues with the current version.
- Under `npx`, the re-run is pinned to the resolved version (`npx -y oh-my-customcode@<version>`).
- If the running CLI is not under `npm root -g` (for example a pnpm, bun, or volta global, or `bunx`/`pnpm dlx`), nothing is installed and one line says to update it with the package manager that installed it. The rule is path-based: any install outside `npm root -g` is not auto-updated, gets this line on every run, and `--skip-self` silences it. Volta is an unmeasured example of such an install (its package directory is expected, not verified, to be outside `npm root -g`); detection has no Volta special case.
- While the re-run child is running, Ctrl+C (SIGINT) is held by the parent until the child exits. If the child exits normally, its exit code is the one your shell sees; if the child is killed by SIGINT, the parent exits 130.
- While any other child runs (`npm view`, `npm root -g`, `npm install -g`, the `--version` probe), Ctrl+C is also held until that child exits. If Ctrl+C ended that child (killed by SIGINT, or exited with code 130), the command stops with exit code 130 and does not continue into the update work (the [Codex step](#codex-cli) is different: nothing comes after it); it is not reported as a failed lookup, install, or probe.
- CI runs the tests for this Ctrl+C handling on Linux (`ubuntu-latest`) only, not on macOS. Windows is not a supported platform. Windows may report a Ctrl+C-terminated child as an exit code (0xC000013A) rather than a signal; this has not been measured.
- Every failure prints one line and the command continues with the current version:
  - A failed version lookup, install, `--version` probe, or re-run names `npm install -g oh-my-customcode@latest` and `--skip-self`.
  - A version mismatch between the installed package and the running `omcustom` binary (or an undeterminable binary version) names only `npm install -g oh-my-customcode@latest`, to be run with the npm that owns the binary.
  - A CLI outside `npm root -g` prints its own line with the CLI path and the npm global root. It says to update with the tool that installed it (or to re-link a linked checkout) and mentions `--skip-self`, but does not name the `npm install -g` command.

Self-update is skipped when any of these applies:

- CI: any non-empty `CI`, `GITHUB_ACTIONS`, or `TF_BUILD` value other than `false` or `0` (case-insensitive)
- `OMCUSTOM_SKIP_SELF_UPDATE=true`
- the global `--skip-version-check` option
- `--skip-self` (available on both `init` and `update`)
- `update --dry-run` (prints one line saying self-update was skipped)
- `init --rollback`, which works without the network

If an old global CLI cannot update itself, install the latest once with `npm install -g oh-my-customcode@latest` (see the README troubleshooting section).

## One command at a time

Commands that write in a project (`init`, `update`, `doctor --fix`, and `sync --export` for both folders) lock it with a file in the project folder. While one of them runs, another one writes nothing, names the running command and exits with `1`; `update --all` reports the project as failed and goes on with the others. The next command takes over the lock of a process that is gone. When it cannot tell, for example because the lock is from another computer, the message names the files to delete.

## Codex CLI

`init` and `update` install the Codex CLI with `npm install -g @openai/codex` when there is no `codex` on the PATH. It is the last step: once per command, also for `update --all`, when no project is locked any more. `init --from-snapshot`, `init --rollback`, a dry run and a CI run leave it out, and so does a command that got through no project without a failure. On systems other than macOS and Linux, the command only says how to install it.

- There is no time limit. The download has about 150 MB.
- Ctrl+C stops only this step. The command waits until npm has cleaned up, says that the installation was stopped and how to do it yourself.
- This step never changes the exit code, not when it fails and not after Ctrl+C: the work in your projects is done before it starts, and Codex is optional.

## init

Initialize the agent system in your current project. The last line of the output is the result, and an `init` that fails after it started exits with a non-zero code. The same holds for `init --from-snapshot`.

Over an existing installation, `init` moves `CLAUDE.md`, `.claude/`, `guides/`, `.omcustomrc.json`, `.omcustom.lock.json` and `tests/tsconfig.json` into `.claude-backup-<timestamp>/` and installs again. Then it puts back your settings, agent memory, and every file or skill of yours that your hooks still call. Hooks in your settings are treated as in an update, see [Hook registration](#hook-registration): your own hooks and your edits of omcustom hooks stay. To get the shipped version of a hook you edited, delete it from the settings file and run `init` or `update` again.

- **It stops before the first change** when a settings file is not valid JSON or cannot be read, when a file that your hooks call, or that a hook you wrote or edited names, cannot be read, or when the installed package is damaged. The message names the file.
- **When a step fails**, for example on a full disk, the old installation is put back, and the message says so.
- **When it is killed**, the next command says so and changes nothing. `omcustom init` then puts the old installation back and installs again; `omcustom init --rollback` only puts it back. What was written in the meantime is kept in `set-aside-<n>/` in the backup folder, which is named. That backup folder stays after every rollback, also after a step that failed, and holds at least `run.json`. In a git project, the pattern for backup folders is added to `.gitignore` when it is missing; the old `.gitignore` is then in the folder too. Look at `set-aside-<n>/` when there is one; after that you can delete the folder.
- **A file of yours behind a link**, such as a linked `CLAUDE.md`, is written last, and its original is saved in `changed/` in the backup folder. When it cannot be written, the new installation stays, the message says what is left to do, and the exit code is non-zero.
- **Your preserve settings do not hold it back**, because it installs again. Files that they name and that were replaced or left in the backup are listed with their place there, up to ten, then a count.

With `--from-snapshot` nothing is moved: only the files that the snapshot replaces are saved there. See [Replaced files](#replaced-files). A snapshot install records its version in the lockfile, the registry and an existing `.omcustomrc.json`; it does not create the config.

```bash
omcustom init [options]
```

### Options

| Option | Description |
|--------|-------------|
| `-l, --lang <language>` | Language for templates (`en` or `ko`) |
| `--domain <domain>` | Install only the agents of one domain (`backend`, `frontend`, `data-engineering`, `devops`) and the universal ones; skills are not filtered. `all` installs all agents. See [Changing the domain](#changing-the-domain) |
| `--yes` | Skip the interactive wizard and use defaults |
| `--from-snapshot <path>` | Install from a pre-configured team snapshot directory |
| `--no-agent-teams` | Do not enable Claude Code Agent Teams (`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`) in `.claude/settings.json` |
| `--rollback` | Put the project back that an interrupted `init` left, and install nothing, also no newer CLI. Not together with `--from-snapshot` |
| `--skip-self` | Skip self-update of the oh-my-customcode package |
| `--force` | Install even over a project that is newer than this CLI. A backup is still made. With `--from-snapshot`, a later `update` can still refuse the project, because newer versions stay recorded |

Without `--force`, `init` (with or without `--from-snapshot`) refuses a project that is newer than the CLI, writes nothing and exits with code `1`.

By default `init` writes `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` into the `env` block of `.claude/settings.json` (merged with existing settings). `--no-agent-teams` leaves it out.

### Changing the domain

Set `"domain"` in `.omcustomrc.json`, or remove the line for all agents, and run `omcustom update --agents`. This adds agents and removes none. `omcustom init --domain <name>` installs again with only that domain; without `--domain` it installs all. An agent outside the domain that you delete does not come back. For a name that is not known, all agents are installed, and a warning says so.

### Examples

```bash
# Initialize with default settings
omcustom init

# Initialize with Korean templates
omcustom init --lang ko

# Non-interactive, backend agents only
omcustom init --yes --domain backend

# Install from a team snapshot
omcustom init --from-snapshot ./team-snapshot
```

## update

Update managed components in the current project.

```bash
omcustom update [options]
```

### Options

| Option | Description |
|--------|-------------|
| `--dry-run` | Show what would change without writing files |
| `--force` | Force update even if already at latest version |
| `--force-overwrite-all` | Also replace files that your preserve settings keep (`preserveFiles` and the customization manifest) and `MUST-*.md` rules that you edited. Each one is saved first. `CLAUDE.md` is still merged, see [Replaced files](#replaced-files) |
| `--hard` | Sync the namespace (`name:` field) of unmodified files from upstream |
| `--backup` | Create backup before updating |
| `--agents` | Update only agents |
| `--skills` | Update only skills |
| `--rules` | Update only rules |
| `--guides` | Update only guides |
| `--hooks` | Update only hooks |
| `--contexts` | Update only contexts |
| `--all` | Update every registered project in one batch |
| `--yes` | Remove files that oh-my-customcode no longer ships (identical to a shipped version) without asking, see [The backup folder after update](#the-backup-folder-after-update) |
| `--skip-self` | Skip self-update of the oh-my-customcode package |

### What is updated and what is skipped

`update` compares content, not only version numbers. A component is skipped when its recorded version is current and copying it would change nothing: every file it would write is already there with the same content, no executable bit is missing, and the lockfile records it. An executable bit too many is no difference: a `.md` file that you made executable stays so. A missing or changed file is written again, also at the same version. Files you keep (preserve settings, edited `MUST-*.md` rules) do not count.

- A run with nothing to do writes nothing in the project. It can still repair what is wrong: root files and `CLAUDE.md`, hook registrations, old hook commands, and retired files. A wrong number of skills in `CLAUDE.md` alone is no reason to write; a full run that writes something else corrects it. A skill is a folder with a `SKILL.md`.
- With a domain in `.omcustomrc.json`, agents outside of it are not added. The ones that you have stay and are updated.
- An agent can name a skill in `skills:` that is not installed. `update` and `doctor` list such names when oh-my-customcode ships or once shipped the skill, and say what helps. They change nothing, and the exit code stays the same.
- `--backup` makes the backup before the first write. A run that writes nothing makes none.
- `--force` goes through every component. When there is no difference, it writes nothing either, and counts nothing as updated.
- `--dry-run` takes the same steps as the real run, without the writes. It names, without a limit, the components, the files that stay, the root and settings files and the `.gitignore` that would change, the files that would be moved or deleted, and the files that would be saved and replaced, `CLAUDE.md` and rules of unknown origin included. Only about the lockfile it can be wrong, see the next point. What could not be written, also because a folder or the config is read-only, is named as `would fail` and not counted as an update. The exit code is still `0`; it is `1` only when the preview itself fails. The last line says that nothing was written, with `--all` also not the project registry: entries of missing folders are listed instead of removed.
- A dry run does not list the unedited shipped files of a component that it names. It lists `.omcustomrc.json` and `.omcustom.lock.json` when they would be saved and replaced. The lockfile holds the hashes of the installed files, and a dry run knows only the files as they are now, not as the update leaves them. So it can list the lockfile although the real run leaves it as it is, for example when only a missing file comes back, or leave it out although the real run replaces it. After a change of the version, both list it. When the config or the lockfile could not be written, that is named as `would fail`. The project registry in your home folder is not listed either.
- A component that fails (a `rules/index.yaml` that cannot be written counts for `rules`) is listed as failed with the reason, and the summary says so. The other components are still updated, and the exit code is `1`; the next run tries that component again.
- A repair that cannot be written (hook registration, `statusLine.refreshInterval`, an old hook command, a retired file, a root file, `CLAUDE.md`, the lockfile) is reported the same way, with the same exit code. A `.gitignore` that cannot be changed is only a warning. It is not counted as repaired or updated, and the next run finds it again.
- Conditional rules rely on the index in `CLAUDE.md`. When rule files are written but `CLAUDE.md` is not, because of the component options or because you preserve it, and index rows are missing or outdated there, `update` names the rules and what to do: run `omcustom update` without component options, or copy the rows by hand. The exit code does not change.
- `--all` runs the update on every registered project, whatever version it states: the content decides. An unchanged project is reported as up to date and nothing is written in it. A project newer than the CLI is skipped. So a failed, partial or interrupted run is repaired by the next one. `--all` writes only to registered projects. When at least one project failed, the others are still updated and the exit code is `1`; a skipped project is no failure. With an empty registry it also searches the current and parent folder; what it finds there is named as `found, not registered` and nothing is written to it or to the registry. To update and register such a project, run `omcustom update` in its folder.
- In a terminal, `update` without `--all` lists the projects it finds when there is more than one. Outdated registered projects are preselected; a folder that is not registered is marked as such and is updated only when you select it. When you select nothing, nothing is updated.
- The project's version is what the last run was made with. It and the component records are written last.
- A project newer than the CLI is never written by `update`: `--all`, `--dry-run`, `--force` and `--force-overwrite-all` all refuse it.

Before the first write, `update` looks at what the folder is. An installation is a folder with a config or a lockfile; a registry entry alone is no evidence. Its version is the highest one recorded in the config (version and components), the lockfile and the registry. JSON files may start with a BOM.

| The folder | `update --all` | `update` |
|------------|----------------|----------|
| no config and no lockfile | nothing written; reported as registered without an installation (run `omcustom init` there, or `omcustom unregister <path>`) | installs into the current folder |
| the config cannot be read | failed, nothing written | stops, nothing written |
| the config can be read, its `version` is not a version | failed, nothing written; the message says to run `omcustom update` in that folder | goes on and writes a valid version |
| the lockfile cannot be read or holds no version, another record gives one | failed, nothing written | goes on and writes the lockfile again |
| the lockfile cannot be read or holds no version, no other record does | failed, nothing written | stops, nothing written |
| any readable record is newer than the CLI, whatever else is unusable | nothing written | refused |
| otherwise | updated | updated |

A config without a `version` key counts as an installation.
- A missing lockfile is not by itself a reason to copy; it is written again with the next component that is.
- A missing `.omcustomrc.json` is normal. One that exists is checked field by field. If it cannot be read or parsed, or a setting or preserve entry is of the wrong kind (for example a number in `preserveFiles`, a path outside the project, or `"autoRegisterHooks": "false"`), `update` and `init` stop before any write and name the file and field, with a non-zero exit code, also with `--dry-run` and `init --from-snapshot`. With `--all`, the other projects are still updated. Entries that name nothing (`""`, `"/"`, `"./"`) are ignored.
- An older config format is converted in memory and written at the end of a run, after the backup; every setting is kept. If the file cannot be written and the run would have to write it, the run stops before the first change.
- `--backup` also copies `.omcustomrc.json` and `.omcustom.lock.json`. When the copy cannot be made, the run stops before the first change.

### Replaced files

Before `init`, `init --from-snapshot` or `update` replaces a file with different content, the previous version is saved in this run's backup folder and read back. `init` keeps these copies. `update` deletes at the end those that hold nothing of yours, see [The backup folder after update](#the-backup-folder-after-update). The command lists up to ten saved files that stay, with their place in that folder; a dry run lists all that the run would save. Of a file that equals a shipped version no original stays, so what an editor writes into such a file in the moment in which it is replaced can be lost.

- `init` saves to `.claude-backup-<timestamp>/`, `update` to `.omcustom-backup-<timestamp>/retired/`. A run that saves nothing makes no folder, and `update` removes its folder when nothing stays in it. Two runs never share one.
- An edited shipped file is still replaced by `update`; add it to `preserveFiles` to keep it. Edited `MUST-*.md` rules are kept.
- `update` makes no copy of a file that the lockfile proves to be unedited. A lockfile written before 2.0.46 proves nothing, so the first update after it saves every file that changes, up to a few MiB, also in a project without edits. At the end of a successful run, the copies that equal a shipped version are deleted again.
- A file that cannot be saved is not written. The component is reported as failed, and the exit code is `1`. The same holds for a read-only file.
- On exFAT and FAT32 drives, macOS keeps extra data about a file or folder `X` in a file `._X` beside it. When `X` is made, replaced or deleted, macOS overwrites or deletes `._X`, whatever is in it. The ones that macOS made are not listed or counted. When such a file is your own, for example `._CLAUDE.md`, a command does not touch the file or folder that it lies beside, and names your file; the exit code is usually `1`. Give your file another name and run the command again.
- A folder may be a link to another folder of the same project, for example `.claude/skills` to `tools/skills`: it is written as usual, and backups use the path under `.claude/`. Nothing is written through a link that leads out of the project. That component is reported as failed, and the others go on; replace the link with a folder, or add it to `preserveFiles` so that `update` leaves it alone.
- The same holds for a linked file, for example `CLAUDE.md` to `AGENTS.md`: the link stays, and the file it leads to is saved and written. When that file is one oh-my-customcode ships itself, it gets its own content. A file that is linked to a place outside the project is replaced by a regular file; the outside file stays as it is, and the command names both. This also holds for the files the command merges or keeps for itself: `.omcustom.lock.json`, `.omcustomrc.json`, the settings files and `.gitignore`. So a `settings.local.json` that is a link to another file of the project is a normal setup: hooks are registered in that file. When the file at the place of the lockfile is not a lockfile, for example your notes behind a link of that name, it is saved like any other file.
- A link in the place of a shipped file can also lead to a folder. When the folder is in the project, `update` writes nothing through the link and does not remove it: the component is reported as failed with the path of the link, and the exit code is `1`. Delete the link and run the command again. `init` over an existing installation moves the link into its backup and installs the file. When the folder is outside the project, the link is replaced by a regular file, as for an outside file.
- A file that is rewritten, merged, restored or replaced never gets readable for more people: a `settings.local.json` with the mode `0600` keeps it, also when `init` makes the file again. The stricter one of the old and the new mode is used; the owner can always read and write, and a shipped script is executable for those who can read it. This also holds when the old file cannot be read or is damaged. A file that was not there before gets the mode that your `umask` leaves. A folder that `init` makes again stays as closed as it was, and only the owner can enter a backup folder.
- When `init` moves `.claude/` away, a settings file, `agent-memory/` or `agent-memory-local/` that is a link comes back as that link. For agent memory, nothing is copied from where it leads, unless that is in `.claude/` or `guides/`: then the target comes back as well. A settings file is then written as `update` does it: behind a link that stays in the project, the file it leads to gets the merged settings; a link that leads outside becomes a regular file that holds the merged settings, with the content of the outside file, and is named. When the place itself moves into the backup, because it is in `.claude/` or `guides/`, or when `.claude/` itself is a link, the content is restored instead of the link.
- When a JSON or YAML file cannot be parsed, no message quotes it. The message about a settings file, the config, the lockfile or the rules index says the kind of error and, when it is known, the line and column.
- In `CLAUDE.md`, `update` replaces the text between `<!-- omcustom:start -->` and `<!-- omcustom:end -->`; write your own text outside these markers. `update --force` replaces the whole document. The previous document is saved in both cases, as are the settings files and `.omcustomrc.json` when they change; `update` keeps such a copy only when it cannot prove that nothing of yours is lost with it. When the new document equals the current one, nothing is written or saved.
- When the markers are not exactly one start and then one end, for example after a merge conflict, `CLAUDE.md` stays as it is, also with `--force`, and a warning names the lines. Keep one of each and run the command again.
- `--force-overwrite-all` treats `CLAUDE.md` in the same way, also when it is in `preserveFiles`: your text outside the markers stays. Only together with `--force` is the whole document replaced, and then it is saved.
- A `CLAUDE.md` without markers, from an older version or your own, is kept as it is below the new block. When it is an old copy of the shipped document, its headings are then there twice, for example `# AI Agent System`, and a run that processes the document says so. The command cannot tell whether you edited that copy, so it does not remove it: delete the part outside the markers that you do not need.
- `rules/index.yaml` is merged with your entries. When the merge drops something, or you edited the file, the previous version is saved in the same folder as the others.
- RTK leftovers go through the same backup folder in every run of `update`, see the README.

Known limits:

- Do not save `.claude/settings*.json` or `CLAUDE.md` in an editor in the very moment in which `update` replaces them. A save that falls into that fraction of a millisecond (up to about 2 ms on exFAT and FAT32) is lost.
- On exFAT and FAT32 drives, a run that is killed can leave a new file empty or cut. Look at `.omcustomrc.json`, `.omcustom.lock.json`, `.claude/settings.json`, `.claude/settings.local.json` and `CLAUDE.md`: delete the one that is empty or cut, then run the same command again. It completes the other files.
- If `settings.json` and `settings.local.json` are one file through a hard link, a killed update can leave two files. No setting is lost; make the link again.
- A file `._X` that you save on an exFAT or FAT32 drive in the very moment in which a command writes `X` can be lost.
- On macOS, a drive with another format than your system drive, for example HFS+, is treated like exFAT: a file `._X` of yours stops the write of `X`, also when macOS would keep it.
- When your home folder is on an exFAT or FAT32 drive, a file of yours beside the project registry (`~/._.oh-my-customcode` or `~/.oh-my-customcode/._projects.json`) can keep `init` and `update` from adding a project to it, and they do not say so. `update --all` then leaves that project out. Give the file another name and run `omcustom update` in the project.
- A killed run can leave a file such as `X.omcustom-<number>-<random>.tmp` beside `X`. It goes with the next `update` that handles `X`. When oh-my-customcode no longer ships `X`, it stays: delete it.
- Network drives (SMB, NFS) are not tested.

### The backup folder after update

During a run, `update` copies each file before it replaces it and moves each retired file into `.omcustom-backup-<timestamp>/retired/`. At the end of a run without any failure, it deletes from that folder what it can prove oh-my-customcode shipped or generated, and removes the folder when nothing is left. In short: a copy stays only if it holds something that oh-my-customcode did not ship or generate. A copy that cannot be proven stays too. The output names the files that stay.

A copy stays, for example, when:

- a file that you edited was replaced or moved;
- the run, a component or a repair failed: then nothing is deleted. When the run is killed, what was not yet proven and deleted stays; files can then have `.checking-<random>` behind their names;
- you used `--backup`: then nothing is deleted;
- it is `rules/index.yaml` with your entries, or `.mcp.json`;
- it is a `CLAUDE.md` without markers, with your changes between the markers, or one whose text outside the markers was replaced with `--force`. In the first update from a version before 2.0.53, it also stays once when the Git workflow section no longer matches the repository;
- it is a settings file, `.omcustomrc.json` or the lockfile, and it holds something that the new file does not have and that omcustom did not write, or JSON that would not be written back the same (for example a duplicate key or `1.0`).

Some changes are not noticed, for example these two. A changed number in the two count lines of `CLAUDE.md` is lost when `update` writes the counts. An old shipped version that you put back on purpose is kept only when the lockfile records another one; without such a record (a lockfile from before 2.0.46, `statusline.sh`, `schemas/tool-inputs.json`) the copy is deleted.

A retired file that you had not changed has no copy afterwards. To get it again, take it from the npm version that shipped it. Run this in an empty folder outside your project; the files are below `package/templates/`:

```bash
npm pack oh-my-customcode@<version>
tar -xzf oh-my-customcode-<version>.tgz
```

In a git project, the `.omcustom-backup-*/` line can be added to `.gitignore` also when the folder is removed at the end.

#### Folders of earlier runs

oh-my-customcode does not remove backup folders of earlier runs, and they can hold your edits. Check one before you delete it:

1. List its files: `find .omcustom-backup-<timestamp> -type f`.
2. Compare a file with the current one, for example `diff .omcustom-backup-<timestamp>/retired/claude/rules/MUST-safety.md .claude/rules/MUST-safety.md`. In a backup, `claude/` stands for `.claude/`, and a `.backup` suffix on `CLAUDE.md`, `CLAUDE.local.md` or `AGENTS.md` is to be dropped.
3. A difference can also come from the new version. When in doubt, or when the current file is gone, compare with the file of the old npm version (see above).

### Retired files

Files an older version shipped and the current package no longer ships are handled as follows:

- In an interactive terminal, `update` lists them and asks `y/N` (default `N`) before removing them. Only `y` or `yes` accepts. Declining keeps the files.
- No prompt is shown with `--all`, `--dry-run`, or `--yes`, without a TTY, or in CI (see Self-update for how CI is detected). `--yes` confirms the removal in advance.
- The files are first moved to `.omcustom-backup-<timestamp>/retired/` in the project root; what is unchanged is deleted there at the end of a successful run, see [The backup folder after update](#the-backup-folder-after-update). The move never overwrites an existing file and keeps the original on any failure. Settings, preserve lists and lockfile are read once more right before a move; a hook that you add in the moment between that and the move is not seen; `omcustom doctor` then says that its script is missing, and where the copy is.
- To restore a file that is still in the folder, move it back to the same path and add the path to `preserveFiles` in `.omcustomrc.json`; `update` then keeps it without a warning. An unchanged one comes from the older npm version.
- In a backup, `claude/` stands for `.claude/`. `CLAUDE.md`, `CLAUDE.local.md`, and `AGENTS.md` (any case) are stored with a `.backup` suffix so they are not loaded as instructions; drop the suffix when restoring. On a file system without hard links, a regular file of these in a subfolder keeps its name there, with a warning; a symbolic link is made again under the new name. In `--backup` copies, a file whose `.backup` name is already taken is stored as `.backup-1`, `.backup-2`, …; drop that whole suffix.
- A retired skill or guide topic moves as a whole folder, or stays as a whole when one file in it is yours.
- Files with content that was never shipped are yours, and preserved files stay: neither is moved. What a settings file still calls stays as well; `update`, its dry run and `doctor` name the settings file and the files on the way. In hooks as omcustom ships them, only the scripts that they run count as calls; other words, such as `README.md` in a message, do not. In a hook of yours, or one you edited, every word counts: a file that it names is read, and what that file names stays too. When a settings file, or any file that the hooks call, cannot be read, every leftover stays. `omcustom doctor` reports all of them (see the `Orphans` check).

RTK-related leftovers: see the README.

### Hook registration

Claude Code runs only the hooks that a settings file registers. A full update or `--hooks` registers in `.claude/settings.local.json` every hook of `.claude/hooks/hooks.json` that neither `.claude/settings.json` nor `.claude/settings.local.json` registers, and prints the count.

It also replaces what an older version registered and this one no longer ships in that form, in both settings files. A hook goes only when it is exactly what a release wrote: the event, the matcher, and every key of the hook (only a missing `continueOnBlock: true` makes no difference). Its successor, when there is one, goes into the same file. `init`, `update` and `doctor --fix` work the same way and name each hook.

- Your own hooks stay, also inside an omcustom hook group. A hook you edited, even by one character, is yours. Other settings keys stay as they are.
- A plain call of a hook script that is no longer shipped is removed wherever it is registered, and `update` retires the script like any other [retired file](#retired-files). When you edited that script, or your preserve settings name it, both stay. Two hooks are always removed: the session cost cap and RTK.
- A script that a settings file still names, for example in a longer command of yours or with another path before its name, is not moved; `update`, its dry run and `doctor` name the settings file and the files on the way. In hooks as omcustom ships them, only the scripts that they run count. When a settings file, or any file that the hooks call, cannot be read, no hook script is moved. `init`, which moves the whole `.claude/` folder to its backup, puts every file back that a settings file still names, your own scripts too.
- `init`, `update` and `doctor` name in every run the hooks that still call a retired script, with event, script and settings file, and the scripts that your hooks call but that are missing. When a backup folder has a copy of a missing one, its place is named. The command text of a hook is never printed.
- When one hook replaced several and you had edited one of those, yours stays and runs next to the new one. `update` names it.
- A hook whose script is not there is not registered, and the hook it would replace stays. The output names the script.
- With a preserved `hooks.json`, hooks that the file declares stay in its version; only hooks without a successor go.
- `--dry-run` prints what would be registered, replaced and removed.
- If you replaced a hook inside an omcustom hook group (a group that still has its omcustom `description`), `update` treats that group as yours and leaves it; to get the omcustom hook back, delete the group and run `update` again.
- A settings file that is not valid JSON, or cannot be read or written, is left unchanged and counts as a repair that failed: the exit code is `1`, also with registration turned off. When `.claude/settings.json` cannot be written, `.claude/settings.local.json` is not changed either.
- To turn it off, for example because you removed the hooks on purpose, set this in `.omcustomrc.json`. Then nothing is registered or replaced; hooks that have no successor are still removed, because their scripts are gone:

```json
{ "preferences": { "autoRegisterHooks": false } }
```

The audit log is off by default from 2.0.51: `audit-log.sh` writes `~/.claude/audit.jsonl` only when `OMCUSTOM_AUDIT_LOG` is `1` or `on`. An `update` that brings the new hook to a project from a version below 2.0.51 says so once (at the end of the run with `--all`) when the log file exists and the variable is not on; a dry run and a failed update say nothing. Existing log files stay.

### Examples

```bash
# Update everything
omcustom update

# Preview changes only
omcustom update --dry-run

# Update only agents and skills
omcustom update --agents --skills

# Non-interactive update that also removes retired files
omcustom update --yes
```

## list

List installed components.

```bash
omcustom list [options] [type]
```

### Arguments

| Argument | Description |
|----------|-------------|
| `type` | One of `agents`, `skills`, `guides`, `rules`, or `all` (default: `all`) |

### Options

| Option | Description |
|--------|-------------|
| `-f, --format <format>` | Output format: `table`, `json`, or `simple` (default: `table`) |
| `--verbose` | Show detailed information |

### Examples

```bash
# List all components
omcustom list

# List only agents
omcustom list agents

# List skills as JSON
omcustom list skills --format json
```

## sync

Check `.claude/` configuration drift or export a snapshot.

```bash
omcustom sync [options]
```

### Options

| Option | Description |
|--------|-------------|
| `--check` | Compare current state against the lockfile (default behavior) |
| `--reference <path>` | Compare against an external snapshot instead of the lockfile |
| `--export <path>` | Export the current `.claude/` state as a reusable snapshot |
| `--force` | With `--export`: also write into a folder that is neither empty nor an earlier export; what is replaced is saved first |

`--export` looks at the target before it writes:

| The target | Result |
|------------|--------|
| does not exist, or is an empty folder | exported |
| an earlier export | exported again. A file with other content is saved in `.omcustom-backup-<timestamp>/` in the target first; an export without changes writes nothing |
| a project with oh-my-customcode, another folder with files in it, or a link to a folder | refused, nothing written, exit code `1`; with `--force`, every file that is replaced is saved first |
| a file, a broken link, or a folder that cannot be read | refused, nothing written, exit code `1`, also with `--force` |
| the current project, or a folder in its `.claude/` or `guides/` | refused, nothing written, exit code `1`, also with `--force` |

An export is recognised by what it wrote into its `.omcustom.lock.json`. Snapshots made before 2.0.46 do not have this: export into them once with `--force`.

A snapshot holds `.claude/` and `guides/` without these, at any depth and in any upper or lower case:

| Left out | |
|------------|--------|
| local files below `.claude/` | `agent-memory`, `agent-memory-local`, `outputs`, and names with `settings.local` |
| secrets and git data | `.git`, `.env` and `.env.*` (but not `.env.example`, `.env.sample`, `.env.template`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519`; the command names each one |

Everything else below the two folders is exported, also files that git ignores, so look at the snapshot before you share it. Its `.omcustom.lock.json` lists only files that are in the snapshot, and `sync --reference` does not report the files that an export leaves out as added. What the export writes is as closed as in the project, also in a later export: a folder in the snapshot gets the mode of its folder in the project, and when the project folder itself is closed to others, `.claude/`, `guides/` and the lockfile in the snapshot are too. The target folder gets the mode of the project folder only when the export makes it; one that exists keeps its mode.

No link in a snapshot leads out of it, so that it also works on another machine, and a link never brings something into it: a snapshot is shared, and a link can lead to private files such as `.env`.

| A link in `.claude/` or `guides/` that leads to | In the snapshot |
|------------|--------|
| something that is exported too | a relative link |
| a file or folder with the name of a secret (see above) | nothing; the command names the link and the reason |
| something that is neither a file nor a folder, for example a pipe | nothing; the command names the link and the reason |
| a folder that holds the link or the snapshot | nothing; the command names the link and the reason |
| another file or folder of the project | nothing; the command names the link and the reason. This also holds for a whole folder, for example `.claude/skills` to `tools/skills`. Put what you want to share into `.claude/` or `guides/` |
| a place outside the project, nothing (broken), or local files that are never exported (`agent-memory`, `outputs`, local settings) | nothing; the command names the link and the reason |

Every step of a link counts, not only its end: a link that goes through a local folder is local, one that goes through a folder with the name of a secret is left out like that folder, and one that goes through a link outside the project leads outside. `.claude/` and `guides/` themselves are judged in the same way, with one difference: one that is a link to another folder of the project is exported as a folder, with everything in it except what is always left out. When `guides/` leads to the project folder itself, to a folder that holds `.claude/`, or to `.git` or into it, it is left out and named; a `.claude/` like that stops the export. The place that a link named `agent-memory` or `outputs` leads to is local as well, unless it holds `.claude/` or `guides/`. When one of these two folders has files and all of them are local or secret, nothing is written and the exit code is `1`.

In an existing target, a link where the export writes gives way to what belongs there, and is named; what it led to stays. A link that leads out of the target and that the export does not write is named and left alone, and the exit code is `1`: delete it, or replace it with a file, and export again.

An export deletes nothing in the target. Files below its `.claude/` and `guides/`, and a `CLAUDE.md`, that this export did not write stay and are named, up to ten of them: files you deleted in the project since the last export, or a `.env` that an older version exported. Private names come first. `init --from-snapshot` installs them too, so delete the ones you do not want. The exit code does not change.

### Examples

```bash
# Check drift against the lockfile
omcustom sync

# Export a snapshot for teammates (use with init --from-snapshot)
omcustom sync --export ./team-snapshot
```

## doctor

Check installation health.

```bash
omcustom doctor [options]
```

### Options

| Option | Description |
|--------|-------------|
| `--fix` | Automatically fix issues that can be repaired |
| `--updates` | Check for oh-my-customcode updates |

`doctor` exits with `1` when at least one check still fails at the end. A check that `--fix` repaired is not a failure, and neither is a warning. In a folder without oh-my-customcode the checks fail. In a clone of the oh-my-customcode repository, a missing `.claude/contexts/` is only a warning, because the repository does not track it. `--fix` writes inside the project only, and it removes no link: nothing records who made one. A link in a `refs/` folder of a skill that leads to nothing, or whose target cannot be checked, is a warning.

### Hooks check

The `Hooks` check compares `.claude/hooks/hooks.json` with the hooks registered in `.claude/settings.json` and `.claude/settings.local.json`. It fails when none is registered. It warns when some are missing, when a registered hook is an outdated one of omcustom, and when a hook calls a script of the project that is not there. `--fix` registers and replaces hooks the same way `update` does; a missing script needs `omcustom update` or, when it is yours, your own fix, and stays a warning. When a file is broken, the check fails, and `--fix` still takes hooks without a successor out of the other file. With `preferences.autoRegisterHooks: false`, unregistered hooks are only mentioned, and `--fix` only removes hooks without a successor.

When `.claude/hooks/` is missing, the check fails; when it has no files, it warns. The registered hooks are checked in both cases. `--fix` makes the folder and takes outdated hooks out, but the scripts come back only with `omcustom update`.

### Orphans check

The `Config` check appears when `.omcustomrc.json` exists but cannot be used. It names the file and the reason. Until the file is fixed, `--fix` does not register hooks, because the file may forbid it (`preferences.autoRegisterHooks`). It still creates missing directories.

The `Orphans` check finds files on disk that an older version shipped and the current package no longer ships. Each one is reported as `update` would treat it: removed, kept (not owned by the lockfile, called by a settings file, or preserved by your settings), or yours, because its content was never shipped. Your own custom files are never flagged. The check is never auto-fixable: removal belongs to `omcustom update`.

The `Lockfile` check, like `omcustom sync`, leaves out files of `customComponents`: you manage them yourself.

### Examples

```bash
# Run health checks
omcustom doctor

# Auto-fix repairable issues
omcustom doctor --fix

# Also check for CLI updates
omcustom doctor --updates
```

## security

Scan hooks, settings, and templates for security issues.

```bash
omcustom security [options]
```

### Options

| Option | Description |
|--------|-------------|
| `--verbose` | Show detailed scan results |

The exit code is `1` when the scan fails.

## Web UI (removed)

The web UI was removed in 2.0.55. A server that still runs can be ended with the process number in `~/.omcustom-serve.pid`. Files in `~/.omcustom/evaluations` are kept.

## projects

List all projects on this machine where oh-my-customcode is installed.

```bash
omcustom projects [options]
```

### Options

| Option | Description |
|--------|-------------|
| `-f, --format <format>` | Output format: `table`, `json`, or `simple` (default: `table`) |
| `--path <dir>` | Additional search directory (can be specified multiple times) |
| `--migrate` | Scan for existing projects with lock files and import them into the registry |
| `--clean` | Remove registry entries whose project paths no longer exist on disk |

## unregister

Remove a project from the local registry.

```bash
omcustom unregister [path]
```

`path` defaults to the current directory.

## Global Options

| Option | Description |
|--------|-------------|
| `--skip-version-check` | Skip CLI tool pre-flight version checks (also skips self-update) |
| `-h, --help` | Show help |
| `-v, --version` | Show version |

## Exit Codes

| Code | Meaning |
|------|---------|
| `0` | Success |
| `1` | Error, also when only a part of the work failed: a component or repair of `update`, a project of `update --all`, a check of `doctor` (including invalid arguments or unknown options, which Commander reports with exit code 1) |
