/** The rules that collect and the pages of packages/serve share: what is a call, when was it. */
import { describe, expect, it } from 'bun:test';
import { timeOf, toLedgerRecord } from '../collect/ledger-record.js';

describe('toLedgerRecord', () => {
  const call = { timestamp: '', agent_type: 'a', model: 'm', outcome: 'success' };

  it('accepts a call, also without a known time, and reads "" as no session', () => {
    expect(toLedgerRecord({ ...call, session_id: '', skill: 's', description: 5 })).toEqual({
      timestamp: '',
      agentType: 'a',
      model: 'm',
      outcome: 'success',
      patternUsed: null,
      skillName: 's',
      description: null,
      errorSummary: null,
      sessionId: null,
      cwd: null,
    });
  });

  it('refuses everything else', () => {
    const incomplete = Object.keys(call).map((key) => ({ ...call, [key]: undefined }));
    // An internal agent of Claude Code has an empty type; the recorder wrote such rows up to v2.0.51
    const internal = { ...call, agent_type: '' };
    for (const value of [null, 1, 'text', [], {}, [call], internal, ...incomplete]) {
      expect([value, toLedgerRecord(value)]).toEqual([value, null]);
    }
  });
});

describe('timeOf', () => {
  const noon = Date.UTC(2026, 11, 31, 12);
  it.each([
    ['2026-12-31T12:00:00Z', noon],
    ['2026-12-31T12:00:00.250Z', noon + 250],
    ['2026-12-31T12:00:00.2509999Z', noon + 250],
    ['2026-12-31T21:00:00+09:00', noon],
    ['2026-12-31T06:30:00-05:30', noon],
    ['2026-12-31T12:00Z', noon],
    // Without a zone it is UTC, as SQLite reads it, wherever the reader is.
    ['2026-12-31 12:00:00', noon],
    ['2026-12-31', Date.UTC(2026, 11, 31)],
    ['2024-02-29', Date.UTC(2024, 1, 29)],
  ])('reads %s', (text, ms) => expect(timeOf(text)).toBe(ms));

  it('reads the first years of the calendar as they are', () => {
    expect(timeOf('0050-01-01')).toBe(Date.parse('0050-01-01T00:00:00Z'));
  });

  it.each([
    ...['', 'now', '12345', '10:30', '2026-02-29', '2026-13-01', '2026-01-01T25:00:00Z'],
    ...['2026-01-01T10:00:00+09:80', '2026-01-01T10:00:00+15:00', '2026-01-01T24:00:00Z'],
  ])('does not guess %p', (text) => expect(timeOf(text)).toBeNull());
});
