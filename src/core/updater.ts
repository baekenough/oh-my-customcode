/**
 * Updater module - Update agents from source
 */

import { constants as fsConstants } from 'node:fs';
import {
  access,
  copyFile,
  link,
  lstat,
  readdir,
  realpath,
  rm,
  rmdir,
  stat,
  unlink,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { dirname as posixDirname } from 'node:path/posix';
import packageJson from '../../package.json';
import { i18n } from '../i18n/index.js';
import {
  copyDirectory,
  fileExists,
  readJsonFile,
  readSortedDirectory,
  readTextFile,
  resolveTemplatePath,
  shouldSkipPath,
  validatePreserveFilePath,
} from '../utils/fs.js';
import { debug, error, info, success, warn } from '../utils/logger.js';
import { parseJson } from '../utils/parse.js';
import {
  backupEntryName,
  ensureBackupGitignore,
  logBackupRestoreHint,
  renameNestedInstructionFilesDetailed,
} from './backup-layout.js';
import { installCodex, isCodexInstalled } from './codex-installer.js';
import {
  assertConfigWritable,
  ConfigError,
  getConfigPath,
  loadConfig,
  type OmccConfig,
  readConfig,
  saveConfig,
} from './config.js';
import { normalizePreserveEntry } from './config-validation.js';
import { mergeEntryDoc, parseEntryDoc, wrapInManagedMarkers } from './entry-merger.js';
import { isProtectedFile } from './file-preservation.js';
import { injectGitWorkflowSection } from './git-workflow.js';
import { migrateHookCommands } from './hook-command-migration.js';
import {
  findRtkInterceptMentions,
  findScriptsInUse,
  type HookLabel,
  RTK_SCRIPT,
  type SettingsContent,
  stripRtkInterceptHooks,
} from './hook-group-merge.js';
import {
  type HookChanges,
  type HookRegistrationOptions,
  isHookRegistrationDisabled,
  projectDirsOf,
  registerMissingHooks,
} from './hook-registration.js';
import {
  assessWrite,
  downgradeMessage,
  type Installation,
  lockfileNeedsRewrite,
  unusableLockfileMessage,
  unusableVersionMessage,
  type WriteAction,
} from './installation.js';
import { getProviderLayout } from './layout.js';
import {
  computeFileHash,
  generateAndWriteLockfileForDir,
  isRetiredLockfileComponent,
  isShippedPath,
  isTrustedLockfile,
  LOCKFILE_NAME,
  LOCKFILE_VERSION,
  type Lockfile,
  type LockfileEntry,
  provesShipped,
  readLockfile,
  resolveLockfileComponent,
  writeLockfile,
} from './lockfile.js';
import {
  hasOntologyRagInVenv,
  MCP_CONFIG_FILE,
  type McpConfigBackup,
  type McpConfigPreservedBy,
  type McpEntryRetirement,
  retireOntologyRagMcpServer,
} from './ontology-rag-retirement.js';
import {
  assertFolderWritable,
  linkedPathOf,
  outsideFolderReason,
  outsideLinkReason,
  stricterMode,
  writeProjectFile,
} from './project-path.js';
import { type ReplacedFiles, ReplaceGuard, RunBackup, retiredBackupPath } from './replace-guard.js';
import {
  isRetirablePath,
  loadRetiredTemplatePaths,
  type RetiredTemplatePathEntry,
} from './retired-template-paths.js';
import {
  commitRulesIndexPlan,
  planRulesIndexUpdate,
  RULES_INDEX_FILE,
  type RulesIndexCommitOutcome,
  type RulesIndexPlan,
} from './rules-index-merge.js';
import {
  countSkillDirectories,
  listSkippedPackageSkills,
  withDeployedSkillCount,
} from './scope-filter.js';

/**
 * Options for update operation
 */
export interface UpdateOptions {
  /** Target directory to update */
  targetDir: string;
  /** Specific components to update; omitted or empty (`[]`) means a full update of all */
  components?: UpdateComponent[];
  /** Whether to force update even if no changes */
  force?: boolean;
  /** Whether to preserve user customizations */
  preserveCustomizations?: boolean;
  /** Force overwrite all files, bypassing all preservation mechanisms */
  forceOverwriteAll?: boolean;
  /** Dry run - show what would be updated without making changes */
  dryRun?: boolean;
  /** Whether to backup before updating */
  backup?: boolean;
  /** Sync frontmatter name: field from upstream in unmodified files */
  hard?: boolean;
  /**
   * Asked once per update, with the sorted paths and the backup directory they would be moved to,
   * before leftovers that oh-my-customcode no longer ships are moved into the backup folder at the
   * project root, `.omcustom-backup-<timestamp>/retired/` (#1941, #1938). Called only when at
   * least one file passed every retirement condition and this is not a dry run. `true` moves
   * them; `false` keeps them all (recorded in `orphanRetirement.preserved`
   * with `keptBy: 'declined'`, ownership carried forward so the next update can ask again); a
   * throw or a rejection also keeps them all, as an actionable keep with a warning. Omitted: they
   * are moved without asking.
   */
  confirmOrphanRemoval?: OrphanRemovalConfirmation;
  /** Part of `update --all`: write only where an installation is found */
  batch?: boolean;
}

/** What `UpdateOptions.confirmOrphanRemoval` is told besides the paths. */
export interface OrphanRemovalContext {
  /**
   * The directory the files would be moved to: `<targetDir>/.omcustom-backup-<timestamp>/retired`
   * (the same timestamped directory as `--backup` when that ran in this update). It is created
   * only when the first file is moved.
   */
  backupDir: string;
}

/**
 * Decides whether the listed leftovers may be moved to the backup (see
 * `UpdateOptions.confirmOrphanRemoval`).
 */
export type OrphanRemovalConfirmation = (
  paths: readonly string[],
  context: OrphanRemovalContext
) => Promise<boolean>;

/**
 * Why a leftover was kept on purpose (#1938): covered by the user's preserve settings, or the user
 * declined the confirmation. Such keeps get no per-file warning and are not in `preservedFiles`.
 */
export type OrphanKeptBy = 'preserve-settings' | 'declined';

/** A leftover that was kept, with the reason; `keptBy` is set only for a deliberate keep. */
export interface OrphanKeep {
  path: string;
  reason: string;
  keptBy?: OrphanKeptBy;
}

/**
 * Components that can be updated
 */
export type UpdateComponent = 'rules' | 'agents' | 'skills' | 'guides' | 'hooks' | 'contexts';

/**
 * Result of update operation
 */
export interface UpdateResult {
  /** Whether update was successful */
  success: boolean;
  /** Components that were updated */
  updatedComponents: UpdateComponent[];
  /** Components that were skipped */
  skippedComponents: UpdateComponent[];
  /**
   * Components whose update failed. One whose copy failed is also in `skippedComponents`; `rules`
   * with an index that could not be written stays in `updatedComponents`.
   */
  failedComponents?: UpdateComponent[];
  /**
   * Repairs that could not be written, as `path: reason`: the run is reported as failed, though
   * the rest is in place (#2127)
   */
  failedRepairs?: string[];
  /**
   * Root files and the entry doc that a full update writes because they differ on disk (#2127); on
   * a dry run, would write. Project-relative.
   */
  rewrittenRootFiles?: string[];
  /** True for a dry run */
  dryRun?: boolean;
  /** True when only some components were selected */
  partial?: true;
  /** Dry run only: what the real run could not write, as `path: reason` */
  wouldFail?: string[];
  /** Dry run only: what the real run would list in `failedComponents` */
  wouldFailComponents?: UpdateComponent[];
  /** True when the run wrote nothing in the project (on a dry run: would write nothing) */
  unchanged?: true;
  /** True when nothing was done because the project is newer than this CLI */
  downgradeBlocked?: true;
  /** `update --all` only: nothing was done because the folder holds no installation */
  notInstalled?: true;
  /**
   * Dry run only: the files the component and root copies would keep (preserve settings, edited
   * MUST rules), which the real run lists in `preservedFiles`.
   */
  wouldPreserveFiles?: string[];
  /** True when nothing was done because the config file cannot be read or written */
  configError?: true;
  /**
   * Files that were preserved (user customizations). Retired leftovers are listed here only when
   * they were kept for a reason that needs attention (modified, unowned, ...); leftovers kept on
   * purpose (`orphanRetirement.preserved` entries with `keptBy`) are not.
   */
  preservedFiles: string[];
  /** Backed up paths */
  backedUpPaths: string[];
  /** Previous version */
  previousVersion: string;
  /** New version */
  newVersion: string;
  /** Any warnings during update */
  warnings: string[];
  /** Root-level files that were synced */
  syncedRootFiles: string[];
  /** Deprecated files that were removed (retired leftovers: moved to the backup) */
  removedDeprecatedFiles: string[];
  /**
   * The one backup folder of this run for everything it retired: orphan leftovers, RTK files and
   * `deprecated-files.json` entries are moved here, never deleted, and the original `.mcp.json`
   * is copied here when its `ontology-rag` server is removed, as is a protected file of unknown
   * origin before it is updated. Created on the first move or copy;
   * present only when at least one file was moved or copied.
   */
  retiredBackupDir?: string;
  /**
   * Protected files (`MUST-*.md` rules) that differ from the template and are not covered by
   * preserve settings. `keptEdited`: the lockfile proves the user edited them, so they stay on
   * their old text. `backedUp`: the lockfile does not know them, so they were updated after the
   * existing file was copied into `retiredBackupDir`. Present when either list has an entry. On a
   * dry run `backedUp` names the ones that would be.
   */
  protectedFiles?: { keptEdited: string[]; backedUp: string[] };
  /**
   * The files this run replaced that may have held edits (#2128), and where their previous versions
   * are; without the rules that `protectedFiles` names. Also present when the run failed. On a dry
   * run: the files it would replace, in a folder that does not exist.
   */
  replacedFiles?: ReplacedFiles;
  /**
   * Settings files and `.mcp.json`, changed with the user's content kept in them; on a dry run, that
   * would be. Project-relative.
   */
  mergedFiles?: string[];
  /**
   * Rule files were written (on a dry run: would be), but not CLAUDE.md, whose index conditional
   * rules rely on, and rows of that index are missing or outdated there. `rules` names them;
   * `preserved` says whether the user's settings keep CLAUDE.md, else only the selected components
   * left it out. `template` is the shipped document to copy the rows from.
   */
  outdatedRuleIndex?: { rules: string[]; preserved: boolean; template: string };
  /** Files whose frontmatter name: was synced from upstream */
  namespaceSynced: string[];
  /** True when the target was skipped because it is the source project itself */
  skippedSource?: boolean;
  /** Error message if failed */
  error?: string;
  /** Exact RTK retirement decisions; dry-run reports plans without changing target bytes. */
  rtkRetirement?: {
    removed: string[];
    wouldRemove: string[];
    preserved: { path: string; reason: string }[];
    settingsChanged: string[];
    wouldChangeSettings: string[];
    settingsConflicts: string[];
  };
  /** After a full or hooks-component update */
  hookRetirement?: HookChanges & {
    /** Retired scripts that a settings file still names, with those files; they are not moved */
    inUse: Record<string, string[]>;
  };
  /**
   * How many hooks of hooks.json were registered in settings.local.json because no project
   * settings file registered them (#2117); on a dry run `wouldRegister` counts them instead.
   * Present after a full or hooks-component update, unless `preferences.autoRegisterHooks` is
   * `false`. `problem` says why nothing was registered; it is also in `warnings`.
   */
  hookRegistration?: { registered: number; wouldRegister: number; problem?: string };
  /**
   * What a full update did about the retired ontology-rag (#1960). Present only when there is
   * something to report: `mcpServer` when `.mcp.json` has an `ontology-rag` server entry (removed
   * only when it is exactly what init wrote, the original then backed up in `retiredBackupDir`),
   * `ontologyDirLeft` when `.claude/ontology` still exists after a non-dry run (files that were
   * modified or not shipped stay, as do files kept by a declined prompt or by preserve settings), `venvHasOntologyRag` when the project `.venv` has it installed
   * (`.venv` is never touched).
   */
  ontologyRagRetirement?: {
    mcpServer?: McpEntryRetirement;
    ontologyDirLeft?: true;
    venvHasOntologyRag?: true;
  };
  /**
   * Leftovers that oh-my-customcode no longer ships (templates/retired-template-paths.json,
   * #1935). `removed` were moved into `backupDir`, the backup folder at the project root
   * (`.omcustom-backup-<timestamp>/retired/`, #1938); dry-run lists them
   * in `wouldRemove` instead and creates nothing. `preserved` were kept, with the reason; those
   * without `keptBy` are also in `preservedFiles` and `warnings`, deliberate keeps (`keptBy`) are
   * only here. Present when the retired list was evaluated.
   */
  orphanRetirement?: {
    removed: string[];
    wouldRemove: string[];
    preserved: OrphanKeep[];
    /**
     * Where `removed` went: `<targetDir>/.omcustom-backup-<timestamp>/retired`, keeping each
     * project-relative path except that a leading dot folder loses its dot (`.claude/skills/x`
     * is at `<backupDir>/claude/skills/x`), so Claude Code does not discover the backed-up files
     * as live skills or agents. Present when at least one file was moved.
     */
    backupDir?: string;
  };
}

/**
 * Result of checking for updates
 */
export interface UpdateCheckResult {
  /** Whether updates are available */
  hasUpdates: boolean;
  /** Current installed version */
  currentVersion: string;
  /** Latest available version */
  latestVersion: string;
  /** Components with available updates */
  updatableComponents: {
    name: UpdateComponent;
    currentVersion: string;
    latestVersion: string;
    changesSummary?: string;
  }[];
  /** Last check timestamp */
  checkedAt: string;
}

/**
 * Agent version information
 */
export interface AgentVersion {
  /** Agent name */
  name: string;
  /** Current version */
  version: string;
  /** Source (local or external URL) */
  source: string;
  /** Last updated timestamp */
  lastUpdated: string;
  /** Whether it has local modifications */
  hasLocalModifications: boolean;
}

/**
 * Component version tracking (reserved for future use)
 */
interface _ComponentVersions {
  [component: string]: {
    version: string;
    lastUpdated: string;
    checksum?: string;
  };
}

/**
 * User customization manifest
 */
export interface CustomizationManifest {
  /** Files that have been modified by user */
  modifiedFiles: string[];
  /** Files that should be preserved during update */
  preserveFiles: string[];
  /** Custom agents/skills created by user */
  customComponents: string[];
  /** Last updated */
  lastUpdated: string;
}

const CUSTOMIZATION_MANIFEST_FILE = '.omcustom-customizations.json';

const RETIRED_RTK_FILES = [
  { path: '.claude/skills/rtk-exec/SKILL.md', component: 'skills' },
  { path: '.claude/skills/rtk-exec/scripts/rtk-wrapper.cjs', component: 'skills' },
  { path: '.claude/hooks/scripts/rtk-intercept.sh', component: 'hooks' },
] as const;

function getRtkRetirement(result: UpdateResult) {
  result.rtkRetirement ??= {
    removed: [],
    wouldRemove: [],
    preserved: [],
    settingsChanged: [],
    wouldChangeSettings: [],
    settingsConflicts: [],
  };
  return result.rtkRetirement;
}

/**
 * Existing regular files only; neither target symlinks nor parent escapes are owned.
 * With `exactLocation`, the file must also resolve to exactly `<realpath(targetDir)>/<path>`,
 * so no directory on the way is a symlink (not even one that stays inside the project).
 * Throws an ENOENT error when the file does not exist.
 */
export async function validateOwnedTarget(
  targetDir: string,
  path: string,
  exactLocation = false
): Promise<void> {
  const validation = validatePreserveFilePath(path, targetDir);
  if (!validation.valid) throw new Error('path escapes project');
  const fullPath = resolve(targetDir, path);
  const fileStat = await lstat(fullPath);
  if (!fileStat.isFile() || fileStat.isSymbolicLink()) throw new Error('not a regular owned file');
  const root = await realpath(targetDir);
  const resolvedFile = await realpath(fullPath);
  const within = relative(root, resolvedFile);
  if (within === '' || within === '..' || within.startsWith(`..${sep}`) || isAbsolute(within)) {
    throw new Error('resolved path escapes project');
  }
  const expected = resolve(root, path);
  if (exactLocation && resolvedFile !== expected) {
    if (resolvedFile.toLowerCase() === expected.toLowerCase()) {
      throw new Error('its name has other upper and lower case letters');
    }
    throw new Error('path goes through a symlinked directory');
  }
}

/** String entries of a manifest list; anything else (a hand-edited manifest) is ignored. */
function manifestPaths(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && item.length > 0)
    : [];
}

/**
 * Whether `path` is kept by an explicit preservation source: config `preserveFiles` and
 * `customComponents`, and the customization manifest's `preserveFiles`, `modifiedFiles` and
 * `customComponents`. An entry preserves itself and everything below it (entries are normalized
 * first, see `normalizePreserveEntry`). Used for deletions and, through {@link overwriteGuard}, for
 * overwrites.
 */
export function isPathPreserved(
  path: string,
  config: OmccConfig,
  customizations: CustomizationManifest | null
): boolean {
  const paths = [
    ...(Array.isArray(config.preserveFiles) ? config.preserveFiles : []),
    ...manifestPaths(customizations?.preserveFiles),
    ...manifestPaths(customizations?.modifiedFiles),
    ...manifestPaths(customizations?.customComponents),
    ...(Array.isArray(config.customComponents) ? config.customComponents : []).map(
      (component) => component?.path
    ),
  ];
  return paths.some((entry) => {
    const preserved = normalizePreserveEntry(entry);
    return preserved !== null && (path === preserved || path.startsWith(`${preserved}/`));
  });
}

