/**
 * omcustom update command
 * Updates agents to the latest version
 *
 * Supports three modes:
 * 1. Single-project update (default): updates current directory
 * 2. --all flag: check every registered installation and write only where something differs
 * 3. Interactive (TTY, no --all): checkbox UI to select which projects to update
 */

import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';

import packageJson from '../../package.json';
import { withFolder } from '../core/project-lock-message.js';
import {
  type AutoSelfUpdateOptions,
  autoSelfUpdate,
  checkSelfUpdate,
} from '../core/self-update.js';
import {
  type OrphanRemovalConfirmation,
  type UpdateComponent,
  type UpdateOptions,
  update,
} from '../core/updater.js';
import { i18n } from '../i18n/index.js';
import { isCiEnvironment } from '../utils/ci.js';
import { installMissingCodex } from './codex-step.js';
import {
  printAuditLogNotice,
  printHookCalls,
  printHookChanges,
  printPathGroup,
} from './hook-report.js';
import { printReplacedFiles } from './replaced-files.js';
import { describeSkillReference, skillsMissingHeader } from './skill-report.js';

/**
 * CLI options for the update command
 */
export interface UpdateCommandOptions {
  /** Show what would be updated without making changes */
  dryRun?: boolean;
  /** Force update even if already at latest version */
  force?: boolean;
  /** Bypass ALL file preservation (manifest and config) */
  forceOverwriteAll?: boolean;
  /** Create backup before updating */
  backup?: boolean;
  /** Update only agents */
  agents?: boolean;
  /** Update only skills */
  skills?: boolean;
  /** Update only rules */
  rules?: boolean;
  /** Update only guides */
  guides?: boolean;
  /** Update only hooks */
  hooks?: boolean;
  /** Update only contexts */
  contexts?: boolean;
  /** Sync frontmatter name: field from upstream in unmodified files */
  hard?: boolean;
  /** Check every registered installation, writing only where something differs */
  all?: boolean;
  /** Skip self-update of oh-my-customcode package */
  skipSelf?: boolean;
  /** Move retired template files to a backup without asking for confirmation (#1941, #1938) */
  yes?: boolean;
}

/**
 * Whether to ask before moving retired template files to a backup (#1941): only when both stdin
 * and stdout are terminals, outside CI (see {@link isCiEnvironment}), and not
 * for `--all`, `--dry-run` or `--yes`. Otherwise they are moved when every safety condition holds.
 */
export function shouldConfirmOrphanRemoval(
  options: UpdateCommandOptions,
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  if (isCiEnvironment(env)) return false;
  return !options.all && !options.dryRun && !options.yes;
}

/** Reads one answer line. */
export type AskLine = (question: string) => Promise<string>;

/** Ctrl+C at the prompt (#1941 review L1). */
export class InputInterruptedError extends Error {
  constructor() {
    super('interrupted');
    this.name = 'InputInterruptedError';
  }
}

/**
 * Ask `question` on the terminal (readline, like the self-update prompt) and return the answer.
 * End of input (Ctrl+D) returns '' (the default answer); Ctrl+C rejects with
 * {@link InputInterruptedError}. Both print a newline first, so later output starts on its own
 * line instead of joining the prompt (#1941 review L2).
 */
export async function askLine(
  question: string,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout
): Promise<string> {
  const rl = createInterface({ input, output });
  let settled = false;
  try {
    return await new Promise<string>((resolve, reject) => {
      const endLine = (): boolean => {
        if (settled) return false;
        settled = true;
        output.write('\n');
        return true;
      };
      rl.once('SIGINT', () => {
        if (endLine()) reject(new InputInterruptedError());
      });
      rl.once('close', () => {
        if (endLine()) resolve('');
      });
      rl.question(question).then(resolve, reject);
    });
  } finally {
    // Closing the interface emits 'close'; after an answer that must not print another newline.
    settled = true;
    rl.close();
  }
}

/**
 * The confirmation passed to `update()` (#1941): prints the project, the backup directory and the
 * files, then asks a y/N question. Only 'y' or 'yes' removes them; anything else,
 * including an empty answer, keeps them. Ctrl+C keeps them too and says so (the update goes on:
 * the components are already updated, and stopping now would leave a stale lock); any other
 * failure of `ask` is passed on, and update() keeps the files with a warning.
 */
