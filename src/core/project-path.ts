/**
 * Where a path of a project folder really leads (#2128). A link that stays inside the project is
 * followed; nothing is written through one that leads out of it.
 */

import { randomBytes } from 'node:crypto';
import { constants as fsConstants, type Stats } from 'node:fs';
import { access, lstat, readlink, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, relative, sep } from 'node:path';
import { assertNothingBeside, mkdir, rename, unlink } from '../utils/disk.js';

/** Upper bound on the links followed from one path. */
const MAX_LINKS = 40;

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code;

export async function lstatOrNull(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (err) {
    if (codeOf(err) === 'ENOENT') return null;
    throw err;
  }
}

/** Told about every place on the way, with the text of the link there, or null when it is none. */
export type VisitPlace = (place: string, link: string | null) => void;

/**
 * Follow an absolute path one step at a time, as the operating system does: a link is followed
 * before the `..` behind it is applied, so `cache/../x` is next to what `cache` leads to. A path
 * library drops `cache/..` instead. `path` may hold `..`; what does not exist is taken as it is.
 */
export async function followPath(path: string, visit?: VisitPlace): Promise<string> {
  const split = (text: string): string[] => text.split(sep === '/' ? '/' : /[\\/]/);
  let current = parse(path).root;
  const pending = split(path.slice(current.length));
  for (let links = 0; pending.length > 0; ) {
    const part = pending.shift() ?? '';
    if (part === '' || part === '.') continue;
    if (part === '..') {
      current = dirname(current);
      continue;
    }
    const place = join(current, part);
    const link = await readlink(place).catch(() => null);
    visit?.(place, link);
    if (link === null) {
      current = place;
      continue;
    }
    if (++links > MAX_LINKS) throw new Error('it is a link that leads back to itself');
    const { root } = parse(link);
    if (root !== '') current = root;
    pending.unshift(...split(link.slice(root.length)));
  }
  return current;
}

/**
 * The real path of a place that may not exist yet: links are followed to their end, also broken
 * ones, and missing folders are judged by the nearest one that exists.
 */
export async function realPlace(path: string): Promise<string> {
  const real = await realpath(path).catch(() => null);
  if (real !== null && !(await hasOtherNames(real))) return real;
  const place = await followPath(path);
  if (real !== null) {
    // On macOS, `realpath` can return any name of a hard link
    const name = join(await realpath(dirname(place)), basename(place));
    return isSameSpelling(real, name) ? real : name;
  }
  // A file system that ignores case knows the right spelling of what exists
  const existing = await nearestExisting(place);
  return join(await realpath(existing), relative(existing, place));
}

/** The way from a path to its file when that was read. Equal later: the path still means the same file. */
export interface FilePlace {
  /** Every link on the way, with its text */
  chain: { place: string; target: string }[];
  /** The real place, which may not exist */
  real: string;
  /** Equal for two names of one file; the real place when nothing is there */
  identity: string;
}

export async function identityOf(path: string): Promise<string> {
  const found = await stat(path, { bigint: true }).catch(() => null);
  return found === null ? realPlace(path) : `${found.dev}:${found.ino}`;
}

/** Look at the way to `path`. Throws for a link that leads back to itself. */
export async function placeOfFile(path: string): Promise<FilePlace> {
  const chain: FilePlace['chain'] = [];
  const real = await realPlace(path);
  await followPath(path, (place, target) => {
    if (target !== null) chain.push({ place, target });
  });
  return { chain, real, identity: await identityOf(real) };
}

const isSameSpelling = (one: string, other: string): boolean =>
  one.normalize().toLowerCase() === other.normalize().toLowerCase();

async function hasOtherNames(path: string): Promise<boolean> {
  const found = await stat(path).catch(() => null);
  return found?.isFile() === true && found.nlink > 1;
}

async function nearestExisting(path: string): Promise<string> {
  let current = path;
  while ((await lstatOrNull(current).catch(() => null)) === null && dirname(current) !== current) {
    current = dirname(current);
  }
  return current;
}