/**
 * Tells which project-relative paths update must not overwrite. `forceOverwriteAll` bypasses the
 * preserve settings and the manifest, but not `customComponents`: those are not managed at all.
 */
function overwriteGuard(
  config: OmccConfig,
  customizations: CustomizationManifest | null,
  options: UpdateOptions
): (path: string) => boolean {
  const effective = options.forceOverwriteAll ? { ...config, preserveFiles: [] } : config;
  const manifest = options.forceOverwriteAll ? null : customizations;
  return (path) => isPathPreserved(path, effective, manifest);
}

/** The manifest exists but cannot be read: every deletion candidate is kept. */
export const UNREADABLE_MANIFEST = 'customization manifest unreadable';

/**
 * Preservation sources for deletions (RTK and orphan retirement). Overwrite is not delete:
 * `forceOverwriteAll` bypasses preservation for template copies only, so the manifest is loaded
 * here even then. Only `preserveCustomizations: false` (an explicit API opt-out; the CLI always
 * passes `true`) leaves the manifest out. A manifest that exists but cannot be read keeps every
 * candidate (fail closed) instead of failing the update.
 */
export type DeletionCustomizations = CustomizationManifest | null | typeof UNREADABLE_MANIFEST;

export async function loadDeletionCustomizations(
  options: UpdateOptions
): Promise<DeletionCustomizations> {
  if (options.preserveCustomizations === false) return null;
  try {
    return await loadCustomizationManifest(options.targetDir);
  } catch {
    return UNREADABLE_MANIFEST;
  }
}

/** The reason a deletion candidate is kept by preservation, or null when it is not. */
export function deletionPreservedReason(
  path: string,
  config: OmccConfig,
  customizations: DeletionCustomizations
): string | null {
  if (customizations === UNREADABLE_MANIFEST) return UNREADABLE_MANIFEST;
  return isPathPreserved(path, config, customizations) ? EXPLICITLY_PRESERVED : null;
}

/** What the user's settings say about hook registrations and about retired scripts. */
export async function hookOptionsOf(
  options: UpdateOptions,
  config: OmccConfig
): Promise<Required<Pick<HookRegistrationOptions, 'register' | 'isPreserved'>>> {
  const customizations = await loadDeletionCustomizations(options);
  return {
    register: !isHookRegistrationDisabled(config),
    isPreserved: (path) => deletionPreservedReason(path, config, customizations) !== null,
  };
}

/** `deletionPreservedReason` for a path the preserve settings cover. */
const EXPLICITLY_PRESERVED = 'explicitly preserved';

/** What `update` deletes of the retired RTK feature, relative to the project root. */
const RTK_DELETE_TARGETS = ['.claude/skills/rtk-exec', RTK_SCRIPT];

/**
 * Runs whose RTK settings wiring was already stripped, so it is not handled twice: the hooks taken
 * out, what the settings files hold after the last step so far, and which of them name the script all
 * the same, or may (not readable or writable).
 */
const rtkSettingsHandled = new WeakMap<
  UpdateResult,
  { unregistered: HookLabel[]; contents: SettingsContent[]; inUse: Map<string, string[]> }
>();

/** Files at or below an RTK target without following symlinks (a symlink is one entry). */
async function listRtkEntries(absolute: string, relativePath: string): Promise<string[]> {
  if (!(await lstat(absolute)).isDirectory()) return [relativePath];
  const entries: string[] = [];
  for (const name of (await readdir(absolute)).sort()) {
    entries.push(...(await listRtkEntries(join(absolute, name), `${relativePath}/${name}`)));
  }
  return entries.length > 0 ? entries : [relativePath];
}

/** Warn when an RTK file is deleted although it was modified, unowned or preserved. */
async function noteRtkDeletion(
  options: UpdateOptions,
  lockfile: Lockfile | null,
  result: UpdateResult,
  path: string,
  preservedReason: string | null
): Promise<void> {
  const reasons: string[] = [];
  const owned = ownedLockEntry(lockfile, path);
  try {
    const absolute = join(options.targetDir, path);
    const unchanged =
      owned !== null &&
      (await lstat(absolute)).isFile() &&
      (await computeFileHash(absolute)) === owned.templateHash;
    if (!unchanged) reasons.push('modified or not recorded in the lockfile');
  } catch {
    reasons.push('modified or not recorded in the lockfile');
  }
  if (preservedReason) reasons.push('covered by your preserve settings');
  if (reasons.length > 0) {
    result.warnings.push(
      `RTK is retired: ${options.dryRun ? 'would delete' : 'deleted'} ${path} although it was ${reasons.join(' and ')}`
    );
  }
}

/** Throws while settings files name a script: no registration may be left without its script. */
function assertUnnamed(files: readonly string[] = []): void {
  if (files.length === 0) return;
  throw new Error(`still named in ${files.join(' and ')}, or that file cannot be read`);
}

/** Throws when a file, a link or a folder with everything in it could not be removed. */
async function assertRemovable(absolute: string): Promise<void> {
  await assertFolderWritable(dirname(absolute));
  if (!(await lstat(absolute)).isDirectory()) return;
  for (const name of await readdir(absolute)) await assertRemovable(join(absolute, name));
}

/** Throws when the file could not be moved into the backup folder of the project. */
async function assertMovable(targetDir: string, path: string): Promise<void> {
  await access(join(targetDir, path), fsConstants.R_OK);
  await assertFolderWritable(dirname(join(targetDir, path)));
  await assertFolderWritable(targetDir);
}

/**
 * Delete one RTK target (a file, a directory tree or a symlink; a symlink is removed itself and
 * never followed). The target's parent must resolve inside the project, else it is skipped with a
 * warning. Any failure is a warning; the next update retries. Dry-run only lists.
 */
async function deleteRtkTarget(
  relativePath: string,
  options: UpdateOptions,
  lockfile: Lockfile | null,
  result: UpdateResult,
  config: OmccConfig,
  customizations: DeletionCustomizations
): Promise<void> {
  const retirement = getRtkRetirement(result);
  const absolute = join(options.targetDir, relativePath);
  let deleting = false;
  try {
    let isDirectory: boolean;
    try {
      isDirectory = (await lstat(absolute)).isDirectory();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return;
      throw err;
    }
    assertUnnamed(rtkSettingsHandled.get(result)?.inUse.get(relativePath));
    const root = await realpath(options.targetDir);
    const parent = await realpath(dirname(absolute));
    if (parent !== root && !parent.startsWith(`${root}${sep}`)) {
      throw new Error('its parent directory resolves outside the project');
    }
    const entries = isDirectory ? await listRtkEntries(absolute, relativePath) : [relativePath];
    for (const path of entries) {
      await noteRtkDeletion(
        options,
        lockfile,
        result,
        path,
        deletionPreservedReason(path, config, customizations)
      );
    }
    deleting = true;
    if (options.dryRun) {
      await assertRemovable(absolute);
      retirement.wouldRemove.push(...entries);
      return;
    }
    if (isDirectory) await rm(absolute, { recursive: true });
    else await unlink(absolute);
    retirement.removed.push(...entries);
    result.removedDeprecatedFiles.push(...entries);
  } catch (err) {
    const reason = errorMessage(err, String(err));
    const warning = `RTK retirement did not delete ${relativePath}: ${reason}`;
    if (deleting) markRepairFailed(result, relativePath, reason, warning);
    else result.warnings.push(warning);
    retirement.preserved.push({ path: relativePath, reason });
  }
}

/**
 * Delete the retired RTK feature (no backup): its settings wiring first (a hook must not point at
 * a deleted script), then the skill directory and the hook script. The script stays while a settings
 * file names it. Otherwise independent of lock ownership, modification, preserve settings and the
 * selected components. Returns the RTK lock paths for the lock regeneration.
 */
async function retireRtkFiles(
  options: UpdateOptions,
  lockfile: Lockfile | null,
  result: UpdateResult,
  config: OmccConfig,
  customizations: DeletionCustomizations
): Promise<string[]> {
  getRtkRetirement(result);
  if (!rtkSettingsHandled.has(result)) {
    await migrateHookCommandsInSettingsLocal(options.targetDir, options, result, false);
  }
  for (const target of RTK_DELETE_TARGETS) {
    await deleteRtkTarget(target, options, lockfile, result, config, customizations);
  }
  return RETIRED_RTK_FILES.map((file) => file.path);
}

/** RTK paths stay on the dedicated RTK flow above (deleted, never moved to the backup). */
const RTK_RETIRED_PATHS: ReadonlySet<string> = new Set(RETIRED_RTK_FILES.map((file) => file.path));

/** A lock key of the retired RTK feature (its three template files). */
function isRtkLockKey(path: string): boolean {
  return RTK_RETIRED_PATHS.has(path) || path.startsWith('.claude/skills/rtk-exec/');
}

function isUpdateComponent(value: string): value is UpdateComponent {
  return (getAllUpdateComponents() as string[]).includes(value);
}

/**
 * Whether `options` asks for a full update: no component list or an empty one (#1958). Every
 * full-update-only step and the component list itself use this, so `[]` never means "nothing".
 */
function isFullUpdate(options: UpdateOptions): boolean {
  return !options.components || options.components.length === 0;
}

/** The components `options` updates: all of them on a full update (see {@link isFullUpdate}). */
function componentsToUpdate(options: UpdateOptions): UpdateComponent[] {
  return isFullUpdate(options) ? getAllUpdateComponents() : [...(options.components ?? [])];
}

function getOrphanRetirement(result: UpdateResult) {
  result.orphanRetirement ??= { removed: [], wouldRemove: [], preserved: [] };
  return result.orphanRetirement;
}

/** Whether `path` (relative to the package templates/) exists, including as a symlink. */
export async function templatePathExists(path: string): Promise<boolean> {
  try {
    await lstat(resolveTemplatePath(path));
    return true;
  } catch {
    return false;
  }
}

/**
 * Remove the directories of `path` that became empty, deepest first, up to but not including
 * the component root. Stops at the first directory that cannot be removed (not empty, missing,
 * or not a directory).
 */
async function removeEmptyParentDirectories(
  targetDir: string,
  path: string,
  componentRoot: string
): Promise<void> {
  for (
    let dir = posixDirname(path);
    dir !== componentRoot && dir.startsWith(`${componentRoot}/`);
    dir = posixDirname(dir)
  ) {
    try {
      await rmdir(join(targetDir, dir));
    } catch {
      return;
    }
  }
}

/** A leftover that passed every retirement condition, with the hash that was verified. */
interface OrphanCandidate {
  path: string;
  componentRoot: string;
  diskHash: string;
}

/**
 * Keep a leftover and record why in `orphanRetirement.preserved`. An actionable keep (no
 * `keptBy`) is also added to `preservedFiles` and gets a warning; a deliberate keep (#1938: the
 * user's preserve settings, or a declined confirmation) is reported once by the CLI instead.
 */
function keepOrphan(
  result: UpdateResult,
  path: string,
  reason: string,
  keptBy?: OrphanKeptBy
): void {
  const retirement = getOrphanRetirement(result);
  if (keptBy) {
    retirement.preserved.push({ path, reason, keptBy });
    return;
  }
  retirement.preserved.push({ path, reason });
  result.preservedFiles.push(path);
  result.warnings.push(`Orphan retirement preserved ${path}: ${reason}`);
}

/** Record a failed check of a leftover as kept; a missing file (ENOENT) is not recorded. */
function keepOrphanAfterError(result: UpdateResult, path: string, err: unknown): void {
  if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
  keepOrphan(result, path, errorMessage(err, 'unreadable ownership or file'));
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

/**
 * Decide whether one leftover can be retired, or keep it and record why. Retirement requires: no
 * template counterpart, a regular non-symlink file at exactly that location in the project, not
 * preserved, an old lock entry with a valid sha256, disk hash == old lock hash, and disk hash ==
 * a shipped version. Returns the candidate when every condition holds, else null. Nothing is
 * moved here: see {@link moveOrphanToBackup}.
 */
async function retireOrphanFile(
  entry: RetiredTemplatePathEntry,
  componentRoot: string,
  options: UpdateOptions,
  lockfile: Lockfile | null,
  result: UpdateResult,
  preservedReason: string | null
): Promise<OrphanCandidate | null> {
  const { path } = entry;
  try {
    // Still shipped: not an orphan (the generator excludes these; this guards a stale list).
    if (await templatePathExists(path)) return null;
    if (preservedReason === EXPLICITLY_PRESERVED) {
      // A deliberate keep, decided before the location check: a preserved path that is (or sits
      // under) a symlink is kept quietly too. It is never moved; a missing one is not recorded.
      if (await pathExists(join(options.targetDir, path))) {
        keepOrphan(result, path, preservedReason, 'preserve-settings');
      }
      return null;
    }
    await validateOwnedTarget(options.targetDir, path, true);
    if (preservedReason) throw new Error(preservedReason);
    assertUnnamed(result.hookRetirement?.inUse[path]);
    const lockEntry = ownedLockEntry(lockfile, path);
    if (!lockEntry) {
      throw new Error('missing or invalid old ownership');
    }
    const diskHash = await computeFileHash(join(options.targetDir, path));
    if (diskHash !== lockEntry.templateHash) throw new Error('user-modified file');
    if (!entry.sha256.includes(diskHash)) {
      throw new Error('content does not match any shipped version');
    }
    return { path, componentRoot, diskHash };
  } catch (err) {
    keepOrphanAfterError(result, path, err);
    return null;
  }
}

/** The folder inside a backup that receives retired leftovers (#1938). */
const RETIRED_BACKUP_SUBDIR = 'retired';

/** Prefix of the backup folders of `update`. */
const BACKUP_PREFIX = '.omcustom-backup-';

/** What one run writes with, shared by all its steps, so that it has one backup folder. */
interface RunWriter {
  guard: ReplaceGuard;
  /** The lockfile the run started with, which proves what holds no edits */
  lockfile: Lockfile | null;
  /** Protected files whose origin the lockfile does not know */
  unknownRules: Set<string>;
  /** Settings and other merged files that this run changed (dry run: would), besides the guard's */
  touched: Set<string>;
}

const runWriters = new WeakMap<UpdateResult, RunWriter>();

/**
 * This run's writer. Its backup folder (not created before something goes into it) is `retired/`
 * inside this run's `--backup` copy when there is one, else inside a new
 * `<targetDir>/.omcustom-backup-<timestamp>`.
 */
function writerOf(targetDir: string, result: UpdateResult): RunWriter {
  const existing = runWriters.get(result);
  if (existing) return existing;
  const backup = new RunBackup(
    targetDir,
    BACKUP_PREFIX,
    RETIRED_BACKUP_SUBDIR,
    result.backedUpPaths[0]
  );
  const writer: RunWriter = {
    lockfile: null,
    unknownRules: new Set(),
    touched: new Set(),
    guard: new ReplaceGuard(targetDir, backup, {
      writesToo: isShippedPath,
      isShipped: (path, bytes) => provesShipped(writer.lockfile, path, bytes),
      preview: result.dryRun === true,
      linkAdvice:
        'Replace the link with a folder, or add it to preserveFiles in .omcustomrc.json to keep it as it is',
    }),
  };
  runWriters.set(result, writer);
  return writer;
}

const planRetiredBackup = (targetDir: string, result: UpdateResult): RunBackup =>
  writerOf(targetDir, result).guard.backup;

/** Whether the run changed anything in the project; on a dry run, whether it would. */
function changedAnything(result: UpdateResult): boolean {
  const writer = runWriters.get(result);
  const removed = [
    result.removedDeprecatedFiles,
    result.rtkRetirement?.wouldRemove ?? [],
    result.orphanRetirement?.wouldRemove ?? [],
  ];
  return (
    (writer !== undefined && writer.guard.changed.size + writer.touched.size > 0) ||
    removed.some((paths) => paths.length > 0)
  );
}

/** Report what was replaced: rules of unknown origin in `protectedFiles`, the rest on its own. */
function reportReplacedFiles(result: UpdateResult): void {
  const writer = runWriters.get(result);
  const replaced = writer?.guard.replaced;
  if (writer && writer.touched.size > 0) result.mergedFiles = [...writer.touched].sort();
  if (!writer || !replaced) return;
  if (replaced.files.length > 0 && !result.dryRun) result.retiredBackupDir = replaced.folder;
  const isRule = ({ path }: { path: string }): boolean => writer.unknownRules.has(path);
  const rules = replaced.files.filter(isRule).map(({ path }) => path);
  if (rules.length > 0) {
    result.protectedFiles = { keptEdited: [], ...result.protectedFiles, backedUp: rules };
  }
  const files = replaced.files.filter((file) => !isRule(file));
  if (files.length > 0 || replaced.links.length > 0) result.replacedFiles = { ...replaced, files };
}

export { retiredBackupPath };

/**
 * Whether something (a file, a directory or a symlink, even a dangling one) exists at `path`.
 * Only ENOENT and ENOTDIR mean "absent"; any other lstat error (EIO, EACCES, ...) leaves the
 * state unknown and is rethrown, so it is never read as "the file is gone" (#1944).
 */
async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw err;
  }
}

/** `pathExists` for decisions that must not guess: a failed lstat is 'unknown'. */
async function presenceOf(path: string): Promise<'present' | 'absent' | 'unknown'> {
  try {
    return (await pathExists(path)) ? 'present' : 'absent';
  } catch {
    return 'unknown';
  }
}

/** Remove a copy that must not stay in the backup; a failure leaves it there. */
async function removeBackupCopy(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    // The copy stays; the original is intact either way.
  }
}

