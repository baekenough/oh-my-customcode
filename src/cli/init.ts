/**
 * omcustom init command
 * Initializes oh-my-customcode in the current project
 */

import { join } from 'node:path';
import packageJson from '../../package.json';
import { loadConfig } from '../core/config.js';
import { initRefusal } from '../core/installation.js';
import { type InstallResult as InstallerResult, install } from '../core/installer.js';
import { getProviderLayout } from '../core/layout.js';
import { registerProject } from '../core/registry.js';
import { type InitOptions, type InitResult, installFromSnapshot } from '../core/snapshot.js';
import { i18n } from '../i18n/index.js';
import { fileExists } from '../utils/fs.js';
import { printHookChanges } from './hook-report.js';
import { printReplacedFiles } from './replaced-files.js';
import { getDefaultWizardResult, isInteractiveMode, runInitWizard } from './wizard.js';

export type { InitOptions, InitResult };

/**
 * Options accepted by `initCommand` — the shared {@link InitOptions} plus CLI-only flags.
 */
export interface InitCommandOptions extends InitOptions {
  /**
   * Write `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` into the project settings.json (#1934).
   * Commander sets this to `true` by default and `false` for `--no-agent-teams`; programmatic
   * callers that omit it get the default (enabled).
   */
  agentTeams?: boolean;
  /** Skip the self-update that runs before init (read by the CLI pre-action hook, #1946). */
  skipSelf?: boolean;
}

/**
 * Check if provider root directory already exists
 * @param targetDir - Target directory to check
 * @returns True if provider root exists
 */
export async function checkExistingInstallation(targetDir: string): Promise<boolean> {
  const layout = getProviderLayout();
  const rootDir = join(targetDir, layout.rootDir);
  return fileExists(rootDir);
}

/** Components that live under provider root directory */
const PROVIDER_SUBDIR_COMPONENTS = new Set(['rules', 'hooks', 'contexts', 'agents', 'skills']);

/**
 * Convert component name to its full path
 */
function componentToPath(targetDir: string, component: string): string {
  if (component === 'entry-md') {
    const layout = getProviderLayout();
    return join(targetDir, layout.entryFile);
  }
  if (PROVIDER_SUBDIR_COMPONENTS.has(component)) {
    const layout = getProviderLayout();
    return join(targetDir, layout.rootDir, component);
  }
  return join(targetDir, component);
}

/**
 * Build list of installed paths from components
 */
function buildInstalledPaths(targetDir: string, components: string[]): string[] {
  return components.map((component) => componentToPath(targetDir, component));
}

/**
 * Log items with a prefix
 */
function logItems(items: string[], formatter: (item: string) => void): void {
  for (const item of items) {
    formatter(item);
  }
}

/** Log what is installed, and the steps that are left to the user. */
function logDetails({ installedPaths = [] }: InitResult, skippedComponents: string[]): void {
  console.log('\nInstalled paths:');
  logItems(installedPaths, (path) => console.log(`  - ${path}`));

  if (skippedComponents.length > 0) {
    console.log('\nSkipped (already exist):');
    logItems(skippedComponents, (component) => console.log(`  - ${component}`));
  }
  console.log('');
  console.log('Required plugins (install manually):');
  console.log('  /plugin marketplace add obra/superpowers-marketplace');
  console.log('  /plugin install superpowers');
  console.log('  /plugin install superpowers-developing-for-claude-code');
  console.log('  /plugin install elements-of-style');
  console.log('  /plugin install context7');
  console.log('');
  console.log('See CLAUDE.md "외부 의존성" section for details.');
  console.log('');
}

/**
 * Create a failure result
 */
function createFailureResult(errorMessage: string): InitResult {
  return {
    success: false,
    failed: true,
    message: i18n.t('cli.init.failed'),
    errors: [errorMessage],
  };
}

/** Add the project to the registry in the home folder, which may not block init. */
async function recordInstall(targetDir: string): Promise<void> {
  try {
    await registerProject(targetDir, packageJson.version);
  } catch {
    // Registry write is informational only — never block init
  }
}

/** A component or file that failed to install is a failure of init, though the rest is in place. */
function createSuccessResult(
  installedPaths: string[],
  { failedComponents, notWritten }: InstallerResult
): InitResult {
  return {
    success: true,
    ...(failedComponents || notWritten
      ? { failed: true as const, message: i18n.t('cli.init.finishedWithErrors') }
      : { message: i18n.t('cli.init.success') }),
    installedPaths,
  };
}

/** The installer stopped: nothing was written when the config was the reason. */
function installFailure({ error = 'Unknown error', configError }: InstallerResult): InitResult {
  if (configError) return stopBeforeWriting(error);
  console.error(i18n.t('cli.init.failed'), error);
  return createFailureResult(error);
}