export function createOrphanRemovalPrompt(
  targetDir: string,
  ask: AskLine = askLine,
  /** `--backup`: they move to the backup and stay there */
  keepsCopies = false
): OrphanRemovalConfirmation {
  const header = keepsCopies ? 'orphanConfirmHeaderBackup' : 'orphanConfirmHeader';
  const question = keepsCopies ? 'orphanConfirmPromptBackup' : 'orphanConfirmPrompt';
  return async (paths, { backupDir }) => {
    console.log(
      i18n.t(`cli.update.${header}`, {
        count: String(paths.length),
        path: targetDir,
        backup: backupDir,
      })
    );
    for (const path of paths) {
      console.log(`  - ${path}`);
    }
    let answer: string;
    try {
      answer = await ask(i18n.t(`cli.update.${question}`));
    } catch (err) {
      if (!(err instanceof InputInterruptedError)) throw err;
      console.log(i18n.t('cli.update.orphanConfirmInterrupted'));
      return false;
    }
    const normalized = answer.trim().toLowerCase();
    const accepted = normalized === 'y' || normalized === 'yes';
    if (!accepted) {
      console.log(i18n.t('cli.update.orphanConfirmDeclined'));
    }
    return accepted;
  };
}

/**
 * Non-blocking check for a newer CLI version.
 * Prints an informational message if a newer version is available.
 * Silently swallows any error (offline, npm timeout, malformed response).
 */
async function checkCliVersion(checkFn: typeof checkSelfUpdate): Promise<void> {
  try {
    const result = checkFn({ currentVersion: packageJson.version as string });
    if (result.updateAvailable && result.latestVersion) {
      console.log(
        i18n.t('cli.update.newVersionAvailable', {
          latest: result.latestVersion,
          current: packageJson.version as string,
        })
      );
    }
  } catch {
    // Non-blocking: silently ignore any version check failures
  }
}

/**
 * Update the CLI to the latest version and re-run `update` on it before any project is touched
 * (#860: the old process keeps stale imports and project updates fail with "Downgrade prevented").
 * Shared with `init` (#1946); `overrides` is the test seam for npm, spawn and exit.
 */
function handleSelfUpdate(overrides: Partial<AutoSelfUpdateOptions> = {}): void {
  try {
    autoSelfUpdate({
      currentVersion: packageJson.version as string,
      command: 'update',
      ...overrides,
    });
  } catch {
    // Non-blocking: self-update failure must not stop the external update workflow
    console.warn(i18n.t('cli.update.selfUpdateFailed'));
  }
}

/**
 * Execute the update command
 */
export async function updateCommand(
  options: UpdateCommandOptions = {},
  cliVersionCheck: typeof checkSelfUpdate = checkSelfUpdate,
  selfUpdateOverrides?: Partial<AutoSelfUpdateOptions>
): Promise<void> {
  // Step 0: Self-update oh-my-customcode package before external updates
  if (options.dryRun) {
    // A dry run must not install anything or re-run the command
    console.log(i18n.t('cli.selfUpdate.skippedDryRun'));
  } else if (!options.skipSelf) {
    handleSelfUpdate(selfUpdateOverrides);
  } else {
    // Fallback: notification-only version check when self-update is skipped
    await checkCliVersion(cliVersionCheck);
  }

  const results: UpdateResult[] = [];
  try {
    if (options.all) {
      await updateAllProjects(options, results);
      return;
    }

    if (process.stdout.isTTY && !options.dryRun) {
      const didInteractive = await maybeRunInteractiveUpdate(options, results);
      if (didInteractive) return;
    }

    await updateSingleProject(process.cwd(), options, results);
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(i18n.t('cli.update.summaryFailed', { error: errorMessage }));
    process.exitCode = 1;
  } finally {
    // Every ending of a dry run goes through here
    if (options.dryRun) console.log(i18n.t('cli.update.dryRunNothingWritten'));
    if (results.some(wentThrough)) installMissingCodex();
  }
}

/** Whether a real run ended in a project without any failure, also when there was nothing to write. */
function wentThrough(result: UpdateResult): boolean {
  const { success, dryRun, notInstalled, skippedSource } = result;
  const isRun = success && !dryRun && !notInstalled && !skippedSource;
  return isRun && describeFailures(result) === null;
}

/**
 * Update a single project directory. Any failure, also of one component or repair, sets a non-zero
 * exit code; the process goes on, so that the report and the other selected projects are complete.
 * Every result is added to `results`.
 */
async function updateSingleProject(
  targetDir: string,
  options: UpdateCommandOptions,
  results: UpdateResult[]
): Promise<void> {
  // Build components list from flags
  const components = buildComponentsList(options);

  // Show dry run header if applicable
  if (options.dryRun) {
    console.log(i18n.t('cli.update.dryRunHeader'));
  }

  // Execute update
  const updateOptions: UpdateOptions = {
    targetDir,
    components,
    force: options.force,
    preserveCustomizations: true,
    forceOverwriteAll: options.forceOverwriteAll,
    dryRun: options.dryRun,
    backup: options.backup,
    hard: options.hard,
    confirmOrphanRemoval: shouldConfirmOrphanRemoval(options)
      ? createOrphanRemovalPrompt(targetDir, askLine, options.backup)
      : undefined,
  };

  const result = await update(updateOptions);
  results.push(result);

  // Print results
  printUpdateResults(result, targetDir);

  if (!result.success || describeFailures(result) !== null) process.exitCode = 1;
}

