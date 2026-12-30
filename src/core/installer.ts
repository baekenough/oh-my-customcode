/**
 * Installer module - Install/copy templates
 */

import { readFile as fsReadFile, lstat, readdir, rename, stat } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import {
  copyDirectory,
  ensureDirectory,
  fileExists,
  getPackageRoot,
  type JsonTextFormat,
  parseJsonText,
  readJsonFile,
  readTextFile,
  resolveTemplatePath,
  stringifyJson,
} from '../utils/fs.js';
import { debug, error, info, success, warn } from '../utils/logger.js';
import { parseJson } from '../utils/parse.js';
import { ensureAgentTeamsEnv } from './agent-teams-env.js';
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
  loadConfig,
  type OmccConfig,
  saveConfig,
} from './config.js';
import { wrapInManagedMarkers } from './entry-merger.js';
import {
  cleanupPreservation,
  extractCriticalFiles,
  type PreservationResult,
  readModes,
  restoreCriticalFiles,
  restoreLinks,
} from './file-preservation.js';
import { injectGitWorkflowSection } from './git-workflow.js';
import { migrateHookCommands, NEW_STATUSLINE_COMMAND } from './hook-command-migration.js';
import { type HookChanges, registerMissingHooks } from './hook-registration.js';
import {
  getComponentPath,
  getEntryTemplateName,
  getProviderLayout,
  type InstallComponent,
} from './layout.js';
import {
  generateAndWriteLockfileForDir,
  isShippedPath,
  LOCKFILE_NAME,
  type Lockfile,
  readLockfile,
} from './lockfile.js';
import {
  lstatOrNull,
  makeProjectFolder,
  outsideFolderReason,
  stricterMode,
  writeSettingsFile,
} from './project-path.js';
import { type ReplacedFiles, ReplaceGuard, RunBackup, retiredBackupPath } from './replace-guard.js';
import {
  countSkillDirectories,
  getAgentDomain,
  getSkillScope,
  shouldInstallAgent,
  shouldInstallSkill,
  withDeployedSkillCount,
} from './scope-filter.js';
import { hookOptionsOf } from './updater.js';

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
   * When undefined, all agents are installed (backward compatible).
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

/**
 * Result of installation
 */
