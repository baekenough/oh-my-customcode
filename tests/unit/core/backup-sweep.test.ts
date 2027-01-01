/**
 * The sweep of a backup folder: which files of this run go, where the others are afterwards, and what
 * other programs can do meanwhile. What counts as proven is in backup-proofs.test.ts.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHECKING, type SweepOutcome, sweepBackup } from '../../../src/core/backup-sweep.js';
import { contentsBelow, filesBelow, put } from '../../helpers/loss-lab.js';
import { asRoot } from '../../helpers/replaced-files.js';

const { chmod, lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, stat, symlink, writeFile } =
  fsp;

let base: string;
let root: string;
const spies: { mockRestore(): void }[] = [];

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-sweep-')));
  root = join(base, 'run');
  await put(root, 'retired/claude/ours.md', 'ours');
  await put(root, 'retired/claude/skills/a/mine.md', 'mine');
});
afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  await chmod(join(root, 'retired/claude'), 0o755).catch(() => undefined);
  await rm(base, { recursive: true, force: true });
});

const OURS = 'retired/claude/ours.md';
const MINE = 'retired/claude/skills/a/mine.md';
const isOurs = async (_path: string, bytes: Buffer): Promise<boolean> =>
  bytes.toString() === 'ours';
const sweep = (places: string[], proves = isOurs): Promise<SweepOutcome> =>
  sweepBackup(
    root,
    places.map((place) => ({ path: `of ${place}`, place: join(root, place) })),
    proves
  );
const placesOf = ({ gone, stayed }: SweepOutcome): object => ({
  gone: gone.map(({ place }) => place.slice(root.length + 1)),
  stayed: stayed.map(({ place }) => place.slice(root.length + 1)),
});

describe('what goes', () => {
  it('a proven file, and the folders that are empty without it', async () => {
    await put(root, 'retired/claude/skills/b/c/deep.md', 'ours');
    const before = await stat(join(root, MINE));

    const outcome = await sweep([OURS, MINE, 'retired/claude/skills/b/c/deep.md']);

    expect(placesOf(outcome)).toEqual({
      gone: [OURS, 'retired/claude/skills/b/c/deep.md'],
      stayed: [MINE],
    });
    expect(await filesBelow(root)).toEqual([MINE]);
    expect(await readdir(join(root, 'retired/claude/skills'))).toEqual(['a']);
    const { ino, mtimeMs, mode } = await stat(join(root, MINE));
    expect({ ino, mtimeMs, mode }).toEqual({
      ino: before.ino,
      mtimeMs: before.mtimeMs,
      mode: before.mode,
    });
  });

  it('the folder of the run, when nothing is left in it, and nothing beside it', async () => {
    await rm(join(root, 'retired/claude/skills'), { recursive: true });
    await put(base, 'run-1/retired/claude/ours.md', 'ours');
    expect(placesOf(await sweep([OURS]))).toEqual({ gone: [OURS], stayed: [] });
    expect(await filesBelow(base)).toEqual(['run-1/retired/claude/ours.md']);
    expect(await readdir(base)).toEqual(['run-1']);
  });

  it('only what the run recorded: a file that appeared there stays, with its folder', async () => {
    await put(root, 'retired/claude/late.md', 'ours');
    await sweep([OURS, MINE]);
    expect(await filesBelow(root)).toEqual(['retired/claude/late.md', MINE]);
  });
});

describe('what stays, as it is', () => {
  it('everything, when nothing is proven: not one folder is touched', async () => {
    await mkdir(join(root, 'retired/empty'));
    const before = await contentsBelow(root);
    const outcome = await sweep([OURS, MINE], async () => false);
    expect(placesOf(outcome)).toEqual({ gone: [], stayed: [OURS, MINE] });
    expect(await contentsBelow(root)).toEqual(before);
    expect((await readdir(join(root, 'retired'))).sort()).toEqual(['claude', 'empty']);
  });

  it('a file whose proof fails with an error', async () => {
    const outcome = await sweep([OURS], () => Promise.reject(new Error('simulated')));
    expect(placesOf(outcome)).toEqual({ gone: [], stayed: [OURS] });
    expect(await filesBelow(root)).toEqual([OURS, MINE]);
  });

  it('a link, a folder, and what is not there', async () => {
    await put(base, 'outside.md', 'ours');
    await symlink(join(base, 'outside.md'), join(root, 'retired/link.md'));
    const places = ['retired/link.md', 'retired/claude', 'retired/gone.md'];
    expect(placesOf(await sweep(places))).toEqual({ gone: [], stayed: places });
    expect(await filesBelow(base)).toEqual([
      'outside.md',
      `run/${OURS}`,
      `run/${MINE}`,
      'run/retired/link.md',
    ]);
  });

  it('a file outside, which a linked folder leads to', async () => {
    await put(base, 'elsewhere/ours.md', 'ours');
    await symlink(join(base, 'elsewhere'), join(root, 'retired/linked'));
    const outcome = await sweep(['retired/linked/ours.md', '../elsewhere/ours.md']);
    expect(outcome.gone).toEqual([]);
    expect(await filesBelow(join(base, 'elsewhere'))).toEqual(['ours.md']);
  });

  it.skipIf(asRoot)('a file in a folder that nobody may write into', async () => {
    await chmod(join(root, 'retired/claude'), 0o555);
    expect(placesOf(await sweep([OURS]))).toEqual({ gone: [], stayed: [OURS] });
  });

  it('a proven file that cannot be deleted, under its name', async () => {
    const real = fsp.unlink;
    let refusals = 0;
    spies.push(
      spyOn(fsp, 'unlink').mockImplementation(async (path) => {
        // The first one is the proven file itself, the second one its spare name afterwards
        if (++refusals === 1) throw Object.assign(new Error('EPERM: simulated'), { code: 'EPERM' });
        return real(path);
      })
    );
    expect(placesOf(await sweep([OURS]))).toEqual({ gone: [], stayed: [OURS] });
    expect(await filesBelow(root)).toEqual([OURS, MINE]);
  });
});

/** Let `step` happen right after the first call of `name` on a path that `isMeant`. */
function after(
  name: 'readFile' | 'rename' | 'link',
  isMeant: (path: string) => boolean,
  step: (path: string) => Promise<void>
): void {
  const { readFile, rename: move, link } = fsp;
  const real = { readFile, rename: move, link }[name] as (...args: unknown[]) => Promise<unknown>;
  let isDone = false;
  const spy = spyOn(fsp, name) as unknown as {
    mockImplementation(call: (...args: unknown[]) => Promise<unknown>): { mockRestore(): void };
  };
  spies.push(
    spy.mockImplementation(async (...args) => {
      const result = await real(...args);
      if (!isDone && isMeant(String(args[0]))) {
        isDone = true;
        await step(String(name === 'rename' ? args[1] : args[0]));
      }
      return result;
    })
  );
}
const isPrivate = (path: string): boolean => path.includes(CHECKING);
const isPublic = (path: string): boolean => path === join(root, OURS);
/** As editors save: a new file takes the name */
async function saveAs(path: string, content: string): Promise<void> {
  await writeFile(join(base, 'editor.tmp'), content);
  await rename(join(base, 'editor.tmp'), path);
}
function refuseLinks(): void {
  const refused = Object.assign(new Error('ENOTSUP: simulated'), { code: 'ENOTSUP' });
  spies.push(spyOn(fsp, 'link').mockRejectedValue(refused));
}
const textsOf = async (): Promise<string[]> => [...(await contentsBelow(root)).values()].sort();

