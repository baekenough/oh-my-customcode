/**
 * Programs that are asked a question and may never answer. The call blocks this process, so no timer
 * of ours can end it: the limit has to hold by itself.
 */

import { execFileSync, execSync } from 'node:child_process';

/**
 * Ends a program that is too late. Node waits until the child is gone, and a program can ignore the
 * default SIGTERM. Only for programs that change nothing: an install needs the time to clean up.
 */
export const LATE_SIGNAL = 'SIGKILL';

/**
 * Run a program that only reads, and return its output; throws when it fails or needs longer than
 * `timeout` ms. Without a shell in between, which would be killed in place of the program. What the
 * program has started itself can live on, but nobody waits for it.
 */
export function askProgram(command: string, args: readonly string[], timeout: number): string {
  const options = {
    encoding: 'utf-8',
    stdio: 'pipe',
    timeout,
    killSignal: LATE_SIGNAL,
    // `brew outdated` would update Homebrew first
    env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: '1' },
  } as const;
  // On Windows, npm is a script that only a shell starts
  return process.platform === 'win32'
    ? execSync([command, ...args].join(' '), options)
    : execFileSync(command, args, options);
}
