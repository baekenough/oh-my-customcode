---
name: omcustom-release-notes
description: Generate structured release notes from git history and closed issues within Claude Code session
scope: harness
user-invocable: true
argument-hint: "<version> [--previous-tag <tag>] | --backfill <range>"
---

# Release Notes Generator

Generate structured release notes directly within the Claude Code session, using git history and GitHub issues. Claude Code itself analyzes and writes the notes, so no separate LLM API is called. Reading issues and milestones needs an authenticated GitHub CLI and access to GitHub.

## Purpose

Replaces the CI-based `release-notes.yml` workflow that previously used Claude API (`ANTHROPIC_API_KEY`). The release notes are now generated in-session, written to a notes file by mgr-gitnerd, and passed to `gh release create --notes-file`.

## Usage

```
/omcustom-release-notes 0.36.0
/omcustom-release-notes 0.36.0 --previous-tag v0.35.3
/omcustom-release-notes --backfill v0.36.0..v0.127.0
```

## Workflow

### Phase 1: Gather Context

Set `VERSION` to the version argument. Set `PREVIOUS_TAG` to the value of `--previous-tag`, or leave it empty when the option is not given.

For the first release of a project (no earlier release tag), set `FIRST_RELEASE=1` and leave `PREVIOUS_TAG` empty: the notes then cover the whole history and all issues closed up to then. Without it, a missing or wrong previous tag stops the block.

Every issue is selected for one release only: the first version tag, in time order, whose limit is not before the closing time. The limit of a tag is 10 minutes after its commit, but never later than the next tag. A release that is not tagged yet takes the issues after the limit of the last tag, with the `HEAD` commit counted as the next tag.

