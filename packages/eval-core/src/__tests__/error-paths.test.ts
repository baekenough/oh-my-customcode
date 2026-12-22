/**
 * Error paths of the eval-core database and native-memory scanner (#2115).
 *
 * Bun 1.4.5 reports never-executed catch bodies that 1.4.2 counted as hit; these tests run them.
 * Everything stays inside an mkdtemp directory or an in-memory database.
 */

import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanNativeMemory } from '../adapters/native-memory.js';
import { createDb } from '../db/client.js';
import { runMigrations, runMigrationsOnDb } from '../db/migrate.js';

// chmod does not restrict root, so the unreadable-path cases cannot be built as root.
const isRoot = process.getuid?.() === 0;

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'eval-core-errors-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('opening a file that is not a database', () => {
  async function corrupt(): Promise<string> {
    const path = join(dir, 'corrupt.db');
    await writeFile(path, 'this is not a sqlite database, '.repeat(20));
    return path;
  }

  it('createDb closes the handle and rethrows', async () => {
    const path = await corrupt();
    const close = spyOn(Database.prototype, 'close');
    try {
      expect(() => createDb(path)).toThrow('not a database');
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      close.mockRestore();
    }
  });

  it('runMigrations closes the handle and rethrows', async () => {
    const path = await corrupt();
    const close = spyOn(Database.prototype, 'close');
    try {
      expect(() => runMigrations(path)).toThrow('not a database');
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      close.mockRestore();
    }
  });
});

describe('runMigrationsOnDb: unexpected errors from the idempotent migrations', () => {
  function failingOn(prefix: string): Database {
    const db = new Database(':memory:');
    const run = db.run.bind(db);
    db.run = ((sql: string) => {
      if (sql.startsWith(prefix)) throw new Error('disk I/O error');
      return run(sql);
    }) as typeof db.run;
    return db;
  }

  for (const prefix of [
    'ALTER TABLE sessions',
    'ALTER TABLE improvement_actions',
    'CREATE INDEX IF NOT EXISTS idx_sessions_project_id',
  ]) {
    it(`rethrows a failure of "${prefix}"`, () => {
      const db = failingOn(prefix);
      expect(() => runMigrationsOnDb(db)).toThrow('disk I/O error');
      db.close();
    });
  }
});

describe('scanNativeMemory: entries it cannot read are skipped', () => {
  it('skips dangling links at the root and inside an agent directory', async () => {
    await mkdir(join(dir, 'agent'));
    await writeFile(join(dir, 'agent', 'topic.md'), 'kept');
    await symlink(join(dir, 'missing'), join(dir, 'gone.md'));
    await symlink(join(dir, 'missing'), join(dir, 'agent', 'gone.md'));

    const records = await scanNativeMemory([dir], { deviceId: 'd' });

    expect(records.map((r) => r.content)).toEqual(['kept']);
  });

  it.skipIf(isRoot)('skips an unreadable directory and an unreadable file', async () => {
    const locked = join(dir, 'locked');
    const secret = join(dir, 'agent', 'secret.md');
    await mkdir(locked);
    await mkdir(join(dir, 'agent'));
    await writeFile(secret, 'hidden');
    await writeFile(join(dir, 'agent', 'topic.md'), 'kept');
    await chmod(locked, 0o000);
    await chmod(secret, 0o000);
    try {
      const records = await scanNativeMemory([dir], { deviceId: 'd' });
      expect(records.map((r) => r.content)).toEqual(['kept']);
    } finally {
      await chmod(locked, 0o700);
    }
  });
});
