import { describe, expect, test } from 'bun:test';
import { compareResults, formatComparison, formatReport, judge, scoreTotals } from './report';
import type { EvalRequest, ResultFile, RunRow } from './selection';

const requests: EvalRequest[] = [
  { id: 'a', expected: ['go'], origin: 'new', prompt: 'a' },
  { id: 'b', expected: ['web', 'ui'], origin: 'new', prompt: 'b' },
  { id: 'n', expected: [], origin: 'new', prompt: 'n' },
];

function run(id: string, rep: number, skill: string | null, extra: Partial<RunRow> = {}): RunRow {
  return {
    type: 'run',
    id,
    rep,
    outcome: skill === null ? 'none' : 'skill',
    skill,
    toolsBefore: [],
    model: 'sonnet-x',
    claudeVersion: '2.1.358',
    inputTokens: 1,
    costUsd: null,
    seconds: 1,
    detail: null,
    ...extra,
  };
}

/** `{ a: ['go', null] }`: request a, first repetition calls go, second calls nothing. */
function file(
  calls: Record<string, (string | null)[]>,
  extra: Partial<RunRow> = {},
  skillsHash = 'new skills'
): ResultFile {
  return {
    header: {
      type: 'header',
      schema: 1,
      label: 'test',
      startedAt: '2027-01-01',
      requestedModel: 'sonnet',
      claudeVersion: '2.1.358',
      requestsHash: 'r',
      projectHash: 'p',
      skillsHash,
      descriptions: { go: 'old', web: 'same' },
    },
    runs: Object.entries(calls).flatMap(([id, skills]) =>
      skills.map((skill, index) => run(id, index + 1, skill, extra))
    ),
  };
}

test('judge tells the four results apart', () => {
  expect(judge(['go'], run('a', 1, 'go'))).toBe('right');
  expect(judge(['web', 'ui'], run('b', 1, 'ui'))).toBe('right');
  expect(judge(['go'], run('a', 1, 'web'))).toBe('wrong');
  expect(judge(['go'], run('a', 1, null))).toBe('missed');
  expect(judge([], run('n', 1, null))).toBe('right');
  expect(judge([], run('n', 1, 'go'))).toBe('unwanted');
});

test('failed runs and repeated lines are not scored', () => {
  const runs = [
    run('a', 1, null, { outcome: 'error' }),
    run('a', 1, 'go'),
    run('a', 1, 'web'),
    run('a', 2, null, { outcome: 'limit' }),
    run('gone', 1, 'go'),
  ];
  const { needed } = scoreTotals(requests, runs);
  expect([needed.runs, needed.right, needed.wrong]).toEqual([1, 1, 0]);
});

test('formatReport shows the numbers per skill and per request', () => {
  const report = formatReport(
    requests,
    file({ a: ['go', 'web'], b: [null, 'ui'], n: [null, 'go'] })
  );
  expect(report).toContain('| go | 2 | 1 | 1 | 0 | web 1 |');
  expect(report).toContain('| web | 2 | 1 | 0 | 1 |  |');
  expect(report).toContain('right: 2/4 (50.0 %)');
  expect(report).toContain('wrong skill: 1/4 (25.0 %)');
  expect(report).toContain('unwanted calls: 1/2');
  expect(report).toContain('| b | web or ui | 1/2 |  |');
  expect(report).toContain('model: sonnet-x, Claude Code 2.1.358');
});

test('the skill that was called most often instead comes first', () => {
  const report = formatReport(requests, file({ a: ['ui', 'web', 'web', 'any'] }));
  expect(report).toContain('| a | go | 0/4 | web 2, any 1, ui 1 |');
});

test('formatReport works before the first run', () => {
  const report = formatReport(requests, file({}));
  expect(report).toContain('model: sonnet, ');
  expect(report).toContain('right: 0/0 (0.0 %)');
});

describe('compareResults', () => {
  const before = file({ a: [null, null], b: ['web', 'web'], n: [null, null] }, {}, 'old skills');

  test('accepts one better request and shows the changed description', () => {
    const after = file({ a: ['go', null], b: ['ui', 'web'], n: [null, null] });
    after.header.descriptions = { go: 'new', web: 'same', extra: 'x' };
    const result = compareResults(requests, before, after);
    expect([result.improved, result.worse, result.accepted]).toEqual([1, 0, true]);
    expect(result.changedDescriptions).toEqual(['extra', 'go']);
    const text = formatComparison(result);
    expect(text).toContain('| a | go | 0/2 | 1/2 | improved |');
    expect(text).toContain('| go | 0/2 | 1/2 |');
    expect(text.endsWith('\nACCEPTED')).toBe(true);
  });

  test('accepts as many worse as better requests, but not more', () => {
    const even = file({ a: ['go', 'go'], b: ['web', null], n: [null, null] });
    expect(compareResults(requests, before, even).accepted).toBe(true);
    const worse = file({ a: [null, null], b: ['web', null], n: [null, null] });
    const result = compareResults(requests, before, worse);
    expect(result.failures).toEqual(['more requests got worse (1) than better (0)']);
    expect(formatComparison(result).endsWith('\nNOT ACCEPTED')).toBe(true);
  });

  test('refuses an unwanted call even when more requests got better', () => {
    const after = file({ a: ['go', 'go'], b: ['web', 'web'], n: [null, 'go'] });
    const result = compareResults(requests, before, after);
    expect(result.failures).toEqual(['1 unwanted calls, allowed 0']);
    expect(formatComparison(result)).toContain('| n | none | 2/2 | 1/2 (go 1) | worse |');
  });

  test('allows wrong skills in exactly 2 % of the runs that need one', () => {
    const only = requests.slice(0, 1);
    const calls = (wrong: number) => {
      const skills = Array.from({ length: 50 }, (_, i) => (i < wrong ? 'web' : 'go'));
      return file({ a: skills });
    };
    const base = file({ a: Array.from({ length: 50 }, () => null) }, {}, 'old skills');
    expect(compareResults(only, base, calls(1)).accepted).toBe(true);
    expect(compareResults(only, base, calls(2)).failures[0]).toContain('2/50 runs (4.0 %)');
  });

  test('refuses to compare the same skills with themselves', () => {
    const result = compareResults(requests, before, before);
    expect(result.problems).toEqual(['both files measured the same skills']);
    expect(result.accepted).toBe(false);
  });

  test('refuses files from different setups or with missing runs', () => {
    const calls = { a: ['go', 'go'], b: ['web', 'web'], n: [null, null] };
    const other = file(calls, { model: 'opus-x', claudeVersion: '2.1.400' });
    other.header.requestsHash = 'changed';
    other.header.projectHash = 'changed';
    const { problems, accepted } = compareResults(requests, before, other);
    expect(accepted).toBe(false);
    expect(problems.map((problem) => problem.split(' differs')[0])).toEqual([
      'model',
      'Claude Code version',
      'request file',
      'project files',
    ]);
    const partly = file({ a: ['go', 'go'], b: ['web'], n: [null, null] });
    const missing = compareResults(requests, before, partly);
    expect(missing.problems).toEqual(['missing or uneven runs: b']);
    expect(formatComparison(missing)).toContain('NOT COMPARABLE: missing or uneven runs: b');
  });
});
