import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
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

// #2009: context-budget-advisor.sh used to `source` its PPID-scoped /tmp state file.
// A torn concurrent rewrite left a bare `5` line that ran as a command (exit 127 for the
// rest of the session), and a pre-created file ran arbitrary code as the session user.
// The hook now parses allow-listed key=value data, validates every value before any
// arithmetic, and rewrites the file via a per-instance mktemp + mv -f.
//
// Every run uses OMCUSTOM_CONTEXT_BUDGET_FILE inside a per-test mkdtemp directory, so the
// default <state dir>/.claude-context-budget-$PPID, the block marker and the perf log are never
// touched. Hooks are spawned directly from this process (their $PPID is process.pid).

const SCRIPT = resolve(
  import.meta.dir,
  '../../../templates/.claude/hooks/scripts/context-budget-advisor.sh'
);

const KEY_ORDER = ['task_type', 'tool_count', 'write_count', 'read_count', 'agent_count'];
const LINE_SHAPE = /^(task_type=[a-z]+|(tool|write|read|agent)_count=[0-9]+)$/;

interface HookResult {
  code: number;
  stdout: string;
  stderr: string;
}

let dir: string;
let budget: string;

function hookEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('BASH_FUNC_') || ['BASH_ENV', 'ENV'].includes(key)) delete env[key];
  }
  return {
    ...env,
    PATH: `${dir}:${env.PATH}`,
    OMCUSTOM_STATE_DIR: dir,
    OMCUSTOM_CONTEXT_BUDGET_FILE: budget,
  };
}

function payload(tool: string): string {
  return JSON.stringify({ hook_event_name: 'PostToolUse', tool_name: tool, tool_input: {} });
}

/** Exit code reported when the hook did not finish within `timeoutMs` and was killed. */
const TIMED_OUT = -2;

function runHook(tool = 'Write', timeoutMs?: number): Promise<HookResult> {
  return new Promise((resolve_, reject) => {
    const child = spawn('bash', [SCRIPT], { env: hookEnv() });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const timer =
      timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            child.kill('SIGKILL');
          }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code: number | null) => {
      if (timer !== undefined) clearTimeout(timer);
      resolve_({ code: timedOut ? TIMED_OUT : (code ?? -1), stdout, stderr });
    });
    child.stdin.end(payload(tool));
  });
}

/** Parses the state file and asserts it holds exactly the 5 well-formed lines. */
function readState(): Record<string, string> {
  const lines = readFileSync(budget, 'utf-8').split('\n');
  expect(lines.pop()).toBe('');
  expect(lines).toHaveLength(5);
  for (const line of lines) expect(line).toMatch(LINE_SHAPE);
  const pairs = lines.map((line) => line.split('=') as [string, string]);
  expect(pairs.map(([key]) => key)).toEqual(KEY_ORDER);
  return Object.fromEntries(pairs);
}

