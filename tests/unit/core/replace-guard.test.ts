/**
 * The guard that writes files into a project (#2128), step by step: what it saves, what it refuses,
 * and what is left when a step fails. The last block keeps other code from writing around it.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fsPromises from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { outsideFolderReason } from '../../../src/core/project-path.js';
import {
  type GuardOptions,
  ReplaceGuard,
  RunBackup,
  retiredBackupPath,
} from '../../../src/core/replace-guard.js';
import { filesBelow, put } from '../../helpers/loss-lab.js';

const { chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink } = fsPromises;
const asRoot = process.getuid?.() === 0;

let project: string;
let source: string;
const spies: { mockRestore: () => void }[] = [];

beforeEach(async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-guard-')));
  project = join(root, 'project');
  source = join(root, 'source.md');
  await mkdir(project);
  await put(root, 'source.md', 'NEW');
});
afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  await rm(join(project, '..'), { recursive: true, force: true });
});

const text = (path: string): Promise<string> => readFile(join(project, path), 'utf-8');
const backup = (): RunBackup => new RunBackup(project, '.omcustom-backup-', 'retired');
const guard = (isShipped?: (path: string, bytes: Buffer) => boolean): ReplaceGuard =>
  new ReplaceGuard(project, backup(), { isShipped });
/** Everything in the project except the backup folders */
const projectFiles = async (): Promise<string[]> =>
  (await filesBelow(project)).filter((path) => !path.startsWith('.omcustom-backup-'));
const backupFiles = async (): Promise<string[]> =>
  (await filesBelow(project)).filter((path) => path.startsWith('.omcustom-backup-'));

const failure = (code: string): Error => Object.assign(new Error(`${code}: simulated`), { code });

describe('a replaced file', () => {
  it('is saved, read back and named, and only then replaced', async () => {
    await put(project, '.claude/a.md', 'MINE');
    await chmod(join(project, '.claude/a.md'), 0o600);
    const g = guard();

    await g.copyFile(source, join(project, '.claude/a.md'));

    expect(await text('.claude/a.md')).toBe('NEW');
    const saved = join(g.backup.dir, 'claude/a.md');
    expect(await readFile(saved, 'utf-8')).toBe('MINE');
    expect((await stat(saved)).mode & 0o777).toBe(0o600);
    expect(g.replaced).toEqual({
      folder: g.backup.dir,
      files: [{ path: '.claude/a.md', backup: 'claude/a.md' }],
      links: [],
    });
    expect(await projectFiles()).toEqual(['.claude/a.md']);
  });

  it('leaves no folder when the content is the same, new or proven shipped', async () => {
    await put(project, 'same.md', 'NEW');
    await put(project, 'shipped.md', 'OLD');
    const g = guard((path, bytes) => path === 'shipped.md' && bytes.equals(Buffer.from('OLD')));

    for (const name of ['same.md', 'shipped.md', 'new/deep.md']) {
      await g.copyFile(source, join(project, name));
    }

    expect(g.replaced).toBeUndefined();
    expect(await projectFiles()).toEqual(['new/deep.md', 'same.md', 'shipped.md']);
    expect(await readdir(project)).not.toContainEqual(expect.stringMatching(/backup/));
  });

  it('the originals for the sweep are without a late edit, and change by place', async () => {
    await put(project, 'a.md', 'MINE');
    await put(project, 'late.md', 'MINE');
    const g = guard();
    for (const name of ['a.md', 'a.md', 'late.md']) {
      await g.writeText(join(project, name), `NEW ${g.keptOriginals.length}`);
    }
    const [first, second, late] = g.keptOriginals.map(({ place }) => place);
    g.recordLateEdit('late.md', { kept: late ?? '', editedMeanwhile: true } as never);

    expect(g.keptOriginals.map(({ place }) => place)).toEqual([first, second]);
    g.originalMoved(first ?? '', null);
    g.originalMoved(second ?? '', `${second}.aside`);
    g.originalMoved(join(project, 'no such'), null);
    expect(g.keptOriginals).toEqual([{ path: 'a.md', place: `${second}.aside` }]);
    expect(g.replaced?.files.map(({ path }) => path)).toEqual(['a.md', 'late.md']);
    expect(g.replaced?.edited).toHaveLength(1);
  });

  it('a file that the run writes twice keeps both originals, the one of the user first', async () => {
    await put(project, 'a.md', 'MINE');
    const g = guard();

    await g.writeText(join(project, 'a.md'), 'FIRST');
    await g.writeText(join(project, 'a.md'), 'SECOND');

    expect(await text('a.md')).toBe('SECOND');
    const kept = (g.replaced?.files ?? []).map(({ backup: stored }) =>
      readFile(join(g.backup.dir, stored), 'utf-8')
    );
    expect(await Promise.all(kept)).toEqual(['MINE', 'FIRST']);
    expect(await backupFiles()).toHaveLength(2);
  });

  it('two files that want one backup name both get one, and both are named', async () => {
    const names = ['CLAUDE.md', 'CLAUDE.md.backup', 'CLAUDE.md.backup-1'].map((n) => `x/${n}`);
    for (const name of names) await put(project, name, `mine: ${name}`);
    const g = guard();

    for (const name of names) await g.copyFile(source, join(project, name));

    const files = g.replaced?.files ?? [];
    expect(files.map(({ path }) => path)).toEqual(names);
    expect(new Set(files.map((file) => file.backup)).size).toBe(3);
    for (const { path, backup: stored } of files) {
      expect(await readFile(join(g.backup.dir, stored), 'utf-8')).toBe(`mine: ${path}`);
      expect(stored).not.toMatch(/\/CLAUDE\.md$/);
    }
  });

  it('gets the executable bits of the new one, also when only they differ', async () => {
    await chmod(source, 0o755);
    await put(project, 'a.sh', 'MINE');
    await put(project, 'b.sh', 'NEW');
    const g = guard();
    for (const name of ['a.sh', 'b.sh']) await g.copyFile(source, join(project, name));
    for (const name of ['a.sh', 'b.sh']) {
      expect((await stat(join(project, name))).mode & 0o777).toBe(0o755);
    }
  });
});