it('a file that is not proven is not touched at all', async () => {
  const calls = (['rename', 'link', 'unlink'] as const).map((name) => spyOn(fsp, name));
  spies.push(...calls);
  expect(placesOf(await sweep([MINE]))).toEqual({ gone: [], stayed: [MINE] });
  for (const spy of calls) expect(spy).not.toHaveBeenCalled();
});

describe('another program saves under the name', () => {
  it('after the file was read: its file stays there, whatever was proven', async () => {
    after('readFile', isPublic, (path) => saveAs(path, 'new words'));
    expect(placesOf(await sweep([OURS]))).toEqual({ gone: [], stayed: [OURS] });
    expect((await contentsBelow(root)).get(OURS)).toBe('new words');
  });

  it('after the file was taken away: that one goes, the new one stays', async () => {
    after('rename', isPublic, () => saveAs(join(root, OURS), 'new words'));
    expect(placesOf(await sweep([OURS]))).toEqual({ gone: [OURS], stayed: [] });
    expect((await contentsBelow(root)).get(OURS)).toBe('new words');
  });

  // C01: exFAT and some mounts cannot take a name only when it is free
  it.each([
    true,
    false,
  ])('before a changed file gets its name back: both stay (hard links: %p)', async (canLink) => {
    if (!canLink) refuseLinks();
    after('readFile', isPublic, (path) => writeFile(path, 'late words'));
    after('rename', isPublic, () => saveAs(join(root, OURS), 'new words'));

    const { gone, stayed } = await sweep([OURS]);

    expect(gone).toEqual([]);
    const [{ from, place } = { from: '', place: '' }] = stayed;
    expect(from).toBe(join(root, OURS));
    expect(place.startsWith(`${from}${CHECKING}`)).toBe(true);
    const contents = await contentsBelow(root);
    expect(contents.get(OURS)).toBe('new words');
    expect(contents.get(place.slice(root.length + 1))).toBe('late words');
  });
});

