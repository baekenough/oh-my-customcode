---
name: omcustom:lists
description: Show all available commands, agents and rules, or help for one command
scope: harness
argument-hint: "[--category <category>] [--verbose] [--agents] [--rules] [--help <command>]"
user-invocable: true
---

# List Commands Skill

Show all available commands with optional filtering and detailed information, the agents, the rules, or the help for one command. Every list comes from the files of this project.

## Options

```
--verbose, -v      Show detailed descriptions: also category, arguments and file
--category, -c     Filter commands by category (core, harness, package)
--agents, -a       List all agents instead of the commands
--rules, -r        List all rules instead of the commands
--help <command>   Show the help for one command
```

`--help` together with `--agents` or `--rules` shows that list. `--help` without a command shows these options.

## Workflow

### Lists

Run this from the project root. Never write a list or a number from memory.

```bash
# BEGIN lists
KIND='<commands | agents | rules>'
CATEGORY='<all | core | harness | package>'
case "$KIND" in commands | agents | rules) ;; *) echo 'KIND must be commands, agents or rules' >&2; exit 1 ;; esac
case "$CATEGORY" in all | core | harness | package) ;; *) echo 'CATEGORY must be all, core, harness or package' >&2; exit 1 ;; esac
dir=".claude/$KIND"; depth=1; pattern='*.md'
if [ "$KIND" = commands ]; then dir=.claude/skills; depth=2; pattern=SKILL.md; fi
[ -d "$dir" ] || { printf 'no folder %s\n' "$dir" >&2; exit 1; }
find -L "$dir" -mindepth "$depth" -maxdepth "$depth" -type f -name "$pattern" -exec awk -v kind="$KIND" -v category="$CATEGORY" '
  function value(line) {
    sub(/^[a-z-]+: */, "", line)
    if (line ~ /^".*"$/ || line ~ /^\047.*\047$/) line = substr(line, 2, length(line) - 2)
    return line
  }
  function show() {
    if (kind == "rules") {
      if (id != "") print id "\t" priority "\t" title "\t" file
    } else if (kind == "agents") {
      if (name != "") print name "\t" about "\t" file
    } else if (name != "" && !hidden && about !~ /^Moved to / && (category == "all" || category == scope)) {
      print "/" name "\t" about "\t" scope "\t" hint "\t" file
    }
  }
  FNR == 1 {
    show()
    file = FILENAME; hidden = 0
    name = about = scope = hint = id = priority = title = ""
    front = ($(0) == "---")
    if (front) next
  }
  front && $(0) == "---" { front = 0; next }
  front && /^name:/ { name = value($(0)) }
  front && /^description:/ { about = value($(0)) }
  front && /^scope:/ { scope = value($(0)) }
  front && /^argument-hint:/ { hint = value($(0)) }
  front && /^user-invocable: *false/ { hidden = 1 }
  !front && title == "" && /^# / { title = $(0); sub(/^# (\[[A-Z]+\] )?/, "", title) }
  !front && id == "" && /^> \*\*Priority\*\*: [A-Z]+ \| \*\*ID\*\*: R[0-9]+/ {
    priority = $(0); sub(/^> \*\*Priority\*\*: /, "", priority); sub(/ .*/, "", priority)
    id = $(0); sub(/^.*\*\*ID\*\*: /, "", id); sub(/[^R0-9].*/, "", id)
  }
  END { show() }
' {} + | LC_ALL=C sort
# END lists
```

The columns are separated by tabs:

| List | Columns |
|------|---------|
| commands | command, description, category (`scope`), arguments, file |
| agents | name, description, file |
| rules | ID, priority, title, file |

Skills that only the model uses (`user-invocable: false`) and names that moved are left out. If the block fails, show its error. An empty result is not an error: say that there is no entry.

### Help for one command (`--help <command>`)

1. Take the command with or without `/` and with or without `omcustom:`: `update-docs`, `/update-docs` and `omcustom:update-docs` are the same.
2. Find it in the first column of the commands list; the last column is its file. If it is not there, use `.claude/skills/<command>/SKILL.md` when that file exists (a moved name says what to type now).
3. Read that `SKILL.md` and show its description, `argument-hint`, options and examples as they stand there. Leave out a part that the file does not have. Do not run the command.
4. If no file fits, say so and show the commands with a similar name.

## Output Format

### Default
```
AI Agent System - Available Commands

{category}:
  /{command}    {description}

Total: {number of lines} commands

Use "/omcustom:lists --help <command>" for detailed information.
```

Sort by category. `--verbose` adds the arguments and the file of each command.

### Command Help
```
Command: /{command}

Description:
  {description}

Usage:
  /{command} {argument-hint}

Options:
  {options of the file}

Examples:
  {examples of the file}
```

### Agent List
```
Available Agents

{group}:
  {name}    {description}

Total: {number of lines} agents (.claude/agents/*.md)
```

The group is the prefix of the name (`lang`, `be`, `fe`, `mgr`, …).

### Rules List
```
Global Rules

MUST (Never violate):
  {ID}  {title}

SHOULD (Strongly recommended):
  {ID}  {title}

MAY (Optional):
  {ID}  {title}

Total: {number of lines} rules (.claude/rules/*.md)
```