```bash
# 1. Use Python 3 to resolve both endpoints and to plan the issue selection for every version in between.
milestones=$(gh api 'repos/{owner}/{repo}/milestones?state=all&per_page=100' --paginate --jq '.[].title') || exit "$?"
plan=$(python3 - "$VERSION" "${PREVIOUS_TAG:-}" "$milestones" "${FIRST_RELEASE:-}" <<'PY'
import datetime
import re
import subprocess
import sys

def version_key(value):
    if re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", value):
        return tuple(map(int, value.split(".")))

def tag_key(name):
    return version_key(name[1:]) if name.startswith("v") else None

def commit_time(ref):
    return int(subprocess.check_output(["git", "log", "-1", "--format=%ct", ref, "--"]))

def committed_at(ref):
    return datetime.datetime.fromtimestamp(commit_time(ref), datetime.timezone.utc)

def tagged_at(tag):
    return committed_at("refs/tags/" + tag)

def stamp(moment):
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")

# Issues that a release closes (by its merge) are closed shortly after the commit that gets the tag.
GRACE = datetime.timedelta(minutes=10)

target = version_key(sys.argv[1])
if target is None:
    sys.exit("Expected VERSION in X.Y.Z format.")
tags = subprocess.check_output(["git", "tag", "--list", "v*"]).decode("ascii", "replace").splitlines()
releases = {tag_key(tag): tag for tag in tags if tag_key(tag) is not None}
current = "v" + sys.argv[1]
previous = sys.argv[2]
if sys.argv[4] == "1":
    if previous or any(key < target for key in releases):
        sys.exit(f"FIRST_RELEASE=1 needs an empty previous tag and no release tag below {current}. Stopping before git log.")
    previous_key = (-1,)
elif previous:
    if subprocess.call(["git", "show-ref", "--verify", "--quiet", "refs/tags/" + previous]) != 0:
        sys.exit(f"Previous tag {previous} does not exist. Stopping before git log.")
    previous_key = tag_key(previous)
    if previous_key is None:
        # Not a version tag: the range starts after the newest version tagged up to then.
        cutoff = commit_time("refs/tags/" + previous)
        previous_key = max((key for key, tag in releases.items() if commit_time("refs/tags/" + tag) <= cutoff), default=(-1,))
    if previous_key >= target:
        sys.exit(f"Previous tag {previous} is not below {current}. Stopping before git log.")
else:
    older = [key for key in releases if key < target]
    if not older:
        sys.exit(f"No release tag below {current}. Stopping before git log.")
    previous_key = max(older)
    previous = releases[previous_key]
end_ref = "refs/tags/" + current if current in tags else "HEAD"
print(previous or "-", end_ref)  # "-" stands for the start of the history

# One line per version after the previous tag up to the target: name, M when it has a milestone,
# and the closing-time query of its tag (UTC, "-" for a version that only has a milestone).
planned = {tag_key(title): title for title in sys.argv[3].splitlines() if tag_key(title) is not None}
versions = {key for key in set(releases) | set(planned) if previous_key < key < target} | {target}
# Every issue belongs to the first tag, in time order, whose limit is not before its closing time.
# The limit of a tag is the grace time after it, but never later than the next tag.
times = {key: tagged_at(tag) for key, tag in releases.items()}
tagged = set(times.values())
if previous:
    tagged.add(tagged_at(previous))
marks = set(tagged)
if target not in releases:
    marks.add(committed_at("HEAD"))  # the commit that will get the tag

def limit(mark):
    return min([mark + GRACE] + [later for later in marks if later > mark])

# Of two versions on one commit, the lower one lists the issues.
owners = {}
for key in sorted(times):
    owners.setdefault(times[key], key)
if previous:
    owners[tagged_at(previous)] = None

def after(mark):
    return stamp(limit(mark) + datetime.timedelta(seconds=1))

for key in sorted(versions):
    name = planned.get(key) or releases.get(key) or current
    query = "-"
    if key in times and owners[times[key]] == key:
        earlier = [mark for mark in tagged if mark < times[key]]
        until = stamp(limit(times[key]))
        query = f"closed:{after(max(earlier))}..{until}" if earlier else f"closed:<={until}"
    elif key == target and key not in times:
        if tagged:
            query = f"closed:>{stamp(limit(max(tagged)))}"
        else:
            query = f"closed:<={stamp(datetime.datetime.now(datetime.timezone.utc))}"
    print(name, "M" if key in planned else "-", query)
PY
) || exit "$?"
read -r PREV_TAG END_REF <<EOF
$plan
EOF
if [ "$PREV_TAG" = - ]; then # the first release: the whole history, compared with the empty tree
  release_range="$END_REF"
  diff_base=$(git hash-object -t tree /dev/null) || exit "$?"
else
  release_range="refs/tags/${PREV_TAG}..${END_REF}"
  diff_base="refs/tags/${PREV_TAG}"
fi

# 2. Get commit history
git log "$release_range" --pretty=tformat:"%h %s" || exit "$?"

# 3. Get changed files
git diff --name-status "$diff_base" "$END_REF" || exit "$?"

# 4. Get the closed issues of every version in the range: its milestone when that has closed issues, else its dates
limit_filter='if length >= 1000 then error("Closed issue limit reached. Check the full interval before drafting notes.") else .[] end'
# A date search must not pick up issues that belong to the milestone of a version.
no_version_milestone='select((.milestone.title // "") | test("^v[0-9]+[.][0-9]+[.][0-9]+$") | not)'
issues=
while read -r name flag query; do
  [ -n "$query" ] || continue # the first line of the plan names the two endpoints
  found=
  if [ "$flag" = M ]; then
    found=$(gh issue list --state closed --limit 1000 --milestone "$name" --json number,title,labels \
      --jq "$limit_filter | {number, title, labels}" </dev/null) || exit "$?"
    if [ -z "$found" ]; then
      printf '%s\n' "Milestone $name has no closed issues." >&2
    fi
  fi
  if [ -z "$found" ] && [ "$query" != - ]; then
    printf '%s\n' "$name: selecting closed issues by date ($query)." >&2
    found=$(gh issue list --state closed --limit 1000 --search "$query" --json number,title,labels,milestone \
      --jq "$limit_filter | $no_version_milestone | {number, title, labels}" </dev/null) || exit "$?"
  fi
  issues="$issues${found:+$found
}"
done <<EOF
$plan
EOF
# One JSON object per line, without duplicates.
printf '%s' "$issues" | sort -u
```

### Phase 2: Classify Changes

Categorize commits using Conventional Commits:

| Prefix | Category | Emoji |
|--------|----------|-------|
| feat: | Features | :rocket: |
| fix: | Bug Fixes | :bug: |
| docs: | Documentation | :books: |
| refactor: | Refactoring | :recycle: |
| test: | Tests | :test_tube: |
| chore: | Chores | :wrench: |
| security | Security | :lock: |

### Phase 3: Generate Notes

Output format:

```markdown
# Release v{VERSION}

## Highlights
(1-3 key features/changes)

## :rocket: Features
- **{title}** (#{issue}): {description}

## :bug: Bug Fixes
- **{title}** (#{issue}): {description}

## :lock: Security
- {security changes}

## :books: Documentation
- {doc changes}

## :recycle: Other Changes
- {other changes}

## Resource Changes
| Resource | Before | After | Delta |
|----------|--------|-------|-------|
| Rules | {n} | {n} | {delta} |
| Skills | {n} | {n} | {delta} |
| Agents | {n} | {n} | {delta} |

## Breaking Changes
{if any, otherwise omit section}

---
_Release notes generated with Claude Code_
```

