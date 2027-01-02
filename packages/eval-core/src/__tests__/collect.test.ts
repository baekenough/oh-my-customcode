/**
 * collect(): imports the hook outcome ledger into the eval DB.
 * Every case uses a mkdtemp sandbox: the ledger is selected with OMCUSTOM_TASK_OUTCOMES_FILE and
 * the DB is a temp file, so neither the hook state directory nor ~/.omcustom/eval.db is touched.
 * The CLI cases spawn the real CLI with the same sandbox (and HOME pointed into it).
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type CollectResult, collect } from '../collect/index.js';
import { createDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { agentInvocations, projects, sessions } from '../db/schema.js';

const CLI = resolve(import.meta.dir, '../cli/index.ts');
const ENV_NAMES = ['OMCUSTOM_STATE_DIR', 'OMCUSTOM_TASK_OUTCOMES_FILE'] as const;
const PPID = '4242';

let sandbox: string;
let ledger: string;
let dbPath: string;
const savedEnv = new Map<string, string | undefined>();

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'omc-collect-'));
  ledger = join(sandbox, 'outcomes.jsonl');
  dbPath = join(sandbox, 'db', 'eval.db');
  for (const name of ENV_NAMES) {
    savedEnv.set(name, process.env[name]);
    delete process.env[name];
  }
  process.env.OMCUSTOM_STATE_DIR = sandbox;
  process.env.OMCUSTOM_TASK_OUTCOMES_FILE = ledger;
});

afterEach(() => {
  for (const name of ENV_NAMES) {
    const value = savedEnv.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(sandbox, { recursive: true, force: true });
});

interface LineOptions {
  timestamp?: string;
  agent?: string;
  description?: string;
  sessionId?: string;
  cwd?: string;
  duration?: number;
}

/** A ledger line in the recorder's key order; session_id/cwd only when given (new format). */
function line(options: LineOptions = {}): string {
  const record: Record<string, unknown> = {
    timestamp: options.timestamp ?? '2026-12-14T10:00:00Z',
    agent_type: options.agent ?? 'lang-typescript-expert',
    model: 'inherit',
    outcome: 'success',
    pattern_used: '',
    skill: '',
    description: options.description ?? 'task',
    error_summary: '',
    duration_seconds: options.duration ?? 3,
  };
  if (options.sessionId !== undefined) record.session_id = options.sessionId;
  if (options.cwd !== undefined) record.cwd = options.cwd;
  return JSON.stringify(record);
}

function writeLedger(...lines: string[]): void {
  writeFileSync(ledger, lines.map((l) => `${l}\n`).join(''));
}

function migratedDb() {
  runMigrations(dbPath);
  return createDb(dbPath);
}

function run(extra: { since?: string; dryRun?: boolean } = {}): Promise<CollectResult> {
  return collect({ dbPath, ppid: PPID, ...extra });
}

function rows() {
  const db = createDb(dbPath);
  try {
    return {
      invocations: db.select().from(agentInvocations).all(),
      sessions: db.select().from(sessions).all(),
      projects: db.select().from(projects).all(),
    };
  } finally {
    db.$client.close();
  }
}

/** Rows as a dedup-less collect stored the default line(): no session_id. */
function insertLegacyRows(count: number): void {
  const db = migratedDb();
  for (let i = 0; i < count; i++) {
    db.insert(agentInvocations)
      .values({
        sessionPpid: PPID,
        timestamp: '2026-12-14T10:00:00Z',
        agentType: 'lang-typescript-expert',
        model: 'inherit',
        outcome: 'success',
        patternUsed: '',
        skillName: '',
        description: 'task',
        errorSummary: '',
      })
      .run();
  }
  db.$client.close();
}

const NONE = {
  partial: false,
  invocations: 0,
  duplicates: 0,
  sessions: 0,
  sessionsUpdated: 0,
  projects: 0,
};

