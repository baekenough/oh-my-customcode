/**
 * Talks to a Web UI server over the loopback address: is it ours, and please stop.
 *
 * A module of its own so that tests of serve.ts can stand in for it: their servers are stubs that
 * never listen. The other side is packages/serve/src/hooks.server.ts.
 */

import type { ChildProcess } from 'node:child_process';
import { request } from 'node:http';
import { createConnection } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

/** The only address the server listens on. */
export const SERVER_ADDRESS = '127.0.0.1';

/**
 * The address to show and to open. Not `localhost`: a browser may try ::1 first, where another
 * program can have the same port.
 */
export function serverUrl(port: number): string {
  return `http://${SERVER_ADDRESS}:${port}`;
}

/** A port counts as free only when it is free on both: a user may still type `localhost`. */
const LOOPBACK_ADDRESSES = [SERVER_ADDRESS, '::1'];

/** A loopback connection is accepted or refused at once; this only bounds a dropped one. */
const CONNECT_TIMEOUT_MS = 1_000;

/** For a whole answer, from the connection to the last byte. */
const ANSWER_TIMEOUT_MS = 2_000;

const POLL_INTERVAL_MS = 50;

/** How long a start waits for its server. A start normally takes about a second. */
export const LISTEN_TIMEOUT_MS = 20_000;

/**
 * What a start passes to its server: a public ID, and the secret that allows to stop it. Not with
 * the server's own prefix, whose names are fixed.
 */
export const SERVER_ID_VARIABLE = 'OMCUSTOM_SERVER_ID';
export const SERVER_SECRET_VARIABLE = 'OMCUSTOM_SERVER_SECRET';

/** GET returns the ID. */
export const SERVER_ID_PATH = '/_omcustom/server-id';
/** POST with the secret ends the server. */
export const SERVER_STOP_PATH = '/_omcustom/stop';
export const SERVER_SECRET_HEADER = 'x-omcustom-secret';

/** Whether something accepts connections at `host:port`. */
function accepts(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ host, port });
    const finish = (accepted: boolean): void => {
      socket.destroy();
      resolve(accepted);
    };
    socket.setTimeout(CONNECT_TIMEOUT_MS);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

interface AskOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
}

/** Whether a program on this machine already accepts connections on `port`. */
export async function isPortInUse(port: number): Promise<boolean> {
  const results = await Promise.all(LOOPBACK_ADDRESSES.map((host) => accepts(host, port)));
  return results.includes(true);
}

/**
 * One request to the server's port, bounded as a whole.
 *
 * @returns the complete answer; `refused` when nothing listens there; `null` when it stays unknown,
 *   for example no answer in time, or this process cannot open a connection
 */
function ask(
  port: number,
  method: 'GET' | 'POST',
  path: string,
  { headers = {}, timeoutMs = ANSWER_TIMEOUT_MS }: AskOptions = {}
): Promise<{ status: number; body: string } | 'refused' | null> {
  return new Promise((resolve) => {
    const outgoing = request({
      host: SERVER_ADDRESS,
      port,
      method,
      path,
      headers,
      agent: false,
      signal: AbortSignal.timeout(timeoutMs),
    });
    outgoing.once('error', ({ code }: NodeJS.ErrnoException) =>
      resolve(code === 'ECONNREFUSED' ? 'refused' : null)
    );
    outgoing.once('response', (response) => {
      let body = '';
      response.setEncoding('utf-8');
      response.on('data', (chunk: string) => {
        body += chunk;
      });
      response.once('end', () =>
        resolve(response.complete ? { status: response.statusCode ?? 0, body } : null)
      );
      response.once('error', () => resolve(null));
      response.once('close', () => resolve(null)); // after `end` this changes nothing
    });
    outgoing.end();
  });
}

/**
 * Who is on `port`:
 * - `ours`: the server with this ID
 * - `other`: a program that answers without the ID. Our server always gives its ID on that path, so
 *   a page or a 404 proves another one; a server error (5xx) proves nothing
 * - `closed`: the connection is refused, so nothing listens
 * - `unknown`: the check itself failed. The server may well be there
 */
export async function probeServer(
  port: number,
  id: string,
  timeoutMs: number = ANSWER_TIMEOUT_MS
): Promise<'ours' | 'other' | 'closed' | 'unknown'> {
  const answer = await ask(port, 'GET', SERVER_ID_PATH, { timeoutMs });
  if (answer === 'refused') {
    return 'closed';
  }
  if (answer === null || answer.status >= 500) {
    return 'unknown';
  }
  return answer.status === 200 && answer.body === id ? 'ours' : 'other';
}

/** Ask the server on `port` to end. `true` when it accepted the secret; it ends soon after. */
export async function requestStop(port: number, secret: string): Promise<boolean> {
  const { origin } = new URL(serverUrl(port)); // without the port when it is 80, as a browser does
  const answer = await ask(port, 'POST', SERVER_STOP_PATH, {
    headers: { [SERVER_SECRET_HEADER]: secret, origin }, // SvelteKit refuses a POST without origin
  });
  return answer !== null && answer !== 'refused' && answer.status === 202;
}

/**
 * Wait until the server `child` answers on `port` with its `id`. A program that took the port in
 * the meantime does not know the ID; the child then ends, or the time runs out.
 *
 * @returns `exited` when the child ended first, `timeout` when neither happened in time. An answer
 *   after `timeoutMs` does not count
 */
export async function waitUntilServing(
  child: ChildProcess,
  port: number,
  id: string,
  timeoutMs: number = LISTEN_TIMEOUT_MS
): Promise<'serving' | 'exited' | 'timeout'> {
  const ended = (): boolean => child.exitCode !== null || child.signalCode !== null;
  const deadline = Date.now() + timeoutMs;
  const left = (): number => deadline - Date.now();
  while (!ended()) {
    if (left() <= 0) {
      return 'timeout';
    }
    const answer = await probeServer(port, id, Math.min(left(), ANSWER_TIMEOUT_MS));
    if (answer === 'ours' && left() >= 0 && !ended()) {
      return 'serving';
    }
    await delay(Math.max(0, Math.min(left(), POLL_INTERVAL_MS)));
  }
  return 'exited';
}
