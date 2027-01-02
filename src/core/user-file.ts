/**
 * The one way to put a new file in the place of an existing one of a project. The original, not a copy,
 * goes into the backup of the run and is read again afterwards, so that also what a program writes
 * into it that has it open is there, and the caller learns of it. Where hard links do not work, the
 * file has no name for a moment; a note in the backup folder says so, and {@link putBackOriginals}
 * repairs a kill in that moment.
 *
 * Known limit: a program that puts a new file at the place in the moment between the last check and
 * the rename loses it.
 */

import { type Dirent, constants as fsConstants, type Stats } from 'node:fs';
import { lstat, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  assertNothingBeside,
  chmod,
  copyFile,
  link,
  mkdir,
  removeEmptyFolder,
  rename,
  symlink,
  unlink,
  utimes,
  writeFile,
} from '../utils/disk.js';
import { warn } from '../utils/logger.js';
import {
  assertFolderWritable,
  assertReplaceable,
  type FilePlace,
  hasNoHardLinks,
  isModeRight,
  lstatOrNull,
  nameBeside,
  outsideFolderReason,
  placeOfFile,
  placeToWrite,
  stricterMode,
  temporaryNameFor,
} from './project-path.js';
import { findNotes, forgetNote, RunBackup, type RunNote } from './run-backup.js';

/** Of commands other than `init`. */
const BACKUP_PREFIX = '.omcustom-backup-';

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code;

/** What was at a path when it was read. */
export interface FileRead {
  /** The content; null when nothing was there */
  bytes: Buffer | null;
  /** The way to it; without it, only the content is compared */
  place?: FilePlace;
}

/** Read a file that will be replaced: {@link UserFileChange} takes both parts of the answer. */
export async function readUserFile(path: string): Promise<FileRead> {
  // First, so that a link that changes in between is noticed
  const place = await placeOfFile(path);
  const bytes = await readFile(path).catch((err: unknown) => {
    if (codeOf(err) === 'ENOENT') return null;
    throw err;
  });
  return { bytes, place };
}

/** What a later write of the same run may replace, after it wrote `bytes`. */
export async function writtenAs(path: string, bytes: Buffer): Promise<FileRead> {
  // A umask that takes from the owner can hide the new file: then its content is compared
  const place = await placeOfFile(path).catch(() => undefined);
  return { bytes, place };
}

export interface UserFileChange {
  /** What the caller read at the path; null when nothing was there */
  read: Buffer | null;
  /** The way to it then. Another one now, also to a file with the same content, stops the write */
  place?: FilePlace;
  /** A link at the path gives way wherever it leads; the file it leads to is not touched */
  replaceLinks?: boolean;
  /** The new content, made from `read` */
  next: string | Buffer;
  /** Permission bits of the user's file that the content comes from; an existing one may be stricter */
  mode?: number;
  /** Permission bits to make a new file with, less what the umask takes; `mode` goes first */
  createMode?: number;
  /** Only find out whether it can be replaced: every check that needs no write */
  preview?: boolean;
  /** Hard links of the file, by their real places: they get the new file as well */
  otherNames?: readonly string[];
}

/** What became of an original. */
export interface KeptOriginal {
  /** Where it is now */
  kept: string;
  /** Somebody wrote into it while it was replaced: that text is only in `kept` */
  editedMeanwhile?: true;
  /** It could not be read afterwards, so nobody knows whether somebody wrote into it */
  unread?: true;
  /** The ones of the other names that did not get the new file, with the reason */
  separated?: { name: string; reason: string }[];
}

export interface UserFileResult extends Partial<KeptOriginal> {
  changed: boolean;
  /** The text of a link out of the project that the new file took the place of */
  replacedLink?: string;
}

const CHANGED = 'it changed during this run. Run the command again';

/** Somebody else changed the file since the caller read it. Nothing was replaced. */
export class ChangedMeanwhileError extends Error {
  /** `kept`: where an older text of the user is that is not at the place any more */
  constructor(readonly kept?: string) {
    super(kept === undefined ? CHANGED : `${CHANGED}. What was there before is in ${kept}`);
    this.name = 'ChangedMeanwhileError';
  }
}

/** An original that holds, or may hold, something else than what the new file was made from. */
export interface LateEdit {
  /** Relative to the project */
  path: string;
  /** Where the original is */
  kept: string;
  /** It cannot be read, so that nobody knows */
  isUnread: boolean;
}

