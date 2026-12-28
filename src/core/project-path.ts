/**
 * Where a path of a project folder really leads (#2128), and the writes that depend on it. A link that stays inside the project is
 * followed; nothing is written through one that leads out of it.
 */

import { randomBytes } from 'node:crypto';
import { constants as fsConstants, type Stats } from 'node:fs';
import {
  access,
  chmod,
  lstat,
  mkdir,
  readFile,
  readlink,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, parse, relative, sep } from 'node:path';
import { warn } from '../utils/logger.js';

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
  if (real !== null) return real;
  const place = await followPath(path);
  // A file system that ignores case knows the right spelling of what exists
  const existing = await nearestExisting(place);
  return join(await realpath(existing), relative(existing, place));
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
  const isSame = real.normalize().toLowerCase() === path.normalize().toLowerCase();
  return isSame ? null : real.split(sep).join('/');
}

/** Why nothing may be written through the link at `path`, or null when it stays in the project. */
export async function outsideLinkReason(targetDir: string, path: string): Promise<string | null> {
  const name = relative(targetDir, path).split(sep).join('/');
  const target = await readlink(path);
  const real = await realpath(path).catch(() => null);
  if (real === null) return `${name} is a broken link to ${target}`;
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
 * then inside too. A link that leads out gives way. Throws when a folder on the way leads out.
 */
export async function placeToWrite(targetDir: string, path: string): Promise<WritePlace> {
  const reason = await outsideFolderReason(targetDir, dirname(path));
  if (reason !== null) throw new Error(reason);
  if (!(await lstatOrNull(path))?.isSymbolicLink()) return { file: path, replacedLink: null };
  return (await leadsOutside(targetDir, path))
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

/**
 * Replace `file` in one step: `make` writes the new one beside it, and a rename puts it in place,
 * so a failure or a full disk leaves the old one as it was. `check` runs right before the rename.
 */
export async function swapFile(
  file: string,
  make: (temporary: string) => Promise<void>,
  check?: () => Promise<void>
): Promise<void> {
  const temporary = `${file}.omcustom-${process.pid}-${randomBytes(6).toString('hex')}.tmp`;
  try {
    await make(temporary);
    await check?.();
    await rename(temporary, file);
  } catch (err) {
    await unlink(temporary).catch(() => undefined);
    throw err;
  }
}

export interface ProjectWriteOptions {
  /** Only find out whether it can be written: every check, no write */
  preview?: boolean;
  /** Permission bits of the user's file that the content comes from; an existing one may be stricter */
  mode?: number;
  /** Permission bits to make a new file with, less what the umask takes; `mode` goes first */
  createMode?: number;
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
 * Write a file whose new content was made from the old one, so that nothing has to be saved: the
 * config, settings, `.gitignore`. The caller has read the old one; when it cannot be read, nothing
 * is written. Anything else is written by `ReplaceGuard`. A link that leads to a file outside the
 * project gives way to a regular file, which is named; that outside file is not touched. Returns
 * whether the file changed.
 */
export async function writeProjectFile(
  targetDir: string,
  path: string,
  content: string | Buffer,
  { preview = false, mode, createMode }: ProjectWriteOptions = {}
): Promise<boolean> {
  const { file, replacedLink } = await placeToWrite(targetDir, path);
  const bytes = Buffer.from(content);
  const old = await readFile(file).catch((err: unknown) => {
    if (replacedLink !== null || codeOf(err) === 'ENOENT') return null;
    throw err;
  });
  // The content may come from a private file: the copy is not readable for more people
  const found = await stat(file).catch(() => null);
  let bits = mode;
  if (found !== null) {
    bits = mode === undefined ? found.mode & 0o777 : stricterMode(found.mode, mode);
    if (replacedLink !== null) bits |= 0o600;
    else if (old?.equals(bytes) && bits === (found.mode & 0o777)) return false;
  }
  await assertReplaceable(file);
  if (preview) return true;
  await mkdir(dirname(file), { recursive: true });
  await swapFile(file, async (temporary) => {
    await writeFile(temporary, bytes, { flag: 'wx', mode: bits ?? createMode });
    if (bits !== undefined) await chmod(temporary, bits);
  });
  if (replacedLink !== null) {
    const name = relative(targetDir, path).split(sep).join('/');
    warn('fs.link_replaced', { path: name, target: replacedLink });
  }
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