it('a private file stays private while it is being merged', async () => {
  await put(project, 'a.md', 'MINE');
  await chmod(join(project, 'a.md'), 0o600);
  const writeSpy = spyOn(fsPromises, 'writeFile');
  spies.push(writeSpy);

  await guard().writeText(join(project, 'a.md'), 'MINE and NEW');

  expect(writeSpy.mock.calls.map((call: unknown[]) => call[2])).toEqual([
    { flag: 'wx', mode: 0o600 },
  ]);
  expect((await stat(join(project, 'a.md'))).mode & 0o777).toBe(0o600);
});

describe('a step that fails leaves the old file, no copy and no claim', () => {
  const realWriteFile = fsPromises.writeFile;
  const realRename = fsPromises.rename;
  const realReadFile = fsPromises.readFile;

  async function expectUntouched(g: ReplaceGuard, reason: string | RegExp): Promise<void> {
    await expect(g.copyFile(source, join(project, 'a.md'))).rejects.toThrow(reason);
    expect(await text('a.md')).toBe('MINE');
    expect(g.replaced).toBeUndefined();
    expect(await filesBelow(project)).toEqual(['a.md']);
    expect(await readdir(project)).toEqual(['a.md']);
  }

  /** The original gets no second name, so that a copy is made first */
  const noLinks = (): void => {
    spies.push(spyOn(fsPromises, 'link').mockRejectedValue(failure('ENOTSUP')));
  };

  it('the original gets no second name in the backup', async () => {
    await put(project, 'a.md', 'MINE');
    spies.push(spyOn(fsPromises, 'link').mockRejectedValue(failure('ENOSPC')));
    await expectUntouched(
      guard(),
      'a.md: it may hold your edits and could not be backed up (ENOSPC'
    );
  });

  it('the copy cannot be written', async () => {
    await put(project, 'a.md', 'MINE');
    noLinks();
    spies.push(
      spyOn(fsPromises, 'writeFile').mockImplementation((async (
        path: string,
        ...rest: [string | Buffer]
      ) => {
        if (!String(path).includes('-backup-')) return realWriteFile(path, ...rest);
        await realWriteFile(path, 'MI');
        throw failure('ENOSPC');
      }) as typeof realWriteFile)
    );
    await expectUntouched(
      guard(),
      'a.md: it may hold your edits and could not be backed up (ENOSPC'
    );
  });

  it('the copy does not read back as the original', async () => {
    await put(project, 'a.md', 'MINE');
    noLinks();
    spies.push(
      spyOn(fsPromises, 'writeFile').mockImplementation((async (
        path: string,
        content: string | Buffer,
        options?: Parameters<typeof realWriteFile>[2]
      ) =>
        realWriteFile(
          path,
          String(path).includes('-backup-') ? 'MI' : content,
          options
        )) as typeof realWriteFile)
    );
    await expectUntouched(guard(), 'the backup copy does not match the original');
  });

  it('the new file is cut short by a full disk', async () => {
    await put(project, 'a.md', 'MINE');
    spies.push(
      spyOn(fsPromises, 'writeFile').mockImplementation((async (
        path: string,
        content: string | Buffer,
        options?: Parameters<typeof realWriteFile>[2]
      ) => {
        if (!String(path).endsWith('.tmp')) return realWriteFile(path, content, options);
        await realWriteFile(path, 'N');
        throw failure('ENOSPC');
      }) as typeof realWriteFile)
    );
    await expectUntouched(guard(), 'ENOSPC');
  });

  it('the rename fails', async () => {
    await put(project, 'a.md', 'MINE');
    spies.push(
      spyOn(fsPromises, 'rename').mockImplementation((async (from: string, to: string) => {
        if (to === join(project, 'a.md')) throw failure('EPERM');
        return realRename(from, to);
      }) as typeof realRename)
    );
    await expectUntouched(guard(), 'EPERM');
  });

  it('the file changes while it is being replaced', async () => {
    await put(project, 'a.md', 'MINE');
    let changed = false;
    spies.push(
      spyOn(fsPromises, 'readFile').mockImplementation((async (
        path: string,
        ...rest: [BufferEncoding]
      ) => {
        // Looked at in the backup, right before the new file takes over
        if (String(path).includes('-backup-') && !changed) {
          changed = true;
          await put(project, 'a.md', 'MINE, edited meanwhile');
        }
        return realReadFile(path, ...rest);
      }) as typeof realReadFile)
    );
    const g = guard();
    await expect(g.copyFile(source, join(project, 'a.md'))).rejects.toThrow('it changed');
    expect(await text('a.md')).toBe('MINE, edited meanwhile');
    expect(g.replaced).toBeUndefined();
  });

  it.skipIf(asRoot)('the file is read-only', async () => {
    await put(project, 'a.md', 'MINE');
    await chmod(join(project, 'a.md'), 0o444);
    await expectUntouched(guard(), 'it is read-only');
  });

  it('something else than a file is there', async () => {
    await mkdir(join(project, 'a.md'));
    await expect(guard().copyFile(source, join(project, 'a.md'))).rejects.toThrow(
      'it is not a regular file'
    );
  });

  it('the other files of a folder are written, and the error names the ones that are not', async () => {
    const from = join(project, '..', 'tree');
    for (let n = 0; n < 9; n++) await put(from, `f${n}.md`, 'NEW');
    for (let n = 0; n < 7; n++) await mkdir(join(project, 'tree', `f${n}.md`), { recursive: true });

    await expect(guard().copyTree(from, join(project, 'tree'))).rejects.toThrow(
      /^tree\/f0\.md: .*; tree\/f4\.md: [^;]*; and 2 more$/
    );
    expect(await text('tree/f8.md')).toBe('NEW');
  });
});

