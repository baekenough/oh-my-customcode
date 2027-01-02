# Contributing to oh-my-customcode

Thank you for your interest in contributing to oh-my-customcode!

---

## Development Principles

### Principle #1: 100% Tests Pass

**Every commit must pass all tests. No exceptions.**

This isn't negotiable. Tests are our safety net that ensures oh-my-customcode works as intended for every user.

### Testing Philosophy

Our tests are NOT about testing implementation logic. They test:

| Focus | Description | Example |
|-------|-------------|---------|
| **Philosophy** | Does the component behave according to our design principles? | Does the agent identification show up in every response? |
| **Workflow** | Does the intended user workflow work end-to-end? | Can a user create a custom agent and have it detected? |
| **Functionality** | Does the feature work as users expect? | Does `omcustom init` create all required directories? |

**Bad test** (tests implementation):
```typescript
it('should call fs.writeFile with correct parameters', () => {
  // This tests HOW we do something, not WHAT we achieve
});
```

**Good test** (tests intent):
```typescript
it('should create a working agent that Claude can use', async () => {
  await createAgent('my-agent');
  const agents = await listAgents();
  expect(agents).toContainEqual(expect.objectContaining({ name: 'my-agent' }));
});
```

### Coverage Policy

| Metric | Target | Rationale |
|--------|--------|-----------|
| **Function Coverage** | 100% | Every function must be exercised |
| **Line Coverage** | 95%+ | Defensive error handling may remain uncovered |

**What we DON'T test:**
- Error handling `catch` blocks that only exist for defensive programming
- Edge cases that require mocking the file system
- Internal implementation details

**Why not 100% line coverage?**

Uncovered lines should only be:
1. `catch` blocks that handle unexpected filesystem errors
2. Fallback code paths that protect against edge cases
3. Code that would require mocking system APIs to test

These defensive code paths exist for production safety, not for behavior specification. Testing them would mean testing implementation details, which violates our testing philosophy.

### Other Principles

2. **Customization is King** - Every feature should be easily customizable
3. **Batteries Included** - Work out of the box, customize when needed
4. **Non-Destructive** - User customizations are never overwritten
5. **Simple > Complex** - If it needs a manual, it's too complicated

---

## Prerequisites

The following tools are required (or strongly recommended) before you begin development.

### jq (required for hook scripts)

This project uses `jq` in hook scripts and verification utilities (e.g., `.claude/hooks/scripts/git-delegation-guard.sh`, `scripts/verify-version-sync.sh`). Hooks gracefully skip if `jq` is unavailable, but installing it enables full pre-commit validation.

**Install:**

