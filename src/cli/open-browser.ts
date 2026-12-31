/**
 * Opens a URL in the default browser. A module of its own so that no test opens one.
 */

import { spawn } from 'node:child_process';

/** The command that opens `url` on this platform. */
function openerFor(url: string): [string, string[]] {
  switch (process.platform) {
    case 'darwin':
      return ['open', [url]];
    case 'win32':
      return ['cmd', ['/c', 'start', '', url]];
    default:
      return ['xdg-open', [url]];
  }
}

/** Some openers end at once, others only with the browser. After this time it counts as opened. */
const OPENER_EXIT_TIMEOUT_MS = 2_000;

/** @returns `false` when the opener could not be started, or failed at once */
export function openBrowser(url: string): Promise<boolean> {
  const [command, args] = openerFor(url);
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: 'ignore', detached: true });
    const timer = setTimeout(() => {
      child.unref();
      resolve(true);
    }, OPENER_EXIT_TIMEOUT_MS);
    const finish = (opened: boolean): void => {
      clearTimeout(timer);
      resolve(opened);
    };
    child.once('error', () => finish(false));
    child.once('exit', (code) => finish(code === 0));
  });
}
