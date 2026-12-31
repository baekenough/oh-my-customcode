---
name: omcustom:update-external
description: Update agents from external sources (GitHub, docs, etc.)
scope: harness
argument-hint: "[agent-name] [--check] [--force]"
disable-model-invocation: true
user-invocable: true
---

# Update External Sources Skill

Updates agents, skills, and guides that have external sources (GitHub, official docs, etc.) to their latest versions.

## Options

```
--check, -c      Check for updates without applying. Installs nothing and changes nothing
--force, -f      Force update even if current
--verbose, -v    Show detailed changes
```

## External Sources

Step 1 finds every resource that has a `source:` block. The agent and skill entries below have no such block yet; check them as well.

### Agents
```yaml
fe-vercel-agent:
  source: https://github.com/vercel-labs/agent-skills
  type: github
```

### Skills (from external agents)
```yaml
react-best-practices:
  source: https://github.com/vercel-labs/agent-skills
  type: github

web-design-guidelines:
  source: https://github.com/vercel-labs/agent-skills
  type: github
```

### Skills (from skills.sh marketplace)
```yaml
<skill-name>:
  source: <owner/repo>
  type: skills-sh
```

Skills installed via `skills-sh-search` are tracked with `source-type: skills-sh` in their frontmatter. Without `--check`, update checks use `npx skills check`. With `--check`, never run `npx`: it can download and install the package it is asked for. Compare with `git ls-remote` instead (step 2).

### Guides (reference documentation)
```yaml
golang:
  source: https://go.dev/doc/effective_go
  type: documentation

python:
  source: https://peps.python.org/pep-0008/
  type: documentation
```

## Workflow

```
0. Self-update oh-my-customcode package (SKIP with --check)
   ├── Decide first how the user starts omcustom. Continue only for the global installation
   │   of npm: npx fetches its own version, and other package managers update their own
   │   installation
   ├── Read the installed version and ask the npm registry for the latest one. Skip when
   │   either of them is unknown
   ├── Run "npm install -g oh-my-customcode@<latest>" only if the installed one is older
   └── Failure is non-blocking — continue to Step 1 regardless

1. Identify external resources
   ├── Agents and skills: `source:` block in the frontmatter of
   │   .claude/agents/*.md and .claude/skills/*/SKILL.md
   ├── Guides: `source:` block in guides/*/index.yaml
   └── Collect URLs and versions

2. Check for updates
   ├── GitHub: Check releases/commits
   ├── skills-sh: Run "npx skills check" (with --check: git ls-remote, no npx)
   ├── Documentation: Check last-modified
   └── Compare with current version

With --check: report the result of step 2 and stop here.

3. Fetch updates
   ├── Download new content
   ├── Parse and extract relevant parts
   └── Validate content

4. Apply updates
   ├── Update content files
   ├── Update version in the `source:` block that step 1 read
   ├── Update last_updated timestamp
   └── Run mgr-supplier:audit to validate
```

### Commands for steps 0 to 2

Step 0. Fill in two values:

- `{mode}`: `check` when the user gave `--check`, else `apply`
- `{runner}`: how the user starts omcustom. `global` for the `omcustom` command that npm installed, `npx` for `npx oh-my-customcode`, `other` for another package manager. A global copy on the disk does not answer this: it can be left over. Take it from what the user said or ran; otherwise ask. Without an answer it is `unknown`, and nothing is installed

```bash
MODE="{mode}"
RUNNER="{runner}"
self_update() {
  case "$RUNNER" in
    global) ;;
    npx) echo "self-update skipped: npx fetches its own version"; return ;;
    *) echo "self-update skipped: not started from the global installation of npm ($RUNNER)"; return ;;
  esac
  if ! root=$(npm root -g) || [ -z "$root" ]; then
    echo "self-update skipped: npm did not name its global folder"
    return
  fi
  package="$root/oh-my-customcode"
  if ! node -e '
    const [command, dir] = process.argv.slice(1).map((path) => fs.realpathSync(path));
    process.exit(command.startsWith(dir + "/") ? 0 : 1);
  ' "$(command -v omcustom)" "$package" 2>/dev/null; then
    echo "self-update skipped: the omcustom command is not the global installation of npm"
    return
  fi
  if ! installed=$(jq -er .version "$package/package.json"); then
    echo "self-update skipped: the installed version is unknown"
    return
  fi
  if ! latest=$(npm view oh-my-customcode version) || [ -z "$latest" ]; then
    echo "self-update skipped: the latest version is unknown"
    return
  fi
  # The order of SemVer 2.0.0, section 11. Exit code 0: the first version is older, 1: it is not,
  # 2: one of them is no version.
  node -e '
    const [a, b] = process.argv.slice(1).map((text) => {
      const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(text);
      if (match === null) process.exit(2);
      return { core: match.slice(1, 4), pre: match[4]?.split(".") ?? [] };
    });
    const order = (x, y) => {
      if (x === y) return 0;
      if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
      const [m, n] = [x, y].map((id) => /^\d+$/.test(id));
      if (m && n) return Number(x) - Number(y);
      return m || n ? Number(n) - Number(m) : x < y ? -1 : 1;
    };
    const first = (x, y) => x.map((id, i) => order(id, y[i])).find((result) => result !== 0) ?? 0;
    const release = (version) => (version.pre.length === 0 ? 1 : 0);
    const result =
      first(a.core, b.core) || release(a) - release(b) ||
      first(a.pre, b.pre) || a.pre.length - b.pre.length;
    process.exit(result < 0 ? 0 : 1);
  ' "$installed" "$latest"
  case $? in
    0) npm install -g "oh-my-customcode@$latest" || echo "self-update failed, continuing" ;;
    1) echo "self-update not needed: $installed is installed, $latest is the latest" ;;
    *) echo "self-update skipped: cannot compare $installed with $latest" ;;
  esac
}
case "$MODE" in
  apply) self_update ;;
  check) echo "self-update skipped: --check installs nothing" ;;
  *) echo "MODE must be apply or check: nothing was done" ;;
esac
```

