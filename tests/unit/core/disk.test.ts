/**
 * `src/utils/disk.ts` is the one way to change something on disk, and each way asks whether a `._X` of
 * the user would go with it. So no command can forget to ask.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { checkSelfUpdate } from '../../../src/core/self-update.js';
import * as disk from '../../../src/utils/disk.js';
import { findDiskCalls } from '../../helpers/disk-calls.js';
import { filesBelow, put } from '../../helpers/loss-lab.js';
import { actAsMacos, type StandInDisk } from '../../helpers/macos-disk.js';

const { constants, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } = fsp;
const MINE = 'my words';

describe('no other code changes something on disk', () => {
  const SRC = join(import.meta.dir, '../../../src');
  /** All that these files take, and nothing else */
  const TAKEN: Record<string, readonly string[]> = {
    // For its version in package.json
    'cli/index.ts': ['createRequire'],
    // What the module asks with: it reads a few bytes, and removes an empty folder
    'utils/companion-files.ts': ['closeSync', 'fstatSync', 'openSync', 'readSync', 'rmdir'],
    'utils/disk.ts': [
      ...['writeFile', 'open', 'mkdir', 'mkdtemp', 'rename', 'link', 'symlink', 'copyFile']
        .concat(['unlink', 'rm', 'chmod', 'utimes'])
        .map((name) => `fsp.${name}`),
      ...['fsSync.writeFileSync', 'fsSync.mkdirSync'],
    ],
  };
  /** Who starts other programs, which ones, and why nothing of a project is written then */
  const PROGRAMS: Record<string, string> = {
    'core/backup-layout.ts': 'git, which is asked what it ignores',
    'core/codex-installer.ts':
      'npm install -g @openai/codex, which writes the global folder and the cache of npm; asks which and codex',
    'core/git-workflow.ts': 'git, which is asked for branches',
    'core/lockfile.ts': 'git, which is asked what it ignores',
    'core/preflight.ts':
      'asks which, brew info and claude --version; Homebrew is told not to update itself',
    'core/self-update.ts':
      'npm install -g of omcustom and npx -y, which write the global folder and the cache of npm; asks npm view and npm root; then starts omcustom again, which asks for its own names',
    'utils/run-program.ts':
      'the programs of the three callers that are in this list; they only read',
  };

  it('in src', async () => {
    const files = (await filesBelow(SRC)).filter((path) => path.endsWith('.ts'));
    const calls = await Promise.all(
      files.map(async (path) => ({
        path,
        ...findDiskCalls(await readFile(join(SRC, path), 'utf-8')),
      }))
    );
    const found = new Map(
      calls.flatMap(({ path, problems }) => (problems.length > 0 ? [[path, problems]] : []))
    );
    for (const [path, own] of Object.entries(TAKEN)) {
      expect([...(found.get(path) ?? [])].sort()).toEqual([...own].sort());
      found.delete(path);
    }
    expect([...found]).toEqual([]);
    const children = calls.filter(({ hasChildren }) => hasChildren).map(({ path }) => path);
    expect(children).toEqual(Object.keys(PROGRAMS).sort());
  });

  it.each<[string, string]>([
    ["import { rename } from 'node:fs/promises';", 'rename'],
    ["import { readFile, rm as gone } from 'fs/promises';", 'rm'],
    ["import * as fs from 'node:fs';\nfs.writeFileSync(a, b);", 'fs.writeFileSync'],
    ["import fs from 'fs';\nfs.cpSync(a, b);", 'fs.cpSync'],
    ["import { promises as fs } from 'node:fs';\nawait fs.unlink(a);", 'fs.unlink'],
    ["import * as fs from 'node:fs';\nawait fs.promises.rm(a);", 'fs.promises'],
    ["import * as fs from 'node:fs';\nconst { rm } = fs;", 'fs as a whole'],
    ["const fs = await import('node:fs/promises');\nfs['rm'](a);", 'fs as a whole'],
    ["const { cp } = await import('node:fs/promises');", 'cp'],
    ["(await import('node:fs/promises')).rm(a);", 'node:fs/promises, unseen'],
    ["const fs = require('fs');", 'fs, unseen'],
    ["const f = (fs: typeof import('node:fs/promises')) => fs.cp(a, b);", 'fs.cp'],
    ["export { rm } from 'node:fs/promises';", 'node:fs/promises, unseen'],
    ['await Bun.write(a, b);', 'Bun.write'],
    ['await globalThis.Bun.write(a, b);', 'Bun.write'],
    [
      'import * as fs from "node:fs";\nf(fs);\nfunction f(one: { rm(a: string): void }) { one.rm(a); }',
      'fs as a whole',
    ],
    ['const f = (fs: typeof import("node:fs/promises")) => fs.cp(a, b);', 'fs.cp'],
    ["import * as fs from 'node:fs';\n(0, fs).rmSync(a);", 'fs as a whole'],
    ["import * as fs from 'node:fs';\nconst all = [fs, 1];", 'fs as a whole'],
    [
      "import { askProgram } from '../utils/run-program.js';\naskProgram('rm', ['-rf', a], 1000);",
      'the program rm',
    ],
    ["import { createRequire } from 'node:module';\ncreateRequire(a)(b);", 'createRequire'],
    ['process.getBuiltinModule(a);', 'getBuiltinModule'],
    [
      "import { execFileSync } from 'node:child_process';\nexecFileSync('mv', [a, b]);",
      'the program mv',
    ],
    ["import { execSync } from 'child_process';\nexecSync('/bin/rm -r x');", 'the program /bin/rm'],
  ])('sees %j', (code, problem) => {
    const { problems } = findDiskCalls(code);
    expect(problems).toEqual([problem]);
  });

  it('lets reading pass', () => {
    const code = `import { type Dirent, existsSync } from 'node:fs';
      import * as fs from 'node:fs/promises';
      const more = await import('node:fs/promises');
      await helper(more);
      async function helper(fs: typeof import('node:fs/promises')) { return fs.stat(a); }
      // fs.rm(a)
      await fs.readFile(a); await more.lstat(b); await disk.rm(c);`;
    expect(findDiskCalls(code)).toEqual({ problems: [], hasChildren: false });
  });

  it.each([
    "'node:child_process'",
    "'child_process'",
    "'../utils/run-program.js'",
  ])('knows who starts programs with %s', (from) => {
    expect(findDiskCalls(`import { a } from ${from};\na('git');`).hasChildren).toBe(true);
  });
});