type ProjectUpdateOutcome = 'updated' | 'unchanged' | 'failed' | 'skipped' | 'wouldFail';

/**
 * Say what a successful run did (or, on a dry run, would do) to a project: a version change only
 * when the recorded version changes, and the components a partial run or a same-version run wrote.
 */
function printProjectChange(
  project: { version: string | null },
  result: UpdateResult,
  currentVersion: string
): void {
  const from = result.previousVersion || project.version || 'unknown';
  const to = result.newVersion || currentVersion;
  const components = updatedComponentsOf(result).join(', ');
  if (result.dryRun) {
    // With nothing left to write, only the failures are said
    if (result.wouldFail?.length && !changesAnything(result)) return;
    console.log(i18n.t('cli.update.allProjectWouldUpdate', { components: components || '-' }));
    return;
  }
  if (from !== to) console.log(i18n.t('cli.update.allProjectUpdated', { from, to }));
  if (from !== to && !result.partial) return;
  console.log(
    components
      ? i18n.t('cli.update.allProjectUpdatedComponents', { components })
      : i18n.t('cli.update.allProjectRepaired')
  );
}

/** The components that were written, or on a dry run would be, without the failing ones. */
function updatedComponentsOf(result: UpdateResult): UpdateComponent[] {
  const failed = [...(result.failedComponents ?? []), ...(result.wouldFailComponents ?? [])];
  return result.updatedComponents.filter((component) => !failed.includes(component));
}

/** The components and repairs that failed in a run, or null when none did. */
function describeFailures(result: UpdateResult): string | null {
  if (!result.failedComponents?.length && !result.failedRepairs?.length) return null;
  const components = result.warnings.filter((w) => w.startsWith('Failed to update '));
  const { failedRepairs = [], repairAdvice = {} } = result;
  return [...components, ...failedRepairs.map((repair) => repairAdvice[repair] ?? repair)].join(
    '; '
  );
}

/** Why a run left a project alone on purpose, or null. */
function describeSkip(
  project: { name: string; path?: string },
  result: UpdateResult
): string | null {
  if (result.success && result.skippedSource) {
    return i18n.t('cli.update.allProjectSkippedSource', { name: project.name });
  }
  if (result.notInstalled) {
    return i18n.t('cli.update.allProjectNotInstalled', { path: project.path ?? project.name });
  }
  if (result.downgradeBlocked) {
    return i18n.t('cli.update.allProjectSkippedNewer', { error: result.error ?? '' });
  }
  return null;
}

/**
 * Log the result of a single project update (`--all`) and return the outcome, followed by the
 * project's orphan retirement (removed, would-remove on a dry run, kept with the reason), which
 * the batch output would otherwise hide (its warnings are not printed per project).
 * Extracted to keep updateAllProjects below the complexity limit.
 */
export function reportProjectUpdateResult(
  project: { name: string; version: string | null; path?: string },
  result: UpdateResult,
  currentVersion: string
): ProjectUpdateOutcome {
  const failure = describeFailures(result);
  let outcome: ProjectUpdateOutcome;
  const skipped = describeSkip(project, result);
  if (skipped !== null) {
    console.log(skipped);
    outcome = 'skipped';
  } else if (result.success && failure === null && result.unchanged) {
    console.log(i18n.t('cli.update.allProjectUpToDate'));
    outcome = 'unchanged';
  } else if (result.success && failure === null) {
    outcome = result.wouldFail?.length ? 'wouldFail' : 'updated';
    printProjectChange(project, result, currentVersion);
  } else {
    // A run with failed components or repairs is reported below
    if (!result.success) {
      const errorMsg = result.error ?? 'unknown error';
      console.log(i18n.t('cli.update.allProjectFailed', { error: errorMsg }));
    }
    outcome = 'failed';
  }
  printRootFiles(result);
  printRetiredFiles(result);
  printOrphanRetirement(result, true);
  printOntologyRagRetirement(result);
  printProtectedFiles(result);
  printReplacedFiles(result.replacedFiles, result.dryRun);
  printSweep(result);
  printRuleIndexAdvice(result);
  if (project.path) {
    printUnclearEntryDoc(result, project.path, true);
    printAgentAdvice(result, project.path, true);
  }
  printWouldFail(result);
  printHookRegistration(result);
  if (failure !== null) {
    console.log(i18n.t('cli.update.allProjectFailed', { error: failure }));
    outcome = 'failed';
  }
  printHookWarnings(result);
  return outcome;
}

