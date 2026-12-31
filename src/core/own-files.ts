/**
 * The files of a project that omcustom writes, and which of them are one file under two names: by a
 * link, by a hard link, or because both lead to a third one. A run that wrote both would put the
 * content of one into the other, so it finds out before its first write.
 */

import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { i18n } from '../i18n/index.js';
import { resolveTemplatePath } from '../utils/fs.js';
import { CONFIG_FILE } from './config.js';
import { getProviderLayout } from './layout.js';
import { isShippedPath, LOCKFILE_NAME } from './lockfile.js';
import { MCP_CONFIG_FILE } from './ontology-rag-retirement.js';
import { identityOf, lstatOrNull, shownPath } from './project-path.js';

const TESTS_CONFIG = 'tests/tsconfig.json';

/** The two settings files, which may be one file: a session writes that once. */
const settingsPaths = (): string[] => {
  const { rootDir } = getProviderLayout();
  return [`${rootDir}/settings.json`, `${rootDir}/settings.local.json`];
};

/** Files with text or records of the user, which omcustom writes for itself. */
const singlePaths = (): string[] => {
  const { entryFile, rootDir } = getProviderLayout();
  return [
    entryFile,
    CONFIG_FILE,
    LOCKFILE_NAME,
    MCP_CONFIG_FILE,
    TESTS_CONFIG,
    '.gitignore',
    `${rootDir}/statusline.sh`,
    `${rootDir}/rules/index.yaml`,
  ];
};

/** Every file of the package that a project gets, without the settings. */
async function shippedPaths(): Promise<string[]> {
  const found: string[] = [];
  const walk = async (folder: string): Promise<void> => {
    const entries = await readdir(resolveTemplatePath(folder), { withFileTypes: true }).catch(
      () => []
    );
    for (const entry of entries) {
      const path = `${folder}/${entry.name}`;
      if (entry.isDirectory()) await walk(path);
      else found.push(path);
    }
  };
  for (const folder of [getProviderLayout().rootDir, 'guides']) await walk(folder);
  return found.filter((path) => !settingsPaths().includes(path));
}

/** Whether omcustom writes this project path for itself; the settings files are not meant. */
export async function isOwnPath(path: string): Promise<boolean> {
  if (settingsPaths().includes(path)) return false;
  const isSchema = path.startsWith(`${getProviderLayout().rootDir}/schemas/`);
  if (singlePaths().includes(path) || isSchema) return true;
  return (await isShippedPath(path)) || isPackagedFolder(path);
}

/**
 * Whether what is written at `path` must not go through a link there to `linked`: that file gets its own
 * content under its own name. The two settings files may be one.
 */
export const isWrittenElsewhere = async (linked: string, path: string): Promise<boolean> =>
  settingsPaths().includes(linked) ? !settingsPaths().includes(path) : isOwnPath(linked);

/** Whether the package has a folder at the project path. */
export const isPackagedFolder = async (path: string): Promise<boolean> =>
  (await stat(resolveTemplatePath(path)).catch(() => null))?.isDirectory() === true;

/**
 * {@link isWrittenElsewhere} for a write. Throws for a link to a folder of the package: no file can
 * get its content there, and one that is made in its place would be in the way of the folder.
 */
export async function isLeftToOther(linked: string, path: string): Promise<boolean> {
  if (await isPackagedFolder(linked)) {
    throw new Error(`it is a link to the folder ${shownPath(linked)}`);
  }
  return isWrittenElsewhere(linked, path);
}

/** The names that `paths` give to each file. */
async function namesByFile(
  targetDir: string,
  paths: readonly string[]
): Promise<Map<string, string[]>> {
  const names = new Map<string, string[]>();
  for (const path of new Set(paths)) {
    const identity = await identityOf(join(targetDir, path)).catch(() => null);
    if (identity !== null) names.set(identity, [...(names.get(identity) ?? []), path]);
  }
  return names;
}

