/**
 * The lock of a project folder. A command that writes into a project holds it from its first read to
 * its last write, so that two commands never work on the same files at the same time.
 *
 * Imports only `node:` modules: `packages/serve` holds a copy of this file. The errors carry a plain
 * English message; `project-lock-message.ts` has the translated ones.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import {
  link,
  lstat,
  open,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';

export const LOCK_FILE = '.omcustom-lock';
/** Says that an `init` was interrupted; only `init` may remove it. */
export const INIT_MARKER = '.omcustom-init-unfinished.json';

/** Which run holds the lock. */
export interface LockRecord {
  schemaVersion: 1;
  runId: string;
  pid: number;
  host: string;
  /** Tells containers with the same host name apart; empty where the system has no such thing */
  space: string;
  /** When the process started, as the system counts; empty where it does not say */
  processStart: string;
  startedAt: string;
  command: string;
}

export type BusyReason = 'running' | 'other-host' | 'unreadable' | 'takeover';

/** Another run holds the lock, or nobody can tell whether one does. */
export class ProjectBusyError extends Error {
  constructor(
    /** What the lock says, null when it cannot be read */
    readonly record: LockRecord | null,
    readonly path: string,
    readonly reason: BusyReason,
    /** What has to go when no run holds the lock after all */
    readonly files: readonly string[] = [path]
  ) {
    super(`the project is locked (${reason}) by ${files.join(' and ')}. Nothing was written`);
    this.name = 'ProjectBusyError';
  }

  get project(): string {
    return dirname(this.path);
  }
}

/** An `init` was interrupted here, and has to be finished or taken back first. */
export class InterruptedInitError extends Error {
  constructor(readonly path: string) {
    super(
      `an init was interrupted (${path}). Nothing was written. Run 'omcustom init' or 'omcustom init --rollback'`
    );
    this.name = 'InterruptedInitError';
  }

  get project(): string {
    return dirname(this.path);
  }
}

/** The lock cannot be made: no permission, a full disk, no such folder. */
export class ProjectLockError extends Error {
  readonly reason: string;

  constructor(
    readonly project: string,
    cause: unknown
  ) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    super(`${project} cannot be locked: ${reason}. Nothing was written`, { cause });
    this.name = 'ProjectLockError';
    this.reason = reason;
  }
}

const UUID = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const RUN_ID = new RegExp(`^${UUID}$`);
/** Files that a run makes on the way to the lock, and leaves behind only when it is killed */
const LEFTOVER = new RegExp(`^\\.omcustom-lock\\.(?:after-${UUID}|${UUID}\\.tmp)$`);

/** What `link` says where hard links do not work. */
const NO_HARD_LINKS: ReadonlySet<string> = new Set(['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV']);

/** Upper bound on the attempts to get a lock that keeps changing hands. */
const MAX_ATTEMPTS = 100;

const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException | null)?.code ?? '';

/** The folders that the current asynchronous context has locked, until `isHeld` is false. */
const holding = new AsyncLocalStorage<ReadonlyMap<string, { isHeld: boolean }>>();
const isHeldHere = (dir: string): boolean => holding.getStore()?.get(dir)?.isHeld === true;

/** The process id space (Linux): process ids of another one say nothing here. */
const processSpace = (): Promise<string> => readlink('/proc/self/ns/pid').catch(() => '');

/**
 * Tells two processes with the same id apart: the boot of the system and the ticks since then (Linux).
 * A container that starts again has the same process id, host name and process id space, and only this
 * differs. All threads of a process share it. Empty on other systems.
 */
async function startOf(pid: number): Promise<string> {
  try {
    const [boot, stat] = await Promise.all([
      readFile('/proc/sys/kernel/random/boot_id', 'utf-8'),
      readFile(`/proc/${pid}/stat`, 'utf-8'),
    ]);
    // Field 22; the second one is a name in parentheses, which can hold anything
    const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
    return ticks === undefined ? '' : `${boot.trim()} ${ticks}`;
  } catch {
    return '';
  }
}

/** One line of plain text: it is printed, and the file could be anybody's. */
const isText = (value: unknown): value is string =>
  typeof value === 'string' && !/\p{Cc}/u.test(value);

