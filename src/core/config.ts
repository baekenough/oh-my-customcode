/**
 * Configuration management module
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { i18n } from '../i18n/index.js';
import { unlink } from '../utils/disk.js';
import {
  ensureDirectory,
  fileExists,
  parseJsonText,
  validatePreserveFilePath,
} from '../utils/fs.js';
import { debug, warn } from '../utils/logger.js';
import { parseJson } from '../utils/parse.js';
import { ensureBackupGitignore } from './backup-layout.js';
import { findConfigProblem, normalizePreserveEntry } from './config-validation.js';
import { lockProject } from './project-lock-message.js';
import { assertReplaceable, lstatOrNull, placeToWrite } from './project-path.js';
import { ReplaceGuard, RunBackup } from './replace-guard.js';
import { ChangedMeanwhileError, type FileRead, readUserFile, writtenAs } from './user-file.js';

/**
 * Main configuration for oh-my-customcode
 */
export interface OmccConfig {
  /** Config file version */
  configVersion: number;
  /** Package version installed */
  version: string;
  /** User's preferred language */
  language: 'en' | 'ko';
  /** Installation timestamp */
  installedAt: string;
  /** Last updated timestamp */
  lastUpdated: string;
  /** Installed components */
  installedComponents: string[];
  /** Component versions */
  componentVersions?: Record<string, string>;
  /** Agent configurations */
  agents?: Record<string, AgentConfig>;
  /** User preferences */
  preferences?: UserPreferences;
  /** Source repository for updates */
  sourceRepo?: string;
  /** Auto-update settings */
  autoUpdate?: AutoUpdateConfig;
  /** Files/directories to preserve during update */
  preserveFiles?: string[];
  /** Custom components not managed by omcustom */
  customComponents?: CustomComponentConfig[];
  /** Domain filter used during installation */
  domain?: string;
  /** Team mode enabled */
  teamMode?: boolean;
  /** Evaluation system configuration */
  eval?: {
    enabled: boolean;
    dbDriver: 'sqlite';
    sqlitePath: string;
    autoCollectOnStop: boolean;
  };
}

/**
 * Custom component configuration
 */
export interface CustomComponentConfig {
  /** Type of component */
  type: 'agent' | 'skill' | 'rule' | 'guide' | 'hook' | 'context';
  /** Component name */
  name: string;
  /** Relative path from project root */
  path: string;
  /** Always false - indicates this is custom, not managed by omcustom */
  managed: false;
}

/**
 * Configuration for individual agents
 */
export interface AgentConfig {
  /** Agent version */
  version: string;
  /** Source URL or "local" */
  source: string;
  /** Last updated timestamp */
  lastUpdated: string;
  /** Whether agent has local modifications */
  hasLocalModifications: boolean;
  /** Enabled status */
  enabled: boolean;
  /** Custom settings for this agent */
  settings?: Record<string, unknown>;
}

/**
 * User preferences
 */
export interface UserPreferences {
  /** Default log level */
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  /** Use colors in terminal output */
  colors: boolean;
  /** Show progress indicators */
  showProgress: boolean;
  /** Confirmation prompts */
  confirmPrompts: boolean;
  /** Backup before updates */
  autoBackup: boolean;
  /**
   * Whether `omcustom update` and `omcustom doctor --fix` register omcustom hooks that no project
   * settings file registers (#2117). Only `false` turns it off; `omcustom init` always registers.
   */
  autoRegisterHooks?: boolean;
}

/**
 * Auto-update configuration
 */
export interface AutoUpdateConfig {
  /** Whether auto-update is enabled */
  enabled: boolean;
  /** Check frequency in hours */
  checkIntervalHours: number;
  /** Last check timestamp */
  lastCheck?: string;
  /** Auto-apply minor updates */
  autoApplyMinor: boolean;
  /** Components to auto-update */
  components?: string[];
}

/** Config file name */
export const CONFIG_FILE = '.omcustomrc.json';

