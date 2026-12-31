import { Command } from 'commander';
import { collect } from '../collect/index.js';
import { runMigrations } from '../db/migrate.js';
import { getDefaultConfig } from '../types/config.js';
import { isoDate } from './options.js';

interface CollectCliOptions {
  since?: string;
  ppid?: string;
  dbPath?: string;
  dryRun?: boolean;
}

export const collectCommand = new Command('collect')
  .description('Import the hook outcome ledger into the eval DB')
  .option('--since <date>', 'Only import ledger records at or after this time (ISO 8601)', isoDate)
  .option('--ppid <pid>', 'Import the outcome ledger of this session PPID')
  .option('--db-path <path>', 'Database file path')
  .option('--dry-run', 'Report what would be imported without writing to the DB')
  .action(async (options: CollectCliOptions) => {
    if (!options.ppid) {
      console.log(
        'Nothing to import: pass --ppid <pid>. The Stop hook runs `eval-core collect --ppid <PID>`.'
      );
      return;
    }

    const config = getDefaultConfig();
    const dbPath = options.dbPath ?? config.sqlitePath;

    // Auto-migrate on first run
    if (!options.dryRun) {
      runMigrations(dbPath);
    }

    const result = await collect({
      dbPath,
      since: options.since,
      ppid: options.ppid,
      dryRun: options.dryRun,
    });

    const verb = options.dryRun ? 'Would import' : 'Imported';
    console.log(
      `${verb} from the outcome ledger of PPID ${options.ppid}: ${result.records} records, ` +
        `${result.invocations} new agent invocations (${result.duplicates} already imported), ` +
        `${result.sessions} new sessions (${result.sessionsUpdated} updated), ` +
        `${result.projects} new projects`
    );
    if (result.partial) {
      console.log(
        'Only the newest 1 MiB of the ledger was read. Older entries are missing, and session counts and start times can be wrong.'
      );
    }
  });