/**
 * The project-relative path of the file that writing `dest` through a link would reach, or null
 * when no link is involved or it leads out of the project.
 */
export async function linkedPathOf(targetDir: string, dest: string): Promise<string | null> {
  const real = relative(await realpath(targetDir), await realPlace(dest));
  if (real === '..' || real.startsWith(`..${sep}`) || isAbsolute(real)) return null;
  const path = relative(targetDir, dest);
  // A file system that ignores case can spell the same path differently
  return isSameSpelling(real, path) ? null : real.split(sep).join('/');
}

/** A project-relative path in a message. The one of the project folder itself is empty: `.` names it. */
export const shownPath = (path: string): string => (path === '' ? '.' : path);

/** Why nothing may be written through the link at `path`, or null when it stays in the project. */
export async function outsideLinkReason(targetDir: string, path: string): Promise<string | null> {
  const name = relative(targetDir, path).split(sep).join('/');
  const target = await readlink(path);
  if ((await stat(path).catch(() => null)) === null) return `${name} is a broken link to ${target}`;
  const real = await realPlace(path);
  // Both real, so that a project reached through a link (/tmp on macOS) compares as itself
  const root = await realpath(targetDir);
  if (real === root || real.startsWith(root + sep)) return null;
  return `${name} is a link to ${target}, outside the project, and nothing is written there`;
}

/**
 * Why nothing may be written in `dir`, a folder of the project that may not exist yet: a link on the
 * way leads out of the project, to files that others may use. Null when it may; a link to another
 * folder of the project is fine.
 */
export async function outsideFolderReason(targetDir: string, dir: string): Promise<string | null> {
  let current = targetDir;
  for (const part of relative(targetDir, dir).split(sep).filter(Boolean)) {
    if (part === '..') return 'it is outside the project';
    current = join(current, part);
    const found = await lstatOrNull(current);
    if (found === null) return null;
    const reason = found.isSymbolicLink() ? await outsideLinkReason(targetDir, current) : null;
    if (reason !== null) return reason;
    if (!(await stat(current)).isDirectory()) {
      return `${relative(targetDir, current).split(sep).join('/')} is not a directory`;
    }
  }
  return null;
}

/** Where writing `path` has to go, see {@link placeToWrite}. */
export interface WritePlace {
  /** The real file, which is the only one to write */
  file: string;
  /** The text of the link that gives way to a regular file, because it leads out of the project */
  replacedLink: string | null;
}

/**
 * The one decision about where a write to a project file goes. A link that stays in the project
 * stays, and the file it leads to is written, also one that does not exist yet; its real folder is
 * then inside too. A link that leads out gives way, with `replaceLinks` every one. Throws when a
 * folder on the way leads out.
 */
export async function placeToWrite(
  targetDir: string,
  path: string,
  replaceLinks = false
): Promise<WritePlace> {
  const reason = await outsideFolderReason(targetDir, dirname(path));
  if (reason !== null) throw new Error(reason);
  if (!(await lstatOrNull(path))?.isSymbolicLink()) return { file: path, replacedLink: null };
  return replaceLinks || (await leadsOutside(targetDir, path))
    ? { file: path, replacedLink: await readlink(path) }
    : { file: await realPlace(path), replacedLink: null };
}

/**
 * Throws when `file` cannot be replaced: every replacement is a rename in its folder, which would
 * also replace a read-only file, so that is asked for itself.
 */
export async function assertReplaceable(file: string): Promise<void> {
  const found = await lstatOrNull(file);
  if (found !== null && !found.isSymbolicLink()) {
    if (!found.isFile()) throw new Error('it is not a regular file');
    await access(file, fsConstants.W_OK);
  }
  await assertFolderWritable(dirname(file));
}

/** Throws when nothing can be made in `dir`, or in the folder above it that it would be made in. */
export async function assertFolderWritable(dir: string): Promise<void> {
  await access(await nearestExisting(dir), fsConstants.W_OK | fsConstants.X_OK);
}