it('a file that changed after it was proven gets its name back, or is named without hard links', async () => {
  const change = (): void => after('readFile', isPublic, (path) => writeFile(path, 'late words'));
  change();
  expect(placesOf(await sweep([OURS]))).toEqual({ gone: [], stayed: [OURS] });
  expect(await textsOf()).toEqual(['late words', 'mine']);

  for (const spy of spies.splice(0)) spy.mockRestore();
  await writeFile(join(root, OURS), 'ours');
  refuseLinks();
  change();
  const [{ place } = { place: '' }] = (await sweep([OURS])).stayed;
  expect(isPrivate(place)).toBe(true);
  expect(await textsOf()).toEqual(['late words', 'mine']);
});

// C02: a program that follows the file to its private name
describe('another program saves under the private name', () => {
  it.each<[string, (path: string) => Promise<void>]>([
    ['another file', (path) => saveAs(path, 'new words')],
    ['words into this one', (path) => writeFile(path, 'new words')],
    ['as many letters into this one', (path) => writeFile(path, 'your')],
  ])('%s, after the last reading: it stays and is named', async (_name, save) => {
    after('readFile', isPrivate, save);
    const { gone, stayed } = await sweep([OURS]);
    expect(gone).toEqual([]);
    expect(isPrivate(stayed[0]?.place ?? '')).toBe(true);
    const [first, second] = await textsOf();
    expect(first).toBe('mine');
    expect(second).toMatch(/^(new words|your)$/);
  });

  it('the same bytes in another file: also kept, it is not the one that was read', async () => {
    after('readFile', isPrivate, (path) => saveAs(path, 'ours'));
    expect((await sweep([OURS])).gone).toEqual([]);
    expect(await textsOf()).toEqual(['mine', 'ours']);
  });

  it('while the file gets its name back: only its own second name goes', async () => {
    after('readFile', isPublic, (path) => writeFile(path, 'late words'));
    after('link', isPrivate, (path) => saveAs(path, 'new words'));
    expect(placesOf(await sweep([OURS]))).toEqual({ gone: [], stayed: [OURS] });
    expect((await contentsBelow(root)).get(OURS)).toBe('late words');
    expect(await textsOf()).toEqual(['late words', 'mine', 'new words']);
  });
});

/** File times as a file system tells them that counts in steps of `stepMs`. */
function countTimeInStepsOf(stepMs: number): void {
  const step = BigInt(stepMs) * 1_000_000n;
  const real = fsp.lstat as (...args: unknown[]) => Promise<unknown>;
  const spy = spyOn(fsp, 'lstat') as unknown as {
    mockImplementation(call: (...args: unknown[]) => Promise<unknown>): { mockRestore(): void };
  };
  spies.push(
    spy.mockImplementation(async (...args) => {
      const found = (await real(...args)) as Record<string, unknown>;
      for (const key of ['mtimeNs', 'ctimeNs']) {
        const time = found[key];
        if (typeof time === 'bigint')
          Object.defineProperty(found, key, { value: time - (time % step) });
      }
      return found;
    })
  );
}

describe('the time of a file moves in steps', () => {
  // Linux before 6.13 and exFAT: up to 10 ms; FAT: 2 s
  it.each([
    10, 2000,
  ])('of %d ms: a write of the same size after the last reading is seen', async (step) => {
    countTimeInStepsOf(step);
    after('readFile', isPrivate, (path) => writeFile(path, 'your'));
    const { gone, stayed } = await sweep([OURS]);
    expect(gone).toEqual([]);
    expect(isPrivate(stayed[0]?.place ?? '')).toBe(true);
    expect(await textsOf()).toEqual(['mine', 'your']);
  }, 20_000);

  it('a write that the time never tells of is found by the last reading', async () => {
    countTimeInStepsOf(1000 * 60 * 60 * 24 * 365 * 100);
    after('rename', isPublic, (path) => writeFile(path, 'your'));
    expect(placesOf(await sweep([OURS]))).toEqual({ gone: [], stayed: [OURS] });
    expect(await textsOf()).toEqual(['mine', 'your']);
  }, 20_000);

  it('all files are taken away before the one wait, and a kill in it leaves names that tell', async () => {
    const places = [OURS, 'retired/claude/skills/b/two.md', 'retired/CLAUDE.md.backup'];
    for (const place of places) await put(root, place, 'ours');
    let seen: string[] = [];
    after('readFile', isPrivate, async () => {
      seen = await filesBelow(root);
    });
    expect(placesOf(await sweep([...places, MINE]))).toEqual({ gone: places, stayed: [MINE] });
    expect(seen.filter((path) => !path.includes(CHECKING))).toEqual([MINE]);
    const names = seen
      .filter(isPrivate)
      .map((path) => path.replace(/\.checking-[0-9a-f]{12}$/, ''));
    expect(names.sort()).toEqual([...places].sort());
  });
});

