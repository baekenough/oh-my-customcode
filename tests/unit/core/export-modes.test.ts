/**
 * The modes of the files that an export makes itself: its lockfile and, when it saved something, a
 * `.gitignore`. Each test sets the umask it relies on.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import * as fsPromises from 'node:fs/promises';
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { ensureBackupGitignore } from '../../../src/core/backup-layout.js';
import { LOCKFILE_NAME } from '../../../src/core/lockfile.js';
import { writeProjectFile } from '../../../src/core/project-path.js';
import { exportSnapshot } from '../../../src/core/sync.js';
import { initI18n } from '../../../src/i18n/index.js';
import { envWithoutGit } from '../../helpers/git-env.js';

const PATTERNS = '# oh-my-customcode backups';

let root: string;
const spies: Array<{ mockRestore: () => void }> = [];

beforeAll(async () => {
  await initI18n('en');
});

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'omcc-export-modes-')));
});

/** Folders made under a umask that takes from the owner cannot be listed, so not removed. */
async function openFolders(dir: string): Promise<void> {
  await chmod(dir, 0o700);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) await openFolders(join(dir, entry.name));
  }
}

afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  await openFolders(root);
  await rm(root, { recursive: true, force: true });
});

const modeOf = async (path: string): Promise<string> =>
  ((await stat(path)).mode & 0o777).toString(8);

async function withUmask<T>(umask: number, run: () => Promise<T>): Promise<T> {
  const before = process.umask(umask);
  try {
    return await run();
  } finally {
    process.umask(before);
  }
}

/** A project whose folder has exactly the mode `folder`. */
async function projectWith(folder: number): Promise<string> {
  const project = join(root, 'project');
  await mkdir(join(project, '.claude', 'rules'), { recursive: true });
  await writeFile(join(project, '.claude', 'rules', 'a.md'), 'new');
  await chmod(project, folder);
  return project;
}

/** A git repository with a file that an export with `force` has to save. */
async function ownRepository(): Promise<string> {
  const own = join(root, 'own');
  await mkdir(join(own, '.claude', 'rules'), { recursive: true });
  await writeFile(join(own, '.claude', 'rules', 'a.md'), 'MINE');
  execFileSync('git', ['init', '-q'], { cwd: own, env: envWithoutGit() });
  return own;
}

const isGitignore = (path: unknown): boolean => basename(String(path)).startsWith('.gitignore');

/** The mode of each `.gitignore` right after the write that made it, before anything else. */
function watchCreation(): string[] {
  const created: string[] = [];
  const write = fsPromises.writeFile;
  spies.push(
    spyOn(fsPromises, 'writeFile').mockImplementation((async (
      ...args: Parameters<typeof write>
    ) => {
      await write(...args);
      if (isGitignore(args[0])) created.push(await modeOf(String(args[0])));
    }) as typeof write)
  );
  return created;
}

describe.skipIf(process.platform === 'win32')('the lockfile of a snapshot', () => {
  // Group and others read it only if they may both list and enter the project folder
  it.each([
    ['500', '600'],
    ['700', '600'],
    ['711', '600'],
    ['744', '600'],
    ['745', '604'],
    ['750', '640'],
    ['751', '640'],
    ['754', '640'],
    ['755', '644'],
    ['775', '644'],
    ['777', '644'],
  ])('of a project folder %s has the mode %s', async (folder, file) => {
    const project = await projectWith(Number.parseInt(folder, 8));
    const target = join(root, 'target');
    await withUmask(0o022, () => exportSnapshot(project, target));
    expect(await modeOf(join(target, LOCKFILE_NAME))).toBe(file);
  });

  it('of an earlier export gets closer when the project folder may not be entered any more', async () => {
    const project = await projectWith(0o755);
    const target = join(root, 'target');
    await withUmask(0o022, () => exportSnapshot(project, target));
    expect(await modeOf(join(target, LOCKFILE_NAME))).toBe('644');

    await chmod(project, 0o744);
    await withUmask(0o022, () => exportSnapshot(project, target));
    expect(await modeOf(join(target, LOCKFILE_NAME))).toBe('600');
  });
});

