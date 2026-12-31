/**
 * The tables are written down twice: as SQL in migrate.ts, which makes them, and in schema.ts, which
 * every query is built from. A difference only shows when a user runs the query ("no such column").
 */
import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import { getTableName, is } from 'drizzle-orm';
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import { runMigrationsOnDb } from '../db/migrate.js';
import * as schema from '../db/schema.js';

interface Column {
  name: string;
  type: string;
  required: boolean;
  unique: boolean;
}

interface Shape {
  columns: Column[];
  /** `column > table.column` */
  references: string[];
}

const byName = (a: Column, b: Column): number => a.name.localeCompare(b.name);

function expectedShape(table: SQLiteTable): Shape {
  const { columns, foreignKeys } = getTableConfig(table);
  return {
    columns: columns
      .map((column) => ({
        name: column.name,
        type: column.getSQLType().toUpperCase(),
        required: column.notNull || column.primary,
        unique: column.isUnique,
      }))
      .sort(byName),
    references: foreignKeys
      .map((key) => {
        const { columns: from, foreignTable, foreignColumns: to } = key.reference();
        return `${from[0].name} > ${getTableName(foreignTable)}.${to[0].name}`;
      })
      .sort(),
  };
}

function actualShape(db: Database, table: string): Shape {
  const unique = db
    .query<{ name: string }, []>(
      `SELECT i.name FROM pragma_index_list('${table}') l, pragma_index_info(l.name) i WHERE l.origin = 'u'`
    )
    .all()
    .map(({ name }) => name);
  return {
    columns: db
      .query<{ name: string; type: string; notnull: number; pk: number }, []>(
        `SELECT name, type, "notnull", pk FROM pragma_table_info('${table}')`
      )
      .all()
      .map(({ name, type, notnull, pk }) => ({
        name,
        type,
        required: Boolean(notnull || pk),
        unique: unique.includes(name),
      }))
      .sort(byName),
    references: db
      .query<{ from: string; table: string; to: string }, []>(
        `SELECT "from", "table", "to" FROM pragma_foreign_key_list('${table}')`
      )
      .all()
      .map((key) => `${key.from} > ${key.table}.${key.to}`)
      .sort(),
  };
}

const tables = Object.values<unknown>(schema).filter((value): value is SQLiteTable =>
  is(value, SQLiteTable)
);

describe('the database that migrate.ts makes', () => {
  const db = new Database(':memory:');
  runMigrationsOnDb(db);

  it('has the tables of schema.ts and no other', () => {
    const made = db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
      )
      .all()
      .map(({ name }) => name);
    expect(made.sort()).toEqual(tables.map(getTableName).sort());
  });

  for (const table of tables) {
    const name = getTableName(table);
    it(`has the columns and references that schema.ts says for ${name}`, () => {
      expect(actualShape(db, name)).toEqual(expectedShape(table));
    });
  }
});