/** The place of `path` in the backup, with its folders; nothing may exist there yet. */
async function prepareBackupDestination(backup: RunBackup, path: string): Promise<string> {
  const destination = await backup.place(path);
  if (await pathExists(destination)) {
    throw new Error('a file already exists at the backup location');
  }
  return destination;
}

/** The original changed after it was copied (#1938 L3); the move was undone. */
class SourceChangedError extends Error {
  constructor() {
    super('user-modified file');
    this.name = 'SourceChangedError';
  }
}

/**
 * Error codes of `link` that mean "no hard link here, copy instead": another file system (EXDEV),
 * a file system without hard links or a policy that forbids them (EPERM, ENOTSUP, EOPNOTSUPP,
 * ENOSYS), a file at its link limit (EMLINK). Any other code is a real failure.
 */
const LINK_UNSUPPORTED_CODES: ReadonlySet<string> = new Set([
  'EXDEV',
  'EPERM',
  'ENOTSUP',
  'EOPNOTSUPP',
  'ENOSYS',
  'EMLINK',
]);

/**
 * Put a second name or a copy of `source` at `destination` without ever overwriting: `link` fails
 * with EEXIST when something is there, and so does the COPYFILE_EXCL copy used when hard links are
 * not available. Returns whether a hard link (the same file, not a copy) was made.
 */
async function placeInBackup(source: string, destination: string): Promise<boolean> {
  try {
    await link(source, destination);
    return true;
  } catch (err) {
    if (!LINK_UNSUPPORTED_CODES.has((err as NodeJS.ErrnoException).code ?? '')) throw err;
  }
  try {
    await copyFile(source, destination, fsConstants.COPYFILE_EXCL);
  } catch (err) {
    // EEXIST: something appeared at the destination meanwhile; it is not ours to remove.
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') await removeBackupCopy(destination);
    throw err;
  }
  return false;
}

/**
 * Move `source` to `destination` (#1938, #1944). A hard link (or, where links are unsupported, an
 * exclusive copy) is made first, so an existing destination is never overwritten, even by a
 * process that created it a moment ago. The new name must have `expectedHash`, the original is
 * hashed again (a user edit made after that throws a {@link SourceChangedError}), then the original
 * is unlinked. Throws when the file was not moved; the original is then still in place, and a
 * copy or link of ours is removed again. Once the copy is verified, an original that is gone
 * afterwards (whatever the unlink reported) means the copy is the backup: the move counts as done
 * and the copy is kept. When the state of the original cannot be read (not ENOENT/ENOTDIR), the
 * move is treated as failed, the original is kept and a verified copy is left in the backup.
 */
async function moveFile(source: string, destination: string, expectedHash: string): Promise<void> {
  const linked = await placeInBackup(source, destination);
  let copyVerified = false;
  try {
    if ((await computeFileHash(destination)) !== expectedHash) {
      // A hard link shares the original's bytes: a mismatch means the original changed.
      throw linked
        ? new SourceChangedError()
        : new Error('the backup copy does not match the original');
    }
    copyVerified = true;
    if ((await computeFileHash(source)) !== expectedHash) throw new SourceChangedError();
    await unlink(source);
  } catch (err) {
    const original = await presenceOf(source);
    if (copyVerified && original === 'absent') return;
    // Unknown state of a verified copy: keep it rather than risk losing the only copy.
    if (!copyVerified || original === 'present') await removeBackupCopy(destination);
    throw err;
  }
}

/**
 * Whether a move that reported an error happened anyway (#1938 L2): the original is gone and the
 * destination holds the expected content.
 */
async function movedDespiteError(
  source: string,
  destination: string,
  expectedHash: string
): Promise<boolean> {
  if ((await presenceOf(source)) !== 'absent') return false;
  try {
    return (await computeFileHash(destination)) === expectedHash;
  } catch {
    return false;
  }
}

/**
 * Move one file of the project into this run's backup (#1938): create its folders there (never
 * through a symlink), then {@link moveFile}. Throws when the file was not moved. Records the
 * run's backup folder in `result.retiredBackupDir` once the file is in it.
 */
async function moveIntoBackup(
  targetDir: string,
  backup: RunBackup,
  result: UpdateResult,
  path: string,
  expectedHash: string
): Promise<string> {
  const source = join(targetDir, path);
  const destination = await prepareBackupDestination(backup, path);
  try {
    await moveFile(source, destination, expectedHash);
  } catch (err) {
    if (!(await movedDespiteError(source, destination, expectedHash))) throw err;
  }
  result.retiredBackupDir = backup.dir;
  return destination;
}

/**
 * Record a leftover whose move failed: remove the empty directories this run created in the
 * backup, then keep the file with a warning (its ownership is carried, so the next update tries
 * again), unless it disappeared meanwhile. Returns false (not moved).
 */
async function keepAfterFailedMove(
  backup: RunBackup,
  result: UpdateResult,
  path: string,
  source: string,
  err: unknown
): Promise<false> {
  await backup.removeEmpty();
  // The file disappeared meanwhile: neither moved nor kept, like a missing file. An unreadable
  // state is not "disappeared": the file is kept.
  if ((await presenceOf(source)) === 'absent') return false;
  if (err instanceof SourceChangedError) keepOrphan(result, path, err.message);
  else keepUnmovedOrphan(result, path, err);
  return false;
}

function keepUnmovedOrphan(result: UpdateResult, path: string, err: unknown): void {
  const reason = `not moved to the backup: ${errorMessage(err, String(err))}`;
  markRepairFailed(result, path, reason);
  if (result.dryRun) result.preservedFiles.push(path);
  else keepOrphan(result, path, reason);
}

/**
 * Move a confirmed candidate into the backup (#1938). The location and the hash are checked again
 * first: the confirmation may have waited on the user, and a file changed meanwhile is kept. A
 * failed move keeps the file with a warning (see {@link keepAfterFailedMove}); a move that
 * reported an error but happened is recorded as moved. Returns whether it was moved.
 */
async function moveOrphanToBackup(
  candidate: OrphanCandidate,
  options: UpdateOptions,
  backup: RunBackup,
  result: UpdateResult
): Promise<boolean> {
  const { path } = candidate;
  const source = join(options.targetDir, path);
  try {
    await validateOwnedTarget(options.targetDir, path, true);
    if ((await computeFileHash(source)) !== candidate.diskHash) {
      throw new Error('user-modified file');
    }
  } catch (err) {
    keepOrphanAfterError(result, path, err);
    return false;
  }
  let destination: string;
  try {
    destination = await moveIntoBackup(options.targetDir, backup, result, path, candidate.diskHash);
  } catch (err) {
    return keepAfterFailedMove(backup, result, path, source, err);
  }
  getOrphanRetirement(result).removed.push(path);
  result.removedDeprecatedFiles.push(path);
  info('update.retired_file_moved_to_backup', { path, backup: destination });
  await removeEmptyParentDirectories(options.targetDir, path, candidate.componentRoot);
  return true;
}

/** `confirmOrphanRemoval` answered false. */
const DECLINED_BY_USER = 'declined by user';

/**
 * Ask `options.confirmOrphanRemoval` (when given) about the sorted candidate paths. Returns null
 * when the move may proceed, else the reason to keep them all.
 */
async function orphanRemovalDeclineReason(
  options: UpdateOptions,
  paths: readonly string[],
  context: OrphanRemovalContext
): Promise<string | null> {
  const confirm = options.confirmOrphanRemoval;
  if (!confirm) return null;
  try {
    return (await confirm(paths, context)) ? null : DECLINED_BY_USER;
  } catch (err) {
    return `confirmation failed: ${errorMessage(err, String(err))}`;
  }
}

/** The old lock entry for `path` when it carries a valid sha256 ownership hash, else null. */
function ownedLockEntry(lockfile: Lockfile | null, path: string): LockfileEntry | null {
  const entry = lockfile && Object.hasOwn(lockfile.files, path) ? lockfile.files[path] : null;
  if (
    typeof entry !== 'object' ||
    entry === null ||
    typeof entry.templateHash !== 'string' ||
    !SHA256_HEX.test(entry.templateHash)
  ) {
    return null;
  }
  return entry;
}

const SHA256_HEX = /^[a-f0-9]{64}$/;

/**
 * Load the retired template list (#1935). An unreadable or invalid list returns null with a
 * warning: orphan retirement is then skipped, and ownership is carried forward without it (see
 * {@link collectCarriedOwnership}).
 */
async function loadRetiredList(result: UpdateResult): Promise<RetiredTemplatePathEntry[] | null> {
  try {
    return await loadRetiredTemplatePaths();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    result.warnings.push(
      `Orphan retirement skipped: cannot read retired template paths: ${message}`
    );
    return null;
  }
}

/**
 * Check every in-scope leftover (see {@link retireOrphanTemplateFiles}) and return the ones that
 * pass every retirement condition; the others are kept and recorded.
 */
async function collectOrphanCandidates(
  options: UpdateOptions,
  entries: readonly RetiredTemplatePathEntry[],
  lockfile: Lockfile | null,
  result: UpdateResult,
  config: OmccConfig,
  customizations: DeletionCustomizations
): Promise<OrphanCandidate[]> {
  const candidates: OrphanCandidate[] = [];
  for (const entry of entries) {
    const componentRoot = RTK_RETIRED_PATHS.has(entry.path)
      ? null
      : orphanComponentRoot(resolveLockfileComponent(entry.path), options);
    // On a dry run it is still there, though the real run has moved it already
    if (componentRoot === null || result.removedDeprecatedFiles.includes(entry.path)) continue;
    const candidate = await retireOrphanFile(
      entry,
      componentRoot,
      options,
      lockfile,
      result,
      deletionPreservedReason(entry.path, config, customizations)
    );
    if (candidate) candidates.push(candidate);
  }
  return candidates;
}

/**
 * The root below which emptied directories of a leftover in `component` are removed, or null when
 * this update does not cover the component. A retired component (#1960: `.claude/ontology`) is
 * covered by full updates only, with the layout root as its root, so its own emptied directory
 * goes too.
 */
function orphanComponentRoot(component: string, options: UpdateOptions): string | null {
  if (isRetiredLockfileComponent(component)) {
    return isFullUpdate(options) ? getProviderLayout().rootDir : null;
  }
  if (!isUpdateComponent(component)) return null;
  return isFullUpdate(options) || options.components?.includes(component)
    ? getComponentPath(component)
    : null;
}

/**
 * Move the confirmed candidates into `backup` and record `backupDir` when at least one was moved.
 * Each failed move removes the empty directories this run created (see `RetiredBackup.created`),
 * so when none was moved no backup directory of this run is left.
 */
async function moveConfirmedOrphans(
  candidates: readonly OrphanCandidate[],
  options: UpdateOptions,
  backup: RunBackup,
  result: UpdateResult
): Promise<void> {
  let moved = 0;
  for (const candidate of candidates) {
    if (await moveOrphanToBackup(candidate, options, backup, result)) moved++;
  }
  // A failed move has already removed the empty directories this run created for it.
  if (moved > 0) getOrphanRetirement(result).backupDir = backup.dir;
}

/**
 * Retire leftovers that oh-my-customcode no longer ships (#1935), scoped like the RTK flow:
 * every component on a full update, otherwise only the selected components. RTK paths are
 * excluded here. `entries` is the loaded retired list; null (unreadable list) skips the step.
 *
 * Every leftover is checked first; the files that pass are listed in `wouldRemove` on a dry run
 * (nothing is created), otherwise confirmed once through `options.confirmOrphanRemoval` (#1941)
 * and then moved into this run's backup (#1938, see {@link planRetiredBackup}). When the
 * confirmation declines or fails they are all kept; their lock entries stay carriable, so the
 * next update asks again.
 */
async function retireOrphanTemplateFiles(
  options: UpdateOptions,
  entries: readonly RetiredTemplatePathEntry[] | null,
  lockfile: Lockfile | null,
  result: UpdateResult,
  config: OmccConfig,
  customizations: DeletionCustomizations
): Promise<void> {
  if (entries === null) return;

  const retirement = getOrphanRetirement(result);
  const candidates = await collectOrphanCandidates(
    options,
    entries,
    lockfile,
    result,
    config,
    customizations
  );
  if (candidates.length === 0) return;

  if (options.dryRun) {
    for (const { path } of candidates) {
      try {
        await assertMovable(options.targetDir, path);
        retirement.wouldRemove.push(path);
      } catch (err) {
        keepUnmovedOrphan(result, path, err);
      }
    }
    return;
  }
  const paths = candidates.map((candidate) => candidate.path).sort();
  const backup = planRetiredBackup(options.targetDir, result);
  const declineReason = await orphanRemovalDeclineReason(options, paths, { backupDir: backup.dir });
  if (declineReason !== null) {
    const keptBy = declineReason === DECLINED_BY_USER ? 'declined' : undefined;
    for (const path of paths) keepOrphan(result, path, declineReason, keptBy);
    return;
  }
  await moveConfirmedOrphans(candidates, options, backup, result);
}

/**
 * Write the original bytes of `path` into this run's backup (`.mcp.json` ->
 * `<backup>/retired/mcp.json`, see {@link retiredBackupPath}) without overwriting anything, and
 * verify the copy. It is a copy, never a hard link: the original is written in place afterwards.
 * The copy is created with the permission bits `mode` of the file (narrowed by the umask, never wider)
 * and then set to exactly those bits, so a 0600 `.mcp.json` (it may hold other servers' tokens)
 * never has a wider backup. A failure removes what this run created there and throws.
 */
async function backupFileCopy(
  targetDir: string,
  result: UpdateResult,
  path: string,
  original: Buffer,
  mode: number
): Promise<McpConfigBackup> {
  const backup = planRetiredBackup(targetDir, result);
  const destination = await backup.save(path, original, mode);
  return { path: destination, discard: () => backup.discard(destination) };
}

/** Which kind of {@link deletionPreservedReason} keeps `.mcp.json`, for its own status line. */
function mcpConfigPreservedBy(preservedReason: string | null): McpConfigPreservedBy | null {
  if (preservedReason === null) return null;
  return preservedReason === UNREADABLE_MANIFEST ? 'unreadable-manifest' : 'preserve-settings';
}

/**
 * Full updates only (#1960): remove init's `ontology-rag` server from `.mcp.json` (see
 * {@link retireOntologyRagMcpServer}; preserve settings keep it, a dry run only reports), and note
 * a `.claude/ontology` that is left after a non-dry run and an ontology-rag install in `.venv`.
 * Runs after the orphan retirement, which moved the unmodified shipped `.claude/ontology` files.
 */
async function retireOntologyRag(
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig,
  customizations: DeletionCustomizations
): Promise<void> {
  if (!isFullUpdate(options)) return;
  const retirement: NonNullable<UpdateResult['ontologyRagRetirement']> = {};
  const preservedReason = deletionPreservedReason(MCP_CONFIG_FILE, config, customizations);
  const mcpServer = await retireOntologyRagMcpServer(options.targetDir, {
    dryRun: options.dryRun === true,
    preservedBy: mcpConfigPreservedBy(preservedReason),
    backup: (original, mode) =>
      backupFileCopy(options.targetDir, result, MCP_CONFIG_FILE, original, mode),
  });
  if (mcpServer !== null) {
    retirement.mcpServer = mcpServer;
    if (mcpServer.status === 'failed') {
      markRepairFailed(result, MCP_CONFIG_FILE, mcpServer.detail);
    }
    if (mcpServer.status === 'removed' || mcpServer.status === 'would-remove') {
      writerOf(options.targetDir, result).touched.add(MCP_CONFIG_FILE);
    }
    if (mcpServer.status === 'removed') {
      result.retiredBackupDir = planRetiredBackup(options.targetDir, result).dir;
    }
  }
  const ontologyDir = join(options.targetDir, getProviderLayout().rootDir, 'ontology');
  if (!options.dryRun && (await presenceOf(ontologyDir)) === 'present') {
    retirement.ontologyDirLeft = true;
  }
  if (await hasOntologyRagInVenv(options.targetDir)) retirement.venvHasOntologyRag = true;
  if (Object.keys(retirement).length > 0) result.ontologyRagRetirement = retirement;
}

/** Ownership carried into the regenerated lock, and the leftover paths that were evaluated. */
interface CarriedOwnership {
  /**
   * Entries to keep for paths the old lock owned (see `LockfileWriteOptions.carriedEntries`):
   * the old ownership hash (equal to the disk hash), the disk size and the path's component.
   */
  entries: Record<string, LockfileEntry>;
  /** Whether every entry is known to be content we shipped, not an edit an old lockfile recorded */
  areShipped: boolean;
  /** Paths with an old lock entry that were evaluated, carried or not. */
  evaluated: string[];
}

/**
 * The old lock entry for a leftover, as it should be carried, or null when it must not be:
 * requires a regular file at exactly that location, disk hash == old hash, and (when `shipped`
 * is given) disk hash == a shipped version. The caller has already excluded shipped and RTK
 * paths and entries without a valid ownership hash.
 */
async function carriableEntry(
  targetDir: string,
  path: string,
  oldEntry: LockfileEntry,
  shipped: readonly string[] | null
): Promise<LockfileEntry | null> {
  try {
    await validateOwnedTarget(targetDir, path, true);
    const fullPath = join(targetDir, path);
    const diskHash = await computeFileHash(fullPath);
    if (diskHash !== oldEntry.templateHash) return null;
    if (shipped !== null && !shipped.includes(diskHash)) return null;
    const { size } = await lstat(fullPath);
    return { templateHash: diskHash, size, component: resolveLockfileComponent(path) };
  } catch (err) {
    // Missing (ENOENT/ENOTDIR), not a regular file or escaping (no errno code): not provably
    // owned any more. Any other errno (EIO, ...) leaves the state unknown: keep the old entry.
    const code = (err as NodeJS.ErrnoException).code;
    if (code === undefined || code === 'ENOENT' || code === 'ENOTDIR') return null;
    return oldEntry;
  }
}