/** Directory entries other than the state file, its block marker and its perf log. */
function strayEntries(): string[] {
  const known = new Set(['budget', 'budget.blocked', 'budget.perf.log']);
  return readdirSync(dir).filter((name) => !known.has(name));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'omcc-context-budget-'));
  budget = join(dir, 'budget');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('context-budget-advisor.sh state parsing (#2009)', () => {
  it('fixtures are armed: sourcing or evaluating them would run the payload (control)', () => {
    const marker = join(dir, 'armed');
    writeFileSync(budget, `tool_count=1\ntouch ${marker}\n`);
    spawnSync('bash', ['-c', 'source "$1" 2>/dev/null || true', '_', budget]);
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);
    writeFileSync(budget, `a[$(touch ${marker})]\n`);
    spawnSync('bash', ['-c', 'v=$(cat "$1"); echo $((v + 1))', '_', budget]);
    expect(existsSync(marker)).toBe(true);
  });

  it('never executes a corrupt state file and rewrites it as 5 key=value lines', async () => {
    const marker = join(dir, 'pwned');
    writeFileSync(
      budget,
      [
        'task_type=general',
        'tool_count=3',
        '5',
        `touch ${marker}`,
        `write_count=a[$(touch ${marker})]`,
        `tool_count=a[$(touch ${marker})]`,
        '',
      ].join('\n')
    );
    const r = await runHook('Write');
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(`${payload('Write')}\n`);
    expect(existsSync(marker)).toBe(false);
    // The last tool_count line wins and is invalid -> 0, then +1.
    expect(readState()).toEqual({
      task_type: 'general',
      tool_count: '1',
      write_count: '1',
      read_count: '0',
      agent_count: '0',
    });
  });

  it('never evaluates a value that survives 10# and set -u (BASH_VERSINFO subscript)', async () => {
    const marker = join(dir, 'versinfo');
    // Unvalidated, `$((10#$v))` would expand the subscript and run the substitution.
    writeFileSync(budget, `tool_count=0+BASH_VERSINFO[$(touch ${marker})]\n`);
    const r = await runHook('Read');
    expect(r.code).toBe(0);
    expect(existsSync(marker)).toBe(false);
    expect(readState().tool_count).toBe('1');
  });

  it('increments write_count from a valid state on Write', async () => {
    writeFileSync(
      budget,
      'task_type=general\ntool_count=7\nwrite_count=2\nread_count=3\nagent_count=1\n'
    );
    expect((await runHook('Write')).code).toBe(0);
    expect(readState()).toEqual({
      task_type: 'general',
      tool_count: '8',
      write_count: '3',
      read_count: '3',
      agent_count: '1',
    });
  });

  it('reads a value without a trailing newline', async () => {
    writeFileSync(budget, 'read_count=4');
    expect((await runHook('Read')).code).toBe(0);
    expect(readState().read_count).toBe('5');
  });

  it('reads 08 as decimal 8 (no "value too great for base")', async () => {
    writeFileSync(budget, 'tool_count=08\nwrite_count=08\n');
    const r = await runHook('Read');
    expect(r.code).toBe(0);
    expect(r.stderr).not.toContain('value too great');
    const state = readState();
    expect(state.tool_count).toBe('9');
    expect(state.write_count).toBe('8');
  });

  for (const bad of ['abc', '1234567890', '12345678901234567890', '-1', ' 5', '5\r', '']) {
    it(`treats ${JSON.stringify(bad)} as the default 0`, async () => {
      writeFileSync(budget, `tool_count=${bad}\nread_count=${bad}\n`);
      expect((await runHook('Read')).code).toBe(0);
      const state = readState();
      expect(state.tool_count).toBe('1');
      expect(state.read_count).toBe('1');
    });
  }

  it('accepts the largest allowed value (9 digits)', async () => {
    writeFileSync(budget, 'agent_count=999999999\n');
    expect((await runHook('Edit')).code).toBe(0);
    expect(readState().agent_count).toBe('999999999');
  });

  it('starts from defaults when the state file is missing', async () => {
    expect((await runHook('Agent')).code).toBe(0);
    expect(readState()).toEqual({
      task_type: 'general',
      tool_count: '1',
      write_count: '0',
      read_count: '0',
      agent_count: '1',
    });
  });

  it('ignores a symlinked state file and replaces the link, not its target', async () => {
    const target = join(dir, 'target');
    const targetText = 'tool_count=40\n';
    writeFileSync(target, targetText);
    symlinkSync(target, budget);
    expect((await runHook('Read')).code).toBe(0);
    expect(lstatSync(budget).isSymbolicLink()).toBe(false);
    expect(readState().tool_count).toBe('1');
    expect(readFileSync(target, 'utf-8')).toBe(targetText);
  });

  it('leaves a directory at the state path alone and still exits 0', async () => {
    mkdirSync(budget);
    const r = await runHook('Read');
    expect(r.code).toBe(0);
    expect(readdirSync(budget)).toEqual([]);
    expect(strayEntries()).toEqual([]);
  });
});

