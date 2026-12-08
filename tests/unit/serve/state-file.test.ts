/**
 * #2021 lane A2: the serve package reads hook state files (/tmp/.claude-task-outcomes-<PPID>)
 * only through readOwnedStateFile(). Every case runs in a mkdtemp sandbox through the
 * OMCUSTOM_STATE_DIR / OMCUSTOM_TASK_OUTCOMES_FILE overrides; nothing is written to /tmp or $HOME.
 * FIFO cases run in a child process with a timeout so a regression fails instead of hanging.
 *
 * Not testable here [가설]: a regular file owned by ANOTHER uid (needs root or a second user).
 * The uid comparison is exercised by mocking process.getuid, which proves the check exists but
 * not that the kernel reports a foreign owner the same way.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  DEFAULT_MAX_STATE_BYTES,
  findTaskOutcomeFiles,
  hasSafeParent,
  readOwnedStateFile,
  readOwnedStateFileWithSeam,
  stateDir,
  taskOutcomesPath,
} from '../../../packages/serve/src/lib/server/state-file.js';

const SERVE_SERVER_DIR = resolve(import.meta.dir, '../../../packages/serve/src/lib/server');
const ENV_NAMES = ['OMCUSTOM_STATE_DIR', 'OMCUSTOM_TASK_OUTCOMES_FILE'] as const;
const CHILD_TIMEOUT_MS = 8000;

let sandbox: string;
const savedEnv = new Map<string, string | undefined>();

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'omc-serve-state-'));
  for (const name of ENV_NAMES) {
    savedEnv.set(name, process.env[name]);
    delete process.env[name];
  }
});

afterEach(() => {
  for (const name of ENV_NAMES) {
    const value = savedEnv.get(name);
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(sandbox, { recursive: true, force: true });
});

function makeFifo(path: string): void {
  const result = spawnSync('mkfifo', [path]);
  expect(result.status).toBe(0);
}

function runChild(script: string, args: string[], env: Record<string, string>) {
  const childEnv: Record<string, string | undefined> = { ...process.env, ...env };
  for (const name of ENV_NAMES) {
    if (!(name in env)) delete childEnv[name];
  }
  return spawnSync(process.execPath, ['-e', script, ...args], {
    env: childEnv as NodeJS.ProcessEnv,
    encoding: 'utf8',
    timeout: CHILD_TIMEOUT_MS,
  });
}

function record(sessionId: string, agentType: string): string {
  return JSON.stringify({
    timestamp: '2026-01-02T03:04:05Z',
    agent_type: agentType,
    model: 'sonnet',
    outcome: 'success',
    skill: 'sk',
    session_id: sessionId,
  });
}

describe('readOwnedStateFile (serve)', () => {
  it('reads our own regular file, including multi-byte text and an empty file', () => {
    const file = join(sandbox, '.claude-task-outcomes-1');
    writeFileSync(file, '{"a":"가나"}\n{"b":2}\n');
    expect(readOwnedStateFile(file)).toBe('{"a":"가나"}\n{"b":2}\n');

    const empty = join(sandbox, '.claude-task-outcomes-2');
    writeFileSync(empty, '');
    expect(readOwnedStateFile(empty)).toBe('');
  });

  it('returns null for a missing file, a directory and unusable input without throwing', () => {
    expect(readOwnedStateFile(join(sandbox, 'missing'))).toBeNull();
    const dir = join(sandbox, 'dir');
    mkdirSync(dir);
    expect(readOwnedStateFile(dir)).toBeNull();
    expect(readOwnedStateFile('')).toBeNull();
    expect(readOwnedStateFile(join(sandbox, 'a\0b'))).toBeNull();
    expect(readOwnedStateFile(join(sandbox, 'no-such-dir', 'f'))).toBeNull();
  });

  it('refuses a symlink, to a regular file and to a directory', () => {
    const target = join(sandbox, 'victim');
    writeFileSync(target, 'VICTIM\n');
    const link = join(sandbox, '.claude-task-outcomes-3');
    symlinkSync(target, link);
    expect(readOwnedStateFile(link)).toBeNull();

    const dirTarget = join(sandbox, 'dir-target');
    mkdirSync(dirTarget);
    const dirLink = join(sandbox, 'dir-link');
    symlinkSync(dirTarget, dirLink);
    expect(readOwnedStateFile(dirLink)).toBeNull();
  });

  it('refuses a dangling symlink', () => {
    const link = join(sandbox, 'dangling');
    symlinkSync(join(sandbox, 'nowhere'), link);
    expect(readOwnedStateFile(link)).toBeNull();
  });

  it('refuses a hard link (nlink 2) on either name', () => {
    const first = join(sandbox, 'first');
    const second = join(sandbox, 'second');
    writeFileSync(first, 'x\n');
    expect(readOwnedStateFile(first)).toBe('x\n');
    linkSync(first, second);
    expect(lstatSync(first).nlink).toBe(2);
    expect(readOwnedStateFile(first)).toBeNull();
    expect(readOwnedStateFile(second)).toBeNull();
  });

  it('refuses a file larger than maxBytes and honours the 1 MiB default', () => {
    const small = join(sandbox, 'small');
    writeFileSync(small, '0123456789');
    expect(readOwnedStateFile(small, 10)).toBe('0123456789');
    expect(readOwnedStateFile(small, 9)).toBeNull();

    expect(DEFAULT_MAX_STATE_BYTES).toBe(1_048_576);
    const exact = join(sandbox, 'exact');
    writeFileSync(exact, 'a'.repeat(DEFAULT_MAX_STATE_BYTES));
    expect(readOwnedStateFile(exact)?.length).toBe(DEFAULT_MAX_STATE_BYTES);
    const over = join(sandbox, 'over');
    writeFileSync(over, 'a'.repeat(DEFAULT_MAX_STATE_BYTES + 1));
    expect(readOwnedStateFile(over)).toBeNull();
  });

  it('refuses a file whose uid differs from process.getuid() (mocked uid)', () => {
    const file = join(sandbox, 'owned');
    writeFileSync(file, 'x\n');
    const original = process.getuid;
    const uid = process.getuid?.() ?? 0;
    try {
      process.getuid = () => uid + 1;
      expect(readOwnedStateFile(file)).toBeNull();
    } finally {
      process.getuid = original;
    }
    expect(readOwnedStateFile(file)).toBe('x\n');
  });

  it('returns null when process.getuid is undefined', () => {
    const file = join(sandbox, 'owned');
    writeFileSync(file, 'x\n');
    const holder = process as unknown as { getuid?: () => number };
    const original = holder.getuid;
    try {
      holder.getuid = undefined;
      expect(readOwnedStateFile(file)).toBeNull();
    } finally {
      holder.getuid = original;
    }
    expect(readOwnedStateFile(file)).toBe('x\n');
  });

  it('returns null (after one retry) for our own file that cannot be opened, mode 000', () => {
    if ((process.getuid?.() ?? 0) === 0) return; // root can open mode 000, nothing to prove
    const file = join(sandbox, 'unreadable');
    writeFileSync(file, 'x\n', { mode: 0o600 });
    chmodSync(file, 0o000);
    try {
      expect(readOwnedStateFile(file)).toBeNull();
    } finally {
      chmodSync(file, 0o600);
    }
    expect(readOwnedStateFile(file)).toBe('x\n');
  });

  it('returns only null or a whole old/new version while another process renames over the name', () => {
    const file = join(sandbox, '.claude-task-outcomes-5');
    const marker = join(sandbox, 'swapper-started');
    writeFileSync(file, 'AAAA\n');
    const swapper = `
      const fs = require('fs');
      const [file, dir, marker] = process.argv.slice(1);
      const end = Date.now() + 3000;
      let i = 0;
      fs.writeFileSync(marker, '1');
      while (Date.now() < end) {
        const tmp = dir + '/swap-' + (i % 2);
        fs.writeFileSync(tmp, i % 2 ? 'BBBB\\n' : 'AAAA\\n');
        fs.renameSync(tmp, file);
        i++;
      }
    `;
    const child = spawn(process.execPath, ['-e', swapper, file, sandbox, marker], {
      stdio: 'ignore',
    });
    try {
      const deadline = Date.now() + 3000;
      while (!existsSync(marker) && Date.now() < deadline) {
        // wait for the swapper to start (busy wait: the reader below is synchronous too)
      }
      const seen = new Set<string | null>();
      for (let i = 0; i < 3000; i++) seen.add(readOwnedStateFile(file));
      for (const value of seen) expect([null, 'AAAA\n', 'BBBB\n']).toContain(value);
    } finally {
      child.kill('SIGKILL');
    }
  });

  it('never blocks on a FIFO: null within the child timeout (before: readFileSync hung)', () => {
    const fifo = join(sandbox, '.claude-task-outcomes-4');
    makeFifo(fifo);
    const script = `
      (async () => {
        const mod = await import(process.argv[1]);
        const started = Date.now();
        const result = mod.readOwnedStateFile(process.argv[2]);
        console.log(JSON.stringify({ result, ms: Date.now() - started }));
      })();
    `;
    const child = runChild(script, [join(SERVE_SERVER_DIR, 'state-file.ts'), fifo], {});
    expect(child.signal).toBeNull();
    expect(child.status).toBe(0);
    const out = JSON.parse(child.stdout.trim()) as { result: string | null; ms: number };
    expect(out.result).toBeNull();
    expect(out.ms).toBeLessThan(1000);
  });
});

describe('parent directory check (serve)', () => {
  it('passes for the real /tmp (sticky and root-owned; a symlink to /private/tmp on macOS)', () => {
    const uid = process.getuid?.() ?? -1;
    expect(hasSafeParent('/tmp/.claude-task-outcomes-1', uid)).toBe(true);
    // Record what was measured: macOS has /tmp -> /private/tmp, Linux has a real directory.
    expect(typeof lstatSync('/tmp').isSymbolicLink()).toBe('boolean');
  });

  it('passes for a self-owned sandbox and fails for a foreign non-sticky directory', () => {
    const uid = process.getuid?.() ?? -1;
    expect(hasSafeParent(join(sandbox, 'f'), uid)).toBe(true);
    if (uid !== 0) {
      // /usr is root-owned and not sticky: the check must refuse it for a non-root user.
      expect(hasSafeParent('/usr/f', uid)).toBe(false);
    }
  });

  it('reads through a symlinked parent directory (sandbox link to a sandbox directory)', () => {
    const real = join(sandbox, 'real');
    mkdirSync(real);
    writeFileSync(join(real, 'f'), 'ok\n');
    symlinkSync(real, join(sandbox, 'link'));
    expect(readOwnedStateFile(join(sandbox, 'link', 'f'))).toBe('ok\n');
  });
});

// The seam (StateFileSeam in state-file.ts) is test-only. It reaches two states that need a second
// uid or a race: a parent directory owned by someone else, and a swap between lstat and open.
describe('seam: parent check and inode recheck are wired in (serve)', () => {
  const uid = process.getuid?.() ?? 0;

  it('refuses an acceptable file in a parent that is neither self-owned nor root-owned sticky', () => {
    const file = join(sandbox, '.claude-task-outcomes-8');
    writeFileSync(file, 'x\n');
    expect(readOwnedStateFileWithSeam(file, 1024, {})).toBe('x\n');

    const asked: string[] = [];
    const fakeParent = (owner: number, mode: number) => (dir: string) => {
      asked.push(dir);
      return { isDirectory: () => true, mode, uid: owner };
    };
    // another user's plain directory, and another user's sticky directory (not root-owned)
    expect(
      readOwnedStateFileWithSeam(file, 1024, { statParent: fakeParent(uid + 1, 0o40755) })
    ).toBeNull();
    expect(
      readOwnedStateFileWithSeam(file, 1024, { statParent: fakeParent(uid + 1, 0o41777) })
    ).toBeNull();
    if (uid !== 0) {
      // root-owned but not sticky
      expect(
        readOwnedStateFileWithSeam(file, 1024, { statParent: fakeParent(0, 0o40755) })
      ).toBeNull();
    }
    // the parent check really asked about the file's directory each time
    expect(new Set(asked)).toEqual(new Set([sandbox]));
    expect(asked.length).toBeGreaterThanOrEqual(2);

    // the two accepted shapes: root-owned sticky (like /tmp) and self-owned
    expect(readOwnedStateFileWithSeam(file, 1024, { statParent: fakeParent(0, 0o41777) })).toBe(
      'x\n'
    );
    expect(readOwnedStateFileWithSeam(file, 1024, { statParent: fakeParent(uid, 0o40700) })).toBe(
      'x\n'
    );
    // a parent that is not a directory
    expect(
      readOwnedStateFileWithSeam(file, 1024, {
        statParent: () => ({ isDirectory: () => false, mode: 0o40700, uid }),
      })
    ).toBeNull();
  });

  function swapIn(path: string, content: string, name: string): void {
    const other = join(sandbox, name);
    writeFileSync(other, content);
    renameSync(other, path);
  }

  it('retries once when an own file is renamed over the path after the lstat, then reads the new version', () => {
    const file = join(sandbox, '.claude-task-outcomes-9');
    writeFileSync(file, 'OLD\n');
    const calls: number[] = [];
    const result = readOwnedStateFileWithSeam(file, 1024, {
      afterLstat: (tries) => {
        calls.push(tries);
        if (tries === 0) swapIn(file, 'NEW\n', 'swap-0');
      },
    });
    expect(calls).toEqual([0, 1]); // the dev/ino mismatch forced the retry
    expect(result).toBe('NEW\n'); // the retry reread cleanly: never the stale or a mixed version
  });

  it('returns null when the path is swapped again after the retry lstat', () => {
    const file = join(sandbox, '.claude-task-outcomes-10');
    writeFileSync(file, 'OLD\n');
    const calls: number[] = [];
    const result = readOwnedStateFileWithSeam(file, 1024, {
      afterLstat: (tries) => {
        calls.push(tries);
        swapIn(file, `V${tries}\n`, `swap-${tries}`);
      },
    });
    expect(calls).toEqual([0, 1]);
    expect(result).toBeNull();
  });

  it('refuses a path swapped to a symlink after the lstat', () => {
    const file = join(sandbox, '.claude-task-outcomes-11');
    const victim = join(sandbox, 'victim');
    writeFileSync(file, 'OLD\n');
    writeFileSync(victim, 'VICTIM\n');
    const result = readOwnedStateFileWithSeam(file, 1024, {
      afterLstat: (tries) => {
        if (tries !== 0) return;
        const link = join(sandbox, 'swap-link');
        symlinkSync(victim, link);
        renameSync(link, file);
      },
    });
    expect(result).toBeNull();
  });
});

describe('outcome file discovery (serve)', () => {
  it('uses the literal /tmp when OMCUSTOM_STATE_DIR is unset or empty', () => {
    expect(stateDir()).toBe('/tmp');
    process.env.OMCUSTOM_STATE_DIR = '';
    expect(stateDir()).toBe('/tmp');
    process.env.OMCUSTOM_STATE_DIR = sandbox;
    expect(stateDir()).toBe(sandbox);
  });

  it('matches only .claude-task-outcomes-<digits>; mktemp siblings and look-alikes are ignored', () => {
    const names = [
      '.claude-task-outcomes-123',
      '.claude-task-outcomes-45',
      '.claude-task-outcomes-123.AbCdEf', // mktemp sibling of the real file
      '.claude-task-outcomes-abc',
      '.claude-task-outcomes-',
      '.claude-task-outcomes-12x',
      'x.claude-task-outcomes-9',
      'claude-task-outcomes-9',
    ];
    for (const name of names) writeFileSync(join(sandbox, name), `${name}\n`);
    process.env.OMCUSTOM_STATE_DIR = sandbox;
    expect(findTaskOutcomeFiles()).toEqual([
      join(sandbox, '.claude-task-outcomes-123'),
      join(sandbox, '.claude-task-outcomes-45'),
    ]);
  });

  it('returns an empty list for a missing state directory', () => {
    process.env.OMCUSTOM_STATE_DIR = join(sandbox, 'missing');
    expect(findTaskOutcomeFiles()).toEqual([]);
  });

  it('OMCUSTOM_TASK_OUTCOMES_FILE set means only that file, even when the state dir has others', () => {
    writeFileSync(join(sandbox, '.claude-task-outcomes-1'), 'scanned\n');
    const elsewhere = join(sandbox, 'chosen.jsonl');
    writeFileSync(elsewhere, 'chosen\n');
    process.env.OMCUSTOM_STATE_DIR = sandbox;
    process.env.OMCUSTOM_TASK_OUTCOMES_FILE = elsewhere;
    expect(findTaskOutcomeFiles()).toEqual([elsewhere]);
    expect(taskOutcomesPath('999')).toBe(elsewhere);
  });

  it('an empty OMCUSTOM_TASK_OUTCOMES_FILE counts as unset, like the hooks shell default expansion', () => {
    process.env.OMCUSTOM_STATE_DIR = sandbox;
    process.env.OMCUSTOM_TASK_OUTCOMES_FILE = '';
    expect(taskOutcomesPath('77')).toBe(`${sandbox}/.claude-task-outcomes-77`);
  });
});

describe('analytics.ts and eval-reader.ts read outcomes only through the guarded reader', () => {
  const analyticsScript = `
    (async () => {
      const mod = await import(process.argv[1]);
      const data = await mod.getAnalytics(process.argv[2]);
      console.log(JSON.stringify({
        total: data.totalInvocations,
        agents: data.agentInvocations.map((a) => a.agentType).sort(),
      }));
    })();
  `;
  const readerScript = `
    (async () => {
      const mod = await import(process.argv[1]);
      const rows = await mod.getSessionSummaries();
      console.log(JSON.stringify(rows.map((r) => [r.sessionId, r.agentCount]).sort()));
    })();
  `;

  function analyticsOf(env: Record<string, string>) {
    const root = join(sandbox, 'root');
    mkdirSync(root, { recursive: true });
    const child = runChild(analyticsScript, [join(SERVE_SERVER_DIR, 'analytics.ts'), root], env);
    expect(child.signal).toBeNull();
    expect(child.status).toBe(0);
    return JSON.parse(child.stdout.trim()) as { total: number; agents: string[] };
  }

  function summariesOf(env: Record<string, string>) {
    const home = join(sandbox, 'home');
    mkdirSync(home, { recursive: true });
    const child = runChild(readerScript, [join(SERVE_SERVER_DIR, 'eval-reader.ts')], {
      ...env,
      HOME: home,
      USERPROFILE: home,
    });
    expect(child.signal).toBeNull();
    expect(child.status).toBe(0);
    return JSON.parse(child.stdout.trim()) as Array<[string, number]>;
  }

  it('getAnalytics: OMCUSTOM_TASK_OUTCOMES_FILE override is the only source', () => {
    const chosen = join(sandbox, 'chosen.jsonl');
    writeFileSync(chosen, `${record('s1', 'agent-a')}\n${record('s1', 'agent-b')}\n`);
    writeFileSync(join(sandbox, '.claude-task-outcomes-1'), `${record('s2', 'agent-scanned')}\n`);
    const data = analyticsOf({
      OMCUSTOM_STATE_DIR: sandbox,
      OMCUSTOM_TASK_OUTCOMES_FILE: chosen,
    });
    expect(data.total).toBe(2);
    expect(data.agents).toEqual(['agent-a', 'agent-b']);
  });

  it('getAnalytics: scan counts the digits-only name and ignores the mktemp sibling, FIFO, symlink and hard link', () => {
    writeFileSync(join(sandbox, '.claude-task-outcomes-10'), `${record('s1', 'agent-real')}\n`);
    writeFileSync(
      join(sandbox, '.claude-task-outcomes-10.AbCdEf'),
      `${record('s9', 'agent-sibling')}\n`
    );
    makeFifo(join(sandbox, '.claude-task-outcomes-11'));
    const victim = join(sandbox, 'victim.jsonl');
    writeFileSync(victim, `${record('s8', 'agent-victim')}\n`);
    symlinkSync(victim, join(sandbox, '.claude-task-outcomes-12'));
    linkSync(victim, join(sandbox, '.claude-task-outcomes-13'));
    const data = analyticsOf({ OMCUSTOM_STATE_DIR: sandbox });
    expect(data.total).toBe(1);
    expect(data.agents).toEqual(['agent-real']);
  });

  it('getSessionSummaries: same discovery rules, sandbox HOME, FIFO does not hang', () => {
    writeFileSync(
      join(sandbox, '.claude-task-outcomes-10'),
      `${record('s1', 'a')}\n${record('s1', 'b')}\n`
    );
    writeFileSync(join(sandbox, '.claude-task-outcomes-10.AbCdEf'), `${record('s9', 'sibling')}\n`);
    makeFifo(join(sandbox, '.claude-task-outcomes-11'));
    const rows = summariesOf({ OMCUSTOM_STATE_DIR: sandbox });
    expect(rows).toEqual([['s1', 2]]);
  });

  it('getSessionSummaries: OMCUSTOM_TASK_OUTCOMES_FILE override is the only source', () => {
    const chosen = join(sandbox, 'chosen.jsonl');
    writeFileSync(chosen, `${record('s3', 'a')}\n`);
    writeFileSync(join(sandbox, '.claude-task-outcomes-1'), `${record('s4', 'scanned')}\n`);
    const rows = summariesOf({
      OMCUSTOM_STATE_DIR: sandbox,
      OMCUSTOM_TASK_OUTCOMES_FILE: chosen,
    });
    expect(rows).toEqual([['s3', 1]]);
  });
});
