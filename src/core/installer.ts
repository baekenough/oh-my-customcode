/**
 * Installer module - Install/copy templates
 */

import { statSync } from 'node:fs';
import { readFile as fsReadFile, readdir, stat } from 'node:fs/promises';
import { basename, isAbsolute, join, relative } from 'node:path';
import { i18n } from '../i18n/index.js';
import {
  copyDirectory,
  ensureDirectory,
  fileExists,
  getPackageRoot,
  readJsonFile,
  resolveTemplatePath,
} from '../utils/fs.js';
import { debug, info, success, warn } from '../utils/logger.js';
import { ensureAgentTeamsEnv } from './agent-teams-env.js';
import {
  ensureBackupGitignore,
  isInstructionFileName,
  logBackupRestoreHint,
  type NestedRenameResult,
  renameNestedInstructionFilesDetailed,
} from './backup-layout.js';
import { installCodex, isCodexInstalled } from './codex-installer.js';
import {
  assertConfigWritable,
  CONFIG_FILE,
  ConfigError,
  type ConfigVersion,
  type OmccConfig,
  readConfig,
  saveConfig,
} from './config.js';
import { wrapInManagedMarkers } from './entry-merger.js';
import { readModes } from './file-preservation.js';
import { injectGitWorkflowSection } from './git-workflow.js';
import {
  type HookCalls,
  type HookChanges,
  type HookPlan,
  hookOutcome,
  planHookRegistration,
} from './hook-registration.js';
import {
  findRoots,
  InitTransaction,
  RollbackError,
  rollbackInit,
  rolledBackText,
} from './init-rollback.js';
import {
  getComponentPath,
  getEntryTemplateName,
  getProviderLayout,
  type InstallComponent,
} from './layout.js';
import {
  generateAndWriteLockfileForDir,
  LOCKFILE_NAME,
  type Lockfile,
  managedEntryHash,
  readLockfileFile,
} from './lockfile.js';
import { assertOwnFilesSeparate, isLeftToOther } from './own-files.js';
import { lockProject, withFolder } from './project-lock-message.js';
import { lstatOrNull, makeProjectFolder, outsideFolderReason } from './project-path.js';
import {
  assertPackageComplete,
  findReplacedOldFiles,
  InitStoppedError,
  placeNow,
  planReinstall,
  putBack,
  type ReinstallPlan,
  type ReplacedOldFile,
  verifyReinstall,
} from './reinstall.js';
import { type GuardOptions, type ReplacedFiles, ReplaceGuard, RunBackup } from './replace-guard.js';
import {
  countsFor,
  getAgentDomain,
  getSkillScope,
  listSkills,
  normalizeDomain,
  shouldInstallAgent,
  shouldInstallSkill,
  withCounts,
} from './scope-filter.js';
import { openSettings, type SettingsSession, settingsPathOf } from './settings-file.js';
import { ensureStatusLine, reanchorCommands } from './settings-steps.js';
import { hookOptionsOf, listPreserveEntries, loadCustomizationManifest } from './updater.js';
import { ChangedMeanwhileError, type FileRead, readUserFile } from './user-file.js';

/**
 * Options for installation
 */
export interface InstallOptions {
  /** Target directory to install to */
  targetDir: string;
  /** Language for entry doc (en or ko) */
  language?: 'en' | 'ko';
  /** Whether to overwrite existing files */
  force?: boolean;
  /** Whether to backup existing files before overwriting */
  backup?: boolean;
  /** Specific components to install (default: all) */
  components?: InstallComponent[];
  /** Skip confirmation prompts */
  skipConfirm?: boolean;
  /**
   * Install only agents whose domain matches this value.
   * Universal agents are always installed regardless of this filter.
   * All agents are installed when it is undefined, `all`, or no known domain (with a warning).
   */
  domain?: string;
  /**
   * Write `env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS = "1"` into the project settings.json (#1934).
   * Off unless set: `omcustom init` passes `true` unless `--no-agent-teams` was given.
   */
  agentTeams?: boolean;
}

/**
 * Components that can be installed
 * Updated for official format (commands absorbed into skills)
 */
export type { InstallComponent };

/** A file behind a link, which `init` writes last, and which could not be written. */
export interface UnfinishedFile {
  path: string;
  reason: string;
  /** What an update does not write into it, so that only the user can: JSON, or the file to copy */
  byHand?: string;
}

/**
 * Result of installation
 */
export interface InstallResult {
  /** The installation ran to its end. Also true when a part failed: see `failedComponents`, `notWritten` */
  success: boolean;
  /** Path to installed directory */
  installedPath: string;
  /** List of installed components */
  installedComponents: InstallComponent[];
  /** List of skipped components (already exist) */
  skippedComponents: InstallComponent[];
  /** List of backed up paths */
  backedUpPaths: string[];
  /** Any warnings during installation */
  warnings: string[];
  /** Error message if failed */
  error?: string;
  /** Components whose install threw; each also has a warning */
  failedComponents?: InstallComponent[];
  /** Other files that could not be written; each also has a warning */
  notWritten?: string[];
  /** What was replaced file by file, besides `backedUpPaths`; also present after a failure */
  replacedFiles?: ReplacedFiles;
  /** After an install over an existing one */
  hookRetirement?: HookChanges;
  /** What the hooks call that is retired or missing */
  hookCalls?: HookCalls;
  /** True when nothing was done because the config file cannot be read or written */
  configError?: true;
  /** `error` is a complete message: what stopped the installation, and what the project is now */
  isExplained?: true;
  /**
   * After an install over an existing one: files that the preserve settings name, and that were
   * replaced or left in the backup `folder`
   */
  preservedReplaced?: { folder: string; files: ReplacedOldFile[] };
  /** After an install over an existing one: files that are still to be written */
  unfinished?: UnfinishedFile[];
}

