/**
 * The one place where a command writes files into a project folder (#2128). Before it replaces the
 * bytes of an existing file with different ones, the old bytes are in this run's backup folder;
 * when they cannot be saved, the file is not written. It writes nothing outside the folder, also
 * not through a link. The folder can be any project, not only the current one.
 */

import { type Dirent, constants as fsConstants, type Stats } from 'node:fs';
import { access, lstat, readdir, readFile, readlink, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { assertNothingBeside, chmod, mkdir, symlink, utimes, writeFile } from '../utils/disk.js';
import {
  type CopyEntryOptions,
  type CopyGuard,
  type CopyOptions,
  copyDirectory,
} from '../utils/fs.js';
import { warn } from '../utils/logger.js';
import {
  assertFolderWritable,
  isModeRight,
  lacksExecutable,
  linkedPathOf,
  lstatOrNull,
  outsideFolderReason,
  realPlace,
  removeProjectLink,
  stricterMode,
} from './project-path.js';
import { RunBackup, retiredBackupPath } from './run-backup.js';
import {
  type KeptOriginal,
  type LateEdit,
  LateEditError,
  makeNewFile,
  makeNewLink,
  removeLeftovers,
  replaceLink,
  replaceOriginal,
  replaceUserFile,
  type UserFileChange,
  type UserFileResult,
} from './user-file.js';

export { RunBackup, retiredBackupPath };

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const isWithin = (path: string, root: string): boolean =>
  path === resolve(root) || path.startsWith(resolve(root) + sep);

/** Where `path` really is, without following a link at its end. */
const placeOf = async (path: string): Promise<string> =>
  join(await realPlace(dirname(path)), basename(path));

/** How many files an error names. */
const MAX_REASONS = 5;

/** What a run replaced. */
export interface ReplacedFiles {
  /** The folder that holds the previous versions */
  folder: string;
  /** `path` is project-relative, `backup` relative to `folder` */
  files: { path: string; backup: string }[];
  /** Links that a regular file took the place of; what they point to was left alone */
  links: { path: string; target: string }[];
  /** The ones of `files` that somebody wrote into while they were replaced */
  edited?: { path: string; backup: string }[];
  /** The ones of `files` that could not be read afterwards to see whether somebody did */
  unread?: { path: string; backup: string }[];
}

type NewContent =
  | { bytes: Buffer; mode?: number; times?: { atime: Date; mtime: Date } }
  | { link: string };

export interface GuardOptions {
  /** Whether bytes equal a version that was shipped at the path; without it, nothing is known */
  isShipped?: (path: string, bytes: Buffer) => boolean;
  /** Whether the content that is written at the path is the one of the package */
  isPackaged?: (path: string, bytes: Buffer) => boolean;
  /** What the user can do about a link that leads out of the project */
  linkAdvice?: string;
  /** Whether the command writes `linked` as well: then `path`, a link to it, is not written through */
  writesToo?: (linked: string, path: string) => Promise<boolean>;
  /** Whether this run writes `linked` under its own name. Else the write through the link fails */
  isCovered?: (linked: string) => boolean;
  /** Every link gives way to what is written, also one that stays in the folder (the export) */
  replaceLinks?: boolean;
  /** Write nothing: only find out what would be replaced or refused */
  preview?: boolean;
  /** Permission bits of the files and folders that this run moved away, by project-relative path */
  formerModes?: ReadonlyMap<string, number>;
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

/** Writes files into one project folder. Use one per run. */
export class ReplaceGuard implements CopyGuard {
  private readonly saved: ReplacedFiles['files'] = [];
  private readonly links: ReplacedFiles['links'] = [];
  private readonly edited: ReplacedFiles['files'] = [];
  private readonly unread: ReplacedFiles['files'] = [];
  private readonly refused: string[] = [];
  /** The first name under which this run wrote to a real place */
  private readonly written = new Map<string, string>();
  /** What was in a folder when this run came to it */
  private readonly found = new Map<string, readonly Dirent[]>();
  /** The paths whose content this run changed, or on a preview would change */
  readonly changed = new Set<string>();

  constructor(
    private readonly targetDir: string,
    readonly backup: RunBackup,
    private readonly options: GuardOptions = {}
  ) {}

  /**
   * For a function whose caller does not look at {@link replaced}: names the links that gave way, and
   * throws when somebody wrote into a file while it was replaced, or may have. The new files are in
   * place then.
   */
  tellCaller(): void {
    for (const { path, target } of this.links) warn('fs.link_replaced', { path, target });
    const editOf =
      (isUnread: boolean) =>
      ({ path, backup }: { path: string; backup: string }): LateEdit => ({
        path,
        kept: join(this.backup.dir, backup),
        isUnread,
      });
    const edits = [...this.edited.map(editOf(false)), ...this.unread.map(editOf(true))];
    if (edits.length > 0) throw new LateEditError(edits);
  }

  /**
   * Run `writes` and then {@link tellCaller}, also after a failure: another file can have been edited
   * while it was replaced. Two errors are thrown as one that says both.
   */
  async tellCallerAfter(writes: () => Promise<void>): Promise<void> {
    const errors: Error[] = [];
    const collect = (err: Error): void => void errors.push(err);
    await writes().catch(collect);
    await Promise.resolve()
      .then(() => this.tellCaller())
      .catch(collect);
    if (errors.length > 1) {
      throw new AggregateError(errors, errors.map(({ message }) => message).join('\n'));
    }
    if (errors[0] !== undefined) throw errors[0];
  }

  /** What was replaced, or undefined when nothing was. */
  get replaced(): ReplacedFiles | undefined {
    const { saved: files, links, edited, unread } = this;
    if ([files, links, edited, unread].every((list) => list.length === 0)) return undefined;
    return {
      folder: this.backup.dir,
      files,
      links,
      ...(edited.length > 0 ? { edited } : {}),
      ...(unread.length > 0 ? { unread } : {}),
    };
  }

  /**
   * The originals, by absolute place, without the ones that somebody wrote into while they were
   * replaced, or may have. One can be beside its file instead of in the backup folder.
   */
  get keptOriginals(): { path: string; place: string }[] {
    const late = new Set([...this.edited, ...this.unread].map(({ backup }) => backup));
    return this.saved
      .filter(({ backup }) => !late.has(backup))
      .map(({ path, backup }) => ({ path, place: join(this.backup.dir, backup) }));
  }

  /** The original at `place` is at `now`, or gone when that is null. */
  originalMoved(place: string, now: string | null): void {
    const { backup } = this.entryOf('', place);
    // By its place: one path can have two originals
    const index = this.saved.findIndex((entry) => entry.backup === backup);
    const entry = this.saved[index];
    if (entry === undefined) return;
    this.saved.splice(index, 1, ...(now === null ? [] : [this.entryOf(entry.path, now)]));
  }

  /** Whether nothing is written */
  get isPreview(): boolean {
    return this.options.preview === true;
  }

  private pathOf(target: string): string {
    return relative(this.targetDir, target).split(sep).join('/');
  }

  /**
   * Write `next` to `dest`, or refuse and remember why. The new content is complete in a temporary
   * file before one rename puts it in place, so a full disk leaves the old file as it was.
   */
  private async put(dest: string, next: NewContent): Promise<void> {
    const path = this.pathOf(dest);
    try {
      const reason = await this.refusalIn(dirname(dest));
      if (reason !== null) throw new Error(reason);
      const isFollowed = !('link' in next || this.options.replaceLinks);
      const linkedPath = isFollowed ? await linkedPathOf(this.targetDir, dest) : null;
      if (linkedPath !== null && (await this.options.writesToo?.(linkedPath, path))) {
        this.assertCovered(linkedPath);
        if (!this.options.preview) warn('fs.link_not_followed', { path, linked: linkedPath });
        return;
      }
      // A link that stays in the project stays a link: its file is written
      const target = linkedPath === null ? dest : join(this.targetDir, linkedPath);
      const place = await this.claimPlace(target, path);
      if (!this.options.preview) {
        await this.makeFolder(dirname(target));
        await this.tidy(target);
      }
      const current = await lstatOrNull(target);
      if (current === null) await this.putNew(target, path, next);
      else if (current.isSymbolicLink()) {
        await this.putOverLink(target, path, next, current);
      } else if (current.isFile()) {
        await this.putOverFile(target, path, next, current);
      } else throw new Error('it is not a regular file');
      this.written.set(place, path);
    } catch (err) {
      this.refused.push(`${path}: ${reasonOf(err)}`);
    }
  }

  /** Throws when nobody will write what a link of the user leads to, and it stays without content. */
  private assertCovered(linked: string): void {
    if (this.options.isCovered?.(linked) !== false) return;
    throw new Error(
      `it is a link to ${linked}, which is not written now. Make it a file of its own`
    );
  }

  /** The real place of `target`. Throws when this run wrote it already, under another name. */
  private async claimPlace(target: string, path: string): Promise<string> {
    const place = await placeOf(target);
    const owner = this.written.get(place);
    if (owner === undefined || owner === path) return place;
    throw new Error(`it is one file with ${owner}, which was written already`);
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
    current: Stats
  ): Promise<void> {
    const target = await readlink(dest);
    if ('link' in next) {
      if (next.link === target) return;
    } else if (
      !this.options.replaceLinks &&
      (await readFile(dest).catch(() => null))?.equals(next.bytes)
    ) {
      return;
    }
    if (this.options.preview) await this.assertPlaceable(dest);
    else await replaceLink(dest, target, await this.makerOf(dest, path, next, current));
    this.changed.add(path);
    this.links.push({ path, target });
  }

  private async putNew(dest: string, path: string, next: NewContent): Promise<void> {
    if (this.options.preview) await this.assertPlaceable(dest);
    else if ('link' in next) await makeNewLink(dest, next.link);
    else await makeNewFile(dest, await this.makerOf(dest, path, next, null));
    this.changed.add(path);
  }

  private async putOverFile(
    dest: string,
    path: string,
    next: NewContent,
    current: Stats
  ): Promise<void> {
    const old = await readFile(dest);
    const isSame = 'bytes' in next && old.equals(next.bytes);
    const mode = 'bytes' in next ? next.mode : undefined;
    const wanted = mode === undefined ? current.mode : stricterMode(current.mode, mode);
    // In an export, a file that is private now is private there too, also with the same content
    const isRight = this.options.replaceLinks
      ? isModeRight(current.mode, wanted)
      : !lacksExecutable(current.mode, wanted);
    if (isSame && isRight) return;
    // The rename would replace it all the same
    await access(dest, fsConstants.W_OK).catch(() => {
      throw new Error('it is read-only');
    });
    const isPackaged = isSame && this.options.isPackaged?.(path, old) === true;
    const isKnown = isPackaged || this.options.isShipped?.(path, old) === true;
    if (this.options.preview) await this.previewReplacing(dest, path, !isKnown);
    else {
      // Another mode is a new file too: a hard link can share this one with a place outside
      const make = await this.makerOf(dest, path, next, current);
      const original = { file: dest, read: old, name: path };
      const kept = await replaceOriginal(this.targetDir, original, make, this.backup);
      await this.settleOriginal(path, kept, isKnown);
    }
    this.changed.add(path);
  }

  /** For a preview: what the write itself asks before it starts. */
  private async assertPlaceable(dest: string): Promise<void> {
    await assertFolderWritable(dirname(dest));
    await assertNothingBeside(dest);
  }

  private async previewReplacing(dest: string, path: string, saving: boolean): Promise<void> {
    await access(this.targetDir, fsConstants.W_OK).catch((err: unknown) => {
      throw new Error(`it may hold your edits and could not be backed up (${reasonOf(err)})`);
    });
    await this.assertPlaceable(dest);
    if (saving) this.recordSaved(path, this.backup.placeFor(path));
  }

  /**
   * Record what became of an original. One that is `known` goes: it equals a shipped version, and an
   * update would fill the backup with hundreds of them.
   *
   * Limit: what a program writes into such a file that has it open, after it was read back here, is
   * lost with its last name. Every other original keeps a name.
   */
  private async settleOriginal(path: string, result: KeptOriginal, known: boolean): Promise<void> {
    const { kept, editedMeanwhile, unread } = result;
    if (known && !editedMeanwhile && !unread) return this.backup.drop(kept, true);
    this.recordSaved(path, kept);
    this.recordLateEdit(path, result);
  }

  /** Name an original that somebody wrote into while it was replaced, or may have. */
  recordLateEdit(path: string, { kept, editedMeanwhile, unread }: KeptOriginal): void {
    if (editedMeanwhile) this.edited.push(this.entryOf(path, kept));
    if (unread) this.unread.push(this.entryOf(path, kept));
  }

  private entryOf(path: string, place: string): { path: string; backup: string } {
    return { path, backup: relative(this.backup.dir, place).split(sep).join('/') };
  }

  private recordSaved(path: string, place: string): void {
    this.saved.push(this.entryOf(path, place));
  }

  /** Remove the unfinished files of `dest` that a killed run left. Each folder is read once per run. */
  private async tidy(dest: string): Promise<void> {
    const folder = dirname(dest);
    const entries =
      this.found.get(folder) ?? (await readdir(folder, { withFileTypes: true }).catch(() => []));
    this.found.set(folder, entries);
    await removeLeftovers(folder, basename(dest), entries);
  }

  /** How to make `next` for the place `dest`, where `current` is. */
  private async makerOf(
    dest: string,
    path: string,
    next: NewContent,
    current: Stats | null
  ): Promise<(temporary: string) => Promise<void>> {
    const found = current === null ? null : await stat(dest).catch(() => null);
    const old = found?.isFile() ? found.mode : this.options.formerModes?.get(path);
    return (temporary) => makeFile(temporary, next, current, old);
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
   * Replace a file that holds text of the user with content that was made from it, see
   * {@link replaceUserFile}: the original is always kept. Throws when that is refused. Nothing is
   * written through a link to a file that this command writes under its own name.
   */
  async replaceText(dest: string, change: UserFileChange): Promise<UserFileResult> {
    const path = this.pathOf(dest);
    const { preview, replaceLinks } = this.options;
    const linkedPath = replaceLinks ? null : await linkedPathOf(this.targetDir, dest);
    if (linkedPath !== null && (await this.options.writesToo?.(linkedPath, path))) {
      return { changed: false };
    }
    const target = linkedPath === null ? dest : join(this.targetDir, linkedPath);
    const place = await this.claimPlace(target, path);
    // One that this run moved away stays as private as it was
    const mode = this.options.formerModes?.get(path);
    const wanted = { mode, ...change, preview, replaceLinks };
    const result = await replaceUserFile(this.targetDir, dest, wanted, this.backup);
    if (!result.changed) return result;
    this.changed.add(path);
    this.written.set(place, path);
    const { kept, replacedLink } = result;
    if (replacedLink !== undefined) this.links.push({ path, target: replacedLink });
    if (kept === undefined) return result;
    this.recordSaved(path, kept);
    this.recordLateEdit(path, { ...result, kept });
    return result;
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

  /** {@link copyEntry} for a file of the user: it stays that, so a later step may replace it. */
  async copyBack(source: string, dest: string): Promise<void> {
    await this.copyEntry(source, dest, { preserveTimestamps: true });
    this.written.delete(await placeOf(dest));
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

  async writeText(dest: string, content: string): Promise<void> {
    await this.all(() => this.put(dest, { bytes: Buffer.from(content) }));
  }
}
