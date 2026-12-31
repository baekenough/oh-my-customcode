/**
 * serve: project-root env override (OMCUSTOM_PROJECT_ROOT; the former OMX_PROJECT_ROOT is not
 * supported) and the eval-core database path (the file eval-core writes: ~/.omcustom/eval.db).
 *
 * Every case runs in a child process inside a mkdtemp sandbox (HOME, cwd and the databases live
 * there); data.ts caches its upward search per process, so a fresh process per case keeps cases
 * independent. Nothing touches the real home directory or the real databases.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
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
import { join, resolve } from 'node:path';

const SERVE_SERVER_DIR = resolve(import.meta.dir, '../../../packages/serve/src/lib/server');
const REPO_ROOT = resolve(import.meta.dir, '../../..');
const CHILD_TIMEOUT_MS = 8000;

let sandbox: string;
let repoRootEntries: string[];

beforeEach(() => {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'omc-serve-root-db-')));
  repoRootEntries = readdirSync(REPO_ROOT).sort();
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
  // A child-process argv slip (a value used as a file path) would drop files in the repo root.
  expect(readdirSync(REPO_ROOT).sort()).toEqual(repoRootEntries);
});

function runChild(script: string, cwd: string, env: Record<string, string>) {
  // Start from a clean slate for the variables under test; keep the rest (PATH etc.).
  const childEnv: Record<string, string | undefined> = { ...process.env };
  delete childEnv.OMCUSTOM_PROJECT_ROOT;
  delete childEnv.OMX_PROJECT_ROOT;
  Object.assign(childEnv, env);
  const result = spawnSync(process.execPath, ['-e', script, join(SERVE_SERVER_DIR, 'x')], {
    cwd,
    env: childEnv as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: CHILD_TIMEOUT_MS,
  });
  expect(result.signal).toBeNull();
  expect(result.status).toBe(0);
  return result.stdout.trim();
}

describe('getProjectRoot env precedence', () => {
  const script = `
    (async () => {
      const mod = await import(process.argv[1].replace(/x$/, 'data.ts'));
      console.log(await mod.getProjectRoot());
    })();
  `;
  let searchRoot: string;
  let cwd: string;
  let envRoot: string;

  beforeEach(() => {
    // searchRoot holds CLAUDE.md; cwd is a subdirectory of it, so the upward search finds searchRoot.
    searchRoot = join(sandbox, 'search-root');
    cwd = join(searchRoot, 'a', 'b');
    mkdirSync(cwd, { recursive: true });
    writeFileSync(join(searchRoot, 'CLAUDE.md'), '# fixture\n');
    envRoot = join(sandbox, 'env-root');
    mkdirSync(envRoot);
  });

  it('OMCUSTOM_PROJECT_ROOT set: used, ahead of the upward CLAUDE.md search', () => {
    expect(runChild(script, cwd, { OMCUSTOM_PROJECT_ROOT: envRoot })).toBe(envRoot);
  });

  it('OMX_PROJECT_ROOT set alone: ignored, falls back to the upward CLAUDE.md search', () => {
    expect(runChild(script, cwd, { OMX_PROJECT_ROOT: envRoot })).toBe(searchRoot);
  });

  it('both set: only the new name counts', () => {
    const former = join(sandbox, 'former-root');
    mkdirSync(former);
    expect(
      runChild(script, cwd, { OMCUSTOM_PROJECT_ROOT: envRoot, OMX_PROJECT_ROOT: former })
    ).toBe(envRoot);
  });

  it('empty OMCUSTOM_PROJECT_ROOT counts as unset', () => {
    expect(runChild(script, cwd, { OMCUSTOM_PROJECT_ROOT: '' })).toBe(searchRoot);
  });

  it('neither set: the upward search result', () => {
    expect(runChild(script, cwd, {})).toBe(searchRoot);
  });
});

describe('ledger page loads', () => {
  const script = `
    const { resolve } = require('node:path');
    const { readFileSync } = require('node:fs');
    const file = process.env.OMCUSTOM_TASK_OUTCOMES_FILE;
    const bytes = readFileSync(file);
    if (process.env.TEST_NO_SQLITE) process.getBuiltinModule = () => undefined;
    // Compile the pages as they are imported: server rendering without a build.
    const { compile } = await import(Bun.resolveSync('svelte/compiler', process.argv[1]));
    const { render } = await import(Bun.resolveSync('svelte/server', process.argv[1]));
    Bun.plugin({
      name: 'svelte-ssr',
      setup(build) {
        build.onLoad({ filter: /\\.svelte$/ }, ({ path }) => ({
          contents: compile(readFileSync(path, 'utf8'), { generate: 'server', filename: path }).js.code,
          loader: 'js',
        }));
      },
    });
    const pages = [];
    for (const route of ['', 'evaluations', 'evaluations/create']) {
      const dir = resolve(process.argv[1], '../../../routes', route);
      const { load } = await import(resolve(dir, '+page.server.ts'));
      const data = await load({ parent: async () => ({ root: process.cwd() }) });
      if (!readFileSync(file).equals(bytes)) throw new Error('Ledger changed');
      const { default: Page } = await import(resolve(dir, '+page.svelte'));
      const html = render(Page, { props: { data, form: null } }).body.replace(/<!--.*?-->/g, '');
      pages.push({
        data,
        notices: html.split('Only the newest 1 MiB of the ledger was read.').length - 1,
        listed: html.match(/newest \\d+ of \\d+/i)?.[0] ?? null,
        problem: html.match(/The evaluation database[^<]*/)?.[0].trim() ?? null,
        guess: html.includes('can be too low by one'),
        times: html.match(/Time unknown|\\d+:\\d+ [AP]M/g) ?? [],
        starts: html.match(/Start unknown|Jan \\d+/g) ?? [],
        counts: html.match(/\\d+\\+? invocations/g) ?? [],
      });
    }
    console.log(JSON.stringify(pages));
  `;

  function loadPages(bytes: Buffer, env: Record<string, string> = {}) {
    const file = join(sandbox, 'ledger');
    writeFileSync(file, bytes);
    const json = runChild(script, sandbox, {
      HOME: sandbox,
      USERPROFILE: sandbox,
      OMCUSTOM_STATE_DIR: sandbox,
      OMCUSTOM_TASK_OUTCOMES_FILE: file,
      ...env,
    });
    expect(readFileSync(file).equals(bytes)).toBe(true);
    return JSON.parse(json);
  }

  it('shows the notice on all three pages with null analytics and empty lists', () => {
    const [dashboard, list, create] = loadPages(Buffer.from('x'.repeat(1_048_577)));
    expect(dashboard).toMatchObject({ data: { analytics: null, partial: true }, notices: 1 });
    const none = {
      notices: 1,
      guess: false,
      times: [],
      listed: null,
      problem: null,
      starts: [],
      counts: [],
    };
    const empty = {
      sessions: [],
      totalSessions: 0,
      partial: true,
      databaseProblem: null,
      matchedByGuess: false,
    };
    expect(list).toEqual({ data: { evaluations: [], ...empty }, ...none });
    expect(create).toEqual({ data: empty, ...none });
  });

  it('says how many sessions the lists leave out', () => {
    const rows = Array.from({ length: 25 }, (_, i) =>
      JSON.stringify({
        session_id: `s${i}`,
        timestamp: `2026-01-${10 + i}`,
        agent_type: 'qa',
        model: 'm',
        outcome: 'success',
      })
    );
    const [, list, create] = loadPages(Buffer.from(rows.join('\n')));
    expect(list).toMatchObject({ listed: 'newest 8 of 25', problem: null, notices: 0 });
    expect(list.counts).toHaveLength(8);
    expect(create).toMatchObject({ listed: 'Newest 20 of 25', problem: null, notices: 0 });
    expect(create.counts).toHaveLength(20);
  });

  const unread =
    'The evaluation database (~/.omcustom/eval.db) could not be read. Earlier sessions are missing.';
  for (const [cause, env, problem] of [
    ['a damaged database', {}, unread],
    [
      'a runtime without node:sqlite',
      { TEST_NO_SQLITE: '1' },
      `${unread} Node 22.13 or later is needed.`,
    ],
  ] as const) {
    it(`names Node only when it is the cause: ${cause}`, () => {
      mkdirSync(join(sandbox, '.omcustom'));
      writeFileSync(join(sandbox, '.omcustom', 'eval.db'), 'this is not sqlite');
      const pages: Array<{ problem: string }> = loadPages(Buffer.from('{}'), env);
      expect(pages.map((page) => page.problem)).toEqual([problem, problem, problem]);
    });
  }

  it('says on all three pages that calls were matched by a guess', () => {
    const time = '2026-01-02T03:04:05Z';
    const call = {
      session_id: 's',
      timestamp: time,
      agent_type: 'a',
      model: 'm',
      outcome: 'success',
    };
    mkdirSync(join(sandbox, '.omcustom'));
    const seed = `
      const { Database } = require('bun:sqlite');
      const db = new Database('.omcustom/eval.db', { create: true });
      db.run('CREATE TABLE agent_invocations (session_ppid TEXT, agent_type TEXT, outcome TEXT, model TEXT, timestamp TEXT, session_id TEXT, pattern_used TEXT, skill_name TEXT, description TEXT, error_summary TEXT)');
      db.run("INSERT INTO agent_invocations (session_ppid, agent_type, outcome, model, timestamp, session_id) VALUES ('32', 'a', 'success', 'm', ?, 's')", [process.argv[2]]);
    `;
    const seeded = spawnSync(process.execPath, ['-e', seed, 'x', time], {
      cwd: sandbox,
      env: { PATH: process.env.PATH, HOME: sandbox },
    });
    expect(seeded.status).toBe(0);
    const guesses = (row: object) =>
      loadPages(Buffer.from(JSON.stringify(row))).map((page: { guess: boolean }) => page.guess);
    expect(guesses(call)).toEqual([true, true, true]);
    expect(guesses({ ...call, description: 'other' })).toEqual([false, false, false]);
  });

  it('shows the time that the evaluations are sorted by, or that it is unknown', () => {
    const dir = join(sandbox, '.omcustom', 'evaluations');
    mkdirSync(dir, { recursive: true });
    const times = ['2026-12-31T10:00:00', '2026-12-31T09:30:00Z', '2026-12-30T24:00:00Z'];
    for (const [id, evaluatedAt] of times.entries()) {
      writeFileSync(
        join(dir, `${id}.json`),
        JSON.stringify({
          id,
          sessionId: 's',
          score: 3,
          verdict: 'pass',
          tags: [],
          comment: '',
          evaluatedAt,
        })
      );
    }
    const [, list] = loadPages(Buffer.from(''), { TZ: 'Asia/Seoul', LC_ALL: 'en_US.UTF-8' });
    expect(list.times.map((time: string) => time.replace(/\s/g, ' '))).toEqual([
      '07:00 PM',
      '06:30 PM',
      'Time unknown',
    ]);
  });

  it('shows an unknown start as unknown, after the known ones', () => {
    const row = (session: string, timestamp: string) =>
      JSON.stringify({
        session_id: session,
        timestamp,
        agent_type: 'qa',
        model: 'm',
        outcome: 'success',
      });
    const rows = [row('a', ''), row('b', '2026-01-15T12:00:00Z')];
    const [, list] = loadPages(Buffer.from(rows.join('\n')), {
      LC_ALL: 'en_US.UTF-8',
      LANG: 'en_US.UTF-8',
    });
    expect(list.starts).toEqual(['Jan 15', 'Start unknown']);
    expect(list.data.sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual(['b', 'a']);
  });

  for (const partial of [false, true]) {
    it(`shows partial=${partial} and the invocation on all three pages`, () => {
      const row = JSON.stringify({
        session_id: 's',
        timestamp: '2026-01-01T00:00:00Z',
        agent_type: 'qa',
        model: 'm',
        outcome: 'success',
      });
      const prefix = partial ? `${'x'.repeat(1_048_576 - row.length)}\n` : '';
      const [dashboard, list, create] = loadPages(Buffer.from(prefix + row));
      const notices = partial ? 1 : 0;
      expect(dashboard).toMatchObject({
        data: { partial, analytics: { partial, totalInvocations: 1 } },
        notices,
      });
      for (const page of [list, create]) {
        expect(page).toMatchObject({
          data: { partial, sessions: [{ sessionId: 's', agentCount: 1, partial }] },
          notices,
          counts: [partial ? '1+ invocations' : '1 invocations'],
        });
      }
    });
  }
});

describe('eval-reader under Node, which runs the built server', () => {
  it('reads the database, or says that this Node cannot', async () => {
    const built = await Bun.build({
      entrypoints: [join(SERVE_SERVER_DIR, 'eval-reader.ts')],
      target: 'node',
      outdir: sandbox,
    });
    expect(built.success).toBe(true);
    mkdirSync(join(sandbox, '.omcustom'));
    const seed = `
      const { Database } = require('bun:sqlite');
      const db = new Database(process.env.HOME + '/.omcustom/eval.db', { create: true });
      db.run('PRAGMA journal_mode = WAL');
      db.run('CREATE TABLE agent_invocations (agent_type, outcome, model, timestamp, session_id, session_ppid, pattern_used, skill_name, description, error_summary)');
      db.run("INSERT INTO agent_invocations (agent_type, timestamp, session_id) VALUES ('a', '2026-01-02T00:00:00Z', 'db')");
      // Node returns a text only up to a NUL character, and what is before it is a time.
      db.run("INSERT INTO agent_invocations (agent_type, timestamp, session_id) VALUES ('a', ?, 'nul')", ['2026-01-02T00:00:00Z' + String.fromCharCode(0) + 'x']);
    `;
    const env = { HOME: sandbox, USERPROFILE: sandbox, OMCUSTOM_STATE_DIR: sandbox };
    runChild(seed, sandbox, env);
    const script = `
      import(process.argv[1]).then(async (mod) => {
        const { sessions, databaseProblem } = await mod.getSessionSummaries();
        // Node 22.13 and later have node:sqlite without a flag.
        const available = !!process.getBuiltinModule?.('node:sqlite');
        console.log(JSON.stringify({ available, databaseProblem, starts: sessions.map((s) => [s.sessionId, s.startedAt]) }));
      });
    `;
    const node = spawnSync('node', ['-e', script, join(sandbox, 'eval-reader.js')], {
      cwd: sandbox,
      env: { ...process.env, ...env, OMCUSTOM_TASK_OUTCOMES_FILE: '' },
      encoding: 'utf8',
      timeout: CHILD_TIMEOUT_MS,
    });
    const out = JSON.parse(node.stdout);
    expect(out).toEqual({
      available: out.available,
      databaseProblem: out.available ? null : 'no-sqlite',
      starts: out.available
        ? [
            ['db', '2026-01-02T00:00:00Z'],
            ['nul', null],
          ]
        : [],
    });
  });
});

describe('eval-reader eval-core database path', () => {
  const readerScript = `
    (async () => {
      const mod = await import(process.argv[1].replace(/x$/, 'eval-reader.ts'));
      const { sessions: rows } = await mod.getSessionSummaries();
      console.log(JSON.stringify(rows.map((r) => [r.sessionId, r.agentCount]).sort()));
    })();
  `;

  const seedScript = `
    const { Database } = require('bun:sqlite');
    const db = new Database(process.argv[1], { create: true });
    db.run('CREATE TABLE agent_invocations (agent_type TEXT, outcome TEXT, model TEXT, timestamp TEXT, session_id TEXT, session_ppid TEXT, pattern_used TEXT, skill_name TEXT, description TEXT, error_summary TEXT)');
    db.run("INSERT INTO agent_invocations (agent_type, outcome, model, timestamp, session_id) VALUES ('a', 'success', 'sonnet', '2026-01-02T03:04:05Z', ?)", [process.argv[2]]);
    db.close();
  `;

  function seed(dbPath: string, sessionId: string): void {
    mkdirSync(join(dbPath, '..'), { recursive: true });
    const result = spawnSync(process.execPath, ['-e', seedScript, dbPath, sessionId], {
      cwd: sandbox,
      encoding: 'utf8',
      timeout: CHILD_TIMEOUT_MS,
    });
    expect(result.status).toBe(0);
  }

  function summaries(home: string): Array<[string, number]> {
    const out = runChild(readerScript, sandbox, {
      HOME: home,
      USERPROFILE: home,
      OMCUSTOM_STATE_DIR: join(sandbox, 'empty-state'),
    });
    return JSON.parse(out) as Array<[string, number]>;
  }

  it('reads the database eval-core writes (~/.omcustom/eval.db)', () => {
    const home = join(sandbox, 'home');
    seed(join(home, '.omcustom', 'eval.db'), 'canonical-session');
    expect(summaries(home)).toEqual([['canonical-session', 1]]);
  });

  it('does not read the former ~/.config/oh-my-customcode/eval-core.sqlite', () => {
    const home = join(sandbox, 'home');
    seed(join(home, '.config', 'oh-my-customcode', 'eval-core.sqlite'), 'legacy-session');
    expect(summaries(home)).toEqual([]);
  });

  it('prefers the canonical database when both exist', () => {
    const home = join(sandbox, 'home');
    seed(join(home, '.omcustom', 'eval.db'), 'canonical-session');
    seed(join(home, '.config', 'oh-my-customcode', 'eval-core.sqlite'), 'legacy-session');
    expect(summaries(home)).toEqual([['canonical-session', 1]]);
  });
});
