import { count } from 'drizzle-orm';
import type { EvalDb } from '../db/client.js';
import { sessions } from '../db/schema.js';

export function countSessions(db: EvalDb): number {
  return db.select({ total: count() }).from(sessions).get()?.total ?? 0;
}
