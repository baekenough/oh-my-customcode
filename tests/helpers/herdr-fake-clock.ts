/**
 * Shared test helper: a fake clock for hc-launch.sh and hc-watch.sh (#2156).
 *
 * Both look again and again until a number of seconds has passed, measured with bash's SECONDS and a
 * `sleep` between two looks. Here SECONDS moves on only with `sleep`, which returns at once. So the
 * number of looks follows from the limit alone, however slow a look is, and nothing waits for the
 * limit. bash reads the file named by BASH_ENV before it runs a script; after `unset`, SECONDS is an
 * ordinary variable (bash manual). `date` and the limits of other programs keep the real time.
 *
 * Not a test file (no `.test.ts` suffix), so `bun test` does not collect it.
 */
import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The log of the hc stub in a lab: each of its calls is a line that starts with the subcommand. */
const callsFile = (dir: string) => join(dir, 'calls.log');

// Each sleep goes into that log as well: so a test sees what was asked between two sleeps.
const clock = (log: string) =>
  `unset SECONDS; SECONDS=0; sleep() { SECONDS=$((SECONDS + $1)); echo "sleep $1" >> '${log}'; }\n`;

/** Writes the clock into `dir`; the returned variables switch it on for a script started with them. */
export function fakeClock(dir: string): { BASH_ENV: string } {
  const file = join(dir, 'fake-clock.sh');
  writeFileSync(file, clock(callsFile(dir)));
  return { BASH_ENV: file };
}

/**
 * For a limit of 3 s in the lab `dir` whose answers never end the wait: four looks with 1 s between
 * them. Each later look asks `hc get` exactly once. The first may ask up to three times: to see
 * whether the task has arrived, for the look itself, and right before the key.
 */
export function expectFourLooks(dir: string): void {
  const calls = readFileSync(callsFile(dir), 'utf8').match(/^(get|sleep \d+)\b/gm) ?? [];
  expect(calls.join(', ')).toMatch(/^(get, ){1,3}sleep 1, get, sleep 1, get, sleep 1, get$/);
}
