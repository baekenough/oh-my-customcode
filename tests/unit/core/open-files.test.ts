/**
 * Every command that replaces a file: what a program that has the old one open writes into it at the
 * last moment is not lost, and the user learns where it is. The same after a kill, also when the file
 * is behind a link in a folder of the user.
 */

import { describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import * as fsp from 'node:fs/promises';
import {
  cp,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ensureBackupGitignore } from '../../../src/core/backup-layout.js';
import { loadConfig, saveConfig, updateConfig } from '../../../src/core/config.js';
import { copyTemplates } from '../../../src/core/installer.js';
import { LOCKFILE_NAME, readLockfile, replaceLockfile } from '../../../src/core/lockfile.js';
import { lockProject } from '../../../src/core/project-lock-message.js';
import { ReplaceGuard, RunBackup } from '../../../src/core/replace-guard.js';
import { exportSnapshot } from '../../../src/core/sync.js';
import { applyUpdates } from '../../../src/core/updater.js';
import { envWithoutGit } from '../../helpers/git-env.js';
import { atEveryFileOp, runWithPlan } from '../../helpers/kill-at.js';
import { contentsBelow, lab, put, useLossLab } from '../../helpers/loss-lab.js';

useLossLab();

const CHILD = join(import.meta.dir, '../../fixtures/save-config-child.ts');
const CONFIG = '.omcustomrc.json';
const LATE = 'written at the last moment\n';
const SLOW_TEST_MS = 120_000;

/** Run `run` while an editor has `path` open and saves into it right before it is replaced */
async function whileOpen(path: string, run: () => Promise<unknown>): Promise<string> {
  const editor = await open(path, 'r+');
  const original = fsp.rename;
  let isDone = false;
  const spy = spyOn(fsp, 'rename').mockImplementation((async (from: string, to: string) => {
    if (!isDone && (from === path || to === path)) {
      isDone = true;
      await editor.truncate(0);
      await editor.write(LATE, 0);
    }
    return original(from, to);
  }) as typeof fsp.rename);
  const said = await run().then(
    (value) => JSON.stringify(value ?? ''),
    (err: Error) => err.message
  );
  spy.mockRestore();
  await editor.close();
  expect(isDone).toBe(true);
  return said;
}

/** The files below `project` that hold the late text */
const lateIn = async (project: string): Promise<string[]> =>
  [...(await contentsBelow(project))].filter(([, text]) => text === LATE).map(([path]) => path);

describe('an editor that has the file open', () => {
  type Writer = [path: string, run: (project: string) => Promise<unknown>];
  const SKILL = 'guides/index.yaml';
  const WRITERS: Record<string, Writer> = {
    applyUpdates: ['mine.md', (at) => applyUpdates(at, [{ path: 'mine.md', content: 'new' }])],
    'the guard': [
      'mine.md',
      async (project) => {
        const guard = new ReplaceGuard(project, new RunBackup(project, '.omcustom-backup-'));
        await guard.writeText(join(project, 'mine.md'), 'new');
        return guard.replaced;
      },
    ],
    'a file that is known to be a shipped one': [
      'mine.md',
      async (project) => {
        const backup = new RunBackup(project, '.omcustom-backup-');
        const guard = new ReplaceGuard(project, backup, { isShipped: () => true });
        await guard.writeText(join(project, 'mine.md'), 'new');
        return guard.replaced;
      },
    ],
    copyTemplates: [SKILL, (project) => copyTemplates(project, 'guides', { overwrite: true })],
    'the lockfile': [
      LOCKFILE_NAME,
      async (project) => {
        const lockfile = await readLockfile(project);
        if (lockfile === null) throw new Error('no lockfile');
        await replaceLockfile(project, { ...lockfile, templateVersion: '9.9.9' });
      },
    ],
    'the config': [CONFIG, (project) => updateConfig(project, { language: 'ko' })],
    'the config, with a config of the caller': [
      CONFIG,
      async (project) => {
        const config = await loadConfig(project);
        config.language = 'ko';
        await saveConfig(project, config);
      },
    ],
  };

  it.each(Object.entries(WRITERS))('%s: its text is kept and named', async (_name, writer) => {
    const [path, run] = writer;
    const project = await lab.project('installed');
    if (path === 'mine.md') await put(project, path, 'start');
    if (path === SKILL) await put(project, path, 'an older index');

    const said = await whileOpen(join(project, path), () => run(project));

    const [kept = '', ...more] = await lateIn(project);
    expect(kept).toMatch(/^\.(claude|omcustom)-backup-/);
    expect(more).toEqual([]);
    expect(said).toContain(kept.split('/').at(-1) ?? '?');
    expect((await contentsBelow(project)).get(path)).not.toBe(LATE);
  });

  it('.gitignore: kept, and the reason for the warning', async () => {
    const project = await lab.project('installed');
    execFileSync('git', ['init', '-q'], { cwd: project, env: envWithoutGit({ pinConfig: true }) });
    await put(project, '.gitignore', 'mine\n');
    await mkdir(join(project, '.omcustom-backup-1'));
    const reasons: string[] = [];
    await whileOpen(join(project, '.gitignore'), () =>
      ensureBackupGitignore(project, { onFailure: (reason) => reasons.push(reason) })
    );
    const [kept = ''] = await lateIn(project);
    expect(kept).toEndWith('gitignore');
    expect(reasons.join('\n')).toContain(kept);
  });

  it('.mcp.json, from which update takes a server', async () => {
    const project = await lab.project('installed');
    const server = {
      type: 'stdio',
      command: '.venv/bin/python',
      args: ['-m', 'ontology_rag.mcp_server'],
      env: { ONTOLOGY_DIR: '.claude/ontology' },
    };
    const own = { type: 'stdio', command: 'mine' };
    await put(
      project,
      '.mcp.json',
      JSON.stringify({ mcpServers: { own, 'ontology-rag': server } })
    );
    const said = await whileOpen(join(project, '.mcp.json'), () => lab.update()(project));
    expect(await lateIn(project)).toEqual([expect.stringMatching(/backup.*mcp\.json$/)]);
    expect(said).toMatch(/was edited while it was being replaced/);
  });

  it('a file of an earlier export', async () => {
    const project = await lab.project('installed');
    const target = `${project}-export`;
    await exportSnapshot(project, target);
    const name = '.claude/agents/arch-documenter.md';
    await writeFile(join(project, name), '# other\n');
    const said = await whileOpen(join(target, name), () => exportSnapshot(project, target));
    const [kept = ''] = await lateIn(target);
    expect(kept).toContain('backup');
    expect(said).toContain('edited');
  });
});

describe('a read-back that fails', () => {
  it.each(['saveConfig', 'updateConfig'])('%s says where the original is', async (name) => {
    const project = await lab.project('installed');
    const before = await readFile(join(project, CONFIG), 'utf-8');
    const config = await loadConfig(project);
    config.language = 'ko';
    const original = fsp.readFile;
    let isReplaced = false;
    const renameOf = fsp.rename;
    const spies = [
      spyOn(fsp, 'rename').mockImplementation((async (from: string, to: string) => {
        await renameOf(from, to);
        isReplaced ||= to === join(project, CONFIG);
      }) as typeof fsp.rename),
      spyOn(fsp, 'readFile').mockImplementation((async (path: string, ...rest: never[]) => {
        if (isReplaced && String(path).includes('-backup-')) throw new Error('EIO: planned');
        return original(path, ...rest);
      }) as typeof fsp.readFile),
    ];
    const run =
      name === 'saveConfig'
        ? saveConfig(project, config)
        : updateConfig(project, { language: 'ko' });
    const said = await run.then(
      () => 'nothing',
      (err: Error) => err.message
    );
    for (const spy of spies) spy.mockRestore();
    const [folder = ''] = (await readdir(project)).filter((entry) => entry.includes('-backup-'));
    const kept = join(project, folder, 'omcustomrc.json');
    expect(said).toContain(kept);
    expect(await readFile(kept, 'utf-8')).toBe(before);
    expect(JSON.parse(await readFile(join(project, CONFIG), 'utf-8')).language).toBe('ko');
  });
});

describe('killed anywhere without hard links, with the file behind a link', () => {
  it.each(['cfg/actual', '.claude/skills/own/deep/actual'])(
    '%s: the next command finds the original and nothing is left unsaid',
    async (real) => {
      const start = await lab.project('installed');
      await mkdir(dirname(join(start, real)), { recursive: true });
      await rename(join(start, CONFIG), join(start, real));
      await symlink(real, join(start, CONFIG));
      const old = await readFile(join(start, real), 'utf-8');
      let count = 0;
      // Several projects at once
      const said: string[] = [];
      const spy = spyOn(console, 'warn').mockImplementation((line) => said.push(String(line)));
      const points = await atEveryFileOp(async (n) => {
        const project = join(dirname(start), `killed-${n}`);
        await cp(start, project, { recursive: true, verbatimSymlinks: true });
        const { killed, exitCode, output } = await runWithPlan([CHILD, project], {
          at: n,
          below: project,
        });
        if (!killed) expect([n, output, exitCode]).toEqual([n, '', 0]);

        await lockProject(project, 'test', async () => undefined);

        const now = await readFile(join(project, real), 'utf-8').catch(() => 'gone');
        const isOld = now === old;
        if (!isOld) expect([n, JSON.parse(now).language]).toEqual([n, 'ko']);
        const files = await contentsBelow(project);
        const holders = [...files].filter(([, text]) => text === old).map(([path]) => path);
        expect([n, holders.length > 0]).toEqual([n, true]);
        const hidden = [...files.keys()].filter((path) => /\.(aside|original)$/.test(path));
        for (const path of hidden)
          expect([n, said.join('\n')]).toEqual([n, expect.stringContaining(join(project, path))]);
        if (hidden.length > 0) count++;
        await rm(project, { recursive: true });
        return killed;
      }).finally(() => spy.mockRestore());
      expect(points).toBeGreaterThan(10);
      expect(count).toBeGreaterThan(0);
    },
    SLOW_TEST_MS
  );

  it('an original that has to stay beside the file is named by the next command', async () => {
    const project = await lab.project('installed');
    const real = join(project, 'cfg/actual');
    await mkdir(dirname(real));
    await rename(join(project, CONFIG), real);
    await symlink('cfg/actual', join(project, CONFIG));
    const { ino } = await stat(real);
    const log = join(dirname(project), 'log');
    const probe = join(dirname(project), 'probe');
    await cp(project, probe, { recursive: true, verbatimSymlinks: true });
    const other = ['--other-volume'];
    await runWithPlan([CHILD, probe, ...other], { below: probe, log });
    const lines = (await readFile(log, 'utf-8')).trim().split('\n');
    const last = lines.map((line) => line.includes('rename')).lastIndexOf(true) + 2;
    expect(lines.length).toBeGreaterThanOrEqual(last);

    const { killed } = await runWithPlan([CHILD, project, ...other], { at: last, below: project });
    expect(killed).toBe(true);
    const beside = (await readdir(dirname(real))).filter((name) => name !== 'actual');
    expect(beside).toHaveLength(1);
    expect((await stat(join(dirname(real), beside[0] ?? ''))).ino).toBe(ino);

    const said: string[] = [];
    const spy = spyOn(console, 'warn').mockImplementation((line) => said.push(String(line)));
    await lockProject(project, 'test', async () => undefined);
    spy.mockRestore();
    expect(said.join('\n')).toContain(beside[0] ?? '?');
  });
});