/**
 * The files were replaced, but somebody wrote into an original meanwhile, or may have. In English: the
 * commands say it with the messages of `printReplacedFiles`, and this module needs no package.
 */
export class LateEditError extends Error {
  constructor(readonly edits: readonly LateEdit[]) {
    const lines = edits.map(({ path, kept, isUnread }) =>
      isUnread
        ? `${path} was replaced, but its original cannot be read. An edit from that moment would only be in ${kept}.`
        : `${path} was edited while it was being replaced. That edit is in ${kept}.`
    );
    super(lines.join('\n'));
    this.name = 'LateEditError';
  }
}

/** What a killed run left: the names that {@link temporaryNameFor} gives. */
const LEFTOVER = /^(.+)\.omcustom-\d+-[0-9a-f]{12}\.tmp$/;

/** The name of an original beside its file: while that is replaced, and where the backup cannot be. */
const BESIDE = /^(.+)\.omcustom-\d+-[0-9a-f]{12}\.(?:aside|original)$/;

/**
 * Remove the unfinished files of killed runs for the file `name` in `folder`. With the project locked,
 * no run uses them. Only for a file that omcustom writes: beside any other one, a file with such a name
 * can only be the user's. `entries`: what is in the folder, when that is known.
 */
export async function removeLeftovers(
  folder: string,
  name: string,
  entries?: readonly Dirent[]
): Promise<void> {
  for (const entry of entries ?? (await readdir(folder, { withFileTypes: true }))) {
    if (!entry.isFile() || LEFTOVER.exec(entry.name)?.[1] !== name) continue;
    await unlink(join(folder, entry.name)).catch(() => undefined);
  }
}

/** The permission bits of the new file; undefined leaves them to `createMode` and the umask. */
function finalMode(found: Stats | null, isLink: boolean, mode?: number): number | undefined {
  if (found === null) return mode === undefined ? undefined : mode & 0o777;
  const bits = mode === undefined ? found.mode & 0o777 : stricterMode(found.mode, mode);
  return isLink ? bits | 0o600 : bits;
}

/** Whether both places are names of one file. Throws when one of them is not there. */
export const isSameFile = async (one: string, other: string): Promise<boolean> => {
  const [a, b] = await Promise.all([one, other].map((path) => lstat(path, { bigint: true })));
  return a?.dev === b?.dev && a?.ino === b?.ino;
};

const isEqual = async (path: string, bytes: Buffer): Promise<boolean> =>
  (await readFile(path)).equals(bytes);

/** Put `temporary` in place of `file`, which has the second name `kept`. */
async function swapLinked(
  temporary: string,
  file: string,
  read: Buffer,
  kept: string,
  backup: RunBackup
): Promise<string> {
  try {
    // The place last: what is written into the file from now on is found at the end
    if (!(await isEqual(kept, read)) || !(await isSameFile(file, kept))) {
      throw new ChangedMeanwhileError();
    }
    await rename(temporary, file);
    return kept;
  } catch (err) {
    // Somebody replaced the file: this is the last name of the old one now
    if (!(await isSameFile(file, kept).catch(() => false))) throw new ChangedMeanwhileError(kept);
    await backup.drop(kept, true);
    throw err;
  }
}

/** What {@link swapMoved} moves the original with. */
interface Move {
  file: string;
  aside: string;
  /** The name beside the file that it gets when the backup is on another file system */
  original: string;
  /** The copy in the backup, whose place it takes */
  copy: string;
  note: string;
}

/** Give the moved original its name in the backup. Returns where it is. */
async function finishAside({ aside, original, copy, note }: Move): Promise<string> {
  try {
    await rename(aside, copy);
  } catch {
    // The note stays: also after a kill, somebody has to say where the original is
    return rename(aside, original).then(
      () => original,
      () => aside
    );
  }
  await forgetNote(note);
  return copy;
}

