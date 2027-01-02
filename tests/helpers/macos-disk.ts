/**
 * macOS with a disk that has no extended attributes (exFAT, FAT32), for tests on every machine. Each
 * function returns what puts the real thing back.
 */

import { type Mock, spyOn } from 'bun:test';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';

export type Part = readonly [id: number, at: number, length: number];

/** As macOS 27 writes it on exFAT: 2 parts, the attributes and an empty resource fork. */
export function companion(
  parts: readonly Part[] = [
    [9, 0x32, 0xeb0],
    [2, 0xee2, 0x11e],
  ]
): Buffer {
  const bytes = Buffer.alloc(4096);
  bytes.write('0005160700020000', 'hex');
  bytes.write('Mac OS X        ', 8);
  bytes.writeUInt16BE(parts.length, 24);
  for (const [index, part] of parts.entries()) {
    for (const [field, value] of part.entries()) {
      bytes.writeUInt32BE(value, 26 + index * 12 + field * 4);
    }
  }
  return bytes;
}

export function onPlatform(name: NodeJS.Platform): () => void {
  const real = process.platform;
  const set = (value: string): unknown =>
    Object.defineProperty(process, 'platform', { value, configurable: true });
  set(name);
  return () => void set(real);
}

/** Every disk is of another kind than the one of the system, or of the same. */
export function onDisk(kind: 'exfat' | 'apfs'): () => void {
  const spy = spyOn(fs, 'statfsSync').mockImplementation(((path: string) => ({
    type: path === '/' || kind === 'apfs' ? 26 : 24,
  })) as unknown as typeof fs.statfsSync);
  return () => spy.mockRestore();
}

/** `rmdir` as macOS does it on every file system: files named `._*` go with the folder. */
export function removeFoldersAsMacos(): () => void {
  const real = fsp.rmdir;
  const spy = spyOn(fsp, 'rmdir').mockImplementation(async (path) => {
    const entries = await fsp.readdir(path, { withFileTypes: true });
    if (entries.every((entry) => entry.isFile() && entry.name.startsWith('._'))) {
      for (const { name } of entries) await fsp.rm(join(String(path), name));
    }
    return real(path);
  });
  return () => spy.mockRestore();
}

const besideOf = (path: string): string => join(dirname(path), `._${basename(path)}`);
const isThere = (path: string): boolean =>
  fs.readdirSync(dirname(path), { encoding: 'utf8' }).includes(basename(path));

export interface StandInDisk {
  /** Every name below the root that was made, replaced, moved or removed */
  readonly changed: Set<string>;
  /** The ones to which something else than a temporary file was moved, and where that was */
  readonly moves: ReadonlyMap<string, string>;
  /** Every name for which omcustom looked whether something is beside it */
  readonly asked: ReadonlySet<string>;
  restore(): void;
}

/**
 * Below `root`, the calls of `node:fs` do to a `._X` what they do on exFAT and FAT32, as measured with
 * macOS 27: whoever makes `X`, or renames something to it, writes over `._X`, and it goes with an `X`
 * that is removed or moved. To write into an `X` that is there harms nothing. No hard links.
 */