describe('collect: input selection', () => {
  it('without a ppid imports nothing and creates no DB file', async () => {
    writeLedger(line());
    expect(await collect({ dbPath })).toEqual({ records: 0, ...NONE });
    expect(existsSync(dbPath)).toBe(false);
  });

  it('an empty or missing ledger imports nothing', async () => {
    migratedDb().$client.close();
    expect(await run()).toEqual({ records: 0, ...NONE });
    writeLedger();
    expect(await run()).toEqual({ records: 0, ...NONE });
    expect(rows().invocations).toEqual([]);
  });

  it('skips lines that are not JSON or lack the stored required fields', async () => {
    migratedDb().$client.close();
    const noModel = JSON.stringify({ timestamp: 't', agent_type: 'a', outcome: 'success' });
    writeLedger('not json', 'null', '42', noModel, line({ agent: 'kept' }));
    const result = await run();
    expect(result).toEqual({ ...NONE, records: 1, invocations: 1 });
    expect(rows().invocations.map((r) => r.agentType)).toEqual(['kept']);
  });

  it('compares points in time for --since and for the bounds of a session', async () => {
    const at = (timestamp: string) => line({ sessionId: 's', timestamp, description: timestamp });
    writeLedger(
      at('2026-12-14T10:30:00.500Z'),
      at('soon'),
      at('2026-12-14T19:00:00+09:00'),
      at('2026-12-14T10:30:00Z')
    );
    migratedDb().$client.close();
    // 10:30 UTC. The record of 10:00 UTC is earlier, the time of "soon" is unknown.
    expect((await run({ dryRun: true, since: '2026-12-14T19:30:00+09:00' })).records).toBe(2);
    expect((await run()).records).toBe(4);
    expect(rows().sessions).toMatchObject([
      {
        startedAt: '2026-12-14T19:00:00+09:00',
        endedAt: '2026-12-14T10:30:00.500Z',
        durationMs: 1_800_500,
      },
    ]);
    await expect(run({ since: 'yesterday' })).rejects.toThrow('not an ISO 8601 time: yesterday');
  });

  it('--since keeps only records at or after the given time', async () => {
    migratedDb().$client.close();
    writeLedger(
      line({ timestamp: '2026-12-13T23:59:59Z', agent: 'old' }),
      line({ timestamp: '2026-12-14T00:00:00Z', agent: 'boundary' }),
      line({ timestamp: '2026-12-14T08:00:00Z', agent: 'new' })
    );
    const result = await run({ since: '2026-12-14T00:00:00Z' });
    expect(result.records).toBe(2);
    expect(rows().invocations.map((r) => r.agentType)).toEqual(['boundary', 'new']);
  });

  it('propagates a DB error (unmigrated DB) instead of swallowing it', async () => {
    writeLedger(line());
    await expect(run()).rejects.toThrow(/no such table/);
  });
});

describe('collect: old-format records (no session_id/cwd)', () => {
  it('imports invocations only, with a null session_id and no sessions/projects', async () => {
    migratedDb().$client.close();
    writeLedger(line({ agent: 'a' }), line({ agent: 'b', timestamp: '2026-12-14T10:00:01Z' }));
    expect(await run()).toEqual({ ...NONE, records: 2, invocations: 2 });
    const { invocations, sessions: s, projects: p } = rows();
    expect(invocations).toHaveLength(2);
    expect(invocations[0]).toMatchObject({
      sessionPpid: PPID,
      sessionId: null,
      timestamp: '2026-12-14T10:00:00Z',
      agentType: 'a',
      model: 'inherit',
      outcome: 'success',
      patternUsed: '',
      skillName: '',
      description: 'task',
      errorSummary: '',
    });
    expect(s).toEqual([]);
    expect(p).toEqual([]);
  });

  it('an empty session_id or cwd counts as absent', async () => {
    migratedDb().$client.close();
    writeLedger(line({ sessionId: '', cwd: '/work/proj' }));
    expect(await run()).toEqual({ ...NONE, records: 1, invocations: 1 });
    expect(rows().sessions).toEqual([]);
  });
});

describe('collect: rows of internal agents, whose type is empty', () => {
  it('are not imported, and make no session', async () => {
    migratedDb().$client.close();
    writeLedger(line({ agent: '', sessionId: 's1', cwd: '/work' }), line({ sessionId: 's2' }));
    expect(await run()).toMatchObject({ records: 1, invocations: 1, sessions: 1, projects: 0 });
    expect(rows().invocations.map((r) => r.agentType)).toEqual(['lang-typescript-expert']);
    expect(rows().sessions.map((r) => r.sessionId)).toEqual(['s2']);
  });
});

