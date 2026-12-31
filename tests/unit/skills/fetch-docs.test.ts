import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const source = resolve(
  import.meta.dir,
  '../../../.claude/skills/claude-code-bible/scripts/fetch-docs.cjs'
);
let cwd: string;
let output: string;
let stamp: string;

// Every request is handled here, including redirects. There is no network fallback.
const stub = String.raw`
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { appendFileSync } = require('node:fs');
const pages = JSON.parse(process.env.PAGES);
const base = 'https://code.claude.com/docs/en/';
let redirects = 0;
require('node:https').get = (url, options, callback) => {
  const request = new EventEmitter();
  request.destroy = () => appendFileSync('destroyed', new URL(url).href + '\n');
  const response = new PassThrough();
  const address = new URL(url).href;
  const key = address.slice(base.length);
  const index = address === 'https://code.claude.com/docs/llms.txt';
  appendFileSync('calls', address + '\n');
  const listed = process.env.INDEX || Object.keys(pages).map(path => base + path).join('\n');
  const status = process.env.INDEX_STATUS;
  const page = index ? (status ? (Number(status) || status) : listed) : pages[key];
  if (page === 'CRASH') process.exit(9);
  if (page === 'HANG') {
    process.nextTick(() => request.emit('timeout'));
    appendFileSync('timeouts', String(options.timeout) + '\n');
    return request;
  }
  response.statusCode = typeof page === 'number' ? page : 200;
  response.headers = {};
  if (page === 302) response.headers.location = '../resolved';
  if (page === 307) response.headers.location = '/docs/en/resolved';
  if (page === 308) response.headers.location = 'http://code.claude.com/docs/en/resolved';
  if (page === 301 && ++redirects <= 11) response.headers.location = './loop';
  process.nextTick(() => {
    callback(response);
    const bytes = Buffer.from(typeof page === 'string' ? page : '');
    response.write(bytes.subarray(0, 1));
    response.end(bytes.subarray(1));
  });
  return request;
};
`;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'fetch-docs-'));
  output = join(cwd, 'out');
  stamp = join(output, 'last-updated.txt');
  writeFileSync(join(cwd, 'package.json'), '{"type":"module"}');
  mkdirSync(join(cwd, 'scripts'));
  copyFileSync(source, join(cwd, 'scripts/fetch-docs.cjs'));
  writeFileSync(join(cwd, 'stub.cjs'), stub);
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

function runScript(
  pages: Record<string, string | number>,
  args: string[],
  extra: Record<string, string> = {}
) {
  const result = Bun.spawnSync(['node', '-r', './stub.cjs', 'scripts/fetch-docs.cjs', ...args], {
    cwd,
    env: { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd, PAGES: JSON.stringify(pages), ...extra },
  });
  return { code: result.exitCode, log: result.stdout.toString() + result.stderr.toString() };
}

function fetchDocs(pages: Record<string, string | number>, ...flags: string[]) {
  return runScript(pages, ['--output', output, ...flags]);
}

function calls() {
  return readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n');
}

function docs() {
  return Object.fromEntries(
    readdirSync(output)
      .filter((name) => name.endsWith('.md'))
      .map((name) => [name, readFileSync(join(output, name), 'utf8')])
  );
}