describe.skipIf(process.platform === 'win32')('a .gitignore that an export makes', () => {
  it.each([
    { umask: '022', folder: '500', created: '600', final: '600' },
    { umask: '022', folder: '700', created: '600', final: '600' },
    { umask: '022', folder: '744', created: '600', final: '600' },
    { umask: '022', folder: '750', created: '640', final: '640' },
    { umask: '022', folder: '755', created: '644', final: '644' },
    { umask: '002', folder: '775', created: '644', final: '644' },
    { umask: '077', folder: '755', created: '600', final: '600' },
    // A umask that takes from the owner: the file is made with less and then gets the owner bits
    { umask: '400', folder: '700', created: '200', final: '600' },
  ])('umask $umask, project folder $folder: made with $created, left with $final', async ({
    umask,
    folder,
    created,
    final,
  }) => {
    const project = await projectWith(Number.parseInt(folder, 8));
    const own = await ownRepository();
    const seen = watchCreation();

    const result = await withUmask(Number.parseInt(umask, 8), () =>
      exportSnapshot(project, own, { force: true })
    );

    expect(result.error).toBeUndefined();
    expect(seen).toEqual([created]);
    expect(await modeOf(join(own, '.gitignore'))).toBe(final);
  });

  it.each([
    { folder: '700', mode: '644', before: 'mine\r\nlast', eol: '\r\n' },
    { folder: '755', mode: '600', before: '!keep\nlast\n', eol: '\n' },
  ])('one that is there keeps its mode $mode and its line endings (project folder $folder)', async ({
    folder,
    mode,
    before,
    eol,
  }) => {
    const project = await projectWith(Number.parseInt(folder, 8));
    const own = await ownRepository();
    const ignoreFile = join(own, '.gitignore');
    await writeFile(ignoreFile, before);
    await chmod(ignoreFile, Number.parseInt(mode, 8));

    await withUmask(0o022, () => exportSnapshot(project, own, { force: true }));

    const base = before.endsWith('\n') ? before : `${before}${eol}`;
    expect(await readFile(ignoreFile, 'utf-8')).toBe(
      `${base}${eol}${PATTERNS}${eol}.omcustom-backup-*/${eol}`
    );
    expect(await modeOf(ignoreFile)).toBe(mode);
  });

  it('that cannot be written: the export is done, and nothing is left of it', async () => {
    const project = await projectWith(0o700);
    const own = await ownRepository();
    const write = fsPromises.writeFile;
    spies.push(spyOn(console, 'warn').mockImplementation(() => undefined));
    spies.push(
      spyOn(fsPromises, 'writeFile').mockImplementation((async (
        ...args: Parameters<typeof write>
      ) => {
        if (isGitignore(args[0])) throw new Error('disk full');
        await write(...args);
      }) as typeof write)
    );

    const result = await exportSnapshot(project, own, { force: true });

    expect(result.success).toBe(true);
    expect((await readdir(own)).filter((name) => name.startsWith('.gitignore'))).toEqual([]);
  });

  it('is private also when the mode change after it fails, which the export passes on', async () => {
    const project = await projectWith(0o700);
    const own = await ownRepository();
    const change = fsPromises.chmod;
    spies.push(
      spyOn(fsPromises, 'chmod').mockImplementation(async (path, mode) => {
        if (isGitignore(path)) throw new Error('not permitted');
        await change(path, mode);
      })
    );

    await withUmask(0o022, async () => {
      await expect(exportSnapshot(project, own, { force: true })).rejects.toThrow('not permitted');
    });

    expect(await modeOf(join(own, '.gitignore'))).toBe('600');
  });
});

describe.skipIf(process.platform === 'win32')('the mode of a new file without a wish', () => {
  it('a .gitignore of the other commands is as open as the umask says', async () => {
    const own = await ownRepository();
    await mkdir(join(own, '.omcustom-backup-1'));

    expect(await withUmask(0o022, () => ensureBackupGitignore(own))).toBe(true);

    expect(await modeOf(join(own, '.gitignore'))).toBe('644');
  });

  it('createMode does not open a private file, not even while the new one is written', async () => {
    const path = join(root, '.gitignore');
    await writeFile(path, 'a');
    await chmod(path, 0o600);
    const seen = watchCreation();

    await withUmask(0o022, () => writeProjectFile(root, path, 'b', { createMode: 0o644 }));

    expect(seen).toEqual(['600']);
  });

  it('createMode is for a new file only, and a given mode goes first', async () => {
    const path = join(root, 'file');
    await withUmask(0o022, () => writeProjectFile(root, path, 'a', { createMode: 0o660 }));
    expect(await modeOf(path)).toBe('640');

    await withUmask(0o022, () => writeProjectFile(root, path, 'b', { createMode: 0o600 }));
    expect(await modeOf(path)).toBe('640');

    const other = join(root, 'other');
    await withUmask(0o022, () =>
      writeProjectFile(root, other, 'a', { mode: 0o664, createMode: 0o600 })
    );
    expect(await modeOf(other)).toBe('664');
  });
});
