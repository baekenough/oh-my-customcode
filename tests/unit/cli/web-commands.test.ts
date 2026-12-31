/**
 * Unit tests for web-commands.ts — omcustom web subcommand handlers
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as childProcess from 'node:child_process';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as openBrowser from '../../../src/cli/open-browser.js';
import * as serveClient from '../../../src/cli/serve-client.js';
import {
  webOpenCommand,
  webStartCommand,
  webStatusCommand,
  webStopCommand,
} from '../../../src/cli/web-commands.js';
import { i18n, initI18n } from '../../../src/i18n/index.js';

/** The command that shows what a process is, on this platform. */
const CHECK = process.platform === 'win32' ? 'tasklist' : 'ps -fp';

describe('web-commands.ts', () => {
  let consoleLogSpy: ReturnType<typeof spyOn>;
  let consoleWarnSpy: ReturnType<typeof spyOn>;
  let consoleErrorSpy: ReturnType<typeof spyOn>;
  let probeSpy: ReturnType<typeof spyOn<typeof serveClient, 'probeServer'>>;
  /** No test may open a real browser. */
  let openSpy: ReturnType<typeof spyOn<typeof openBrowser, 'openBrowser'>>;
  let emptyTempDir: string;
  let fakeHome: string;
  let pidFile: string;
  let originalHome: string | undefined;

  beforeEach(async () => {
    await initI18n('en');
    emptyTempDir = await mkdtemp(join(tmpdir(), 'omcustom-web-cmd-test-'));
    // serve.ts resolves the PID file from process.env.HOME on every call: point
    // HOME at a per-test temp dir so no test touches the real home.
    fakeHome = await mkdtemp(join(tmpdir(), 'omcustom-web-cmd-home-'));
    pidFile = join(fakeHome, '.omcustom-serve.pid');
    originalHome = process.env.HOME;
    process.env.HOME = fakeHome;
    probeSpy = spyOn(serveClient, 'probeServer').mockResolvedValue('ours');
    openSpy = spyOn(openBrowser, 'openBrowser').mockResolvedValue(true);
    consoleLogSpy = spyOn(console, 'log').mockImplementation(() => {});
    consoleWarnSpy = spyOn(console, 'warn').mockImplementation(() => {});
    consoleErrorSpy = spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    probeSpy.mockRestore();
    openSpy.mockRestore();
    consoleLogSpy.mockRestore();
    consoleWarnSpy.mockRestore();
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
  // webStatusCommand
  // ---------------------------------------------------------------------------

  const printed = (spy: { mock: { calls: unknown[][] } }): string =>
    spy.mock.calls.map((call) => call.join(' ')).join('\n');

  /** Records a server as a start does, long enough ago that it is not booting any more. */
  async function record(content: string): Promise<void> {
    await writeFile(pidFile, content, 'utf-8');
    const past = new Date(Date.now() - 50_000);
    await utimes(pidFile, past, past);
  }
  const server = (port: number): string =>
    JSON.stringify({ pid: process.pid, port, id: 'id-1', secret: 'secret-1' });

  describe('webStatusCommand', () => {
    it('should say that nothing runs, with the start hint, when nothing is recorded', async () => {
      await webStatusCommand();
      expect(printed(consoleLogSpy)).toBe(
        `${i18n.t('cli.web.status.notRunning')}\n${i18n.t('cli.web.status.startHint')}`
      );
    });

    it('should show the address of the server, whatever OMCUSTOM_PORT says', async () => {
      const saved = process.env.OMCUSTOM_PORT;
      process.env.OMCUSTOM_PORT = '9876';
      try {
        await record(server(4999));
        await webStatusCommand();
      } finally {
        if (saved === undefined) delete process.env.OMCUSTOM_PORT;
        else process.env.OMCUSTOM_PORT = saved;
      }
      expect(printed(consoleLogSpy)).toBe(
        i18n.t('cli.web.status.running', { url: 'http://127.0.0.1:4999' })
      );
    });

    it('should show no address while a start is in progress', async () => {
      await record(`starting:${process.pid}:fresh`);
      await webStatusCommand();
      expect(printed(consoleLogSpy)).toBe(i18n.t('cli.web.status.starting'));
    });

    it.each([
      ['another program answers', () => server(4999), '4999'],
      ['an older version wrote the record', () => String(process.pid), ''],
    ])('should name the process, not an address, when %s', async (_, content, port) => {
      probeSpy.mockResolvedValue('other');
      await record(content());
      await webStatusCommand();
      for (const text of [String(process.pid), pidFile, CHECK, port]) {
        expect(printed(consoleLogSpy)).toContain(text);
      }
      expect(printed(consoleLogSpy)).not.toContain('http://');
    });
  });

  it('should say that a damaged record tells nothing, and open nothing', async () => {
    await record('{"pid":');
    const text = i18n.t('cli.web.damaged', { path: pidFile });
    await webStatusCommand();
    expect(printed(consoleLogSpy)).toBe(text);
    const exitSpy = spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${code})`);
    });
    try {
      await expect(webOpenCommand({})).rejects.toThrow('process.exit(1)');
    } finally {
      exitSpy.mockRestore();
    }
    expect(printed(consoleErrorSpy)).toBe(text);
    expect(openSpy).not.toHaveBeenCalled();
  });

  // ---------------------------------------------------------------------------
  // webStopCommand
  // ---------------------------------------------------------------------------

  describe('webStopCommand', () => {
    it('should print "not running" message when no PID file exists', async () => {
      await webStopCommand();

      const logOutput = consoleLogSpy.mock.calls.map((c: unknown[]) => c.join(' ')).join('\n');
      expect(logOutput).toContain('not running');
    });
  });

  // ---------------------------------------------------------------------------
  // webOpenCommand
  // ---------------------------------------------------------------------------

  describe('webOpenCommand', () => {
    it('should call process.exit(1) when port is non-numeric', async () => {
      const processExitSpy = spyOn(process, 'exit').mockImplementation((_code?: number) => {
        throw new Error('process.exit called');
      });

      try {
        await expect(webOpenCommand({ port: 'not-a-port' })).rejects.toThrow('process.exit called');

        const errorOutput = consoleErrorSpy.mock.calls
          .map((c: unknown[]) => c.join(' '))
          .join('\n');
        expect(errorOutput).toContain('not-a-port');
      } finally {
        processExitSpy.mockRestore();
      }
    });

    it('should call process.exit(1) when port is out of range (> 65535)', async () => {
      const processExitSpy = spyOn(process, 'exit').mockImplementation((_code?: number) => {
        throw new Error('process.exit called');
      });

      try {
        await expect(webOpenCommand({ port: '99999' })).rejects.toThrow('process.exit called');

        const errorOutput = consoleErrorSpy.mock.calls
          .map((c: unknown[]) => c.join(' '))
          .join('\n');
        expect(errorOutput).toContain('99999');
      } finally {
        processExitSpy.mockRestore();
      }
    });

    it('should call process.exit(1) when port is 0', async () => {
      const processExitSpy = spyOn(process, 'exit').mockImplementation((_code?: number) => {
        throw new Error('process.exit called');
      });

      try {
        await expect(webOpenCommand({ port: '0' })).rejects.toThrow('process.exit called');
      } finally {
        processExitSpy.mockRestore();
      }
    });

    async function open(options: { port?: string }): Promise<{ failed: boolean }> {
      const exitSpy = spyOn(process, 'exit').mockImplementation((code) => {
        throw new Error(`process.exit(${code})`);
      });
      try {
        await webOpenCommand(options);
        return { failed: false };
      } catch (error) {
        expect((error as Error).message).toBe('process.exit(1)');
        return { failed: true };
      } finally {
        exitSpy.mockRestore();
      }
    }

    it.each([
      {},
      { port: '4999' },
    ])('should open the server that answers with %o', async (options) => {
      await record(server(4999));
      expect(await open(options)).toEqual({ failed: false });
      expect(openSpy).toHaveBeenCalledWith('http://127.0.0.1:4999');
      expect(printed(consoleLogSpy)).toContain('http://127.0.0.1:4999');
    });

    it('should fail and name both ports when the server runs on another port', async () => {
      await record(server(4999));
      expect(await open({ port: '5000' })).toEqual({ failed: true });
      expect(openSpy).not.toHaveBeenCalled();
      expect(printed(consoleErrorSpy)).toBe(
        i18n.t('cli.web.open.otherPort', { port: 4999, requested: 5000 })
      );
    });

    it.each([
      ['nothing runs', null],
      ['a start is in progress', () => `starting:${process.pid}:fresh`],
      ['another program answers', () => server(4999)],
      ['an older version wrote the record', () => String(process.pid)],
    ])('should fail and open nothing when %s', async (_, content) => {
      probeSpy.mockResolvedValue('other');
      if (content) await record(content());
      expect(await open({})).toEqual({ failed: true });
      expect(openSpy).not.toHaveBeenCalled();
      expect(printed(consoleErrorSpy)).not.toBe('');
    });

    it('should fail and print the address when no browser can be started', async () => {
      openSpy.mockResolvedValue(false);
      await record(server(4999));
      expect(await open({})).toEqual({ failed: true });
      expect(printed(consoleErrorSpy)).toBe(
        i18n.t('cli.web.open.noBrowser', { url: 'http://127.0.0.1:4999' })
      );
    });
  });

  // ---------------------------------------------------------------------------
  // webStartCommand
  // ---------------------------------------------------------------------------

  describe('webStartCommand', () => {
    it('should explain the unresolvable home and not spawn when HOME is relative', async () => {
      const buildDir = join(emptyTempDir, 'packages', 'serve', 'build');
      await mkdir(buildDir, { recursive: true });
      await writeFile(join(buildDir, 'index.js'), 'process.exit(0);', 'utf-8');
      const spawnSpy = spyOn(childProcess, 'spawn');
      const processExitSpy = spyOn(process, 'exit').mockImplementation((code?: number) => {
        throw new Error(`process.exit(${code})`);
      });
      const originalCwd = process.cwd();
      process.chdir(emptyTempDir); // a relative HOME could only resolve under this temp dir
      process.env.HOME = 'rel-home';

      try {
        await expect(webStartCommand({ port: '4321', _projectRoot: emptyTempDir })).rejects.toThrow(
          'process.exit(1)'
        );

        const errorOutput = consoleErrorSpy.mock.calls
          .map((c: unknown[]) => c.join(' '))
          .join('\n');
        expect(errorOutput).toContain(i18n.t('cli.web.start.homeUnresolved'));
        expect(spawnSpy).not.toHaveBeenCalled();
      } finally {
        process.chdir(originalCwd);
        processExitSpy.mockRestore();
        spawnSpy.mockRestore();
      }
    });

    it('should fail with process.exit(1) when no build directory exists', async () => {
      // serveCommand → startServeBackground (no build) → isServeRunning → false → exit(1)
      const processExitSpy = spyOn(process, 'exit').mockImplementation((_code?: number) => {
        throw new Error('process.exit called');
      });

      try {
        await expect(webStartCommand({ port: '4321', _projectRoot: emptyTempDir })).rejects.toThrow(
          'process.exit called'
        );
      } finally {
        processExitSpy.mockRestore();
      }
    });

    it('should print an error message when server fails to start', async () => {
      const processExitSpy = spyOn(process, 'exit').mockImplementation((_code?: number) => {
        throw new Error('process.exit called');
      });

      try {
        await webStartCommand({ port: '4321', _projectRoot: emptyTempDir }).catch(() => {});
      } finally {
        processExitSpy.mockRestore();
      }

      const errorOutput = consoleErrorSpy.mock.calls.map((c: unknown[]) => c.join(' ')).join('\n');
      expect(errorOutput).toBe(i18n.t('cli.web.start.buildMissing'));
    });

    it('should pass port option through to the underlying serveCommand', async () => {
      const processExitSpy = spyOn(process, 'exit').mockImplementation((_code?: number) => {
        throw new Error('process.exit called');
      });

      try {
        await webStartCommand({ port: '9000', _projectRoot: emptyTempDir }).catch(() => {});
      } finally {
        processExitSpy.mockRestore();
      }

      // serveCommand reports the error — verifies the delegation path ran
      const errorOutput = consoleErrorSpy.mock.calls.map((c: unknown[]) => c.join(' ')).join('\n');
      expect(errorOutput.length).toBeGreaterThan(0);
    });
  });
});