describe('context-budget-advisor.sh threshold marker (#2009)', () => {
  it('exits 2 on the first threshold crossing and 0 afterwards', async () => {
    writeFileSync(budget, 'tool_count=79\n');
    const first = await runHook('Bash');
    expect(first.code).toBe(2);
    expect(first.stderr).toBe(
      '[Context Budget] 80 tool calls in this session reached the general advisory limit of 80 calls — activate ecomode (R013). This counts tool calls, not the context window percentage.\n'
    );
    expect(first.stderr).not.toContain('%');
    expect(first.stdout).toBe(`${payload('Bash')}\n`);
    expect(existsSync(`${budget}.blocked`)).toBe(true);
    const second = await runHook('Bash');
    expect(second.code).toBe(0);
    expect(second.stderr).toBe('');
    expect(readState().tool_count).toBe('81');
  });

  it('counts the fourth Agent call toward the research limit of 40 calls', async () => {
    writeFileSync(budget, 'tool_count=39\nagent_count=3\n');
    const result = await runHook('Agent');
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(
      '40 tool calls in this session reached the research advisory limit of 40 calls'
    );
    expect(result.stderr).not.toContain('%');
  });

  for (const calls of [25, 50, 75]) {
    it(`stays silent on stderr at ${calls} general calls`, async () => {
      writeFileSync(budget, `tool_count=${calls - 1}\n`);
      writeFileSync(join(dir, `.claude-r010-violations-${process.pid}`), 'one\ntwo\n');
      expect(await runHook('Bash')).toEqual({
        code: 0,
        stdout: `${payload('Bash')}\n`,
        stderr: '',
      });
    });
  }

  it('emits only the exit-2 text at the 50-call implementation threshold', async () => {
    writeFileSync(budget, 'tool_count=49\nwrite_count=4\n');
    const r = await runHook();
    expect(r.code).toBe(2);
    expect(r.stderr).toBe(
      '[Context Budget] 50 tool calls in this session reached the implementation advisory limit of 50 calls — activate ecomode (R013). This counts tool calls, not the context window percentage.\n'
    );
  });

  for (const output of ['1798641980N', '1798641980%N']) {
    it(`preserves both exits when date emits ${output}`, async () => {
      writeFileSync(join(dir, 'date'), `#!/bin/sh\necho '${output}'\n`, { mode: 0o700 });
      writeFileSync(budget, 'tool_count=78\n');
      const ordinary = await runHook('Bash');
      const limit = await runHook('Bash');
      expect(ordinary).toEqual({ code: 0, stdout: `${payload('Bash')}\n`, stderr: '' });
      expect(limit.code).toBe(2);
      expect(limit.stdout).toBe(`${payload('Bash')}\n`);
      expect(limit.stderr).toMatch(/^\[Context Budget\] 80 tool calls .*percentage\.\n$/);
      expect(existsSync(`${budget}.perf.log`)).toBe(false);
    });
  }

  // r1 M1: a noclobber redirect opened a planted FIFO and hung; mkdir never opens or follows.
  const planted: Array<[string, (path: string) => void]> = [
    ['a FIFO', (path) => expect(spawnSync('mkfifo', [path]).status).toBe(0)],
    [
      'a symlink to a file',
      (path) => {
        const target = join(dir, 'target');
        writeFileSync(target, 'unchanged');
        symlinkSync(target, path);
      },
    ],
    ['a dangling symlink', (path) => symlinkSync(join(dir, 'dangling-target'), path)],
  ];
  for (const [label, plant] of planted) {
    it(`returns promptly with exit 0 when the marker path is ${label}`, async () => {
      writeFileSync(budget, 'tool_count=79\n');
      plant(`${budget}.blocked`);
      const first = await runHook('Bash', 5_000);
      expect(first.code).toBe(0);
      const second = await runHook('Bash', 5_000);
      expect(second.code).toBe(0);
      expect(existsSync(join(dir, 'dangling-target'))).toBe(false);
      if (existsSync(join(dir, 'target')))
        expect(readFileSync(join(dir, 'target'), 'utf8')).toBe('unchanged');
      expect(readState().tool_count).toBe('81');
    });
  }

  it('stays at exit 0 below the threshold', async () => {
    writeFileSync(budget, 'tool_count=10\n');
    expect((await runHook('Bash')).code).toBe(0);
    expect(existsSync(`${budget}.blocked`)).toBe(false);
  });
});

describe('context-budget-advisor.sh concurrency (#2009)', () => {
  it('N sequential runs count exactly N', async () => {
    const n = 12;
    for (let i = 0; i < n; i++) expect((await runHook('Read')).code).toBe(0);
    const state = readState();
    expect(state.tool_count).toBe(String(n));
    expect(state.read_count).toBe(String(n));
    expect(strayEntries()).toEqual([]);
  });

  it('16 concurrent spawns x 5 rounds keep a well-formed file and leave no temp', async () => {
    const codes: number[] = [];
    for (let round = 0; round < 5; round++) {
      const results = await Promise.all(Array.from({ length: 16 }, () => runHook('Write')));
      codes.push(...results.map((r) => r.code));
      // Shape holds after every round, not only at the end.
      readState();
    }
    expect(codes).toHaveLength(80);
    expect(codes.every((code) => code === 0 || code === 2)).toBe(true);
    const state = readState();
    const tools = Number(state.tool_count);
    // Lost updates are acceptable for this advisory counter; torn files are not.
    expect(tools).toBeGreaterThanOrEqual(5);
    expect(tools).toBeLessThanOrEqual(80);
    expect(strayEntries()).toEqual([]);
  });

  it('exactly one of 16 concurrent spawns exits 2 for a single threshold crossing', async () => {
    writeFileSync(budget, 'tool_count=79\n');
    const results = await Promise.all(Array.from({ length: 16 }, () => runHook('Bash')));
    const codes = results.map((r) => r.code).sort();
    expect(codes).toEqual([...Array(15).fill(0), 2]);
    expect(strayEntries()).toEqual([]);
  });
});
