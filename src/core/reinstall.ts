/**
 * What of an existing installation comes back when `init` installs again: agent memory, and every
 * file that a hook or the status line still calls and that this release does not ship. It is decided
 * before anything moves, and read back at the end.
 */

import type { Dirent } from 'node:fs';
import { access, lstat, readdir, readFile, readlink, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { i18n } from '../i18n/index.js';
import { companionsLast, isOfTheUser } from '../utils/companion-files.js';
import { parseJsonText, readSortedDirectory, resolveTemplatePath } from '../utils/fs.js';
import { type Calls, resolveCalls, unitOf } from './called-files.js';
import { CONFIG_FILE } from './config.js';
import type { InitTransaction } from './init-rollback.js';
import { getComponentPath, getProviderLayout, type InstallComponent } from './layout.js';
import { LOCKFILE_NAME, type Lockfile } from './lockfile.js';
import { withFolder } from './project-lock-message.js';
import { followPath, lstatOrNull, realPlace } from './project-path.js';
import type { ReplaceGuard } from './replace-guard.js';
import { loadRetiredHooks, RETIRED_HOOKS_FILE } from './retired-hooks.js';
import {
  DEPRECATED_FILES_FILE,
  loadDeprecatedFiles,
  RETIRED_TEMPLATE_PATHS_FILE,
  readRetiredTemplatePaths,
} from './retired-template-paths.js';
import { callText, callViewOf } from './retirement.js';
import type { SettingsSession } from './settings-file.js';

/** Folders of `.claude` that agents write, not omcustom. They always come back. */
const MEMORY_FOLDERS = ['agent-memory', 'agent-memory-local'];

/** `init` cannot do its work. Nothing was changed; the message says what to do. */
export class InitStoppedError extends Error {
  constructor(reason: string) {
    super(i18n.t('init.stopped', { reason }));
    this.name = 'InitStoppedError';
  }
}

/** Throws when a part of the package that the installation needs is missing or damaged. */
export async function assertPackageComplete(
  components: readonly InstallComponent[]
): Promise<void> {
  const parts: Array<[string, () => Promise<unknown>]> = [
    [RETIRED_HOOKS_FILE, () => loadRetiredHooks()],
    [RETIRED_TEMPLATE_PATHS_FILE, () => readRetiredTemplatePaths()],
    [
      DEPRECATED_FILES_FILE,
      // The loader takes a missing list for an empty one
      () =>
        access(resolveTemplatePath(DEPRECATED_FILES_FILE)).then(() =>
          loadDeprecatedFiles(() => undefined)
        ),
    ],
    ...components
      .filter((component) => component !== 'entry-md')
      .map((component): [string, () => Promise<unknown>] => {
        const path = getComponentPath(component);
        return [path, () => readFilled(resolveTemplatePath(path))];
      }),
  ];
  if (components.includes('hooks')) {
    const path = `${getComponentPath('hooks')}/hooks.json`;
    const read = async (): Promise<unknown> =>
      parseJsonText(await readFile(resolveTemplatePath(path), 'utf-8'), path);
    parts.push([path, read]);
  }
  for (const [name, load] of parts) {
    try {
      await load();
    } catch {
      const path = resolveTemplatePath(name);
      throw new InitStoppedError(i18n.t('init.packageDamaged', { path }));
    }
  }
}

async function readFilled(folder: string): Promise<void> {
  if ((await readdir(folder)).length === 0) throw new Error(`${folder} is empty`);
}

/** A file, folder or link of the old installation that comes back. */
interface Returning {
  /** In the project, before and after */
  path: string;
  /** Where it is before the old installation moves */
  place: string;
  /** Why it is called, as a text; null for agent memory */
  reason: string | null;
}

/** What {@link planReinstall} found out before anything moved. */
export interface ReinstallPlan {
  settings: SettingsSession;
  returning: Returning[];
  /** Files that the settings call: none may be missing afterwards */
  called: string[];
  /** Links that lead to something, and have to afterwards */
  links: string[];
  /** The ones of `links` whose way goes through a folder that moves */
  rebuilt: string[];
  /** The folders that move, by the places where they really are */
  roots: Array<{ path: string; real: string; isLink: boolean }>;
}

const isBelow = (path: string, dir: string): boolean => path === dir || path.startsWith(dir + sep);

async function rootsOf(targetDir: string): Promise<ReinstallPlan['roots']> {
  return Promise.all(
    [getProviderLayout().rootDir, 'guides'].map(async (path) => {
      const place = join(targetDir, path);
      const real = await realPlace(place).catch(() => place);
      const found = await lstatOrNull(place).catch(() => null);
      return { path, real, isLink: found?.isSymbolicLink() === true };
    })
  );
}

const isInRoots = (path: string): boolean =>
  [getProviderLayout().rootDir, 'guides'].some((root) => path.startsWith(`${root}/`));

/** Every link in `place` and below it. */
async function linksBelow(place: string): Promise<string[]> {
  const found = await lstatOrNull(place);
  if (found?.isSymbolicLink()) return [place];
  if (!found?.isDirectory()) return [];
  const nested = (await readdir(place)).map((name) => linksBelow(join(place, name)));
  return (await Promise.all(nested)).flat();
}

/** Files of the project that stay in their place when they are links, see `findRoots`. */
const singleFiles = (): string[] => [
  getProviderLayout().entryFile,
  CONFIG_FILE,
  LOCKFILE_NAME,
  'tests/tsconfig.json',
];

/** Links that have to lead somewhere afterwards: in the agent memory, and in place of a file. */
async function linksToKeep(targetDir: string, memory: readonly string[]): Promise<string[]> {
  const found = await Promise.all(memory.map((folder) => linksBelow(join(targetDir, folder))));
  const singles = singleFiles().map((path) => join(targetDir, path));
  return [...found.flat(), ...singles];
}

/**
 * Everything on the way from `link` that is in a folder which moves: further links, and the file or
 * folder at the end. Without it, the link would lead to nothing.
 */
async function behindLink(
  targetDir: string,
  link: string,
  roots: ReinstallPlan['roots']
): Promise<string[]> {
  const links: string[] = [];
  const start = join(await realPlace(dirname(link)), basename(link));
  const end = await followPath(start, (at, text) => {
    if (text !== null) links.push(at);
  }).catch(() => null);
  if (end === null) return [];
  const project = await realPlace(targetDir);
  const found = [...links, end].flatMap((place) => {
    const root = roots.find(({ real }) => isBelow(place, real));
    if (root === undefined || place === start || place === root.real) return [];
    // What is behind a linked folder stays there; only the way through that folder is gone
    if (root.isLink && !links.includes(join(project, root.path))) return [];
    return [[root.path, ...relative(root.real, place).split(sep)].join('/')];
  });
  return [...new Set(found)];
}

/** The links that have to lead somewhere afterwards, and what comes back for them. */
async function followLinks(
  targetDir: string,
  memory: readonly string[],
  roots: ReinstallPlan['roots']
): Promise<Pick<ReinstallPlan, 'links' | 'rebuilt'> & { behind: string[] }> {
  const links: string[] = [];
  const rebuilt: string[] = [];
  const behind: string[] = [];
  for (const link of await linksToKeep(targetDir, memory)) {
    const path = relative(targetDir, link).split(sep).join('/');
    const found = await behindLink(targetDir, link, roots);
    if (await exists(link)) links.push(path);
    if (found.length > 0) rebuilt.push(path);
    behind.push(...found);
  }
  return { links, rebuilt, behind };
}

/** The calls of the settings as they will be. Throws when one of them cannot be followed. */
async function plannedCalls(
  targetDir: string,
  settings: SettingsSession,
  lockfile: Lockfile | null
): Promise<Calls> {
  const calls = await resolveCalls(settings.plannedSources, callViewOf(targetDir, lockfile));
  const unclear = calls.unclear.find(({ path }) => calls.callersOf(path).length > 0);
  if (unclear !== undefined) {
    const ways = calls.waysTo(unclear.path).map((way) => [...way, unclear.path].join(' → '));
    // Settings of which nothing is known may lead there, but show no way
    const shown = ways.length > 0 ? ways : calls.callersOf(unclear.path);
    const text = i18n.t('init.callUnreadable', { path: unclear.path, ways: shown.join('; ') });
    throw new InitStoppedError(withFolder(text, targetDir));
  }
  return calls;
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  );

/**
 * Decide what comes back, with the planned content of the settings. Reads only.
 *
 * @throws {InitStoppedError} when a called file cannot be read: nobody knows what it needs
 */
export async function planReinstall(
  targetDir: string,
  settings: SettingsSession,
  lockfile: Lockfile | null
): Promise<ReinstallPlan> {
  const { rootDir } = getProviderLayout();
  const roots = await rootsOf(targetDir);
  const calls = await plannedCalls(targetDir, settings, lockfile);
  const memory: string[] = [];
  for (const name of MEMORY_FOLDERS) {
    const path = `${rootDir}/${name}`;
    if ((await lstatOrNull(join(targetDir, path)).catch(() => null)) !== null) memory.push(path);
  }

  const units = new Map<string, string | null>(calledUnits(settings, calls));
  const { links, rebuilt, behind } = await followLinks(targetDir, memory, roots);
  for (const path of [...memory, ...behind]) if (!units.has(path)) units.set(path, null);

  const returning: Returning[] = [];
  for (const [path, reason] of units) {
    const place = await placeOf(targetDir, path);
    if (place !== null) returning.push({ path, place, reason });
  }
  const called = new Set(await shippedScriptsIn(settings));
  for (const path of calls.paths) if (await exists(join(targetDir, path))) called.add(path);
  // Parents first
  returning.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { settings, returning, called: [...called], links, rebuilt, roots };
}

/** The scripts of this release that the settings will name, also ones that are not there yet. */
async function shippedScriptsIn(settings: SettingsSession): Promise<string[]> {
  const { rootDir } = getProviderLayout();
  const scripts = `${getComponentPath('hooks')}/scripts`;
  const names = await readdir(resolveTemplatePath(scripts)).catch(() => []);
  const texts = settings.files.map(({ planned }) => JSON.stringify(planned)).join('\n');
  return [...names.map((name) => `${scripts}/${name}`), `${rootDir}/statusline.sh`].filter((path) =>
    new RegExp(`${path.replaceAll('.', '\\.')}(?![\\w.-])`).test(texts)
  );
}

/** The units in the folders that move which the settings call, with the reason. */
function* calledUnits(settings: SettingsSession, calls: Calls): Iterable<[string, string]> {
  const settingsPaths = new Set(settings.places);
  const paths = calls.paths.filter((path) => isInRoots(path) && !settingsPaths.has(path));
  // Asked for the unit: another file of it can be called in a longer way
  for (const unit of new Set(paths.map(unitOf))) yield [unit, callText(calls.reasonsFor(unit))];
}

/** Where a path of the project really is, without following a link at its end; null for nowhere. */
async function placeOf(targetDir: string, path: string): Promise<string | null> {
  try {
    const place = join(await realPlace(dirname(join(targetDir, path))), basename(path));
    return (await lstatOrNull(place)) === null ? null : place;
  } catch {
    return null;
  }
}

/** Where a place of the old installation is after the move */
export function placeNow(
  { roots }: ReinstallPlan,
  transaction: InitTransaction,
  place: string
): string {
  for (const { path, real, isLink } of roots) {
    const root = transaction.roots.find((entry) => entry.path === path);
    if (isLink || root === undefined || !isBelow(place, real)) continue;
    return join(transaction.folder, root.stored, relative(real, place));
  }
  return place;
}

/** Copies what comes back out of the backup, which keeps everything. */
class PutBack {
  private readonly links: Array<{ dest: string; text: string }> = [];
  private readonly settingsPlaces: ReadonlySet<string>;
  readonly notes: string[] = [];
  private count = 0;

  constructor(
    private readonly targetDir: string,
    private readonly plan: ReinstallPlan,
    private readonly transaction: InitTransaction,
    private readonly guard: ReplaceGuard
  ) {
    this.settingsPlaces = new Set(plan.settings.oldPlaces);
  }

  async run(): Promise<void> {
    for (const { path, place, reason } of this.plan.returning) {
      this.count = 0;
      await this.copy(place, join(this.targetDir, path));
      if (this.count > 0 && reason !== null) {
        this.notes.push(i18n.t('init.putBack', { path, reason }));
      }
    }
    // Last, so that nothing is written through one
    for (const { dest, text } of this.links) {
      if ((await lstatOrNull(dest)) === null) {
        await this.guard.all(() => this.guard.makeLink(dest, text));
      }
    }
  }

  /** Copy what was at `place` to `dest`. What the new installation has there stays. */
  private async copy(place: string, dest: string): Promise<void> {
    // The session writes them, with their new content
    if (this.settingsPlaces.has(place)) return;
    const source = placeNow(this.plan, this.transaction, place);
    const found = await lstat(source);
    const here = await lstatOrNull(dest);
    if (found.isSymbolicLink()) {
      if (here !== null) return;
      this.count++;
      this.links.push({ dest, text: await this.textOf(place, dest, await readlink(source)) });
    } else if (found.isDirectory()) {
      if (here !== null && !here.isDirectory()) return;
      await this.guard.all(async () => void (await this.guard.enterDirectory(dest)));
      const entries: Dirent[] = await readdir(source, { withFileTypes: true });
      for (const { name } of companionsLast(entries)) {
        await this.copy(join(place, name), join(dest, name));
      }
    } else if (found.isFile()) {
      if (here !== null) return this.nameHidden(source, dest);
      this.count++;
      await this.guard.all(() => this.guard.copyBack(source, dest));
    } else {
      this.notes.push(`${relative(this.targetDir, dest)} is no file. It is only in the backup`);
    }
  }

  /** macOS has made its own `._X` with the new `X`, and a text of the user had that name. */
  private async nameHidden(source: string, dest: string): Promise<void> {
    const isHidden = basename(dest).startsWith('._') && isOfTheUser(source) && !isOfTheUser(dest);
    if (!isHidden) return;
    const path = relative(this.targetDir, dest);
    this.notes.push(`macOS has a file of its own at ${path} now. Yours is only in the backup`);
  }

  /** The text of a link in the new place: the old one, unless its folder was behind a link. */
  private async textOf(place: string, dest: string, text: string): Promise<string> {
    if (isAbsolute(text) || !this.isBehindLink(place)) return text;
    const leadsTo = resolve(dirname(place), text);
    const root = this.plan.roots.find(({ real }) => isBelow(leadsTo, real));
    const target =
      root === undefined
        ? leadsTo
        : join(await realPlace(this.targetDir), root.path, relative(root.real, leadsTo));
    return relative(await realPlace(dirname(dest)), target);
  }

  private isBehindLink(place: string): boolean {
    return this.plan.roots.some(({ real, isLink }) => isLink && isBelow(place, real));
  }
}

/**
 * Put back what {@link planReinstall} found, after the new files are in place and without the
 * settings. Returns notes for the user.
 */
export async function putBack(
  targetDir: string,
  plan: ReinstallPlan,
  transaction: InitTransaction,
  guard: ReplaceGuard
): Promise<string[]> {
  const work = new PutBack(targetDir, plan, transaction, guard);
  await work.run();
  return work.notes;
}

/** A file of the old installation that is not in the new one as it was. */
export interface ReplacedOldFile {
  path: string;
  /** Relative to the backup folder; absolute for one that is behind a link of the user */
  backup: string;
}

/**
 * The old files that `entries` of the preserve settings name and that `init`, which does not follow
 * them, replaced or left in the backup. Settings files are left out: their content is carried over.
 */
export async function findReplacedOldFiles(
  targetDir: string,
  { roots, settings }: ReinstallPlan,
  transaction: InitTransaction,
  entries: readonly string[]
): Promise<ReplacedOldFile[]> {
  const settingsPaths = new Set(settings.places);
  const found = new Map<string, string>();
  const visit = async (path: string, place: string): Promise<void> => {
    const old = await lstatOrNull(place).catch(() => null);
    if (old?.isDirectory()) {
      const entries = await readSortedDirectory(place).catch(() => []);
      for (const { name } of entries) await visit(`${path}/${name}`, join(place, name));
    } else if (old !== null && !settingsPaths.has(path)) {
      const isKept = await isSameEntry(place, join(targetDir, path));
      if (!isKept) found.set(path, place);
    }
  };
  for (const { path: root, stored, existed } of transaction.roots) {
    if (!existed) continue;
    const linked = roots.find(({ path, isLink }) => isLink && path === root);
    const base = linked?.real ?? join(transaction.folder, stored);
    for (const entry of entries) {
      if (`${root}/`.startsWith(`${entry}/`)) await visit(root, base);
      else if (entry.startsWith(`${root}/`)) {
        await visit(entry, join(base, entry.slice(root.length + 1)));
      }
    }
  }
  return [...found].map(([path, place]) => ({
    path,
    backup: isBelow(place, transaction.folder) ? relative(transaction.folder, place) : place,
  }));
}

/** Whether both are the same link, or files with the same bytes. What cannot be read is not. */
async function isSameEntry(old: string, now: string): Promise<boolean> {
  try {
    const [before, after] = [await lstat(old), await lstat(now)];
    if (before.isSymbolicLink() !== after.isSymbolicLink()) return false;
    return before.isSymbolicLink()
      ? (await readlink(old)) === (await readlink(now))
      : (await readFile(old)).equals(await readFile(now));
  } catch {
    return false;
  }
}

/** Read everything back before the old installation is given up. Throws for the first difference. */
export async function verifyReinstall(targetDir: string, plan: ReinstallPlan): Promise<void> {
  await plan.settings.verify();
  for (const path of plan.called) {
    if (!(await exists(join(targetDir, path)))) {
      throw new Error(`${path}, which your settings call, is missing after the installation`);
    }
  }
  for (const { path } of plan.returning) {
    if ((await lstatOrNull(join(targetDir, path))) === null) throw new Error(`${path} is missing`);
  }
  for (const path of plan.links) {
    if (!(await exists(join(targetDir, path))))
      throw new Error(`${path} leads to nothing any more`);
  }
}
