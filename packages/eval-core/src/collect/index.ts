import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import { createDb, type EvalDb } from '../db/client.js';
import { runMigrationsOnDb } from '../db/migrate.js';
import { agentInvocations, projects, sessions } from '../db/schema.js';
import type { RawOutcomeRecord } from '../types/session.js';
import { parseOutcomeFile } from './outcome-parser.js';

// ---------------------------------------------------------------------------
// collect: imports the hook outcome ledger (task-outcome-recorder.sh, one JSONL file per PPID)
// into the eval DB. The ledger is the only input. Each record becomes one agent_invocations row;
// records that carry a session_id also define a sessions row (and a projects row by cwd).
// Every run is idempotent: the Stop hook runs `collect --ppid <PID>` over the same growing file.
// ---------------------------------------------------------------------------

export interface CollectOptions {
  dbPath: string;
  /** PPID whose outcome ledger is imported. Without it there is nothing to import. */
  ppid?: string;
  /** Only records whose timestamp is >= since (ISO 8601, string comparison) are imported. */
  since?: string;
  /** Compute the counts against the current DB, then roll everything back. */
  dryRun?: boolean;
}

export interface CollectResult {
  /** Usable ledger records read (after --since), including ones already imported. */
  records: number;
  /** agent_invocations rows inserted (would be inserted, on a dry run). */
  invocations: number;
  /** Records already present in agent_invocations, so not inserted again. */
  duplicates: number;
  /** sessions rows created. */
  sessions: number;
  /** Existing sessions rows whose bounds, cwd, pid or project were changed. */
  sessionsUpdated: number;
  /** projects rows created. */
  projects: number;
}

/** A ledger record with the fields eval-core stores; optional text fields are null when absent. */
interface LedgerRecord {
  timestamp: string;
  agentType: string;
  model: string;
  outcome: string;
  patternUsed: string | null;
  skillName: string | null;
  description: string | null;
  errorSummary: string | null;
  sessionId: string | null;
  cwd: string | null;
}

/** First and last record time of one session in the ledger, and its first non-empty cwd. */
interface SessionSpan {
  sessionId: string;
  startedAt: string;
  endedAt: string;
  cwd: string | null;
}

type SessionChange = 'created' | 'updated' | 'unchanged';

const EMPTY_RESULT: CollectResult = {
  records: 0,
  invocations: 0,
  duplicates: 0,
  sessions: 0,
  sessionsUpdated: 0,
  projects: 0,
};

/** Carries the dry-run counts out of the transaction that it rolls back. */
class DryRunRollback extends Error {
  constructor(readonly result: CollectResult) {
    super('dry run: rolled back');
  }
}

export async function collect(options: CollectOptions): Promise<CollectResult> {
  if (!options.ppid) return { ...EMPTY_RESULT };
  const records = readLedger(options.ppid, options.since);
  const db = openDb(options);
  try {
    return importInTransaction(db, options.ppid, records, options.dryRun === true);
  } finally {
    db.$client.close();
  }
}

// A dry run never creates the DB file: when it does not exist yet, the same import runs against a
// migrated in-memory DB, so the counts match what a real first run would report.
function openDb(options: CollectOptions): EvalDb {
  if (options.dryRun && !existsSync(options.dbPath)) {
    const db = createDb(':memory:');
    runMigrationsOnDb(db.$client);
    return db;
  }
  return createDb(options.dbPath);
}

function importInTransaction(
  db: EvalDb,
  ppid: string,
  records: LedgerRecord[],
  dryRun: boolean
): CollectResult {
  try {
    return db.$client.transaction(() => {
      const result = importRecords(db, ppid, records);
      if (dryRun) throw new DryRunRollback(result);
      return result;
    })();
  } catch (err: unknown) {
    if (err instanceof DryRunRollback) return err.result;
    throw err;
  }
}

function readLedger(ppid: string, since: string | undefined): LedgerRecord[] {
  const records: LedgerRecord[] = [];
  for (const raw of parseOutcomeFile(ppid)) {
    const record = toLedgerRecord(raw);
    if (record === null) continue;
    if (since && record.timestamp < since) continue;
    records.push(record);
  }
  return records;
}

