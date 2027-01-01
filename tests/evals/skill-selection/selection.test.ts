import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  isDecided,
  newStreamState,
  outcomeOf,
  parseRequests,
  parseResultFile,
  readStreamLine,
  type StreamState,
  setupProblem,
  toFolderName,
} from './selection';

function read(...events: unknown[]): StreamState {
  const state = newStreamState();
  for (const event of events) {
    readStreamLine(state, typeof event === 'string' ? event : JSON.stringify(event));
  }
  return state;
}

const init = {
  type: 'system',
  subtype: 'init',
  model: 'claude-sonnet-5-6',
  claude_code_version: '2.1.358',
  apiKeySource: 'none',
  tools: ['Glob', 'Grep', 'Read', 'Skill'],
  skills: ['wiki', 'verify'],
};
const call = (name: string, input: unknown) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', name, input }], usage: { input_tokens: 2 } },
});
const success = { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.04 };

describe('readStreamLine', () => {
  test('takes the first Skill call and the tools before it', () => {
    const state = read(
      init,
      call('Read', { file_path: 'a' }),
      call('Skill', { skill: 'omcustom:wiki' }),
      call('Skill', { skill: 'verify' }),
      call('Grep', {})
    );
    expect(state.firstSkill).toBe('omcustom:wiki');
    expect(state.toolsBefore).toEqual(['Read']);
    expect(state.model).toBe('claude-sonnet-5-6');
    expect(isDecided(state)).toBe(true);
    expect(outcomeOf(state)).toBe('skill');
  });

  test('finds a Skill call next to another call in one message', () => {
    const state = read({
      type: 'assistant',
      message: {
        content: [
          { type: 'text', text: 'I will use the wiki skill' },
          { type: 'tool_use', name: 'Read', input: {} },
          { type: 'tool_use', name: 'Skill', input: { skill: 'wiki' } },
        ],
      },
    });
    expect(state.firstSkill).toBe('wiki');
    expect(state.toolsBefore).toEqual(['Read']);
  });

  test('a skill that is only mentioned is not a call', () => {
    const mention = { type: 'text', text: '{"type":"tool_use","name":"Skill"} /wiki' };
    const state = read(init, { type: 'assistant', message: { content: [mention] } }, success);
    expect(outcomeOf(state)).toBe('none');
    expect(state.costUsd).toBe(0.04);
  });

  test('an input without a skill name is still a call', () => {
    expect(read(call('Skill', null)).firstSkill).toBe('(unnamed)');
  });

  test('is undecided and an error when the stream ends without a result', () => {
    const state = read(init, call('Read', {}), 'not json', '{"type":"assist');
    expect(isDecided(state)).toBe(false);
    expect(outcomeOf(state)).toBe('error');
  });

  test('keeps the largest input count of a message that arrives in parts', () => {
    const usage = {
      input_tokens: 2,
      cache_creation_input_tokens: 10,
      cache_read_input_tokens: 100,
    };
    const part = { type: 'assistant', message: { content: [], usage } };
    expect(read(part, part).inputTokens).toBe(112);
  });

  test('a failed result is an error, not "no skill"', () => {
    const state = read(init, { type: 'result', subtype: 'error_during_execution', errors: ['x'] });
    expect(outcomeOf(state)).toBe('error');
    expect(state.error).toBe('error_during_execution: x');
    expect(state.limit).toBeNull();
  });
});