describe('collect: new-format records derive sessions and projects', () => {
  it('creates one session per session_id with min/max bounds, pid and project', async () => {
    migratedDb().$client.close();
    writeLedger(
      line({ timestamp: '2026-12-14T10:05:00Z', sessionId: 'sess-1', cwd: '' }),
      line({ timestamp: '2026-12-14T10:00:00Z', sessionId: 'sess-1', cwd: '/work/alpha' }),
      line({ timestamp: '2026-12-14T10:10:00Z', sessionId: 'sess-1', cwd: '/work/other' }),
      line({ timestamp: '2026-12-14T11:00:00Z', sessionId: 'sess-2', cwd: '/work/alpha' }),
      line({ timestamp: '2026-12-14T12:00:00Z', agent: 'no-session' })
    );
    expect(await run()).toEqual({
      partial: false,
      records: 5,
      invocations: 5,
      duplicates: 0,
      sessions: 2,
      sessionsUpdated: 0,
      projects: 1,
    });

    const { invocations, sessions: s, projects: p } = rows();
    expect(p).toHaveLength(1);
    expect(p[0]).toMatchObject({
      name: 'alpha',
      cwd: '/work/alpha',
      lastSeenAt: '2026-12-14T11:00:00Z',
    });
    const one = s.find((row) => row.sessionId === 'sess-1');
    expect(one).toMatchObject({
      startedAt: '2026-12-14T10:00:00Z',
      endedAt: '2026-12-14T10:10:00Z',
      durationMs: 600_000,
      cwd: '/work/alpha', // first non-empty cwd in ledger order
      pid: 4242,
      projectId: p[0]?.id,
    });
    expect(s.find((row) => row.sessionId === 'sess-2')).toMatchObject({
      startedAt: '2026-12-14T11:00:00Z',
      endedAt: '2026-12-14T11:00:00Z',
      durationMs: 0,
      projectId: p[0]?.id,
    });
    expect(invocations.map((r) => r.sessionId)).toEqual([
      'sess-1',
      'sess-1',
      'sess-1',
      'sess-2',
      null,
    ]);
  });

  it('a session without any cwd has no project; a non-numeric ppid gives a null pid', async () => {
    migratedDb().$client.close();
    writeLedger(line({ sessionId: 'sess-nocwd' }));
    const result = await collect({ dbPath, ppid: 'not-a-pid' });
    expect(result).toEqual({ ...NONE, records: 1, invocations: 1, sessions: 1 });
    expect(rows().sessions[0]).toMatchObject({ cwd: null, pid: null, projectId: null });
  });

  it('unparsable timestamps give a null duration', async () => {
    migratedDb().$client.close();
    writeLedger(line({ timestamp: 'not-a-time', sessionId: 'sess-bad' }));
    await run();
    expect(rows().sessions[0]?.durationMs).toBeNull();
  });
});