export function actAsMacos(root: string): StandInDisk {
  const changed = new Set<string>();
  const asked = new Set<string>();
  const moves = new Map<string, string>();
  const spies: Mock<(...args: never[]) => unknown>[] = [];
  const { existsSync, lstatSync, rmSync } = fs;
  const { writeFileSync } = fs;
  const isBelow = (path: string): boolean => path.startsWith(root + sep);
  const note = (path: string): boolean => {
    if (!isBelow(path)) return false;
    changed.add(path);
    return existsSync(dirname(path)) && isThere(besideOf(path));
  };
  const isFile = (path: string): boolean =>
    lstatSync(path).isFile() || lstatSync(path).isSymbolicLink();
  const made = (path: string): void => {
    if (!note(path) || !isFile(besideOf(path))) return;
    rmSync(besideOf(path));
    writeFileSync(besideOf(path), companion());
  };
  const gone = (path: string): void => {
    if (note(path) && isFile(besideOf(path))) rmSync(besideOf(path));
  };
  /** `path`, when nothing is there, and the folders above it that are missing */
  const missing = (path: string): string[] => {
    const names: string[] = [];
    for (let at = path; isBelow(at); at = dirname(at)) {
      if (existsSync(dirname(at)) && isThere(at)) break;
      names.push(at);
    }
    return names;
  };
  type Call = (...args: unknown[]) => unknown;
  const replace = (on: object, name: string, harm: (args: string[]) => () => void): void => {
    const real = (on as Record<string, Call>)[name] as Call;
    const spy = spyOn(on as Record<string, Call>, name) as unknown as Mock<Call>;
    spy.mockImplementation((...args: unknown[]) => {
      const after = harm(args as string[]);
      const result = real(...args);
      if (!(result instanceof Promise)) {
        after();
        return result;
      }
      return result.then((value) => {
        after();
        return value;
      });
    });
    spies.push(spy as unknown as (typeof spies)[number]);
  };
  /** What a write to `path` makes: behind a link, what that leads to */
  const endOf = (path: string): string => {
    let at = path;
    for (let n = 0; n < 40 && lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink(); n++) {
      const text = fs.readlinkSync(at);
      const next = isAbsolute(text) ? text : `${dirname(at)}/${text}`;
      if (!existsSync(dirname(next))) return next;
      at = join(fs.realpathSync.native(dirname(next)), basename(next));
    }
    return at;
  };
  const making =
    (at: number, isFollowing = false) =>
    (args: string[]): (() => void) => {
      const path = args[at] as string;
      const names = missing(isFollowing ? endOf(path) : path);
      return () => names.forEach(made);
    };
  const replacing = (args: string[]) => {
    const end = endOf(args[1] as string);
    return () => made(end);
  };
  const removing = (args: string[]) => () => gone(args[0] as string);
  for (const name of ['writeFile', 'open']) replace(fsp, name, making(0, true));
  replace(fsp, 'mkdir', making(0));
  replace(fs, 'writeFileSync', making(0, true));
  replace(fs, 'mkdirSync', making(0));
  replace(fsp, 'symlink', making(1));
  replace(fsp, 'copyFile', replacing);
  replace(fsp, 'rename', (args) => () => {
    if (isBelow(args[1] as string)) moves.set(args[1] as string, args[0] as string);
    gone(args[0] as string);
    made(args[1] as string);
  });
  for (const name of ['unlink', 'rmdir', 'rm']) replace(fsp, name, removing);
  const { link } = fsp;
  const linking = spyOn(fsp, 'link').mockImplementation(async (from, to) => {
    if (![from, to].some((path) => isBelow(String(path)))) return link(from, to);
    throw Object.assign(new Error('ENOTSUP: no hard links'), { code: 'ENOTSUP' });
  });
  const looking = spyOn(fs, 'lstatSync').mockImplementation(((path: string, options: object) => {
    const name = basename(path);
    if (isBelow(path) && name.startsWith('._')) asked.add(join(dirname(path), name.slice(2)));
    return lstatSync(path, options);
  }) as typeof fs.lstatSync);
  const settings = [onPlatform('darwin'), onDisk('exfat')];
  return {
    changed,
    moves,
    asked,
    restore: () => {
      for (const spy of [...spies, linking, looking]) spy.mockRestore();
      for (const undo of settings) undo();
    },
  };
}

/**
 * `lstat` of an empty file as on exFAT and FAT32: the number of its inode is negative, and another one
 * under each name. A file with content, a folder and a link keep theirs.
 */
export function inventInodes(): () => void {
  const real = fsp.lstat;
  const numbers = new Map<string, bigint>();
  const spy = spyOn(fsp, 'lstat').mockImplementation((async (path: string, options?: object) => {
    const found = (await real(path, options)) as unknown as { ino: bigint | number; size: unknown };
    if (Number(found.size) !== 0 || !(found as unknown as fs.Stats).isFile()) return found;
    const ino = numbers.get(path) ?? -5n - BigInt(numbers.size);
    numbers.set(path, ino);
    // As a number, they are all one and the same
    found.ino = typeof found.ino === 'bigint' ? ino : Number(BigInt.asUintN(64, ino));
    return found;
  }) as unknown as typeof fsp.lstat);
  return () => spy.mockRestore();
}
