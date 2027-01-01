# Customization

This is what oh-my-customcode is all about. **Making Claude Code yours.**

## Just Tell Claude What You Need

No manual file editing. Describe what you want in natural language, and the orchestrator delegates to the right agent:

```
"Create a migration review expert agent"
"Add a SQL optimization skill"
"Make code reviews stricter"
```

## How it works

```
User (natural language)
  -> /create-agent (routing skill)
    -> mgr-creator:sonnet       - scaffolds agent, registers, verifies
    -> mgr-updater:sonnet       - syncs documentation
    -> mgr-supplier:haiku       - checks dependencies
```

Claude Code's routing system analyzes your request, routes it to the appropriate skill and agent, and the sub-agent handles everything automatically.

## Preserving Customizations

`omcustom update` keeps what you list in `preserveFiles` in `.omcustomrc.json` (a file, or a directory with everything below it, relative to the project root; not a glob) and the customization manifest's preserve rules. Edited `MUST-*.md` rules are also kept when the lockfile proves the edit; a `MUST` rule of unknown origin is copied into `.omcustom-backup-<timestamp>/` and updated. If `.omcustomrc.json` cannot be read, or holds a setting or preserve entry of the wrong kind, `update` stops before writing anything. `update` also never writes a project that is newer than the CLI.

A file that `update` replaces is saved in the run's backup folder first, unless the lockfile proves it unedited. After a run without any failure (and without `--backup`), `update` deletes the copies that it can prove oh-my-customcode shipped or generated, so a folder stays only when it holds something of yours or something that cannot be proven. In `CLAUDE.md`, `update` replaces the text between the `omcustom:start` and `omcustom:end` markers and saves the previous document while doing so, so keep your own text outside them. See [[CLI Reference]].

---

**See also:** [[Sub Agent Model]] | [[Built-in Commands]]
