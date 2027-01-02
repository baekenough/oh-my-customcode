---
name: omcustom:npm-version
description: Manage semantic versions for npm packages
scope: package
argument-hint: "<major|minor|patch> [--no-tag] [--no-commit]"
disable-model-invocation: true
user-invocable: true
---

# NPM Version Management Skill

Manage semantic versions for npm packages with git integration.

## Arguments

```
major            Bump major version (x.0.0)
minor            Bump minor version (0.x.0)
patch            Bump patch version (0.0.x)
```

## Options

```
--no-tag         Skip git tag creation
--no-commit      Only update files: no commit and no tag
```

## Workflow

```
1. Analyze current version from package.json
2. Determine version bump type
3. Update the version in every version file (see "Version Files"), and after the bump and before the
   build generate the list of shipped content, if the project has one
4. Update CHANGELOG.md only if the project still keeps it (see "CHANGELOG Check")
5. Run the version check (see "Version Files"). If it fails: stop and report. No commit, no tag
6. With --no-commit: stop here and list the changed files
7. Create version commit
8. Create git tag, only if step 7 succeeded; not with --no-tag, and not where a workflow creates
   the tag (see "Release Branch Integration")
```

This skill does not push. A push comes after the commit and needs the full check first (see "Release Workflow").

### Version Files

`npm version` changes `package.json` only. This repository has three version files that must agree:

| File | How to change it |
|------|------------------|
| `package.json` | `.version` |
| `templates/manifest.json` | `.version` only; never overwrite the file |
| `.omcustom.lock.json` | Not by hand: run `bun run build` after both files above are changed |

Then run `CI=true bash .github/scripts/verify-version-sync.sh`. It must exit 0 before the version commit; with any other exit code there is no commit. Without `CI=true` the script only warns when `jq` or the lock file is missing, and still exits 0. In another project, look for its own version files first; `package.json` may be the only one.

Where `scripts/generate-retired-template-paths.ts` exists, `templates/shipped-content.json` belongs to the bump too. The new version makes this list stale, and the version check does not read it:

1. After the bump of `package.json` and `templates/manifest.json` and before the build, run `git fetch --tags origin && bun run scripts/generate-retired-template-paths.ts`. The generator reads the local tags. If this command exits with any code but 0 (fetch or generator), stop and report, and do not run the generator without the fetch: a list made with missing tags is wrong.
2. Before the version commit, `bun run scripts/generate-retired-template-paths.ts --check` must exit 0. Otherwise there is no commit: repeat 1.
3. Stage `templates/shipped-content.json` with the version files, and again after a repeated generation.

### CHANGELOG Check

Read the top of `CHANGELOG.md` before writing to it. If it says that it is deprecated, do not add an entry. In this repository it is deprecated since v1.1.14: the release notes come from GitHub Releases.

## Output Format

### Success
```
[NPM Version] package-name

Previous: 1.2.3
Current:  1.2.4

Changes:
  - package.json, templates/manifest.json, .omcustom.lock.json, templates/shipped-content.json updated
  - Commit: "chore: bump version to 1.2.4"
  - Tag: v1.2.4
```

### Failure
```
[NPM Version] Failed

Error: {error_message}
Hint: Ensure clean git working directory
```

## Examples

These are calls of this skill in Claude Code, not shell commands:

```text
# Bump patch version (1.2.3 -> 1.2.4)
/omcustom:npm-version patch

# Bump minor version (1.2.3 -> 1.3.0)
/omcustom:npm-version minor

# Bump major version (1.2.3 -> 2.0.0)
/omcustom:npm-version major

# Update version without creating git tag
/omcustom:npm-version patch --no-tag
```

## Release Branch Integration

When working with `auto-tag.yml` (automatic tag creation on release PR merge):

1. `.npmrc` has `git-tag-version=false` — prevents local tag creation during `npm version`
2. `auto-tag.yml` creates the tag on the **merge commit** when a `release/*` PR is merged to `develop`
3. Do NOT manually push tags — let the CI workflow handle tag creation

### Release Workflow

```
1. Create release branch: release/vX.Y.Z
2. Bump all version files (npm version / manual edit)  ← no local tag created
   and generate the list of shipped content (see "Version Files")
3. Build dist, run the `--check` of that list and `CI=true bash .github/scripts/verify-version-sync.sh`, commit
4. Run the full mgr-sauron:watch on that clean commit; continue only on PASS (R017)
5. Push that same HEAD
6. Create PR → merge to develop
7. auto-tag.yml creates vX.Y.Z tag on merge commit  ← correct tag target
8. release.yml triggers on tag → GitHub Release + npm publish
```

### Troubleshooting

If the tag already exists on the remote, stop and report. Do not delete or move it: something may be published from it, and a merged pull request cannot be merged again. Report these facts:

```bash
git ls-remote --tags origin "refs/tags/v{version}*"
gh release view "v{version}" --json isDraft,publishedAt,targetCommitish
npm view "{package}@{version}" version
```

The repair is a separate task: the user approves it for this tag, and mgr-gitnerd does it (R001, R010). Usually the next patch version is the simple way out.