/** {@link namesByFile} for everything that omcustom writes besides `paths`. */
async function ownNames(targetDir: string, paths: readonly string[]): Promise<string[]> {
  const there: string[] = [];
  for (const path of await shippedPaths()) {
    if ((await lstatOrNull(join(targetDir, path)).catch(() => null)) !== null) there.push(path);
  }
  return [...paths, ...singlePaths(), ...there];
}

/** The path under which omcustom writes the file with this identity for itself, or null. */
export async function ownerOf(targetDir: string, identity: string): Promise<string | null> {
  const names = await namesByFile(targetDir, await ownNames(targetDir, []));
  return names.get(identity)?.[0] ?? null;
}

/** The ones of `paths` that are links themselves. */
async function linksOf(targetDir: string, paths: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  for (const path of paths) {
    const at = await lstatOrNull(join(targetDir, path)).catch(() => null);
    if (at?.isSymbolicLink()) found.push(path);
  }
  return found;
}

/** What a run writes when it is not everything of the package. */
export type WrittenFiles =
  /** These instead, and what it reads for them */
  | { written: readonly string[]; read: readonly string[] }
  /** These as well */
  | { more: readonly string[] };

/** Which names must not be one file. */
interface Compared {
  /** Every path that is looked at */
  paths: string[];
  /** The two settings files, unless they are targets like any other */
  settings: string[];
  /** Paths with text or records of the user; the others are component files */
  singles: Set<string>;
}

async function comparedPaths(targetDir: string, files?: WrittenFiles): Promise<Compared> {
  if (files !== undefined && 'written' in files) {
    const { written, read } = files;
    const paths = await ownNames(targetDir, [...written, ...read]);
    return { paths, settings: [], singles: new Set(written) };
  }
  const settings = settingsPaths();
  const singles = new Set([...settings, ...singlePaths()]);
  const paths = await ownNames(targetDir, [...singles, ...(files?.more ?? [])]);
  return { paths, settings, singles };
}

/**
 * Whether the names of one file are a conflict. None is:
 * - a settings file that leads to a file of omcustom: its session refuses it, and that file keeps its
 *   own place;
 * - links in place of component files to a file with a name of its own here: nothing is written
 *   through them ({@link isWrittenElsewhere});
 * - component files that are hard links: each one is replaced for itself.
 */
function isConflict(names: string[], links: string[], { settings, singles }: Compared): boolean {
  const others = names.filter((path) => !settings.includes(path));
  if (names.length < 2 || others.length === 0) return false;
  const isRefused = others.length === 1 && !links.includes(others[0] ?? '');
  const inPlace = names.length - links.length;
  const hasSingle = names.some((path) => singles.has(path));
  const isSkipped = hasSingle
    ? inPlace === 1 && !links.some((path) => singles.has(path))
    : inPlace > 0;
  return !isRefused && !isSkipped;
}

/** A pair of names for one file, the one that is a link first; null when there is none. */
async function findSharedFile(
  targetDir: string,
  files?: WrittenFiles
): Promise<[string, string] | null> {
  const compared = await comparedPaths(targetDir, files);
  const isPartial = files !== undefined && 'written' in files;
  for (const names of (await namesByFile(targetDir, compared.paths)).values()) {
    if (isPartial && !names.some((path) => compared.singles.has(path))) continue;
    const links = await linksOf(targetDir, names);
    if (!isConflict(names, links, compared)) continue;
    const isOther = (path: string): boolean => !compared.settings.includes(path);
    const first = links.find(isOther) ?? names.find(isOther) ?? '';
    return [first, names.find((path) => path !== first) ?? ''];
  }
  return null;
}

/** Throws with what to do when two names that this run writes are one file, see the top. */
export async function assertOwnFilesSeparate(
  targetDir: string,
  files?: WrittenFiles
): Promise<void> {
  const shared = await findSharedFile(targetDir, files);
  if (shared === null) return;
  const [first, second] = shared;
  throw new Error(i18n.t('oneFile', { first, second }));
}
