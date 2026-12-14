/**
 * Tests for the read-only lockfile check (#2005): `checkLockfileForDir` in src/core/lockfile.ts
 * and `scripts/sync-source-lockfile.ts --check`.
 *
 * Every fail-closed cause is paired: the failing fixture exits 1 with its message, and the
 * clean fixture next to it exits 0. Fixtures are temp git repositories (the script opts into
 * `excludeGitIgnored`, which calls git). Generator/template versions come from the real package
 * root, so version-mismatch cases edit the fixture lockfile instead.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkLockfileForDir,
  describeLockfileMismatches,
  generateAndWriteLockfileForDir,
  generateLockfileForDir,
  hasSameLockfileContent,
  LOCKFILE_NAME,
  LOCKFILE_VERSION,
  type Lockfile,
  preserveGeneratedAt,
} from '../../../src/core/lockfile.js';
import { scrubProcessGitEnv } from '../../helpers/git-env.js';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SCRIPT = join(repoRoot, 'scripts', 'sync-source-lockfile.ts');

/** The options scripts/sync-source-lockfile.ts passes in both modes. */
const SOURCE_OPTIONS = { excludeGitIgnored: true, templateOwned: false } as const;

const TRACKED_KEYS = [
  '.claude/rules/MUST-safety.md',
  '.claude/skills/alpha/SKILL.md',
  'guides/intro.md',
];

function makeLockfile(overrides: Partial<Lockfile> = {}): Lockfile {
  return {
    lockfileVersion: LOCKFILE_VERSION,
    generatorVersion: '1.0.0',
    generatedAt: '2025-01-01T00:00:00.000Z',
    templateVersion: '1.0.0',
    files: {},
    ...overrides,
  };
}

describe('describeLockfileMismatches / hasSameLockfileContent', () => {
  const entry = (templateHash: string, size = 1, component = 'rules') => ({
    templateHash,
    size,
    component,
  });

  it('is empty and equal when only generatedAt differs', () => {
    const next = makeLockfile({ files: { 'a.md': entry('h1') } });
    const previous = makeLockfile({
      generatedAt: '2030-01-01T00:00:00.000Z',
      files: { 'a.md': entry('h1') },
    });

    expect(describeLockfileMismatches(next, previous)).toEqual([]);
    expect(hasSameLockfileContent(next, previous)).toBe(true);
  });

  it('reports each version field, added, removed and per-field changes', () => {
    const next = makeLockfile({
      generatorVersion: '2.0.0',
      templateVersion: '2.0.0',
      files: {
        'both-hash.md': entry('new'),
        'both-size.md': entry('h', 2),
        'both-component.md': entry('h', 1, 'guides'),
        'only-next.md': entry('h'),
      },
    });
    const previous = makeLockfile({
      files: {
        'both-hash.md': entry('old'),
        'both-size.md': entry('h', 1),
        'both-component.md': entry('h', 1, 'rules'),
        'only-previous.md': entry('h'),
      },
    });

    expect(describeLockfileMismatches(next, previous)).toEqual([
      'generatorVersion: lockfile has "1.0.0", tree generates "2.0.0"',
      'templateVersion: lockfile has "1.0.0", tree generates "2.0.0"',
      'in the tree but missing from the lockfile: only-next.md',
      'in the lockfile but not in the tree: only-previous.md',
      'changed: both-component.md (component)',
      'changed: both-hash.md (templateHash)',
      'changed: both-size.md (size)',
    ]);
    expect(hasSameLockfileContent(next, previous)).toBe(false);
  });

  it('treats a non-object lockfile entry as a change', () => {
    const next = makeLockfile({ files: { 'a.md': entry('h') } });
    const previous = makeLockfile({
      files: { 'a.md': null as unknown as ReturnType<typeof entry> },
    });

    expect(describeLockfileMismatches(next, previous)).toEqual([
      'changed: a.md (lockfile entry is not an object)',
    ]);
  });

  it('keeps preserveGeneratedAt consistent: equal content keeps the timestamp, a mismatch does not', () => {
    const previous = makeLockfile({ files: { 'a.md': entry('h1') } });
    const same = makeLockfile({ generatedAt: '2031-01-01T00:00:00.000Z', files: previous.files });
    const different = makeLockfile({
      generatedAt: '2031-01-01T00:00:00.000Z',
      files: { 'a.md': entry('h2') },
    });

    expect(preserveGeneratedAt(same, previous).generatedAt).toBe(previous.generatedAt);
    expect(preserveGeneratedAt(different, previous).generatedAt).toBe(different.generatedAt);
  });
});

