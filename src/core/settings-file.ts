/**
 * The two settings files of a project, `.claude/settings.json` and `settings.local.json`, for one
 * run: what was read and what will be written. The steps of a command change `planned` and write
 * nothing; {@link SettingsSession.commit} writes each file at most once, and the original stays in
 * the backup of the run.
 */

import { readFile, readlink, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { i18n } from '../i18n/index.js';
import { type JsonTextFormat, parseJsonText, stringifyJson } from '../utils/fs.js';
import type { CallSource } from './called-files.js';
import type { SettingsContent } from './hook-group-merge.js';
import { getProviderLayout } from './layout.js';
import { isOwnPath, ownerOf } from './own-files.js';
import { followPath, identityOf, lstatOrNull, realPlace, shownPath } from './project-path.js';
import type { ReplaceGuard } from './replace-guard.js';
import { ChangedMeanwhileError, makeSecondName } from './user-file.js';

export type SettingsName = 'shared' | 'local';

const FILE_NAMES: Record<SettingsName, string> = {
  shared: 'settings.json',
  local: 'settings.local.json',
};

/** The project-relative path of a settings file. */
export const settingsPathOf = (name: SettingsName): string =>
  `${getProviderLayout().rootDir}/${FILE_NAMES[name]}`;

type Json = Record<string, unknown>;

/** One link on the way from a name to the real file. */
export interface SettingsLink {
  /** Where the link is */
  place: string;
  /** Its text */
  target: string;
}

/** What one of the names was when the files were read. */
interface NameEntry {
  name: SettingsName;
  /** Every link on the way */
  chain: SettingsLink[];
  /** The real place; hard links of one file have several */
  real: string;
  /** Equal for two names of one file; null when it cannot be found out */
  identity: string | null;
}

/** One real file, with one or both names. */
export interface SettingsFile {
  names: SettingsName[];
  /** One entry per name */
  entries: NameEntry[];
  /** The name for messages and for the backup, relative to the project */
  path: string;
  /** The real place of that name */
  real: string;
  /** What was read; null when there is nothing, or when it cannot be read */
  bytes: Buffer | null;
  /** What is on disk as far as known; `text: null` when it cannot be read */
  onDisk: { settings: Json } | { text: string | null };
  mode?: number;
  state: 'absent' | 'ok' | 'refused';
  /** Why it is refused, or could not be written; names the file */
  problem?: string;
  /** The same as a message that tells what to do */
  advice?: string;
  /** The content that was read */
  original: Json;
  /** The content to write. Steps put a new object here, or leave it alone */
  planned: Json;
  result: 'unchanged' | 'written' | 'failed';
}

export interface SettingsView {
  /**
   * The hooks that settings.json is generated with, for the repository of omcustom. They stand for
   * its own ones, and the session does not write the file.
   */
  generatedShared?: unknown;
}

interface Content {
  settings: Json;
  format: JsonTextFormat;
  /** Whether lines end with CRLF */
  isCrlf: boolean;
}

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isMissing = (err: unknown): boolean => (err as NodeJS.ErrnoException).code === 'ENOENT';
const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Why hooks cannot be added to or taken out of this `hooks` value, or null when they can. */
function hooksProblem(hooks: unknown, path: string): string | null {
  if (hooks === undefined) return null;
  if (!isObject(hooks)) return `"hooks" in ${path} is not a JSON object`;
  const odd = Object.keys(hooks).find((event) => !Array.isArray(hooks[event]));
  return odd === undefined ? null : `"hooks.${odd}" in ${path} is not an array`;
}

/**
 * The content of a settings file; a blank one is an empty object. Throws when it cannot be used. The
 * message never quotes the file: settings can hold secrets.
 */
export function parseSettings(text: string, path: string): Content {
  const bom = text.startsWith('\uFEFF');
  const isCrlf = /^[^\n]*\r\n/.test(text);
  if ((bom ? text.slice(1) : text).trim() === '') {
    return { settings: {}, format: { bom, trailingNewline: true }, isCrlf };
  }
  const { data, format } = parseJsonText<unknown>(text, path);
  if (!isObject(data)) throw new Error(`${path} is not a JSON object`);
  const problem = hooksProblem(data.hooks, path);
  if (problem !== null) throw new Error(problem);
  return { settings: data, format, isCrlf };
}

/** `content` with other settings; its byte order mark and its line ends stay. */
function textOf(content: Content | undefined, settings: Json): string {
  const format = content?.format ?? { bom: false, trailingNewline: true };
  const text = stringifyJson(settings, format);
  // JSON never holds a raw line end inside a string
  return content?.isCrlf ? text.replaceAll('\n', '\r\n') : text;
}

/** A folder that `init` replaces, and where it really is: `.claude` can be a link. */
interface Root {
  place: string;
  real: string;
}

const isBelow = (path: string, dir: string): boolean => path === dir || path.startsWith(dir + sep);

export class SettingsSession {
  /** shared first; one entry when both names lead to one file */
  readonly files: SettingsFile[] = [];
  private readonly contents = new Map<SettingsFile, Content>();
  /** The file whose content is generated, not written here */
  private generated: SettingsFile | null = null;
  private readonly moved = new Set<SettingsFile>();

  private constructor(
    readonly targetDir: string,
    private readonly root: string,
    private readonly roots: readonly Root[]
  ) {}

  static async of(targetDir: string, view: SettingsView): Promise<SettingsSession> {
    const root = await realpath(targetDir).catch(() => targetDir);
    const roots = await Promise.all(
      [getProviderLayout().rootDir, 'guides'].map(async (name) => ({
        place: join(root, name),
        real: await realPlace(join(root, name)).catch(() => join(root, name)),
      }))
    );
    const session = new SettingsSession(targetDir, root, roots);
    await session.read();
    if (view.generatedShared !== undefined) {
      const shared = session.file('shared');
      shared.planned = { ...shared.planned, hooks: view.generatedShared };
      session.generated = shared;
    }
    return session;
  }

  file(name: SettingsName): SettingsFile {
    const file = this.files.find(({ names }) => names.includes(name));
    if (file === undefined) throw new Error(`no such settings file: ${name}`);
    return file;
  }

  /** Whether both names lead to one file. */
  get isOneFile(): boolean {
    return this.files.length === 1;
  }

  /** Whether the content of settings.json is generated, see {@link SettingsView}. */
  get isGenerated(): boolean {
    return this.generated !== null;
  }

  get refused(): SettingsFile[] {
    return this.files.filter(({ state }) => state === 'refused');
  }

  /** Refused files and the one that could not be written, with the reason. */
  get problems(): Array<{ path: string; problem: string; advice: string }> {
    return this.files.flatMap(({ path, problem, advice = '' }) =>
      problem === undefined ? [] : [{ path, problem, advice }]
    );
  }

  /** Files that should change and were not tried, because another one could not be written. */
  get untried(): SettingsFile[] {
    const isStopped = this.files.some(({ result }) => result === 'failed');
    return this.files.filter(
      (file) =>
        isStopped && file.state !== 'refused' && file.result === 'unchanged' && this.isChanged(file)
    );
  }

  /** The files that this run changed; on a dry run, would change. */
  get written(): SettingsFile[] {
    return this.files.filter(({ result }) => result === 'written');
  }

  private async read(): Promise<void> {
    const [shared, local] = await Promise.all([this.look('shared'), this.look('local')]);
    // Hard links count too
    if (shared.identity !== null && shared.identity === local.identity) {
      this.files.push(await this.load([shared, local]));
      return;
    }
    this.files.push(await this.load([shared]), await this.load([local]));
  }

  private async look(name: SettingsName): Promise<NameEntry> {
    const place = join(this.root, settingsPathOf(name));
    const chain: SettingsLink[] = [];
    try {
      const real = await realPlace(place);
      await followPath(place, (at, target) => {
        if (target !== null && at !== this.roots[0]?.place) chain.push({ place: at, target });
      });
      return { name, chain, real, identity: await identityOf(real) };
    } catch {
      // A link that leads back to itself
      return { name, chain, real: place, identity: null };
    }
  }

  private async load(entries: [NameEntry, ...NameEntry[]]): Promise<SettingsFile> {
    const { name, real, identity } = entries.at(-1) ?? entries[0];
    const path = settingsPathOf(name);
    const file: SettingsFile = {
      names: entries.map((entry) => entry.name),
      entries,
      path,
      real,
      bytes: null,
      onDisk: { settings: {} },
      state: 'absent',
      original: {},
      planned: {},
      result: 'unchanged',
    };
    try {
      if (identity === null) throw new Error('it is a link that leads back to itself');
      file.mode = (await stat(real)).mode & 0o777;
      file.bytes = await readFile(real);
      file.onDisk = { text: file.bytes.toString('utf-8') };
      file.state = 'ok';
    } catch (err) {
      if (!isMissing(err)) {
        file.onDisk = { text: null };
        refuse(file, `${path} cannot be read`);
      }
    }
    const problem = await this.placeProblem(file);
    if (problem !== null) {
      file.state = 'refused';
      file.advice = problem;
      file.problem = problem.replace(/\.$/, '');
    }
    if (file.state !== 'ok' || file.bytes === null) return file;
    try {
      const content = parseSettings(file.bytes.toString('utf-8'), path);
      this.contents.set(file, content);
      file.original = content.settings;
      file.planned = content.settings;
      file.onDisk = { settings: content.settings };
    } catch (err) {
      refuse(file, reasonOf(err));
    }
    return file;
  }

  /** Why nothing may be written where the names lead, or null. */
  private async placeProblem({ names, entries, real }: SettingsFile): Promise<string | null> {
    const within = relative(this.root, real);
    if (within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) {
      // One name alone gives way to a file of the project
      if (names.length === 1) return null;
      const both = names.map(settingsPathOf).join(', ');
      return i18n.t('settingsPairOutside', { names: both, path: real });
    }
    // Behind a linked .claude the files have their usual names
    const place = this.newPlaceOf(real) ?? real;
    const path = relative(this.root, place).split(sep).join('/');
    const owner = (await isOwnPath(path)) ? path : await this.otherOwner(entries);
    if (owner === null) return null;
    const name = names.map(settingsPathOf).join(', ');
    return i18n.t('settingsIsOther', { name, path: shownPath(owner) });
  }

  /** The path of omcustom that is the same file, by a hard link or because it leads there as well. */
  private async otherOwner(entries: readonly NameEntry[]): Promise<string | null> {
    const [first] = entries;
    if (first === undefined || first.identity === null) return null;
    const count = (await stat(first.real).catch(() => null))?.nlink ?? 1;
    const isShareable = count > 1 || entries.some(({ chain }) => chain.length > 0);
    return isShareable ? ownerOf(this.targetDir, first.identity) : null;
  }

  /** The keys that this run adds or changes, with their new values. */
  addedKeys({ original, planned }: SettingsFile): Json {
    const isNew = (key: string): boolean =>
      JSON.stringify(planned[key]) !== JSON.stringify(original[key]);
    return Object.fromEntries(Object.entries(planned).filter(([key]) => isNew(key)));
  }

  /** Whether the content will be another one. A step can set what is there already. */
  isChanged(file: SettingsFile): boolean {
    return (
      file.planned !== file.original &&
      JSON.stringify(file.planned) !== JSON.stringify(file.original)
    );
  }

  /** The text that the file gets, or keeps when nothing in it changes. */
  nextText(file: SettingsFile): string | Buffer {
    if (!this.isChanged(file) && file.bytes !== null) return file.bytes;
    return textOf(this.contents.get(file), file.planned);
  }

  /** Where a place of the old installation is in the new one, or null when it did not move. */
  private newPlaceOf(place: string): string | null {
    const root = this.roots.find(({ real }) => isBelow(place, real));
    return root === undefined ? null : join(root.place, relative(root.real, place));
  }

  /** Tell that `init` moved the old folders away: what was in them has to be written again. */
  markMoved(): void {
    for (const file of this.files) {
      if (this.newPlaceOf(file.real) !== null) this.moved.add(file);
    }
  }

  /**
   * After `init` moved the old folders away: throws when a file in them is not the one that was read.
   * `placeNow`: where a place of the old installation is now.
   */
  async assertMovedAsRead(placeNow: (place: string) => string): Promise<void> {
    for (const { state, bytes, real, path } of this.files) {
      if (state === 'refused' || this.newPlaceOf(real) === null) continue;
      const now = await readFile(placeNow(real)).catch((err: unknown) => {
        if (isMissing(err)) return null;
        throw err;
      });
      const isSame = bytes === null ? now === null : now?.equals(bytes) === true;
      if (!isSame) throw new Error(`${path}: ${new ChangedMeanwhileError().message}`);
    }
  }

  /** Whether the file was in a folder that `init` replaces. */
  isInRoots(file: SettingsFile): boolean {
    return this.newPlaceOf(file.real) !== null;
  }

  /**
   * Write what changed, settings.json first. After a failure nothing more is written: a hook leaves
   * one file because the other one gets its successor. `only` limits it to some of the files.
   */
  async commit(
    guard: ReplaceGuard,
    only: (file: SettingsFile) => boolean = () => true
  ): Promise<void> {
    for (const file of this.files.filter(only)) {
      if (file.state === 'refused' || file === this.generated) continue;
      try {
        const isWritten = this.moved.has(file)
          ? await this.writeAgain(file, guard)
          : this.isChanged(file) && (await this.replace(file, guard));
        if (isWritten) file.result = 'written';
      } catch (err) {
        file.result = 'failed';
        setProblem(file, `${file.path} cannot be written: ${reasonOf(err)}`);
        await this.lookAgain(file);
        return;
      }
    }
  }

  /** Another program may have changed the file that could not be written. */
  private async lookAgain(file: SettingsFile): Promise<void> {
    try {
      file.onDisk = { text: await readFile(join(this.targetDir, file.path), 'utf-8') };
    } catch (err) {
      file.onDisk = isMissing(err) ? { settings: {} } : { text: null };
    }
  }

  private async replace(file: SettingsFile, guard: ReplaceGuard): Promise<boolean> {
    const { bytes: read, path, real, entries } = file;
    for (const entry of entries) await this.assertSameName(entry);
    const { changed, separated = [] } = await guard.replaceText(join(this.targetDir, path), {
      read,
      next: this.nextText(file),
      otherNames: this.placesOf(file).filter((place) => place !== real),
    });
    for (const { name, reason } of separated) {
      const other = entries.find((entry) => entry.real === name)?.name ?? 'shared';
      const left = `${settingsPathOf(other)} was left alone, and is another file now`;
      setProblem(file, `${path} was written, but ${left}: ${reason}`);
    }
    return changed;
  }

  /** The real places of a file: two for a hard link. */
  private placesOf({ entries }: SettingsFile): string[] {
    return [...new Set(entries.map(({ real }) => real))];
  }

  /** Throws when a name does not lead to its file any more, or by another way. */
  private async assertSameName(entry: NameEntry): Promise<void> {
    const now = await this.look(entry.name);
    if (!isDeepStrictEqual(now, entry)) throw new ChangedMeanwhileError();
  }

  /** Whether one of two hard links is in a folder that `init` replaces, and the other one is not. */
  isSplit(file: SettingsFile): boolean {
    return new Set(this.placesOf(file).map((real) => this.newPlaceOf(real) !== null)).size > 1;
  }

  /** Make a file of the old installation again, with its mode, its names and the links to it. */
  private async writeAgain(file: SettingsFile, guard: ReplaceGuard): Promise<boolean> {
    const isWritten = file.state === 'ok' || this.isChanged(file);
    if (isWritten) {
      const [first = '', ...others] = [
        ...new Set([file.real, ...this.placesOf(file)].map((real) => this.newPlace(real))),
      ];
      await guard.enterDirectory(this.given(dirname(first)));
      await guard.replaceText(this.given(first), {
        read: null,
        next: this.nextText(file),
        mode: file.mode,
      });
      for (const other of others) {
        await guard.enterDirectory(this.given(dirname(other)));
        await makeSecondName(first, other);
      }
    }
    await this.restoreLinks(file, guard);
    return isWritten;
  }

  /** {@link newPlaceOf}, or the same place when that did not move. */
  private newPlace(place: string): string {
    return this.newPlaceOf(place) ?? place;
  }

  /** Put back the links to files that `init` did not move. */
  async restoreOutsideLinks(guard: ReplaceGuard): Promise<void> {
    for (const file of this.files) {
      if (!this.isInRoots(file)) await this.restoreLinks(file, guard);
    }
  }

  /**
   * Put the links back that were in the folders `init` moved away, with their old text. Afterwards
   * the entries say what is there, for {@link verify} and for a write that comes later.
   */
  private async restoreLinks({ entries }: SettingsFile, guard: ReplaceGuard): Promise<void> {
    for (const entry of entries) {
      for (const { place, target } of entry.chain) {
        const at = this.newPlaceOf(place);
        if (at === null || (await lstatOrNull(at)) !== null) continue;
        await guard.all(() => guard.makeLink(this.given(at), target));
      }
      entry.chain = entry.chain.map((link) => ({ ...link, place: this.newPlace(link.place) }));
      const at = join(this.root, settingsPathOf(entry.name));
      const wanted = this.newPlace(entry.real);
      if (!(await lstatOrNull(at))?.isSymbolicLink()) continue;
      if ((await realPlace(at).catch(() => null)) === wanted) continue;
      // A linked .claude became a folder in another place, so a relative link leads elsewhere
      const direct = relative(dirname(at), wanted);
      await guard.all(() => guard.makeLink(this.given(at), direct));
      entry.chain = [{ place: at, target: direct }];
    }
  }

  /** A real place below the project, as the caller spells the project. */
  private given(place: string): string {
    return join(this.targetDir, relative(this.root, place));
  }

  /**
   * What the files hold now: the planned content of one that was written, the bytes on disk of any
   * other. `text: null` means that nothing is known.
   */
  current(): SettingsContent[] {
    return this.files.map((file): SettingsContent => {
      const isPlanned = file.result === 'written' || file === this.generated;
      return { path: file.path, ...(isPlanned ? { settings: file.planned } : file.onDisk) };
    });
  }

  /** {@link current} with the places that each file is made of, to find out what is called. */
  get sources(): CallSource[] {
    const contents = this.current();
    // One entry per file, in the same order
    return this.files.map((file, index) => ({
      content: contents[index] as SettingsContent,
      places: this.projectPathsOf(file),
    }));
  }

  /** The same with the content that each file will have. */
  get plannedSources(): CallSource[] {
    return this.files.map((file) => ({
      content: { path: file.path, settings: file.planned },
      places: this.projectPathsOf(file),
    }));
  }

  /** Everything that the files are made of, relative to the project: {@link writeAgain} makes it. */
  get places(): string[] {
    return this.files.flatMap((file) => this.projectPathsOf(file));
  }

  /** The same by the real places where it is before `init` moves anything. */
  get oldPlaces(): string[] {
    return this.files.flatMap(({ entries }) =>
      entries.flatMap(({ chain, real }) => [...chain.map(({ place }) => place), real])
    );
  }

  /** The names of a file, the links on the way and its real places, relative to the project. */
  private projectPathsOf({ names, entries }: SettingsFile): string[] {
    const places = entries.flatMap(({ chain, real }) => [...chain.map(({ place }) => place), real]);
    const paths = places.flatMap((place) => this.projectPathOf(place) ?? []);
    return [...new Set([...names.map(settingsPathOf), ...paths])];
  }

  private projectPathOf(place: string): string | null {
    const path = relative(this.root, this.newPlaceOf(place) ?? place);
    return path.startsWith('..') || isAbsolute(path) ? null : path.split(sep).join('/');
  }

  /** After `init` wrote the files of the folders it replaced: throws when one is not as planned. */
  async verify(): Promise<void> {
    for (const file of this.files) {
      for (const entry of file.entries) await this.verifyName(file, entry);
      if (this.moved.has(file) && file.result === 'written') await this.verifyContent(file);
    }
  }

  private async verifyName(file: SettingsFile, { name, chain }: NameEntry): Promise<void> {
    for (const { place, target } of chain) {
      if ((await readlink(place).catch(() => null)) === target) continue;
      throw new Error(`the link ${this.projectPathOf(place) ?? place} is not as it was`);
    }
    const at = join(this.root, settingsPathOf(name));
    const isNeeded = file.state === 'ok' || file.result === 'written';
    if (!isNeeded && (await lstatOrNull(at)) === null) return;
    if ((await identityOf(at)) !== (await identityOf(this.newPlace(file.real)))) {
      throw new Error(`${settingsPathOf(name)} does not lead to its file any more`);
    }
  }

  private async verifyContent(file: SettingsFile): Promise<void> {
    const place = this.newPlaceOf(file.real) ?? file.real;
    const isSame = (await readFile(place)).equals(Buffer.from(this.nextText(file)));
    const mode = (await stat(place)).mode & 0o777;
    if (!isSame || (file.mode !== undefined && mode !== file.mode)) {
      throw new Error(`${file.path} is not as it was written`);
    }
  }

  /** The `hooks` that the files hold now, see {@link current}. */
  currentHooks(name: SettingsName): unknown {
    // One file is looked at once
    if (name === 'shared' && this.isOneFile) return undefined;
    const { path } = this.file(name);
    const content = this.current().find((item) => item.path === path);
    return content !== undefined && 'settings' in content
      ? (content.settings as Json).hooks
      : undefined;
  }
}

function setProblem(file: SettingsFile, problem: string): void {
  file.problem = problem;
  file.advice = i18n.t('settingsUnusable', {
    path: file.path,
    problem: problem.replace(file.path, 'the file'),
  });
}

function refuse(file: SettingsFile, problem: string): void {
  file.state = 'refused';
  setProblem(file, problem);
}

/** Read both settings files of a project. Never throws: what cannot be used is `refused`. */
export const openSettings = (
  targetDir: string,
  view: SettingsView = {}
): Promise<SettingsSession> => SettingsSession.of(targetDir, view);
