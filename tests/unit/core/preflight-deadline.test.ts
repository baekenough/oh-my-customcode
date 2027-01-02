/**
 * Programs that are asked something before a command and never answer: the version check
 * (preflight.ts), npm (self-update.ts) and codex. The question ends within its time, and so does the
 * process that asked. With real processes, on Node, which runs the published CLI.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { endRecorded, psOf, readPid } from '../../helpers/wait-for.js';

const CORE = join(import.meta.dir, '../../../src/core');
const NODE = Bun.which('node') ?? '';
/** How a program stays when nobody ends it: far longer than every limit below. The number of this
 * process is a mark. */
const STAYS = `sleep 30.${process.pid}`;
/** What a busy machine may need besides the limit */
const MARGIN_MS = 5000;

const HANGS = `exec ${STAYS}`;
const IGNORES_TERM = `trap '' TERM\nexec ${STAYS}`;
/** The child has the output of its parent open, and lives on for a while */
const CHILD_STAYS = `trap '' TERM\n${STAYS} &\necho $! >> "$PIDS"\nwait`;

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'omcustom-unanswered-'));
});

afterEach(async () => {
  const stubs = ['brew', 'claude', 'npm', 'codex'].map((name) => join(dir, name));
  endRecorded(pids(), [...stubs, STAYS]);
  await rm(dir, { recursive: true, force: true });
});

const isAlive = (pid: number) => !/^(Z|$)/.test(psOf(pid, 'stat'));

/** Of every stub that started */
function pids(): number[] {
  const path = join(dir, 'pids');
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, 'utf-8').trim().split('\n');
  return lines.map((line) => readPid(line, path));
}

interface Question {
  module: string;
  /** What to run with the module as `m`; its result is given back */
  ask: string;
  /** The programs that do not answer */
  silent: string[];
  /** Scripts of other programs */
  others?: Record<string, string>;
  limitMs: number;
  answer: unknown;
}

const NOW = "'2.0.0'";
const SELF_UPDATE = `m.autoSelfUpdate({
  currentVersion: '1.0.0', command: 'update', argv: ['node', '/x/cli.js', 'update'], env: {},
  cachePath: './cache.json',
  deps: { installFn() { throw new Error('no install here'); } },
})`;

const QUESTIONS: [string, Question][] = [
  [
    'the version check',
    {
      module: 'preflight',
      ask: 'm.runPreflightCheck({ timeout: 1000 })',
      silent: ['brew', 'claude'],
      limitMs: 1000,
      answer: expect.objectContaining({ hasUpdates: false, skipped: false }),
    },
  ],
  [
    'npm view',
    {
      module: 'self-update',
      ask: 'm.fetchLatestVersionFromNpm()',
      silent: ['npm'],
      limitMs: 3000,
      answer: null,
    },
  ],
  [
    'npm root',
    {
      module: 'self-update',
      ask: SELF_UPDATE,
      silent: [],
      others: { npm: `[ "$1" = view ] && { echo ${NOW}; exit; }\n` },
      limitMs: 5000,
      answer: 'failed',
    },
  ],
  [
    'codex --version',
    {
      module: 'codex-installer',
      ask: 'm.getCodexVersion()',
      silent: ['codex'],
      limitMs: 3000,
      answer: null,
    },
  ],
];

/** Ask on Node while the programs do `script` instead of an answer. Returns the time it took. */
function ask({ module, ask, silent, others = {}, answer }: Question, script: string): number {
  const stubs = { ...others, ...Object.fromEntries(silent.map((name) => [name, ''])) };
  for (const [name, before] of Object.entries(stubs)) {
    const lines = ['#!/bin/sh', '[ "$1" != first-start ] || exit 0', `${before}echo $$ >> "$PIDS"`];
    writeFileSync(join(dir, name), `${lines.join('\n')}\n${script}\n`);
    chmodSync(join(dir, name), 0o755);
    // macOS checks a new program at its first start: not within the limit under test
    spawnSync(join(dir, name), ['first-start']);
  }
  const source = join(CORE, `${module}.ts`);
  const built = spawnSync(
    process.execPath,
    ['build', source, '--outdir', dir, '--target', 'node'],
    { encoding: 'utf-8' }
  );
  expect([built.stderr, built.status]).toEqual([expect.any(String), 0]);
  writeFileSync(
    join(dir, 'ask.mjs'),
    `import * as m from './${module}.js';
import { writeFileSync } from 'node:fs';
writeFileSync('answer.json', JSON.stringify({ answer: await ${ask} }));
`
  );
  const start = performance.now();
  const { status, stderr } = spawnSync(NODE, ['ask.mjs'], {
    cwd: dir,
    encoding: 'utf-8',
    env: { HOME: dir, PATH: `${dir}:/usr/bin:/bin`, PIDS: join(dir, 'pids') },
  });
  const ms = performance.now() - start;
  expect([stderr, status]).toEqual([expect.any(String), 0]);
  expect(JSON.parse(readFileSync(join(dir, 'answer.json'), 'utf-8'))).toEqual({ answer });
  expect(pids().length).toBeGreaterThan(0);
  return ms;
}

describe.skipIf(NODE === '').each(QUESTIONS)('%s without an answer', (_name, question) => {
  it('ends in time when the program ignores SIGTERM, and leaves none', () => {
    expect(ask(question, IGNORES_TERM)).toBeLessThan(question.limitMs + MARGIN_MS);
    expect(pids().filter(isAlive)).toEqual([]);
  }, 120_000);
});

describe.skipIf(NODE === '')('the version check', () => {
  const [[, check]] = QUESTIONS as [[string, Question]];

  it('gives three programs that hang one limit together', () => {
    // Each one had 3 s of its own before
    expect(ask(check, HANGS)).toBeLessThan(check.limitMs + MARGIN_MS);
    expect(pids().filter(isAlive)).toEqual([]);
  }, 120_000);

  it('is not held up by what a killed program had started', () => {
    expect(ask(check, CHILD_STAYS)).toBeLessThan(check.limitMs + MARGIN_MS);
  }, 120_000);
});
