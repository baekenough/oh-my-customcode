import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * repeated-failure-advisor.sh: PostToolUseFailure on Edit, Write and Bash (v2.0.52, 8.3).
 *
 * The payloads have the shape of a real event as written down in failure-ledger.sh and
 * subagent-failure-advisor.sh: top-level `error` (text) and `is_interrupt`, no `tool_response`.
 */

const SCRIPT = resolve(
  import.meta.dir,
  '../../../templates/.claude/hooks/scripts/repeated-failure-advisor.sh'
);
const TOOLS =
  'bash sh env jq cat date tail head cut wc grep cksum mktemp mkdir mv rm find id getconf ls ln awk perl';
const TEXT =
  '[Repeated Failure] The same call failed with the same error 3 times in the last 10 failures. ' +
  'Change the approach instead of repeating it.';
const HINT = `${JSON.stringify({
  hookSpecificOutput: { hookEventName: 'PostToolUseFailure', additionalContext: TEXT },
})}\n`;

let lab: string;
let bin: string;
let state: string;

beforeEach(() => {
  lab = realpathSync(mkdtempSync(join(tmpdir(), 'omcc repeated (')));
  bin = join(lab, 'bin');
  state = join(lab, 'state');
  for (const dir of [bin, state, join(lab, 'home')]) mkdirSync(dir, { mode: 0o700 });
  for (const name of TOOLS.split(' ')) {
    const real = Bun.which(name);
    if (real) symlinkSync(real, join(bin, name));
  }
});
afterEach(() => {
  chmodSync(state, 0o700);
  rmSync(lab, { recursive: true, force: true });
});

function stub(name: string, body: string): void {
  rmSync(join(bin, name), { force: true });
  writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
}

const environment = (env: Record<string, string> = {}) => ({
  PATH: bin,
  HOME: join(lab, 'home'),
  TMPDIR: lab,
  LANG: 'en_US.UTF-8',
  OMCUSTOM_STATE_DIR: state,
  ...env,
});

function runRaw(input: string, env: Record<string, string> = {}): string {
  const child = spawnSync('/bin/bash', [SCRIPT], {
    input,
    env: environment(env),
    cwd: lab,
    encoding: 'utf-8',
    timeout: 20_000,
  });
  // Whatever happens: exit code 0 and an empty stderr.
  expect({ code: child.status, stderr: child.stderr }).toEqual({ code: 0, stderr: '' });
  return child.stdout;
}

const failure = (more: Record<string, unknown> = {}): string =>
  JSON.stringify({
    session_id: 'session-1',
    transcript_path: '/x/session-1.jsonl',
    cwd: '/x',
    permission_mode: 'default',
    hook_event_name: 'PostToolUseFailure',
    tool_name: 'Bash',
    tool_input: { command: 'make build', description: 'Build' },
    tool_use_id: 'toolu_01',
    error: 'Exit code 2\nmake: *** No rule to make target SECRET-WORD.  Stop.',
    is_interrupt: false,
    duration_ms: 12,
    ...more,
  });
const run = (more: Record<string, unknown> = {}, env: Record<string, string> = {}) =>
  runRaw(failure(more), env);
const times = (count: number, more: Record<string, unknown> = {}) =>
  Array.from({ length: count }, () => run(more));
const other = (i: number) => ({ tool_input: { command: `other ${i}` } });

const logs = () =>
  readdirSync(state)
    .filter((name) => /^\.claude-failures-[\d-]+$/.test(name))
    .map((name) => readFileSync(join(state, name), 'utf-8'));

