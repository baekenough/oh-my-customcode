/** What the tests about replaced files share: the paths they edit, and where a text is afterwards. */

import { spyOn } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { resolveTemplatePath } from '../../src/utils/fs.js';
import { contentsBelow, LOCKFILE, put } from './loss-lab.js';

export const AGENT = '.claude/agents/lang-python-expert.md';
export const GUIDE = 'guides/agent-eval/README.md';
export const TESTS_CONFIG = 'tests/tsconfig.json';
export const SLOW_TEST_MS = 120_000;
export const asRoot = process.getuid?.() === 0;

export const text = (project: string, path: string): Promise<string> =>
  readFile(join(project, path), 'utf-8');
export const template = (path: string): Promise<string> =>
  readFile(resolveTemplatePath(path), 'utf-8');
export const edit = async (project: string, path: string, line: string): Promise<void> =>
  put(project, path, `${await text(project, path).catch(() => '')}\n# ${line}\n`);
export const holding = async (project: string, line: string): Promise<string[]> =>
  [...(await contentsBelow(project))].filter(([, c]) => c.includes(line)).map(([path]) => path);

export async function editLock(
  project: string,
  // biome-ignore lint/suspicious/noExplicitAny: a hand-edited JSON file
  change: (lock: any) => void
): Promise<void> {
  const lock = JSON.parse(await text(project, LOCKFILE));
  change(lock);
  await put(project, LOCKFILE, JSON.stringify(lock, null, 2));
}

/** Run with the clock stopped, so that every backup folder of the run asks for the same name. */
export async function withStoppedClock<T>(run: (stamp: string) => Promise<T>): Promise<T> {
  const now = '2026-01-02T03:04:05.678Z';
  const clock = spyOn(Date.prototype, 'toISOString').mockReturnValue(now);
  try {
    return await run(now.replace(/[:.]/g, '-'));
  } finally {
    clock.mockRestore();
  }
}
