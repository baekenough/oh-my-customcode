/**
 * Unit tests for serve-client.ts, the server log of serve.ts, and open-browser.ts
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as childProcess from 'node:child_process';
import { type ChildProcess, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import * as fsp from 'node:fs/promises';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import * as http from 'node:http';
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openBrowser } from '../../../src/cli/open-browser.js';
import { createServerLog, readLogTail } from '../../../src/cli/serve.js';
import {
  isPortInUse,
  probeServer,
  requestStop,
  SERVER_ID_PATH,
  waitUntilServing,
} from '../../../src/cli/serve-client.js';

let dir: string;
let child: ChildProcess | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'omcustom-serve-client-'));
});

afterEach(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await once(child, 'exit');
  }
  child = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

function node(script: string): ChildProcess {
  child = spawn('node', ['-e', script], { stdio: 'ignore' });
  return child;
}

describe('waitUntilServing', () => {
  it('should wait for a server that needs a while', async () => {
    const port = await freePort();
    const server = `require('node:http').createServer((q, r) => r.end(q.url === '${SERVER_ID_PATH}' ? 'id-1' : '')).listen(${port}, '127.0.0.1')`;
    expect(await isPortInUse(port)).toBe(false);
    expect(await waitUntilServing(node(`setTimeout(() => ${server}, 300)`), port, 'id-1')).toBe(
      'serving'
    );
    expect(await isPortInUse(port)).toBe(true);
  });

  it('should notice a process that ends, by itself or by a signal', async () => {
    const port = await freePort();
    expect(await waitUntilServing(node('process.exit(0)'), port, 'id-1')).toBe('exited');
    expect(await waitUntilServing(node("process.kill(process.pid, 'SIGKILL')"), port, 'id-1')).toBe(
      'exited'
    );
  });

  it('should give up on a process that never listens', async () => {
    const port = await freePort();
    expect(await waitUntilServing(node('setInterval(() => {}, 1000)'), port, 'id-1', 200)).toBe(
      'timeout'
    );
  });
});

describe('probeServer', () => {
  const full = (status: number, body: string) => (_: unknown, response: ServerResponse) => {
    response.writeHead(status);
    response.end(body);
  };

  /** Run `fn` beside an HTTP server on a free port. */
  async function beside(
    answer: (request: IncomingMessage, response: ServerResponse) => void,
    fn: (port: number) => Promise<void>
  ): Promise<void> {
    const other = createHttpServer(answer);
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
    try {
      await fn((other.address() as { port: number }).port);
    } finally {
      other.closeAllConnections();
      await new Promise((done) => other.close(done));
    }
  }

  it.each([
    ['the ID', full(200, 'id-1'), 'ours'],
    ['another ID', full(200, 'id-2'), 'other'],
    ['the ID with a server error', full(503, 'id-1'), 'unknown'],
    ['a server error', full(500, 'oops'), 'unknown'],
    ['no such page', full(404, 'Not Found'), 'other'],
    ['a page', full(200, 'hello'), 'other'],
  ] as const)('should judge an answer with %s as %s', async (_, answer, expected) => {
    await beside(answer, async (port) => {
      expect(await probeServer(port, 'id-1')).toBe(expected);
    });
  });

  it('should not take the ID in an answer that breaks off', async () => {
    const answer = (_: unknown, response: ServerResponse): void => {
      response.writeHead(200, { 'content-length': '100' });
      response.write('id-1');
      setTimeout(() => response.destroy(), 20);
    };
    await beside(answer, async (port) => {
      expect(await probeServer(port, 'id-1')).toBe('unknown');
    });
  });

  it('should bound the whole answer, also one that keeps coming in small pieces', async () => {
    const answer = (_: unknown, response: ServerResponse): void => {
      const timer = setInterval(() => response.write('id-1'), 100);
      response.once('close', () => clearInterval(timer));
    };
    await beside(answer, async (port) => {
      const started = Date.now();
      expect(await probeServer(port, 'id-1')).toBe('unknown');
      expect(Date.now() - started).toBeLessThan(4_000);
    });
  });

  it('should tell a program that is no web server, and a closed port', async () => {
    const mute = createServer((socket) => socket.once('data', () => socket.destroy()));
    await new Promise<void>((done) => mute.listen(0, '127.0.0.1', done));
    const { port } = mute.address() as { port: number };
    expect(await probeServer(port, 'id-1')).toBe('unknown');
    await new Promise((done) => mute.close(done));
    expect(await probeServer(port, 'id-1')).toBe('closed');
  });

  /** Runs `fn` while every request fails with `code`; returns the options of the requests. */
  async function withFailingRequests(code: string, fn: () => Promise<void>) {
    const requestSpy = spyOn(http, 'request').mockImplementation((() => {
      const outgoing = Object.assign(new EventEmitter(), { end: () => {} });
      const error = Object.assign(new Error(code), { code });
      setTimeout(() => outgoing.emit('error', error), 1);
      return outgoing;
    }) as unknown as typeof http.request);
    try {
      await fn();
      return requestSpy.mock.calls.map(([options]) => options as unknown as http.RequestOptions);
    } finally {
      requestSpy.mockRestore();
    }
  }

  it.each([
    ['ECONNREFUSED', 'closed'],
    ['EMFILE', 'unknown'],
    ['ECONNRESET', 'unknown'],
    ['EPERM', 'unknown'],
  ])('should take only a refused connection for a closed port: %s (RB-02)', async (code, expected) => {
    await withFailingRequests(code, async () => {
      expect(await probeServer(4321, 'id-1')).toBe(expected as never);
      expect(await requestStop(4321, 'secret-1')).toBe(false);
    });
  });

  it.each([
    [80, 'http://127.0.0.1'],
    [4321, 'http://127.0.0.1:4321'],
  ])('should send the origin of port %d as SvelteKit computes it (RB-05)', async (port, origin) => {
    const [options] = await withFailingRequests('ECONNREFUSED', async () => {
      await requestStop(port, 'secret-1');
    });
    expect(options.headers).toMatchObject({ origin });
  });

  it('should send the secret in a header, and count only 202 as accepted', async () => {
    const seen: unknown[] = [];
    let status = 202;
    const answer = (request: IncomingMessage, response: ServerResponse): void => {
      seen.push([request.method, request.url, request.headers['x-omcustom-secret']]);
      response.writeHead(status);
      response.end();
    };
    await beside(answer, async (port) => {
      expect(await requestStop(port, 'secret-1')).toBe(true);
      status = 200;
      expect(await requestStop(port, 'secret-1')).toBe(false);
    });
    expect(seen[0]).toEqual(['POST', '/_omcustom/stop', 'secret-1']);
  });

  it('should not accept an answer after the time limit (A-10)', async () => {
    const late = (_: unknown, response: ServerResponse): void => {
      setTimeout(() => response.end('id-1'), 400);
    };
    await beside(late, async (port) => {
      const idle = node('setInterval(() => {}, 1000)');
      const started = Date.now();
      expect(await waitUntilServing(idle, port, 'id-1', 200)).toBe('timeout');
      expect(Date.now() - started).toBeLessThan(390);
    });
  });

  it('should not accept the right answer either when the time is over by then (A-10)', async () => {
    const realNow = Date.now;
    let answered = false;
    const clock = spyOn(Date, 'now').mockImplementation(() => realNow() + (answered ? 60_000 : 0));
    const answer = (_: unknown, response: ServerResponse): void => {
      answered = true;
      response.end('id-1');
    };
    try {
      await beside(answer, async (port) => {
        const idle = node('setInterval(() => {}, 1000)');
        expect(await waitUntilServing(idle, port, 'id-1', 30_000)).toBe('timeout');
      });
    } finally {
      clock.mockRestore();
    }
  });

  it('should not take another program on the port for the child', async () => {
    await beside(full(200, 'hello'), async (port) => {
      expect(await isPortInUse(port)).toBe(true);
      const idle = node('setInterval(() => {}, 1000)');
      expect(await waitUntilServing(idle, port, 'id-1', 200)).toBe('timeout');
    });
  });
});