describe('links', () => {
  it('writes nothing below a link that leads outside, and says which one it is', async () => {
    const outside = join(project, '..', 'outside');
    await mkdir(outside);
    await symlink(outside, join(project, 'guides'));

    const g = guard();
    await expect(g.copyFile(source, join(project, 'guides/new/a.md'))).rejects.toThrow(
      `guides/new/a.md: guides is a link to ${outside}, outside the project, and nothing is written there. Replace the link with a folder`
    );
    await expect(g.copyTree(project, join(project, 'guides/x'))).rejects.toThrow(
      'guides is a link'
    );

    expect(await readdir(outside)).toEqual([]);
    expect(await outsideFolderReason(project, join(project, 'a/b'))).toBeNull();
    expect(await outsideFolderReason(project, outside)).toBe('it is outside the project');
  });

  it('a linked project folder itself is fine', async () => {
    const link = join(project, '..', 'link');
    await symlink(project, link);
    await put(project, 'a.md', 'MINE');
    const g = new ReplaceGuard(link, new RunBackup(link, '.omcustom-backup-'));
    await g.copyFile(source, join(link, 'a.md'));
    expect(await text('a.md')).toBe('NEW');
    expect(g.replaced?.files).toHaveLength(1);
  });

  it('writes through a linked folder inside the project, also when the project is reached by a link', async () => {
    const link = join(project, '..', 'link');
    await symlink(project, link);
    for (const root of [project, link]) {
      await put(project, 'tools/x/a.md', 'MINE');
      await rm(join(project, 'x'), { force: true });
      // An absolute link, by the real path or by the other name of the project
      await symlink(join(root === project ? link : project, 'tools/x'), join(project, 'x'));
      const g = new ReplaceGuard(root, new RunBackup(root, '.omcustom-backup-'));

      await g.copyFile(source, join(root, 'x/a.md'));
      await g.copyFile(source, join(root, 'x/new/b.md'));

      expect((await lstat(join(project, 'x'))).isSymbolicLink()).toBe(true);
      expect(await text('tools/x/a.md')).toBe('NEW');
      expect(await text('tools/x/new/b.md')).toBe('NEW');
      expect(g.replaced?.files).toEqual([{ path: 'x/a.md', backup: 'x/a.md' }]);
      expect(await readFile(join(g.backup.dir, 'x/a.md'), 'utf-8')).toBe('MINE');
    }
  });

  it('a file that two paths lead to is written by the first one, and the second one fails', async () => {
    await put(project, 'a/f.md', 'MINE');
    await symlink('a', join(project, 'b'));
    const g = guard();
    await g.writeText(join(project, 'b/f.md'), 'FIRST');
    await expect(g.writeText(join(project, 'a/f.md'), 'SECOND')).rejects.toThrow(
      'a/f.md: it is one file with b/f.md'
    );
    // The path that has the file can write it again
    expect(await text('a/f.md')).toBe('FIRST');
    await g.writeText(join(project, 'b/f.md'), 'THIRD');
    expect(await text('a/f.md')).toBe('THIRD');
    expect(g.replaced?.files.map(({ path }) => path)).toEqual(['b/f.md', 'b/f.md']);
    expect(await readFile(join(g.backup.dir, 'b/f.md'), 'utf-8')).toBe('MINE');
  });

  it('a relative link of the source is copied as it is, or as the place it leads to', async () => {
    const from = join(project, '..', 'tree');
    await mkdir(from);
    await symlink('../b.md', join(from, 'a.md'));
    await guard().copyTree(from, join(project, 'as-is'));
    await guard().copyTree(from, join(project, 'absolute'), { absoluteLinks: true });
    expect(await fsPromises.readlink(join(project, 'as-is/a.md'))).toBe('../b.md');
    expect(await fsPromises.readlink(join(project, 'absolute/a.md'))).toBe(
      join(project, '..', 'b.md')
    );
  });

  it('a folder whose name only starts like the project is outside', async () => {
    const other = `${project}-other`;
    await mkdir(other);
    await symlink(other, join(project, 'x'));
    await expect(guard().copyFile(source, join(project, 'x/a.md'))).rejects.toThrow(
      'outside the project'
    );
    expect(await readdir(other)).toEqual([]);
  });

  it('refuses a broken link on the way', async () => {
    await symlink(join(project, 'nowhere'), join(project, 'x'));
    await expect(guard().copyFile(source, join(project, 'x/a.md'))).rejects.toThrow(
      'x is a broken link to'
    );
    expect(await readdir(project)).toEqual(['x']);
  });

  it('copies a link of the source as a link, and saves the file it takes the place of', async () => {
    const from = join(project, '..', 'tree');
    await mkdir(from);
    await symlink('b.md', join(from, 'a.md'));
    await put(project, 'tree/a.md', 'MINE');
    const g = guard();
    await g.copyTree(from, join(project, 'tree'));
    expect((await lstat(join(project, 'tree/a.md'))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(g.backup.dir, 'tree/a.md'), 'utf-8')).toBe('MINE');

    // The same link again: nothing to do
    const again = guard();
    await again.copyTree(from, join(project, 'tree'));
    expect(again.replaced).toBeUndefined();
  });
});

