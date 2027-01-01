/**
 * Unit tests for serve.ts — background server lifecycle management
 */

import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import type { ChildProcess } from 'node:child_process';
import * as childProcess from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import * as nodeFs from 'node:fs';
import {
  existsSync,
  linkSync,
  lstatSync,
  readFileSync,
  renameSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import * as fsp from 'node:fs/promises';
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as timersPromises from 'node:timers/promises';
import {
  BOOT_MAX_AGE_MS,
  CLAIM_MAX_AGE_MS,
  DEFAULT_PORT,
  findServeBuildDir,
  getServeState,
  InvalidPortError,
  PARTIAL_RECORD_GRACE_MS,
  resolvePort,
  resolveServePidFile,
  ServePidFileError,
  type ServeStartResult,
  startServeBackground,
  stopServe,
} from '../../../src/cli/serve.js';
import * as serveClient from '../../../src/cli/serve-client.js';

const PID_FILE_NAME = '.omcustom-serve.pid';

// The real fs functions, captured before any test spies on them: a spy that
// injects an interleaving calls through to these.
const realAccess = fsp.access;
const realLink = fsp.link;
const realReadFile = fsp.readFile;
const realRename = fsp.rename;
const realWriteFile = fsp.writeFile;

/** A PID that is not a running process (ESRCH). */
const DEAD_PID = 999999999;

/** An error carrying a Node errno code. */
function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: injected`), { code });
}

/** A `process.kill` stand-in: {@link DEAD_PID} does not exist, every other PID does. */
function fakeKill(pid: number): true {
  if (pid === DEAD_PID) {
    throw errnoError('ESRCH');
  }
  return true;
}

/**
 * A `process.kill` stand-in where `pid` fails with errno `code` and every other
 * PID behaves as in {@link fakeKill}.
 */
function killFailingWith(pid: number, code: string): (target: number) => true {
  return (target: number): true => {
    if (target === pid) {
      throw errnoError(code);
    }
    return fakeKill(target);
  };
}

/** A PID that exists but belongs to another user (signal 0 fails with EPERM). */
const OTHER_USER_PID = 424243;

/** What a start records for its server. The port matters only to `serve-client`, which is stubbed. */
function serverRecord(pid: number, port = DEFAULT_PORT): string {
  return JSON.stringify({ pid, port, id: 'id-1', secret: 'secret-1' });
}

/** Whether a record says that a server runs, starts, or may run. */
async function isServeRunning(): Promise<boolean> {
  return !['stopped', 'unreadable'].includes((await getServeState()).status);
}

/** The PID of the server that is running, if any. */
async function getServerPid(): Promise<number | null> {
  const state = await getServeState();
  return state.status === 'running' ? state.pid : null;
}

/** Set a file's mtime `ms` (plus one second of margin) into the past. */
function backdate(path: string, ms: number): void {
  const past = new Date(Date.now() - ms - 1000);
  utimesSync(path, past, past);
}

/**
 * Run `fn` with `Date.now()` fixed at `ageMs` after the file's mtime, so an
 * age check sees exactly that age however long the test takes.
 */
async function atAge(path: string, ageMs: number, fn: () => Promise<void>): Promise<void> {
  const { mtimeMs } = lstatSync(path);
  const nowSpy = spyOn(Date, 'now').mockReturnValue(mtimeMs + ageMs);
  try {
    await fn();
  } finally {
    nowSpy.mockRestore();
  }
}

/** A promise with its resolver, for holding an operation at a chosen point. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open: () => void = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open };
}

/** The most a call may take to its hold: far more than it needs, and less than a test may take. */
const HOLD_LIMIT_MS = 10_000;

/** A step at which a spied operation waits until the test lets it go on. */
interface Hold {
  /** For the spy: report that the step was reached, then wait. */
  arrive: () => Promise<void>;
  /** For the test: wait until the step was reached; `call` is the call that has to get there. */
  reached: (call: Promise<unknown>) => Promise<void>;
  open: () => void;
}

function holdAt(step: string): Hold {
  const arrival = gate();
  const release = gate();
  return {
    arrive: () => {
      arrival.open();
      return release.opened;
    },
    reached: async (call) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const missed = await Promise.race([
        arrival.opened.then(() => null),
        call.then(
          (result) => `the call returned ${JSON.stringify(result)} first`,
          (error: unknown) => `the call failed first: ${String(error)}`
        ),
        new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve(`nothing for ${HOLD_LIMIT_MS} ms`), HOLD_LIMIT_MS);
        }),
      ]);
      clearTimeout(timer);
      if (missed !== null) {
        throw new Error(`Not reached: ${step} (${missed})`);
      }
    },
    open: release.open,
  };
}

/**
 * The calls and holds of a test that interleaves them. `end` belongs in `finally`, before the spies
 * are restored: a call that a failed test leaves behind would go on without them, spawn a real
 * server, or fail once the folder of the test is gone.
 */
function interleaving() {
  const holds: Hold[] = [];
  const calls: Array<Promise<unknown>> = [];
  return {
    hold: (step: string): Hold => {
      const hold = holdAt(step);
      holds.push(hold);
      return hold;
    },
    run: <T>(call: Promise<T>): Promise<T> => {
      call.catch(() => {}); // the test may end before it awaits this call
      calls.push(call);
      return call;
    },
    end: async (): Promise<void> => {
      for (const hold of holds) {
        hold.open();
      }
      await Promise.allSettled(calls);
    },
  };
}

/** root bypasses permission bits, so tests that rely on them cannot fail as intended. */
const RUNNING_AS_ROOT = process.getuid?.() === 0;

describe('serve.ts', () => {
  let tempDir: string;
  // The PID file is resolved from process.env.HOME on every call, so each test
  // points HOME at its own temp directory and never touches the real home.
  let fakeHome: string;
  let pidFile: string;
  let originalHome: string | undefined;
  // The servers here are stubs that never listen. Real ones: serve-start.test.ts.
  let portSpy: ReturnType<typeof spyOn<typeof serveClient, 'isPortInUse'>>;
  let probeSpy: ReturnType<typeof spyOn<typeof serveClient, 'probeServer'>>;
  let stopSpy: ReturnType<typeof spyOn<typeof serveClient, 'requestStop'>>;
  let readySpy: ReturnType<typeof spyOn<typeof serveClient, 'waitUntilServing'>>;
  // Fake npm package roots created by a test, removed in afterEach
  let npmRoots: string[];

  /** A temp directory laid out as an omcustom package root with a built serve. */
  async function makeFakeNpmPackageRoot(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), 'omcustom-serve-npmroot-'));
    npmRoots.push(root);
    const buildDir = join(root, 'packages', 'serve', 'build');
    await mkdir(buildDir, { recursive: true });
    await writeFile(join(buildDir, 'index.js'), '// mock npm build for test');
    return root;
  }

  beforeEach(async () => {
    npmRoots = [];
    tempDir = await mkdtemp(join(tmpdir(), 'omcustom-serve-test-'));
    fakeHome = await mkdtemp(join(tmpdir(), 'omcustom-serve-home-'));
    pidFile = join(fakeHome, PID_FILE_NAME);
    originalHome = process.env.HOME;
    process.env.HOME = fakeHome;
    portSpy = spyOn(serveClient, 'isPortInUse').mockResolvedValue(false);
    probeSpy = spyOn(serveClient, 'probeServer').mockResolvedValue('ours');
    stopSpy = spyOn(serveClient, 'requestStop').mockResolvedValue(true);
    readySpy = spyOn(serveClient, 'waitUntilServing').mockResolvedValue('serving');
  });

  afterEach(async () => {
    portSpy.mockRestore();
    probeSpy.mockRestore();
    stopSpy.mockRestore();
    readySpy.mockRestore();
    if (originalHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = originalHome;
    }
    await rm(tempDir, { recursive: true, force: true });
    await rm(fakeHome, { recursive: true, force: true });
    for (const root of npmRoots) {
      await rm(root, { recursive: true, force: true });
    }
  });

  /** The PID file and what a start can leave beside it, without the server's log. */
  async function pidFiles(): Promise<string[]> {
    return (await readdir(fakeHome)).filter((name) => name !== '.omcustom-serve.log');
  }

  /** The PID in the PID file, whatever kind of record it holds. */
  function recordedPid(): number {
    const text = readFileSync(pidFile, 'utf-8');
    return text.startsWith('{') ? (JSON.parse(text) as { pid: number }).pid : Number(text);
  }

  /**
   * Run `fn` with the cwd set to a fresh temp directory and HOME set to the
   * RELATIVE path `rel-home` (so a relative-home PID file would land inside
   * that temp directory, never in the real cwd). Returns the would-be PID file.
   */
  async function withRelativeHome(fn: (relativePidFile: string) => Promise<void>): Promise<void> {
    const cwdDir = await mkdtemp(join(tmpdir(), 'omcustom-serve-relhome-'));
    const originalCwd = process.cwd();
    process.chdir(cwdDir);
    process.env.HOME = 'rel-home';
    try {
      await mkdir(join(cwdDir, 'rel-home'), { recursive: true });
      await fn(join(cwdDir, 'rel-home', PID_FILE_NAME));
    } finally {
      process.chdir(originalCwd);
      await rm(cwdDir, { recursive: true, force: true });
    }
  }

  describe('resolveServePidFile', () => {
    it('should place the PID file directly under HOME', () => {
      expect(resolveServePidFile()).toBe(pidFile);
    });

    it('should re-read HOME on every call (never memoised)', async () => {
      const otherHome = await mkdtemp(join(tmpdir(), 'omcustom-serve-home2-'));
      try {
        expect(resolveServePidFile()).toBe(pidFile);
        process.env.HOME = otherHome;
        expect(resolveServePidFile()).toBe(join(otherHome, PID_FILE_NAME));
      } finally {
        await rm(otherHome, { recursive: true, force: true });
      }
    });

    it('should skip an empty HOME and use the next home source (no cwd-relative path)', () => {
      const result = resolveServePidFile({ envHome: () => '', osHome: () => fakeHome });
      expect(result).toBe(pidFile);
    });

    it('should return null when no home source yields a value', () => {
      const result = resolveServePidFile({
        envHome: () => '',
        osHome: () => '',
        passwdHome: () => '',
      });
      expect(result).toBeNull();
    });

    it('should return null when the resolved home is a relative path', () => {
      process.env.HOME = 'rel-home';
      expect(resolveServePidFile()).toBeNull();
    });
  });

  describe('resolvePort', () => {
    let saved: string | undefined;

    beforeEach(() => {
      saved = process.env.OMCUSTOM_PORT;
    });

    afterEach(() => {
      if (saved === undefined) delete process.env.OMCUSTOM_PORT;
      else process.env.OMCUSTOM_PORT = saved;
    });

    it.each<[string | undefined, string | undefined, number]>([
      [undefined, undefined, 4321],
      [undefined, '', 4321],
      [undefined, '5000', 5000],
      ['6000', '5000', 6000],
      ['6000', 'nonsense', 6000],
      ['65535', undefined, 65535],
    ])('should read --port %p with OMCUSTOM_PORT %p as %p', (option, variable, port) => {
      if (variable === undefined) delete process.env.OMCUSTOM_PORT;
      else process.env.OMCUSTOM_PORT = variable;
      expect(resolvePort(option)).toBe(port);
    });

    it.each(['0', '65536', '-1', '80.5', '1e3', ' 80', 'abc', ''])('should reject %p', (value) => {
      expect(() => resolvePort(value)).toThrow(new InvalidPortError('--port', value));
      if (value === '') return; // an empty variable counts as not set
      process.env.OMCUSTOM_PORT = value;
      expect(() => resolvePort()).toThrow(new InvalidPortError('OMCUSTOM_PORT', value));
    });
  });

  describe('DEFAULT_PORT', () => {
    it('should export 4321 as the default port', () => {
      expect(DEFAULT_PORT).toBe(4321);
    });
  });

  describe('findServeBuildDir', () => {
    it('should return null when build directory does not exist', () => {
      const result = findServeBuildDir(tempDir, { skipNpmFallback: true });
      expect(result).toBeNull();
    });

    it('should return monorepo local build path when packages/serve/build/index.js exists', async () => {
      const buildDir = join(tempDir, 'packages', 'serve', 'build');
      await mkdir(buildDir, { recursive: true });
      await writeFile(join(buildDir, 'index.js'), '// build output');

      const result = findServeBuildDir(tempDir);

      expect(result).toBe(buildDir);
    });

    it('should prefer monorepo local build over npm package build', async () => {
      const localBuildDir = join(tempDir, 'packages', 'serve', 'build');
      await mkdir(localBuildDir, { recursive: true });
      await writeFile(join(localBuildDir, 'index.js'), '// local build');
      const npmRoot = await makeFakeNpmPackageRoot();

      const result = findServeBuildDir(tempDir, { npmPackageRoot: npmRoot });

      expect(result).toBe(localBuildDir);
    });

    it('should return null when build directory exists but index.js is missing', async () => {
      const buildDir = join(tempDir, 'packages', 'serve', 'build');
      await mkdir(buildDir, { recursive: true });
      // No index.js created

      const result = findServeBuildDir(tempDir, { skipNpmFallback: true });

      expect(result).toBeNull();
    });

    it('should return npm package build path when local build is absent and npm build exists', async () => {
      // The fake package root lives in its own temp directory — nothing is
      // written under the repository's packages/serve.
      const npmRoot = await makeFakeNpmPackageRoot();
      const npmBuildPath = join(npmRoot, 'packages', 'serve', 'build');

      // tempDir has no local packages/serve/build — npm fallback should trigger
      const result = findServeBuildDir(tempDir, { npmPackageRoot: npmRoot });

      expect(result).toBe(npmBuildPath);
    });

    it('should return null when neither local nor injected npm build has index.js', async () => {
      const emptyRoot = await mkdtemp(join(tmpdir(), 'omcustom-serve-npmroot-'));
      npmRoots.push(emptyRoot);
      await mkdir(join(emptyRoot, 'packages', 'serve', 'build'), { recursive: true });

      const result = findServeBuildDir(tempDir, { npmPackageRoot: emptyRoot });

      expect(result).toBeNull();
    });

    it('should not consult the npm fallback when skipNpmFallback is true', async () => {
      const npmRoot = await makeFakeNpmPackageRoot();

      const result = findServeBuildDir(tempDir, { skipNpmFallback: true, npmPackageRoot: npmRoot });

      expect(result).toBeNull();
    });

    it('should default the npm fallback root to the package root above this module', () => {
      // Record the paths probed without touching the real filesystem.
      const probed: string[] = [];
      const existsSpy = spyOn(nodeFs, 'existsSync').mockImplementation((path) => {
        probed.push(String(path));
        return false;
      });
      try {
        const result = findServeBuildDir(tempDir);

        expect(result).toBeNull();
      } finally {
        existsSpy.mockRestore();
      }

      const repoRoot = join(import.meta.dirname, '..', '..', '..');
      expect(probed).toEqual([
        join(tempDir, 'packages', 'serve', 'build', 'index.js'),
        join(repoRoot, 'packages', 'serve', 'build', 'index.js'),
      ]);
    });
  });

  describe('isServeRunning', () => {
    it('should return false when PID file does not exist', async () => {
      // beforeEach gives each test a fresh, empty HOME
      const result = await isServeRunning();
      expect(result).toBe(false);
    });

    // A running check is a read only: it never removes a record (#1822 review S1).
    it('should return false and leave a PID file with invalid (non-numeric) content in place', async () => {
      await writeFile(pidFile, 'not-a-number', 'utf-8');

      const result = await isServeRunning();

      expect(result).toBe(false);
      expect(readFileSync(pidFile, 'utf-8')).toBe('not-a-number');
    });

    it('should return false and leave a PID file with zero PID in place', async () => {
      await writeFile(pidFile, '0', 'utf-8');

      const result = await isServeRunning();

      expect(result).toBe(false);
      expect(readFileSync(pidFile, 'utf-8')).toBe('0');
    });

    it('should return false for a PID that does not correspond to a running process', async () => {
      // PID 999999999 almost certainly does not exist
      await writeFile(pidFile, '999999999', 'utf-8');

      const result = await isServeRunning();

      expect(result).toBe(false);
      expect(readFileSync(pidFile, 'utf-8')).toBe('999999999');
    });

    it('should return true for a PID that exists (the current process)', async () => {
      // Use the current process PID — we know it exists
      await writeFile(pidFile, serverRecord(process.pid), 'utf-8');

      const result = await isServeRunning();

      expect(result).toBe(true);
    });

    // Only ESRCH proves a process is gone (#1825): EPERM means it exists, and an
    // unknown errno proves nothing, so neither may make a record look stale.
    describe('a recorded process that cannot be probed', () => {
      it.each([
        ['EPERM', 'belongs to another user'],
        ['EINVAL', 'fails with an unexpected errno'],
      ])('should report a server record as running when the probe fails with %s (%s)', async (code) => {
        await writeFile(pidFile, serverRecord(OTHER_USER_PID), 'utf-8');
        const killSpy = spyOn(process, 'kill').mockImplementation(
          killFailingWith(OTHER_USER_PID, code) as typeof process.kill
        );
        try {
          expect(await isServeRunning()).toBe(true);
        } finally {
          killSpy.mockRestore();
        }
        expect(recordedPid()).toBe(OTHER_USER_PID);
      });

      it('should report a server record as not running when the probe fails with ESRCH', async () => {
        await writeFile(pidFile, serverRecord(OTHER_USER_PID), 'utf-8');
        const killSpy = spyOn(process, 'kill').mockImplementation(
          killFailingWith(OTHER_USER_PID, 'ESRCH') as typeof process.kill
        );
        try {
          expect(await isServeRunning()).toBe(false);
        } finally {
          killSpy.mockRestore();
        }
        expect(recordedPid()).toBe(OTHER_USER_PID);
      });

      it('should still age out a claim whose starter cannot be probed (EPERM)', async () => {
        const claim = `starting:${OTHER_USER_PID}:foreign-starter`;
        await writeFile(pidFile, claim, 'utf-8');
        const killSpy = spyOn(process, 'kill').mockImplementation(
          killFailingWith(OTHER_USER_PID, 'EPERM') as typeof process.kill
        );
        try {
          await atAge(pidFile, CLAIM_MAX_AGE_MS - 1, async () => {
            expect(await isServeRunning()).toBe(true);
          });
          await atAge(pidFile, CLAIM_MAX_AGE_MS, async () => {
            expect(await isServeRunning()).toBe(false);
          });
        } finally {
          killSpy.mockRestore();
        }
        expect(readFileSync(pidFile, 'utf-8')).toBe(claim);
      });
    });

    /** A `readFile` spy that reports the PID file absent on its first read only. */
    function absentOnFirstRead(): { spy: { mockRestore: () => void }; reads: () => number } {
      let reads = 0;
      const spy = spyOn(fsp, 'readFile').mockImplementation((async (
        path: Parameters<typeof realReadFile>[0],
        options: Parameters<typeof realReadFile>[1]
      ) => {
        if (path === pidFile) {
          reads += 1;
          if (reads === 1) {
            throw errnoError('ENOENT'); // taken away by a remover for a moment
          }
        }
        return realReadFile(path, options);
      }) as typeof realReadFile);
      return { spy, reads: () => reads };
    }

    it('should read a momentarily absent PID file once more (#1822 re-review)', async () => {
      await writeFile(pidFile, serverRecord(process.pid), 'utf-8');
      const absent = absentOnFirstRead();
      // the pause before the second read, resolved at once (no real waiting)
      const delaySpy = spyOn(timersPromises, 'setTimeout').mockImplementation(
        (async () => undefined) as unknown as typeof timersPromises.setTimeout
      );
      try {
        expect(await isServeRunning()).toBe(true);
        expect(delaySpy).toHaveBeenCalledTimes(1);
        expect(Number(delaySpy.mock.calls[0]?.[0])).toBeGreaterThan(0);
      } finally {
        delaySpy.mockRestore();
        absent.spy.mockRestore();
      }
      expect(absent.reads()).toBe(2);
    });

    it('should read an absent PID file exactly twice before reporting not running', async () => {
      let reads = 0;
      const readSpy = spyOn(fsp, 'readFile').mockImplementation((async (
        path: Parameters<typeof realReadFile>[0],
        options: Parameters<typeof realReadFile>[1]
      ) => {
        if (path === pidFile) {
          reads += 1;
        }
        return realReadFile(path, options);
      }) as typeof realReadFile);
      try {
        expect(await isServeRunning()).toBe(false);
      } finally {
        readSpy.mockRestore();
      }
      expect(reads).toBe(2);
    });

    it('should not re-read a PID file that is unreadable for another reason', async () => {
      await mkdir(pidFile);
      let reads = 0;
      const readSpy = spyOn(fsp, 'readFile').mockImplementation((async (
        path: Parameters<typeof realReadFile>[0],
        options: Parameters<typeof realReadFile>[1]
      ) => {
        if (path === pidFile) {
          reads += 1;
        }
        return realReadFile(path, options);
      }) as typeof realReadFile);
      try {
        expect(await isServeRunning()).toBe(false);
      } finally {
        readSpy.mockRestore();
      }
      expect(reads).toBe(1);
    });

    it('should count a start in progress as running while its starter is alive', async () => {
      const claim = `starting:${process.pid}:in-progress`;
      await writeFile(pidFile, claim, 'utf-8');

      expect(await isServeRunning()).toBe(true);
      expect(readFileSync(pidFile, 'utf-8')).toBe(claim);
    });

    it('should tolerate whitespace around a record (e.g. a hand-edited file)', async () => {
      const claim = `\n  starting:${process.pid}:edited  \n`;
      await writeFile(pidFile, claim, 'utf-8');

      expect(await isServeRunning()).toBe(true);
      expect(readFileSync(pidFile, 'utf-8')).toBe(claim);
    });

    it('should report a claim whose starter is gone as not running, leaving it in place', async () => {
      const claim = `starting:${DEAD_PID}:crashed`;
      await writeFile(pidFile, claim, 'utf-8');

      expect(await isServeRunning()).toBe(false);
      expect(readFileSync(pidFile, 'utf-8')).toBe(claim);
    });

    it('should return false and leave an unreadable PID path alone', async () => {
      await mkdir(pidFile);

      expect(await isServeRunning()).toBe(false);
      expect(existsSync(pidFile)).toBe(true);
    });

    // Only permission bits make a regular file unreadable, and root ignores them.
    it.skipIf(RUNNING_AS_ROOT)(
      'should return false and leave a PID file it cannot read alone',
      async () => {
        await writeFile(pidFile, serverRecord(process.pid), 'utf-8');
        await chmod(pidFile, 0o000);
        try {
          expect(await isServeRunning()).toBe(false);
          expect(existsSync(pidFile)).toBe(true);
        } finally {
          await chmod(pidFile, 0o644);
        }
      }
    );

    it('should read the PID file from the HOME current at call time', async () => {
      const otherHome = await mkdtemp(join(tmpdir(), 'omcustom-serve-home2-'));
      try {
        await writeFile(join(otherHome, PID_FILE_NAME), serverRecord(process.pid), 'utf-8');
        expect(await isServeRunning()).toBe(false);
        process.env.HOME = otherHome;
        expect(await isServeRunning()).toBe(true);
      } finally {
        await rm(otherHome, { recursive: true, force: true });
      }
    });

    it('should return false and leave a cwd-relative PID file alone when HOME is relative', async () => {
      await withRelativeHome(async (relativePidFile) => {
        await writeFile(relativePidFile, serverRecord(process.pid), 'utf-8');

        expect(await isServeRunning()).toBe(false);
        expect(existsSync(relativePidFile)).toBe(true);
      });
    });
  });

  describe('stopServe', () => {
    const NOT_RUNNING = { status: 'not-running' } as const;

    /** A `process.kill` that never delivers a signal; `gone()` makes every PID vanish. */
    function watchKill(): {
      spy: ReturnType<typeof spyOn<typeof process, 'kill'>>;
      gone: () => void;
    } {
      let alive = true;
      const spy = spyOn(process, 'kill').mockImplementation((() => {
        if (!alive) throw errnoError('ESRCH');
        return true;
      }) as typeof process.kill);
      return {
        spy,
        gone: () => {
          alive = false;
        },
      };
    }

    it('should ask the server to end, wait until it is gone, and remove the record', async () => {
      await writeFile(pidFile, serverRecord(424242, 4555), 'utf-8');
      const kill = watchKill();
      stopSpy.mockImplementation(async () => {
        setTimeout(() => {
          expect(existsSync(pidFile)).toBe(true); // it stays until the server is gone
          kill.gone();
        }, 60);
        return true;
      });
      try {
        expect(await stopServe()).toEqual({ status: 'stopped' });
        expect(stopSpy).toHaveBeenCalledWith(4555, 'secret-1');
        // signal 0 asks whether the process exists; nothing else is ever sent
        expect(kill.spy.mock.calls.every(([, signal]) => signal === 0)).toBe(true);
      } finally {
        kill.spy.mockRestore();
      }
      expect(existsSync(pidFile)).toBe(false);
    });

    it('should keep the record of a server that accepted but does not end', async () => {
      await writeFile(pidFile, serverRecord(process.pid), 'utf-8');
      const now = Date.now();
      let calls = 0;
      const clock = spyOn(Date, 'now').mockImplementation(() => now + 10_000 * calls++);
      try {
        expect(await stopServe()).toEqual({
          status: 'still-running',
          pid: process.pid,
          port: DEFAULT_PORT,
        });
      } finally {
        clock.mockRestore();
      }
      expect(readFileSync(pidFile, 'utf-8')).toBe(serverRecord(process.pid));
    });

    it('should do nothing when the server does not accept the secret', async () => {
      await writeFile(pidFile, serverRecord(process.pid), 'utf-8');
      stopSpy.mockResolvedValue(false);
      const kill = watchKill();
      try {
        expect(await stopServe()).toEqual({
          status: 'unconfirmed',
          pid: process.pid,
          port: DEFAULT_PORT,
          pidFile,
        });
        expect(kill.spy.mock.calls.every(([, signal]) => signal === 0)).toBe(true);
      } finally {
        kill.spy.mockRestore();
      }
      expect(readFileSync(pidFile, 'utf-8')).toBe(serverRecord(process.pid));
    });

    it.each([
      'other',
      'unknown',
      'closed',
    ] as const)('should send no secret when the port is %s', async (answer) => {
      await writeFile(pidFile, serverRecord(process.pid), 'utf-8');
      backdate(pidFile, BOOT_MAX_AGE_MS);
      probeSpy.mockResolvedValue(answer);
      expect((await stopServe()).status).toBe('unconfirmed');
      expect(stopSpy).not.toHaveBeenCalled();
    });

    it('should neither end nor forget the process of an old record (PID only)', async () => {
      await writeFile(pidFile, String(process.pid), 'utf-8');
      const kill = watchKill();
      try {
        expect(await stopServe()).toEqual({ status: 'unconfirmed', pid: process.pid, pidFile });
        expect(kill.spy.mock.calls.every(([, signal]) => signal === 0)).toBe(true);
      } finally {
        kill.spy.mockRestore();
      }
      expect(stopSpy).not.toHaveBeenCalled();
      expect(recordedPid()).toBe(process.pid);
    });

    it('should return not-running when no PID file exists', async () => {
      expect(await stopServe()).toEqual(NOT_RUNNING);
    });

    // [contents, age, result of stop and status, what a start does]
    it.each([
      ['{"pid":', 0, 'starting'],
      ['', 0, 'starting'],
      ['{"pid":', PARTIAL_RECORD_GRACE_MS, 'unreadable'],
      ['bad-pid', 0, 'unreadable'],
    ] as const)('should not call %p at the age of %d ms a stopped server (RB-04)', async (content, age, status) => {
      await writeFile(pidFile, content, 'utf-8');
      backdate(pidFile, age);
      const expected = status === 'starting' ? { status } : { status, pidFile, error: null };
      expect(await stopServe()).toEqual(expected);
      expect(await getServeState()).toEqual(expected);
      expect(stopSpy).not.toHaveBeenCalled();
      expect(readFileSync(pidFile, 'utf-8')).toBe(content);
    });

    it('should say why a record cannot be read, and leave it alone (RB-04)', async () => {
      await mkdir(pidFile);
      const expected = { status: 'unreadable', pidFile, error: expect.stringContaining('EISDIR') };
      expect(await stopServe()).toEqual(expected as never);
      expect(await getServeState()).toEqual(expected as never);
      expect(existsSync(pidFile)).toBe(true);
    });

    it('should leave a start in progress alone, and say so', async () => {
      const claim = `starting:${process.pid}:in-progress`;
      await writeFile(pidFile, claim, 'utf-8');
      expect(await stopServe()).toEqual({ status: 'starting' });
      expect(stopSpy).not.toHaveBeenCalled();
      expect(readFileSync(pidFile, 'utf-8')).toBe(claim);
    });

    it.each([
      ['a claim whose starter is gone', `starting:${DEAD_PID}:crashed`],
      ['a server that is gone', serverRecord(DEAD_PID)],
      ['an old record whose process is gone', String(DEAD_PID)],
    ])('should return not-running and remove %s', async (_, content) => {
      // the record holds a secret; found when a server had been killed from outside (#2148)
      await writeFile(pidFile, content, 'utf-8');
      expect(await getServeState()).toEqual({ status: 'stopped' });
      expect(readFileSync(pidFile, 'utf-8')).toBe(content); // a check changes nothing
      expect(await stopServe()).toEqual(NOT_RUNNING);
      expect(await readdir(fakeHome)).toEqual([]);
    });

    it('should not remove a record that replaced the stopped one', async () => {
      await writeFile(pidFile, serverRecord(424242), 'utf-8');
      const fresh = `starting:${process.pid}:fresh`;
      const kill = watchKill();
      // The server ends and a new start claims the PID file before the stop removes the record.
      stopSpy.mockImplementation(async () => {
        writeFileSync(pidFile, fresh, 'utf-8');
        kill.gone();
        return true;
      });
      try {
        expect(await stopServe()).toEqual({ status: 'stopped' });
      } finally {
        kill.spy.mockRestore();
      }
      expect(readFileSync(pidFile, 'utf-8')).toBe(fresh);
    });

    it('should stop a server whose PID file was momentarily absent (#1822 re-review)', async () => {
      await writeFile(pidFile, serverRecord(424242), 'utf-8');
      let firstRead = true;
      const readSpy = spyOn(fsp, 'readFile').mockImplementation((async (
        path: Parameters<typeof realReadFile>[0],
        options: Parameters<typeof realReadFile>[1]
      ) => {
        if (path === pidFile && firstRead) {
          firstRead = false;
          throw errnoError('ENOENT');
        }
        return realReadFile(path, options);
      }) as typeof realReadFile);
      const kill = watchKill();
      stopSpy.mockImplementation(async () => {
        kill.gone();
        return true;
      });
      try {
        expect(await stopServe()).toEqual({ status: 'stopped' });
      } finally {
        kill.spy.mockRestore();
        readSpy.mockRestore();
      }
      expect(existsSync(pidFile)).toBe(false);
    });

    it('should do nothing when HOME is relative', async () => {
      await withRelativeHome(async (relativePidFile) => {
        await writeFile(relativePidFile, serverRecord(process.pid), 'utf-8');
        expect(await stopServe()).toEqual(NOT_RUNNING);
        expect(stopSpy).not.toHaveBeenCalled();
        expect(existsSync(relativePidFile)).toBe(true);
      });
    });
  });

  // #2148: after a crash or a reboot another program can have the recorded PID or port.
  describe('who answers on the recorded port', () => {
    const UNCONFIRMED = { status: 'unconfirmed', pid: process.pid, port: DEFAULT_PORT } as const;

    async function record(content: string, ageMs = 0): Promise<void> {
      await writeFile(pidFile, content, 'utf-8');
      backdate(pidFile, ageMs);
    }

    /** What a start with a build does: its result, and whether it spawned. */
    async function start(): Promise<{ status: string; spawned: boolean }> {
      const buildDir = join(tempDir, 'packages', 'serve', 'build');
      await mkdir(buildDir, { recursive: true });
      await writeFile(join(buildDir, 'index.js'), '', 'utf-8');
      const child = Object.assign(new EventEmitter(), {
        pid: 424242,
        unref: () => {},
        kill: () => true,
      });
      const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(
        (() => child) as unknown as typeof childProcess.spawn
      );
      try {
        const { status } = await startServeBackground(tempDir, 4555, { skipNpmFallback: true });
        return { status, spawned: spawnSpy.mock.calls.length > 0 };
      } finally {
        spawnSpy.mockRestore();
      }
    }

    it('should ask the recorded port for the recorded ID', async () => {
      await record(serverRecord(process.pid, 4999));
      expect(await getServeState()).toEqual({ status: 'running', pid: process.pid, port: 4999 });
      expect(probeSpy).toHaveBeenCalledWith(4999, 'id-1');
    });

    // [answer on the port, age of the record, state, what a new start does]
    it.each([
      ['closed', 0, 'starting', 'starting-elsewhere'],
      ['unknown', 0, 'starting', 'starting-elsewhere'],
      ['closed', BOOT_MAX_AGE_MS, 'unconfirmed', 'started'],
      ['unknown', BOOT_MAX_AGE_MS, 'unconfirmed', 'unconfirmed'],
      ['other', 0, 'unconfirmed', 'started'],
      ['other', BOOT_MAX_AGE_MS, 'unconfirmed', 'started'],
      ['ours', BOOT_MAX_AGE_MS, 'running', 'already-running'],
    ] as const)('should judge a port that is %s after %d ms as %s, and a start as %s', async (answer, age, state, result) => {
      probeSpy.mockResolvedValue(answer);
      await record(serverRecord(process.pid), age);
      expect((await getServeState()).status).toBe(state);
      expect(await start()).toEqual({ status: result, spawned: result === 'started' });
    });

    it('should name the process, the port and the file of an unconfirmed server', async () => {
      probeSpy.mockResolvedValue('unknown');
      await record(serverRecord(process.pid), BOOT_MAX_AGE_MS);
      expect(await getServeState()).toEqual({ ...UNCONFIRMED, pidFile });
    });

    it('should not ask any port for an old record, and start nothing beside it', async () => {
      await record(String(process.pid));
      expect(await getServeState()).toEqual({ status: 'unconfirmed', pid: process.pid, pidFile });
      expect(probeSpy).not.toHaveBeenCalled();
      expect(await start()).toEqual({ status: 'unconfirmed', spawned: false });
    });

    it('should report a start in progress as starting, without an address', async () => {
      await record(`starting:${process.pid}:in-progress`);
      expect(await getServeState()).toEqual({ status: 'starting' });
    });

    it('should not ask the port when the recorded process is gone', async () => {
      await record(serverRecord(DEAD_PID));
      expect(await getServeState()).toEqual({ status: 'stopped' });
      expect(probeSpy).not.toHaveBeenCalled();
    });

    it.each([
      `0x${process.pid.toString(16)}`,
      `+${process.pid}`,
      `0${process.pid}`,
      `starting:0${process.pid}:x`,
      JSON.stringify({ pid: process.pid, port: 70000, id: 'a', secret: 'b' }),
      JSON.stringify({ pid: process.pid, port: 4321, id: 'a' }),
      JSON.stringify({ pid: process.pid, port: 4321, id: '', secret: 'b' }),
      JSON.stringify({ pid: String(process.pid), port: 4321, id: 'a', secret: 'b' }),
      'null',
    ])('should take %s for no record', async (content) => {
      await record(content, PARTIAL_RECORD_GRACE_MS);
      expect(await getServeState()).toEqual({ status: 'unreadable', pidFile, error: null });
    });

    // RB-03: the first look finds no record; then another start claims, and its server listens.
    it.each<[string, () => string | null, string]>([
      ['its claim', () => `starting:${process.pid}:other-start`, 'starting-elsewhere'],
      ['its server', () => serverRecord(process.pid, 4555), 'already-running'],
      ['nothing', () => null, 'port-in-use'],
    ])('should look for another start before it blames another program: %s', async (_, content, status) => {
      portSpy.mockImplementation(async () => {
        const text = content();
        if (text !== null) writeFileSync(pidFile, text, 'utf-8');
        return true;
      });
      expect(await start()).toEqual({ status, spawned: false });
    });
  });

  describe('startServeBackground', () => {
    it('should silently skip when build directory is not found', async () => {
      // No build dir exists — should resolve without throwing.
      // skipNpmFallback prevents the npm fallback path from finding the real
      // build and spawning an orphan detached server process.
      await expect(
        startServeBackground(tempDir, undefined, { skipNpmFallback: true })
      ).resolves.toEqual({ status: 'build-missing' });
    });

    it('should silently skip when server is already running (PID file points to this process)', async () => {
      // Fake a running server by writing current process PID
      await writeFile(pidFile, serverRecord(process.pid), 'utf-8');

      // Should return without spawning a new process.
      // skipNpmFallback prevents the npm fallback from finding the real build
      // in case the isServeRunning check does not short-circuit first.
      await expect(
        startServeBackground(tempDir, undefined, { skipNpmFallback: true })
      ).resolves.toEqual({ status: 'already-running', pid: process.pid, port: DEFAULT_PORT });
    });

    /** Create a build whose index.js exits immediately (a harmless detached child). */
    async function createExitingBuild(): Promise<void> {
      const buildDir = join(tempDir, 'packages', 'serve', 'build');
      await mkdir(buildDir, { recursive: true });
      await writeFile(join(buildDir, 'index.js'), 'process.exit(0);\n', 'utf-8');
    }

    it('should record the spawned PID in the PID file under HOME', async () => {
      await createExitingBuild();

      await startServeBackground(tempDir, undefined, { skipNpmFallback: true });

      const recorded = recordedPid();
      expect(Number.isInteger(recorded)).toBe(true);
      expect(recorded).toBeGreaterThan(0);
    });

    it('should remove its record and stop the server when it does not listen in time', async () => {
      await createExitingBuild();
      readySpy.mockResolvedValue('timeout');
      const child = Object.assign(new EventEmitter(), {
        pid: 424242,
        unref: () => {},
        kill: mock(() => true),
      });
      const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(
        (() => child) as unknown as typeof childProcess.spawn
      );
      try {
        await expect(
          startServeBackground(tempDir, undefined, { skipNpmFallback: true })
        ).resolves.toEqual({
          status: 'not-serving',
          reason: 'timeout',
          output: '',
          logFile: join(fakeHome, '.omcustom-serve.log'),
        });
      } finally {
        spawnSpy.mockRestore();
      }
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
      expect(await readdir(fakeHome)).toEqual(['.omcustom-serve.log']);
    });

    // A-09: three reasons to give a server up; its process stays after SIGTERM and SIGKILL.
    it.each([
      ['does not answer', undefined],
      ['cannot be recorded', 'rename'],
      ['lost its record', 'other'],
    ])('should say so when its server %s and does not end', async (_, trouble) => {
      await createExitingBuild();
      readySpy.mockResolvedValue('timeout');
      const child = Object.assign(new EventEmitter(), {
        pid: process.pid,
        exitCode: null,
        signalCode: null,
        unref: () => {},
        kill: mock(() => true),
      });
      const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((() => {
        if (trouble === 'other') writeFileSync(pidFile, serverRecord(DEAD_PID), 'utf-8');
        return child;
      }) as unknown as typeof childProcess.spawn);
      const renameSpy = spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
        if (trouble === 'rename' && to === pidFile) throw errnoError('EACCES');
        return realRename(from, to);
      });
      const now = Date.now();
      let calls = 0;
      const clock = spyOn(Date, 'now').mockImplementation(() => now + 2_000 * calls++);
      try {
        expect(await startServeBackground(tempDir, 4555, { skipNpmFallback: true })).toEqual({
          status: 'not-ended',
          pid: process.pid,
          port: 4555,
        });
      } finally {
        clock.mockRestore();
        renameSpy.mockRestore();
        spawnSpy.mockRestore();
      }
      expect(child.kill.mock.calls as unknown[]).toEqual([['SIGTERM'], ['SIGKILL']]);
      expect(existsSync(pidFile)).toBe(true); // nothing is forgotten while it exists
    });

    it('should leave the record of another start alone when its server does not listen', async () => {
      await createExitingBuild();
      const other = `starting:${process.pid}:other-start`;
      readySpy.mockImplementation(async () => {
        writeFileSync(pidFile, other, 'utf-8');
        return 'exited';
      });

      const result = await startServeBackground(tempDir, undefined, { skipNpmFallback: true });
      expect(result.status).toBe('not-serving');
      expect(readFileSync(pidFile, 'utf-8')).toBe(other);
    });

    it('should keep the secret of the server from other users', async () => {
      await createExitingBuild();
      await startServeBackground(tempDir, 4555, { skipNpmFallback: true });
      expect(lstatSync(pidFile).mode & 0o777).toBe(0o600);
      const record = JSON.parse(readFileSync(pidFile, 'utf-8')) as Record<string, unknown>;
      expect(Object.keys(record).sort()).toEqual(['id', 'pid', 'port', 'secret']);
      expect(record.port).toBe(4555);
      expect(record.id).not.toBe(record.secret);
    });

    it('should end its server when another record took its place during the wait', async () => {
      await createExitingBuild();
      const other = serverRecord(process.pid);
      readySpy.mockImplementation(async () => {
        writeFileSync(pidFile, other, 'utf-8');
        return 'serving';
      });
      expect(await startServeBackground(tempDir, undefined, { skipNpmFallback: true })).toEqual({
        status: 'already-running',
        pid: process.pid,
        port: DEFAULT_PORT,
      });
      expect(readFileSync(pidFile, 'utf-8')).toBe(other);
    });

    it('should pass the project root to the server as OMCUSTOM_PROJECT_ROOT, not OMX_PROJECT_ROOT', async () => {
      const dumpFile = join(tempDir, 'child-env.json');
      const buildDir = join(tempDir, 'packages', 'serve', 'build');
      await mkdir(buildDir, { recursive: true });
      await writeFile(
        join(buildDir, 'index.js'),
        `const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(`${dumpFile}.tmp`)}, JSON.stringify({
  current: process.env.OMCUSTOM_PROJECT_ROOT ?? null,
  former: process.env.OMX_PROJECT_ROOT ?? null,
}));
fs.renameSync(${JSON.stringify(`${dumpFile}.tmp`)}, ${JSON.stringify(dumpFile)});\n`,
        'utf-8'
      );
      const savedFormer = process.env.OMX_PROJECT_ROOT;
      delete process.env.OMX_PROJECT_ROOT;
      try {
        await startServeBackground(tempDir, undefined, { skipNpmFallback: true });
        // The server is detached and stands in for a listening one: wait for the file it writes,
        // which appears complete.
        for (let i = 0; i < 400 && !existsSync(dumpFile); i++) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(JSON.parse(readFileSync(dumpFile, 'utf-8'))).toEqual({
          current: tempDir,
          former: null,
        });
      } finally {
        if (savedFormer !== undefined) process.env.OMX_PROJECT_ROOT = savedFormer;
      }
    });

    /** Create a build whose index.js stays alive (a stand-in for a long-running server). */
    async function createLingeringBuild(): Promise<void> {
      const buildDir = join(tempDir, 'packages', 'serve', 'build');
      await mkdir(buildDir, { recursive: true });
      await writeFile(join(buildDir, 'index.js'), 'setTimeout(() => {}, 10000);\n', 'utf-8');
    }

    /**
     * Run `fn` with a call-through spy on `spawn`. Any child still running
     * afterwards is killed, so a failing assertion never leaves a process behind.
     */
    async function withSpawnSpy(
      fn: (spawnSpy: ReturnType<typeof spyOn<typeof childProcess, 'spawn'>>) => Promise<void>
    ): Promise<void> {
      const spawnSpy = spyOn(childProcess, 'spawn');
      try {
        await fn(spawnSpy);
      } finally {
        for (const result of spawnSpy.mock.results) {
          const child = result.value as ChildProcess;
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGKILL');
          }
        }
        spawnSpy.mockRestore();
      }
    }

    /** Resolve with the child's terminating signal, or `'still-running'` after `ms`. */
    async function exitSignal(child: ChildProcess, ms: number): Promise<string | null> {
      if (child.exitCode !== null || child.signalCode !== null) {
        return child.signalCode;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve('still-running'), ms);
      });
      try {
        return await Promise.race([
          once(child, 'exit').then(([, signal]) => signal as string | null),
          timeout,
        ]);
      } finally {
        clearTimeout(timer);
      }
    }

    it('should not spawn or write a PID file when HOME is relative', async () => {
      await createExitingBuild();

      await withSpawnSpy(async (spawnSpy) => {
        await withRelativeHome(async (relativePidFile) => {
          const error = await startServeBackground(tempDir, undefined, {
            skipNpmFallback: true,
          }).catch((e: unknown) => e);
          expect(error).toBeInstanceOf(ServePidFileError);
          expect((error as ServePidFileError).reason).toBe('home-unresolved');
          expect((error as ServePidFileError).pidFile).toBeNull();
          expect(existsSync(relativePidFile)).toBe(false);
        });
        expect(spawnSpy).not.toHaveBeenCalled();
      });
      expect(existsSync(pidFile)).toBe(false);
    });

    it('should not spawn when the PID directory cannot be used (ENOTDIR, root-safe)', async () => {
      await createLingeringBuild();
      // A regular file where the home directory's parent should be: access()
      // fails with ENOTDIR for every user, root included.
      const blocker = join(fakeHome, 'blocker');
      await writeFile(blocker, '', 'utf-8');
      process.env.HOME = join(blocker, 'home');
      const blockedPidFile = join(blocker, 'home', PID_FILE_NAME);

      await withSpawnSpy(async (spawnSpy) => {
        const error = await startServeBackground(tempDir, undefined, {
          skipNpmFallback: true,
        }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ServePidFileError);
        expect((error as ServePidFileError).reason).toBe('pid-not-writable');
        expect((error as ServePidFileError).pidFile).toBe(blockedPidFile);
        expect(((error as ServePidFileError).cause as NodeJS.ErrnoException).code).toBe('ENOTDIR');
        expect(spawnSpy).not.toHaveBeenCalled();
      });
    });

    // Pins W_OK (not mere existence): only permission bits can make an existing
    // directory unwritable, and root ignores them — so this one is skipped as root.
    it.skipIf(RUNNING_AS_ROOT)(
      'should not spawn when the PID directory is not writable',
      async () => {
        await createLingeringBuild();
        // 555, not 000: Bun's realpath fails with EACCES on a 000 directory itself
        await chmod(fakeHome, 0o555);
        try {
          await withSpawnSpy(async (spawnSpy) => {
            const error = await startServeBackground(tempDir, undefined, {
              skipNpmFallback: true,
            }).catch((e: unknown) => e);
            expect(error).toBeInstanceOf(ServePidFileError);
            expect((error as ServePidFileError).reason).toBe('pid-not-writable');
            expect((error as ServePidFileError).pidFile).toBe(pidFile);
            expect(spawnSpy).not.toHaveBeenCalled();
          });
          expect(existsSync(pidFile)).toBe(false);
        } finally {
          await chmod(fakeHome, 0o755);
        }
      }
    );

    it('should not spawn when the PID path is a directory (the claim cannot read it)', async () => {
      await createLingeringBuild();
      // The directory is writable (the pre-spawn check passes) but the PID path
      // is itself a directory: the exclusive claim finds it taken and cannot read it.
      await mkdir(pidFile);

      await withSpawnSpy(async (spawnSpy) => {
        const error = await startServeBackground(tempDir, undefined, {
          skipNpmFallback: true,
        }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ServePidFileError);
        expect((error as ServePidFileError).reason).toBe('pid-not-writable');
        expect(((error as ServePidFileError).cause as NodeJS.ErrnoException).code).toBe('EISDIR');
        expect(spawnSpy).not.toHaveBeenCalled();
      });
      expect(await pidFiles()).toEqual([PID_FILE_NAME]);
    });

    it('should terminate the spawned server and drop the claim when recording its PID fails', async () => {
      await createLingeringBuild();
      // The claim succeeds, but replacing it with the PID (a rename of the
      // staged record over the PID file) fails after spawning.
      const renameSpy = spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
        if (to === pidFile) {
          throw errnoError('EACCES');
        }
        return realRename(from, to);
      });
      try {
        await withSpawnSpy(async (spawnSpy) => {
          const error = await startServeBackground(tempDir, undefined, {
            skipNpmFallback: true,
          }).catch((e: unknown) => e);
          expect(error).toBeInstanceOf(ServePidFileError);
          expect((error as ServePidFileError).reason).toBe('pid-not-writable');
          expect(((error as ServePidFileError).cause as NodeJS.ErrnoException).code).toBe('EACCES');

          expect(spawnSpy).toHaveBeenCalledTimes(1);
          const child = spawnSpy.mock.results[0]?.value as ChildProcess;
          expect(await exitSignal(child, 3000)).toBe('SIGTERM');
        });
      } finally {
        renameSpy.mockRestore();
      }
      // neither the claim nor a staged record is left behind
      expect(await pidFiles()).toEqual([]);
    });

    it('should not spawn when the server is already running, even with a build present', async () => {
      await createLingeringBuild();
      await writeFile(pidFile, serverRecord(process.pid), 'utf-8');

      await withSpawnSpy(async (spawnSpy) => {
        await expect(
          startServeBackground(tempDir, undefined, { skipNpmFallback: true })
        ).resolves.toEqual({ status: 'already-running', pid: process.pid, port: DEFAULT_PORT });
        expect(spawnSpy).not.toHaveBeenCalled();
      });
      expect(recordedPid()).toBe(process.pid);
    });

    // Order of the pre-spawn checks (see the startServeBackground JSDoc):
    // home resolution comes BEFORE the build lookup, the writability check AFTER it.
    it('should throw home-unresolved for a relative HOME even when the build is missing', async () => {
      await withSpawnSpy(async (spawnSpy) => {
        await withRelativeHome(async () => {
          const error = await startServeBackground(tempDir, undefined, {
            skipNpmFallback: true,
          }).catch((e: unknown) => e);
          expect(error).toBeInstanceOf(ServePidFileError);
          expect((error as ServePidFileError).reason).toBe('home-unresolved');
        });
        expect(spawnSpy).not.toHaveBeenCalled();
      });
    });

    it('should skip silently for an unusable PID directory when the build is missing', async () => {
      const blocker = join(fakeHome, 'blocker');
      await writeFile(blocker, '', 'utf-8');
      process.env.HOME = join(blocker, 'home'); // ENOTDIR for every user, root included

      await withSpawnSpy(async (spawnSpy) => {
        await expect(
          startServeBackground(tempDir, undefined, { skipNpmFallback: true })
        ).resolves.toEqual({ status: 'build-missing' });
        expect(spawnSpy).not.toHaveBeenCalled();
      });
    });

    it('should absorb an asynchronous spawn error instead of crashing', async () => {
      await createExitingBuild();
      // Mirrors a failed spawn (e.g. `node` not on PATH): no pid, and the error
      // arrives later as an 'error' event.
      const failedChild = Object.assign(new EventEmitter(), {
        pid: undefined,
        unref: () => {},
      });
      const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((() => {
        process.nextTick(() => failedChild.emit('error', new Error('spawn node ENOENT')));
        return failedChild as unknown as ChildProcess;
      }) as unknown as typeof childProcess.spawn);
      try {
        await expect(
          startServeBackground(tempDir, undefined, { skipNpmFallback: true })
        ).resolves.toEqual({ status: 'spawn-failed' });
        await new Promise((resolve) => setImmediate(resolve)); // let the error fire

        expect(failedChild.listenerCount('error')).toBeGreaterThan(0);
        expect(() => failedChild.emit('error', new Error('again'))).not.toThrow();
        expect(existsSync(pidFile)).toBe(false);
      } finally {
        spawnSpy.mockRestore();
      }
    });

    describe('PID file claim (concurrent starts, #1822)', () => {
      const STUB_PID = 424242;

      /** A stub child: never a real process. */
      function stubChild(pid: number | undefined) {
        return Object.assign(new EventEmitter(), {
          pid,
          unref: () => {},
          kill: mock(() => true),
        });
      }

      /** Run `fn` with `spawn` replaced by a stub returning a child with `pid`. */
      async function withStubSpawn(
        pid: number | undefined,
        fn: (spawnSpy: ReturnType<typeof spyOn<typeof childProcess, 'spawn'>>) => Promise<void>
      ): Promise<void> {
        const stubSpawn = (): ChildProcess => stubChild(pid) as unknown as ChildProcess;
        const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(
          stubSpawn as unknown as typeof childProcess.spawn
        );
        try {
          await fn(spawnSpy);
        } finally {
          spawnSpy.mockRestore();
        }
      }

      function start(): Promise<ServeStartResult> {
        return startServeBackground(tempDir, undefined, { skipNpmFallback: true });
      }

      /** Two starts at once. Both have ended afterwards, also when one of them fails. */
      async function twoStarts(
        steps: ReturnType<typeof interleaving>
      ): Promise<ServeStartResult[]> {
        try {
          return await Promise.all([steps.run(start()), steps.run(start())]);
        } finally {
          await steps.end();
        }
      }

      it('should spawn exactly once when two starts both pass the running check', async () => {
        await createExitingBuild();
        // Hold every start at the writability check (step 4) until both have
        // arrived: both have then passed the running check (step 2) and found
        // nothing running — the interleaving that spawned two servers before.
        let arrived = 0;
        const steps = interleaving();
        const both = steps.hold('both starts are at the writability check');
        const accessSpy = spyOn(fsp, 'access').mockImplementation(async (path, mode) => {
          arrived += 1;
          if (arrived === 2) {
            both.open();
          }
          await both.arrive();
          return realAccess(path, mode);
        });
        const writeSpy = spyOn(fsp, 'writeFile'); // call-through: records the staged claims
        // A live PID (#2081): the winner can record its server before the loser claims, and a
        // dead STUB_PID then let the loser reclaim the record and spawn a second time.
        const livePid = process.pid;
        try {
          await withStubSpawn(livePid, async (spawnSpy) => {
            const results = await twoStarts(steps);
            expect(arrived).toBe(2);
            expect(spawnSpy).toHaveBeenCalledTimes(1);
            // Exactly one start performed the start (#1825): the other must say it
            // did not — whether it met the winner's claim or its recorded server.
            expect(results.filter((result) => result.status === 'started')).toEqual([
              { status: 'started', pid: livePid },
            ]);
            const loser = results.find((result) => result.status !== 'started');
            expect(['starting-elsewhere', 'already-running']).toContain(loser?.status ?? '');
          });
          // Both starts staged a claim, and the two claims differ although both
          // come from this one process (the nonce tells them apart).
          const claims = writeSpy.mock.calls
            .map((call) => String(call[1]))
            .filter((content) => content.startsWith('starting:'));
          expect(claims).toHaveLength(2);
          expect(new Set(claims).size).toBe(2);
        } finally {
          writeSpy.mockRestore();
          accessSpy.mockRestore();
        }
        expect(recordedPid()).toBe(livePid);
        expect(await pidFiles()).toEqual([PID_FILE_NAME]);
      });

      it.each<[string, (() => ChildProcess) | null]>([
        ['throws', null],
        ['gives no process', () => stubChild(undefined) as unknown as ChildProcess],
      ])('should close its log and drop its claim when spawn %s', async (_, spawned) => {
        await createExitingBuild();
        const opened: fsp.FileHandle[] = [];
        const realOpen = fsp.open;
        const openSpy = spyOn(fsp, 'open').mockImplementation(async (...args) => {
          const handle = await realOpen(...args);
          opened.push(handle);
          return handle;
        });
        const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((() => {
          if (spawned === null) throw new Error('spawn exploded');
          return spawned();
        }) as unknown as typeof childProcess.spawn);
        try {
          const result = await start().catch((error: Error) => error.message);
          expect(result).toEqual(spawned === null ? 'spawn exploded' : { status: 'spawn-failed' });
          expect(opened.map(({ fd }) => fd)).toEqual([-1]); // closed
          expect(await pidFiles()).toEqual([]);
        } finally {
          spawnSpy.mockRestore();
          openSpy.mockRestore();
          for (const handle of opened) await handle.close().catch(() => {});
        }
      });

      /** Every opened file reports an error when it is closed, as after a failed write. */
      async function withFailingClose(fn: () => Promise<void>): Promise<void> {
        const realOpen = fsp.open;
        const openSpy = spyOn(fsp, 'open').mockImplementation(async (...args) => {
          const handle = await realOpen(...args);
          const close = handle.close.bind(handle);
          handle.close = async () => {
            await close();
            throw errnoError('EIO');
          };
          return handle;
        });
        try {
          await fn();
          expect(openSpy).toHaveBeenCalledTimes(1);
        } finally {
          openSpy.mockRestore();
        }
      }

      it('should report why the spawn failed when closing the log fails too', async () => {
        await createExitingBuild();
        const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() => {
          throw new Error('spawn exploded');
        });
        try {
          await withFailingClose(async () => {
            const result = await start().catch((error: Error) => error.message);
            expect(result).toBe('spawn exploded');
          });
        } finally {
          spawnSpy.mockRestore();
        }
        expect(await pidFiles()).toEqual([]);
      });

      it('should record a started server when closing the log fails', async () => {
        await createExitingBuild();
        await withStubSpawn(STUB_PID, async () => {
          await withFailingClose(async () => {
            expect(await start()).toEqual({ status: 'started', pid: STUB_PID });
          });
        });
        expect(recordedPid()).toBe(STUB_PID);
      });

      it('should never write the PID file in place, so no reader sees a partial record', async () => {
        await createExitingBuild();
        const writeSpy = spyOn(fsp, 'writeFile'); // call-through
        try {
          await withStubSpawn(STUB_PID, async () => {
            await start();
          });
          expect(writeSpy.mock.calls.length).toBeGreaterThan(0);
          for (const call of writeSpy.mock.calls) {
            expect(String(call[0])).not.toBe(pidFile);
          }
        } finally {
          writeSpy.mockRestore();
        }
        expect(recordedPid()).toBe(STUB_PID);
      });

      it('should reclaim a stale server record (dead PID) and start', async () => {
        await createExitingBuild();
        await writeFile(pidFile, serverRecord(DEAD_PID), 'utf-8');

        await withStubSpawn(STUB_PID, async (spawnSpy) => {
          await start();
          expect(spawnSpy).toHaveBeenCalledTimes(1);
        });
        expect(recordedPid()).toBe(STUB_PID);
        expect(await pidFiles()).toEqual([PID_FILE_NAME]);
      });

      it('should reclaim a stale claim left by a crashed start and start', async () => {
        await createExitingBuild();
        await writeFile(pidFile, `starting:${DEAD_PID}:crashed`, 'utf-8');

        await withStubSpawn(STUB_PID, async (spawnSpy) => {
          await start();
          expect(spawnSpy).toHaveBeenCalledTimes(1);
        });
        expect(recordedPid()).toBe(STUB_PID);
      });

      it('should reclaim a stale record that appears after the running check', async () => {
        await createExitingBuild();
        // The running check (step 2) saw no file; a stale record appears before
        // the claim (step 5), so the claim itself must reclaim it.
        const accessSpy = spyOn(fsp, 'access').mockImplementation(async (path, mode) => {
          writeFileSync(pidFile, serverRecord(DEAD_PID), 'utf-8');
          return realAccess(path, mode);
        });
        try {
          await withStubSpawn(STUB_PID, async (spawnSpy) => {
            await start();
            expect(spawnSpy).toHaveBeenCalledTimes(1);
          });
        } finally {
          accessSpy.mockRestore();
        }
        expect(recordedPid()).toBe(STUB_PID);
      });

      it('should reclaim a malformed record older than the grace period that appears after the running check', async () => {
        await createExitingBuild();
        const accessSpy = spyOn(fsp, 'access').mockImplementation(async (path, mode) => {
          writeFileSync(pidFile, 'garbage', 'utf-8');
          backdate(pidFile, PARTIAL_RECORD_GRACE_MS);
          return realAccess(path, mode);
        });
        try {
          await withStubSpawn(STUB_PID, async (spawnSpy) => {
            await start();
            expect(spawnSpy).toHaveBeenCalledTimes(1);
          });
        } finally {
          accessSpy.mockRestore();
        }
        expect(recordedPid()).toBe(STUB_PID);
      });

      it('should report started with the PID it recorded', async () => {
        await createExitingBuild();

        await withStubSpawn(STUB_PID, async (spawnSpy) => {
          await expect(start()).resolves.toEqual({ status: 'started', pid: STUB_PID });
          expect(spawnSpy).toHaveBeenCalledTimes(1);
        });
        expect(recordedPid()).toBe(STUB_PID);
      });

      it('should not start while a live start holds the claim', async () => {
        await createExitingBuild();
        const claim = `starting:${process.pid}:other-start`;
        await writeFile(pidFile, claim, 'utf-8');

        await withStubSpawn(STUB_PID, async (spawnSpy) => {
          await expect(start()).resolves.toEqual({ status: 'starting-elsewhere' });
          expect(spawnSpy).not.toHaveBeenCalled();
        });
        expect(readFileSync(pidFile, 'utf-8')).toBe(claim);
      });

      it('should not start when a live server PID appears after the running check', async () => {
        await createExitingBuild();
        const accessSpy = spyOn(fsp, 'access').mockImplementation(async (path, mode) => {
          writeFileSync(pidFile, serverRecord(process.pid), 'utf-8');
          return realAccess(path, mode);
        });
        try {
          await withStubSpawn(STUB_PID, async (spawnSpy) => {
            await expect(start()).resolves.toEqual({
              status: 'already-running',
              pid: process.pid,
              port: DEFAULT_PORT,
            });
            expect(spawnSpy).not.toHaveBeenCalled();
          });
        } finally {
          accessSpy.mockRestore();
        }
        expect(recordedPid()).toBe(process.pid);
      });

      it('should leave no claim behind when the spawn fails', async () => {
        await createExitingBuild();

        await withStubSpawn(undefined, async (spawnSpy) => {
          await expect(start()).resolves.toEqual({ status: 'spawn-failed' });
          expect(spawnSpy).toHaveBeenCalledTimes(1);
        });
        expect(await pidFiles()).toEqual([]);
        expect(await isServeRunning()).toBe(false);
      });

      it('should not spawn when the claim cannot be created', async () => {
        await createExitingBuild();
        // EIO, not EPERM: EPERM means "no hard links here" and has a fallback
        const linkSpy = spyOn(fsp, 'link').mockImplementation(async () => {
          throw errnoError('EIO');
        });
        try {
          await withStubSpawn(STUB_PID, async (spawnSpy) => {
            const error = await start().catch((e: unknown) => e);
            expect(error).toBeInstanceOf(ServePidFileError);
            expect((error as ServePidFileError).reason).toBe('pid-not-writable');
            expect(((error as ServePidFileError).cause as NodeJS.ErrnoException).code).toBe('EIO');
            expect(spawnSpy).not.toHaveBeenCalled();
          });
        } finally {
          linkSpy.mockRestore();
        }
        expect(await pidFiles()).toEqual([]);
      });

      it('should re-try the claim when the competing record is gone before it is read', async () => {
        await createExitingBuild();
        let linkCalls = 0;
        const linkSpy = spyOn(fsp, 'link').mockImplementation(async (from, to) => {
          linkCalls += 1;
          if (linkCalls === 1) {
            throw errnoError('EEXIST'); // a record existed, then vanished
          }
          return realLink(from, to);
        });
        try {
          await withStubSpawn(STUB_PID, async (spawnSpy) => {
            await start();
            expect(spawnSpy).toHaveBeenCalledTimes(1);
          });
        } finally {
          linkSpy.mockRestore();
        }
        // two claim attempts, then the PID record (also created exclusively)
        expect(linkCalls).toBe(3);
        expect(recordedPid()).toBe(STUB_PID);
      });

      it('should give up without spawning when a stale record cannot be removed', async () => {
        await createExitingBuild();
        await writeFile(pidFile, serverRecord(DEAD_PID), 'utf-8');
        let takes = 0;
        const renameSpy = spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
          if (from === pidFile) {
            takes += 1;
            throw errnoError('EBUSY');
          }
          return realRename(from, to);
        });
        try {
          await withStubSpawn(STUB_PID, async (spawnSpy) => {
            await expect(start()).resolves.toEqual({ status: 'starting-elsewhere' });
            expect(spawnSpy).not.toHaveBeenCalled();
          });
        } finally {
          renameSpy.mockRestore();
        }
        // one take per claim attempt (3); the running check never takes
        expect(takes).toBe(3);
        expect(recordedPid()).toBe(DEAD_PID);
      });

      it('should put back a fresh claim that replaced the stale record it was removing', async () => {
        await createExitingBuild();
        await writeFile(pidFile, serverRecord(DEAD_PID), 'utf-8');
        const winner = `starting:${process.pid}:winner`;
        let takes = 0;
        // Between this start reading the stale record and taking it, another
        // start reclaims the stale record and writes its own claim.
        const renameSpy = spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
          if (from === pidFile) {
            takes += 1;
            if (takes === 1) {
              writeFileSync(pidFile, winner, 'utf-8');
            }
          }
          return realRename(from, to);
        });
        try {
          await withStubSpawn(STUB_PID, async (spawnSpy) => {
            await expect(start()).resolves.toEqual({ status: 'starting-elsewhere' });
            expect(spawnSpy).not.toHaveBeenCalled();
          });
        } finally {
          renameSpy.mockRestore();
        }
        expect(readFileSync(pidFile, 'utf-8')).toBe(winner);
        expect(await pidFiles()).toEqual([PID_FILE_NAME]);
      });

      it('should keep a newer record over a taken one it cannot put back', async () => {
        await createExitingBuild();
        await writeFile(pidFile, serverRecord(DEAD_PID), 'utf-8');
        const first = `starting:${process.pid}:first`;
        const newer = `starting:${process.pid}:newer`;
        let takes = 0;
        const renameSpy = spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
          if (from === pidFile) {
            takes += 1;
            if (takes === 1) {
              writeFileSync(pidFile, first, 'utf-8');
            }
          }
          return realRename(from, to);
        });
        // While the taken claim is held, a newer record appears at the path.
        const linkSpy = spyOn(fsp, 'link').mockImplementation(async (from, to) => {
          if (String(from).endsWith('.taken')) {
            writeFileSync(pidFile, newer, 'utf-8');
          }
          return realLink(from, to);
        });
        try {
          await withStubSpawn(STUB_PID, async (spawnSpy) => {
            await expect(start()).resolves.toEqual({ status: 'starting-elsewhere' });
            expect(spawnSpy).not.toHaveBeenCalled();
          });
        } finally {
          linkSpy.mockRestore();
          renameSpy.mockRestore();
        }
        expect(readFileSync(pidFile, 'utf-8')).toBe(newer);
        expect(await pidFiles()).toEqual([PID_FILE_NAME]);
      });

      it('should put back a taken record it cannot read', async () => {
        await createExitingBuild();
        await writeFile(pidFile, serverRecord(DEAD_PID), 'utf-8');
        const readSpy = spyOn(fsp, 'readFile').mockImplementation((async (
          path: Parameters<typeof realReadFile>[0],
          options: Parameters<typeof realReadFile>[1]
        ) => {
          if (String(path).endsWith('.taken')) {
            throw errnoError('EIO');
          }
          return realReadFile(path, options);
        }) as typeof realReadFile);
        try {
          await withStubSpawn(STUB_PID, async (spawnSpy) => {
            await expect(start()).resolves.toEqual({ status: 'starting-elsewhere' });
            expect(spawnSpy).not.toHaveBeenCalled();
          });
        } finally {
          readSpy.mockRestore();
        }
        expect(recordedPid()).toBe(DEAD_PID);
        expect(await pidFiles()).toEqual([PID_FILE_NAME]);
      });

      describe('a running check or stop racing two starts (#1822 review S1/S2)', () => {
        const FIRST_PID = 111;
        const SECOND_PID = 222;

        /** `process.kill` stand-in: the two stub servers and this process exist. */
        function killStub() {
          return spyOn(process, 'kill').mockImplementation(((pid: number) => {
            if (pid === process.pid || pid === FIRST_PID || pid === SECOND_PID) {
              return true;
            }
            throw errnoError('ESRCH');
          }) as typeof process.kill);
        }

        /**
         * Spies that hold a stop in the middle of removing the record it read:
         * before taking the PID file (`take`) and before reading the taken file
         * (`read`). Only removals that start while `readerPhase` is set are held.
         */
        function holdReaderRemoval(steps: ReturnType<typeof interleaving>) {
          const take = steps.hold('the stop is about to take the PID file');
          const read = steps.hold('the stop has taken the PID file and is about to read it');
          const state = { readerPhase: true, readerTaken: '' };
          const renameSpy = spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
            if (state.readerPhase && from === pidFile && String(to).endsWith('.taken')) {
              state.readerTaken = String(to);
              await take.arrive();
            }
            return realRename(from, to);
          });
          const readSpy = spyOn(fsp, 'readFile').mockImplementation((async (
            path: Parameters<typeof realReadFile>[0],
            options: Parameters<typeof realReadFile>[1]
          ) => {
            if (state.readerTaken !== '' && String(path) === state.readerTaken) {
              await read.arrive();
            }
            return realReadFile(path, options);
          }) as typeof realReadFile);
          return {
            take,
            read,
            state,
            restore: () => {
              readSpy.mockRestore();
              renameSpy.mockRestore();
            },
          };
        }

        function spawnSequence() {
          const pids = [FIRST_PID, SECOND_PID];
          let next = 0;
          return spyOn(childProcess, 'spawn').mockImplementation((() =>
            stubChild(pids[next++])) as unknown as typeof childProcess.spawn);
        }

        it('should not let a running check that read a stale record drop a later server record (S1)', async () => {
          await createExitingBuild();
          writeFileSync(pidFile, serverRecord(DEAD_PID), 'utf-8');
          const steps = interleaving();
          const judged = steps.hold('the running check has read the stale record');
          let checking = true;
          const readSpy = spyOn(fsp, 'readFile').mockImplementation((async (
            path: Parameters<typeof realReadFile>[0],
            options: Parameters<typeof realReadFile>[1]
          ) => {
            const content = await realReadFile(path, options);
            if (checking && path === pidFile) await judged.arrive();
            return content;
          }) as typeof realReadFile);
          const renameSpy = spyOn(fsp, 'rename');
          const spawnSpy = spawnSequence();
          const killSpy = killStub();
          try {
            const reader = steps.run(isServeRunning());
            await judged.reached(reader);
            checking = false;
            await start(); // A reclaims the stale record and records FIRST_PID
            renameSpy.mockClear();
            judged.open();
            expect(await reader).toBe(false);
            expect(renameSpy).not.toHaveBeenCalled(); // the check only reads
            expect((await start()).status).toBe('already-running'); // B finds FIRST_PID
            expect(spawnSpy).toHaveBeenCalledTimes(1);
          } finally {
            await steps.end();
            killSpy.mockRestore();
            spawnSpy.mockRestore();
            renameSpy.mockRestore();
            readSpy.mockRestore();
          }
          expect(recordedPid()).toBe(FIRST_PID);
        });

        it('should not take a live claim for the stale record that a stop has read (S2)', async () => {
          await createExitingBuild();
          writeFileSync(pidFile, serverRecord(DEAD_PID), 'utf-8');
          const steps = interleaving();
          const judged = steps.hold('the stop has judged the stale record');
          const spawnSpy = spawnSequence();
          const killSpy = killStub();
          let stopping = true;
          let reads = 0;
          const readSpy = spyOn(fsp, 'readFile').mockImplementation((async (
            path: Parameters<typeof realReadFile>[0],
            options: Parameters<typeof realReadFile>[1]
          ) => {
            if (stopping && path === pidFile && ++reads === 2) await judged.arrive();
            return realReadFile(path, options);
          }) as typeof realReadFile);
          const renameSpy = spyOn(fsp, 'rename');
          try {
            const stopper = steps.run(stopServe()); // held before it removes the stale record
            await judged.reached(stopper);
            stopping = false;
            await start(); // reclaims the stale record and records FIRST_PID
            renameSpy.mockClear();
            judged.open();
            expect((await stopper).status).toBe('not-running');
            expect(renameSpy).not.toHaveBeenCalled(); // not even for a moment
            expect(recordedPid()).toBe(FIRST_PID);
          } finally {
            await steps.end();
            renameSpy.mockRestore();
            readSpy.mockRestore();
            killSpy.mockRestore();
            spawnSpy.mockRestore();
          }
        });

        it('should end one of two servers when a stop takes a claim in its last moment', async () => {
          await createExitingBuild();
          writeFileSync(pidFile, serverRecord(DEAD_PID), 'utf-8');
          const steps = interleaving();
          const hold = holdReaderRemoval(steps);
          const recordHold = steps.hold(
            'the first start has spawned and is about to record its PID'
          );
          const writeSpy = spyOn(fsp, 'writeFile').mockImplementation((async (
            path: Parameters<typeof realWriteFile>[0],
            data: Parameters<typeof realWriteFile>[1],
            options: Parameters<typeof realWriteFile>[2]
          ) => {
            if (String(data).includes(`"pid":${FIRST_PID},`)) {
              await recordHold.arrive();
            }
            return realWriteFile(path, data, options);
          }) as typeof realWriteFile);
          const spawnSpy = spawnSequence();
          const killSpy = killStub();
          try {
            const stopper = steps.run(stopServe()); // reads the stale record
            await hold.take.reached(stopper);
            hold.state.readerPhase = false;
            const first = steps.run(start()); // A claims and spawns FIRST_PID
            await recordHold.reached(first);
            hold.take.open();
            await hold.read.reached(stopper);
            // B finds the path empty: A's claim is in the hands of the stop
            expect((await start()).status).toBe('started');
            hold.read.open();
            expect((await stopper).status).toBe('not-running');
            recordHold.open();
            expect((await first).status).toBe('already-running');
            const [firstChild, secondChild] = spawnSpy.mock.results.map(
              ({ value }) => value as ChildProcess
            );
            expect(firstChild.kill).toHaveBeenCalledWith('SIGTERM');
            expect(secondChild.kill).not.toHaveBeenCalled();
          } finally {
            await steps.end();
            killSpy.mockRestore();
            spawnSpy.mockRestore();
            writeSpy.mockRestore();
            hold.restore();
          }
          expect(recordedPid()).toBe(SECOND_PID);
        });
      });

      describe('a claim lost before the PID is recorded', () => {
        // #1825 review A1: what took the claim's place decides the result.
        it.each<[string, string, ServeStartResult]>([
          [
            'a running server',
            serverRecord(process.pid),
            { status: 'already-running', pid: process.pid, port: DEFAULT_PORT },
          ],
          [
            'a live start in progress',
            `starting:${process.pid}:other-start`,
            { status: 'starting-elsewhere' },
          ],
          [
            'a server that is already gone',
            serverRecord(DEAD_PID),
            { status: 'starting-elsewhere' },
          ],
        ])('should terminate its server, keep the record of a start that took the claim over, and report %s', async (_, other, expected) => {
          await createExitingBuild();
          const child = stubChild(STUB_PID);
          const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((() => {
            // meanwhile another start reclaimed this claim and recorded its server
            writeFileSync(pidFile, other, 'utf-8');
            return child;
          }) as unknown as typeof childProcess.spawn);
          const killSpy = spyOn(process, 'kill').mockImplementation(fakeKill);
          try {
            await expect(start()).resolves.toEqual(expected);
            expect(child.kill).toHaveBeenCalledWith('SIGTERM');
          } finally {
            killSpy.mockRestore();
            spawnSpy.mockRestore();
          }
          expect(readFileSync(pidFile, 'utf-8')).toBe(other);
          expect(await pidFiles()).toEqual([PID_FILE_NAME]);
        });

        // An absent claim is not a lost one: a remover may be about to put it
        // back (#1822 re-review F-A), so the PID is recorded exclusively.
        it('should record its server when the claim path is empty', async () => {
          await createExitingBuild();
          const child = stubChild(STUB_PID);
          const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((() => {
            unlinkSync(pidFile);
            return child;
          }) as unknown as typeof childProcess.spawn);
          try {
            await expect(start()).resolves.toEqual({ status: 'started', pid: STUB_PID });
            expect(child.kill).not.toHaveBeenCalled();
          } finally {
            spawnSpy.mockRestore();
          }
          expect(recordedPid()).toBe(STUB_PID);
          expect(await pidFiles()).toEqual([PID_FILE_NAME]);
        });

        // #1822 re-review F-A (rr-d2): a slower start B that read the same stale
        // record takes this start's claim right after the spawn and puts it back
        // after this start's next operation on the PID path.
        it('should keep its server when another remover takes and puts back the claim (rr-d2)', async () => {
          await createExitingBuild();
          await writeFile(pidFile, serverRecord(DEAD_PID), 'utf-8');
          const takenByB = join(fakeHome, 'B.taken');
          let held = false;
          let putBack = '';
          const putBackByB = (): void => {
            if (!held) {
              return;
            }
            held = false;
            try {
              linkSync(takenByB, pidFile);
              putBack = 'linked';
            } catch (error: unknown) {
              putBack = (error as NodeJS.ErrnoException).code ?? 'error';
            }
            unlinkSync(takenByB);
          };
          const child = stubChild(STUB_PID);
          const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((() => {
            renameSync(pidFile, takenByB); // B takes the claim (it expected the stale record)
            held = true;
            return child;
          }) as unknown as typeof childProcess.spawn);
          const linkSpy = spyOn(fsp, 'link').mockImplementation(async (from, to) => {
            try {
              return await realLink(from, to);
            } finally {
              if (to === pidFile) {
                putBackByB();
              }
            }
          });
          const readSpy = spyOn(fsp, 'readFile').mockImplementation((async (
            path: Parameters<typeof realReadFile>[0],
            options: Parameters<typeof realReadFile>[1]
          ) => {
            try {
              return await realReadFile(path, options);
            } finally {
              if (path === pidFile) {
                putBackByB();
              }
            }
          }) as typeof realReadFile);
          const renameSpy = spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
            try {
              return await realRename(from, to);
            } finally {
              if (to === pidFile) {
                putBackByB();
              }
            }
          });
          try {
            await expect(start()).resolves.toEqual({ status: 'started', pid: STUB_PID });
            expect(spawnSpy).toHaveBeenCalledTimes(1);
            expect(child.kill).not.toHaveBeenCalled();
          } finally {
            renameSpy.mockRestore();
            readSpy.mockRestore();
            linkSpy.mockRestore();
            spawnSpy.mockRestore();
          }
          expect(putBack).toBe('EEXIST'); // B's put-back lost to the recorded server
          expect(recordedPid()).toBe(STUB_PID);
          expect(await pidFiles()).toEqual([PID_FILE_NAME]);
        });

        it('should try again when the claim is taken away between its checks', async () => {
          await createExitingBuild();
          const takenByB = join(fakeHome, 'B.taken');
          let spawned = false;
          let held = false;
          const child = stubChild(STUB_PID);
          const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((() => {
            spawned = true;
            return child;
          }) as unknown as typeof childProcess.spawn);
          // The record's exclusive create finds the claim; B takes it before it is read ...
          const linkSpy = spyOn(fsp, 'link').mockImplementation(async (from, to) => {
            try {
              return await realLink(from, to);
            } finally {
              if (spawned && !held && to === pidFile && existsSync(pidFile)) {
                renameSync(pidFile, takenByB);
                held = true;
              }
            }
          });
          // ... and puts it back once that read found the path empty.
          const readSpy = spyOn(fsp, 'readFile').mockImplementation((async (
            path: Parameters<typeof realReadFile>[0],
            options: Parameters<typeof realReadFile>[1]
          ) => {
            try {
              return await realReadFile(path, options);
            } finally {
              if (held && path === pidFile && existsSync(takenByB)) {
                renameSync(takenByB, pidFile);
              }
            }
          }) as typeof realReadFile);
          try {
            await expect(start()).resolves.toEqual({ status: 'started', pid: STUB_PID });
            expect(child.kill).not.toHaveBeenCalled();
          } finally {
            readSpy.mockRestore();
            linkSpy.mockRestore();
            spawnSpy.mockRestore();
          }
          expect(held).toBe(true);
          expect(recordedPid()).toBe(STUB_PID);
          expect(await pidFiles()).toEqual([PID_FILE_NAME]);
        });

        it('should terminate its server and throw when the claim cannot be re-read', async () => {
          await createExitingBuild();
          const child = stubChild(STUB_PID);
          let spawned = false;
          const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((() => {
            spawned = true;
            return child;
          }) as unknown as typeof childProcess.spawn);
          const readSpy = spyOn(fsp, 'readFile').mockImplementation((async (
            path: Parameters<typeof realReadFile>[0],
            options: Parameters<typeof realReadFile>[1]
          ) => {
            if (spawned && path === pidFile) {
              throw errnoError('EIO');
            }
            return realReadFile(path, options);
          }) as typeof realReadFile);
          try {
            const error = await start().catch((e: unknown) => e);
            expect(error).toBeInstanceOf(ServePidFileError);
            expect((error as ServePidFileError).reason).toBe('pid-not-writable');
            expect(((error as ServePidFileError).cause as NodeJS.ErrnoException).code).toBe('EIO');
            expect(child.kill).toHaveBeenCalledWith('SIGTERM');
          } finally {
            readSpy.mockRestore();
            spawnSpy.mockRestore();
          }
          // the claim (still readable through the taken file) is removed
          expect(await pidFiles()).toEqual([]);
        });
      });

      describe('a filesystem without hard links', () => {
        it.each([
          'ENOTSUP',
          'EPERM',
          'EXDEV',
        ])('should claim with an exclusive write when link fails with %s', async (code) => {
          await createExitingBuild();
          const linkSpy = spyOn(fsp, 'link').mockImplementation(async () => {
            throw errnoError(code);
          });
          try {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await start();
              expect(spawnSpy).toHaveBeenCalledTimes(1);
            });
          } finally {
            linkSpy.mockRestore();
          }
          expect(recordedPid()).toBe(STUB_PID);
          expect(await pidFiles()).toEqual([PID_FILE_NAME]);
        });

        it('should still spawn exactly once for two concurrent starts', async () => {
          await createExitingBuild();
          let arrived = 0;
          const steps = interleaving();
          const both = steps.hold('both starts are at the writability check');
          const accessSpy = spyOn(fsp, 'access').mockImplementation(async (path, mode) => {
            arrived += 1;
            if (arrived === 2) {
              both.open();
            }
            await both.arrive();
            return realAccess(path, mode);
          });
          const linkSpy = spyOn(fsp, 'link').mockImplementation(async () => {
            throw errnoError('ENOTSUP');
          });
          // A live PID (#2081): see 'should spawn exactly once when two starts both pass'.
          const livePid = process.pid;
          try {
            await withStubSpawn(livePid, async (spawnSpy) => {
              await twoStarts(steps);
              expect(spawnSpy).toHaveBeenCalledTimes(1);
            });
          } finally {
            linkSpy.mockRestore();
            accessSpy.mockRestore();
          }
          expect(recordedPid()).toBe(livePid);
        });

        it('should put a taken record back with an exclusive write', async () => {
          await createExitingBuild();
          await writeFile(pidFile, serverRecord(DEAD_PID), 'utf-8');
          const winner = `starting:${process.pid}:winner`;
          let takes = 0;
          const renameSpy = spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
            if (from === pidFile) {
              takes += 1;
              if (takes === 1) {
                writeFileSync(pidFile, winner, 'utf-8');
              }
            }
            return realRename(from, to);
          });
          const linkSpy = spyOn(fsp, 'link').mockImplementation(async () => {
            throw errnoError('ENOTSUP');
          });
          try {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await expect(start()).resolves.toEqual({ status: 'starting-elsewhere' });
              expect(spawnSpy).not.toHaveBeenCalled();
            });
          } finally {
            linkSpy.mockRestore();
            renameSpy.mockRestore();
          }
          expect(readFileSync(pidFile, 'utf-8')).toBe(winner);
          expect(await pidFiles()).toEqual([PID_FILE_NAME]);
        });

        it.each([
          ['an empty', ''],
          ['a cut-short "s"', 's'],
          ['a cut-short "starting"', 'starting'],
          ['a cut-short "starting:"', 'starting:'],
          ['a cut-short "starting:12"', 'starting:12'],
        ])('should not reclaim %s record within the grace period (a record being written)', async (_, content) => {
          await createExitingBuild();
          await writeFile(pidFile, content, 'utf-8');

          await atAge(pidFile, PARTIAL_RECORD_GRACE_MS - 1, async () => {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await expect(start()).resolves.toEqual({ status: 'starting-elsewhere' });
              expect(spawnSpy).not.toHaveBeenCalled();
            });
          });
          expect(readFileSync(pidFile, 'utf-8')).toBe(content);
        });

        // #1822 re-review F-B: only content that can still become a record is held.
        it.each([
          ['garbage'],
          ['user data'],
          ['starting:12x'],
          ['startingx'],
          [' starting:'],
        ])('should reclaim %p at once, even within the grace period', async (content) => {
          await createExitingBuild();
          await writeFile(pidFile, content, 'utf-8');

          await atAge(pidFile, 0, async () => {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await start();
              expect(spawnSpy).toHaveBeenCalledTimes(1);
            });
          });
          expect(recordedPid()).toBe(STUB_PID);
        });

        it('should reclaim a cut-short record exactly at the end of the grace period', async () => {
          await createExitingBuild();
          await writeFile(pidFile, 'starting:', 'utf-8');

          await atAge(pidFile, PARTIAL_RECORD_GRACE_MS, async () => {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await start();
              expect(spawnSpy).toHaveBeenCalledTimes(1);
            });
          });
          expect(recordedPid()).toBe(STUB_PID);
        });

        it('should keep a newer record over a taken one it cannot put back', async () => {
          await createExitingBuild();
          await writeFile(pidFile, serverRecord(DEAD_PID), 'utf-8');
          const first = `starting:${process.pid}:first`;
          const newer = `starting:${process.pid}:newer`;
          let takes = 0;
          const renameSpy = spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
            if (from === pidFile) {
              takes += 1;
              if (takes === 1) {
                writeFileSync(pidFile, first, 'utf-8');
              }
            }
            return realRename(from, to);
          });
          // While the taken claim is held, a newer record appears at the path.
          const linkSpy = spyOn(fsp, 'link').mockImplementation(async (from) => {
            if (String(from).endsWith('.taken')) {
              writeFileSync(pidFile, newer, 'utf-8');
            }
            throw errnoError('ENOTSUP');
          });
          try {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await expect(start()).resolves.toEqual({ status: 'starting-elsewhere' });
              expect(spawnSpy).not.toHaveBeenCalled();
            });
          } finally {
            linkSpy.mockRestore();
            renameSpy.mockRestore();
          }
          expect(readFileSync(pidFile, 'utf-8')).toBe(newer);
          expect(await pidFiles()).toEqual([PID_FILE_NAME]);
        });

        it('should not reclaim an empty record whose age cannot be read', async () => {
          await createExitingBuild();
          await writeFile(pidFile, '', 'utf-8');
          backdate(pidFile, PARTIAL_RECORD_GRACE_MS);
          const realStat = fsp.stat;
          const statSpy = spyOn(fsp, 'stat').mockImplementation((async (
            path: Parameters<typeof realStat>[0],
            options?: Parameters<typeof realStat>[1]
          ) => {
            if (path === pidFile) {
              throw errnoError('EIO');
            }
            return realStat(path, options);
          }) as typeof realStat);
          try {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await expect(start()).resolves.toEqual({ status: 'starting-elsewhere' });
              expect(spawnSpy).not.toHaveBeenCalled();
            });
          } finally {
            statSpy.mockRestore();
          }
          expect(readFileSync(pidFile, 'utf-8')).toBe('');
        });

        it('should reclaim an empty record older than the grace period', async () => {
          await createExitingBuild();
          await writeFile(pidFile, '', 'utf-8');
          backdate(pidFile, PARTIAL_RECORD_GRACE_MS);

          await withStubSpawn(STUB_PID, async (spawnSpy) => {
            await start();
            expect(spawnSpy).toHaveBeenCalledTimes(1);
          });
          expect(recordedPid()).toBe(STUB_PID);
        });
      });

      describe('claim age limit (a reused starter PID)', () => {
        it('should reclaim a claim older than the limit although its starter PID is alive', async () => {
          await createExitingBuild();
          await writeFile(pidFile, `starting:${process.pid}:reused`, 'utf-8');
          backdate(pidFile, CLAIM_MAX_AGE_MS);

          await withStubSpawn(STUB_PID, async (spawnSpy) => {
            await start();
            expect(spawnSpy).toHaveBeenCalledTimes(1);
          });
          expect(recordedPid()).toBe(STUB_PID);
        });

        // #1825: a record whose process exists but is not signallable (EPERM)
        // is live. Treating it as dead let a second server start next to it.
        it('should not reclaim a server record whose process cannot be signalled (EPERM)', async () => {
          await createExitingBuild();
          await writeFile(pidFile, serverRecord(OTHER_USER_PID), 'utf-8');
          const killSpy = spyOn(process, 'kill').mockImplementation(
            killFailingWith(OTHER_USER_PID, 'EPERM') as typeof process.kill
          );
          try {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await expect(start()).resolves.toEqual({
                status: 'already-running',
                pid: OTHER_USER_PID,
                port: DEFAULT_PORT,
              });
              expect(spawnSpy).not.toHaveBeenCalled();
            });
          } finally {
            killSpy.mockRestore();
          }
          expect(recordedPid()).toBe(OTHER_USER_PID);
        });

        it('should still reclaim a server record whose process is gone (ESRCH)', async () => {
          await createExitingBuild();
          await writeFile(pidFile, serverRecord(OTHER_USER_PID), 'utf-8');
          const killSpy = spyOn(process, 'kill').mockImplementation(
            killFailingWith(OTHER_USER_PID, 'ESRCH') as typeof process.kill
          );
          try {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await start();
              expect(spawnSpy).toHaveBeenCalledTimes(1);
            });
          } finally {
            killSpy.mockRestore();
          }
          expect(recordedPid()).toBe(STUB_PID);
        });

        it('should keep a young claim of a starter that cannot be signalled, and reclaim it at the limit', async () => {
          await createExitingBuild();
          const claim = `starting:${OTHER_USER_PID}:foreign-starter`;
          await writeFile(pidFile, claim, 'utf-8');
          const killSpy = spyOn(process, 'kill').mockImplementation(
            killFailingWith(OTHER_USER_PID, 'EPERM') as typeof process.kill
          );
          try {
            await atAge(pidFile, CLAIM_MAX_AGE_MS - 1, async () => {
              await withStubSpawn(STUB_PID, async (spawnSpy) => {
                await start();
                expect(spawnSpy).not.toHaveBeenCalled();
              });
            });
            expect(readFileSync(pidFile, 'utf-8')).toBe(claim);

            await atAge(pidFile, CLAIM_MAX_AGE_MS, async () => {
              await withStubSpawn(STUB_PID, async (spawnSpy) => {
                await start();
                expect(spawnSpy).toHaveBeenCalledTimes(1);
              });
            });
          } finally {
            killSpy.mockRestore();
          }
          expect(recordedPid()).toBe(STUB_PID);
        });

        it('should reclaim a claim exactly at the limit', async () => {
          await createExitingBuild();
          await writeFile(pidFile, `starting:${process.pid}:at-limit`, 'utf-8');
          await atAge(pidFile, CLAIM_MAX_AGE_MS, async () => {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await start();
              expect(spawnSpy).toHaveBeenCalledTimes(1);
            });
          });
          expect(recordedPid()).toBe(STUB_PID);
        });

        it('should not reclaim a live claim within the limit', async () => {
          await createExitingBuild();
          const claim = `starting:${process.pid}:slow-start`;
          await writeFile(pidFile, claim, 'utf-8');

          await atAge(pidFile, CLAIM_MAX_AGE_MS - 1, async () => {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await expect(start()).resolves.toEqual({ status: 'starting-elsewhere' });
              expect(spawnSpy).not.toHaveBeenCalled();
            });
          });
          expect(readFileSync(pidFile, 'utf-8')).toBe(claim);
        });

        it('should report an over-age claim as not running, and remove it only with a stop', async () => {
          const claim = `starting:${process.pid}:reused`;
          await writeFile(pidFile, claim, 'utf-8');
          backdate(pidFile, CLAIM_MAX_AGE_MS);
          const killSpy = spyOn(process, 'kill').mockImplementation(fakeKill);
          try {
            expect(await isServeRunning()).toBe(false);
            expect(readFileSync(pidFile, 'utf-8')).toBe(claim);
            expect((await stopServe()).status).toBe('not-running');
            expect(killSpy.mock.calls.every(([, signal]) => signal === 0)).toBe(true);
          } finally {
            killSpy.mockRestore();
          }
          expect(existsSync(pidFile)).toBe(false);
        });

        it('should never age out a server record', async () => {
          await createExitingBuild();
          await writeFile(pidFile, serverRecord(process.pid), 'utf-8');
          backdate(pidFile, CLAIM_MAX_AGE_MS * 10);

          expect(await isServeRunning()).toBe(true);
          await withStubSpawn(STUB_PID, async (spawnSpy) => {
            await start();
            expect(spawnSpy).not.toHaveBeenCalled();
          });
          expect(recordedPid()).toBe(process.pid);
        });
      });

      // #1825 review M1: `process.kill` rejects a PID that is not an int32 with an
      // error that has no errno, which "any other errno = alive" would read as
      // a live process. Such a record is not a record: status, stop and start
      // must agree on that.
      describe('a record whose PID cannot be a process', () => {
        it.each([
          '1.5',
          '99999999999',
          '2147483648',
          '1e10',
          'starting:99999999999:other-start',
          'starting:2147483648:other-start',
        ])('should treat %s as no server in status, stop and start alike', async (content) => {
          await createExitingBuild();
          await writeFile(pidFile, content, 'utf-8');

          // real process.kill: the point is what it does with such a PID
          expect(await isServeRunning()).toBe(false);
          expect(await getServerPid()).toBeNull();
          expect((await stopServe()).status).toBe('unreadable');
          expect(readFileSync(pidFile, 'utf-8')).toBe(content);

          await withStubSpawn(STUB_PID, async (spawnSpy) => {
            await expect(start()).resolves.toEqual({ status: 'started', pid: STUB_PID });
            expect(spawnSpy).toHaveBeenCalledTimes(1);
          });
          expect(recordedPid()).toBe(STUB_PID);
        });

        it('should still accept the largest int32 PID', async () => {
          await writeFile(pidFile, serverRecord(2147483647), 'utf-8');
          const alive = spyOn(process, 'kill').mockImplementation(() => true);
          try {
            expect(await isServeRunning()).toBe(true);
            expect(await getServerPid()).toBe(2147483647);
          } finally {
            alive.mockRestore();
          }
        });
      });

      describe('getServerPid', () => {
        it('should return the PID of a live server record only', async () => {
          expect(await getServerPid()).toBeNull(); // absent
          await writeFile(pidFile, serverRecord(process.pid), 'utf-8');
          expect(await getServerPid()).toBe(process.pid);
          await writeFile(pidFile, serverRecord(DEAD_PID), 'utf-8');
          expect(await getServerPid()).toBeNull(); // gone
          await writeFile(pidFile, `starting:${process.pid}:other-start`, 'utf-8');
          expect(await getServerPid()).toBeNull(); // a start in progress is not a server
        });
      });

      describe('remnants of crashed starts', () => {
        const UUID = '0f8fad5b-d9cb-469f-a165-70867728950e';
        /** A PID that exists but cannot be signalled (EPERM). */
        const FOREIGN_PID = 1;

        function killWithForeign() {
          return spyOn(process, 'kill').mockImplementation(((pid: number) => {
            if (pid === FOREIGN_PID) {
              throw errnoError('EPERM');
            }
            return fakeKill(pid);
          }) as typeof process.kill);
        }

        it('should remove staged and taken files of dead processes when claiming', async () => {
          await createExitingBuild();
          await writeFile(join(fakeHome, `${PID_FILE_NAME}.${DEAD_PID}.${UUID}.tmp`), 'x', 'utf-8');
          await writeFile(
            join(fakeHome, `${PID_FILE_NAME}.${DEAD_PID}.${UUID}.taken`),
            '1',
            'utf-8'
          );
          const killSpy = killWithForeign();
          try {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await start();
              expect(spawnSpy).toHaveBeenCalledTimes(1);
            });
          } finally {
            killSpy.mockRestore();
          }
          expect(await pidFiles()).toEqual([PID_FILE_NAME]);
        });

        it('should keep files of live processes and files outside the exact pattern', async () => {
          await createExitingBuild();
          const kept = [
            `${PID_FILE_NAME}.${process.pid}.${UUID}.tmp`, // live process
            `${PID_FILE_NAME}.${FOREIGN_PID}.${UUID}.taken`, // exists, not signallable
            `${PID_FILE_NAME}.${DEAD_PID}.not-a-uuid.tmp`,
            `${PID_FILE_NAME}.${DEAD_PID}.${UUID}.tmp.bak`,
            `${PID_FILE_NAME}.${DEAD_PID}.${UUID.toUpperCase()}.tmp`,
            `${PID_FILE_NAME}.${DEAD_PID}.${UUID}.log`,
            `x${PID_FILE_NAME}.${DEAD_PID}.${UUID}.tmp`,
            `${PID_FILE_NAME}.0.${UUID}.tmp`,
          ];
          for (const name of kept) {
            await writeFile(join(fakeHome, name), 'x', 'utf-8');
          }
          const killSpy = killWithForeign();
          try {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await start();
              expect(spawnSpy).toHaveBeenCalledTimes(1);
            });
          } finally {
            killSpy.mockRestore();
          }
          expect((await pidFiles()).sort()).toEqual([PID_FILE_NAME, ...kept].sort());
        });
      });

      describe('a symbolic link at the PID path', () => {
        it('should reclaim a dangling link without creating its target', async () => {
          await createExitingBuild();
          const target = join(fakeHome, 'missing-target');
          await symlink(target, pidFile);

          await withStubSpawn(STUB_PID, async (spawnSpy) => {
            await start();
            expect(spawnSpy).toHaveBeenCalledTimes(1);
          });
          expect(lstatSync(pidFile).isSymbolicLink()).toBe(false);
          expect(recordedPid()).toBe(STUB_PID);
          expect(existsSync(target)).toBe(false);
          expect(await pidFiles()).toEqual([PID_FILE_NAME]);
        });

        it('should never delete the link target, even one that appears after the dangling check', async () => {
          await createExitingBuild();
          const target = join(fakeHome, 'racing-target');
          await symlink(target, pidFile);
          const realStat = fsp.stat;
          // The taken link is re-checked; its target appears right after that check.
          const statSpy = spyOn(fsp, 'stat').mockImplementation((async (
            path: Parameters<typeof realStat>[0],
            options?: Parameters<typeof realStat>[1]
          ) => {
            if (String(path).endsWith('.taken')) {
              writeFileSync(target, 'not the serve record', 'utf-8');
              throw errnoError('ENOENT');
            }
            return realStat(path, options);
          }) as typeof realStat);
          try {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await start();
              expect(spawnSpy).toHaveBeenCalledTimes(1);
            });
          } finally {
            statSpy.mockRestore();
          }
          expect(readFileSync(target, 'utf-8')).toBe('not the serve record');
          expect(recordedPid()).toBe(STUB_PID);
        });

        it('should leave a dangling link alone when only checking or stopping', async () => {
          await symlink(join(fakeHome, 'missing-target'), pidFile);

          expect(await isServeRunning()).toBe(false);
          expect((await stopServe()).status).toBe('not-running');
          expect(lstatSync(pidFile).isSymbolicLink()).toBe(true);
        });

        it('should keep a link whose target appears before the link is removed', async () => {
          await createExitingBuild();
          const target = join(fakeHome, 'late-target');
          await symlink(target, pidFile);
          // The target (a live claim) appears after the claim found the link dangling.
          const renameSpy = spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
            if (from === pidFile && String(to).endsWith('.taken')) {
              writeFileSync(target, `starting:${process.pid}:late`, 'utf-8');
            }
            return realRename(from, to);
          });
          try {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await start();
              expect(spawnSpy).not.toHaveBeenCalled();
            });
          } finally {
            renameSpy.mockRestore();
          }
          expect(readFileSync(target, 'utf-8')).toBe(`starting:${process.pid}:late`);
          expect(readFileSync(pidFile, 'utf-8')).toBe(`starting:${process.pid}:late`);
          // the taken link is not left behind
          expect((await pidFiles()).sort()).toEqual([PID_FILE_NAME, 'late-target'].sort());
        });

        // #1822 re-review rr-d6: the put-back brings the target's content to the
        // PID path; content that is not a record is reclaimed at once.
        it('should reclaim a put-back target that is not a record, leaving the target intact', async () => {
          await createExitingBuild();
          const target = join(fakeHome, 'user-target');
          await symlink(target, pidFile);
          let once = true;
          const renameSpy = spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
            if (once && from === pidFile && String(to).endsWith('.taken')) {
              once = false;
              writeFileSync(target, 'user data', 'utf-8');
            }
            return realRename(from, to);
          });
          try {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await start();
              expect(spawnSpy).toHaveBeenCalledTimes(1);
            });
          } finally {
            renameSpy.mockRestore();
          }
          expect(readFileSync(target, 'utf-8')).toBe('user data');
          expect(recordedPid()).toBe(STUB_PID);
          expect((await pidFiles()).sort()).toEqual([PID_FILE_NAME, 'user-target'].sort());
        });

        it('should drop a taken link it cannot put back over a newer record', async () => {
          await createExitingBuild();
          const target = join(fakeHome, 'late-target');
          const newer = `starting:${process.pid}:newer`;
          await symlink(target, pidFile);
          const renameSpy = spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
            if (from === pidFile && String(to).endsWith('.taken')) {
              writeFileSync(target, 'user data', 'utf-8'); // no longer dangling -> put back
            }
            return realRename(from, to);
          });
          const linkSpy = spyOn(fsp, 'link').mockImplementation(async (from, to) => {
            if (String(from).endsWith('.taken')) {
              writeFileSync(pidFile, newer, 'utf-8'); // a newer record wins the path
            }
            return realLink(from, to);
          });
          try {
            await withStubSpawn(STUB_PID, async (spawnSpy) => {
              await start();
              expect(spawnSpy).not.toHaveBeenCalled();
            });
          } finally {
            linkSpy.mockRestore();
            renameSpy.mockRestore();
          }
          expect(readFileSync(pidFile, 'utf-8')).toBe(newer);
          expect(readFileSync(target, 'utf-8')).toBe('user data');
          expect((await pidFiles()).sort()).toEqual([PID_FILE_NAME, 'late-target'].sort());
        });
      });
    });
  });

  describe('PID file time limits', () => {
    // Pins the documented values: the tests import the constants, so they
    // would not notice a change of the limits themselves.
    it('should keep a one-minute claim age limit and a ten-second grace period', () => {
      expect(CLAIM_MAX_AGE_MS).toBe(60_000);
      expect(PARTIAL_RECORD_GRACE_MS).toBe(10_000);
    });
  });

  describe('ServePidFileError', () => {
    it('should name the failure and keep the PID path and cause', () => {
      const cause = new Error('EACCES');
      const error = new ServePidFileError('pid-not-writable', '/abs/.omcustom-serve.pid', {
        cause,
      });
      expect(error.name).toBe('ServePidFileError');
      expect(error.message).toContain('/abs/.omcustom-serve.pid');
      expect(error.cause).toBe(cause);
      expect(new ServePidFileError('home-unresolved', null).message).toContain('home directory');
    });
  });
});
