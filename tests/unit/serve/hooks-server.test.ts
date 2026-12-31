/**
 * serve: hooks.server.ts and the CLI agree on names. What the hook does is tested with the real
 * adapter in tests/unit/cli/serve-start.test.ts (#2148).
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { type HandleEvent, handle, init } from '../../../packages/serve/src/hooks.server';
import { SERVER_ENV_PREFIX, serverEnv } from '../../../src/cli/serve.js';
import {
  SERVER_ID_PATH,
  SERVER_ID_VARIABLE,
  SERVER_SECRET_HEADER,
  SERVER_SECRET_VARIABLE,
  SERVER_STOP_PATH,
} from '../../../src/cli/serve-client.js';

const HOST = `${SERVER_ENV_PREFIX}HOST`;

describe('serve hooks.server', () => {
  let saved: NodeJS.ProcessEnv;

  beforeEach(() => {
    saved = { ...process.env };
  });

  afterEach(() => {
    for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
    Object.assign(process.env, saved);
  });

  function answer(path: string, options: RequestInit = {}, localPort?: number): Response {
    const url = new URL(path, 'http://127.0.0.1:4321');
    const headers = { host: '127.0.0.1:4321', ...(options.headers as Record<string, string>) };
    const event: HandleEvent = {
      url,
      request: new Request(url.href, { ...options, headers }),
      platform: { req: { socket: { localPort } } },
    };
    return handle({ event, resolve: () => new Response('page') }) as Response;
  }

  it('listens on the loopback address, whatever the variable says', () => {
    process.env[HOST] = '0.0.0.0';
    init();
    expect(process.env[HOST]).toBe(serverEnv('/project', 4321)[HOST] as string);
    expect(process.env[HOST]).toBe('127.0.0.1');
  });

  it('knows the ID and the secret of the CLI, and hides them from later programs', async () => {
    Object.assign(process.env, { [SERVER_ID_VARIABLE]: 'id-1', [SERVER_SECRET_VARIABLE]: 's-1' });
    init();
    expect(process.env[SERVER_ID_VARIABLE]).toBeUndefined();
    expect(process.env[SERVER_SECRET_VARIABLE]).toBeUndefined();
    expect(await answer(SERVER_ID_PATH).text()).toBe('id-1');
    const headers = { [SERVER_SECRET_HEADER]: 'wrong' };
    expect(answer(SERVER_STOP_PATH, { method: 'POST', headers }).status).toBe(403);
  });

  it('has neither path when it was not started by the CLI', async () => {
    init();
    expect(await answer(SERVER_ID_PATH).text()).toBe('page');
    expect(await answer(SERVER_STOP_PATH, { method: 'POST' }).text()).toBe('page');
  });

  it('checks the name in vite dev too, where the port is not known', () => {
    expect(answer('/').status).toBe(200);
    expect(answer('/', { headers: { host: '192.168.0.2:4321' } }).status).toBe(403);
    expect(answer('/', { headers: { host: '' } }).status).toBe(403);
  });

  it('asks for the own port when it is known', () => {
    expect(answer('/', {}, 4321).status).toBe(200);
    expect(answer('/', {}, 4322).status).toBe(403);
  });
});
