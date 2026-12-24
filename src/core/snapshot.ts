/**
 * Snapshot installation for oh-my-customcode
 * Handles installing from a pre-configured team snapshot directory
 */

import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import packageJson from '../../package.json';
import { readLockFile, writeLockFile } from '../cli/projects.js';
import { i18n } from '../i18n/index.js';
import { fileExists } from '../utils/fs.js';
import {
  backupEntryName,
  ensureBackupGitignore,
  renameNestedInstructionFilesDetailed,
} from './backup-layout.js';
import { loadConfig, readUserConfig, saveConfig } from './config.js';
import { initRefusal } from './installation.js';
import { getProviderLayout } from './layout.js';
import { registerProject } from './registry.js';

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
 * Copy what the snapshot is about to overwrite, in two folders so that no two originals can share a
 * path: the provider directory into `.claude-backup-<timestamp>`, and `guides/` and the entry doc,
 * which live outside it, into `.omcustom-backup-<timestamp>` (#2127).
 */
async function backupBeforeSnapshot(targetDir: string, snapshotPath: string): Promise<void> {
  const layout = getProviderLayout();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -1);
  const inside = (await fileExists(join(targetDir, layout.rootDir)))
    ? join(targetDir, `.claude-backup-${stamp}`)
    : null;
  const outside: string[] = [];
  for (const name of ['guides', layout.entryFile]) {
    if (existsSync(join(snapshotPath, name)) && (await fileExists(join(targetDir, name)))) {
      outside.push(name);
    }
  }
  if (inside === null && outside.length === 0) return;

  console.log(i18n.t('cli.init.exists', { rootDir: layout.rootDir }));
  console.log(i18n.t('cli.init.backing_up'));
  if (inside !== null) {
    await cp(join(targetDir, layout.rootDir), inside, { recursive: true });
    console.log(`  Backed up to: ${inside}`);
  }
  if (outside.length > 0) {
    const folder = join(targetDir, `.omcustom-backup-${stamp}`);
    await mkdir(folder, { recursive: true });
    for (const name of outside) {
      await cp(join(targetDir, name), join(folder, backupEntryName(name)), { recursive: true });
    }
    await renameNestedInstructionFilesDetailed(folder);
    console.log(`  Backed up to: ${folder}`);
  }
  await ensureBackupGitignore(targetDir);
}

/**
 * Before the first write: stop on an unreadable config, refuse a project newer than this CLI
 * (unless told to), and back up what the snapshot overwrites. Returns the refusal, or null.
 */
async function prepareTarget(
  targetDir: string,
  snapshotPath: string,
  options: InitOptions
): Promise<string | null> {
  await loadConfig(targetDir);
  const refusal = await initRefusal(targetDir, packageJson.version);
  if (refusal !== null && !(options.allowNewer || options.force)) return refusal;
  // A forced downgrade keeps the backup that `force` otherwise skips
  if (!options.force || refusal !== null) await backupBeforeSnapshot(targetDir, snapshotPath);
  return null;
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

  try {
    const refusal = await prepareTarget(targetDir, snapshotPath, options);
    if (refusal !== null) {
      console.error(refusal);
      return {
        success: false,
        failed: true,
        message: i18n.t('cli.init.failed'),
        errors: [refusal],
      };
    }

    // Copy .claude/ from snapshot
    await cp(snapshotClaude, join(targetDir, layout.rootDir), {
      recursive: true,
      force: true,
    });

    // Copy guides/ from snapshot if present
    const snapshotGuides = join(snapshotPath, 'guides');
    if (existsSync(snapshotGuides)) {
      await cp(snapshotGuides, join(targetDir, 'guides'), {
        recursive: true,
        force: true,
      });
    }

    // Copy entry file (CLAUDE.md) from snapshot if present
    const snapshotEntry = join(snapshotPath, layout.entryFile);
    if (existsSync(snapshotEntry)) {
      await copyFile(snapshotEntry, join(targetDir, layout.entryFile));
    }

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
  }
}