/** The outcome comes last, so that nothing after it looks like another one. */
function sayOutcome(result: InitResult): InitResult {
  if (result.failed) console.error(result.message);
  else console.log(result.message);
  return result;
}

/** Say why init may not write; nothing was changed. */
function stopBeforeWriting(message: string): InitResult {
  console.error(message);
  return createFailureResult(message);
}

/**
 * Log backup and warning information from install result
 */
function logInstallResultInfo(result: InstallerResult): void {
  logItems(result.backedUpPaths, (path) => console.log(i18n.t('cli.init.backedUp', { path })));
  printReplacedFiles(result.replacedFiles);
  if (result.hookRetirement) printHookChanges(result.hookRetirement);
  logItems(result.warnings, (warning) => console.warn(`Warning: ${warning}`));
}

interface ResolvedOptions {
  lang: 'en' | 'ko' | undefined;
  domain: string | undefined;
}

/**
 * Resolve lang/domain via wizard or defaults.
 * Returns null if the wizard was cancelled.
 */
async function resolveOptions(options: InitOptions): Promise<ResolvedOptions | null> {
  if (isInteractiveMode(options.yes)) {
    const result = await runInitWizard({
      yes: options.yes,
      lang: options.lang,
      domain: options.domain,
    });
    if (result.cancelled) return null;
    return { lang: result.lang, domain: result.domain };
  }
  const defaults = getDefaultWizardResult({
    yes: options.yes,
    lang: options.lang,
    domain: options.domain,
  });
  return { lang: defaults.lang, domain: defaults.domain };
}

/**
 * Install from a pre-configured team snapshot
 * @deprecated Use installFromSnapshot from '../core/snapshot.js' directly
 */
export async function initFromSnapshot(
  targetDir: string,
  snapshotPath: string,
  options: InitOptions
): Promise<InitResult> {
  return installFromSnapshot(targetDir, snapshotPath, options);
}

/** Never over a project newer than this CLI, unless told to; null when init may write. */
async function refuseNewerProject(
  targetDir: string,
  options: InitOptions
): Promise<InitResult | null> {
  const refusal = await initRefusal(targetDir, packageJson.version);
  if (refusal === null || options.allowNewer || options.force) return null;
  return stopBeforeWriting(refusal);
}

/**
 * Execute the init command
 * @param options - Init command options
 * @returns Result of the init operation
 */
export async function initCommand(options: InitCommandOptions): Promise<InitResult> {
  const targetDir = process.cwd();

  // Before the two install paths part, and before the wizard: an unreadable config stops both
  try {
    await loadConfig(targetDir);
  } catch (error) {
    return stopBeforeWriting(error instanceof Error ? error.message : String(error));
  }

  // Snapshot mode: skip wizard and install from pre-configured snapshot.
  // The Agent Teams env is intentionally NOT written here: a snapshot is a verbatim copy of a
  // team's own .claude/ (including its settings.json) and bypasses install() entirely, so
  // `--no-agent-teams` / the default do not apply to it.
  if (options.fromSnapshot) {
    return installFromSnapshot(targetDir, options.fromSnapshot, options);
  }

  // Before the wizard and the first write
  const refused = await refuseNewerProject(targetDir, options);
  if (refused !== null) return refused;

  const resolved = await resolveOptions(options);
  if (!resolved) {
    return { success: false, message: i18n.t('cli.init.wizard.cancelled') };
  }

  console.log(i18n.t('cli.init.start', { version: packageJson.version }));

  try {
    const layout = getProviderLayout();

    const exists = await checkExistingInstallation(targetDir);
    if (exists) {
      console.log(i18n.t('cli.init.exists', { rootDir: layout.rootDir }));
      console.log(i18n.t('cli.init.backing_up'));
    }

    console.log(i18n.t('cli.init.copying'));
    const installResult = await install({
      targetDir,
      language: resolved.lang,
      force: options.force ?? false,
      backup: exists,
      domain: resolved.domain,
      agentTeams: options.agentTeams !== false,
    });

    logInstallResultInfo(installResult);
    if (!installResult.success) return installFailure(installResult);

    const installedPaths = buildInstalledPaths(targetDir, installResult.installedComponents);
    const initResult = createSuccessResult(installedPaths, installResult);
    logDetails(initResult, installResult.skippedComponents);
    await recordInstall(targetDir);

    return sayOutcome(initResult);
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(i18n.t('cli.init.failed'), errorMessage);
    return createFailureResult(errorMessage);
  }
}

/** `init` as the CLI runs it: a failure after it started sets a non-zero exit code. */
export async function initAction(options: InitCommandOptions): Promise<InitResult> {
  const result = await initCommand(options);
  if (result.failed) process.exitCode = 1;
  return result;
}

export default initCommand;
