/**
 * Sync check and snapshot export for team drift detection
 *
 * Compares the current .claude/ state against the installed lockfile to detect
 * configuration drift. Also supports exporting the current state as a reusable
 * snapshot that team members can install with `omcustom init --from-snapshot`.
 */

import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { getPackageRoot, parseJsonWithoutBom, readJsonFile } from '../utils/fs.js';
import { ensureBackupGitignore } from './backup-layout.js';
import { getConfigPath } from './config.js';
import {
  EXPORTED_FOLDERS,
  type ExportedLink,
  type ExportPlan,
  inspectSnapshotRest,
  isInPlan,
  planExport,
} from './export-plan.js';
import {
  diffLockfiles,
  generateLockfile,
  LOCKFILE_NAME,
  type Lockfile,
  type LockfileGenerationOptions,
  listTemplateFiles,
  preserveGeneratedAt,
  readLockfile,
} from './lockfile.js';
import { realPlace, stricterMode } from './project-path.js';
import { type ReplacedFiles, ReplaceGuard, RunBackup } from './replace-guard.js';

export interface SyncCheckResult {
  /** True when no added, removed, or modified files are detected */
  inSync: boolean;
  /** Files present in the current state but absent in the reference lockfile */
  added: string[];
  /** Files recorded in the reference lockfile that no longer exist */
  removed: string[];
  /** Files present in both but with different hashes */
  modified: string[];
  /** Count of files that match exactly */
  unchanged: number;
  /** Version string from the reference lockfile, or null when none exists */
  referenceVersion: string | null;
  /** Version string from the current generated lockfile, or null on failure */
  currentVersion: string | null;
  /** Total number of files tracked in the current state */
  totalTracked: number;
  /**
   * Why the comparison could not be made (never set when it was made): the template directory
   * that defines ownership has no component files, or the current snapshot could not be
   * generated. `inSync` is then `false`.
   */
  error?: string;
}

export interface SyncExportResult {
  success: boolean;
  exportPath: string;
  /** Files of the snapshot */
  fileCount: number;
  /** Why the target was refused; nothing was written */
  refused?: ExportRefusal;
  /** What could not be written */
  error?: string;
  /** What was replaced in the target, also when the export failed */
  replacedFiles?: ReplacedFiles;
  /** What is not in the snapshot, with the reason */
  notExported?: ExportPlan['notExported'];
  /** Files below the exported folders of the target that the project does not have; left alone */
  notInProject?: string[];
  /** Links of the target that lead out of it, which the export does not write: it is not done */
  leavingLinks?: ExportedLink[];
}

/**
 * Why an export target is refused. The first group is refused always, the second unless the user
 * forces it: what the export replaces there is then saved first (#2131).
 */
export type ExportRefusal =
  | 'source'
  | 'file'
  | 'broken-link'
  | 'unreadable'
  | 'link'
  | 'project'
  | 'not-empty';

const FORCEABLE: ReadonlySet<ExportRefusal> = new Set(['link', 'project', 'not-empty']);

/** What the export writes into the lockfile of a snapshot; init and update never do. */
interface SnapshotLockfile extends Lockfile {
  snapshot: true;
}

/**
 * Load generator and template versions from the package root.
 * Returns fallback strings on failure so callers never throw.
 */
async function loadVersions(): Promise<{ generatorVersion: string; templateVersion: string }> {
  try {
    const packageRoot = getPackageRoot();
    const manifest = await readJsonFile<{ version: string }>(
      join(packageRoot, 'templates', 'manifest.json')
    );
    const pkg = await readJsonFile<{ version: string }>(join(packageRoot, 'package.json'));
    return { generatorVersion: pkg.version, templateVersion: manifest.version };
  } catch {
    return { generatorVersion: '0.0.0', templateVersion: '0.0.0' };
  }
}

/**
 * Generate the current lockfile snapshot for a target directory.
 * Reads package and manifest versions from the installed package root.
 */
