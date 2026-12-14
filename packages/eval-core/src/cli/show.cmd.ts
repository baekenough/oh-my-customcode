import { Command } from 'commander';
import { eq } from 'drizzle-orm';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { agentInvocations, sessions } from '../db/schema.js';
import { getDefaultConfig } from '../types/config.js';

interface ShowCliOptions {
  dbPath?: string;
  format?: string;
}

export const showCommand = new Command('show')
  .description('Show session detail by session ID (prefix match supported)')
  .argument('<session-id>', 'Session ID or prefix')
  .option('--db-path <path>', 'Database file path')
  .option('--format <format>', 'Output format: text | json', 'text')
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: complexity 27 measured by biome 2.3.12; single commander action handler, splitting it is a behaviour-bearing refactor outside this lint-wiring change
  .action((sessionIdArg: string, options: ShowCliOptions) => {
    const config = getDefaultConfig();
    const dbPath = options.dbPath ?? config.sqlitePath;
    runMigrations(dbPath);
    const db = createDb(dbPath);

    // Prefix match: find a session whose ID starts with the provided prefix
    const allSessions = db.select().from(sessions).all();
    const session = allSessions.find(
      (s) => s.sessionId === sessionIdArg || s.sessionId.startsWith(sessionIdArg)
    );

    if (!session) {
      console.error(
        `Session not found: ${sessionIdArg}. Sessions come from the hook outcome ledger: the Stop hook runs \`eval-core collect --ppid <PID>\`.`
      );
      process.exit(1);
    }

    const sessionInvocations = db
      .select()
      .from(agentInvocations)
      .where(eq(agentInvocations.sessionId, session.sessionId))
      .all();

    const detail = {
      session,
      invocations: sessionInvocations,
    };

    if (options.format === 'json') {
      console.log(JSON.stringify(detail, null, 2));
      return;
    }

    // Text format
    const durationMs = session.durationMs;
    const durationStr = durationMs != null ? `${Math.floor(durationMs / 1000)}s` : 'ongoing';

    console.log(`\n${'='.repeat(60)}`);
    console.log(`Session: ${session.sessionId}`);
    console.log('='.repeat(60));
    console.log(`Started:   ${session.startedAt}`);
    console.log(`Ended:     ${session.endedAt ?? 'ongoing'}`);
    console.log(`Duration:  ${durationStr}`);
    console.log(`CWD:       ${session.cwd ?? '-'}`);
    console.log(`PID:       ${session.pid ?? '-'}`);
    console.log(
      `Cost:      ${session.estimatedCostUsd != null ? `$${session.estimatedCostUsd.toFixed(4)}` : '-'}`
    );
    console.log('');

    console.log(`Agent Invocations (${sessionInvocations.length})`);
    if (sessionInvocations.length === 0) {
      console.log('  (none recorded in the hook outcome ledger)');
    } else {
      console.log('-'.repeat(60));
      for (const inv of sessionInvocations) {
        const ts = inv.timestamp.replace('T', ' ').slice(0, 19);
        const status = inv.outcome === 'success' ? '✓' : '✗';
        console.log(`  ${status} [${ts}] ${inv.agentType} (${inv.model})`);
        if (inv.skillName) console.log(`    Skill: ${inv.skillName}`);
        if (inv.errorSummary) console.log(`    Error: ${inv.errorSummary}`);
      }
    }

    console.log('');
  });