Step 1 only reads. It prints the source fields of every external resource:

```bash
find .claude/agents .claude/skills guides -type f \
  \( -path '.claude/agents/*.md' -o -name SKILL.md -o -path 'guides/*/index.yaml' \) \
  -exec awk '
    FNR == 1 { fences = 0; inside = 0; yaml = (FILENAME ~ /index\.yaml$/) }
    !yaml && /^---$/ { fences++; next }
    !yaml && fences != 1 { next }
    /^source-[a-z]+:/ { print FILENAME ": " $(0) }
    /^[^ ]/ { inside = ($(0) ~ /^source:/) }
    inside && /(url|version|last_fetched|registry|installed_via):|- http/ { print FILENAME ": " $(0) }
  ' {} +
```

Take the address for step 2 from these fields:

| Found | Address |
|-------|---------|
| `url` on github.com | as it is |
| `source-type: skills-sh` | `https://github.com/` + the `<owner/repo>` in `source-origin`, `source-repo` or `installed_via` |
| `url` or `urls` elsewhere | a documentation page: check its last-modified date |
| `source-type: agentskills-io`, or no address | none: report it as "cannot be checked with --check" |

Step 2 for a GitHub or skills-sh source. It asks the remote repository and writes nothing. Compare a recorded `version` with the tags; without one, report the commit of `HEAD`:

```bash
url="https://github.com/{owner}/{repo}"
export GIT_TERMINAL_PROMPT=0   # a missing repository is an error, not a question
failed=0
if tags=$(git ls-remote --tags --refs "$url"); then
  echo "${tags:-no tags in $url}"
else
  echo "CHECK FAILED: tags of $url"; failed=1
fi
if head=$(git ls-remote "$url" HEAD); then
  echo "${head:-no HEAD in $url}"
else
  echo "CHECK FAILED: HEAD of $url"; failed=1
fi
[ "$failed" -eq 0 ]
```

A source with a failed query is reported as `CHECK FAILED`, never as up to date.

## Version Tracking

Updates are tracked in the `source:` block of each resource: in the frontmatter of an agent or skill, in `index.yaml` for a guide.

```yaml
source:
  type: external
  origin: github
  url: https://github.com/vercel-labs/agent-skills
  version: "1.2.0"
  last_updated: "2026-01-22"
  update_history:
    - version: "1.0.0"
      date: "2026-01-20"
    - version: "1.2.0"
      date: "2026-01-22"

# skills.sh source
source:
  type: external
  origin: skills-sh
  registry: https://skills.sh
  installed_via: "npx skills add <owner/repo>"
  last_checked: "2026-02-20"
```

## Output Format

### Check Mode
```
[mgr-updater:external --check]

Checking for external updates...

Agents:
  fe-vercel-agent
    Current: v1.0.0
    Latest:  v1.2.0
    Status:  UPDATE AVAILABLE

Skills:
  react-best-practices
    Source: github.com/vercel-labs/agent-skills
    Status: UPDATE AVAILABLE (linked to agent)

Guides:
  golang
    Source: go.dev/doc/effective_go
    Last fetched: 2026-01-22
    Status: UP TO DATE

Summary:
  Updates available: 1 agent, 1 skill
  Up to date: 11 guides

Nothing was installed or changed (--check).
Run "mgr-updater:external" to apply updates.
```

### Update Mode
```
[mgr-updater:external]

Updating external resources...

[1/2] Updating fe-vercel-agent
  Fetching from github.com/vercel-labs/agent-skills...
  ✓ Downloaded v1.2.0
  ✓ Updated .claude/agents/fe-vercel-agent.md
  ✓ Updated source.version (1.0.0 → 1.2.0)
  ✓ Updated related skills

[2/2] Validating updates
  Running mgr-supplier:audit...
  ✓ All dependencies valid

Summary:
  Updated: 1 agent
  Synced: 3 skills
  Validated: ✓

All external resources updated successfully.
```