it('a file that appears under the name while it is given back: the other name is reported', async () => {
  after('readFile', isPublic, (path) => writeFile(path, 'late words'));
  after('link', isPrivate, () => saveAs(join(root, OURS), 'new words'));
  const { gone, stayed } = await sweep([OURS]);
  expect(gone).toEqual([]);
  const [{ place } = { place: '' }] = stayed;
  expect(isPrivate(place)).toBe(true);
  const contents = await contentsBelow(root);
  expect(contents.get(place.slice(root.length + 1))).toBe('late words');
  expect(contents.get(OURS)).toBe('new words');
});

it('a file on another file system than the folder of the run is not touched', async () => {
  const real = fsp.lstat as (...args: unknown[]) => Promise<unknown>;
  const spy = spyOn(fsp, 'lstat') as unknown as {
    mockImplementation(call: (...args: unknown[]) => Promise<unknown>): { mockRestore(): void };
  };
  spies.push(
    spy.mockImplementation(async (...args) => {
      const found = (await real(...args)) as { dev: bigint };
      if (isPublic(String(args[0]))) Object.defineProperty(found, 'dev', { value: found.dev + 1n });
      return found;
    })
  );
  const moved = spyOn(fsp, 'rename');
  spies.push(moved);
  expect(placesOf(await sweep([OURS]))).toEqual({ gone: [], stayed: [OURS] });
  expect(moved).not.toHaveBeenCalled();
});

it('a file whose last reading fails stays under the private name, which is reported', async () => {
  const real = fsp.readFile as (...args: unknown[]) => Promise<unknown>;
  const spy = spyOn(fsp, 'readFile') as unknown as {
    mockImplementation(call: (...args: unknown[]) => Promise<unknown>): { mockRestore(): void };
  };
  spies.push(
    spy.mockImplementation(async (...args) => {
      if (isPrivate(String(args[0]))) throw new Error('EIO: simulated');
      return real(...args);
    })
  );
  const linked = spyOn(fsp, 'link');
  spies.push(linked);
  const { gone, stayed } = await sweep([OURS]);
  expect(gone).toEqual([]);
  expect(isPrivate(stayed[0]?.place ?? '')).toBe(true);
  expect(linked).not.toHaveBeenCalled();
});

it('a link that takes the place at the last moment stays a link', async () => {
  const mine = join(base, 'outside.md');
  await writeFile(mine, 'ours');
  const real = fsp.rename;
  spies.push(
    spyOn(fsp, 'rename').mockImplementationOnce(async (from, to) => {
      await rm(from);
      await symlink(mine, from);
      return real(from, to);
    })
  );
  const { gone, stayed } = await sweep([OURS]);
  expect(gone).toEqual([]);
  expect((await lstat(stayed[0]?.place ?? '')).isSymbolicLink()).toBe(true);
  expect((await stat(mine)).nlink).toBe(1);
});

it('a file that cannot be looked at any more is named where it is', async () => {
  const real = fsp.lstat;
  spies.push(
    spyOn(fsp, 'lstat').mockImplementation((async (path: string) => {
      if (path.includes(CHECKING)) throw new Error('EIO: simulated');
      return real(path);
    }) as typeof fsp.lstat)
  );
  const { gone, stayed } = await sweep([OURS]);
  expect(gone).toEqual([]);
  expect(await filesBelow(root)).toEqual([stayed[0]?.place.slice(root.length + 1) ?? '', MINE]);
  expect(stayed[0]?.place).toContain(CHECKING);
});

it('without hard links, a file that is not proven keeps its name too', async () => {
  refuseLinks();
  expect(placesOf(await sweep([MINE, OURS]))).toEqual({ gone: [OURS], stayed: [MINE] });
  expect(await filesBelow(root)).toEqual([MINE]);
});

it('a run that is killed while it looks leaves the file, and its name says where it was', async () => {
  let seen: string[] = [];
  after('readFile', isPrivate, async () => {
    seen = await filesBelow(root);
  });
  await sweep([OURS]);
  const [name = ''] = seen;
  expect(seen).toHaveLength(2);
  expect(name.split(CHECKING)[0]).toBe(OURS);
});