describe('collect: idempotent reruns', () => {
  it('keeps earlier rows and widens the session across the 1 MiB boundary', async () => {
    migratedDb().$client.close();
    const first = line({ sessionId: 's', cwd: '/work/first' });
    const last = line({ sessionId: 's', timestamp: '2026-12-14T10:15:00Z', cwd: '/work/last' });
    const before = Buffer.from(`${first.padEnd(1_048_575 - last.length)}\n`);
    writeFileSync(ledger, before);
    expect((await run()).invocations).toBe(1);
    expect(readFileSync(ledger).equals(before)).toBe(true);
    appendFileSync(ledger, `${last}\n`);
    const grown = readFileSync(ledger);
    expect(grown.length).toBe(1_048_577);
    const imported = await run();
    expect(readFileSync(ledger).equals(grown)).toBe(true);
    const snapshot = rows();
    const repeated = await run();
    expect(readFileSync(ledger).equals(grown)).toBe(true);
    expect(imported).toEqual({
      ...NONE,
      partial: true,
      records: 1,
      invocations: 1,
      sessionsUpdated: 1,
    });
    expect(repeated).toEqual({ ...NONE, partial: true, records: 1, duplicates: 1 });
    expect(rows()).toEqual(snapshot);
    expect(snapshot.invocations).toHaveLength(2);
    expect(snapshot.sessions[0]).toMatchObject({
      startedAt: '2026-12-14T10:00:00Z',
      endedAt: '2026-12-14T10:15:00Z',
      cwd: '/work/first',
    });
  });

  it('retains partial on a dry run, after --since and without usable rows', async () => {
    writeLedger('x'.repeat(1_048_576), line());
    const before = readFileSync(ledger);
    const dry = await run({ dryRun: true });
    expect(readFileSync(ledger).equals(before)).toBe(true);
    const filtered = await run({ dryRun: true, since: '2027-01-01T00:00:00Z' });
    expect(readFileSync(ledger).equals(before)).toBe(true);
    expect(existsSync(dbPath)).toBe(false);
    migratedDb().$client.close();
    writeLedger('x'.repeat(1_048_576), 'null', 'not json');
    const invalid = readFileSync(ledger);
    const empty = await run();
    expect(readFileSync(ledger).equals(invalid)).toBe(true);
    expect(dry).toMatchObject({ records: 1, invocations: 1, partial: true });
    expect(filtered).toEqual({ ...NONE, records: 0, partial: true });
    expect(empty).toEqual({ ...NONE, records: 0, partial: true });
  });

  it('a second run over the same ledger inserts nothing', async () => {
    migratedDb().$client.close();
    writeLedger(
      line({ sessionId: 'sess-1', cwd: '/work/alpha' }),
      line({ timestamp: '2026-12-14T10:01:00Z' })
    );
    await run();
    const before = rows();
    expect(await run()).toEqual({ ...NONE, records: 2, duplicates: 2 });
    expect(rows()).toEqual(before);
  });

  it('identical lines in one ledger collapse into one row (documented key limit)', async () => {
    migratedDb().$client.close();
    writeLedger(line(), line());
    expect(await run()).toEqual({ ...NONE, records: 2, invocations: 1, duplicates: 1 });
  });

  it('records that differ only in description are both kept', async () => {
    migratedDb().$client.close();
    writeLedger(line({ description: 'one' }), line({ description: 'two' }));
    expect((await run()).invocations).toBe(2);
  });

  it('a grown ledger adds the new record and widens the session and project', async () => {
    migratedDb().$client.close();
    writeLedger(line({ timestamp: '2026-12-14T10:00:00Z', sessionId: 's', cwd: '/work/alpha' }));
    await run();
    appendFileSync(
      ledger,
      `${line({ timestamp: '2026-12-14T10:30:00Z', sessionId: 's', cwd: '/work/alpha' })}\n`
    );
    expect(await run()).toEqual({
      ...NONE,
      records: 2,
      invocations: 1,
      duplicates: 1,
      sessionsUpdated: 1,
    });
    const { sessions: s, projects: p } = rows();
    expect(s[0]).toMatchObject({ endedAt: '2026-12-14T10:30:00Z', durationMs: 1_800_000 });
    expect(p[0]?.lastSeenAt).toBe('2026-12-14T10:30:00Z');
  });

  it('a stored row without session_id is matched and backfilled, not duplicated', async () => {
    insertLegacyRows(1);
    writeLedger(line({ sessionId: 'sess-late' }));
    expect(await run()).toEqual({ ...NONE, records: 1, duplicates: 1, sessions: 1 });
    const { invocations } = rows();
    expect(invocations).toHaveLength(1);
    expect(invocations[0]?.sessionId).toBe('sess-late');
    const before = rows();
    expect(await run()).toEqual({ ...NONE, records: 1, duplicates: 1 });
    expect(rows()).toEqual(before);
  });

  it('identical records of different sessions in the same second stay separate', async () => {
    migratedDb().$client.close();
    writeLedger(
      line({ sessionId: 'S1', cwd: '/work/one', duration: 4 }),
      line({ sessionId: 'S2', cwd: '/work/two', duration: 9 })
    );
    expect(await run()).toEqual({ ...NONE, records: 2, invocations: 2, sessions: 2, projects: 2 });
    const perSession = (id: string) => rows().invocations.filter((r) => r.sessionId === id);
    expect(perSession('S1')).toHaveLength(1);
    expect(perSession('S2')).toHaveLength(1);
    const before = rows();
    expect(await run()).toEqual({ ...NONE, records: 2, duplicates: 2 });
    expect(rows()).toEqual(before);
  });

  it('legacy NULL copies: each session claims one row and reruns claim no more', async () => {
    insertLegacyRows(3); // a dedup-less collect imported the same line three times
    writeLedger(line({ sessionId: 'S1' }), line({ sessionId: 'S2' }));
    expect(await run()).toEqual({ ...NONE, records: 2, duplicates: 2, sessions: 2 });
    const ids = () => rows().invocations.map((r) => r.sessionId);
    expect(ids()).toEqual(['S1', 'S2', null]);
    expect(await run()).toEqual({ ...NONE, records: 2, duplicates: 2 });
    expect(ids()).toEqual(['S1', 'S2', null]);
  });

  it('a record without session_id still matches a row that has one (current key)', async () => {
    migratedDb().$client.close();
    writeLedger(line({ sessionId: 'S1' }));
    await run();
    writeLedger(line());
    expect(await run()).toEqual({ ...NONE, records: 1, duplicates: 1 });
    expect(rows().invocations.map((r) => r.sessionId)).toEqual(['S1']);
  });

  it('a stored session only widens, and keeps its own cwd, pid and project', async () => {
    const db = migratedDb();
    const other = db
      .insert(projects)
      .values({ name: 'other', cwd: '/work/other', lastSeenAt: '2026-12-20T00:00:00Z' })
      .returning({ id: projects.id })
      .get();
    db.insert(sessions)
      .values({
        sessionId: 'wide',
        startedAt: '2026-12-14T09:00:00Z',
        endedAt: '2026-12-14T09:30:00Z',
        cwd: '/work/other',
        pid: 7,
        projectId: other.id,
      })
      .run();
    db.insert(sessions)
      .values({ sessionId: 'open', startedAt: '2026-12-14T10:30:00Z', endedAt: null })
      .run();
    db.$client.close();

    writeLedger(
      line({ timestamp: '2026-12-14T10:00:00Z', sessionId: 'wide', cwd: '/work/alpha' }),
      line({ timestamp: '2026-12-14T10:20:00Z', sessionId: 'open', cwd: '/work/alpha' })
    );
    expect(await run()).toEqual({
      ...NONE,
      records: 2,
      invocations: 2,
      sessionsUpdated: 2,
      projects: 1,
    });
    const { sessions: s, projects: p } = rows();
    expect(s.find((row) => row.sessionId === 'wide')).toMatchObject({
      startedAt: '2026-12-14T09:00:00Z',
      endedAt: '2026-12-14T10:00:00Z',
      cwd: '/work/other',
      pid: 7,
      projectId: other.id,
    });
    const alpha = p.find((row) => row.cwd === '/work/alpha');
    expect(s.find((row) => row.sessionId === 'open')).toMatchObject({
      startedAt: '2026-12-14T10:20:00Z',
      endedAt: '2026-12-14T10:20:00Z',
      cwd: '/work/alpha',
      pid: 4242,
      projectId: alpha?.id,
    });
    // last_seen_at never moves backward
    expect(p.find((row) => row.cwd === '/work/other')?.lastSeenAt).toBe('2026-12-20T00:00:00Z');
  });
});

