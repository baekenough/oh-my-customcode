import { Command } from 'commander';
import { getProjectStats, getRecentSessions } from '../query/index.js';
import { getDefaultConfig } from '../types/config.js';
import { countSessions } from './count-sessions.js';
import { formatOption, positiveInteger } from './options.js';
import { openReadOnlyDb } from './read-only-db.js';

interface ListCliOptions {
  dbPath?: string;
  limit: number;
  format: string;
}

/** A column of a table. A cut text ends in "…", so nobody takes it for the whole one. */
function column(text: string, width: number): string {
  const room = width - 2;
  return (text.length > room ? `${text.slice(0, room - 1)}…` : text).padEnd(width);
}

function formatDuration(ms: number | null): string {
  if (ms === null) return '-';
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${minutes}m${secs}s`;
}

function formatCost(usd: number | null): string {
  if (usd === null) return '-';
  return `$${usd.toFixed(4)}`;
}

const listProjectsCommand = new Command('projects')
  .description('List all tracked projects')
  .option('--db-path <path>', 'Database file path')
  .addOption(formatOption('table', 'json'))
  .action((options: ListCliOptions) => {
    const config = getDefaultConfig();
    const dbPath = options.dbPath ?? config.sqlitePath;
    const db = openReadOnlyDb(dbPath);
    const stats = getProjectStats(db);

    if (options.format === 'json') {
      console.log(JSON.stringify(stats, null, 2));
      return;
    }

    if (stats.length === 0) {
      console.log(
        'No projects found. Projects come from the hook outcome ledger: the Stop hook runs `eval-core collect --ppid <PID>`.'
      );
      return;
    }

    console.log(`\nProjects (${stats.length})\n`);
    console.log(
      'ID'.padEnd(4) +
        'Name'.padEnd(25) +
        'Sessions'.padEnd(10) +
        'Invocations'.padEnd(13) +
        'Last Seen'
    );
    console.log('-'.repeat(72));

    for (const p of stats) {
      const lastSeen = p.lastSeenAt.split('T')[0];
      console.log(
        String(p.id).padEnd(4) +
          column(p.name, 25) +
          String(p.sessionCount).padEnd(10) +
          String(p.totalInvocations).padEnd(13) +
          lastSeen
      );
    }
    console.log('');
  });

const listSessionsCommand = new Command('sessions')
  .description('List recent sessions')
  .option('--db-path <path>', 'Database file path')
  .option('--limit <n>', 'Number of sessions to show', positiveInteger, 20)
  .addOption(formatOption('table', 'json'))
  .action((options: ListCliOptions) => {
    const config = getDefaultConfig();
    const dbPath = options.dbPath ?? config.sqlitePath;
    const db = openReadOnlyDb(dbPath);
    const sessions = getRecentSessions(db, options.limit);
    const total = countSessions(db);

    if (options.format === 'json') {
      console.log(JSON.stringify(sessions, null, 2));
      if (total > sessions.length) {
        console.error(`Newest ${sessions.length} of ${total} sessions. Use --limit for more.`);
      }
      return;
    }

    if (sessions.length === 0) {
      console.log(
        'No sessions found. Sessions come from the hook outcome ledger: the Stop hook runs `eval-core collect --ppid <PID>`.'
      );
      return;
    }

    console.log(`\nRecent Sessions (newest ${sessions.length} of ${total})\n`);
    console.log(
      'Session ID'.padEnd(22) +
        'Project'.padEnd(20) +
        'Started'.padEnd(20) +
        'Duration'.padEnd(10) +
        'Invocations'.padEnd(13) +
        'Cost'
    );
    console.log('-'.repeat(91));

    for (const s of sessions) {
      const started = s.startedAt.replace('T', ' ').slice(0, 19);
      console.log(
        column(s.sessionId, 22) +
          column(s.projectName ?? s.cwd ?? '-', 20) +
          started.padEnd(20) +
          formatDuration(s.durationMs).padEnd(10) +
          String(s.invocationCount).padEnd(13) +
          formatCost(s.estimatedCostUsd)
      );
    }
    console.log('');
  });

export const listCommand = new Command('list')
  .description('List projects or sessions')
  .addCommand(listProjectsCommand)
  .addCommand(listSessionsCommand);
