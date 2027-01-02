/**
 * What `update` and `doctor` decide about files that omcustom does not ship any more. One table of
 * states goes through the pure function; the rest looks at a folder on disk.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { RunBackup } from '../../../src/core/replace-guard.js';
import {
  assertMovable,
  findRetiredUnits,
  moveUnit,
  type Ownership,
  planRetirement,
  type RetiredLists,
  type RetirementContext,
  type RetirementKind,
  UnitChangedError,
  type UnitOnDisk,
} from '../../../src/core/retirement.js';
import { contentsBelow, sha256 } from '../../helpers/loss-lab.js';
import { asRoot } from '../../helpers/replaced-files.js';

const SHIPPED = 'shipped once\n';
const HASH = sha256(SHIPPED);
const SKILL = '.claude/skills/agora';
const RTK = '.claude/skills/rtk-exec';
const LOCAL = '.claude/settings.local.json';
const LISTED = `${SKILL}/SKILL.md`;

const recorded: Ownership = { kind: 'records', hashOf: () => HASH };
const unitOnDisk = (change: Partial<UnitOnDisk> = {}): UnitOnDisk => ({
  kind: 'retired',
  path: SKILL,
  shipped: new Map([[LISTED, [HASH]]]),
  files: [{ path: LISTED, sha256: HASH, isLink: false, state: '' }],
  isLink: false,
  folders: '',
  ...change,
});

interface State {
  unit?: Partial<UnitOnDisk>;
  preserved?: { reason: string; isUnreadable: boolean };
  callers?: string[];
  ownership?: Ownership;
}
const plan = ({ unit, preserved, callers = [], ownership = recorded }: State) => {
  const context: RetirementContext = {
    units: [unitOnDisk(unit)],
    preserved: () => preserved ?? null,
    calls: { reasonsFor: () => callers.map((file) => ({ kind: 'named' as const, way: [file] })) },
    ownership,
  };
  const [decision] = planRetirement(context);
  if (decision === undefined) throw new Error('no decision');
  return decision.action === 'move' ? 'move' : decision.why;
};

const own = { files: [{ path: LISTED, sha256: sha256('mine'), isLink: false, state: '' }] };
const added = {
  files: [
    { path: LISTED, sha256: HASH, isLink: false, state: '' },
    { path: `${SKILL}/mine.sh`, sha256: HASH, isLink: false, state: '' },
  ],
};
const preserved = { reason: 'explicitly preserved', isUnreadable: false };
const rtk = { kind: 'rtk' as RetirementKind, path: RTK, shipped: new Map() };
const deprecated = { kind: 'deprecated' as RetirementKind };

describe('planRetirement', () => {
  // Several questions answered with yes: the first one in the order of the design decides
  it.each<[string, State, string]>([
    ['an unedited, recorded unit that nobody calls', {}, 'move'],
    [
      'one that the preserve settings name',
      { preserved, unit: own, callers: [LOCAL] },
      'preserved',
    ],
    ['one with an edited file', { unit: own, callers: [LOCAL] }, 'own'],
    ['one with a file more', { unit: added }, 'own'],
    ['one that is called', { callers: [LOCAL], unit: { problem: 'x' } }, 'called'],
    ['one that cannot be listed', { unit: { problem: 'EACCES' } }, 'place'],
    ['a link', { unit: { isLink: true } }, 'place'],
    [
      'one that the lockfile does not know',
      { ownership: { kind: 'records', hashOf: () => null } },
      'unproven',
    ],
    ['one with a lockfile that is damaged', { ownership: { kind: 'unknown' } }, 'unproven'],
    ['one in a project without records', { ownership: { kind: 'no-records' } }, 'move'],
    ['an edited one without records', { unit: own, ownership: { kind: 'no-records' } }, 'own'],
    ['a manifest that cannot be read', { preserved: { reason: 'x', isUnreadable: true } }, 'place'],
    [
      'a deprecated file: its hash is proof enough',
      { unit: deprecated, ownership: { kind: 'unknown' } },
      'move',
    ],
    ['an edited deprecated file', { unit: { ...deprecated, ...own } }, 'own'],
    [
      'a deprecated file without a list of hashes',
      { unit: { ...deprecated, shipped: new Map([[LISTED, []]]) } },
      'own',
    ],
    [
      'RTK, whatever is in it and recorded',
      { unit: { ...rtk, ...own }, ownership: { kind: 'unknown' } },
      'move',
    ],
    ['RTK as a link', { unit: { ...rtk, isLink: true } }, 'move'],
    ['RTK that is preserved', { unit: rtk, preserved }, 'preserved'],
    ['RTK that is called', { unit: rtk, callers: [LOCAL] }, 'called'],
    ['RTK that cannot be listed', { unit: { ...rtk, problem: 'EACCES' } }, 'place'],
  ])('%s', (_state, state, expected) => {
    expect(plan(state)).toBe(expected);
  });

  it('says which files hold the content of the user, and which settings file calls', () => {
    const [decision] = planRetirement({
      units: [unitOnDisk(added)],
      preserved: () => null,
      calls: { reasonsFor: () => [{ kind: 'named', way: [LOCAL] }] },
      ownership: recorded,
    });
    expect(decision).toMatchObject({ why: 'own', files: [`${SKILL}/mine.sh`] });
    const [called] = planRetirement({
      units: [unitOnDisk()],
      preserved: () => null,
      calls: { reasonsFor: () => [{ kind: 'named', way: [LOCAL] }] },
      ownership: recorded,
    });
    expect(called).toMatchObject({ reason: expect.stringContaining(`still named in ${LOCAL}`) });
  });
});

describe('on disk', () => {
  let project: string;
  beforeEach(async () => {
    project = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-retire-')));
  });
  afterEach(async () => {
    await chmod(join(project, SKILL), 0o755).catch(() => undefined);
    await rm(project, { recursive: true, force: true });
  });
  const put = async (path: string, content = SHIPPED): Promise<void> => {
    await mkdir(dirname(join(project, path)), { recursive: true });
    await writeFile(join(project, path), content);
  };
  const GO = '.claude/skills/go-best-practices';
  const RULE = '.claude/rules/SHOULD-agent-teams.md';
  const entry = (path: string) => ({ path, sha256: [HASH] });
  const lists: RetiredLists = {
    retired: [entry(LISTED), entry(`${SKILL}/a/b.md`), entry(`${GO}/CLAUDE.md`), entry(RULE)],
    deprecated: [{ path: RULE, sha256: [HASH, sha256('older')] }],
  };
  const isShippedNow = async (path: string): Promise<boolean> => path === GO;
  const units = () => findRetiredUnits(project, lists, isShippedNow);

  it('a folder is one unit when the package ships nothing in it, else each file is', async () => {
    for (const path of [LISTED, `${SKILL}/a/b.md`, `${GO}/CLAUDE.md`, `${GO}/SKILL.md`]) {
      await put(path);
    }
    expect(
      (await units()).map(({ path, files }) => [path, files.map((file) => file.path)])
    ).toEqual([
      [SKILL, [LISTED, `${SKILL}/a/b.md`]],
      [`${GO}/CLAUDE.md`, [`${GO}/CLAUDE.md`]],
    ]);
  });

  it('a path in both lists is judged once, with the hashes of the deprecated files', async () => {
    await put(RULE, 'older');
    const found = await units();
    expect(found.map(({ kind, path }) => [kind, path])).toEqual([['deprecated', RULE]]);
    expect(
      planRetirement({
        units: found,
        preserved: () => null,
        calls: { reasonsFor: () => [] },
        ownership: { kind: 'unknown' },
      })[0]?.action
    ).toBe('move');
  });

  it('nothing on disk, and an empty folder, are no unit', async () => {
    await mkdir(join(project, SKILL), { recursive: true });
    expect(await units()).toEqual([]);
  });

  it('moves a folder with one rename, dirs and links included, and hides instruction files', async () => {
    await put(LISTED);
    await put(`${SKILL}/a/CLAUDE.md`);
    await symlink('SKILL.md', join(project, SKILL, 'link.md'));
    const [unit] = await units();
    if (!unit) throw new Error('no unit');
    const backup = new RunBackup(project, '.omcustom-backup-', 'retired');

    const { destination } = await moveUnit(project, unit, backup);

    expect(destination).toBe(join(backup.dir, 'claude/skills/agora'));
    expect([...(await contentsBelow(destination))]).toEqual([
      ['SKILL.md', SHIPPED],
      ['a/CLAUDE.md.backup', SHIPPED],
      ['link.md', 'link:SKILL.md'],
    ]);
    expect(await units()).toEqual([]);
  });

  it.each([true, false])('says where each file is, hard links: %p', async (canLink) => {
    await put(LISTED);
    await put(`${SKILL}/CLAUDE.md`, 'rules');
    await put(`${SKILL}/a/AGENTS.md`, 'agents');
    // The name that the instruction file would get is taken
    await put(`${SKILL}/CLAUDE.md.backup`, 'older rules');
    await symlink('SKILL.md', join(project, SKILL, 'link.md'));
    const [unit] = await units();
    if (!unit) throw new Error('no unit');
    const refused = Object.assign(new Error('ENOTSUP: simulated'), { code: 'ENOTSUP' });
    const spy = canLink ? null : spyOn(fsp, 'link').mockRejectedValue(refused);
    try {
      const { files } = await moveUnit(project, unit, new RunBackup(project, '.omcustom-backup-'));
      const found = files.map(async ({ path, place }) => [path, await readFile(place, 'utf-8')]);
      expect(Object.fromEntries(await Promise.all(found))).toEqual({
        [LISTED]: SHIPPED,
        [`${SKILL}/CLAUDE.md`]: 'rules',
        [`${SKILL}/a/AGENTS.md`]: 'agents',
        [`${SKILL}/CLAUDE.md.backup`]: 'older rules',
      });
    } finally {
      spy?.mockRestore();
    }
  });

  it('a link moves itself; what it leads to stays as it is', async () => {
    await put('mine/CLAUDE.md', 'MINE');
    await mkdir(join(project, '.claude/skills'), { recursive: true });
    await symlink('../../mine', join(project, RTK));
    const [unit] = await units();
    if (!unit) throw new Error('no unit');
    await moveUnit(project, unit, new RunBackup(project, '.omcustom-backup-'));
    expect(await readFile(join(project, 'mine/CLAUDE.md'), 'utf-8')).toBe('MINE');
    expect(await units()).toEqual([]);
  });

  it.each<[string, (path: string) => Promise<void>]>([
    ['a new file next to it', () => put(`${SKILL}/a/new.md`, 'MINE')],
    ['an edit', () => put(LISTED, 'MINE')],
    [
      'a file of the same size and name',
      async () => {
        await rm(join(project, LISTED));
        await put(LISTED);
      },
    ],
    ['a file that is gone', () => rm(join(project, LISTED))],
  ])('stays after %s, and nothing is left in the backup', async (_what, change) => {
    await put(LISTED);
    await put(`${SKILL}/a/b.md`);
    const [unit] = await units();
    if (!unit) throw new Error('no unit');
    await change(project);
    const before = await contentsBelow(project);
    const moving = moveUnit(project, unit, new RunBackup(project, '.omcustom-backup-'));
    await expect(moving).rejects.toThrow(UnitChangedError);
    expect(await contentsBelow(project)).toEqual(before);
  });

  it.skipIf(asRoot)('one that cannot be listed says so', async () => {
    await put(LISTED);
    await chmod(join(project, SKILL), 0o111);
    const [unit] = await units();
    expect(unit?.problem).toContain('EACCES');
  });

  it.skipIf(asRoot)('assertMovable finds a closed folder before anything is written', async () => {
    await put(LISTED);
    const [unit] = await units();
    if (!unit) throw new Error('no unit');
    await assertMovable(project, unit);
    await chmod(join(project, '.claude/skills'), 0o555);
    await expect(assertMovable(project, unit)).rejects.toThrow('EACCES');
    await chmod(join(project, '.claude/skills'), 0o755);
  });

  it('a skills folder that is a link is not the place that omcustom made', async () => {
    await put('real/agora/SKILL.md');
    await mkdir(join(project, '.claude'));
    await symlink('../real', join(project, '.claude/skills'));
    const [unit] = await units();
    expect(unit?.problem).toBe('path goes through a symlinked directory');
  });

  it('a hard link is a file like any other', async () => {
    await put('elsewhere.md');
    await mkdir(join(project, SKILL), { recursive: true });
    await link(join(project, 'elsewhere.md'), join(project, LISTED));
    const [unit] = await units();
    if (!unit) throw new Error('no unit');
    await moveUnit(project, unit, new RunBackup(project, '.omcustom-backup-'));
    expect(await readFile(join(project, 'elsewhere.md'), 'utf-8')).toBe(SHIPPED);
  });
});
