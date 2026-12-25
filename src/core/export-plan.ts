/**
 * What `sync --export` puts into a snapshot, decided before the first write. A snapshot is for other
 * people and other machines, so no link in it leads out of it, and nothing gets into it only because
 * a link leads there: a link to something the snapshot holds becomes a relative link, and any other
 * link is left out and named. Local files and files with the name of a secret are left out wherever
 * they are; anything else below the two folders is exported, also when git ignores it, because many
 * projects ignore `.claude/` as a whole. What was in the target before is judged afterwards.
 */

import type { Dirent } from 'node:fs';
import { lstat, readdir, readlink, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, posix, relative, sep } from 'node:path';
import { readSortedDirectory } from '../utils/fs.js';
import { followPath } from './project-path.js';

/** The project folders a snapshot is made of. */
export const EXPORTED_FOLDERS = ['.claude', 'guides'] as const;

/** Runtime-local names that stay out of a snapshot, at every depth of `.claude/`. */
const LOCAL_NAMES: ReadonlySet<string> = new Set(['agent-memory', 'agent-memory-local', 'outputs']);

/** A name as a file system that ignores case and Unicode form (macOS) compares it. */
const fold = (text: string): string => text.normalize('NFC').toLowerCase();

const isLocalName = (name: string): boolean =>
  LOCAL_NAMES.has(fold(name)) || fold(name).includes('settings.local');

/** Whether the export leaves `path` out on purpose: local state, never the team's. */
const isLocal = (path: string): boolean =>
  fold(path).startsWith('.claude/') && path.split('/').some(isLocalName);

/** Names that hold secrets or a git history, never exported at any depth. */
const SECRET_NAMES: ReadonlySet<string> = new Set([
  '.env',
  '.git',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
]);

const isSecretName = (name: string): boolean => {
  const folded = fold(name);
  if (SECRET_NAMES.has(folded) || /\.(pem|key|p12|pfx)$/.test(folded)) return true;
  return folded.startsWith('.env.') && !/\.(example|sample|template)$/.test(folded);
};

const isSecret = (path: string): boolean => path.split('/').some(isSecretName);

/** Why a link, or with `claimed` and `secret` a file or folder, is not in the snapshot. */
export type NotExportedReason =
  | 'outside'
  | 'broken'
  | 'local'
  | 'secret'
  | 'loop'
  | 'notShared'
  | 'special'
  | 'claimed';

/** A link of the project, with where it leads. */
export interface ExportedLink {
  path: string;
  target: string;
}

/** `source`: the file to copy. `link`: the text of a link to something else in the snapshot. */
export type ExportEntry = { source: string } | { link: string };

export interface ExportPlan {
  /** By project-relative path, which is also the path in the snapshot */
  entries: Map<string, ExportEntry>;
  /**
   * Every folder, also an empty one, with its permission bits; a parent before its children. The
   * bits of the top folders are those that everything on the way to them in the project leaves.
   */
  folders: Map<string, number>;
  /** `target` is missing for a file or folder */
  notExported: { path: string; target?: string; reason: NotExportedReason }[];
  /** Exported folders that hold files, of which not one would be in the snapshot */
  emptied: string[];
}

/**
 * Whether the content of `path` is in the snapshot, also when only links of the plan lead there: a
 * link to a folder gives its files a second path.
 */
export function isInPlan({ entries }: ExportPlan, path: string): boolean {
  const followed = new Set<string>();
  const pending = path.split('/');
  let current = '';
  while (pending.length > 0) {
    current = posix.join(current, pending.shift() ?? '');
    const entry = entries.get(current);
    if (entry === undefined || 'source' in entry) continue;
    if (followed.has(current)) return false;
    followed.add(current);
    // A link of the plan leads straight to a file or folder of the plan
    pending.unshift(...posix.join(posix.dirname(current), entry.link).split('/'));
    current = '';
  }
  return 'source' in (entries.get(current) ?? {});
}

const isWithin = (path: string, root: string): boolean =>
  path === root || path.startsWith(root + sep);

/** `place` below `root` as a path with '/', both compared by {@link fold}; null when it is not. */
function foldedBelow(place: string, root: string): string | null {
  const [from, to] = [fold(root), fold(place)];
  return isWithin(to, from) ? relative(from, to).split(sep).join('/') : null;
}

async function holdsFile(dir: string): Promise<boolean> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile()) return true;
    if (entry.isDirectory() && (await holdsFile(join(dir, entry.name)))) return true;
  }
  return false;
}

/** Reads the project for one export. Folders are real paths, so only the last part can be a link. */
class ExportPlanner {
  readonly plan: ExportPlan = {
    entries: new Map(),
    folders: new Map(),
    notExported: [],
    emptied: [],
  };
  private readonly roots: { name: string; real: string }[] = [];
  /** Where the exported folders really are */
  private readonly exported: string[] = [];
  /** Where local files really are when a link of a local name leads to them */
  private readonly localPlaces: string[] = [];

  constructor(
    private readonly project: string,
    private readonly exportPath: string
  ) {}