/**
 * Old lock entries of leftovers to carry into the regenerated lock, so ownership survives a
 * partial update, a kept leftover or a list that fails to load. Never adds a path the old lock
 * does not have, and never deletes anything. RTK paths are not carried: update deletes them.
 *
 * With the retired list (`entries` non-empty): candidates are the listed paths, and the disk
 * hash must also be one of the listed shipped hashes. Without it (`entries` null — unreadable —
 * or empty, as for a missing list file): candidates are the old lock paths inside a lockfile
 * component that have no template counterpart, without the shipped-hash check, and a warning
 * names how many were carried. That fallback can keep entries the list would not (an unmodified
 * custom file that a legacy lock recorded), which is safe: carrying only keeps a lock entry,
 * and deletion still requires the list. The next update with the list drops them again.
 */
async function collectCarriedOwnership(
  targetDir: string,
  lockfile: Lockfile | null,
  entries: readonly RetiredTemplatePathEntry[] | null,
  result: UpdateResult
): Promise<CarriedOwnership> {
  const carried: CarriedOwnership = { entries: {}, areShipped: true, evaluated: [] };
  if (lockfile === null) return carried;

  const withList = entries !== null && entries.length > 0;
  const candidates: Array<[string, readonly string[] | null]> = withList
    ? entries.map((entry) => [entry.path, entry.sha256])
    : Object.keys(lockfile.files)
        .filter((path) => isRetirablePath(path))
        .map((path) => [path, null]);

  for (const [path, shipped] of candidates) {
    const oldEntry = ownedLockEntry(lockfile, path);
    if (!oldEntry || RTK_RETIRED_PATHS.has(path) || (await templatePathExists(path))) continue;
    carried.evaluated.push(path);
    const entry = await carriableEntry(targetDir, path, oldEntry, shipped);
    if (!entry) continue;
    carried.entries[path] = entry;
    carried.areShipped &&=
      isTrustedLockfile(lockfile) || shipped?.includes(entry.templateHash) === true;
  }

  const count = Object.keys(carried.entries).length;
  if (!withList && count > 0) {
    result.warnings.push(
      `Lockfile ownership of ${count} file(s) without a template counterpart was carried forward without the retired template list; they are not moved to a backup until the list is available`
    );
  }
  return carried;
}

/**
 * `update()` found no component updates (#1935 follow-up): still retire owned leftovers, so a
 * version bumped by an earlier partial update does not strand them. The lock is not regenerated
 * (that would record user-modified template files as unmodified); instead the evaluated leftover
 * entries that are no longer carriable — moved, modified, missing — and every RTK entry are
 * dropped from the old lock, and it is written only when something was dropped. The retired RTK
 * feature is deleted here too, so doctor's RTK hint holds on an up-to-date project. Dry-run
 * finds out the same and changes nothing; an unreadable list skips the orphans and leaves their ownership alone.
 */
async function retireOrphansWithoutUpdates(
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig,
  lockfile: Lockfile | null
): Promise<void> {
  const customizations = await loadDeletionCustomizations(options);
  // Same order as a full update: RTK (settings wiring, then files), then the orphans. An
  // unreadable retired list skips only the orphans.
  await retireRtkFiles(options, lockfile, result, config, customizations);
  const entries = await loadRetiredList(result);
  await retireOrphanTemplateFiles(options, entries, lockfile, result, config, customizations);
  await retireOntologyRag(options, result, config, customizations);
  if (lockfile === null) return;

  const dropped = await droppedLockEntries(options.targetDir, lockfile, entries, result);
  // Still on disk on a dry run
  for (const path of result.orphanRetirement?.wouldRemove ?? []) dropped.add(path);
  if (dropped.size === 0) return;

  const files = Object.fromEntries(
    Object.entries(lockfile.files).filter(([path]) => !dropped.has(path))
  );
  try {
    const next: Lockfile = {
      lockfileVersion: LOCKFILE_VERSION,
      generatorVersion: lockfile.generatorVersion,
      generatedAt: new Date().toISOString(),
      templateVersion: lockfile.templateVersion,
      ...(lockfile.recordsShipped === true ? { recordsShipped: true } : {}),
      ...(lockfile.installedAt === undefined
        ? {}
        : {
            version: lockfile.version,
            installedAt: lockfile.installedAt,
            updatedAt: new Date().toISOString(),
          }),
      files,
    };
    await writeLockfile(options.targetDir, next, writerOf(options.targetDir, result).guard);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    markRepairFailed(result, LOCKFILE_NAME, message, `Lockfile update failed: ${message}`);
    if (!options.dryRun) warn('update.lockfile_failed', { error: message });
  }
}

/**
 * The entries that leave the old lock on a run without component updates. RTK entries always do
 * (ownership no longer matters); orphan ownership is settled only when the retired list loaded.
 */
async function droppedLockEntries(
  targetDir: string,
  lockfile: Lockfile,
  entries: readonly RetiredTemplatePathEntry[] | null,
  result: UpdateResult
): Promise<Set<string>> {
  const carried =
    entries === null
      ? { entries: {}, evaluated: [] }
      : await collectCarriedOwnership(targetDir, lockfile, entries, result);
  return new Set([
    ...carried.evaluated.filter((path) => !(path in carried.entries)),
    ...Object.keys(lockfile.files).filter(isRtkLockKey),
  ]);
}

/** Say why nothing may be written here; an unreadable config throws its own error. */
function recordNoWrite(
  result: UpdateResult,
  targetDir: string,
  installation: Installation,
  action: Exclude<WriteAction, 'write'>,
  cliVersion: string
): void {
  if (action === 'not-installed') {
    result.success = true;
    result.notInstalled = true;
  } else if (action === 'refuse-newer') {
    result.downgradeBlocked = true;
    result.error = downgradeMessage(installation, cliVersion);
  } else if (installation.kind === 'unknown') {
    if (installation.file === 'config') throw installation.error;
    if (installation.file === 'version') {
      result.configError = true;
      result.error = unusableVersionMessage(targetDir);
    } else {
      result.error = unusableLockfileMessage(targetDir, installation.reason);
    }
  }
}

/** Record why `update` stopped. */
function recordFailure(result: UpdateResult, err: unknown): void {
  const message = err instanceof Error ? err.message : String(err);
  result.error = message;
  if (err instanceof ConfigError) result.configError = true;
  error('update.failed', { error: message });
}

/** Create initial update result */
function createUpdateResult(options: UpdateOptions): UpdateResult {
  return {
    ...(options.dryRun ? { dryRun: true } : {}),
    ...(isFullUpdate(options) ? {} : { partial: true as const }),
    success: false,
    updatedComponents: [],
    skippedComponents: [],
    preservedFiles: [],
    backedUpPaths: [],
    previousVersion: '',
    newVersion: '',
    warnings: [],
    syncedRootFiles: [],
    removedDeprecatedFiles: [],
    namespaceSynced: [],
  };
}

/** Make the `--backup` copy, or on a dry run find out that it could not be made: throws then. */
async function makeRequestedBackup(options: UpdateOptions, result: UpdateResult): Promise<void> {
  if (!options.backup) return;
  if (options.dryRun) {
    await assertFolderWritable(options.targetDir);
    for (const name of await listBackupItems(options.targetDir)) {
      await assertCopyable(join(options.targetDir, name));
    }
    return;
  }
  const backupPath = await backupInstallation(options.targetDir);
  result.backedUpPaths.push(backupPath);
  info('update.backup_created', { path: backupPath });
}

/** Throws when a file, or a folder with everything in it, cannot be read. Links are copied as such. */
async function assertCopyable(path: string): Promise<void> {
  const isDirectory = (await stat(path)).isDirectory();
  await access(path, isDirectory ? fsConstants.R_OK | fsConstants.X_OK : fsConstants.R_OK);
  if (!isDirectory) return;
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (!entry.isSymbolicLink()) await assertCopyable(join(path, entry.name));
  }
}

/**
 * The rules index plan of an update (#1992), registered only after the rules component and its
 * namespace sync succeeded, and carried out before the lockfile is regenerated.
 */
const plannedRulesIndexUpdates = new WeakMap<UpdateResult, RulesIndexPlan>();

/** Report a repair whose write failed, or on a dry run would fail; the next run finds it again. */
function markRepairFailed(
  result: UpdateResult,
  target: string,
  reason: string,
  /** What the real run says besides; a dry run only predicts */
  warning?: string
): void {
  if (result.dryRun) {
    markWouldFail(result, `${target}: ${reason}`);
    return;
  }
  result.failedRepairs = [...(result.failedRepairs ?? []), `${target}: ${reason}`];
  if (warning !== undefined) result.warnings.push(warning);
}

const countFailures = (result: UpdateResult): number =>
  (result.failedRepairs?.length ?? 0) + (result.wouldFail?.length ?? 0);

/** Report what a dry run found that the real run could not write. */
function markWouldFail(result: UpdateResult, reason: string): void {
  result.wouldFail = [...(result.wouldFail ?? []), reason];
}

/** Report a component as failed, or on a dry run as one that would fail; drop its version record. */
function markComponentFailed(
  result: UpdateResult,
  config: OmccConfig,
  component: UpdateComponent,
  reason: string
): void {
  if (result.dryRun) {
    markWouldFail(result, `${component}: ${reason}`);
    result.wouldFailComponents = [...(result.wouldFailComponents ?? []), component];
  } else {
    result.warnings.push(`Failed to update ${component}: ${reason}`);
    result.failedComponents = [...(result.failedComponents ?? []), component];
  }
  const { [component]: _failed, ...records } = config.componentVersions ?? {};
  config.componentVersions = records;
}

/**
 * Process a single component update. The version is recorded in `config` only when it succeeds; a
 * failure drops an earlier record (#2127). A dry run takes the same steps with a guard that writes
 * nothing, so it names what the update would keep and replace.
 */
async function processComponentUpdate(
  targetDir: string,
  component: UpdateComponent,
  upToDate: ReadonlyMap<UpdateComponent, ComponentState>,
  customizations: CustomizationManifest | null,
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig,
  lockfile: Lockfile | null
): Promise<void> {
  if (upToDate.has(component)) {
    result.skippedComponents.push(component);
    return;
  }

  if (options.dryRun) debug('update.dry_run', { component });
  try {
    const { preserved, rulesIndexPlan } = await updateComponent(
      targetDir,
      component,
      customizations,
      options,
      config,
      lockfile,
      result
    );
    reportKeptPaths(result, preserved);

    if (options.hard) {
      const synced = await applyNamespaceSync(
        targetDir,
        component,
        lockfile,
        overwriteGuard(config, customizations, options),
        writerOf(targetDir, result).guard
      );
      result.namespaceSynced.push(...synced);
    }

    // `--force` also goes through components that turn out to need nothing
    const { changed } = writerOf(targetDir, result).guard;
    const isUpdated =
      !(options.force || options.forceOverwriteAll) ||
      config.componentVersions?.[component] !== result.newVersion ||
      rulesIndexPlan?.action === 'replace' ||
      [...changed].some((path) => path.startsWith(`${getComponentPath(component)}/`));
    (isUpdated ? result.updatedComponents : result.skippedComponents).push(component);
    config.componentVersions = { ...config.componentVersions, [component]: result.newVersion };

    // Last statement of the try: a failed copy or namespace sync leaves no plan to carry out
    if (rulesIndexPlan !== null) plannedRulesIndexUpdates.set(result, rulesIndexPlan);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    result.skippedComponents.push(component);
    markComponentFailed(result, config, component, message);
  }
}

/** Carry out the plan for the rules index, or on a dry run find out what it would do. */
function commitIndexPlan(
  options: UpdateOptions,
  result: UpdateResult,
  plan: RulesIndexPlan
): Promise<RulesIndexCommitOutcome> {
  const { guard } = writerOf(options.targetDir, result);
  return commitRulesIndexPlan(
    plan,
    result.warnings,
    (path, original, mode) => guard.saveFor(path, original, mode),
    { preview: options.dryRun }
  );
}

/** Update all components */
async function updateAllComponents(
  targetDir: string,
  components: UpdateComponent[],
  upToDate: ReadonlyMap<UpdateComponent, ComponentState>,
  customizations: CustomizationManifest | null,
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig,
  lockfile: Lockfile | null
): Promise<void> {
  for (const component of components) {
    await processComponentUpdate(
      targetDir,
      component,
      upToDate,
      customizations,
      options,
      result,
      config,
      lockfile
    );
  }
}

/**
 * Get entry template name based on language
 */
function getEntryTemplateName(language: 'en' | 'ko'): string {
  const layout = getProviderLayout();
  const baseName = layout.entryFile.replace('.md', '');
  return language === 'ko' ? `${baseName}.md.ko` : `${baseName}.md.en`;
}

/**
 * Resolve manifest customizations based on options
 */
async function resolveManifestCustomizations(
  options: UpdateOptions,
  targetDir: string
): Promise<CustomizationManifest | null> {
  // When forceOverwriteAll is true, skip ALL preservation mechanisms
  if (options.forceOverwriteAll) {
    return null;
  }

  // When preserveCustomizations is false, skip manifest-based preservation
  if (options.preserveCustomizations === false) {
    return null;
  }

  // Load customization manifest
  return loadCustomizationManifest(targetDir);
}

/**
 * Resolve config preserve files based on options
 */
function resolveConfigPreserveFiles(options: UpdateOptions, config: OmccConfig): string[] {
  // When forceOverwriteAll is true, skip config-based preservation
  if (options.forceOverwriteAll) {
    return [];
  }

  const preserveFiles = config.preserveFiles || [];

  // Paths are already validated by the config loader
  const validatedPaths: string[] = [];
  for (const filePath of preserveFiles) {
    validatedPaths.push(filePath);
  }

  return validatedPaths;
}

/**
 * Resolve customizations from manifest and config
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Security validation adds necessary complexity
export function resolveCustomizations(
  customizations: CustomizationManifest | null,
  configPreserveFiles: string[],
  targetDir: string
): CustomizationManifest | null {
  // Validate manifest preserveFiles (any list can be missing from a hand-written manifest)
  const validatedManifestFiles: string[] = [];
  const manifestPreserveFiles = manifestPaths(customizations?.preserveFiles);
  if (manifestPreserveFiles.length > 0) {
    for (const filePath of manifestPreserveFiles) {
      const validation = validatePreserveFilePath(filePath, targetDir);
      if (validation.valid) {
        validatedManifestFiles.push(filePath);
      } else {
        warn('preserve_files.invalid_path', {
          path: filePath,
          reason: validation.reason ?? 'Invalid path',
          source: 'manifest',
        });
      }
    }
  }

  // No preserve files from either source after validation
  if (validatedManifestFiles.length === 0 && configPreserveFiles.length === 0) {
    const listed = [
      ...manifestPaths(customizations?.modifiedFiles),
      ...manifestPaths(customizations?.customComponents),
    ];
    return listed.length > 0 ? customizations : null;
  }

  // Merge both sources
  if (validatedManifestFiles.length > 0 && configPreserveFiles.length > 0) {
    const merged = customizations || {
      modifiedFiles: [],
      preserveFiles: [],
      customComponents: [],
      lastUpdated: new Date().toISOString(),
    };
    merged.preserveFiles = [...new Set([...validatedManifestFiles, ...configPreserveFiles])];
    return merged;
  }

  // Only config has preserve files
  if (configPreserveFiles.length > 0) {
    return {
      modifiedFiles: customizations?.modifiedFiles || [],
      preserveFiles: configPreserveFiles,
      customComponents: customizations?.customComponents || [],
      lastUpdated: new Date().toISOString(),
    };
  }

  // Only manifest has preserve files.
  // customizations is guaranteed non-null here: validatedManifestFiles.length > 0
  // only when customizations was truthy in the population loop above.
  // biome-ignore lint/style/noNonNullAssertion: logically guaranteed non-null (see comment)
  customizations!.preserveFiles = validatedManifestFiles;
  return customizations;
}

/**
 * The entry document update writes, or null (with a warning) when its template is missing.
 * `skillCount` replaces the number of skill directories on disk, for a preview before the copy.
 */
async function renderEntryDoc(
  targetDir: string,
  config: OmccConfig,
  skillCount?: number
): Promise<string | null> {
  const templateName = getEntryTemplateName(config.language);
  const templatePath = resolveTemplatePath(templateName);

  if (!(await fileExists(templatePath))) {
    warn('update.entry_template_not_found', { template: templateName });
    return null;
  }

  // Render the git workflow placeholder exactly as init does (#1991), then state the deployed
  // skill count instead of the shipped one (#1937), in init's order.
  return withDeployedSkillCount(
    injectGitWorkflowSection(await readTextFile(templatePath), targetDir, config.language),
    skillCount ??
      (await countSkillDirectories(join(targetDir, getProviderLayout().rootDir, 'skills')))
  );
}

/** The shipped text between the markers of the existing document, whose other sections stay. */
function mergeWithEntryDoc(existing: string, template: string, { dryRun }: UpdateOptions): string {
  const { content, managedSections, customSections, warnings } = mergeEntryDoc(existing, template);
  debug('update.entry_doc_merged', {
    path: getProviderLayout().entryFile,
    managed: String(managedSections),
    custom: String(customSections),
  });
  for (const warning of dryRun ? [] : warnings) warn('update.entry_merge_warning', { warning });
  return content;
}

/**
 * Update entry document with merge support. One that cannot be read or written is a failed repair.
 * `skillCount`: see {@link renderEntryDoc}, for a dry run.
 */
