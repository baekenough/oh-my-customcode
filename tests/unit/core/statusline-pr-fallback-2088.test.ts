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

function writeGh(body: string): void {
  const gh = join(ghDir, 'gh');
  writeFileSync(gh, `#!/bin/bash\n${body}\n`);
  chmodSync(gh, 0o755);
}

function run(script: string): { cache: string; ms: number } {
  const env: Record<string, string> = {
    PATH: `${ghDir}:${binDir}`,
    HOME: root,
    TERM: 'xterm-256color',
    OMCUSTOM_STATE_DIR: stateDir,
  };
  const start = Date.now();
  spawnSync('/bin/bash', [script], {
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
  const f = readdirSync(stateDir).find((n) => n.startsWith('statusline-pr-'));
  const cache = f ? readFileSync(join(stateDir, f), 'utf8').replace(/\n$/, '') : '<no cache>';
  return { cache, ms };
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
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function pgrepCount(pattern: string): number {
  const r = spawnSync('pgrep', ['-f', pattern], { encoding: 'utf8' });
  return r.stdout.split('\n').filter((l) => l.trim() !== '').length;
}

// A sleep duration unique to this test file and case, used as the process marker.
let seq = 0;
function uniqueSleep(): string {
  seq += 1;
  return `9.${process.pid}${seq}`;
}

/** Time for killed processes to disappear: below the script's 2 s gh timeout, which ends leftovers. */
const GONE_MS = 1500;

/** Poll every 20 ms until `done()` holds or `ms` elapses; the caller asserts the outcome. */
async function until(done: () => boolean, ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  while (!done() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('statusline 8b fallback without timeout/gtimeout (#2088)', () => {
  for (const [label, path] of [
    ['.claude', scriptPath],
    ['templates', templatePath],
  ] as const) {
    test(`fast gh returns the PR number promptly (${label})`, () => {
      writeGh('echo 4242');
      const { cache, ms } = run(path);
      expect(cache).toBe('feat-x\t4242');
      expect(ms).toBeLessThan(1500);
    });
  }

  test('templates mirror is byte-identical', () => {
    expect(readFileSync(templatePath, 'utf8')).toBe(readFileSync(scriptPath, 'utf8'));
  });

  test('slow gh is cut at about 2s and nothing outlives the call', async () => {
    const s = uniqueSleep();
    writeGh(`exec /bin/sleep ${s}`);
    const { cache, ms } = run(scriptPath);
    expect(cache).toBe('feat-x\t');
    expect(ms).toBeGreaterThanOrEqual(1500);
    expect(ms).toBeLessThan(4000);
    await until(() => pgrepCount(`sleep ${s}`) === 0, GONE_MS);
    expect(pgrepCount(`sleep ${s}`)).toBe(0);
  });

  test('gh with a grandchild holding stdout is cut at about 2s, grandchild killed', async () => {
    const s = uniqueSleep();
    writeGh(`/bin/sleep ${s} &\nwait`);
    const { cache, ms } = run(scriptPath);
    expect(cache).toBe('feat-x\t');
    expect(ms).toBeLessThan(4000);
    await until(() => pgrepCount(`sleep ${s}`) === 0, GONE_MS);
    expect(pgrepCount(`sleep ${s}`)).toBe(0);
  });

  test('gh that exits but leaves a grandchild holding stdout returns at once', async () => {
    const s = uniqueSleep();
    writeGh(`/bin/sleep ${s} &\necho 77`);
    const { cache, ms } = run(scriptPath);
    expect(cache).toBe('feat-x\t77');
    expect(ms).toBeLessThan(1500);
    await until(() => pgrepCount(`sleep ${s}`) === 0, GONE_MS);
    expect(pgrepCount(`sleep ${s}`)).toBe(0);
  });

  test('gh that ignores SIGTERM is SIGKILLed after the grace period', async () => {
    const s = uniqueSleep();
    writeGh(`trap '' TERM\nexec /bin/sleep ${s}`);
    const { cache, ms } = run(scriptPath);
    expect(cache).toBe('feat-x\t');
    expect(ms).toBeGreaterThanOrEqual(1500);
    expect(ms).toBeLessThan(4000);
    await until(() => pgrepCount(`sleep ${s}`) === 0, GONE_MS);
    expect(pgrepCount(`sleep ${s}`)).toBe(0);
  });

  test('partial non-numeric output with a non-zero exit is not cached', () => {
    writeGh(`printf 'oops'\nexit 3`);
    const { cache, ms } = run(scriptPath);
    expect(cache).toBe('feat-x\t');
    expect(ms).toBeLessThan(1500);
  });

  test('non-numeric output with exit 0 is not cached', () => {
    writeGh(`echo 'no pull requests found'`);
    expect(run(scriptPath).cache).toBe('feat-x\t');
  });

  test('without perl the fallback skips gh and caches an empty number', () => {
    rmSync(join(binDir, 'perl'), { force: true });
    writeGh('echo 5');
    const { cache, ms } = run(scriptPath);
    expect(cache).toBe('feat-x\t');
    expect(ms).toBeLessThan(1500);
  });

  for (const sig of ['SIGTERM', 'SIGKILL'] as const) {
    test(`killing the statusline mid-call (${sig}) leaves nothing behind`, async () => {
      const s = uniqueSleep();
      writeGh(`trap '' TERM\n/bin/sleep ${s} &\nwait`);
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
      await until(() => pgrepCount(`sleep ${s}`) === 1, 5000);
      expect(pgrepCount(`sleep ${s}`)).toBe(1);
      child.kill(sig);
      await exited;
      // Only the watch on the dead statusline can clear the processes in time.
      await until(() => pgrepCount(`sleep ${s}`) === 0 && pgrepCount(root) === 0, GONE_MS);
      expect(pgrepCount(`sleep ${s}`)).toBe(0);
      expect(pgrepCount(root)).toBe(0);
    });
  }

  test('fast gh leaves no helper process behind', async () => {
    writeGh(`echo 7 # ${marker}`);
    run(scriptPath);
    await until(() => pgrepCount(marker) === 0 && pgrepCount(root) === 0, GONE_MS);
    expect(pgrepCount(marker)).toBe(0);
    expect(pgrepCount(root)).toBe(0);
  });
});
