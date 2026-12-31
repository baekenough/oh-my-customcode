import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * session-env-check.sh (v2.0.51): stderr of a hook that exits 0 is shown nowhere, so the start report
 * is gone, and with it the `gh` query. What is left: the state file that agent-teams-advisor.sh reads,
 * the notice about a refused state directory (model) and the one about an old Claude Code (person).
 * PATH holds only links to system tools and stubs; every stub leaves a line in calls.log.
 */

const SCRIPTS = resolve(import.meta.dir, '../../../templates/.claude/hooks/scripts');
const HOOK = join(SCRIPTS, 'session-env-check.sh');
const READER = join(SCRIPTS, 'agent-teams-advisor.sh');
const SYSTEM_TOOLS =
  'bash jq cat cut grep rm mktemp mkdir mv find id getconf ls ln awk sed cksum basename dirname wc tr';

let lab: string;
let bin: string;
let state: string;

beforeEach(() => {
  lab = mkdtempSync(join(tmpdir(), 'omcc-env-notice-'));
  bin = join(lab, 'bin');
  state = join(lab, 'state');
  for (const dir of [bin, state, join(lab, 'home')]) mkdirSync(dir, { mode: 0o700 });
  for (const name of SYSTEM_TOOLS.split(' ')) {
    const real = Bun.which(name);
    if (real) symlinkSync(real, join(bin, name));
  }
  for (const name of ['gh', 'git', 'codex', 'gemini', 'curl']) stub(name, 'exit 0');
  claude('2.1.62');
});
afterEach(() => {
  rmSync(lab, { recursive: true, force: true });
});

function stub(name: string, body: string): void {
  writeFileSync(join(bin, name), `#!/bin/bash\necho ${name} >> '${lab}/calls.log'\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
}
const claude = (version: string) => stub('claude', `echo "${version} (Claude Code)"`);
const calls = (): string[] =>
  existsSync(join(lab, 'calls.log'))
    ? readFileSync(join(lab, 'calls.log'), 'utf-8').trimEnd().split('\n')
    : [];

function run(script: string, input: string, env: Record<string, string> = {}) {
  const child = spawnSync(join(bin, 'bash'), [script], {
    input,
    cwd: lab,
    env: { PATH: bin, HOME: join(lab, 'home'), OMCUSTOM_STATE_DIR: state, ...env },
    encoding: 'utf-8',
  });
  expect({ status: child.status, stderr: child.stderr }).toEqual({ status: 0, stderr: '' });
  return child.stdout;
}

interface Answer {
  systemMessage?: string;
  hookSpecificOutput?: { hookEventName: string; additionalContext: string };
}

/** One session start. stdout is empty or exactly one JSON object. */
function start(
  payload: Record<string, unknown> = {},
  env: Record<string, string> = {}
): Answer | undefined {
  const input = {
    hook_event_name: 'SessionStart',
    source: 'startup',
    session_id: 's1',
    ...payload,
  };
  const stdout = run(HOOK, JSON.stringify(input), env);
  if (stdout === '') return undefined;
  expect(stdout.trimEnd().split('\n')).toHaveLength(1);
  return JSON.parse(stdout) as Answer;
}

const statusFile = () => join(state, `.claude-env-status-${process.pid}`);
const NOTICE =
  '[omcustom] Claude Code v2.1.62 is older than v2.1.63, which the omcustom hooks need. To update: claude update';

describe('session-env-check.sh: an old Claude Code', () => {
  it('tells the person, once per session', () => {
    expect(start()).toEqual({ systemMessage: NOTICE });
    expect(start()).toBeUndefined();
    expect(start({ source: 'resume' })).toBeUndefined();
    expect(start({ session_id: 's2', source: 'resume' })).toEqual({ systemMessage: NOTICE });
    // A fork is a session of its own
    expect(start({ session_id: 's3', source: 'fork' })).toEqual({ systemMessage: NOTICE });
    expect(start({ session_id: 's3', source: 'fork' })).toBeUndefined();
  });

  it.each([
    'compact',
    'clear',
  ])('says nothing after %s and does not ask for the version', (source) => {
    expect(start({ source })).toBeUndefined();
    expect(calls()).toEqual([]);
  });

  it.each([
    ['2.1.62', true],
    ['2.1.63', false],
    ['2.1.100', false],
    ['1.9.99', true],
    ['3.0.0', false],
    ['no version', false],
  ])('%s: notice %p', (version, told) => {
    claude(version);
    expect(start()?.systemMessage !== undefined).toBe(told);
  });

  it('says nothing when claude is missing or fails, whatever it prints (F-05)', () => {
    stub('claude', 'echo "shim 0.1.0: not configured"; exit 1');
    expect(start()).toBeUndefined();
    rmSync(join(bin, 'claude'));
    expect(start()).toBeUndefined();
  });

  it.each([
    ['no session id', { session_id: undefined }],
    ['a session id that leaves the folder', { session_id: '../x' }],
    ['a session id that is no name', { session_id: 'a b' }],
  ])('%s: only the start of a session speaks, and nothing is left behind', (_label, payload) => {
    expect(start(payload)).toEqual({ systemMessage: NOTICE });
    expect(start({ ...payload, source: 'resume' })).toBeUndefined();
    expect(readdirSync(state)).toEqual([`.claude-env-status-${process.pid}`]);
    expect(existsSync(join(lab, 'x'))).toBe(false);
  });
});

describe('session-env-check.sh: a notice that was not shown', () => {
  it('is given at the next start (L4)', () => {
    // jq fails only where the notice is built.
    const jq = Bun.which('jq') ?? 'jq';
    rmSync(join(bin, 'jq'));
    writeFileSync(
      join(bin, 'jq'),
      `#!/bin/bash\ncase "$*" in *systemMessage*) exit 5 ;; esac\nexec '${jq}' "$@"\n`
    );
    chmodSync(join(bin, 'jq'), 0o755);
    expect(start()).toBeUndefined();
    rmSync(join(bin, 'jq'));
    symlinkSync(jq, join(bin, 'jq'));
    expect(start()).toEqual({ systemMessage: NOTICE });
    expect(start()).toBeUndefined();
  });
});