describe('collect: several processes', () => {
  const OTHER = '77';
  const importOf = (ppid: string): Promise<CollectResult> => collect({ dbPath, ppid });
  /** What is stored for one process, without the id and the time of the import. */
  const storedFor = (ppid: string): string[] =>
    rows()
      .invocations.filter((row) => row.sessionPpid === ppid)
      .map(({ id: _id, createdAt: _createdAt, ...row }) => JSON.stringify(row))
      .sort();

  it.each([
    ['with a session', 'sess-1'],
    ['without one', undefined],
  ])('the same line of two processes, %s, is two rows, also after a second run', async (_what, sessionId) => {
    migratedDb().$client.close();
    writeLedger(line({ sessionId }));
    for (const ppid of [PPID, OTHER]) expect((await importOf(ppid)).invocations).toBe(1);
    const before = rows();
    expect(before.invocations.map((row) => row.sessionPpid)).toEqual([PPID, OTHER]);
    for (const ppid of [OTHER, PPID]) {
      expect(await importOf(ppid)).toEqual({ ...NONE, records: 1, duplicates: 1 });
    }
    expect(rows()).toEqual(before);
  });

  /** The same lines for the same seed. Few values, so that many lines are equal or nearly so. */
  function randomLines(seed: number): (count: number) => string[] {
    let state = seed;
    const pick = <T>(values: readonly T[]): T => {
      state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
      return values[Math.floor(state / 65_536) % values.length] as T;
    };
    const one = (): string =>
      line({
        timestamp: pick(['2026-12-14T10:00:00Z', '2026-12-14T10:00:01Z', '', 'soon']),
        agent: pick(['lang-typescript-expert', 'other', '']),
        description: pick(['task', 'one']),
        sessionId: pick([undefined, '', 's1', 's2']),
        cwd: pick([undefined, '/work/alpha']),
      });
    return (count) => Array.from({ length: count }, one);
  }

  it.each(
    Array.from({ length: 30 }, (_, index) => index + 1)
  )('random lines %i: a process stores the same alone as beside another, and a rerun changes nothing', async (seed) => {
    delete process.env.OMCUSTOM_TASK_OUTCOMES_FILE;
    const lines = randomLines(seed);
    for (const ppid of [PPID, OTHER]) {
      const file = join(sandbox, `.claude-task-outcomes-${ppid}`);
      writeFileSync(file, `${lines(12).join('\n')}\n{}\n`);
    }
    const start = (name: string): void => {
      dbPath = join(sandbox, name, 'eval.db');
      // With an odd seed, rows from before collect knew sessions, for one of the two
      insertLegacyRows(seed % 2 ? 2 : 0);
    };
    const alone: string[][] = [];
    for (const ppid of [PPID, OTHER]) {
      start(ppid);
      await importOf(ppid);
      alone.push(storedFor(ppid));
    }

    start('both');
    for (const ppid of [PPID, OTHER]) await importOf(ppid);
    const before = rows();
    expect([PPID, OTHER].map(storedFor)).toEqual(alone);
    for (const ppid of [PPID, OTHER, PPID]) {
      const { records, duplicates, ...changes } = await importOf(ppid);
      expect(changes).toEqual({
        partial: false,
        invocations: 0,
        sessions: 0,
        sessionsUpdated: 0,
        projects: 0,
      });
      expect(duplicates).toBe(records);
      expect(rows()).toEqual(before);
    }
  });
});