describe('repeated-failure-advisor.sh: when it speaks', () => {
  it('at the third equal failure, once, as one JSON object for this event', () => {
    expect(times(5)).toEqual(['', '', HINT, '', '']);
  });

  it('with other failures in between, while three are among the last ten', () => {
    run();
    run();
    for (let i = 0; i < 7; i++) expect(run(other(i))).toBe('');
    expect(run()).toBe(HINT);
  });

  it('not when the first of the three is older than the last ten', () => {
    run();
    run();
    for (let i = 0; i < 8; i++) run(other(i));
    expect(run()).toBe('');
  });

  it.each([
    ['another command', { tool_input: { command: 'make test' } }],
    ['another error', { error: 'Exit code 1' }],
    ['another tool', { tool_name: 'Write', tool_input: { file_path: 'make build' } }],
    ['another session', { session_id: 'session-2' }],
  ])('%s is another failure', (_label, more) => {
    expect([...times(2), ...times(2, more)]).toEqual(['', '', '', '']);
  });

  it.each(['Edit', 'Write'])('%s: the file is the target', (tool_name) => {
    const at = (file_path: string) => ({ tool_name, tool_input: { file_path, content: 'x' } });
    const seen = [run(at('/a')), run(at('/b')), run(at('/a')), run(at('/b')), run(at('/a'))];
    expect(seen).toEqual(['', '', '', '', HINT]);
  });

  it('white space does not make a difference, letters do', () => {
    run({ error: 'Exit code 2\n\n no  rule' });
    run({ error: 'Exit code 2 no rule' });
    expect(run({ error: 'Exit code 2\t한' })).toBe('');
    expect(run({ error: 'Exit code 2\nno\trule' })).toBe(HINT);
  });

  it('another repeated failure of the same session gets its own hint', () => {
    expect(times(3).at(-1)).toBe(HINT);
    expect(times(3, other(1)).at(-1)).toBe(HINT);
  });

  it('a very long command and error', () => {
    const more = { tool_input: { command: 'x'.repeat(1_000_000) }, error: '한 '.repeat(300_000) };
    expect(times(3, more)).toEqual(['', '', HINT]);
  });

  it.each([
    ['command', (text: string) => ({ tool_input: { command: text } })],
    ['error', (text: string) => ({ error: text })],
  ])('the %s counts up to character 2,000 (HG-06)', (_label, more) => {
    const seen = (length: number) =>
      ['a', 'b', 'c'].map((end) => run(more(`${'x'.repeat(length)}${end}`)));
    expect(seen(1999)).toEqual(['', '', '']);
    expect(seen(2000)).toEqual(['', '', HINT]);
  });

  it('two processes at once: one hint', async () => {
    times(2);
    const children = Array.from({ length: 2 }, () =>
      Bun.spawn(['/bin/bash', SCRIPT], {
        stdin: new TextEncoder().encode(failure()),
        stdout: 'pipe',
        stderr: 'pipe',
        env: environment(),
      })
    );
    const out = await Promise.all(children.map((child) => new Response(child.stdout).text()));
    expect(await Promise.all(children.map((child) => child.exited))).toEqual([0, 0]);
    expect(out.sort()).toEqual(['', HINT]);
  });
});

describe('repeated-failure-advisor.sh: what it does not count', () => {
  it.each([
    ['an interrupt', { is_interrupt: true }],
    ['no session', { session_id: undefined }],
    ['an empty session', { session_id: '' }],
    ['a session that is no text', { session_id: 7 }],
    ['no error', { error: undefined }],
    ['an empty error', { error: '' }],
    ['a blank error', { error: ' \n' }],
    ['an error that is no text', { error: { message: 'x' } }],
    ['an agent (it has its own advisor)', { tool_name: 'Agent' }],
    ['a tool of a server', { tool_name: 'mcp__x__y' }],
    ['no tool', { tool_name: undefined }],
  ])('%s', (_label, more) => {
    expect(times(4, more)).toEqual(['', '', '', '']);
    expect(readdirSync(state)).toEqual([]);
  });

  it.each([
    ['nothing', ''],
    ['no JSON', 'not json'],
    ['a list', '[]'],
    ['a text', '"x"'],
    ['half an object', failure().slice(0, 80)],
    ['a NUL byte', '{"a":"\0"}'],
  ])('input that is %s', (_label, input) => {
    expect(runRaw(input)).toBe('');
    expect(readdirSync(state)).toEqual([]);
  });

  it('a tool_input that is no object: counted without a target', () => {
    expect(times(3, { tool_input: 'x' })).toEqual(['', '', HINT]);
  });
});

describe('repeated-failure-advisor.sh: what it keeps', () => {
  it('time and digest only: no command, no error text, no session id', () => {
    times(3);
    expect(logs()).toHaveLength(1);
    expect(logs()[0]).toMatch(/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ \d+-\d+\n){3}$/);
    const names = readdirSync(state).join(' ');
    for (const text of ['SECRET-WORD', 'make', 'session-1']) {
      expect(names).not.toContain(text);
      expect(logs()[0]).not.toContain(text);
    }
  });

  it('at most 100 lines, one file per session', () => {
    run();
    const name = readdirSync(state)[0] ?? '';
    const line = '2026-01-01T00:00:00Z 1-1\n';
    writeFileSync(join(state, name), line.repeat(150));
    run();
    const kept = logs()[0]?.trimEnd().split('\n') ?? [];
    expect(kept).toHaveLength(100);
    expect(kept.at(-1)).not.toBe(line.trimEnd());
    run({ session_id: 'session-2' });
    expect(logs()).toHaveLength(2);
    expect(readdirSync(state)).toHaveLength(2);
  });

  it('writes nothing outside of the state folder', () => {
    times(3);
    expect(readdirSync(join(lab, 'home'))).toEqual([]);
    expect(readdirSync(lab).sort()).toEqual(['bin', 'home', 'state']);
  });
});

