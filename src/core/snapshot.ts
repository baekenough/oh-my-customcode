/**
 * Snapshot installation for oh-my-customcode
 * Handles installing from a pre-configured team snapshot directory
 */

import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import packageJson from '../../package.json';
import { printReplacedFiles } from '../cli/replaced-files.js';
import { i18n } from '../i18n/index.js';
import { copyDirectory, ensureDirectory } from '../utils/fs.js';
import { ensureBackupGitignore } from './backup-layout.js';
import {
  assertConfigWritable,
  getConfigPath,
  loadConfig,
  readConfig,
  readUserConfig,
  saveConfig,
} from './config.js';
import { RollbackError, type RolledBack, rollbackInit, rolledBackText } from './init-rollback.js';
import { initRefusal } from './installation.js';
import { getProviderLayout } from './layout.js';
import { LOCKFILE_NAME, recordInstalledVersion } from './lockfile.js';
import { assertOwnFilesSeparate } from './own-files.js';
import { isLockError, lockProject, refuseUnfinished } from './project-lock-message.js';
import { lstatOrNull } from './project-path.js';
import { registerProject } from './registry.js';
import { ReplaceGuard, RunBackup } from './replace-guard.js';
import { stateOfTree } from './source-state.js';

/**
 * Options for the init command
 */
export interface InitOptions {
  /** Only put the project back that an interrupted `init` left */
  rollback?: boolean;
  /** Language for templates and messages (en|ko) */
  lang?: 'en' | 'ko';
  /** Whether to overwrite existing files */
  force?: boolean;
  /** Install even over a project that is newer than this CLI (`init --force` on the CLI) */
  allowNewer?: boolean;
  /**
   * Install only agents for the specified domain.
   * Valid values: backend, frontend, data-engineering, devops.
   * When omitted, all agents are installed (backward compatible).
   */
  domain?: string;
  /** Skip interactive wizard, use defaults */
  yes?: boolean;
  /** Install from a pre-configured team snapshot directory */
  fromSnapshot?: string;
}

/**
 * Result of the init command
 */
export interface InitResult {
  success: boolean;
  message: string;
  installedPaths?: string[];
  errors?: string[];
  /** True when init started and something failed: the CLI then exits non-zero (#2127) */
  failed?: true;
}

/**
 * Before the first write: stop on an unreadable config, and refuse a project newer than this CLI
 * unless told to. Returns the refusal, or null.
 */
async function refusalOf(targetDir: string, options: InitOptions): Promise<string | null> {
  await loadConfig(targetDir);
  const refusal = await initRefusal(targetDir, packageJson.version);
  return options.allowNewer || options.force ? null : refusal;
}

/** Say that an interrupted `init` was undone, and where what came after it is. */
export async function sayRolledBack(earlier: RolledBack): Promise<void> {
  for (const line of [i18n.t('init.rolledBackEarlier'), ...rolledBackText(earlier)])
    console.log(line);
  await earlier.told();
}

/** Say why nothing is installed. */
function refuse(reason: string): InitResult {
  console.error(reason);
  return { success: false, failed: true, message: i18n.t('cli.init.failed'), errors: [reason] };
}

/**
 * Install from a pre-configured team snapshot
 */
export async function installFromSnapshot(
  targetDir: string,
  snapshotPath: string,
  options: InitOptions
): Promise<InitResult> {
  // Validate snapshot path
  if (!existsSync(snapshotPath)) return refuse(`Snapshot path not found: ${snapshotPath}`);

  const layout = getProviderLayout();
  const snapshotClaude = join(snapshotPath, layout.rootDir);
  if (!existsSync(snapshotClaude)) {
    return refuse(`Invalid snapshot: missing ${layout.rootDir}/ directory in ${snapshotPath}`);
  }

  try {
    await ensureDirectory(targetDir);
    return await lockProject(
      targetDir,
      'init',
      async () => {
        const earlier = await rollbackInit(targetDir);
        if (earlier !== null) await sayRolledBack(earlier);
        await refuseUnfinished(snapshotPath);
        return copySnapshot(targetDir, snapshotPath, options);
      },
      { marker: 'allow' }
    );
  } catch (error) {
    if (!isLockError(error) && !(error instanceof RollbackError)) throw error;
    return refuse(error.message);
  }
}