describe('each way asks for its names', () => {
  let dir: string;
  let standIn: StandInDisk;
  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-disk-')));
  });
  afterEach(async () => {
    standIn?.restore();
    await rm(dir, { recursive: true, force: true });
  });
  const at = (path: string): string => join(dir, path);

  type Way = {
    act: () => unknown;
    /** What is there before */
    old?: readonly string[];
    /** Every name that changes; a text beside each one has to stop it */
    names: readonly string[];
  };
  const SOURCE = 'the source';
  const WAYS: Record<string, readonly Way[]> = {
    writeFile: [{ act: () => disk.writeFile(at('X'), 'x'), names: ['X'] }],
    open: [{ act: async () => (await disk.open(at('X'), 'wx')).close(), names: ['X'] }],
    mkdir: [
      { act: () => disk.mkdir(at('X')), names: ['X'] },
      { act: () => disk.mkdir(at('a/b'), { recursive: true }), names: ['a'] },
      { act: () => disk.mkdir(at('a/b'), { recursive: true }), old: ['a/file'], names: ['a/b'] },
    ],
    rename: [
      { act: () => disk.rename(at('X'), at('Y')), old: ['X'], names: ['X', 'Y'] },
      { act: () => disk.rename(at('X'), at('Y')), old: ['X', 'Y'], names: ['X', 'Y'] },
    ],
    symlink: [{ act: () => disk.symlink('elsewhere', at('X')), names: ['X'] }],
    copyFile: [{ act: () => disk.copyFile(at(SOURCE), at('X')), names: ['X'] }],
    unlink: [{ act: () => disk.unlink(at('X')), old: ['X'], names: ['X'] }],
    removeTree: [{ act: () => disk.removeTree(at('X')), old: ['X/file'], names: ['X'] }],
    removeEmptyFolder: [{ act: () => disk.removeEmptyFolder(at('empty')), names: ['empty'] }],
    writeFileSync: [{ act: () => disk.writeFileSync(at('X'), 'x'), names: ['X'] }],
    mkdirSync: [
      { act: () => disk.mkdirSync(at('X')), names: ['X'] },
      { act: () => disk.mkdirSync(at('a/b'), { recursive: true }), names: ['a'] },
    ],
  };
  /** They change no name, or only one that nobody can know; `link` has a test of its own */
  const OTHERS = ['assertNothingBeside', 'BesideError', 'chmod', 'link', 'mkdtemp', 'utimes'];
  const ROWS = Object.entries(WAYS).flatMap(([name, ways]) =>
    ways.flatMap((way) => way.names.map((beside) => [name, beside, way] as const))
  );

  it('and every function of the module is in this list', () => {
    expect([...Object.keys(WAYS), ...OTHERS].sort()).toEqual(Object.keys(disk).sort());
  });

  const prepare = async ({ old = [] }: Way): Promise<void> => {
    await writeFile(at(SOURCE), 'x');
    await mkdir(at('empty'));
    for (const path of old) await put(dir, path, 'x');
  };
  const nameBeside = (name: string): string => join(dirname(name), `._${basename(name)}`);

  it.each(ROWS)('%s, with a text beside %s', async (_name, beside, way) => {
    await prepare(way);
    await put(dir, nameBeside(beside), MINE);
    const before = await filesBelow(dir);
    standIn = actAsMacos(dir);
    const error = await (async () => way.act())().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(disk.BesideError);
    expect((error as Error).message).toStartWith(`._${basename(beside)} beside it is yours`);
    expect(standIn.changed.size).toBe(0);
    expect(await filesBelow(dir)).toEqual(before);
    expect(await readFile(at(nameBeside(beside)), 'utf-8')).toBe(MINE);
  });

  it.each(
    ROWS
  )('%s changes %s, and the list names all that it changes', async (_name, _at, way) => {
    await prepare(way);
    standIn = actAsMacos(dir);
    await way.act();
    const named = way.names.map(at);
    const changed = [...standIn.changed];
    // A folder that is made inside a new one cannot have something beside it
    expect(changed.filter((path) => !named.includes(path))).toEqual(
      named.includes(at('a')) ? [at('a/b')] : []
    );
    expect(named.filter((path) => !standIn.changed.has(path))).toEqual([]);
  });

  it('a second name, which these disks do not have', async () => {
    await put(dir, 'X', 'x');
    await put(dir, '._Y', MINE);
    standIn = actAsMacos(dir);
    await expect(disk.link(at('X'), at('Y'))).rejects.toBeInstanceOf(disk.BesideError);
    await expect(disk.link(at('X'), at('Z'))).rejects.toMatchObject({ code: 'ENOTSUP' });
  });

  it.each([disk.mkdir, disk.mkdirSync])('%p leaves a folder that is there', async (make) => {
    await put(dir, 'X/file', 'x');
    await put(dir, '._X', MINE);
    standIn = actAsMacos(dir);
    await make(at('X'), { recursive: true });
    await disk.mkdir(at('X')).catch(({ code }) => expect(code).toBe('EEXIST'));
    expect(await readFile(at('._X'), 'utf-8')).toBe(MINE);
  });

  it('chmod, utimes and a temporary folder ask nobody', async () => {
    await put(dir, 'X', 'x');
    await put(dir, '._X', MINE);
    standIn = actAsMacos(dir);
    const time = new Date(1e12);
    await disk.chmod(at('X'), 0o600);
    await disk.utimes(at('X'), time, time);
    expect((await lstat(at('X'))).mtimeMs).toBe(1e12);
    expect((await disk.mkdtemp(at('t-'))).length).toBe(at('t-').length + 6);
    expect(await readFile(at('._X'), 'utf-8')).toBe(MINE);
  });

  it('hands the options on', async () => {
    for (const name of ['X', 'Y']) await put(dir, name, name);
    const copy = disk.copyFile(at('X'), at('Y'), constants.COPYFILE_EXCL);
    await expect(copy).rejects.toMatchObject({ code: 'EEXIST' });
    const write = disk.writeFile(at('Y'), 'x', { flag: 'wx' });
    await expect(write).rejects.toMatchObject({ code: 'EEXIST' });
    await disk.mkdir(at('closed'), { mode: 0o700 });
    await (await disk.open(at('closed/file'), 'wx', 0o600)).close();
    expect((await lstat(at('closed'))).mode & 0o777).toBe(0o700);
    expect((await lstat(at('closed/file'))).mode & 0o777).toBe(0o600);
    expect(await readFile(at('Y'), 'utf-8')).toBe('Y');
  });

  describe('through a link at the name', () => {
    const MARK = '._target';
    /** Links of several kinds to `deep/target`, which may or may not be there */
    const LINKS: Record<string, () => Promise<unknown>> = {
      'a link': () => symlink('deep/target', at('X')),
      'an absolute link': () => symlink(at('deep/target'), at('X')),
      'two links': async () => {
        await symlink(at('deep/second'), at('X'));
        await symlink('target', at('deep/second'));
      },
      'a link in a linked folder': async () => {
        await mkdir(at('deep/sub'));
        await symlink('deep/sub', at('linked'));
        // `..` is `deep`, where the system goes, and not the folder of `linked`
        await symlink('linked/../target', at('X'));
      },
    };
    const WRITERS: Record<string, (path: string) => unknown> = {
      writeFile: (path) => disk.writeFile(path, 'x'),
      writeFileSync: (path) => disk.writeFileSync(path, 'x'),
      open: async (path) => (await disk.open(path, 'a')).close(),
      copyFile: (path) => disk.copyFile(at(SOURCE), path),
    };
    const cases = Object.keys(LINKS).flatMap((link) =>
      Object.keys(WRITERS).flatMap((way) => [
        [link, way, 'dangling'] as const,
        [link, way, 'to a file'] as const,
      ])
    );
    const write = async (way: string): Promise<unknown> =>
      (async () => WRITERS[way]?.(at('X')))().catch((err: unknown) => err);

    it.each(cases)('%s, %s, %s: asks about its end', async (link, way, kind) => {
      await put(dir, SOURCE, 'x');
      await put(dir, `deep/${MARK}`, MINE);
      await LINKS[link]?.();
      if (kind !== 'dangling') await put(dir, 'deep/target', 'old');
      standIn = actAsMacos(dir);
      expect(await write(way)).toBeInstanceOf(disk.BesideError);
      expect(standIn.changed.size).toBe(0);
      await rm(at(`deep/${MARK}`));
      expect(await write(way)).toBeUndefined();
      expect((await lstat(at('deep/target'))).isFile()).toBe(true);
    });

    it.each(
      Object.keys(WRITERS)
    )('%s: a loop is refused, and so is a missing folder', async (way) => {
      await put(dir, SOURCE, 'x');
      await symlink('Y', at('X'));
      await symlink('X', at('Y'));
      standIn = actAsMacos(dir);
      expect(await write(way)).toMatchObject({ code: 'ELOOP' });
      await rm(at('X'));
      await symlink('gone/target', at('X'));
      expect(await write(way)).toMatchObject({ code: 'ENOENT' });
    });

    it('the calls for a new file do not follow it, and neither do those for the link', async () => {
      await put(dir, SOURCE, 'x');
      await put(dir, `deep/${MARK}`, MINE);
      await symlink('deep/target', at('X'));
      standIn = actAsMacos(dir);
      const taken = { code: 'EEXIST' };
      await expect(disk.writeFile(at('X'), 'x', { flag: 'wx' })).rejects.toMatchObject(taken);
      await expect(disk.open(at('X'), 'wx')).rejects.toMatchObject(taken);
      const copy = disk.copyFile(at(SOURCE), at('X'), constants.COPYFILE_EXCL);
      await expect(copy).rejects.toMatchObject(taken);
      await disk.rename(at('X'), at('Z'));
      await disk.unlink(at('Z'));
      expect(await readFile(at(`deep/${MARK}`), 'utf-8')).toBe(MINE);
    });

    it('on a disk like the one of the system nobody is asked', async () => {
      await put(dir, `deep/${MARK}`, MINE);
      await symlink('deep/target', at('X'));
      await disk.writeFile(at('X'), 'x');
      expect(await readFile(at('deep/target'), 'utf-8')).toBe('x');
    });
  });

  it('a path that ends with a dot is the folder', async () => {
    await put(dir, '._new', MINE);
    await mkdir(at('new'));
    standIn = actAsMacos(dir);
    await expect(disk.assertNothingBeside(`${at('new')}/.`)).rejects.toThrow('._new beside it');
  });

  it('a cache in the home folder goes on without the file', async () => {
    await put(dir, '._cache.json', MINE);
    standIn = actAsMacos(dir);
    const ask = { currentVersion: '1.0.0', fetchLatestVersion: () => '1.0.1' };
    for (const name of ['cache.json', 'other.json']) {
      const found = checkSelfUpdate({ ...ask, cachePath: at(name) });
      expect(found).toMatchObject({ latestVersion: '1.0.1' });
    }
    expect(await filesBelow(dir)).toEqual(['._cache.json', 'other.json']);
  });

  it('a link of the user counts, and a disk like the one of the system asks for nothing', async () => {
    await symlink('elsewhere', at('._X'));
    standIn = actAsMacos(dir);
    await expect(disk.writeFile(at('X'), 'x')).rejects.toBeInstanceOf(disk.BesideError);
    standIn.restore();
    await disk.writeFile(at('X'), 'x');
  });
});