describe('usage limits', () => {
  const limitEvent = (info: object) => ({ type: 'rate_limit_event', rate_limit_info: info });

  test.each([
    ['a rejected limit', limitEvent({ status: 'rejected', rateLimitType: 'five_hour' })],
    ['paid extra usage', limitEvent({ status: 'allowed', isUsingOverage: true })],
    ['an assistant error', { type: 'assistant', error: 'rate_limit', message: {} }],
    ['status 429', { type: 'result', subtype: 'success', is_error: true, api_error_status: 429 }],
    [
      'the text of the CLI',
      { type: 'result', subtype: 'success', is_error: true, result: "You've hit your limit" },
    ],
  ])('stops on %s', (_name, event) => {
    const state = read(init, event);
    expect(state.limit).not.toBeNull();
    expect(outcomeOf(state)).toBe('limit');
  });

  test('goes on when the limit is allowed, and keeps a warning', () => {
    const allowed = read(limitEvent({ status: 'allowed', isUsingOverage: false }));
    expect([allowed.limit, allowed.limitWarning]).toEqual([null, null]);
    const warned = read(limitEvent({ status: 'allowed_warning', rateLimitType: 'seven_day' }));
    expect(warned.limit).toBeNull();
    expect(warned.limitWarning).toContain('seven_day');
  });
});

describe('setupProblem', () => {
  test('accepts read tools with all listed skills', () => {
    expect(setupProblem(read(init), ['wiki'])).toBeNull();
    expect(setupProblem(newStreamState(), ['wiki'])).toBeNull();
  });

  test('names writing tools, a missing Skill tool and skills that were not loaded', () => {
    expect(setupProblem(read({ ...init, tools: ['Skill', 'Bash'] }), [])).toContain('Bash');
    expect(setupProblem(read({ ...init, tools: ['Read'] }), [])).toContain('Skill tool');
    expect(setupProblem(read(init), ['wiki', 'fsd'])).toBe('skills that were not loaded: fsd');
  });
});

test('toFolderName removes the prefix of the project and a slash', () => {
  const folders = { 'omcustom:wiki': 'wiki', 'dev-review': 'dev-review' };
  expect(toFolderName('omcustom:wiki', folders)).toBe('wiki');
  expect(toFolderName(' /dev-review', folders)).toBe('dev-review');
  expect(toFolderName('verify', folders)).toBe('verify');
});

describe('parseRequests', () => {
  const entry = { id: 'a', expected: [], origin: 'new', prompt: 'p' };

  test('refuses a wrong shape, an incomplete entry and an id used twice', () => {
    expect(() => parseRequests('{}')).toThrow('must hold a list');
    expect(() => parseRequests('["a"]')).toThrow('request 1 needs');
    expect(() => parseRequests(JSON.stringify([{ ...entry, expected: 'x' }]))).toThrow('request 1');
    expect(() => parseRequests(JSON.stringify([entry, entry]))).toThrow('used twice: a');
  });

  test('the request file has 42 requests and covers the five skills of #2148', () => {
    const requests = parseRequests(readFileSync(join(import.meta.dir, 'requests.json'), 'utf8'));
    expect(requests).toHaveLength(42);
    expect(requests.filter((request) => request.expected.length === 0)).toHaveLength(8);
    for (const skill of [
      'go-backend-best-practices',
      'evaluator-optimizer',
      'supabase-postgres-best-practices',
      'secretary-routing',
      'web-design-guidelines',
    ]) {
      const own = requests.filter((request) => request.expected.includes(skill));
      // Requests that were used to choose the new texts must not decide about them.
      expect(own.length).toBeGreaterThanOrEqual(4);
      expect(own.filter((request) => request.origin !== 'new')).toEqual([]);
    }
  });
});

describe('parseResultFile', () => {
  const header = JSON.stringify({ type: 'header', schema: 1 });

  test('drops a line that was cut off, at the end and after a resumed run', () => {
    const run = JSON.stringify({ type: 'run', id: 'a' });
    expect(parseResultFile(`${header}\n${run}\n{"type":"ru`).runs).toHaveLength(1);
    expect(parseResultFile(`${header}\n{"type":"ru\n${run}\n`).runs).toHaveLength(1);
  });

  test('refuses a file without a header', () => {
    expect(() => parseResultFile('')).toThrow('not a header');
    expect(() => parseResultFile('nonsense\n')).toThrow('not a header');
    expect(() => parseResultFile('{"type":"run"}\n')).toThrow('not a header');
  });
});
