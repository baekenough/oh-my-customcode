/**
 * The last step of a successful `update`: take out of the backup folder of this run what is proven to
 * come from omcustom (backup-proofs.ts), so that a folder stays only when it holds something of the
 * user's. It touches only the files that the run put there, never a folder of another run.
 *
 * A kill at any point leaves every file that is not proven under its name, and proven ones with
 * {@link CHECKING} behind the name.
 */

import { randomBytes } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { link, removeEmptyFolder, rename, unlink } from '../utils/disk.js';
import { identityOf } from './backup-proofs.js';

/** Between the name of a proven file and a random part, while it is looked at for the last time. */
export const CHECKING = '.checking-';

/** A file that the run put into its backup folder. */
export interface SweepRecord {
  /** Where it was in the project, relative to that */
  path: string;
  /** Where it is, absolute */
  place: string;
}

/** Whether these bytes, which were at `path`, are proven not to hold anything of the user's. */
export type ProvesOurs = (path: string, bytes: Buffer) => Promise<boolean>;

export interface SweepOutcome {
  gone: SweepRecord[];
  /** What is left: where it was in the folder, and where it is now */
  stayed: (SweepRecord & { from: string })[];
}

/**
 * Longer than the step in which a file system counts time. Two writes within one step look like one:
 * that is up to 10 ms with Linux before 6.13 (100 Hz) and on exFAT.
 */
const STEP_MS = 50;
/** The same for those that count in seconds: FAT in steps of two, HFS+ of one. */
const COARSE_STEP_MS = 2100;

/** A proven file that was taken away from its name. */
interface TakenFile {
  aside: string;
  place: string;
  proven: Buffer;
  /** As it was right after that */
  found: BigIntStats;
}

/** Null when it is no regular file, or cannot be looked at. */
async function lookAt(place: string): Promise<BigIntStats | null> {
  const found = await lstat(place, { bigint: true }).catch(() => null);
  return found?.isFile() ? found : null;
}

/** Whether it is the same file, and nobody wrote into it since, as far as the time tells. */
const isSameState = (one: BigIntStats, other: BigIntStats | null): boolean =>
  (['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'] as const).every((key) => one[key] === other?.[key]);

/**
 * Give a file its name again where nothing is. Returns the name that it has now: without hard links
 * nobody can take a name only when it is free, so the file keeps the one beside it.
 */
async function nameBack({ aside, place, found }: TakenFile): Promise<string> {
  try {
    await link(aside, place);
  } catch {
    return aside;
  }
  // Which of them is this very file, whatever was written into it: a program can have saved another
  // one under each name
  const file = `${found.dev}:${found.ino}`;
  const [first, second] = await Promise.all([place, aside].map(identityOf));
  if (first !== file) return aside;
  if (second === file) await unlink(aside).catch(() => undefined);
  return place;
}

/**
 * Take the file away from its name when it is proven, so that a program which saves there from now on
 * loses nothing. One that is not proven, or not in the folder `root` of this run and on its file system,
 * whose time the one wait is for, stays untouched. Returns where it is when it has to stay.
 */
async function takeAway(
  { path, place }: SweepRecord,
  root: { place: string; dev: bigint },
  isOurs: ProvesOurs
): Promise<TakenFile | string> {
  const folder = await realpath(dirname(place));
  const isInside = folder === root.place || folder.startsWith(root.place + sep);
  if (!isInside || (await lookAt(place))?.dev !== root.dev) return place;
  const proven = await readFile(place);
  if (!(await isOurs(path, proven))) return place;
  const aside = `${place}${CHECKING}${randomBytes(6).toString('hex')}`;
  await rename(place, aside);
  const found = await lookAt(aside);
  // No regular file: giving a link its name back could make a file of it
  return found === null ? aside : { aside, place, proven, found };
}

/** So long that a write into one of the files gets another time than the one it was found with. */
function stepOf(taken: readonly TakenFile[]): number {
  const isCoarse = taken.every(({ found }) => found.ctimeNs % 1_000_000_000n === 0n);
  return isCoarse ? COARSE_STEP_MS : STEP_MS;
}

/**
 * Delete a file that was taken away, at least {@link stepOf} ago. What goes is what was proven: the last
 * reading finds every write before it, and the time tells of every write after it. Returns where the
 * file is afterwards, or null when it is gone.
 *
 * Limit: between the last look at the file and the call that deletes it, a program that follows the
 * name of the file could put another one there.
 */
async function settle(file: TakenFile): Promise<string | null> {
  const { aside, proven, found } = file;
  const last = await readFile(aside).catch(() => null);
  // Nobody knows what is there now
  if (last === null || !isSameState(found, await lookAt(aside))) return aside;
  if (last.equals(proven)) {
    const isGone = await unlink(aside).then(
      () => true,
      () => false
    );
    if (isGone) return null;
  }
  return nameBack(file);
}

/** Remove the empty folders below `dir`, and `dir` itself when it is one. `stays`: files in them. */
async function removeEmptyFolders(dir: string, stays: ReadonlySet<string>): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isDirectory()) await removeEmptyFolders(join(dir, entry.name), stays);
  }
  if (entries.some(({ name }) => stays.has(join(dir, name)))) return;
  await removeEmptyFolder(dir).catch(() => undefined);
}

/**
 * Delete the proven ones of `records` in the folder `root` of this run, and the folders that are empty
 * then. Never throws for a single file: that one stays.
 */
export async function sweepBackup(
  root: string,
  records: readonly SweepRecord[],
  isOurs: ProvesOurs
): Promise<SweepOutcome> {
  const realRoot = await realpath(root);
  const { dev } = await lstat(realRoot, { bigint: true });
  const places = new Map<SweepRecord, string | null>();
  const taken = new Map<SweepRecord, TakenFile>();
  for (const record of records) {
    // What fails here leaves the file under its name, or finds none: nothing is known about it then
    const result = await takeAway(record, { place: realRoot, dev }, isOurs).catch(
      () => record.place
    );
    if (typeof result === 'string') places.set(record, result);
    else taken.set(record, result);
  }
  // Once for all of them
  if (taken.size > 0) await sleep(stepOf([...taken.values()]));
  for (const [record, file] of taken) places.set(record, await settle(file));

  const outcome: SweepOutcome = { gone: [], stayed: [] };
  for (const [record, place] of places) {
    if (place === null) outcome.gone.push(record);
    else outcome.stayed.push({ path: record.path, from: record.place, place });
  }
  // A folder that only held empty ones goes too
  if (outcome.gone.length > 0 || outcome.stayed.length === 0) {
    const stays = outcome.stayed.map(async ({ place }) =>
      join(await realpath(dirname(place)).catch(() => dirname(place)), basename(place))
    );
    await removeEmptyFolders(realRoot, new Set(await Promise.all(stays)));
  }
  return outcome;
}
