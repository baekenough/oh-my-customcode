/**
 * The one place where a command writes files into a project folder (#2128). Before it replaces the
 * bytes of an existing file with different ones, the old bytes are in this run's backup folder;
 * when they cannot be saved, the file is not written. It writes nothing outside the folder, also
 * not through a link. The folder can be any project, not only the current one.
 */

import { constants as fsConstants, type Stats } from 'node:fs';
import {
  access,
  chmod,
  lstat,
  mkdir,
  readFile,
  readlink,
  rmdir,
  stat,
  symlink,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
  type CopyEntryOptions,
  type CopyGuard,
  type CopyOptions,
  copyDirectory,
} from '../utils/fs.js';
import { isInstructionFileName } from './backup-layout.js';
import {
  assertFolderWritable,
  linkedPathOf,
  lstatOrNull,
  outsideFolderReason,
  realPlace,
  removeProjectLink,
  stricterMode,
  swapFile,
} from './project-path.js';

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code;
const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const isWithin = (path: string, root: string): boolean =>
  path === resolve(root) || path.startsWith(resolve(root) + sep);

/** Where `path` really is, without following a link at its end. */
const placeOf = async (path: string): Promise<string> =>
  join(await realPlace(dirname(path)), basename(path));

/** Upper bound on the names tried for one folder or file. */
const MAX_NAMES = 1000;

/** How many files an error names. */
const MAX_REASONS = 5;

/** Remove a file of ours; Windows needs it writable for that. */
async function removeOurs(path: string): Promise<void> {
  await chmod(path, 0o600).catch(() => undefined);
  await unlink(path).catch(() => undefined);
}

/**
 * Where a project file goes inside a backup: its project-relative path, except that a leading dot
 * folder loses its dot (`.claude/skills/x/SKILL.md` -> `claude/skills/x/SKILL.md`), so the backup
 * holds no `.claude` directory for Claude Code to discover skills or agents in. A file named
 * CLAUDE.md, CLAUDE.local.md or AGENTS.md gets a `.backup` suffix at any depth.
 */
export function retiredBackupPath(path: string): string {
  const [first = '', ...rest] = path.replaceAll('\\', '/').split('/');
  // A `..` segment would leave the backup folder; the callers' path validation rejects it first.
  if ([first, ...rest].includes('..')) throw new Error('backup path leaves the backup folder');
  const parts = [first.replace(/^\.+/, ''), ...rest];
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
    const destination = join(this.dir, retiredBackupPath(path));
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

  /** Remove a saved copy that is not needed: its original was not replaced. */
  async discard(destination: string): Promise<void> {
    await removeOurs(destination);
    await this.removeEmpty();
  }

  /**
   * Remove the directories this run created that are empty now, deepest first (a child path is
   * longer than its parent).
   */
  async removeEmpty(): Promise<void> {
    for (const dir of [...this.created].sort((a, b) => b.length - a.length)) {
      try {
        await rmdir(dir);
        this.created.delete(dir);
      } catch {
        // Not empty (it holds a file that stays) or gone: keep it.
      }
    }
  }
}

/** What a run replaced. */
export interface ReplacedFiles {
  /** The folder that holds the previous versions */
  folder: string;
  /** `path` is project-relative, `backup` relative to `folder` */
  files: { path: string; backup: string }[];
  /** Links that a regular file took the place of; what they point to was left alone */
  links: { path: string; target: string }[];
}

type NewContent =
  | { bytes: Buffer; mode?: number; times?: { atime: Date; mtime: Date } }
  | { link: string };

export interface WriteOptions {
  /** The new content was made from the old one and carries the user's text: nothing to save */
  merged?: boolean;
  /** A link that leads out of the project gives way also when it leads to the same content */
  inProject?: boolean;
  /** Permission bits of the new content; an existing file can be stricter */
  mode?: number;
}

export interface GuardOptions {
  /** Proves that bytes hold no edits; without it, nothing is proven */
  isShipped?: (path: string, bytes: Buffer) => boolean;
  /** What the user can do about a link that leads out of the project */
  linkAdvice?: string;
  /** Whether the command writes this path as well: then no link to it is written through */
  writesToo?: (path: string) => Promise<boolean>;
  /** Every link gives way to what is written, also one that stays in the folder (the export) */
  replaceLinks?: boolean;
  /** Write nothing: only find out what would be replaced or refused */
  preview?: boolean;
  /** Permission bits of the files and folders that this run moved away, by project-relative path */
  formerModes?: ReadonlyMap<string, number>;
}