/** Every file of the snapshot by its path in the project. */
async function filesOf(snapshotPath: string, parts: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  const visit = async (path: string): Promise<void> => {
    const at = await lstatOrNull(join(snapshotPath, path));
    if (at?.isDirectory()) {
      for (const name of await readdir(join(snapshotPath, path))) await visit(`${path}/${name}`);
    } else if (at !== null) found.push(path);
  };
  for (const part of parts) await visit(part);
  return found;
}

/** The installation itself, with the project locked. */
async function copySnapshot(
  targetDir: string,
  snapshotPath: string,
  options: InitOptions
): Promise<InitResult> {
  const layout = getProviderLayout();
  console.log(`Installing from snapshot: ${snapshotPath}`);
  const guard = new ReplaceGuard(targetDir, new RunBackup(targetDir, layout.backupDirPrefix), {
    writesToo: async (path) =>
      /^(\.claude\/|guides\/|CLAUDE\.md$)/.test(path) && existsSync(join(snapshotPath, path)),
  });

  // Before the outcome, which is the last line
  const reportReplaced = async (): Promise<void> => {
    if (guard.replaced?.files.length) await ensureBackupGitignore(targetDir, { guard });
    printReplacedFiles(guard.replaced);
  };

  const parts = [layout.rootDir, 'guides', layout.entryFile];
  try {
    await assertOwnFilesSeparate(targetDir, { more: await filesOf(snapshotPath, parts) });
    const before = await stateOfTree(snapshotPath, parts);
    const refusal = await refusalOf(targetDir, options);
    if (refusal !== null) return refuse(refusal);

    // Before the first write, as in init. A snapshot install makes no config of its own
    if ((await readUserConfig(targetDir)) !== null) await assertConfigWritable(targetDir);

    const relativeWithin = parts.map((name) => join(snapshotPath, name));
    // What is replaced is saved first; the rest of the project stays as it is
    await guard.all(async () => {
      for (const name of [layout.rootDir, 'guides']) {
        const source = join(snapshotPath, name);
        if (!existsSync(source)) continue;
        await copyDirectory(source, join(targetDir, name), {
          absoluteLinks: true,
          relativeWithin,
          guard,
        });
      }
      const entry = join(snapshotPath, layout.entryFile);
      if (existsSync(entry)) {
        const options = { absoluteLinks: true, relativeWithin };
        await guard.copyEntry(entry, join(targetDir, layout.entryFile), options);
      }
    });

    // Nobody locks it: it can be a folder that others share
    if ((await stateOfTree(snapshotPath, parts)) !== before) {
      throw new Error(`${snapshotPath} changed while it was installed. Run the command again`);
    }

    // The files are in place: a record that cannot be written does not stop the rest, but it is a
    // failure, as in init
    let failed = false;
    const record = async (name: string, write: () => Promise<void>): Promise<void> => {
      try {
        await write();
      } catch (error) {
        failed = true;
        const reason = error instanceof Error ? error.message : String(error);
        console.warn(`Warning: Failed to write ${name}: ${reason}`);
      }
    };
    await record(LOCKFILE_NAME, () =>
      recordInstalledVersion(targetDir, packageJson.version, guard)
    );
    // A normal install also records the version in the config; a snapshot install creates none
    await record(basename(getConfigPath(targetDir)), async () => {
      if ((await readUserConfig(targetDir)) === null) return;
      const { config, version } = await readConfig(targetDir);
      config.version = packageJson.version;
      await saveConfig(targetDir, config, { version, guard });
    });

    // Register project in the local registry (non-blocking)
    try {
      await registerProject(targetDir, packageJson.version);
    } catch {
      // Registry write is informational only — never block snapshot install
    }

    await reportReplaced();
    if (failed) {
      const message = i18n.t('cli.init.finishedWithErrors');
      console.error(message);
      return { success: true, failed: true, message };
    }
    const message = `Installed from snapshot: ${snapshotPath}`;
    console.log(`\n${message}`);
    console.log(i18n.t('cli.init.success'));
    return { success: true, message };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    await reportReplaced();
    console.error(i18n.t('cli.init.failed'), errorMessage);
    return {
      success: false,
      failed: true,
      message: i18n.t('cli.init.failed'),
      errors: [errorMessage],
    };
  }
}
