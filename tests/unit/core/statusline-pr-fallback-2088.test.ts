import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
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
import { endRecorded, processesLike, readPid, waitFor } from '../../helpers/wait-for.js';

/**
 * Section 8b of .claude/statusline.sh when no `timeout`/`gtimeout` exists (#2088).
 * The old `&;` was a runtime syntax error on bash 3.2 (pr_number always empty), and the
 * watchdog was never cancelled. PATH here is a symlink farm of /usr/bin and /bin minus
 * timeout/gtimeout, plus a stub `gh`.
 */

const scriptPath = resolve(import.meta.dir, '../../..', '.claude/statusline.sh');
const templatePath = resolve(import.meta.dir, '../../..', 'templates/.claude/statusline.sh');
const marker = `ghstub${process.pid}`;

let root: string;
let projectDir: string;
let stateDir: string;
let binDir: string;
let ghDir: string;

function farm(): void {
  for (const dir of ['/usr/bin', '/bin']) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (name === 'timeout' || name === 'gtimeout') continue;
      try {
        symlinkSync(join(dir, name), join(binDir, name));
      } catch {
        // duplicate name from the second dir
      }
    }
  }
}

/** Shell: writes down a process that this test starts, for {@link endRecorded} */
const RECORD = (pid: string) => `echo ${pid} >> '${join(root, 'pids')}'`;

function writeGh(body: string): void {
  const gh = join(ghDir, 'gh');
  writeFileSync(gh, `#!/bin/bash\n[ "$1" != first-start ] || exit 0\n${RECORD('$$')}\n${body}\n`);
  chmodSync(gh, 0o755);
  // macOS checks a new program at its first start: not within the 2 s that the script gives it
  spawnSync(gh, ['first-start']);
}

/** One run, which has to end by itself and with 0. Returns what it left in the cache. */
function run(script: string): { cache: string; ms: number } {
  const env: Record<string, string> = {
    PATH: `${ghDir}:${binDir}`,
    HOME: root,
    TERM: 'xterm-256color',
    OMCUSTOM_STATE_DIR: stateDir,
  };
  // Without the answer of a run before, which would be used for a while
  for (const name of prCaches()) rmSync(join(stateDir, name));
  const start = Date.now();
  const { error, signal, status } = spawnSync('/bin/bash', [script], {
    input: JSON.stringify({
      model: { display_name: 'm' },
      workspace: { current_dir: projectDir },
      cost: { total_cost_usd: 0 },
    }),
    env,
    encoding: 'utf8',
    timeout: 15000,
  });
  const ms = Date.now() - start;
  expect({ error, signal, status }).toEqual({ error: undefined, signal: null, status: 0 });
  const [f] = prCaches();
  const cache = f ? readFileSync(join(stateDir, f), 'utf8').replace(/\n$/, '') : '<no cache>';
  return { cache, ms };
}

const prCaches = () => readdirSync(stateDir).filter((name) => name.startsWith('statusline-pr-'));

/**
 * Runs the script until one run ends within `below` ms, three times at most: a busy machine can hold up
 * one run, but a limit that is missing is missing in every run. Only the time is taken from the best
 * run: the result, and the time that a run needs at least, are judged in each. The tests that use it
 * have 60 s for three runs.
 */
function expectRuns(
  cache: string,
  { below, atLeast = 0, script = scriptPath }: { below: number; atLeast?: number; script?: string }
): void {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < 3 && best >= below; i++) {
    const result = run(script);
    expect(result.cache).toBe(cache);
    expect(result.ms).toBeGreaterThanOrEqual(atLeast);
    best = Math.min(best, result.ms);
  }
  expect(best).toBeLessThan(below);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sl2088-'));
  projectDir = join(root, 'proj');
  stateDir = join(root, 'state');
  binDir = join(root, 'bin');
  ghDir = join(root, 'gh');
  for (const d of [join(projectDir, '.git'), stateDir, binDir, ghDir])
    mkdirSync(d, { recursive: true });
  chmodSync(stateDir, 0o700);
  writeFileSync(join(projectDir, '.git', 'HEAD'), 'ref: refs/heads/feat-x\n');
  farm();
  writePerl(2);
});

afterEach(() => {
  const pids = join(root, 'pids');
  const lines = existsSync(pids) ? readFileSync(pids, 'utf8').trim().split('\n') : [];
  endRecorded(
    lines.map((line) => readPid(line, pids)),
    [join(ghDir, 'gh'), join(ghDir, 'perl'), join(binDir, 'perl'), ...sleeps.splice(0)]
  );
  rmSync(root, { recursive: true, force: true });
});

/** The commands of the `sleep`s of this test: two minutes, far longer than every wait, with a unique mark. */
const sleeps: string[] = [];
let sleepNumber = 0;
function uniqueSleep(): string {
  sleepNumber += 1;
  const argument = `120.${process.pid}${sleepNumber}`;
  sleeps.push(`/bin/sleep ${argument}`);
  return argument;
}
const running = (s: string) => processesLike(`sleep ${s.replace('.', '[.]')}$`).length;

