/**
 * The `._X` files that macOS makes on exFAT and FAT32. They are no agents, no rules and no files of the
 * user, and everything else with such a name is the user's. Every test makes them itself, so none needs
 * such a disk.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { checkAgents, checkContexts, checkHooks, checkRules } from '../../../src/cli/doctor.js';
import { getAgents } from '../../../src/cli/list.js';
import { sweepBackup } from '../../../src/core/backup-sweep.js';
import { RunBackup } from '../../../src/core/replace-guard.js';
import * as retiredPaths from '../../../src/core/retired-template-paths.js';
import { assertUnchanged, findRetiredUnits } from '../../../src/core/retirement.js';
import * as shippedContent from '../../../src/core/shipped-content.js';
import { exportSnapshot } from '../../../src/core/sync.js';
import { update } from '../../../src/core/updater.js';
import { removeEmptyFolder, withoutCompanions } from '../../../src/utils/companion-files.js';
import { readSortedDirectory } from '../../../src/utils/fs.js';
import {
  backupFolders,
  contentsBelow,
  filesBelow,
  LOCKFILE,
  lab,
  put,
  sha256,
  useLossLab,
} from '../../helpers/loss-lab.js';
import {
  companion,
  removeFoldersAsMacos as foldersAsMacos,
  onPlatform as platformOf,
} from '../../helpers/macos-disk.js';
import { asRoot } from '../../helpers/replaced-files.js';

useLossLab();

const { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } = fsp;
const SHIPPED = 'shipped once\n';
const SLOW_TEST_MS = 60_000;

let dir: string;
const undo: (() => void)[] = [];
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-companion-')));
});
afterEach(async () => {
  for (const step of undo.splice(0)) step();
  await rm(dir, { recursive: true, force: true });
});

const onPlatform = (name: NodeJS.Platform): void => void undo.push(platformOf(name));
const write = async (path: string, content: string | Buffer): Promise<void> => {
  await mkdir(dirname(join(dir, path)), { recursive: true });
  await writeFile(join(dir, path), content);
};
/** Put a companion beside each of the files. */
const accompany = async (root: string, paths: readonly string[]): Promise<void> => {
  for (const path of paths) {
    await writeFile(join(root, dirname(path), `._${basename(path)}`), companion());
  }
};

const NAME = '._SKILL.md';
/** What is at the place of the companion; each time but the first, it is the user's. */
const CASES: [string, () => Promise<void>, 'skipIfRoot'?][] = [
  ['a text', () => write(NAME, 'my words')],
  ['the first four bytes only', () => write(NAME, companion().subarray(0, 4))],
  ['a header without parts', () => write(NAME, companion([]).subarray(0, 26))],
  ['a header that is cut off', () => write(NAME, companion().subarray(0, 40))],
  [
    'a list of parts that is cut off',
    () =>
      write(
        NAME,
        companion([
          [9, 50, 0],
          [2, 50, 0],
        ]).subarray(0, 40)
      ),
  ],
  ['a part that is not in the file', () => write(NAME, companion([[9, 38, 4059]]))],
  ['a part without a kind', () => write(NAME, companion([[0, 38, 4058]]))],
  ['a part that lies in the list', () => write(NAME, companion([[9, 26, 4070]]))],
  [
    'words between two parts',
    () =>
      write(
        NAME,
        companion([
          [9, 0x32, 0xea0],
          [2, 0xee2, 0x11e],
        ])
      ),
  ],
  [
    'two parts at one place, and words behind them',
    () =>
      write(
        NAME,
        companion([
          [9, 50, 2000],
          [2, 50, 2046],
        ])
      ),
  ],
  [
    'a part that begins after a gap, and ends behind the file',
    () =>
      write(
        NAME,
        companion([
          [9, 50, 2000],
          [2, 3000, 2046],
        ])
      ),
  ],
  [
    'words behind the last part',
    () => write(NAME, Buffer.concat([companion(), Buffer.from('my words')])),
  ],
  [
    'more parts than macOS writes',
    () =>
      write(
        NAME,
        companion(Array.from({ length: 17 }, (_, n) => [9, 230 + n, n < 16 ? 1 : 3850] as const))
      ),
  ],
  ['another filler in the header', () => write(NAME, companion().fill('Mine', 8, 24))],
  ['a folder', () => mkdir(join(dir, NAME))],
  [
    'a link to such a file',
    async () => {
      await write('elsewhere/data.bin', companion());
      await symlink('elsewhere/data.bin', join(dir, NAME));
    },
  ],
  [
    'a file that cannot be read',
    async () => {
      await write(NAME, companion());
      await chmod(join(dir, NAME), 0o000);
    },
    'skipIfRoot',
  ],
];