describe('server log', () => {
  it('should start empty and be readable by the user only', async () => {
    const path = join(dir, 'log');
    await (await createServerLog(path))?.close();
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    await writeFile(path, 'old');
    await (await createServerLog(path))?.close();
    expect(await readFile(path, 'utf-8')).toBe('');
  });

  it('should be optional', async () => {
    expect(await createServerLog(join(dir, 'missing', 'log'))).toBeNull();
    expect(await readLogTail(join(dir, 'missing', 'log'))).toBe('');
  });

  it('should be optional when neither its mode can be set nor the file be closed', async () => {
    const realOpen = fsp.open;
    const openSpy = spyOn(fsp, 'open').mockImplementation(async (...args) => {
      const handle = await realOpen(...args);
      const close = handle.close.bind(handle);
      handle.chmod = async () => {
        throw new Error('no modes here');
      };
      handle.close = async () => {
        await close();
        throw new Error('close failed');
      };
      return handle;
    });
    try {
      expect(await createServerLog(join(dir, 'log'))).toBeNull();
    } finally {
      openSpy.mockRestore();
    }
  });

  it('should give the last twenty lines', async () => {
    const path = join(dir, 'log');
    await writeFile(path, `${Array.from({ length: 22 }, (_, i) => `line ${i}`).join('\n')}\n`);
    expect((await readLogTail(path)).split('\n')).toEqual(
      Array.from({ length: 20 }, (_, i) => `line ${i + 2}`)
    );
  });
});

describe('openBrowser', () => {
  const URL_TO_OPEN = 'http://127.0.0.1:4321';

  /** Opens the URL on `platform`; `child` stands in for the opener, so nothing is started. */
  async function open(
    platform: NodeJS.Platform,
    behave: (child: EventEmitter) => void
  ): Promise<{ opened: boolean; command: unknown[] }> {
    const real = process.platform;
    const spawnSpy = spyOn(childProcess, 'spawn').mockImplementation((() => {
      const opener = Object.assign(new EventEmitter(), { unref: () => {} });
      setTimeout(() => behave(opener), 1);
      return opener;
    }) as unknown as typeof childProcess.spawn);
    Object.defineProperty(process, 'platform', { value: platform });
    try {
      const opened = await openBrowser(URL_TO_OPEN);
      return { opened, command: (spawnSpy.mock.calls[0] as unknown[]).slice(0, 2) };
    } finally {
      Object.defineProperty(process, 'platform', { value: real });
      spawnSpy.mockRestore();
    }
  }

  it.each([
    ['darwin', 'open', [URL_TO_OPEN]],
    ['linux', 'xdg-open', [URL_TO_OPEN]],
    ['win32', 'cmd', ['/c', 'start', '', URL_TO_OPEN]],
  ] as const)('should pass the URL to the opener of %s', async (platform, command, args) => {
    expect(await open(platform, (child) => child.emit('exit', 0))).toEqual({
      opened: true,
      command: [command, [...args]],
    });
  });

  it.each([
    ['fails', (child: EventEmitter) => child.emit('exit', 1), false],
    ['is missing', (child: EventEmitter) => child.emit('error', new Error('ENOENT')), false],
    ['stays', () => {}, true], // and is not waited for
  ])('should report an opener that %s', async (_, behave, opened) => {
    expect((await open(process.platform, behave)).opened).toBe(opened);
  });
});
