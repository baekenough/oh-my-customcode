import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { gitChildEnv } from '../src/core/git-env.js';
import { checkLockfileForDir, generateAndWriteLockfileForDir } from '../src/core/lockfile.js';
import { withProjectLock } from '../src/core/project-lock.js';
import { ReplaceGuard, RunBackup } from '../src/core/replace-guard.js';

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

/** Whether git has exactly `content` at `path`, in HEAD or in the index. */
function isInGit(root: string, path: string, content: Buffer): boolean {
  return ['HEAD', ''].some((revision) => {
    try {
      const blob = execFileSync('git', ['cat-file', 'blob', `${revision}:./${path}`], {
        cwd: root,
        env: gitChildEnv(),
        stdio: ['ignore', 'pipe', 'ignore'],
        maxBuffer: 256 * 1024 * 1024,
      });
      return blob.equals(content);
    } catch {
      return false; // git does not have it there: the copy stays
    }
  });
}

const root = process.cwd();
// The guard the lockfile's writer would make for itself, made here to learn where the old file went
const guard = new ReplaceGuard(root, new RunBackup(root, '.omcustom-backup-', 'retired'));

/** Write the lockfile; the copy of the old one stays only when git does not hold its content. */
async function rebuild(): Promise<{ fileCount: number; warning?: string }> {
  const written = await generateAndWriteLockfileForDir(root, { ...options, guard });
  if (written.warning) return written;
  // The writer leaves this to the owner of the guard: throws when somebody wrote into the old file
  guard.tellCaller();
  for (const { path, place } of guard.keptOriginals) {
    if (isInGit(root, path, await readFile(place))) await guard.backup.drop(place, true);
  }
  return written;
}

// The plain lock errors: the translated ones need a package, see `source-lockfile-imports.test.ts`
const result = await withProjectLock(root, 'sync-source-lockfile', rebuild).catch(
  (err: unknown) => ({
    fileCount: 0,
    warning: err instanceof Error ? err.message : String(err),
  })
);

if (result.warning) {
  console.error(`sync-source-lockfile: ${result.warning}`);
  process.exit(1);
}

console.log(`sync-source-lockfile: wrote .omcustom.lock.json (${result.fileCount} files)`);
