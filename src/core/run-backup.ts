/**
 * The backup folder of one run, and the notes in it. A note says what the run is in the middle of, or
 * what the user still has to hear: whoever locks the project next finds it with {@link findNotes}, so
 * that no place has to be searched.
 */

import { randomBytes } from 'node:crypto';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { chmod, link, mkdir, removeEmptyFolder, unlink, writeFile } from '../utils/disk.js';
import { parseJson } from '../utils/parse.js';
import { hasNoHardLinks } from './project-path.js';

/** Prefixes of the backup folders: `update` with all other commands, and `init`. */
export const BACKUP_PREFIXES = ['.omcustom-backup-', '.claude-backup-'] as const;

/**
 * Instruction files Claude Code and other agents load from every directory they work in, in
 * lower case: matching is case-insensitive because a case-insensitive file system opens
 * `CLAUDE.md` for a file named `claude.md`.
 */
const INSTRUCTION_FILES: ReadonlySet<string> = new Set([
  'claude.md',
  'claude.local.md',
  'agents.md',
]);

/** Whether `name` is an instruction file that must not keep its name inside a backup. */
export function isInstructionFileName(name: string): boolean {
  return INSTRUCTION_FILES.has(name.toLowerCase());
}

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code;

/** Upper bound on the names tried for one folder or file. */
const MAX_NAMES = 1000;

/** What a run leaves in its backup folder. Paths are relative to the project, which can be copied. */
export type RunNote =
  /** The original of `file` has moved to the first of the `places`, or stays at the second one */
  | { kind: 'moved'; file: string; places: [aside: string, original: string] }
  /** A folder in the backup folder with what the user wrote after an interruption */
  | { kind: 'set-aside'; folder: string };

/** A note with the place where it is. */
export interface FoundNote {
  note: RunNote;
  /** The file of the note, for {@link forgetNote} */
  path: string;
  /** The backup folder that it is in */
  folder: string;
}

const NOTE_NAME = /^note-[0-9a-f]{12}\.json$/;

/** Whether `value` is a path below the folder that it is relative to. */
const isInside = (value: unknown): value is string =>
  typeof value === 'string' &&
  value !== '' &&
  value.split('/').every((part) => part !== '' && part !== '.' && part !== '..') &&
  !/[\\\0]/.test(value);

function isNote(value: unknown): value is RunNote {
  const { kind, file, places, folder } = (value ?? {}) as Record<string, unknown>;
  if (kind === 'set-aside') return isInside(folder) && !folder.includes('/');
  return kind === 'moved' && Array.isArray(places) && [file, ...places].every(isInside);
}

/** Leave a note in the backup folder `folder`. Returns its file. */
export async function leaveNote(folder: string, note: RunNote): Promise<string> {
  const path = join(folder, `note-${randomBytes(6).toString('hex')}.json`);
  await writeFile(path, `${JSON.stringify(note)}\n`, { flag: 'wx', mode: 0o600 });
  return path;
}

/** The note is settled. Never throws: one that stays is looked at again. */
export async function forgetNote(path: string): Promise<void> {
  await unlink(path).catch(() => undefined);
}

/** The notes of all runs in the project. One that was not written to its end says nothing. */
export async function findNotes(targetDir: string): Promise<FoundNote[]> {
  const found: FoundNote[] = [];
  const names = await readdir(targetDir).catch(() => []);
  for (const name of names.filter((at) => BACKUP_PREFIXES.some((p) => at.startsWith(p))).sort()) {
    const folder = join(targetDir, name);
    for (const file of (await readdir(folder).catch(() => [])).filter((at) => NOTE_NAME.test(at))) {
      const path = join(folder, file);
      const note = await readFile(path, 'utf-8')
        .then((text) => parseJson(text))
        .catch(() => null);
      if (isNote(note)) found.push({ note, path, folder });
    }
  }
  return found;
}

/** Remove a file of ours; Windows needs it writable for that. */
async function removeOurs(path: string): Promise<void> {
  await chmod(path, 0o600).catch(() => undefined);
  await unlink(path).catch(() => undefined);
}

/**
 * Where a project file goes inside a backup: its project-relative path, except that a leading dot
 * folder and every `.claude` lose the dot (`.claude/skills/x/SKILL.md` -> `claude/skills/x/SKILL.md`),
 * so the backup holds no `.claude` directory for Claude Code to discover skills or agents in. A file named
 * CLAUDE.md, CLAUDE.local.md or AGENTS.md gets a `.backup` suffix at any depth.
 */
export function retiredBackupPath(path: string): string {
  const [first = '', ...rest] = path.replaceAll('\\', '/').split('/');
  // A `..` segment would leave the backup folder; the callers' path validation rejects it first.
  if ([first, ...rest].includes('..')) throw new Error('backup path leaves the backup folder');
  const parts = [
    first.replace(/^\.+/, ''),
    ...rest.map((part) => (part === '.claude' ? 'claude' : part)),
  ];
  // Instruction files keep no loadable name at any depth (same suffix as the --backup layout).
  const last = parts.length - 1;
  if (isInstructionFileName(parts[last] ?? '')) parts[last] = `${parts[last]}.backup`;
  return parts.join('/');
}

