/**
 * The one place where a command writes files into a project folder (#2128). Before it replaces the
 * bytes of an existing file with different ones, the old bytes are in this run's backup folder;
 * when they cannot be saved, the file is not written. It writes nothing outside the folder, also
 * not through a link. The folder can be any project, not only the current one.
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
import { linkedPathOf, lstatOrNull, outsideFolderReason } from './project-path.js';

const codeOf = (err: unknown): string | undefined => (err as NodeJS.ErrnoException | null)?.code;
const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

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
 * folder that another run made is never used, whatever its time stamp.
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
        await mkdir(this.folder);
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
        await mkdir(dir);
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
}

export interface GuardOptions {
  /** Proves that bytes hold no edits; without it, nothing is proven */
  isShipped?: (path: string, bytes: Buffer) => boolean;
  /** What the user can do about a link that leads out of the project */
  linkAdvice?: string;
  /** Whether the command writes this path as well: then no link to it is written through */
  writesToo?: (path: string) => Promise<boolean>;
}

/** Writes files into one project folder. Use one per run: a path is saved once, the first time. */
export class ReplaceGuard implements CopyGuard {
  private readonly saved: ReplacedFiles['files'] = [];
  private readonly links: ReplacedFiles['links'] = [];
  private readonly refused: string[] = [];
  /** What this run wrote, by real place: not the user's any more. The value is the first path. */
  private readonly written = new Map<string, string>();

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
  private async put(dest: string, next: NewContent, merged = false): Promise<void> {
    const path = this.pathOf(dest);
    try {
      const reason = await this.refusalIn(dirname(dest));
      if (reason !== null) throw new Error(reason);
      await mkdir(dirname(dest), { recursive: true });
      const linkedPath = 'link' in next ? null : await linkedPathOf(this.targetDir, dest);
      if (linkedPath !== null && (await this.options.writesToo?.(linkedPath))) return;
      // A link that stays in the project stays a link: its file is written
      const target = linkedPath === null ? dest : join(this.targetDir, linkedPath);
      await mkdir(dirname(target), { recursive: true });
      const place = join(await realpath(dirname(target)), basename(target));
      const owner = this.written.get(place);
      if (owner !== undefined && owner !== path) return;
      const current = await lstatOrNull(target);
      if (current === null) await this.swap(target, next, null);
      else if (current.isSymbolicLink()) await this.putOverLink(target, path, next, current);
      else if (current.isFile()) {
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

  /** The link gives way to what is written, unless it already leads to the new content. */
  private async putOverLink(
    dest: string,
    path: string,
    next: NewContent,
    current: Stats
  ): Promise<void> {
    const target = await readlink(dest);
    if ('link' in next) {
      if (next.link === target) return;
    } else if ((await readFile(dest).catch(() => null))?.equals(next.bytes)) return;
    await this.swap(dest, next, current);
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
    if ('bytes' in next && old.equals(next.bytes)) {
      if (next.mode !== undefined && (next.mode ^ current.mode) & 0o111) {
        await chmod(dest, next.mode & 0o777);
      }
      return;
    }
    // The rename would replace it all the same
    await access(dest, fsConstants.W_OK).catch(() => {
      throw new Error('it is read-only');
    });
    const saving = !(isOurs || this.options.isShipped?.(path, old));
    const backup = saving ? await this.save(path, old, current.mode) : null;
    try {
      await this.swap(dest, next, current);
    } catch (err) {
      if (backup !== null) await this.backup.discard(backup);
      throw err;
    }
    if (backup !== null) {
      this.saved.push({ path, backup: relative(this.backup.dir, backup).split(sep).join('/') });
    }
  }

  private async save(path: string, bytes: Buffer, mode: number): Promise<string> {
    try {
      return await this.backup.save(path, bytes, mode);
    } catch (err) {
      throw new Error(`it may hold your edits and could not be backed up (${reasonOf(err)})`);
    }
  }

  /** Put `next` in place of `current`, the state of `dest` that was looked at. */
  private async swap(dest: string, next: NewContent, current: Stats | null): Promise<void> {
    const temporary = `${dest}.omcustom-${process.pid}-${randomBytes(6).toString('hex')}.tmp`;
    try {
      if ('link' in next) await symlink(next.link, temporary);
      else {
        const wanted = next.mode ?? (current?.isFile() ? current.mode : undefined);
        const mode = wanted === undefined ? undefined : wanted & 0o777;
        // Never wider than the file it replaces, not even for a moment
        await writeFile(temporary, next.bytes, { flag: 'wx', mode });
        if (mode !== undefined) await chmod(temporary, mode);
        if (next.times) await utimes(temporary, next.times.atime, next.times.mtime);
      }
      const now = await lstatOrNull(dest);
      const isSame =
        now?.ino === current?.ino &&
        now?.size === current?.size &&
        now?.mtimeMs === current?.mtimeMs;
      if (!isSame) throw new Error('it changed during this run. Run the command again');
      await rename(temporary, dest);
    } catch (err) {
      await unlink(temporary).catch(() => undefined);
      throw err;
    }
  }

  /** Run `writes`, and throw when one was refused: the others are in place. */
  async all(writes: () => Promise<void>): Promise<void> {
    const before = this.refused.length;
    await writes();
    const refused = this.refused.slice(before).sort();
    if (refused.length === 0) return;
    const more = refused.length - MAX_REASONS;
    const shown = refused.slice(0, MAX_REASONS).join('; ');
    throw new Error(more > 0 ? `${shown}; and ${more} more` : shown);
  }

  /** For {@link copyDirectory}: whether to copy into `dir`. */
  async enterDirectory(dir: string): Promise<boolean> {
    const reason = await this.refusalIn(dir).catch(reasonOf);
    if (reason === null) return true;
    this.refused.push(`${this.pathOf(dir)}: ${reason}`);
    return false;
  }

  /** For {@link copyDirectory}: a refusal is remembered, not thrown. */
  async copyEntry(source: string, dest: string, options: CopyEntryOptions = {}): Promise<void> {
    if ((await lstat(source)).isSymbolicLink()) {
      const link = await readlink(source);
      const isKept = isAbsolute(link) || !options.absoluteLinks;
      return this.put(dest, { link: isKept ? link : resolve(dirname(source), link) });
    }
    const { mode, atime, mtime } = await stat(source);
    const times = options.preserveTimestamps ? { atime, mtime } : undefined;
    return this.put(dest, { bytes: await readFile(source), mode, times });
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
    await this.all(() => copyDirectory(source, dest, { ...options, overwrite: true, guard: this }));
  }

  async writeText(dest: string, content: string, options: WriteOptions = {}): Promise<void> {
    await this.all(() => this.put(dest, { bytes: Buffer.from(content) }, options.merged));
  }
}