describe('collect: --dry-run', () => {
  it('on a missing DB reports first-run counts and creates no file', async () => {
    writeLedger(
      line({ sessionId: 'sess-1', cwd: '/work/alpha' }),
      line({ timestamp: '2026-12-14T10:01:00Z' })
    );
    expect(await run({ dryRun: true })).toEqual({
      ...NONE,
      records: 2,
      invocations: 2,
      sessions: 1,
      projects: 1,
    });
    expect(existsSync(dbPath)).toBe(false);
  });

  it('on an existing DB reports the counts of the next run and writes nothing', async () => {
    migratedDb().$client.close();
    writeLedger(line({ sessionId: 's', cwd: '/work/alpha' }));
    await run();
    const before = rows();
    appendFileSync(
      ledger,
      `${line({ timestamp: '2026-12-14T11:00:00Z', sessionId: 's', cwd: '/work/alpha' })}\n`
    );
    const dry = await run({ dryRun: true });
    expect(dry).toEqual({
      ...NONE,
      records: 2,
      invocations: 1,
      duplicates: 1,
      sessionsUpdated: 1,
    });
    expect(rows()).toEqual(before);
    expect(await run()).toEqual(dry);
  });
});

// ---------------------------------------------------------------------------
// CLI (subprocess): the Stop hook argv `collect --ppid <PID>` and the list/show empty states
// ---------------------------------------------------------------------------