describe('fetch-docs.cjs', () => {
  test('runs in a module package and skips a fresh cache', () => {
    expect(existsSync(source.replace(/\.cjs$/, '.js'))).toBe(false);
    expect(fetchDocs({ x: 'A' }).code).toBe(0);
    expect(docs()).toEqual({ 'x.md': 'A' });
    expect(existsSync(stamp)).toBe(true);
    expect(fetchDocs({ x: 'B' }).log).toContain('Cache is fresh');
    expect(readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n')).toHaveLength(2);
  });

  test('reports all failures and retries without --force', () => {
    const failure = fetchDocs({ x: 503 });
    expect(failure.code).toBe(1);
    expect(failure.log).toContain('HTTP 503');
    expect(failure.log).toMatch(/Failed:\s+1/);
    expect(existsSync(stamp)).toBe(false);
    const retry = fetchDocs({ x: 'A' });
    expect(retry.code).toBe(0);
    expect(retry.log).not.toContain('Cache is fresh');
    expect(docs()).toEqual({ 'x.md': 'A' });
    expect(existsSync(stamp)).toBe(true);
  });

  test('keeps later successes and invalidates an earlier timestamp after a partial failure', () => {
    expect(fetchDocs({ x: 'original' }).code).toBe(0);
    const result = fetchDocs({ x: 503, y: 'saved' }, '--force');
    expect(result.code).toBe(1);
    expect(result.log).toMatch(/Summary:[\s\S]+Downloaded:\s+1\s+Failed:\s+1/);
    expect(docs()['y.md']).toBe('saved');
    expect(existsSync(stamp)).toBe(false);
  });

  test('decodes a UTF-8 character split after its first byte', () => {
    expect(fetchDocs({ x: '가' }).code).toBe(0);
    expect(docs()).toEqual({ 'x.md': '가' });
  });

  test('reserves unique filenames and resolves collisions independently of index order', () => {
    const pages = { 'a-b': 'A', 'a/b': 'B', 'a-b-2': 'C' };
    expect(fetchDocs(pages).code).toBe(0);
    const first = docs();
    expect(Object.values(first).sort()).toEqual(['A', 'B', 'C']);
    expect(first['a-b-2.md']).toBe('C');
    output = join(cwd, 'reversed');
    expect(fetchDocs(Object.fromEntries(Object.entries(pages).reverse())).code).toBe(0);
    expect(docs()).toEqual(first);
  });

  test('resolves a relative redirect against the current URL', () => {
    expect(fetchDocs({ 'nested/x': 302, resolved: 'redirected' }).code).toBe(0);
    expect(docs()['nested-x.md']).toBe('redirected');
    expect(readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n')).toHaveLength(4);
  });

  test('fails on an index without URLs and keeps the earlier files', () => {
    const empty = fetchDocs({});
    expect(empty.code).toBe(1);
    expect(empty.log).toContain(
      'No documentation URLs found in https://code.claude.com/docs/llms.txt'
    );
    expect(existsSync(stamp)).toBe(false);
    expect(existsSync(join(output, 'llms.txt'))).toBe(false);

    expect(fetchDocs({ x: 'A' }).code).toBe(0);
    const index = readFileSync(join(output, 'llms.txt'), 'utf8');
    expect(fetchDocs({}, '--force').code).toBe(1);
    expect(existsSync(stamp)).toBe(false);
    expect(readFileSync(join(output, 'llms.txt'), 'utf8')).toBe(index);
    expect(docs()).toEqual({ 'x.md': 'A' });
    expect(fetchDocs({ x: 'B' }).log).not.toContain('Cache is fresh');
  });

  test('reports a redirect loop as a page failure', () => {
    const result = fetchDocs({ loop: 301 });
    expect(result.code).toBe(1);
    expect(result.log).toContain('Too many redirects');
    expect(existsSync(stamp)).toBe(false);
  });
});

describe('fetch-docs.cjs index, cache and redirect handling', () => {
  test('keeps two pages whose names differ only in letter case', () => {
    expect(fetchDocs({ Foo: 'A', foo: 'B' }).code).toBe(0);
    const saved = docs();
    expect(Object.values(saved).sort()).toEqual(['A', 'B']);
    expect(new Set(Object.keys(saved).map((name) => name.toLowerCase())).size).toBe(2);
  });

  test('reads Markdown links from the index', () => {
    const INDEX = '# Docs\n\n- [Title](https://code.claude.com/docs/en/x): description';
    expect(runScript({ x: 'A' }, ['--output', output], { INDEX }).code).toBe(0);
    expect(docs()).toEqual({ 'x.md': 'A' });
  });

  test('fetches again when the cache is older than 24 hours', () => {
    expect(fetchDocs({ x: 'A' }).code).toBe(0);
    writeFileSync(stamp, new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString());
    expect(fetchDocs({ x: 'B' }).log).not.toContain('Cache is fresh');
    expect(docs()).toEqual({ 'x.md': 'B' });
  });

  test('resolves a root-relative redirect', () => {
    expect(fetchDocs({ 'nested/x': 307, resolved: 'redirected' }).code).toBe(0);
    expect(docs()['nested-x.md']).toBe('redirected');
  });

  test('reports a redirect without a location as a page failure', () => {
    const result = fetchDocs({ x: 304 });
    expect(result.code).toBe(1);
    expect(result.log).toContain('HTTP 304');
  });

  test('refuses an http link and an http redirect with a clear message', () => {
    const INDEX = 'http://code.claude.com/docs/en/x';
    const linked = runScript({ x: 'A' }, ['--output', output], { INDEX });
    expect(linked.code).toBe(1);
    expect(linked.log).toContain('Only https is supported: http://code.claude.com/docs/en/x');
    const redirected = fetchDocs({ x: 308 });
    expect(redirected.code).toBe(1);
    expect(redirected.log).toContain('Only https is supported: http://');
    expect(calls().some((address) => address.startsWith('http://'))).toBe(false);
  });

  test('gives up on a request that stays silent', () => {
    const result = fetchDocs({ x: 'HANG', y: 'saved' });
    expect(result.code).toBe(1);
    expect(result.log).toContain('No response for 30 seconds');
    expect(docs()['y.md']).toBe('saved');
    expect(readFileSync(join(cwd, 'timeouts'), 'utf8').trim()).toBe('30000');
  });

  test('leaves no timestamp behind when a refresh is interrupted', () => {
    expect(fetchDocs({ x: 'A', y: 'A' }).code).toBe(0);
    expect(fetchDocs({ x: 'B', y: 'CRASH' }, '--force').code).toBe(9);
    expect(existsSync(stamp)).toBe(false);
  });
});

describe('fetch-docs.cjs arguments', () => {
  test('accepts --output=<dir>', () => {
    expect(runScript({ x: 'A' }, [`--output=${output}`]).code).toBe(0);
    expect(docs()).toEqual({ 'x.md': 'A' });
    expect(existsSync(join(cwd, '.claude'))).toBe(false);
  });

  for (const args of [['--output'], ['--output='], ['--output', '--force'], ['--outptu', 'x']]) {
    test(`stops before any request for: ${args.join(' ')}`, () => {
      const result = runScript({ x: 'A' }, args);
      expect(result.code).toBe(1);
      expect(result.log).toContain(
        args[0] === '--outptu' ? 'Unknown argument: --outptu' : '--output needs a directory'
      );
      expect(existsSync(join(cwd, '.claude'))).toBe(false);
      expect(existsSync(join(cwd, 'calls'))).toBe(false);
    });
  }
});

describe('fetch-docs.cjs when a request fails for good', () => {
  for (const [INDEX_STATUS, message] of [
    ['503', 'HTTP 503'],
    ['HANG', 'No response for 30 seconds'],
  ]) {
    test(`overwrites nothing when the index request ends with ${message}`, () => {
      expect(fetchDocs({ x: 'A' }).code).toBe(0);
      const saved = [readFileSync(join(output, 'llms.txt'), 'utf8'), readFileSync(stamp, 'utf8')];
      const result = runScript({ x: 'B' }, ['--output', output, '--force'], { INDEX_STATUS });
      expect(result.code).toBe(1);
      expect(result.log).toContain(message);
      expect(docs()).toEqual({ 'x.md': 'A' });
      expect([readFileSync(join(output, 'llms.txt'), 'utf8'), readFileSync(stamp, 'utf8')]).toEqual(
        saved
      );
    });
  }

  test('destroys a request that stays silent', () => {
    fetchDocs({ x: 'HANG' });
    expect(readFileSync(join(cwd, 'destroyed'), 'utf8')).toBe(
      'https://code.claude.com/docs/en/x\n'
    );
  });
});