async function generateCurrentLockfile(
  targetDir: string,
  options: LockfileGenerationOptions = {}
): Promise<Lockfile | null> {
  try {
    const { generatorVersion, templateVersion } = await loadVersions();
    return await generateLockfile(targetDir, generatorVersion, templateVersion, options);
  } catch {
    return null;
  }
}

/**
 * Copy of `lockfile` without entries that have no counterpart in `templateFiles` (the files under
 * the template root). Mirrors the filter `generateLockfile` applies to the current snapshot
 * (`templateRoot` option), so entries the updater carried forward for leftovers that are no
 * longer shipped are ignored here as well.
 */
function restrictToTemplateOwned(lockfile: Lockfile, templateFiles: ReadonlySet<string>): Lockfile {
  const files = Object.fromEntries(
    Object.entries(lockfile.files).filter(([path]) => templateFiles.has(path))
  );
  return { ...lockfile, files };
}

/**
 * Compare current .claude/ state against an installed lockfile (or an external
 * reference snapshot).
 *
 * @param targetDir - Project root containing .omcustom.lock.json
 * @param options.reference - Optional path to an external snapshot directory;
 *   when omitted, uses the lockfile found in targetDir
 * @param options.templateRoot - Template directory that defines ownership for the installed
 *   lockfile comparison (default: this package's `templates/`); ignored with `reference`
 *
 * Without `reference`, the installed lockfile records only template-owned files (#1935), so both
 * the lockfile and the current snapshot are restricted to paths that have a template counterpart.
 * Custom files and leftovers (including entries an older, unfiltered lockfile still lists) are
 * therefore neither "added" nor "removed". With `reference` the snapshot is compared unfiltered,
 * except that files which an export leaves out are not "added".
 * A template directory without any component file (missing or empty) is an error, not an empty
 * in-sync comparison: the result is not in sync and `error` says why.
 */
export async function syncCheck(
  targetDir: string,
  options?: { reference?: string; templateRoot?: string }
): Promise<SyncCheckResult> {
  const empty: SyncCheckResult = {
    inSync: false,
    added: [],
    removed: [],
    modified: [],
    unchanged: 0,
    referenceVersion: null,
    currentVersion: null,
    totalTracked: 0,
  };

  const referenceDir = options?.reference ?? targetDir;
  const reference = await readLockfile(referenceDir);

  if (!reference) {
    return empty;
  }

  const templateRoot =
    options?.reference === undefined
      ? (options?.templateRoot ?? join(getPackageRoot(), 'templates'))
      : undefined;

  let templateFiles: Set<string> | null = null;
  if (templateRoot !== undefined) {
    templateFiles = await listTemplateFiles(templateRoot);
    if (templateFiles.size === 0) {
      return {
        ...empty,
        referenceVersion: reference.generatorVersion,
        error: `no template files found under ${templateRoot}`,
      };
    }
  }

  const current = await generateCurrentLockfile(targetDir, { templateRoot });
  if (!current) {
    return {
      ...empty,
      referenceVersion: reference.generatorVersion,
      error: 'cannot generate the current lockfile snapshot',
    };
  }

  const base =
    templateFiles === null ? reference : restrictToTemplateOwned(reference, templateFiles);
  const diff = diffLockfiles(base, current);
  if (options?.reference !== undefined && diff.added.length > 0) {
    // What an export leaves out is missing in every snapshot: that is no difference
    const plan = await planExport(targetDir, await realPlace(options.reference)).catch(() => null);
    if (plan !== null) diff.added = diff.added.filter((path) => isInPlan(plan, path));
  }

  return {
    inSync: diff.added.length === 0 && diff.removed.length === 0 && diff.modified.length === 0,
    added: diff.added,
    removed: diff.removed,
    modified: diff.modified,
    unchanged: diff.unchanged.length,
    referenceVersion: reference.generatorVersion,
    currentVersion: current.generatorVersion,
    totalTracked: Object.keys(current.files).length,
  };
}