/** Move the original away from its place, with a note that a kill leaves behind. */
async function moveAside(
  { file, read, name }: Original,
  targetDir: string,
  backup: RunBackup
): Promise<Move> {
  const copy = await notKept(backup.save(name, read, (await stat(file)).mode));
  const [aside, original] = [nameBeside(file, 'aside'), nameBeside(file, 'original')];
  let note: string | undefined;
  try {
    const folder = relative(await realpath(targetDir), await realpath(dirname(file)));
    const inProject = (place: string): string => join(folder, basename(place)).split(sep).join('/');
    note = await backup.note({
      kind: 'moved',
      file: inProject(file),
      places: [inProject(aside), inProject(original)],
    });
    await rename(file, aside);
    return { file, aside, original, copy, note };
  } catch (err) {
    if (note !== undefined) await forgetNote(note);
    await backup.drop(copy);
    throw err;
  }
}

/** {@link swapLinked} where hard links do not work: the original moves away first. */
async function swapMoved(
  temporary: string,
  original: Original,
  targetDir: string,
  backup: RunBackup
): Promise<string> {
  const { file, read } = original;
  const move = await moveAside(original, targetDir, backup);
  try {
    // From now on nobody reaches the original by its path
    const isFree = (await lstatOrNull(file)) === null;
    if (!isFree || !(await isEqual(move.aside, read))) throw new ChangedMeanwhileError();
    await rename(temporary, file);
  } catch (err) {
    if (await putBack(move.aside, file)) {
      await forgetNote(move.note);
      await backup.drop(move.copy);
      throw err;
    }
    throw new ChangedMeanwhileError(await finishAside(move));
  }
  return finishAside(move);
}

/** Give an original its place again. False when something else is there now, or it cannot be. */
async function putBack(aside: string, file: string): Promise<boolean> {
  try {
    if ((await lstatOrNull(file)) !== null) return false;
    await rename(aside, file);
    return true;
  } catch {
    return false;
  }
}

/** A file to replace, as the caller found it. */
export interface Original {
  /** The real file */
  file: string;
  /** What the caller read there */
  read: Buffer;
  /** Its name for the backup, relative to the project */
  name: string;
  /** See {@link UserFileChange} */
  otherNames?: readonly string[];
}

/** Makes the new file at a temporary name beside its place. */
export type MakeFile = (temporary: string) => Promise<void>;

async function withTemporary<T>(
  file: string,
  make: MakeFile,
  use: (temporary: string) => Promise<T>
): Promise<T> {
  await assertNothingBeside(file);
  const temporary = temporaryNameFor(file);
  try {
    await make(temporary);
    return await use(temporary);
  } catch (err) {
    await unlink(temporary).catch(() => undefined);
    throw err;
  }
}

/** Say of an error that the original could not be kept, and so nothing was replaced. */
const notKept = <T>(keeping: Promise<T>): Promise<T> =>
  keeping.catch((err: unknown) => {
    // Gone since it was read
    if (codeOf(err) === 'ENOENT') throw err;
    const said = `it may hold your edits and could not be backed up (${reasonOf(err)})`;
    throw new Error(said, { cause: err });
  });

/** Make `name`, a second name of the original at `kept`, one of the new `file`. */
async function nameAgain(name: string, file: string, kept: string): Promise<void> {
  const make = (temporary: string): Promise<void> =>
    link(file, temporary).catch((err: unknown) => {
      if (!hasNoHardLinks(err)) throw err;
      return copyFile(file, temporary);
    });
  await withTemporary(name, make, async (temporary) => {
    if (!(await isSameFile(name, kept).catch(() => false))) throw new ChangedMeanwhileError();
    await rename(temporary, name);
  });
}

/** Put `temporary` in place of the file. Returns where the original is. */
async function swapOriginal(
  temporary: string,
  original: Original,
  targetDir: string,
  backup: RunBackup
): Promise<string> {
  const { file, read, name, otherNames = [] } = original;
  try {
    for (const other of otherNames) {
      if (!(await isSameFile(file, other))) throw new ChangedMeanwhileError();
    }
    const linked = await notKept(backup.keep(name, file));
    return linked === null
      ? await swapMoved(temporary, original, targetDir, backup)
      : await swapLinked(temporary, file, read, linked, backup);
  } catch (err) {
    // Gone since it was read
    throw codeOf(err) === 'ENOENT' ? new ChangedMeanwhileError() : err;
  }
}

/**
 * Put the file that `make` writes in the place of an existing one, whose original the backup of the run
 * holds afterwards. Every replacement goes through here. Throws without a change when the original
 * cannot be kept, or when it, or one of its names, is not what the caller found any more.
 */