function cli(...args: string[]) {
  const result = spawnSync(process.execPath, ['run', CLI, ...args], {
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      ...process.env,
      HOME: sandbox,
      OMCUSTOM_STATE_DIR: sandbox,
      OMCUSTOM_TASK_OUTCOMES_FILE: ledger,
    },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe('CLI', () => {
  it('refuses an invalid --since with one line, before it touches the database', () => {
    writeLedger(line());
    for (const value of ['yesterday', '2026-02-31', '2026-13-01T10:00:00Z', '']) {
      const result = cli('collect', '--ppid', PPID, '--db-path', dbPath, '--since', value);
      expect(result).toEqual({
        status: 1,
        stdout: '',
        stderr:
          `error: option '--since <date>' argument '${value}' is invalid. ` +
          'It must be an ISO 8601 date or time, for example 2026-12-31 or 2026-12-31T09:00:00+09:00.\n',
      });
    }
    expect(existsSync(dbPath)).toBe(false);
    expect(
      cli('collect', '--ppid', PPID, '--db-path', dbPath, '--since', '2026-12-14').status
    ).toBe(0);
  }, 60_000);

  it('collect prints the notice once after the summary only for a cut ledger', () => {
    const notice =
      'Only the newest 1 MiB of the ledger was read. Older entries are missing, and session counts and start times can be wrong.';
    const summary =
      'Imported from the outcome ledger of PPID 4242: 1 records, 1 new agent invocations ' +
      '(0 already imported), 0 new sessions (0 updated), 0 new projects';
    writeLedger(line());
    const before = readFileSync(ledger);
    const whole = cli('collect', '--ppid', PPID, '--db-path', dbPath);
    expect(readFileSync(ledger).equals(before)).toBe(true);
    expect(whole.status).toBe(0);
    expect(whole.stdout.trim()).toBe(summary);
    const last = line({ agent: 'new' });
    writeLedger(line().padEnd(1_048_575 - last.length), last);
    const grown = readFileSync(ledger);
    expect(grown.length).toBe(1_048_577);
    const cut = cli('collect', '--ppid', PPID, '--db-path', dbPath);
    expect(readFileSync(ledger).equals(grown)).toBe(true);
    expect(cut.status).toBe(0);
    expect(cut.stdout.trim()).toBe(`${summary}\n${notice}`);
  }, 60_000);

  it('collect --ppid <PID> (Stop hook argv) imports, then reports duplicates on rerun', () => {
    writeLedger(line({ sessionId: 'sess-cli-1', cwd: '/work/alpha' }));
    const first = cli('collect', '--ppid', PPID, '--db-path', dbPath);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain(
      'Imported from the outcome ledger of PPID 4242: 1 records, 1 new agent invocations ' +
        '(0 already imported), 1 new sessions (0 updated), 1 new projects'
    );
    const second = cli('collect', '--ppid', PPID, '--db-path', dbPath);
    expect(second.stdout).toContain('0 new agent invocations (1 already imported)');
    expect(rows().invocations).toHaveLength(1);
  }, 60_000);

  it('collect --dry-run writes nothing; collect without --ppid explains the input', () => {
    writeLedger(line());
    const dry = cli('collect', '--ppid', PPID, '--db-path', dbPath, '--dry-run');
    expect(dry.status).toBe(0);
    expect(dry.stdout).toContain('Would import from the outcome ledger of PPID 4242: 1 records');
    expect(existsSync(dbPath)).toBe(false);
    const bare = cli('collect', '--db-path', dbPath);
    expect(bare.status).toBe(0);
    expect(bare.stdout).toContain('Nothing to import: pass --ppid <pid>.');
    expect(existsSync(dbPath)).toBe(false);
    expect(cli('collect', '--help').stdout).not.toContain('omx');
  }, 60_000);

  it('show leaves out stored rows of internal agents, whose type is empty', async () => {
    migratedDb().$client.close();
    writeLedger(line({ sessionId: 's1' }));
    await run();
    const db = createDb(dbPath);
    const [call] = db.select().from(agentInvocations).all();
    if (!call) throw new Error('nothing was imported');
    const { id: _id, ...values } = call;
    db.insert(agentInvocations)
      .values({ ...values, agentType: '' })
      .run();
    db.$client.close();
    const { stdout } = cli('show', 's1', '--db-path', dbPath, '--format', 'json');
    const { invocations } = JSON.parse(stdout) as { invocations: Array<{ agentType: string }> };
    expect(invocations.map((r) => r.agentType)).toEqual(['lang-typescript-expert']);
  }, 60_000);

  it('list and show point to the hook ledger when empty and print no turn columns', () => {
    const projectsEmpty = cli('list', 'projects', '--db-path', dbPath);
    expect(projectsEmpty.stdout).toContain(
      'No projects found. Projects come from the hook outcome ledger'
    );
    const sessionsEmpty = cli('list', 'sessions', '--db-path', dbPath);
    expect(sessionsEmpty.stdout).toContain(
      'No sessions found. Sessions come from the hook outcome ledger'
    );
    const missing = cli('show', 'nope', '--db-path', dbPath);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('Session not found: nope. Sessions come from the hook');

    writeLedger(line({ sessionId: 'sess-show', cwd: '/work/alpha' }));
    cli('collect', '--ppid', PPID, '--db-path', dbPath);
    const listed = cli('list', 'sessions', '--db-path', dbPath);
    expect(listed.stdout).toContain('Invocations');
    expect(listed.stdout).not.toContain('Turns');
    expect(cli('list', 'projects', '--db-path', dbPath).stdout).not.toContain('Turns');
    const shown = cli('show', 'sess-show', '--db-path', dbPath);
    expect(shown.stdout).toContain('Agent Invocations (1)');
    expect(shown.stdout).not.toContain('Turns');
    const json = JSON.parse(
      cli('show', 'sess-show', '--db-path', dbPath, '--format', 'json').stdout
    );
    expect(Object.keys(json)).toEqual(['session', 'invocations']);
  }, 90_000);
});
