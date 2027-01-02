/**
 * The lock of a project folder: one holder at a time, takeover only from a process that is gone, and
 * nothing left behind that the next run cannot repair, wherever a run is killed.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import {
  assertNoInterruptedInit,
  findBusyLock,
  INIT_MARKER,
  InterruptedInitError,
  LOCK_FILE,
  type LockRecord,
  ProjectBusyError,
  ProjectLockError,
  withProjectLock,
} from '../../../src/core/project-lock.js';
import { atEveryFileOp, runWithPlan } from '../../helpers/kill-at.js';
import { waitFor } from '../../helpers/wait-for.js';

const CHILD = join(import.meta.dir, '../../fixtures/project-lock-child.ts');
const WORKER = join(import.meta.dir, '../../fixtures/project-lock-worker.ts');
const SLOW_TEST_MS = 120_000;
const OLD_ID = '11111111-1111-4111-8111-111111111111';
const isRoot = process.getuid?.() === 0;

let root: string;
let project: string;
/** The process id space of this process, as the lock records it */
let space: string;
let deadPid: number;

const lockPath = (dir = project): string => join(dir, LOCK_FILE);
const names = async (dir = project): Promise<string[]> => (await readdir(dir)).sort();
const readLock = async (dir = project): Promise<LockRecord> =>
  JSON.parse(await readFile(lockPath(dir), 'utf-8'));

function recordOf(changes: Partial<LockRecord> = {}): LockRecord {
  return {
    schemaVersion: 1,
    runId: OLD_ID,
    pid: deadPid,
    host: hostname(),
    space,
    processStart: '',
    startedAt: '2020-01-01T00:00:00.000Z',
    command: 'update',
    ...changes,
  };
}

const putLock = (changes: Partial<LockRecord> = {}, dir = project): Promise<void> =>
  writeFile(lockPath(dir), JSON.stringify(recordOf(changes)));

/** What taking the lock ends with: `held`, or the reason why not */
async function attempt(dir = project): Promise<string> {
  try {
    return await withProjectLock(dir, 'test', async () => 'held');
  } catch (err) {
    if (err instanceof ProjectBusyError) return err.reason;
    throw err;
  }
}

const failure = (run: () => Promise<unknown>): Promise<unknown> =>
  run().then(
    () => null,
    (err: unknown) => err
  );

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-project-lock-')));
  project = join(root, 'project');
  await mkdir(project);
  space = await withProjectLock(project, 'test', async () => (await readLock()).space);
  const gone = Bun.spawn(['true']);
  await gone.exited;
  deadPid = gone.pid;
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('taking the lock', () => {
  it('writes a complete record and removes it at the end', async () => {
    const record = await withProjectLock(project, 'update', () => readLock());

    expect(record).toEqual({
      schemaVersion: 1,
      runId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      pid: process.pid,
      host: hostname(),
      space: expect.any(String),
      processStart: expect.any(String),
      startedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
      command: 'update',
    });
    expect(await names()).toEqual([]);
  });

  it('removes it after an error too, and passes the error on', async () => {
    const error = await failure(() =>
      withProjectLock(project, 'test', async () => {
        throw new Error('mine');
      })
    );
    expect((error as Error).message).toBe('mine');
    expect(await names()).toEqual([]);
  });

  it('leaves a lock alone at the end that is not its own any more', async () => {
    await withProjectLock(project, 'test', () => putLock());
    expect((await readLock()).runId).toBe(OLD_ID);
  });

  it('is one lock for a folder and a link to it', async () => {
    const alias = join(root, 'alias');
    await symlink(project, alias);
    await putLock({ pid: 1 });
    expect(await attempt(alias)).toBe('running');
  });

  it('is shared by a nested call, also by another path of the folder', async () => {
    const alias = join(root, 'alias');
    await symlink(project, alias);
    const inner = await withProjectLock(project, 'outer', () =>
      withProjectLock(alias, 'inner', () => readLock())
    );
    expect(inner.command).toBe('outer');
    expect(await names()).toEqual([]);
  });

  it('is not shared by work that goes on after the call has ended', async () => {
    const done = Promise.withResolvers<void>();
    let late: Promise<string> | undefined;
    await withProjectLock(project, 'test', async () => {
      late = done.promise.then(() => attempt());
    });
    await putLock({ pid: 1 });
    done.resolve();
    expect(await late).toBe('running');
  });

  it('excludes two calls in one process that do not share it', async () => {
    const inside = Promise.withResolvers<void>();
    const end = Promise.withResolvers<void>();
    const first = withProjectLock(project, 'first', async () => {
      inside.resolve();
      await end.promise;
    });
    await inside.promise;
    expect(await attempt()).toBe('running');
    end.resolve();
    await first;
    expect(await attempt()).toBe('held');
  });

  it(
    'gives it to one of many calls in one process, also when it was abandoned',
    async () => {
      for (let round = 0; round < 20; round++) {
        if (round % 2 === 1) await putLock();
        const end = Promise.withResolvers<void>();
        // No time says when all have tried: each call reports that it has the lock, or has ended
        const tried = Promise.withResolvers<void>();
        let holders = 0;
        let ended = 0;
        const report = (): void => {
          if (holders + ended === 20) tried.resolve();
        };
        const calls = Array.from({ length: 20 }, () =>
          withProjectLock(project, 'test', async () => {
            holders++;
            report();
            await end.promise;
          })
            .then(
              () => 'held',
              (err: ProjectBusyError) => err.reason
            )
            .finally(() => {
              ended++;
              report();
            })
        );
        await tried.promise;
        expect(holders).toBe(1);
        end.resolve();
        const ends = await Promise.all(calls);
        expect(ends.filter((reason) => reason === 'held')).toHaveLength(1);
        expect(await names()).toEqual([]);
      }
    },
    SLOW_TEST_MS
  );
});

