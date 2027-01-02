import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const scripts = resolve(import.meta.dir, '../../../templates/.claude/hooks/scripts');
const START = 'agent-start-recorder';
const OUTCOME = 'task-outcome-recorder';
const TEAMS = 'agent-teams-advisor';
const now = 1_800_000_000;
const session = 'session-1';
const fields = [
  'timestamp',
  'agent_type',
  'model',
  'outcome',
  'pattern_used',
  'skill',
  'description',
  'error_summary',
  'duration_seconds',
  'session_id',
  'cwd',
];

let dir: string;
let starts: string;
let outcomes: string;
let hookPath: string;
const state = (name: string) => join(dir, `.claude-${name}-${process.pid}`);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'omcc-lifecycle-'));
  starts = state('agent-starts');
  outcomes = state('task-outcomes');
  hookPath = `${dir}:${process.env.PATH}`;
  writeFileSync(
    join(dir, 'date'),
    `#!/bin/sh
if [ "$1" = +%s ]; then echo "$TEST_EPOCH"; else exec "$REAL_DATE" "$@"; fi
`,
    { mode: 0o700 }
  );
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function agent(id: string, sid = session) {
  return { session_id: sid, agent_id: id, agent_type: 'worker' };
}

function start(id: string, age: number, sid = session) {
  return { ...agent(id, sid), start_epoch: String(now - age), description: id };
}

function seed(file: string, ...rows: object[]) {
  writeFileSync(file, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
}

function read(file: string): Record<string, unknown>[] {
  return readFileSync(file, 'utf8')
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line));
}

