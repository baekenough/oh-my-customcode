import { checkLockfileForDir, generateAndWriteLockfileForDir } from '../src/core/lockfile.js';
import { withProjectLock } from '../src/core/project-lock.js';

// Source repo only: the tracked lockfile must be reproducible from a fresh clone, so files
// that git ignores (e.g. the installed `.claude/contexts/`) must not be recorded (#1819).
// It describes the repository's own `.claude/` and `guides/`, not an installation, so it opts
// out of the template-owned filter that installed projects use by default (#1935).
// The installer and updater call this without these options and stay git-independent.
const options = { excludeGitIgnored: true, templateOwned: false };

// `--check` (#2005): regenerate in memory with the same options and compare with the tracked
// lockfile, ignoring `generatedAt`; write nothing. Exit 0 only when the content is equal, exit 1
// on drift and on every cause that prevents a trustworthy comparison (missing, unparsable or
// wrong-format lockfile, git failure, not at the git work tree root, zero generated entries).
if (process.argv.slice(2).includes('--check')) {
  const check = await checkLockfileForDir(process.cwd(), options);
  for (const note of check.notes) {
    console.log(`sync-source-lockfile: note: ${note}`);
  }
  if (!check.ok) {
    for (const problem of check.problems) {
      console.error(`sync-source-lockfile: ${problem}`);
    }
    process.exit(1);
  }
  console.log(`sync-source-lockfile: .omcustom.lock.json is up to date (${check.fileCount} files)`);
  process.exit(0);
}

// The plain lock errors: the translated ones need a package, see `source-lockfile-imports.test.ts`
const result = await withProjectLock(process.cwd(), 'sync-source-lockfile', () =>
  generateAndWriteLockfileForDir(process.cwd(), options)
).catch((err: unknown) => ({
  fileCount: 0,
  warning: err instanceof Error ? err.message : String(err),
}));

if (result.warning) {
  console.error(`sync-source-lockfile: ${result.warning}`);
  process.exit(1);
}

console.log(`sync-source-lockfile: wrote .omcustom.lock.json (${result.fileCount} files)`);