  async run(): Promise<ExportPlan> {
    for (const name of EXPORTED_FOLDERS) {
      const real = await realpath(join(this.project, name)).catch(() => null);
      if (real !== null) this.exported.push(real);
    }
    await this.findLocalPlaces(join(this.project, '.claude'));
    for (const name of EXPORTED_FOLDERS) await this.addRoot(name);
    for (const { name, real } of this.roots) {
      await this.addFolder(real, name);
      this.plan.folders.set(name, await this.modeOfWay(real));
    }
    const paths = [...this.plan.entries.keys()];
    for (const { name, real } of this.roots) {
      const isEmpty = !paths.some((path) => path.startsWith(`${name}/`));
      if (isEmpty && (await holdsFile(real))) this.plan.emptied.push(name);
    }
    return this.plan;
  }

  /**
   * Folders of the project that a link leads to are looked through as well, each one once. A link of
   * a local name makes the place it leads to local, unless that holds one of the exported folders:
   * then only the link itself is local.
   */
  private async findLocalPlaces(dir: string, visited = new Set<string>()): Promise<void> {
    const here = await realpath(dir).catch(() => null);
    if (here === null || visited.has(here) || !isWithin(here, this.project)) return;
    // A folder above is never exported, and holds everything else of the project
    if (isWithin(this.project, here)) return;
    visited.add(here);
    for (const { name } of await readdir(here, { withFileTypes: true }).catch(() => [])) {
      const full = join(here, name);
      if (!isLocalName(name)) {
        await this.findLocalPlaces(full, visited);
        continue;
      }
      this.localPlaces.push(full);
      const real = await realpath(full).catch(() => full);
      if (!this.exported.some((folder) => isWithin(folder, real))) this.localPlaces.push(real);
    }
  }

  /**
   * A top folder that is a link to a folder of the project is exported as that folder. One that
   * holds the other top folder, or the project itself, is not: everything in it would be shared.
   */
  private async addRoot(name: string): Promise<void> {
    const full = join(this.project, name);
    const link = await readlink(full).catch(() => null);
    if (link === null) {
      if ((await stat(full).catch(() => null))?.isDirectory()) {
        // As it is written on the disk, which can be in another case
        this.roots.push({ name, real: await realpath(full) });
      }
      return;
    }
    const { real, reason } = await this.judge(full);
    const isAbove = this.exported.some((folder) => folder !== real && isWithin(folder, real ?? ''));
    if (real === null || reason !== null || isAbove) {
      const why = reason ?? (isAbove ? 'loop' : 'broken');
      this.plan.notExported.push({ path: name, target: link, reason: why });
    } else if ((await stat(real)).isDirectory()) this.roots.push({ name, real });
  }

  /** The permission bits that the project folder and each folder down to `dir` have in common. */
  private async modeOfWay(dir: string): Promise<number> {
    const own = (await stat(dir)).mode & 0o777;
    return dir === this.project ? own : own & (await this.modeOfWay(dirname(dir)));
  }

  /** The path in the snapshot of something at the real place `real`, or null. */
  private placeInSnapshot(real: string): string | null {
    const root = this.roots.find((candidate) => isWithin(real, candidate.real));
    if (root === undefined) return null;
    return posix.join(root.name, relative(root.real, real).split(sep).join('/'));
  }

  private isLocalPlace(place: string): boolean {
    if (this.localPlaces.some((local) => foldedBelow(place, local) !== null)) return true;
    const inFolder = this.roots.some(({ name, real }) => {
      const path = foldedBelow(place, real);
      return path !== null && isLocal(`${name}/${path}`);
    });
    return inFolder || isLocal(foldedBelow(place, this.project) ?? '');
  }

  /** Whether something on the way from the project folder to `place` has the name of a secret. */
  private isSecretPlace(place: string): boolean {
    return isSecret(foldedBelow(place, this.project) ?? '');
  }

  /**
   * Judge the link `full` by every place it goes through, not only by where it ends: one step in a
   * local folder makes it local, one link of somebody else outside makes it lead out. The folder
   * the link is in is a real path.
   */
  private async judge(
    full: string
  ): Promise<{ real: string | null; reason: NotExportedReason | null }> {
    const steps: { place: string; link: string | null }[] = [];
    const walked = await followPath(full, (place, link) => steps.push({ place, link })).catch(
      () => null
    );
    const real = walked === null ? null : await realpath(full).catch(() => null);
    const places = [...steps.map(({ place }) => place), ...(real === null ? [] : [real])];
    if (places.some((place) => this.isLocalPlace(place))) return { real: null, reason: 'local' };
    if (places.some((place) => this.isSecretPlace(place))) return { real: null, reason: 'secret' };
    if (real === null) return { real, reason: 'broken' };
    if (!isWithin(real, this.project)) return { real, reason: 'outside' };
    for (const { place, link } of steps) {
      if (link === null || isWithin(place, this.project)) continue;
      // A link on the way to the project itself (/tmp on macOS) is only another name for it
      const leadsTo = await realpath(place).catch(() => null);
      if (leadsTo === null || !isWithin(this.project, leadsTo)) return { real, reason: 'outside' };
    }
    const isLoop = [dirname(full), this.exportPath].some((folder) => isWithin(folder, real));
    return { real, reason: isLoop ? 'loop' : null };
  }