async function updateEntryDoc(
  targetDir: string,
  config: OmccConfig,
  options: UpdateOptions,
  result: UpdateResult,
  skillCount?: number
): Promise<void> {
  const layout = getProviderLayout();
  const entryPath = join(targetDir, layout.entryFile);
  const templateContent = await renderEntryDoc(targetDir, config, skillCount);
  if (templateContent === null) return;

  const { guard, lockfile } = writerOf(targetDir, result);
  const exists = await fileExists(entryPath);
  let existing: string | null = null;
  // Inside the markers, so the next update merges (#1991). --force replaces the document, and it
  // is saved like any other file
  let content = wrapInManagedMarkers(templateContent);
  try {
    if (exists) existing = await readTextFile(entryPath);
    const isMerged = existing !== null && !options.force;
    if (existing !== null && isMerged) {
      content = mergeWithEntryDoc(existing, templateContent, options);
    }
    // Without records nothing says that the text between the markers is ours to replace
    const isOurs =
      lockfile !== null ||
      parseEntryDoc(existing ?? '').sections.every((s) => s.type !== 'managed');
    await guard.writeText(entryPath, content, { merged: isMerged && isOurs });
  } catch (err) {
    markRootWriteFailed(result, layout.entryFile, err);
    return;
  }
  // With the content it already had, nothing was written
  if (options.dryRun || existing === content) return;
  if (!exists) info('update.entry_doc_created', { path: layout.entryFile });
  else if (options.force) info('update.entry_doc_force_updated', { path: layout.entryFile });
}

/** settings.local.json when its statusLine lacks refreshInterval, else null. */
async function readStatusLineToBackfill(
  settingsPath: string,
  options: UpdateOptions
): Promise<{ settings: Record<string, unknown>; statusLine: Record<string, unknown> } | null> {
  if (!(await fileExists(settingsPath))) return null;
  try {
    const settings = await readJsonFile<Record<string, unknown>>(settingsPath);
    if (!settings.statusLine) return null;
    const statusLine = settings.statusLine as Record<string, unknown>;
    return statusLine.refreshInterval === undefined ? { settings, statusLine } : null;
  } catch {
    // Non-blocking: parse failure should not abort the update
    if (!options.dryRun) warn('update.settings_local_backfill_failed', { path: settingsPath });
    return null;
  }
}

/** Write a settings file; a dry run only finds out whether it could. Throws when it cannot. */
async function writeSettings(
  targetDir: string,
  options: UpdateOptions,
  result: UpdateResult,
  settingsPath: string,
  content: string
): Promise<void> {
  if (await writeProjectFile(targetDir, settingsPath, content, { preview: options.dryRun })) {
    writerOf(targetDir, result).touched.add(relative(targetDir, settingsPath));
  }
}

function statusLineSettingsPath(targetDir: string): string {
  return join(targetDir, getProviderLayout().rootDir, 'settings.local.json');
}

/**
 * Backfill refreshInterval into an existing statusLine config that lacks it.
 * This fixes installations created before refreshInterval was introduced.
 */
async function backfillStatusLineRefreshInterval(
  targetDir: string,
  options: UpdateOptions,
  result: UpdateResult
): Promise<void> {
  const settingsPath = statusLineSettingsPath(targetDir);
  const pending = await readStatusLineToBackfill(settingsPath, options);
  if (pending === null) return;

  try {
    pending.statusLine.refreshInterval = 10;
    const content = JSON.stringify(pending.settings, null, 2);
    await writeSettings(targetDir, options, result, settingsPath, content);
    debug('update.settings_local_refreshInterval_backfilled', {});
  } catch (err) {
    // Non-blocking: a write failure should not abort the update
    const target = `${getProviderLayout().rootDir}/settings.local.json (statusLine refreshInterval)`;
    markRepairFailed(result, target, errorMessage(err, String(err)));
    if (!options.dryRun) warn('update.settings_local_backfill_failed', { path: settingsPath });
  }
}

/**
 * Rewrite cwd-relative omcustom hook commands in settings.local.json to the
 * CLAUDE_PROJECT_DIR-anchored form (#1767).
 *
 * Retire exact RTK commands, then apply the existing command rewrite without regenerating
 * unrelated hook groups. The file is written only when a command changed. The file's
 * trailing-newline convention and leading UTF-8 BOM (if any) are preserved.
 */
async function migrateHookCommandsInSettingsLocal(
  targetDir: string,
  options: UpdateOptions,
  result: UpdateResult,
  rewriteCommands = true
): Promise<void> {
  const contents: SettingsContent[] = [];
  const unregistered: HookLabel[] = [];
  for (const [file, name] of [
    ['shared', 'settings.json'],
    ['local', 'settings.local.json'],
  ] as const) {
    contents.push(
      await migrateRtkSettingsFile(targetDir, options, result, name, rewriteCommands, (event) =>
        unregistered.push({ file, event, label: RTK_SCRIPT })
      )
    );
  }
  const inUse = findScriptsInUse(contents, [RTK_SCRIPT]);
  rtkSettingsHandled.set(result, { unregistered, contents, inUse });
}

/**
 * Report hooks that still mention rtk-intercept.sh after the strip, naming event, matcher and the
 * script path only (never the full command, which can hold inline secrets). Hooks running the
 * project script inside a longer command keep it there and are warned about every run; a
 * script of that name elsewhere is not deleted, so it is only mentioned on the run that changed
 * the file.
 */
function warnAboutKeptRtkHooks(
  result: UpdateResult,
  path: string,
  mentions: ReturnType<typeof findRtkInterceptMentions>,
  changedFile: boolean
): void {
  const label = (m: (typeof mentions)[number]) => `${m.event}[${m.matcher}] ${m.script}`;
  const failing = mentions.filter((m) => m.projectScript);
  const elsewhere = mentions.filter((m) => !m.projectScript);
  const retirement = getRtkRetirement(result);
  if (failing.length > 0) {
    retirement.settingsConflicts.push(path);
    result.warnings.push(
      `RTK retirement kept ${failing.length} hook(s) in ${path} that run the project script rtk-intercept.sh inside a longer command (${failing.map(label).join(', ')}); the script stays as long as they do — edit them yourself`
    );
  }
  if (elsewhere.length > 0 && changedFile) {
    result.warnings.push(
      `RTK retirement kept ${elsewhere.length} hook(s) in ${path} that use an rtk-intercept.sh at another path (${elsewhere.map(label).join(', ')}); that script is not deleted`
    );
  }
}

/**
 * A settings file as an object, and its leading UTF-8 BOM: one makes JSON.parse throw, so it is
 * stripped for parsing and restored on write.
 */
function parseSettingsText(raw: string): { bom: string; current: Record<string, unknown> } {
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const parsed = parseJson(bom ? raw.slice(bom.length) : raw);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('unknown settings shape');
  }
  return { bom, current: parsed as Record<string, unknown> };
}

/**
 * Re-anchor the commands of one settings file, and take the RTK hook out. Returns what is known about
 * the file afterwards.
 */