### Phase 4: Apply

The generated notes can be:
1. **Direct**: The orchestrator hands the generated notes text to mgr-gitnerd, which writes it to a git-ignored notes file (for example `.claude/outputs/sessions/{date}/release-notes-{VERSION}.md`) with its Write tool and then runs `gh release create v{VERSION} --notes-file <notes-file>`. The orchestrator does not write the notes file itself (R010: only read-only work is exempt from delegation). Do not inline the notes text in the command line, because `$(…)` and backticks inside the notes would be executed by the shell. `release_notes.md` is a tracked file and is not used as the `--notes-file` input.
2. **File**: mgr-gitnerd writes the notes to `release_notes.md` for review before use
3. **Update**: mgr-gitnerd writes the notes with its Write tool to the same kind of git-ignored notes file, then runs `gh release edit v{VERSION} --notes-file <notes-file>` (again, `release_notes.md` is not used as the `--notes-file` input)

### Phase 5: Promote `## [Unreleased]` in CHANGELOG.md (Optional but Recommended)

**Precondition (run first)**: `command grep -c -E '^## \[Deprecated' CHANGELOG.md`. A count of 1 or more means the repository has deprecated its CHANGELOG (this repository did at v1.1.14, #1503), so skip Phase 5 and do not edit CHANGELOG.md. A count of 0 means the CHANGELOG is maintained and Phase 5 proceeds. If CHANGELOG.md does not exist, `grep -c` prints `No such file or directory` and exits 2 (measured in an empty directory) with no count, so skip Phase 5: there is no CHANGELOG to promote into.

After generating release notes, promote any pending `## [Unreleased]` entries to a versioned section so `release.yml` (the awk extract in the line `NOTES=$(awk "/^## \[${VERSION}\]/{flag=1; next} /^## \[/{flag=0} flag" CHANGELOG.md)`) finds the authored notes instead of falling back to GitHub auto-generated content.

Actors: arch-documenter applies the promotion to CHANGELOG.md with its Edit tool (R010 Root Meta-File Delegation: `CHANGELOG.md` belongs to arch-documenter), and mgr-gitnerd commits it. The Python snippet below is the specification of the transformation that arch-documenter applies with Edit; the orchestrator does not run it against CHANGELOG.md.

```bash
# Promote [Unreleased] to [VERSION] with today's date
DATE=$(date -u +%Y-%m-%d)
python3 - "$VERSION" "$DATE" <<'PY'
import sys, re, pathlib
version, date = sys.argv[1], sys.argv[2]
path = pathlib.Path("CHANGELOG.md")
text = path.read_text()
header = f"## [{version}] - {date}"
if re.search(rf"^## \[{re.escape(version)}\]", text, flags=re.M):
    print(f"[skip] [{version}] section already exists — manual reconciliation needed")
    sys.exit(0)
new = re.sub(
    r"^## \[Unreleased\]\s*\n",
    f"## [Unreleased]\n\n{header}\n",
    text,
    count=1,
    flags=re.M,
)
if new == text:
    print("[error] [Unreleased] section not found — CHANGELOG.md format unexpected")
    sys.exit(1)
path.write_text(new)
print(f"[ok] promoted [Unreleased] -> [{version}]")
PY
```

Behavior:
- If `## [Unreleased]` content is empty, the promoted `## [VERSION]` will also be empty — `release.yml` falls back to auto-generated notes (existing behavior preserved).
- If `## [VERSION]` already exists (re-run, manual edit), the script skips with a log message — no overwrite.
- mgr-gitnerd commits the change: `git add CHANGELOG.md && git commit -m "chore(changelog): promote [Unreleased] to [VERSION]"`

This is **optional** — the skill's release-notes generation (Phases 1-4) works independently. Phase 5 only ensures CHANGELOG consistency for projects that maintain Keep a Changelog format. When the precondition detection above returns 1 or more (this repository), Phase 5 is skipped and CHANGELOG.md is not edited.

## Backfill Mode

For projects with historical CHANGELOG.md gaps (releases shipped without `[Unreleased]` promotion), the skill provides a deterministic batch backfill.

### Usage

```bash
python3 .claude/skills/omcustom-release-notes/scripts/backfill_changelog.py <START_TAG>..<END_TAG> [--output FILE]
```

Or invoked via skill: `/omcustom-release-notes --backfill v0.36.0..v0.127.0`

**Precondition (run first)**: `command grep -c -E '^## \[Deprecated' CHANGELOG.md`. A count of 1 or more means the repository has deprecated its CHANGELOG (this repository did at v1.1.14, #1503), so do not run Backfill Mode and do not edit CHANGELOG.md. A count of 0 means the CHANGELOG is maintained and Backfill Mode may run. If CHANGELOG.md does not exist, `grep -c` prints `No such file or directory` and exits 2 (measured in an empty directory) with no count, so do not run Backfill Mode: there is no CHANGELOG to paste into.

Actors: mgr-gitnerd runs `python3 .claude/skills/omcustom-release-notes/scripts/backfill_changelog.py <START_TAG>..<END_TAG> --output <file>` with a file that does not exist yet, which produces only that file; the orchestrator does not run the script. arch-documenter then pastes the generated text into CHANGELOG.md with its Edit tool (R010 Root Meta-File Delegation: `CHANGELOG.md` belongs to arch-documenter), and mgr-gitnerd commits it.

### Behavior

For each tag in range (in reverse semver order), the script:

1. Determines the previous tag: the next older `X.Y.Z` tag
2. Reads `git log <prev>..<tag> --pretty=%s --no-merges` to extract commit subjects (`git log <tag>` for the oldest release, so the root commit is included)
3. Maps Conventional Commits prefix to Keep a Changelog category:
   - `feat` → Added
   - `fix` → Fixed
   - `security` → Security
   - `perf`, `refactor`, `chore`, `build`, `deps`, `revert` → Changed
   - `docs`, `test`, `ci`, `style` → SKIPPED (internal-only, unless `!` breaking marker)
   - Non-conventional → Changed (full subject as message)
4. Special handling for `release:` / `chore(release):` commits — extracts description after version (e.g., `release: v0.127.0 — DESC` → DESC under Changed)
5. Extracts issue refs (`#NNN`) and appends as `(#1, #2)` suffix
6. Renders per-version section with categories sorted: Added, Changed, Fixed, Security, Removed, Deprecated
7. Empty sections (zero qualifying commits) render as `_No user-visible changes (internal only)._`

### Output

Markdown text suitable for prepending to CHANGELOG.md between `## [Unreleased]` and the first existing version section. The script's only file write is `with open(args.output, "x", encoding="utf-8") as fh:` under `if args.output:` in `.claude/skills/omcustom-release-notes/scripts/backfill_changelog.py` (otherwise the text goes to stdout). The `x` mode creates a new file only: when `--output` names an existing file, CHANGELOG.md included, the script exits with an error and leaves the file unchanged. arch-documenter applies the output to CHANGELOG.md by hand with Edit.

### When to Use

- Only repositories that maintain the CHANGELOG (the precondition above returns 0); not for a repository whose CHANGELOG is deprecated, such as this one
- Adopting Keep a Changelog format on an existing project with N historical releases
- Recovering after a CHANGELOG drift period
- One-time bulk operation — afterward, use Phase 5 promotion (forward-looking) for ongoing maintenance

### Limitations

- Only as good as commit message quality. Squash-merge release commits typically contain only the PR title — backfill produces 1-2 lines per version, not exhaustive change lists
- Non-conventional or pre-Conventional Commits adoption commits land in Changed
- Manual curation may improve specific entries; the script provides the baseline

### Tests

`tests/unit/skills/test_backfill_changelog.py` in the oh-my-customcode repository covers parser correctness, semver sorting, previous-tag selection, category mapping and edge cases. The test is not installed with the skill.

## Integration

This skill is designed to be used during the release process:

```
/omcustom:npm-version patch|minor|major  ->  version bump
/omcustom-release-notes {version}         ->  generate notes + promote [Unreleased] (Phase 5, skipped when the CHANGELOG is deprecated)
mgr-gitnerd: gh release create           ->  create release with notes
```

## Notes

- No external API keys required
- Uses git history and gh CLI for data gathering
- Claude Code analyzes and generates notes in-context
- Resource count changes auto-detected from CLAUDE.md history
- Phase 5 promotion is idempotent — safe to re-run; skips if `## [VERSION]` exists
- See `CONTRIBUTING.md` for [Unreleased] entry guidance during PR authoring
- For one-time historical backfill, see Backfill Mode above (script: `.claude/skills/omcustom-release-notes/scripts/backfill_changelog.py`)

## Permission Mode

Pass `mode: "bypassPermissions"` on Agent calls for compatibility: it is required on CC < 2.1.212 (the per-call default, `acceptEdits`, overrides agent frontmatter `permissionMode`) and ignored on 2.1.212+, where subagents inherit the parent session's permission mode (agent frontmatter `permissionMode` applies only when the parent is in `default` or `dontAsk`, and never raises the mode to `bypassPermissions`). Verify the effective mode before unattended runs: see R010 "Universal bypassPermissions".