/** A copy of a file that another writer replaces, see {@link ReplaceGuard.saveFor}. */
export interface SavedCopy {
  place: string;
  /** The file was replaced: list it with the others */
  confirm(): void;
  /** The file was not replaced: remove the copy */
  discard(): Promise<void>;
}

/** The absolute path for a relative `link` at `source`. */
async function absoluteTarget(source: string, link: string): Promise<string> {
  // `..` behind a link depends on where that link leads, so the short form can be another place
  const exact = `${dirname(source)}${sep}${link}`;
  const short = join(dirname(source), link);
  const [real, other] = await Promise.all([exact, short].map(realPlace));
  return real === other ? short : exact;
}

/**
 * Make the file that will take the place of `current`. `old` holds the permission bits of the user's
 * file at this path, also when a link leads to it or this run moved it away.
 */
async function makeFile(
  path: string,
  next: NewContent,
  current: Stats | null,
  old: number | undefined
): Promise<void> {
  if ('link' in next) return symlink(next.link, path);
  const wanted = next.mode ?? (current?.isFile() ? current.mode : undefined);
  // Never wider than the file it replaces, not even for a moment
  let mode = wanted === undefined ? undefined : wanted & 0o777;
  if (old !== undefined)
    mode = mode === undefined ? (old & 0o666) | 0o600 : stricterMode(old, mode);
  await writeFile(path, next.bytes, { flag: 'wx', mode });
  // Only a file that takes the place of another has exactly this mode: to a new one, and to new
  // content of ours, the umask of the user applies
  if (old !== undefined && wanted !== undefined) await chmod(path, stricterMode(old, wanted));
  if (next.times) await utimes(path, next.times.atime, next.times.mtime);
}

/** Writes files into one project folder. Use one per run: a path is saved once, the first time. */
export class ReplaceGuard implements CopyGuard {
  private readonly saved: ReplacedFiles['files'] = [];
  private readonly links: ReplacedFiles['links'] = [];
  private readonly refused: string[] = [];
  /** What this run wrote, by real place: not the user's any more. The value is the first path. */
  private readonly written = new Map<string, string>();
  /** The paths whose content this run changed, or on a preview would change */
  readonly changed = new Set<string>();

  constructor(
    private readonly targetDir: string,
    readonly backup: RunBackup,
    private readonly options: GuardOptions = {}
  ) {}

  /** What was replaced, or undefined when nothing was. */
  get replaced(): ReplacedFiles | undefined {
    if (this.saved.length === 0 && this.links.length === 0) return undefined;
    return { folder: this.backup.dir, files: this.saved, links: this.links };
  }

  private pathOf(target: string): string {
    return relative(this.targetDir, target).split(sep).join('/');
  }

  /**
   * Write `next` to `dest`, or refuse and remember why. The new content is complete in a temporary
   * file before one rename puts it in place, so a full disk leaves the old file as it was.
   */
  private async put(
    dest: string,
    next: NewContent,
    { merged = false, inProject = false }: WriteOptions = {}
  ): Promise<void> {
    const path = this.pathOf(dest);
    try {
      const reason = await this.refusalIn(dirname(dest));
      if (reason !== null) throw new Error(reason);
      const isFollowed = !('link' in next || this.options.replaceLinks);
      const linkedPath = isFollowed ? await linkedPathOf(this.targetDir, dest) : null;
      if (linkedPath !== null && (await this.options.writesToo?.(linkedPath))) return;
      // A link that stays in the project stays a link: its file is written
      const target = linkedPath === null ? dest : join(this.targetDir, linkedPath);
      const place = await placeOf(target);
      const owner = this.written.get(place);
      if (owner !== undefined && owner !== path) return;
      if (!this.options.preview) await this.makeFolder(dirname(target));
      const current = await lstatOrNull(target);
      if (current === null) await this.swap(target, path, next, null);
      else if (current.isSymbolicLink()) {
        await this.putOverLink(target, path, next, current, inProject);
      } else if (current.isFile()) {
        await this.putOverFile(target, path, next, current, merged || owner !== undefined);
      } else throw new Error('it is not a regular file');
      this.written.set(place, path);
    } catch (err) {
      this.refused.push(`${path}: ${reasonOf(err)}`);
    }
  }