describe('the backup folder', () => {
  it('runs with one time stamp get folders of their own, also at the same moment', async () => {
    const clock = spyOn(Date.prototype, 'toISOString').mockReturnValue('2026-01-02T03:04:05.678Z');
    spies.push(clock);
    const runs = Array.from({ length: 5 }, backup);

    const roots = await Promise.all(runs.map((run) => run.claim()));

    expect(new Set(roots).size).toBe(5);
    expect(roots.filter((root) => root.endsWith('678Z'))).toHaveLength(1);
    for (const root of roots) expect(root).toMatch(/\/\.omcustom-backup-[^/]+$/);
    // The same run asks again
    expect(await runs[0]?.claim()).toBe(roots[0]);
  });

  it('works for a folder that is not the current project', async () => {
    const other = join(project, '..', 'other');
    await put(other, '.claude/a.md', 'THEIRS');
    const g = new ReplaceGuard(other, new RunBackup(other, '.claude-backup-'));
    await g.copyFile(source, join(other, '.claude/a.md'));
    expect(g.replaced?.folder.startsWith(join(other, '.claude-backup-'))).toBe(true);
    expect(await readFile(join(g.backup.dir, 'claude/a.md'), 'utf-8')).toBe('THEIRS');
  });

  it.each([
    ['.claude\\CLAUDE.md', 'claude/CLAUDE.md.backup'],
    ['guides\\sub\\AGENTS.md', 'guides/sub/AGENTS.md.backup'],
    ['guides/sub/claude.local.md', 'guides/sub/claude.local.md.backup'],
    ['CLAUDE.md', 'CLAUDE.md.backup'],
  ])('stores %s as %s', (path, stored) => {
    expect(retiredBackupPath(path)).toBe(stored);
  });

  it.each(['../a.md', '..\\a.md', 'a/../../b.md', 'a\\..\\..\\b.md'])('refuses %s', (path) => {
    expect(() => retiredBackupPath(path)).toThrow('leaves the backup folder');
  });
});