/** `--all` prints no other warnings; hooks that could not be registered are a failure above. */
function printHookWarnings({ hookWarnings = [] }: UpdateResult): void {
  for (const warning of hookWarnings) console.warn(warning);
}

/**
 * Run the update on every registered project. What each one needs is decided by its content, not by
 * the version the registry states (#2127).
 * Runs sequentially so progress output is readable.
 */
async function updateAllProjects(
  options: UpdateCommandOptions,
  results: UpdateResult[]
): Promise<void> {
  const { findProjects } = await import('./projects.js');
  const { cleanRegistry, findStaleProjects } = await import('../core/registry.js');
  const currentVersion = packageJson.version as string;

  // Remove stale registry entries whose paths no longer exist on disk.
  // This prevents update --all from trying to recreate deleted project folders.
  // A dry run writes nothing, also not the registry: it looks at what would be left.
  const stale = options.dryRun ? await findStaleProjects() : [];
  if (!options.dryRun) await cleanRegistry();

  console.log(i18n.t('cli.update.allScanning'));
  printPathGroup(
    i18n.t('cli.update.allRegistryWouldClean', { count: String(stale.length) }),
    stale
  );
  const found = await findProjects({ unregistered: stale });

  if (found.length === 0) {
    console.log(i18n.t('cli.update.allNoneFound'));
    return;
  }

  // With an empty registry the folder search also finds copies nobody registered: name them only
  const projects = found.filter((project) => project.detectionMethod === 'registry');
  for (const project of found) {
    if (projects.includes(project)) continue;
    console.log(i18n.t('cli.update.allFoundUnregistered', { path: project.path }));
  }
  if (projects.length === 0) return;

  console.log(i18n.t('cli.update.allProjectsFound', { count: String(projects.length) }));

  const counts = { updated: 0, unchanged: 0, failed: 0, skipped: 0, wouldFail: 0 };

  for (const [index, project] of projects.entries()) {
    const current = String(index + 1);
    const total = String(projects.length);
    process.stdout.write(
      `${i18n.t('cli.update.allProjectUpdating', { current, total, name: project.name })} `
    );

    try {
      const components = buildComponentsList(options);
      const updateOptions: UpdateOptions = {
        targetDir: project.path,
        batch: true,
        components,
        force: options.force,
        preserveCustomizations: true,
        forceOverwriteAll: options.forceOverwriteAll,
        dryRun: options.dryRun,
        backup: options.backup,
        hard: options.hard,
      };

      const result = await update(updateOptions);
      results.push(result);
      counts[reportProjectUpdateResult(project, result, currentVersion)]++;
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.log(i18n.t('cli.update.allProjectFailed', { error: errorMessage }));
      counts.failed++;
    }
  }

  if (counts.failed > 0) process.exitCode = 1;
  printAuditLogNotice(results);
  console.log(
    i18n.t(options.dryRun ? 'cli.update.allDryRunDone' : 'cli.update.allDone', {
      updated: String(counts.updated),
      unchanged: String(counts.unchanged),
      // What the preview could not look at, and what the real run could not write
      failed: String(counts.failed + counts.wouldFail),
    })
  );
}

/**
 * Interactive checkbox UI for selecting projects to update.
 * Returns true if interactive mode was triggered (project list found),
 * false if there are no discovered projects and we should fall back to
 * single-project update. Only registered projects are preselected: a folder that was merely found
 * (empty registry) can be a copy, so the user has to pick it.
 */
async function maybeRunInteractiveUpdate(
  options: UpdateCommandOptions,
  results: UpdateResult[]
): Promise<boolean> {
  const { findProjects } = await import('./projects.js');
  const currentVersion = packageJson.version as string;

  const projects = await findProjects();

  // Only enter interactive mode when multiple projects are discovered
  if (projects.length <= 1) {
    return false;
  }

  const { checkbox } = await import('@inquirer/prompts');

  const choices = projects.map((p) => {
    const versionLabel = p.version ?? 'unknown';
    const isLatest = p.status === 'latest';
    const isRegistered = p.detectionMethod === 'registry';
    const note = isRegistered ? '' : ` [${i18n.t('cli.update.interactiveUnregistered')}]`;
    return {
      name: `${p.name.padEnd(25)} ${versionLabel.padEnd(10)} → ${currentVersion}  (${p.path})${note}`,
      value: p.path,
      checked: isRegistered && p.status === 'outdated',
      disabled: isLatest ? (i18n.t('cli.update.projectLatestSuffix') as string) : false,
    };
  });

  const selected = await checkbox({
    message: i18n.t('cli.update.interactiveSelect'),
    choices,
  });

  if (selected.length === 0) {
    console.log(i18n.t('cli.update.interactiveNoneSelected'));
    return true;
  }
  console.log(i18n.t('cli.update.interactiveUpdating'));
  for (const projectPath of selected) {
    await updateSingleProject(projectPath, options, results).catch(reportProjectFailure);
  }

  // The checkbox disables projects already at the CLI version, so the current directory would
  // never reach the orphan retirement that runs inside update() (#1939). Run it for that one, but
  // not for a folder that nobody registered.
  const cwd = process.cwd();
  const isRegistered = (p: (typeof projects)[number]): boolean => p.detectionMethod === 'registry';
  if (projects.some((p) => p.status === 'latest' && isRegistered(p) && isSamePath(p.path, cwd))) {
    await updateSingleProject(cwd, options, results).catch(reportProjectFailure);
  }

  return true;
}