async function run(script: string, input: object, epoch = now, stateDir = dir) {
  const event =
    script === START ? 'SubagentStart' : script === TEAMS ? 'PreToolUse' : 'SubagentStop';
  const payload = JSON.stringify({ hook_event_name: event, ...input });
  const child = Bun.spawn([Bun.which('bash') ?? '/bin/bash', join(scripts, `${script}.sh`)], {
    cwd: dir,
    env: {
      PATH: hookPath,
      REAL_DATE: Bun.which('date') ?? '/bin/date',
      REAL_SLEEP: Bun.which('sleep') ?? '/bin/sleep',
      HOME: dir,
      TMPDIR: dir,
      OMCUSTOM_STATE_DIR: stateDir,
      TEST_EPOCH: String(epoch),
    },
    stdin: new TextEncoder().encode(payload),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr, quiet: stdout === '' };
}

describe('SubagentStart → SubagentStop', () => {
  it('appends the time, the type and the two keys, and nothing that the event does not have', async () => {
    const result = await run(START, { ...agent('a'), model: 'm', description: 'd' });
    expect(result.code).toBe(0);
    expect(result.quiet).toBe(true);
    expect(result.stderr).toBe('');
    const [row] = read(starts);
    expect(Object.keys(row ?? {})).toEqual(['start_epoch', 'agent_type', 'session_id', 'agent_id']);
    expect(row).toEqual({ start_epoch: String(now), ...agent('a') });
  });

  it('keeps the first start readable after the 51st append', async () => {
    seed(starts, ...Array.from({ length: 50 }, (_, i) => start(String(i), 60 + i)));
    await run(START, agent('50'));
    await run(OUTCOME, agent('0'));
    expect(read(outcomes)[0]?.duration_seconds).toBe(60);
    const rows = read(starts);
    expect(rows.map((row) => row.agent_id)).toEqual(
      Array.from({ length: 51 }, (_, i) => String(i))
    );
  });

  it('matches 80s and 10s siblings without altering their starts', async () => {
    seed(starts, start('a', 80), start('b', 10));
    const before = readFileSync(starts, 'utf8');
    for (const id of ['a', 'b']) {
      const r = await run(OUTCOME, agent(id));
      expect([r.code, r.quiet, r.stderr]).toEqual([0, true, '']);
    }
    expect(read(outcomes).map((r) => r.duration_seconds)).toEqual([80, 10]);
    expect(readFileSync(starts, 'utf8')).toBe(before);
  });

  for (const [label, rows, expected] of [
    ['absent', [], 0],
    ['different ID', [start('b', 45)], 0],
    ['different session', [start('a', 90, 'elsewhere')], 0],
    ['future', [start('a', -60)], 0],
    ['resumed', [start('a', 99), start('a', 20), start('a', 5, 'elsewhere')], 20],
    ['late stop', [start('a', 7200)], 7200],
  ] as const) {
    it(`${label} preserves the ordered 11-key outcome and matches the duration by both IDs`, async () => {
      if (rows.length) seed(starts, ...rows);
      const result = await run(OUTCOME, agent('a'));
      expect([result.code, result.quiet]).toEqual([0, true]);
      const [row] = read(outcomes);
      expect(Object.keys(row ?? {})).toEqual(fields);
      expect(row).toMatchObject({
        duration_seconds: expected,
        session_id: session,
        outcome: 'success',
      });
    });
  }

  it('writes no row for an internal agent of Claude Code, whose type is empty', async () => {
    const internal = { ...agent('a'), agent_type: '', last_assistant_message: 'suggestion' };
    const result = await run(OUTCOME, internal);
    expect(result).toEqual({ code: 0, stdout: '', stderr: '', quiet: true });
    expect(existsSync(outcomes)).toBe(false);

    // An event without the field is another case: it keeps its row
    await run(OUTCOME, { session_id: session, agent_id: 'b' });
    await run(OUTCOME, internal);
    await run(OUTCOME, agent('c'));
    expect(read(outcomes).map((row) => row.agent_type)).toEqual(['unknown', 'worker']);
  });

  it('does not match empty IDs even if both rows contain the same empty string', async () => {
    for (const input of [agent('a', ''), agent('')]) {
      await run(START, input, now - 23);
      await run(OUTCOME, input);
    }
    expect(read(outcomes).map((r) => r.duration_seconds)).toEqual([0, 0]);
  });

  it('leaves old rows byte-identical for same-type stops, including a stop without IDs', async () => {
    seed(
      starts,
      ...[80, 10, 5].map((age) => ({ agent_type: 'worker', start_epoch: String(now - age) }))
    );
    const before = readFileSync(starts);
    for (const input of [agent('a'), agent('b'), { agent_type: 'worker' }]) {
      expect((await run(OUTCOME, input)).code).toBe(0);
    }
    expect(readFileSync(starts).equals(before)).toBe(true);
    expect(read(outcomes).map((r) => r.duration_seconds)).toEqual([0, 0, 0]);
  });

  it('prefers an exact pair to a later legacy start and skips malformed lines', async () => {
    seed(starts, start('a', 42), { agent_type: 'worker', start_epoch: String(now - 10) });
    writeFileSync(starts, 'bad line\n', { flag: 'a' });
    await run(OUTCOME, agent('a'));
    expect(read(outcomes)[0]?.duration_seconds).toBe(42);
  });

  it('keeps the description and a skill in the first 500 bytes of a 300 KB message', async () => {
    const description = 'd'.repeat(200);
    const message = `${description} Skill: systematic-debugging `.padEnd(300_000, 'z');
    const r = await run(OUTCOME, { ...agent('a'), last_assistant_message: message });
    expect([r.code, r.quiet, r.stderr]).toEqual([0, true, '']);
    expect(read(outcomes)[0]).toMatchObject({ description, skill: 'systematic-debugging' });
  });

  it('limits long tool fields on UTF-8 boundaries, including the spawn pattern and error', async () => {
    const r = await run(OUTCOME, {
      ...agent('a'),
      tool_input: { description: `parallel ${'x'.repeat(300_000)}` },
      tool_response: { is_error: true, output: '가'.repeat(100_000) },
    });
    expect([r.code, r.quiet]).toEqual([0, true]);
    expect(read(outcomes)[0]).toMatchObject({
      description: `parallel ${'x'.repeat(191)}`,
      pattern_used: 'parallel',
      outcome: 'failure',
      error_summary: '가'.repeat(66),
    });
  });

  it('records a failure silently and prints nothing', async () => {
    const r = await run(OUTCOME, {
      ...agent('a'),
      tool_response: { is_error: true, output: 'example' },
    });
    expect([r.code, r.quiet, r.stderr]).toEqual([0, true, '']);
    expect(read(outcomes)[0]).toMatchObject({ outcome: 'failure', error_summary: 'example' });
  });

  for (const script of [START, OUTCOME]) {
    it(`${script} uses no lock, wait or ring replacement`, () => {
      const source = readFileSync(join(scripts, `${script}.sh`), 'utf8');
      expect(source).not.toMatch(/lock_parent|\bflock\b|ring_tmp|tail -50|\.lock\b|\bsleep\b/);
    });

    it(`${script} keeps both first rows while the creator is stopped before its rm`, async () => {
      const file = script === START ? starts : outcomes;
      // The first rm call belongs to the creator. Hold it until the competing hook has finished.
      wrapCommand(
        'rm',
        `if mkdir held 2>/dev/null; then
  i=0
  while [ ! -f finished ] && [ "$i" -lt 3000 ]; do
    "$REAL_SLEEP" 0.01
    i=$((i+1))
  done
  [ -f finished ] || : > timed-out
fi`
      );
      const first = run(script, { ...agent('a'), agent_type: 'a' });
      for (let i = 0; i < 3000 && !existsSync(join(dir, 'held')); i++) await Bun.sleep(10);
      expect(statSync(file).nlink).toBe(2);
      const second = await run(script, { ...agent('b'), agent_type: 'b' });
      const during = read(file).map((r) => r.agent_type);
      writeFileSync(join(dir, 'finished'), '');
      for (const r of [await first, second])
        expect([r.code, r.quiet, r.stderr]).toEqual([0, true, '']);
      expect(existsSync(join(dir, 'timed-out'))).toBe(false);
      expect(during).toEqual(['b']);
      expect(read(file).map((r) => r.agent_type)).toEqual(['b', 'a']);
    }, 60_000);

    it(`${script} recovers an empty file whose creator died before its rm`, async () => {
      const file = script === START ? starts : outcomes;
      writeFileSync(file, '');
      linkSync(file, `${file}.abc123`);
      linkPair(`${file}.def456`);
      expect((await run(script, agent('a'))).code).toBe(0);
      expect(read(file)).toHaveLength(1);
      expect(existsSync(`${file}.abc123`)).toBe(false);
      expect(statSync(`${file}.def456`).nlink).toBe(2);
    });

    for (const kind of ['foreign link', 'three links', 'symlink', 'fifo', 'other owner', 'dash']) {
      it(`${script} removes no fitting name when the state file is unusable: ${kind}`, async () => {
        const stateDir = kind === 'dash' ? '-state' : dir;
        const name = basename(script === START ? starts : outcomes);
        const file = join(dir, kind === 'dash' ? stateDir : '', name);
        mkdirSync(join(dir, '-state'));
        blockStateFile(kind, file);
        const before = readdirSync(dirname(file)).filter((n) => n.startsWith(name));
        const r = await run(script, agent('a'), now, stateDir);
        expect([r.code, r.stderr]).toEqual([0, '']);
        const after = readdirSync(dirname(file)).filter((n) => n.startsWith(name));
        expect(after.sort()).toEqual(before.sort());
        expect(after).toContain(`${name}.def456`);
      });
    }

    for (const content of ['', '{}\n']) {
      it(`${script} never writes to a file with a foreign name (${content.length} bytes)`, async () => {
        const file = script === START ? starts : outcomes;
        const other = join(dir, 'other');
        writeFileSync(other, content);
        linkSync(other, file);
        linkSync(other, `${file}.abc123`);
        expect((await run(script, agent('a'))).code).toBe(0);
        expect(readFileSync(other, 'utf8')).toBe(content);
        expect(statSync(other).nlink).toBe(3);
      });
    }

    for (const suffix of ['.abc123', '-other']) {
      it(`${script} does not write through a symbolic link to *${suffix}`, async () => {
        const file = script === START ? starts : outcomes;
        const target = `${file}${suffix}`;
        symlinkSync(target, file);
        expect((await run(script, agent('a'))).code).toBe(0);
        expect(existsSync(target)).toBe(false);
        writeFileSync(target, '');
        expect((await run(script, agent('b'))).code).toBe(0);
        expect(readFileSync(target, 'utf8')).toBe('');
        expect(lstatSync(file).isSymbolicLink()).toBe(true);
      });
    }

    it(`${script} leaves a FIFO closed and a missing parent missing`, async () => {
      const file = script === START ? starts : outcomes;
      expect(Bun.spawnSync(['mkfifo', file]).exitCode).toBe(0);
      expect((await run(script, agent('a'))).code).toBe(0);
      expect(lstatSync(file).isFIFO()).toBe(true);
      expect((await run(script, agent('b'), now, join(dir, 'missing'))).code).toBe(1);
      expect(existsSync(join(dir, 'missing'))).toBe(false);
    });
  }

  for (const restricted of [false, true]) {
    for (const initial of [0, 50]) {
      const path = restricted ? 'without perl and flock' : 'with default PATH';
      it(`keeps all 20 parallel pairs from ${initial} rows ${path}`, async () => {
        if (restricted) useMinimalPath();
        seedParallelFiles(initial);
        await checkParallelPairs(initial);
      }, 30_000);
    }
  }

  it('keeps 20 parallel pairs during first creation without perl or flock', async () => {
    useMinimalPath();
    await checkParallelPairs(0);
  }, 30_000);
});

/**
 * Puts a wrapper for a real command first on the hook's PATH. The command itself gets the PATH of
 * the test process: it can be a wrapper too (Claude Code puts one for rm on PATH) that looks for
 * the next command of that name, and with only our directory on PATH the two call each other.
 */
function wrapCommand(name: string, before = '') {
  const path = Bun.which(name);
  if (!path) throw new Error(`Missing ${name}`);
  const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
  writeFileSync(
    join(dir, name),
    `#!/bin/sh
${before}
PATH=${quote(process.env.PATH ?? '')}
export PATH
exec ${quote(path)} "$@"
`,
    { mode: 0o700 }
  );
}

/** Creates an empty file with an unrelated second name, so with a link count of 2. */
function linkPair(path: string) {
  writeFileSync(path, '');
  linkSync(path, `${path}-pair`);
}

/** Leaves a state file that no hook may use, next to names that look like temporary ones. */
function blockStateFile(kind: string, file: string) {
  linkPair(`${file}.def456`);
  if (kind === 'symlink') return symlinkSync(`${file}.def456`, file);
  if (kind === 'fifo') return expect(Bun.spawnSync(['mkfifo', file]).exitCode).toBe(0);
  writeFileSync(file, '');
  linkSync(file, `${file}${kind === 'foreign link' ? '-other' : '.abc123'}`);
  if (kind === 'foreign link') symlinkSync(file, `${file}.link00`);
  if (kind === 'three links') linkSync(file, `${file}-other`);
  if (kind === 'other owner') wrapCommand('id', 'echo 54321; exit 0');
}

function useMinimalPath() {
  hookPath = dir;
  for (const name of [
    'id',
    'find',
    'cat',
    'jq',
    'mktemp',
    'ln',
    'rm',
    'grep',
    'sed',
    'head',
    'tr',
    'wc',
    'tail',
    'mv',
  ]) {
    wrapCommand(name);
  }
  expect(Bun.which('perl', { PATH: hookPath })).toBeNull();
  expect(Bun.which('flock', { PATH: hookPath })).toBeNull();
}

function seedParallelFiles(initial: number) {
  const older = Array.from({ length: initial }, (_, i) => start(`older-${i}`, 4000));
  for (const file of [starts, outcomes]) {
    if (initial) seed(file, ...older);
    else writeFileSync(file, '');
  }
}

async function checkParallelPairs(initial: number) {
  const ids = Array.from({ length: 20 }, (_, i) => String(i + 1));
  const spawned = await Promise.all(ids.map((id) => run(START, agent(id), now - Number(id))));
  const stopped = await Promise.all(
    ids.map((id) => run(OUTCOME, { ...agent(id), last_assistant_message: id }))
  );
  expect([...spawned, ...stopped].every((r) => r.code === 0 && r.quiet && !r.stderr)).toBe(true);
  const startRows = read(starts);
  const outcomeRows = read(outcomes);
  expect([startRows.length, outcomeRows.length]).toEqual([initial + 20, initial + 20]);
  const original = Array.from({ length: initial }, (_, i) => start(`older-${i}`, 4000));
  expect(startRows.slice(0, initial)).toEqual(original);
  expect(outcomeRows.slice(0, initial)).toEqual(original);
  for (const id of ids) {
    expect(startRows.filter((r) => r.agent_id === id)).toHaveLength(1);
    const row = outcomeRows.find((r) => r.description === id);
    expect(row?.duration_seconds).toBe(Number(id));
    expect(Object.keys(row ?? {})).toEqual(fields);
  }
}

function setupStatus(status: string) {
  const path = state('env-status');
  const stateDir = status === 'refused' ? join(dir, 'missing') : dir;
  if (status === 'symlink') {
    writeFileSync(join(dir, 'target'), 'agent_teams=enabled\n');
    symlinkSync(join(dir, 'target'), path);
  } else if (status !== 'missing' && status !== 'refused') {
    writeFileSync(path, `agent_teams=${status}\n`);
  }
  return stateDir;
}

describe('Agent Teams confirmation', () => {
  for (const status of ['missing', 'refused', 'symlink', 'disabled', 'env-set', 'enabled']) {
    it(`${status} gates the first three calls and outcome inference`, async () => {
      const stateDir = setupStatus(status);
      const enabled = status === 'enabled';
      const messages = [];
      for (let i = 1; i <= 3; i++) {
        const r = await run(
          TEAMS,
          { tool_name: 'Agent', tool_input: { subagent_type: 'worker' } },
          now,
          stateDir
        );
        expect([r.code, r.stderr]).toEqual([0, '']);
        messages.push(Boolean(r.stdout));
        if (r.stdout)
          expect(JSON.parse(r.stdout).hookSpecificOutput.additionalContext).toContain(
            'Agent/Task tool call #2'
          );
      }
      expect(messages).toEqual([false, enabled, false]);
      expect(existsSync(state('task-count'))).toBe(enabled);
      if (enabled) expect(readFileSync(state('task-count'), 'utf8')).toBe('3\n');
      await run(OUTCOME, agent('a'));
      expect(read(outcomes)[0]?.pattern_used).toBe(enabled ? 'parallel' : 'unknown');
    });
  }

  it.skipIf(process.getuid?.() === 0)('an unreadable status leaves the counter alone', async () => {
    writeFileSync(state('env-status'), 'agent_teams=enabled\n');
    chmodSync(state('env-status'), 0);
    writeFileSync(state('task-count'), '3\n');
    const result = await run(TEAMS, { tool_input: {} });
    expect([result.code, result.stdout, result.stderr]).toEqual([0, '', '']);
    expect(readFileSync(state('task-count'), 'utf8')).toBe('3\n');
  });
});