describe('session-env-check.sh: silence', () => {
  it('a usual start prints nothing and asks neither gh nor git', () => {
    claude('2.1.358');
    writeFileSync(join(lab, '.omcustomrc.json'), '{ "version": "0.0.1" }');
    expect(start()).toBeUndefined();
    expect(calls()).toEqual(['claude']);
    expect(readdirSync(join(lab, 'home'))).toEqual([]);
  });

  it.each(['', '[]', 'not json', '{}'])('stdin %j is never echoed', (input) => {
    claude('2.1.358');
    expect(run(HOOK, input)).toBe('');
  });

  it('without jq it still writes the state file', () => {
    rmSync(join(bin, 'jq'));
    expect(start()).toBeUndefined();
    expect(readFileSync(statusFile(), 'utf-8')).toBe('agent_teams=disabled\n');
  });
});

describe('session-env-check.sh: the state file for agent-teams-advisor.sh', () => {
  it.each([
    ['disabled', {}],
    ['env-set', { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' }],
    ['enabled', { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1', OMCUSTOM_AGENT_TEAMS_VERIFIED: '1' }],
    ['disabled', { OMCUSTOM_AGENT_TEAMS_VERIFIED: '1' }],
  ] as Array<[string, Record<string, string>]>)('%s for %j, also after compact', (value, env) => {
    start({ source: 'compact' }, env);
    expect(readFileSync(statusFile(), 'utf-8')).toBe(`agent_teams=${value}\n`);
    // The reader goes on (and counts the call) only for `enabled`.
    const call = { tool_name: 'Agent', tool_input: { subagent_type: 'x', description: 'y' } };
    run(READER, JSON.stringify({ hook_event_name: 'PreToolUse', session_id: 's1', ...call }), env);
    expect(readdirSync(state).length > 1).toBe(value === 'enabled');
  });
});

describe('session-env-check.sh: a refused state directory', () => {
  // `id` without an answer is a refusal on every system.
  const refuse = () => {
    rmSync(join(bin, 'id'));
    stub('id', 'exit 1');
  };

  it.each([
    '2.1.62',
    '2.1.358',
  ])('tells the model only that, also with version %s (L5)', (version) => {
    refuse();
    claude(version);
    for (const source of ['startup', 'startup', 'resume']) {
      const answer = start({ source }, { OMCUSTOM_STATE_DIR: '' });
      expect(Object.keys(answer ?? {})).toEqual(['hookSpecificOutput']);
      expect(answer?.hookSpecificOutput?.hookEventName).toBe('SessionStart');
      expect(answer?.hookSpecificOutput?.additionalContext).toContain(
        'the uid is unavailable (id -u failed).'
      );
    }
    expect(calls()).not.toContain('claude');
  });
});