describe('lockfile --check (#2005)', () => {
  let tempDir: string;
  let gitHome: string;
  let savedEnv: Map<string, string | undefined>;
  let restoreGitEnv: () => void;

  /**
   * Hermetic git: GIT_* is scrubbed and the global/system config pinned by the shared helper
   * tests/helpers/git-env.ts; HOME and XDG_CONFIG_HOME are set and restored here, because the
   * helper's restore covers GIT_* only.
   */
  function setEnv(key: string, value: string | undefined): void {
    if (!savedEnv.has(key)) {
      savedEnv.set(key, process.env[key]);
    }
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  beforeEach(async () => {
    savedEnv = new Map();
    tempDir = await mkdtemp(join(tmpdir(), 'omcustom-lockfile-check-'));
    gitHome = await mkdtemp(join(tmpdir(), 'omcustom-lockfile-check-home-'));
    restoreGitEnv = scrubProcessGitEnv({ pinConfig: true });
    setEnv('HOME', gitHome);
    setEnv('XDG_CONFIG_HOME', join(gitHome, 'xdg'));
  });

  afterEach(async () => {
    for (const [key, value] of savedEnv) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    restoreGitEnv();
    await rm(tempDir, { recursive: true, force: true });
    await rm(gitHome, { recursive: true, force: true });
  });

  function git(cwd: string, ...args: string[]): void {
    execFileSync('git', args, { cwd, env: { ...process.env }, stdio: 'pipe' });
  }

  async function put(root: string, relPath: string, content: string): Promise<void> {
    const fullPath = join(root, relPath);
    await mkdir(dirname(fullPath), { recursive: true });
    await writeFile(fullPath, content, 'utf-8');
  }

  /** A git repository with TRACKED_KEYS tracked and its lockfile freshly written. */
  async function seedRepo(root: string): Promise<void> {
    git(root, 'init', '-q');
    await put(root, '.claude/rules/MUST-safety.md', '# Safety');
    await put(root, '.claude/skills/alpha/SKILL.md', '# alpha');
    await put(root, 'guides/intro.md', '# guide');
    git(root, 'add', '.claude', 'guides');
    const result = await generateAndWriteLockfileForDir(root, SOURCE_OPTIONS);
    expect(result).toEqual({ fileCount: TRACKED_KEYS.length });
  }

  async function readLock(root: string): Promise<Lockfile> {
    return JSON.parse(await readFile(join(root, LOCKFILE_NAME), 'utf-8')) as Lockfile;
  }

  async function writeLock(root: string, lockfile: unknown): Promise<void> {
    await writeFile(join(root, LOCKFILE_NAME), JSON.stringify(lockfile, null, 2), 'utf-8');
  }

  function runCheck(
    cwd: string,
    envOverrides: NodeJS.ProcessEnv = {}
  ): { status: number | null; stdout: string; stderr: string } {
    const run = spawnSync(process.execPath, [SCRIPT, '--check'], {
      cwd,
      env: { ...process.env, ...envOverrides },
      encoding: 'utf-8',
    });
    return { status: run.status, stdout: run.stdout, stderr: run.stderr };
  }

  /** Snapshot of everything a check could write: lockfile bytes plus the working tree listing. */
  async function snapshot(root: string): Promise<{ lock: string | null; entries: string[] }> {
    const entries = (await readdir(root, { recursive: true }))
      .filter((path) => !path.startsWith('.git'))
      .sort();
    const lock = await readFile(join(root, LOCKFILE_NAME), 'utf-8').catch(() => null);
    return { lock, entries };
  }

  describe('content drift', () => {
    it('exits 0 on a clean tree', async () => {
      await seedRepo(tempDir);

      const run = runCheck(tempDir);

      expect(run.status).toBe(0);
      expect(run.stdout).toContain(`up to date (${TRACKED_KEYS.length} files)`);
      expect(run.stderr).toBe('');
    });

    it('exits 1 and lists the path when a tracked file changes without a rebuild; a rebuild fixes it', async () => {
      await seedRepo(tempDir);
      await put(tempDir, '.claude/skills/alpha/SKILL.md', '# alpha edited');

      const drifted = runCheck(tempDir);

      expect(drifted.status).toBe(1);
      expect(drifted.stderr).toContain('out of date');
      expect(drifted.stderr).toContain(
        'changed: .claude/skills/alpha/SKILL.md (templateHash, size)'
      );
      expect(drifted.stderr).toContain('bun run build');

      await generateAndWriteLockfileForDir(tempDir, SOURCE_OPTIONS);
      expect(runCheck(tempDir).status).toBe(0);
    });

    it('detects a size-only mismatch in the lockfile entry', async () => {
      await seedRepo(tempDir);
      const lock = await readLock(tempDir);
      lock.files['guides/intro.md'].size += 1;
      await writeLock(tempDir, lock);

      const run = runCheck(tempDir);

      expect(run.status).toBe(1);
      expect(run.stderr).toContain('changed: guides/intro.md (size)');
    });

    it('detects a component-only mismatch in the lockfile entry', async () => {
      await seedRepo(tempDir);
      const lock = await readLock(tempDir);
      lock.files['guides/intro.md'].component = 'rules';
      await writeLock(tempDir, lock);

      const run = runCheck(tempDir);

      expect(run.status).toBe(1);
      expect(run.stderr).toContain('changed: guides/intro.md (component)');
    });

    for (const field of ['generatorVersion', 'templateVersion'] as const) {
      it(`detects a ${field} mismatch (version comes from the package root, the fixture lockfile is edited)`, async () => {
        await seedRepo(tempDir);
        const lock = await readLock(tempDir);
        const generated = await generateLockfileForDir(tempDir, SOURCE_OPTIONS);
        expect(lock[field]).toBe(generated[field]);
        lock[field] = '0.0.0-stale';
        await writeLock(tempDir, lock);

        const run = runCheck(tempDir);

        expect(run.status).toBe(1);
        expect(run.stderr).toContain(`${field}: lockfile has "0.0.0-stale"`);
      });
    }

    it('detects a git-visible file the lockfile does not record, and a recorded file that is gone', async () => {
      await seedRepo(tempDir);
      await put(tempDir, 'guides/new.md', '# new');
      await rm(join(tempDir, '.claude/rules/MUST-safety.md'));

      const run = runCheck(tempDir);

      expect(run.status).toBe(1);
      expect(run.stderr).toContain('in the tree but missing from the lockfile: guides/new.md');
      expect(run.stderr).toContain(
        'in the lockfile but not in the tree: .claude/rules/MUST-safety.md'
      );
    });

    it('does not count a git-ignored file as drift', async () => {
      await seedRepo(tempDir);
      await put(tempDir, '.gitignore', 'guides/local/\n');
      await put(tempDir, 'guides/local/notes.md', '# local');

      expect(runCheck(tempDir).status).toBe(0);
    });

    it('reports at most 50 differences and counts the rest', async () => {
      await seedRepo(tempDir);
      for (let index = 0; index < 52; index += 1) {
        await put(tempDir, `guides/extra-${String(index).padStart(2, '0')}.md`, `# ${index}`);
      }

      const result = await checkLockfileForDir(tempDir, SOURCE_OPTIONS);

      expect(result.ok).toBe(false);
      expect(result.problems[0]).toContain('52 differences');
      expect(result.problems.filter((line) => line.startsWith('  in the tree'))).toHaveLength(50);
      expect(result.problems.at(-1)).toBe('  ...and 2 more');
    });
  });

  describe('fail closed', () => {
    it('lockfile missing: exits 1 (clean fixture passes)', async () => {
      await seedRepo(tempDir);
      expect(runCheck(tempDir).status).toBe(0);
      await rm(join(tempDir, LOCKFILE_NAME));

      const run = runCheck(tempDir);

      expect(run.status).toBe(1);
      expect(run.stderr).toContain(`${LOCKFILE_NAME} is missing`);
    });

    it('lockfile unreadable (a directory): exits 1 (clean fixture passes)', async () => {
      await seedRepo(tempDir);
      expect(runCheck(tempDir).status).toBe(0);
      await rm(join(tempDir, LOCKFILE_NAME));
      await mkdir(join(tempDir, LOCKFILE_NAME));

      const run = runCheck(tempDir);

      expect(run.status).toBe(1);
      expect(run.stderr).toContain(`${LOCKFILE_NAME} cannot be read`);
    });

    it('lockfile unparsable: exits 1 (clean fixture passes)', async () => {
      await seedRepo(tempDir);
      expect(runCheck(tempDir).status).toBe(0);
      await writeFile(join(tempDir, LOCKFILE_NAME), '{ "lockfileVersion": 1, ', 'utf-8');

      const run = runCheck(tempDir);

      expect(run.status).toBe(1);
      expect(run.stderr).toContain('is not valid JSON');
    });

    it('wrong lockfileVersion: exits 1 (clean fixture passes)', async () => {
      await seedRepo(tempDir);
      expect(runCheck(tempDir).status).toBe(0);
      const lock = await readLock(tempDir);
      await writeLock(tempDir, { ...lock, lockfileVersion: 2 });

      const run = runCheck(tempDir);

      expect(run.status).toBe(1);
      expect(run.stderr).toContain('has lockfileVersion 2, expected 1');
    });

    it('JSON that is not an object: exits 1 with the version message (clean fixture passes)', async () => {
      await seedRepo(tempDir);
      expect(runCheck(tempDir).status).toBe(0);
      await writeFile(join(tempDir, LOCKFILE_NAME), 'null', 'utf-8');

      const run = runCheck(tempDir);

      expect(run.status).toBe(1);
      expect(run.stderr).toContain('has lockfileVersion undefined, expected 1');
    });

    for (const [label, files] of [
      ['absent', undefined],
      ['null', null],
      ['an array', []],
    ] as const) {
      it(`no files object (${label}): exits 1 (clean fixture passes)`, async () => {
        await seedRepo(tempDir);
        expect(runCheck(tempDir).status).toBe(0);
        const lock = await readLock(tempDir);
        await writeLock(tempDir, { ...lock, files });

        const run = runCheck(tempDir);

        expect(run.status).toBe(1);
        expect(run.stderr).toContain('has no `files` object');
      });
    }

    it('not a git checkout: exits 1 and says why (clean fixture passes)', async () => {
      await seedRepo(tempDir);
      expect(runCheck(tempDir).status).toBe(0);
      await rm(join(tempDir, '.git'), { recursive: true, force: true });

      const run = runCheck(tempDir);

      expect(run.status).toBe(1);
      expect(run.stderr).toContain('cannot generate the lockfile from the tree');
      expect(run.stderr).toContain('build from a git checkout');
    });

    it('git not on PATH: exits 1 and says why (clean fixture passes)', async () => {
      await seedRepo(tempDir);
      expect(runCheck(tempDir).status).toBe(0);
      // An empty directory as PATH: the script is started by absolute bun path, so only git disappears.
      const emptyPath = join(gitHome, 'empty-path');
      await mkdir(emptyPath);

      const run = runCheck(tempDir, { PATH: emptyPath });

      expect(run.status).toBe(1);
      expect(run.stderr).toContain('cannot generate the lockfile from the tree');
      expect(run.stderr).toContain('git rev-parse failed');
    });

    it('not at the git work tree root: exits 1 (the root passes)', async () => {
      await seedRepo(tempDir);
      const sub = join(tempDir, 'sub');
      await mkdir(sub);
      await put(sub, '.claude/rules/MUST-safety.md', '# Safety');
      git(tempDir, 'add', 'sub');
      await generateAndWriteLockfileForDir(tempDir, SOURCE_OPTIONS);
      expect(runCheck(tempDir).status).toBe(0);
      await writeFile(join(sub, LOCKFILE_NAME), await readFile(join(tempDir, LOCKFILE_NAME)));

      const run = runCheck(sub);

      expect(run.status).toBe(1);
      expect(run.stderr).toContain('is not the root of its git work tree');
    });

    it('zero generated entries: exits 1 even when the lockfile is also empty (a populated tree passes)', async () => {
      await seedRepo(tempDir);
      expect(runCheck(tempDir).status).toBe(0);
      await rm(join(tempDir, '.claude'), { recursive: true });
      await rm(join(tempDir, 'guides'), { recursive: true });
      git(tempDir, 'add', '-A');
      const lock = await readLock(tempDir);
      await writeLock(tempDir, { ...lock, files: {} });

      const run = runCheck(tempDir);

      expect(run.status).toBe(1);
      expect(run.stderr).toContain('0 entries');
    });
  });

  describe('read-only', () => {
    it('writes nothing on a clean tree', async () => {
      await seedRepo(tempDir);
      const before = await snapshot(tempDir);
      const mtimeBefore = (await stat(join(tempDir, LOCKFILE_NAME))).mtimeMs;

      expect(runCheck(tempDir).status).toBe(0);

      expect(await snapshot(tempDir)).toEqual(before);
      expect((await stat(join(tempDir, LOCKFILE_NAME))).mtimeMs).toBe(mtimeBefore);
    });

    it('writes nothing on drift', async () => {
      await seedRepo(tempDir);
      await put(tempDir, 'guides/intro.md', '# changed');
      const before = await snapshot(tempDir);

      expect(runCheck(tempDir).status).toBe(1);

      expect(await snapshot(tempDir)).toEqual(before);
    });

    it('does not create a missing lockfile', async () => {
      await seedRepo(tempDir);
      await rm(join(tempDir, LOCKFILE_NAME));
      const before = await snapshot(tempDir);

      expect(runCheck(tempDir).status).toBe(1);

      expect(await snapshot(tempDir)).toEqual(before);
      expect(before.lock).toBeNull();
    });

    it('generateLockfileForDir never writes the lockfile', async () => {
      await seedRepo(tempDir);
      await rm(join(tempDir, LOCKFILE_NAME));

      const generated = await generateLockfileForDir(tempDir, SOURCE_OPTIONS);

      expect(Object.keys(generated.files)).toEqual(TRACKED_KEYS);
      expect((await snapshot(tempDir)).lock).toBeNull();
    });
  });

  describe('format-only drift', () => {
    it('is a note, not a failure: content equal but different bytes', async () => {
      await seedRepo(tempDir);
      const clean = await checkLockfileForDir(tempDir, SOURCE_OPTIONS);
      expect(clean).toEqual({ ok: true, problems: [], notes: [], fileCount: TRACKED_KEYS.length });
      const text = await readFile(join(tempDir, LOCKFILE_NAME), 'utf-8');
      await writeFile(join(tempDir, LOCKFILE_NAME), `${text}\n`, 'utf-8');

      const result = await checkLockfileForDir(tempDir, SOURCE_OPTIONS);
      const run = runCheck(tempDir);

      expect(result.ok).toBe(true);
      expect(result.problems).toEqual([]);
      expect(result.notes).toHaveLength(1);
      expect(result.notes[0]).toContain('format-only drift');
      expect(run.status).toBe(0);
      expect(run.stdout).toContain('note: format-only drift');
    });

    it('a non-ISO generatedAt with equal content exits 0 and prints the format-only note', async () => {
      await seedRepo(tempDir);
      expect(runCheck(tempDir).status).toBe(0);
      const lock = await readLock(tempDir);
      await writeLock(tempDir, { ...lock, generatedAt: 'last tuesday' });

      const run = runCheck(tempDir);

      expect(run.status).toBe(0);
      expect(run.stdout).toContain('note: format-only drift');
      expect(run.stdout).toContain(`up to date (${TRACKED_KEYS.length} files)`);
      expect(run.stderr).toBe('');
    });

    it('ignores a different generatedAt (the one field a rebuild preserves)', async () => {
      await seedRepo(tempDir);
      const lock = await readLock(tempDir);
      await writeLock(tempDir, { ...lock, generatedAt: '2001-02-03T04:05:06.000Z' });

      const result = await checkLockfileForDir(tempDir, SOURCE_OPTIONS);

      expect(result).toEqual({ ok: true, problems: [], notes: [], fileCount: TRACKED_KEYS.length });
    });
  });

  // The script cases above run in a child process, which the coverage gate does not see; these
  // call checkLockfileForDir in-process with the same fixtures, one per fail-closed cause.
  describe('checkLockfileForDir (in-process)', () => {
    const problemsOf = async (root: string): Promise<string[]> =>
      (await checkLockfileForDir(root, SOURCE_OPTIONS)).problems;

    it('passes on a clean fixture', async () => {
      await seedRepo(tempDir);

      expect(await checkLockfileForDir(tempDir, SOURCE_OPTIONS)).toEqual({
        ok: true,
        problems: [],
        notes: [],
        fileCount: TRACKED_KEYS.length,
      });
    });

    it('fails on a missing lockfile', async () => {
      await seedRepo(tempDir);
      await rm(join(tempDir, LOCKFILE_NAME));

      expect(await problemsOf(tempDir)).toEqual([expect.stringContaining('is missing')]);
    });

    it('fails on an unreadable lockfile', async () => {
      await seedRepo(tempDir);
      await rm(join(tempDir, LOCKFILE_NAME));
      await mkdir(join(tempDir, LOCKFILE_NAME));

      expect(await problemsOf(tempDir)).toEqual([expect.stringContaining('cannot be read')]);
    });

    it('fails on an unparsable lockfile', async () => {
      await seedRepo(tempDir);
      await writeFile(join(tempDir, LOCKFILE_NAME), 'not json', 'utf-8');

      expect(await problemsOf(tempDir)).toEqual([expect.stringContaining('is not valid JSON')]);
    });

    it('fails on a wrong lockfileVersion and on JSON that is not an object', async () => {
      await seedRepo(tempDir);
      await writeLock(tempDir, { ...(await readLock(tempDir)), lockfileVersion: 2 });
      expect(await problemsOf(tempDir)).toEqual([
        expect.stringContaining('has lockfileVersion 2, expected 1'),
      ]);

      await writeFile(join(tempDir, LOCKFILE_NAME), '"text"', 'utf-8');
      expect(await problemsOf(tempDir)).toEqual([
        expect.stringContaining('has lockfileVersion undefined'),
      ]);
    });

    it('fails when there is no files object', async () => {
      await seedRepo(tempDir);
      const lock = await readLock(tempDir);

      for (const files of [undefined, null, []]) {
        await writeLock(tempDir, { ...lock, files });
        expect(await problemsOf(tempDir)).toEqual([expect.stringContaining('no `files` object')]);
      }
    });

    it('fails without a git checkout, reporting the generation failure and nothing else', async () => {
      await seedRepo(tempDir);
      await rm(join(tempDir, '.git'), { recursive: true, force: true });

      const result = await checkLockfileForDir(tempDir, SOURCE_OPTIONS);

      expect(result.ok).toBe(false);
      expect(result.fileCount).toBe(0);
      expect(result.problems).toEqual([
        expect.stringContaining('cannot generate the lockfile from the tree'),
      ]);
    });

    it('reports both causes when the lockfile is missing and git is unavailable', async () => {
      await seedRepo(tempDir);
      await rm(join(tempDir, LOCKFILE_NAME));
      await rm(join(tempDir, '.git'), { recursive: true, force: true });

      expect(await problemsOf(tempDir)).toEqual([
        expect.stringContaining('cannot generate'),
        expect.stringContaining('is missing'),
      ]);
    });

    it('fails on zero generated entries even when the lockfile has none either', async () => {
      git(tempDir, 'init', '-q');
      await writeLock(tempDir, makeLockfile());

      const result = await checkLockfileForDir(tempDir, SOURCE_OPTIONS);

      expect(result.ok).toBe(false);
      expect(result.fileCount).toBe(0);
      expect(result.problems.some((line) => line.includes('0 entries'))).toBe(true);
    });

    it('fails on content drift and lists the changed path', async () => {
      await seedRepo(tempDir);
      await put(tempDir, 'guides/intro.md', '# changed');

      const problems = await problemsOf(tempDir);

      expect(problems[0]).toContain('1 difference)');
      expect(problems).toContain('  changed: guides/intro.md (templateHash, size)');
    });
  });
});
