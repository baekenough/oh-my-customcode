/**
 * What `sync --export` puts into a snapshot, decided before the first write. A snapshot is for other
 * people and other machines, so no link in it leads out of it: a link to something the snapshot
 * holds becomes a relative link, a link to something else in the project becomes its content, and
 * any other link is left out and named. What was in the target before is judged afterwards.
 */

import type { Dirent } from 'node:fs';
import { lstat, readdir, readlink, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, posix, relative, sep } from 'node:path';
import { followPath } from './project-path.js';

/** The project folders a snapshot is made of. */
export const EXPORTED_FOLDERS = ['.claude', 'guides'] as const;

/** Runtime-local names that stay out of a snapshot, at every depth of `.claude/`. */
const LOCAL_NAMES: ReadonlySet<string> = new Set(['agent-memory', 'agent-memory-local', 'outputs']);

const isLocalName = (name: string): boolean =>
  LOCAL_NAMES.has(name) || name.includes('settings.local');

/** Whether the export leaves `path` out on purpose: local state, never the team's. */
const isLocal = (path: string): boolean =>
  path.startsWith('.claude/') && path.split('/').some(isLocalName);

/** Why a link, or with `claimed` a file or folder, is not in the snapshot. */
export type NotExportedReason = 'outside' | 'broken' | 'local' | 'loop' | 'claimed';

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
  /** Every folder, also an empty one; a parent comes before its children */
  folders: string[];
  /** Links whose content is copied, because they lead to another place in the project */
  copiedLinks: ExportedLink[];
  /** `target` is missing for a file or folder that a link of a local name leads to */
  notExported: { path: string; target?: string; reason: NotExportedReason }[];
  /** Exported folders that hold files, of which not one would be in the snapshot */
  emptied: string[];
}