async function migrateRtkSettingsFile(
  targetDir: string,
  options: UpdateOptions,
  result: UpdateResult,
  name: string,
  rewriteCommands: boolean,
  /** Told the event of each hook that was taken out */
  onRemoved: (event: string) => void
): Promise<SettingsContent> {
  const layout = getProviderLayout();
  const path = `${layout.rootDir}/${name}`;
  const settingsPath = join(targetDir, path);
  const retirement = getRtkRetirement(result);
  let writing = false;
  let content: SettingsContent = { path, text: null };
  try {
    const raw = await readTextFile(settingsPath);
    content = { path, text: raw };
    const { bom, current } = parseSettingsText(raw);
    content = { path, settings: current };
    const projectDirs = await projectDirsOf(targetDir);
    const removedFrom: string[] = [];
    const hooks = stripRtkInterceptHooks(current.hooks, projectDirs, (event) =>
      removedFrom.push(event)
    );
    const retired = hooks !== current.hooks;
    const input = retired ? { ...current, hooks } : current;
    const { settings, rewritten } =
      name === 'settings.local.json' && rewriteCommands
        ? migrateHookCommands(input)
        : { settings: input, rewritten: 0 };
    warnAboutKeptRtkHooks(
      result,
      path,
      findRtkInterceptMentions(settings.hooks, projectDirs),
      retired
    );
    if (!retired && rewritten === 0) return content;

    const trailingNewline = raw.endsWith('\n') ? '\n' : '';
    writing = true;
    const text = `${bom}${JSON.stringify(settings, null, 2)}${trailingNewline}`;
    await writeSettings(targetDir, options, result, settingsPath, text);
    content = { path, settings };
    removedFrom.forEach(onRemoved);
    if (options.dryRun) {
      retirement.wouldChangeSettings.push(path);
      return content;
    }
    retirement.settingsChanged.push(path);
    info('update.hook_commands_migrated', { count: String(rewritten) });
  } catch (err) {
    if (!writing && (err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { path, settings: {} };
    }
    getRtkRetirement(result).settingsConflicts.push(path);
    const warning = `RTK retirement could not safely migrate ${path}`;
    // Only a failed write is a failed repair; a file that cannot be parsed is reported as before
    if (writing) markRepairFailed(result, path, errorMessage(err, String(err)), warning);
    else result.warnings.push(warning);
    // Non-blocking: a parse, read or write failure should not abort the update
    if (!options.dryRun) warn('update.hook_commands_migration_failed', { path: settingsPath });
  }
  return content;
}

const HOOKS_JSON_FILE = '.claude/hooks/hooks.json';

/** The `hooks` of the settings files that can be used. */
const hooksByFile = (contents: readonly SettingsContent[]): Map<string, unknown> =>
  new Map(
    contents.flatMap((file) =>
      'settings' in file ? [[file.path, (file.settings as { hooks?: unknown }).hooks]] : []
    )
  );

/**
 * Bring the hook registrations in line with hooks.json (#2117), on full updates and
 * hooks-component updates. Runs after the RTK strip and the command re-anchoring, and before any
 * retired file is moved: `inUse` then says which scripts must stay. `isCopied` is for a dry run, see
 * {@link dryRunCopies}.
 */
async function registerHooksAfterUpdate(
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig,
  isCopied?: (path: string) => boolean
): Promise<void> {
  if (!componentsToUpdate(options).includes('hooks')) return;
  const settings = await hookOptionsOf(options, config);
  const rtk = rtkSettingsHandled.get(result) ?? { unregistered: [], contents: [] };
  const outcome = await registerMissingHooks(options.targetDir, {
    dryRun: options.dryRun,
    isCopied,
    previewedHooks: options.dryRun ? hooksByFile(rtk.contents) : undefined,
    ...settings,
  });
  const { replaced, kept, inUse, problem, registered, changedFiles } = outcome;
  const unregistered = [...rtk.unregistered, ...outcome.unregistered];
  // A hook added just now can call the RTK script as well
  rtkSettingsHandled.set(result, { ...rtk, inUse });
  result.warnings.push(...outcome.warnings);
  result.hookRetirement = { unregistered, replaced, kept, inUse: Object.fromEntries(inUse) };
  for (const path of changedFiles) writerOf(options.targetDir, result).touched.add(path);
  if (outcome.declaredRetired > 0) {
    result.warnings.push(
      `${HOOKS_JSON_FILE} still declares ${outcome.declaredRetired} hook(s) that oh-my-customcode no longer ships. They do not run: Claude Code does not load hooks.json, and omcustom does not register them. Remove the entries from the file`
    );
  }
  if (problem !== undefined) {
    const warning = `Hook registrations could not be updated: ${problem}. Fix the file and run 'omcustom update' again`;
    result.hookRegistration = { registered: 0, wouldRegister: 0, problem: warning };
    markRepairFailed(result, 'hook registration', problem, warning);
    return;
  }
  if (!settings.register) return;
  result.hookRegistration = {
    registered: options.dryRun ? 0 : registered,
    wouldRegister: options.dryRun ? registered : 0,
  };
}

/** Tells which files of the hooks component the real run would copy; undefined when it copies none. */
function dryRunCopies(
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig,
  customizations: CustomizationManifest | null
): ((path: string) => boolean) | undefined {
  if (!options.dryRun || !result.updatedComponents.includes('hooks')) return undefined;
  const isKept = overwriteGuard(config, customizations, options);
  return (path) => !isKept(path);
}

/** The success line of an update; none with a failure, which the CLI summary names. */
function logUpdateSuccess(result: UpdateResult): void {
  if (result.dryRun || result.failedComponents || result.failedRepairs) return;
  if (result.previousVersion !== result.newVersion) {
    success('update.success', { from: result.previousVersion, to: result.newVersion });
  } else if (result.updatedComponents.length > 0) {
    success('update.components_synced', {
      version: result.newVersion,
      components: result.updatedComponents.join(', '),
    });
  }
}

/** The entry doc on a full update, unless the user's settings keep it. */
async function updateOrKeepEntryDoc(
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig,
  customizations: CustomizationManifest | null
): Promise<void> {
  const { targetDir, dryRun } = options;
  const { entryFile } = getProviderLayout();
  const isKept = overwriteGuard(config, customizations, options);
  if (!isKept(entryFile)) {
    // The skills of the real run are not on disk yet on a dry run
    const skillCount = dryRun ? await expectedSkillCount(targetDir, isKept) : undefined;
    await updateEntryDoc(targetDir, config, options, result, skillCount);
  } else if (await fileExists(join(targetDir, entryFile))) {
    reportKeptPaths(result, [entryFile]);
  }
}

/** The rows of the rule index in the entry doc by rule ID. */
function ruleIndexRows(content: string): Map<string, string> {
  const rows = new Map<string, string>();
  for (const line of content.split('\n')) {
    const id = /^\|\s*(R\d{3})\s*\|/.exec(line.trim())?.[1];
    if (id !== undefined) rows.set(id, line.trim());
  }
  return rows;
}

/** See {@link UpdateResult.outdatedRuleIndex}: only when this run left the entry doc alone. */
async function findOutdatedRuleIndex(
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig,
  customizations: CustomizationManifest | null
): Promise<void> {
  const { targetDir } = options;
  const { entryFile } = getProviderLayout();
  const preserved = overwriteGuard(config, customizations, options)(entryFile);
  if (isFullUpdate(options) && !preserved) return;
  const rulesDir = `${getComponentPath('rules')}/`;
  const { changed } = writerOf(targetDir, result).guard;
  if (![...changed].some((path) => path.startsWith(rulesDir) && path.endsWith('.md'))) return;

  const template = resolveTemplatePath(getEntryTemplateName(config.language));
  const shipped = ruleIndexRows(await readTextFile(template).catch(() => ''));
  const current = ruleIndexRows(await readTextFile(join(targetDir, entryFile)).catch(() => ''));
  const rules = [...shipped].filter(([id, row]) => current.get(id) !== row).map(([id]) => id);
  if (rules.length > 0) result.outdatedRuleIndex = { rules, preserved, template };
}

/**
 * Handle full-update-only post-processing steps and log success
 */
async function runFullUpdatePostProcessing(
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig,
  customizations: CustomizationManifest | null
): Promise<void> {
  const fullUpdate = isFullUpdate(options);

  if (fullUpdate) {
    const { synced, preserved } = await syncRootLevelFiles(
      options.targetDir,
      overwriteGuard(config, customizations, options),
      result
    );
    result.syncedRootFiles = synced;
    reportKeptPaths(result, preserved);

    const removed = await removeDeprecatedFiles(options.targetDir, options, result, config);
    result.removedDeprecatedFiles = removed;

    await updateOrKeepEntryDoc(options, result, config, customizations);
    await backfillStatusLineRefreshInterval(options.targetDir, options, result);
  }

  // The hooks component copies a new-form hooks.json, but CC reads the installed
  // settings.local.json, so migrate it on full updates and hooks-component updates (#1767).
  if (fullUpdate || options.components?.includes('hooks')) {
    await migrateHookCommandsInSettingsLocal(options.targetDir, options, result);
    const isCopied = dryRunCopies(options, result, config, customizations);
    await registerHooksAfterUpdate(options, result, config, isCopied);
  }
}

/**
 * Record the run in the config: written last, after the index and the lockfile, so that an
 * interrupted run records nothing (#2127). A run that changed nothing, as a second `--force`, leaves
 * the config alone too; `previous` is what it recorded before ({@link recordOf}).
 */
async function recordRun(
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig,
  previous: string
): Promise<void> {
  config.version = result.newVersion;
  const isUnchanged = !changedAnything(result) && recordOf(config) === previous;
  if (isUnchanged && countFailures(result) === 0) result.unchanged = true;
  if (!options.dryRun && !isUnchanged) {
    config.lastUpdated = new Date().toISOString();
    await saveConfig(options.targetDir, config);
  }
  result.success = true;
  logUpdateSuccess(result);
}

/** What the config says about the installed versions. */
const recordOf = ({ version, configVersion, componentVersions = {} }: OmccConfig): string =>
  JSON.stringify([version, configVersion, Object.entries(componentVersions).sort()]);

/**
 * Update the project registry with the new version after a successful update.
 * Non-blocking — registry update is informational only.
 */
async function updateProjectRegistry(
  targetDir: string,
  newVersion: string,
  { onlyIfChanged = false }: { onlyIfChanged?: boolean } = {}
): Promise<void> {
  try {
    const { readRegistry, registerProject } = await import('./registry.js');
    if (onlyIfChanged) {
      const entry = (await readRegistry()).projects[resolve(targetDir)];
      if (entry?.version === newVersion) return;
    }
    await registerProject(targetDir, newVersion);
  } catch {
    // Registry update is informational only — never block the update result
  }
}

/**
 * Regenerate and log the lockfile result after a successful update.
 * Extracted to reduce cognitive complexity of update().
 */
async function regenerateLockfile(
  options: UpdateOptions,
  result: UpdateResult,
  retiredPaths: readonly string[],
  carried: CarriedOwnership,
  previousLockfile: Lockfile | null,
  rulesIndex?: Buffer
): Promise<void> {
  const lockfileResult = await generateAndWriteLockfileForDir(options.targetDir, {
    // On a dry run its guard writes nothing
    guard: writerOf(options.targetDir, result).guard,
    retiredPaths,
    carriedEntries: carried.entries,
    carriedAreShipped: carried.areShipped,
    shippedBaseline: previousLockfile,
    rulesIndex,
  });
  if (lockfileResult.warning) {
    const { warning } = lockfileResult;
    markRepairFailed(result, LOCKFILE_NAME, warning, warning);
    if (!options.dryRun) warn('update.lockfile_failed', { error: warning });
  } else {
    debug('update.lockfile_regenerated', {
      files: String(lockfileResult.fileCount),
    });
  }
}

/**
 * After the component updates: move retired RTK files and leftovers that are no longer
 * shipped into this run's backup (#1935, #1938, #1939), then regenerate the lockfile (#316), keeping
 * ownership of leftovers that were not moved so a later update can still move them. Both honour
 * every preservation source, even with forceOverwriteAll (overwrite ≠ delete or move).
 */
async function retireLeftoversAndRegenerateLockfile(
  options: UpdateOptions,
  lockfile: Lockfile | null,
  result: UpdateResult,
  config: OmccConfig
): Promise<void> {
  const deletionCustomizations = await loadDeletionCustomizations(options);
  const retiredPaths = await retireRtkFiles(
    options,
    lockfile,
    result,
    config,
    deletionCustomizations
  );
  const retiredList = await loadRetiredList(result);
  await retireOrphanTemplateFiles(
    options,
    retiredList,
    lockfile,
    result,
    config,
    deletionCustomizations
  );
  await retireOntologyRag(options, result, config, deletionCustomizations);
  // Before the lockfile is regenerated, which records the bytes the merge made (#1992)
  const rulesIndexPlan = plannedRulesIndexUpdates.get(result);
  let rulesIndex: Buffer | undefined;
  if (rulesIndexPlan !== undefined) {
    const outcome = await commitIndexPlan(options, result, rulesIndexPlan);
    if (outcome !== 'kept' && 'content' in rulesIndexPlan) rulesIndex = rulesIndexPlan.content;
    // The merge has a writer of its own, which the guard does not see
    const indexPath = `${getComponentPath('rules')}/${RULES_INDEX_FILE}`;
    if (outcome === 'replaced') writerOf(options.targetDir, result).guard.changed.add(indexPath);
    if (rulesIndexPlan.action === 'replace' && outcome === 'kept') {
      markComponentFailed(result, config, 'rules', 'the rules index was not written');
    }
  }
  // Lockfile ownership carried forward; unrelated to the rules index entries carried above
  const carried = await collectCarriedOwnership(options.targetDir, lockfile, retiredList, result);
  await regenerateLockfile(options, result, retiredPaths, carried, lockfile, rulesIndex);
}

/**
 * Guard against updating the oh-my-customcode source project itself.
 * Returns true if the update should be skipped.
 */
async function shouldSkipSelfUpdate(targetDir: string, result: UpdateResult): Promise<boolean> {
  if (!(await isSourceProject(targetDir))) return false;
  warn('update.self_update_skipped');
  result.success = true;
  result.skippedSource = true;
  result.warnings.push('Skipped: source project cannot update itself');
  return true;
}

/** Whether the folder is the oh-my-customcode source project. Throws for a broken package.json. */
export async function isSourceProject(targetDir: string): Promise<boolean> {
  const packagePath = join(targetDir, 'package.json');
  if (!(await fileExists(packagePath))) return false;
  return (await readJsonFile<{ name?: string }>(packagePath)).name === 'oh-my-customcode';
}

/**
 * Check if Codex CLI is installed after an update and install it if missing
 */
function checkAndInstallCodexAfterUpdate(): void {
  if (!isCodexInstalled()) {
    warn('update.codex_missing');
    console.log(i18n.t('cli.update.codexMissing'));
    const codexInstalled = installCodex();
    if (codexInstalled) {
      console.log(i18n.t('cli.update.codexInstalled'));
    }
  }
}

/**
 * Update oh-my-customcode installation
 */
export async function update(options: UpdateOptions): Promise<UpdateResult> {
  const result = createUpdateResult(options);
  await runUpdate(options, result);
  // Also after a failure: the user has to know where the previous versions are
  const hasBackup = runWriters.get(result)?.guard.replaced !== undefined;
  if (!result.success && hasBackup) await ignoreBackups(options, result);
  reportReplacedFiles(result);
  return result;
}

/** Keep the backup folders out of git; on a dry run also the one that the real run would make. */
async function ignoreBackups(options: UpdateOptions, result: UpdateResult): Promise<void> {
  const { targetDir, dryRun } = options;
  const { guard, touched } = writerOf(targetDir, result);
  const isMade =
    options.backup ||
    guard.replaced?.files.length ||
    result.removedDeprecatedFiles.length ||
    result.orphanRetirement?.wouldRemove.length ||
    result.ontologyRagRetirement?.mcpServer?.status === 'would-remove';
  const isChanged = await ensureBackupGitignore(targetDir, {
    dryRun,
    ...(dryRun && isMade ? { upcoming: basename(guard.backup.root) } : {}),
    ...(dryRun
      ? {
          onFailure: (reason: string): void => {
            result.warnings.push(
              `.gitignore could not be updated for the backup folder: ${reason}`
            );
          },
        }
      : {}),
  });
  if (isChanged) touched.add('.gitignore');
}

/** The steps after every write to the installation itself; see {@link recordRun} for `previous`. */
async function finishRun(
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig,
  previous: string
): Promise<void> {
  // After every backup of this run (the --backup copy and the retired-file backup) exists
  await ignoreBackups(options, result);
  await recordRun(options, result, config, previous);
  if (options.dryRun) return;

  checkAndInstallCodexAfterUpdate();

  // Update project registry with the recorded version (non-blocking)
  const onlyIfChanged = result.unchanged === true;
  await updateProjectRegistry(options.targetDir, config.version, { onlyIfChanged });
}

/**
 * Whether a step without which nothing is written fails: the check of the config, or the `--backup`
 * copy. The real run stops with that error; a dry run says so, and lists nothing that would not
 * happen.
 */
async function isBlocked(
  options: UpdateOptions,
  result: UpdateResult,
  target: string,
  step: () => Promise<void>
): Promise<boolean> {
  try {
    await step();
    return false;
  } catch (err) {
    result.rewrittenRootFiles = undefined;
    if (!options.dryRun) throw err;
    markWouldFail(result, `${target}: ${errorMessage(err, String(err))}`);
    result.success = true;
    return true;
  }
}

/** See {@link isBlocked}: the run writes the config at its end, so find out now that it cannot. */
const isBlockedByConfig = (options: UpdateOptions, result: UpdateResult): Promise<boolean> =>
  isBlocked(options, result, relative(options.targetDir, getConfigPath(options.targetDir)), () =>
    assertConfigWritable(options.targetDir)
  );

const isBlockedByBackup = (options: UpdateOptions, result: UpdateResult): Promise<boolean> =>
  isBlocked(options, result, '--backup', () => makeRequestedBackup(options, result));

/** The update itself; every outcome, also a failure, goes into `result`. */
async function runUpdate(options: UpdateOptions, result: UpdateResult): Promise<void> {
  try {
    info('update.start', { targetDir: options.targetDir });

    // Throws for a config file that cannot be used, before any write
    const { config, migrated } = await readConfig(options.targetDir);
    result.previousVersion = config.version;
    const recorded = recordOf(config);

    // What the folder is decides whether anything may be written; --force and --dry-run too
    // (#579, #2127)
    const cliVersion = packageJson.version as string;
    const entry = options.batch ? 'batch' : 'update';
    const assessment = await assessWrite(options.targetDir, entry, cliVersion);
    const { installation, action, decision: versionDecision } = assessment;
    if (action !== 'write') {
      recordNoWrite(result, options.targetDir, installation, action, cliVersion);
      return;
    }

    if (await shouldSkipSelfUpdate(options.targetDir, result)) {
      return;
    }

    const updateCheck = await checkForUpdates(options.targetDir);
    // Recheck the selected template version before backups or update writes.
    if (versionDecision === 'correction' && updateCheck.latestVersion !== cliVersion) {
      result.success = false;
      result.error = `Version correction prevented: CLI is v${cliVersion} but templates are v${updateCheck.latestVersion}. Reinstall the CLI: npm install -g oh-my-customcode@latest`;
      return;
    }
    result.newVersion = updateCheck.latestVersion;

    // Load preservation config from BOTH sources
    const manifestCustomizations = await resolveManifestCustomizations(options, options.targetDir);
    const configPreserveFiles = resolveConfigPreserveFiles(options, config);
    const customizations = resolveCustomizations(
      manifestCustomizations,
      configPreserveFiles,
      options.targetDir
    );

    // Read lockfile for smart protected file handling
    const lockfile = await readLockfile(options.targetDir);
    const lockfileAbsent = !(await fileExists(join(options.targetDir, LOCKFILE_NAME)));
    const context: UpdateContext = { config, customizations, lockfile, lockfileAbsent };
    const upToDate = await findUpToDateComponents(options, updateCheck, context);
    const components = componentsToUpdate(options);
    if (isFullUpdate(options)) {
      result.rewrittenRootFiles = await listRootDrift(options, context);
    }

    const hasWork = hasWorkToDo(options, result, upToDate);
    if ((hasWork || migrated) && (await isBlockedByConfig(options, result))) return;
    if (!hasWork) {
      await runWithoutCopies(options, result, context, upToDate, migrated);
      return;
    }

    if (await isBlockedByBackup(options, result)) return;
    writerOf(options.targetDir, result).lockfile = lockfile;

    // Update all components
    reportKeptFiles(result, upToDate.values());
    await updateAllComponents(
      options.targetDir,
      components,
      upToDate,
      customizations,
      options,
      result,
      config,
      lockfile
    );

    await runFullUpdatePostProcessing(options, result, config, customizations);
    await findOutdatedRuleIndex(options, result, config, customizations);

    await retireLeftoversAndRegenerateLockfile(options, lockfile, result, config);

    await finishRun(options, result, config, migrated ? '' : recorded);
  } catch (err) {
    recordFailure(result, err);
  }
}

/**
 * Check for available updates
 */
export async function checkForUpdates(targetDir: string): Promise<UpdateCheckResult> {
  const config = await loadConfig(targetDir);
  const currentVersion = config.version;

  // Get latest version from templates
  const latestVersion = await getLatestVersion();

  // Check each component for updates
  const updatableComponents: UpdateCheckResult['updatableComponents'] = [];

  for (const component of getAllUpdateComponents()) {
    const hasUpdate = await componentHasUpdate(targetDir, component, config);
    if (hasUpdate) {
      updatableComponents.push({
        name: component,
        currentVersion: config.componentVersions?.[component] || '0.0.0',
        latestVersion,
      });
    }
  }

  return {
    hasUpdates: updatableComponents.length > 0 || currentVersion !== latestVersion,
    currentVersion,
    latestVersion,
    updatableComponents,
    checkedAt: new Date().toISOString(),
  };
}

/**
 * Apply updates to specific files
 */
export async function applyUpdates(
  targetDir: string,
  updates: { path: string; content: string }[]
): Promise<void> {
  const guard = new ReplaceGuard(targetDir, new RunBackup(targetDir, BACKUP_PREFIX));
  for (const update of updates) {
    await guard.writeText(join(targetDir, update.path), update.content);
    debug('update.file_applied', { path: update.path });
  }
}

/**
 * Preserve user customizations during update
 */
export async function preserveCustomizations(
  targetDir: string,
  customizations: string[]
): Promise<Map<string, string>> {
  const preserved = new Map<string, string>();
  const fs = await import('node:fs/promises');

  for (const filePath of customizations) {
    const fullPath = join(targetDir, filePath);
    if (await fileExists(fullPath)) {
      const content = await fs.readFile(fullPath, 'utf-8');
      preserved.set(filePath, content);
    }
  }

  return preserved;
}

/**
 * Get all update components
 */
function getAllUpdateComponents(): UpdateComponent[] {
  return ['rules', 'agents', 'skills', 'guides', 'hooks', 'contexts'];
}

/**
 * Get the latest version from package templates
 */
async function getLatestVersion(): Promise<string> {
  const layout = getProviderLayout();
  const manifestPath = resolveTemplatePath(layout.manifestFile);
  if (await fileExists(manifestPath)) {
    const manifest = await readJsonFile<{ version: string }>(manifestPath);
    return manifest.version;
  }
  return '0.0.0';
}

/**
 * Check if a component has updates available
 */
async function componentHasUpdate(
  _targetDir: string,
  component: UpdateComponent,
  config: OmccConfig
): Promise<boolean> {
  const installedVersion = config.componentVersions?.[component];
  if (!installedVersion) {
    return true; // Not installed, so update available
  }

  // Simple version comparison (could be enhanced with semver)
  const latestVersion = await getLatestVersion();
  return installedVersion !== latestVersion;
}

/**
 * What the lockfile knows about a file that update is about to overwrite.
 *   - Target file missing, or same as the template → 'current': nothing to lose
 *   - Hash matches the lockfile                    → 'unmodified': the user did not edit it
 *   - Hash differs from the lockfile               → 'edited': the user edited it
 *   - No lockfile, no valid entry, or unreadable   → 'unknown': edited, or just an old release
 */
type FileOrigin = 'current' | 'unmodified' | 'edited' | 'unknown';

async function originOf(
  targetFilePath: string,
  templateFilePath: string,
  lockfileKey: string,
  lockfile: Lockfile | null
): Promise<FileOrigin> {
  if (!(await fileExists(targetFilePath))) return 'current';
  try {
    const currentHash = await computeFileHash(targetFilePath);
    if (currentHash === (await computeFileHash(templateFilePath))) return 'current';
    const recorded = ownedLockEntry(lockfile, lockfileKey);
    if (recorded === null) return 'unknown';
    return currentHash === recorded.templateHash ? 'unmodified' : 'edited';
  } catch {
    return 'unknown';
  }
}

/** The protected files of a component, relative to its root, by what update does with them. */
interface ProtectedPlan {
  /** Left alone: the lockfile says that the user edited them. */
  edited: string[];
  /** Of unknown origin: the copy saves them first. Keeping them would stop rule updates for good. */
  unknown: string[];
  update: string[];
}

/**
 * Decide about the protected files in a component's source directory (see {@link FileOrigin}).
 * Files `isKept` names are left out: they are kept anyway.
 */
async function planProtectedFiles(
  srcPath: string,
  componentPath: string,
  lockfile: Lockfile | null,
  targetDir: string,
  isKept: (path: string) => boolean
): Promise<ProtectedPlan> {
  const plan: ProtectedPlan = { edited: [], unknown: [], update: [] };
  for (const file of await findProtectedFilesInDir(srcPath, componentPath)) {
    // Lockfile keys use forward-slash paths like ".claude/rules/MUST-safety.md"
    const path = `${componentPath}/${file}`;
    if (isKept(path)) continue;
    const origin = await originOf(join(targetDir, path), join(srcPath, file), path, lockfile);
    if (origin === 'edited') plan.edited.push(file);
    else if (origin === 'unknown') plan.unknown.push(file);
    else plan.update.push(file);
  }
  return plan;
}

/**
 * Check if a directory entry's relative path matches a protected-file rule,
 * considering both the bare relative path and the component-prefixed path.
 */
function isEntryProtected(relPath: string, componentRelativePrefix: string): boolean {
  if (isProtectedFile(relPath)) {
    return true;
  }
  const componentPrefixed = componentRelativePrefix
    ? `${componentRelativePrefix}/${relPath}`
    : relPath;
  return isProtectedFile(componentPrefixed);
}

/**
 * Read directory entries, returning an empty array on error (e.g. directory not found).
 */
async function safeReaddir(dir: string): Promise<import('node:fs').Dirent[]> {
  try {
    return await readSortedDirectory(dir);
  } catch {
    return [];
  }
}

/**
 * Walk a component source directory and return paths (relative to the component root)
 * of any files that match the protected-file rules.
 */
async function findProtectedFilesInDir(
  dirPath: string,
  componentRelativePrefix: string
): Promise<string[]> {
  const path = await import('node:path');

  // Iterative BFS walk to avoid recursive async function complexity
  const protected_: string[] = [];
  const queue: Array<{ dir: string; relDir: string }> = [{ dir: dirPath, relDir: '' }];

  while (queue.length > 0) {
    // biome-ignore lint/style/noNonNullAssertion: queue.length > 0 guarantees shift() returns a value
    const { dir, relDir } = queue.shift()!;
    const entries = await safeReaddir(dir);

    for (const entry of entries) {
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        queue.push({ dir: fullPath, relDir: relPath });
      } else if (entry.isFile() && isEntryProtected(relPath, componentRelativePrefix)) {
        protected_.push(relPath);
      }
    }
  }

  return protected_;
}

/**
 * For the rules component, plan the rules index (#1992) when the copy would write
 * `<destPath>/index.yaml` (same matcher as the copy) and take index.yaml out of the copy; null
 * for other components and when the copy skips it anyway.
 */