/**
 * Template manifest describing available templates
 */
export interface TemplateManifest {
  /** Version of the templates */
  version: string;
  /** Last updated timestamp */
  lastUpdated: string;
  /** Available components */
  components: {
    name: InstallComponent;
    path: string;
    description: string;
    files: number;
  }[];
  /** Source repository */
  source: string;
}

/**
 * Directory structure to create
 * Updated for official format:
 * - agents/ is flat (no subdirectories)
 * - skills/ contains skill directories
 * - commands/ removed (absorbed into skills)
 */
const DEFAULT_LANGUAGE: 'en' | 'ko' = 'en';

/**
 * Get the template directory path from the installed package
 */
export function getTemplateDir(): string {
  const packageRoot = getPackageRoot();
  return join(packageRoot, 'templates');
}

/**
 * Initialize result object for installation
 */
function createInstallResult(targetDir: string): InstallResult {
  return {
    success: false,
    installedPath: targetDir,
    installedComponents: [],
    skippedComponents: [],
    backedUpPaths: [],
    warnings: [],
  };
}

/**
 * Ensure target directory exists
 */
async function ensureTargetDirectory(targetDir: string): Promise<void> {
  const targetExists = await fileExists(targetDir);
  if (!targetExists) {
    await ensureDirectory(targetDir);
  }
}

/**
 * Check for existing files and add warnings if needed
 */
async function checkAndWarnExisting(
  targetDir: string,
  force: boolean,
  backup: boolean,
  result: InstallResult
): Promise<void> {
  if (force || backup) return;

  const existingPaths = await checkExistingPaths(targetDir);
  if (existingPaths.length > 0) {
    const layout = getProviderLayout();
    warn('install.exists', { rootDir: layout.rootDir });
    result.warnings.push(
      `Existing files found: ${existingPaths.join(', ')}. Use --force to overwrite or --backup to backup first.`
    );
  }
}

/**
 * Verify template directory exists
 */
async function verifyTemplateDirectory(): Promise<void> {
  const templateDir = getTemplateDir();
  if (!(await fileExists(templateDir))) {
    throw new Error(`Template directory not found: ${templateDir}`);
  }
}

/**
 * Install all components and track results
 */
async function installAllComponents(
  targetDir: string,
  options: InstallOptions,
  guard: ReplaceGuard,
  result: InstallResult
): Promise<void> {
  const components = options.components || getAllComponents();

  for (const component of components) {
    await installSingleComponent(targetDir, component, options, guard, result);
  }
}

/** A file that is not as it should be is a failure of the install, though the rest goes on. */
function markNotWritten(result: InstallResult, path: string, warning: string): void {
  result.warnings.push(warning);
  result.notWritten = [...new Set([...(result.notWritten ?? []), path])];
}

/** Install a file outside the components: one that cannot be written does not stop the rest. */
async function installFile(
  path: string,
  result: InstallResult,
  write: () => Promise<void>
): Promise<void> {
  try {
    await write();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    markNotWritten(result, path, `Failed to install ${path}: ${message}`);
  }
}

/**
 * Install a single component with error handling
 */