  private async refusalIn(dir: string): Promise<string | null> {
    const reason = await outsideFolderReason(this.targetDir, dir);
    const advice = this.options.linkAdvice ?? 'Replace the link with a folder';
    return reason?.includes(' is a link to ') ? `${reason}. ${advice}` : reason;
  }

  /** The link gives way to what is written, unless it may stay and leads to the new content. */
  private async putOverLink(
    dest: string,
    path: string,
    next: NewContent,
    current: Stats,
    inProject: boolean
  ): Promise<void> {
    const target = await readlink(dest);
    if ('link' in next) {
      if (next.link === target) return;
    } else if (
      !(this.options.replaceLinks || inProject) &&
      (await readFile(dest).catch(() => null))?.equals(next.bytes)
    ) {
      return;
    }
    await this.swap(dest, path, next, current);
    this.links.push({ path, target });
  }

  private async putOverFile(
    dest: string,
    path: string,
    next: NewContent,
    current: Stats,
    isOurs: boolean
  ): Promise<void> {
    const old = await readFile(dest);
    const isSame = 'bytes' in next && old.equals(next.bytes);
    const mode = 'bytes' in next ? next.mode : undefined;
    const wanted = mode === undefined ? current.mode : stricterMode(current.mode, mode);
    // In an export, a file that is private now is private there too, also with the same content
    const relevant = this.options.replaceLinks ? 0o777 : 0o111;
    if (isSame && ((wanted ^ current.mode) & relevant) === 0) return;
    // The rename would replace it all the same
    await access(dest, fsConstants.W_OK).catch(() => {
      throw new Error('it is read-only');
    });
    // Another mode is a new file too: a hard link can share this one with a place outside
    const saving = !(isSame || isOurs || this.options.isShipped?.(path, old));
    const backup = saving ? await this.save(path, old, current.mode) : null;
    try {
      await this.swap(dest, path, next, current);
    } catch (err) {
      if (backup !== null) await this.backup.discard(backup);
      throw err;
    }
    if (backup !== null) this.recordSaved(path, backup);
  }

  private recordSaved(path: string, place: string): void {
    this.saved.push({ path, backup: relative(this.backup.dir, place).split(sep).join('/') });
  }

  private async save(path: string, bytes: Buffer, mode: number): Promise<string> {
    try {
      if (this.options.preview) {
        await access(this.targetDir, fsConstants.W_OK);
        return join(this.backup.dir, retiredBackupPath(path));
      }
      return await this.backup.save(path, bytes, mode);
    } catch (err) {
      throw new Error(`it may hold your edits and could not be backed up (${reasonOf(err)})`);
    }
  }

  /** Put `next` in place of `current`, the state of `dest` that was looked at. */
  private async swap(
    dest: string,
    path: string,
    next: NewContent,
    current: Stats | null
  ): Promise<void> {
    if (this.options.preview) await assertFolderWritable(dirname(dest));
    else {
      const found = current === null ? null : await stat(dest).catch(() => null);
      const old = found?.isFile() ? found.mode : this.options.formerModes?.get(path);
      await swapFile(
        dest,
        (temporary) => makeFile(temporary, next, current, old),
        async () => {
          const now = await lstatOrNull(dest);
          const isSame =
            now?.ino === current?.ino &&
            now?.size === current?.size &&
            now?.mtimeMs === current?.mtimeMs;
          if (!isSame) throw new Error('it changed during this run. Run the command again');
        }
      );
    }
    this.changed.add(path);
  }

  /** Run `writes`, and throw when one was refused: the others are in place. */
  async all(writes: () => Promise<void>): Promise<void> {
    const before = this.refused.length;
    await writes();
    const refused = this.refused.slice(before).sort();
    if (refused.length === 0) return;
    // A preview names them all: that is what it is for
    const limit = this.options.preview ? refused.length : MAX_REASONS;
    const more = refused.length - limit;
    const shown = refused.slice(0, limit).join('; ');
    throw new Error(more > 0 ? `${shown}; and ${more} more` : shown);
  }

