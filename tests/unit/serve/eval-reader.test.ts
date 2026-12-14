/**
 * serve eval-reader.ts, exercised in-process (so coverage counts it) against a sandbox HOME.
 *
 * eval-reader.ts fixes its paths from HOME when the module is first loaded, and bun test shares
 * one module cache across test files. HOME/USERPROFILE therefore point into a mkdtemp sandbox
 * before the first (and only) import of the module in this file, and beforeAll throws, before any
 * test runs, if the loaded instance resolved anything outside the sandbox (for example because
 * another test file loaded it first under the real HOME). No other in-process test file may
 * import eval-reader.ts; the child-process tests in project-root-and-eval-db.test.ts cover the
 * default-path behaviour. Nothing reads or writes the real home, evaluation directory or
 * eval-core database.
 */

import { Database } from 'bun:sqlite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import {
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

type EvalReader = typeof import('../../../packages/serve/src/lib/server/eval-reader.js');

/** Load eval-reader with HOME/USERPROFILE pointing at `home` (the module reads them once, at load). */
async function loadReader(home: string): Promise<EvalReader> {
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  try {
    return await import('../../../packages/serve/src/lib/server/eval-reader.js');
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

let sandbox: string;
let home: string;
let stateDir: string;
let reader: EvalReader;
const savedState = {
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

function seedDb(rows: Array<[string, string, string, string, string | null]>): void {
  mkdirSync(join(home, '.omcustom'), { recursive: true });
  const db = new Database(dbPath(), { create: true });
  db.run(
    'CREATE TABLE agent_invocations (agent_type TEXT, outcome TEXT, model TEXT, timestamp TEXT, session_id TEXT)'
  );
  for (const row of rows) {
    db.run('INSERT INTO agent_invocations VALUES (?, ?, ?, ?, ?)', row);
  }
  db.close();
}

function outcome(sessionId: string | null, agentType: string, timestamp: string): string {
  const record: Record<string, string> = { agent_type: agentType, timestamp, outcome: 'success' };
  if (sessionId !== null) record.session_id = sessionId;
  return JSON.stringify(record);
}

beforeAll(async () => {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'omc-serve-eval-reader-')));
  home = join(sandbox, 'home');
  mkdirSync(home);
  stateDir = join(sandbox, 'state');
  mkdirSync(stateDir);
  reader = await loadReader(home);
  if (reader.resolveEvalCoreDbPath() !== dbPath()) {
    throw new Error(
      `eval-reader was loaded outside the sandbox (resolved ${reader.resolveEvalCoreDbPath()}, expected ${dbPath()}); refusing to run`
    );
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
    expect(reader.resolveEvalCoreDbPath()).toBe(dbPath());
    expect(reader.resolveEvalCoreDbPath('/h')).toBe('/h/.omcustom/eval.db');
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

describe('getSessionSummaries', () => {
  it('returns [] with no database, no state files and no evaluations', async () => {
    expect(await reader.getSessionSummaries()).toEqual([]);
  });

  it('reads sessions from the eval-core database at ~/.omcustom/eval.db', async () => {
    seedDb([
      ['a', 'success', 'sonnet', '2026-01-02T00:00:00Z', 'db-1'],
      ['b', 'success', 'opus', '2026-01-03T00:00:00Z', 'db-1'],
      ['c', 'failure', 'haiku', '2026-01-04T00:00:00Z', 'db-2'],
    ]);
    const summaries = await reader.getSessionSummaries();
    expect(summaries.map((s) => [s.sessionId, s.agentCount, s.startedAt])).toEqual([
      ['db-2', 1, '2026-01-04T00:00:00Z'],
      ['db-1', 2, '2026-01-02T00:00:00Z'],
    ]);
    expect(summaries.every((s) => s.avgScore === null && s.evaluationCount === 0)).toBe(true);
  });

  it('returns [] from the database side when the file is not a database', async () => {
    mkdirSync(join(home, '.omcustom'), { recursive: true });
    writeFileSync(dbPath(), 'this is not sqlite');
    expect(await reader.getSessionSummaries()).toEqual([]);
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
    const summaries = await reader.getSessionSummaries();
    expect(summaries.map((s) => [s.sessionId, s.agentCount]).sort()).toEqual([
      ['s1', 1],
      ['unknown', 1],
    ]);
  });

  it('deduplicates the same session, timestamp and agent across state file and database', async () => {
    seedDb([['a', 'success', 'sonnet', '2026-01-02T00:00:00Z', 's1']]);
    writeFileSync(
      join(stateDir, '.claude-task-outcomes-100'),
      `${outcome('s1', 'a', '2026-01-02T00:00:00Z')}\n${outcome('s1', 'b', '2026-01-02T00:00:00Z')}\n`
    );
    const [only] = await reader.getSessionSummaries();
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
    const summaries = await reader.getSessionSummaries();
    const s1 = summaries.find((s) => s.sessionId === 's1');
    expect(s1?.evaluationCount).toBe(3);
    expect(s1?.avgScore).toBe(3);
    expect(s1?.agentCount).toBe(1);
    const evalOnly = summaries.find((s) => s.sessionId === 'eval-only');
    expect(evalOnly?.agentCount).toBe(0);
    expect(evalOnly?.avgScore).toBe(5);
    expect(typeof evalOnly?.startedAt).toBe('string'); // no outcomes: falls back to "now"
  });

  it('sorts newest first and keeps only the latest 20 sessions', async () => {
    const lines: string[] = [];
    for (let i = 1; i <= 25; i++) {
      const day = String(i).padStart(2, '0');
      lines.push(outcome(`s${day}`, 'a', `2026-02-${day}T00:00:00Z`));
    }
    writeFileSync(join(stateDir, '.claude-task-outcomes-100'), `${lines.join('\n')}\n`);
    const summaries = await reader.getSessionSummaries();
    expect(summaries).toHaveLength(20);
    expect(summaries[0]?.sessionId).toBe('s25');
    expect(summaries[19]?.sessionId).toBe('s06');
  });
});