/**
 * The backup folder of one run: `<project>/<prefix><timestamp>/`, created with its first entry. A
 * folder that another run made is never used, whatever its time stamp. Only the owner can enter it and
 * the folders in it: they hold copies out of private folders.
 */
export class RunBackup {
  /** The directories this run created, absolute. Only these are ever removed again. */
  private readonly created = new Set<string>();
  private folder: string;

  /** `existing`: a folder this run already made. `subfolder` is where files go inside the folder. */
  constructor(
    targetDir: string,
    prefix: string,
    private readonly subfolder = '',
    private readonly existing?: string
  ) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    this.folder = existing ?? join(targetDir, `${prefix}${stamp}`);
  }

  get root(): string {
    return this.folder;
  }

  /** The folder that files go to */
  get dir(): string {
    return join(this.folder, this.subfolder);
  }

  /** Where the project file `path` goes when that name is free */
  placeFor(path: string): string {
    return join(this.dir, retiredBackupPath(path));
  }

  /** {@link leaveNote} in the folder of this run. */
  async note(note: RunNote): Promise<string> {
    return leaveNote(await this.claim(), note);
  }

  /** Create the folder, unless this run already did. */
  async claim(): Promise<string> {
    if (this.existing !== undefined || this.created.has(this.folder)) return this.folder;
    const wanted = this.folder;
    for (let n = 1; n <= MAX_NAMES; n++) {
      try {
        await mkdir(this.folder, { mode: 0o700 });
        this.created.add(this.folder);
        return this.folder;
      } catch (err) {
        if (codeOf(err) !== 'EEXIST') throw err;
        if (!(await lstat(this.folder)).isDirectory()) {
          throw new Error('backup location is not a directory');
        }
        this.folder = `${wanted}-${n}`;
      }
    }
    throw new Error(`no free name for ${wanted}`);
  }

  /**
   * Where the project file `path` goes, with its folders created one level at a time. Every level
   * must be a real directory, so nothing is ever created through a symlink.
   */
  async place(path: string): Promise<string> {
    const root = await this.claim();
    const destination = this.placeFor(path);
    let dir = root;
    for (const part of relative(root, dirname(destination)).split(sep).filter(Boolean)) {
      dir = join(dir, part);
      try {
        await mkdir(dir, { mode: 0o700 });
        this.created.add(dir);
      } catch (err) {
        // EEXIST: an existing entry, checked below like a created one.
        if (codeOf(err) !== 'EEXIST') throw err;
      }
      const dirStat = await lstat(dir);
      if (dirStat.isSymbolicLink()) throw new Error('backup location goes through a symlink');
      if (!dirStat.isDirectory()) throw new Error('backup location is not a directory');
    }
    return destination;
  }

  /**
   * Save bytes with exactly the permission bits of `mode`, never wider, and read them back.
   * Returns where they are. A name that is taken is left alone and the next one is tried
   * (`CLAUDE.md` and `CLAUDE.md.backup` of one folder want the same). A failure throws and leaves
   * nothing of ours behind.
   */
  async save(path: string, bytes: Buffer, mode: number): Promise<string> {
    try {
      const wanted = await this.place(path);
      for (let n = 0; n <= MAX_NAMES; n++) {
        const destination = n === 0 ? wanted : `${wanted}-${n}`;
        try {
          await writeFile(destination, bytes, { flag: 'wx', mode: mode & 0o777 });
        } catch (err) {
          if (codeOf(err) === 'EEXIST') continue;
          await removeOurs(destination);
          throw err;
        }
        try {
          await chmod(destination, mode & 0o777);
          if ((await readFile(destination)).equals(bytes)) return destination;
          throw new Error('the backup copy does not match the original');
        } catch (err) {
          await removeOurs(destination);
          throw err;
        }
      }
      throw new Error(`no free name for ${wanted}`);
    } catch (err) {
      await this.removeEmpty();
      throw err;
    }
  }

  /**
   * Give the regular file `file` a second name in the backup, so that also what is written into it
   * later is there. Null where hard links do not work: {@link save} makes a copy then.
   */
  async keep(path: string, file: string): Promise<string | null> {
    try {
      const wanted = await this.place(path);
      for (let n = 0; n <= MAX_NAMES; n++) {
        const destination = n === 0 ? wanted : `${wanted}-${n}`;
        try {
          await link(file, destination);
          return destination;
        } catch (err) {
          if (codeOf(err) !== 'EEXIST') throw err;
        }
      }
      throw new Error(`no free name for ${wanted}`);
    } catch (err) {
      await this.removeEmpty();
      if (hasNoHardLinks(err)) return null;
      throw err;
    }
  }

  /**
   * Remove an entry that is not needed: its original was not replaced. One that is the original
   * itself ({@link keep}) only loses this name, and its mode is not touched.
   */
  async drop(destination: string, isOriginal = false): Promise<void> {
    if (isOriginal) await unlink(destination).catch(() => undefined);
    else await removeOurs(destination);
    await this.removeEmpty();
  }

  /**
   * Remove the directories this run created that are empty now, deepest first (a child path is
   * longer than its parent).
   */
  async removeEmpty(): Promise<void> {
    for (const dir of [...this.created].sort((a, b) => b.length - a.length)) {
      try {
        await removeEmptyFolder(dir);
        this.created.delete(dir);
      } catch {
        // Not empty (it holds a file that stays) or gone: keep it.
      }
    }
  }
}
