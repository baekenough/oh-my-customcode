/**
 * Stops a child process right before its file operation number `n`, or lets that operation fail. A run
 * for every `n` shows what a command leaves behind wherever it is interrupted: a kill before
 * operation n+1 is the kill after operation n.
 *
 * The file has two sides. A test calls {@link runWithPlan} or {@link atEveryFileOp}; they start the
 * child with this same file as a preload, which counts the calls of `node:fs/promises`. Only calls
 * that change something count, in the order in which the process makes them. A kill in the middle
 * of a call is not covered.
 */

import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const COUNTED = [
  'rename',
  'link',
  'unlink',
  'rmdir',
  'rm',
  'mkdir',
  'writeFile',
  'copyFile',
  'symlink',
  'chmod',
] as const;

const PLAN_VARIABLE = 'OMCUSTOM_TEST_KILL_AT';

export interface FileOpPlan {
  /** The number of the operation, from 1; none is stopped without it */
  at?: number;
  /** Let the operation fail with this error code instead of killing the process */
  error?: string;
  /** Count only the operations that name a path below this folder */
  below?: string;
  /** A file that gets one line for each counted operation */
  log?: string;
}

export interface ChildResult {
  /** Ended by its own SIGKILL, so operation `at` exists */
  killed: boolean;
  exitCode: number | null;
  output: string;
}

/** Runs `argv` (a script and its arguments) with bun under `plan`. */
export async function runWithPlan(
  argv: readonly string[],
  plan: FileOpPlan,
  { cwd, env = {} }: { cwd?: string; env?: Record<string, string | undefined> } = {}
): Promise<ChildResult> {
  const child = Bun.spawn([process.execPath, '--preload', import.meta.path, ...argv], {
    cwd,
    env: { ...process.env, ...env, [PLAN_VARIABLE]: JSON.stringify(plan) },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return {
    killed: child.signalCode === 'SIGKILL',
    exitCode: child.exitCode,
    output: stdout + stderr,
  };
}

/** How many children run at the same time. */
const AT_ONCE = 4;

/**
 * Calls `run` with n = 1, 2, 3, … until one run says that it had fewer than n operations (false).
 * Returns the number of operations. Every `run` has to work in a folder of its own.
 */
export async function atEveryFileOp(run: (n: number) => Promise<boolean>): Promise<number> {
  for (let first = 1; ; first += AT_ONCE) {
    const batch = Array.from({ length: AT_ONCE }, (_, index) => run(first + index));
    const reached = await Promise.all(batch);
    const end = reached.indexOf(false);
    if (end !== -1) return first + end - 1;
  }
}

/** What happens in place of operation `at`. */
async function stopHere(operation: string, error: string | undefined): Promise<never> {
  if (error !== undefined) {
    throw Object.assign(new Error(`${error}: planned, ${operation}`), { code: error });
  }
  process.kill(process.pid, 'SIGKILL');
  return new Promise<never>(() => {});
}

function installPlan({ at, error, below, log }: FileOpPlan): void {
  const fsp = createRequire(import.meta.url)('node:fs/promises');
  let count = 0;
  const isCounted = (args: readonly unknown[]): boolean =>
    below === undefined ||
    args.slice(0, 2).some((arg) => typeof arg === 'string' && arg.startsWith(below));
  for (const name of COUNTED) {
    const original = fsp[name];
    fsp[name] = async (...args: unknown[]) => {
      if (!isCounted(args)) return original(...args);
      count++;
      const operation = `${name} '${args[0]}'`;
      if (log !== undefined) appendFileSync(log, `${count} ${operation}\n`);
      return count === at ? stopHere(operation, error) : original(...args);
    };
  }
}

const plan = process.env[PLAN_VARIABLE];
if (plan !== undefined) installPlan(JSON.parse(plan));
