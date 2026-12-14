/**
 * #2021 lane A2: parseOutcomeFile() reads the hook outcome log only through the guarded reader.
 * Every case runs in a mkdtemp sandbox via OMCUSTOM_STATE_DIR / OMCUSTOM_TASK_OUTCOMES_FILE;
 * nothing is written to /tmp. The FIFO case runs in a child process with a timeout.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseOutcomeFile } from '../collect/outcome-parser.js';

const COLLECT_DIR = resolve(import.meta.dir, '../collect');
const ENV_NAMES = ['OMCUSTOM_STATE_DIR', 'OMCUSTOM_TASK_OUTCOMES_FILE'] as const;

let sandbox: string;
const savedEnv = new Map<string, string | undefined>();

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'omc-outcome-parser-'));
  for (const name of ENV_NAMES) {
    savedEnv.set(name, process.env[name]);
    delete process.env[name];
  }
  process.env.OMCUSTOM_STATE_DIR = sandbox;
});

afterEach(() => {
  for (const name of ENV_NAMES) {
    const value = savedEnv.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(sandbox, { recursive: true, force: true });
});

const line = (agent: string) =>
  JSON.stringify({ timestamp: '2026-01-02T03:04:05Z', agent_type: agent, outcome: 'success' });

describe('parseOutcomeFile', () => {
  it('reads <OMCUSTOM_STATE_DIR>/.claude-task-outcomes-<ppid> and skips malformed lines', () => {
    writeFileSync(
      join(sandbox, '.claude-task-outcomes-42'),
      `${line('a')}\nnot json\n\n${line('b')}\n`
    );
    const records = parseOutcomeFile('42');
    expect(records.map((r) => r.agent_type)).toEqual(['a', 'b']);
  });

  it('returns [] for a missing, empty or whitespace-only file', () => {
    expect(parseOutcomeFile('42')).toEqual([]);
    writeFileSync(join(sandbox, '.claude-task-outcomes-42'), '  \n\n');
    expect(parseOutcomeFile('42')).toEqual([]);
  });

  it('a 0755 OMCUSTOM_STATE_DIR override is read verbatim (#2021 semantics)', () => {
    writeFileSync(join(sandbox, '.claude-task-outcomes-42'), `${line('a')}\n`);
    chmodSync(sandbox, 0o755);
    expect(parseOutcomeFile('42').map((r) => r.agent_type)).toEqual(['a']);
  });

  it('computed default (#2048): read from a 0700 omcustom-state-<uid> dir, [] once it is 0755', () => {
    delete process.env.OMCUSTOM_STATE_DIR;
    const uid = process.getuid?.() ?? 0;
    const dir = join(sandbox, `omcustom-state-${uid}`);
    mkdirSync(dir);
    chmodSync(dir, 0o700);
    writeFileSync(join(dir, '.claude-task-outcomes-42'), `${line('a')}\n`);
    // injected getconf base = sandbox, so the default path is exercised without touching the real one
    const deps = { env: {}, platform: 'darwin', getconf: () => `${sandbox}/\n` } as const;
    expect(parseOutcomeFile('42', deps).map((r) => r.agent_type)).toEqual(['a']); // positive
    chmodSync(dir, 0o755);
    expect(parseOutcomeFile('42', deps)).toEqual([]); // negative: group/other bits set
    chmodSync(dir, 0o700);
    expect(parseOutcomeFile('42', { ...deps, getconf: () => null })).toEqual([]); // getconf failure
  });

  it('OMCUSTOM_TASK_OUTCOMES_FILE wins over the state directory name', () => {
    writeFileSync(join(sandbox, '.claude-task-outcomes-42'), `${line('scanned')}\n`);
    const chosen = join(sandbox, 'chosen.jsonl');
    writeFileSync(chosen, `${line('chosen')}\n`);
    process.env.OMCUSTOM_TASK_OUTCOMES_FILE = chosen;
    expect(parseOutcomeFile('42').map((r) => r.agent_type)).toEqual(['chosen']);
  });

  it('does not read a mktemp sibling of the real file name', () => {
    writeFileSync(join(sandbox, '.claude-task-outcomes-42.AbCdEf'), `${line('sibling')}\n`);
    expect(parseOutcomeFile('42')).toEqual([]);
  });

  it('refuses a symlink, a directory and a hard link planted at the outcome path', () => {
    const victim = join(sandbox, 'victim.jsonl');
    writeFileSync(victim, `${line('victim')}\n`);
    symlinkSync(victim, join(sandbox, '.claude-task-outcomes-1'));
    expect(parseOutcomeFile('1')).toEqual([]);

    mkdirSync(join(sandbox, '.claude-task-outcomes-2'));
    expect(parseOutcomeFile('2')).toEqual([]);

    linkSync(victim, join(sandbox, '.claude-task-outcomes-3'));
    expect(parseOutcomeFile('3')).toEqual([]);
  });

  it('refuses an oversized file (over 1 MiB)', () => {
    writeFileSync(
      join(sandbox, '.claude-task-outcomes-5'),
      `${line('a')}\n${' '.repeat(1_048_576)}`
    );
    expect(parseOutcomeFile('5')).toEqual([]);
  });

  it('does not hang on a FIFO at the outcome path: [] within the child timeout', () => {
    const fifo = join(sandbox, '.claude-task-outcomes-7');
    expect(spawnSync('mkfifo', [fifo]).status).toBe(0);
    const script = `
      (async () => {
        const mod = await import(process.argv[1]);
        const started = Date.now();
        const records = mod.parseOutcomeFile('7');
        console.log(JSON.stringify({ n: records.length, ms: Date.now() - started }));
      })();
    `;
    const child = spawnSync(
      process.execPath,
      ['-e', script, join(COLLECT_DIR, 'outcome-parser.ts')],
      {
        encoding: 'utf8',
        timeout: 8000,
        env: { ...process.env, OMCUSTOM_STATE_DIR: sandbox },
      }
    );
    expect(child.signal).toBeNull();
    expect(child.status).toBe(0);
    const out = JSON.parse(child.stdout.trim()) as { n: number; ms: number };
    expect(out.n).toBe(0);
    expect(out.ms).toBeLessThan(1000);
  });
});