// JSON.parse output is not validated by the parser: a line that is valid JSON but not an object
// with string timestamp/agent_type/model/outcome cannot be stored (NOT NULL columns) and is skipped.
function toLedgerRecord(raw: RawOutcomeRecord): LedgerRecord | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const fields = raw as unknown as Record<string, unknown>;
  const { timestamp, agent_type: agentType, model, outcome } = fields;
  if (
    typeof timestamp !== 'string' ||
    typeof agentType !== 'string' ||
    typeof model !== 'string' ||
    typeof outcome !== 'string'
  ) {
    return null;
  }
  return {
    timestamp,
    agentType,
    model,
    outcome,
    // Kept verbatim (an empty string stays ''), as rows imported before dedup existed stored them.
    patternUsed: textOrNull(fields.pattern_used),
    skillName: textOrNull(fields.skill),
    description: textOrNull(fields.description),
    errorSummary: textOrNull(fields.error_summary),
    // The recorder writes "" when the SubagentStop payload had no value: treated as absent.
    sessionId: nonEmptyOrNull(fields.session_id),
    cwd: nonEmptyOrNull(fields.cwd),
  };
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function nonEmptyOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function importRecords(db: EvalDb, ppid: string, records: LedgerRecord[]): CollectResult {
  const result: CollectResult = { ...EMPTY_RESULT, records: records.length };
  for (const record of records) {
    if (importInvocation(db, ppid, record)) result.invocations++;
    else result.duplicates++;
  }
  for (const span of sessionSpans(records)) {
    const change = upsertSession(db, ppid, span);
    if (change.session === 'created') result.sessions++;
    if (change.session === 'updated') result.sessionsUpdated++;
    if (change.projectCreated) result.projects++;
  }
  return result;
}

// ---------------------------------------------------------------------------
// Invocations and dedup
//
// A ledger line has no id. Its identity is the full tuple of stored columns within one PPID's
// ledger: session_ppid + timestamp + agent_type + model + outcome + pattern_used + skill_name +
// description + error_summary, compared null-safely (IS). This needs no schema change and also
// matches rows imported before dedup existed. A record with a session_id also requires the stored
// row's session_id to be that id or NULL: completions of different sessions never merge, and a
// legacy row stored without it (dedup-less or older eval-core) is claimed and backfilled instead of
// duplicated. A row already holding the id is preferred and only that one row is backfilled, so
// reruns never claim further legacy copies. Limit: two completions of the same session (or two
// without session_id) identical in every stored column within the same second collapse into one
// row; duration_seconds would separate them but is not stored.
// ---------------------------------------------------------------------------

function sameAs(column: AnySQLiteColumn, value: string | null): SQL {
  return sql`${column} IS ${value}`;
}

function recordKey(ppid: string, record: LedgerRecord): SQL | undefined {
  const sameSession =
    record.sessionId === null
      ? undefined
      : sql`(${agentInvocations.sessionId} IS ${record.sessionId} OR ${agentInvocations.sessionId} IS NULL)`;
  return and(
    sameSession,
    eq(agentInvocations.sessionPpid, ppid),
    eq(agentInvocations.timestamp, record.timestamp),
    eq(agentInvocations.agentType, record.agentType),
    eq(agentInvocations.model, record.model),
    eq(agentInvocations.outcome, record.outcome),
    sameAs(agentInvocations.patternUsed, record.patternUsed),
    sameAs(agentInvocations.skillName, record.skillName),
    sameAs(agentInvocations.description, record.description),
    sameAs(agentInvocations.errorSummary, record.errorSummary)
  );
}

/** Inserts the record unless an identical one is stored; returns true when it inserted. */
function importInvocation(db: EvalDb, ppid: string, record: LedgerRecord): boolean {
  const existing = db
    .select({ id: agentInvocations.id, sessionId: agentInvocations.sessionId })
    .from(agentInvocations)
    .where(recordKey(ppid, record))
    // A row that already carries the session_id wins over a legacy NULL row.
    .orderBy(sql`${agentInvocations.sessionId} IS NULL`, agentInvocations.id)
    .get();
  if (existing) {
    if (existing.sessionId === null && record.sessionId !== null) {
      db.update(agentInvocations)
        .set({ sessionId: record.sessionId })
        .where(eq(agentInvocations.id, existing.id))
        .run();
    }
    return false;
  }
  db.insert(agentInvocations)
    .values({
      sessionPpid: ppid,
      sessionId: record.sessionId,
      timestamp: record.timestamp,
      agentType: record.agentType,
      model: record.model,
      outcome: record.outcome,
      patternUsed: record.patternUsed,
      skillName: record.skillName,
      description: record.description,
      errorSummary: record.errorSummary,
    })
    .run();
  return true;
}

