/**
 * Unit tests for serve-commands.ts — omcustom serve/serve-stop handlers
 *
 * Coverage targets (lines not covered by web-commands.test.ts):
 *   - serveCommand() invalid port → console.error + process.exit(1)  [lines 29-30]
 *   - serveCommand() foreground mode → runForeground() no-build path  [lines 36-37, 70-75]
 *   - serveStopCommand() not-running path covers the else branch       [line 62]
 *
 * NOTE: Tests that require mocking isServeRunning/stopServe are placed here
 * using state-based approaches (PID file manipulation) to avoid mock.module()
 * cross-test contamination.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import type { ChildProcess } from 'node:child_process';
import * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as serveClient from '../../../src/cli/serve-client.js';
import {
  describeUnconfirmed,
  serveCommand,
  serveStopCommand,
} from '../../../src/cli/serve-commands.js';
import { i18n, initI18n } from '../../../src/i18n/index.js';

/** What a start records for its server. */
function serverRecord(pid: number, port = 4321): string {
  return JSON.stringify({ pid, port, id: 'id-1', secret: 'secret-1' });
}

/** The command that shows what a process is, on this platform. */
const CHECK = process.platform === 'win32' ? 'tasklist' : 'ps -fp';

describe('serve-commands.ts', () => {
  let consoleLogSpy: ReturnType<typeof spyOn<Console, 'log'>>;
  let consoleErrorSpy: ReturnType<typeof spyOn<Console, 'error'>>;
  let portSpy: ReturnType<typeof spyOn<typeof serveClient, 'isPortInUse'>>;
  let probeSpy: ReturnType<typeof spyOn<typeof serveClient, 'probeServer'>>;
  let stopSpy: ReturnType<typeof spyOn<typeof serveClient, 'requestStop'>>;
  let readySpy: ReturnType<typeof spyOn<typeof serveClient, 'waitUntilServing'>>;
  let emptyTempDir: string;
  let fakeHome: string;
  let pidFile: string;
  let originalHome: string | undefined;
  /** The last command. It goes on when an error from elsewhere interrupts its test. */
  let running: Promise<void> = Promise.resolve();

  beforeEach(async () => {
    await initI18n('en');
    emptyTempDir = await mkdtemp(join(tmpdir(), 'omcustom-serve-cmd-test-'));
    // serve.ts resolves the PID file from process.env.HOME on every call: point
    // HOME at a per-test temp dir so no test touches the real home.
    fakeHome = await mkdtemp(join(tmpdir(), 'omcustom-serve-cmd-home-'));
    pidFile = join(fakeHome, '.omcustom-serve.pid');
    originalHome = process.env.HOME;
    process.env.HOME = fakeHome;
    // Stub servers never listen. Real starts: serve-start.test.ts.
    portSpy = spyOn(serveClient, 'isPortInUse').mockResolvedValue(false);
    probeSpy = spyOn(serveClient, 'probeServer').mockResolvedValue('ours');
    stopSpy = spyOn(serveClient, 'requestStop').mockResolvedValue(true);
    readySpy = spyOn(serveClient, 'waitUntilServing').mockResolvedValue('serving');
    consoleLogSpy = spyOn(console, 'log').mockImplementation(() => {});
    consoleErrorSpy = spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    await running.catch(() => {}); // or its output reaches the next test
    portSpy.mockRestore();
    probeSpy.mockRestore();
    stopSpy.mockRestore();
    readySpy.mockRestore();
    consoleLogSpy.mockRestore();
    consoleErrorSpy.mockRestore();
    if (originalHome === undefined) {
      delete process.env.HOME;
    } else {
      process.env.HOME = originalHome;
    }
    await rm(emptyTempDir, { recursive: true, force: true });
    await rm(fakeHome, { recursive: true, force: true });
  });

  // ---------------------------------------------------------------------------
  // serveCommand — invalid port validation (lines 29-30)
  // ---------------------------------------------------------------------------

  describe('serveCommand() — invalid port', () => {
    it('should call process.exit(1) when port is non-numeric', async () => {
      const processExitSpy = spyOn(process, 'exit').mockImplementation((_code?: number) => {
        throw new Error('process.exit called');
      });

      try {
        await expect(serveCommand({ port: 'abc' })).rejects.toThrow('process.exit called');

        const errorOutput = consoleErrorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
        expect(errorOutput).toContain('abc');
      } finally {
        processExitSpy.mockRestore();
      }
    });

    it('should call process.exit(1) when port is 0', async () => {
      const processExitSpy = spyOn(process, 'exit').mockImplementation((_code?: number) => {
        throw new Error('process.exit called');
      });

      try {
        await expect(serveCommand({ port: '0' })).rejects.toThrow('process.exit called');
      } finally {
        processExitSpy.mockRestore();
      }
    });

    it('should call process.exit(1) when port exceeds 65535', async () => {
      const processExitSpy = spyOn(process, 'exit').mockImplementation((_code?: number) => {
        throw new Error('process.exit called');
      });

      try {
        await expect(serveCommand({ port: '99999' })).rejects.toThrow('process.exit called');
      } finally {
        processExitSpy.mockRestore();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // serveCommand — foreground mode (lines 36-37, 70-75)
  // runForeground() exits when build dir is not found.
  // ---------------------------------------------------------------------------

  describe('serveCommand() — foreground mode', () => {
    it('should call process.exit(1) when foreground mode has no build dir', async () => {
      const processExitSpy = spyOn(process, 'exit').mockImplementation((_code?: number) => {
        throw new Error('process.exit called');
      });

      try {
        await expect(
          serveCommand({ port: '4321', foreground: true, _projectRoot: emptyTempDir })
        ).rejects.toThrow('process.exit called');

        const errorOutput = consoleErrorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
        expect(errorOutput).toBe(i18n.t('cli.web.start.buildMissing'));
      } finally {
        processExitSpy.mockRestore();
      }
    });

    it('should run spawnSync when build directory exists in foreground mode', async () => {
      // Create a fake build dir with index.js that exits immediately
      const fakeBuildDir = join(emptyTempDir, 'packages', 'serve', 'build');
      await mkdir(fakeBuildDir, { recursive: true });
      await writeFile(join(fakeBuildDir, 'index.js'), 'process.exit(0);', 'utf-8');

      // spawnSync will run node index.js which exits immediately
      await serveCommand({ port: '4321', foreground: true, _projectRoot: emptyTempDir });

      const logOutput = consoleLogSpy.mock.calls.map((c: unknown[]) => c.join(' ')).join('\n');
      expect(logOutput).toContain('4321');
    });
  });

  describe('serveCommand() — foreground project root env', () => {
    it('should pass the project root to the server as OMCUSTOM_PROJECT_ROOT, not OMX_PROJECT_ROOT', async () => {
      const dumpFile = join(emptyTempDir, 'child-env.json');
      const fakeBuildDir = join(emptyTempDir, 'packages', 'serve', 'build');
      await mkdir(fakeBuildDir, { recursive: true });
      await writeFile(
        join(fakeBuildDir, 'index.js'),
        `require('node:fs').writeFileSync(${JSON.stringify(dumpFile)}, JSON.stringify({
  current: process.env.OMCUSTOM_PROJECT_ROOT ?? null,
  former: process.env.OMX_PROJECT_ROOT ?? null,
}));\n`,
        'utf-8'
      );
      const savedFormer = process.env.OMX_PROJECT_ROOT;
      delete process.env.OMX_PROJECT_ROOT;
      try {
        await serveCommand({ port: '4321', foreground: true, _projectRoot: emptyTempDir });
        // spawnSync has returned, so the child has finished writing.
        expect(JSON.parse(readFileSync(dumpFile, 'utf-8'))).toEqual({
          current: emptyTempDir,
          former: null,
        });
      } finally {
        if (savedFormer !== undefined) process.env.OMX_PROJECT_ROOT = savedFormer;
      }
    });
  });

  // ---------------------------------------------------------------------------
  // serveCommand — failure path: server does not start (line 49-51)
  // startServeBackground silently skips when build dir is missing,
  // so isServeRunning returns false → failure path with process.exit(1)
  // ---------------------------------------------------------------------------

  describe('serveCommand() — failure path (no build dir)', () => {
    it('should call process.exit(1) when server fails to start (no build)', async () => {
      const processExitSpy = spyOn(process, 'exit').mockImplementation((_code?: number) => {
        throw new Error('process.exit called');
      });

      try {
        // With no build dir, startServeBackground is a no-op, isServeRunning→false → exit(1)
        await expect(serveCommand({ port: '4321', _projectRoot: emptyTempDir })).rejects.toThrow(
          'process.exit called'
        );

        const errorOutput = consoleErrorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
        // K6 (#2148): the reason, not only that the start failed
        expect(errorOutput).toBe(i18n.t('cli.web.start.buildMissing'));
        expect(errorOutput).toContain('packages/serve/build');
        expect(errorOutput).not.toBe(i18n.t('cli.web.start.failed'));
      } finally {
        processExitSpy.mockRestore();
      }
    });
  });

  // ---------------------------------------------------------------------------
  // serveCommand — the server's PID cannot be recorded (#1795 F2/F5)
  // A build IS present in these tests, so the generic "failed" path (no build)
  // cannot be what produces the exit.
  // ---------------------------------------------------------------------------

  describe('serveCommand() — PID file cannot be recorded', () => {
    async function createBuild(): Promise<void> {
      const buildDir = join(emptyTempDir, 'packages', 'serve', 'build');
      await mkdir(buildDir, { recursive: true });
      await writeFile(join(buildDir, 'index.js'), 'process.exit(0);', 'utf-8');
    }

    it('should explain the unresolvable home, not spawn, and exit 1 when HOME is relative', async () => {
      await createBuild();
      const spawnSpy = spyOn(childProcess, 'spawn');
      const processExitSpy = spyOn(process, 'exit').mockImplementation((code?: number) => {
        throw new Error(`process.exit(${code})`);
      });
      const originalCwd = process.cwd();
      process.chdir(emptyTempDir); // a relative HOME could only resolve under this temp dir
      process.env.HOME = 'rel-home';

      try {
        await expect(serveCommand({ port: '4321', _projectRoot: emptyTempDir })).rejects.toThrow(
          'process.exit(1)'
        );

        const errorOutput = consoleErrorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
        expect(errorOutput).toContain(i18n.t('cli.web.start.homeUnresolved'));
        expect(errorOutput).not.toContain(i18n.t('cli.web.start.failed'));
        expect(spawnSpy).not.toHaveBeenCalled();
      } finally {
        process.chdir(originalCwd);
        processExitSpy.mockRestore();
        spawnSpy.mockRestore();
      }
    });

    it('should name the unusable PID file, not spawn, and exit 1 (ENOTDIR, root-safe)', async () => {
      await createBuild();
      const spawnSpy = spyOn(childProcess, 'spawn');
      const processExitSpy = spyOn(process, 'exit').mockImplementation((code?: number) => {
        throw new Error(`process.exit(${code})`);
      });
      // A regular file in the home path fails with ENOTDIR for every user, root included
      const blocker = join(fakeHome, 'blocker');
      await writeFile(blocker, '', 'utf-8');
      process.env.HOME = join(blocker, 'home');

      try {
        await expect(serveCommand({ port: '4321', _projectRoot: emptyTempDir })).rejects.toThrow(
          'process.exit(1)'
        );

        const errorOutput = consoleErrorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
        expect(errorOutput).toContain(join(blocker, 'home', '.omcustom-serve.pid'));
        expect(errorOutput).toContain('ENOTDIR');
        expect(spawnSpy).not.toHaveBeenCalled();
      } finally {
        processExitSpy.mockRestore();
        spawnSpy.mockRestore();
      }
    });

    it('should report the generic start failure, not crash, when spawn fails asynchronously', async () => {
      await createBuild();
      const failedChild = Object.assign(new EventEmitter(), { pid: undefined, unref: () => {} });
      const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((() => {
        process.nextTick(() => failedChild.emit('error', new Error('spawn node ENOENT')));
        return failedChild as unknown as ChildProcess;
      }) as unknown as typeof childProcess.spawn);
      const processExitSpy = spyOn(process, 'exit').mockImplementation((code?: number) => {
        throw new Error(`process.exit(${code})`);
      });

      try {
        await expect(serveCommand({ port: '4321', _projectRoot: emptyTempDir })).rejects.toThrow(
          'process.exit(1)'
        );
        await new Promise((resolve) => setImmediate(resolve)); // let the error fire

        const errorOutput = consoleErrorSpy.mock.calls.map((c) => c.join(' ')).join('\n');
        expect(errorOutput).toContain(i18n.t('cli.web.start.failed'));
        expect(failedChild.listenerCount('error')).toBeGreaterThan(0);
      } finally {
        processExitSpy.mockRestore();
        spawnSpy.mockRestore();
      }
    });

    it('should rethrow an unrelated start failure without exiting', async () => {
      await createBuild();
      const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation(() => {
        throw new Error('spawn exploded');
      });
      const processExitSpy = spyOn(process, 'exit').mockImplementation((code?: number) => {
        throw new Error(`process.exit(${code})`);
      });

      try {
        await expect(serveCommand({ port: '4321', _projectRoot: emptyTempDir })).rejects.toThrow(
          'spawn exploded'
        );
        expect(processExitSpy).not.toHaveBeenCalled();
      } finally {
        processExitSpy.mockRestore();
        spawnSpy.mockRestore();
      }
    });
  });

  describe('serveCommand() — what is reported for each start outcome (#1825, #2148)', () => {
    async function createBuild(): Promise<void> {
      const buildDir = join(emptyTempDir, 'packages', 'serve', 'build');
      await mkdir(buildDir, { recursive: true });
      await writeFile(join(buildDir, 'index.js'), 'process.exit(0);', 'utf-8');
    }

    /** A `spawn` stand-in whose child is never a real process; its PID is this test process. */
    function stubSpawn(more: object) {
      return spyOn(childProcess, 'spawn').mockImplementation((() =>
        Object.assign(new EventEmitter(), {
          pid: process.pid,
          unref: () => {},
          kill: () => true,
          ...more,
        })) as unknown as typeof childProcess.spawn);
    }

    const printed = (spy: { mock: { calls: unknown[][] } }): string =>
      spy.mock.calls.map((call) => call.join(' ')).join('\n');
    const url = (port: number): string => `http://127.0.0.1:${port}`;
    const started = (port: number): string => i18n.t('cli.web.start.started', { url: url(port) });
    const alreadyRunning = (pid: number, port: number): string =>
      i18n.t('cli.web.start.alreadyRunning', { pid, url: url(port) });

    /** One start for port 4555: what it printed, and whether it spawned or failed with 1. */
    async function start(child: object = {}): Promise<{
      out: string;
      err: string;
      spawned: boolean;
      failed: boolean;
    }> {
      await createBuild();
      const spawnSpy = stubSpawn(child);
      const exitSpy = spyOn(process, 'exit').mockImplementation((code) => {
        throw new Error(`process.exit(${code})`);
      });
      let failed = false;
      try {
        running = serveCommand({ port: '4555', _projectRoot: emptyTempDir });
        await running;
      } catch (error) {
        expect((error as Error).message).toBe('process.exit(1)');
        failed = true;
      }
      const spawned = spawnSpy.mock.calls.length > 0;
      exitSpy.mockRestore();
      spawnSpy.mockRestore();
      return { out: printed(consoleLogSpy), err: printed(consoleErrorSpy), spawned, failed };
    }

    it('should report started on the requested port when this call started the server', async () => {
      expect(await start()).toEqual({ out: started(4555), err: '', spawned: true, failed: false });
      expect(JSON.parse(readFileSync(pidFile, 'utf-8'))).toMatchObject({
        pid: process.pid,
        port: 4555,
      });
    });

    it('should name the port of the server that already runs, not the requested one', async () => {
      await writeFile(pidFile, serverRecord(process.pid, 5777), 'utf-8');
      const out = alreadyRunning(process.pid, 5777);
      expect(await start()).toEqual({ out, err: '', spawned: false, failed: false });
    });

    it('should report a start in progress elsewhere, without a port', async () => {
      await writeFile(pidFile, `starting:${process.pid}:other-start`, 'utf-8');
      const out = i18n.t('cli.web.start.startingElsewhere');
      expect(await start()).toEqual({ out, err: '', spawned: false, failed: false });
    });

    it.each([
      ['a record of an older version', () => String(process.pid), []],
      ['a server that does not answer', () => serverRecord(process.pid, 5777), ['5777']],
    ])('should fail, start nothing, and name the process of %s', async (_, record, more) => {
      probeSpy.mockResolvedValue('unknown');
      await writeFile(pidFile, record(), 'utf-8');
      const past = new Date(Date.now() - 3_600_000);
      await utimes(pidFile, past, past);
      const { out, err, spawned, failed } = await start();
      expect({ out, spawned, failed }).toEqual({ out: '', spawned: false, failed: true });
      for (const text of [String(process.pid), pidFile, CHECK, ...more]) {
        expect(err).toContain(text);
      }
      expect(err).not.toContain('{{');
      expect(readFileSync(pidFile, 'utf-8')).toBe(record());
    });

    it('should name a port that is in use', async () => {
      portSpy.mockResolvedValue(true);
      const err = i18n.t('cli.web.start.portInUse', { port: 4555 });
      expect(await start()).toEqual({ out: '', err, spawned: false, failed: true });
    });

    it.each([
      ['exited', 'cli.web.start.exited'],
      ['timeout', 'cli.web.start.notListening'],
    ] as const)('should fail, not report started, when the server %s', async (reason, key) => {
      readySpy.mockResolvedValue(reason);
      const { out, err, failed } = await start();
      expect({ out, failed }).toEqual({ out: '', failed: true });
      expect(err).toContain(i18n.t(key, { seconds: 20 }));
      expect(err).toContain(join(fakeHome, '.omcustom-serve.log'));
      expect(existsSync(pidFile)).toBe(false);
    });

    it('should not say that its server was ended when its process still exists (A-09)', async () => {
      readySpy.mockResolvedValue('timeout');
      const now = Date.now();
      let calls = 0;
      const clock = spyOn(Date, 'now').mockImplementation(() => now + 2_000 * calls++);
      const lasting = { exitCode: null, signalCode: null };
      const { err, failed } = await start(lasting).finally(() => clock.mockRestore());
      expect(failed).toBe(true);
      expect(err).toContain('could not be ended');
      for (const text of [`PID ${process.pid}`, '4555', CHECK]) expect(err).toContain(text);
      expect(err).not.toContain('and was ended');
    });

    it('should name its own server on the port, not another program, in the foreground', async () => {
      await createBuild();
      portSpy.mockResolvedValue(true);
      await writeFile(pidFile, serverRecord(process.pid, 4555), 'utf-8');
      const exitSpy = spyOn(process, 'exit').mockImplementation((code) => {
        throw new Error(`process.exit(${code})`);
      });
      try {
        await serveCommand({ port: '4555', foreground: true, _projectRoot: emptyTempDir });
      } finally {
        exitSpy.mockRestore();
      }
      expect(printed(consoleLogSpy)).toBe(alreadyRunning(process.pid, 4555));
      expect(printed(consoleErrorSpy)).toBe('');
    });

    it('should not point to a log that could not be created', async () => {
      readySpy.mockResolvedValue('exited');
      await mkdir(join(fakeHome, '.omcustom-serve.log'));
      const { err } = await start();
      expect(err).toContain(i18n.t('cli.web.start.noLog'));
      expect(err).not.toContain('.omcustom-serve.log');
    });

    it('should report "started" exactly once when two starts with different ports race', async () => {
      await createBuild();
      // Hold both starts at the writability check until both have passed the
      // running check and found nothing running.
      let arrived = 0;
      let releaseBoth: () => void = () => {};
      const bothArrived = new Promise<void>((resolve) => {
        releaseBoth = resolve;
      });
      const realAccess = fsp.access;
      const accessSpy = spyOn(fsp, 'access').mockImplementation(async (path, mode) => {
        arrived += 1;
        if (arrived === 2) {
          releaseBoth();
        }
        await bothArrived;
        return realAccess(path, mode);
      });
      const spawnSpy = stubSpawn({});
      const exitSpy = spyOn(process, 'exit').mockImplementation((code?: number) => {
        throw new Error(`process.exit(${code})`);
      });
      try {
        await Promise.all([
          serveCommand({ port: '4001', _projectRoot: emptyTempDir }),
          serveCommand({ port: '4002', _projectRoot: emptyTempDir }),
        ]);
        expect(arrived).toBe(2);
        expect(spawnSpy).toHaveBeenCalledTimes(1);
        expect(exitSpy).not.toHaveBeenCalled();
      } finally {
        exitSpy.mockRestore();
        spawnSpy.mockRestore();
        accessSpy.mockRestore();
      }
      const lines = consoleLogSpy.mock.calls.map((c) => c.join(' '));
      expect(lines).toHaveLength(2);
      const starts = lines.filter((l) => l === started(4001) || l === started(4002));
      expect(starts).toHaveLength(1);
      const other = lines.find((l) => !starts.includes(l));
      expect([
        ...[4001, 4002].map((port) => alreadyRunning(process.pid, port)),
        i18n.t('cli.web.start.startingElsewhere'),
      ]).toContain(other as string);
      expect(consoleErrorSpy).not.toHaveBeenCalled();
      expect(JSON.parse(readFileSync(pidFile, 'utf-8')).pid).toBe(process.pid);
    });
  });

  // ---------------------------------------------------------------------------
  // Both languages: same keys, same placeholders. A typo such as `{{paht}}` in one of them
  // renders literally instead of failing loudly.
  // ---------------------------------------------------------------------------

  it('should have the same web texts with the same placeholders in en and ko', () => {
    const texts = (locale: 'en' | 'ko'): Record<string, string[]> => {
      const path = join(import.meta.dirname, '../../../src/i18n/locales', `${locale}.json`);
      const found: Record<string, string[]> = {};
      const walk = (node: Record<string, unknown>, prefix: string): void => {
        for (const [key, value] of Object.entries(node)) {
          if (typeof value === 'string') {
            const names = [...value.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((match) => match[1]);
            found[prefix + key] = [...new Set(names)].sort();
          } else walk(value as Record<string, unknown>, `${prefix}${key}.`);
        }
      };
      walk(JSON.parse(readFileSync(path, 'utf-8')).cli.web, '');
      return found;
    };
    expect(Object.keys(texts('en')).length).toBeGreaterThan(25);
    expect(texts('ko')).toEqual(texts('en'));
  });

  it.each([
    ['win32', 'tasklist /V /FI "PID eq 4242"'],
    ['linux', 'ps -fp 4242'],
  ])('should name a check command that %s has', (platform, command) => {
    const real = process.platform;
    Object.defineProperty(process, 'platform', { value: platform });
    try {
      const text = describeUnconfirmed({ status: 'unconfirmed', pid: 4242, port: 1, pidFile: 'x' });
      expect(text).toContain(command);
    } finally {
      Object.defineProperty(process, 'platform', { value: real });
    }
  });

  // ---------------------------------------------------------------------------
  // serveStopCommand
  // ---------------------------------------------------------------------------

  describe('serveStopCommand()', () => {
    /** Runs the command: what it printed, and whether it ended with 1. No signal may be sent. */
    async function stop(): Promise<{ out: string; err: string; failed: boolean }> {
      const killSpy = spyOn(process, 'kill');
      const exitSpy = spyOn(process, 'exit').mockImplementation((code) => {
        throw new Error(`process.exit(${code})`);
      });
      let failed = false;
      try {
        await serveStopCommand();
      } catch (error) {
        expect((error as Error).message).toBe('process.exit(1)');
        failed = true;
      }
      expect(killSpy.mock.calls.every(([, signal]) => signal === 0)).toBe(true);
      exitSpy.mockRestore();
      killSpy.mockRestore();
      const text = (spy: { mock: { calls: unknown[][] } }): string =>
        spy.mock.calls.map((call) => call.join(' ')).join('\n');
      return { out: text(consoleLogSpy), err: text(consoleErrorSpy), failed };
    }

    it('should say that nothing runs when nothing is recorded', async () => {
      const out = i18n.t('cli.web.stop.notRunning');
      expect(await stop()).toEqual({ out, err: '', failed: false });
    });

    it('should say stopped when the server is gone', async () => {
      const child = childProcess.spawn('sleep', ['60'], { stdio: 'ignore' });
      await writeFile(pidFile, serverRecord(child.pid as number), 'utf-8');
      stopSpy.mockImplementation(async () => child.kill()); // stands in for the server's own end
      expect(await stop()).toEqual({ out: i18n.t('cli.web.stop.stopped'), err: '', failed: false });
      expect(existsSync(pidFile)).toBe(false);
    });

    it('should fail when the record is damaged or cannot be read (RB-04)', async () => {
      await writeFile(pidFile, 'not a record', 'utf-8');
      const err = i18n.t('cli.web.damaged', { path: pidFile });
      expect(await stop()).toEqual({ out: '', err, failed: true });

      consoleErrorSpy.mockClear();
      await rm(pidFile);
      await mkdir(pidFile);
      const unreadable = await stop();
      expect(unreadable).toMatchObject({ out: '', failed: true });
      expect(unreadable.err).toContain('EISDIR');
      expect(unreadable.err).toContain(pidFile);
    });

    it('should fail while a start is in progress', async () => {
      await writeFile(pidFile, `starting:${process.pid}:other-start`, 'utf-8');
      const err = i18n.t('cli.web.stop.starting');
      expect(await stop()).toEqual({ out: '', err, failed: true });
    });

    it.each([
      ['a record of an older version in en', 'en', () => String(process.pid)],
      ['a record of an older version in ko', 'ko', () => String(process.pid)],
      ['a refused secret in en', 'en', () => serverRecord(process.pid)],
      ['a refused secret in ko', 'ko', () => serverRecord(process.pid)],
    ] as const)('should fail, name the process, and keep the record for %s', async (_, locale, record) => {
      await initI18n(locale);
      stopSpy.mockResolvedValue(false);
      await writeFile(pidFile, record(), 'utf-8');
      const { out, err, failed } = await stop();
      await initI18n('en');
      expect({ out, failed }).toEqual({ out: '', failed: true });
      for (const text of [String(process.pid), pidFile, CHECK]) expect(err).toContain(text);
      expect(err).not.toContain('{{');
      expect(readFileSync(pidFile, 'utf-8')).toBe(record());
    });
  });
});
