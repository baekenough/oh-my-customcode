/**
 * Waiting for a condition, looking for processes and ending them. Tests signal a process only through
 * its own handle (`child.kill()`) or through `endRecorded` and `endGroup`, never by a number alone.
 *
 * Accepted: a process can end, and its number be given to a foreign one, in the moment between the look or
 * the end of a child and the signal. `waitFor` ends by a timer of this process only, so a condition that
 * blocks the process is not ended by it.
 */
import { spawnSync } from 'node:child_process';

/** Time between two looks at the condition. */
const STEP_MS = 20;
/** What a look may still take when the time is over, and what a program that looks may take. */
const LAST_LOOK_MS = 1_000;
const PROGRAM_MS = 10_000;

/**
 * Waits until `condition` holds. Use it instead of a fixed sleep: it goes on as soon as the
 * condition holds, and the limit only ends a wait that would never end.
 *
 * @throws when the condition does not hold within `limitMs`, also when its promise never settles; the
 * message names `what`. An error of the condition itself is passed on at once.
 */
export async function waitFor(
  condition: () => boolean | Promise<boolean>,
  what: string,
  limitMs = 20_000
): Promise<void> {
  const deadline = Date.now() + limitMs;
  for (;;) {
    // Read the clock before the look, so that a pause in between still leaves one last look.
    const left = deadline - Date.now();
    const held = condition();
    if (held === true || (held !== false && (await within(held, left + LAST_LOOK_MS)))) return;
    if (left <= 0) throw new Error(`waited ${limitMs} ms for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, STEP_MS));
  }
}

/** The result of `look`, or false when there is none after `limitMs` */
async function within(look: Promise<boolean>, limitMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const over = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), Math.max(limitMs, LAST_LOOK_MS));
  });
  try {
    return await Promise.race([look, over]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The only way from a text to a process number. 0 and negative numbers mean whole groups to `kill`, and
 * `Number('')` is 0.
 *
 * @throws unless `text` is one whole number from 2 to 2147483647; the message names `what`
 */
export function readPid(text: string, what: string): number {
  const digits = text.trim();
  const pid = /^[0-9]+$/.test(digits) ? Number(digits) : 0;
  if (pid < 2 || pid > 2_147_483_647) {
    throw new Error(`no process number in ${what}: ${JSON.stringify(text)}`);
  }
  return pid;
}

/** The output of a program that looks for processes: 1 means that it found none, all else is an error. */
function look(program: string, args: string[]): string {
  const { status, stdout, stderr, error } = spawnSync(program, args, {
    encoding: 'utf8',
    env: process.env,
    timeout: PROGRAM_MS,
    killSignal: 'SIGKILL',
  });
  const found = (stdout ?? '').trim();
  if ((status === 0 && found !== '') || (status === 1 && stderr === '')) return found;
  // Not an empty answer: a test would take it for "all processes have ended"
  throw new Error(`${program} failed (${status}): ${error?.message ?? stderr}`);
}

/** The processes whose command line matches `pattern`, an extended regular expression */
export function processesLike(pattern: string): number[] {
  const lines = look('pgrep', ['-f', pattern]).split('\n').filter(Boolean);
  return lines.map((line) => readPid(line, 'the output of pgrep'));
}

/** What `ps` says about the process `pid`; empty when there is none */
export function psOf(pid: number, field: 'command' | 'stat'): string {
  const number = readPid(String(pid), 'the call of psOf');
  return look('ps', ['-ww', '-o', `${field}=`, '-p', String(number)]);
}

/** @returns whether the signal was delivered; false when there is nobody any more */
function send(target: number, signal: NodeJS.Signals): boolean {
  try {
    return process.kill(target, signal);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

/**
 * Ends what a failed test left: those of the recorded processes whose command line is one of `marks`, or
 * holds it as a whole argument. Another process can have the number of one that is gone, so a mark has to
 * be unique to the test: a path in its folder, or a `sleep` with the number of this process in its time.
 */
export function endRecorded(pids: number[], marks: string[]): void {
  for (const pid of pids) {
    const command = ` ${psOf(pid, 'command')} `;
    if (marks.some((mark) => mark.trim() !== '' && command.includes(` ${mark} `))) {
      send(pid, 'SIGKILL');
    }
  }
}

/**
 * Signals the whole group of a child that the test started with `detached: true`. Does nothing when the
 * child did not start, or when its group is gone.
 */
export function endGroup(
  child: { pid?: number | undefined },
  signal: NodeJS.Signals = 'SIGKILL'
): void {
  if (child.pid === undefined) return;
  const group = readPid(String(child.pid), 'the child');
  try {
    send(-group, signal);
  } catch (error) {
    // macOS answers EPERM for a group in which only ended processes are left
    const lives = look('ps', ['-A', '-o', 'pgid=,stat='])
      .split('\n')
      .some((line) => new RegExp(`^\\s*${group}\\s+[^Z\\s]`).test(line));
    if (lives) throw error;
  }
}