describe('withoutCompanions', () => {
  const namesIn = async (): Promise<string[]> =>
    (await withoutCompanions(dir, await readdir(dir, { withFileTypes: true })))
      .map(({ name }) => name)
      .sort();

  it('passes over the companion of a file and of a folder', async () => {
    await write('SKILL.md', SHIPPED);
    await write('sub/a.md', SHIPPED);
    await accompany(dir, ['SKILL.md', 'sub']);
    await write('._last', companion([[9, 38, 4058]]));
    await write('last', '');
    expect(await namesIn()).toEqual(['SKILL.md', 'last', 'sub']);
  });

  it('reads the head only, not a file of any size', async () => {
    await write('SKILL.md', SHIPPED);
    await accompany(dir, ['SKILL.md']);
    const spy = spyOn(fsp, 'readFile');
    undo.push(() => spy.mockRestore());
    expect(await namesIn()).toEqual(['SKILL.md']);
    expect(spy).not.toHaveBeenCalled();
  });

  it('keeps a file of that form under another name', async () => {
    await write('SKILL.md', SHIPPED);
    await write('a-SKILL.md', companion());
    expect(await namesIn()).toEqual(['SKILL.md', 'a-SKILL.md']);
  });

  for (const [what, make, skip] of CASES) {
    it.skipIf(skip !== undefined && asRoot)(`keeps ${what}`, async () => {
      await write('SKILL.md', SHIPPED);
      await make();
      expect(await namesIn()).toContain(NAME);
    });
  }

  it.each([
    ['no partner', async () => undefined],
    ['a partner in other letters', () => write('skill.MD', SHIPPED)],
    ['a partner that is a link', () => symlink('nowhere', join(dir, 'SKILL.md'))],
    ['a partner in another folder', () => write('sub/SKILL.md', SHIPPED)],
  ])('keeps one with %s', async (_what, make) => {
    await write(NAME, companion());
    await make();
    expect(await namesIn()).toContain(NAME);
  });

  // macOS makes one for a link too
  it.each([
    ['what macOS made', companion(), false],
    ['a text of the user', 'my words', true],
  ])('a list beside a link: %s', async (_what, beside, isListed) => {
    await symlink('nowhere', join(dir, 'SKILL.md'));
    await write(NAME, beside);
    await write('._alone', companion());
    const names = (await readSortedDirectory(dir)).map(({ name }) => name);
    expect(names).toEqual(['._alone', ...(isListed ? [NAME] : []), 'SKILL.md'].sort());
  });
});

