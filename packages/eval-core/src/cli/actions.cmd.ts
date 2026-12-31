import { existsSync } from 'node:fs';
import { Command, Option } from 'commander';
import type { EvalDb } from '../db/client.js';
import { improvementActions } from '../db/schema.js';
import {
  getImprovementSuggestions,
  getPendingImprovementActions,
  updateImprovementActionStatus,
} from '../query/feedback.js';
import { getDefaultConfig } from '../types/config.js';
import { DEFAULT_MIN_SESSIONS, formatOption } from './options.js';
import { openReadOnlyDb } from './read-only-db.js';
import { actionKey, suggestionKey } from './suggestion-key.js';
import { changeDb } from './write-db.js';

interface ListActionsOptions {
  status: 'proposed' | 'approved';
  format: 'table' | 'json';
  dbPath?: string;
}

const listActionsCommand = new Command('list')
  .description('List saved improvement actions (read-only)')
  .addOption(
    new Option('--status <status>', 'Status to list')
      .choices(['proposed', 'approved'])
      .default('proposed')
  )
  .addOption(formatOption('table', 'json'))
  .option('--db-path <path>', 'Database file path')
  .action((options: ListActionsOptions) => {
    const db = openReadOnlyDb(options.dbPath ?? getDefaultConfig().sqlitePath);
    const actions = getPendingImprovementActions(db, options.status);

    if (options.format === 'json') {
      console.log(
        JSON.stringify(
          actions.map((action) => ({ key: actionKey(action), ...action })),
          null,
          2
        )
      );
      return;
    }
    if (actions.length === 0) {
      console.log(`No ${options.status} improvement actions.`);
      return;
    }
    for (const a of actions) {
      console.log(
        `#${a.id} [${a.confidence}] ${a.targetType}:${a.targetName} (${a.actionType}) ${a.description}`
      );
    }
  });

const setActionStatusCommand = new Command('set-status')
  .description('Change the status: proposed to approved, approved to applied or rejected')
  .argument('<status>', 'New status: approved | applied | rejected')
  .argument('<ids...>', 'Ids from `actions list`')
  .option('--db-path <path>', 'Database file path')
  .action((status: string, idArgs: string[], options: { dbPath?: string }) => {
    const dbPath = options.dbPath ?? getDefaultConfig().sqlitePath;
    if (status !== 'approved' && status !== 'applied' && status !== 'rejected') {
      console.error(`Error: unknown status "${status}". Use approved, applied or rejected.`);
      process.exit(1);
    }
    const invalid = idArgs.find((id) => !/^[1-9]\d*$/.test(id));
    if (invalid !== undefined) {
      console.error(`Error: "${invalid}" is not an action id.`);
      process.exit(1);
    }
    if (!existsSync(dbPath)) {
      console.error(`Error: no evaluation database at ${dbPath}.`);
      process.exit(1);
    }

    const ids = [...new Set(idArgs.map(Number))];
    // All or nothing: one id that cannot change leaves the others as they were.
    const change = (db: EvalDb): void => {
      for (const id of ids) updateImprovementActionStatus(db, id, status);
    };
    try {
      // First on a copy: opening the file for writing already changes an empty one.
      change(openReadOnlyDb(dbPath));
      changeDb(dbPath, change);
    } catch (err) {
      console.error(`Error: ${err instanceof Error ? err.message : String(err)}. Nothing changed.`);
      process.exit(1);
    }
    console.log(`${status}: ${ids.map((id) => `#${id}`).join(', ')}`);
  });

const approveSuggestionsCommand = new Command('approve')
  .description('Save suggestions of `analyze --format json` as approved actions')
  .argument('<keys...>', 'Keys of the suggestions')
  .option('--db-path <path>', 'Database file path')
  .action(async (keys: string[], options: { dbPath?: string }) => {
    const dbPath = options.dbPath ?? getDefaultConfig().sqlitePath;
    const suggestions = await getImprovementSuggestions(openReadOnlyDb(dbPath), {
      minSessions: DEFAULT_MIN_SESSIONS,
    });
    const byKey = new Map(suggestions.map((s) => [suggestionKey(s), s]));
    const missing = keys.filter((key) => !byKey.has(key));
    if (missing.length > 0) {
      console.error(
        `Error: no current suggestion has the key ${missing.join(', ')}. Run analyze again. Nothing saved.`
      );
      process.exit(1);
    }

    const saved = changeDb(dbPath, (db) =>
      [...byKey]
        .filter(([key]) => keys.includes(key))
        .map(([key, s]) => {
          const { id } = db
            .insert(improvementActions)
            .values({
              feedbackSource: 'auto_analysis',
              targetType: s.targetType,
              targetName: s.target,
              actionType: s.actionType,
              description: s.description,
              confidence: s.confidence,
              status: 'approved',
              evidence: JSON.stringify(s.evidence),
            })
            .returning({ id: improvementActions.id })
            .get();
          return { id, key };
        })
    );
    console.log(JSON.stringify(saved, null, 2));
  });

export const actionsCommand = new Command('actions')
  .description('List improvement actions or change their status')
  .addCommand(listActionsCommand)
  .addCommand(approveSuggestionsCommand)
  .addCommand(setActionStatusCommand);
