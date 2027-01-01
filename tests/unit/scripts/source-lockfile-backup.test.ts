/**
 * A rebuild of this repository's lockfile keeps the old file in `.omcustom-backup-<time>/`. The file
 * is in git, so the script removes that copy when git holds the same bytes, and only then.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { envWithoutGit } from '../../helpers/git-env.js';

const SCRIPT = join(import.meta.dir, '../../../scripts/sync-source-lockfile.ts');
const LOCKFILE = '.omcustom.lock.json';
const RULE = '.claude/rules/MUST-a.md';

let base: string;
let project: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-lock-copy-')));
  project = join(base, 'project');
  await mkdir(dirname(join(project, RULE)), { recursive: true });
  git('init', '--quiet');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function run(cmd: string[]): void {
  const env = { ...envWithoutGit({ pinConfig: true }), HOME: base };
  const child = Bun.spawnSync(cmd, { cwd: project, env });
  expect([child.stderr.toString(), child.exitCode]).toEqual([expect.any(String), 0]);
}

const git = (...args: string[]): void => run(['git', ...args]);

/** Change what the lockfile records, and rebuild it. */
async function rebuild(content: string): Promise<void> {
  await writeFile(join(project, RULE), `# ${content}\n`);
  run([process.execPath, SCRIPT]);
}

const lockfile = (): Promise<string> => readFile(join(project, LOCKFILE), 'utf-8');

const backups = async (): Promise<string[]> =>
  (await readdir(project)).filter((name) => name.startsWith('.omcustom-backup-'));

async function commitAll(): Promise<void> {
  git('add', '-A');
  git('commit', '--quiet', '-m', 'lockfile');
}

const IN_GIT: [string, () => Promise<void>][] = [
  ['HEAD and the index', commitAll],
  ['the index only', async () => git('add', LOCKFILE)],
  [
    'HEAD only',
    async () => {
      await commitAll();
      const committed = await lockfile();
      await writeFile(join(project, LOCKFILE), '{}');
      git('add', LOCKFILE);
      await writeFile(join(project, LOCKFILE), committed);
    },
  ],
];

describe('scripts/sync-source-lockfile.ts, the copy of the old lockfile', () => {
  it.each(IN_GIT)('is removed when %s holds its content', async (_where, record) => {
    await rebuild('one');
    await record();
    const old = await lockfile();

    await rebuild('two');

    expect(await lockfile()).not.toBe(old);
    expect(await backups()).toEqual([]);
  });

  it('stays when git does not hold its content', async () => {
    await rebuild('one');
    await commitAll();
    await writeFile(join(project, LOCKFILE), '{"mine": true}\n');

    await rebuild('two');

    const [folder, ...more] = await backups();
    expect(more).toEqual([]);
    const copy = join(project, folder ?? '', 'retired', 'omcustom.lock.json');
    expect(await readFile(copy, 'utf-8')).toBe('{"mine": true}\n');
  });
});
