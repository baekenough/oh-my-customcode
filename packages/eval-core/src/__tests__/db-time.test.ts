/** timeOfColumn() must give the time that timeOf() gives, for every text. */
import { Database } from 'bun:sqlite';
import { expect, it } from 'bun:test';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { timeOf } from '../collect/ledger-record.js';
import { timeOfColumn } from '../db/time.js';

/** Both answers for each text, where they differ. */
function differences(texts: string[]) {
  const sqlite = new Database(':memory:');
  sqlite.run('CREATE TABLE t (value TEXT)');
  const insert = sqlite.prepare('INSERT INTO t VALUES (?)');
  sqlite.transaction(() => {
    for (const text of texts) insert.run(text);
  })();
  const rows = drizzle(sqlite).all<{ text: string; time: number | null }>(
    sql`SELECT value AS text, ${timeOfColumn(sql`value`)} AS time FROM t`
  );
  expect(rows).toHaveLength(texts.length);
  return rows
    .map(({ text, time }) => ({ text, inSql: time, inJs: timeOf(text) }))
    .filter(({ inSql, inJs }) => inSql !== inJs);
}

it('agrees on fractions of any length and on every millisecond', () => {
  const fractions = [
    '.1239',
    '.9999',
    '.9995',
    '.0005',
    '.5',
    '.05',
    '.12',
    '.1230000001',
    '.0009',
  ];
  const zones = ['Z', '', '+09:00', '-05:30'];
  const texts = fractions.flatMap((f) => zones.map((zone) => `2026-02-01T00:00:59${f}${zone}`));
  for (let ms = 0; ms < 1000; ms++) {
    texts.push(`2026-02-01T00:00:07.${String(ms).padStart(3, '0')}Z`);
  }
  expect(differences(texts)).toEqual([]);
  expect(timeOf('2026-02-01T00:00:00.1239Z')).toBe(1_769_904_000_123);
});

it('agrees on what is no time', () => {
  // Every combination of parts that are right, or wrong in a way that only one side could accept.
  const days = [
    '2026-02-28',
    '2026-02-29',
    '2026-02-31',
    '2026-2-1',
    '0050-01-01',
    '',
    'now',
    '12345',
  ];
  const times = [
    ...['', 'T10:00', ' 10:00', 'T10:00:07', 'T10:00:07.5', 'T10:00:07.1239', 'T', 'TT10:00'],
    ...[
      '  10:00',
      't10:00',
      'T24:00',
      'T24:00:00',
      'T23:59:59.999',
      'T10:60',
      'T10:00:60',
      'T1:00',
    ],
    ...['T10', 'T10:00:', 'T10:00:07.', 'T10:00.5', 'T10:00:07,5', 'T10:00:07:08', 'T10:00:7'],
  ];
  const zones = [
    ...[
      '',
      'Z',
      'z',
      '+09:00',
      '-05:30',
      '+09:80',
      '+14:00',
      '+14:59',
      '+15:00',
      '+99:00',
      '+0900',
    ],
    ...['+09', ' +09:00', ' Z', 'Z ', '+09:00Z', 'ZZ', '+9:00', '-00:00', ' ', 'x'],
  ];
  const texts = days.flatMap((d) => times.flatMap((t) => zones.map((z) => d + t + z)));
  expect(differences(texts)).toEqual([]);
  expect(texts.filter((text) => timeOf(text) !== null).length).toBeGreaterThan(50);
});

it('agrees on texts with a NUL character, which are no times', () => {
  const texts = ['2026-01-01', '2026-01-01T10:00Z', '2026-01-01T10:00:07.5+09:00'].flatMap(
    (time) => [
      `${time}\u0000`,
      `${time}\u0000x`,
      `\u0000${time}`,
      `${time.slice(0, 10)}\u0000${time.slice(10)}`,
      `${time.slice(0, 4)}\u0000${time.slice(4)}`,
    ]
  );
  expect(differences(texts)).toEqual([]);
  expect(texts.map(timeOf)).toEqual(texts.map(() => null));
});

it('agrees at both ends of the calendar, which is the one of UTC', () => {
  const last = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
  expect(timeOf('9999-12-31T23:59:59.9999Z')).toBe(last);
  expect(timeOf('9999-12-31T23:59:59-03:00')).toBeNull();
  const times = [
    'T00:00:00',
    'T00:00:00.001',
    'T09:00',
    'T20:59:59.999',
    'T21:00',
    'T23:59:59.9999',
  ];
  const zones = ['Z', '', '+00:01', '-00:01', '+03:00', '-03:00', '+14:59', '-14:59'];
  const texts = ['9999-12-31', '9999-12-30', '0000-01-01', '0000-01-02'].flatMap((day) => [
    day,
    ...times.flatMap((time) => zones.map((zone) => day + time + zone)),
  ]);
  expect(differences(texts)).toEqual([]);
});
