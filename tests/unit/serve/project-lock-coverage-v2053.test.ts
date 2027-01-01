/**
 * The lock of a project when a file operation on the way to it fails, and what it reads of /proc:
 * for the original (src/core) and the copy of serve, as `project-lock.test.ts` here covers both.
 */

import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import * as serve from '../../../packages/serve/src/lib/server/project-lock.js';
import * as core from '../../../src/core/project-lock.js';
import { pidSpace } from '../../helpers/pid-space.js';

const OLD_ID = '11111111-1111-4111-8111-111111111111';
const NEW_ID = '22222222-2222-4222-8222-222222222222';

let root: string;
let project: string;
let deadPid: number;
let savedHome: string | undefined;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-lock-v2053-')));
  savedHome = process.env.HOME;
  process.env.HOME = join(root, 'home');
  project = join(root, 'project');
  await mkdir(project);
  const gone = Bun.spawn(['true']);
  await gone.exited;
  deadPid = gone.pid;
});

afterEach(async () => {
  mock.restore();
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  await rm(root, { recursive: true, force: true });
});

const errorOf = (code: string): Error => Object.assign(new Error(code), { code });
const failure = (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => null,
    (err: unknown) => err
  );
const names = async (): Promise<string[]> => (await readdir(project)).sort();

type Operation =
  | 'link'
  | 'lstat'
  | 'open'
  | 'readdir'
  | 'readFile'
  | 'readlink'
  | 'rename'
  | 'unlink';
type Call = (...args: unknown[]) => Promise<unknown>;

/** Put `stand` in place of a file operation; it gets the real one and the arguments of the call. */
function intercept(name: Operation, stand: (real: Call, args: unknown[]) => Promise<unknown>) {
  const real = Reflect.get(fsp, name) as Call;
  spyOn(fsp, name as 'rename').mockImplementation((async (...args: unknown[]) =>
    stand(real, args)) as typeof fsp.rename);
}

/** Let the calls for which `when` is true fail with `code`. */
const fail = (name: Operation, code: string, when: (args: string[]) => boolean): void =>
  intercept(name, (real, args) => {
    if (when(args.map(String))) return Promise.reject(errorOf(code));
    return real(...args);
  });