const noneLeft = (s: string) =>
  waitFor(() => running(s) === 0 && processesLike(root).length === 0, 'the end of every process');

/** A `perl` in front on PATH: the real one, which writes itself down, with `seconds` as the limit for gh. */
function writePerl(seconds: number): void {
  const perl = join(ghDir, 'perl');
  writeFileSync(
    perl,
    `#!/bin/bash
[ "$1" != first-start ] || exit 0
${RECORD('$$')}
exec '${join(binDir, 'perl')}' "$1" "\${2/time + 2)/time + ${seconds})}" "\${@:3}"
`,
    { mode: 0o755 }
  );
  spawnSync(perl, ['first-start']);
}

/**
 * A limit of 90 s instead of 2 s. Whatever is gone within the 20 s of a wait was then not ended by the
 * limit, however slow the machine is.
 */
function farLimit(): void {
  expect(readFileSync(scriptPath, 'utf8').split('time + 2)')).toHaveLength(2);
  writePerl(90);
}

describe('statusline 8b fallback without timeout/gtimeout (#2088)', () => {
  for (const [label, path] of [
    ['.claude', scriptPath],
    ['templates', templatePath],
  ] as const) {
    test(`fast gh returns the PR number promptly (${label})`, () => {
      writeGh('echo 4242');
      farLimit(); // a slow start of gh is no result
      expectRuns('feat-x\t4242', { below: 1500, script: path });
    }, 60_000);
  }

  test('templates mirror is byte-identical', () => {
    expect(readFileSync(templatePath, 'utf8')).toBe(readFileSync(scriptPath, 'utf8'));
  });

  test('slow gh is cut at about 2s and nothing outlives the call', async () => {
    const s = uniqueSleep();
    writeGh(`exec /bin/sleep ${s}`);
    expectRuns('feat-x\t', { below: 4000, atLeast: 1500 });
    await noneLeft(s);
  }, 60_000);

  test('gh with a grandchild holding stdout is cut at about 2s, grandchild killed', async () => {
    const s = uniqueSleep();
    writeGh(`/bin/sleep ${s} & ${RECORD('$!')}\nwait`);
    expectRuns('feat-x\t', { below: 4000 });
    await noneLeft(s);
  }, 60_000);

  test('gh that exits but leaves a grandchild holding stdout returns at once', async () => {
    const s = uniqueSleep();
    writeGh(`/bin/sleep ${s} & ${RECORD('$!')}\necho 77`);
    farLimit();
    expectRuns('feat-x\t77', { below: 1500 });
    await noneLeft(s);
  }, 60_000);

  test('gh that ignores SIGTERM is SIGKILLed after the grace period', async () => {
    const s = uniqueSleep();
    writeGh(`trap '' TERM\nexec /bin/sleep ${s}`);
    expectRuns('feat-x\t', { below: 4000, atLeast: 1500 });
    await noneLeft(s);
  }, 60_000);

  test('partial non-numeric output with a non-zero exit is not cached', () => {
    writeGh(`printf 'oops'\nexit 3`);
    expectRuns('feat-x\t', { below: 1500 });
  }, 60_000);

  test('non-numeric output with exit 0 is not cached', () => {
    writeGh(`echo 'no pull requests found'`);
    expect(run(scriptPath).cache).toBe('feat-x\t');
  });

  test('without perl the fallback skips gh and caches an empty number', () => {
    for (const folder of [binDir, ghDir]) rmSync(join(folder, 'perl'), { force: true });
    writeGh('echo 5');
    expectRuns('feat-x\t', { below: 1500 });
  }, 60_000);

  for (const sig of ['SIGTERM', 'SIGKILL'] as const) {
    test(`killing the statusline mid-call (${sig}) leaves nothing behind`, async () => {
      const s = uniqueSleep();
      writeGh(`trap '' TERM\n/bin/sleep ${s} & ${RECORD('$!')}\nwait`);
      farLimit();
      const child = spawn('/bin/bash', [scriptPath], {
        env: {
          PATH: `${ghDir}:${binDir}`,
          HOME: root,
          TERM: 'xterm-256color',
          OMCUSTOM_STATE_DIR: stateDir,
        },
        stdio: ['pipe', 'ignore', 'ignore'],
      });
      child.stdin.end(
        JSON.stringify({
          model: { display_name: 'm' },
          workspace: { current_dir: projectDir },
          cost: { total_cost_usd: 0 },
        })
      );
      const exited = new Promise((r) => child.on('exit', r));
      // Child start-up took 284-901 ms under load (#2081), so wait for it instead of sleeping.
      await waitFor(() => running(s) === 1, 'the start of gh');
      child.kill(sig);
      await exited;
      // Only the watch on the dead statusline can clear the processes in time.
      await noneLeft(s);
    }, 60_000);
  }

  test('fast gh leaves no helper process behind', async () => {
    writeGh(`echo 7 # ${marker}`);
    farLimit();
    expect(run(scriptPath).cache).toBe('feat-x\t7');
    await waitFor(
      () => processesLike(marker).length === 0 && processesLike(root).length === 0,
      'the end of every process'
    );
  }, 60_000);
});