  /**
   * Save a file that a writer of its own replaces (the merged rules index), read back like every
   * other copy. Throws when it cannot be saved. A preview lists it and writes nothing.
   */
  async saveFor(path: string, bytes: Buffer, mode: number): Promise<SavedCopy> {
    const place = await this.save(path, bytes, mode);
    return {
      place,
      confirm: () => this.recordSaved(path, place),
      discard: () => (this.options.preview ? Promise.resolve() : this.backup.discard(place)),
    };
  }

  /** Make `dir` and what is missing above it; one that this run moved away stays as private. */
  private async makeFolder(dir: string, mode = 0o777): Promise<void> {
    if ((await stat(dir).catch(() => null))?.isDirectory()) return;
    if (dir !== this.targetDir && isWithin(dir, this.targetDir)) {
      await this.makeFolder(dirname(dir));
    }
    const former = this.options.formerModes?.get(this.pathOf(dir)) ?? 0o777;
    await mkdir(dir, { recursive: true, mode: (former & mode) | 0o700 });
  }

  /** For the export: a folder of an earlier one is as private as its source is now. */
  private async closeFolder(dir: string, mode = 0o777): Promise<void> {
    const { mode: old } = await stat(dir);
    const wanted = (old & mode & 0o777) | 0o700;
    if (wanted !== (old & 0o777)) await chmod(dir, wanted);
  }

  /** For {@link copyDirectory}: whether to copy into `dir`, which exists afterwards. */
  async enterDirectory(dir: string, mode?: number): Promise<boolean> {
    const enter = async (): Promise<string | null> => {
      if (this.options.replaceLinks) await this.removeLink(dir);
      const refusal = await this.refusalIn(dir);
      if (refusal === null && !this.options.preview) await this.makeFolder(dir, mode);
      if (refusal === null && this.options.replaceLinks) await this.closeFolder(dir, mode);
      return refusal;
    };
    const reason = await enter().catch(reasonOf);
    if (reason === null) return true;
    this.refused.push(`${this.pathOf(dir)}: ${reason}`);
    return false;
  }

  /** For {@link copyDirectory}: a refusal is remembered, not thrown. */
  async copyEntry(source: string, dest: string, options: CopyEntryOptions = {}): Promise<void> {
    if ((await lstat(source)).isSymbolicLink()) {
      const link = await readlink(source);
      const place = resolve(dirname(source), link);
      const isCopied = (options.relativeWithin ?? []).some((root) => isWithin(place, root));
      const isKept = isAbsolute(link) || !options.absoluteLinks || isCopied;
      return this.put(dest, { link: isKept ? link : await absoluteTarget(source, link) });
    }
    const { mode, atime, mtime } = await stat(source);
    const times = options.preserveTimestamps ? { atime, mtime } : undefined;
    return this.put(dest, { bytes: await readFile(source), mode, times });
  }

  /** For the export: make a link at `dest`; a refusal is remembered, not thrown. */
  async makeLink(dest: string, link: string): Promise<void> {
    await this.put(dest, { link });
  }

  /** A link where a folder has to be gives way, and is named; what it leads to stays. */
  private async removeLink(dest: string): Promise<void> {
    const target = await readlink(dest).catch(() => null);
    if (target === null) return;
    await removeProjectLink(this.targetDir, dest);
    this.links.push({ path: this.pathOf(dest), target });
  }

  async copyFile(source: string, dest: string): Promise<void> {
    await this.all(() => this.copyEntry(source, dest));
  }

  /** Copy a script, which gets executable whatever the mode of the packaged one is. */
  async copyScript(source: string, dest: string): Promise<void> {
    const bytes = await readFile(source);
    await this.all(() => this.put(dest, { bytes, mode: 0o755 }));
  }

  async copyTree(source: string, dest: string, options: CopyOptions = {}): Promise<void> {
    await this.all(() => copyDirectory(source, dest, { overwrite: true, ...options, guard: this }));
  }

  async writeText(dest: string, content: string, options: WriteOptions = {}): Promise<void> {
    await this.all(() =>
      this.put(dest, { bytes: Buffer.from(content), mode: options.mode }, options)
    );
  }
}
