/**
 * Snapshot installation for oh-my-customcode
 * Handles installing from a pre-configured team snapshot directory
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import packageJson from '../../package.json';
import { readLockFile, writeLockFile } from '../cli/projects.js';
import { printReplacedFiles } from '../cli/replaced-files.js';
import { i18n } from '../i18n/index.js';
import { copyDirectory } from '../utils/fs.js';
import { ensureBackupGitignore } from './backup-layout.js';
import { loadConfig, readUserConfig, saveConfig } from './config.js';
import { initRefusal } from './installation.js';
import { getProviderLayout } from './layout.js';
import { registerProject } from './registry.js';
import { ReplaceGuard, RunBackup } from './replace-guard.js';

/**
 * Options for the init command
 */
export interface InitOptions {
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

/**
 * Install from a pre-configured team snapshot
 */
export async function installFromSnapshot(
  targetDir: string,
  snapshotPath: string,
  options: InitOptions
): Promise<InitResult> {
  // Validate snapshot path
  if (!existsSync(snapshotPath)) {
    return {
      success: false,
      failed: true,
      message: i18n.t('cli.init.failed'),
      errors: [`Snapshot path not found: ${snapshotPath}`],
    };
  }

  const layout = getProviderLayout();
  const snapshotClaude = join(snapshotPath, layout.rootDir);
  if (!existsSync(snapshotClaude)) {
    return {
      success: false,
      failed: true,
      message: i18n.t('cli.init.failed'),
      errors: [`Invalid snapshot: missing ${layout.rootDir}/ directory in ${snapshotPath}`],
    };
  }

  console.log(`Installing from snapshot: ${snapshotPath}`);
  const guard = new ReplaceGuard(targetDir, new RunBackup(targetDir, layout.backupDirPrefix), {
    writesToo: async (path) =>
      /^(\.claude\/|guides\/|CLAUDE\.md$)/.test(path) && existsSync(join(snapshotPath, path)),
  });

  try {
    const refusal = await refusalOf(targetDir, options);
    if (refusal !== null) {
      console.error(refusal);
      return {
        success: false,
        failed: true,
        message: i18n.t('cli.init.failed'),
        errors: [refusal],
      };
    }

    // What is replaced is saved first; the rest of the project stays as it is
    await guard.all(async () => {
      for (const name of [layout.rootDir, 'guides']) {
        const source = join(snapshotPath, name);
        if (!existsSync(source)) continue;
        await copyDirectory(source, join(targetDir, name), { absoluteLinks: true, guard });
      }
      const entry = join(snapshotPath, layout.entryFile);
      if (existsSync(entry)) await guard.copyEntry(entry, join(targetDir, layout.entryFile));
    });

    // Update lock file
    try {
      const existing = await readLockFile(targetDir);
      await writeLockFile(targetDir, packageJson.version, existing);
    } catch {
      // Non-blocking
    }

    // A normal install also records the version in the config; a snapshot install creates none
    try {
      if ((await readUserConfig(targetDir)) !== null) {
        const config = await loadConfig(targetDir);
        await saveConfig(targetDir, { ...config, version: packageJson.version });
      }
    } catch {
      // Non-blocking, like the lock file
    }

    // Register project in the local registry (non-blocking)
    try {
      await registerProject(targetDir, packageJson.version);
    } catch {
      // Registry write is informational only — never block snapshot install
    }

    console.log(i18n.t('cli.init.success'));
    console.log(`\nInstalled from snapshot: ${snapshotPath}`);

    return {
      success: true,
      message: `Installed from snapshot: ${snapshotPath}`,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    console.error(i18n.t('cli.init.failed'), errorMessage);
    return {
      success: false,
      failed: true,
      message: i18n.t('cli.init.failed'),
      errors: [errorMessage],
    };
  } finally {
    printReplacedFiles(guard.replaced);
    if (guard.replaced?.files.length) await ensureBackupGitignore(targetDir);
  }
}
