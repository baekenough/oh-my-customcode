/**
 * `omcustom web` with real server processes (#2148): "started" must mean that the server serves,
 * and nobody but its user may reach or stop it.
 *
 * The server is the source of @sveltejs/adapter-node, the adapter of the real build, with the real
 * hooks.server.ts and the prefix that packages/serve is configured with. Only SvelteKit's router
 * and pages are replaced: every page is a JSON text.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as childProcess from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as openBrowser from '../../../src/cli/open-browser.js';
import * as serveClient from '../../../src/cli/serve-client.js';
import { serveCommand, serveStopCommand } from '../../../src/cli/serve-commands.js';
import { webOpenCommand, webStatusCommand } from '../../../src/cli/web-commands.js';
import { i18n, initI18n } from '../../../src/i18n/index.js';

const SERVE = resolve(import.meta.dir, '../../../packages/serve');
const ADAPTER = join(SERVE, 'node_modules/@sveltejs/adapter-node/src');
const OTHER_SETTINGS = {
  OMCUSTOM_AUDIT_LOG: '1',
  OMCUSTOM_HERDR_TRUST: '0',
  OMCUSTOM_CONTEXT_PACKS: 'off',
};

/** What the adapter imports from the build: the server, here with the real hook around one page. */
const manifest = (prefix: string): string => `
import { handle, init } from './hooks.server.js';
export const env_prefix = '${prefix}';
export const dir = import.meta.dirname;
export const [base, app_path, origin, mime_types] = ['', '_app', undefined, {}];
export const assets = { entries: [], aliases: [] };
export const prerendered_assets = { entries: [], aliases: [] };
const page = () => Response.json({
  project: process.env.OMCUSTOM_PROJECT_ROOT,
  secrets: Object.keys(process.env).filter((name) => name.startsWith('OMCUSTOM_SERVER_')),
});
export const server = {
  init: async () => init(),
  respond: (request, { platform }) => {
    // SvelteKit's own check comes before the hook: a POST that may be a form needs its origin
    const url = new URL(request.url);
    const isForm = request.method === 'POST' && request.headers.get('content-type') !== 'application/json';
    if (isForm && request.headers.get('origin') !== url.origin) return new Response('Kit', { status: 403 });
    return handle({ event: { url, request, platform }, resolve: page });
  },
};
`;

function configuredPrefix(): string {
  const config = readFileSync(join(SERVE, 'vite.config.ts'), 'utf-8');
  return config.match(/envPrefix: '([^']*)'/)?.[1] ?? '';
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(port, host, () => done((server.address() as { port: number }).port));
  });
}

async function freePort(): Promise<number> {
  const server = createServer();
  const port = await listen(server, 0, '127.0.0.1');
  await new Promise((done) => server.close(done));
  return port;
}

