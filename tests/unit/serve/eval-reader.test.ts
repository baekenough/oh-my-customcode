/**
 * serve eval-reader.ts, exercised in-process (so coverage counts it) against a sandbox HOME.
 *
 * eval-reader.ts fixes the evaluation directory from HOME when the module is first loaded, and bun test shares
 * one module cache across test files. HOME/USERPROFILE therefore point into a mkdtemp sandbox
 * before the first (and only) import of the module in this file, and beforeAll throws, before any
 * test runs, if the loaded instance resolved anything outside the sandbox (for example because
 * another test file loaded it first under the real HOME). No other in-process test file may
 * import eval-reader.ts; the child-process tests in project-root-and-eval-db.test.ts cover the
 * default-path behaviour. Nothing reads or writes the real home, evaluation directory or
 * eval-core database.
 */

import { Database } from 'bun:sqlite';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
} from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { collect } from '../../../packages/eval-core/src/collect/index.js';
import { runMigrations } from '../../../packages/eval-core/src/db/migrate.js';
import { getAnalytics } from '../../../packages/serve/src/lib/server/analytics.js';
import { resolveEvalCoreDbPath } from '../../../packages/serve/src/lib/server/calls.js';

type EvalReader = typeof import('../../../packages/serve/src/lib/server/eval-reader.js');

let sandbox: string;
let home: string;
let stateDir: string;
let reader: EvalReader;
const savedState = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  OMCUSTOM_STATE_DIR: process.env.OMCUSTOM_STATE_DIR,
  OMCUSTOM_TASK_OUTCOMES_FILE: process.env.OMCUSTOM_TASK_OUTCOMES_FILE,
};

const evalDir = () => join(home, '.omcustom', 'evaluations');
const dbPath = () => join(home, '.omcustom', 'eval.db');

function writeEvaluation(
  id: string,
  sessionId: string,
  score: number,
  evaluatedAt: string,
  extra: Record<string, unknown> = {}
): void {
  mkdirSync(evalDir(), { recursive: true });
  writeFileSync(
    join(evalDir(), `${id}.json`),
    JSON.stringify({
      id,
      sessionId,
      score,
      verdict: 'pass',
      tags: [],
      comment: '',
      evaluatedAt,
      ...extra,
    })
  );
}

type SeedRow = [
  agent: string,
  outcome: string,
  model: string,
  timestamp: string,
  session: string | null,
  ppid?: string,
  description?: string,
];