/** Whether `target` is the project, or in a folder that the export reads. */
async function overlapsSource(projectDir: string, target: string): Promise<boolean> {
  if (target === (await realpath(projectDir))) return true;
  for (const name of EXPORTED_FOLDERS) {
    const source = await realpath(join(projectDir, name)).catch(() => null);
    if (source !== null && (target === source || target.startsWith(source + sep))) return true;
  }
  return false;
}

/**
 * What a folder with files in it is, by what we wrote there: an export says `snapshot` in its
 * lockfile, init writes a config and adds `version` to the lockfile. A snapshot of a version before
 * 2.0.46 says neither.
 */
async function kindOfFolder(dir: string): Promise<'export' | 'project' | 'not-empty'> {
  if (existsSync(getConfigPath(dir))) return 'project';
  try {
    const lock = parseJsonWithoutBom(await readFile(join(dir, LOCKFILE_NAME), 'utf-8'));
    if (typeof lock !== 'object' || lock === null) return 'not-empty';
    if (Object.hasOwn(lock, 'version')) return 'project';
    return (lock as Partial<SnapshotLockfile>).snapshot === true ? 'export' : 'not-empty';
  } catch {
    return 'not-empty';
  }
}

type ExportTarget = { refused: ExportRefusal } | { refused: null; isExport: boolean };

/** What the export target is; writes nothing. */
async function inspectExportTarget(projectDir: string, path: string): Promise<ExportTarget> {
  // Links that lead to each other have no real place: a broken link, below
  const real = await realPlace(path).catch(() => path);
  if (await overlapsSource(projectDir, real)) return { refused: 'source' };
  const link = await lstat(path).catch(() => null);
  if (link === null) return { refused: null, isExport: false };
  const target = await stat(path).catch(() => null);
  if (target === null) return { refused: 'broken-link' };
  if (!target.isDirectory()) return { refused: 'file' };
  if (link.isSymbolicLink()) return { refused: 'link' };
  const entries = await readdir(path).catch(() => null);
  if (entries === null) return { refused: 'unreadable' };
  if (entries.length === 0) return { refused: null, isExport: false };
  const kind = await kindOfFolder(path);
  return kind === 'export' ? { refused: null, isExport: true } : { refused: kind };
}

/** Write what the plan holds; a refusal is remembered by the guard. */
async function writePlan(plan: ExportPlan, exportPath: string, guard: ReplaceGuard): Promise<void> {
  const refused: string[] = [];
  const isBelowRefused = (path: string): boolean =>
    refused.some((folder) => path.startsWith(`${folder}/`));
  for (const [folder, mode] of plan.folders) {
    if (isBelowRefused(folder)) continue;
    if (!(await guard.enterDirectory(join(exportPath, folder), mode))) refused.push(folder);
  }
  for (const [path, entry] of plan.entries) {
    if (isBelowRefused(path)) continue;
    const dest = join(exportPath, path);
    if ('link' in entry) await guard.makeLink(dest, entry.link);
    else await guard.copyEntry(entry.source, dest);
  }
}

/**
 * The mode of a file that the export makes itself: group and others may read it only if they may
 * both list (r) and enter (x) the project folder.
 */
async function fileModeIn(projectDir: string): Promise<number> {
  const { mode } = await stat(projectDir);
  return (mode & (mode << 2) & 0o044) | 0o600;
}

/**
 * Write the snapshot's own lockfile, which names only what is in the snapshot: also a size or a hash
 * says something about a file. When nothing else changed, it does not change either.
 */
async function writeSnapshotLockfile(
  projectDir: string,
  plan: ExportPlan,
  exportPath: string,
  isExport: boolean,
  guard: ReplaceGuard
): Promise<void> {
  const generated = await generateCurrentLockfile(projectDir, {
    isIncluded: (path) => isInPlan(plan, path),
  });
  if (!generated) return;
  const previous = isExport ? await readLockfile(exportPath) : null;
  const { files, ...header } = preserveGeneratedAt(generated, previous);
  const lockfile: SnapshotLockfile = { ...header, snapshot: true, files };
  // The lockfile of an earlier export is ours; any other one is saved like every file
  await guard.writeText(join(exportPath, LOCKFILE_NAME), JSON.stringify(lockfile, null, 2), {
    merged: isExport,
    mode: await fileModeIn(projectDir),
  });
}

