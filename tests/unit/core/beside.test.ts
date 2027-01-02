/**
 * A `._X` that the user wrote. On exFAT and FAT32 macOS deletes it as soon as `X` is made, replaced or
 * removed, so nothing of that may happen while it is there. And the folders that omcustom removes:
 * on every disk macOS deletes such files together with them.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { renameNestedInstructionFilesDetailed } from '../../../src/core/backup-layout.js';
import { sweepBackup } from '../../../src/core/backup-sweep.js';
import { deleteConfig } from '../../../src/core/config.js';
import { findRoots, InitTransaction, rollbackInit } from '../../../src/core/init-rollback.js';
import { INIT_MARKER } from '../../../src/core/project-lock.js';
import { lockProject } from '../../../src/core/project-lock-message.js';
import { makeProjectFolder, removeProjectLink, swapFile } from '../../../src/core/project-path.js';
import { ReplaceGuard, RunBackup } from '../../../src/core/replace-guard.js';
import { findRetiredUnits, moveUnit } from '../../../src/core/retirement.js';
import { exportSnapshot } from '../../../src/core/sync.js';
import {
  makeNewFile,
  makeNewLink,
  makeSecondName,
  putBackOriginals,
  replaceUserFile,
} from '../../../src/core/user-file.js';
import { assertNothingBeside, removeEmptyFolder } from '../../../src/utils/companion-files.js';
import { copyDirectory } from '../../../src/utils/fs.js';
import { contentsBelow, filesBelow, lab, put, sha256, useLossLab } from '../../helpers/loss-lab.js';
import {
  actAsMacos,
  companion,
  onDisk,
  onPlatform,
  removeFoldersAsMacos,
} from '../../helpers/macos-disk.js';

useLossLab();

const { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } = fsp;
const MINE = 'my words';
const SLOW_TEST_MS = 60_000;

let dir: string;
const undo: (() => void)[] = [];
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-beside-')));
});
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) step();
  await rm(dir, { recursive: true, force: true });
});
const onExfat = (): void => void undo.push(onPlatform('darwin'), onDisk('exfat'));
const at = (path: string): string => join(dir, path);
const textAt = (path: string): Promise<string> => readFile(at(path), 'utf-8');

describe('assertNothingBeside', () => {
  it.each<[string, () => Promise<unknown>, boolean]>([
    ['nothing', async () => undefined, true],
    ['a text', () => put(dir, '._X', MINE), false],
    ['what macOS made', () => writeFile(at('._X'), companion()), true],
    [
      'what macOS made, and words behind it',
      () => writeFile(at('._X'), Buffer.concat([companion(), Buffer.from(MINE)])),
      false,
    ],
    ['a link', () => symlink('elsewhere', at('._X')), false],
    [
      'a link to what macOS made',
      async () => {
        await writeFile(at('elsewhere'), companion());
        await symlink('elsewhere', at('._X'));
      },
      false,
    ],
    ['a folder, which macOS leaves', () => mkdir(at('._X')), true],
    ['a text beside another name', () => put(dir, '._Y', MINE), true],
  ])('with %s beside the name', async (_what, make, isFree) => {
    onExfat();
    await make();
    const asked = assertNothingBeside(at('X'));
    if (isFree) await asked;
    else await expect(asked).rejects.toThrow('._X beside it is yours');
  });

  it('asks for the folders that would be made, and for no other ones', async () => {
    onExfat();
    await put(dir, 'a/._b', MINE);
    await expect(assertNothingBeside(at('a/b/c/X'))).rejects.toThrow('._b beside it is yours');
    await rm(at('a/._b'));
    await put(dir, '._a', MINE);
    await assertNothingBeside(at('a/b/c/X'));
  });

  it.each([
    ['a disk as the one of the system', 'darwin', 'apfs'],
    ['another system', 'linux', 'exfat'],
  ] as const)('on %s nothing is in danger', async (_what, platform, disk) => {
    undo.push(onPlatform(platform), onDisk(disk));
    await put(dir, '._X', MINE);
    await assertNothingBeside(at('X'));
  });
});

describe('a text beside the name stops', () => {
  const backup = (): RunBackup => new RunBackup(dir, '.omcustom-backup-');
  const make = (path: string): Promise<void> => writeFile(path, 'NEW');
  const replace = (preview: boolean) => async (path: string) => {
    await writeFile(path, 'OLD');
    const change = { read: Buffer.from('OLD'), next: 'NEW', preview };
    return replaceUserFile(dir, path, change, backup());
  };
  const copyOver =
    (old: string | null, options = {}) =>
    async (path: string) => {
      if (old !== null) await writeFile(path, old);
      await writeFile(at('source'), 'NEW');
      const guard = new ReplaceGuard(dir, backup(), options);
      return guard.copyFile(at('source'), path);
    };
  const replaceLink = (options: object) => async (path: string) => {
    await symlink('nowhere', path);
    return copyOver(null, options)(path);
  };

  it.each<[string, (path: string) => Promise<unknown>]>([
    ['a file that is replaced', replace(false)],
    ['the preview of that', replace(true)],
    ['a new file', (path) => makeNewFile(path, make)],
    ['a new link', (path) => makeNewLink(path, 'elsewhere')],
    [
      'a second name',
      async (path) => {
        await writeFile(at('first'), 'x');
        return makeSecondName(at('first'), path);
      },
    ],
    ['a record of omcustom', (path) => swapFile(path, make)],
    ['a folder of the project', (path) => makeProjectFolder(dir, path)],
    ['a file in a new folder', (path) => makeNewFile(join(path, 'a/file'), make)],
    [
      'a link that is removed',
      async (path) => {
        await symlink('elsewhere', path);
        return removeProjectLink(dir, path);
      },
    ],
    [
      'a folder that is removed',
      async (path) => {
        await mkdir(path);
        return removeEmptyFolder(path);
      },
    ],
    ['the guard: a new file', copyOver(null)],
    ['the guard: a file with other content', copyOver('OLD')],
    ['the guard: a link that gives way', replaceLink({ replaceLinks: true })],
    ['the preview of a new file', copyOver(null, { preview: true })],
    ['the preview of a file with other content', copyOver('OLD', { preview: true })],
    ['the preview of a link', replaceLink({ replaceLinks: true, preview: true })],
    ['the guard: a new folder', (path) => copyOver(null)(join(path, 'file'))],
  ])('%s, before anything is changed', async (_what, act) => {
    const { changed, restore } = actAsMacos(dir);
    undo.push(restore);
    await put(dir, '._X', MINE);
    const wasMade = new Set(changed);
    await expect(act(at('X'))).rejects.toThrow('._X beside it is yours');
    expect([...changed].filter((path) => !wasMade.has(path))).toEqual([]);
    expect(await textAt('._X')).toBe(MINE);
    expect(['OLD', 'nothing']).toContain(await textAt('X').catch(() => 'nothing'));
    expect((await readdir(dir)).filter((name) => name.includes('.omcustom-'))).toEqual([]);
  });

  it('a file with the same content does not ask: nothing is written', async () => {
    onExfat();
    await put(dir, '._X', MINE);
    await copyOver('NEW')(at('X'));
    expect(await textAt('._X')).toBe(MINE);
  });

  it('the lock of a project, before anything else happens', async () => {
    onExfat();
    await put(dir, '._.omcustom-lock', MINE);
    let isRun = false;
    const run = lockProject(dir, 'test', async () => {
      isRun = true;
    });
    await expect(run).rejects.toThrow('._.omcustom-lock beside it is yours');
    expect(isRun).toBe(false);
    expect(await readdir(dir)).toEqual(['._.omcustom-lock']);
  });

  it('the config when it is deleted', async () => {
    onExfat();
    await put(dir, '.omcustomrc.json', '{}');
    await put(dir, '._.omcustomrc.json', MINE);
    await expect(deleteConfig(dir)).rejects.toThrow('beside it is yours');
    expect(await filesBelow(dir)).toEqual(['._.omcustomrc.json', '.omcustomrc.json']);
  });

  it('a retired file or folder, which stays with that reason', async () => {
    onExfat();
    const [SKILL, AGENT] = ['.claude/skills/agora/SKILL.md', '.claude/agents/old.md'];
    for (const path of [SKILL, AGENT]) await put(dir, path, 'shipped');
    await put(dir, '.claude/skills/._agora', MINE);
    await put(dir, '.claude/agents/._old.md', MINE);
    const retired = [SKILL, AGENT].map((path) => ({ path, sha256: [sha256('shipped')] }));
    const units = await findRetiredUnits(dir, { retired, deprecated: [] }, async (path) =>
      ['.claude/agents'].includes(path)
    );
    expect(units.map(({ problem }) => problem?.split(' is yours')[0])).toEqual([
      '._old.md beside it',
      '._agora beside it',
    ]);
  });

  it('a copy in the backup, which stays although it is proven', async () => {
    onExfat();
    await put(dir, 'run/rtk/SKILL.md', 'shipped');
    await put(dir, 'run/rtk/._SKILL.md', MINE);
    const records = [{ path: 'SKILL.md', place: at('run/rtk/SKILL.md') }];
    const { gone } = await sweepBackup(at('run'), records, async () => true);
    expect(gone).toEqual([]);
    expect(await filesBelow(at('run'))).toEqual(['rtk/._SKILL.md', 'rtk/SKILL.md']);
  });

  it('a linked instruction file in the backup, which keeps its name', async () => {
    const { changed, restore } = actAsMacos(dir);
    undo.push(restore);
    await symlink('nowhere', at('CLAUDE.md'));
    await put(dir, '._CLAUDE.md', MINE);
    changed.clear();
    expect((await renameNestedInstructionFilesDetailed(dir)).unchanged).toEqual(['CLAUDE.md']);
    expect(changed.size).toBe(0);
    expect((await readdir(dir)).sort()).toEqual(['._CLAUDE.md', 'CLAUDE.md']);
  });

  it(
    'init, before the old installation moves, and the way back of an interrupted one',
    async () => {
      const project = await lab.project('installed');
      const transaction = await InitTransaction.begin(
        project,
        '.claude-backup-',
        await findRoots(project)
      );
      onExfat();
      await put(project, '._guides', MINE);
      const before = await readdir(project);
      await expect(transaction.moveAway()).rejects.toThrow('._guides beside it is yours');
      expect(await readdir(project)).toEqual(before);

      await rm(join(project, '._guides'));
      await transaction.moveAway();
      await put(project, '._guides', MINE);
      // What init had begun there: it would be set aside first
      await put(project, 'guides/new.md', 'new');
      const interrupted = await contentsBelow(project);
      await expect(rollbackInit(project)).rejects.toThrow('._guides beside it is yours');
      expect(await contentsBelow(project)).toEqual(interrupted);
    },
    SLOW_TEST_MS
  );

  it(
    'init, before the old installation moves, beside a folder that is not there',
    async () => {
      const project = await lab.project('installed');
      await rm(join(project, 'guides'), { recursive: true });
      await put(project, '._guides', MINE);
      onExfat();
      const roots = await findRoots(project);
      const transaction = await InitTransaction.begin(project, '.claude-backup-', roots);
      const before = await contentsBelow(project);
      await expect(transaction.moveAway()).rejects.toThrow('._guides beside it is yours');
      expect(await contentsBelow(project)).toEqual(before);
    },
    SLOW_TEST_MS
  );

  it(
    'the way back, which asks for the marker before it moves anything, and for no more than it needs',
    async () => {
      const project = await lab.project('installed');
      await rm(join(project, 'guides'), { recursive: true });
      const roots = await findRoots(project);
      const transaction = await InitTransaction.begin(project, '.claude-backup-', roots);
      await transaction.moveAway();
      onExfat();
      await put(project, `._${INIT_MARKER}`, MINE);
      const interrupted = await contentsBelow(project);
      await expect(rollbackInit(project)).rejects.toThrow('beside it is yours');
      expect(await contentsBelow(project)).toEqual(interrupted);

      await rm(join(project, `._${INIT_MARKER}`));
      // Beside an old root in the backup: the first one of the list, which would go back as the last one
      await put(transaction.folder, '._CLAUDE.md.backup', MINE);
      const before = await contentsBelow(project);
      await expect(rollbackInit(project)).rejects.toThrow('._CLAUDE.md.backup beside it is yours');
      expect(await contentsBelow(project)).toEqual(before);
      await rm(join(transaction.folder, '._CLAUDE.md.backup'));

      // There were no guides, and there are none: nothing happens beside this one
      await put(project, '._guides', MINE);
      expect(await rollbackInit(project)).toMatchObject({ setAside: [] });
      expect(await readFile(join(project, '._guides'), 'utf-8')).toBe(MINE);

      // The same for guides of the user, when this place was settled before a kill
      await InitTransaction.begin(project, '.claude-backup-', await findRoots(project));
      const marker = JSON.parse(await readFile(join(project, INIT_MARKER), 'utf-8'));
      for (const root of marker.roots) root.back = true;
      await writeFile(join(project, INIT_MARKER), JSON.stringify(marker));
      await put(project, 'guides/mine.md', MINE);
      await put(project, '._guides', MINE);
      expect(await rollbackInit(project)).toMatchObject({ setAside: [] });
      expect(await readFile(join(project, '._guides'), 'utf-8')).toBe(MINE);
    },
    SLOW_TEST_MS
  );

  it(
    'not the way back, when a name in the backup is not touched',
    async () => {
      const project = await lab.project('installed');
      await rm(join(project, 'guides'), { recursive: true });
      const roots = await findRoots(project);
      const transaction = await InitTransaction.begin(project, '.claude-backup-', roots);
      await transaction.moveAway();
      await put(project, 'guides/new.md', 'new');
      await put(transaction.folder, '._guides', MINE);
      onExfat();
      expect((await rollbackInit(project))?.setAside).toHaveLength(1);
      expect(await readFile(join(transaction.folder, '._guides'), 'utf-8')).toBe(MINE);
    },
    SLOW_TEST_MS
  );

  it('a retired folder that gets a neighbour after it was looked at', async () => {
    onExfat();
    const SKILL = '.claude/skills/agora/SKILL.md';
    await put(dir, SKILL, 'shipped');
    const retired = [{ path: SKILL, sha256: [sha256('shipped')] }];
    const lists = { retired, deprecated: [] };
    const [unit] = await findRetiredUnits(dir, lists, async () => false);
    if (unit === undefined) throw new Error('no unit');
    await put(dir, '.claude/skills/._agora', MINE);
    const moving = moveUnit(dir, unit, new RunBackup(dir, '.omcustom-backup-'));
    await expect(moving).rejects.toThrow('._agora beside it is yours');
    expect(await filesBelow(dir)).toEqual(['.claude/skills/._agora', SKILL]);
  });

  it('an original beside its file after a kill, which stays there and is named', async () => {
    onExfat();
    const names = ['aside', 'original'].map((end) => `a.md.omcustom-1-0123456789ab.${end}`);
    await put(dir, names[0] as string, 'the original');
    await put(dir, '._a.md', MINE);
    const backup = new RunBackup(dir, '.omcustom-backup-');
    await backup.note({ kind: 'moved', file: 'a.md', places: names as [string, string] });
    expect((await putBackOriginals(dir)).map(({ path }) => path)).toEqual([at(names[0] as string)]);
    expect(await textAt(names[0] as string)).toBe('the original');
    expect(await textAt('._a.md')).toBe(MINE);
  });

  it('a text beside such an original, which the notice names', async () => {
    onExfat();
    const names = ['aside', 'original'].map((end) => `a.md.omcustom-1-0123456789ab.${end}`);
    await put(dir, names[0] as string, 'the original');
    await put(dir, `._${names[0]}`, MINE);
    const backup = new RunBackup(dir, '.omcustom-backup-');
    await backup.note({ kind: 'moved', file: 'a.md', places: names as [string, string] });
    const { output } = await lab.run(dir, () => lockProject(dir, 'test', async () => undefined));
    expect(output.join('\n')).toContain(
      `${at(names[0] as string)} is the original of a file that a stopped run was replacing`
    );
    expect(output.join('\n')).toContain(`._${names[0]} beside it is yours`);
    expect(await textAt(`._${names[0]}`)).toBe(MINE);
  });

  it(
    'the folder of an export',
    async () => {
      const project = await lab.project('installed');
      onExfat();
      await put(dir, '._snapshot', MINE);
      const { success, error } = await exportSnapshot(project, at('snapshot'));
      expect(success).toBe(false);
      expect(error).toContain('._snapshot beside it is yours');
      expect(await readdir(dir)).toEqual(['._snapshot']);
    },
    SLOW_TEST_MS
  );
});

describe('a folder that holds only a text of the user stays', () => {
  beforeEach(() => void undo.push(removeFoldersAsMacos()));

  it('the backup folder of a repair that is done', async () => {
    await put(dir, 'a.md', 'x');
    const backup = new RunBackup(dir, '.omcustom-backup-');
    const names = ['aside', 'original'].map((end) => `a.md.omcustom-1-0123456789ab.${end}`);
    await backup.note({ kind: 'moved', file: 'a.md', places: names as [string, string] });
    await writeFile(join(backup.root, '._note'), MINE);
    expect(await putBackOriginals(dir)).toEqual([]);
    expect(await contentsBelow(backup.root)).toEqual(new Map([['._note', MINE]]));
  });

  it(
    'the folder with what came after an interrupted init',
    async () => {
      const project = await lab.project('installed');
      const roots = await findRoots(project);
      const transaction = await InitTransaction.begin(project, '.claude-backup-', roots);
      await transaction.moveAway();
      await put(transaction.folder, 'set-aside-1/._note', MINE);
      expect((await lab.init(project)).failure).toBeNull();
      const note = join(transaction.folder, 'set-aside-1/._note');
      expect(await readFile(note, 'utf-8')).toBe(MINE);
    },
    SLOW_TEST_MS
  );

  it(
    'the folder of an export that stopped',
    async () => {
      const project = await lab.project('installed');
      const target = at('snapshot');
      const real = fsp.mkdir;
      const spy = spyOn(fsp, 'mkdir').mockImplementation((async (path: string, options: object) => {
        const made = await real(path, options);
        if (path === target) await writeFile(join(target, '._note'), MINE);
        return made;
      }) as typeof fsp.mkdir);
      undo.push(() => spy.mockRestore());
      expect((await exportSnapshot(project, target)).refused).toBe('not-empty');
      expect(await contentsBelow(target)).toEqual(new Map([['._note', MINE]]));
    },
    SLOW_TEST_MS
  );

  it('a backup that is reached through a link keeps what the run named as kept', async () => {
    await put(dir, 'real/run/SKILL.md', 'shipped');
    await writeFile(at('real/run/._lost.md'), companion());
    await symlink('real', at('linked'));
    const records = ['SKILL.md', '._lost.md'].map((path) => ({
      path,
      place: at(`linked/run/${path}`),
    }));
    const isOurs = async (path: string): Promise<boolean> => path === 'SKILL.md';
    expect((await sweepBackup(at('linked/run'), records, isOurs)).stayed).toHaveLength(1);
    expect(await filesBelow(at('real/run'))).toEqual(['._lost.md']);
  });
});

describe('sync --export', () => {
  const UUID = '01234567-89ab-4cde-8f01-23456789abcd';
  const LEFT = `.omcustom-lock.${UUID}.tmp`;

  it.each<[string, Record<string, string | Buffer>, boolean]>([
    ['a text named as the companion of the lock', { '._.omcustom-lock': MINE }, false],
    ['a companion of the lock without the lock', { '._.omcustom-lock': companion() }, false],
    ['a folder of that name', { '._.omcustom-lock/doc.txt': MINE }, false],
    ['another `._` file', { '._other.md': MINE }, false],
    ['another companion without its file', { '._other.md': companion() }, false],
    ['a folder named as the lock', { [`${LEFT}/doc.txt`]: MINE }, false],
    [
      'what a killed run left, with its companion',
      { [LEFT]: '{}', [`._${LEFT}`]: companion() },
      true,
    ],
    ['what a killed run left, with a text beside it', { [LEFT]: '{}', [`._${LEFT}`]: MINE }, false],
  ])(
    'into a folder with %s',
    async (_what, files, isEmpty) => {
      const project = await lab.project('installed');
      await mkdir(at('snapshot'));
      for (const [path, content] of Object.entries(files)) {
        await mkdir(dirname(at(`snapshot/${path}`)), { recursive: true });
        await writeFile(at(`snapshot/${path}`), content);
      }
      const before = await contentsBelow(at('snapshot'));
      const { success, refused } = await exportSnapshot(project, at('snapshot'));
      expect({ success, refused }).toEqual(
        isEmpty ? { success: true, refused: undefined } : { success: false, refused: 'not-empty' }
      );
      if (!isEmpty) expect(await contentsBelow(at('snapshot'))).toEqual(before);
    },
    SLOW_TEST_MS
  );

  it(
    'of a project whose folder holds only an empty one with a companion',
    async () => {
      const project = await lab.project('installed');
      await rename(join(project, 'guides'), at('guides'));
      await mkdir(join(project, 'guides/sub'), { recursive: true });
      await writeFile(join(project, 'guides/._sub'), companion());
      expect(await exportSnapshot(project, at('snapshot'))).toMatchObject({ success: true });
    },
    SLOW_TEST_MS
  );
});

describe('the order: a `._X` that is made before its `X` would go', () => {
  /** What is made in a folder, by name */
  const order = (calls: readonly unknown[][], which: number): string[] =>
    calls.map((args) => basename(String(args[which])));

  it('a backup holds the companions and the texts, each after its file', async () => {
    await put(dir, 'from/X', 'x');
    await put(dir, 'from/._Y', MINE);
    await put(dir, 'from/sub/Z', 'z');
    await writeFile(at('from/._X'), companion());
    await writeFile(at('from/._sub'), companion());
    const spy = spyOn(fsp, 'copyFile');
    undo.push(() => spy.mockRestore());
    await copyDirectory(at('from'), at('to'), { overwrite: true });
    expect(await contentsBelow(at('to'))).toEqual(await contentsBelow(at('from')));
    expect(order(spy.mock.calls as unknown[][], 1)).toEqual(['X', 'Z', '._X', '._Y', '._sub']);
  });

  it(
    'an export',
    async () => {
      const project = await lab.project('installed');
      await put(project, '.claude/skills/mine/SKILL.md', 'x');
      await put(project, '.claude/skills/mine/._SKILL.md', MINE);
      const spy = spyOn(ReplaceGuard.prototype, 'copyEntry');
      undo.push(() => spy.mockRestore());
      const mine = (): string[] =>
        (spy.mock.calls as unknown[][])
          .map(([, dest]) => String(dest))
          .filter((dest) => dest.includes('skills/mine/'))
          .map((dest) => basename(dest));
      expect(await exportSnapshot(project, at('snapshot'))).toMatchObject({ success: true });
      expect(mine()).toEqual(['SKILL.md', '._SKILL.md']);
    },
    SLOW_TEST_MS
  );

  it.each([
    ['a text whose name macOS has taken then is named', companion(), true],
    ['another text of the user there is not', 'new words', false],
  ])(
    'what init puts back: %s',
    async (_what, there, isNamed) => {
      const MEMORY = '.claude/agent-memory/a/note.md';
      const project = await lab.project('installed');
      await put(project, MEMORY, 'x');
      await put(project, '.claude/agent-memory/a/._note.md', MINE);
      const real = ReplaceGuard.prototype.copyBack;
      const spy = spyOn(ReplaceGuard.prototype, 'copyBack').mockImplementation(async function (
        this: ReplaceGuard,
        source: string,
        dest: string
      ) {
        await real.call(this, source, dest);
        await writeFile(join(dirname(dest), `._${basename(dest)}`), there);
      });
      undo.push(() => spy.mockRestore());
      const { failure, output } = await lab.init(project);
      expect(failure).toBeNull();
      expect(await readFile(join(project, MEMORY), 'utf-8')).toBe('x');
      const note = 'macOS has a file of its own at .claude/agent-memory/a/._note.md now';
      expect(output.join('\n').includes(note)).toBe(isNamed);
    },
    SLOW_TEST_MS
  );
});