/** A name beside `file` that nothing has. What a killed run leaves is found by this form. */
export const nameBeside = (file: string, ending: string): string =>
  `${file}.omcustom-${process.pid}-${randomBytes(6).toString('hex')}.${ending}`;

/** A name beside `file` for its next content. */
export const temporaryNameFor = (file: string): string => nameBeside(file, 'tmp');

/**
 * Error codes of `link` that mean "no hard link here, copy instead": another file system (EXDEV),
 * a file system without hard links or a policy that forbids them (EPERM, ENOTSUP, EOPNOTSUPP,
 * ENOSYS), a file at its link limit (EMLINK). Any other code is a real failure.
 */
const NO_HARD_LINK_CODES: ReadonlySet<string> = new Set([
  'EXDEV',
  'EPERM',
  'ENOTSUP',
  'EOPNOTSUPP',
  'ENOSYS',
  'EMLINK',
]);

/** Whether `err`, thrown by `link`, says that a copy has to do instead. */
export const hasNoHardLinks = (err: unknown): boolean => NO_HARD_LINK_CODES.has(codeOf(err) ?? '');

/**
 * Replace a record of omcustom that no user edits, as the registry in the home folder, in one step:
 * `make` writes the new one beside it, and a rename puts it in place, so a failure or a full disk
 * leaves the old one as it was. Every file that a user can have open goes through `user-file.ts`.
 */
export async function swapFile(
  file: string,
  make: (temporary: string) => Promise<void>
): Promise<void> {
  await assertNothingBeside(file);
  const temporary = temporaryNameFor(file);
  try {
    await make(temporary);
    await rename(temporary, file);
  } catch (err) {
    await unlink(temporary).catch(() => undefined);
    throw err;
  }
}

/**
 * Permission bits for a file that takes the place of one with the bits `old`: nobody gets access
 * that had none. The owner can write it, and a script is executable for those who can read it.
 */
export function stricterMode(old: number, next: number): number {
  const [was, wanted] = [old & 0o777, next & 0o777];
  if (was === wanted) return was;
  const bits = (was & wanted) | 0o600;
  return bits | (wanted & 0o111 & (bits >> 2));
}

/**
 * Whether a file lacks an executable bit that it ought to have. One too many is no reason to write it
 * again: FAT and exFAT show every file as executable. Windows has no such bits.
 */
export const lacksExecutable = (mode: number, wanted: number): boolean =>
  process.platform !== 'win32' && (wanted & ~mode & 0o111) !== 0;

/**
 * Whether a file is as private as `wanted`, and as executable: see {@link lacksExecutable}. Who can
 * read or write it counts for everybody. An executable bit too many shows nobody the content.
 */
export const isModeRight = (mode: number, wanted: number): boolean =>
  ((mode ^ wanted) & 0o666) === 0 && !lacksExecutable(mode, wanted);

/** Make a folder of the project; throws when it would be made outside of it. */
export async function makeProjectFolder(targetDir: string, dir: string): Promise<void> {
  const reason = await outsideFolderReason(targetDir, dir);
  if (reason !== null) throw new Error(reason);
  await mkdir(dir, { recursive: true });
}

/**
 * Remove a link of the project, never what it leads to. Throws when it is not a link, or when the
 * folder it is in is really outside the project: then it is somebody else's.
 */
export async function removeProjectLink(targetDir: string, path: string): Promise<void> {
  const reason = await outsideFolderReason(targetDir, dirname(path));
  if (reason !== null) throw new Error(reason);
  if (!(await lstat(path)).isSymbolicLink()) throw new Error('it is not a link');
  await unlink(path);
}

/** Whether `path` is a link to a place outside the project, also one that does not exist. */
export async function leadsOutside(targetDir: string, path: string): Promise<boolean> {
  if (!(await lstatOrNull(path))?.isSymbolicLink()) return false;
  const [root, real] = await Promise.all([realpath(targetDir), realPlace(path)]);
  return !real.startsWith(root + sep);
}