/** Keep the backups of the export out of git; a `.gitignore` made for it is private like the rest. */
async function ignoreBackups(projectDir: string, exportPath: string): Promise<void> {
  const ignoreFile = join(exportPath, '.gitignore');
  const isNew = !existsSync(ignoreFile);
  const createMode = await fileModeIn(projectDir);
  if (!(await ensureBackupGitignore(exportPath, { createMode })) || !isNew) return;
  // The umask may have taken the owner bits
  const { mode } = await stat(ignoreFile);
  await chmod(ignoreFile, stricterMode(mode, createMode));
}

/**
 * Export the current .claude/ state (and guides/) as a reusable snapshot.
 *
 * The snapshot includes a freshly generated lockfile so recipients can run
 * drift checks against it after installation.
 *
 * Excludes: agent-memory, outputs, settings.local files, and names of secrets. No link in the snapshot leads out of it
 * (see {@link planExport}); the links that are left out are in `notExported`.
 *
 * A folder that is neither empty nor an earlier export is refused before any write, unless `force`
 * is set; the project's own source folders always are. What is replaced in the target is saved in
 * its `.omcustom-backup-<timestamp>/` first (#2131).
 *
 * @param targetDir - Project root to export from
 * @param outputPath - Destination directory for the snapshot
 */
export async function exportSnapshot(
  targetDir: string,
  outputPath: string,
  { force = false }: { force?: boolean } = {}
): Promise<SyncExportResult> {
  const failed: SyncExportResult = { success: false, exportPath: outputPath, fileCount: 0 };
  if (!existsSync(join(targetDir, '.claude'))) return failed;

  const target = await inspectExportTarget(targetDir, outputPath);
  if (target.refused !== null && !(force && FORCEABLE.has(target.refused))) {
    return { ...failed, refused: target.refused };
  }

  // A forced link stands for the folder it leads to
  const exportPath = await realPlace(outputPath);
  const isExport = target.refused === null && target.isExport;
  const guard = new ReplaceGuard(exportPath, new RunBackup(exportPath, '.omcustom-backup-'), {
    replaceLinks: true,
  });
  const result: SyncExportResult = { success: true, exportPath: outputPath, fileCount: 0 };
  try {
    const plan = await planExport(targetDir, exportPath);
    result.notExported = plan.notExported;
    if (!plan.folders.has('.claude')) {
      throw new Error('.claude is a link that cannot be exported. Nothing was written');
    }
    if (plan.emptied.length > 0) {
      throw new Error(
        `not one file of ${plan.emptied.join(' and ')} would be in the snapshot, because all of them are local (agent-memory, outputs, local settings, or where a link of such a name leads) or have the name of a secret (.env, .git, keys). Nothing was written`
      );
    }
    // As private as the project folder. One that is there already belongs to the user and stays as
    // it is: what is written into it is private by itself
    const { mode } = await stat(targetDir);
    await mkdir(dirname(exportPath), { recursive: true });
    await mkdir(exportPath, { recursive: true, mode: (mode & 0o777) | 0o700 });
    await guard.all(() => writePlan(plan, exportPath, guard));
    await writeSnapshotLockfile(targetDir, plan, exportPath, isExport, guard);
    const lockfiles = existsSync(join(exportPath, LOCKFILE_NAME)) ? 1 : 0;
    result.fileCount = plan.entries.size + lockfiles;
    const { files, leaving } = await inspectSnapshotRest(plan, exportPath);
    result.notInProject = files;
    result.leavingLinks = leaving;
    if (leaving.length > 0) result.success = false;
  } catch (err) {
    result.success = false;
    result.error = err instanceof Error ? err.message : String(err);
  }
  result.replacedFiles = guard.replaced;
  if (guard.replaced?.files.length) await ignoreBackups(targetDir, exportPath);
  return result;
}