| Platform | Command |
|----------|---------|
| macOS (Homebrew) | `brew install jq` |
| Linux (apt) | `sudo apt-get install -y jq` |
| Linux (yum/dnf) | `sudo yum install -y jq` |
| Static binary | [stedolan.github.io/jq/download](https://stedolan.github.io/jq/download/) |

**Verify:**

```bash
jq --version  # expect: jq-1.6 or later
```

### Other recommended tools

| Tool | Purpose | Install |
|------|---------|---------|
| **gh** (GitHub CLI) | Issue/PR operations | [cli.github.com](https://cli.github.com/) |
| **bun** | Runtime + test runner | [bun.sh](https://bun.sh/) |
| **yq** (optional) | YAML inspection tool. Not required by current verification scripts (verify-wiki-sync.sh uses grep/awk fallback), but useful for manual yaml debugging. | `brew install yq` |

---

## Development Setup

1. **Clone the repository**
   ```bash
   git clone https://github.com/baekenough/oh-my-customcode.git
   cd oh-my-customcode
   ```

2. **Install dependencies**
   ```bash
   bun install
   ```

3. **Set up git hooks**
   ```bash
   bun run setup:hooks
   ```

---

## Development Workflow

### Git Branching Strategy

We use a simplified Git Flow model optimized for npm package development.

#### Branch Overview

| Branch | Purpose | Protection |
|--------|---------|------------|
| `develop` | Main development branch (default) | Required reviews, status checks |
| `feature/*` | New features | None |
| `release/*` | Release preparation | None |
| `hotfix/*` | Emergency production fixes | None |

```
feature/new-feature ──┐
                      ├──► develop ──► release/x.y.z ──► PR merge ──► auto-tag ──► npm publish
feature/another ──────┘                                                    │
                                                                           └── GitHub Release
                      hotfix/critical ──► PR merge ──► auto-tag ──► npm publish ──► merge to develop
```

#### Feature Development

1. **Create feature branch from `develop`:**
   ```bash
   git checkout develop
   git pull origin develop
   git checkout -b feature/my-feature
   ```

2. **Make changes and ensure ALL tests pass:**
   ```bash
   bun test           # Must show 0 failures
   bun run lint       # Must pass
   bun run typecheck  # Must pass
   ```

3. **Commit with conventional message:**
   ```bash
   git commit -m "feat: add my new feature"
   ```

4. **Push and create PR to `develop`:**
   ```bash
   git push -u origin feature/my-feature
   gh pr create --base develop
   ```

5. **After merge, delete feature branch:**
   ```bash
   git checkout develop
   git pull
   git branch -d feature/my-feature
   ```

#### Update CHANGELOG.md

When your PR introduces user-visible behavior changes, add a one-line entry under `## [Unreleased]` in `CHANGELOG.md`. Use [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) categories:

- **Added** — new features
- **Fixed** — bug fixes
- **Changed** — non-breaking changes
- **Removed** — removed features
- **Deprecated** — soon-to-be-removed
- **Security** — vulnerability fixes

Skip this for internal-only changes (refactors, test-only commits, build tweaks).

The release process automatically promotes `## [Unreleased]` to `## [vX.Y.Z]` via the `omcustom-release-notes` skill (Phase 5). See `.claude/skills/omcustom-release-notes/SKILL.md`.

#### Release Process

**Important: All npm publishing happens automatically via CI after PR merge. Never push tags or run `npm publish` manually.**

```
develop ──► release/x.y.z ──► PR merge ──► auto-tag ──► release.yml (npm publish + GitHub Release)
```

The release pipeline is fully automated:
1. Merging a `release/*` PR to `develop` triggers the `auto-tag` workflow
2. `auto-tag` reads `package.json`, creates and pushes the version tag
3. `release.yml` triggers on the new tag and handles npm publish + GitHub Release

1. **Create release branch from `develop`:**
   ```bash
   git checkout develop
   git pull origin develop
   git checkout -b release/x.y.z
   ```

2. **Bump version and promote CHANGELOG [Unreleased] section:**
   ```bash
   npm version [major|minor|patch]
   # Set the same version in templates/manifest.json. Then generate the list of shipped content
   # (templates/shipped-content.json; it reads the local tags) and build.
   # If the fetch or the generator fails (any exit code but 0), stop here. Do not run the
   # generator without the fetch: a list made with missing tags is wrong.
   git fetch --tags origin && bun run scripts/generate-retired-template-paths.ts
   bun run build
   # Recommended: invoke /omcustom-release-notes <version> to auto-promote [Unreleased]
   # Or manually: replace `## [Unreleased]` header with empty `## [Unreleased]`
   # plus a new `## [vX.Y.Z] - YYYY-MM-DD` section containing the moved entries.
   bun run scripts/generate-retired-template-paths.ts --check   # must exit 0 before the commit
   git add .
   git commit -m "chore: prepare release x.y.z"
   ```

3. **Push release branch and open PR to `develop`:**
   ```bash
   git push -u origin release/x.y.z
   gh pr create --base develop --title "chore: release x.y.z"
   ```

4. **Wait for CI to pass, then merge the PR.**

   After merge, the `auto-tag` workflow automatically:
   - Extracts the version from `package.json`
   - Creates and pushes the `vx.y.z` tag
   - Triggers `release.yml` which publishes to npm and creates a GitHub Release

5. **Merge release branch back to `develop` (if not already via PR):**
   ```bash
   git checkout develop
   git pull origin develop
   ```

6. **Delete release branch:**
   ```bash
   git branch -d release/x.y.z
   git push origin --delete release/x.y.z
   ```

#### Hotfix Process

For critical bugs in production:

1. **Create hotfix branch from `develop` (or latest tag if develop has moved ahead):**
   ```bash
   git checkout develop
   git checkout -b hotfix/critical-bug
   # OR from a specific tag:
   # git checkout vx.y.z && git checkout -b hotfix/critical-bug
   ```

2. **Fix, test, and bump patch version:**
   ```bash
   # Make fix
   bun test
   npm version patch
   # Then templates/manifest.json, the list of shipped content, build and --check as in step 2 of the release process
   # Update CHANGELOG.md
   git add .
   git commit -m "fix: critical bug description"
   ```

3. **Push and open PR to `develop`:**
   ```bash
   git push -u origin hotfix/critical-bug
   gh pr create --base develop --title "fix: critical bug (hotfix)"
   ```

4. **Wait for CI to pass, then merge the PR.**

   > **Note**: Hotfix branches are named `hotfix/*`, not `release/*`, so `auto-tag` will NOT
   > trigger automatically. For hotfixes, manually push the tag after merging:
   > ```bash
   > git checkout develop && git pull
   > git tag vx.y.(z+1)
   > git push origin vx.y.(z+1)
   > ```

#### Branch Protection (Recommended)

Configure these rules in **Settings → Branches → Branch protection rules**:

**For `develop` branch:**
- ✅ Require pull request before merging
- ✅ Require status checks to pass (CI, tests)
- ✅ Require conversation resolution before merging
- ❌ Allow force pushes (disabled)

### Commit Message Format

We follow [Conventional Commits](https://www.conventionalcommits.org/):

- `feat:` - New features
- `fix:` - Bug fixes
- `docs:` - Documentation changes
- `refactor:` - Code refactoring
- `test:` - Test changes
- `chore:` - Build/tooling changes

### Pre-commit Checks

The following checks run automatically before each commit:
- TypeScript type checking
- Biome linting
- **All tests must pass**

---

## Testing Guidelines

### Test Structure

```
tests/
├── unit/           # Unit tests - test individual functions
├── integration/    # Integration tests - test module interactions
└── e2e/            # E2E tests - test full CLI workflows
```

### What to Test

| Test Type | What to Verify |
|-----------|----------------|
| **Unit** | Individual functions work correctly |
| **Integration** | Modules work together as expected |
| **E2E** | Complete user workflows succeed |

### Running Tests

```bash
bun test              # Run all tests (MUST pass before commit)
bun test:unit         # Run unit tests only
bun test:integration  # Run integration tests
bun test:e2e          # Run end-to-end tests
bun test --coverage --parallel   # Check coverage (target: 100%; the command pre-commit runs)
```

The pre-commit hook runs that command on the whole suite. CI splits the suite into two parallel jobs: "Test coverage" runs with coverage, and "Test without coverage" runs the files listed in `.github/tests-without-coverage.txt`. The job "Test" passes only when both really ran and passed, and function and line coverage are at least 98%. A new test file normally needs no action, because every file that is not listed runs with coverage. List a file only if it loads no file that counts for coverage, except those named in `tests/unit/scripts/select-tests.test.ts`.

In the main checkout the pre-commit hook stops when `bun` is older than `.bun-version`, and it ends a test run after 1200 seconds.

`tests/unit/core/reinstall-kill.test.ts` stops `init` and its rollback in the middle. By default it takes a selection of the places to stop. The test titles say how many, and a line that starts with `kill points:`, printed at the end of the run, gives the number taken out of the total, overall and per kind. After a change of `init`, the rollback, the backup or the project lock, run all of them, with nothing else running:

```bash
OMCUSTOM_KILL_ALL=1 bun test tests/unit/core/reinstall-kill.test.ts   # Takes several minutes
```

CI also takes all of them every week and on manual start (`.github/workflows/reinstall-kill-all.yml`). That run is not a required check.

### Writing Tests

When adding a feature, ask yourself:

1. **What workflow does this enable?** → Write E2E test
2. **How do modules interact?** → Write integration test
3. **What edge cases exist?** → Write unit tests

#### Process Execution in Tests

- Module mocks (`mock.module('node:child_process', …)`) can persist across test files within a single `bun test` process (depending on how modules are loaded), so they may replace `spawnSync` for unrelated tests and cause failures that appear only in the full suite.
- Prefer injecting the process runner (the injectable `spawnFn` pattern, e.g. `tests/unit/cli/update.test.ts`).
- If the code under test imports `child_process` statically and injection is not possible, a module mock is allowed only when the test captures the real module before mocking and re-registers it in `afterAll` (example: `tests/unit/core/preflight-brew.test.ts`). This pattern is only sound because EVERY such mock in the suite restores: a mock left unrestored by an earlier file would be captured as the "real" module. `tests/unit/scripts/child-process-mock-hygiene.test.ts` enforces an `afterAll` restore in every git-tracked test file that mocks `node:child_process` (it scans tracked files only, so a new file is checked once it is added to git).
- Tests that must actually execute a process call `Bun.spawnSync` rather than `child_process`.

#### Module Mocks Must Be Restored (`mock.module`)

The `child_process` rule above applies to every module mocked with bun's `mock.module(spec, …)`, not only `node:child_process`.

- `mock.restore()` does NOT undo `mock.module`. A module mock stays registered for the rest of the `bun test` process, so a later test file that imports the real module can get the mock and fail only in the full suite, depending on file order.
- Capture the real module before the first `mock.module` call and re-register it in a top-level `afterAll`:

  ```ts
  const realX = { ...(await import('../../../src/core/x.js')) };
  afterAll(() => {
    mock.module('../../../src/core/x.js', () => realX);
  });
  ```

- Restores inside `afterEach`, inline at the end of a test, or in a helper function are not recognized by the hygiene test; the re-registration must sit directly in an `afterAll` callback.
- `tests/unit/scripts/child-process-mock-hygiene.test.ts` enforces this for every spec mocked in git-tracked test files, with an empty allowlist.

---

## Adding New Components

### Adding New Agents

New agents are created and structurally validated via `mgr-creator` (R010 Protected Paths) — do not hand-write `.claude/agents/*.md` directly.

1. Create the agent definition as a single file: `.claude/agents/{name}.md` (kebab-case), with required frontmatter (`name`, `description`, `model`, `tools`) — see R006.
2. Mirror the file to `templates/.claude/agents/{name}.md` and bump the agent count in `templates/manifest.json`, `README.md`, `README_ko.md`, and `CLAUDE.md`/`templates/CLAUDE.md*` (R017 Count Sync — exhaustive grep, not file enumeration).
3. Update `.claude/skills/intent-detection/patterns/agent-triggers.yaml` if adding routing triggers.
4. **Add tests** to verify the agent is detected and works.

### Adding New Skills

1. Create directory structure: `.claude/skills/{skill-name}/SKILL.md` (kebab-case directory, `SKILL.md` required fields `name`, `description`; see R006 Skill Frontmatter for optional fields).
2. Mirror to `templates/.claude/skills/{skill-name}/SKILL.md` and bump the skill count in the same doc set as above.
3. Reference the skill from relevant agents' `skills:` frontmatter (Claude Code preloads the listed skills into the subagent; not a runtime allowlist — R006).
4. **Add tests** to verify the skill is loaded correctly.

### Editing Hooks

`.claude/hooks/hooks.json` is the source of truth for hook wiring; the `hooks` blocks in the tracked settings files (`.claude/settings.json`, `templates/.claude/settings.json`) are generated from it. After editing `hooks.json` (and its `templates/` mirror), run `bun run sync:hooks` (or `bun run build`, which ends with the same generator). Never hand-edit the settings `hooks` blocks. `bun run scripts/sync-hooks-settings.ts --check` verifies without writing (exit 1 on drift), and `--local` also regenerates `.claude/settings.local.json` if it exists. `tests/unit/core/hooks-wiring.test.ts` fails when the settings drift from `hooks.json`.

Hook commands use the anchored form `bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/<path>"`, and hook scripts that read repo files must derive the root from `${CLAUDE_PROJECT_DIR:-<script-relative fallback>}`.

---

## Code Style

- TypeScript with strict mode
- Biome for linting and formatting
- No console.log in library code (CLI output is allowed)

---

## Questions?

Open an issue or discussion on GitHub.

---

**Remember: If tests don't pass, the PR doesn't merge. This protects everyone.**
