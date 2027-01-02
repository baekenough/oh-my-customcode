/**
 * The `._X` files of macOS. Where a file system has no extended attributes (exFAT, FAT32), the system
 * keeps the ones of `X` in a file `._X` beside it. That file moves and goes with `X`, and a new `X`
 * makes it anew, whatever somebody wrote into it. So a `._X` that macOS made is nothing to speak of,
 * and one of the user's is in danger whenever `X` is made, replaced or removed.
 */

import {
  closeSync,
  type Dirent,
  fstatSync,
  lstatSync,
  openSync,
  readlinkSync,
  readSync,
  realpathSync,
  type Stats,
  statfsSync,
} from 'node:fs';
import { readdir, rmdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

const PREFIX = '._';
/** AppleDouble, version 2, as macOS writes it */
const MAGIC = Buffer.concat([
  Buffer.from('0005160700020000', 'hex'),
  Buffer.from('Mac OS X        '),
]);
/** {@link MAGIC}, and how many parts there are */
const HEADER_SIZE = MAGIC.length + 2;
/** What the part is, where it starts, how long it is */
const PART_SIZE = 12;
/** So many are read; macOS writes two */
const MAX_PARTS = 16;

/**
 * Whether `head`, the begin of a file of `size` bytes, lists parts that fill the rest of it without a
 * gap: then nobody has written anything else into it.
 */
function isAppleDouble(head: Buffer, size: number): boolean {
  if (head.length < HEADER_SIZE || !head.subarray(0, MAGIC.length).equals(MAGIC)) return false;
  const count = head.readUInt16BE(MAGIC.length);
  const start = HEADER_SIZE + count * PART_SIZE;
  if (count === 0 || head.length < start) return false;
  const parts = Array.from({ length: count }, (_, index) => {
    const at = HEADER_SIZE + index * PART_SIZE;
    return [0, 4, 8].map((field) => head.readUInt32BE(at + field)) as [number, number, number];
  }).sort(([, one], [, other]) => one - other);
  let end = start;
  for (const [id, offset, length] of parts) {
    if (id === 0 || offset !== end) return false;
    end += length;
  }
  return end === size;
}

/** Whether macOS made the regular file at `place`. One that cannot be read is the user's. */
function isFromMacos(place: string): boolean {
  try {
    const file = openSync(place, 'r');
    try {
      const head = Buffer.alloc(HEADER_SIZE + MAX_PARTS * PART_SIZE);
      const length = readSync(file, head, 0, head.length, 0);
      return isAppleDouble(head.subarray(0, length), fstatSync(file).size);
    } finally {
      closeSync(file);
    }
  } catch {
    return false;
  }
}

const isCompanion = (dir: string, entry: Dirent): boolean =>
  entry.isFile() && entry.name.startsWith(PREFIX) && isFromMacos(join(dir, entry.name));

/**
 * The entries of `dir` without the `._X` that macOS made for an `X` which is there too. `isList`: also
 * when `X` is a link. Only for who lists or counts; who decides what goes away names such a file.
 */
export async function withoutCompanions(
  dir: string,
  entries: readonly Dirent[],
  isList = false
): Promise<Dirent[]> {
  const partners = new Set(
    entries.filter((entry) => isList || !entry.isSymbolicLink()).map(({ name }) => name)
  );
  const kept: Dirent[] = [];
  for (const entry of entries) {
    const hasPartner = partners.has(entry.name.slice(PREFIX.length));
    if (!hasPartner || !isCompanion(dir, entry)) kept.push(entry);
  }
  return kept;
}

/** Each `._X` last: made before its `X`, it would go with the making of that. */
export const companionsLast = <T extends { name: string }>(entries: readonly T[]): T[] => {
  const isLast = ({ name }: T): boolean => name.startsWith(PREFIX);
  return [...entries.filter((entry) => !isLast(entry)), ...entries.filter(isLast)];
};

/** What is at `place`, in a few microseconds: every change on disk asks. Null also when nobody can tell. */
function lookAt(place: string): Stats | null {
  try {
    return lstatSync(place, { throwIfNoEntry: false }) ?? null;
  } catch {
    return null;
  }
}

/** Whether there is a file or a link at `place` that macOS did not make. It deletes no folder. */
export function isOfTheUser(place: string): boolean {
  const found = lookAt(place);
  if (found === null || found.isDirectory()) return false;
  return !found.isFile() || !isFromMacos(place);
}

/** Whether the disk of `dir` is of another kind than the one of the system, which has attributes. */
const hasOtherKindOfDisk = (dir: string): boolean => statfsSync(dir).type !== statfsSync('/').type;

/** A file of the user's would go with the change. Nothing was changed. */
export class BesideError extends Error {
  readonly code = 'EBESIDE';

  constructor(name: string) {
    const beside = `${PREFIX}${name}`;
    super(
      `${beside} beside it is yours, and on this disk macOS deletes it together with ${name}. Give ${beside} another name and try again`
    );
    this.name = 'BesideError';
  }
}

/**
 * Throws when macOS would delete something of the user's together with a change of the name `path`:
 * a `._X` beside it that the system did not make. Also asks for the folders above that are missing,
 * which would be made.
 */
export function assertNothingBesideSync(path: string): void {
  if (process.platform !== 'darwin') return;
  for (let at = resolve(path); dirname(at) !== at; at = dirname(at)) {
    const dir = dirname(at);
    const isInDanger =
      isOfTheUser(join(dir, `${PREFIX}${basename(at)}`)) && hasOtherKindOfDisk(dir);
    if (isInDanger) throw new BesideError(basename(at));
    if (lookAt(dir) !== null) return;
  }
}

/** The real place of a folder; null when it is not there. */
function realFolder(dir: string): string | null {
  try {
    return realpathSync.native(dir);
  } catch {
    return null;
  }
}

/** More than any system follows: it refuses such a chain, and a loop, by itself. */
const MAX_LINKS = 40;

/**
 * {@link assertNothingBesideSync} for a call that writes through a link at `path`: also for each place
 * that the link leads to, over other links and to another disk, and also when nothing is there yet.
 */
export function assertNothingBesideTargetSync(path: string): void {
  assertNothingBesideSync(path);
  let at = path;
  for (let links = 0; links < MAX_LINKS && lookAt(at)?.isSymbolicLink(); links++) {
    const text = readlinkSync(at);
    // Not with `join`: `..` behind a linked folder is beside what that one leads to
    const next = isAbsolute(text) ? text : `${dirname(at)}/${text}`;
    const folder = realFolder(dirname(next));
    // In a folder that is not there, the call makes nothing
    if (folder === null) return;
    at = join(folder, basename(next));
    assertNothingBesideSync(at);
  }
}

/** {@link assertNothingBesideSync}, whose error is a rejection. */
export async function assertNothingBeside(path: string): Promise<void> {
  assertNothingBesideSync(path);
}

/**
 * Remove `dir` when nothing is in it. Throws when something is. `rmdir` alone is not enough: on macOS
 * it takes every `._*` file along, on each file system and whatever somebody wrote into it. Only what
 * the system made itself may go that way.
 */
export async function removeEmptyFolder(dir: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (isCompanion(dir, entry)) continue;
    throw Object.assign(new Error(`ENOTEMPTY: ${entry.name} is in ${dir}`), { code: 'ENOTEMPTY' });
  }
  await assertNothingBeside(dir);
  await rmdir(dir);
}
