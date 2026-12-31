/**
 * #2021 lane A2: the serve package reads hook state files (/tmp/.claude-task-outcomes-<PPID>)
 * only through the guarded readers. Every case runs in a mkdtemp sandbox through the
 * OMCUSTOM_STATE_DIR / OMCUSTOM_TASK_OUTCOMES_FILE overrides; nothing is written to /tmp or $HOME.
 * FIFO cases run in a child process with a timeout so a regression fails instead of hanging.
 *
 * Not testable here [가설]: a regular file (or the state directory) owned by ANOTHER uid (needs root or a second user).
 * The uid comparison is exercised by mocking process.getuid, which proves the check exists but
 * not that the kernel reports a foreign owner the same way.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as evalState from '../../../packages/eval-core/src/collect/state-file.js';
import { getAnalytics } from '../../../packages/serve/src/lib/server/analytics.js';
import * as serveState from '../../../packages/serve/src/lib/server/state-file.js';
import {
  DEFAULT_MAX_STATE_BYTES,
  findTaskOutcomeFiles,
  hasSafeParent,
  readOwnedStateFile,
  readOwnedStateFileWithSeam,
  resolveStateDir,
  type StateDirStat,
  stateDir,
  taskOutcomesPath,
} from '../../../packages/serve/src/lib/server/state-file.js';

const SERVE_SERVER_DIR = resolve(import.meta.dir, '../../../packages/serve/src/lib/server');
const ENV_NAMES = ['OMCUSTOM_STATE_DIR', 'OMCUSTOM_TASK_OUTCOMES_FILE'] as const;
// The dashboard also reads ~/.omcustom/eval.db.
const HOME_NAMES = ['HOME', 'USERPROFILE'] as const;
const CHILD_TIMEOUT_MS = 8000;

let sandbox: string;
const savedEnv = new Map<string, string | undefined>();

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'omc-serve-state-'));
  for (const name of ENV_NAMES) {
    savedEnv.set(name, process.env[name]);
    delete process.env[name];
  }
  for (const name of HOME_NAMES) {
    savedEnv.set(name, process.env[name]);
    process.env[name] = sandbox;
  }
});

afterEach(() => {
  for (const name of [...ENV_NAMES, ...HOME_NAMES]) {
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

// The same input bytes and hand-written answers exercise both independent implementations.
const tailCases = [
  ['limit minus one', 'abc', 4, 'abc', false],
  ['exact limit', 'abc\n', 4, 'abc\n', false],
  ['limit plus one', 'ab\nc\n', 4, 'c\n', true],
  ['inside a UTF-8 character', 'a€\nø\n', 5, 'ø\n', true],
  ['exact line start', 'old\nabc\n', 4, 'abc\n', true],
  ['no LF in the tail', 'old\nabcdef', 4, '', true],
  ['one overlong line', 'abcdef\n', 4, '', true],
  ['last line without LF', 'old\nx\ny', 4, 'x\ny', true],
] as const;

for (const [name, state] of [
  ['eval-core', evalState],
  ['serve', serveState],
] as const) {
  describe(`readOwnedStateTail (${name})`, () => {
    for (const [label, input, limit, text, partial] of tailCases) {
      it(label, () => {
        const file = join(sandbox, 'ledger');
        const bytes = Buffer.from(input);
        writeFileSync(file, bytes);
        const result = state.readOwnedStateTail(file, limit);
        expect(readFileSync(file)).toEqual(bytes);
        expect(result).toEqual({ text, partial });
      });
    }

    it('retries a short read once and refuses a second shrink', () => {
      const file = join(sandbox, 'ledger');
      writeFileSync(file, 'old\nabc\n');
      const calls: number[] = [];
      const result = state.readOwnedStateTailWithSeam(file, 4, {
        afterFstat: (tries) => {
          calls.push(tries);
          truncateSync(file, 7 - tries);
        },
      });
      expect(readFileSync(file, 'utf8')).toBe('old\nab');
      expect(calls).toEqual([0, 1]);
      expect(result).toBeNull();
    });

    it('retries from a fresh size after a single shrink', () => {
      const file = join(sandbox, 'ledger');
      writeFileSync(file, 'abc\nxyz\n');
      const calls: number[] = [];
      const result = state.readOwnedStateTailWithSeam(file, 4, {
        afterFstat: (tries) => {
          calls.push(tries);
          if (tries === 0) truncateSync(file, 4);
        },
      });
      expect(readFileSync(file, 'utf8')).toBe('abc\n');
      expect(calls).toEqual([0, 1]);
      expect(result).toEqual({ text: 'abc\n', partial: false });
    });

    it('uses the fstat size and leaves later appends for the next read', () => {
      const file = join(sandbox, 'ledger');
      writeFileSync(file, 'old\n');
      const result = state.readOwnedStateTailWithSeam(file, 4, {
        afterLstat: () => appendFileSync(file, 'now\n'),
        afterFstat: () => appendFileSync(file, 'new\n'),
      });
      expect(readFileSync(file, 'utf8')).toBe('old\nnow\nnew\n');
      expect(result).toEqual({ text: 'now\n', partial: true });
      expect(state.readOwnedStateTail(file, 4)).toEqual({ text: 'new\n', partial: true });
      expect(readFileSync(file, 'utf8')).toBe('old\nnow\nnew\n');
    });

    it('refuses unsafe parents, foreign owners and links to a large file', () => {
      const file = join(sandbox, 'large');
      const bytes = Buffer.from(`${'x'.repeat(1_048_576)}\nok\n`);
      writeFileSync(file, bytes);
      const uid = lstatSync(file).uid;
      const foreign = () => ({ isDirectory: () => true, mode: 0o40700, uid: uid + 1 });
      const limit = DEFAULT_MAX_STATE_BYTES;
      expect(state.readOwnedStateTailWithSeam(file, limit, { statParent: foreign })).toBeNull();
      expect(readFileSync(file).equals(bytes)).toBe(true);
      const original = process.getuid;
      try {
        // The parent now passes, but the file still belongs to the real uid.
        process.getuid = () => uid + 1;
        expect(state.readOwnedStateTailWithSeam(file, limit, { statParent: foreign })).toBeNull();
      } finally {
        process.getuid = original;
      }
      expect(readFileSync(file).equals(bytes)).toBe(true);
      const link = join(sandbox, 'link');
      symlinkSync(file, link);
      expect(state.readOwnedStateTail(link)).toBeNull();
      expect(readFileSync(file).equals(bytes)).toBe(true);
      const hard = join(sandbox, 'hard');
      linkSync(file, hard);
      expect(state.readOwnedStateTail(hard)).toBeNull();
      expect(readFileSync(file).equals(bytes)).toBe(true);
    });

    it('refuses a large file replaced after both lstats', () => {
      const file = join(sandbox, 'ledger');
      const other = join(sandbox, 'replacement');
      writeFileSync(file, 'old\nabc\n');
      const calls: number[] = [];
      const result = state.readOwnedStateTailWithSeam(file, 4, {
        afterLstat: (tries) => {
          calls.push(tries);
          writeFileSync(other, `new\nv${tries}\n`);
          renameSync(other, file);
        },
      });
      expect(readFileSync(file, 'utf8')).toBe('new\nv1\n');
      expect(calls).toEqual([0, 1]);
      expect(result).toBeNull();
    });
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
        const tail = mod.readOwnedStateTail(process.argv[2]);
        console.log(JSON.stringify({ result, tail, ms: Date.now() - started }));
      })();
    `;
    const child = runChild(script, [join(SERVE_SERVER_DIR, 'state-file.ts'), fifo], {});
    expect(child.signal).toBeNull();
    expect(child.status).toBe(0);
    const out = JSON.parse(child.stdout.trim()) as {
      result: string | null;
      tail: unknown;
      ms: number;
    };
    expect(out.result).toBeNull();
    expect(out.tail).toBeNull();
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

// #2048: the default state directory is <base>/omcustom-state-<uid> (darwin base = `getconf
// DARWIN_USER_TEMP_DIR`, else /tmp), never a bare /tmp; only that computed default is lstat-checked,
// an OMCUSTOM_STATE_DIR override is returned verbatim (#2021 semantics, same as the hooks). Cases reach the darwin/linux branches,
// getconf failures and a foreign-owned directory through the injected StateDirDeps (lstat/getconf/
// platform/uid/env), so they run identically on any machine; the real-filesystem cases use an
// mkdtemp sandbox as the getconf base. Foreign owner is simulated by an injected lstat result [가설]:
// it proves the owner comparison exists, not that the kernel reports a foreign owner the same way.
describe('resolveStateDir (#2048)', () => {
  const uid = process.getuid?.() ?? 0;
  const dirStat = (mode: number, owner = uid, isDir = true): StateDirStat => ({
    isDirectory: () => isDir,
    mode,
    uid: owner,
  });
  const failGetconf = (): string | null => {
    throw new Error('getconf must not run on this branch');
  };
  function recordingLstat(stat: StateDirStat): {
    paths: string[];
    lstat: (path: string) => StateDirStat;
  } {
    const paths: string[] = [];
    return {
      paths,
      lstat: (path) => {
        paths.push(path);
        return stat;
      },
    };
  }

  it('returns OMCUSTOM_STATE_DIR verbatim without getconf or lstat, even for a 0755/foreign dir', () => {
    // positive: the lstat would reject all of these, but it is never called for an override
    for (const stat of [
      dirStat(0o40755),
      dirStat(0o40700, uid + 1),
      dirStat(0o120700, uid, false),
    ]) {
      const rec = recordingLstat(stat);
      const dir = resolveStateDir({
        env: { OMCUSTOM_STATE_DIR: '/x/y/' },
        platform: 'darwin',
        getconf: failGetconf,
        lstat: rec.lstat,
      });
      expect(dir).toBe('/x/y/');
      expect(rec.paths).toEqual([]);
    }
    // even with no known uid the override is returned
    expect(resolveStateDir({ env: { OMCUSTOM_STATE_DIR: '/x/y' }, getconf: failGetconf })).toBe(
      '/x/y'
    );
  });

  it('an empty OMCUSTOM_STATE_DIR counts as unset and falls through to the default', () => {
    const rec = recordingLstat(dirStat(0o40700));
    const dir = resolveStateDir({
      env: { OMCUSTOM_STATE_DIR: '' },
      platform: 'linux',
      lstat: rec.lstat,
    });
    expect(dir).toBe(`/tmp/omcustom-state-${uid}`);
  });

  it('linux branch: /tmp/omcustom-state-<uid>, getconf never runs', () => {
    for (const platform of ['linux', 'freebsd'] as const) {
      const rec = recordingLstat(dirStat(0o40700));
      const dir = resolveStateDir({ env: {}, platform, getconf: failGetconf, lstat: rec.lstat });
      expect(dir).toBe(`/tmp/omcustom-state-${uid}`);
      expect(rec.paths).toEqual([`/tmp/omcustom-state-${uid}`]);
    }
  });

  it('uses the injected uid in the directory name and in the owner comparison', () => {
    const ok = resolveStateDir({
      env: {},
      platform: 'linux',
      uid: 4242,
      lstat: recordingLstat(dirStat(0o40700, 4242)).lstat,
    });
    expect(ok).toBe('/tmp/omcustom-state-4242');
    const foreign = resolveStateDir({
      env: {},
      platform: 'linux',
      uid: 4242,
      lstat: recordingLstat(dirStat(0o40700, 4243)).lstat,
    });
    expect(foreign).toBeNull();
  });

  it('darwin branch: getconf output with the trailing slash and newline stripped', () => {
    const rec = recordingLstat(dirStat(0o40700));
    const dir = resolveStateDir({
      env: {},
      platform: 'darwin',
      getconf: () => '/var/folders/ab/xyz/T/\n',
      lstat: rec.lstat,
    });
    expect(dir).toBe(`/var/folders/ab/xyz/T/omcustom-state-${uid}`);
    expect(rec.paths).toEqual([`/var/folders/ab/xyz/T/omcustom-state-${uid}`]);
  });

  it('darwin: getconf failure or unusable output is a refusal, never /tmp, and no lstat runs', () => {
    const outputs: Array<() => string | null> = [
      () => null, // non-zero exit / spawn failure
      () => {
        throw new Error('spawn failed');
      },
      () => '', // prints nothing
      () => '\n',
      () => '/\n', // strips to an empty base
      () => 'relative/dir/\n', // not absolute
    ];
    for (const getconf of outputs) {
      const rec = recordingLstat(dirStat(0o40700));
      expect(
        resolveStateDir({ env: {}, platform: 'darwin', getconf, lstat: rec.lstat })
      ).toBeNull();
      expect(rec.paths).toEqual([]);
    }
  });

  it('accepts only a directory owned by us with no group/other bits and owner rwx', () => {
    const resolve1 = (stat: StateDirStat) =>
      resolveStateDir({ env: {}, platform: 'linux', lstat: () => stat });
    const want = `/tmp/omcustom-state-${uid}`;
    expect(resolve1(dirStat(0o40700))).toBe(want); // positive
    expect(resolve1(dirStat(0o40755))).toBeNull(); // group/other read+exec
    expect(resolve1(dirStat(0o40750))).toBeNull(); // group read+exec
    expect(resolve1(dirStat(0o40705))).toBeNull(); // other read+exec
    expect(resolve1(dirStat(0o40770))).toBeNull(); // group rwx
    expect(resolve1(dirStat(0o40701))).toBeNull(); // other exec only
    expect(resolve1(dirStat(0o40500))).toBeNull(); // owner not writable
    expect(resolve1(dirStat(0o40600))).toBeNull(); // owner not searchable
    expect(resolve1(dirStat(0o40000))).toBeNull();
    expect(resolve1(dirStat(0o40700, uid + 1))).toBeNull(); // foreign owner
    expect(resolve1(dirStat(0o40700, 0))).toBe(uid === 0 ? want : null); // root-owned is not ours
    expect(resolve1(dirStat(0o120700, uid, false))).toBeNull(); // lstat of a symlink: not a directory
    expect(resolve1(dirStat(0o100600, uid, false))).toBeNull(); // regular file
  });

  it('a throwing lstat (ENOENT, EACCES) is a refusal', () => {
    const dir = resolveStateDir({
      env: {},
      platform: 'linux',
      lstat: () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
    });
    expect(dir).toBeNull();
  });

  describe('real filesystem (sandbox as the getconf base)', () => {
    const viaSandbox = (): string | null =>
      resolveStateDir({ env: {}, platform: 'darwin', getconf: () => `${sandbox}/\n` });
    const target = (): string => join(sandbox, `omcustom-state-${uid}`);

    it('missing directory: null, and the reader creates nothing', () => {
      expect(viaSandbox()).toBeNull();
      expect(existsSync(target())).toBe(false);
      expect(readdirSync(sandbox)).toEqual([]);
    });

    it('a 0700 directory of ours is accepted; loosening it to 0755 or 0750 refuses it', () => {
      mkdirSync(target());
      chmodSync(target(), 0o700);
      expect(viaSandbox()).toBe(target());
      chmodSync(target(), 0o755);
      expect(viaSandbox()).toBeNull();
      chmodSync(target(), 0o750);
      expect(viaSandbox()).toBeNull();
      chmodSync(target(), 0o700);
      expect(viaSandbox()).toBe(target());
    });

    it('a symlink to a private directory is refused (lstat, not stat)', () => {
      const real = join(sandbox, 'real-private');
      mkdirSync(real);
      chmodSync(real, 0o700);
      symlinkSync(real, target());
      expect(lstatSync(target()).isSymbolicLink()).toBe(true);
      expect(viaSandbox()).toBeNull();
    });

    it('a regular file at the directory name is refused', () => {
      writeFileSync(target(), 'x');
      expect(viaSandbox()).toBeNull();
    });
  });

  it.skipIf(process.platform !== 'darwin')(
    'darwin integration: the resolved base equals `getconf DARWIN_USER_TEMP_DIR`',
    () => {
      const real = spawnSync('getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' });
      expect(real.status).toBe(0);
      const base = real.stdout.replace(/\n+$/, '').replace(/\/+$/, '');
      expect(base.startsWith('/')).toBe(true);
      const dir = resolveStateDir({ env: {}, lstat: () => dirStat(0o40700) });
      expect(dir).toBe(`${base}/omcustom-state-${uid}`);
    }
  );

  describe('stateDir() with the real process environment', () => {
    it('OMCUSTOM_STATE_DIR set to a private sandbox is returned verbatim', () => {
      process.env.OMCUSTOM_STATE_DIR = sandbox;
      expect(stateDir()).toBe(sandbox);
    });

    it('a 0755 override is returned verbatim and its outcome files are discovered', () => {
      chmodSync(sandbox, 0o755);
      process.env.OMCUSTOM_STATE_DIR = sandbox;
      writeFileSync(join(sandbox, '.claude-task-outcomes-1'), 'x\n');
      expect(stateDir()).toBe(sandbox);
      expect(findTaskOutcomeFiles()).toEqual([join(sandbox, '.claude-task-outcomes-1')]);
      expect(taskOutcomesPath('1')).toBe(`${sandbox}/.claude-task-outcomes-1`);
    });

    it('a 0755 computed default (negative) yields no state dir, no files and no path', () => {
      const deps = { env: {}, platform: 'darwin', getconf: () => `${sandbox}/\n` } as const;
      const dir = join(sandbox, `omcustom-state-${uid}`);
      mkdirSync(dir);
      chmodSync(dir, 0o700);
      expect(resolveStateDir(deps)).toBe(dir);
      expect(taskOutcomesPath('1', deps)).toBe(`${dir}/.claude-task-outcomes-1`);
      chmodSync(dir, 0o755);
      expect(resolveStateDir(deps)).toBeNull();
      expect(taskOutcomesPath('1', deps)).toBeNull();
    });

    it('OMCUSTOM_TASK_OUTCOMES_FILE still wins over an unusable default', () => {
      process.env.OMCUSTOM_TASK_OUTCOMES_FILE = join(sandbox, 'chosen.jsonl');
      const deps = { env: {}, platform: 'darwin', getconf: () => null } as const;
      expect(taskOutcomesPath('1', deps)).toBe(join(sandbox, 'chosen.jsonl'));
    });

    it('unset or empty override never yields the literal /tmp', () => {
      const dir = join(sandbox, `omcustom-state-${uid}`);
      mkdirSync(dir, { mode: 0o700 });
      for (const value of [undefined, '']) {
        if (value === undefined) delete process.env.OMCUSTOM_STATE_DIR;
        else process.env.OMCUSTOM_STATE_DIR = value;
        // env is left out, so the real process.env decides; the base stays in the sandbox.
        expect(resolveStateDir({ platform: 'darwin', getconf: () => `${sandbox}/\n` })).toBe(dir);
      }
    });
  });
});

describe('outcome file discovery (serve)', () => {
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
  it('counts the newest record over 1 MiB alongside a whole file', async () => {
    process.env.OMCUSTOM_STATE_DIR = sandbox;
    const cut = join(sandbox, '.claude-task-outcomes-1');
    const full = join(sandbox, '.claude-task-outcomes-2');
    const last = record('a', 'recent');
    const first = record('a', 'old').padEnd(1_048_576 - last.length);
    const bytes = Buffer.from(`${first}\n${last}`);
    expect(bytes.length).toBe(1_048_577);
    writeFileSync(cut, bytes);
    const whole = Buffer.from(record('b', 'whole'));
    writeFileSync(full, whole);
    const data = await getAnalytics(sandbox);
    expect(readFileSync(cut).equals(bytes)).toBe(true);
    expect(readFileSync(full)).toEqual(whole);
    expect(data.totalInvocations).toBe(2);
    expect(data.agentInvocations.map((row) => row.agentType).sort()).toEqual(['recent', 'whole']);
    expect(data.partial).toBe(true);
  });

  it('keeps partial for empty analytics, MEMORY.md fallback and a fallback error', async () => {
    const file = join(sandbox, 'ledger');
    process.env.OMCUSTOM_TASK_OUTCOMES_FILE = file;
    const bytes = Buffer.from('x'.repeat(1_048_577));
    writeFileSync(file, bytes);
    const empty = await getAnalytics(sandbox);
    expect(readFileSync(file).equals(bytes)).toBe(true);
    const dir = join(sandbox, '.claude', 'agent-memory', 'qa');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'MEMORY.md'), '## Metrics\n| qa | 4 | 75% | sonnet | 2026-01-02 |\n');
    const fallback = await getAnalytics(sandbox);
    expect(readFileSync(file).equals(bytes)).toBe(true);
    // An invalid project root makes path.join throw after the ledger has been read.
    const failed = await getAnalytics(null as unknown as string);
    expect(readFileSync(file).equals(bytes)).toBe(true);
    expect(empty).toMatchObject({ totalInvocations: 0, partial: true });
    expect(fallback).toMatchObject({ totalInvocations: 4, successRate: 0.75, partial: true });
    expect(failed).toMatchObject({ totalInvocations: 0, partial: true });
  });

  describe('MEMORY.md fallback without ledger rows', () => {
    // Copied from the "Metrics Section Format" of SHOULD-memory-integration.md (R011), the format
    // that sys-memory-keeper is told to write.
    const documented = [
      '## Metrics [auto-updated by sys-memory-keeper]',
      '',
      '| Agent Type | Tasks | Success Rate | Avg Model | Last Used |',
      '|------------|-------|-------------|-----------|-----------|',
      '| lang-golang-expert | 12 | 92% | sonnet | 2026-03-15 |',
      '| mgr-gitnerd | 8 | 100% | sonnet | 2026-03-15 |',
    ].join('\n');
    const documentedRows = [
      { agentType: 'lang-golang-expert', count: 12, successRate: 0.92, lastUsed: '2026-03-15' },
      { agentType: 'mgr-gitnerd', count: 8, successRate: 1, lastUsed: '2026-03-15' },
    ];

    function memory(scope: string, content: string): void {
      const dir = join(sandbox, '.claude', scope, 'sys-memory-keeper');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'MEMORY.md'), content);
    }

    beforeEach(() => {
      process.env.OMCUSTOM_STATE_DIR = sandbox;
    });

    const other = '| other | 5 | 50% | opus | 2026-01-01 |';
    for (const [label, content] of [
      ['at the end of the file', `# Memory\n\n${documented}`],
      ['between other sections', `## A\n${other}\n\n${documented}\n\n## B\n${other}\n`],
      ['with CRLF', `# Memory\n\n${documented}\n\n## B\n${other}\n`.replaceAll('\n', '\r\n')],
    ] as const) {
      it(`reads the documented table ${label}`, async () => {
        memory('agent-memory-local', content);
        const data = await getAnalytics(sandbox);
        expect(data.agentInvocations).toEqual(documentedRows);
        expect(data).toMatchObject({ totalInvocations: 20, successRate: 0.95, partial: false });
      });
    }

    it('reads the project scope of older installations, and only the local file when both exist', async () => {
      memory('agent-memory', documented);
      expect((await getAnalytics(sandbox)).totalInvocations).toBe(20);
      memory('agent-memory-local', `## Metrics\n${other}\n`);
      expect((await getAnalytics(sandbox)).agentInvocations.map((r) => r.agentType)).toEqual([
        'other',
      ]);
      memory('agent-memory-local', '# Memory without the table\n');
      expect((await getAnalytics(sandbox)).totalInvocations).toBe(20);
    });

    it('reads 1% as one percent and ignores the step lines of the agent-eval guide', async () => {
      const step = '- [eval-step] task=t step=1 tool=Read target=a elapsed_ms=142 status=ok';
      memory('agent-memory-local', `## Metrics\n${step}\n| qa | 100 | 1% | opus | 2026-01-01 |\n`);
      const data = await getAnalytics(sandbox);
      expect(data).toMatchObject({ totalInvocations: 100, successRate: 0.01 });
      expect(data.agentInvocations).toHaveLength(1);
    });
  });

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
      const { sessions: rows } = await mod.getSessionSummaries();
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