export async function replaceOriginal(
  targetDir: string,
  original: Original,
  make: MakeFile,
  backup: RunBackup
): Promise<KeptOriginal> {
  const { file, read, otherNames = [] } = original;
  return withTemporary(file, make, async (temporary) => {
    const kept = await swapOriginal(temporary, original, targetDir, backup);
    const separated: { name: string; reason: string }[] = [];
    for (const name of otherNames) {
      await nameAgain(name, file, kept).catch((err: unknown) =>
        separated.push({ name, reason: reasonOf(err) })
      );
    }
    const result = { kept, ...(separated.length > 0 ? { separated } : {}) };
    // A program that had the file open can have written into it until now
    const last = await readFile(kept).catch(() => null);
    if (last === null) return { ...result, unread: true };
    return last.equals(read) ? result : { ...result, editedMeanwhile: true };
  });
}

/** An original that the next command finds beside its file, see {@link putBackOriginals}. */
export interface LeftOriginal {
  path: string;
  /** Call it when the user has been told */
  told(): Promise<void>;
}

/** What to do about one note of a moved original; null when it is settled. */
async function settleMove(
  targetDir: string,
  { file, places }: Extract<RunNote, { kind: 'moved' }>
): Promise<{ path: string; isFinal: boolean } | null> {
  const isBeside = places.every(
    (place) =>
      dirname(place) === dirname(file) && BESIDE.exec(basename(place))?.[1] === basename(file)
  );
  const folder = join(targetDir, dirname(file));
  // The folder can be a link by now
  if (!isBeside || (await outsideFolderReason(targetDir, folder)) !== null) return null;
  const [aside, original] = places.map((place) => join(targetDir, place)) as [string, string];
  if ((await lstatOrNull(aside)) !== null) {
    return (await putBack(aside, join(targetDir, file))) ? null : { path: aside, isFinal: false };
  }
  return (await lstatOrNull(original)) === null ? null : { path: original, isFinal: true };
}

/**
 * Repair what a run left that was killed while a file had no name: the original gets its place
 * again, wherever that is. Returns the originals that stay beside their file, because something else
 * has its place, or because the backup cannot hold them. Call it with the project locked, before
 * anything is read.
 */
export async function putBackOriginals(targetDir: string): Promise<LeftOriginal[]> {
  const left: LeftOriginal[] = [];
  for (const { note, path: notePath, folder } of await findNotes(targetDir)) {
    if (note.kind !== 'moved') continue;
    const found = await settleMove(targetDir, note).catch(() => undefined);
    // What cannot be looked at now is looked at again
    if (found === undefined) continue;
    if (found === null) {
      await forgetNote(notePath);
      // Of a run that was killed before anything else was in it
      await removeEmptyFolder(folder).catch(() => undefined);
      continue;
    }
    const told = async (): Promise<void> => {
      if (found.isFinal) await forgetNote(notePath);
    };
    left.push({ path: found.path, told });
  }
  return left;
}

/** Give `temporary` its name, where nothing may be. */
async function placeNew(temporary: string, file: string): Promise<void> {
  try {
    await link(temporary, file).catch(async (err: unknown) => {
      if (!hasNoHardLinks(err)) throw err;
      await copyFile(temporary, file, fsConstants.COPYFILE_EXCL);
      const { mode, atime, mtime } = await stat(temporary);
      await chmod(file, mode & 0o777);
      await utimes(file, atime, mtime);
    });
  } catch (err) {
    throw codeOf(err) === 'EEXIST' ? new ChangedMeanwhileError() : err;
  }
  await unlink(temporary).catch(() => undefined);
}

/** Put the file that `make` writes where nothing is. One that appears meanwhile stays. */
export const makeNewFile = (file: string, make: MakeFile): Promise<void> =>
  withTemporary(file, make, (temporary) => placeNew(temporary, file));

/** The same for a link. */
export async function makeNewLink(path: string, target: string): Promise<void> {
  await symlink(target, path).catch((err: unknown) => {
    throw codeOf(err) === 'EEXIST' ? new ChangedMeanwhileError() : err;
  });
}

/** Give `file` the second name `name`, where nothing is. */
export async function makeSecondName(file: string, name: string): Promise<void> {
  await link(file, name).catch(async (err: unknown) => {
    if (codeOf(err) === 'EEXIST') throw new ChangedMeanwhileError();
    if (!hasNoHardLinks(err)) throw err;
    await copyFile(file, name, fsConstants.COPYFILE_EXCL);
  });
}

