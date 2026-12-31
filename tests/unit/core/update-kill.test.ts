/**
 * An `update` that is killed anywhere: nothing is lost, and the next one ends as a run that nobody
 * killed. The project is up to date, so that only the settings, the retired files and the records
 * are written.
 */

import { describe, expect, it } from 'bun:test';
import { chmod, cp, mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { atEveryFileOp, runWithPlan } from '../../helpers/kill-at.js';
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
    if (path.includes('lock') && path.startsWith('.omcustom-lock')) found.push(`LOCK ${path}`);
    else if (!/^\.omcustom-backup-/.test(path)) {
      found.push(
        `${path} ${content.replace(/"(lastUpdated|generatedAt|updatedAt)": "[^"]*"/g, '')}`
      );
    }
  }
  return found.sort();
}

describe('a kill at every file operation of update', () => {
  it('loses nothing, and the next update completes it', async () => {
    const start = await lab.project('installed');
    for (const [path, content] of Object.entries(MINE)) await put(start, path, content);
    const command = `bash ${RTK_HOOK}`;
    const own = { type: 'command', command: 'echo mine' };
    const hooks = { Stop: [{ hooks: [{ type: 'command', command }, own] }] };
    await put(start, LOCAL, JSON.stringify({ hooks, big: 'MY SETTINGS' }));
    const folder = dirname(start);
    const bin = join(folder, 'bin');
    await mkdir(bin);
    await writeFile(join(bin, 'codex'), '#!/bin/sh\necho 1.0.0\n');
    await chmod(join(bin, 'codex'), 0o755);
    const env = { PATH: `${bin}:${process.env.PATH}` };
    const texts = [...Object.values(MINE), 'MY SETTINGS'];

    const run = async (name: string, at?: number) => {
      const project = join(folder, name);
      await cp(start, project, { recursive: true });
      const argv = [CHILD, project, join(folder, `registry-${name}`)];
      const first = await runWithPlan(argv, { at, below: project }, { env });
      return { project, argv, first };
    };
    const whole = await run('whole');
    expect(whole.first).toMatchObject({ killed: false, exitCode: 0 });
    const expected = await endState(whole.project);
    expect(expected.filter((line) => /^\S*rtk/.test(line))).toEqual([]);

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
    expect(count).toBeGreaterThan(10);

    // A second run of an uninterrupted one writes nothing
    const before = await contentsBelow(whole.project);
    expect((await runWithPlan(whole.argv, {}, { env })).exitCode).toBe(0);
    expect(await contentsBelow(whole.project)).toEqual(before);
  }, 240_000);
});