async function installSingleComponent(
  targetDir: string,
  component: InstallComponent,
  options: InstallOptions,
  guard: ReplaceGuard,
  result: InstallResult
): Promise<void> {
  try {
    const installed = await installComponent(targetDir, component, options, guard);
    if (installed) {
      result.installedComponents.push(component);
    } else {
      result.skippedComponents.push(component);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    result.warnings.push(`Failed to install ${component}: ${message}`);
    result.failedComponents = [...(result.failedComponents ?? []), component];
  }
}

/**
 * Install statusline.sh to the target directory and make it executable
 */
async function installStatusline(
  targetDir: string,
  options: InstallOptions,
  guard: ReplaceGuard
): Promise<void> {
  const layout = getProviderLayout();
  const srcPath = resolveTemplatePath(join(layout.rootDir, 'statusline.sh'));
  const destPath = join(targetDir, layout.rootDir, 'statusline.sh');

  if (!(await fileExists(srcPath))) {
    debug('install.statusline_not_found', { path: srcPath });
    return;
  }

  if (await fileExists(destPath)) {
    if (!options.force && !options.backup) {
      debug('install.statusline_skipped', { reason: 'exists' });
      return;
    }
  }

  await guard.copyScript(srcPath, destPath);

  debug('install.statusline_installed', {});
}

/**
 * Install schemas/tool-inputs.json to the target directory (#1770).
 *
 * The shipped schema-validator hook reads `.claude/schemas/tool-inputs.json` and silently
 * no-ops when it is missing, so it must reach user projects. The updater keeps it in sync
 * via ROOT_LEVEL_FILES; this covers `omcustom init`. Existing-file semantics mirror
 * installStatusline: kept unless `force` or `backup` is set.
 */
async function installSchemas(
  targetDir: string,
  options: InstallOptions,
  guard: ReplaceGuard
): Promise<void> {
  const layout = getProviderLayout();
  const relPath = join(layout.rootDir, 'schemas', 'tool-inputs.json');
  const srcPath = resolveTemplatePath(relPath);
  const destPath = join(targetDir, relPath);

  if (!(await fileExists(srcPath))) {
    debug('install.schemas_not_found', { path: srcPath });
    return;
  }

  if (await fileExists(destPath)) {
    if (!options.force && !options.backup) {
      debug('install.schemas_skipped', { reason: 'exists' });
      return;
    }
  }

  await guard.copyFile(srcPath, destPath);
  debug('install.schemas_installed', {});
}

/**
 * Install tests/tsconfig.json to the target directory
 */
async function installTestsConfig(
  targetDir: string,
  options: InstallOptions,
  guard: ReplaceGuard
): Promise<void> {
  const srcPath = resolveTemplatePath(join('tests', 'tsconfig.json'));
  const destPath = join(targetDir, 'tests', 'tsconfig.json');

  if (!(await fileExists(srcPath))) {
    debug('install.tests_config_not_found', { path: srcPath });
    return;
  }

  if (await fileExists(destPath)) {
    if (!options.force && !options.backup) {
      debug('install.tests_config_skipped', { reason: 'exists' });
      return;
    }
  }

  await guard.copyFile(srcPath, destPath);
  debug('install.tests_config_installed', {});
}

const TESTS_CONFIG = 'tests/tsconfig.json';

const settingsLocalName = (): string => `${getProviderLayout().rootDir}/settings.local.json`;

/** What a run of `init` works with. */
interface BaseContext {
  options: InstallOptions;
  /** As read before the first write */
  config: OmccConfig;
  /** The file that `config` was made from */
  configRead: ConfigVersion;
  lockfile: Lockfile | null;
  /** The file that `lockfile` was made from; undefined when it cannot be read */
  lockfileRead: FileRead | undefined;
  settings: SettingsSession;
  result: InstallResult;
}

interface InstallContext extends BaseContext {
  guard: ReplaceGuard;
  /** For the lockfile, when this run wrote the entry document */
  entryHash?: string;
}

/**
 * Everything `init` does to the two settings files, planned: the user's own content stays, the status
 * line and the environment of Agent Teams are added, and the hooks are registered like in an `update`
 * (#1623, #1934). Claude Code loads hooks only from there, not from `.claude/hooks/hooks.json`, so
 * without this step no hook would run. Null when no hooks were or will be installed. `isCopied`: the
 * packaged file takes the place of the one in the project.
 */
async function planSettings(
  { options, config, settings, result }: BaseContext,
  hasHooks: boolean,
  isCopied?: (path: string) => boolean
): Promise<HookPlan | null> {
  const { targetDir } = options;
  const local = settings.file('local');
  reanchorCommands(local);
  ensureStatusLine(local);
  const plan = hasHooks
    ? await planHookRegistration(settings, {
        ...(await hookOptionsOf({ targetDir }, config)),
        ...(isCopied ? { isCopied } : {}),
      })
    : null;
  const { warning } = options.agentTeams ? ensureAgentTeamsEnv(settings.file('shared')) : {};
  if (warning) markNotWritten(result, `${getProviderLayout().rootDir}/settings.json`, warning);
  return plan;
}

/** Say what became of the hooks, after the settings are written. */
async function reportHooks(
  { settings, result }: InstallContext,
  plan: HookPlan | null
): Promise<void> {
  if (plan === null) return;
  const { unregistered, replaced, kept, calls, warnings } = await hookOutcome(settings, plan);
  result.hookCalls = calls;
  result.hookRetirement = { unregistered, replaced, kept };
  result.warnings.push(...warnings);
  if (plan.problem !== undefined) {
    markNotWritten(
      result,
      settingsLocalName(),
      `hooks: ${plan.problem}; missing hooks were NOT installed — fix or move the file, then re-run \`omcustom init\``
    );
  }
}

/** The settings of a first installation, or of one that leaves the existing files where they are. */
async function installSettings(context: InstallContext): Promise<void> {
  const hooksJson = join(context.options.targetDir, getComponentPath('hooks'), 'hooks.json');
  const plan = await planSettings(context, await fileExists(hooksJson));
  const { settings, guard, result } = context;
  await settings.commit(guard);
  for (const { path, advice } of settings.problems) markNotWritten(result, path, advice);
  await reportHooks(context, plan);
}

/**
 * Install entry doc and track result
 */
async function installEntryDocWithTracking(context: InstallContext): Promise<void> {
  const { options, guard, result } = context;
  const language = options.language ?? DEFAULT_LANGUAGE;
  const overwrite = !!(options.force || options.backup);
  const entryHash = await installEntryDoc(options.targetDir, language, guard, overwrite);

  if (entryHash !== null) {
    context.entryHash = entryHash;
    result.installedComponents.push('entry-md');
  } else {
    result.skippedComponents.push('entry-md');
  }
}

/**
 * Update configuration after installation. `config` is the one read before the install began.
 */
async function updateInstallConfig({
  config,
  configRead: version,
  options,
  guard,
  result: { installedComponents, failedComponents = [] },
}: InstallContext): Promise<void> {
  const manifest = await getTemplateManifest();
  config.version = manifest.version;
  config.language = options.language ?? DEFAULT_LANGUAGE;
  config.domain = options.domain;
  config.installedAt = new Date().toISOString();
  config.installedComponents = installedComponents;
  // The next update at this version skips what was installed here (#2127); a failed one is not it
  config.componentVersions = {
    ...Object.fromEntries(
      Object.entries(config.componentVersions ?? {}).filter(
        ([component]) => !(failedComponents as string[]).includes(component)
      )
    ),
    ...Object.fromEntries(
      installedComponents
        .filter((component) => component !== 'entry-md')
        .map((component) => [component, manifest.version])
    ),
  };
  await saveConfig(options.targetDir, config, { version, guard });
}

/**
 * Install Codex CLI if not already installed, adding warnings to result on failure
 */
function installCodexIfNeeded(result: InstallResult): void {
  if (!isCodexInstalled()) {
    info('install.codex_installing');
    const codexInstalled = installCodex();
    if (codexInstalled) {
      info('install.codex_success');
    } else {
      result.warnings.push(
        'Codex CLI installation failed — install manually: npm install -g @openai/codex'
      );
    }
  } else {
    info('install.codex_already');
  }
}

/** Generate the lockfile for three-way merge support (#316). */
async function writeNewLockfile({
  options: { targetDir },
  lockfile,
  lockfileRead: read,
  guard,
  entryHash,
}: InstallContext): Promise<void> {
  const { fileCount, warning } = await generateAndWriteLockfileForDir(targetDir, {
    shippedBaseline: lockfile,
    entryHash,
    asInstalled: true,
    guard,
    read,
  });
  if (warning) throw new Error(warning);
  info('install.lockfile_generated', { files: String(fileCount) });
}

/**
 * Install oh-my-customcode templates to target directory
 */
export async function install(options: InstallOptions): Promise<InstallResult> {
  const { targetDir } = options;
  const result = createInstallResult(targetDir);
  const domain = normalizeDomain(options.domain, (unknown) =>
    result.warnings.push(i18n.t('domainUnknown', { domain: unknown }))
  );
  const run = (): Promise<void> => runInstall({ ...options, domain }, result);
  try {
    await ensureTargetDirectory(targetDir);
    await lockProject(targetDir, 'init', run, { marker: 'allow' });
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
  }
  return result;
}

/** The installation itself; every outcome, also a failure, goes into `result`. */
async function runInstall(options: InstallOptions, result: InstallResult): Promise<void> {
  const { targetDir } = options;
  try {
    const earlier = await rollbackInit(targetDir);
    if (earlier !== null) {
      result.warnings.push(
        [i18n.t('init.rolledBackEarlier'), ...rolledBackText(earlier)].join('\n')
      );
    }
    info('install.start', { targetDir });
    // Before anything moves: the config is read once, and rewritten at the end of the install
    const { config, version: configRead } = await readConfig(targetDir);
    await assertConfigWritable(targetDir);
    await assertOwnFilesSeparate(targetDir).catch((err: Error) => {
      throw new InitStoppedError(err.message);
    });
    const { lockfile, read: lockfileRead } = await readLockfileFile(targetDir);
    const settings = await openSettings(targetDir);
    const base = { options, config, configRead, lockfile, lockfileRead, settings, result };
    if (options.backup && (await hasInstallation(targetDir))) await reinstall(base);
    else await installFresh(base);
    result.success = true;
    // A file that could not be written is named by the caller
    const isComplete = !result.failedComponents && !result.notWritten && !result.unfinished;
    if (isComplete) success('install.success');
  } catch (err) {
    result.error = err instanceof Error ? err.message : String(err);
    if (err instanceof ConfigError) result.configError = true;
    if (err instanceof InitStoppedError || err instanceof RollbackError) result.isExplained = true;
  }
}

const PACKAGE_FILES: GuardOptions = { writesToo: isLeftToOther, isPackaged: () => true };

const newGuard = (targetDir: string, backup: RunBackup, formerModes?: Map<string, number>) =>
  new ReplaceGuard(targetDir, backup, { ...PACKAGE_FILES, formerModes });

/** Everything but the settings, the config and the lockfile. */
async function installFiles(
  { options, guard, result }: InstallContext,
  isSelected: (path: string) => boolean = () => true
): Promise<void> {
  const { targetDir } = options;
  const { rootDir } = getProviderLayout();
  await installAllComponents(targetDir, options, guard, result);
  const files: Array<[string, () => Promise<void>]> = [
    [`${rootDir}/statusline.sh`, () => installStatusline(targetDir, options, guard)],
    [`${rootDir}/schemas`, () => installSchemas(targetDir, options, guard)],
    [TESTS_CONFIG, () => installTestsConfig(targetDir, options, guard)],
  ];
  for (const [path, write] of files) if (isSelected(path)) await installFile(path, result, write);
}

/** Install where nothing is, or beside existing files that stay unless `force` is set. */
async function installFresh(base: BaseContext): Promise<void> {
  const { options, result } = base;
  const { targetDir } = options;
  const { backupDirPrefix, rootDir, entryFile } = getProviderLayout();
  const guard = newGuard(targetDir, new RunBackup(targetDir, backupDirPrefix));
  const context: InstallContext = { ...base, guard };
  try {
    // The settings writers below would follow the link
    const outside = await outsideFolderReason(targetDir, join(targetDir, rootDir));
    if (outside !== null) throw new Error(outside);
    await checkAndWarnExisting(targetDir, !!options.force, !!options.backup, result);
    await verifyTemplateDirectory();
    await installFiles(context);
    await installFile(entryFile, result, () => installEntryDocWithTracking(context));
    await installSettings(context);
    await updateInstallConfig(context);
    await writeNewLockfile(context).catch((err: Error) => {
      markNotWritten(result, LOCKFILE_NAME, err.message);
    });
    // Install Codex CLI for AI-assisted development
    installCodexIfNeeded(result);
  } finally {
    if (guard.replaced?.files.length) await ensureBackupGitignore(targetDir, { guard });
    if (guard.replaced) result.replacedFiles = guard.replaced;
  }
}

/** Whether there is something that a new installation moves away. A broken link counts. */
async function hasInstallation(targetDir: string): Promise<boolean> {
  const { entryFile, rootDir } = getProviderLayout();
  for (const path of [rootDir, 'guides']) {
    if ((await lstatOrNull(join(targetDir, path))) !== null) return true;
  }
  return (await lstatOrNull(join(targetDir, entryFile)))?.isFile() === true;
}

/** Throws for the first thing that `result` says went wrong. */
function assertAllInstalled({ failedComponents, notWritten, warnings }: InstallResult): void {
  if (failedComponents || notWritten) throw new Error(warnings.at(-1) ?? 'not everything is there');
}

/**
 * Install over an existing installation: plan, move the old files away, install, read back, and only
 * then give the old state up. Whatever fails before that puts the old files back. What lies behind
 * a link of the user, or outside of the moved folders, is written last, like in an update.
 */
async function reinstall(base: BaseContext): Promise<void> {
  const { options, lockfile, settings, result } = base;
  const { targetDir } = options;
  const { backupDirPrefix } = getProviderLayout();
  const components = options.components ?? getAllComponents();

  await assertPackageComplete(components);
  const refused = settings.problems.map(({ advice }) => withFolder(advice, targetDir));
  if (refused.length > 0) throw new InitStoppedError(refused.join('\n'));
  const split = settings.files.find((file) => settings.isSplit(file));
  if (split !== undefined) {
    const names = split.names.map(settingsPathOf).join(', ');
    throw new InitStoppedError(i18n.t('settingsSplit', { names }));
  }
  const hookPlan = await planSettings(base, components.includes('hooks'), () => true);
  const plan = await planReinstall(targetDir, settings, lockfile);
  const roots = await findRoots(targetDir);
  const formerModes = await readModes(
    targetDir,
    roots.map(({ path }) => path)
  );

  const transaction = await InitTransaction.begin(targetDir, backupDirPrefix, roots).catch(
    (err: unknown) => {
      throw new InitStoppedError(err instanceof Error ? err.message : String(err));
    }
  );
  const backup = new RunBackup(targetDir, backupDirPrefix, 'changed', transaction.folder);
  const installed = createInstallResult(targetDir);
  const guard = newGuard(targetDir, backup, formerModes);
  const context: InstallContext = { ...base, guard, result: installed };
  const isRoot = (path: string): boolean =>
    roots.some((root) => path === root.path || path.startsWith(`${root.path}/`));
  try {
    await transaction.moveAway();
    settings.markMoved();
    await assertMovedAsRead(context, plan, transaction);
    await replaceRoots(context, { plan, transaction, isRoot });
    await transaction.commit();
  } catch (err) {
    await goBack(targetDir, err);
  }

  result.installedComponents = installed.installedComponents;
  result.skippedComponents = installed.skippedComponents;
  result.warnings.push(...installed.warnings);
  result.backedUpPaths = [transaction.folder];
  info('install.backup', { path: transaction.folder });
  await finishReinstall({ ...context, result }, { hookPlan, plan, transaction, isRoot });
}

const isSameRead = (one: Buffer | null, other: Buffer | null): boolean =>
  one === null || other === null ? one === other : one.equals(other);

/**
 * Throws when the old config, lockfile or settings are not what was read before the plan. The ones that
 * have moved are written as new files from now on: nothing else may be in their place.
 */
async function assertMovedAsRead(
  context: InstallContext,
  plan: ReinstallPlan,
  transaction: InitTransaction
): Promise<void> {
  const { configRead, lockfileRead, settings } = context;
  await settings.assertMovedAsRead((place) => placeNow(plan, transaction, place));
  const gone: FileRead = { bytes: null };
  for (const { path, stored } of transaction.roots) {
    if (path !== CONFIG_FILE && path !== LOCKFILE_NAME) continue;
    const { bytes } = await readUserFile(join(transaction.folder, stored));
    const read = path === CONFIG_FILE ? configRead : lockfileRead;
    if (read !== undefined && !isSameRead(bytes, read.bytes)) {
      throw new Error(`${path}: ${new ChangedMeanwhileError().message}`);
    }
    if (path === CONFIG_FILE) context.configRead = gone;
    else context.lockfileRead = gone;
  }
}

/** Look again at a config or lockfile whose link leads through a folder that was made again. */
async function readRebuilt(context: InstallContext, { rebuilt }: ReinstallPlan): Promise<void> {
  const { targetDir } = context.options;
  const readAgain = async (path: string, read: FileRead): Promise<FileRead> => {
    const now = await readUserFile(join(targetDir, path));
    if (isSameRead(now.bytes, read.bytes)) return now;
    throw new Error(`${path}: ${new ChangedMeanwhileError().message}`);
  };
  if (rebuilt.includes(CONFIG_FILE)) {
    context.configRead = await readAgain(CONFIG_FILE, context.configRead);
  }
  if (rebuilt.includes(LOCKFILE_NAME) && context.lockfileRead !== undefined) {
    context.lockfileRead = await readAgain(LOCKFILE_NAME, context.lockfileRead);
  }
}

interface ReinstallWork {
  plan: ReinstallPlan;
  transaction: InitTransaction;
  /** Whether the old file at a path has moved away */
  isRoot: (path: string) => boolean;
}

/** Make the new installation in the place of the old one, complete and read back. */
async function replaceRoots(
  context: InstallContext,
  { plan, transaction, isRoot }: ReinstallWork
): Promise<void> {
  const { options, guard, settings, result } = context;
  const { targetDir } = options;
  const { entryFile } = getProviderLayout();
  await installFiles(context, (path) => isRoot(path));
  assertAllInstalled(result);
  result.warnings.push(...(await putBack(targetDir, plan, transaction, guard)));
  await readRebuilt(context, plan);
  // After the skills are back, which it counts
  if (isRoot(entryFile)) await installEntryDocWithTracking(context);

  await settings.restoreOutsideLinks(guard);
  await settings.commit(guard, (file) => settings.isInRoots(file));
  const [problem] = settings.problems;
  if (problem !== undefined) throw new Error(problem.problem);

  if (isRoot(CONFIG_FILE)) await updateInstallConfig(context);
  if (isRoot(LOCKFILE_NAME)) await writeNewLockfile(context);
  await verifyReinstall(targetDir, plan);
}

/** Put the old installation back after `cause`, and throw what to tell the user. */
async function goBack(targetDir: string, cause: unknown): Promise<never> {
  const reason = cause instanceof Error ? cause.message : String(cause);
  const undone = await rollbackInit(targetDir).catch((err: unknown) => {
    // Both: the first failure can be the reason for the second one
    throw new RollbackError(`${reason}\n${err instanceof Error ? err.message : String(err)}`);
  });
  const text = i18n.t('init.rolledBack', { reason });
  throw new RollbackError([text, ...(undone ? rolledBackText(undone) : [])].join('\n'));
}

/** What is left when the new installation is in place. A failure here is named, and undoes nothing. */
async function finishReinstall(
  context: InstallContext,
  { hookPlan, plan, transaction, isRoot }: ReinstallWork & { hookPlan: HookPlan | null }
): Promise<void> {
  const { options, guard, settings, result } = context;
  const { targetDir } = options;
  const { entryFile } = getProviderLayout();
  const leave = (path: string, reason: string, byHand?: string): void => {
    result.unfinished = [
      ...(result.unfinished ?? []),
      { path, reason, ...(byHand === undefined ? {} : { byHand }) },
    ];
  };
  const finish = async (path: string, write: () => Promise<void>, byHand?: string) => {
    if (isRoot(path)) return;
    await write().catch((err: Error) => leave(path, err.message, byHand));
  };
  await finish(entryFile, () => installEntryDocWithTracking(context));
  const testsConfig = resolveTemplatePath(TESTS_CONFIG);
  await finish(TESTS_CONFIG, () => installTestsConfig(targetDir, options, guard), testsConfig);
  await settings.commit(guard, (file) => !settings.isInRoots(file));
  const stopped = settings.files.find(({ problem }) => problem !== undefined);
  for (const file of settings.files) {
    const isUntried = settings.untried.includes(file);
    const reason = isUntried
      ? i18n.t('settingsNotTried', { path: stopped?.path ?? '' })
      : file.problem;
    if (reason === undefined) continue;
    // An update registers the hooks, but not these
    const { env, statusLine } = settings.addedKeys(file);
    leave(file.path, reason, env || statusLine ? JSON.stringify({ env, statusLine }) : undefined);
  }
  const { language, domain } = options;
  const chosen = JSON.stringify({ language, domain });
  await finish(CONFIG_FILE, () => updateInstallConfig(context), chosen);
  await finish(LOCKFILE_NAME, () => writeNewLockfile(context));
  await reportHooks(context, hookPlan);

  await namePreserved(context, plan, transaction);
  await ensureBackupGitignore(targetDir, { guard });
  if (guard.replaced) result.replacedFiles = guard.replaced;
  // Install Codex CLI for AI-assisted development
  installCodexIfNeeded(result);
}

/**
 * Finish the backup, and say in the result which files the preserve settings name although this
 * installation has not kept them.
 */
async function namePreserved(
  { options: { targetDir }, config, result }: InstallContext,
  plan: ReinstallPlan,
  transaction: InitTransaction
): Promise<void> {
  const manifest = await loadCustomizationManifest(targetDir).catch(() => null);
  const entries = listPreserveEntries(config, manifest);
  const files = await findReplacedOldFiles(targetDir, plan, transaction, entries);
  const { collided, unchanged } = await nameBackup(transaction);
  if (files.length === 0) return;
  const names = new Map(collided.map(({ stored, original }) => [original, stored]));
  for (const name of unchanged) names.set(name, name);
  const nameNow = (name: string): string =>
    isAbsolute(name) || !isInstructionFileName(basename(name))
      ? name
      : (names.get(name) ?? `${name}.backup`);
  result.preservedReplaced = {
    folder: transaction.folder,
    files: files.map(({ path, backup }) => ({ path, backup: nameNow(backup) })),
  };
}

/** Take the names from the instruction files in the backup under which they would be loaded. */
async function nameBackup({ folder, roots, moved }: InitTransaction): Promise<NestedRenameResult> {
  const nested: NestedRenameResult = { renamed: 0, collided: [], unchanged: [] };
  for (const { stored } of roots) {
    const place = join(folder, stored);
    // Behind a link are the files of the user, not a backup
    if (!(await lstatOrNull(place).catch(() => null))?.isDirectory()) continue;
    const { renamed, collided, unchanged } = await renameNestedInstructionFilesDetailed(place);
    nested.renamed += renamed;
    nested.unchanged.push(...unchanged.map((name) => join(stored, name)));
    for (const { stored: name, original } of collided) {
      nested.collided.push({ stored: join(stored, name), original: join(stored, original) });
    }
  }
  logBackupRestoreHint(folder, moved, nested.renamed, nested.collided);
  return nested;
}

/**
 * Copy templates from package to target directory
 */
export async function copyTemplates(
  targetDir: string,
  templatePath: string,
  options?: { overwrite?: boolean; preserveSymlinks?: boolean }
): Promise<void> {
  const { backupDirPrefix } = getProviderLayout();
  await ensureTargetDirectory(targetDir);
  await lockProject(targetDir, 'copyTemplates', async () => {
    const guard = new ReplaceGuard(targetDir, new RunBackup(targetDir, backupDirPrefix), {
      ...PACKAGE_FILES,
      isCovered: (linked) =>
        !relative(templatePath, linked).startsWith('..') &&
        statSync(resolveTemplatePath(linked), { throwIfNoEntry: false })?.isFile() === true,
    });
    await guard.tellCallerAfter(() =>
      guard.copyTree(resolveTemplatePath(templatePath), join(targetDir, templatePath), {
        overwrite: options?.overwrite ?? false,
        preserveTimestamps: true,
      })
    );
  });
}

/**
 * Create the directory structure for oh-my-customcode
 */
export async function createDirectoryStructure(targetDir: string): Promise<void> {
  const layout = getProviderLayout();
  await ensureTargetDirectory(targetDir);
  await lockProject(targetDir, 'createDirectoryStructure', async () => {
    for (const dir of layout.directoryStructure) {
      await makeProjectFolder(targetDir, join(targetDir, dir));
    }
  });
}

/**
 * Get the template manifest
 */
export async function getTemplateManifest(): Promise<TemplateManifest> {
  const packageRoot = getPackageRoot();
  const layout = getProviderLayout();
  const manifestPath = join(packageRoot, 'templates', layout.manifestFile);

  if (await fileExists(manifestPath)) {
    return readJsonFile<TemplateManifest>(manifestPath);
  }

  // Return default manifest if not found
  return {
    version: '0.0.0',
    lastUpdated: new Date().toISOString(),
    components: getAllComponents().map((name) => ({
      name,
      path: getComponentPath(name),
      description: `${name} component`,
      files: 0,
    })),
    source: 'https://github.com/baekenough/oh-my-customcode',
  };
}

/**
 * Get all available components
 * Updated: commands removed (absorbed into skills)
 */
function getAllComponents(): InstallComponent[] {
  return ['rules', 'agents', 'skills', 'guides', 'hooks', 'contexts'];
}

/**
 * Install skills directory with scope-based filtering.
 * Skills with scope: package are excluded from installation.
 */
async function installSkillsWithScopeFilter(
  srcPath: string,
  destPath: string,
  guard: ReplaceGuard
): Promise<void> {
  const entries = (await readdir(srcPath)).sort();

  for (const entry of entries) {
    const entrySrcPath = join(srcPath, entry);
    if (!(await stat(entrySrcPath)).isDirectory()) continue;

    const skillMdPath = join(entrySrcPath, 'SKILL.md');
    if (await fileExists(skillMdPath)) {
      const content = await fsReadFile(skillMdPath, 'utf-8');
      const scope = getSkillScope(content);
      if (!shouldInstallSkill(scope)) {
        debug('install.skill_scope_excluded', { skill: entry, scope });
        continue;
      }
    }

    await copyDirectory(entrySrcPath, join(destPath, entry), {
      overwrite: true,
      preserveTimestamps: true,
      guard,
    });
  }
}

/**
 * Install agents directory with domain-based filtering.
 * When a domain filter is set, agents whose domain does not match and is not 'universal'
 * are excluded. When no domain filter is set, all agents are installed (backward compatible).
 */
async function installAgentsWithDomainFilter(
  srcPath: string,
  destPath: string,
  options: InstallOptions,
  guard: ReplaceGuard
): Promise<void> {
  const entries = (await readdir(srcPath)).sort();

  for (const entry of entries) {
    const entrySrcPath = join(srcPath, entry);
    const entryStat = await stat(entrySrcPath);

    // Handle subdirectories (e.g., souls/) by copying them as-is
    if (entryStat.isDirectory()) {
      await copyDirectory(entrySrcPath, join(destPath, entry), {
        overwrite: true,
        preserveTimestamps: true,
        guard,
      });
      continue;
    }

    if (!entry.endsWith('.md')) continue;

    if (options.domain) {
      const content = await fsReadFile(entrySrcPath, 'utf-8');
      const agentDomain = getAgentDomain(content);
      if (!shouldInstallAgent(agentDomain, options.domain)) {
        debug('install.agent_domain_excluded', { agent: entry, domain: agentDomain });
        continue;
      }
    }

    await guard.copyEntry(entrySrcPath, join(destPath, entry));
  }
}

/**
 * Install a single component
 */
async function installComponent(
  targetDir: string,
  component: InstallComponent,
  options: InstallOptions,
  guard: ReplaceGuard
): Promise<boolean> {
  if (component === 'entry-md') {
    return false;
  }

  const templatePath = getComponentPath(component);
  const destPath = join(targetDir, templatePath);
  const destExists = await fileExists(destPath);

  // Skip if exists and not forcing/backing up
  if (destExists && !options.force && !options.backup) {
    debug('install.component_skipped', { component });
    return false;
  }

  const srcPath = resolveTemplatePath(templatePath);
  if (!(await fileExists(srcPath))) {
    warn('install.template_not_found', { component, path: srcPath });
    return false;
  }

  // Every file that can be written is; then the component fails when one could not
  await guard.all(async () => {
    if (!(await guard.enterDirectory(destPath))) return;
    if (component === 'skills') {
      await installSkillsWithScopeFilter(srcPath, destPath, guard);
    } else if (component === 'agents') {
      await installAgentsWithDomainFilter(srcPath, destPath, options, guard);
    } else {
      await copyDirectory(srcPath, destPath, { overwrite: true, preserveTimestamps: true, guard });
    }
  });
  debug('install.component_installed', { component });
  return true;
}

/**
 * Install entry doc with the selected language
 *
 * Reads the template, injects dynamic git workflow section, and writes it to target inside the
 * managed markers, so the first `omcustom update` replaces only the managed block (#1991). Returns the
 * hash of that block, or null when nothing was written.
 */
async function installEntryDoc(
  targetDir: string,
  language: 'en' | 'ko',
  guard: ReplaceGuard,
  overwrite = false
): Promise<string | null> {
  const layout = getProviderLayout();
  const templateFile = getEntryTemplateName(language);
  const srcPath = resolveTemplatePath(templateFile);
  const destPath = join(targetDir, layout.entryFile);

  // Check if source template exists
  if (!(await fileExists(srcPath))) {
    warn('install.entry_md_not_found', { language, path: srcPath, entry: layout.entryFile });
    return null;
  }

  // Check if destination exists and we're not overwriting
  const destExists = await fileExists(destPath);
  if (destExists && !overwrite) {
    debug('install.entry_md_skipped', { reason: 'exists', language, entry: layout.entryFile });
    return null;
  }

  // Read template, inject git workflow, write to destination
  let content = injectGitWorkflowSection(await fsReadFile(srcPath, 'utf-8'), targetDir, language);

  // The template states the shipped count; package-scope skills are not installed (#1937).
  const skills = await listSkills(join(targetDir, layout.rootDir, 'skills'));
  content = withCounts(content, await countsFor(skills.length));

  // Read last: what somebody writes into it from now on is noticed. One that appeared since it was
  // looked for is not read: nobody asked to replace it
  const old = destExists ? await readUserFile(destPath) : { bytes: null };
  const { bytes: read, place }: FileRead = old;
  await guard.replaceText(destPath, { read, place, next: wrapInManagedMarkers(content) });
  debug('install.entry_md_installed', { language, entry: layout.entryFile });
  return managedEntryHash(`${content}\n`);
}

/**
 * Check which installation paths already exist
 * Updated: paths now under provider root for official format
 */
async function checkExistingPaths(targetDir: string): Promise<string[]> {
  const layout = getProviderLayout();
  const pathsToCheck = [layout.entryFile, layout.rootDir, 'guides'];

  const existingPaths: string[] = [];

  for (const relativePath of pathsToCheck) {
    const fullPath = join(targetDir, relativePath);
    if (await fileExists(fullPath)) {
      existingPaths.push(relativePath);
    }
  }

  return existingPaths;
}