describe('a lock that is there', () => {
  it('is taken over when its process is gone, and the new record is complete', async () => {
    await putLock();
    const record = await withProjectLock(project, 'test', () => readLock());
    expect(record).toMatchObject({ pid: process.pid, command: 'test' });
    expect(await names()).toEqual([]);
  });

  it.each([
    ['of a living process, however old it is', { pid: process.ppid }, 'running'],
    ['of a process that may not be signalled', { pid: 1 }, 'running'],
    ['of another host', { host: 'elsewhere.example' }, 'other-host'],
    ['of another process id space', { space: 'pid:[4026539999]' }, 'other-host'],
  ] as const)('is busy when it is %s', async (_name, changes, reason) => {
    await putLock(changes);
    const before = await readFile(lockPath(), 'utf-8');

    const error = await failure(() => withProjectLock(project, 'test', async () => 'held'));

    expect(error).toBeInstanceOf(ProjectBusyError);
    expect(error).toMatchObject({ reason, path: lockPath(), record: recordOf(changes) });
    expect(await readFile(lockPath(), 'utf-8')).toBe(before);
    expect(await names()).toEqual([LOCK_FILE]);
  });

  it.each([
    ['empty', ''],
    ['cut off', '{"schemaVersion":1,"runId"'],
    ['of a later format', JSON.stringify({ schemaVersion: 2 })],
    ['with a run id that is a path', JSON.stringify({ runId: '../../x' })],
    ['with a process id that means a group', JSON.stringify({ pid: 0 })],
  ])('is busy when it is %s', async (_name, text) => {
    const changed = text.startsWith('{"schemaVersion":1') ? null : text && JSON.parse(text);
    await writeFile(lockPath(), changed ? JSON.stringify({ ...recordOf(), ...changed }) : text);

    const error = await failure(() => withProjectLock(project, 'test', async () => 'held'));

    expect(error).toMatchObject({ reason: 'unreadable', record: null });
    expect(await names()).toEqual([LOCK_FILE]);
  });

  it.each(['folder', 'broken link', 'link'])('is busy when it is a %s', async (kind) => {
    if (kind === 'folder') await mkdir(lockPath());
    else await symlink(join(root, 'target'), lockPath());
    if (kind === 'link') await writeFile(join(root, 'target'), JSON.stringify(recordOf()));
    expect(await attempt()).toBe('unreadable');
    expect(await names()).toEqual([LOCK_FILE]);
  });

  it.skipIf(isRoot)('is busy when it may not be read', async () => {
    await putLock();
    await chmod(lockPath(), 0);
    expect(await attempt()).toBe('unreadable');
  });

  it('that names this process with a run it does not know is busy: a worker can hold it', async () => {
    await putLock({ pid: process.pid });
    expect(await attempt()).toBe('running');
    await putLock({ pid: process.pid, processStart: '' });
    expect(await attempt()).toBe('running');
    expect((await readLock()).runId).toBe(OLD_ID);
  });

  it('that names this process with another start is taken over: a container that started again', async () => {
    // As Linux says it; the name of a program can hold spaces and parentheses
    const stat = (ticks: number) => `1 (a ) b) S ${'0 '.repeat(18)}${ticks} 0 0`;
    const starts = new Map([[process.pid, 182]]);
    const realRead = fsp.readFile;
    const spy = spyOn(fsp, 'readFile').mockImplementation((async (path: string, how: 'utf-8') => {
      if (path === '/proc/sys/kernel/random/boot_id') return 'boot-1\n';
      const pid = /^\/proc\/(\d+)\/stat$/.exec(path)?.[1];
      return pid === undefined ? realRead(path, how) : stat(starts.get(Number(pid)) ?? 0);
    }) as typeof fsp.readFile);
    try {
      const own = await withProjectLock(project, 'test', () => readLock());
      expect(own.processStart).toBe('boot-1 182');
      await putLock({ pid: process.pid, processStart: 'boot-1 182' });
      expect(await attempt()).toBe('running');
      await putLock({ pid: process.pid, processStart: 'boot-1 148' });
      expect(await attempt()).toBe('held');
      // Another process got the id since
      starts.set(1, 7);
      await putLock({ pid: 1, processStart: 'boot-1 7' });
      expect(await attempt()).toBe('running');
      await putLock({ pid: 1, processStart: 'boot-0 7' });
      expect(await attempt()).toBe('held');
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps a worker thread out: nothing is written, and the lock stays', async () => {
    await writeFile(join(project, 'doc.md'), 'original');
    await withProjectLock(project, 'init', async () => {
      const before = await readLock();
      const worker = new Worker(WORKER, { workerData: project });
      const said = await new Promise((resolve) => worker.on('message', resolve));
      await worker.terminate();
      expect(said).toContain("'init' is running in");
      expect(await readFile(join(project, 'doc.md'), 'utf-8')).toBe('original');
      expect(await readLock()).toEqual(before);
    });
    expect(await names()).toEqual(['doc.md']);
  });

  it('looks again before it takes over: another run was faster', async () => {
    await putLock();
    const realLink = fsp.link;
    let second: Promise<unknown> | undefined;
    const stop = Promise.withResolvers<void>();
    const spy = spyOn(fsp, 'link').mockImplementation(async (from, to) => {
      // Our run has read the old lock. Now another one takes it over completely
      if (second === undefined && String(to).endsWith(`.after-${OLD_ID}`)) {
        const held = Promise.withResolvers<void>();
        second = withProjectLock(project, 'faster', () => {
          held.resolve();
          return stop.promise;
        });
        await held.promise;
      }
      return realLink(from, to);
    });
    try {
      expect(await attempt()).toBe('running');
      expect((await readLock()).command).toBe('faster');
      expect(await names()).toEqual([LOCK_FILE]);
    } finally {
      spy.mockRestore();
      stop.resolve();
      await second;
    }
    expect(await names()).toEqual([]);
  });

  it('stays busy while another run takes it over, and names both files', async () => {
    await putLock();
    const after = `${LOCK_FILE}.after-${OLD_ID}`;
    await writeFile(join(project, after), JSON.stringify(recordOf({ pid: 1 })));

    const error = await failure(() => withProjectLock(project, 'test', async () => 'held'));

    expect(error).toMatchObject({
      reason: 'takeover',
      files: [lockPath(), join(project, after)],
    });
    expect(await names()).toEqual([LOCK_FILE, after]);
  });
});

describe('what earlier runs left', () => {
  const OTHER_ID = '22222222-2222-4222-8222-222222222222';
  const temporary = (id: string): string => `${LOCK_FILE}.${id}.tmp`;

  it('goes when its process is gone, and nothing else does', async () => {
    const put = (name: string, text: string): Promise<void> => writeFile(join(project, name), text);
    await put(temporary(OLD_ID), JSON.stringify(recordOf()));
    await put(temporary(OTHER_ID), JSON.stringify(recordOf({ runId: OTHER_ID, pid: 1 })));
    await put(`${LOCK_FILE}.after-${OLD_ID}`, JSON.stringify(recordOf()));
    await put(`${LOCK_FILE}.notes.tmp`, JSON.stringify(recordOf()));
    await put('.omcustom-lock-notes', 'mine');

    expect(await attempt()).toBe('held');

    expect(await names()).toEqual([
      '.omcustom-lock-notes',
      temporary(OTHER_ID),
      `${LOCK_FILE}.notes.tmp`,
    ]);
  });
});

describe('the marker of an interrupted init', () => {
  it.each(['file', 'broken link'])('that is a %s stops a run', async (kind) => {
    const marker = join(project, INIT_MARKER);
    await (kind === 'file' ? writeFile(marker, '') : symlink('nowhere', marker));
    let ran = false;

    const error = await failure(() =>
      withProjectLock(project, 'update', async () => {
        ran = true;
      })
    );

    expect(error).toBeInstanceOf(InterruptedInitError);
    expect((error as InterruptedInitError).path).toBe(marker);
    expect(ran).toBe(false);
    expect(await names()).toEqual([INIT_MARKER]);
    expect(await failure(() => assertNoInterruptedInit(project))).toBeInstanceOf(
      InterruptedInitError
    );
  });

  it('is let through for init', async () => {
    await writeFile(join(project, INIT_MARKER), '');
    const run = withProjectLock(project, 'init', async () => 'held', { marker: 'allow' });
    expect(await run).toBe('held');
  });
});

describe('a folder that cannot be locked', () => {
  it.skipIf(isRoot)('is named with the reason when it is read-only', async () => {
    await chmod(project, 0o555);
    const error = await failure(() => attempt());
    await chmod(project, 0o755);
    expect(error).toBeInstanceOf(ProjectLockError);
    expect(error).toMatchObject({ project, reason: expect.stringContaining('EACCES') });
  });

  it('is named when it does not exist', async () => {
    expect(await failure(() => attempt(join(root, 'none')))).toBeInstanceOf(ProjectLockError);
  });

  it('keeps no part of a lock when the disk is full', async () => {
    const full = Object.assign(new Error('ENOSPC: no space left'), { code: 'ENOSPC' });
    const spy = spyOn(fsp, 'link').mockRejectedValue(full);
    const error = await failure(() => attempt());
    spy.mockRestore();
    expect(error).toBeInstanceOf(ProjectLockError);
    expect(await names()).toEqual([]);
  });
});

describe('without hard links', () => {
  it.each(['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV'])(
    'the lock works the same (%s)',
    async (code) => {
      const spy = spyOn(fsp, 'link').mockRejectedValue(Object.assign(new Error(code), { code }));
      try {
        const [inside, second] = await withProjectLock(project, 'first', async () => [
          await names(),
          // A context of its own, so that the lock is not shared
          (await runWithPlan([CHILD, project, await signalsOf('go', 'stop')], {})).output.trim(),
        ]);
        expect(inside).toEqual([LOCK_FILE]);
        expect(second).toBe('running');
        await putLock();
        expect(await attempt()).toBe('held');
        expect(await names()).toEqual([]);
      } finally {
        spy.mockRestore();
      }
    },
    SLOW_TEST_MS
  );
});

describe('looking without taking', () => {
  it.each([
    ['no lock', null, null],
    ['one of a process that is gone', {}, null],
    ['one of a living process', { pid: 1 }, 'running'],
    ['one of another host', { host: 'elsewhere.example' }, 'other-host'],
  ] as const)('%s', async (_name, changes, reason) => {
    if (changes !== null) await putLock(changes);
    const before = await names();
    expect((await findBusyLock(project))?.reason ?? null).toBe(reason);
    expect(await names()).toEqual(before);
  });

  it('a takeover that was interrupted is busy, and its own lock is not', async () => {
    expect(await withProjectLock(project, 'test', () => findBusyLock(project))).toBeNull();
    await putLock();
    await link(lockPath(), join(project, `${LOCK_FILE}.after-${OLD_ID}`));
    expect((await findBusyLock(project))?.reason).toBe('takeover');
  });
});

/** A folder of signals for `project-lock-child.ts` that holds these already */
async function signalsOf(...given: string[]): Promise<string> {
  const dir = await mkdtemp(join(root, 'signals-'));
  for (const name of given) await writeFile(join(dir, name), '');
  return dir;
}

describe('between processes', () => {
  const AT_ONCE = 20;

  it.each(['no lock', 'an abandoned lock'])(
    `one of ${AT_ONCE} gets it with %s`,
    async (state) => {
      if (state === 'an abandoned lock') await putLock();
      const signals = await signalsOf();
      const outputs: string[] = [];
      const children = Array.from({ length: AT_ONCE }, async () => {
        outputs.push((await runWithPlan([CHILD, project, signals], {})).output.trim());
      });
      try {
        await writeFile(join(signals, 'go'), '');
        // All but the holder end
        await waitFor(() => outputs.length >= AT_ONCE - 1, 'all children but one', 100_000);
        expect(outputs).toHaveLength(AT_ONCE - 1);
        expect(outputs.filter((output) => output === 'held')).toEqual([]);
        expect((await lstat(lockPath())).isFile()).toBe(true);
      } finally {
        // Also when the test failed: the children must see the signal before its folder is removed
        await writeFile(join(signals, 'stop'), '');
        await Promise.all(children);
      }

      expect(outputs.filter((output) => output === 'held')).toHaveLength(1);
      expect(outputs.every((output) => ['held', 'running', 'takeover'].includes(output))).toBe(
        true
      );
      expect(await names()).toEqual([]);
    },
    SLOW_TEST_MS
  );

  it(
    'a kill anywhere leaves what the next run repairs, except in the middle of a takeover',
    async () => {
      const signals = await signalsOf('go', 'stop');
      const stuck: number[] = [];
      const run = async (state: 'free' | 'abandoned', n: number): Promise<boolean> => {
        const dir = join(root, `${state}-${n}`);
        await mkdir(dir);
        if (state === 'abandoned') await putLock({}, dir);
        const child = await runWithPlan([CHILD, dir, signals], { at: n });
        if (!child.killed) {
          expect(child.output.trim()).toBe('held');
          return false;
        }
        const next = await attempt(dir);
        if (next === 'held') expect(await names(dir)).toEqual([]);
        else {
          expect(next).toBe('takeover');
          stuck.push(n);
          // What the message tells the user to do
          await rm(lockPath(dir));
          await rm(join(dir, `${LOCK_FILE}.after-${OLD_ID}`));
          expect(await attempt(dir)).toBe('held');
          expect(await names(dir)).toEqual([]);
        }
        return true;
      };

      // Temporary file, link, remove the temporary name, remove the lock
      expect(await atEveryFileOp((n) => run('free', n))).toBe(4);
      expect(stuck).toEqual([]);
      // The first two and the last name fail to become the lock, then the same for `after-`, and
      // the rename; stuck between the link to `after-` and that rename
      expect(await atEveryFileOp((n) => run('abandoned', n))).toBe(8);
      expect(stuck.sort()).toEqual([6, 7]);
    },
    SLOW_TEST_MS
  );

  it(
    'an error anywhere gives a lock or a reason, and leaves nothing',
    async () => {
      const signals = await signalsOf('go', 'stop');
      for (const code of ['ENOSPC', 'EACCES']) {
        for (let n = 1; n <= 4; n++) {
          const dir = join(root, `${code}-${n}`);
          await mkdir(dir);
          const child = await runWithPlan([CHILD, dir, signals], { at: n, error: code });
          expect(child.killed).toBe(false);
          expect(child.output).toContain(n <= 2 ? 'cannot be locked' : 'held');
          expect(await attempt(dir)).toBe('held');
          expect(await names(dir)).toEqual([]);
        }
      }
    },
    SLOW_TEST_MS
  );
});