describe('repeated-failure-advisor.sh: exit code 0 when something is broken', () => {
  it.each([
    ['jq is missing', () => rmSync(join(bin, 'jq'))],
    ['jq fails', () => stub('jq', 'cat > /dev/null; exit 5')],
    ['jq fails without reading', () => stub('jq', 'exit 5')],
    ['jq prints and fails', () => stub('jq', 'cat > /dev/null; echo x; echo y; exit 5')],
    ['jq prints something else', () => stub('jq', 'cat > /dev/null; echo garbage')],
    ['cksum is missing', () => rmSync(join(bin, 'cksum'))],
    ['cksum fails', () => stub('cksum', 'cat > /dev/null; exit 1')],
    ['cksum prints something else', () => stub('cksum', 'cat > /dev/null; echo "../../x 1"')],
    ['every tool fails', () => TOOLS.split(' ').map((name) => stub(name, 'exit 1'))],
    ['the state folder is missing', () => rmSync(state, { recursive: true })],
  ])('%s', (label, breakIt) => {
    breakIt();
    const seen = times(4);
    expect(seen).toEqual(['', '', '', '']);
    if (label.includes('state folder')) mkdirSync(state);
    expect(readdirSync(state)).toEqual([]);
  });

  it('date is missing: the time stays empty, the hint comes all the same', () => {
    rmSync(join(bin, 'date'));
    expect(times(4)).toEqual(['', '', HINT, '']);
  });

  it('the state folder may not be written', () => {
    chmodSync(state, 0o500);
    const seen = times(4);
    chmodSync(state, 0o700);
    if (process.getuid?.() !== 0) expect(seen).toEqual(['', '', '', '']);
  });

  it('the disk is full: nothing is written, nothing is said', () => {
    // No write succeeds beyond a file size of 0. Without the signal, as on a full disk.
    const child = spawnSync(
      '/bin/bash',
      [
        '-c',
        'trap \'\' XFSZ; ulimit -f 0; for i in 1 2 3 4; do printf %s "$2" | /bin/bash "$1"; echo "rc $?"; done',
        '-',
        SCRIPT,
        failure(),
      ],
      { env: environment(), encoding: 'utf-8' }
    );
    expect(child.stdout).toBe('rc 0\n'.repeat(4));
  });

  it.each(['link', 'folder', 'fifo'])('a %s in the place of the file is left alone', (kind) => {
    run();
    const name = readdirSync(state)[0] ?? '';
    const place = join(state, name);
    const victim = join(lab, 'victim');
    writeFileSync(victim, 'mine\n');
    rmSync(place);
    if (kind === 'link') symlinkSync(victim, place);
    else if (kind === 'folder') mkdirSync(place);
    else spawnSync('mkfifo', [place]);
    expect(times(4)).toEqual(['', '', '', '']);
    expect(readFileSync(victim, 'utf-8')).toBe('mine\n');
  });

  it('reads its input to the end, with and without jq, and survives a closed stdout', () => {
    const input = join(lab, 'input');
    writeFileSync(input, failure({ error: 'e'.repeat(500_000) }));
    const command = 'cat "$2" | /bin/bash "$1" >/dev/null; echo "${PIPESTATUS[*]}"';
    const call = (text: string) =>
      spawnSync('/bin/bash', ['-c', text, '-', SCRIPT, input], {
        env: environment(),
        encoding: 'utf-8',
      }).stdout;
    expect(call(command)).toBe('0 0\n');
    times(2);
    expect(call('/bin/bash "$1" >&- < "$2"; echo "$?"')).toBe('0\n');
    rmSync(join(bin, 'jq'));
    expect(call(command)).toBe('0 0\n');
  });

  it('exists', () => {
    expect(existsSync(SCRIPT)).toBe(true);
  });
});
