/**
 * Notes who holds the lock of a project whenever its files are read or changed. A test calls
 * {@link watchLocks} for code in its own process, or gives {@link watchedChild} a script, which runs
 * with this same file as a preload.
 */

import { appendFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join, relative } from 'node:path';
import { envWithoutGit } from './git-env.js';

const READS = ['readFile', 'readdir'];
const CHANGES = [
  ...['rename', 'link', 'unlink', 'rmdir', 'rm', 'mkdir', 'writeFile', 'copyFile'],
  ...['symlink', 'chmod', 'utimes'],
];
const LOCK = '.omcustom-lock';
const VARIABLE = 'OMCUSTOM_TEST_WATCH_LOCKS';

export interface Access {
  kind: 'read' | 'change';
  /** The function and the path in the project */
  what: string;
  project: string;
  /** The run that holds the lock at that moment, null for none */
  run: string | null;
}

type AnyCall = (...args: unknown[]) => Promise<unknown>;

function holderOf(project: string): string | null {
  try {
    return JSON.parse(readFileSync(join(project, LOCK), 'utf-8')).runId;
  } catch {
    return null;
  }
}

/** `original` that notes each access below one of the `projects` first */
const watched =
  (name: string, original: AnyCall, projects: readonly string[], note: (at: Access) => void) =>
  (...args: unknown[]): Promise<unknown> => {
    const paths = args.slice(0, 2).filter((arg): arg is string => typeof arg === 'string');
    const kind = READS.includes(name) ? 'read' : 'change';
    for (const path of paths.filter((at) => !basename(at).startsWith(LOCK))) {
      for (const project of projects.filter((folder) => path.startsWith(`${folder}/`))) {
        const what = `${name} ${relative(project, path)}`;
        note({ kind, what, project, run: holderOf(project) });
      }
    }
    return original(...args);
  };

/** What `run` reads and changes below `projects`. */
export async function watchLocks(
  projects: readonly string[],
  run: () => Promise<unknown>
): Promise<Access[]> {
  const found: Access[] = [];
  // Not at the top: in a child, an import would fix the functions before they are replaced
  const { spyOn } = await import('bun:test');
  const fsp = await import('node:fs/promises');
  const spies = [...READS, ...CHANGES].map((name) => {
    const original = Reflect.get(fsp, name) as AnyCall;
    const note = (access: Access) => found.push(access);
    const replacement = watched(name, original, projects, note) as never;
    return spyOn(fsp, name as 'rm').mockImplementation(replacement);
  });
  try {
    await run();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return found;
}

/** The same for the script `argv`, which works in `project`. */
export function watchedChild(argv: readonly string[], project: string, log: string): Access[] {
  const child = Bun.spawnSync([process.execPath, '--preload', import.meta.path, ...argv], {
    cwd: project,
    env: { ...envWithoutGit({ pinConfig: true }), [VARIABLE]: JSON.stringify({ project, log }) },
  });
  if (child.exitCode !== 0) throw new Error(child.stderr.toString());
  const lines = readFileSync(log, 'utf-8').trim().split('\n');
  return lines.map((line) => JSON.parse(line));
}

const plan = process.env[VARIABLE];
if (plan !== undefined) {
  const { project, log } = JSON.parse(plan);
  const fsp = createRequire(import.meta.url)('node:fs/promises');
  for (const name of [...READS, ...CHANGES]) {
    fsp[name] = watched(name, fsp[name], [project], (access) =>
      appendFileSync(log, `${JSON.stringify(access)}\n`)
    );
  }
}