describe('omcustom web with real servers', () => {
  let root: string;
  let home: string;
  let pidFile: string;
  let port: number;
  let savedEnv: NodeJS.ProcessEnv;
  let logSpy: ReturnType<typeof spyOn<Console, 'log'>>;
  let errorSpy: ReturnType<typeof spyOn<Console, 'error'>>;
  let spawnSpy: ReturnType<typeof spyOn<typeof childProcess, 'spawn'>>;
  let exitSpy: ReturnType<typeof spyOn<typeof process, 'exit'>>;

  beforeEach(async () => {
    await initI18n('en');
    savedEnv = { ...process.env };
    root = await mkdtemp(join(tmpdir(), 'omcustom-serve-start-'));
    home = await mkdtemp(join(tmpdir(), 'omcustom-serve-start-home-'));
    pidFile = join(home, '.omcustom-serve.pid');
    process.env.HOME = home;
    port = await freePort();
    spawnSpy = spyOn(childProcess, 'spawn'); // calls through
    logSpy = spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = spyOn(console, 'error').mockImplementation(() => {});
    exitSpy = spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${code})\n${printed(errorSpy)}`); // shows why a start failed
    });
  });

  afterEach(async () => {
    // Nothing may be left running, whatever a test found.
    for (const { value } of spawnSpy.mock.results) {
      const child = value as childProcess.ChildProcess;
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
    spawnSpy.mockRestore();
    exitSpy.mockRestore();
    errorSpy.mockRestore();
    logSpy.mockRestore();
    for (const name of Object.keys(process.env)) {
      if (!(name in savedEnv)) delete process.env[name];
    }
    Object.assign(process.env, savedEnv);
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });

  /** The adapter with the real hook, or only `index` as the server. */
  async function createBuild(index?: string): Promise<void> {
    const build = join(root, 'packages/serve/build');
    await mkdir(build, { recursive: true });
    const imports = { '#@sveltejs/adapter-node': './manifest.js' };
    await writeFile(join(build, 'package.json'), JSON.stringify({ type: 'module', imports }));
    if (index !== undefined) {
      await writeFile(join(build, 'index.js'), index);
      return;
    }
    await cp(ADAPTER, build, { recursive: true });
    // the adapter's own dependencies are beside it
    await symlink(resolve(realpathSync(ADAPTER), '../../..'), join(build, 'node_modules'));
    await writeFile(join(build, 'manifest.js'), manifest(configuredPrefix()));
    const hook = readFileSync(join(SERVE, 'src/hooks.server.ts'), 'utf-8');
    const transpiler = new Bun.Transpiler({ loader: 'ts', target: 'node' });
    await writeFile(join(build, 'hooks.server.js'), transpiler.transformSync(hook));
  }

  /** One request with exactly these headers; `fetch` does not let a caller set Host or Origin. */
  function send(
    method: string,
    path: string,
    headers: Record<string, string>
  ): Promise<{ status: number; body: string }> {
    return new Promise((done, fail) => {
      const outgoing = request({ host: '127.0.0.1', port, method, path, headers }, (response) => {
        let body = '';
        response.on('data', (chunk) => {
          body += chunk;
        });
        response.on('end', () => done({ status: response.statusCode ?? 0, body }));
      });
      outgoing.on('error', fail);
      outgoing.end();
    });
  }

  const start = (foreground = false): Promise<void> =>
    serveCommand({ port: String(port), foreground, _projectRoot: root });
  const printed = (spy: { mock: { calls: unknown[][] } }): string =>
    spy.mock.calls.map((call) => call.join(' ')).join('\n');

  it.each([
    ['no other setting', {}],
    ['other omcustom settings', OTHER_SETTINGS],
    ['a leftover variable with the prefix of the server', { OMCUSTOM_WEB_NONSENSE: '1' }],
    ['socket activation of the calling shell', { LISTEN_PID: '1', LISTEN_FDS: '1' }],
  ])('should start, show and stop a server with %s', async (_, settings) => {
    await createBuild();
    Object.assign(process.env, settings);

    await start();
    expect(printed(logSpy)).toBe(
      i18n.t('cli.web.start.started', { url: `http://127.0.0.1:${port}` })
    );
    // at once, without a retry: "started" was said
    const answer = await fetch(`http://localhost:${port}/`);
    // the secret is for the hook only, not for programs that a page starts
    expect(await answer.json()).toEqual({ project: root, secrets: [] });

    logSpy.mockClear();
    await webStatusCommand();
    expect(printed(logSpy)).toBe(
      i18n.t('cli.web.status.running', { url: `http://127.0.0.1:${port}` })
    );

    logSpy.mockClear();
    await serveStopCommand();
    expect(printed(logSpy)).toBe(i18n.t('cli.web.stop.stopped'));
    expect(existsSync(pidFile)).toBe(false);
  });

  it('should forget a server that was killed from outside, with its secret', async () => {
    await createBuild();
    await start();
    const child = spawnSpy.mock.results[0].value as childProcess.ChildProcess;
    const ended = once(child, 'exit');
    child.kill('SIGKILL');
    await ended;
    logSpy.mockClear();
    await serveStopCommand();
    expect(printed(logSpy)).toBe(i18n.t('cli.web.stop.notRunning'));
    expect(existsSync(pidFile)).toBe(false);
  });

  it('should name the port of the running server, not the requested one', async () => {
    await createBuild();
    await start();
    const running = port;
    port = await freePort();
    logSpy.mockClear();

    await start();
    expect(printed(logSpy)).toContain(`http://127.0.0.1:${running}`);
    expect(printed(logSpy)).not.toContain(String(port));
    await serveStopCommand();
  });

  it('should open only the server that answers, on the port it has', async () => {
    const openSpy = spyOn(openBrowser, 'openBrowser').mockResolvedValue(true);
    try {
      await createBuild();
      await expect(webOpenCommand({})).rejects.toThrow('process.exit(1)');
      await start();
      await expect(webOpenCommand({ port: String(port + 1) })).rejects.toThrow('process.exit(1)');
      expect(printed(errorSpy)).toContain(
        i18n.t('cli.web.open.otherPort', { port, requested: port + 1 })
      );
      expect(openSpy).not.toHaveBeenCalled();
      await webOpenCommand({ port: String(port) });
      expect(openSpy).toHaveBeenCalledWith(`http://127.0.0.1:${port}`);
      await serveStopCommand();
    } finally {
      openSpy.mockRestore();
    }
  });

  describe('who may use the server', () => {
    const own = (): string => `127.0.0.1:${port}`;

    beforeEach(async () => {
      await createBuild();
      await start();
    });

    afterEach(async () => {
      if (existsSync(pidFile)) await serveStopCommand();
    });

    it('should answer only its own loopback names and port', async () => {
      expect((await send('GET', '/', { host: own() })).status).toBe(200);
      for (const host of [`localhost:${port}`, `[::1]:${port}`, `LOCALHOST:${port}`]) {
        expect((await send('GET', '/', { host })).status).toBe(307);
      }
      expect((await fetch(`http://localhost:${port}/a?b=1`)).url).toBe(`http://${own()}/a?b=1`);
      const foreign = [
        'evil.example',
        `evil.example:${port}`,
        'localhost',
        `localhost:${port + 1}`,
      ];
      for (const host of [...foreign, `localhost.evil.example:${port}`, `127.0.0.1:${port}@x`]) {
        expect((await send('GET', '/', { host })).status).toBe(403);
      }
    });

    it('should refuse a change from another origin', async () => {
      const post = (origin?: string): Promise<{ status: number }> =>
        send('POST', '/skills/create', {
          host: own(),
          'content-type': 'application/json', // SvelteKit leaves this one to the hook
          ...(origin ? { origin } : {}),
        });
      expect((await post()).status).toBe(200); // no browser
      expect((await post(`http://${own()}`)).status).toBe(200);
      const foreign = ['https://evil.example', 'null', `https://${own()}`, 'http://localhost:1'];
      for (const origin of foreign) expect((await post(origin)).status).toBe(403);
    });

    it('should end only for the secret, and give it to nobody', async () => {
      const { id, secret } = JSON.parse(readFileSync(pidFile, 'utf-8'));
      const stop = (value: string, method = 'POST'): Promise<{ status: number }> =>
        send(method, '/_omcustom/stop', {
          host: own(),
          origin: `http://${own()}`,
          'x-omcustom-secret': value,
        });
      for (const wrong of ['', 'x', id, `${secret}x`]) expect((await stop(wrong)).status).toBe(403);
      expect((await stop(secret, 'GET')).status).toBe(200); // an ordinary page
      const answers = await Promise.all(
        ['/', '/_omcustom/server-id', '/_omcustom/stop'].map((path) =>
          send('GET', path, { host: own() })
        )
      );
      expect(answers.map((answer) => answer.body).join()).not.toContain(secret);
      expect((await send('GET', '/_omcustom/server-id', { host: own() })).body).toBe(id);
    });

    it('should not be stopped, nor lose its record, when the secret is wrong', async () => {
      const record = readFileSync(pidFile, 'utf-8');
      const { pid, secret } = JSON.parse(record);
      await writeFile(pidFile, record.replace(secret, 'wrong'));
      await expect(serveStopCommand()).rejects.toThrow('process.exit(1)');
      expect(printed(errorSpy)).toContain(`PID ${pid}`);
      expect(printed(errorSpy)).toContain(String(port));
      expect((await send('GET', '/', { host: own() })).status).toBe(200);
      await writeFile(pidFile, record);
    });
  });

  it.each([
    ['0.0.0.0', { OMCUSTOM_WEB_HOST: '0.0.0.0' }],
    ['no host', {}],
  ])('should listen on the loopback address only when it is started by hand with %s', async (_, variables) => {
    await createBuild();
    const child = Bun.spawn(['node', join(root, 'packages/serve/build/index.js')], {
      env: { PATH: process.env.PATH ?? '', OMCUSTOM_WEB_PORT: String(port), ...variables },
      stdout: 'pipe',
      stderr: 'ignore',
    });
    try {
      const { value } = await child.stdout.getReader().read();
      expect(new TextDecoder().decode(value)).toContain(`Listening on http://127.0.0.1:${port}`);
    } finally {
      child.kill('SIGKILL');
      await child.exited;
    }
  });

  it.each([
    ['LISTEN_FDS', { LISTEN_FDS: '1' }],
    ['LISTEN_PID', { LISTEN_PID: '1' }],
    ['a socket file', { OMCUSTOM_WEB_SOCKET_PATH: '/nowhere/socket' }],
  ])('should refuse a socket that it did not open itself: %s', async (_, variables) => {
    await createBuild();
    const child = Bun.spawn(['node', join(root, 'packages/serve/build/index.js')], {
      env: { PATH: process.env.PATH ?? '', OMCUSTOM_WEB_PORT: String(port), ...variables },
      stdout: 'ignore',
      stderr: 'pipe',
    });
    expect(await child.exited).not.toBe(0);
    expect(await new Response(child.stderr).text()).toContain(
      `${Object.keys(variables)[0]} is set`
    );
  });

  it('should report a server that ends at once, with its last output and without a record', async () => {
    await createBuild("console.log('booting');\nthrow new Error('no {{luck}} today');\n");

    await expect(start()).rejects.toThrow('process.exit(1)');
    expect(printed(logSpy)).toBe('');
    expect(printed(errorSpy)).toContain('Error: no {{luck}} today');
    expect(printed(errorSpy)).toContain(join(home, '.omcustom-serve.log'));
    expect(existsSync(pidFile)).toBe(false);
  });

  it('should not take a program that grabs the port during the start for the server', async () => {
    // The server's process lets another program take the port, then fails like a real one.
    await createBuild(`
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
const env = (name) => process.env['OMCUSTOM_WEB_' + name];
const script = "require('node:http').createServer((_, r) => r.end('hello')).listen(" + env('PORT') +
  ", '127.0.0.1', () => process.send('up')); setTimeout(() => process.exit(), 1500)";
spawn('node', ['-e', script], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }).once('message', () =>
  setTimeout(() => createServer().listen(env('PORT'), env('HOST')), 300));
`);

    await expect(start()).rejects.toThrow('process.exit(1)');
    expect(printed(logSpy)).toBe('');
    expect(printed(errorSpy)).toContain('EADDRINUSE');
    expect(existsSync(pidFile)).toBe(false);
  });

  it('should start on OMCUSTOM_PORT without --port, and let --port win', async () => {
    await createBuild();
    process.env.OMCUSTOM_PORT = String(port);
    await serveCommand({ _projectRoot: root });
    expect(printed(logSpy)).toBe(
      i18n.t('cli.web.start.started', { url: `http://127.0.0.1:${port}` })
    );
    await serveStopCommand();

    process.env.OMCUSTOM_PORT = 'nonsense';
    logSpy.mockClear();
    await start();
    expect(printed(logSpy)).toBe(
      i18n.t('cli.web.start.started', { url: `http://127.0.0.1:${port}` })
    );
    await serveStopCommand();
  });

  it('should kill a server that ignores the end when it never answers', async () => {
    // Listens, but gives no answer, and ignores SIGTERM. The wait is cut short.
    const readySpy = spyOn(serveClient, 'waitUntilServing').mockImplementation(async (child) => {
      while (!(await serveClient.isPortInUse(port))) await Bun.sleep(20);
      spawned = child.pid ?? 0;
      return 'timeout';
    });
    let spawned = 0;
    try {
      await createBuild(`
import { createServer } from 'node:net';
process.on('SIGTERM', () => {});
createServer(() => {}).listen(process.env.OMCUSTOM_WEB_PORT, '127.0.0.1');
`);
      await expect(start()).rejects.toThrow('process.exit(1)');
    } finally {
      readySpy.mockRestore();
    }
    expect(spawned).toBeGreaterThan(0);
    expect(() => process.kill(spawned, 0)).toThrow();
    expect(existsSync(pidFile)).toBe(false);
  }, 15_000);

  it('should end with 1 in the foreground after a signal that is no request to stop', async () => {
    await createBuild("process.kill(process.pid, 'SIGKILL');\n");
    await expect(start(true)).rejects.toThrow('process.exit(1)');
    await createBuild("process.kill(process.pid, 'SIGTERM');\n");
    await start(true);
  });

  it('should make an existing log private', async () => {
    const log = join(home, '.omcustom-serve.log');
    await writeFile(log, 'old', { mode: 0o644 });
    await createBuild('process.exit(1);\n');
    await expect(start()).rejects.toThrow('process.exit(1)');
    expect((await stat(log)).mode & 0o777).toBe(0o600);
  });

  it('should fail in the foreground too when the server fails', async () => {
    await createBuild('process.exit(3);\n');

    await expect(start(true)).rejects.toThrow('process.exit(1)');
    expect(printed(errorSpy)).toBe(i18n.t('cli.web.start.failed'));
  });

  it.each([
    ['127.0.0.1', false],
    ['::1', false],
    ['127.0.0.1', true],
  ])('should name a port that is in use on %s (foreground: %p) and start nothing', async (host, foreground) => {
    await createBuild();
    const holder = createServer();
    try {
      port = await listen(holder, 0, host);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      const noIpv6 = host === '::1' && (code === 'EADDRNOTAVAIL' || code === 'EAFNOSUPPORT');
      if (!noIpv6) throw error;
      return;
    }
    try {
      await expect(start(foreground)).rejects.toThrow('process.exit(1)');
    } finally {
      await new Promise((done) => holder.close(done));
    }
    expect(printed(logSpy)).toBe('');
    expect(printed(errorSpy)).toBe(i18n.t('cli.web.start.portInUse', { port }));
    expect(existsSync(pidFile)).toBe(false);
  });
});
