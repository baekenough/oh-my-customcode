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
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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

describe('eval-reader eval-core database path', () => {
  const readerScript = `
    (async () => {
      const mod = await import(process.argv[1].replace(/x$/, 'eval-reader.ts'));
      const rows = await mod.getSessionSummaries();
      console.log(JSON.stringify(rows.map((r) => [r.sessionId, r.agentCount]).sort()));
    })();
  `;

  const seedScript = `
    const { Database } = require('bun:sqlite');
    const db = new Database(process.argv[1], { create: true });
    db.run('CREATE TABLE agent_invocations (agent_type TEXT, outcome TEXT, model TEXT, timestamp TEXT, session_id TEXT)');
    db.run("INSERT INTO agent_invocations VALUES ('a', 'success', 'sonnet', '2026-01-02T03:04:05Z', ?)", [process.argv[2]]);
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
