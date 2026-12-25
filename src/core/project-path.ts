/**
 * Where a path of a project folder really leads (#2128). A link that stays inside the project is
 * followed; nothing is written through one that leads out of it.
 */

import { randomBytes } from 'node:crypto';
import type { Stats } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  readlink,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { warn } from '../utils/logger.js';

/** Upper bound on the links followed from one path. */
const MAX_LINKS = 40;

export async function lstatOrNull(path: string): Promise<Stats | null> {
  try {
    return await lstat(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * The real path of a place that may not exist yet: links are followed to their end, also broken
 * ones, and missing folders are judged by the nearest one that exists.
 */
export async function realPlace(path: string, followed = 0): Promise<string> {
  const real = await realpath(path).catch(() => null);
  if (real !== null) return real;
  if (followed > MAX_LINKS) throw new Error('it is a link that leads back to itself');
  const parent = dirname(path);
  const link = await readlink(path).catch(() => null);
  if (link !== null)
    return realPlace(resolve(await realPlace(parent, followed), link), followed + 1);
  return parent === path ? path : join(await realPlace(parent, followed), basename(path));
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

/**
 * Write a file whose new content was made from the old one, so that nothing has to be saved: the
 * lockfile, the config, settings, `.gitignore`. A link that leads to a file outside the project
 * gives way to a regular file, which is named; that outside file is not touched.
 */
export async function writeProjectFile(
  targetDir: string,
  path: string,
  content: string
): Promise<void> {
  const reason = await outsideFolderReason(targetDir, dirname(path));
  if (reason !== null) throw new Error(reason);
  await mkdir(dirname(path), { recursive: true });
  if (!(await leadsOutside(targetDir, path))) {
    await mkdir(dirname(await realPlace(path)), { recursive: true });
    await writeFile(path, content, 'utf-8');
    return;
  }
  const target = await readlink(path);
  // The content may come from a private file: the copy is not readable for more people
  const mode = await stat(path).then(
    (found) => (found.mode & 0o777) | 0o600,
    () => undefined
  );
  const temporary = `${path}.omcustom-${process.pid}-${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(temporary, content, { flag: 'wx', mode });
    if (mode !== undefined) await chmod(temporary, mode);
    await rename(temporary, path);
  } catch (err) {
    await unlink(temporary).catch(() => undefined);
    throw err;
  }
  warn('fs.link_replaced', { path: relative(targetDir, path).split(sep).join('/'), target });
}

/** {@link writeProjectFile} for a settings file, `<project>/.claude/<name>`. */
export async function writeSettingsFile(path: string, content: string): Promise<void> {
  await writeProjectFile(dirname(dirname(path)), path, content);
}

/** Whether `path` is a link to a place outside the project, also one that does not exist. */
export async function leadsOutside(targetDir: string, path: string): Promise<boolean> {
  if (!(await lstatOrNull(path))?.isSymbolicLink()) return false;
  const [root, real] = await Promise.all([realpath(targetDir), realPlace(path)]);
  return !real.startsWith(root + sep);
}