function reportProjectFailure(error: unknown): void {
  process.exitCode = 1;
  const errorMessage = error instanceof Error ? error.message : String(error);
  console.error(i18n.t('cli.update.allProjectFailed', { error: errorMessage }));
}

/** Same directory after symlink resolution (`/var` vs `/private/var`); falls back to resolve(). */
function isSamePath(a: string, b: string): boolean {
  const real = (path: string): string => {
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  };
  return real(a) === real(b);
}

/**
 * Build components list from CLI flags
 */
function buildComponentsList(options: UpdateCommandOptions): UpdateComponent[] | undefined {
  const components: UpdateComponent[] = [];

  if (options.agents) {
    components.push('agents');
  }
  if (options.skills) {
    components.push('skills');
  }
  if (options.rules) {
    components.push('rules');
  }
  if (options.guides) {
    components.push('guides');
  }
  if (options.hooks) {
    components.push('hooks');
  }
  if (options.contexts) {
    components.push('contexts');
  }

  // If no specific components selected, return undefined (update all)
  return components.length > 0 ? components : undefined;
}

/** Where retired leftovers go, as a pattern: dry runs and results without `backupDir`. */
const RETIRED_BACKUP_PATTERN = '.omcustom-backup-<timestamp>/retired';

/** Whether a dry run found anything that the real run would write. */
function changesAnything(result: UpdateResult): boolean {
  return (
    updatedComponentsOf(result).length > 0 ||
    [
      result.rewrittenRootFiles,
      result.removedDeprecatedFiles,
      result.orphanRetirement?.wouldRemove,
      result.rtkRetirement?.wouldRemove,
      result.mergedFiles,
    ].some((paths) => (paths?.length ?? 0) > 0)
  );
}

/** Print the merged settings, and the deprecated files and RTK files that are moved. */
function printRetiredFiles(result: UpdateResult): void {
  const merged = result.mergedFiles ?? [];
  printPathGroup(
    i18n.t(result.dryRun ? 'cli.update.mergedWouldWrite' : 'cli.update.mergedWritten', {
      count: String(merged.length),
    }),
    merged
  );
  if (result.hookRetirement) printHookChanges(result.hookRetirement, result.dryRun);
  if (result.hookCalls) printHookCalls(result.hookCalls, result.hookRetirement);
  const rtk = result.rtkRetirement;
  const others = new Set([...(result.orphanRetirement?.removed ?? []), ...(rtk?.removed ?? [])]);
  const deprecated = (result.removedDeprecatedFiles ?? []).filter((path) => !others.has(path));
  printMoved(result, deprecated, {
    gone: 'cli.update.deprecatedRemoved',
    kept: result.dryRun ? 'cli.update.deprecatedWouldMove' : 'cli.update.deprecatedMoved',
  });
  printMoved(result, (result.dryRun ? rtk?.wouldRemove : rtk?.removed) ?? [], {
    gone: 'cli.update.rtkRemoved',
    kept: result.dryRun ? 'cli.update.rtkWouldMove' : 'cli.update.rtkMoved',
  });
}

/** Why the copies of a run stayed; null when {@link printSweep} says it. */
function whyCopiesStay(result: UpdateResult): string | null {
  if (result.keepsCopies) return 'cli.update.copiesStayBackup';
  if (!result.success || describeFailures(result) !== null) return 'cli.update.copiesStayUnchecked';
  return result.sweepProblem === undefined ? 'cli.update.copiesStayUnproven' : null;
}

/**
 * Print files that left the project: those without a copy, which were as shipped, and those that are in
 * the backup, with the reason. Returns how many are there.
 */
function printMoved(
  result: UpdateResult,
  paths: readonly string[],
  keys: { gone: string; kept: string }
): number {
  const { sweptFiles, retiredBackupDir } = result;
  const swept = new Set(sweptFiles);
  const gone = paths.filter((path) => swept.has(path));
  const kept = paths.filter((path) => !swept.has(path));
  printPathGroup(i18n.t(keys.gone, { count: String(gone.length) }), gone);
  const path = retiredBackupDir ?? RETIRED_BACKUP_PATTERN;
  printPathGroup(i18n.t(keys.kept, { count: String(kept.length), path }), kept);
  const reason = whyCopiesStay(result);
  if (kept.length > 0 && !result.dryRun && reason !== null) console.log(i18n.t(reason));
  return kept.length;
}