const isWithin = (path: string, root: string): boolean =>
  path === root || path.startsWith(root + sep);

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
    folders: [],
    copiedLinks: [],
    notExported: [],
    emptied: [],
  };
  private readonly roots: { name: string; real: string }[] = [];
  /** Where local files really are when a link of a local name leads to them */
  private readonly localPlaces: string[] = [];

  constructor(
    private readonly project: string,
    private readonly exportPath: string
  ) {}

  async run(): Promise<ExportPlan> {
    const exported: string[] = [];
    for (const name of EXPORTED_FOLDERS) {
      const real = await realpath(join(this.project, name)).catch(() => null);
      if (real !== null) exported.push(real);
    }
    await this.findLocalPlaces(join(this.project, '.claude'), exported);
    for (const name of EXPORTED_FOLDERS) await this.addRoot(name);
    for (const { name, real } of this.roots) await this.addFolder(real, name, []);
    const paths = [...this.plan.entries.keys()];
    for (const { name, real } of this.roots) {
      const isEmpty = !paths.some((path) => path.startsWith(`${name}/`));
      if (isEmpty && (await holdsFile(real))) this.plan.emptied.push(name);
    }
    return this.plan;
  }

  /**
   * Folders of the project that a link leads to are looked through as well, each one once. A link of
   * a local name makes the place it leads to local, unless that holds one of the `exported` folders:
   * then only the link itself is local.
   */
  private async findLocalPlaces(
    dir: string,
    exported: readonly string[],
    visited = new Set<string>()
  ): Promise<void> {
    const here = await realpath(dir).catch(() => null);
    if (here === null || visited.has(here) || !isWithin(here, this.project)) return;
    // A folder above is never exported, and holds everything else of the project
    if (isWithin(this.project, here)) return;
    visited.add(here);
    for (const { name } of await readdir(here, { withFileTypes: true }).catch(() => [])) {
      const full = join(here, name);
      if (!isLocalName(name)) {
        await this.findLocalPlaces(full, exported, visited);
        continue;
      }
      this.localPlaces.push(full);
      const real = await realpath(full).catch(() => full);
      if (!exported.some((folder) => isWithin(folder, real))) this.localPlaces.push(real);
    }
  }

  /** A top folder is judged like everything below it; one that is a link is exported as a folder. */
  private async addRoot(name: string): Promise<void> {
    const full = join(this.project, name);
    const link = await readlink(full).catch(() => null);
    if (link === null) {
      if ((await stat(full).catch(() => null))?.isDirectory()) {
        this.roots.push({ name, real: full });
      }
      return;
    }
    const { real, reason } = await this.judge(full, []);
    if (real === null || reason !== null) {
      this.plan.notExported.push({ path: name, target: link, reason: reason ?? 'broken' });
    } else if ((await stat(real)).isDirectory()) {
      this.plan.copiedLinks.push({ path: name, target: link });
      this.roots.push({ name, real });
    }
  }

  /** The path in the snapshot of something at the real place `real`, or null. */
  private placeInSnapshot(real: string): string | null {
    const root = this.roots.find((candidate) => isWithin(real, candidate.real));
    if (root === undefined) return null;
    return posix.join(root.name, relative(root.real, real).split(sep).join('/'));
  }

  private isLocalPlace(place: string): boolean {
    if (this.localPlaces.some((local) => isWithin(place, local))) return true;
    const inProject = isWithin(place, this.project)
      ? relative(this.project, place).split(sep).join('/')
      : '';
    return isLocal(inProject) || isLocal(this.placeInSnapshot(place) ?? '');
  }

  /**
   * Judge the link `full` by every place it goes through, not only by where it ends: one step in a
   * local folder makes it local, one link of somebody else outside makes it lead out. `above` holds
   * the real folders the link is in.
   */
  private async judge(
    full: string,
    above: readonly string[]
  ): Promise<{ real: string | null; reason: NotExportedReason | null }> {
    const steps: { place: string; link: string | null }[] = [];
    const walked = await followPath(full, (place, link) => steps.push({ place, link })).catch(
      () => null
    );
    if (steps.some(({ place }) => this.isLocalPlace(place))) return { real: null, reason: 'local' };
    const real = walked === null ? null : await realpath(full).catch(() => null);
    if (real === null) return { real, reason: 'broken' };
    if (!isWithin(real, this.project)) return { real, reason: 'outside' };
    for (const { place, link } of steps) {
      if (link === null || isWithin(place, this.project)) continue;
      // A link on the way to the project itself (/tmp on macOS) is only another name for it
      const leadsTo = await realpath(place).catch(() => null);
      if (leadsTo === null || !isWithin(this.project, leadsTo)) return { real, reason: 'outside' };
    }
    const isLoop = [...above, this.exportPath].some((folder) => isWithin(folder, real));
    return { real, reason: isLoop ? 'loop' : null };
  }

  /** Copy a link, follow it, or leave it out. */
  private async addLink(full: string, path: string, above: readonly string[]): Promise<void> {
    const target = await readlink(full);
    const { real, reason } = await this.judge(full, above);
    if (real === null || reason !== null) {
      this.plan.notExported.push({ path, target, reason: reason ?? 'broken' });
      return;
    }
    const place = this.placeInSnapshot(real);
    if (place !== null) {
      this.plan.entries.set(path, { link: posix.relative(posix.dirname(path), place) });
      return;
    }
    const found = await stat(real);
    if (!found.isDirectory() && !found.isFile()) {
      // A socket or a pipe
      this.plan.notExported.push({ path, target, reason: 'local' });
      return;
    }
    this.plan.copiedLinks.push({ path, target });
    if (found.isDirectory()) await this.addFolder(real, path, above);
    else this.plan.entries.set(path, { source: real });
  }

  private async addEntry(
    entry: Dirent,
    dir: string,
    parent: string,
    above: readonly string[]
  ): Promise<void> {
    const path = `${parent}/${entry.name}`;
    const full = join(dir, entry.name);
    if (isLocal(path)) return;
    if (!entry.isSymbolicLink() && this.isLocalPlace(full)) {
      this.plan.notExported.push({ path, reason: 'claimed' });
      return;
    }
    if (entry.isSymbolicLink()) await this.addLink(full, path, above);
    else if (entry.isDirectory()) await this.addFolder(full, path, above);
    else if (entry.isFile()) this.plan.entries.set(path, { source: full });
  }

  private async addFolder(dir: string, path: string, above: readonly string[]): Promise<void> {
    this.plan.folders.push(path);
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      await this.addEntry(entry, dir, path, [...above, dir]);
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
  const planned = new Set([...plan.entries.keys(), ...plan.folders]);
  // A file system that ignores case keeps the old spelling of a name
  const fold = (path: string): string => path.normalize().toLowerCase();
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
    } else if (path !== 'CLAUDE.md') rest.files.push(path);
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
  return rest;
}
