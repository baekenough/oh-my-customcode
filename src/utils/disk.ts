/**
 * The one way to change something on disk. Each call asks about every name that it makes, replaces,
 * moves or removes, see `companion-files.ts`, and throws a {@link BesideError} before it changes
 * anything. Who writes through a link asks about what it leads to as well. A file that is only read
 * from is not asked about: the source of a copy, the first name of a link.
 *
 * A caller that takes several steps asks for all of its names with {@link assertNothingBeside} before
 * the first one. One that cleans up after omcustom ignores the error and leaves the file.
 *
 * `tests/unit/core/disk.test.ts` fails when other code in src takes such a function from `node:fs`.
 */

import * as fsSync from 'node:fs';
import * as fsp from 'node:fs/promises';
import {
  assertNothingBeside,
  assertNothingBesideSync,
  assertNothingBesideTargetSync,
} from './companion-files.js';

export { assertNothingBeside, BesideError, removeEmptyFolder } from './companion-files.js';

type WriteOptions = { encoding?: BufferEncoding; flag?: string; mode?: number } | BufferEncoding;
type FolderOptions = { recursive?: boolean; mode?: number };

/** `isNew`: the call fails where something is, also a link, and so follows none. */
const askToWrite = (path: string, isNew: boolean): void =>
  isNew ? assertNothingBesideSync(path) : assertNothingBesideTargetSync(path);

export async function writeFile(
  path: string,
  data: string | Uint8Array,
  options?: WriteOptions
): Promise<void> {
  askToWrite(path, typeof options === 'object' && options.flag?.includes('x') === true);
  await fsp.writeFile(path, data, options);
}

/** To write; who only reads takes `open` from `node:fs`. */
export async function open(path: string, flags: string, mode?: number): Promise<fsp.FileHandle> {
  askToWrite(path, flags.includes('x'));
  return fsp.open(path, flags, mode);
}

/** A folder that is there already is not made, and nothing happens to what is beside it. */
const isFolderThere = (path: string): boolean => fsSync.existsSync(path);

export async function mkdir(path: string, options?: FolderOptions): Promise<string | undefined> {
  if (!isFolderThere(path)) await assertNothingBeside(path);
  return fsp.mkdir(path, options);
}

export async function mkdtemp(prefix: string): Promise<string> {
  // Six letters more make a name that nobody knows
  return fsp.mkdtemp(prefix);
}

export async function rename(from: string, to: string): Promise<void> {
  await assertNothingBeside(from);
  await assertNothingBeside(to);
  await fsp.rename(from, to);
}

export async function link(from: string, to: string): Promise<void> {
  await assertNothingBeside(to);
  await fsp.link(from, to);
}

export async function symlink(target: string, path: string): Promise<void> {
  await assertNothingBeside(path);
  await fsp.symlink(target, path);
}

export async function copyFile(from: string, to: string, mode?: number): Promise<void> {
  askToWrite(to, ((mode ?? 0) & fsSync.constants.COPYFILE_EXCL) !== 0);
  await fsp.copyFile(from, to, mode);
}

export async function unlink(path: string): Promise<void> {
  await assertNothingBeside(path);
  await fsp.unlink(path);
}

/**
 * Remove a folder with everything in it. Only for one that this run made itself with a random name: it
 * does not ask about what is in the folder.
 */
export async function removeTree(path: string): Promise<void> {
  await assertNothingBeside(path);
  await fsp.rm(path, { recursive: true, force: true });
}

// These two change no name: measured on exFAT and FAT32, what is beside stays as it is
export const chmod = (path: string, mode: number): Promise<void> => fsp.chmod(path, mode);
export const utimes = (path: string, atime: Date, mtime: Date): Promise<void> =>
  fsp.utimes(path, atime, mtime);

export function writeFileSync(path: string, data: string): void {
  askToWrite(path, false);
  fsSync.writeFileSync(path, data, 'utf-8');
}

export function mkdirSync(path: string, options?: FolderOptions): void {
  if (!isFolderThere(path)) assertNothingBesideSync(path);
  fsSync.mkdirSync(path, options);
}