// ---------------------------------------------------------------------------
// Sessions and projects
//
// Timestamps are compared as strings: the recorder writes `date -u +%Y-%m-%dT%H:%M:%SZ`, whose
// lexical order is its time order. The whole ledger (not only new records) defines each span, and
// a stored row only ever widens (min started_at, max ended_at), so reruns are idempotent.
// ---------------------------------------------------------------------------

function sessionSpans(records: LedgerRecord[]): SessionSpan[] {
  const spans = new Map<string, SessionSpan>();
  for (const record of records) {
    if (record.sessionId === null) continue;
    const span = spans.get(record.sessionId);
    if (span === undefined) {
      spans.set(record.sessionId, {
        sessionId: record.sessionId,
        startedAt: record.timestamp,
        endedAt: record.timestamp,
        cwd: record.cwd,
      });
      continue;
    }
    span.startedAt = earlier(span.startedAt, record.timestamp);
    span.endedAt = later(span.endedAt, record.timestamp);
    span.cwd = span.cwd ?? record.cwd;
  }
  return [...spans.values()];
}

function earlier(a: string, b: string): string {
  return b < a ? b : a;
}

function later(a: string, b: string): string {
  return b > a ? b : a;
}

function durationMs(startedAt: string, endedAt: string): number | null {
  const ms = Date.parse(endedAt) - Date.parse(startedAt);
  return Number.isNaN(ms) ? null : ms;
}

function pidOf(ppid: string): number | null {
  return /^\d+$/.test(ppid) ? Number(ppid) : null;
}

/** Inserts the project for cwd, or moves its last_seen_at forward; returns its id. */
function upsertProject(db: EvalDb, cwd: string, seenAt: string): { id: number; created: boolean } {
  const existing = db.select().from(projects).where(eq(projects.cwd, cwd)).get();
  if (existing) {
    if (seenAt > existing.lastSeenAt) {
      db.update(projects).set({ lastSeenAt: seenAt }).where(eq(projects.id, existing.id)).run();
    }
    return { id: existing.id, created: false };
  }
  const inserted = db
    .insert(projects)
    .values({ name: basename(cwd) || cwd, cwd, lastSeenAt: seenAt })
    .returning({ id: projects.id })
    .get();
  return { id: inserted.id, created: true };
}

function upsertSession(
  db: EvalDb,
  ppid: string,
  span: SessionSpan
): { session: SessionChange; projectCreated: boolean } {
  const existing = db.select().from(sessions).where(eq(sessions.sessionId, span.sessionId)).get();
  const startedAt = existing ? earlier(existing.startedAt, span.startedAt) : span.startedAt;
  const endedAt = existing?.endedAt ? later(existing.endedAt, span.endedAt) : span.endedAt;
  const cwd = existing?.cwd ?? span.cwd;
  const project = cwd === null ? null : upsertProject(db, cwd, endedAt);
  const values = {
    startedAt,
    endedAt,
    cwd,
    pid: existing?.pid ?? pidOf(ppid),
    projectId: existing?.projectId ?? project?.id ?? null,
    durationMs: durationMs(startedAt, endedAt),
  };
  const projectCreated = project?.created === true;

  if (!existing) {
    db.insert(sessions)
      .values({ sessionId: span.sessionId, ...values })
      .run();
    return { session: 'created', projectCreated };
  }
  const changed =
    values.startedAt !== existing.startedAt ||
    values.endedAt !== existing.endedAt ||
    values.cwd !== existing.cwd ||
    values.pid !== existing.pid ||
    values.projectId !== existing.projectId ||
    values.durationMs !== existing.durationMs;
  if (!changed) return { session: 'unchanged', projectCreated };
  db.update(sessions).set(values).where(eq(sessions.id, existing.id)).run();
  return { session: 'updated', projectCreated };
}
