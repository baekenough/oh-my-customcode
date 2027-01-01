/**
 * What a snapshot folder holds besides the plan of an export, above all the links that would not work
 * anywhere else, and a link whose way out of the project cannot be checked.
 */

import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';
import { lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { type ExportPlan, inspectSnapshotRest, planExport } from '../../../src/core/export-plan.js';

let root: string;
let project: string;
let snapshot: string;
let savedHome: string | undefined;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-export-rest-')));
  savedHome = process.env.HOME;
  process.env.HOME = join(root, 'home');
  project = join(root, 'project');
  snapshot = join(root, 'snapshot');
  await put(project, '.claude/agents/a.md', 'guides/a.md');
});

afterEach(async () => {
  mock.restore();
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  await rm(root, { recursive: true, force: true });
});

async function put(folder: string, ...paths: string[]): Promise<void> {
  for (const path of paths) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), path);
  }
}

const planned = (): Promise<ExportPlan> => planExport(project, snapshot);

type Call = (...args: unknown[]) => Promise<unknown>;

function intercept(
  name: 'lstat' | 'readdir' | 'realpath',
  stand: (real: Call, args: unknown[]) => Promise<unknown>
): void {
  const real = Reflect.get(fsp, name) as Call;
  spyOn(fsp, name as 'realpath').mockImplementation((async (...args: unknown[]) =>
    stand(real, args)) as typeof fsp.realpath);
}

const denied = (): Promise<never> =>
  Promise.reject(Object.assign(new Error('EACCES'), { code: 'EACCES' }));

describe('what the snapshot folder holds besides the plan', () => {
  it('lists it from the folders that are installed, what must not be shared first', async () => {
    await put(
      snapshot,
      '.claude/agents/a.md',
      '.claude/agents/z-own.md',
      '.claude/settings.local.json',
      'guides/a.md',
      'guides/server.pem',
      'CLAUDE.md',
      'outside-of-it.txt'
    );

    expect(await inspectSnapshotRest(await planned(), snapshot)).toEqual({
      files: [
        '.claude/settings.local.json',
        'guides/server.pem',
        '.claude/agents/z-own.md',
        'CLAUDE.md',
      ],
      leaving: [],
    });
  });

  it.each([
    ['is absolute', (): string => join(snapshot, '.claude/agents/a.md')],
    ['goes above the snapshot', (): string => '../../../outside.md'],
    [
      'comes back by the name of the snapshot',
      (): string => `../../../${basename(snapshot)}/.claude/agents/a.md`,
    ],
    ['leads to the snapshot folder itself', (): string => '../..'],
  ])('names a link that %s as leaving', async (_, target) => {
    await put(snapshot, '.claude/agents/a.md', 'guides/a.md');
    await symlink(target(), join(snapshot, '.claude/agents/way.md'));

    expect(await inspectSnapshotRest(await planned(), snapshot)).toEqual({
      files: [],
      leaving: [{ path: '.claude/agents/way.md', target: target() }],
    });
  });

  it.each([
    ['to its neighbour', 'a.md'],
    ['out of its folder and back', '../agents/a.md'],
    ['to nothing inside', 'gone.md'],
    ['to itself', 'way.md'],
  ])('lists a link %s like a file', async (_, target) => {
    await put(snapshot, '.claude/agents/a.md', 'guides/a.md');
    await symlink(target, join(snapshot, '.claude/agents/way.md'));

    expect(await inspectSnapshotRest(await planned(), snapshot)).toEqual({
      files: ['.claude/agents/way.md'],
      leaving: [],
    });
  });

  it('lists the rest when one folder cannot be read', async () => {
    await put(snapshot, '.claude/agents/own.md', '.claude/rules/own.md');
    const plan = await planned();
    intercept('readdir', (real, args) =>
      args[0] === join(snapshot, '.claude/agents') ? denied() : real(...args)
    );

    expect((await inspectSnapshotRest(plan, snapshot)).files).toEqual(['.claude/rules/own.md']);
  });

  describe('a name of the plan in another case', () => {
    beforeEach(() => put(snapshot, '.claude/agents/A.md', 'guides/a.md'));
    const asked = (): string => join(snapshot, '.claude/agents/a.md');

    it('is the planned file where the file system finds it by both names', async () => {
      const plan = await planned();
      const found = await lstat(join(snapshot, '.claude/agents/A.md'));
      intercept('lstat', (real, args) =>
        args[0] === asked() ? Promise.resolve(found) : real(...args)
      );

      expect((await inspectSnapshotRest(plan, snapshot)).files).toEqual([]);
    });

    it('is another file where the file system does not', async () => {
      const plan = await planned();
      intercept('lstat', (real, args) => (args[0] === asked() ? denied() : real(...args)));

      expect((await inspectSnapshotRest(plan, snapshot)).files).toEqual(['.claude/agents/A.md']);
    });
  });
});

describe('a link that reaches the project by another name of a folder above it', () => {
  const way = '.claude/agents/way.md';
  const alias = (): string => join(root, 'alias');

  beforeEach(async () => {
    await symlink('.', alias());
    await symlink(join(alias(), 'project/guides/a.md'), join(project, way));
  });

  it('is a link of the snapshot', async () => {
    const { entries, notExported } = await planned();

    expect(entries.get(way)).toEqual({ link: '../../guides/a.md' });
    expect(notExported).toEqual([]);
  });

  it('is left out as leading outside when that name cannot be resolved', async () => {
    intercept('realpath', (real, args) => (args[0] === alias() ? denied() : real(...args)));

    const { entries, notExported } = await planned();

    expect(entries.has(way)).toBe(false);
    expect(notExported).toMatchObject([{ path: way, reason: 'outside' }]);
  });
});
