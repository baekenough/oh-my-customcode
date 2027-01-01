/**
 * The backup folder of a run where it cannot find or make what it needs: notes that cannot be
 * listed, and a name of which every variant is taken.
 */

import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { findNotes, leaveNote, RunBackup } from '../../../src/core/run-backup.js';

const PREFIX = '.omcustom-backup-';
/** The upper bound of the module on the names tried for one folder or file */
const MAX_NAMES = 1000;

let root: string;
let project: string;
let savedHome: string | undefined;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-run-backup-')));
  savedHome = process.env.HOME;
  process.env.HOME = join(root, 'home');
  project = join(root, 'project');
  await mkdir(project);
});

afterEach(async () => {
  mock.restore();
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  await rm(root, { recursive: true, force: true });
});

/** `name`, `name-1` ... `name-<last>`: what a run tries one after the other. */
const variants = (name: string, last: number): string[] =>
  Array.from({ length: last + 1 }, (_, n) => (n === 0 ? name : `${name}-${n}`));

describe('looking for notes', () => {
  it('finds nothing in a project that is not there', async () => {
    expect(await findNotes(join(root, 'missing'))).toEqual([]);
  });

  it('passes over a file that has the name of a backup folder', async () => {
    await writeFile(join(project, `${PREFIX}a-file`), 'not a folder');
    const folder = join(project, `${PREFIX}b`);
    await mkdir(folder);
    const path = await leaveNote(folder, { kind: 'set-aside', folder: 'kept' });

    expect(await findNotes(project)).toEqual([
      { note: { kind: 'set-aside', folder: 'kept' }, path, folder },
    ]);
  });
});

describe('a backup that cannot be made', () => {
  it('is refused where a file has the name of the backup folder', async () => {
    const backup = new RunBackup(project, PREFIX);
    await writeFile(backup.root, 'in the way\n');

    await expect(backup.claim()).rejects.toThrow('backup location is not a directory');
    expect(await readFile(backup.root, 'utf-8')).toBe('in the way\n');
  });

  it('tells why the copy was not written, not that there is nothing to take away', async () => {
    const backup = new RunBackup(project, PREFIX);
    const full = Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
    spyOn(fsp, 'writeFile').mockImplementation(() => Promise.reject(full));

    await expect(backup.save('notes.md', Buffer.from('mine\n'), 0o600)).rejects.toBe(full);
    expect(await readdir(project)).toEqual([]);
  });
});

describe('when every name is taken', () => {
  it('claims no folder, and makes none', async () => {
    const backup = new RunBackup(project, PREFIX);
    const taken = variants(backup.root, MAX_NAMES - 1);
    for (const folder of taken) await mkdir(folder);

    await expect(backup.claim()).rejects.toThrow(`no free name for ${taken[0]}`);
    expect(await readdir(project)).toHaveLength(MAX_NAMES);
  });

  it.each([
    'save',
    'keep',
  ] as const)('%s fails and leaves the entries that are there', async (how) => {
    const backup = new RunBackup(project, PREFIX);
    await backup.claim();
    const taken = variants(backup.placeFor('notes.md'), MAX_NAMES);
    for (const path of taken) await writeFile(path, 'earlier\n');
    const file = join(project, 'notes.md');
    await writeFile(file, 'mine\n');

    const run =
      how === 'save'
        ? backup.save('notes.md', Buffer.from('mine\n'), 0o600)
        : backup.keep('notes.md', file);

    await expect(run).rejects.toThrow(`no free name for ${taken[0]}`);
    expect(await readdir(dirname(taken[0] ?? ''))).toHaveLength(MAX_NAMES + 1);
    expect(await readFile(taken[0] ?? '', 'utf-8')).toBe('earlier\n');
    expect(await readFile(taken.at(-1) ?? '', 'utf-8')).toBe('earlier\n');
    expect(await readFile(file, 'utf-8')).toBe('mine\n');
  });
});