describe('a retired folder', () => {
  const SKILL = '.claude/skills/agora';
  const LISTED = `${SKILL}/SKILL.md`;
  const lists = { retired: [{ path: LISTED, sha256: [sha256(SHIPPED)] }], deprecated: [] };
  const filesOfUnit = async (project: string): Promise<string[]> => {
    const [unit] = await findRetiredUnits(project, lists, async () => false);
    return (unit?.files ?? []).map(({ path }) => basename(path));
  };

  it('on macOS, holds nothing of the user when only companions are beside the file', async () => {
    onPlatform('darwin');
    await write(LISTED, SHIPPED);
    await accompany(dir, [LISTED]);
    expect(await filesOfUnit(dir)).toEqual(['SKILL.md']);
  });

  it('names the companion of a link, which a list passes over', async () => {
    onPlatform('darwin');
    await write(LISTED, SHIPPED);
    await symlink('SKILL.md', join(dir, SKILL, 'alias.md'));
    await write(`${SKILL}/._alias.md`, companion());
    expect(await filesOfUnit(dir)).toEqual(['._alias.md', 'SKILL.md', 'alias.md']);
  });

  it('elsewhere stays: nobody removes the companions together with their files', async () => {
    onPlatform('linux');
    await write(LISTED, SHIPPED);
    await accompany(dir, [LISTED]);
    expect(await filesOfUnit(dir)).toEqual([NAME, 'SKILL.md']);
  });

  for (const [what, make, skip] of CASES) {
    it.skipIf(skip !== undefined && asRoot)(`stays when ${what} is beside the file`, async () => {
      onPlatform('darwin');
      const project = dir;
      await write(LISTED, SHIPPED);
      dir = join(project, SKILL);
      await make();
      dir = project;
      const files = await findRetiredUnits(project, lists, async () => false);
      const isListed = files[0]?.files.some(({ path }) => path === `${SKILL}/${NAME}`);
      // An empty folder holds no text; it moves with the others, as before
      expect(isListed).toBe(what !== 'a folder');
    });
  }

  it('stays when the companion becomes a text of the user after the plan', async () => {
    onPlatform('darwin');
    await write(LISTED, SHIPPED);
    await accompany(dir, [LISTED]);
    const [unit] = await findRetiredUnits(dir, lists, async () => false);
    if (unit === undefined) throw new Error('no unit');
    await assertUnchanged(dir, unit);
    await write(`${SKILL}/${NAME}`, 'my words');
    await expect(assertUnchanged(dir, unit)).rejects.toThrow('it changed during this run');
  });

  /** A project with a file that no release ships any more, and a `._` file beside it. */
  async function withRetired(path: string, beside: string | Buffer): Promise<string> {
    const project = await lab.project('installed');
    await put(project, path, SHIPPED);
    await writeFile(join(project, dirname(path), NAME), beside);
    const lock = JSON.parse(await readFile(join(project, LOCKFILE), 'utf-8'));
    lock.files[path] = {
      templateHash: sha256(SHIPPED),
      size: SHIPPED.length,
      component: path.startsWith('guides/') ? 'guides' : 'skills',
    };
    await writeFile(join(project, LOCKFILE), JSON.stringify(lock, null, 2));
    const spy = spyOn(retiredPaths, 'loadRetiredTemplatePaths').mockResolvedValue([
      { path, sha256: [sha256(SHIPPED)] },
    ]);
    undo.push(() => spy.mockRestore());
    const list = await shippedContent.loadShippedContent();
    const files = { ...list.files, [path]: [sha256(SHIPPED)] };
    const content = spyOn(shippedContent, 'loadShippedContent').mockResolvedValue({
      ...list,
      files,
    });
    undo.push(() => content.mockRestore());
    return project;
  }

  it(
    'goes with the update on macOS, and no backup folder hides a companion',
    async () => {
      const project = await withRetired(LISTED, companion());
      await lab.run(project, async () => {
        const result = await update({ targetDir: project });
        expect(result.success).toBe(true);
        const isMacos = process.platform === 'darwin';
        expect(result.orphanRetirement?.removed).toEqual(isMacos ? [LISTED] : []);
        const named = JSON.stringify(result.orphanRetirement?.preserved);
        expect(named.includes(NAME)).toBe(!isMacos);
        const companions = (await filesBelow(project)).filter((path) => path.includes('._'));
        expect(companions).toEqual(isMacos ? [] : [`${SKILL}/${NAME}`]);
      });
      // Only the lockfile of the test itself can have a copy
      for (const folder of await backupFolders(project)) {
        expect(
          (await filesBelow(join(project, folder))).filter((p) => p.includes('agora'))
        ).toEqual([]);
      }
    },
    SLOW_TEST_MS
  );

  it(
    'keeps a text of the user, and names it',
    async () => {
      const project = await withRetired(LISTED, 'my words');
      await lab.run(project, async () => {
        const { orphanRetirement } = await update({ targetDir: project });
        expect(orphanRetirement?.removed).toEqual([]);
        expect(JSON.stringify(orphanRetirement?.preserved)).toContain(NAME);
      });
      expect(await readFile(join(project, SKILL, NAME), 'utf-8')).toBe('my words');
    },
    SLOW_TEST_MS
  );

  it(
    'of a skill that is shipped keeps a text of the user when its only other file goes',
    async () => {
      removeFoldersAsMacos();
      const OLD = 'guides/agent-eval/old/over.md';
      const project = await withRetired(OLD, 'my words');
      await lab.run(project, async () => {
        const { orphanRetirement } = await update({ targetDir: project });
        expect(orphanRetirement?.removed).toEqual([OLD]);
      });
      expect(await readFile(join(project, dirname(OLD), NAME), 'utf-8')).toBe('my words');
    },
    SLOW_TEST_MS
  );
});

const removeFoldersAsMacos = (): void => void undo.push(foldersAsMacos());