/** Prefix of the folder for the previous config when no other backup is given */
const BACKUP_PREFIX = '.omcustom-backup-';

/** Current config version */
const CURRENT_CONFIG_VERSION = 1;

/**
 * Get the default configuration
 */
export function getDefaultConfig(): OmccConfig {
  return {
    configVersion: CURRENT_CONFIG_VERSION,
    version: '0.0.0',
    language: 'en',
    installedAt: '',
    lastUpdated: '',
    installedComponents: [],
    componentVersions: {},
    preferences: getDefaultPreferences(),
    sourceRepo: 'https://github.com/baekenough/oh-my-customcode',
    autoUpdate: {
      enabled: false,
      checkIntervalHours: 24,
      autoApplyMinor: false,
    },
    preserveFiles: [
      '.claude/settings.json',
      '.claude/settings.local.json',
      '.claude/agent-memory/',
      '.claude/agent-memory-local/',
    ],
    customComponents: [],
    domain: undefined,
    teamMode: false,
  };
}

/**
 * Get default user preferences
 */
export function getDefaultPreferences(): UserPreferences {
  return {
    logLevel: 'info',
    colors: true,
    showProgress: true,
    confirmPrompts: true,
    autoBackup: true,
    autoRegisterHooks: true,
  };
}

/**
 * Get the path to the config file
 */
export function getConfigPath(targetDir: string): string {
  return join(targetDir, CONFIG_FILE);
}

