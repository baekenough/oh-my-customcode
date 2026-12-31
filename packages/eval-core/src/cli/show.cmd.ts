import { Command } from 'commander';
import { eq } from 'drizzle-orm';
import type { EvalDb } from '../db/client.js';
import { agentInvocations, sessions } from '../db/schema.js';
import { getDefaultConfig } from '../types/config.js';
import { formatOption } from './options.js';
import { openReadOnlyDb } from './read-only-db.js';

interface ShowCliOptions {
  dbPath?: string;
  format: string;
}

/** The session with exactly this ID, else the only one that starts with it. */
function findSession(db: EvalDb, id: string) {
  const matches = db
    .select()
    .from(sessions)
    .all()
    .filter((s) => s.sessionId.startsWith(id));
  const exact = matches.find((s) => s.sessionId === id);
  if (exact) return { session: exact, candidates: [id] };
  return { session: matches[0], candidates: matches.map((s) => s.sessionId) };
}

export const showCommand = new Command('show')
  .description('Show session detail by session ID (prefix match supported)')
  .argument('<session-id>', 'Session ID or prefix')
  .option('--db-path <path>', 'Database file path')
  .addOption(formatOption('text', 'json'))
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: complexity 27 measured by biome 2.3.12; single commander action handler, splitting it is a behaviour-bearing refactor outside this lint-wiring change
  .action((sessionIdArg: string, options: ShowCliOptions) => {
    const config = getDefaultConfig();
    const dbPath = options.dbPath ?? config.sqlitePath;
    const db = openReadOnlyDb(dbPath);

    const { session, candidates } = findSession(db, sessionIdArg);
    if (candidates.length > 1) {
      console.error(
        `${candidates.length} sessions start with ${sessionIdArg}. Give a longer ID:\n${candidates.join('\n')}`
      );
      process.exit(1);
    }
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
      .all()
      .filter((row) => row.agentType !== ''); // IS_AGENT_CALL in db/calls.ts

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
        const status = inv.outcome === 'success' ? '✓' : '✗';
        console.log(`  ${status} [${inv.timestamp}] ${inv.agentType} (${inv.model})`);
        if (inv.skillName) console.log(`    Skill: ${inv.skillName}`);
        if (inv.errorSummary) console.log(`    Error: ${inv.errorSummary}`);
      }
    }

    console.log('');
  });
