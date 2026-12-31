/**
 * The state of files that a command copies but cannot lock: when it is the same before and after,
 * all the copies are of one state.
 */

import type { Dirent } from 'node:fs';
import { lstat, readdir, readlink, stat } from 'node:fs/promises';
import { join } from 'node:path';

/** Changes with every write, also with one that sets the old time stamp again. */
async function stateOf(path: string): Promise<string> {
  const { dev, ino, size, mode, mtimeNs, ctimeNs } = await stat(path, { bigint: true });
  return [dev, ino, size, mode, mtimeNs, ctimeNs].join(' ');
}

/** The state of single files, by the names they are copied to. */
export async function stateOfFiles(files: Iterable<readonly [string, string]>): Promise<string> {
  const states: string[] = [];
  for (const [name, path] of files) states.push(`${name}\0${await stateOf(path)}`);
  return states.sort().join('\n');
}

/** The state of everything in the folders and files `names` of `root`; missing ones count too. */
export async function stateOfTree(root: string, names: readonly string[]): Promise<string> {
  const states: string[] = [];
  const add = async (path: string, name: string, isFolder: boolean): Promise<void> => {
    if (isFolder) {
      const entries: Dirent[] = await readdir(path, { withFileTypes: true });
      for (const entry of entries) {
        await add(join(path, entry.name), `${name}/${entry.name}`, entry.isDirectory());
      }
    }
    const link = await readlink(path).catch(() => null);
    // Of a folder only its names count: something else may write there what is not copied
    const state = isFolder ? '' : await stateOf(path).catch(() => 'missing');
    states.push([name, link, state].join('\0'));
  };
  for (const name of names) {
    const path = join(root, name);
    const found = await lstat(path).catch(() => null);
    await add(path, name, found?.isDirectory() === true);
  }
  return states.sort().join('\n');
}