/** Say what becomes of the copies on a dry run, and when the real one could not look through them. */
function printSweep(result: UpdateResult): void {
  if (result.sweepProblem !== undefined) {
    const path = result.retiredBackupDir ?? RETIRED_BACKUP_PATTERN;
    console.warn(i18n.t('cli.update.sweepFailed', { path, reason: result.sweepProblem }));
  }
  const saves = [
    result.removedDeprecatedFiles,
    result.orphanRetirement?.wouldRemove,
    result.rtkRetirement?.wouldRemove,
    result.replacedFiles?.files,
    result.protectedFiles?.backedUp,
  ];
  if (!result.dryRun || result.keepsCopies || !saves.some((files) => (files?.length ?? 0) > 0))
    return;
  console.log(i18n.t('cli.update.sweepPreview'));
}

/**
 * Print leftovers that oh-my-customcode no longer ships (#1935): files moved to the backup (with
 * the backup directory and how to restore, #1938), dry-run candidates, and what stays.
 *
 * What the preserve settings keep gets one count line; what the user declined is not repeated (the
 * prompt already said so); files of the user's own are listed. The rest is printed with the
 * warnings on a single project update; `withReasons` (used by `--all`, which prints no warnings)
 * names it here.
 */
function printOrphanRetirement(result: UpdateResult, withReasons = false): void {
  const orphans = result.orphanRetirement;
  if (!orphans) return;
  const count = (items: readonly unknown[]): string => String(items.length);
  const keys = { gone: 'cli.update.orphansRemoved', kept: 'cli.update.orphansMoved' };
  const inBackup = { ...result, retiredBackupDir: orphans.backupDir ?? result.retiredBackupDir };
  if (printMoved(inBackup, orphans.removed, keys) > 0) {
    console.log(i18n.t('cli.update.orphansRestoreHint'));
  }
  printPathGroup(
    i18n.t('cli.update.orphansWouldMove', {
      count: count(orphans.wouldRemove),
      path: RETIRED_BACKUP_PATTERN,
    }),
    orphans.wouldRemove
  );
  const byPreserveSettings = orphans.preserved.filter(
    (entry) => entry.keptBy === 'preserve-settings'
  );
  if (byPreserveSettings.length > 0) {
    console.log(
      i18n.t('cli.update.orphansKeptByPreserveSettings', { count: count(byPreserveSettings) })
    );
  }
  const own = orphans.preserved.flatMap(({ keptBy, files, path }) =>
    keptBy === 'own' ? (files ?? [path]) : []
  );
  printPathGroup(i18n.t('cli.update.orphansOwn', { count: count(own) }), own);
  if (!withReasons) return;
  const named = [...orphans.preserved, ...(result.rtkRetirement?.preserved ?? [])];
  for (const { path, reason, keptBy } of named) {
    if (keptBy !== undefined && keptBy !== 'called') continue;
    console.log(i18n.t('cli.update.unitKept', { path, reason }));
  }
}

/** i18n key for each reason an `ontology-rag` entry was left in `.mcp.json`. */
const MCP_KEPT_REASON_KEYS = {
  modified: 'cli.update.ontologyRagMcpKeptModified',
  preserved: 'cli.update.ontologyRagMcpKeptPreserved',
  'manifest-unreadable': 'cli.update.ontologyRagMcpKeptManifestUnreadable',
  'not-regular': 'cli.update.ontologyRagMcpKeptNotRegular',
  changed: 'cli.update.ontologyRagMcpKeptChanged',
} as const;

/** The status line for the `ontology-rag` server entry in `.mcp.json`. */
function ontologyRagMcpLine(
  status: NonNullable<NonNullable<UpdateResult['ontologyRagRetirement']>['mcpServer']>
): string {
  switch (status.status) {
    case 'removed':
      return i18n.t('cli.update.ontologyRagMcpRemoved', { path: status.backupPath });
    case 'would-remove':
      return i18n.t('cli.update.ontologyRagMcpWouldRemove');
    case 'kept': {
      const line = i18n.t(MCP_KEPT_REASON_KEYS[status.reason]);
      if (status.backupPath === undefined) return line;
      return `${line}. ${i18n.t('cli.update.ontologyRagMcpOriginal', { path: status.backupPath })}`;
    }
    case 'unreadable':
      return i18n.t('cli.update.ontologyRagMcpUnreadable', { reason: status.detail });
    case 'failed':
      return i18n.t('cli.update.ontologyRagMcpFailed', { reason: status.detail });
  }
}

