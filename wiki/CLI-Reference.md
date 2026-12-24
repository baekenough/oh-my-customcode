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

## What update keeps

`omcustom update` keeps the paths listed in `preserveFiles` in `.omcustomrc.json` and the customization manifest's preserve rules. An entry is a project-root-relative file, or a directory with everything below it; it is not a glob. `MUST-*.md` rules that the lockfile proves you edited are kept without being listed, and `update` names them because they stay on their old text. If the lockfile cannot tell, the rule is first copied to `.omcustom-backup-<timestamp>/retired/` and then updated. See [[Customization]].

## Hook registration

Claude Code runs only the hooks that a settings file registers. A full update (or `--hooks`) and `omcustom doctor --fix` register in `.claude/settings.local.json` the hooks of `.claude/hooks/hooks.json` that no project settings file registers. They only add; your own hooks and settings stay as they are. A settings file that is not valid JSON is left unchanged, with a warning.

To turn this off, set `{ "preferences": { "autoRegisterHooks": false } }` in `.omcustomrc.json`.

---

**See also:** [[Quick Start]] | [[Built-in Commands]]