/** Put what `make` writes in the place of the link at `path` with the text `target`. */
export const replaceLink = (path: string, target: string, make: MakeFile): Promise<void> =>
  withTemporary(path, make, async (temporary) => {
    if ((await readlink(path).catch(() => null)) !== target) throw new ChangedMeanwhileError();
    await rename(temporary, path);
  });

/**
 * Replace the file at `path` of the project `targetDir`, or make it. Follows links inside the project;
 * one that leads out gives way to a regular file, and the file it leads to is not touched. Throws
 * without a change when the original cannot be kept, when it is not what the caller read any more
 * ({@link ChangedMeanwhileError}), or when the file or its folder cannot be written.
 */
export async function replaceUserFile(
  targetDir: string,
  path: string,
  change: UserFileChange,
  backup: RunBackup
): Promise<UserFileResult> {
  const { read, place, replaceLinks, preview = false, createMode, otherNames } = change;
  const next = Buffer.from(change.next);
  const { file, replacedLink } = await placeToWrite(targetDir, path, replaceLinks);
  // After `file` is known: a link that changes later leads this write nowhere else
  const isSamePlace = place === undefined || isDeepStrictEqual(await placeOfFile(path), place);
  if (!isSamePlace) throw new ChangedMeanwhileError();
  const found = await stat(file).catch(() => null);
  const mode = finalMode(found, replacedLink !== null, change.mode);
  const isSame = found !== null && read?.equals(next) && isModeRight(found.mode, mode ?? 0);
  if (isSame && replacedLink === null) return { changed: false };

  await assertReplaceable(file);
  await assertNothingBeside(file);
  const name = relative(targetDir, path).split(sep).join('/');
  const isKeeping = replacedLink === null && read !== null;
  const linkResult = { changed: true, ...(replacedLink === null ? {} : { replacedLink }) };
  if (preview) {
    if (!isKeeping) return linkResult;
    await assertFolderWritable(targetDir);
    return { changed: true, kept: backup.placeFor(name) };
  }

  await mkdir(dirname(file), { recursive: true });
  await removeLeftovers(dirname(file), basename(file));
  const make = async (temporary: string): Promise<void> => {
    await writeFile(temporary, next, { flag: 'wx', mode: mode ?? createMode });
    if (mode !== undefined) await chmod(temporary, mode);
  };
  if (isKeeping) {
    const original = { file, read, name, otherNames };
    return { changed: true, ...(await replaceOriginal(targetDir, original, make, backup)) };
  }
  if (replacedLink === null) await makeNewFile(file, make);
  else await replaceLink(file, replacedLink, make);
  return linkResult;
}

export type ProjectWriteOptions = Pick<UserFileChange, 'preview' | 'mode' | 'createMode'>;

/**
 * {@link replaceUserFile} for a caller without a backup folder of its own. A link that leads to a file
 * outside the project gives way to a regular file, which is named. Returns whether the file changed.
 *
 * @throws {LateEditError} when somebody wrote into the old file meanwhile
 */
export async function writeProjectFile(
  targetDir: string,
  path: string,
  content: string | Buffer,
  options: ProjectWriteOptions = {}
): Promise<boolean> {
  const { file, replacedLink } = await placeToWrite(targetDir, path);
  const read = await readFile(file).catch((err: unknown) => {
    if (replacedLink !== null || codeOf(err) === 'ENOENT') return null;
    throw err;
  });
  const backup = new RunBackup(targetDir, BACKUP_PREFIX);
  const change = { read, next: content, ...options };
  const { changed, kept, editedMeanwhile, unread } = await replaceUserFile(
    targetDir,
    path,
    change,
    backup
  );
  if (options.preview || !changed) return changed;
  const name = relative(targetDir, path).split(sep).join('/');
  if (kept !== undefined && (editedMeanwhile || unread)) {
    throw new LateEditError([{ path: name, kept, isUnread: unread === true }]);
  }
  if (replacedLink !== null) warn('fs.link_replaced', { path: name, target: replacedLink });
  return true;
}

/** {@link writeProjectFile} for a settings file, `<project>/.claude/<name>`. */
export async function writeSettingsFile(
  path: string,
  content: string | Buffer,
  options?: ProjectWriteOptions
): Promise<boolean> {
  return writeProjectFile(dirname(dirname(path)), path, content, options);
}
