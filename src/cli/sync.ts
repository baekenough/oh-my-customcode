/**
 * omcustom sync — Drift detection and snapshot export
 *
 * Usage:
 *   omcustom sync                   # Compare current state against lockfile
 *   omcustom sync --reference <dir> # Compare against external snapshot
 *   omcustom sync --export <path>   # Export current state as reusable snapshot
 *   omcustom sync --export <path> --force # Also into a folder that is not an earlier export
 */

import { resolve } from 'node:path';
import type { Command } from 'commander';
import {
  exportSnapshot,
  type SyncCheckResult,
  type SyncExportResult,
  syncCheck,
} from '../core/sync.js';
import { i18n } from '../i18n/index.js';
import { printReplacedFiles, printSome } from './replaced-files.js';

interface SyncOptions {
  check?: boolean;
  reference?: string;
  export?: string;
  force?: boolean;
}

/**
 * Say what is not in the snapshot, and which files and links of the target are not from the project.
 */
function printSnapshotNotes(result: SyncExportResult): void {
  const { notExported = [], notInProject = [], leavingLinks = [] } = result;
  printSome(
    i18n.t('cli.sync.notExported', { count: String(notExported.length) }),
    notExported.map(
      ({ path, target, reason }) =>
        `${target === undefined ? path : `${path} -> ${target}`} (${i18n.t(`cli.sync.notExportedReason.${reason}`)})`
    ),
    Number.POSITIVE_INFINITY
  );
  printSome(
    i18n.t('cli.sync.leavingLinks', { count: String(leavingLinks.length) }),
    leavingLinks.map(({ path, target }) => `${path} -> ${target}`),
    Number.POSITIVE_INFINITY
  );
  printSome(i18n.t('cli.sync.notInProject', { count: String(notInProject.length) }), notInProject);
}

/**
 * Run snapshot export mode and print results.
 * Exits with code 1 on failure.
 */
async function runExport(targetDir: string, outputPath: string, force: boolean): Promise<void> {
  const result = await exportSnapshot(targetDir, resolve(outputPath), { force });
  printReplacedFiles(result.replacedFiles);
  printSnapshotNotes(result);

  if (result.refused) {
    console.error(`\n${i18n.t(`cli.sync.refused.${result.refused}`, { path: result.exportPath })}`);
    process.exit(1);
  }
  if (result.error) {
    console.error(`\n${i18n.t('cli.sync.exportFailed', { error: result.error })}`);
    process.exit(1);
  }
  if (result.leavingLinks?.length) {
    console.error(`\n${i18n.t('cli.sync.notPortable', { path: result.exportPath })}`);
    process.exit(1);
  }
  if (!result.success) {
    console.error(`\n${i18n.t('cli.sync.noClaudeDir')}`);
    process.exit(1);
  }

  const path = result.exportPath;
  console.log(`\n${i18n.t('cli.sync.exported', { path, count: String(result.fileCount) })}`);
  console.log(i18n.t('cli.sync.installHint', { path }));
}

/**
 * Print the categorized drift entries from a sync check result.
 */
function printDriftDetails(result: SyncCheckResult): void {
  if (result.unchanged > 0) {
    console.log(`  ✓ ${i18n.t('cli.sync.filesInSync', { count: String(result.unchanged) })}`);
  }

  if (result.modified.length > 0) {
    const count = String(result.modified.length);
    console.log(`  ⚠ ${i18n.t('cli.sync.filesModified', { count })}`);
    for (const path of result.modified) {
      console.log(`    ${i18n.t('cli.sync.modifiedEntry', { path })}`);
    }
  }

  if (result.removed.length > 0) {
    const count = String(result.removed.length);
    console.log(`  ✗ ${i18n.t('cli.sync.filesRemoved', { count })}`);
    for (const path of result.removed) {
      console.log(`    ${i18n.t('cli.sync.removedEntry', { path })}`);
    }
  }

  if (result.added.length > 0) {
    const count = String(result.added.length);
    console.log(`  + ${i18n.t('cli.sync.filesAdded', { count })}`);
    for (const path of result.added) {
      console.log(`    ${i18n.t('cli.sync.addedEntry', { path })}`);
    }
  }
}

/**
 * Run drift-detection mode and print results.
 * Exits with code 1 when drift is detected (enables CI usage).
 */
async function runCheck(targetDir: string, options: SyncOptions): Promise<void> {
  const result = await syncCheck(targetDir, { reference: options.reference });

  // The comparison could not be made: report why instead of a drift/in-sync summary.
  if (result.error) {
    console.error(`\n${i18n.t('cli.sync.checkFailed', { error: result.error })}`);
    process.exit(1);
  }

  if (!result.referenceVersion) {
    console.error(`\n${i18n.t('cli.sync.noLockfile')}`);
    process.exit(1);
  }

  const label = options.reference
    ? i18n.t('cli.sync.labelSnapshot', { path: options.reference })
    : i18n.t('cli.sync.labelLockfile', { version: result.referenceVersion });

  console.log(`\n${i18n.t('cli.sync.comparing', { label })}\n`);

  if (result.inSync) {
    console.log(`  ✓ ${i18n.t('cli.sync.filesInSync', { count: String(result.unchanged) })}`);
  } else {
    printDriftDetails(result);
  }

  const counts = {
    unchanged: String(result.unchanged),
    modified: String(result.modified.length),
    removed: String(result.removed.length),
    added: String(result.added.length),
  };
  console.log(`\n${i18n.t('cli.sync.summary', counts)}`);

  if (!result.inSync) {
    process.exit(1);
  }
}

/**
 * Register the `sync` subcommand on the given Commander program.
 */
export function syncCommand(program: Command): void {
  program
    .command('sync')
    .description(i18n.t('cli.sync.description'))
    .option('--check', i18n.t('cli.sync.checkOption'))
    .option('--reference <path>', i18n.t('cli.sync.referenceOption'))
    .option('--export <path>', i18n.t('cli.sync.exportOption'))
    .option('--force', i18n.t('cli.sync.forceOption'))
    .action(async (options: SyncOptions) => {
      const targetDir = process.cwd();

      if (options.export) {
        await runExport(targetDir, options.export, options.force === true);
        return;
      }

      await runCheck(targetDir, options);
    });
}