  /** Only a link to something that the snapshot holds gets into it; what others lead to is named. */
  private async addLink(full: string, path: string): Promise<void> {
    const target = await readlink(full);
    const { real, reason } = await this.judge(full);
    if (real === null || reason !== null) {
      this.plan.notExported.push({ path, target, reason: reason ?? 'broken' });
      return;
    }
    const place = this.placeInSnapshot(real);
    const found = await stat(real);
    const isSpecial = !(found.isDirectory() || found.isFile());
    if (place === null || isSpecial) {
      this.plan.notExported.push({ path, target, reason: isSpecial ? 'special' : 'notShared' });
      return;
    }
    this.plan.entries.set(path, { link: posix.relative(posix.dirname(path), place) });
  }

  private async addEntry(entry: Dirent, dir: string, parent: string): Promise<void> {
    const path = `${parent}/${entry.name}`;
    const full = join(dir, entry.name);
    if (isLocal(path)) return;
    if (isSecretName(entry.name)) {
      this.plan.notExported.push({ path, reason: 'secret' });
      return;
    }
    if (!entry.isSymbolicLink() && this.isLocalPlace(full)) {
      this.plan.notExported.push({ path, reason: 'claimed' });
      return;
    }
    if (entry.isSymbolicLink()) await this.addLink(full, path);
    else if (entry.isDirectory()) await this.addFolder(full, path);
    else if (entry.isFile()) this.plan.entries.set(path, { source: full });
  }

  private async addFolder(dir: string, path: string): Promise<void> {
    this.plan.folders.set(path, (await stat(dir)).mode & 0o777);
    for (const entry of await readSortedDirectory(dir)) {
      await this.addEntry(entry, dir, path);
    }
  }
}

/** The plan for one export. `exportPath` is the real place of the snapshot, which may not exist. */
export async function planExport(projectDir: string, exportPath: string): Promise<ExportPlan> {
  return new ExportPlanner(await realpath(projectDir), exportPath).run();
}

/** What a snapshot folder holds besides the plan. */
export interface SnapshotRest {
  /** Deleted in the project since the last export, or somebody's own */
  files: string[];
  /** Links that leave the snapshot, so that it does not work anywhere else */
  leaving: ExportedLink[];
}

/** Whether a link at `full`, below the real folder `root`, depends on anything outside of it. */
async function leavesFolder(root: string, full: string, link: string): Promise<boolean> {
  if (isAbsolute(link)) return true;
  let isBehindLink = false;
  let isLeaving = false;
  const real = await followPath(full, (place) => {
    // Coming back in by the name of the folder counts as well: it can have another one
    if (isBehindLink && (place === root || !isWithin(place, root))) isLeaving = true;
    if (place === full) isBehindLink = true;
  }).catch(() => null);
  return isLeaving || (real !== null && (real === root || !isWithin(real, root)));
}

/** Look through what `init --from-snapshot` would install. Links are not followed. */
export async function inspectSnapshotRest(
  plan: ExportPlan,
  exportPath: string
): Promise<SnapshotRest> {
  const planned = new Set([...plan.entries.keys(), ...plan.folders.keys()]);
  // A file system that ignores case keeps the old spelling of a name
  const folded = new Map([...planned].map((path) => [fold(path), path]));
  const isPlanned = async (path: string): Promise<boolean> => {
    if (planned.has(path)) return true;
    const other = folded.get(fold(path));
    if (other === undefined) return false;
    const [a, b] = await Promise.all(
      [path, other].map((name) => lstat(join(exportPath, name)).catch(() => null))
    );
    return a !== null && a.ino === b?.ino && a.dev === b.dev;
  };
  const rest: SnapshotRest = { files: [], leaving: [] };
  const judge = async (path: string, isLink: boolean): Promise<void> => {
    if (await isPlanned(path)) return;
    const full = join(exportPath, path);
    const link = isLink ? await readlink(full) : null;
    if (link !== null && (await leavesFolder(exportPath, full, link))) {
      rest.leaving.push({ path, target: link });
    } else rest.files.push(path);
  };
  const look = async (path: string): Promise<void> => {
    const full = join(exportPath, path);
    const found = await lstat(full).catch(() => null);
    if (found === null) return;
    if (!found.isDirectory()) return judge(path, found.isSymbolicLink());
    const names = (await readdir(full).catch(() => [])).sort();
    for (const name of names) await look(`${path}/${name}`);
  };
  for (const name of [...EXPORTED_FOLDERS, 'CLAUDE.md']) await look(name);
  // The list is cut off when it is long: what must not be shared comes first
  const isPrivate = (path: string): boolean => isLocal(path) || isSecret(path);
  rest.files = [...rest.files.filter(isPrivate), ...rest.files.filter((path) => !isPrivate(path))];
  return rest;
}
