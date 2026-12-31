import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import type { EvalDb } from '../db/client.js';
import { runMigrationsOnDb } from '../db/migrate.js';
import * as schema from '../db/schema.js';

/** The database file and the two logs that can hold a part of its content. */
const SUFFIXES = ['', '-wal', '-journal'];
const ATTEMPTS = 20;

/**
 * Loads the database into memory, so that a report never creates, migrates or changes it, nor adds
 * a file beside it: even a read-only SQLite connection creates `-shm` for a database with a
 * write-ahead log. SQLite only opens a copy in a temporary directory, which is removed at once.
 * A missing file gives an empty database and a notice on stderr.
 */
export function openReadOnlyDb(dbPath: string): EvalDb {
  const dir = mkdtempSync(join(tmpdir(), 'eval-core-'));
  let content: Uint8Array;
  try {
    const copy = join(dir, 'copy.db');
    if (!copyDatabase(dbPath, copy)) {
      console.error(`No evaluation database at ${dbPath}: no session has been recorded yet.`);
    }
    const sqlite = new Database(copy);
    try {
      // The copy may come from an older version: add the tables and columns the queries expect.
      runMigrationsOnDb(sqlite);
      // Moves the write-ahead log into the file. An in-memory database cannot open WAL mode.
      sqlite.run('PRAGMA journal_mode = DELETE');
      content = sqlite.serialize();
    } finally {
      sqlite.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return drizzle(Database.deserialize(content), { schema });
}

/** Copies the file and its logs in one state. Returns false when there is no database. */
function copyDatabase(dbPath: string, to: string): boolean {
  // SQLite keeps the logs beside the real file, not beside a link to it.
  const from = realPath(dbPath);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const before = fingerprint(from);
    const contents = SUFFIXES.map((suffix) => readIfPresent(from + suffix));
    // Another session may have written while the files were read: then they do not fit together.
    if (fingerprint(from) === before) {
      if (contents[0] === null) return false;
      for (const [index, content] of contents.entries()) {
        if (content !== null) writeFileSync(to + SUFFIXES[index], content);
      }
      return true;
    }
    Bun.sleepSync(50);
  }
  throw new Error(`${from} is being written all the time. Try again later.`);
}

function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return file;
    throw err;
  }
}

function fingerprint(dbPath: string): string {
  return SUFFIXES.map((suffix) => {
    const stat = statSync(dbPath + suffix, { bigint: true, throwIfNoEntry: false });
    return stat ? `${stat.ino}:${stat.size}:${stat.mtimeNs}` : '-';
  }).join(' ');
}

function readIfPresent(file: string): Uint8Array | null {
  try {
    return readFileSync(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}
