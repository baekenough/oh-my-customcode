/**
 * The marker of an interrupted `init` knows each old file by its inode. On exFAT and FAT32, macOS gives
 * an empty file a negative number, and another one with each new name.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import * as fsp from 'node:fs/promises';
import { join } from 'node:path';
import { initCommand } from '../../../src/cli/init.js';
import { findRoots, InitTransaction, rollbackInit } from '../../../src/core/init-rollback.js';
import { backupFolders, lab, put, useLossLab } from '../../helpers/loss-lab.js';
import { inventInodes } from '../../helpers/macos-disk.js';
import { MARKER, stateOf } from '../../helpers/reinstall-lab.js';

useLossLab();

const { lstat, mkdir, readdir, readFile, rename, rm, symlink, writeFile } = fsp;
const SLOW_TEST_MS = 60_000;
const [DOC, LOCK] = ['CLAUDE.md', '.omcustom.lock.json'];
const undo: (() => void)[] = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

const withEmpty = async (...names: string[]): Promise<string> => {
  const project = await lab.project('installed');
  for (const name of names) await writeFile(join(project, name), '');
  undo.push(inventInodes());
  return project;
};
const begin = async (project: string): Promise<InitTransaction> =>
  InitTransaction.begin(project, '.claude-backup-', await findRoots(project));
/** As a kill after `count` moves leaves it */
async function interrupted(project: string, count: number): Promise<void> {
  const transaction = await begin(project);
  for (const { path, stored, existed } of transaction.roots.slice(0, count)) {
    if (!existed) continue;
    await mkdir(join(transaction.folder, 'tests'), { recursive: true });
    await rename(join(project, path), join(transaction.folder, stored));
  }
}
const changeMarker = async (project: string, change: (ino: string) => unknown): Promise<void> => {
  const marker = JSON.parse(await readFile(join(project, MARKER), 'utf-8'));
  for (const root of marker.roots) if (root.path === DOC) root.ino = change(root.ino);
  await writeFile(join(project, MARKER), JSON.stringify(marker));
};

describe.each([[[DOC]], [[LOCK]], [[DOC, LOCK]]])('with %j empty', (names) => {
  it(
    'init installs, and the empty files are in the backup',
    async () => {
      const project = await withEmpty(...names);
      const { failure } = await lab.init(project);
      expect(failure).toBeNull();
      expect(await readdir(project)).not.toContain(MARKER);
      for (const name of names) expect((await lstat(join(project, name))).size).toBeGreaterThan(0);
    },
    SLOW_TEST_MS
  );

  it.each([0, 1, 2, 3, 4, 5, 6])(
    'a kill after %i moves is undone',
    async (count) => {
      const project = await withEmpty(...names);
      const before = await stateOf(project);
      await interrupted(project, count);
      expect(await rollbackInit(project)).toMatchObject({ setAside: [] });
      expect(await stateOf(project)).toEqual(before);
    },
    SLOW_TEST_MS
  );
});

it(
  'the next init goes on after a kill, and so does a marker with the number of an older version',
  async () => {
    const project = await withEmpty(DOC);
    await interrupted(project, 2);
    await changeMarker(project, () => '-854');
    const run = await lab.run(project, async () => void (await initCommand({ yes: true })));
    expect(run.output.join('\n')).not.toContain('cannot be read');
    expect(await readdir(project)).not.toContain(MARKER);
    expect(await backupFolders(project)).toHaveLength(2);
  },
  SLOW_TEST_MS
);

describe('the number in the marker', () => {
  it.each([
    '0',
    '7',
    '-7',
    '18446744073709551615',
    '-9223372036854775808',
  ])('%p can come from the system', async (ino) => {
    const project = await lab.project('installed');
    await interrupted(project, 6);
    await changeMarker(project, () => ino);
    expect(await rollbackInit(project)).not.toBeNull();
  });

  it.each([
    '',
    '-',
    '-0',
    '00',
    '07',
    '-07',
    '+7',
    ' 7',
    '7 ',
    '7\n',
    '7.0',
    '1e3',
    '0x7',
    7,
    null,
  ])('%j cannot', async (ino) => {
    const project = await lab.project('installed');
    await interrupted(project, 6);
    await changeMarker(project, () => ino);
    await expect(rollbackInit(project)).rejects.toThrow('it is not a marker of init');
  });
});

describe('what takes the place of the file before it moves', () => {
  it.each<[string, string, (path: string) => Promise<unknown>, boolean]>([
    ['an empty one', '', (path) => writeFile(path, ''), true],
    ['an empty one', 'a text', (path) => writeFile(path, 'mine'), false],
    ['an empty one', 'a folder', (path) => mkdir(path), false],
    ['an empty one', 'a link', (path) => symlink('elsewhere', path), false],
    ['one with a text', 'an empty one', (path) => writeFile(path, ''), false],
    ['one with a text', 'another text', (path) => writeFile(path, 'mine'), false],
  ])('%s, by %s', async (old, _next, make, moves) => {
    const project = await withEmpty(...(old === 'an empty one' ? [DOC] : []));
    const transaction = await begin(project);
    await rename(join(project, DOC), join(project, 'old'));
    await make(join(project, DOC));
    const moving = transaction.moveAway();
    if (moves) await moving;
    else await expect(moving).rejects.toThrow('CLAUDE.md: it changed during this run');
  });
});

describe('an empty file that had not moved when init was killed', () => {
  const after = async (change: (path: string) => Promise<unknown>): Promise<string> => {
    const project = await withEmpty(DOC);
    await interrupted(project, 0);
    await change(join(project, DOC));
    return project;
  };

  it('can have got a text since: that stays', async () => {
    const project = await after((path) => writeFile(path, 'mine'));
    expect(await rollbackInit(project)).toMatchObject({ setAside: [] });
    expect(await readFile(join(project, DOC), 'utf-8')).toBe('mine');
  });

  it.each<[string, (path: string) => Promise<unknown>]>([
    ['gone', (path) => rm(path)],
    [
      'a folder now',
      async (path) => {
        await rm(path);
        await put(path, 'a.md', 'mine');
      },
    ],
  ])('is %s: somebody has to look', async (_what, change) => {
    const project = await after(change);
    await expect(rollbackInit(project)).rejects.toThrow('the old CLAUDE.md is neither in');
  });
});

it('what init had begun where nothing was is set aside', async () => {
  const project = await lab.project('installed');
  await rm(join(project, 'guides'), { recursive: true });
  const before = await stateOf(project);
  await interrupted(project, 6);
  await put(project, 'guides/new.md', 'new');
  const [folder = ''] = (await rollbackInit(project))?.setAside ?? [];
  expect(await readFile(join(folder, 'guides/new.md'), 'utf-8')).toBe('new');
  expect(await stateOf(project)).toEqual(before);
});