describe('an empty folder', () => {
  beforeEach(removeFoldersAsMacos);

  it('goes, also with what macOS left in it', async () => {
    await write('a/._gone.md', companion());
    await removeEmptyFolder(join(dir, 'a'));
    expect(await readdir(dir)).toEqual([]);
  });

  for (const [what, make, skip] of CASES) {
    it.skipIf(skip !== undefined && asRoot)(`is none with ${what}`, async () => {
      await make();
      const before = await readdir(dir);
      await expect(removeEmptyFolder(dir)).rejects.toMatchObject({ code: 'ENOTEMPTY' });
      expect(await readdir(dir)).toEqual(before);
    });
  }

  const isOurs = async (_path: string, bytes: Buffer): Promise<boolean> =>
    bytes.toString() === SHIPPED;
  const sweep = (...paths: string[]) =>
    sweepBackup(
      dir,
      paths.map((path) => ({ path, place: join(dir, path) })),
      isOurs
    );

  it('of a backup keeps a text of the user when the other files go', async () => {
    await write('retired/rtk/SKILL.md', SHIPPED);
    await write('retired/rtk/._note', 'my words');
    await write('retired/rtk/docs/._two', 'more words');
    const { gone } = await sweep('retired/rtk/SKILL.md', 'retired/rtk/._note');
    expect(gone.map(({ path }) => path)).toEqual(['retired/rtk/SKILL.md']);
    expect([...(await contentsBelow(dir)).values()].sort()).toEqual(['more words', 'my words']);
  });

  it('of a backup keeps what the run named as kept, whatever it is', async () => {
    await write('retired/rtk/SKILL.md', SHIPPED);
    await write('retired/rtk/._lost.md', companion());
    await write('retired/rtk/sub/gone.md', SHIPPED);
    const all = ['SKILL.md', '._lost.md', 'sub/gone.md'].map((name) => `retired/rtk/${name}`);
    const { stayed } = await sweep(...all);
    expect(stayed.map(({ path }) => path)).toEqual(['retired/rtk/._lost.md']);
    expect(await filesBelow(dir)).toEqual(['retired/rtk/._lost.md']);
    expect(await readdir(join(dir, 'retired/rtk'))).toEqual(['._lost.md']);
  });

  it('that a run made for its backup stays when a text of the user appeared in it', async () => {
    const backup = new RunBackup(dir, '.omcustom-backup-');
    const folder = await backup.claim();
    await writeFile(join(folder, '._note'), 'my words');
    await backup.removeEmpty();
    expect(await readFile(join(folder, '._note'), 'utf-8')).toBe('my words');
  });
});

describe('the commands do not count companions', () => {
  it(
    'doctor and list',
    async () => {
      const project = await lab.project('installed');
      const say = async (): Promise<string[]> => {
        const checks = [checkAgents, checkRules, checkContexts, checkHooks];
        const results = await Promise.all(checks.map((check) => check(project)));
        const agents = await getAgents(project);
        return [...results.map(({ message }) => message), agents.map(({ name }) => name).join()];
      };
      const before = await say();
      const folders = ['agents', 'rules', 'contexts', 'hooks', 'hooks/scripts'];
      for (const folder of folders.map((name) => `.claude/${name}`)) {
        const names = (await readSortedDirectory(join(project, folder))).map(({ name }) => name);
        await accompany(
          project,
          names.map((name) => `${folder}/${name}`)
        );
      }
      expect(await say()).toEqual(before);
    },
    SLOW_TEST_MS
  );

  it(
    'init, when it names what the preserve settings kept before',
    async () => {
      const GUIDE = 'guides/agent-eval/README.md';
      const project = await lab.project('installed');
      await put(project, GUIDE, 'MINE');
      await accompany(project, [GUIDE]);
      const config = JSON.parse(await readFile(join(project, '.omcustomrc.json'), 'utf-8'));
      config.preserveFiles = ['guides/agent-eval'];
      await writeFile(join(project, '.omcustomrc.json'), JSON.stringify(config));
      const { failure, output } = await lab.init(project);
      expect(failure).toBeNull();
      expect(output.join('\n')).toContain(`${GUIDE} -> `);
      expect(output.join('\n')).not.toContain('._README.md');
    },
    SLOW_TEST_MS
  );

  it(
    'the export, in its second run',
    async () => {
      const project = await lab.project('installed');
      const target = join(dir, 'snapshot');
      expect(await exportSnapshot(project, target)).toMatchObject({ success: true });
      await accompany(target, ['CLAUDE.md', '.claude/rules', '.claude/rules/MUST-safety.md']);
      const second = await exportSnapshot(project, target);
      expect(second).toMatchObject({ success: true });
      expect(JSON.stringify(second)).not.toContain('._');
    },
    SLOW_TEST_MS
  );
});
