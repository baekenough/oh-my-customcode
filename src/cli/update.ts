/**
 * omcustom update command
 * Updates agents to the latest version
 *
 * Supports three modes:
 * 1. Single-project update (default): updates current directory
 * 2. --all flag: batch update all outdated projects found by project discovery
 * 3. Interactive (TTY, no --all): checkbox UI to select which projects to update
 */

import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';

import packageJson from '../../package.json';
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
  /** Batch update all outdated projects found by project discovery */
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
 * files, then asks a y/N question. Only 'y' or 'yes' moves them to the backup; anything else,
 * including an empty answer, keeps them. Ctrl+C keeps them too and says so (the update goes on:
 * the components are already updated, and stopping now would leave a stale lock); any other
 * failure of `ask` is passed on, and update() keeps the files with a warning.
 */
export function createOrphanRemovalPrompt(
  targetDir: string,
  ask: AskLine = askLine
): OrphanRemovalConfirmation {
  return async (paths, { backupDir }) => {
    console.log(
      i18n.t('cli.update.orphanConfirmHeader', {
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
      answer = await ask(i18n.t('cli.update.orphanConfirmPrompt'));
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

  try {
    if (options.all) {
      await updateAllProjects(options);
      return;
    }

    if (process.stdout.isTTY && !options.dryRun) {
      const didInteractive = await maybeRunInteractiveUpdate(options);
      if (didInteractive) return;
    }

    await updateSingleProject(process.cwd(), options);
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(i18n.t('cli.update.summaryFailed', { error: errorMessage }));
    process.exit(1);
  }
}

/**
 * Update a single project directory
 */
async function updateSingleProject(
  targetDir: string,
  options: UpdateCommandOptions
): Promise<boolean> {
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
      ? createOrphanRemovalPrompt(targetDir)
      : undefined,
  };

  const result = await update(updateOptions);

  // Print results
  printUpdateResults(result);

  if (!result.success) {
    process.exit(1);
  }
  return true;
}

type ProjectUpdateOutcome = 'updated' | 'failed' | 'skipped';

/**
 * Log the result of a single project update (`--all`) and return the outcome, followed by the
 * project's orphan retirement (removed, would-remove on a dry run, kept with the reason), which
 * the batch output would otherwise hide (its warnings are not printed per project).
 * Extracted to keep updateAllProjects below the complexity limit.
 */
export function reportProjectUpdateResult(
  project: { name: string; version: string | null },
  result: UpdateResult,
  currentVersion: string
): ProjectUpdateOutcome {
  let outcome: ProjectUpdateOutcome;
  if (result.success && result.skippedSource) {
    console.log(i18n.t('cli.update.allProjectSkippedSource', { name: project.name }));
    outcome = 'skipped';
  } else if (result.success) {
    const from = result.previousVersion || project.version || 'unknown';
    const to = result.newVersion || currentVersion;
    console.log(i18n.t('cli.update.allProjectUpdated', { from, to }));
    outcome = 'updated';
  } else {
    const errorMsg = result.error ?? 'unknown error';
    console.log(i18n.t('cli.update.allProjectFailed', { error: errorMsg }));
    outcome = 'failed';
  }
  printOrphanRetirement(result, true);
  printOntologyRagRetirement(result);
  printProtectedFiles(result);
  printHookRegistration(result);
  // `--all` prints no other warnings, and unregistered hooks do not run
  if (result.hookRegistration?.problem) console.warn(result.hookRegistration.problem);
  return outcome;
}

/**
 * Batch update all outdated projects found by project discovery.
 * Runs sequentially so progress output is readable.
 */
async function updateAllProjects(options: UpdateCommandOptions): Promise<void> {
  const { findProjects } = await import('./projects.js');
  const { cleanRegistry } = await import('../core/registry.js');
  const currentVersion = packageJson.version as string;

  // Remove stale registry entries whose paths no longer exist on disk.
  // This prevents update --all from trying to recreate deleted project folders.
  await cleanRegistry();

  console.log(i18n.t('cli.update.allScanning'));
  const projects = await findProjects();

  if (projects.length === 0) {
    console.log(i18n.t('cli.update.allNoneFound'));
    return;
  }

  const outdated = projects.filter((p) => p.status === 'outdated');

  if (outdated.length === 0) {
    console.log(i18n.t('cli.update.allNoneOutdated'));
    return;
  }

  console.log(i18n.t('cli.update.allOutdatedFound', { count: String(outdated.length) }));

  let updatedCount = 0;
  let failedCount = 0;

  for (const [index, project] of outdated.entries()) {
    const current = String(index + 1);
    const total = String(outdated.length);
    process.stdout.write(
      `${i18n.t('cli.update.allProjectUpdating', { current, total, name: project.name })} `
    );

    try {
      const components = buildComponentsList(options);
      const updateOptions: UpdateOptions = {
        targetDir: project.path,
        components,
        force: options.force,
        preserveCustomizations: true,
        forceOverwriteAll: options.forceOverwriteAll,
        dryRun: options.dryRun,
        backup: options.backup,
        hard: options.hard,
      };

      const result = await update(updateOptions);
      const outcome = reportProjectUpdateResult(project, result, currentVersion);
      if (outcome === 'updated') {
        updatedCount++;
      } else if (outcome === 'failed') {
        failedCount++;
      }
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.log(i18n.t('cli.update.allProjectFailed', { error: errorMessage }));
      failedCount++;
    }
  }

  console.log(
    i18n.t('cli.update.allDone', {
      updated: String(updatedCount),
      failed: String(failedCount),
    })
  );
}

/**
 * Interactive checkbox UI for selecting projects to update.
 * Returns true if interactive mode was triggered (project list found),
 * false if there are no discovered projects and we should fall back to
 * single-project update.
 */
async function maybeRunInteractiveUpdate(options: UpdateCommandOptions): Promise<boolean> {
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
    return {
      name: `${p.name.padEnd(25)} ${versionLabel.padEnd(10)} → ${currentVersion}  (${p.path})`,
      value: p.path,
      checked: p.status === 'outdated',
      disabled: isLatest ? (i18n.t('cli.update.projectLatestSuffix') as string) : false,
    };
  });

  const selected = await checkbox({
    message: i18n.t('cli.update.interactiveSelect'),
    choices,
  });

  if (selected.length === 0) {
    console.log(i18n.t('cli.update.interactiveNoneSelected'));
  } else {
    console.log(i18n.t('cli.update.interactiveUpdating'));
    for (const projectPath of selected) {
      await updateSingleProject(projectPath, options).catch(reportProjectFailure);
    }
  }

  // The checkbox disables projects already at the CLI version, so the current directory would
  // never reach the orphan retirement that runs inside update() (#1939). Run it for that one.
  const cwd = process.cwd();
  if (projects.some((p) => p.status === 'latest' && isSamePath(p.path, cwd))) {
    await updateSingleProject(cwd, options).catch(reportProjectFailure);
  }

  return true;
}

function reportProjectFailure(error: unknown): void {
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

/** Print `paths` below a header, or nothing when there are none. */
function printPathGroup(header: string, paths: readonly string[]): void {
  if (paths.length === 0) return;
  console.log(header);
  for (const path of paths) {
    console.log(`  - ${path}`);
  }
}

/**
 * Print leftovers that oh-my-customcode no longer ships (#1935): files moved to the backup (with
 * the backup directory and how to restore, #1938), dry-run candidates, and kept files.
 *
 * Kept files (#1938-1): those kept by the user's preserve settings get one count line; those kept
 * because the user declined the confirmation are not repeated (the prompt already said so); the
 * rest are listed for the user to act on. Their reasons are printed with the warnings on a single
 * project update; `withReasons` (used by `--all`, which prints no warnings) appends them.
 */
function printOrphanRetirement(result: UpdateResult, withReasons = false): void {
  const orphans = result.orphanRetirement;
  if (!orphans) return;
  const count = (items: readonly unknown[]): string => String(items.length);
  printPathGroup(
    i18n.t('cli.update.orphansMoved', {
      count: count(orphans.removed),
      path: orphans.backupDir ?? RETIRED_BACKUP_PATTERN,
    }),
    orphans.removed
  );
  if (orphans.removed.length > 0) {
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
  const actionable = orphans.preserved.filter((entry) => entry.keptBy === undefined);
  printPathGroup(
    i18n.t(withReasons ? 'cli.update.orphansPreservedWithReasons' : 'cli.update.orphansPreserved', {
      count: count(actionable),
    }),
    actionable.map((entry) => (withReasons ? `${entry.path} (${entry.reason})` : entry.path))
  );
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
    case 'kept':
      return i18n.t(MCP_KEPT_REASON_KEYS[status.reason]);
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

/** Print `paths` below a header like {@link printPathGroup}, but at most five, then a count. */
function printFewPaths(header: string, paths: readonly string[]): void {
  const shown = 5;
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
    i18n.t('cli.update.protectedBackedUp', {
      count: String(backedUp.length),
      path: result.retiredBackupDir ?? RETIRED_BACKUP_PATTERN,
    }),
    backedUp
  );
  printFewPaths(
    i18n.t('cli.update.protectedKept', { count: String(keptEdited.length) }),
    keptEdited
  );
  if (keptEdited.length > 0) console.log(i18n.t('cli.update.protectedKeptHint'));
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

/**
 * Print update results
 */
export function printUpdateResults(result: UpdateResult): void {
  // Show updated components
  for (const component of result.updatedComponents) {
    console.log(i18n.t('cli.update.componentUpdated', { component }));
  }

  // Show skipped components
  for (const component of result.skippedComponents) {
    console.log(i18n.t('cli.update.componentSkipped', { component }));
  }

  // Show preserved files
  if (result.preservedFiles.length > 0) {
    console.log(
      i18n.t('cli.update.preservedFiles', { count: String(result.preservedFiles.length) })
    );
  }

  // Show namespace synced files
  if ((result.namespaceSynced?.length ?? 0) > 0) {
    console.log(
      i18n.t('cli.update.namespaceSynced', { count: String(result.namespaceSynced.length) })
    );
    for (const file of result.namespaceSynced) {
      console.log(`  ↻ ${file}`);
    }
  }

  printOrphanRetirement(result);
  printOntologyRagRetirement(result);
  printProtectedFiles(result);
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

  // Show summary
  if (result.success) {
    console.log(
      i18n.t('cli.update.summary', {
        updated: String(result.updatedComponents.length),
        skipped: String(result.skippedComponents.length),
      })
    );
  } else if (result.error) {
    console.error(i18n.t('cli.update.summaryFailed', { error: result.error }));
  }
}

/**
 * Import UpdateResult type from core
 */
type UpdateResult = Awaited<ReturnType<typeof update>>;

export default updateCommand;
