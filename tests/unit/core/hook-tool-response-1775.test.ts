import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { envWithoutGit } from '../../helpers/git-env.js';

// #1775: PostToolUse carries `tool_response`, never `tool_output` (probe: CC 2.1.310, `claude -p`, one
// run), and no error flag. Since v2.0.52 the hook looks at the call only: neither shape of the result
// decides anything, and no text of it is stored. Failures: repeated-failure-advisor.test.ts.
const SCRIPTS_DIR = resolve(import.meta.dir, '../../../templates/.claude/hooks/scripts');
const STUCK = resolve(SCRIPTS_DIR, 'stuck-detector.sh');

let rt: string;
let historyFile: string;

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  // GIT_* stripping is the shared helper tests/helpers/git-env.ts.
  const e = envWithoutGit({
    alsoDrop: ['OMCUSTOM_STUCK_HISTORY_FILE'],
    dropPrefixes: ['BASH_FUNC_'],
  });
  return {
    ...e,
    HOME: join(rt, 'home'),
    TMPDIR: join(rt, 'tmp'),
    // #2048: the perf log and any other state stay in the sandbox, not the per-user state dir.
    OMCUSTOM_STATE_DIR: join(rt, 'tmp'),
    OMCUSTOM_STUCK_HISTORY_FILE: historyFile,
    ...extra,
  };
}

function runStuck(payload: unknown) {
  const input = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return spawnSync('bash', [STUCK], { input, env: env(), encoding: 'utf-8' });
}

function lastEntry(): Record<string, string> {
  const lines = readFileSync(historyFile, 'utf-8').trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

const bashInput = { command: 'cat absent' };
// Probe-shaped Bash tool_response (keys as measured in the PostToolUse dump).
const bashResponse = (stdout: string) => ({
  interrupted: false,
  isImage: false,
  noOutputExpected: false,
  stderr: '',
  stdout,
});

describe('#1775 stuck-detector.sh and the result of a call', () => {
  beforeEach(() => {
    rt = mkdtempSync(join(tmpdir(), 'omcc-1775-'));
    for (const d of ['home', 'tmp']) mkdirSync(join(rt, d));
    historyFile = join(rt, 'history.jsonl');
  });
  afterEach(() => rmSync(rt, { recursive: true, force: true }));

  const edit = { file_path: '/x.ts', old_string: 'a' };
  it.each([
    ['the measured shape of Bash', 'Bash', bashInput, { tool_response: bashResponse('RESULT') }],
    ['the shape of Write', 'Write', edit, { tool_response: { type: 'update', content: 'RESULT' } }],
    [
      'a flag in tool_response',
      'Bash',
      bashInput,
      { tool_response: { is_error: true, stdout: 'RESULT' } },
    ],
    [
      'a flag in tool_output',
      'Bash',
      bashInput,
      { tool_output: { is_error: true, output: 'RESULT' } },
    ],
    ['a text', 'Bash', bashInput, { tool_response: 'RESULT' }],
    ['a number', 'Bash', bashInput, { tool_response: 42 }],
    ['a list', 'Bash', bashInput, { tool_response: ['RESULT'] }],
    ['a boolean', 'Bash', bashInput, { tool_response: true }],
  ])('%s: the entry describes the call, not its result', (_label, tool_name, tool_input, result) => {
    const r = runStuck({ tool_name, tool_input, ...result });
    expect([r.status, r.stdout, r.stderr]).toEqual([0, '', '']);
    expect(readFileSync(historyFile, 'utf-8')).not.toContain('RESULT');
    expect(lastEntry()).toEqual({
      timestamp: expect.any(String),
      tool: tool_name,
      path: tool_name === 'Bash' ? bashInput.command : edit.file_path,
      edit_hash: tool_name === 'Bash' ? '' : '1#a',
      readonly: tool_name === 'Bash' ? 'true' : 'false',
    });
  });

  it('five equal flagged failures of a read-only command neither block nor advise', () => {
    for (let i = 0; i < 5; i++) {
      const r = runStuck({
        tool_name: 'Bash',
        tool_input: bashInput,
        tool_response: { is_error: true, stdout: 'the same error' },
      });
      expect([r.status, r.stdout, r.stderr]).toEqual([0, '', '']);
    }
  });
});
