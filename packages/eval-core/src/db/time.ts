import { type SQL, sql } from 'drizzle-orm';
import type { AnySQLiteColumn } from 'drizzle-orm/sqlite-core';
import { timeOf } from '../collect/ledger-record.js';

/**
 * The point in time of a text column in milliseconds, or NULL: timeOf() in SQL. Times are stored as
 * their source wrote them, so their order as text is not always their order in time. SQLite alone is
 * not enough: it also reads 'now', a bare number, 2026-02-31 or 24:00 as a time, it stops at a NUL
 * character, and it rounds a fraction that timeOf() cuts off after the millisecond. The end of the
 * year 9999 in UTC is the last time that SQLite knows; timeOf() has the same limit.
 * db-time.test.ts compares both.
 */
export function timeOfColumn(column: AnySQLiteColumn | SQL): SQL<number | null> {
  const day = sql`substr(${column}, 1, 10)`;
  const minute = sql`substr(${column}, 11, 6)`; // With the T or the space before it
  const zone = sql`ltrim(substr(${column}, 17), ':.0123456789')`; // What follows the seconds
  const toMillisecond = sql`CASE WHEN substr(${column}, 20, 4) GLOB '.[0-9][0-9][0-9]'
      THEN substr(${column}, 1, 23) || ltrim(substr(${column}, 24), '0123456789') ELSE ${column} END`;
  return sql`CASE
    WHEN instr(${column}, char(0)) = 0 AND strftime('%Y-%m-%d', ${day}) = ${day} AND (length(${column}) = 10 OR (
      ${minute} GLOB '[T ][0-2][0-9]:[0-5][0-9]' AND substr(${minute}, 2) < '24'
      AND (${zone} IN ('', 'Z') OR ${zone} GLOB '[-+][0-1][0-9]:[0-5][0-9]')))
    THEN CAST(ROUND((julianday(${toMillisecond}) - 2440587.5) * 86400000) AS INTEGER) END`;
}

/** A limit that a caller gave, for a comparison with timeOfColumn(). */
export function timeOfBound(name: string, value: string): number {
  const time = timeOf(value);
  if (time === null) throw new Error(`${name} is not an ISO 8601 time: ${value}`);
  return time;
}
