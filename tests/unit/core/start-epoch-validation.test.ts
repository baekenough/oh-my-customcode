import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// #1884 item 6: a start_epoch that is not a positive decimal integer without a leading zero
// must take the "no start record" path. Before the fix "" made bash arithmetic read it as 0 and
// the recorded duration became now_epoch (about 1.79e9).

const SCRIPTS_DIR = resolve(import.meta.dir, '../../../templates/.claude/hooks/scripts');
const RECORDER = join(SCRIPTS_DIR, 'task-outcome-recorder.sh');

// The recorder keys its state by $PPID. The test spawns bash directly from this bun
// process, so $PPID is process.pid. #2048: every run gets OMCUSTOM_STATE_DIR = STATE_DIR, a
// per-file sandbox, so the real per-user state directory is never touched.
const STATE_DIR = mkdtempSync(join(tmpdir(), 'omcc-start-epoch-state-'));
const START_FILE = `${STATE_DIR}/.claude-agent-starts-${process.pid}`;
const OUTCOME_FILE = `${STATE_DIR}/.claude-task-outcomes-${process.pid}`;
const TASK_COUNT_FILE = `${STATE_DIR}/.claude-task-count-${process.pid}`;
const STATE_FILES = [START_FILE, OUTCOME_FILE, TASK_COUNT_FILE];

const INVALID_VALUES = [
  '',
  '0',
  'null',
  'abc',
  '1792939922.5',
  '09',
  '-5',
  '18446744073709551617',
  '123\n',
];

let home: string;

function cleanup(): void {
  for (const f of STATE_FILES) rmSync(f, { force: true });
}

beforeEach(() => {
  cleanup();
  home = mkdtempSync(join(tmpdir(), 'omcc-start-epoch-home-'));
});

afterEach(() => {
  cleanup();
  rmSync(home, { recursive: true, force: true });
});

afterAll(() => {
  rmSync(STATE_DIR, { recursive: true, force: true });
});

interface ScriptResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

function run(script: string, stdin: string): Promise<ScriptResult> {
  return new Promise((resolve_) => {
    const child = spawn('bash', [script], {
      env: { ...process.env, HOME: home, OMCUSTOM_STATE_DIR: STATE_DIR },
      cwd: tmpdir(),
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c: string) => {
      stdout += c;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c: string) => {
      stderr += c;
    });
    child.on('close', (code: number | null) => {
      resolve_({ stdout, stderr, exitCode: code ?? -1 });
    });
    child.stdin.write(stdin);
    child.stdin.end();
  });
}

const STOP_PAYLOAD = JSON.stringify({
  session_id: 'probe-session',
  agent_id: 'id-epoch-probe',
  agent_type: 'epoch-probe',
});

function startLine(agentType: string, startEpoch: string, id = agentType): string {
  return `${JSON.stringify({
    agent_type: agentType,
    start_epoch: startEpoch,
    session_id: 'probe-session',
    agent_id: `id-${id}`,
  })}\n`;
}

async function lastDuration(file: string): Promise<number | undefined> {
  let text: string;
  try {
    text = await readFile(file, 'utf-8');
  } catch {
    return undefined;
  }
  const lines = text.trim().split('\n').filter(Boolean);
  if (lines.length === 0) return undefined;
  return JSON.parse(lines[lines.length - 1] as string).duration_seconds as number;
}

describe('#1884: task-outcome-recorder.sh start_epoch validation', () => {
  it('records a positive duration for a valid epoch', async () => {
    const now = Math.floor(Date.now() / 1000);
    await writeFile(
      START_FILE,
      startLine('epoch-probe', String(now - 100)) +
        startLine('epoch-probe', String(now - 5), 'another-id')
    );
    const result = await run(RECORDER, STOP_PAYLOAD);
    expect(result.exitCode).toBe(0);
    const duration = await lastDuration(OUTCOME_FILE);
    expect(duration).toBeGreaterThanOrEqual(95);
    expect(duration).toBeLessThan(1000);
  });

  for (const value of INVALID_VALUES) {
    it(`start_epoch ${JSON.stringify(value)} gives rc 0 and duration 0`, async () => {
      await writeFile(
        START_FILE,
        startLine('epoch-probe', '1800') + startLine('epoch-probe', value)
      );
      const result = await run(RECORDER, STOP_PAYLOAD);
      expect(result.exitCode).toBe(0);
      expect(await lastDuration(OUTCOME_FILE)).toBe(0);
    });
  }
});

it('ignores an old row without an agent ID even when its session and type match', async () => {
  const row = JSON.stringify({
    session_id: 'probe-session',
    agent_type: 'epoch-probe',
    start_epoch: '1000',
  });
  await writeFile(START_FILE, row);
  expect((await run(RECORDER, STOP_PAYLOAD)).exitCode).toBe(0);
  expect(await lastDuration(OUTCOME_FILE)).toBe(0);
  expect(await readFile(START_FILE, 'utf8')).toBe(row);
});
