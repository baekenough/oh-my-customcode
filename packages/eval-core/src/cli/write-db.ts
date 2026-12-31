import { createDb, type EvalDb } from '../db/client.js';
import { runMigrationsOnDb } from '../db/migrate.js';

/**
 * Migrates the database and changes it in one transaction. When `change` throws, the file keeps the
 * tables, columns and rows it had.
 */
export function changeDb<T>(dbPath: string, change: (db: EvalDb) => T): T {
  const db = createDb(dbPath);
  try {
    return db.$client
      .transaction(() => {
        runMigrationsOnDb(db.$client);
        return change(db);
      })
      .immediate();
  } finally {
    db.$client.close();
  }
}