describe('what a killed run left beside the files it wrote', () => {
  it('goes when that file is written again, or is right already, and nothing else does', async () => {
    const left = (name: string): string => `${name}.omcustom-123-0123456789ab.tmp`;
    // Nothing of ours has the name `notes.md`, so only the user can have made the last one
    const others = ['a.md.omcustom-123-0123456789ab.aside', 'a.md.omcustom-x.tmp', 'b.tmp'];
    others.push(`other/${left('a.md')}`, left('notes.md'), left('same.md'));
    for (const name of [left('a.md'), left('b.md'), ...others]) await put(project, name, 'x');
    await put(project, 'same.md', 'text');
    // Nor did omcustom ever make a link with such a name
    const link = 'b.md.omcustom-124-0123456789ab.tmp';
    await symlink('elsewhere', join(project, link));
    others.push(link);
    const g = guard();
    for (const name of ['a.md', 'b.md']) await g.writeText(join(project, name), 'text');
    expect(await projectFiles()).toEqual([...others, 'a.md', 'b.md', 'same.md'].sort());
    await g.writeText(join(project, 'same.md'), 'text');
    expect(g.changed.has('same.md')).toBe(false);
    expect(await projectFiles()).not.toContain(left('same.md'));
  });
});

// exFAT and FAT32 show every file as executable, whatever it was written with
describe('a file with the right content', () => {
  const modeOf = async (name: string): Promise<number> =>
    (await stat(join(project, name))).mode & 0o777;
  const copyOver = async (from: number, to: number, options: GuardOptions = {}) => {
    await chmod(source, from);
    await put(project, 'a.md', 'NEW');
    await chmod(join(project, 'a.md'), to);
    const g = new ReplaceGuard(project, new RunBackup(project, '.omcustom-backup-'), options);
    await g.copyFile(source, join(project, 'a.md'));
    return { isWritten: g.changed.has('a.md'), mode: await modeOf('a.md') };
  };

  it.each<[string, number, number, GuardOptions, boolean, number]>([
    ['executable, and need not be: stays', 0o644, 0o700, {}, false, 0o700],
    ['executable for all, and need not be: stays', 0o644, 0o755, {}, false, 0o755],
    ['not executable, and ought to be: written', 0o755, 0o644, {}, true, 0o755],
    ['executable for some who ought to be: written', 0o755, 0o744, {}, true, 0o755],
    [
      'in an export, executable for its owner only',
      0o644,
      0o700,
      { replaceLinks: true },
      false,
      0o700,
    ],
    ['in an export, open to others', 0o600, 0o644, { replaceLinks: true }, true, 0o600],
    ['in an export, executable for others', 0o644, 0o755, { replaceLinks: true }, false, 0o755],
    ['in an export, others can write', 0o644, 0o666, { replaceLinks: true }, true, 0o644],
  ])('%s', async (_what, from, to, options, isWritten, mode) => {
    expect(await copyOver(from, to, options)).toEqual({ isWritten, mode });
  });

  it.each([
    [0o700, 0o600, false],
    [0o644, 0o600, true],
  ])('and mode %o is written as a text with mode %o: %p', async (mode, wanted, isWritten) => {
    await put(project, 'a.json', 'SAME');
    await chmod(join(project, 'a.json'), mode);
    const read = Buffer.from('SAME');
    const { changed } = await guard().replaceText(join(project, 'a.json'), {
      read,
      next: read,
      mode: wanted,
    });
    expect(changed).toBe(isWritten);
  });

  it('is never written for its mode on Windows, which has no such bits', async () => {
    const { platform } = process;
    Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    try {
      expect((await copyOver(0o755, 0o644)).isWritten).toBe(false);
    } finally {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    }
  });
});

