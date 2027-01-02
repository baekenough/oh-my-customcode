/**
 * Updater module - Update agents from source
 */

import { constants as fsConstants } from 'node:fs';
import { access, copyFile, lstat, readdir, realpath, rmdir, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { dirname as posixDirname } from 'node:path/posix';
import packageJson from '../../package.json';
import { i18n } from '../i18n/index.js';
import {
  copyDirectory,
  ensureDirectory,
  fileExists,
  readJsonFile,
  readSortedDirectory,
  readTextFile,
  resolveTemplatePath,
  shouldSkipPath,
  validatePreserveFilePath,
} from '../utils/fs.js';
import { debug, error, info, success, warn } from '../utils/logger.js';
import {
  backupEntryName,
  ensureBackupGitignore,
  logBackupRestoreHint,
  renameNestedInstructionFilesDetailed,
} from './backup-layout.js';
import { identityOf, provesOurs } from './backup-proofs.js';
import { type SweepRecord, sweepBackup } from './backup-sweep.js';
import { type CallSource, keyOf, resolveCalls } from './called-files.js';
import { installCodex, isCodexInstalled } from './codex-installer.js';
import {
  assertConfigWritable,
  ConfigError,
  type ConfigVersion,
  getConfigPath,
  loadConfig,
  type OmccConfig,
  readConfig,
  saveConfig,
} from './config.js';
import { normalizePreserveEntry } from './config-validation.js';
import { type MergeResult, mergeEntryDoc, wrapInManagedMarkers } from './entry-merger.js';
import { isProtectedFile } from './file-preservation.js';
import { injectGitWorkflowSection } from './git-workflow.js';
import {
  findRtkInterceptMentions,
  type HookLabel,
  RTK_SCRIPT,
  stripRtkInterceptHooks,
} from './hook-group-merge.js';
import {
  callSourcesOf,
  type HookCalls,
  type HookChanges,
  type HookPlan,
  type HookRegistrationOptions,
  type HookRegistrationResult,
  hookOutcome,
  inspectCalls,
  isHookRegistrationDisabled,
  planHookRegistration,
  projectDirsOf,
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
  isTrustedLockfile,
  LOCKFILE_NAME,
  LOCKFILE_VERSION,
  type Lockfile,
  type LockfileEntry,
  managedEntryHash,
  provesShipped,
  readLockfile,
  readLockfileFile,
  replaceLockfile,
  resolveLockfileComponent,
} from './lockfile.js';
import {
  hasOntologyRagInVenv,
  MCP_CONFIG_FILE,
  type McpConfigPreservedBy,
  type McpEntryRetirement,
  retireOntologyRagMcpServer,
} from './ontology-rag-retirement.js';
import {
  assertOwnFilesSeparate,
  isLeftToOther,
  isPackagedFolder,
  isWrittenElsewhere,
} from './own-files.js';
import { isLockError, lockProject, refuseInterruptedInit } from './project-lock-message.js';
import {
  assertFolderWritable,
  linkedPathOf,
  lstatOrNull,
  outsideFolderReason,
  outsideLinkReason,
  stricterMode,
} from './project-path.js';
import { type ReplacedFiles, ReplaceGuard, RunBackup, retiredBackupPath } from './replace-guard.js';
import {
  type DeprecatedFileEntry,
  isRetirablePath,
  loadDeprecatedFiles,
  loadRetiredTemplatePaths,
  type RetiredTemplatePathEntry,
  templatePathExists,
} from './retired-template-paths.js';
import {
  assertMovable,
  callText,
  callViewOf,
  type Decision,
  decideRetirement,
  isProven,
  type KeepReason,
  moveUnit,
  ownershipOf,
  type RetiredLists,
  type RetirementContext,
  type RetirementKind,
  RTK_UNITS,
  readOwnership,
  UNPROVEN,
  type UnitOnDisk,
  UnitStaysError,
} from './retirement.js';
import {
  commitRulesIndexPlan,
  planRulesIndexUpdate,
  RULES_INDEX_FILE,
  type RulesIndexCommitOutcome,
  type RulesIndexPlan,
} from './rules-index-merge.js';
import {
  countsFor,
  listSkills,
  listSkippedAgents,
  listSkippedPackageSkills,
  normalizeDomain,
  withCounts,
  withoutCounts,
} from './scope-filter.js';
import { openSettings, type SettingsFile, type SettingsSession } from './settings-file.js';
import { backfillRefreshInterval, reanchorCommands } from './settings-steps.js';
import { loadShippedContent } from './shipped-content.js';
import { findBrokenSkillReferences, type SkillReference } from './skill-references.js';
import { type FileRead, readUserFile } from './user-file.js';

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
 * Why a leftover was kept for a reason that asks for nothing: covered by the user's preserve
 * settings, the user declined the confirmation, it is the user's own content, or a settings file
 * calls it. The first two get no message per file and are not in `preservedFiles`.
 */
export type OrphanKeptBy = 'preserve-settings' | 'declined' | 'own' | 'called';

/** A leftover that was kept: a file, or the folder of a skill or guide that stays as a whole. */
export interface OrphanKeep {
  path: string;
  reason: string;
  keptBy?: OrphanKeptBy;
  /** With `own`: the files with content that was never shipped */
  files?: string[];
}

/**
 * Components that can be updated
 */
export type UpdateComponent = 'rules' | 'agents' | 'skills' | 'guides' | 'hooks' | 'contexts';

/**
 * Result of update operation
 */
export interface UpdateResult {
  /**
   * The lines of the omcustom markers in the entry doc when they are not one clear region: the
   * document was left as it is
   */
  unclearEntryDoc?: number[];
  /** The domain in the config is no known one, so agents were not filtered */
  unknownDomain?: string;
  /** Not on a dry run: skills that agents name and that are not installed after the run */
  skillReferences?: SkillReference[];
  /** The update ran to its end. Also true when a part failed: see `failedComponents`, `failedRepairs` */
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
  /** For some of `failedRepairs`, the one of `warnings` that says the same and what to do */
  repairAdvice?: Record<string, string>;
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
   * Files and folders that stay as they are: the ones that the preserve settings name, edited MUST
   * rules, and retired leftovers that were kept. Of the leftovers, the ones that the preserve settings
   * name or the user declined to remove are not listed.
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
   * present only when at least one file is there at the end.
   */
  retiredBackupDir?: string;
  /**
   * The files among the moved ones that have no copy any more: they held nothing of the user's. The
   * others are in `retiredBackupDir`.
   */
  sweptFiles?: string[];
  /** `--backup`: every copy stays (dry run: would), also of what was as shipped */
  keepsCopies?: true;
  /** Why the backup folder was not looked through at the end, so that all of it stayed */
  sweepProblem?: string;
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
    preserved: OrphanKeep[];
    settingsChanged: string[];
    wouldChangeSettings: string[];
    settingsConflicts: string[];
  };
  /** After a full or hooks-component update */
  hookRetirement?: HookChanges & {
    /** Retired scripts that a settings file still names, with those files; they are not moved */
    inUse: Record<string, string[]>;
  };
  /** What the hooks call that is retired or missing; in every run that looked at the settings */
  hookCalls?: HookCalls;
  /**
   * What of hooks.json was not registered, and why. Also in `warnings`, which `update --all` does
   * not print.
   */
  hookWarnings?: string[];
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
   * (`.omcustom-backup-<timestamp>/retired/`, #1938), where those in `sweptFiles` are gone again; dry-run lists them
   * in `wouldRemove` instead and creates nothing. `preserved` were kept, with the reason. Those
   * that the preserve settings name or the user declined are only here; the others are in
   * `preservedFiles` as well, and in `warnings` unless they are the user's own. Present when the retired
   * list was evaluated.
   */
  orphanRetirement?: {
    removed: string[];
    wouldRemove: string[];
    preserved: OrphanKeep[];
    /**
     * Where `removed` went: `<targetDir>/.omcustom-backup-<timestamp>/retired`, keeping each
     * project-relative path except that a leading dot folder loses its dot (`.claude/skills/x`
     * is at `<backupDir>/claude/skills/x`), so Claude Code does not discover the backed-up files
     * as live skills or agents. Present when at least one file is there.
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
  return listPreserveEntries(config, customizations).some(
    (preserved) => path === preserved || path.startsWith(`${preserved}/`)
  );
}

/** Every entry of the preservation sources, normalized; see {@link normalizePreserveEntry}. */
export function listPreserveEntries(
  config: OmccConfig,
  customizations: CustomizationManifest | null
): string[] {
  const paths = [
    ...(Array.isArray(config.preserveFiles) ? config.preserveFiles : []),
    ...manifestPaths(customizations?.preserveFiles),
    ...manifestPaths(customizations?.modifiedFiles),
    ...manifestPaths(customizations?.customComponents),
    ...(Array.isArray(config.customComponents) ? config.customComponents : []).map(
      (component) => component?.path
    ),
  ];
  return paths.flatMap((entry) => normalizePreserveEntry(entry) ?? []);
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

/**
 * Whether a preserve setting names `path`, something in it, or something above it. For an entry with
 * a pattern the fixed part before it counts; one without a fixed part names everything. Upper and lower
 * case are the same here: where the file system thinks so too, the entry names this very file, and
 * elsewhere a file that stays for nothing does no harm.
 */
function isUnitPreserved(
  path: string,
  config: OmccConfig,
  customizations: CustomizationManifest | null
): boolean {
  const unit = keyOf(path);
  return listPreserveEntries(config, customizations).some((named) => {
    const entry = keyOf(named);
    const pattern = entry.search(/[*?[{]/);
    const fixed = pattern === -1 ? entry : entry.slice(0, pattern).replace(/[^/]*$/, '');
    const dir = fixed.replace(/\/$/, '');
    return dir === '' || `${unit}/`.startsWith(`${dir}/`) || dir.startsWith(`${unit}/`);
  });
}

/** The reason a deletion candidate is kept by preservation, or null when it is not. */
export function deletionPreservedReason(
  path: string,
  config: OmccConfig,
  customizations: DeletionCustomizations
): string | null {
  if (customizations === UNREADABLE_MANIFEST) return UNREADABLE_MANIFEST;
  return isUnitPreserved(path, config, customizations) ? EXPLICITLY_PRESERVED : null;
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

/** A lock key of the retired RTK feature: its files are not recorded any more. */
const isRtkLockKey = (path: string): boolean =>
  RTK_UNITS.some((unit) => path === unit || path.startsWith(`${unit}/`));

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

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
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
  /** The lockfile from before the run, also when it copies nothing; for the sweep */
  before: Lockfile | null;
  /** The files of the units that moved into the backup */
  moved: SweepRecord[];
  /** The units without any file, and where they are now */
  emptyUnits: SweepRecord[];
  /** For the lockfile, when this run rendered the region that the entry document has now */
  entryHash?: string;
}

const runWriters = new WeakMap<UpdateResult, RunWriter>();

/**
 * This run's writer. Its backup folder (not created before something goes into it) is `retired/`
 * inside `<targetDir>/.omcustom-backup-<timestamp>`, which also gets the `--backup` copy.
 */
function writerOf(targetDir: string, result: UpdateResult): RunWriter {
  const existing = runWriters.get(result);
  if (existing) return existing;
  const backup = new RunBackup(targetDir, BACKUP_PREFIX, RETIRED_BACKUP_SUBDIR);
  const writer: RunWriter = {
    lockfile: null,
    unknownRules: new Set(),
    touched: new Set(),
    before: null,
    moved: [],
    emptyUnits: [],
    guard: new ReplaceGuard(targetDir, backup, {
      writesToo: isLeftToOther,
      isPackaged: () => true,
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
  const late = [...(replaced.edited ?? []), ...(replaced.unread ?? [])];
  if (files.length + replaced.links.length + late.length > 0) {
    result.replacedFiles = { ...replaced, files };
  }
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

/** What a run retires: decided, and where needed asked, before anything is written. */
interface RetirementPlan extends LoadedLists {
  decisions: Decision[];
  copies: Copies;
}

interface LoadedLists {
  lists: RetiredLists & { deprecated: readonly DeprecatedFileEntry[] };
  /** The retired list, or null when it cannot be read (see {@link collectCarriedOwnership}) */
  retired: RetiredTemplatePathEntry[] | null;
}

/**
 * Load the lists of what is not shipped any more (#1935). One that cannot be read is an empty one
 * with a warning: nothing is retired by it, and ownership is carried forward without it.
 */
async function loadRetiredLists(result: UpdateResult): Promise<LoadedLists> {
  const load = async <T>(name: string, read: () => Promise<T[]>): Promise<T[] | null> => {
    try {
      return await read();
    } catch (err) {
      const message = errorMessage(err, String(err));
      result.warnings.push(`Orphan retirement skipped: cannot read ${name}: ${message}`);
      return null;
    }
  };
  const retired = await load('retired template paths', () => loadRetiredTemplatePaths());
  const deprecated = await load('deprecated files', () =>
    loadDeprecatedFiles((path) =>
      warn('update.deprecated_file_invalid_path', { path, reason: 'Invalid path' })
    )
  );
  return { retired, lists: { retired: retired ?? [], deprecated: deprecated ?? [] } };
}

/** What the preserve settings say about a unit, for {@link planRetirement}. */
const preservedBy =
  (config: OmccConfig, customizations: DeletionCustomizations): RetirementContext['preserved'] =>
  (path) => {
    const reason = deletionPreservedReason(path, config, customizations);
    return reason === null ? null : { reason, isUnreadable: reason === UNREADABLE_MANIFEST };
  };

/** Whether this update covers a unit: the RTK feature always, one outside a component when full. */
function isUnitCovered(options: UpdateOptions, path: string, kind: RetirementKind): boolean {
  const component = resolveLockfileComponent(path);
  if (kind === 'rtk' || isFullUpdate(options)) return true;
  return isUpdateComponent(component) && options.components?.includes(component) === true;
}

/**
 * Decide what this run retires, with the settings as they will be, and ask the user about it. Writes
 * nothing.
 */
async function planRetirementOf(
  options: UpdateOptions,
  result: UpdateResult,
  context: CopyContext,
  loaded: LoadedLists,
  manifest: DeletionCustomizations
): Promise<RetirementPlan> {
  const { targetDir } = options;
  const { config, lockfile } = context;
  const preserved = preservedBy(config, manifest);
  const copies = copiesOf(options, context, (path) => preserved(path) !== null);
  const { session, plan } = await planSettings(options, config, copies.isCopied);
  const backup = new RunBackup(targetDir, BACKUP_PREFIX);
  await session.commit(new ReplaceGuard(targetDir, backup, { preview: true }));
  const decisions = await decideRetirement({
    targetDir,
    lists: loaded.lists,
    sources: callSourcesOf(session, plan),
    lockfile,
    preserved,
    isCovered: (path, kind) => isUnitCovered(options, path, kind),
    isReplaced: copies.isReplaced,
  });
  return { ...loaded, copies, decisions: await askAboutMoves(options, result, decisions) };
}

/** What a full update would decide about the files in `lists`; for `doctor`. Writes nothing. */
export async function previewRetirement(
  targetDir: string,
  config: OmccConfig,
  lists: LoadedLists['lists']
): Promise<Decision[]> {
  const options = { targetDir, dryRun: true };
  const manifest = await loadDeletionCustomizations(options);
  // With one that cannot be read every unit stays anyway
  const customizations = manifest === UNREADABLE_MANIFEST ? null : manifest;
  const context = { config, customizations, lockfile: await readLockfile(targetDir) };
  const loaded = { lists, retired: [...lists.retired] };
  const result = createUpdateResult(options);
  return (await planRetirementOf(options, result, context, loaded, manifest)).decisions;
}

/** Ask once about everything that would move, except for the RTK files, which go in any case. */
async function askAboutMoves(
  options: UpdateOptions,
  result: UpdateResult,
  decisions: Decision[]
): Promise<Decision[]> {
  if (options.dryRun) return decisions;
  const isAsked = ({ action, unit }: Decision): boolean => action === 'move' && unit.kind !== 'rtk';
  const paths = decisions.filter(isAsked).flatMap(({ unit }) => pathsOf(unit));
  if (paths.length === 0) return decisions;
  const { backup } = writerOf(options.targetDir, result).guard;
  const reason = await orphanRemovalDeclineReason(options, paths.sort(), {
    backupDir: backup.dir,
  });
  if (reason === null) return decisions;
  const why = reason === DECLINED_BY_USER ? 'declined' : 'place';
  return decisions.map((decision) =>
    isAsked(decision) ? { unit: decision.unit, action: 'keep', why, reason } : decision
  );
}

/** The files of a unit for reports; the unit itself when there are none. */
const pathsOf = ({ path, files }: UnitOnDisk): string[] =>
  files.length > 0 ? files.map((file) => file.path) : [path];

const KEPT_BY: Partial<Record<KeepReason, OrphanKeptBy>> = {
  preserved: 'preserve-settings',
  declined: 'declined',
  own: 'own',
  called: 'called',
};

/** Record why a unit stays. What the user decided, and what is the user's, needs no warning. */
function recordKept(
  result: UpdateResult,
  { unit, why, reason, files }: Extract<Decision, { action: 'keep' }>,
  /** The caller reports it as a failure, which says the same */
  isFailure = false
): void {
  const { path, kind } = unit;
  const isQuiet = why === 'preserved' || why === 'declined';
  const keptBy = KEPT_BY[why];
  const kept = { path, reason, ...(keptBy ? { keptBy } : {}), ...(files ? { files } : {}) };
  (kind === 'rtk' ? getRtkRetirement(result) : getOrphanRetirement(result)).preserved.push(kept);
  if (!isQuiet) result.preservedFiles.push(...(files ?? [path]));
  if (!isQuiet && why !== 'own' && !isFailure) {
    result.warnings.push(i18n.t('cli.update.unitKept', { path, reason }));
  }
}

/** Record a unit that moved; on a dry run, that would. */
function recordMoved(result: UpdateResult, unit: UnitOnDisk): void {
  const paths = pathsOf(unit);
  if (unit.kind === 'rtk') {
    const { wouldRemove, removed } = getRtkRetirement(result);
    (result.dryRun ? wouldRemove : removed).push(...paths);
  } else if (unit.kind === 'retired') {
    const { wouldRemove, removed } = getOrphanRetirement(result);
    (result.dryRun ? wouldRemove : removed).push(...paths);
  }
  if (unit.kind === 'deprecated' || !result.dryRun) result.removedDeprecatedFiles.push(...paths);
}

/**
 * Carry out the plan, after the settings were written: each unit with one rename, never one that is
 * called now or changed since it was looked at. A move that fails leaves the unit where it is and
 * makes the run a failure; the next update tries again.
 */
async function retireUnits(
  options: UpdateOptions,
  result: UpdateResult,
  plan: RetirementPlan,
  sourcesNow: () => Promise<CallSource[]>
): Promise<void> {
  getRtkRetirement(result);
  if (plan.retired !== null) getOrphanRetirement(result);
  const moves = plan.decisions.filter(({ action }) => action === 'move');
  for (const decision of plan.decisions) {
    if (decision.action === 'keep') recordKept(result, decision);
  }
  if (moves.length === 0) return;
  const isFailed = result.failedComponents !== undefined || countFailures(result) > 0;
  const isReplaced = options.dryRun ? plan.copies.isReplaced : undefined;
  for (const { unit } of moves) {
    // For each of them: a move takes time, and the user can write meanwhile
    const lastLook = () => reasonToKeep(options, unit, sourcesNow, isReplaced);
    await retireUnit(options, result, unit, plan, { lastLook, isFailed });
  }
}

/** What speaks against a move now, by what is on disk and not by the plan; null for nothing. */
async function reasonToKeep(
  options: UpdateOptions,
  unit: UnitOnDisk,
  sourcesNow: () => Promise<CallSource[]>,
  /** On a dry run: the real one has copied the files by then */
  isReplaced?: (path: string) => Promise<boolean>
): Promise<{ why: KeepReason; reason: string } | null> {
  const { targetDir } = options;
  const { path } = unit;
  const { ownership, lockfile } = await readOwnership(targetDir);
  const view = callViewOf(targetDir, lockfile, isReplaced);
  const reasons = (await resolveCalls(await sourcesNow(), view)).reasonsFor(path);
  if (reasons.length > 0) return { why: 'called', reason: callText(reasons) };
  if (!isProven(unit, ownership)) return { why: 'unproven', reason: UNPROVEN };
  try {
    const { config } = await readConfig(targetDir);
    const preserved = preservedBy(config, await loadDeletionCustomizations(options))(path);
    if (preserved === null) return null;
    return { why: preserved.isUnreadable ? 'place' : 'preserved', reason: preserved.reason };
  } catch (err) {
    return { why: 'place', reason: errorMessage(err, String(err)) };
  }
}

/** The plan said otherwise: an edit, or a copy or a write that failed, which `isFailed` says. */
function keepAfterAll(
  result: UpdateResult,
  unit: UnitOnDisk,
  { why, reason }: { why: KeepReason; reason: string },
  isFailed: boolean
): void {
  recordKept(result, { unit, action: 'keep', why, reason }, !isFailed);
  if (!isFailed) markRepairFailed(result, unit.path, `${reason}. Run the command again`);
}

async function retireUnit(
  options: UpdateOptions,
  result: UpdateResult,
  unit: UnitOnDisk,
  { lists }: RetirementPlan,
  { lastLook, isFailed }: { lastLook: () => ReturnType<typeof reasonToKeep>; isFailed: boolean }
): Promise<void> {
  const { targetDir } = options;
  const { path } = unit;
  try {
    if (options.dryRun) {
      const kept = await lastLook();
      if (kept !== null) throw new UnitStaysError(kept.why, kept.reason);
      await assertMovable(targetDir, unit);
    } else {
      const { guard, moved, emptyUnits } = writerOf(targetDir, result);
      const { backup } = guard;
      const { destination, files } = await moveUnit(targetDir, unit, backup, lastLook);
      moved.push(...files);
      if (unit.files.length === 0 && !unit.isLink) emptyUnits.push({ path, place: destination });
      result.retiredBackupDir = backup.dir;
      if (unit.kind === 'retired') getOrphanRetirement(result).backupDir = backup.dir;
      logMove(unit, destination, lists.deprecated);
      const root = componentRootOf(path);
      if (root !== null) await removeEmptyParentDirectories(targetDir, path, root);
    }
    recordMoved(result, unit);
  } catch (err) {
    if (err instanceof UnitStaysError) return keepAfterAll(result, unit, err, isFailed);
    const reason = `not moved to the backup: ${errorMessage(err, String(err))}`;
    markRepairFailed(result, path, reason);
    recordKept(result, { unit, action: 'keep', why: 'place', reason }, true);
  }
}

function logMove(
  { kind, path }: UnitOnDisk,
  backup: string,
  deprecated: readonly DeprecatedFileEntry[]
): void {
  const reason = deprecated.find((entry) => entry.path === path)?.reason;
  if (kind === 'deprecated' && reason !== undefined) {
    // The one place that says why; whether a copy stays is known at the end
    info('update.deprecated_file_retired', { path, reason });
  } else if (kind === 'rtk') debug('update.rtk_moved_to_backup', { path, backup });
  else debug('update.retired_file_moved_to_backup', { path, backup });
}

/** The folder below which emptied folders of a retired file go; null outside the components. */
function componentRootOf(path: string): string | null {
  const component = resolveLockfileComponent(path);
  if (isRetiredLockfileComponent(component)) return getProviderLayout().rootDir;
  return isUpdateComponent(component) ? getComponentPath(component) : null;
}

/** Which kind of {@link deletionPreservedReason} keeps `.mcp.json`, for its own status line. */
function mcpConfigPreservedBy(preservedReason: string | null): McpConfigPreservedBy | null {
  if (preservedReason === null) return null;
  return preservedReason === UNREADABLE_MANIFEST ? 'unreadable-manifest' : 'preserve-settings';
}

/** Record what became of `.mcp.json` in the lists of the run. */
function recordMcpServer(
  { targetDir }: UpdateOptions,
  result: UpdateResult,
  outcome: McpEntryRetirement
): void {
  const { guard, touched } = writerOf(targetDir, result);
  if (outcome.status === 'failed') markRepairFailed(result, MCP_CONFIG_FILE, outcome.detail);
  if (outcome.status === 'would-remove') touched.add(MCP_CONFIG_FILE);
  if (outcome.status !== 'removed') return;
  touched.add(MCP_CONFIG_FILE);
  result.retiredBackupDir = guard.backup.dir;
  if (outcome.late) guard.recordLateEdit(MCP_CONFIG_FILE, outcome.late);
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
  // As before a move: what the config says now. One that cannot be read any more fails at the end
  const now = await readConfig(options.targetDir).catch(() => ({ config }));
  const preservedReason = deletionPreservedReason(MCP_CONFIG_FILE, now.config, customizations);
  const mcpServer = await retireOntologyRagMcpServer(options.targetDir, {
    dryRun: options.dryRun === true,
    preservedBy: mcpConfigPreservedBy(preservedReason),
    backup: planRetiredBackup(options.targetDir, result),
  });
  if (mcpServer !== null) {
    retirement.mcpServer = mcpServer;
    recordMcpServer(options, result, mcpServer);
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

/** A project gets its first records: what stayed of the retired files is known by its content. */
async function carryByContent(
  targetDir: string,
  entries: readonly RetiredTemplatePathEntry[],
  carried: CarriedOwnership
): Promise<void> {
  for (const { path, sha256 } of entries) {
    if (isRtkLockKey(path) || (await templatePathExists(path))) continue;
    const templateHash = await computeFileHash(join(targetDir, path)).catch(() => '');
    const known = { templateHash, size: 0, component: resolveLockfileComponent(path) };
    const entry = await carriableEntry(targetDir, path, known, sha256);
    if (entry) carried.entries[path] = entry;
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
  if ((await ownershipOf(targetDir, lockfile)).kind === 'no-records') {
    await carryByContent(targetDir, entries ?? [], carried);
    return carried;
  }
  if (lockfile === null) return carried;

  const withList = entries !== null && entries.length > 0;
  const candidates: Array<[string, readonly string[] | null]> = withList
    ? entries.map((entry) => [entry.path, entry.sha256])
    : Object.keys(lockfile.files)
        .filter((path) => isRetirablePath(path))
        .map((path) => [path, null]);

  for (const [path, shipped] of candidates) {
    const oldEntry = ownedLockEntry(lockfile, path);
    if (!oldEntry || isRtkLockKey(path) || (await templatePathExists(path))) continue;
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
 * For a run that copies nothing (#1935 follow-up). The lock is not regenerated: that would record
 * template files that the user changed as unmodified. Instead the leftover entries that are not
 * carriable any more (moved, modified, missing) and every RTK entry leave the old lock, and it is
 * written only when something left it.
 */
async function dropRetiredLockEntries(
  options: UpdateOptions,
  result: UpdateResult,
  context: UpdateContext,
  retired: readonly RetiredTemplatePathEntry[] | null
): Promise<void> {
  const { lockfile } = context;
  if (lockfile === null) return;
  const dropped = await droppedLockEntries(options.targetDir, lockfile, retired, result);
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
      ...(typeof lockfile.managedEntryHash === 'string'
        ? { managedEntryHash: lockfile.managedEntryHash }
        : {}),
      ...(lockfile.installedAt === undefined
        ? {}
        : {
            version: lockfile.version,
            installedAt: lockfile.installedAt,
            updatedAt: new Date().toISOString(),
          }),
      files,
    };
    const { guard } = writerOf(options.targetDir, result);
    context.lockfileRead = await replaceLockfile(options.targetDir, next, {
      guard,
      read: context.lockfileRead,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    markRepairFailed(result, LOCKFILE_NAME, message, `Lockfile update failed: ${message}`);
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
  const { backup } = writerOf(options.targetDir, result).guard;
  const backupPath = await backupInstallation(options.targetDir, backup);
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
  const repair = `${target}: ${reason}`;
  result.failedRepairs = [...(result.failedRepairs ?? []), repair];
  if (warning === undefined) return;
  result.warnings.push(warning);
  result.repairAdvice = { ...result.repairAdvice, [repair]: warning };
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
    (path, change) => guard.replaceText(path, change),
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
  const skills =
    skillCount ?? (await listSkills(join(targetDir, getComponentPath('skills')))).length;
  return withCounts(
    injectGitWorkflowSection(await readTextFile(templatePath), targetDir, config.language),
    await countsFor(skills)
  );
}

/**
 * The entry document that takes the place of `existing`: the shipped text between its markers, or
 * with `--force` the shipped document. Null when its markers are unclear: nobody can tell then what
 * the user wrote, so nothing replaces it, and `result` has the lines.
 */
function nextEntryDoc(
  existing: string | null,
  template: string,
  { force }: UpdateOptions,
  result: UpdateResult
): MergeResult | null {
  const wrapped = { content: wrapInManagedMarkers(template), warnings: [] };
  delete result.unclearEntryDoc;
  if (existing === null) return wrapped;
  const merged = mergeEntryDoc(existing, template);
  if (merged.unclearLines !== undefined) {
    result.unclearEntryDoc = merged.unclearLines;
    return null;
  }
  return force ? wrapped : merged;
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
  const { entryFile: path } = getProviderLayout();
  const entryPath = join(targetDir, path);
  const template = await renderEntryDoc(targetDir, config, skillCount);
  if (template === null) return;

  let read: Buffer | null;
  try {
    const found = await readUserFile(entryPath);
    read = found.bytes;
    const existing = read?.toString('utf-8') ?? null;
    const next = nextEntryDoc(existing, template, options, result);
    if (next === null) return;
    const { guard } = writerOf(targetDir, result);
    // The markers get a line end behind the text
    const entryHash = managedEntryHash(`${template}\n`);
    if (next.content === existing) {
      writerOf(targetDir, result).entryHash = entryHash;
      return;
    }
    const { changed } = await guard.replaceText(entryPath, {
      read,
      place: found.place,
      next: next.content,
    });
    if (changed) writerOf(targetDir, result).entryHash = entryHash;
    // One that differs only in its counts was no reason for the run
    if (changed && !result.rewrittenRootFiles?.includes(path)) {
      result.rewrittenRootFiles = [...(result.rewrittenRootFiles ?? []), path];
    }
    if (!changed || options.dryRun) return;
    for (const warning of next.warnings) warn('update.entry_merge_warning', { warning });
  } catch (err) {
    markRootWriteFailed(result, path, err);
    return;
  }
  if (read === null) info('update.entry_doc_created', { path });
  else if (options.force) info('update.entry_doc_force_updated', { path });
}

/** The plain RTK hooks taken out of the plan of one settings file, and what still names the script. */
interface RtkHooks {
  file: SettingsFile;
  /** The event of each hook that was taken out */
  events: string[];
  mentions: ReturnType<typeof findRtkInterceptMentions>;
}

function planRtkHooks(file: SettingsFile, projectDirs: readonly string[]): RtkHooks {
  const events: string[] = [];
  const hooks = stripRtkInterceptHooks(file.planned.hooks, projectDirs, (event) =>
    events.push(event)
  );
  if (events.length > 0) file.planned = { ...file.planned, hooks };
  return { file, events, mentions: findRtkInterceptMentions(hooks, projectDirs) };
}

/**
 * Hooks that still mention rtk-intercept.sh after the strip. One that runs the project script inside
 * a longer command keeps it there, and is named with the other retired calls (`hookCalls`); a script
 * of that name elsewhere is not moved, so it is only mentioned on the run that changed the file,
 * with event, matcher and path (never the full command, which can hold inline secrets).
 */
function warnAboutKeptRtkHooks(
  result: UpdateResult,
  { file: { path }, events, mentions }: RtkHooks
): void {
  const label = (m: (typeof mentions)[number]) => `${m.event}[${m.matcher}] ${m.script}`;
  const elsewhere = mentions.filter((m) => !m.projectScript);
  if (elsewhere.length < mentions.length) getRtkRetirement(result).settingsConflicts.push(path);
  if (elsewhere.length > 0 && events.length > 0) {
    result.warnings.push(
      `RTK retirement kept ${elsewhere.length} hook(s) in ${path} that use an rtk-intercept.sh at another path (${elsewhere.map(label).join(', ')}); that script is not deleted`
    );
  }
}

const HOOKS_JSON_FILE = '.claude/hooks/hooks.json';

/** The content that an update plans for the two settings files. */
interface PlannedSettings {
  session: SettingsSession;
  rtk: RtkHooks[];
  /** How many commands got the anchored form */
  rewritten: number;
  /** Null when the hooks component is not selected */
  plan: HookPlan | null;
}

/**
 * Plan everything an update does to the two settings files, in one read: the RTK hooks go in every
 * run, the rest with the hooks component. `isCopied`: see {@link dryRunCopies}.
 */
async function planSettings(
  options: UpdateOptions,
  config: OmccConfig,
  isCopied?: (path: string) => boolean
): Promise<PlannedSettings> {
  const { targetDir } = options;
  const session = await openSettings(targetDir);
  const local = session.file('local');
  if (isFullUpdate(options)) backfillRefreshInterval(local);
  const projectDirs = await projectDirsOf(targetDir);
  const rtk = session.files.map((file) => planRtkHooks(file, projectDirs));
  if (!componentsToUpdate(options).includes('hooks')) {
    return { session, rtk, rewritten: 0, plan: null };
  }
  const rewritten = reanchorCommands(local);
  const settings = await hookOptionsOf(options, config);
  const plan = await planHookRegistration(session, { isCopied, ...settings });
  return { session, rtk, rewritten, plan };
}

/**
 * Write the settings files, each at most once, and report. Runs before any retired file is moved:
 * the result says what the files call afterwards. One that cannot be used or written is a failure of
 * the run, whatever was selected. Returns what says what the files call.
 */
async function settleSettings(
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig,
  isCopied?: (path: string) => boolean
): Promise<() => Promise<CallSource[]>> {
  const { guard, touched } = writerOf(options.targetDir, result);
  const { session, rtk, rewritten, plan } = await planSettings(options, config, isCopied);
  await session.commit(guard);
  for (const { path } of session.written) touched.add(path);
  reportRtkHooks(result, rtk, rewritten);
  if (plan === null) {
    result.hookCalls = await inspectCalls(session, plan);
    for (const { path, problem, advice } of session.problems) {
      markRepairFailed(result, path, problem, advice);
    }
  } else {
    const outcome = await hookOutcome(session, plan);
    reportHooks(result, outcome, rtk, !isHookRegistrationDisabled(config));
  }
  // The real run looks at the disk again
  return async () =>
    callSourcesOf(options.dryRun ? session : await openSettings(options.targetDir), plan);
}

/** Tell which settings files lost RTK hooks or got anchored commands. */
function reportRtkHooks(result: UpdateResult, rtk: readonly RtkHooks[], rewritten: number): void {
  const retirement = getRtkRetirement(result);
  const changed = result.dryRun ? retirement.wouldChangeSettings : retirement.settingsChanged;
  for (const hooks of rtk) {
    const { file, events } = hooks;
    if (file.problem !== undefined) retirement.settingsConflicts.push(file.path);
    if (file.state !== 'refused') warnAboutKeptRtkHooks(result, hooks);
    const isRewritten = rewritten > 0 && file.names.includes('local');
    if (file.result !== 'written' || !(events.length > 0 || isRewritten)) continue;
    changed.push(file.path);
    if (!result.dryRun) info('update.hook_commands_migrated', { count: String(rewritten) });
  }
}

/** Report what became of the hook registrations (#2117, #2143). */
function reportHooks(
  result: UpdateResult,
  outcome: HookRegistrationResult,
  rtk: readonly RtkHooks[],
  isRegistering: boolean
): void {
  const { replaced, kept, inUse, problem, registered, declaredRetired } = outcome;
  const rtkLabels = rtk
    .filter(({ file }) => file.result === 'written')
    .flatMap(({ file, events }) =>
      events.map(
        (event): HookLabel => ({
          file: file.names.includes('local') ? 'local' : 'shared',
          event,
          label: RTK_SCRIPT,
        })
      )
    );
  const unregistered = [...rtkLabels, ...outcome.unregistered];
  const warnings = [...outcome.warnings];
  result.hookCalls = outcome.calls;
  result.hookRetirement = { unregistered, replaced, kept, inUse: Object.fromEntries(inUse) };
  if (declaredRetired > 0) {
    warnings.push(
      `${HOOKS_JSON_FILE} still declares ${declaredRetired} hook(s) that oh-my-customcode no longer ships. They do not run: Claude Code does not load hooks.json, and omcustom does not register them. Remove the entries from the file`
    );
  }
  if (warnings.length > 0) result.hookWarnings = warnings;
  result.warnings.push(...warnings);
  if (problem !== undefined) {
    const warning = `Hook registrations could not be updated: ${problem}. Fix the file and run 'omcustom update' again`;
    result.hookRegistration = { registered: 0, wouldRegister: 0, problem: warning };
    markRepairFailed(result, 'hook registration', problem, warning);
    return;
  }
  if (!isRegistering) return;
  result.hookRegistration = {
    registered: result.dryRun ? 0 : registered,
    wouldRegister: result.dryRun ? registered : 0,
  };
}

/** Tells which files of the hooks component the real run would copy; undefined when it copies none. */
function dryRunCopies(
  options: UpdateOptions,
  result: UpdateResult,
  { copies }: RetirementPlan
): ((path: string) => boolean) | undefined {
  const hasCopied = options.dryRun && result.updatedComponents.includes('hooks');
  return hasCopied ? copies.isCopied : undefined;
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
  const { entryFile } = getProviderLayout();
  if (!overwriteGuard(config, customizations, options)(entryFile)) {
    await refreshEntryDoc(options, result, config, customizations);
  } else if (await fileExists(join(options.targetDir, entryFile))) {
    reportKeptPaths(result, [entryFile]);
  }
}

/** Write the entry doc with the counts that hold after everything else of this run. */
async function refreshEntryDoc(
  options: UpdateOptions,
  result: UpdateResult,
  config: OmccConfig,
  customizations: CustomizationManifest | null
): Promise<void> {
  const { targetDir, dryRun } = options;
  // The skills of the real run are not on disk yet on a dry run
  const { orphanRetirement, rtkRetirement } = result;
  const moved = [...(orphanRetirement?.wouldRemove ?? []), ...(rtkRetirement?.wouldRemove ?? [])];
  const isKept = overwriteGuard(config, customizations, options);
  const skillCount = dryRun ? await expectedSkillCount(targetDir, isKept, moved) : undefined;
  await updateEntryDoc(targetDir, config, options, result, skillCount);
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
 * The steps after the components were copied: root files, settings, what is not shipped any more,
 * and last the entry doc, which states how many skills there are.
 */
async function runPostProcessing(
  options: UpdateOptions,
  result: UpdateResult,
  context: UpdateContext,
  plan: RetirementPlan
): Promise<void> {
  const { config, customizations } = context;
  const fullUpdate = isFullUpdate(options);
  if (fullUpdate) {
    const isKept = overwriteGuard(config, customizations, options);
    const { synced, preserved } = await syncRootLevelFiles(options.targetDir, isKept, result);
    result.syncedRootFiles = synced;
    reportKeptPaths(result, preserved);
  }
  const isCopied = dryRunCopies(options, result, plan);
  const sources = await settleSettings(options, result, config, isCopied);
  await retireUnits(options, result, plan, sources);
  await retireOntologyRag(options, result, config, await loadDeletionCustomizations(options));
  if (fullUpdate) await updateOrKeepEntryDoc(options, result, config, customizations);
}

/**
 * Record the run in the config: written last, after the index and the lockfile, so that an
 * interrupted run records nothing (#2127). A run that changed nothing, as a second `--force`, leaves
 * the config alone too; `previous` is what it recorded before ({@link recordOf}).
 */
async function recordRun(
  options: UpdateOptions,
  result: UpdateResult,
  context: UpdateContext,
  previous: string
): Promise<void> {
  const { config } = context;
  config.version = result.newVersion;
  const isUnchanged = !changedAnything(result) && recordOf(config) === previous;
  if (isUnchanged && countFailures(result) === 0) result.unchanged = true;
  if (!isUnchanged) await writeConfig(options, result, context);
  result.success = true;
  logUpdateSuccess(result);
}

/** Save the config at the end of a run. The files are in place: a failure is one of a repair. */
async function writeConfig(
  { targetDir }: UpdateOptions,
  result: UpdateResult,
  { config, configRead: version }: UpdateContext
): Promise<void> {
  const name = relative(targetDir, getConfigPath(targetDir));
  try {
    const { guard } = writerOf(targetDir, result);
    await saveConfig(targetDir, config, { version, guard });
  } catch (err) {
    markRepairFailed(result, name, errorMessage(err, String(err)).replace(`${name}: `, ''));
  }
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
  carried: CarriedOwnership,
  { lockfile: previousLockfile, lockfileRead: read }: UpdateContext,
  rulesIndex?: Buffer
): Promise<void> {
  const lockfileResult = await generateAndWriteLockfileForDir(options.targetDir, {
    // On a dry run its guard writes nothing
    guard: writerOf(options.targetDir, result).guard,
    entryHash: writerOf(options.targetDir, result).entryHash,
    carriedEntries: carried.entries,
    carriedAreShipped: carried.areShipped,
    shippedBaseline: previousLockfile,
    read,
    rulesIndex,
  });
  if (lockfileResult.warning) {
    const { warning } = lockfileResult;
    markRepairFailed(result, LOCKFILE_NAME, warning, warning);
  } else {
    debug('update.lockfile_regenerated', {
      files: String(lockfileResult.fileCount),
    });
  }
}

/** Write the rules index, and then the lockfile, which records the bytes the merge made (#1992). */
async function writeIndexAndLockfile(
  options: UpdateOptions,
  result: UpdateResult,
  context: UpdateContext,
  { retired }: RetirementPlan
): Promise<void> {
  const { config, lockfile } = context;
  const rulesIndexPlan = plannedRulesIndexUpdates.get(result);
  let rulesIndex: Buffer | undefined;
  if (rulesIndexPlan !== undefined) {
    const outcome = await commitIndexPlan(options, result, rulesIndexPlan);
    if (outcome !== 'kept' && 'content' in rulesIndexPlan) rulesIndex = rulesIndexPlan.content;
    if (rulesIndexPlan.action === 'replace' && outcome === 'kept') {
      markComponentFailed(result, config, 'rules', 'the rules index was not written');
    }
  }
  // Lockfile ownership carried forward; unrelated to the rules index entries carried above
  const carried = await collectCarriedOwnership(options.targetDir, lockfile, retired, result);
  await regenerateLockfile(options, result, carried, context, rulesIndex);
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
  if (options.backup) result.keepsCopies = true;
  try {
    await withProjectOf(options, result, async () => {
      await runUpdate(options, result);
      if (result.success && !result.dryRun && !result.notInstalled && !result.skippedSource) {
        await reportSkillReferences(options, result);
      }
      // Also after a failure: the user has to know where the previous versions are
      const hasBackup = runWriters.get(result)?.guard.replaced !== undefined;
      if (!result.success && hasBackup) await ignoreBackups(options, result);
      // After the folder is ignored by git: a kill in the sweep leaves one that can hold settings
      await sweepOwnBackup(options, result);
    });
  } catch (err) {
    if (isLockError(err)) result.error = err.message;
    else recordFailure(result, err);
  }
  reportReplacedFiles(result);
  return result;
}

/**
 * After a run without any failure: take out of its backup folder what is proven to come from omcustom.
 * Nothing that goes wrong here changes how the run ended.
 */
async function sweepOwnBackup(options: UpdateOptions, result: UpdateResult): Promise<void> {
  const writer = runWriters.get(result);
  const hasFailed =
    !result.success ||
    result.error !== undefined ||
    result.failedComponents !== undefined ||
    countFailures(result) > 0;
  if (writer === undefined || hasFailed || options.dryRun || options.backup) return;
  const { guard, before, moved, emptyUnits } = writer;
  const records = [...guard.keptOriginals, ...moved];
  if (records.length + emptyUnits.length === 0) return;
  try {
    const list = await loadShippedContent();
    const identities = await Promise.all(records.map(({ place }) => identityOf(place)));
    const candidates = new Set(identities.flatMap((identity) => identity ?? []));
    const version = packageJson.version as string;
    const context = { targetDir: options.targetDir, list, version, before, candidates };
    const { gone, stayed } = await sweepBackup(guard.backup.root, records, (path, bytes) =>
      provesOurs(path, bytes, context)
    );
    for (const { place } of gone) guard.originalMoved(place, null);
    // A program that took the name meanwhile keeps it
    for (const { from, place } of stayed) if (from !== place) guard.originalMoved(from, place);
    for (const unit of emptyUnits) {
      if ((await lstatOrNull(unit.place)) === null) gone.push(unit);
    }
    await reportSweep(result, guard.backup.root, [...moved, ...emptyUnits], gone);
    debug('update.backup_swept', { gone: String(gone.length), stayed: String(stayed.length) });
  } catch (err) {
    result.sweepProblem = errorMessage(err, String(err));
  }
}

/** Let nothing in `result` point to what is gone. */
async function reportSweep(
  result: UpdateResult,
  root: string,
  moved: readonly SweepRecord[],
  gone: readonly SweepRecord[]
): Promise<void> {
  const places = new Set(gone.map(({ place }) => place));
  // How to restore the previous rules index was said when it was written
  result.warnings = result.warnings.filter(
    (warning) => ![...places].some((place) => warning.includes(`${place} `))
  );
  const swept = moved.filter(({ place }) => places.has(place)).map(({ path }) => path);
  if (swept.length > 0) result.sweptFiles = swept;
  const orphans = result.orphanRetirement;
  if (orphans?.removed.every((path) => swept.includes(path))) delete orphans.backupDir;
  if ((await lstatOrNull(root)) === null) delete result.retiredBackupDir;
}

/** Name the skills that agents ask for in vain. Only said: it changes neither files nor exit code. */
async function reportSkillReferences(options: UpdateOptions, result: UpdateResult): Promise<void> {
  const { targetDir } = options;
  try {
    const config = await loadConfig(targetDir);
    // As the update itself: what it keeps out does not come back with the next one either
    const manifest = await loadCustomizationManifest(targetDir);
    const references = await findBrokenSkillReferences(targetDir, {
      coversSkills: componentsToUpdate(options).includes('skills'),
      isKept: (path) => isPathPreserved(path, config, manifest),
    });
    if (references.length > 0) result.skillReferences = references;
  } catch (err) {
    debug('update.skill_references_failed', { error: errorMessage(err, String(err)) });
  }
}

/** For a dry run: say that the real run would stop, because it cannot make the lock. */
async function cannotBeLocked(targetDir: string, result: UpdateResult): Promise<boolean> {
  if ((await lstatOrNull(targetDir)) === null) return false;
  const reason = await assertFolderWritable(targetDir).then(
    () => null,
    (err: unknown) => errorMessage(err, String(err))
  );
  if (reason === null) return false;
  markWouldFail(result, i18n.t('lock.failed', { project: targetDir, reason }));
  result.success = true;
  return true;
}

/** Run `run` with the project locked. A dry run writes nothing and only needs a complete one. */
async function withProjectOf(
  { targetDir, dryRun, batch }: UpdateOptions,
  result: UpdateResult,
  run: () => Promise<void>
): Promise<void> {
  if (dryRun) {
    await refuseInterruptedInit(targetDir, { batch });
    if (await cannotBeLocked(targetDir, result)) return;
    return run();
  }
  // A registered project that is gone stays gone: the run only says that nothing is installed
  if (batch && (await lstatOrNull(targetDir)) === null) {
    Object.assign(result, { success: true, notInstalled: true });
    return;
  }
  await ensureDirectory(targetDir);
  return lockProject(targetDir, 'update', run, { batch });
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
    guard,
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
  context: UpdateContext,
  previous: string
): Promise<void> {
  const { config } = context;
  // After every backup of this run (the --backup copy and the retired-file backup) exists
  await ignoreBackups(options, result);
  const { guard } = writerOf(options.targetDir, result);
  const countKept = (): number => guard.replaced?.files.length ?? 0;
  const hadBackup = countKept() > 0;
  await recordRun(options, result, context, previous);
  // The previous config can be the first entry of the backup folder
  if (!hadBackup && countKept() > 0) await ignoreBackups(options, result);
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

/** See {@link isBlocked}: a run that wrote one file under two names would mix up two contents. */
const isBlockedBySharedFile = (options: UpdateOptions, result: UpdateResult): Promise<boolean> =>
  isBlocked(options, result, 'project files', () => assertOwnFilesSeparate(options.targetDir));

const isBlockedByBackup = (options: UpdateOptions, result: UpdateResult): Promise<boolean> =>
  isBlocked(options, result, '--backup', () => makeRequestedBackup(options, result));

/** The update itself; every outcome, also a failure, goes into `result`. */
async function runUpdate(options: UpdateOptions, result: UpdateResult): Promise<void> {
  try {
    info('update.start', { targetDir: options.targetDir });

    // Throws for a config file that cannot be used, before any write
    const { config, migrated, version: configRead } = await readConfig(options.targetDir);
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

    if (await isBlockedBySharedFile(options, result)) return;

    const updateCheck = await checkForUpdates(options.targetDir);
    // Recheck the selected template version before backups or update writes.
    if (versionDecision === 'correction' && updateCheck.latestVersion !== cliVersion) {
      result.success = false;
      result.error = `Version correction prevented: CLI is v${cliVersion} but templates are v${updateCheck.latestVersion}. Reinstall the CLI: npm install -g oh-my-customcode@latest`;
      return;
    }
    result.newVersion = updateCheck.latestVersion;
    if (componentsToUpdate(options).includes('agents')) {
      normalizeDomain(config.domain, (unknown) => {
        result.unknownDomain = unknown;
      });
    }

    // Load preservation config from BOTH sources
    const manifestCustomizations = await resolveManifestCustomizations(options, options.targetDir);
    const configPreserveFiles = resolveConfigPreserveFiles(options, config);
    const customizations = resolveCustomizations(
      manifestCustomizations,
      configPreserveFiles,
      options.targetDir
    );

    // Read lockfile for smart protected file handling
    const { lockfile, read: lockfileRead } = await readLockfileFile(options.targetDir);
    const lockfileAbsent = !(await fileExists(join(options.targetDir, LOCKFILE_NAME)));
    const context: UpdateContext = {
      config,
      configRead,
      customizations,
      lockfile,
      lockfileRead,
      lockfileAbsent,
    };
    writerOf(options.targetDir, result).before = lockfile;
    const upToDate = await findUpToDateComponents(options, updateCheck, context);
    const components = componentsToUpdate(options);
    if (isFullUpdate(options)) {
      result.rewrittenRootFiles = await listRootDrift(options, context, result);
    }

    const hasWork = hasWorkToDo(options, result, upToDate);
    if ((hasWork || migrated) && (await isBlockedByConfig(options, result))) return;
    // Asked before the first write, so that a "no" with nothing else to do makes no folder
    const plan = await planRetirementOf(
      options,
      result,
      context,
      await loadRetiredLists(result),
      await loadDeletionCustomizations(options)
    );
    if (!hasWork) {
      await runWithoutCopies(options, result, context, plan, upToDate, migrated);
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

    await runPostProcessing(options, result, context, plan);
    await findOutdatedRuleIndex(options, result, config, customizations);
    await writeIndexAndLockfile(options, result, context, plan);

    await finishRun(options, result, context, migrated ? '' : recorded);
  } catch (err) {
    recordFailure(result, err);
  }
}

/** What decides which packaged files an update puts into the project. */
type CopyContext = Pick<UpdateContext, 'config' | 'customizations' | 'lockfile'>;

/** What an update does with the packaged file of a project path. Looks at that path only. */
interface Copies {
  /** Whether it is there after the copy, when nothing or another file is there now */
  isCopied: (path: string) => boolean;
  /** Whether it takes the place of the file that is there. Not clear is a no: that file counts then */
  isReplaced: (path: string) => Promise<boolean>;
}

/**
 * Whether the package has a file of exactly this name. Where the file system ignores case, a file in
 * other letters leads to it as well, but the copy judges by the packaged name.
 */
async function isPackagedName(path: string): Promise<boolean> {
  const folder = dirname(resolveTemplatePath(path));
  const names: string[] = await readdir(folder).catch(() => []);
  // Listed, because the real path of a hard link can be any of its names
  if (!names.includes(basename(path))) return false;
  const real = await realpath(folder).catch(() => null);
  if (real === null) return false;
  return real
    .split(sep)
    .join('/')
    .endsWith(`/${posixDirname(path)}`);
}

/**
 * The one answer for the plan of a run, its dry run and `doctor`. Whether a component is up to date does
 * not matter: then each of its files is the packaged one, or one that the copy leaves alone.
 * `isPreserved`: the wide reading of the preserve settings, with patterns and any case. The copy itself
 * goes by the exact one.
 */
function copiesOf(
  options: UpdateOptions,
  { config, customizations, lockfile }: CopyContext,
  isPreserved: (path: string) => boolean
): Copies {
  const isKept = overwriteGuard(config, customizations, options);
  const components = componentsToUpdate(options);
  const rootFiles = ROOT_LEVEL_FILES.map((name) => `${getProviderLayout().rootDir}/${name}`);
  const isCopied = (path: string): boolean => {
    const component = resolveLockfileComponent(path);
    const isSelected = isUpdateComponent(component) && components.includes(component);
    return !isKept(path) && (isSelected || (isFullUpdate(options) && rootFiles.includes(path)));
  };
  // Asked again before each move of a dry run; the package stays the same
  const packagedNames = new Map<string, Promise<boolean>>();
  const isPackaged = (path: string): Promise<boolean> => {
    const known = packagedNames.get(path) ?? isPackagedName(path);
    packagedNames.set(path, known);
    return known;
  };
  return {
    isCopied,
    async isReplaced(path) {
      if (!isCopied(path) || (!options.forceOverwriteAll && isPreserved(path))) return false;
      // It is merged
      if (path === `${getComponentPath('rules')}/${RULES_INDEX_FILE}`) return false;
      if (!(await isPackaged(path))) return false;
      const [template, place] = [resolveTemplatePath(path), join(options.targetDir, path)];
      if (await isKeptEdit(options, path, lockfile, template, place)) return false;
      // The guard of a run knows what it cannot replace, as a read-only file. This one writes nothing
      const { guard } = writerOf(
        options.targetDir,
        createUpdateResult({ ...options, dryRun: true })
      );
      return guard.copyFile(template, place).then(
        () => guard.changed.has(path),
        () => false
      );
    },
  };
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
  await ensureDirectory(targetDir);
  await lockProject(targetDir, 'applyUpdates', async () => {
    const guard = new ReplaceGuard(targetDir, new RunBackup(targetDir, BACKUP_PREFIX));
    await guard.tellCallerAfter(async () => {
      for (const update of updates) {
        await guard.writeText(join(targetDir, update.path), update.content);
        debug('update.file_applied', { path: update.path });
      }
    });
  });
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
      } else if (entry.isFile() && isProtectedFile(`${componentRelativePrefix}/${relPath}`)) {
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
  if (component === 'agents') {
    const domain = normalizeDomain(config.domain);
    uniqueSkipPaths.push(...(await listSkippedAgents(srcPath, destPath, domain)));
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
  /** The file that `config` was made from */
  configRead: ConfigVersion;
  customizations: CustomizationManifest | null;
  lockfile: Lockfile | null;
  /** The file that `lockfile` was made from, or that this run wrote; undefined: unreadable */
  lockfileRead: FileRead | undefined;
  /** No lockfile file at all, as opposed to one that cannot be read */
  lockfileAbsent: boolean;
}

/** One template file of a component and its place in the project. */
interface ComponentFile {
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
  { path, templatePath, targetPath }: ComponentFile,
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
  // A link to another file of omcustom: that one is written, this one is not. One to a folder fails
  const linkedPath = await linkedPathOf(options.targetDir, targetPath).catch(() => null);
  if (linkedPath !== null && !(await isPackagedFolder(linkedPath))) {
    if (await isWrittenElsewhere(linkedPath, path)) return 'current';
  }
  const isEdit = await isKeptEdit(options, path, lockfile, templatePath, targetPath);
  return isEdit ? 'edited' : 'outdated';
}

/** Whether the copy leaves a protected file alone: the lockfile says that the user edited it. */
async function isKeptEdit(
  options: UpdateOptions,
  path: string,
  lockfile: Lockfile | null,
  templatePath: string,
  targetPath: string
): Promise<boolean> {
  if (options.forceOverwriteAll || !isProtectedFile(path)) return false;
  return (await originOf(targetPath, templatePath, path, lockfile)) === 'edited';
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
  // The files the copy would write: not kept, and not one that the project is not to get (#1937)
  const skipped =
    component === 'skills'
      ? await listSkippedPackageSkills(srcPath, destPath)
      : component === 'agents'
        ? await listSkippedAgents(srcPath, destPath, normalizeDomain(config.domain))
        : [];
  const copied = templateFiles.filter(
    (file) =>
      !isKept(`${componentPath}/${file}`) &&
      !skipped.some((name) => file === name || file.startsWith(`${name}/`))
  );
  const index = await inspectRulesIndex(options, component, copied, context);
  const keptEdited: string[] = [];
  let outdated = index?.outdated === true;

  for (const file of copied) {
    // The merge decides about the index; it is not compared like a copied file
    if (index !== null && file === RULES_INDEX_FILE) continue;
    const path = `${componentPath}/${file}`;
    const state = await inspectFile(
      { path, templatePath: join(srcPath, file), targetPath: join(options.targetDir, path) },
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
  isKept: (path: string) => boolean,
  moved: readonly string[] = []
): Promise<number> {
  const componentPath = getComponentPath('skills');
  const srcPath = resolveTemplatePath(componentPath);
  const destPath = join(targetDir, componentPath);
  const skipped = await listSkippedPackageSkills(srcPath, destPath);
  const isMoved = (name: string): boolean =>
    [name, `${name}/SKILL.md`].some((path) => moved.includes(`${componentPath}/${path}`));
  const installed = (await listSkills(destPath)).filter((name) => !isMoved(name));
  const copied = (await listSkills(srcPath)).filter(
    (name) => !skipped.includes(name) && !isKept(`${componentPath}/${name}/SKILL.md`)
  );
  return new Set([...installed, ...copied]).size;
}

/** The root files and entry doc a full update would write because they differ (#2127). */
async function listRootDrift(
  options: UpdateOptions,
  { config, customizations }: UpdateContext,
  result: UpdateResult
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
  const rendered = await renderEntryDoc(options.targetDir, config);
  if (rendered === null) return drift;
  // Missing or unreadable counts as differing; the write itself reports what is wrong
  const current = await readTextFile(join(options.targetDir, entryFile)).catch(() => null);
  const next = nextEntryDoc(current, rendered, options, result);
  if (next !== null && next.content === current) {
    writerOf(options.targetDir, result).entryHash = managedEntryHash(`${rendered}\n`);
  }
  // Other counts alone are no reason for a run
  if (next !== null && withoutCounts(next.content) !== withoutCounts(current ?? '')) {
    drift.push(entryFile);
  }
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
  context: UpdateContext,
  plan: RetirementPlan
): Promise<boolean> {
  const dryRun = { ...options, dryRun: true, backup: false };
  const found = createUpdateResult(dryRun);
  await finishUpToDateRun(dryRun, found, context, plan);
  await ignoreBackups(dryRun, found);
  return changedAnything(found) || countFailures(found) > 0;
}

/**
 * Whether the lockfile has the record of another region than the one that is there, as after a kill
 * between the two files. Then the next change of the region could not be told from an edit.
 */
function isEntryRecordOld(
  { targetDir }: UpdateOptions,
  result: UpdateResult,
  { lockfile }: UpdateContext
): boolean {
  const { entryHash } = writerOf(targetDir, result);
  return (
    entryHash !== undefined &&
    isTrustedLockfile(lockfile) &&
    lockfile.managedEntryHash !== entryHash
  );
}

/** A lockfile without a usable version is written again, though nothing is copied (#2127). */
async function rewriteStaleLockfile(
  options: UpdateOptions,
  result: UpdateResult,
  context: UpdateContext,
  { retired }: RetirementPlan
): Promise<void> {
  const { lockfile } = context;
  const failures = countFailures(result);
  const carried = await collectCarriedOwnership(options.targetDir, lockfile, retired, result);
  await regenerateLockfile(options, result, carried, context);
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
  context: UpdateContext,
  plan: RetirementPlan,
  upToDate: ReadonlyMap<UpdateComponent, ComponentState>,
  migrated: boolean
): Promise<void> {
  const { config, customizations } = context;
  result.skippedComponents = componentsToUpdate(options);
  reportKeptFiles(result, upToDate.values());
  if (isFullUpdate(options)) {
    const isKept = overwriteGuard(config, customizations, options);
    reportKeptPaths(result, await listKeptRootFiles(options.targetDir, isKept));
  }
  const staleLockfile = await lockfileNeedsRewrite(options.targetDir);
  const pending =
    migrated ||
    staleLockfile ||
    isEntryRecordOld(options, result, context) ||
    (await hasPendingRepairs(options, context, plan));
  if (!pending) {
    result.unchanged = true;
    info('update.no_updates');
  }
  // `--backup` covers the writes below too, but a run that writes nothing makes no backup
  const pendingOptions = { ...options, backup: options.backup && pending };
  if (await isBlockedByBackup(pendingOptions, result)) return;
  await finishUpToDateRun(options, result, context, plan);
  // The entry document can have got other counts just now
  if (staleLockfile || isEntryRecordOld(options, result, context)) {
    await rewriteStaleLockfile(options, result, context, plan);
  }
  if (migrated) await writeConfig(options, result, context);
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
  context: UpdateContext,
  plan: RetirementPlan
): Promise<void> {
  const { config, customizations } = context;
  // An up-to-date project can still have lost its registrations (#2117). Settings first: a script
  // moves away only when no settings file names it any more.
  const sources = await settleSettings(options, result, config);
  await retireUnits(options, result, plan, sources);
  await retireOntologyRag(options, result, config, await loadDeletionCustomizations(options));
  await dropRetiredLockEntries(options, result, context, plan.retired);
  // Wrong counts alone are no reason for a run, but this one writes: a skill may have moved. Last, so
  // that the run after a killed one, which still has records to drop, comes here as well
  const isKept = overwriteGuard(config, customizations, options);
  if (isFullUpdate(options) && changedAnything(result) && !isKept(getProviderLayout().entryFile)) {
    await refreshEntryDoc(options, result, config, customizations);
  }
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
async function backupInstallation(targetDir: string, backup: RunBackup): Promise<string> {
  const backupDir = await backup.claim();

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