/**
 * Print what update did about the retired ontology-rag (#1960), one line per status; nothing
 * when the result has none. These are not repeated in `warnings`, so `--all` (which prints no
 * warnings) shows them too.
 */
function printOntologyRagRetirement(result: UpdateResult): void {
  const retirement = result.ontologyRagRetirement;
  if (!retirement) return;
  if (retirement.mcpServer) {
    const line = ontologyRagMcpLine(retirement.mcpServer);
    const failed =
      retirement.mcpServer.status === 'unreadable' || retirement.mcpServer.status === 'failed';
    if (failed) console.warn(line);
    else console.log(line);
  }
  if (retirement.ontologyDirLeft) console.log(i18n.t('cli.update.ontologyDirLeft'));
  if (retirement.venvHasOntologyRag) console.log(i18n.t('cli.update.ontologyRagVenvNotice'));
}

/** Print `paths` like {@link printPathGroup}, but at most five, then a count; a dry run names all. */
function printFewPaths(header: string, paths: readonly string[], dryRun = false): void {
  const shown = dryRun ? paths.length : 5;
  printPathGroup(header, paths.slice(0, shown));
  if (paths.length > shown) {
    console.log(`  ${i18n.t('cli.update.andMore', { count: String(paths.length - shown) })}`);
  }
}

/**
 * Print which MUST rules stay on their old text because the user edited them, with how to get the
 * new version, and which were updated after a backup because their origin is unknown.
 */
function printProtectedFiles(result: UpdateResult): void {
  const { keptEdited = [], backedUp = [] } = result.protectedFiles ?? {};
  printFewPaths(
    i18n.t(result.dryRun ? 'cli.update.protectedWouldBackUp' : 'cli.update.protectedBackedUp', {
      count: String(backedUp.length),
      path: result.retiredBackupDir ?? RETIRED_BACKUP_PATTERN,
    }),
    backedUp,
    result.dryRun
  );
  printFewPaths(
    i18n.t('cli.update.protectedKept', { count: String(keptEdited.length) }),
    keptEdited,
    result.dryRun
  );
  if (keptEdited.length > 0) console.log(i18n.t('cli.update.protectedKeptHint'));
}

/** Advise on a CLAUDE.md that this run left without the index rows its new rules rely on. */
function printRuleIndexAdvice({ outdatedRuleIndex }: UpdateResult): void {
  if (!outdatedRuleIndex) return;
  const { rules, preserved, template } = outdatedRuleIndex;
  const key = preserved ? 'cli.update.ruleIndexPreserved' : 'cli.update.ruleIndexNotSelected';
  console.log(i18n.t(key, { rules: rules.join(', '), template }));
}

/** Say that the entry doc was left alone because its markers are unclear. */
function printUnclearEntryDoc({ unclearEntryDoc }: UpdateResult, dir: string, batch = false): void {
  if (!unclearEntryDoc) return;
  const text = i18n.t('entryDocUnclear', { lines: unclearEntryDoc.join(', ') });
  console.warn(withFolder(text, dir, batch));
}

/** Print what the agents of the project need a look at: an unknown domain, and missing skills. */
function printAgentAdvice(
  { unknownDomain, skillReferences = [] }: UpdateResult,
  dir: string,
  batch = false
): void {
  if (unknownDomain !== undefined) {
    console.warn(i18n.t('domainUnknown', { domain: unknownDomain }));
  }
  printPathGroup(
    skillsMissingHeader(skillReferences),
    skillReferences.map((reference) => describeSkillReference(reference, dir, batch))
  );
}

/** Print what a dry run found that the real run could not write. */
function printWouldFail(result: UpdateResult): void {
  for (const reason of result.wouldFail ?? []) {
    console.warn(i18n.t('cli.update.wouldFail', { reason }));
  }
}

/** Print how many missing hooks update registered, or would register on a dry run (#2117). */
function printHookRegistration(result: UpdateResult): void {
  const { registered = 0, wouldRegister = 0 } = result.hookRegistration ?? {};
  if (registered > 0) {
    console.log(i18n.t('cli.update.hooksRegistered', { count: String(registered) }));
  }
  if (wouldRegister > 0) {
    console.log(i18n.t('cli.update.hooksWouldRegister', { count: String(wouldRegister) }));
  }
}

/** How many components ended in each way; a failed one counts as failed only. */
interface ComponentCounts {
  updated: number;
  skipped: number;
  failed: number;
}

/** The message update() recorded for a failed component. */
function failureReason(result: UpdateResult, component: UpdateComponent): string {
  const prefix = `Failed to update ${component}: `;
  return result.warnings.find((w) => w.startsWith(prefix))?.slice(prefix.length) ?? '';
}

