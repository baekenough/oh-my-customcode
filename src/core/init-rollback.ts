/**
 * How `init` moves an existing installation away, and how it gets it back. The old files move as
 * they are into the backup folder of the run; a marker in the project names them until the new
 * installation is complete. Whatever interrupts the run, {@link rollbackInit} puts them back, also when
 * it was interrupted itself.
 */

import { randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { i18n } from '../i18n/index.js';
import {
  assertNothingBeside,
  mkdir,
  removeEmptyFolder,
  rename,
  unlink,
  writeFile,
} from '../utils/disk.js';
import { parseJson } from '../utils/parse.js';
import {
  backupEntryName,
  ensureBackupGitignore,
  renameNestedInstructionFiles,
} from './backup-layout.js';
import { CONFIG_FILE } from './config.js';
import { getProviderLayout } from './layout.js';
import { LOCKFILE_NAME } from './lockfile.js';
import { INIT_MARKER } from './project-lock.js';
import { withFolder } from './project-lock-message.js';
import { lstatOrNull, swapFile } from './project-path.js';
import { type ReplacedFiles, ReplaceGuard } from './replace-guard.js';
import { findNotes, forgetNote, leaveNote, RunBackup } from './run-backup.js';
import { ChangedMeanwhileError, removeLeftovers } from './user-file.js';

/** The record in the backup folder that proves that a marker belongs to it. */
export const RUN_FILE = 'run.json';
const TESTS_CONFIG = 'tests/tsconfig.json';
const TESTS = 'tests';

/** A file or folder that a new installation takes the place of. */
export interface InitRoot {
  /** In the project */
  path: string;
  /** In the backup folder */
  stored: string;
  /** Whether it was there when the run began */
  existed: boolean;
  /** The inode of the old one, which tells it from a new one; see {@link isOld} */
  ino: string;
  /** It is in its place again; what happens to it from now on is the user's */
  back?: true;
}

interface InitMarker {
  schemaVersion: 1;
  runId: string;
  startedAt: string;
  /** The name of the backup folder */
  backup: string;
  roots: InitRoot[];
}

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The roots in the order in which they move; the last one moves back first. */
const rootPaths = (): string[] => {
  const { entryFile, rootDir } = getProviderLayout();
  return [entryFile, rootDir, 'guides', CONFIG_FILE, LOCKFILE_NAME, TESTS_CONFIG];
};

const storedName = (path: string): string =>
  path === TESTS_CONFIG ? path : backupEntryName(basename(path));

const lstatBig = async (path: string): Promise<BigIntStats | null> => {
  try {
    return await lstat(path, { bigint: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
};

/** An inode as `lstat` gives it, see {@link isOld} */
const INODE = /^(?:0|-?[1-9]\d*)$/;

/**
 * Whether what was found is the old file or folder with the inode `ino`. On exFAT and FAT32, macOS
 * invents a negative number for an empty file, and another one after each rename and each time the disk
 * is attached. An empty file is known by being one: it holds nothing that somebody could miss. `mayBeWritten`:
 * it never moved, so that a text in it is the user's, and stays where it is.
 */
const isOld = (ino: string, now: BigIntStats | null, mayBeWritten = false): boolean =>
  String(now?.ino) === ino ||
  (ino.startsWith('-') && now?.isFile() === true && (mayBeWritten || now.size === 0n));

/**
 * What a new installation in `targetDir` replaces. A single file that is a link is no root: the link
 * stays, and the file it leads to is written like in an update. A linked folder is one: the link
 * itself moves.
 */
export async function findRoots(targetDir: string): Promise<InitRoot[]> {
  const { rootDir } = getProviderLayout();
  const roots: InitRoot[] = [];
  const tests = await lstatOrNull(join(targetDir, TESTS));
  for (const path of rootPaths()) {
    if (path === TESTS_CONFIG && tests === null) {
      roots.push({ path: TESTS, stored: TESTS, existed: false, ino: '' });
      continue;
    }
    if (path === TESTS_CONFIG && !tests?.isDirectory()) continue;
    const found = await lstatBig(join(targetDir, path));
    const isFolder = path === rootDir || path === 'guides';
    if (found?.isSymbolicLink() && !isFolder) continue;
    const ino = found === null ? '' : String(found.ino);
    roots.push({ path, stored: storedName(path), existed: found !== null, ino });
  }
  return roots;
}

/** Why an interrupted `init` could not be undone; the message says what to do. */
export class RollbackError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RollbackError';
  }
}

const markerOf = (targetDir: string): string => join(targetDir, INIT_MARKER);

const writeMarker = (targetDir: string, marker: InitMarker): Promise<void> =>
  swapFile(markerOf(targetDir), (temporary) =>
    writeFile(temporary, `${JSON.stringify(marker, null, 2)}\n`, { flag: 'wx' })
  );

/** Moves the old installation away. Between {@link begin} and {@link commit}, a kill leaves a marker. */
export class InitTransaction {
  private constructor(
    private readonly targetDir: string,
    /** The backup folder of the run */
    readonly folder: string,
    readonly roots: readonly InitRoot[]
  ) {}

  /** Make the backup folder and then the marker. Nothing has moved yet; an error leaves no trace. */
  static async begin(
    targetDir: string,
    prefix: string,
    roots: readonly InitRoot[]
  ): Promise<InitTransaction> {
    const backup = new RunBackup(targetDir, prefix);
    const folder = await backup.claim();
    const runId = randomUUID();
    try {
      await removeLeftovers(targetDir, INIT_MARKER);
      const run = { schemaVersion: 1, runId };
      await writeFile(join(folder, RUN_FILE), `${JSON.stringify(run)}\n`, { flag: 'wx' });
      await writeMarker(targetDir, {
        schemaVersion: 1,
        runId,
        startedAt: new Date().toISOString(),
        backup: basename(folder),
        roots: [...roots],
      });
    } catch (err) {
      await unlink(join(folder, RUN_FILE)).catch(() => undefined);
      await backup.removeEmpty();
      throw err;
    }
    return new InitTransaction(targetDir, folder, roots);
  }

  /** The names of what moves, relative to the project */
  get moved(): string[] {
    return this.roots.filter(({ existed }) => existed).map(({ path }) => path);
  }

  async moveAway(): Promise<void> {
    // Before anything moves
    for (const { path } of this.roots) await assertNothingBeside(join(this.targetDir, path));
    for (const { path, stored, existed, ino } of this.roots) {
      if (!existed) continue;
      const place = join(this.folder, stored);
      if (dirname(place) !== this.folder) await mkdir(dirname(place), { mode: 0o700 });
      await rename(join(this.targetDir, path), place);
      // What moved is what was found, or the caller puts everything back
      if (!isOld(ino, await lstatBig(place))) {
        throw new Error(`${path}: ${new ChangedMeanwhileError().message}`);
      }
    }
  }

  /** From now on the new installation is the project. */
  async commit(): Promise<void> {
    await unlink(markerOf(this.targetDir));
  }
}

const isPlainName = (name: string): boolean =>
  name !== '' && name !== '.' && name !== '..' && !/[\\/\0]/.test(name);

function isRoot(value: unknown): value is InitRoot {
  const { path, stored, existed, ino, back } = (value ?? {}) as Partial<InitRoot>;
  const isKnown =
    (path === TESTS && stored === TESTS) ||
    (typeof path === 'string' && rootPaths().includes(path) && stored === storedName(path));
  return (
    isKnown &&
    typeof existed === 'boolean' &&
    typeof ino === 'string' &&
    (!existed || INODE.test(ino)) &&
    (back === undefined || back === true)
  );
}

function isMarker(value: unknown): value is InitMarker {
  const { schemaVersion, runId, startedAt, backup, roots } = (value ?? {}) as Partial<InitMarker>;
  return (
    schemaVersion === 1 &&
    typeof runId === 'string' &&
    runId !== '' &&
    typeof startedAt === 'string' &&
    typeof backup === 'string' &&
    isPlainName(backup) &&
    Array.isArray(roots) &&
    roots.length > 0 &&
    roots.every(isRoot)
  );
}

/** The backup folders that an `init` of this version made. */
async function findRunFolders(targetDir: string): Promise<string[]> {
  const { backupDirPrefix } = getProviderLayout();
  const found: string[] = [];
  for (const name of (await readdir(targetDir).catch(() => [])).sort()) {
    if (!name.startsWith(backupDirPrefix)) continue;
    const run = await lstatOrNull(join(targetDir, name, RUN_FILE)).catch(() => null);
    if (run !== null) found.push(name);
  }
  return found;
}

/** How to repair the project by hand, with the names that it has. */
async function manualSteps(targetDir: string, backup?: string): Promise<string> {
  const folders = backup === undefined ? await findRunFolders(targetDir) : [backup];
  const moves: string[] = [];
  for (const folder of folders) {
    for (const path of rootPaths()) {
      const place = join(targetDir, folder, storedName(path));
      const found = await lstatOrNull(place).catch(() => null);
      if (found !== null) moves.push(`  - ${place} -> ${join(targetDir, path)}`);
    }
  }
  const lines =
    moves.length > 0
      ? [i18n.t('init.manual.move'), ...moves]
      : [i18n.t('init.manual.nothing', { project: targetDir })];
  return [...lines, i18n.t('init.manual.last', { path: markerOf(targetDir) })].join('\n');
}

/** The marker of an interrupted `init`, or null. Changes nothing. */
async function readMarker(targetDir: string): Promise<InitMarker | null> {
  const path = markerOf(targetDir);
  try {
    const found = await lstatOrNull(path);
    if (found === null) return null;
    if (!found.isFile()) throw new Error('it is not a regular file');
    const marker = parseJson(await readFile(path, 'utf-8'));
    if (!isMarker(marker)) throw new Error('it is not a marker of init');
    return marker;
  } catch (err) {
    const text = i18n.t('init.markerUnreadable', { path, reason: reasonOf(err) });
    throw new RollbackError(`${text}\n${await manualSteps(targetDir)}`);
  }
}

/** Why the project cannot be put back as the marker says, or null. */
async function misfitOf(targetDir: string, marker: InitMarker): Promise<string | null> {
  const folder = join(targetDir, marker.backup);
  if (!(await lstatOrNull(folder))?.isDirectory()) return `${folder} is not there`;
  let runId: unknown;
  try {
    const run = parseJson(await readFile(join(folder, RUN_FILE), 'utf-8'));
    ({ runId } = run as { runId?: unknown });
  } catch (err) {
    return `${join(folder, RUN_FILE)} cannot be read (${reasonOf(err)})`;
  }
  if (runId !== marker.runId) return `${folder} belongs to another run`;
  for (const { path, stored, existed, ino, back } of marker.roots) {
    if (!existed || back) continue;
    if ((await lstatOrNull(join(folder, stored))) !== null) continue;
    if (!isOld(ino, await lstatBig(join(targetDir, path)), true))
      return `the old ${path} is neither in ${folder} nor in its place`;
  }
  // Every name that the rollback changes, before the first one
  await assertNothingBeside(markerOf(targetDir));
  for (const root of marker.roots) await assertMovable(targetDir, folder, root);
  return null;
}

/** Throws when a text of the user is beside the old root in the backup, or beside its place. */
async function assertMovable(targetDir: string, folder: string, root: InitRoot): Promise<void> {
  if (!(await isChanged(targetDir, folder, root))) return;
  await assertNothingBeside(join(targetDir, root.path));
  if (root.existed) await assertNothingBeside(join(folder, root.stored));
}

/** Whether a rollback does something at the place of the root: put the old one back, or a new one aside. */
const isChanged = async (
  targetDir: string,
  folder: string,
  { path, stored, existed, back }: InitRoot
): Promise<boolean> =>
  !back && (await lstatOrNull(existed ? join(folder, stored) : join(targetDir, path))) !== null;

const SET_ASIDE = /^set-aside-\d+$/;

/** One attempt of a rollback. */
class Rollback {
  private readonly folder: string;
  /** Where this attempt puts what it finds in the place of an old root */
  private aside: string | null = null;

  constructor(
    private readonly targetDir: string,
    private readonly marker: InitMarker
  ) {
    this.folder = join(targetDir, marker.backup);
  }

  /** Take back every root that is not back yet, the last one first. */
  async run(): Promise<void> {
    const { roots } = this.marker;
    for (const root of [...roots].reverse()) {
      if (root.back) continue;
      await this.takeBack(root);
      root.back = true;
      await writeMarker(this.targetDir, this.marker);
    }
  }

  private async takeBack(root: InitRoot): Promise<void> {
    const { path, stored, existed } = root;
    const place = join(this.targetDir, path);
    const old = join(this.folder, stored);
    // Not in the backup: it never moved, or it is back since a kill that the marker does not know
    if (!(await isChanged(this.targetDir, this.folder, root))) return;
    if ((await lstatOrNull(place)) !== null) await this.setAside(place, stored);
    if (!existed) return;
    await mkdir(dirname(place), { recursive: true });
    await rename(old, place);
  }

  private async setAside(place: string, stored: string): Promise<void> {
    this.aside ??= await this.newFolder();
    const destination = join(this.aside, stored);
    if (dirname(destination) !== this.aside) await mkdir(dirname(destination), { mode: 0o700 });
    await rename(place, destination);
  }

  /** Never the folder of an earlier attempt: something with the same name can be in it. */
  private async newFolder(): Promise<string> {
    for (let n = 1; ; n++) {
      const folder = join(this.folder, `set-aside-${n}`);
      try {
        await mkdir(folder, { mode: 0o700 });
        // Whoever comes next names it, when this run cannot
        await leaveNote(this.folder, { kind: 'set-aside', folder: basename(folder) });
        return folder;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      }
    }
  }

  get missing(): string[] {
    return this.marker.roots.filter(({ back }) => !back).map(({ path }) => path);
  }

  /**
   * After the project is back, while the marker still says that a run has something to do. Never
   * throws. Can be done again: a run that was stopped in it leaves the rest to the next one.
   */
  async finish(): Promise<Omit<RolledBack, 'told'>> {
    const setAside = await this.nameSetAside();
    // Unfinished files beside the marker and the single files
    for (const path of [INIT_MARKER, ...rootPaths()]) {
      const file = join(this.targetDir, path);
      await removeLeftovers(dirname(file), basename(file)).catch(() => undefined);
    }
    const backup = new RunBackup(this.targetDir, '', '', this.folder);
    const guard = new ReplaceGuard(this.targetDir, backup);
    await ensureBackupGitignore(this.targetDir, { guard });
    return { setAside, ...(guard.replaced ? { replaced: guard.replaced } : {}) };
  }

  /** The folders with what was in the place of the project; what is in them loads as nothing. */
  private async nameSetAside(): Promise<string[]> {
    const folders: string[] = [];
    for (const name of (await readdir(this.folder).catch(() => [])).sort()) {
      if (!SET_ASIDE.test(name)) continue;
      const folder = join(this.folder, name);
      // An attempt that was stopped before it moved something leaves an empty one
      if (
        await removeEmptyFolder(folder).then(
          () => true,
          () => false
        )
      )
        continue;
      await renameNestedInstructionFiles(folder);
      folders.push(folder);
    }
    return folders;
  }
}

export interface RolledBack {
  /** Folders with what was written in the meantime; nobody but the user can judge it */
  setAside: string[];
  /** The `.gitignore` that got the pattern for the backup folders, and where the old one is */
  replaced?: ReplacedFiles;
  /** Call it when the user has been told; until then, the next command does */
  told(): Promise<void>;
}

/** Settle the notes about set-aside folders of the backup `folder`. */
async function forgetSetAside(folder: string): Promise<void> {
  for (const { note, path, folder: at } of await findNotes(dirname(folder))) {
    if (at === folder && note.kind === 'set-aside') await forgetNote(path);
  }
}

/**
 * Put the project back that an interrupted `init` left, with the project locked. Null when there is
 * none. A second attempt after a failure or a kill goes on where the first one stopped.
 *
 * @throws {RollbackError} when it cannot; before the first move, nothing has changed then
 */
export async function rollbackInit(targetDir: string): Promise<RolledBack | null> {
  const marker = await readMarker(targetDir);
  if (marker === null) return null;
  const misfit = await misfitOf(targetDir, marker).catch(reasonOf);
  if (misfit !== null) {
    const text = i18n.t('init.cannotRollBack', { reason: misfit });
    throw new RollbackError(`${text}\n${await manualSteps(targetDir, marker.backup)}`);
  }

  const rollback = new Rollback(targetDir, marker);
  try {
    await rollback.run();
  } catch (err) {
    const paths = rollback.missing.join(', ');
    const backup = join(targetDir, marker.backup);
    const text = i18n.t('init.rollbackFailed', { reason: reasonOf(err), paths, backup });
    throw new RollbackError(withFolder(text, targetDir));
  }
  const done = await rollback.finish();
  try {
    await unlink(markerOf(targetDir));
  } catch (err) {
    const text = i18n.t('init.markerStays', { path: markerOf(targetDir), reason: reasonOf(err) });
    // The next attempt has nothing left to replace, so only this one can name it
    const lines = [withFolder(text, targetDir), ...rolledBackText(done)];
    throw new RollbackError(lines.join('\n'));
  }
  const folder = join(targetDir, marker.backup);
  return { ...done, told: () => forgetSetAside(folder) };
}

/** What to say after a rollback besides that it worked, if anything. */
export function rolledBackText({ setAside, replaced }: Omit<RolledBack, 'told'>): string[] {
  const { folder = '', files = [], links = [], edited = [], unread = [] } = replaced ?? {};
  const list = (header: string, lines: string[]): string[] =>
    lines.length === 0 ? [] : [header, ...lines.map((line) => `  - ${line}`)];
  const countOf = (lines: unknown[]) => ({ count: String(lines.length), path: folder });
  const placeOf = ({ path, backup }: { path: string; backup: string }) => ({
    path,
    kept: join(folder, backup),
  });
  return [
    ...list(i18n.t('init.setAside'), setAside),
    ...list(
      i18n.t('cli.replacedFiles.saved', countOf(files)),
      files.map(({ path, backup }) => `${path} -> ${backup}`)
    ),
    ...list(
      i18n.t('cli.replacedFiles.links', countOf(links)),
      links.map(({ path, target }) => `${path} -> ${target}`)
    ),
    ...edited.map((file) => i18n.t('editedMeanwhile', placeOf(file))),
    ...unread.map((file) => i18n.t('originalUnread', placeOf(file))),
  ];
}
