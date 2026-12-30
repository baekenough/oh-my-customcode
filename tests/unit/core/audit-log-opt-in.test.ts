/**
 * audit-log.sh is opt-in: OMCUSTOM_AUDIT_LOG=1 or =on records Edit, Write, Bash and Agent calls in
 * ~/.claude/audit.jsonl. Any other value drains stdin and leaves: no output, no file, no jq.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { envWithoutGit } from '../../helpers/git-env';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const HOOK = join(REPO_ROOT, 'templates/.claude/hooks/scripts/audit-log.sh');
const ROTATE_ABOVE = 10_485_760;
/** Commands the off state must not start; `cat` is the one it needs. */
const COUNTED = ['jq', 'date', 'id', 'find', 'getconf', 'mkdir', 'stat', 'mktemp', 'cat'] as const;

interface Run {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

let bin: string;
let root: string;
let home: string;
let state: string;
let startLog: string;

// Once per file: macOS checks each new executable at its first start (about 0.2 s per stub).
beforeAll(() => {
  bin = mkdtempSync(join(tmpdir(), 'omcc-audit-opt-in-bin-'));
  for (const name of COUNTED) {
    const real = Bun.which(name);
    if (real === null) continue;
    const stub = join(bin, name);
    writeFileSync(stub, `#!/bin/bash\necho ${name} >> "$START_LOG"\nexec '${real}' "$@"\n`);
    chmodSync(stub, 0o755);
  }
});

afterAll(() => {
  rmSync(bin, { recursive: true, force: true });
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'omcc-audit-opt-in-'));
  home = join(root, 'home');
  state = join(root, 'state');
  startLog = join(root, 'starts');
  for (const dir of [home, state]) mkdirSync(dir);
  writeFileSync(startLog, '');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Runs the hook; `value` is OMCUSTOM_AUDIT_LOG, `undefined` leaves it unset. */
function run(value: string | undefined, input: string): Run {
  const env: Record<string, string | undefined> = {
    ...envWithoutGit({ alsoDrop: ['BASH_ENV', 'ENV'], dropPrefixes: ['OMCUSTOM_'] }),
    HOME: home,
    PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
    OMCUSTOM_STATE_DIR: state,
    START_LOG: startLog,
  };
  if (value !== undefined) env.OMCUSTOM_AUDIT_LOG = value;
  const p = Bun.spawnSync(['bash', HOOK], {
    stdin: new TextEncoder().encode(input),
    stdout: 'pipe',
    stderr: 'pipe',
    env,
    cwd: root,
  });
  return { exitCode: p.exitCode, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

const logPath = (): string => join(home, '.claude', 'audit.jsonl');
const starts = (): string[] => readFileSync(startLog, 'utf-8').split('\n').filter(Boolean);
const bash = (command: string, response: unknown = { stdout: '', interrupted: false }): string =>
  JSON.stringify({ tool_name: 'Bash', tool_input: { command }, tool_response: response });
const loggedPath = (): string => {
  const lines = readFileSync(logPath(), 'utf-8').trimEnd().split('\n');
  expect(lines).toHaveLength(1);
  return (JSON.parse(lines[0]) as { path: string }).path;
};

describe('audit-log.sh off (the default)', () => {
  it.each([
    [undefined],
    [''],
    ['0'],
    ['off'],
    ['false'],
    ['true'],
    ['ON'],
    ['yes'],
    [' 1'],
  ])('OMCUSTOM_AUDIT_LOG=%p writes nothing and starts only cat', (value) => {
    expect(run(value, bash('git status'))).toEqual({ exitCode: 0, stdout: '', stderr: '' });
    expect(readdirSync(home)).toEqual([]);
    expect(readdirSync(state)).toEqual([]);
    expect(starts()).toEqual(['cat']);
  });

  it('leaves existing log files alone, also one that is due for rotation', () => {
    mkdirSync(join(home, '.claude'));
    writeFileSync(logPath(), Buffer.alloc(ROTATE_ABOVE + 1, 'a'));
    writeFileSync(`${logPath()}.20261123052850`, 'old\n');
    const before = statSync(logPath());
    expect(run(undefined, bash('git status')).exitCode).toBe(0);
    expect(readdirSync(join(home, '.claude')).sort()).toEqual([
      'audit.jsonl',
      'audit.jsonl.20261123052850',
    ]);
    expect(statSync(logPath()).size).toBe(before.size);
    expect(statSync(logPath()).mtimeMs).toBe(before.mtimeMs);
  });

  // Claude Code reports a hook that closes stdin before the whole input is written (EPIPE).
  it('reads an input larger than the pipe buffer to the end', () => {
    const input = bash('x', { stdout: 'y'.repeat(1_000_000) });
    const program = 'set -o pipefail; printf "%s" "$(<"$2")" | bash "$1"; echo "rc $?"';
    const file = join(root, 'input');
    writeFileSync(file, input);
    const p = Bun.spawnSync(['bash', '-c', program, 'bash', HOOK, file], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { HOME: home, PATH: process.env.PATH ?? '', OMCUSTOM_STATE_DIR: state },
    });
    expect(p.stdout.toString()).toBe('rc 0\n');
    expect(p.stderr.toString()).toBe('');
  });
});

describe('audit-log.sh on', () => {
  it.each([['1'], ['on']])('OMCUSTOM_AUDIT_LOG=%p appends one entry with one jq', (value) => {
    const input = bash('git status');
    expect(run(value, input)).toEqual({ exitCode: 0, stdout: `${input}\n`, stderr: '' });
    const raw = readFileSync(logPath(), 'utf-8');
    expect(raw.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ/, 'T')).toBe(
      `{"timestamp":"T","tool":"Bash","path":"git status","agent_type":"unknown","model":"unknown","outcome":"success","session_ppid":"${process.pid}"}\n`
    );
    expect(starts().filter((name) => name === 'jq')).toEqual(['jq']);
    run(value, input);
    expect(readFileSync(logPath(), 'utf-8').trimEnd().split('\n')).toHaveLength(2);
  });

  it.each([
    ['quotes, backslashes and inner newlines', 'a "b" \\ \'c\'\n\nd', 'a "b" \\ \'c\'\n\nd'],
    ['trailing newlines dropped', 'a\n\n', 'a'],
    ['200 bytes kept', 'x'.repeat(200), 'x'.repeat(200)],
    ['201 bytes cut', 'x'.repeat(201), 'x'.repeat(200)],
    ['a 3-byte character cut in the middle', '가'.repeat(70), `${'가'.repeat(66)}\ufffd`],
    ['a 4-byte character cut in the middle', `x${'😀'.repeat(60)}`, `x${'😀'.repeat(49)}\ufffd`],
    ['a cut between characters', `xx${'가'.repeat(70)}`, `xx${'가'.repeat(66)}`],
    ['a command larger than the pipe buffer', 'x'.repeat(300_000), 'x'.repeat(200)],
  ])('path field: %s', (_label, command, expected) => {
    expect(run('1', bash(command)).exitCode).toBe(0);
    expect(loggedPath()).toBe(expected);
  });

  it.each([
    [ROTATE_ABOVE - 1_000, false],
    [ROTATE_ABOVE, true],
  ])('a log of %p bytes before the entry: rotated %p', (size, rotated) => {
    mkdirSync(join(home, '.claude'));
    writeFileSync(logPath(), Buffer.alloc(size, 'a'));
    expect(run('1', bash('git status')).exitCode).toBe(0);
    const names = readdirSync(join(home, '.claude'));
    expect(existsSync(logPath())).toBe(!rotated);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(rotated ? /^audit\.jsonl\.\d{14}$/ : /^audit\.jsonl$/);
    expect(statSync(join(home, '.claude', names[0])).size).toBeGreaterThan(size);
  });

  it('writes nothing for an input that is not a JSON object', () => {
    for (const input of ['', 'x', '[]', '{} x', '{"a":']) {
      expect(run('1', input)).toEqual({ exitCode: 0, stdout: '', stderr: '' });
    }
    expect(existsSync(logPath())).toBe(false);
  });
});