async function planRulesIndexForCopy(
  component: UpdateComponent,
  paths: { srcPath: string; destPath: string; componentPath: string },
  lockfile: Lockfile | null,
  skipPaths: string[]
): Promise<RulesIndexPlan | null> {
  const { srcPath, destPath, componentPath } = paths;
  if (component !== 'rules') return null;
  if (shouldSkipPath(join(destPath, RULES_INDEX_FILE), destPath, skipPaths)) return null;
  const plan = await planRulesIndexUpdate({
    rulesDir: destPath,
    templateRulesDir: srcPath,
    componentPath,
    lockfile,
  });
  if (plan.action === 'copy') return null;
  skipPaths.push(RULES_INDEX_FILE);
  return plan;
}

/**
 * Protected framework/rule files must not be silently overwritten: log and record in
 * `result.protectedFiles` what happens to each. Returns the ones the copy has to skip.
 */
async function handleProtectedFiles(
  targetDir: string,
  component: UpdateComponent,
  options: UpdateOptions,
  lockfile: Lockfile | null,
  isKept: (path: string) => boolean,
  result: UpdateResult
): Promise<string[]> {
  const componentPath = getComponentPath(component);
  const srcPath = resolveTemplatePath(componentPath);
  // The log says what happens to each one; a dry run only fills the result
  const isLogged = !options.dryRun;
  if (options.forceOverwriteAll) {
    for (const file of isLogged ? await findProtectedFilesInDir(srcPath, componentPath) : []) {
      warn('update.protected_file_force_overwrite', { file, component });
    }
    return [];
  }

  const plan = await planProtectedFiles(srcPath, componentPath, lockfile, targetDir, isKept);
  if (isLogged) {
    for (const file of plan.edited) warn('update.protected_file_skipped', { file, component });
    for (const file of [...plan.update, ...plan.unknown]) {
      info('update.protected_file_updated', { file, component });
    }
  }
  if (plan.edited.length > 0) {
    result.protectedFiles ??= { keptEdited: [], backedUp: [] };
    result.protectedFiles.keptEdited.push(...plan.edited.map((f) => `${componentPath}/${f}`));
  }
  const { unknownRules } = writerOf(targetDir, result);
  for (const file of plan.unknown) unknownRules.add(`${componentPath}/${file}`);
  return plan.edited;
}

/** Files and symlinks below `dir`, relative to it with '/'; symlinked directories are not entered. */
async function listFilesBelow(dir: string): Promise<string[]> {
  const files: string[] = [];
  const queue = [''];
  for (let relDir = queue.shift(); relDir !== undefined; relDir = queue.shift()) {
    for (const entry of await safeReaddir(join(dir, relDir))) {
      const relPath = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) queue.push(relPath);
      else files.push(relPath);
    }
  }
  return files;
}

/**
 * What the copy has to skip to keep `file` (relative to the component root): the topmost kept
 * directory above it, so that nothing is created there either, else the file; null when the file
 * is not kept. '' stands for the whole component.
 */
function keptPrefix(
  componentPath: string,
  file: string,
  isKept: (path: string) => boolean
): string | null {
  if (!isKept(`${componentPath}/${file}`)) return null;
  const segments = file.split('/');
  const prefixes = segments.map((_, depth) => segments.slice(0, depth).join('/'));
  return (
    prefixes.find((prefix) => isKept(prefix ? `${componentPath}/${prefix}` : componentPath)) ?? file
  );
}

/**
 * The files on disk that this update leaves alone because of the user's settings: those the
 * settings name, and shipped files that a `customComponents` entry covers. A project's own
 * components are not listed; update never touches them.
 */
async function listPreservedFiles(
  targetDir: string,
  componentPath: string,
  templateFiles: ReadonlySet<string>,
  isKept: (path: string) => boolean,
  isNamedBySettings: (path: string) => boolean
): Promise<string[]> {
  const files = await listFilesBelow(join(targetDir, componentPath));
  return files
    .filter((file) => {
      const path = `${componentPath}/${file}`;
      return isNamedBySettings(path) || (templateFiles.has(file) && isKept(path));
    })
    .map((file) => `${componentPath}/${file}`);
}

/**
 * Update a single component. For the rules component, also returns the plan for index.yaml, which
 * the copy leaves alone (null when the copy writes or skips it as before).
 */
async function updateComponent(
  targetDir: string,
  component: UpdateComponent,
  customizations: CustomizationManifest | null,
  options: UpdateOptions,
  config: OmccConfig,
  lockfile: Lockfile | null,
  result: UpdateResult
): Promise<{ preserved: string[]; rulesIndexPlan: RulesIndexPlan | null }> {
  const componentPath = getComponentPath(component);
  const srcPath = resolveTemplatePath(componentPath);
  const destPath = join(targetDir, componentPath);
  const isKept = overwriteGuard(config, customizations, options);

  const protectedSkipPaths = await handleProtectedFiles(
    targetDir,
    component,
    options,
    lockfile,
    isKept,
    result
  );

  const templateFiles = await listFilesBelow(srcPath);
  const uniqueSkipPaths = [
    ...new Set([
      ...templateFiles.flatMap((file) => keptPrefix(componentPath, file, isKept) ?? []),
      ...protectedSkipPaths,
    ]),
  ];

  // Same scope rule as init: a package-scope skill the project does not have is not installed
  // (#1937).
  if (component === 'skills') {
    for (const name of await listSkippedPackageSkills(srcPath, destPath)) {
      uniqueSkipPaths.push(`${name}/`);
    }
  }

  // Read-only plan for index.yaml, before the copy (#1992)
  const rulesIndexPlan = await planRulesIndexForCopy(
    component,
    { srcPath, destPath, componentPath },
    lockfile,
    uniqueSkipPaths
  );

  const preserved = await listPreservedFiles(
    targetDir,
    componentPath,
    new Set(templateFiles),
    isKept,
    overwriteGuard({ ...config, customComponents: [] }, customizations, options)
  );
  preserved.push(...protectedSkipPaths.map((file) => `${componentPath}/${file}`));

  // Update component with skipPaths
  // '' is the whole component: kept, also when it is a link that leads out of the project
  if (!uniqueSkipPaths.includes('')) {
    await writerOf(targetDir, result).guard.copyTree(srcPath, destPath, {
      skipPaths: uniqueSkipPaths,
    });
  }

  debug('update.component_updated', {
    component,
    skippedPaths: String(uniqueSkipPaths.length),
    protectedSkipped: String(protectedSkipPaths.length),
  });
  return { preserved, rulesIndexPlan };
}

/** What updating a component would do, and what it would hold back. */
interface ComponentState {
  /** Whether the copy would change something */
  outdated: boolean;
  /** Project-relative files kept by the user's settings, or edited protected files */
  preserved: string[];
  /** The edited protected files among them */
  keptEdited: string[];
  /** Why the rules index cannot be merged (#1992), else null */
  warning: string | null;
}

/** The executable bits of a file mode; none on Windows, which has no such bits. */
function executableBits(mode: number): number {
  return process.platform === 'win32' ? 0 : mode & 0o111;
}

/**
 * The hash and size of `targetPath` when a new copy of `templatePath` would not change it: same
 * bytes and the same executable bits (`executable` adds to the template's). Null otherwise, also
 * when unreadable.
 */
async function installedCopy(
  templatePath: string,
  targetPath: string,
  executable?: number
): Promise<{ hash: string; size: number } | null> {
  try {
    const [shipped, installed] = await Promise.all([stat(templatePath), stat(targetPath)]);
    if (!installed.isFile() || installed.size !== shipped.size) return null;
    // The copy would not be executable for somebody who cannot read the file
    const copied = stricterMode(installed.mode, shipped.mode | (executable ?? 0));
    if (executableBits(installed.mode) !== executableBits(copied)) return null;
    const hash = await computeFileHash(templatePath);
    return (await computeFileHash(targetPath)) === hash ? { hash, size: installed.size } : null;
  } catch {
    return null;
  }
}

/** The preservation inputs of one update run. */
interface UpdateContext {
  config: OmccConfig;
  customizations: CustomizationManifest | null;
  lockfile: Lockfile | null;
  /** No lockfile file at all, as opposed to one that cannot be read */
  lockfileAbsent: boolean;
}

/** One template file of a component and its place in the project. */
interface ComponentFile {
  /** Relative to the component root */
  file: string;
  /** Relative to the project root (the lockfile key) */
  path: string;
  templatePath: string;
  targetPath: string;
}

/** Whether the lockfile records `path` with this content. */
function isRecorded(
  lockfile: Lockfile | null,
  path: string,
  { hash, size }: { hash: string; size: number }
): boolean {
  const entry = ownedLockEntry(lockfile, path);
  return (
    entry?.templateHash === hash &&
    entry.size === size &&
    entry.component === resolveLockfileComponent(path)
  );
}

/** Whether the lockfile records the file at `path` as it is on disk. */
async function isRecordedAsOnDisk(
  lockfile: Lockfile | null,
  path: string,
  targetPath: string
): Promise<boolean> {
  try {
    const [hash, { size }] = await Promise.all([computeFileHash(targetPath), stat(targetPath)]);
    return isRecorded(lockfile, path, { hash, size });
  } catch {
    return false;
  }
}

/**
 * What updating the rules index would do. It is merged, not copied (#1992), so the merge is asked;
 * an index it leaves alone still needs the right lockfile entry. Null when the copy treats the
 * index like any other file, or does not write it at all.
 */
async function inspectRulesIndex(
  options: UpdateOptions,
  component: UpdateComponent,
  copied: readonly string[],
  { lockfile, lockfileAbsent }: UpdateContext
): Promise<{ outdated: boolean; warning: string | null } | null> {
  if (component !== 'rules' || !copied.includes(RULES_INDEX_FILE)) return null;
  const componentPath = getComponentPath(component);
  const rulesDir = join(options.targetDir, componentPath);
  const plan = await planRulesIndexUpdate({
    rulesDir,
    templateRulesDir: resolveTemplatePath(componentPath),
    componentPath,
    lockfile,
  });
  if (plan.action === 'copy') return null;
  const path = `${componentPath}/${RULES_INDEX_FILE}`;
  const stale =
    plan.action === 'unchanged' &&
    !lockfileAbsent &&
    !(await isRecordedAsOnDisk(lockfile, path, join(rulesDir, RULES_INDEX_FILE)));
  return {
    outdated: plan.action === 'replace' || stale,
    warning: plan.action === 'keep' ? plan.warning : null,
  };
}

/**
 * What updating one file would do: nothing (`current`: same file, matching lockfile entry), nothing
 * because the user edited a protected file (`edited`), or something (`outdated`).
 */
async function inspectFile(
  { file, path, templatePath, targetPath }: ComponentFile,
  componentPath: string,
  { lockfile, lockfileAbsent }: UpdateContext,
  options: UpdateOptions
): Promise<'current' | 'edited' | 'outdated'> {
  const copy = await installedCopy(templatePath, targetPath);
  if (copy !== null) {
    // Without any lockfile there is no record to correct: judged on the file alone (#1935)
    if (lockfileAbsent || isRecorded(lockfile, path, copy)) return 'current';
    // What a link out of the project leads to is not recorded; with this content it stays
    const isRecordable =
      (await outsideFolderReason(options.targetDir, dirname(targetPath))) === null &&
      (!(await lstat(targetPath)).isSymbolicLink() ||
        (await outsideLinkReason(options.targetDir, targetPath)) === null);
    return isRecordable ? 'outdated' : 'current';
  }
  // A link to another shipped file: that one is written, this one is not
  const linkedPath = await linkedPathOf(options.targetDir, targetPath).catch(() => null);
  if (linkedPath !== null && (await isShippedPath(linkedPath))) return 'current';
  if (options.forceOverwriteAll || !isEntryProtected(file, componentPath)) return 'outdated';
  const origin = await originOf(targetPath, templatePath, path, lockfile);
  return origin === 'edited' ? 'edited' : 'outdated';
}

/**
 * What updating `component` would do (#2127), judged by content rather than by the recorded
 * version: it changes nothing when every file the copy would write is already there, with the same
 * bytes and mode and a matching lockfile entry. Kept files do not count. Writes nothing.
 */
async function inspectComponent(
  options: UpdateOptions,
  component: UpdateComponent,
  context: UpdateContext
): Promise<ComponentState> {
  const { config, customizations } = context;
  const componentPath = getComponentPath(component);
  const srcPath = resolveTemplatePath(componentPath);
  const destPath = join(options.targetDir, componentPath);
  const isKept = overwriteGuard(config, customizations, options);
  const templateFiles = await listFilesBelow(srcPath);
  // The files the copy would write: not kept, and not a package skill the project lacks (#1937)
  const skipped = component === 'skills' ? await listSkippedPackageSkills(srcPath, destPath) : [];
  const copied = templateFiles.filter(
    (file) =>
      !isKept(`${componentPath}/${file}`) && !skipped.some((name) => file.startsWith(`${name}/`))
  );
  const index = await inspectRulesIndex(options, component, copied, context);
  const keptEdited: string[] = [];
  let outdated = index?.outdated === true;

  for (const file of copied) {
    // The merge decides about the index; it is not compared like a copied file
    if (index !== null && file === RULES_INDEX_FILE) continue;
    const path = `${componentPath}/${file}`;
    const state = await inspectFile(
      { file, path, templatePath: join(srcPath, file), targetPath: join(options.targetDir, path) },
      componentPath,
      context,
      options
    );
    if (state === 'outdated') outdated = true;
    if (state === 'edited') keptEdited.push(path);
  }

  const preserved = await listPreservedFiles(
    options.targetDir,
    componentPath,
    new Set(templateFiles),
    isKept,
    overwriteGuard({ ...config, customComponents: [] }, customizations, options)
  );
  return {
    outdated,
    preserved: [...preserved, ...keptEdited],
    keptEdited,
    warning: index?.warning ?? null,
  };
}

/**
 * The selected components this run can skip: recorded at the current version and unchanged by a
 * copy. Empty with `--force` or `--force-overwrite-all`, which always process.
 */
async function findUpToDateComponents(
  options: UpdateOptions,
  updateCheck: UpdateCheckResult,
  context: UpdateContext
): Promise<Map<UpdateComponent, ComponentState>> {
  const upToDate = new Map<UpdateComponent, ComponentState>();
  if (options.force || options.forceOverwriteAll) return upToDate;
  const outdated = new Set(updateCheck.updatableComponents.map((c) => c.name));
  for (const component of componentsToUpdate(options)) {
    if (outdated.has(component)) continue;
    const state = await inspectComponent(options, component, context);
    if (!state.outdated) upToDate.set(component, state);
  }
  return upToDate;
}

/** List files a copy keeps: in `preservedFiles`, or on a dry run in `wouldPreserveFiles`. */
function reportKeptPaths(result: UpdateResult, paths: readonly string[]): void {
  if (!result.dryRun) result.preservedFiles.push(...paths);
  else if (paths.length > 0) {
    result.wouldPreserveFiles = [...(result.wouldPreserveFiles ?? []), ...paths];
  }
}

/** Report what components that are not copied keep, as an update of them would. */
function reportKeptFiles(result: UpdateResult, states: Iterable<ComponentState>): void {
  for (const { preserved, keptEdited, warning } of states) {
    reportKeptPaths(result, preserved);
    if (warning !== null) result.warnings.push(warning);
    if (keptEdited.length === 0) continue;
    result.protectedFiles ??= { keptEdited: [], backedUp: [] };
    result.protectedFiles.keptEdited.push(...keptEdited);
  }
}