export interface InstallResult {
  /** Whether installation was successful */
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
  /** True when nothing was done because the config file cannot be read or written */
  configError?: true;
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
 * Handle backup of existing installation
 */
async function handleBackup(
  targetDir: string,
  shouldBackup: boolean,
  guard: ReplaceGuard,
  formerModes: Map<string, number>,
  result: InstallResult
): Promise<PreservationResult | null> {
  if (!shouldBackup) return null;

  const layout = getProviderLayout();
  const rootDir = join(targetDir, layout.rootDir);

  // Extract critical user files BEFORE backup moves .claude/ away
  let preservation: PreservationResult | null = null;
  if (await fileExists(rootDir)) {
    const { createTempDir } = await import('../utils/fs.js');
    const tempDir = await createTempDir('omcustom-preserve-');
    preservation = await extractCriticalFiles(rootDir, tempDir);

    if (preservation.extractedFiles.length > 0 || preservation.extractedDirs.length > 0) {
      info('install.preserved', {
        files: String(preservation.extractedFiles.length),
        dirs: String(preservation.extractedDirs.length),
      });
    }
  }

  const modes = await readModes(targetDir, [layout.rootDir, 'guides', layout.entryFile]);
  for (const [path, mode] of modes) formerModes.set(path, mode);

  const backupPaths = await backupExistingInstallation(targetDir, guard.backup);
  result.backedUpPaths.push(...backupPaths);
  if (backupPaths.length > 0) {
    info('install.backup', { path: backupPaths[0] });
  }

  if (preservation) await restoreLinks(rootDir, preservation, guard);
  return preservation;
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

/** The mode for a new settings file where the user had one that moved into the backup. */
function formerSettingsMode(
  formerModes: ReadonlyMap<string, number>,
  path: string
): number | undefined {
  const former = formerModes.get(path);
  return former === undefined ? undefined : stricterMode(former, 0o644);
}

const settingsLocalName = (): string => `${getProviderLayout().rootDir}/settings.local.json`;

/** Default refreshInterval (seconds) backfilled into an existing statusLine. */
const STATUSLINE_REFRESH_INTERVAL = 10;

/**
 * Update the statusLine of an existing settings.local.json object in place:
 * re-anchor the exact old default command only (#1769, custom commands are untouched) and
 * backfill a missing refreshInterval. Reports which changes were applied.
 */
function updateExistingStatusLine(existing: Record<string, unknown>): {
  commandMigrated: boolean;
  refreshIntervalAdded: boolean;
} {
  const migrated = migrateHookCommands({ statusLine: existing.statusLine });
  const commandMigrated = migrated.rewritten > 0;
  if (commandMigrated) {
    existing.statusLine = migrated.settings.statusLine;
  }
  const sl = existing.statusLine as Record<string, unknown>;
  const refreshIntervalAdded = sl.refreshInterval === undefined;
  if (refreshIntervalAdded) {
    sl.refreshInterval = STATUSLINE_REFRESH_INTERVAL;
  }
  return { commandMigrated, refreshIntervalAdded };
}

/**
 * Merge the statusLine configuration into an existing, parsed settings.local.json
 * (adds a missing statusLine; otherwise re-anchors the exact old default and backfills
 * refreshInterval) and write the file back only when something changed, preserving the
 * file's BOM / trailing-newline conventions.
 */
async function mergeStatusLineIntoExisting(
  settingsPath: string,
  existing: Record<string, unknown>,
  format: JsonTextFormat,
  defaults: { statusLine: Record<string, unknown> }
): Promise<void> {
  if (!existing.statusLine) {
    existing.statusLine = defaults.statusLine;
    await writeSettingsFile(settingsPath, stringifyJson(existing, format));
    debug('install.settings_local_merged', {});
    return;
  }

  const { commandMigrated, refreshIntervalAdded } = updateExistingStatusLine(existing);
  if (!commandMigrated && !refreshIntervalAdded) {
    debug('install.settings_local_skipped', { reason: 'statusLine exists' });
    return;
  }

  await writeSettingsFile(settingsPath, stringifyJson(existing, format));
  if (commandMigrated) {
    debug('install.settings_local_statusline_migrated', {});
  }
  if (refreshIntervalAdded) {
    debug('install.settings_local_refreshInterval_added', {});
  }
}

/**
 * Create or merge settings.local.json with statusLine configuration
 */
async function installSettingsLocal(
  targetDir: string,
  formerModes: ReadonlyMap<string, number>,
  result: InstallResult
): Promise<void> {
  const layout = getProviderLayout();
  const settingsPath = join(targetDir, layout.rootDir, 'settings.local.json');

  const statusLineConfig = {
    statusLine: {
      type: 'command' as const,
      command: NEW_STATUSLINE_COMMAND,
      padding: 0,
      refreshInterval: STATUSLINE_REFRESH_INTERVAL,
    },
  };

  if (await fileExists(settingsPath)) {
    try {
      // parseJsonText tolerates a leading UTF-8 BOM (JSON.parse alone rejects it) and reports
      // the file's text conventions so the write-back keeps them.
      const { data: existing, format } = parseJsonText<Record<string, unknown>>(
        await readTextFile(settingsPath)
      );
      await mergeStatusLineIntoExisting(settingsPath, existing, format, statusLineConfig);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const warning = `Failed to parse existing settings.local.json, skipping statusLine config: ${reason}`;
      markNotWritten(result, settingsLocalName(), warning);
    }
    return;
  }

  // As private as the one that is restored into it afterwards, also when that fails
  await writeSettingsFile(settingsPath, JSON.stringify(statusLineConfig, null, 2), {
    mode: formerSettingsMode(formerModes, settingsLocalName()),
  });
  debug('install.settings_local_created', {});
}

/**
 * Merge hooks.json wiring into settings.local.json (#1623).
 *
 * `.claude/hooks/hooks.json` is a human-readable declarative source, not a path CC
 * actually loads hooks from (see hook-wiring-research.md §A/§B). CC only recognizes
 * the `hooks` key inside `settings.json` / `settings.local.json`. Without this step,
 * every hook in `hooks.json` is copied to disk but never fires for end users running
 * `omcustom init`.
 *
 * Runs after the restore of `--backup`, on the user's own settings files, through the same
 * {@link registerMissingHooks} as `update`: the user's hooks and edits stay, omcustom's outdated
 * registrations go, and what is missing is added. A settings file that cannot be parsed is left
 * byte-identical and a warning is returned instead (#1768).
 *
 * A file that a settings file still names, but this release does not ship, moved into the backup with
 * everything else, the user's own scripts too: it is put back, so that no registration points at a
 * missing file.
 *
 * Skipped when the hooks component was not installed (hooks.json absent at the
 * target path) — e.g. `--components` excludes `hooks`, or the hooks template is
 * missing from this package build.
 */
async function installHooksSettings(
  targetDir: string,
  config: OmccConfig,
  guard: ReplaceGuard,
  result: InstallResult
): Promise<void> {
  const hooksJsonPath = join(targetDir, getComponentPath('hooks'), 'hooks.json');

  if (!(await fileExists(hooksJsonPath))) {
    debug('install.hooks_settings_skipped', { reason: 'hooks.json not installed' });
    return;
  }

  const formerPlace = (path: string): string => join(guard.backup.dir, retiredBackupPath(path));
  try {
    const { rootDir } = getProviderLayout();
    const former = formerPlace(rootDir);
    const outcome = await registerMissingHooks(targetDir, {
      ...(await hookOptionsOf({ targetDir }, config)),
      formerPlace,
      formerFiles: (await listFiles(former)).map((path) => join(rootDir, relative(former, path))),
    });
    const { unregistered, replaced, kept, problem } = outcome;
    result.hookRetirement = { unregistered, replaced, kept };
    result.warnings.push(...outcome.warnings);
    if (problem !== undefined) {
      markNotWritten(
        result,
        settingsLocalName(),
        `hooks: ${problem}; missing hooks were NOT installed — fix or move the file, then re-run \`omcustom init\``
      );
    }
    for (const [path, files] of outcome.inUse) {
      await putScriptBack(targetDir, path, files, formerPlace(path), guard, result);
    }
    debug('install.hooks_settings_merged', {});
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const warning = `Failed to merge hooks into settings.local.json: ${message}`;
    markNotWritten(result, settingsLocalName(), warning);
    warn('install.hooks_settings_failed', { error: message });
  }
}

/** The files below a folder; links are not followed, and a folder that cannot be read has none. */
async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  const nested = entries.map((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? listFiles(path) : [path];
  });
  return (await Promise.all(nested)).flat();
}

/** Put a file back from the backup while a settings file still names it. */
async function putScriptBack(
  targetDir: string,
  path: string,
  files: readonly string[],
  original: string,
  guard: ReplaceGuard,
  result: InstallResult
): Promise<void> {
  const script = join(targetDir, path);
  // A link is what the user has there, whatever it leads to
  if ((await lstatOrNull(script)) !== null || (await lstatOrNull(original)) === null) return;
  try {
    await guard.copyFile(original, script);
    result.warnings.push(
      `${path} is not shipped, but was put back from the backup: still named in ${files.join(' and ')}, or that file cannot be read`
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    markNotWritten(
      result,
      path,
      `Failed to put ${path} back: ${message}. The original is in ${original}`
    );
  }
}

/**
 * Enable Claude Code Agent Teams in the project settings.json (#1934).
 *
 * MUST run after the `--backup` restore step: settings.json is a critical file that is moved
 * away with `.claude/` and restored afterwards, and restoreCriticalFiles() deep-merges the
 * user's old file over whatever is already there with the user's values winning. A write made
 * before the restore could be silently replaced (e.g. by a user `"env": null`) or could stand
 * in for a settings.json that restore failed to bring back; running last lets the helper see
 * the final user-owned content and merge into it (or warn and leave it alone).
 *
 * No-op unless `options.agentTeams` is true (the `--no-agent-teams` opt-out).
 */
async function installAgentTeamsEnv(
  targetDir: string,
  options: InstallOptions,
  formerModes: ReadonlyMap<string, number>,
  result: InstallResult
): Promise<void> {
  if (!options.agentTeams) {
    return;
  }

  const layout = getProviderLayout();
  const settingsPath = join(targetDir, layout.rootDir, 'settings.json');
  // The user has one that could not be restored: a new one would take its place
  if (result.notWritten?.includes(`${layout.rootDir}/settings.json`)) return;
  const mode = formerSettingsMode(formerModes, `${layout.rootDir}/settings.json`);
  const outcome = await ensureAgentTeamsEnv(settingsPath, mode);

  // Surfaced through result.warnings only: init prints them, and logger.ts has no message
  // entry for this step (an unknown logger key would print as a raw key).
  if (outcome.warning) {
    markNotWritten(result, `${layout.rootDir}/settings.json`, outcome.warning);
  }
}

/** UTF-8 byte order mark, as decoded by readFile(..., 'utf-8'). */
const BOM = '\uFEFF';

/**
 * Re-anchor cwd-relative omcustom hook commands in settings.local.json after the
 * `--backup` restore step (#1767).
 *
 * restoreCriticalFiles() deep-merges the user's OLD settings.local.json over the freshly
 * written one with preserved values winning and arrays replaced, so per-event hook arrays
 * from the old file bring back old relative commands. Rewrite-only: nothing is added or
 * removed, and the file is written back only when at least one command changed.
 */
export async function migrateRestoredHookCommands(
  targetDir: string,
  result: InstallResult
): Promise<void> {
  const layout = getProviderLayout();
  const settingsPath = join(targetDir, layout.rootDir, 'settings.local.json');

  if (!(await fileExists(settingsPath))) {
    return;
  }

  try {
    const raw = await readTextFile(settingsPath);
    // Strip a leading UTF-8 BOM before parsing (JSON.parse rejects it), and re-emit the same
    // byte-order mark and trailing newline on write so the file keeps its original conventions.
    const hasBom = raw.startsWith(BOM);
    const trailingNewline = raw.endsWith('\n') ? '\n' : '';
    const current = parseJson(hasBom ? raw.slice(BOM.length) : raw) as Record<string, unknown>;
    const { settings, rewritten } = migrateHookCommands(current);
    if (rewritten > 0) {
      const body = `${JSON.stringify(settings, null, 2)}${trailingNewline}`;
      await writeSettingsFile(settingsPath, hasBom ? `${BOM}${body}` : body);
      debug('install.hook_commands_migrated', { rewritten: String(rewritten) });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const warning = `Failed to migrate hook commands in settings.local.json: ${message}`;
    markNotWritten(result, settingsLocalName(), warning);
    warn('install.hook_commands_migration_failed', { error: message });
  }
}

/**
 * Install entry doc and track result
 */
async function installEntryDocWithTracking(
  targetDir: string,
  options: InstallOptions,
  guard: ReplaceGuard,
  result: InstallResult
): Promise<void> {
  const language = options.language ?? DEFAULT_LANGUAGE;
  const overwrite = !!(options.force || options.backup);
  const installed = await installEntryDoc(targetDir, language, guard, overwrite);

  if (installed) {
    result.installedComponents.push('entry-md');
  } else {
    result.skippedComponents.push('entry-md');
  }
}

/**
 * Update configuration after installation. `config` is the one read before the install began.
 */
async function updateInstallConfig(
  config: OmccConfig,
  options: InstallOptions,
  { installedComponents, failedComponents = [] }: InstallResult
): Promise<void> {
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
  await saveConfig(options.targetDir, config);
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

/**
 * Restore the critical user files extracted before `--backup` moved them away, then clean up
 */
async function restorePreserved(
  targetDir: string,
  preservation: PreservationResult,
  guard: ReplaceGuard,
  result: InstallResult
): Promise<void> {
  const layout = getProviderLayout();
  const rootDir = join(targetDir, layout.rootDir);
  const restoration = await restoreCriticalFiles(rootDir, preservation, guard);

  if (restoration.restoredFiles.length > 0 || restoration.restoredDirs.length > 0) {
    info('install.restored', {
      files: String(restoration.restoredFiles.length),
      dirs: String(restoration.restoredDirs.length),
    });
  }

  // One that could not even be read before the backup is not restored either
  for (const failure of [...preservation.failures, ...restoration.failures]) {
    const path = `${layout.rootDir}/${failure.path}`;
    const original = join(guard.backup.dir, retiredBackupPath(path));
    // Not JSON or not readable, and nothing took its place: it stays as it was, like in an update
    const place = join(targetDir, path);
    let kept = original;
    if ((await lstatOrNull(place)) === null) {
      try {
        await guard.copyFile(original, place);
      } catch {
        // It cannot be copied, but it can go back; else it stays in the backup
        kept = await rename(original, place).then(
          () => place,
          () => original
        );
      }
    }
    markNotWritten(
      result,
      path,
      `Failed to restore ${failure.path}: ${failure.reason}. The original is in ${kept}`
    );
  }

  await migrateRestoredHookCommands(targetDir, result);

  await cleanupPreservation(preservation.tempDir);

  // Restored skill directories change the count the entry doc was written with
  if (result.installedComponents.includes('entry-md')) {
    try {
      await refreshEntryDocSkillCount(targetDir, guard);
    } catch (err) {
      // Cosmetic: a stale count must not fail an install that otherwise succeeded
      const message = err instanceof Error ? err.message : String(err);
      result.warnings.push(`Could not refresh the skill count in the entry doc: ${message}`);
      warn('install.entry_count_refresh_failed', { error: message });
    }
  }
}

/** Generate the lockfile for three-way merge support (#316); a failure is a file not written. */
async function installLockfile(
  targetDir: string,
  previous: Lockfile | null,
  guard: ReplaceGuard,
  result: InstallResult
): Promise<void> {
  const { fileCount, warning } = await generateAndWriteLockfileForDir(targetDir, {
    shippedBaseline: previous,
    asInstalled: true,
    guard,
  });
  if (warning) {
    markNotWritten(result, LOCKFILE_NAME, warning);
    warn('install.lockfile_failed', { error: warning });
  } else {
    info('install.lockfile_generated', { files: String(fileCount) });
  }
}

/**
 * Install oh-my-customcode templates to target directory
 */
export async function install(options: InstallOptions): Promise<InstallResult> {
  const result = createInstallResult(options.targetDir);
  const { targetDir } = options;
  const { backupDirPrefix, rootDir, entryFile } = getProviderLayout();
  // The moved folders and the files replaced one by one share one backup folder
  const backup = new RunBackup(targetDir, backupDirPrefix);
  const formerModes = new Map<string, number>();
  const guard = new ReplaceGuard(targetDir, backup, { writesToo: isShippedPath, formerModes });

  try {
    info('install.start', { targetDir });

    // Before anything moves: the config is read once, and rewritten at the end of the install
    const config = await loadConfig(targetDir);
    await assertConfigWritable(targetDir);
    await ensureTargetDirectory(targetDir);
    const previousLockfile = await readLockfile(targetDir);
    const preservation = await handleBackup(
      targetDir,
      !!options.backup,
      guard,
      formerModes,
      result
    );
    try {
      // Left in place by the backup: the settings writers below would follow the link
      const outside = await outsideFolderReason(targetDir, join(targetDir, rootDir));
      if (outside !== null) throw new Error(outside);
      await checkAndWarnExisting(targetDir, !!options.force, !!options.backup, result);
      await verifyTemplateDirectory();

      await installAllComponents(targetDir, options, guard, result);
      const install = (path: string, write: () => Promise<void>): Promise<void> =>
        installFile(path, result, write);
      await install(`${rootDir}/statusline.sh`, () => installStatusline(targetDir, options, guard));
      await install(`${rootDir}/schemas`, () => installSchemas(targetDir, options, guard));
      await install('tests/tsconfig.json', () => installTestsConfig(targetDir, options, guard));
      await install(`${rootDir}/settings.local.json`, () =>
        installSettingsLocal(targetDir, formerModes, result)
      );
      await install(entryFile, () =>
        installEntryDocWithTracking(targetDir, options, guard, result)
      );
    } finally {
      // Restore critical user files AFTER installation, whatever failed in it
      if (preservation) {
        await restorePreserved(targetDir, preservation, guard, result);
      }
      await installHooksSettings(targetDir, config, guard, result);
    }

    // Must stay after the restore block above (see installAgentTeamsEnv)
    await installAgentTeamsEnv(targetDir, options, formerModes, result);

    await updateInstallConfig(config, options, result);

    await installLockfile(targetDir, previousLockfile, guard, result);

    // Install Codex CLI for AI-assisted development
    installCodexIfNeeded(result);

    result.success = true;
    // A file that could not be written is named by the caller
    if (!result.failedComponents && !result.notWritten) success('install.success');
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    result.error = message;
    if (err instanceof ConfigError) result.configError = true;
    error('install.failed', { error: message });
  }

  if (guard.replaced) result.replacedFiles = guard.replaced;
  if (result.backedUpPaths.length > 0 || guard.replaced?.files.length) {
    await ensureBackupGitignore(targetDir);
  }
  return result;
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
  const guard = new ReplaceGuard(targetDir, new RunBackup(targetDir, backupDirPrefix));
  await guard.copyTree(resolveTemplatePath(templatePath), join(targetDir, templatePath), {
    overwrite: options?.overwrite ?? false,
    preserveTimestamps: true,
  });
}

/**
 * Create the directory structure for oh-my-customcode
 */
export async function createDirectoryStructure(targetDir: string): Promise<void> {
  const layout = getProviderLayout();
  await ensureTargetDirectory(targetDir);
  for (const dir of layout.directoryStructure) {
    await makeProjectFolder(targetDir, join(targetDir, dir));
  }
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

/** Re-state the deployed skill count in the entry doc this run wrote (#1937). */
async function refreshEntryDocSkillCount(targetDir: string, guard: ReplaceGuard): Promise<void> {
  const layout = getProviderLayout();
  const entryPath = join(targetDir, layout.entryFile);
  const content = await fsReadFile(entryPath, 'utf-8');
  const updated = withDeployedSkillCount(
    content,
    await countSkillDirectories(join(targetDir, layout.rootDir, 'skills'))
  );
  if (updated !== content) await guard.writeText(entryPath, updated);
}

/**
 * Install entry doc with the selected language
 *
 * Reads the template, injects dynamic git workflow section, and writes it to target inside the
 * managed markers, so the first `omcustom update` replaces only the managed block (#1991).
 */
async function installEntryDoc(
  targetDir: string,
  language: 'en' | 'ko',
  guard: ReplaceGuard,
  overwrite = false
): Promise<boolean> {
  const layout = getProviderLayout();
  const templateFile = getEntryTemplateName(language);
  const srcPath = resolveTemplatePath(templateFile);
  const destPath = join(targetDir, layout.entryFile);

  // Check if source template exists
  if (!(await fileExists(srcPath))) {
    warn('install.entry_md_not_found', { language, path: srcPath, entry: layout.entryFile });
    return false;
  }

  // Check if destination exists and we're not overwriting
  const destExists = await fileExists(destPath);
  if (destExists && !overwrite) {
    debug('install.entry_md_skipped', { reason: 'exists', language, entry: layout.entryFile });
    return false;
  }

  // Read template, inject git workflow, write to destination
  let content = injectGitWorkflowSection(await fsReadFile(srcPath, 'utf-8'), targetDir, language);

  // The template states the shipped count; package-scope skills are not installed (#1937).
  content = withDeployedSkillCount(
    content,
    await countSkillDirectories(join(targetDir, layout.rootDir, 'skills'))
  );

  await guard.writeText(destPath, wrapInManagedMarkers(content));
  debug('install.entry_md_installed', { language, entry: layout.entryFile });
  return true;
}

/**
 * Backup existing directory or file
 */
async function backupExisting(sourcePath: string, backupDir: string): Promise<string> {
  const backupPath = join(backupDir, backupEntryName(basename(sourcePath)));

  await rename(sourcePath, backupPath);
  return backupPath;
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

/**
 * Backup existing installation files to a timestamped directory
 */
async function backupExistingInstallation(targetDir: string, backup: RunBackup): Promise<string[]> {
  const { entryFile } = getProviderLayout();
  // A linked entry doc stays where it is: the guard saves and writes the file it leads to
  const entry = await lstat(join(targetDir, entryFile)).catch(() => null);
  const existingPaths = (await checkExistingPaths(targetDir)).filter(
    (path) => path !== entryFile || !entry?.isSymbolicLink()
  );

  if (existingPaths.length === 0) {
    return [];
  }

  const backedUpNames: string[] = [];

  for (const relativePath of existingPaths) {
    const fullPath = join(targetDir, relativePath);
    try {
      const backupPath = await backupExisting(fullPath, await backup.claim());
      backedUpNames.push(relativePath);
      debug('install.backed_up', { from: relativePath, to: backupPath });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      warn('install.backup_failed', { path: relativePath, error: message });
    }
  }

  if (backedUpNames.length === 0) {
    await backup.removeEmpty();
    return [];
  }
  const nested = await renameNestedInstructionFilesDetailed(backup.root);
  logBackupRestoreHint(backup.root, backedUpNames, nested.renamed, nested.collided);
  return [backup.root];
}
