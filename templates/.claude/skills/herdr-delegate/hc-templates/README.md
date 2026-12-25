# Example herdr-core templates

`codex-verifier.md` and `agy-reviewer.md` are EXAMPLES of herdr-core (`hc` 0.1.23) template files for herdr-delegate mode A (`scripts/hc-launch.sh`). This skill does not install them and never writes to hc's template folder (Install, step 2).

## Install (the user does this)

1. Replace `{MODEL}` in `command:` with a real model name (check `codex --help` / `agy --help`), or delete `--model {MODEL}` to use the agent's configured default. `hc templates` does not flag a left-over `{MODEL}` (it is valid YAML), so check it yourself.
2. Copy the files yourself to `$XDG_CONFIG_HOME/herdr-core/templates/`, which is `~/.config/herdr-core/templates/` when `XDG_CONFIG_HOME` is unset or empty (create the folder if needed).
3. Run `hc templates`: each template must be listed without an `error` field.

## Format (from `hc --skill`)

- Template names are role names (`codex-verifier`, `agy-reviewer`), never an executable name: when `hc run`'s first word names a template, hc starts the template and sends the rest of argv as the first message, so a template called `codex` would turn `hc run ... codex --no-daemon` into a message.
- Frontmatter: `name`, `description`, `command` (the full launch line, including the model). The body is the instructions; `hc run <name> "<task>"` sends body + task as the first message once the agent is ready.
- The body reports only when the instruction line carries a report command: the standard call is `hc-launch.sh --no-report`, whose line carries none, so the child writes its result file (ending with `HERDR_STATUS=done` or `HERDR_STATUS=stuck`) and stops. A copy installed from an older version (one that always reports with hc-report.sh) is not replaced automatically: copy the new file yourself.

## Rules for these files

- `command:` must fit the Mode A option allowlist (SKILL.md, Safety): the bare program name (`claude`, `codex`, `gemini`, `agy`, `antigravity`) followed only by its model option, plus `--no-daemon` for codex. `hc-launch.sh` reads `hc templates --json` and refuses any other template command. It also refuses when `hc templates --json` fails, a template's `command` cannot be read, or the requested name matches a template only case-insensitively or several templates. Agents that need such flags are opened by the user and used through mode B (`scripts/hc-dispatch.sh`).
- `hc-launch.sh` starts a codex or agy template by its `command:` directly and puts the body before the task line, so it must find the file in the folder of Install step 2. Known limit: hc reads templates with the `XDG_CONFIG_HOME` its core was started with, `hc-launch.sh` with its own: when the two differ, a codex or agy template may be refused, or an older file of the same name in the launcher's folder may be used, so keep the variable the same for both or name the program directly.
- Codex must run with `--no-daemon` (hc manual: otherwise its commands execute outside hc); `hc-launch.sh` refuses a codex template without it.
- Spell out the full intended line in `command:`; shell aliases live in interactive shells and are not part of the template.