describe('no other code writes files into a project unseen', () => {
  /**
   * Every direct write, move and delete in src, by file and function, and why it does not go
   * through the guard or `writeProjectFile`. A new one fails this test: use those two, or say here
   * why it cannot reach a file of the user.
   */
  const DIRECT: Record<string, { calls: Record<string, number>; why: string }> = {
    'core/backup-layout.ts': {
      calls: {
        createTempDir: 1,
        link: 1,
        removeTree: 1,
        symlink: 1,
        unlink: 2,
        writeFile: 1,
      },
      why: 'renames instruction files inside a backup folder, never over another file; asks git with a pattern file in a temporary folder',
    },
    'core/backup-sweep.ts': {
      calls: { link: 1, removeEmptyFolder: 1, rename: 1, unlink: 2 },
      why: 'takes out of the backup folder of this run what is proven to come from omcustom',
    },
    'core/config.ts': {
      calls: { ensureDirectory: 1, unlink: 1 },
      why: 'makes the project folder itself; deleteConfig, a public function that no command calls',
    },
    'core/hooks-settings-sync.ts': {
      calls: { mkdir: 1, mkdtemp: 1, removeTree: 1, writeFile: 1 },
      why: 'a scratch copy in the temporary folder',
    },
    'core/init-rollback.ts': {
      calls: { mkdir: 4, removeEmptyFolder: 1, rename: 3, swapFile: 1, unlink: 3, writeFile: 2 },
      why: 'init: moves the old installation into the backup and back, whole; the marker and the record of the run',
    },
    'core/installer.ts': {
      calls: { copyDirectory: 3, ensureDirectory: 1 },
      why: 'copies with the guard as an option; makes the project folder',
    },
    'core/ontology-rag-retirement.ts': {
      calls: { chmod: 1, writeFile: 1 },
      why: '.mcp.json: makes the new file, which `replaceOriginal` puts in place',
    },
    'core/project-lock.ts': {
      calls: { link: 1, open: 1, rename: 1, unlink: 6, writeFile: 2 },
      why: 'the lock of the project: files with names of its own, never over another one',
    },
    'core/project-path.ts': {
      calls: { mkdir: 1, rename: 1, swapFile: 1, unlink: 2 },
      why: 'the writer for the records of omcustom itself, and the boundary checks',
    },
    'core/registry.ts': {
      calls: { mkdir: 1, swapFile: 1, writeFile: 1 },
      why: 'the registry in the home folder',
    },
    'core/replace-guard.ts': {
      calls: {
        chmod: 2,
        copyDirectory: 1,
        copyFile: 1,
        mkdir: 1,
        symlink: 1,
        utimes: 1,
        writeFile: 1,
      },
      why: 'the guard: makes the new files, which `user-file.ts` puts in place',
    },
    'core/retirement.ts': {
      calls: { rename: 1 },
      why: 'moves a retired file or folder into the backup',
    },
    'core/run-backup.ts': {
      calls: { chmod: 2, link: 1, mkdir: 2, removeEmptyFolder: 1, unlink: 3, writeFile: 2 },
      why: 'the backup folder of a run, and the notes in it',
    },
    'core/self-update.ts': {
      calls: { mkdirSync: 1, writeFileSync: 1 },
      why: 'its cache in the home folder',
    },
    'core/snapshot.ts': {
      calls: { copyDirectory: 1, ensureDirectory: 1 },
      why: 'copies with the guard as an option; makes the project folder itself',
    },
    'core/sync.ts': {
      calls: { chmod: 1, mkdir: 2, removeEmptyFolder: 1 },
      why: 'makes the folder that the user named for the export, and those above it, after it was checked, and removes them, empty, when it is locked; gives the owner its bits on a .gitignore made there',
    },
    'core/updater.ts': {
      calls: {
        copyDirectory: 1,
        copyFile: 1,
        ensureDirectory: 2,
        removeEmptyFolder: 1,
      },
      why: 'makes the project folder itself; copies for --backup; removes the folders that retired files left empty',
    },
    'core/user-file.ts': {
      calls: {
        chmod: 2,
        copyFile: 3,
        link: 3,
        mkdir: 1,
        removeEmptyFolder: 1,
        rename: 8,
        symlink: 1,
        unlink: 3,
        utimes: 1,
        writeFile: 1,
      },
      why: 'the one way to replace a file, whose original the backup holds then; without hard links the original itself moves there, and back when that fails',
    },
    'utils/companion-files.ts': {
      calls: { openSync: 1, removeEmptyFolder: 1, rmdir: 1 },
      why: 'the helper itself: removes a folder with nothing in it but what macOS made; opens to read',
    },
    'utils/disk.ts': {
      calls: {
        chmod: 1,
        copyFile: 2,
        link: 2,
        mkdir: 2,
        mkdirSync: 2,
        mkdtemp: 2,
        open: 2,
        removeTree: 1,
        rename: 2,
        rm: 1,
        symlink: 2,
        unlink: 2,
        utimes: 1,
        writeFile: 2,
        writeFileSync: 2,
      },
      why: 'the only calls of the file system itself: whoever uses one of them is in this list',
    },
    'utils/fs.ts': {
      calls: {
        copyDirectory: 1,
        copyFile: 4,
        createTempDir: 1,
        ensureDirectory: 4,
        mkdir: 1,
        mkdtemp: 1,
        move: 1,
        remove: 1,
        removeTree: 1,
        rename: 1,
        symlink: 1,
        unlink: 3,
        utimes: 1,
        writeFile: 1,
        writeJsonFile: 1,
      },
      why: 'the helpers themselves: each use of one is counted where it is called',
    },
  };
  const WRITES =
    /\b(appendFile|chmod|chown|copyDirectory|copyFile|cp|createTempDir|createWriteStream|ensureDirectory|link|mkdir|mkdtemp|move|moveFile|open|remove|removeEmptyFolder|removeTree|rename|rm|rmdir|swapFile|symlink|truncate|unlink|utimes|writeFile|writeJsonFile|(?:appendFile|chmod|copyFile|cp|link|mkdir|mkdtemp|open|rename|rm|rmdir|symlink|truncate|unlink|utimes|write|writeFile)Sync|Bun\.write)\(/g;

  const directWrites = (source: string): Record<string, number> => {
    const code = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '')
      // Calls of the guard itself
      .replace(/\bguard\??\.\w+\(/g, '');
    const calls: Record<string, number> = {};
    for (const [, name = ''] of code.matchAll(WRITES)) calls[name] = (calls[name] ?? 0) + 1;
    return calls;
  };

  it('names every one of them', async () => {
    const root = join(import.meta.dir, '../../../src');
    const found: Record<string, Record<string, number>> = {};
    for (const path of await filesBelow(root)) {
      if (!path.endsWith('.ts')) continue;
      const calls = directWrites(await readFile(join(root, path), 'utf-8'));
      if (Object.keys(calls).length > 0) found[path] = calls;
    }
    expect(found).toEqual(
      Object.fromEntries(Object.entries(DIRECT).map(([path, { calls }]) => [path, calls]))
    );
  });

  it('sees a new write, however it is called', () => {
    for (const line of [
      'await writeFile(path, text);',
      'await fs.writeFile(path, text);',
      'fs.rmSync(dir);',
      'await Bun.write(path, text);',
      'void rename(a, b);',
    ]) {
      expect(Object.keys(directWrites(line))).toHaveLength(1);
    }
    expect(directWrites('await guard.copyFile(a, b);\n// rm(x)\n/* unlink(y) */')).toEqual({});
  });
});