/** A problem with the config file that stops a run before it changes anything. */
export class ConfigError extends Error {
  constructor(
    message: string,
    readonly configPath: string
  ) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** The config file exists but cannot be used, so nothing may be decided from defaults. */
export class ConfigUnreadableError extends ConfigError {
  constructor(
    configPath: string,
    readonly reason: string,
    /** The offending field, when the file was read and parsed */
    readonly field?: string
  ) {
    super(i18n.t('config.unreadable', { path: configPath, reason }), configPath);
    this.name = 'ConfigUnreadableError';
  }
}

/** The config file cannot be written, and the run would have to write it. */
export class ConfigNotWritableError extends ConfigError {
  constructor(configPath: string, reason: string) {
    super(i18n.t('config.unwritable', { path: configPath, reason }), configPath);
    this.name = 'ConfigNotWritableError';
  }
}

/** There is a config file, and nobody knows whether the config to save was made from it. */
export class ConfigVersionUnknownError extends Error {
  constructor() {
    super(i18n.t('config.versionUnknown'));
    this.name = 'ConfigVersionUnknownError';
  }
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * The one reader of the config file: null when there is none, else its validated content. A byte
 * order mark, as some editors write, is accepted.
 *
 * @throws {ConfigUnreadableError} for a file that is there but cannot be read, parsed or used
 */
export async function readUserConfig(targetDir: string): Promise<Partial<OmccConfig> | null> {
  return (await readConfigFile(targetDir)).user;
}

async function readConfigFile(
  targetDir: string
): Promise<{ user: Partial<OmccConfig> | null; version: ConfigVersion }> {
  const configPath = getConfigPath(targetDir);
  let parsed: unknown;
  let version: ConfigVersion;
  try {
    version = await readUserFile(configPath);
    if (version.bytes === null) {
      if ((await lstatOrNull(configPath)) === null) return { user: null, version };
      // A link that points nowhere is a file that is there and cannot be read
      await readFile(configPath);
    }
    parsed = parseJsonText<unknown>(version.bytes?.toString('utf-8') ?? '').data;
  } catch (err) {
    throw new ConfigUnreadableError(configPath, errorText(err));
  }
  const found = findConfigProblem(parsed, targetDir);
  if (found !== null) throw new ConfigUnreadableError(configPath, found.reason, found.field);
  return { user: parsed as Partial<OmccConfig>, version };
}

/** The file that a config was made from, as it was read. Only that one may be replaced. */
export type ConfigVersion = FileRead;

/** The versions of the config objects that were read or saved. A copy of one says nothing. */
const versions = new WeakMap<OmccConfig, ConfigVersion>();

/**
 * The config of `targetDir`: the defaults when there is no file, else the file over the defaults,
 * migrated in memory. `migrated` says the file holds an older format; nothing is written here.
 *
 * @throws {ConfigUnreadableError} see {@link readUserConfig}
 */
export async function readConfig(
  targetDir: string
): Promise<{ config: OmccConfig; migrated: boolean; version: ConfigVersion }> {
  const path = getConfigPath(targetDir);
  const { user, version } = await readConfigFile(targetDir);
  if (user === null) {
    debug('config.not_found', { path });
    const config = getDefaultConfig();
    versions.set(config, version);
    return { config, migrated: false, version };
  }
  const merged = mergeConfig(getDefaultConfig(), user);
  merged.version = String(merged.version);
  const migrated = merged.configVersion < CURRENT_CONFIG_VERSION;
  const config = migrated ? migrateConfig(merged) : merged;
  versions.set(config, version);
  return { config, migrated, version };
}

/**
 * Load configuration from target directory, without writing (see {@link readConfig})
 */
export async function loadConfig(targetDir: string): Promise<OmccConfig> {
  return (await readConfig(targetDir)).config;
}

/** Whether a project path belongs to a component that the user manages. */
export function isCustomPath(path: string, { customComponents = [] }: OmccConfig): boolean {
  return customComponents.some((component) => {
    const entry = normalizePreserveEntry(component.path);
    return entry !== null && (path === entry || path.startsWith(`${entry}/`));
  });
}

/**
 * Throws when the config file, or the directory a new one would go into, cannot be written. Call
 * before the first change of a run that writes the config at its end.
 */
export async function assertConfigWritable(targetDir: string): Promise<void> {
  const configPath = getConfigPath(targetDir);
  try {
    // A project directory that does not exist yet is created by the run itself
    if ((await lstatOrNull(targetDir)) === null) return;
    await assertReplaceable((await placeToWrite(targetDir, configPath)).file);
  } catch (err) {
    throw new ConfigNotWritableError(configPath, errorText(err));
  }
}

/**
 * Save configuration to target directory. The previous file goes into the backup of `guard`, or into
 * a backup folder of its own. Refuses to replace a file that cannot be read, and any other version of
 * it than the one that `config` was made from, also when the file is gone. Writes nothing when only the time of the update would
 * change. Holds the lock of the project, or shares the one of its caller.
 *
 * @throws {LateEditError} without a guard, when somebody wrote into the old file while it was replaced
 */
export async function saveConfig(
  targetDir: string,
  config: OmccConfig,
  options: SaveConfigOptions = {}
): Promise<void> {
  const { guard } = options;
  const write = (): Promise<void> => writeConfig(targetDir, config, options);
  if (!guard?.isPreview) return changeConfig(targetDir, write);
  if ((await lstatOrNull(targetDir)) !== null) await write();
}

export interface SaveConfigOptions {
  /**
   * The version that `config` was made from, as {@link readConfig} returns it. Without it, only the
   * object that was loaded or saved is known; a copy of it is refused where a file is.
   */
  version?: ConfigVersion;
  /** The guard of the run, which knows what was replaced afterwards */
  guard?: ReplaceGuard;
}

/** The version that a save may replace: the one that is `known`, or nothing where no file is. */
function versionToReplace(known: ConfigVersion | undefined, now: ConfigVersion): ConfigVersion {
  if (known === undefined && now.bytes !== null) throw new ConfigVersionUnknownError();
  // It was there when it was read. Making it again would bring back what somebody took away
  if (known !== undefined && known.bytes !== null && now.bytes === null) {
    throw new ChangedMeanwhileError();
  }
  return known ?? now;
}

/** {@link saveConfig} with the project locked. */
async function writeConfig(
  targetDir: string,
  config: OmccConfig,
  { version, guard }: SaveConfigOptions
): Promise<void> {
  const path = getConfigPath(targetDir);
  const { user, version: now } = await readConfigFile(targetDir);
  const { lastUpdated } = user ?? {};
  if (user !== null && isSameConfig(user, { ...config, lastUpdated: lastUpdated ?? '' })) {
    config.lastUpdated = lastUpdated ?? '';
    return;
  }

  config.lastUpdated = new Date().toISOString();
  const next = Buffer.from(JSON.stringify(config, null, 2));
  const writer = guard ?? new ReplaceGuard(targetDir, new RunBackup(targetDir, BACKUP_PREFIX));
  try {
    const { bytes: read, place } = versionToReplace(version ?? versions.get(config), now);
    const { changed } = await writer.replaceText(path, { read, place, next });
    // It would not be written under this name, and nobody would know
    if (!changed) throw new Error('it is a link to a file that omcustom writes itself');
  } catch (err) {
    throw new Error(`${CONFIG_FILE}: ${errorText(err)}`, { cause: err });
  }
  if (!writer.isPreview) versions.set(config, await writtenAs(path, next));
  if (guard === undefined && writer.replaced) {
    await ensureBackupGitignore(targetDir, { guard: writer });
  }
  debug('config.saved', { path });
  if (guard === undefined) writer.tellCaller();
}

/** Whether the file says the same, whatever its format and the order of its keys are. */
const isSameConfig = (file: Partial<OmccConfig>, config: OmccConfig): boolean =>
  isDeepStrictEqual(file, parseJson(JSON.stringify(config)));

/**
 * Deduplicate custom components by path (later entries win)
 */
function deduplicateCustomComponents(components: CustomComponentConfig[]): CustomComponentConfig[] {
  const seen = new Map<string, CustomComponentConfig>();
  for (const c of components) {
    seen.set(c.path, c); // Later entries win (overrides take precedence)
  }
  return [...seen.values()];
}

/**
 * Merge configuration with defaults
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: Security validation adds necessary complexity
export function mergeConfig(
  defaults: OmccConfig,
  overrides: Partial<OmccConfig>,
  targetDir?: string
): OmccConfig {
  // Merge preserveFiles arrays
  let mergedPreserveFiles: string[] | undefined;
  if (overrides.preserveFiles) {
    const allFiles = [...new Set([...(defaults.preserveFiles || []), ...overrides.preserveFiles])];

    // Validate paths if targetDir is provided
    if (targetDir) {
      const validatedFiles: string[] = [];
      for (const filePath of allFiles) {
        const validation = validatePreserveFilePath(filePath, targetDir);
        if (validation.valid) {
          validatedFiles.push(filePath);
        } else {
          warn('config.invalid_preserve_path', {
            path: filePath,
            reason: validation.reason ?? 'Invalid path',
          });
        }
      }
      mergedPreserveFiles = validatedFiles;
    } else {
      // No validation if targetDir not provided (backward compatibility)
      mergedPreserveFiles = allFiles;
    }
  } else {
    mergedPreserveFiles = defaults.preserveFiles;
  }

  const merged: OmccConfig = {
    ...defaults,
    ...overrides,
    preferences: overrides.preferences
      ? { ...defaults.preferences, ...overrides.preferences }
      : defaults.preferences,
    autoUpdate: overrides.autoUpdate
      ? { ...defaults.autoUpdate, ...overrides.autoUpdate }
      : defaults.autoUpdate,
    componentVersions: {
      ...defaults.componentVersions,
      ...overrides.componentVersions,
    },
    agents:
      defaults.agents || overrides.agents
        ? {
            ...defaults.agents,
            ...overrides.agents,
          }
        : undefined,
    preserveFiles: mergedPreserveFiles,
    customComponents: overrides.customComponents
      ? deduplicateCustomComponents([
          ...(defaults.customComponents || []),
          ...overrides.customComponents,
        ])
      : defaults.customComponents,
  };
  // It is still made from the file that one of them was read from
  const [version, other] = [defaults, overrides as OmccConfig].flatMap(
    (config) => versions.get(config) ?? []
  );
  if (version !== undefined && other === undefined) versions.set(merged, version);
  return merged;
}

/**
 * Migrate configuration to current version. Every value the file held is kept: `config` already has
 * the defaults for what it did not hold, so a new format only changes `configVersion`.
 */
function migrateConfig(config: OmccConfig): OmccConfig {
  // Future format changes convert their fields here, never reset them
  return { ...config, configVersion: CURRENT_CONFIG_VERSION };
}

/** Read, change and write the config with nobody else at work in the project. */
async function changeConfig<T>(targetDir: string, change: () => Promise<T>): Promise<T> {
  await ensureDirectory(targetDir);
  return lockProject(targetDir, 'config', change);
}

/**
 * Update specific config values
 */
export async function updateConfig(
  targetDir: string,
  updates: Partial<OmccConfig>
): Promise<OmccConfig> {
  return changeConfig(targetDir, async () => {
    const { config: current, version } = await readConfig(targetDir);
    const updated = mergeConfig(current, updates, targetDir);
    await saveConfig(targetDir, updated, { version });
    return updated;
  });
}

/**
 * Get a specific config value
 */
export async function getConfigValue<K extends keyof OmccConfig>(
  targetDir: string,
  key: K
): Promise<OmccConfig[K]> {
  const config = await loadConfig(targetDir);
  return config[key];
}

/**
 * Set a specific config value
 */
export async function setConfigValue<K extends keyof OmccConfig>(
  targetDir: string,
  key: K,
  value: OmccConfig[K]
): Promise<void> {
  await changeConfig(targetDir, async () => {
    const { config, version } = await readConfig(targetDir);
    config[key] = value;
    await saveConfig(targetDir, config, { version });
  });
}

/**
 * Check if config exists in target directory
 */
export async function configExists(targetDir: string): Promise<boolean> {
  const configPath = getConfigPath(targetDir);
  return fileExists(configPath);
}

/**
 * Delete config file
 */
export async function deleteConfig(targetDir: string): Promise<void> {
  if ((await lstatOrNull(targetDir)) === null) return;
  const configPath = getConfigPath(targetDir);
  await lockProject(targetDir, 'config', async () => {
    if ((await lstatOrNull(configPath)) === null) return;
    await unlink(configPath);
    debug('config.deleted', { path: configPath });
  });
}

/**
 * Get agent config
 */
export async function getAgentConfig(
  targetDir: string,
  agentName: string
): Promise<AgentConfig | undefined> {
  const config = await loadConfig(targetDir);
  return config.agents?.[agentName];
}

/**
 * Set agent config
 */
export async function setAgentConfig(
  targetDir: string,
  agentName: string,
  agentConfig: AgentConfig
): Promise<void> {
  await changeConfig(targetDir, async () => {
    const { config, version } = await readConfig(targetDir);
    config.agents = { ...config.agents, [agentName]: agentConfig };
    await saveConfig(targetDir, config, { version });
  });
}

/**
 * Remove agent config
 */
export async function removeAgentConfig(targetDir: string, agentName: string): Promise<void> {
  if ((await lstatOrNull(targetDir)) === null) return;
  await lockProject(targetDir, 'config', async () => {
    const { config, version } = await readConfig(targetDir);
    if (config.agents?.[agentName]) {
      delete config.agents[agentName];
      await saveConfig(targetDir, config, { version });
    }
  });
}

/**
 * Get all configured agents
 */
export async function getConfiguredAgents(targetDir: string): Promise<Record<string, AgentConfig>> {
  const config = await loadConfig(targetDir);
  return config.agents || {};
}

/**
 * Validate config structure
 */
export function validateConfig(config: unknown): config is OmccConfig {
  if (typeof config !== 'object' || config === null) {
    return false;
  }

  const c = config as Record<string, unknown>;

  return (
    typeof c.configVersion === 'number' &&
    typeof c.version === 'string' &&
    (c.language === 'en' || c.language === 'ko')
  );
}
