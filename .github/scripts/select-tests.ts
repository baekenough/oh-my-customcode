/**
 * Prints the test files of one CI test job as `./path`, each followed by a NUL byte:
 *
 *   bun .github/scripts/select-tests.ts coverage|plain|all
 *
 * `plain` is the list in .github/tests-without-coverage.txt, `coverage` is every other tracked test
 * file, `all` is both. There is no second list, so no test file can be in neither job.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const LIST = '.github/tests-without-coverage.txt';

const MODES = ['coverage', 'plain', 'all'] as const;
type Mode = (typeof MODES)[number];

/** The names that `bun test` collects */
const TEST_FILE = /[._](?:test|spec)\.[cm]?[jt]sx?$/;

export const testFilesIn = (paths: string[]): string[] =>
  paths.filter((path) => TEST_FILE.test(path));

export const parseList = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));

export function selectTests(all: string[], listed: string[], mode: string): string[] {
  if (!MODES.includes(mode as Mode)) throw new Error(`Unknown mode: ${mode || '(none)'}`);
  const existing = new Set(all);
  const plain = new Set<string>();
  for (const path of listed) {
    if (!existing.has(path)) throw new Error(`${LIST}: not a tracked test file: ${path}`);
    if (plain.has(path)) throw new Error(`${LIST}: listed twice: ${path}`);
    plain.add(path);
  }
  const covered = all.filter((path) => !plain.has(path));
  if (plain.size === 0) throw new Error(`${LIST}: no test file is listed`);
  if (covered.length === 0) throw new Error(`${LIST}: no test file is left for the coverage job`);
  if (mode === 'all') return all;
  return mode === 'plain' ? [...plain] : covered;
}

if (import.meta.main) {
  const root = join(import.meta.dir, '../..');
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' });
  const listed = parseList(readFileSync(join(root, LIST), 'utf8'));
  try {
    const selected = selectTests(testFilesIn(tracked.split('\0')), listed, process.argv[2] ?? '');
    // With `./`, bun takes the argument as a path and not as a part of a name. NUL, because a path
    // may hold a newline.
    process.stdout.write(selected.map((path) => `./${path}\0`).join(''));
  } catch (error) {
    console.error(`::error::${(error as Error).message}`);
    process.exit(1);
  }
}