/** A database as eval-core creates it. Rows belong to the process 1 unless they name another. */
function seedDb(rows: SeedRow[]): void {
  runMigrations(dbPath());
  const db = new Database(dbPath());
  const insert = db.prepare(
    `INSERT INTO agent_invocations (agent_type, outcome, model, timestamp, session_id, session_ppid, description)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  db.transaction(() => {
    for (const [agent, result, model, time, session, ppid = '1', description = null] of rows) {
      insert.run(agent, result, model, time, session, ppid, description);
    }
  })();
  insert.finalize();
  db.close();
}

/** Writes the ledger of one process. */
function ledger(ppid: number, ...lines: string[]): void {
  writeFileSync(join(stateDir, `.claude-task-outcomes-${ppid}`), `${lines.join('\n')}\n`);
}

const call = (session: string | null, time: string, more: Record<string, string> = {}) =>
  JSON.stringify({ ...JSON.parse(outcome(session, 'a', time)), ...more });

/** [session, calls, start] of every session, in the order of the page. */
async function listed(): Promise<Array<[string, number, string | null]>> {
  const { sessions } = await reader.getSessionSummaries();
  return sessions.map((s) => [s.sessionId, s.agentCount, s.startedAt]);
}

function outcome(sessionId: string | null, agentType: string, timestamp: string): string {
  const record: Record<string, string> = {
    agent_type: agentType,
    timestamp,
    outcome: 'success',
    model: 'sonnet',
  };
  if (sessionId !== null) record.session_id = sessionId;
  return JSON.stringify(record);
}

beforeAll(async () => {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'omc-serve-eval-reader-')));
  home = join(sandbox, 'home');
  mkdirSync(home);
  stateDir = join(sandbox, 'state');
  mkdirSync(stateDir);
  // For the whole file: the database path is read from HOME at every call.
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  reader = await import('../../../packages/serve/src/lib/server/eval-reader.js');
  // Another test file could have loaded the module before, with the evaluations of the real home.
  await reader.getEvaluations();
  if (!existsSync(evalDir()) || resolveEvalCoreDbPath() !== dbPath()) {
    throw new Error(`eval-reader was loaded outside the sandbox ${home}; refusing to run`);
  }
});

afterAll(() => {
  rmSync(sandbox, { recursive: true, force: true });
  for (const [name, value] of Object.entries(savedState)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(() => {
  // Fresh evaluation dir, database and state dir per case.
  rmSync(join(home, '.omcustom'), { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
  mkdirSync(stateDir);
  process.env.OMCUSTOM_STATE_DIR = stateDir;
  delete process.env.OMCUSTOM_TASK_OUTCOMES_FILE;
});

describe('sandbox guard', () => {
  it('the instance under test resolves its paths inside the sandbox', () => {
    expect(resolveEvalCoreDbPath()).toBe(dbPath());
    expect(resolveEvalCoreDbPath('/h')).toBe('/h/.omcustom/eval.db');
  });
});

describe('getEvaluations', () => {
  it('creates the evaluation directory and returns [] when there are none', async () => {
    expect(await reader.getEvaluations()).toEqual([]);
    expect(readdirSync(evalDir())).toEqual([]);
  });

  it('returns evaluations newest first and skips non-JSON, malformed and unreadable entries', async () => {
    writeEvaluation('old', 's1', 3, '2026-01-01T00:00:00Z');
    writeEvaluation('new', 's1', 5, '2026-03-01T00:00:00Z');
    writeEvaluation('mid', 's2', 4, '2026-02-01T00:00:00Z');
    writeFileSync(join(evalDir(), 'broken.json'), '{ not json');
    writeFileSync(join(evalDir(), 'notes.txt'), 'ignored');
    mkdirSync(join(evalDir(), 'directory.json')); // readFile fails with EISDIR
    const result = await reader.getEvaluations();
    expect(result.map((e) => e.id)).toEqual(['new', 'mid', 'old']);
  });

  it('returns [] when the evaluation directory cannot be created or read', async () => {
    writeFileSync(join(home, '.omcustom'), 'a file where the directory should be');
    expect(await reader.getEvaluations()).toEqual([]);
    expect(await reader.getEvaluation('anything')).toBeNull();
  });
});

describe('getEvaluations order', () => {
  it('compares points in time, and puts an unknown time last', async () => {
    writeEvaluation('none', 's', 3, 'yesterday');
    writeEvaluation('early', 's', 3, '2026-01-02T19:00:00+09:00');
    writeEvaluation('late', 's', 3, '2026-01-02T10:30:00Z');
    writeEvaluation('also-none', 's', 3, '');
    const ids = (await reader.getEvaluations()).map((e) => e.id);
    expect(ids.slice(0, 2)).toEqual(['late', 'early']);
  });

  it('gives the times that it sorted by, whatever the zone of the reader', async () => {
    writeEvaluation('no-zone', 's', 3, '2026-12-31T10:00:00');
    writeEvaluation('space', 's', 3, '2026-12-31 09:45:00');
    writeEvaluation('utc', 's', 3, '2026-12-31T09:30:00Z');
    writeEvaluation('hour-24', 's', 3, '2026-12-30T24:00:00Z');
    expect((await reader.getEvaluations()).map((e) => [e.id, e.evaluatedAt])).toEqual([
      ['no-zone', '2026-12-31T10:00:00Z'],
      ['space', '2026-12-31T09:45:00Z'],
      ['utc', '2026-12-31T09:30:00Z'],
      ['hour-24', null],
    ]);
  });
});

describe('getEvaluation', () => {
  it('reads one evaluation by id', async () => {
    writeEvaluation('abc-123', 's1', 4, '2026-01-01T00:00:00Z');
    const found = await reader.getEvaluation('abc-123');
    expect(found?.id).toBe('abc-123');
    expect(found?.score).toBe(4);
  });

  it('returns null for an unknown id', async () => {
    expect(await reader.getEvaluation('missing')).toBeNull();
  });

  it('strips path characters from the id, so a traversal id cannot leave the directory', async () => {
    writeFileSync(join(sandbox, 'secret.json'), JSON.stringify({ id: 'secret' }));
    mkdirSync(evalDir(), { recursive: true });
    expect(await reader.getEvaluation('../../../secret')).toBeNull();
    writeEvaluation('secret', 's1', 1, '2026-01-01T00:00:00Z');
    // "../../../secret" sanitizes to "secret", which is the in-directory file
    expect((await reader.getEvaluation('../../../secret'))?.sessionId).toBe('s1');
  });
});

describe('saveEvaluation', () => {
  it('writes a UUID-named JSON file that getEvaluation reads back', async () => {
    const saved = await reader.saveEvaluation({
      sessionId: 's9',
      score: 5,
      verdict: 'pass',
      tags: ['t'],
      comment: 'good',
      evaluatedAt: '2026-04-01T00:00:00Z',
    });
    expect(saved.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.parse(readFileSync(join(evalDir(), `${saved.id}.json`), 'utf-8'))).toEqual(saved);
    expect(await reader.getEvaluation(saved.id)).toEqual(saved);
  });
});

const NONE = {
  sessions: [],
  totalSessions: 0,
  partial: false,
  databaseProblem: null,
  matchedByGuess: false,
};

describe('getSessionSummaries', () => {
  it('counts every database row of a session and keeps its real start', async () => {
    const at = (i: number) =>
      new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString().replace('.000Z', 'Z');
    seedDb([
      ['a', 'success', 'sonnet', at(0), 'older'],
      ...Array.from({ length: 2500 }, (_, i): [string, string, string, string, string] => [
        'a',
        'success',
        'm',
        at(i + 1),
        'long',
      ]),
    ]);
    const result = await reader.getSessionSummaries();
    expect(result.sessions.map((s) => [s.sessionId, s.agentCount, s.startedAt])).toEqual([
      ['long', 2500, at(1)],
      ['older', 1, at(0)],
    ]);
  });

  it('merges ledger and database rows as collect does: same row once, same second twice', async () => {
    const time = '2026-01-02T00:00:00Z';
    // Stored twice by an old eval-core, and also in the ledger: one invocation.
    seedDb([
      ['a', 'success', 'sonnet', time, 's1'],
      ['a', 'success', 'sonnet', time, 's1'],
      ['a', 'success', 'sonnet', time, null],
    ]);
    const parallel = JSON.stringify({
      ...JSON.parse(outcome('s1', 'a', time)),
      description: 'two',
    });
    const earlier = outcome('s1', 'a', '2026-01-01T00:00:00Z');
    const noSession = outcome('', 'a', time);
    writeFileSync(
      join(stateDir, '.claude-task-outcomes-1'),
      [outcome('s1', 'a', time), parallel, parallel, earlier, noSession].join('\n')
    );
    const { sessions } = await reader.getSessionSummaries();
    expect(sessions.map((s) => [s.sessionId, s.agentCount, s.startedAt])).toEqual([
      ['s1', 3, '2026-01-01T00:00:00Z'],
    ]);
  });

  it('keeps DB sessions and marks the answer when a cut file has no valid rows', async () => {
    seedDb([['a', 'success', 'sonnet', '2026-01-02T00:00:00Z', 'db']]);
    const file = join(stateDir, '.claude-task-outcomes-1');
    const bytes = Buffer.from(`${'x'.repeat(1_048_576)}\nnot json\nnull\n`);
    writeFileSync(file, bytes);
    const result = await reader.getSessionSummaries();
    expect(readFileSync(file).equals(bytes)).toBe(true);
    expect(result).toMatchObject({
      partial: true,
      sessions: [{ sessionId: 'db', agentCount: 1, partial: false }],
    });
  });

  it('marks only sessions from the cut file, also when a whole file has the same session', async () => {
    const full = join(stateDir, '.claude-task-outcomes-1');
    const cut = join(stateDir, '.claude-task-outcomes-2');
    const shared = outcome('shared', 'b', '2026-01-02T00:00:00Z');
    const recent = outcome('recent', 'c', '2026-01-03T00:00:00Z');
    const fullBytes = Buffer.from(`${outcome('full', 'a', '2026-01-01T00:00:00Z')}\n${shared}\n`);
    const tail = `${shared}\n${recent}`;
    const cutBytes = Buffer.from(`${'x'.repeat(1_048_576 - tail.length)}\n${tail}`);
    expect(cutBytes.length).toBe(1_048_577);
    writeFileSync(full, fullBytes);
    writeFileSync(cut, cutBytes);
    // Read after the cut file: a whole file must not take the mark back.
    writeFileSync(join(stateDir, '.claude-task-outcomes-3'), '\n');
    const result = await reader.getSessionSummaries();
    expect(readFileSync(full).equals(fullBytes)).toBe(true);
    expect(readFileSync(cut).equals(cutBytes)).toBe(true);
    expect(result).toMatchObject({
      partial: true,
      sessions: [
        { sessionId: 'recent', agentCount: 1, partial: true },
        { sessionId: 'shared', agentCount: 2, partial: true },
        { sessionId: 'full', agentCount: 1, partial: false },
      ],
    });
  });

  it('returns no sessions with no database, no state files and no evaluations', async () => {
    expect(await reader.getSessionSummaries()).toEqual(NONE);
  });

  it('reads sessions from the eval-core database at ~/.omcustom/eval.db', async () => {
    seedDb([
      ['a', 'success', 'sonnet', '2026-01-02T00:00:00Z', 'db-1'],
      ['b', 'success', 'opus', '2026-01-03T00:00:00Z', 'db-1'],
      ['c', 'failure', 'haiku', '2026-01-04T00:00:00Z', 'db-2'],
    ]);
    const { sessions: summaries } = await reader.getSessionSummaries();
    expect(summaries.map((s) => [s.sessionId, s.agentCount, s.startedAt])).toEqual([
      ['db-2', 1, '2026-01-04T00:00:00Z'],
      ['db-1', 2, '2026-01-02T00:00:00Z'],
    ]);
    expect(summaries.every((s) => s.avgScore === null && s.evaluationCount === 0)).toBe(true);
  });

  it('reports a damaged database as unreadable, and keeps the ledger sessions', async () => {
    mkdirSync(join(home, '.omcustom'), { recursive: true });
    writeFileSync(dbPath(), 'this is not sqlite');
    writeFileSync(join(stateDir, '.claude-task-outcomes-1'), outcome('live', 'a', '2026-01-01'));
    const result = await reader.getSessionSummaries();
    expect(result).toMatchObject({ databaseProblem: 'unreadable', totalSessions: 1 });
    expect(result.sessions[0]).toMatchObject({ sessionId: 'live', agentCount: 1 });
  });

  it('reports a locked database as unreadable', async () => {
    seedDb([['a', 'success', 'sonnet', '2026-01-02T00:00:00Z', 'db']]);
    const writer = new Database(dbPath());
    writer.run('PRAGMA journal_mode = DELETE'); // With a write-ahead log a writer blocks no reader.
    writer.run('BEGIN EXCLUSIVE');
    try {
      const { databaseProblem, sessions } = await reader.getSessionSummaries();
      expect([databaseProblem, sessions]).toEqual(['unreadable', []]);
    } finally {
      writer.run('ROLLBACK');
      writer.close();
    }
    expect((await reader.getSessionSummaries()).databaseProblem).toBeNull();
  });

  it('reports a runtime without node:sqlite as such, but only when there is a database', async () => {
    const builtin = spyOn(process, 'getBuiltinModule').mockReturnValue(undefined as never);
    try {
      expect(await reader.getSessionSummaries()).toEqual(NONE);
      seedDb([['a', 'success', 'sonnet', '2026-01-02T00:00:00Z', 'db']]);
      expect((await reader.getSessionSummaries()).databaseProblem).toBe('no-sqlite');
    } finally {
      builtin.mockRestore();
    }
  });

  it('reads state-file JSONL, skipping blank and malformed lines, and groups a missing session_id as "unknown"', async () => {
    writeFileSync(
      join(stateDir, '.claude-task-outcomes-100'),
      [
        outcome('s1', 'a', '2026-01-02T00:00:00Z'),
        '',
        '   ',
        '{ broken',
        outcome(null, 'b', '2026-01-03T00:00:00Z'),
      ].join('\n')
    );
    const { sessions: summaries } = await reader.getSessionSummaries();
    expect(summaries.map((s) => [s.sessionId, s.agentCount]).sort()).toEqual([
      ['s1', 1],
      ['unknown', 1],
    ]);
  });

  it('deduplicates the same session, timestamp and agent across state file and database', async () => {
    seedDb([['a', 'success', 'sonnet', '2026-01-02T00:00:00Z', 's1']]);
    writeFileSync(
      join(stateDir, '.claude-task-outcomes-1'),
      `${outcome('s1', 'a', '2026-01-02T00:00:00Z')}\n${outcome('s1', 'b', '2026-01-02T00:00:00Z')}\n`
    );
    const {
      sessions: [only],
    } = await reader.getSessionSummaries();
    expect(only?.sessionId).toBe('s1');
    expect(only?.agentCount).toBe(2); // 'a' counted once, plus 'b'
  });

  it('attaches evaluation counts and the average of in-range scores, and lists evaluation-only sessions', async () => {
    writeFileSync(
      join(stateDir, '.claude-task-outcomes-100'),
      `${outcome('s1', 'a', '2026-01-02T00:00:00Z')}\n`
    );
    writeEvaluation('e1', 's1', 4, '2026-01-05T00:00:00Z');
    writeEvaluation('e2', 's1', 2, '2026-01-06T00:00:00Z');
    writeEvaluation('e3', 's1', 9, '2026-01-07T00:00:00Z'); // out of range: counted, not averaged
    writeEvaluation('e4', 'eval-only', 5, '2026-01-08T00:00:00Z');
    const { sessions: summaries } = await reader.getSessionSummaries();
    const s1 = summaries.find((s) => s.sessionId === 's1');
    expect(s1?.evaluationCount).toBe(3);
    expect(s1?.avgScore).toBe(3);
    expect(s1?.agentCount).toBe(1);
    const evalOnly = summaries.find((s) => s.sessionId === 'eval-only');
    expect(evalOnly?.agentCount).toBe(0);
    expect(evalOnly?.avgScore).toBe(5);
    expect(evalOnly?.startedAt).toBeNull();
  });

  describe('counts a call as collect does, so that collecting changes no number', () => {
    const TIME = '2026-01-02T00:00:00Z';

    it('counts the same row of two processes twice, however many are collected', async () => {
      ledger(1, call('s', TIME));
      ledger(2, call('s', TIME));
      expect(await listed()).toEqual([['s', 2, TIME]]);
      seedDb([['a', 'success', 'sonnet', TIME, 's', '1']]);
      expect(await listed()).toEqual([['s', 2, TIME]]);
      seedDb([['a', 'success', 'sonnet', TIME, 's', '2']]);
      expect(await listed()).toEqual([['s', 2, TIME]]);
    });

    it('gives an old row without a session to the ledger row that has one', async () => {
      seedDb([['a', 'success', 'sonnet', TIME, null]]);
      expect(await listed()).toEqual([['unknown', 1, TIME]]);
      ledger(1, call('s', TIME));
      expect(await listed()).toEqual([['s', 1, TIME]]);
    });

    describe('a ledger file whose name holds no process', () => {
      const custom = async (...lines: string[]) => {
        const file = join(stateDir, 'chosen.jsonl');
        writeFileSync(file, lines.join('\n'));
        process.env.OMCUSTOM_TASK_OUTCOMES_FILE = file;
        try {
          const { totalInvocations, agentInvocations, matchedByGuess } =
            await getAnalytics(sandbox);
          expect(agentInvocations.map((agent) => agent.count)).toEqual([totalInvocations]);
          expect((await reader.getSessionSummaries()).matchedByGuess).toBe(matchedByGuess);
          return { list: await listed(), calls: totalInvocations, guess: matchedByGuess };
        } finally {
          delete process.env.OMCUSTOM_TASK_OUTCOMES_FILE;
        }
      };
      const row = (session: string | null, ppid: string): SeedRow => [
        'a',
        'success',
        'sonnet',
        TIME,
        session,
        ppid,
      ];

      it('leaves the calls of two processes in the database two', async () => {
        seedDb([row('s', '31'), row('s', '32')]);
        expect(await custom('')).toEqual({ list: [['s', 2, TIME]], calls: 2, guess: false });
        expect(await custom(call('s', TIME))).toMatchObject({ calls: 2, guess: true });
        expect(await custom(call(null, TIME))).toMatchObject({ calls: 2, guess: true });
      });

      it('completes one old row, not those of all processes', async () => {
        seedDb([row(null, '31'), row(null, '32')]);
        expect(await custom(call('s', TIME))).toEqual({
          list: [
            ['s', 1, TIME],
            ['unknown', 1, TIME],
          ],
          calls: 2,
          guess: true,
        });
      });

      it('prefers the row that has the session to an old row without one', async () => {
        seedDb([row(null, '31'), row('s', '32')]);
        expect((await custom(call('s', TIME))).list).toEqual([
          ['s', 1, TIME],
          ['unknown', 1, TIME],
        ]);
      });

      it('prefers an old row without a session to a row of another session', async () => {
        seedDb([row('other', '30'), row(null, '31')]);
        expect((await custom(call('s', TIME))).list).toEqual([
          ['other', 1, TIME],
          ['s', 1, TIME],
        ]);
      });

      it('says when it took a call for a stored one, and only then', async () => {
        // Two processes really had this call. The name of the file does not say so.
        seedDb([row('D', '32')]);
        expect(await custom(call(null, TIME))).toEqual({
          list: [['D', 1, TIME]],
          calls: 1,
          guess: true,
        });
        expect(await custom(call(null, TIME, { description: 'other' }))).toMatchObject({
          calls: 2,
          guess: false,
        });
        rmSync(join(home, '.omcustom'), { recursive: true });
        expect(await custom(call(null, TIME))).toMatchObject({ calls: 1, guess: false });
        // The name of a normal file holds the process: nothing is guessed.
        seedDb([row('D', '32')]);
        ledger(32, call('D', TIME));
        expect(await getAnalytics(sandbox)).toMatchObject({
          totalInvocations: 1,
          matchedByGuess: false,
        });
      });

      it('adds what no process has', async () => {
        seedDb([row('other', '31')]);
        expect((await custom(call('s', TIME))).list).toEqual([
          ['other', 1, TIME],
          ['s', 1, TIME],
        ]);
      });
    });

    it('two calls in one second, in the database or in the ledger, are two', async () => {
      seedDb([
        ['a', 'success', 'sonnet', TIME, 'db', '1', 'one'],
        ['a', 'success', 'sonnet', TIME, 'db', '1', 'two'],
      ]);
      ledger(
        1,
        call('live', TIME, { description: 'one' }),
        call('live', TIME, { description: 'two' })
      );
      expect((await listed()).sort()).toEqual([
        ['db', 2, TIME],
        ['live', 2, TIME],
      ]);
    });

    /** The numbers of the list and of the dashboard, which must have the same calls. */
    async function bothPages() {
      const { sessions } = await reader.getSessionSummaries();
      const dashboard = await getAnalytics(sandbox);
      expect(dashboard.totalInvocations).toBe(sessions.reduce((sum, s) => sum + s.agentCount, 0));
      return { sessions, dashboard };
    }

    /** The same rows for the same seed. */
    function randomRows(seed: number) {
      let state = seed;
      const pick = <T>(values: readonly T[]): T => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
        return values[Math.floor(state / 65_536) % values.length] as T;
      };
      const times = [TIME, '2026-01-02T00:00:00.500Z', '2026-01-02T01:00:00+09:00', '', 'soon'];
      const line = () =>
        call(pick([null, '', 's1', 's2', 'unknown']), pick(times), {
          description: pick(['', 'one', 'two']),
          agent_type: pick(['a', 'b', 'unknown', '']),
          outcome: pick(['success', 'failure']),
          skill: pick(['', 'x', 'y']),
        });
      const stored = (): SeedRow => [
        pick(['a', 'b', '']),
        pick(['success', 'failure']),
        'sonnet',
        pick(times),
        pick([null, null, 's1', 's3']),
        pick(['1', '2']),
        pick(['', 'one']),
      ];
      return { line, stored };
    }

    it('with random rows, before, between and after the runs of collect', async () => {
      for (let round = 0; round < 40; round++) {
        rmSync(join(home, '.omcustom'), { recursive: true, force: true });
        const { line, stored } = randomRows(round + 1);
        const lines = () => [...Array.from({ length: 12 }, line), '{}', '[]'];
        ledger(1, ...lines());
        // A cut file: its sessions are marked, also those that only another row names.
        ledger(2, ...(round % 4 > 1 ? ['x'.repeat(1_048_576)] : []), ...lines());
        // Without old rows, the first numbers are those of the ledger alone.
        if (round % 2) seedDb(Array.from({ length: 8 }, stored));
        const before = await bothPages();
        for (const ppid of ['1', '2', '1']) {
          runMigrations(dbPath());
          await collect({ dbPath: dbPath(), ppid });
          expect(await bothPages()).toEqual(before);
        }
        ledger(1);
        ledger(2);
        const { sessions, dashboard } = await bothPages();
        expect(sessions).toEqual(before.sessions.map((s) => ({ ...s, partial: false })));
        expect(dashboard).toEqual({ ...before.dashboard, partial: false });
      }
    });
  });

  describe('marks a session of a cut file also when its row had no session there', () => {
    const TIME = '2026-01-04T09:02:03Z';
    /** Cuts the file of process 31: only these lines are read. */
    const cut = (...lines: string[]) => ledger(31, 'x'.repeat(1_048_576), ...lines);
    const marks = async () => {
      const { sessions, partial } = await reader.getSessionSummaries();
      expect(partial).toBe(true);
      return Object.fromEntries(sessions.map((s) => [s.sessionId, s.partial]));
    };

    it('and the session is known from the database', async () => {
      seedDb([
        ['a', 'success', 'sonnet', TIME, 'C', '31'],
        ['a', 'success', 'sonnet', TIME, 'D', '32'],
      ]);
      cut(call(null, TIME));
      expect(await marks()).toEqual({ C: true, D: false });
    });

    it('and the session is known from the same file, or not at all', async () => {
      cut(call(null, TIME), call('C', TIME), call(null, '2026-01-05T00:00:00Z'));
      ledger(32, call('D', TIME));
      expect(await marks()).toEqual({ C: true, D: false, unknown: true });
      seedDb([]); // The same rule in SQL
      expect(await marks()).toEqual({ C: true, D: false, unknown: true });
    });
  });

  it('leaves out internal agents, whose type is empty, in the ledger and in the database', async () => {
    const time = '2026-12-31T10:00:00Z';
    ledger(1, outcome('s1', '', time), outcome('s1', 'a', time), outcome('s2', '', time));
    expect(await listed()).toEqual([['s1', 1, time]]);

    seedDb([
      ['', 'success', 'sonnet', time, 's3'],
      ['a', 'failure', 'sonnet', time, 's1'],
    ]);
    expect(await listed()).toEqual([['s1', 2, time]]);
    const { totalInvocations, successRate } = await getAnalytics(sandbox);
    expect([totalInvocations, successRate]).toEqual([2, 0.5]);
  });

  it('still counts a stored row whose agent type is NULL', async () => {
    mkdirSync(join(home, '.omcustom'), { recursive: true });
    const db = new Database(dbPath());
    db.run(
      `CREATE TABLE agent_invocations (session_ppid, agent_type, outcome, model, timestamp, session_id,
        pattern_used, skill_name, description, error_summary)`
    );
    db.run(
      `INSERT INTO agent_invocations (session_ppid, agent_type, outcome, timestamp, session_id)
       VALUES ('1', NULL, 'success', '2026-01-02T00:00:00Z', 's'), ('1', '', 'success', '', 's')`
    );
    db.close();
    expect(await listed()).toEqual([['s', 1, '2026-01-02T00:00:00Z']]);
    expect((await getAnalytics(sandbox)).totalInvocations).toBe(1);
  });

  it('counts only calls: collect and both pages skip any other JSON', async () => {
    ledger(
      1,
      '{}',
      '[]',
      'null',
      '"text"',
      '{"session_id":"s","timestamp":"2026-01-02T00:00:00Z"}'
    );
    expect(await reader.getSessionSummaries()).toEqual(NONE);
    expect((await getAnalytics(sandbox)).totalInvocations).toBe(0);
    runMigrations(dbPath());
    expect((await collect({ dbPath: dbPath(), ppid: '1' })).records).toBe(0);
  });

  it('leaves an unknown start unknown, and lists such sessions last', async () => {
    seedDb([
      ['a', 'success', 'sonnet', '', 'db-empty'],
      ['a', 'success', 'sonnet', '', 'db-mixed'],
      ['a', 'success', 'sonnet', '2026-01-03T00:00:00Z', 'db-mixed'],
    ]);
    ledger(1, call('live-bad', 'yesterday'), call('live-old', '2020-01-01T00:00:00Z'));
    writeEvaluation('e1', 'only-evaluated', 5, '2026-01-08T00:00:00Z');
    expect(await listed()).toEqual([
      ['db-mixed', 2, '2026-01-03T00:00:00Z'],
      ['live-old', 1, '2020-01-01T00:00:00Z'],
      ['db-empty', 1, null],
      ['live-bad', 1, null],
      ['only-evaluated', 0, null],
    ]);
  });

  for (const source of ['database', 'ledger'] as const) {
    it(`takes the earliest point in time as the start, not the first text (${source})`, async () => {
      const rows: Array<[string, string]> = [
        ['fraction', '2026-01-02T10:30:00.987Z'],
        ['fraction', '2026-01-02T10:30:00Z'],
        ['zone', '2026-01-02T10:30:00Z'],
        ['zone', '2026-01-02T19:00:00+09:00'],
        ['impossible', '2026-02-31T00:00:00Z'],
        ['impossible', '2026-03-01T00:00:00Z'],
        ['not-a-time', 'now'],
      ];
      if (source === 'ledger') ledger(1, ...rows.map(([session, time]) => call(session, time)));
      else seedDb(rows.map(([session, time]) => ['a', 'success', 'sonnet', time, session]));
      expect(await listed()).toEqual([
        ['impossible', 2, '2026-03-01T00:00:00Z'],
        ['fraction', 2, '2026-01-02T10:30:00Z'],
        ['zone', 2, '2026-01-02T10:00:00Z'],
        ['not-a-time', 1, null],
      ]);
    });
  }

  describe('the periods of the dashboard, in local time', () => {
    afterEach(() => setSystemTime());

    /** The periods of one session that started then, on a day in local time. */
    const periodsAt = async (now: Date, start: Date) => {
      setSystemTime(now);
      ledger(1, call('s', start.toISOString()));
      const { today, thisWeek, thisMonth } = (await getAnalytics(sandbox)).sessions;
      return [today, thisWeek, thisMonth].join('');
    };
    const thursday = new Date(2026, 11, 31, 15, 30); // The week starts on Monday, 28 December.
    const monday = new Date(2026, 11, 28, 0, 0);
    const sunday = new Date(2027, 0, 3, 23, 59, 59);
    const day = (month: number, date: number, ...time: number[]) =>
      new Date(2026, month - 1, date, ...(time as [number]));

    it.each([
      ['now', thursday, thursday, '111'],
      ['start of today', thursday, day(12, 31, 0), '111'],
      ['end of yesterday', thursday, day(12, 30, 23, 59, 59), '011'],
      ['start of the week', thursday, monday, '011'],
      ['end of last week', thursday, day(12, 27, 23, 59, 59), '001'],
      ['same weekday of last week', thursday, day(12, 24, 12), '001'],
      ['start of the month', thursday, day(12, 1, 0), '001'],
      ['end of last month', thursday, day(11, 30, 23, 59, 59), '000'],
      ['later today', thursday, day(12, 31, 15, 30, 1), '000'],
      ['tomorrow', thursday, day(12, 32, 0), '000'],
      ['35 days later', thursday, day(12, 66), '000'],
      ['on Monday: the day before', monday, day(12, 27, 23, 59, 59), '001'],
      ['on Sunday: the Monday before, last month', sunday, monday, '010'],
      ['on Sunday: the same day', sunday, new Date(2027, 0, 3), '111'],
    ])('%s', async (_, now, start, periods) => {
      expect(await periodsAt(now, start)).toBe(periods);
    });
  });

  it('the dashboard shows the sessions and calls that the list shows', async () => {
    const noon = new Date(2026, 11, 31, 12);
    setSystemTime(new Date(noon.getTime() + 60_000));
    try {
      const at = (days: number, seconds = 0) =>
        new Date(noon.getTime() - days * 86_400_000 + seconds * 1000)
          .toISOString()
          .replace('.000Z', 'Z');
      ledger(1, call('A', at(0)), call('B', at(0)), call('B', at(0)), call('A', ''));
      ledger(
        2,
        call('A', at(0, 5)),
        call('week', at(3)),
        call('old', at(400)),
        call('no-time', '?')
      );
      const list = await reader.getSessionSummaries();
      const dashboard = await getAnalytics(sandbox);
      expect(list.sessions.map((s) => [s.sessionId, s.agentCount])).toEqual([
        ['A', 3],
        ['B', 1],
        ['week', 1],
        ['old', 1],
        ['no-time', 1],
      ]);
      expect(dashboard.totalInvocations).toBe(7);
      expect(dashboard.agentInvocations).toMatchObject([
        { agentType: 'a', count: 7, lastUsed: at(0, 5) },
      ]);
      expect(dashboard.sessions).toEqual({ today: 2, thisWeek: 3, thisMonth: 3 });
    } finally {
      setSystemTime();
    }
  });

  describe('the dashboard takes its numbers from the same reader', () => {
    const now = new Date();
    const early = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 1).toISOString();

    it('keeps "This Month" when the ledger file is gone after collect', async () => {
      ledger(
        1,
        call('A', early, { skill: 'x' }),
        call('A', early, { outcome: 'failure', agent_type: 'b' }),
        call('B', now.toISOString())
      );
      const live = await getAnalytics(sandbox);
      expect(live).toMatchObject({
        totalInvocations: 3,
        successRate: 2 / 3,
        databaseProblem: null,
      });
      expect(live.sessions.thisMonth).toBe(2);
      runMigrations(dbPath());
      await collect({ dbPath: dbPath(), ppid: '1' });
      expect(await getAnalytics(sandbox)).toEqual(live);
      rmSync(join(stateDir, '.claude-task-outcomes-1'));
      expect(await getAnalytics(sandbox)).toEqual(live);
    });

    it('lists named agents with their latest use, and counts the calls of all', async () => {
      seedDb([
        ['a', 'success', 'sonnet', '2026-01-02T00:00:00Z', 's'],
        ['a', 'failure', 'sonnet', '2026-01-03T00:00:00Z', 's'],
        ['a', 'success', 'sonnet', '2026-01-01T00:00:00Z', 's'],
        ['unknown', 'success', 'sonnet', '2026-01-04T00:00:00Z', 's'],
      ]);
      expect(await getAnalytics(sandbox)).toMatchObject({
        totalInvocations: 4,
        successRate: 0.75,
        agentInvocations: [
          { agentType: 'a', count: 3, successRate: 2 / 3, lastUsed: '2026-01-03T00:00:00Z' },
        ],
      });
      expect((await getAnalytics(sandbox)).agentInvocations).toHaveLength(1);
    });

    it('does not fall back to MEMORY.md while the database has calls', async () => {
      const memory = join(sandbox, '.claude', 'agent-memory-local', 'sys-memory-keeper');
      mkdirSync(memory, { recursive: true });
      writeFileSync(join(memory, 'MEMORY.md'), '## Metrics\n| qa | 4 | 75% | m | 2026-01-02 |\n');
      expect((await getAnalytics(sandbox)).totalInvocations).toBe(4);
      seedDb([['a', 'success', 'sonnet', early, 'db']]);
      expect((await getAnalytics(sandbox)).agentInvocations.map((a) => a.agentType)).toEqual(['a']);
      rmSync(join(sandbox, '.claude'), { recursive: true });
    });

    const problems: Array<[string, 'unreadable' | 'no-sqlite', () => () => void]> = [
      ['damaged', 'unreadable', () => (writeFileSync(dbPath(), 'this is not sqlite'), () => {})],
      [
        'locked',
        'unreadable',
        () => {
          const writer = new Database(dbPath());
          writer.run('BEGIN EXCLUSIVE');
          return () => writer.close();
        },
      ],
      [
        'of a version without session_id',
        'unreadable',
        () => {
          const db = new Database(dbPath());
          db.run('ALTER TABLE agent_invocations DROP COLUMN session_id');
          db.close();
          return () => {};
        },
      ],
      [
        'in a runtime without node:sqlite',
        'no-sqlite',
        () => {
          const builtin = spyOn(process, 'getBuiltinModule').mockReturnValue(undefined as never);
          return () => builtin.mockRestore();
        },
      ],
    ];
    for (const [state, databaseProblem, arrange] of problems) {
      it(`shows the numbers of the ledger and the cause for a database ${state}`, async () => {
        ledger(1, call('live', early));
        const live = await getAnalytics(sandbox);
        expect(live.databaseProblem).toBeNull();
        seedDb([['a', 'success', 'sonnet', early, 'db']]);
        const db = new Database(dbPath());
        db.run('PRAGMA journal_mode = DELETE'); // With a write-ahead log a writer blocks no reader.
        db.close();
        expect((await getAnalytics(sandbox)).totalInvocations).toBe(2);
        const undo = arrange();
        try {
          expect(await getAnalytics(sandbox)).toEqual({ ...live, databaseProblem });
          expect(await reader.getSessionSummaries()).toMatchObject({ databaseProblem });
        } finally {
          undo();
        }
      });
    }
  });

  it('sorts newest first and keeps only the latest 20 sessions', async () => {
    const lines: string[] = [];
    for (let i = 1; i <= 25; i++) {
      const day = String(i).padStart(2, '0');
      lines.push(outcome(`s${day}`, 'a', `2026-02-${day}T00:00:00Z`));
    }
    writeFileSync(join(stateDir, '.claude-task-outcomes-100'), `${lines.join('\n')}\n`);
    const { sessions: summaries, totalSessions } = await reader.getSessionSummaries();
    expect(totalSessions).toBe(25);
    expect(summaries).toHaveLength(20);
    expect(summaries[0]?.sessionId).toBe('s25');
    expect(summaries[19]?.sessionId).toBe('s06');
  });
});