/**
 * Print one line per component. A failed component is in `skippedComponents` (and after `--hard`
 * maybe in `updatedComponents`) too; it is printed and counted as failed only.
 */
function printComponents(result: UpdateResult): ComponentCounts {
  const failed = result.failedComponents ?? [];
  const wouldFail = result.wouldFailComponents ?? [];
  const updated = updatedComponentsOf(result);
  const skipped = result.skippedComponents.filter(
    (component) => !failed.includes(component) && !wouldFail.includes(component)
  );

  for (const component of updated) {
    const key = result.dryRun ? 'cli.update.componentWouldUpdate' : 'cli.update.componentUpdated';
    console.log(i18n.t(key, { component }));
  }
  for (const component of skipped) {
    console.log(i18n.t('cli.update.componentSkipped', { component }));
  }
  for (const component of failed) {
    const error = failureReason(result, component);
    console.log(i18n.t('cli.update.componentFailed', { component, error }));
  }
  return { updated: updated.length, skipped: skipped.length, failed: failed.length };
}

/** Print the root files and entry doc the update writes, or would write, because they differ. */
function printRootFiles(result: UpdateResult): void {
  // The list is made before the writes: after a failure it says nothing about what was written
  const rootFiles = result.success ? (result.rewrittenRootFiles ?? []) : [];
  const header = result.dryRun ? 'cli.update.rootFilesWouldWrite' : 'cli.update.rootFilesWritten';
  printPathGroup(i18n.t(header, { count: String(rootFiles.length) }), rootFiles);
}

/** Print how many files are preserved; a dry run lists the ones a copy would keep separately. */
function printPreservedCount(result: UpdateResult): void {
  const preserved = result.wouldPreserveFiles
    ? new Set([...result.preservedFiles, ...result.wouldPreserveFiles]).size
    : result.preservedFiles.length;
  if (preserved > 0) {
    console.log(i18n.t('cli.update.preservedFiles', { count: String(preserved) }));
  }
  for (const path of result.wouldPreserveFiles ?? []) console.log(`  - ${path}`);
}

/** Print the closing line: the counts, with the failures when there are any, or the error. */
function printSummary(result: UpdateResult, counts: ComponentCounts): void {
  if (result.success) {
    const repairs = result.failedRepairs ?? [];
    // The warnings above say the others already
    for (const repair of repairs.filter((line) => result.repairAdvice?.[line] === undefined)) {
      console.log(i18n.t('cli.update.repairFailed', { repair }));
    }
    // On a dry run every failure is in `wouldFail`, those of components too
    const failed = counts.failed + repairs.length + (result.wouldFail?.length ?? 0);
    const values = { updated: String(counts.updated), skipped: String(counts.skipped) };
    console.log(
      failed > 0
        ? i18n.t(
            result.dryRun
              ? 'cli.update.summaryDryRunWithFailures'
              : 'cli.update.summaryWithFailures',
            { ...values, failed: String(failed) }
          )
        : i18n.t(result.dryRun ? 'cli.update.summaryDryRun' : 'cli.update.summary', values)
    );
  } else if (result.error) {
    console.error(i18n.t('cli.update.summaryFailed', { error: result.error }));
  }
}

/**
 * Print update results. `targetDir`: the project, for commands that have to run in it.
 */
export function printUpdateResults(result: UpdateResult, targetDir = process.cwd()): void {
  const counts = printComponents(result);
  printRootFiles(result);
  printPreservedCount(result);

  // Show namespace synced files
  if ((result.namespaceSynced?.length ?? 0) > 0) {
    console.log(
      i18n.t('cli.update.namespaceSynced', { count: String(result.namespaceSynced.length) })
    );
    for (const file of result.namespaceSynced) {
      console.log(`  ↻ ${file}`);
    }
  }

  printRetiredFiles(result);
  printOrphanRetirement(result);
  printOntologyRagRetirement(result);
  printProtectedFiles(result);
  printReplacedFiles(result.replacedFiles, result.dryRun);
  printSweep(result);
  printRuleIndexAdvice(result);
  printUnclearEntryDoc(result, targetDir);
  printAgentAdvice(result, targetDir);
  printWouldFail(result);
  printHookRegistration(result);

  // Show backup path
  if (result.backedUpPaths.length > 0) {
    for (const path of result.backedUpPaths) {
      console.log(i18n.t('cli.update.backupCreated', { path }));
    }
  }

  // Show warnings
  for (const warning of result.warnings) {
    console.warn(warning);
  }

  printAuditLogNotice([result]);
  printSummary(result, counts);
}

/**
 * Import UpdateResult type from core
 */
type UpdateResult = Awaited<ReturnType<typeof update>>;

export default updateCommand;