/** The number of skill directories the project has after this full update. */
async function expectedSkillCount(
  targetDir: string,
  isKept: (path: string) => boolean
): Promise<number> {
  const componentPath = getComponentPath('skills');
  const srcPath = resolveTemplatePath(componentPath);
  const destPath = join(targetDir, componentPath);
  const skipped = await listSkippedPackageSkills(srcPath, destPath);
  let count = await countSkillDirectories(destPath);
  for (const entry of await readdir(srcPath, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    if (skipped.includes(entry.name) || isKept(`${componentPath}/${entry.name}`)) continue;
    if (!(await fileExists(join(destPath, entry.name)))) count++;
  }
  return count;
}

/** The root files and entry doc a full update would write because they differ (#2127). */
async function listRootDrift(
  options: UpdateOptions,
  { config, customizations }: UpdateContext
): Promise<string[]> {
  const isKept = overwriteGuard(config, customizations, options);
  const { rootDir, entryFile } = getProviderLayout();
  const drift: string[] = [];
  for (const fileName of ROOT_LEVEL_FILES) {
    const relPath = `${rootDir}/${fileName}`;
    const srcPath = resolveTemplatePath(join(rootDir, fileName));
    if (isKept(relPath) || !(await fileExists(srcPath))) continue;
    // syncRootLevelFiles makes every script executable, whatever the packaged mode is
    const executable = fileName.endsWith('.sh') ? 0o111 : undefined;
    const target = join(options.targetDir, relPath);
    if ((await installedCopy(srcPath, target, executable)) === null) drift.push(relPath);
  }
  if (isKept(entryFile)) return drift;
  const skillCount = await expectedSkillCount(options.targetDir, isKept);
  const rendered = await renderEntryDoc(options.targetDir, config, skillCount);
  if (rendered === null) return drift;
  // Missing or unreadable counts as differing; the write itself reports what is wrong
  const current = await readTextFile(join(options.targetDir, entryFile)).catch(() => null);
  // `--force` replaces the whole document; without it only the managed block is merged
  const written = (existing: string): string =>
    options.force ? wrapInManagedMarkers(rendered) : mergeEntryDoc(existing, rendered).content;
  if (current === null || written(current) !== current) drift.push(entryFile);
  return drift;
}

/** The existing root files and entry doc a full update would report as preserved. */
async function listKeptRootFiles(
  targetDir: string,
  isKept: (path: string) => boolean
): Promise<string[]> {
  const { rootDir, entryFile } = getProviderLayout();
  const kept: string[] = [];
  for (const path of [...ROOT_LEVEL_FILES.map((name) => `${rootDir}/${name}`), entryFile]) {
    if (isKept(path) && (await fileExists(join(targetDir, path)))) kept.push(path);
  }
  return kept;
}

/**
 * Whether the run has something to copy or rewrite (#2127). Otherwise only the repairs of
 * {@link finishUpToDateRun} remain.
 */
function hasWorkToDo(
  options: UpdateOptions,
  result: UpdateResult,
  upToDate: ReadonlyMap<UpdateComponent, ComponentState>
): boolean {
  if (options.force || options.forceOverwriteAll) return true;
  if (result.previousVersion !== result.newVersion) return true;
  if (componentsToUpdate(options).some((component) => !upToDate.has(component))) return true;
  return (result.rewrittenRootFiles?.length ?? 0) > 0;
}

/**
 * Whether {@link finishUpToDateRun} will write something in the project, so that `--backup` runs
 * first. Found by a dry pass of the same steps.
 */
async function hasPendingRepairs(
  options: UpdateOptions,
  config: OmccConfig,
  lockfile: Lockfile | null
): Promise<boolean> {
  const dryRun = { ...options, dryRun: true, backup: false };
  const plan = createUpdateResult(dryRun);
  await finishUpToDateRun(dryRun, plan, config, lockfile);
  await ignoreBackups(dryRun, plan);
  return changedAnything(plan) || countFailures(plan) > 0;
}

/** A lockfile without a usable version is written again, though nothing is copied (#2127). */
async function rewriteStaleLockfile(
  options: UpdateOptions,
  result: UpdateResult,
  lockfile: Lockfile | null
): Promise<void> {
  const failures = countFailures(result);
  const retired = await loadRetiredList(result);
  const carried = await collectCarriedOwnership(options.targetDir, lockfile, retired, result);
  await regenerateLockfile(options, result, [], carried, lockfile);
  // Listed with the root files, unless the write failed
  if (countFailures(result) === failures) {
    result.rewrittenRootFiles = [...(result.rewrittenRootFiles ?? []), LOCKFILE_NAME];
  }
}

/**
 * The run of `update` when no component, root file or version record needs writing (#2127).
 * `migrated`: the config file holds an older format, which is rewritten at the end.
 */
async function runWithoutCopies(
  options: UpdateOptions,
  result: UpdateResult,
  { config, customizations, lockfile }: UpdateContext,
  upToDate: ReadonlyMap<UpdateComponent, ComponentState>,
  migrated: boolean
): Promise<void> {
  result.skippedComponents = componentsToUpdate(options);
  reportKeptFiles(result, upToDate.values());
  if (isFullUpdate(options)) {
    const isKept = overwriteGuard(config, customizations, options);
    reportKeptPaths(result, await listKeptRootFiles(options.targetDir, isKept));
  }
  const staleLockfile = await lockfileNeedsRewrite(options.targetDir);
  const pending = migrated || staleLockfile || (await hasPendingRepairs(options, config, lockfile));
  if (!pending) {
    result.unchanged = true;
    info('update.no_updates');
  }
  // `--backup` covers the writes below too, but a run that writes nothing makes no backup
  const pendingOptions = { ...options, backup: options.backup && pending };
  if (await isBlockedByBackup(pendingOptions, result)) return;
  await finishUpToDateRun(options, result, config, lockfile);
  if (staleLockfile) await rewriteStaleLockfile(options, result, lockfile);
  if (migrated && !options.dryRun) await saveConfig(options.targetDir, config);
  await ignoreBackups(pendingOptions, result);
  result.success = true;
}

/**
 * A run with nothing to copy (#2127): only the steps that write when something is wrong. Neither
 * the config nor, unless a leftover is dropped, the lockfile is rewritten.
 */
async function finishUpToDateRun(
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig,
  lockfile: Lockfile | null
): Promise<void> {
  const fullUpdate = isFullUpdate(options);
  if (fullUpdate) {
    result.removedDeprecatedFiles = await removeDeprecatedFiles(
      options.targetDir,
      options,
      result,
      config
    );
  }
  if (fullUpdate || options.components?.includes('hooks')) {
    await migrateHookCommandsInSettingsLocal(options.targetDir, options, result);
  }
  if (fullUpdate) await backfillStatusLineRefreshInterval(options.targetDir, options, result);
  // An up-to-date project can still have lost its registrations (#2117). Settings first: a script
  // moves away only when no settings file names it any more.
  await registerHooksAfterUpdate(options, result, config);
  await retireOrphansWithoutUpdates(options, result, config, lockfile);
  if (!options.dryRun) {
    checkAndInstallCodexAfterUpdate();
    await updateProjectRegistry(options.targetDir, config.version, { onlyIfChanged: true });
  }
}

/** A root file or the entry doc that could not be written is not listed as written. */
function markRootWriteFailed(result: UpdateResult, path: string, err: unknown): void {
  const message = errorMessage(err, String(err));
  // The guard names the path as well
  markRepairFailed(result, path, message.replace(`${path}: `, ''));
  result.rewrittenRootFiles = result.rewrittenRootFiles?.filter((written) => written !== path);
}

/**
 * Root-level files in .claude/ that should be synced during update: the ones that init installs.
 * Most live directly under templates/.claude/; entries may also be relative subpaths
 * (e.g. schemas/tool-inputs.json) — the parent directory is created on copy.
 */
const ROOT_LEVEL_FILES = ['statusline.sh', 'schemas/tool-inputs.json'];

/**
 * Sync root-level files from templates/.claude/ to target .claude/ directory
 * These files don't belong to any component subdirectory.
 *
 * `isKept` ({@link overwriteGuard}) decides what is preserved, as in updateComponent.
 * Lockfile-based "user modified" protection is intentionally not applied — like updateComponent,
 * it is limited to protected framework/rule files (isProtectedFile), which root files are not.
 */
async function syncRootLevelFiles(
  targetDir: string,
  isKept: (path: string) => boolean,
  result: UpdateResult
): Promise<{ synced: string[]; preserved: string[] }> {
  const { guard } = writerOf(targetDir, result);
  const layout = getProviderLayout();
  const synced: string[] = [];
  const preserved: string[] = [];

  for (const fileName of ROOT_LEVEL_FILES) {
    const srcPath = resolveTemplatePath(join(layout.rootDir, fileName));

    if (!(await fileExists(srcPath))) {
      continue;
    }

    const relPath = `${layout.rootDir}/${fileName}`;
    const destPath = join(targetDir, layout.rootDir, fileName);
    if (isKept(relPath)) {
      if (await fileExists(destPath)) preserved.push(relPath);
      continue;
    }

    try {
      if (fileName.endsWith('.sh')) await guard.copyScript(srcPath, destPath);
      else await guard.copyFile(srcPath, destPath);

      synced.push(fileName);
    } catch (err) {
      markRootWriteFailed(result, relPath, err);
    }
  }

  if (synced.length > 0) {
    debug('update.root_files_synced', { files: synced.join(', ') });
  }

  return { synced, preserved };
}

/**
 * Deprecated file entry in the manifest
 */
interface DeprecatedFileEntry {
  /** Relative path to the deprecated file */
  path: string;
  /** Reason for deprecation */
  reason: string;
  /** Version since which the file was deprecated */
  since: string;
}

/**
 * Deprecated files manifest
 */
interface DeprecatedFilesManifest {
  description: string;
  files: DeprecatedFileEntry[];
}

/**
 * Retire the files listed in templates/deprecated-files.json: each existing regular file is moved
 * into this run's backup (#1939 A2; formerly deleted). Preserved entries, anything else at the
 * path (a symlink, a directory) and any failed move are kept. Returns the moved paths.
 */
async function removeDeprecatedFiles(
  targetDir: string,
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig
): Promise<string[]> {
  const manifestPath = resolveTemplatePath('deprecated-files.json');

  if (!(await fileExists(manifestPath))) {
    return [];
  }

  const manifest = await readJsonFile<DeprecatedFilesManifest>(manifestPath);

  if (!manifest.files || manifest.files.length === 0) {
    return [];
  }

  const removed: string[] = [];
  const customizations = await loadDeletionCustomizations(options);

  for (const entry of manifest.files) {
    if (await retireDeprecatedEntry(entry, targetDir, options, result, config, customizations)) {
      removed.push(entry.path);
    }
  }

  if (removed.length > 0 && !options.dryRun) {
    debug('update.deprecated_files_cleaned', { count: String(removed.length) });
  }

  return removed;
}

/**
 * Move (or, in dry-run, only check) one deprecated entry. Dry-run lists exactly what a real run
 * would move: preserved, absent and unsafe entries are left out of both.
 */
async function retireDeprecatedEntry(
  entry: DeprecatedFileEntry,
  targetDir: string,
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig,
  customizations: DeletionCustomizations
): Promise<boolean> {
  // Security: validate path is within targetDir
  const validation = validatePreserveFilePath(entry.path, targetDir);
  if (!validation.valid) {
    warn('update.deprecated_file_invalid_path', {
      path: entry.path,
      reason: validation.reason ?? 'Invalid path',
    });
    return false;
  }
  if (keepPreservedDeprecated(entry.path, config, customizations, result)) return false;
  if (options.dryRun) {
    let isOwned = false;
    try {
      await validateOwnedTarget(targetDir, entry.path, true);
      isOwned = true;
      await assertMovable(targetDir, entry.path);
      return true;
    } catch (err) {
      // Same outcome as a real run: an absent entry is quiet, an unsafe one is warned about
      const reason = errorMessage(err, String(err));
      const code = (err as NodeJS.ErrnoException).code;
      // One that cannot be read may fail either check, by platform
      if (isOwned || code === 'EACCES') markRepairFailed(result, entry.path, reason);
      else if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        result.warnings.push(`Deprecated file kept ${entry.path}: ${reason}`);
      }
      return false;
    }
  }
  const destination = await moveDeprecatedFile(targetDir, entry.path, result);
  if (destination === null) return false;
  info('update.deprecated_file_moved_to_backup', {
    path: entry.path,
    reason: entry.reason,
    backup: destination,
  });
  return true;
}

/**
 * Whether a deprecated entry stays because of preserve settings, like orphan leftovers: a
 * deliberate keep is quiet, an unreadable customization manifest is warned about.
 */
function keepPreservedDeprecated(
  path: string,
  config: OmccConfig,
  customizations: DeletionCustomizations,
  result: UpdateResult
): boolean {
  const reason = deletionPreservedReason(path, config, customizations);
  if (reason === null) return false;
  if (reason !== EXPLICITLY_PRESERVED)
    result.warnings.push(`Deprecated file kept ${path}: ${reason}`);
  return true;
}

/**
 * Move one deprecated file into the run's backup. Returns its backup path, or null when it is
 * absent or kept (with a warning). The file must be a regular file at exactly its location
 * (no symlinked directory on the way), like orphan leftovers.
 */
async function moveDeprecatedFile(
  targetDir: string,
  path: string,
  result: UpdateResult
): Promise<string | null> {
  const backup = planRetiredBackup(targetDir, result);
  let moving = false;
  try {
    await validateOwnedTarget(targetDir, path, true);
    moving = true;
    return await moveIntoBackup(
      targetDir,
      backup,
      result,
      path,
      await computeFileHash(join(targetDir, path))
    );
  } catch (err) {
    await backup.removeEmpty();
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    const reason = errorMessage(err, String(err));
    const warning = `Deprecated file kept ${path}: ${reason}`;
    const isFailure = (moving && !(err instanceof SourceChangedError)) || code === 'EACCES';
    if (isFailure) markRepairFailed(result, path, reason, warning);
    else result.warnings.push(warning);
    return null;
  }
}

/**
 * Extract the `name:` field from YAML frontmatter.
 * Returns null if no frontmatter or no name field found.
 */
export function extractFrontmatterName(content: string): string | null {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const nameMatch = match[1].match(/^name:\s*(.+)$/m);
  if (!nameMatch) return null;
  return nameMatch[1].trim().replace(/^["']|["']$/g, '');
}

/**
 * Sync the frontmatter name: field from upstream to target file.
 * Only modifies the name: line, preserving all other content.
 * Returns true if the file was modified.
 */
async function syncNamespaceInFile(
  targetFilePath: string,
  upstreamFilePath: string,
  guard: ReplaceGuard
): Promise<boolean> {
  const targetContent = await readTextFile(targetFilePath);
  const upstreamContent = await readTextFile(upstreamFilePath);

  const upstreamName = extractFrontmatterName(upstreamContent);
  const targetName = extractFrontmatterName(targetContent);

  if (!upstreamName || !targetName || upstreamName === targetName) return false;

  // Replace only the name: line in frontmatter
  // Escape $ in upstream name to prevent replace() special patterns ($1, $&, etc.)
  const safeUpstreamName = upstreamName.replace(/\$/g, '$$$$');
  const updated = targetContent.replace(/^(name:\s*).+$/m, `$1${safeUpstreamName}`);

  if (updated === targetContent) return false;

  await guard.writeText(targetFilePath, updated);
  return true;
}

/**
 * Process a single file entry during namespace sync walk.
 * Returns the synced path string if the name was updated, null otherwise.
 */
async function processNamespaceSyncEntry(
  relPath: string,
  fullSrcPath: string,
  destPath: string,
  componentPath: string,
  lockfile: Lockfile,
  guard: ReplaceGuard
): Promise<string | null> {
  const targetFilePath = join(destPath, relPath);
  const lockfileKey = `${componentPath}/${relPath}`.replace(/\\/g, '/');

  // Only sync unmodified files (hash matches lockfile → safe)
  const origin = await originOf(targetFilePath, fullSrcPath, lockfileKey, lockfile);
  if (origin !== 'current' && origin !== 'unmodified') return null;

  if (!(await fileExists(targetFilePath))) return null;

  const didSync = await syncNamespaceInFile(targetFilePath, fullSrcPath, guard);
  return didSync ? `${componentPath}/${relPath}` : null;
}

/**
 * Apply namespace synchronization to all unmodified files in a component.
 * Uses lockfile hash comparison to identify unmodified files.
 */
async function applyNamespaceSync(
  targetDir: string,
  component: UpdateComponent,
  lockfile: Lockfile | null,
  isKept: (path: string) => boolean,
  guard: ReplaceGuard
): Promise<string[]> {
  // Without a lockfile we cannot verify which files are unmodified — skip entirely
  if (!lockfile) return [];

  const componentPath = getComponentPath(component);
  const srcPath = resolveTemplatePath(componentPath);
  const destPath = join(targetDir, componentPath);

  const synced: string[] = [];
  for (const relPath of await listFilesBelow(srcPath)) {
    const path = `${componentPath}/${relPath}`;
    // One that this run copies has the name already
    if (!relPath.endsWith('.md') || isKept(path) || guard.changed.has(path)) continue;
    const syncedPath = await processNamespaceSyncEntry(
      relPath,
      join(srcPath, relPath),
      destPath,
      componentPath,
      lockfile,
      guard
    );
    if (syncedPath) {
      synced.push(syncedPath);
      info('update.namespace_synced', { file: relPath, component });
    }
  }

  return synced;
}

/**
 * Get the path for a component
 */
function getComponentPath(component: UpdateComponent): string {
  const layout = getProviderLayout();
  if (component === 'guides') {
    return 'guides';
  }
  return `${layout.rootDir}/${component}`;
}

/**
 * What `--backup` copies, of what is there. The config file and the lockfile are part of it, so that
 * a migrated or rewritten one can be restored.
 */
async function listBackupItems(targetDir: string): Promise<string[]> {
  const { rootDir, entryFile } = getProviderLayout();
  const config = relative(targetDir, getConfigPath(targetDir));
  const found: string[] = [];
  for (const name of [rootDir, 'guides', entryFile, config, LOCKFILE_NAME]) {
    if (await fileExists(join(targetDir, name))) found.push(name);
  }
  return found;
}

/**
 * Backup the current installation
 */
async function backupInstallation(targetDir: string): Promise<string> {
  const backupDir = await new RunBackup(targetDir, BACKUP_PREFIX).claim();

  // Stored under backupEntryName so nothing in the backup loads as active configuration (#1943)
  const backedUp = await listBackupItems(targetDir);
  for (const name of backedUp) {
    const [source, copy] = [join(targetDir, name), join(backupDir, backupEntryName(name))];
    if ((await stat(source)).isDirectory()) await copyDirectory(source, copy, { overwrite: true });
    else await copyFile(source, copy);
  }

  // Instruction files deeper in the copied trees load from nested directories too
  const nested = await renameNestedInstructionFilesDetailed(backupDir);
  logBackupRestoreHint(backupDir, backedUp, nested.renamed, nested.collided);
  return backupDir;
}

/**
 * Load customization manifest
 */
export async function loadCustomizationManifest(
  targetDir: string
): Promise<CustomizationManifest | null> {
  const manifestPath = join(targetDir, CUSTOMIZATION_MANIFEST_FILE);
  if (await fileExists(manifestPath)) {
    return readJsonFile<CustomizationManifest>(manifestPath);
  }
  return null;
}

/**
 * Get list of agent versions
 */
export async function getAgentVersions(targetDir: string): Promise<AgentVersion[]> {
  const config = await loadConfig(targetDir);
  const versions: AgentVersion[] = [];

  if (config.agents) {
    for (const [name, agentConfig] of Object.entries(config.agents)) {
      versions.push({
        name,
        version: agentConfig.version,
        source: agentConfig.source || 'local',
        lastUpdated: agentConfig.lastUpdated || '',
        hasLocalModifications: agentConfig.hasLocalModifications || false,
      });
    }
  }

  return versions;
}