function isLockRecord(value: unknown): value is LockRecord {
  if (typeof value !== 'object' || value === null) return false;
  const {
    schemaVersion,
    runId,
    pid,
    host,
    space,
    startedAt,
    command,
    processStart = '',
  } = value as Partial<LockRecord>;
  return (
    schemaVersion === 1 &&
    isText(runId) &&
    RUN_ID.test(runId) &&
    Number.isInteger(pid) &&
    Number(pid) > 0 &&
    [host, space, processStart, startedAt, command].every(isText)
  );
}

async function readRecord(path: string): Promise<LockRecord | 'gone' | 'unreadable'> {
  try {
    if (!(await lstat(path)).isFile()) return 'unreadable';
    const value: unknown = JSON.parse(await readFile(path, 'utf-8'));
    return isLockRecord(value) ? value : 'unreadable';
  } catch (err) {
    return codeOf(err) === 'ENOENT' ? 'gone' : 'unreadable';
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return codeOf(err) !== 'ESRCH';
  }
}

/** Whether the ids of `record` can be compared with the ones of this process. */
const isFromHere = async (record: LockRecord): Promise<boolean> =>
  record.host === hostname() && record.space === (await processSpace());

/** Whether the run of `record` has certainly ended. Its age says nothing. */
async function isAbandoned(record: LockRecord): Promise<boolean> {
  if (!(await isFromHere(record))) return false;
  if (!isRunning(record.pid)) return true;
  // Alive: the run itself, a worker thread of this process included, unless another process got the id
  if (!record.processStart) return false;
  const start = await startOf(record.pid);
  return start !== '' && start !== record.processStart;
}

const takeoverPath = (dir: string, { runId }: LockRecord): string =>
  join(dir, `${LOCK_FILE}.after-${runId}`);

type LockState = 'gone' | { abandoned: LockRecord } | { busy: ProjectBusyError };

async function lockState(dir: string): Promise<LockState> {
  const path = join(dir, LOCK_FILE);
  const record = await readRecord(path);
  if (record === 'gone') return 'gone';
  if (record === 'unreadable') return { busy: new ProjectBusyError(null, path, 'unreadable') };
  if (await isAbandoned(record)) return { abandoned: record };
  const reason = (await isFromHere(record)) ? 'running' : 'other-host';
  return { busy: new ProjectBusyError(record, path, reason) };
}

/** Create `path` with the complete `text`, never over something. False when something is there. */
async function createWithoutLink(path: string, text: string): Promise<boolean> {
  const file = await open(path, 'wx').catch((err: unknown) => {
    if (codeOf(err) === 'EEXIST') return null;
    throw err;
  });
  if (file === null) return false;
  try {
    await file.writeFile(text);
    return true;
  } catch (err) {
    await unlink(path).catch(() => undefined);
    throw err;
  } finally {
    await file.close();
  }
}

/**
 * Create a file with the complete `record`, never over something: it is linked to its name only when
 * it is complete, so nobody reads half of it. False when something is there.
 */
