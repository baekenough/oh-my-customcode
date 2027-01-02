/**
 * Which files of a project its settings call: hooks, the status line, and whatever a called script
 * of the user calls in turn. A file that is called must not be moved away. Unclear means called: a
 * file that stays for nothing does no harm.
 *
 * A called file of the user is read whatever its name is: `bash notes.txt` runs it. Only the texts
 * that omcustom keeps in the project folder are not, see {@link OUR_TEXTS}. Of a hook that omcustom
 * wrote, only the paths in its command count: the other words are messages, see {@link groupTexts}.
 *
 * Limit: a path that a program puts together at run time, without any of these names, is not found.
 */

import { createHash, type Hash } from 'node:crypto';
import { createReadStream, type Dirent } from 'node:fs';
import { readFile as readBytes, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import type { SettingsContent } from './hook-group-merge.js';
import { followPath, lstatOrNull, realPlace } from './project-path.js';
import { registrationHash } from './shipped-content.js';

/** What decides about files on the way, besides the disk. */
export interface CallView {
  targetDir: string;
  /**
   * Whether the file is one of the package, by its content or because this run puts the packaged one
   * there: it calls only what is shipped
   */
  isShipped(path: string, sha256: string): Promise<boolean>;
  /** {@link registrationHash} of every hook that omcustom writes or wrote; empty when not known */
  registrations(): Promise<ReadonlySet<string>>;
}

/** A settings file: what it holds, and the places in the project it is made of. */
export interface CallSource {
  content: SettingsContent;
  /** Links on the way to it, and the real file, relative to the project */
  places: readonly string[];
}

/** A called file or folder that could not be read or listed. */
export interface UnclearCall {
  path: string;
  reason: string;
}

/**
 * What omcustom itself keeps in the project folder: the instructions for Claude and its records. They
 * name whole folders and run nothing, so a script that only mentions one would call everything.
 */
const OUR_TEXTS: readonly string[] = ['CLAUDE.md', '.omcustomrc.json', '.omcustom.lock.json'];

const SKILLS = '.claude/skills/';
const GUIDES = 'guides/';
const HOOKS = '.claude/hooks/';

/**
 * What moves or stays as a whole: the folder of a skill or of a guide topic, else the file itself.
 */
export function unitOf(path: string): string {
  for (const root of [SKILLS, GUIDES]) {
    if (path.startsWith(root)) return root + path.slice(root.length).split('/')[0];
  }
  return path;
}

const isFolderUnit = (unit: string): boolean =>
  unit.startsWith(SKILLS) || (unit.startsWith(GUIDES) && unit !== GUIDES);

/** File systems ignore case and compose letters differently; so do names here. */
export const keyOf = (path: string): string => path.normalize('NFC').toLowerCase();

/** Folders of `.claude` that hold no code of a hook, and can be huge. */
const NOT_LISTED = new Set(['agent-memory', 'agent-memory-local', 'worktrees', 'node_modules']);

const PATTERN = /[*?[\]{}$]/;
const SEPARATOR = /[\s;|&()<>=,:]+/;
/** Characters that {@link wordsOf} splits at or removes; a name with one is looked for as text. */
const ODD_NAME = /[\s;|&()<>=,:"'`\\*?[\]{}$]/;
/** A permission rule for a tool that reads or edits files: its pattern runs nothing. */
const FILE_RULE = /^(?:Read|Edit|Write|MultiEdit|NotebookEdit|Glob|Grep|LS)\(/;

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const textsOf = (value: unknown): string[] => {
  if (typeof value === 'string') return [value];
  if (typeof value !== 'object' || value === null) return [];
  return Object.values(value).flatMap(textsOf);
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** What one text names. */
interface Named {
  /** Project-relative paths */
  paths: Set<string>;
  /** Folders below which a pattern matches; `''` is the project */
  folders: Set<string>;
}

/** What one text says, before its words are looked for on disk. */
interface Mentioned extends Named {
  words: Set<string>;
}

const nothingSaid = (): Mentioned => ({ paths: new Set(), folders: new Set(), words: new Set() });

/** The files of the project that a call can mean, by the names it can use. */
class FileIndex {
  readonly files: string[] = [];
  /** Folders that cannot be listed, with the reason */
  readonly unlisted: UnclearCall[] = [];
  /** `skills/<name>`, `guides/<topic>`, the last two parts of a path, the name of a hook file */
  private readonly names = new Map<string, string[]>();
  private readonly odd: Array<[name: string, path: string]> = [];

  constructor(private readonly root: string) {}

  async read(): Promise<void> {
    await this.list('.claude', 2);
    await this.list('guides', 1);
  }

  /** `links`: how many more levels may be links to folders; deeper ones are files of their own */
  private async list(dir: string, links: number): Promise<void> {
    for (const entry of await this.entriesOf(dir)) {
      const path = `${dir}/${entry.name}`;
      if (unitOf(path) === path) this.addUnitName(path);
      const isFolder = entry.isDirectory() || (links > 0 && (await this.isFolder(path)));
      if (isFolder) await this.list(path, entry.isDirectory() ? links - 1 : 0);
      else this.addFile(path);
    }
  }

  private async entriesOf(dir: string): Promise<Dirent[]> {
    try {
      const entries = await readdir(join(this.root, dir), { withFileTypes: true });
      return dir === '.claude' ? entries.filter(({ name }) => !NOT_LISTED.has(name)) : entries;
    } catch (err) {
      const { code } = err as NodeJS.ErrnoException;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        this.unlisted.push({ path: dir, reason: reasonOf(err) });
      }
      return [];
    }
  }

  private async isFolder(path: string): Promise<boolean> {
    return (await stat(join(this.root, path)).catch(() => null))?.isDirectory() === true;
  }

  private addUnitName(path: string): void {
    const [name, ...above] = path.split('/').reverse();
    if (path.startsWith(SKILLS) || path.startsWith(GUIDES))
      this.addName(`${above[0]}/${name}`, path);
  }

  private addFile(path: string): void {
    this.files.push(path);
    const parts = path.split('/');
    this.addName(parts.slice(-2).join('/'), path);
    if (path.startsWith(HOOKS)) this.addName(parts.at(-1) ?? '', path);
  }

  private addName(name: string, path: string): void {
    if (ODD_NAME.test(name)) {
      this.odd.push([keyOf(name.replace(/["'`\\]/g, '')), path]);
      return;
    }
    const key = keyOf(name);
    this.names.set(key, [...(this.names.get(key) ?? []), path]);
  }

  /** The files and units that one word means by the end of its path. */
  byWord(word: string): string[] {
    const parts = keyOf(word).split('/');
    const pairs = parts.slice(1).map((part, index) => `${parts[index]}/${part}`);
    return [...pairs, parts.at(-1) ?? ''].flatMap((name) => this.names.get(name) ?? []);
  }

  /** The same for names with spaces and the like, which are no words. */
  byText(text: string): string[] {
    if (this.odd.length === 0) return [];
    const key = keyOf(text);
    return this.odd.filter(([name]) => key.includes(name)).map(([, path]) => path);
  }

  /** The files below a folder */
  below(folder: string): string[] {
    const prefix = folder === '' ? '' : `${keyOf(folder)}/`;
    return this.files.filter((path) => keyOf(path).startsWith(prefix));
  }
}

/** Up to this size a file is read as a whole, and its words are looked for only when it is not shipped. */
const WHOLE_FILE_BYTES = 1024 * 1024;

/** The lines of a file, block by block; `hash` gets all of its bytes. */
async function* linesIn(
  blocks: AsyncIterable<Buffer> | Iterable<Buffer>,
  hash: Hash
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const block of blocks) {
    hash.update(block);
    const lines = (rest + decoder.decode(block, { stream: true })).split('\n');
    rest = lines.pop() ?? '';
    yield* lines;
  }
  yield rest;
}

/** A folder that is a link: what is behind it has its usual names, as for a hook. */
interface LinkedFolder {
  path: string;
  real: string;
}

/** Finds what texts name. Every file is read at most once. */
class CallFinder {
  private readonly index: FileIndex;
  private readonly prefixes: RegExp;
  private readonly places = new Map<string, Promise<string[]>>();
  private readonly contents = new Map<string, Promise<Named>>();
  readonly unclear = new Map<string, UnclearCall>();

  constructor(
    private readonly root: string,
    private readonly view: CallView,
    private readonly linked: readonly LinkedFolder[]
  ) {
    this.index = new FileIndex(root);
    const dirs = [...new Set([root, view.targetDir])].map((dir) => escapeRegExp(dir));
    const variable = '\\$\\{CLAUDE_PROJECT_DIR[^}]*\\}|\\$CLAUDE_PROJECT_DIR';
    this.prefixes = new RegExp(`(?:${[variable, ...dirs].join('|')})/+`, 'g');
  }

  static async of(view: CallView): Promise<CallFinder> {
    const root = await realpath(view.targetDir);
    const linked: LinkedFolder[] = [];
    for (const path of ['.claude', 'guides']) {
      const real = await realPlace(join(root, path)).catch(() => null);
      if (real !== null && real !== join(root, path)) linked.push({ path, real });
    }
    const finder = new CallFinder(root, view, linked);
    await finder.index.read();
    return finder;
  }

  /** The files that a unit or folder holds, or the path itself. */
  filesOf(path: string): string[] {
    const below = this.index.below(path);
    for (const folder of this.index.unlisted) {
      if (folder.path === path || folder.path.startsWith(`${path}/`)) this.addUnclear(folder);
    }
    return below.length > 0 ? below : [path];
  }

  private addUnclear(call: UnclearCall): void {
    this.unclear.set(call.path, call);
  }

  /** Add what one line of a text says. */
  read(line: string, said: Mentioned): void {
    const isRule = FILE_RULE.test(line);
    const text = line.replace(/["'`\\]/g, '').replace(this.prefixes, './');
    for (const path of this.index.byText(text)) said.paths.add(path);
    for (const raw of text.split(SEPARATOR)) {
      const word = raw.replace(/^(?:\.\/+)+/, '').replace(/\.+$/, '');
      if (word === '') continue;
      said.words.add(word);
      if (!isRule && PATTERN.test(word)) this.addPattern(word, said);
    }
  }

  /** The files that the words mean. */
  async resolve({ paths, folders, words }: Mentioned): Promise<Named> {
    for (const word of words) {
      if (!PATTERN.test(word)) for (const path of await this.placesOf(word)) paths.add(path);
      for (const path of this.index.byWord(word)) paths.add(path);
    }
    return { paths, folders };
  }

  /** A pattern in a path can mean everything below its fixed part. */
  private addPattern(word: string, { folders }: Named): void {
    if (!word.startsWith('.claude/') && !word.startsWith(GUIDES)) return;
    const fixed = word.slice(0, word.search(PATTERN));
    folders.add(fixed.slice(0, fixed.lastIndexOf('/')));
  }

  /** The path that a word is, with every link on the way and the file at the end. */
  placesOf(word: string): Promise<string[]> {
    const known = this.places.get(word) ?? this.follow(word);
    this.places.set(word, known);
    return known;
  }

  private async follow(word: string): Promise<string[]> {
    const place = word.startsWith('~/')
      ? join(homedir(), word.slice(2))
      : isAbsolute(word)
        ? word
        : `${this.root}/${word}`;
    if ((await lstatOrNull(place).catch(() => null)) === null) return [];
    const visited = [place];
    try {
      visited.push(
        await followPath(place, (at, link) => {
          if (link !== null) visited.push(at);
        })
      );
      // The spelling on disk, where case does not matter
      visited.push(await realPlace(place));
    } catch (err) {
      const path = this.nameOf(place);
      if (path !== null) this.addUnclear({ path, reason: reasonOf(err) });
    }
    return visited.flatMap((at) => this.nameOf(at) ?? []);
  }

  /** The project-relative path, or null outside of the project. */
  private nameOf(place: string): string | null {
    for (const { path, real } of this.linked) {
      if (place === real) return path;
      if (place.startsWith(real + sep)) {
        return [path, ...relative(real, place).split(sep)].join('/');
      }
    }
    const path = relative(this.root, place).split(sep).join('/');
    return path === '' || path === '..' || path.startsWith('../') || isAbsolute(path) ? null : path;
  }

  /** What a called file names in turn. */
  contentOf(path: string): Promise<Named> {
    const known = this.contents.get(path) ?? this.readFile(path);
    this.contents.set(path, known);
    return known;
  }

  private async readFile(path: string): Promise<Named> {
    const nothing: Named = { paths: new Set(), folders: new Set() };
    // Also by the name of a link to one, as an AGENTS.md often is
    if ((await this.placesOf(path)).some((at) => OUR_TEXTS.includes(at))) return nothing;
    const place = join(this.root, path);
    const said = nothingSaid();
    try {
      const found = await stat(place);
      if (!found.isFile()) return nothing;
      const whole = found.size <= WHOLE_FILE_BYTES ? await readBytes(place) : null;
      const isShipped = (hash: Hash) => this.view.isShipped(path, hash.digest('hex'));
      // Asked first: the words of every shipped script, and a look at the disk for each, take seconds
      if (whole !== null && (await isShipped(createHash('sha256').update(whole)))) return nothing;
      const hash = createHash('sha256');
      let isProgram = false;
      for await (const line of linesIn(whole === null ? createReadStream(place) : [whole], hash)) {
        isProgram ||= line.includes('\0');
        if (!isProgram) this.read(line, said);
      }
      if (whole === null && (await isShipped(hash))) return nothing;
      return await this.resolve(said);
    } catch (err) {
      // A broken link has nothing to read; the call itself is known
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.addUnclear({ path, reason: reasonOf(err) });
      }
      return nothing;
    }
  }
}

/** Why a path counts as called. */
export interface CallReason {
  /**
   * `named`: the last file of the way names it. `unreadable`: nobody knows what that one calls.
   * `no-hook-list`: nobody knows which hook scripts are in use
   */
  kind: 'named' | 'unreadable' | 'no-hook-list';
  /** The settings file first, then every file that was read on the way */
  way: readonly string[];
}

/** Everything that one settings file calls, each with the file that names it; null: the settings */
type CallTree = ReadonlyMap<string, string | null>;

/** The names that a called path answers to. */
const keysOf = (path: string): Set<string> => new Set([keyOf(path), keyOf(unitOf(path))]);

/** The answer of {@link resolveCalls}. */
export class Calls {
  /** By settings file: the first path of its tree that answers to a name, see {@link keysOf} */
  private readonly found = new Map<string, Map<string, string>>();
  private readonly called: string[];

  constructor(
    /** Settings files of which nothing is known: they may call everything, or every hook script */
    private readonly unknown: ReadonlyArray<{ path: string; scope: 'all' | 'hooks' }>,
    readonly unclear: readonly UnclearCall[],
    private readonly trees: ReadonlyMap<string, CallTree>
  ) {
    this.called = [...new Set([...trees.values()].flatMap((tree) => [...tree.keys()]))].sort();
    for (const [source, tree] of trees) {
      const found = new Map<string, string>();
      for (const path of tree.keys()) {
        for (const key of keysOf(path)) if (!found.has(key)) found.set(key, path);
      }
      this.found.set(source, found);
    }
  }

  /** Everything that is called, with the links on the way, relative to the project */
  get paths(): string[] {
    return this.called;
  }

  /** The settings files that call this file or unit; empty when none does. */
  callersOf(path: string): string[] {
    const known = [...this.found].flatMap(([source, found]) =>
      found.has(keyOf(path)) ? [source] : []
    );
    return [...new Set([...known, ...this.unknownFor(path).map((file) => file.path)])];
  }

  private unknownFor(path: string): typeof this.unknown {
    return this.unknown.filter(({ scope }) => scope === 'all' || path.startsWith(HOOKS));
  }

  /** For each settings file that calls this file or unit, one way there: the files that were read. */
  waysTo(path: string): string[][] {
    return [...this.trees].flatMap(([source, tree]) => {
      const found = this.found.get(source)?.get(keyOf(path));
      if (found === undefined) return [];
      const way: string[] = [];
      let by = tree.get(found) ?? null;
      // No tree of ours has a circle, but this has to end for any
      for (; by !== null && !way.includes(by); by = tree.get(by) ?? null) way.unshift(by);
      return [[source, ...way]];
    });
  }

  /**
   * Why this path has to stay; empty when nothing calls it. When nothing names it, every called file or
   * folder that cannot be read counts: it may call this path as well. For a move that nobody undoes.
   */
  reasonsFor(path: string): CallReason[] {
    const ways = this.waysTo(path);
    if (ways.length > 0) return ways.map((way) => ({ kind: 'named', way }));
    const unknown = this.unknownFor(path).map(
      (file): CallReason => ({
        kind: file.scope === 'hooks' ? 'no-hook-list' : 'unreadable',
        way: [file.path],
      })
    );
    // A folder that a pattern led to is in no tree: then its own name is all there is to say
    const unread = this.unclear.flatMap((call) => {
      const known = this.waysTo(call.path);
      return (known.length > 0 ? known : [[]]).map(
        (way): CallReason => ({ kind: 'unreadable', way: [...way, call.path] })
      );
    });
    return [...unknown, ...unread];
  }
}

/** A path in a command of omcustom's. The other words of it are programs and messages. */
export const PROJECT_PATH = /(?:\.claude|guides)\/[^\s"'`;|&()<>]+/g;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The texts of one group of hooks. Of a hook that omcustom wrote, only the project paths count; its
 * hash covers what is said about the group too, so that is omcustom's as well.
 */
function groupTexts(event: string, group: unknown, ours: ReadonlySet<string>): string[] {
  if (!isRecord(group) || !Array.isArray(group.hooks)) return textsOf(group);
  const isOurs = (hook: unknown): boolean => ours.has(registrationHash(event, group, hook));
  const { hooks, ...about } = group;
  return [
    ...(hooks.some(isOurs) ? [] : textsOf(about)),
    ...hooks.flatMap((hook) => {
      const texts = textsOf(hook);
      return isOurs(hook) ? texts.flatMap((text) => text.match(PROJECT_PATH) ?? []) : texts;
    }),
  ];
}

/** The texts of a settings file that can call something. */
function settingsTexts(settings: unknown, ours: ReadonlySet<string>): string[] {
  if (!isRecord(settings) || !isRecord(settings.hooks)) return textsOf(settings);
  const { hooks, ...others } = settings;
  return [
    ...textsOf(others),
    ...Object.entries(hooks).flatMap(([event, groups]) =>
      Array.isArray(groups)
        ? groups.flatMap((group) => groupTexts(event, group, ours))
        : textsOf(groups)
    ),
  ];
}

/** The lines of a settings file to look for calls in; one that is not JSON is read as it is. */
const linesOf = (content: SettingsContent, ours: ReadonlySet<string>): string[] => {
  const texts =
    'settings' in content
      ? settingsTexts(content.settings, ours)
      : [(content.text ?? '').replace(/\\[nrt]/g, ' ').replaceAll('\\/', '/')];
  return texts.flatMap((text) => text.split('\n'));
};

/** Everything that one settings file calls, also through scripts that no package ships. */
async function followCalls(
  { content, places }: CallSource,
  finder: CallFinder,
  settingsPaths: ReadonlySet<string>,
  ours: ReadonlySet<string>
): Promise<CallTree> {
  const called = new Map<string, string | null>();
  const expanded = new Set<string>();
  const pending: Array<[path: string, by: string | null]> = [];
  const add = (paths: Iterable<string>, by: string | null): void => {
    for (const path of paths) pending.push([path, by]);
  };
  const take = ({ paths, folders }: Named, by: string | null): void => {
    add(paths, by);
    for (const folder of folders) add(finder.filesOf(folder), by);
  };
  add(places, null);
  const own = nothingSaid();
  for (const line of linesOf(content, ours)) finder.read(line, own);
  take(await finder.resolve(own), null);
  // It grows meanwhile. What was found first is looked at first, so the ways stay short
  for (const [path, by] of pending) {
    if (called.has(path)) continue;
    called.set(path, by);
    // One that was found by its name can be a link
    add(await finder.placesOf(path), by);
    // A unit is called as a whole: any file in it may be the one that runs
    const unit = unitOf(path);
    if (isFolderUnit(unit) && !expanded.has(unit)) {
      expanded.add(unit);
      add([unit, ...finder.filesOf(unit)], by);
    }
    if (!settingsPaths.has(path)) take(await finder.contentOf(path), path);
  }
  return called;
}

/** Find out what the settings files of a project call, see the top of this file. */
export async function resolveCalls(sources: readonly CallSource[], view: CallView): Promise<Calls> {
  const finder = await CallFinder.of(view);
  const settingsPaths = new Set(sources.flatMap(({ places }) => places));
  const ours = await view.registrations();
  const called = new Map<string, CallTree>();
  const unknown: Array<{ path: string; scope: 'all' | 'hooks' }> = [];
  for (const source of sources) {
    const { content } = source;
    if ('text' in content && content.text === null) {
      unknown.push({ path: content.path, scope: content.scope ?? 'all' });
    }
    called.set(content.path, await followCalls(source, finder, settingsPaths, ours));
  }
  return new Calls(unknown, [...finder.unclear.values()], called);
}