for (const [copy, lock] of [
  ['src/core', core],
  ['serve', serve],
] as const) {
  describe(`the project lock (${copy})`, () => {
    const lockPath = (): string => join(project, lock.LOCK_FILE);
    const readLock = async (): Promise<core.LockRecord> =>
      JSON.parse(await readFile(lockPath(), 'utf-8'));
    const recordOf = (changes: Partial<core.LockRecord> = {}): core.LockRecord => ({
      schemaVersion: 1,
      runId: OLD_ID,
      pid: deadPid,
      host: hostname(),
      space: pidSpace(),
      processStart: '',
      startedAt: '2020-01-01T00:00:00.000Z',
      command: 'update',
      ...changes,
    });
    const put = (name: string, changes: Partial<core.LockRecord> = {}): Promise<void> =>
      writeFile(join(project, name), JSON.stringify(recordOf(changes)));
    const putLock = (changes: Partial<core.LockRecord> = {}): Promise<void> =>
      put(lock.LOCK_FILE, changes);
    const take = (): Promise<string> => lock.withProjectLock(project, 'test', async () => 'held');
    const after = `.omcustom-lock.after-${OLD_ID}`;

    describe('without hard links', () => {
      beforeEach(() => fail('link', 'ENOTSUP', () => true));

      it('takes the lock with a complete record, and removes it', async () => {
        const record = await lock.withProjectLock(project, 'update', () => readLock());

        expect(record).toMatchObject({ schemaVersion: 1, pid: process.pid, command: 'update' });
        expect(await names()).toEqual([]);
      });

      it('does not write over the lock of a running run', async () => {
        await putLock({ pid: process.pid, runId: NEW_ID });

        const error = await failure(take());

        expect(error).toBeInstanceOf(lock.ProjectBusyError);
        expect(error).toMatchObject({ reason: 'running' });
        expect((await readLock()).runId).toBe(NEW_ID);
        expect(await names()).toEqual([lock.LOCK_FILE]);
      });

      it('says why when the lock cannot be made', async () => {
        fail('open', 'EACCES', ([path = '']) => path === lockPath());

        const error = await failure(take());

        expect(error).toBeInstanceOf(lock.ProjectLockError);
        expect(error).toMatchObject({ project, reason: 'EACCES' });
        expect(await names()).toEqual([]);
      });

      it.each([
        ['is taken away again', false, []],
        ['stays when it cannot be removed, and the first error is told', true, [lock.LOCK_FILE]],
      ] as const)('a lock that cannot be written to its end %s', async (_, isStuck, left) => {
        intercept('open', async (real, args) => {
          const handle = (await real(...args)) as fsp.FileHandle;
          handle.writeFile = () => Promise.reject(errorOf('ENOSPC'));
          return handle;
        });
        if (isStuck) fail('unlink', 'EPERM', ([path = '']) => path === lockPath());

        const error = await failure(take());

        expect(error).toBeInstanceOf(lock.ProjectLockError);
        expect(error).toMatchObject({ reason: 'ENOSPC' });
        expect(await names()).toEqual([...left]);
      });
    });

    describe('taking over the lock of an ended run', () => {
      beforeEach(() => putLock());

      it.each([
        ['', false, [lock.LOCK_FILE]],
        [' (also when that cannot be removed)', true, [lock.LOCK_FILE, after]],
      ] as const)('that fails leaves the old lock%s', async (_, isStuck, left) => {
        fail('rename', 'EACCES', ([, to = '']) => to === lockPath());
        if (isStuck) fail('unlink', 'EPERM', ([path = '']) => path.endsWith(after));

        const error = await failure(take());

        expect(error).toBeInstanceOf(lock.ProjectLockError);
        expect(error).toMatchObject({ reason: 'EACCES' });
        expect((await readLock()).runId).toBe(OLD_ID);
        expect(await names()).toEqual([...left]);
      });

      it('looks again when the lock changed meanwhile, and leaves the new one', async () => {
        intercept('link', async (real, args) => {
          await real(...args);
          // Another run was faster, right after this one announced its takeover
          if (String(args[1]).endsWith(after)) await putLock({ pid: process.pid, runId: NEW_ID });
        });

        const error = await failure(take());

        expect(error).toMatchObject({ reason: 'running', record: { runId: NEW_ID } });
        expect((await readLock()).runId).toBe(NEW_ID);
        expect(await names()).toEqual([lock.LOCK_FILE]);
      });
    });

    it('gives up when the lock keeps coming and going', async () => {
      let attempts = 0;
      let runs = 0;
      intercept('link', () => {
        attempts++;
        return Promise.reject(errorOf('EEXIST'));
      });

      const error = await failure(lock.withProjectLock(project, 'test', async () => ++runs));

      expect(error).toBeInstanceOf(lock.ProjectLockError);
      expect(error).toMatchObject({ reason: 'its lock keeps changing' });
      expect(attempts).toBe(100);
      expect(runs).toBe(0);
      expect(await names()).toEqual([]);
    });

    it('keeps the result when the lock cannot be removed at the end', async () => {
      fail('unlink', 'EPERM', ([path = '']) => path === lockPath());

      expect(await take()).toBe('held');

      mock.restore();
      expect((await readLock()).pid).toBe(process.pid);
      expect(await lock.findBusyLock(project)).toMatchObject({ reason: 'running' });
    });

    describe('what earlier runs left', () => {
      const ended = `.omcustom-lock.${OLD_ID}.tmp`;
      const running = `.omcustom-lock.${NEW_ID}.tmp`;
      beforeEach(async () => {
        await put(ended);
        await put(running, { pid: process.pid, runId: NEW_ID });
        await writeFile(join(project, 'notes.md'), 'mine\n');
      });

      it('goes when its run has ended, and nothing else does', async () => {
        expect(await take()).toBe('held');
        expect(await names()).toEqual([running, 'notes.md']);
      });

      it.each(['unlink', 'readdir'] as const)('does not stop a run when %s fails', async (name) => {
        fail(name, 'EACCES', ([path = '']) => path === project || path.endsWith(ended));

        expect(await take()).toBe('held');
        mock.restore();
        expect(await names()).toEqual([ended, running, 'notes.md']);
      });
    });

    it('does not run when nobody can look for the marker of an interrupted init', async () => {
      fail('lstat', 'EACCES', ([path = '']) => path.endsWith(lock.INIT_MARKER));
      let runs = 0;

      const direct = await failure(lock.assertNoInterruptedInit(project));
      const locked = await failure(lock.withProjectLock(project, 'test', async () => ++runs));

      expect((direct as NodeJS.ErrnoException).code).toBe('EACCES');
      expect(locked).toBeInstanceOf(lock.ProjectLockError);
      expect(locked).toMatchObject({ reason: 'EACCES' });
      expect(runs).toBe(0);
      expect(await names()).toEqual([]);
    });

    it('cannot lock a folder that does not exist, and does not make it', async () => {
      const missing = join(root, 'missing');

      const error = await failure(lock.withProjectLock(missing, 'test', async () => 'ran'));

      expect(error).toBeInstanceOf(lock.ProjectLockError);
      expect(error).toMatchObject({ project: missing });
      expect((await readdir(root)).sort()).toEqual(['project']);
    });

    it('tells those who only read what a run would find', async () => {
      expect(await lock.findBusyLock(project)).toBeNull();
      await lock.withProjectLock(project, 'test', async () => {
        expect(await lock.findBusyLock(project)).toBeNull();
      });

      await putLock({ pid: process.pid });
      expect(await lock.findBusyLock(project)).toMatchObject({ reason: 'running' });
      await putLock();
      expect(await lock.findBusyLock(project)).toBeNull();
      await put(after, { runId: NEW_ID });
      expect(await lock.findBusyLock(project)).toMatchObject({
        reason: 'takeover',
        files: [lockPath(), join(project, after)],
      });
      await writeFile(lockPath(), 'not a record');
      expect(await lock.findBusyLock(project)).toMatchObject({ reason: 'unreadable' });
    });

    it.each([
      ['.omcustom-lock', true],
      [`.omcustom-lock.${OLD_ID}.tmp`, true],
      [`.omcustom-lock.after-${OLD_ID}`, true],
      ['.omcustom-lock.mine', false],
      ['omcustom-lock', false],
    ])('knows its own files: %s -> %p', (name, expected) => {
      expect(lock.isLockFileName(name)).toBe(expected);
    });

    describe('the start of a process, as Linux tells it in /proc', () => {
      const SPACE = 'pid:[1]';
      /** The stat line of a process whose name holds spaces and a parenthesis. */
      const statLine = (ticks: string): string =>
        `1 (a b) c) ${Array.from({ length: 19 }, () => '0').join(' ')} ${ticks} 0 0`;

      /** A system whose /proc says `boot` and `stat`; undefined: that file cannot be read. */
      function procWith(boot: string | undefined, stat: string | undefined): void {
        intercept('readlink', async () => SPACE);
        intercept('readFile', (real, args) => {
          const path = String(args[0]);
          if (!path.startsWith('/proc/')) return real(...args);
          const found = path.endsWith('boot_id') ? boot : stat;
          return found === undefined ? Promise.reject(errorOf('ENOENT')) : Promise.resolve(found);
        });
      }
      const putRunning = (processStart: string): Promise<void> =>
        putLock({ pid: process.pid, space: SPACE, processStart });

      it('is recorded, and tells another process with the same id apart', async () => {
        procWith('boot-a\n', statLine('777'));

        const record = await lock.withProjectLock(project, 'test', () => readLock());
        expect(record).toMatchObject({ space: SPACE, processStart: 'boot-a 777' });

        await putRunning('boot-a 777');
        expect(await failure(take())).toMatchObject({ reason: 'running' });
        await putRunning('boot-a 5');
        expect(await take()).toBe('held');
      });

      it.each([
        ['cannot be read', undefined, statLine('777')],
        ['ends before the start time', 'boot-a\n', '1 (a) S 1 1'],
      ])('that %s says nothing: the lock stays', async (_, boot, stat) => {
        procWith(boot, stat);
        await putRunning('boot-a 5');

        expect(await failure(take())).toMatchObject({ reason: 'running' });
        expect((await readLock()).processStart).toBe('boot-a 5');
      });
    });
  });
}
