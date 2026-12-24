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
| `omcustom web` | Manage the Web UI server (`start`, `stop`, `status`, `open`) |
| `omcustom projects` | List projects on this machine where oh-my-customcode is installed |
| `omcustom unregister` | Remove a project from the local registry |
| `omcustom serve` | Deprecated alias for `omcustom web start` |
| `omcustom serve-stop` | Deprecated alias for `omcustom web stop` |

## Self-update

`init` and `update` update the CLI itself to the latest published version before doing any work:

- There is no prompt, in a terminal or not. npm is queried fresh on every run.
- After installing, the new version is started with `--version`. The CLI re-runs the same command on it only if it reports the expected version; otherwise it prints one notice and continues with the current version.
- Under `npx`, the re-run is pinned to the resolved version (`npx -y oh-my-customcode@<version>`).
- If the running CLI is not under `npm root -g` (for example a pnpm, bun, or volta global, or `bunx`/`pnpm dlx`), nothing is installed and one line says to update it with the package manager that installed it. The rule is path-based: any install outside `npm root -g` is not auto-updated, gets this line on every run, and `--skip-self` silences it. Volta is an unmeasured example of such an install (its package directory is expected, not verified, to be outside `npm root -g`); detection has no Volta special case.
- While the re-run child is running, Ctrl+C (SIGINT) is held by the parent until the child exits. If the child exits normally, its exit code is the one your shell sees; if the child is killed by SIGINT, the parent exits 130.
- While any other child runs (`npm view`, `npm root -g`, `npm install -g`, the `--version` probe), Ctrl+C is also held until that child exits. If Ctrl+C ended that child (killed by SIGINT, or exited with code 130), the command stops with exit code 130 and does not continue into the update work; it is not reported as a failed lookup, install, or probe.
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

If an old global CLI cannot update itself, install the latest once with `npm install -g oh-my-customcode@latest` (see the README troubleshooting section).

## init