async function createRecord(dir: string, path: string, record: LockRecord): Promise<boolean> {
  const text = JSON.stringify(record);
  const temporary = join(dir, `${LOCK_FILE}.${record.runId}.tmp`);
  try {
    await writeFile(temporary, text, { flag: 'wx' });
    await link(temporary, path);
    return true;
  } catch (err) {
    if (codeOf(err) === 'EEXIST') return false;
    if (NO_HARD_LINKS.has(codeOf(err))) return await createWithoutLink(path, text);
    throw err;
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

/**
 * Replace the lock of a run that has ended. The name `after-<run>` lets only one process do it, and
 * the lock is never away in between: a third one could make its own then. False when the lock has
 * changed in the meantime.
 */
async function takeOver(dir: string, old: LockRecord, record: LockRecord): Promise<boolean> {
  const lock = join(dir, LOCK_FILE);
  const path = takeoverPath(dir, old);
  if (!(await createRecord(dir, path, record))) {
    throw new ProjectBusyError(old, lock, 'takeover', [lock, path]);
  }
  try {
    const now = await readRecord(lock);
    if (typeof now === 'object' && now.runId === old.runId) {
      await rename(path, lock);
      return true;
    }
  } catch (err) {
    await unlink(path).catch(() => undefined);
    throw err;
  }
  await unlink(path);
  return false;
}

async function take(dir: string, record: LockRecord): Promise<void> {
  const path = join(dir, LOCK_FILE);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (await createRecord(dir, path, record)) return;
    const state = await lockState(dir);
    if (state === 'gone') continue;
    if ('busy' in state) throw state.busy;
    if (await takeOver(dir, state.abandoned, record)) return;
  }
  throw new Error('its lock keeps changing');
}

/** Remove the lock, if it is still ours. A failure leaves it for the next run, which takes it over. */
async function release(dir: string, runId: string): Promise<void> {
  const path = join(dir, LOCK_FILE);
  const record = await readRecord(path);
  if (typeof record === 'object' && record.runId === runId) {
    await unlink(path).catch(() => undefined);
  }
}

/** With the lock held: remove what runs left that were killed on their way to it. */
async function removeLeftovers(dir: string): Promise<void> {
  for (const name of await readdir(dir).catch(() => [])) {
    if (!LEFTOVER.test(name)) continue;
    const record = await readRecord(join(dir, name));
    if (typeof record === 'object' && (await isAbandoned(record))) {
      await unlink(join(dir, name)).catch(() => undefined);
    }
  }
}

/** Throws {@link InterruptedInitError} when an `init` was interrupted in `projectDir`. */
export async function assertNoInterruptedInit(projectDir: string): Promise<void> {
  const marker = join(projectDir, INIT_MARKER);
  try {
    await lstat(marker);
  } catch (err) {
    if (codeOf(err) === 'ENOENT') return;
    throw err;
  }
  throw new InterruptedInitError(marker);
}

/** Why a run in `projectDir` would find it locked, or null. For those who only read. */
export async function findBusyLock(projectDir: string): Promise<ProjectBusyError | null> {
  const dir = await realpath(projectDir);
  if (isHeldHere(dir)) return null;
  const state = await lockState(dir);
  if (state === 'gone') return null;
  if ('busy' in state) return state.busy;
  const [lock, after] = [join(dir, LOCK_FILE), takeoverPath(dir, state.abandoned)];
  if ((await readRecord(after)) === 'gone') return null;
  return new ProjectBusyError(state.abandoned, lock, 'takeover', [lock, after]);
}

/** Whether a file in a project folder belongs to the lock, which comes and goes. */
export const isLockFileName = (name: string): boolean => name === LOCK_FILE || LEFTOVER.test(name);

export interface ProjectLockOptions {
  /** `allow`: run also when an `init` was interrupted. Only for `init`, which repairs that */
  marker?: 'refuse' | 'allow';
}

/**
 * Run `fn` with the lock of `projectDir`, which has to exist. A call inside `fn` for the same folder
 * shares the lock. Nothing waits: throws {@link ProjectBusyError}, {@link InterruptedInitError} or
 * {@link ProjectLockError} before `fn` starts.
 */
export async function withProjectLock<T>(
  projectDir: string,
  command: string,
  fn: () => Promise<T>,
  { marker = 'refuse' }: ProjectLockOptions = {}
): Promise<T> {
  const dir = await realpath(projectDir).catch((err: unknown) => {
    throw new ProjectLockError(projectDir, err);
  });
  if (isHeldHere(dir)) return fn();

  const record: LockRecord = {
    schemaVersion: 1,
    runId: randomUUID(),
    pid: process.pid,
    host: hostname(),
    space: await processSpace(),
    processStart: await startOf(process.pid),
    startedAt: new Date().toISOString(),
    command,
  };
  const grant = { isHeld: true };
  try {
    await prepare(dir, record, marker);
    return await holding.run(new Map([...(holding.getStore() ?? []), [dir, grant]]), fn);
  } finally {
    grant.isHeld = false;
    await release(dir, record.runId);
  }
}

async function prepare(dir: string, record: LockRecord, marker: string): Promise<void> {
  try {
    await take(dir, record);
    await removeLeftovers(dir);
    if (marker === 'refuse') await assertNoInterruptedInit(dir);
  } catch (err) {
    if (err instanceof ProjectBusyError || err instanceof InterruptedInitError) throw err;
    throw new ProjectLockError(dir, err);
  }
}
