/**
 * An `update` that is killed anywhere: nothing is lost, and the next one ends as a run that nobody
 * killed. The project is up to date, so that only the settings, the retired files, the entry document
 * and the records are written. The sweep at the end deletes some of the copies and gives the others
 * back their name; there every operation fails once, too.
 */

import { describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmod, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CHECKING } from '../../../src/core/backup-sweep.js';
import { envWithoutGit } from '../../helpers/git-env.js';
import { atEveryFileOp, type FileOpPlan, runWithPlan } from '../../helpers/kill-at.js';
import { contentsBelow, lab, put, useLossLab } from '../../helpers/loss-lab.js';

useLossLab();

const CHILD = join(import.meta.dir, '../../fixtures/update-child.ts');
const LOCAL = '.claude/settings.local.json';
const RTK_HOOK = '.claude/hooks/scripts/rtk-intercept.sh';
const MINE = {
  '.claude/skills/rtk-exec/SKILL.md': 'MY SKILL\n',
  '.claude/skills/rtk-exec/notes/CLAUDE.md': 'MY NOTES\n',
  [RTK_HOOK]: '# MY HOOK\n',
};

/** Everything but times: what is in the backup counts by its content, not by the folder's name. */
async function endState(project: string): Promise<string[]> {
  const found: string[] = [];
  for (const [path, content] of await contentsBelow(project)) {
    // The last file of a run; what is left of it goes with the next one that writes in this folder
    if (/^\.gitignore\.omcustom-.*\.tmp$/.test(path)) continue;
    if (path.includes('lock') && path.startsWith('.omcustom-lock')) found.push(`LOCK ${path}`);
    else if (!/^\.omcustom-backup-/.test(path)) {
      found.push(
        `${path} ${content.replace(/"(lastUpdated|generatedAt|updatedAt)": "[^"]*"/g, '')}`
      );
    }
  }
  return found.sort();
}

/** The files in the backup folders, without the name of the folder */
const copiesIn = async (project: string): Promise<string[]> =>
  [...(await contentsBelow(project)).keys()]
    .filter((path) => path.startsWith('.omcustom-backup-'))
    .map((path) => path.split('/').slice(1).join('/'));

describe('a kill at every file operation of update', () => {
  it('loses nothing, and the next update completes it', async () => {
    const start = await lab.project('installed');
    for (const [path, content] of Object.entries(MINE)) await put(start, path, content);
    const command = `bash ${RTK_HOOK}`;
    const own = { type: 'command', command: 'echo mine' };
    const hooks = { Stop: [{ hooks: [{ type: 'command', command }, own] }] };
    await put(start, LOCAL, JSON.stringify({ hooks, big: 'MY SETTINGS' }));
    // `init` ran outside of a repository, so the git section is another one now
    execFileSync('git', ['init', '-q', '-b', 'main'], {
      cwd: start,
      env: envWithoutGit({ pinConfig: true }),
    });
    const folder = dirname(start);
    const bin = join(folder, 'bin');
    await mkdir(bin);
    await writeFile(join(bin, 'codex'), '#!/bin/sh\necho 1.0.0\n');
    await chmod(join(bin, 'codex'), 0o755);
    const env = { PATH: `${bin}:${process.env.PATH}` };
    const texts = [...Object.values(MINE), 'MY SETTINGS'];

    const log = join(folder, 'operations.log');
    const run = async (name: string, at?: number, more: FileOpPlan = {}) => {
      const project = join(folder, name);
      await cp(start, project, { recursive: true });
      const argv = [CHILD, project, join(folder, `registry-${name}`)];
      const first = await runWithPlan(argv, { at, below: project, ...more }, { env });
      return { project, argv, first };
    };
    const whole = await run('whole', undefined, { log });
    expect(whole.first).toMatchObject({ killed: false, exitCode: 0 });
    const expected = await endState(whole.project);
    expect(expected.filter((line) => /^\S*rtk/.test(line))).toEqual([]);
    // What is left is what the user wrote; the old lockfile and document are not
    expect(await copiesIn(whole.project)).toEqual([
      'retired/claude/hooks/scripts/rtk-intercept.sh',
      'retired/claude/settings.local.json',
      'retired/claude/skills/rtk-exec/SKILL.md',
      'retired/claude/skills/rtk-exec/notes/CLAUDE.md.backup',
    ]);
    const operations = (await readFile(log, 'utf-8')).trim().split('\n');
    const firstOfSweep = operations.findIndex((line) => line.includes(CHECKING));
    expect(firstOfSweep).toBeGreaterThan(10);

    const count = await atEveryFileOp(async (n) => {
      const { project, argv, first } = await run(`kill-${n}`, n);
      if (!first.killed) return false;
      const all = [...(await contentsBelow(project)).values()].join('\n');
      for (const text of texts) expect([n, all.includes(text)]).toEqual([n, true]);

      const second = await runWithPlan(argv, {}, { env });
      expect([n, second.output, second.exitCode]).toEqual([n, expect.any(String), 0]);
      expect(await endState(project)).toEqual(expected);
      return true;
    });
    expect(count).toBe(operations.length);

    // The first operation takes a file away from its name, so it is the one before. Behind the sweep the
    // run only gives the project free
    const ofSweep = operations
      .slice(firstOfSweep - 1)
      .filter((line) => !line.includes('.omcustom-lock'))
      .map((line) => Number.parseInt(line, 10));
    // Two copies are deleted, and no folder is empty afterwards
    expect(ofSweep.length).toBeGreaterThan(2);
    await atEveryFileOp(async (n) => {
      const at = ofSweep[n - 1];
      if (at === undefined) return false;
      const { project, argv, first } = await run(`error-${at}`, at, { error: 'EACCES' });
      expect([at, first.output, first.exitCode]).toEqual([at, expect.any(String), 0]);
      const all = [...(await contentsBelow(project)).values()].join('\n');
      for (const text of texts) expect([at, all.includes(text)]).toEqual([at, true]);
      expect(await endState(project)).toEqual(expected);
      const before = await contentsBelow(project);
      expect((await runWithPlan(argv, {}, { env })).exitCode).toBe(0);
      expect(await contentsBelow(project)).toEqual(before);
      return true;
    });

    // A second run of an uninterrupted one writes nothing
    const before = await contentsBelow(whole.project);
    expect((await runWithPlan(whole.argv, {}, { env })).exitCode).toBe(0);
    expect(await contentsBelow(whole.project)).toEqual(before);
  }, 360_000);
});