Initialize the agent system in your current project. An `init` that fails after it started, also on a single component, exits with a non-zero code. Over an existing `.claude/`, `init` moves `.claude/`, `guides/` and `CLAUDE.md` into `.claude-backup-<timestamp>/` first and then restores your settings and agent memory. With `--from-snapshot` nothing is moved: only the files that the snapshot replaces are saved there. See [Replaced files](#replaced-files). A snapshot install records its version in the lockfile, the registry and an existing `.omcustomrc.json`; it does not create the config.

```bash
omcustom init [options]
```

### Options

| Option | Description |
|--------|-------------|
| `-l, --lang <language>` | Language for templates (`en` or `ko`) |
| `--domain <domain>` | Install only agents/skills for a specific domain (`backend`, `frontend`, `data-engineering`, `devops`) |
| `--yes` | Skip the interactive wizard and use defaults |
| `--from-snapshot <path>` | Install from a pre-configured team snapshot directory |
| `--no-agent-teams` | Do not enable Claude Code Agent Teams (`CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS`) in `.claude/settings.json` |
| `--skip-self` | Skip self-update of the oh-my-customcode package |
| `--force` | Install even over a project that is newer than this CLI. A backup is still made. With `--from-snapshot`, a later `update` can still refuse the project, because newer versions stay recorded |

Without `--force`, `init` (with or without `--from-snapshot`) refuses a project that is newer than the CLI, writes nothing and exits with code `1`.

By default `init` writes `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` into the `env` block of `.claude/settings.json` (merged with existing settings). `--no-agent-teams` leaves it out.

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
| `--force-overwrite-all` | Bypass preservation logic (manifest/config preserve rules) |
| `--hard` | Sync the namespace (`name:` field) of unmodified files from upstream |
| `--backup` | Create backup before updating |
| `--agents` | Update only agents |
| `--skills` | Update only skills |
| `--rules` | Update only rules |
| `--guides` | Update only guides |
| `--hooks` | Update only hooks |
| `--contexts` | Update only contexts |
| `--all` | Update every registered project in one batch |
| `--yes` | Move files that oh-my-customcode no longer ships (identical to the shipped copy) to a backup without asking |
| `--skip-self` | Skip self-update of the oh-my-customcode package |

### What is updated and what is skipped

`update` compares content, not only version numbers. A component is skipped when its recorded version is current and copying it would change nothing: every file it would write is already there with the same content and executable bits, and the lockfile records it. A missing or changed file is written again, also at the same version. Files you keep (preserve settings, edited `MUST-*.md` rules) do not count.

- A run with nothing to do writes nothing in the project. It can still repair what is wrong: root files and `CLAUDE.md`, hook registrations, old hook commands, and retired files.
- `--backup` makes the backup before the first write. A run that writes nothing makes none.
- `--dry-run` names the components, the preserved file count, the kept rules, and the root files that would be written, without writing.
- A component that fails (a `rules/index.yaml` that cannot be written counts for `rules`) is listed as failed with the reason, and the summary says so. The exit code stays `0`; the next run tries that component again.
- A repair that cannot be written (hook registration, `statusLine.refreshInterval`, an old hook command, a retired file, a root file, `CLAUDE.md`, the lockfile) is reported the same way, with the same exit code. It is not counted as repaired or updated, and the next run finds it again.
- `--all` runs the update on every registered project, whatever version it states: the content decides. An unchanged project is reported as up to date and nothing is written in it. A project newer than the CLI is skipped. So a failed, partial or interrupted run is repaired by the next one. `--all` writes only to registered projects. With an empty registry it also searches the current and parent folder; what it finds there is named as `found, not registered` and nothing is written to it or to the registry. To update and register such a project, run `omcustom update` in its folder.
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
- `--backup` also copies `.omcustomrc.json` and `.omcustom.lock.json`.

### Replaced files

`init`, `init --from-snapshot` and `update` keep the text of every file they replace, except for the two cases at the end of this list. Before a file is replaced by different content, the previous version is saved in this run's backup folder and read back. The command lists up to ten saved files with their place in that folder.

- `init` saves to `.claude-backup-<timestamp>/`, `update` to `.omcustom-backup-<timestamp>/retired/`. A run that saves nothing makes no folder. Two runs never share one.
- An edited shipped file is still replaced by `update`; add it to `preserveFiles` to keep it. Edited `MUST-*.md` rules are kept.
- `update` makes no copy of a file that the lockfile proves to be unedited. A lockfile written before 2.0.46 proves nothing, so the first update after it saves every file that changes, up to a few MiB, also in a project without edits.
- A file that cannot be saved is not written. The component is reported as failed, and `init` exits with a non-zero code. The same holds for a read-only file.
- A folder may be a link to another folder of the same project, for example `.claude/skills` to `tools/skills`: it is written as usual, and backups use the path under `.claude/`. Nothing is written through a link that leads out of the project. That component is reported as failed, and the others go on; replace the link with a folder, or add it to `preserveFiles` so that `update` leaves it alone.
- The same holds for a linked file, for example `CLAUDE.md` to `AGENTS.md`: the link stays, and the file it leads to is saved and written. When that file is one oh-my-customcode ships itself, it gets its own content. A file that is linked to a place outside the project is replaced by a regular file; the outside file stays as it is, and the command names both. This also holds for the files the command merges or keeps for itself: `.omcustom.lock.json`, `.omcustomrc.json`, the settings files and `.gitignore`.
- In `CLAUDE.md`, `update` replaces the text between `<!-- omcustom:start -->` and `<!-- omcustom:end -->` without a copy; write your own text outside these markers. `update --force` replaces the whole document and saves it, and so does `update` in a folder without a lockfile when there is text between the markers.
- RTK leftovers are the exception: `update` deletes them without a backup, see the README.

### Retired files

Files an older version shipped and the current package no longer ships are handled as follows:

- In an interactive terminal, `update` lists them and asks `y/N` (default `N`) before moving them. Only `y` or `yes` accepts. Declining keeps the files.
- No prompt is shown with `--all`, `--dry-run`, or `--yes`, without a TTY, or in CI (see Self-update for how CI is detected). `--yes` confirms the move in advance.
- Moved files go to `.omcustom-backup-<timestamp>/retired/` in the project root. The move never overwrites an existing file and keeps the original on any failure.
- To restore a file, move it back to the same path and add the path to `preserveFiles` in `.omcustomrc.json`; `update` then keeps it without a warning.
- In a backup, `claude/` stands for `.claude/`. `CLAUDE.md`, `CLAUDE.local.md`, and `AGENTS.md` (any case) are stored with a `.backup` suffix so they are not loaded as instructions; drop the suffix when restoring. In `--backup` copies, a file whose `.backup` name is already taken is stored as `.backup-1`, `.backup-2`, …; drop that whole suffix.
- Modified or preserved files are never moved. `omcustom doctor` reports them (see the `Orphans` check).

RTK-related leftovers: see the README.

### Hook registration

Claude Code runs only the hooks that a settings file registers. A full update or `--hooks` registers in `.claude/settings.local.json` every hook of `.claude/hooks/hooks.json` that neither `.claude/settings.json` nor `.claude/settings.local.json` registers, and prints the count.

- It only adds. Your own hooks, existing hook groups, and other settings keys stay as they are.
- `--dry-run` prints how many hooks would be registered.
- If you replaced a hook inside an omcustom hook group (a group that still has its omcustom `description`), `update` treats that group as yours and leaves it; to get the omcustom hook back, delete the group and run `update` again.
- A settings file that is not valid JSON is left unchanged, with a warning.
- To turn it off, for example because you removed the hooks on purpose, set this in `.omcustomrc.json`:

```json
{ "preferences": { "autoRegisterHooks": false } }
```

### Examples

```bash
# Update everything
omcustom update

# Preview changes only
omcustom update --dry-run

# Update only agents and skills
omcustom update --agents --skills

# Non-interactive update that also moves retired files to a backup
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
| a file or a broken link | refused, also with `--force` |
| the current project, or a folder in its `.claude/` or `guides/` | refused, also with `--force` |

An export is recognised by what it wrote into its `.omcustom.lock.json`. Snapshots made before 2.0.46 do not have this: export into them once with `--force`.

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

### Hooks check

The `Hooks` check compares `.claude/hooks/hooks.json` with the hooks registered in `.claude/settings.json` and `.claude/settings.local.json`. It fails when none is registered and warns when some are missing. `--fix` registers the missing ones the same way `update` does. With `preferences.autoRegisterHooks: false`, the check passes and only mentions the unregistered hooks.

### Orphans check

The `Config` check appears when `.omcustomrc.json` exists but cannot be used. It names the file and the reason. Until the file is fixed, `--fix` does not register hooks or remove broken links, because the file may forbid either (`preferences.autoRegisterHooks`, `preserveFiles`). It still creates missing directories and installs a missing Codex CLI.

The `Orphans` check finds files on disk that an older version shipped and the current package no longer ships. Each one is reported as `update` would treat it: moved to a backup, kept (not owned by the lockfile, or preserved by your settings), or modified (review and delete manually). Your own custom files are never flagged. The check is never auto-fixable: removal belongs to `omcustom update`.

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

## web

Manage the Web UI server. `omcustom web` without a subcommand shows the status.

```bash
omcustom web [command]
```

### Subcommands

| Subcommand | Description |
|------------|-------------|
| `web start` | Start the Web UI server |
| `web stop` | Stop the Web UI server |
| `web status` | Show the Web UI server status |
| `web open` | Open the Web UI in the default browser |

### Options for `web start`

| Option | Description |
|--------|-------------|
| `-p, --port <port>` | Port number (default: `4321`) |
| `--foreground` | Run in the foreground (do not detach) |

### Options for `web open`

| Option | Description |
|--------|-------------|
| `-p, --port <port>` | Port number (default: `4321`) |

## serve and serve-stop (deprecated)

`omcustom serve` is a deprecated alias for `omcustom web start`, and `omcustom serve-stop` for `omcustom web stop`. Use the `web` subcommands instead.

| Option | Description |
|--------|-------------|
| `-p, --port <port>` | `serve` only. Port number (default: `4321`) |
| `--foreground` | `serve` only. Run in the foreground (do not detach) |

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
| `1` | Error (including invalid arguments or unknown options, which Commander reports with exit code 1) |
