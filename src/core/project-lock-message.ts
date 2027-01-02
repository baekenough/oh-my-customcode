/**
 * The lock of a project folder ({@link withProjectLock}) for commands that talk to a user: its errors
 * say in the user's language what to do.
 */

import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { i18n } from '../i18n/index.js';
import { assertNothingBeside } from '../utils/disk.js';
import {
  assertNoInterruptedInit,
  findBusyLock,
  INIT_MARKER,
  InterruptedInitError,
  ProjectBusyError,
  ProjectLockError,
  type ProjectLockOptions,
  withProjectLock,
} from './project-lock.js';
import { findNotes, forgetNote } from './run-backup.js';
import { putBackOriginals } from './user-file.js';

export type LockError = ProjectBusyError | InterruptedInitError | ProjectLockError;

export const isLockError = (err: unknown): err is LockError =>
  err instanceof ProjectBusyError ||
  err instanceof InterruptedInitError ||
  err instanceof ProjectLockError;

export interface LockMessageOptions {
  /** The run goes through several projects, so a command always says where to run it */
  batch?: boolean;
}

const isCurrentFolder = (project: string): boolean => {
  try {
    return realpathSync(process.cwd()) === realpathSync(project);
  } catch {
    return false;
  }
};

/** A path as one word of a shell command. */
const shellWord = (path: string): string =>
  /^[\w@%+=:,./-]+$/.test(path) ? path : `"${path.replace(/[\\"$`]/g, '\\$&')}"`;

/** The `omcustom` commands of a message, to be run in `project`. */
export function withFolder(text: string, project: string, batch = false): string {
  if (!batch && isCurrentFolder(project)) return text;
  return text.replaceAll("'omcustom ", () => `'cd ${shellWord(project)} && omcustom `);
}

function stuckReason({ record, reason }: ProjectBusyError): string {
  if (reason === 'other-host' && record !== null) {
    const { host, pid, command, startedAt } = record;
    return i18n.t('lock.reason.otherHost', { host, pid, command, time: startedAt });
  }
  return i18n.t(`lock.reason.${reason}`);
}

/** What to tell the user. The files that a stuck lock names follow below, one per line. */
export function lockErrorText(err: LockError, { batch }: LockMessageOptions = {}): string {
  const { project } = err;
  if (err instanceof InterruptedInitError) {
    return withFolder(i18n.t('interruptedInit', { project }), project, batch);
  }
  if (err instanceof ProjectLockError) {
    return i18n.t('lock.failed', { project, reason: err.reason });
  }
  if (err.reason === 'running' && err.record !== null) {
    const { command, pid, startedAt } = err.record;
    return i18n.t('lock.running', { command, project, pid, time: startedAt });
  }
  const header = i18n.t('lock.stuck', { project, reason: stuckReason(err) });
  return [header, ...err.files.map((file) => `  - ${file}`)].join('\n');
}

/** Let an error of the lock say {@link lockErrorText}; every other one stays as it is. */
async function translated<T>(run: () => Promise<T>, options: LockMessageOptions): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (isLockError(err)) err.message = lockErrorText(err, options);
    throw err;
  }
}

/** Originals that this process named already: a command can lock its project again and again. */
const named = new Set<string>();

/** Repair what a killed run left of the user's files, and name what only the user can judge. */
async function repairOriginals(projectDir: string): Promise<void> {
  for (const { path, told } of await putBackOriginals(projectDir)) {
    // A text beside the original can be the reason why it could not go back
    const reason = await assertNothingBeside(path).then(
      () => '',
      (err: Error) => ` ${err.message}.`
    );
    if (!named.has(path)) console.warn(i18n.t('originalLeft', { path }) + reason);
    named.add(path);
    await told();
  }
}

/** Name the folders of an undone `init` that nobody could name: it was killed, or did not return. */
async function nameSetAside(projectDir: string): Promise<void> {
  const folders: Array<{ path: string; folder: string }> = [];
  for (const { note, path, folder } of await findNotes(projectDir)) {
    if (note.kind !== 'set-aside') continue;
    const place = join(folder, note.folder);
    if (existsSync(place)) folders.push({ path, folder: place });
    else await forgetNote(path);
  }
  if (folders.length === 0) return;
  console.warn([i18n.t('init.setAside'), ...folders.map((at) => `  - ${at.folder}`)].join('\n'));
  for (const { path } of folders) await forgetNote(path);
}

/** {@link withProjectLock}, with messages for the user. */
export const lockProject = <T>(
  projectDir: string,
  command: string,
  fn: () => Promise<T>,
  options: ProjectLockOptions & LockMessageOptions = {}
): Promise<T> => {
  const run = async (): Promise<T> => {
    await repairOriginals(projectDir);
    // With a marker, the rollback is not done yet, and names them itself
    if (!existsSync(join(projectDir, INIT_MARKER))) await nameSetAside(projectDir);
    return fn();
  };
  return translated(() => withProjectLock(projectDir, command, run, options), options);
};

/** For a command that only reads: throws when an `init` was interrupted in the project. */
export const refuseInterruptedInit = (
  projectDir: string,
  options: LockMessageOptions = {}
): Promise<void> => translated(() => assertNoInterruptedInit(projectDir), options);

/** For a folder that is only read, but has to be complete: throws when a run may be writing there. */
export const refuseUnfinished = (projectDir: string): Promise<void> =>
  translated(async () => {
    const busy = await findBusyLock(projectDir);
    if (busy !== null) throw busy;
    await assertNoInterruptedInit(projectDir);
  }, {});
