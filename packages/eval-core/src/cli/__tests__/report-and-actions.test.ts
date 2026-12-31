/**
 * The commands behind omcustom-improve-report and omcustom-auto-improve (#2148: F7, F8).
 *
 * Every case runs the real CLI in its own process, with a temporary HOME and a `gh` that returns
 * no issues, and reads the whole stdout.
 */
import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runMigrations } from '../../db/migrate.js';
import { changeDb } from '../write-db.js';

const CLI = resolve(import.meta.dir, '../index.ts');

let home: string;
let dbDir: string;
let dbPath: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'eval-core-cli-'));
  dbDir = join(home, '.omcustom');
  dbPath = join(dbDir, 'eval.db');
  mkdirSync(join(home, 'bin'));
  writeFileSync(join(home, 'bin', 'gh'), '#!/bin/sh\necho "[]"\n', { mode: 0o755 });
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}

const run = (...args: string[]): Result => runWith({}, ...args);

function runWith(env: Record<string, string>, ...args: string[]): Result {
  const r = spawnSync(process.execPath, ['run', CLI, ...args], {
    encoding: 'utf8',
    cwd: home,
    env: { ...process.env, HOME: home, PATH: `${join(home, 'bin')}:${process.env.PATH}`, ...env },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Two sessions and two agents that failed 3 of 5 times: one suggestion for each agent. */
function seed(): void {
  runMigrations(dbPath);
  const db = new Database(dbPath);
  for (const id of ['s1', 's2']) {
    db.run('INSERT INTO sessions (session_id, started_at) VALUES (?, ?)', [id, '2026-12-01']);
  }
  for (const agent of ['lang-golang-expert', 'lang-rust-expert']) {
    for (let i = 0; i < 5; i++) {
      db.run(
        `INSERT INTO agent_invocations (session_ppid, session_id, timestamp, agent_type, model, outcome)
         VALUES ('1', 's1', '2026-12-01T00:00:00Z', ?, 'sonnet', ?)`,
        [agent, i < 3 ? 'failure' : 'success']
      );
    }
  }
  db.close();
}

/** Name, size, modification time and content of every file next to the database. */
const snapshot = (): string[] =>
  readdirSync(dbDir)
    .sort()
    .map((name) => {
      const file = join(dbDir, name);
      return `${name} ${statSync(file).mtimeMs} ${readFileSync(file).toString('base64')}`;
    });

/** On Linux the last connection removes the log files, on macOS they stay: test without them. */
function removeLogFiles(): void {
  for (const suffix of ['-wal', '-shm']) rmSync(dbPath + suffix, { force: true });
}

describe('analyze without --save is read-only (F8)', () => {
  for (const format of ['json', 'markdown', 'table']) {
    it(`creates nothing when there is no database (${format})`, () => {
      const r = run('analyze', '--format', format);
      expect(r.status).toBe(0);
      expect(r.stderr).toContain('No evaluation database at');
      expect(existsSync(dbDir)).toBe(false);
      if (format === 'json') {
        expect(JSON.parse(r.stdout)).toMatchObject({ suggestions: [], totalSessions: 0 });
      } else {
        expect(r.stdout).toContain('Sessions recorded: 0');
      }
    });

    it(`changes no byte and adds no file beside the database (${format})`, () => {
      seed();
      removeLogFiles();
      const before = snapshot();
      const r = run('analyze', '--format', format);
      expect(r.status).toBe(0);
      expect(r.stdout).toContain('lang-golang-expert');
      expect(r.stdout).toMatch(/Sessions recorded: 2|"totalSessions": 2/);
      expect(snapshot()).toEqual(before);
    });
  }

  it('reads a database of an older version without migrating it', () => {
    seed();
    const db = new Database(dbPath);
    db.run('DROP TABLE improvement_actions');
    db.run('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    removeLogFiles();
    const before = snapshot();
    const r = run('analyze', '--format', 'json');
    expect(JSON.parse(r.stdout).totalSessions).toBe(2);
    expect(snapshot()).toEqual(before);
  });

  it('sees sessions that are still in the write-ahead log of an open connection', () => {
    seed();
    const writer = new Database(dbPath);
    try {
      writer.run('PRAGMA wal_checkpoint(TRUNCATE)');
      writer.run("INSERT INTO sessions (session_id, started_at) VALUES ('s3', '2026-12-02')");
      expect(statSync(`${dbPath}-wal`).size).toBeGreaterThan(0);
      const main = readFileSync(dbPath);
      expect(JSON.parse(run('analyze', '--format', 'json').stdout).totalSessions).toBe(3);
      expect(readFileSync(dbPath).equals(main)).toBe(true);
    } finally {
      writer.close();
    }
  });

  it('creates no -shm beside a database that has only its write-ahead log (A-22)', () => {
    seed();
    const writer = new Database(dbPath);
    const copyDir = join(home, 'copy');
    mkdirSync(copyDir);
    try {
      writer.run('PRAGMA wal_checkpoint(TRUNCATE)');
      writer.run("INSERT INTO sessions (session_id, started_at) VALUES ('s3', '2026-12-02')");
      for (const suffix of ['', '-wal']) {
        copyFileSync(dbPath + suffix, join(copyDir, `eval.db${suffix}`));
      }
    } finally {
      writer.close();
    }
    for (const args of [['analyze'], ['list', 'sessions'], ['show', 's3'], ['actions', 'list']]) {
      const r = run(...args, '--db-path', join(copyDir, 'eval.db'), '--format', 'json');
      expect([args, r.status, r.stderr]).toEqual([args, 0, '']);
      if (args[0] !== 'actions') expect(r.stdout).toMatch(/"s3"|"totalSessions": 3/);
      expect(readdirSync(copyDir).sort()).toEqual(['eval.db', 'eval.db-wal']);
    }
  });

  it('finds the write-ahead log through a link to the database (RA-10)', () => {
    seed();
    const link = join(home, 'link.db');
    symlinkSync(dbPath, link);
    const writer = new Database(dbPath);
    try {
      writer.run('PRAGMA wal_checkpoint(TRUNCATE)');
      writer.run("INSERT INTO sessions (session_id, started_at) VALUES ('s3', '2026-12-02')");
      const r = run('list', 'sessions', '--format', 'json', '--db-path', link);
      expect(JSON.parse(r.stdout)).toHaveLength(3);
    } finally {
      writer.close();
    }
  });

  it('reads a write-protected database in a write-protected folder (A-22)', () => {
    seed();
    removeLogFiles();
    chmodSync(dbPath, 0o444);
    chmodSync(dbDir, 0o555);
    try {
      const r = run('list', 'sessions', '--format', 'json');
      expect([r.status, r.stderr]).toEqual([0, '']);
      expect(JSON.parse(r.stdout)).toHaveLength(2);
    } finally {
      chmodSync(dbDir, 0o755);
    }
  });

  it('leaves no copy in the temporary folder', () => {
    seed();
    const tmp = join(home, 'tmp');
    mkdirSync(tmp);
    expect(runWith({ TMPDIR: tmp }, 'analyze', '--format', 'json').status).toBe(0);
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('treats an empty file as an empty database', () => {
    mkdirSync(dbDir);
    writeFileSync(dbPath, '');
    expect(JSON.parse(run('analyze', '--format', 'json').stdout).totalSessions).toBe(0);
    expect(statSync(dbPath).size).toBe(0);
  });
});

describe('list and show are read-only', () => {
  it('keeps the offset and fraction even when the UTC day differs', () => {
    seed();
    const when = '2026-12-01T01:02:03.123+09:00';
    const db = new Database(dbPath);
    db.run("INSERT INTO projects (name, cwd, last_seen_at) VALUES ('demo', '/demo', ?)", [when]);
    db.run("UPDATE sessions SET started_at = ? WHERE session_id = 's1'", [when]);
    db.run('UPDATE agent_invocations SET timestamp = ?', [when]);
    db.close();

    expect(run('list', 'projects').stdout).toContain(when);
    expect(run('list', 'sessions').stdout).toContain(when);
    expect(run('show', 's1').stdout).toContain(`[${when}]`);
  });

  /** Arguments, exit code without a database, and a text of the output for the seeded one. */
  const CASES: Array<[string[], number, string]> = [
    [['list', 'sessions'], 0, 's1'],
    [['list', 'sessions', '--format', 'json'], 0, '"sessionId": "s1"'],
    [['list', 'projects'], 0, 'demo'],
    [['list', 'projects', '--format', 'json'], 0, '"name": "demo"'],
    [['show', 's1'], 1, 'lang-rust-expert'],
    [['show', 's1', '--format', 'json'], 1, '"agentType": "lang-rust-expert"'],
  ];

  for (const [args, missingStatus, text] of CASES) {
    const json = args.includes('json');

    it(`${args.join(' ')} creates nothing when there is no database`, () => {
      const r = run(...args);
      expect(r.status).toBe(missingStatus);
      expect(r.stderr).toContain('No evaluation database at');
      if (args[0] === 'show') expect(r.stdout).toBe('');
      else if (json) expect(JSON.parse(r.stdout)).toEqual([]);
      expect(existsSync(dbDir)).toBe(false);
    });

    it(`${args.join(' ')} changes no byte and adds no file beside the database`, () => {
      seed();
      // An older version: these commands must not migrate the file.
      const db = new Database(dbPath);
      db.run(
        "INSERT INTO projects (name, cwd, last_seen_at) VALUES ('demo', '/demo', '2026-12-01')"
      );
      db.run('DROP TABLE improvement_actions');
      db.run('PRAGMA wal_checkpoint(TRUNCATE)');
      db.close();
      removeLogFiles();
      const before = snapshot();
      const r = run(...args);
      expect([r.status, r.stderr]).toEqual([0, '']);
      expect(r.stdout).toContain(text);
      if (json) JSON.parse(r.stdout);
      expect(snapshot()).toEqual(before);
    });
  }
});

describe('analyze --save and the status commands (F7)', () => {
  const save = (): Array<{ id: number; targetName: string; status: string }> => {
    seed();
    const r = run('analyze', '--format', 'json', '--save');
    expect(r.status).toBe(0);
    expect(r.stderr).toContain('Saved');
    expect(JSON.parse(r.stdout).suggestions.length).toBeGreaterThan(0);
    return list('proposed');
  };
  const list = (status: string): Array<{ id: number; targetName: string; status: string }> =>
    JSON.parse(run('actions', 'list', '--status', status, '--format', 'json').stdout);

  it('prints only the JSON document on stdout and saves the suggestions', () => {
    const actions = save();
    expect(actions.map((a) => [a.targetName, a.status]).sort()).toEqual([
      ['lang-golang-expert', 'proposed'],
      ['lang-rust-expert', 'proposed'],
    ]);
  });

  it('takes an action from proposed to approved to applied', () => {
    const [first, second] = save().map((a) => String(a.id));
    expect(run('actions', 'set-status', 'approved', first, second).stdout).toBe(
      `approved: #${first}, #${second}\n`
    );
    expect(list('approved')).toHaveLength(2);
    expect(run('actions', 'set-status', 'applied', first).status).toBe(0);
    expect(run('actions', 'set-status', 'rejected', second).status).toBe(0);
    expect(list('approved')).toEqual([]);
    const db = new Database(dbPath);
    expect(
      db.query('SELECT status, applied_at IS NOT NULL AS dated FROM improvement_actions').all()
    ).toEqual([
      { status: 'applied', dated: 1 },
      { status: 'rejected', dated: 0 },
    ]);
    db.close();
  });

  it('changes nothing when one of the ids cannot change', () => {
    const [first] = save().map((a) => String(a.id));
    const before = list('proposed');
    for (const args of [
      ['approved', first, '999'],
      ['applied', first],
      ['approved', first, 'x'],
      ['done', first],
    ]) {
      const r = run('actions', 'set-status', ...args);
      expect([args, r.status, r.stdout]).toEqual([args, 1, '']);
      expect(r.stderr).toStartWith('Error: ');
    }
    expect(list('proposed')).toEqual(before);
  });

  it('does not touch the file when the change fails (A-23)', () => {
    mkdirSync(dbDir);
    writeFileSync(dbPath, '');
    const r = run('actions', 'set-status', 'approved', '123');
    expect([r.status, r.stdout]).toEqual([1, '']);
    expect(r.stderr).toContain('Nothing changed');
    expect([readdirSync(dbDir), statSync(dbPath).size]).toEqual([['eval.db'], 0]);
  });

  it('a refused change also takes back the migration (A-23)', () => {
    seed();
    const db = new Database(dbPath);
    db.run('DROP TABLE eval_baselines');
    db.run(
      "INSERT INTO improvement_actions (feedback_source, target_type, target_name, action_type, description, confidence) VALUES ('auto_analysis', 'skill', 'demo', 'revise', 'x', 'low')"
    );
    db.close();
    const state = (): unknown[] => {
      const check = new Database(dbPath);
      const rows = check
        .query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all();
      const actions = check.query('SELECT id, status FROM improvement_actions').all();
      check.close();
      return [rows, actions];
    };
    const before = state();
    const change = (fail: boolean): void =>
      changeDb(dbPath, (open) => {
        open.$client.run("UPDATE improvement_actions SET status = 'approved'");
        if (fail) throw new Error('refused');
      });
    expect(() => change(true)).toThrow('refused');
    expect(state()).toEqual(before);
    change(false);
    expect(state()).not.toEqual(before);
  });

  it('gives a saved action the key of its suggestion, and another source another key (RA-11)', () => {
    seed();
    const { suggestions } = JSON.parse(run('analyze', '--format', 'json').stdout);
    run('actions', 'approve', suggestions[0].key);
    const db = new Database(dbPath);
    const add = (description: string, evidence: string | null): void => {
      db.run(
        "INSERT INTO improvement_actions (feedback_source, target_type, target_name, action_type, description, confidence, status, evidence) VALUES ('auto_analysis', 'skill', 'demo', 'revise', ?, 'low', 'approved', ?)",
        [description, evidence]
      );
    };
    add('User feedback (issue #18): "a"', '{"metric":"user_feedback"}');
    add('User feedback (issue #19): "b"', '{"metric":"user_feedback"}');
    add('Skill "demo" has 10% success rate', '{"metric":"success_rate"}');
    add('no evidence', null);
    db.close();
    const keys = JSON.parse(
      run('actions', 'list', '--status', 'approved', '--format', 'json').stdout
    ).map((a: { key: string }) => a.key);
    expect(keys[0]).toBe(suggestions[0].key);
    expect(new Set(keys).size).toBe(5);
  });

  it('approve saves only the chosen suggestions, as approved (A-25)', () => {
    seed();
    removeLogFiles();
    const before = snapshot();
    const { suggestions } = JSON.parse(run('analyze', '--format', 'json').stdout);
    const [first, second] = suggestions.map((s: { key: string }) => s.key);
    expect(first).toMatch(/^[0-9a-f]{12}$/);
    expect(first).not.toBe(second);

    const failed = run('actions', 'approve', first, 'nokey');
    expect([failed.status, failed.stdout]).toEqual([1, '']);
    expect(failed.stderr).toContain('nokey');
    expect(snapshot()).toEqual(before);

    const saved = JSON.parse(run('actions', 'approve', second).stdout);
    expect(saved).toEqual([{ id: expect.any(Number), key: second }]);
    expect(list('proposed')).toEqual([]);
    expect(list('approved')).toMatchObject([
      { id: saved[0].id, targetName: suggestions[1].target, status: 'approved' },
    ]);
  });

  it('keeps the key of a suggestion when its numbers change', () => {
    seed();
    const keys = (): string[] =>
      JSON.parse(run('analyze', '--format', 'json').stdout)
        .suggestions.map((s: { key: string }) => s.key)
        .sort();
    const before = keys();
    const db = new Database(dbPath);
    db.run(
      "INSERT INTO agent_invocations (session_ppid, timestamp, agent_type, model, outcome) VALUES ('1', '2026-12-02', 'lang-rust-expert', 'sonnet', 'failure')"
    );
    db.close();
    expect(keys()).toEqual(before);
  });

  it('creates no database', () => {
    expect(list('proposed')).toEqual([]);
    expect(run('actions', 'list').stdout).toBe('No proposed improvement actions.\n');
    expect(run('actions', 'set-status', 'approved', '1').status).toBe(1);
    expect(existsSync(dbDir)).toBe(false);
  });
});

describe('list sessions', () => {
  const add = (ids: string[]): void => {
    runMigrations(dbPath);
    const db = new Database(dbPath);
    for (const [i, id] of ids.entries()) {
      db.run('INSERT INTO sessions (session_id, started_at) VALUES (?, ?)', [
        id,
        `2026-12-01T00:00:${String(i).padStart(2, '0')}Z`,
      ]);
    }
    db.close();
  };

  it('says how many sessions there are when it shows only the newest', () => {
    add(Array.from({ length: 23 }, (_, i) => `id-${i}`));
    expect(run('list', 'sessions').stdout).toContain('Recent Sessions (newest 20 of 23)');
    const all = run('list', 'sessions', '--limit', '50');
    expect(all.stdout).toContain('Recent Sessions (newest 23 of 23)');
    const json = run('list', 'sessions', '--format', 'json');
    expect(JSON.parse(json.stdout)).toHaveLength(20);
    expect(json.stderr).toBe('Newest 20 of 23 sessions. Use --limit for more.\n');
  });

  it('marks an ID that is cut, and only that', () => {
    add(['0a1b2c3d-0000-4000-8000-000000000001', '12345678901234567890']);
    const { stdout } = run('list', 'sessions');
    expect(stdout).toContain('0a1b2c3d-0000-4000-…  -');
    expect(stdout).toContain('12345678901234567890  -');
  });
});

describe('arguments', () => {
  it('accepts the last day of February in a leap year only (RA-12)', () => {
    expect(run('analyze', '--since', '2028-02-29').status).toBe(0);
  });

  it('show prefers the exact ID and refuses an ambiguous prefix (A-46)', () => {
    runMigrations(dbPath);
    const db = new Database(dbPath);
    for (const id of ['s12', 's1', 'x1']) {
      db.run('INSERT INTO sessions (session_id, started_at) VALUES (?, ?)', [id, '2026-12-01']);
    }
    db.close();
    const shown = (id: string): string =>
      JSON.parse(run('show', id, '--format', 'json').stdout).session.sessionId;
    expect([shown('s1'), shown('s12'), shown('x')]).toEqual(['s1', 's12', 'x1']);
    const r = run('show', 's');
    expect([r.status, r.stdout]).toEqual([1, '']);
    expect(r.stderr).toBe('2 sessions start with s. Give a longer ID:\ns12\ns1\n');
  });

  const WRONG = [
    ['list', 'sessions', '--limit', 'x'],
    ['list', 'sessions', '--limit', '0'],
    ['list', 'sessions', '--format', 'bad'],
    ['list', 'projects', '--format', 'bad'],
    ['show', 's1', '--format', 'bad'],
    ['analyze', '--min-sessions', '5junk'],
    ['analyze', '--format', 'bad'],
    ['analyze', '--since', 'yesterday'],
    ['analyze', '--since', '2026-12-01T24:00:00Z'],
    ['analyze', '--since', '2026-13-01'],
    ['analyze', '--since', '2026-02-31'],
    ['analyze', '--since', '2026-11-31T10:00:00Z'],
    ['analyze', '--since', '2026-02-29'],
  ];
  for (const args of WRONG) {
    it(`${args.join(' ')} is refused before the database is opened (A-47)`, () => {
      const r = run(...args, '--db-path', join(home, 'missing.db'));
      expect([r.status, r.stdout]).toEqual([1, '']);
      expect(r.stderr).toStartWith("error: option '--");
      expect(r.stderr).not.toContain('No evaluation database');
    });
  }
});
