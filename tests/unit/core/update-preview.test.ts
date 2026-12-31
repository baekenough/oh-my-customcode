/**
 * `omcustom update --dry-run` names what the real run saves and replaces, and writes nothing; a run
 * that changes nothing writes and saves nothing.
 */

import { describe, expect, it } from 'bun:test';
import { chmod, lstat, readFile, rm, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type UpdateOptions, type UpdateResult, update } from '../../../src/core/updater.js';
import { i18n } from '../../../src/i18n/index.js';
import {
  backupFolders,
  contentsBelow,
  LOCKFILE,
  lab,
  put,
  useLossLab,
} from '../../helpers/loss-lab.js';

const AGENT = '.claude/agents/lang-python-expert.md';
const RULE = '.claude/rules/MUST-safety.md';
const INDEX = '.claude/rules/index.yaml';
const SLOW_TEST_MS = 60_000;
const asRoot = process.getuid?.() === 0;

useLossLab();

const text = (project: string, path: string): Promise<string> =>
  readFile(join(project, path), 'utf-8');
const edit = async (project: string, path: string): Promise<void> =>
  put(project, path, `${await text(project, path)}\n# MY TEXT\n`);

async function forget(project: string, path: string): Promise<void> {
  const lock = JSON.parse(await text(project, LOCKFILE));
  delete lock.files[path];
  await put(project, LOCKFILE, JSON.stringify(lock, null, 2));
}

/** What a run says it replaced or would replace, without the folder names. */
const replaced = ({ protectedFiles, replacedFiles }: UpdateResult) => ({
  rules: protectedFiles?.backedUp ?? [],
  // Not the lockfile: a dry run cannot know the hashes of files that it does not write
  files: (replacedFiles?.files ?? [])
    .filter(({ path }) => path !== '.omcustom.lock.json')
    .sort((a, b) => (a.path < b.path ? -1 : 1)),
  links: replacedFiles?.links ?? [],
});

async function run(project: string, options: Partial<UpdateOptions> = {}): Promise<UpdateResult> {
  let result: UpdateResult | undefined;
  await lab.run(project, async () => {
    result = await update({ targetDir: project, ...options });
  });
  if (!result) throw new Error('no result');
  return result;
}

describe('update --dry-run', () => {
  const rows: [string, Partial<UpdateOptions>, (project: string) => Promise<void>, string[]][] = [
    [
      'a rule of unknown origin',
      {},
      async (project) => {
        await edit(project, RULE);
        await forget(project, RULE);
      },
      [RULE],
    ],
    [
      'an edited agent, root file and rules index',
      {},
      async (project) => {
        for (const path of [AGENT, '.claude/statusline.sh', INDEX]) await edit(project, path);
      },
      [AGENT, '.claude/statusline.sh', INDEX],
    ],
    [
      'CLAUDE.md and an edited rule, with --force-overwrite-all --force',
      { force: true, forceOverwriteAll: true },
      async (project) => {
        for (const path of ['CLAUDE.md', RULE]) await edit(project, path);
      },
      ['CLAUDE.md', RULE],
    ],
    [
      'every file of a folder without a lockfile',
      {},
      async (project) => {
        for (const path of [AGENT, RULE]) await edit(project, path);
        // Between the markers; text outside them is merged, not replaced
        const doc = await text(project, 'CLAUDE.md');
        await put(project, 'CLAUDE.md', doc.replace('\n## ', '\nMY TEXT\n\n## '));
        await rm(join(project, LOCKFILE));
      },
      [AGENT, RULE, 'CLAUDE.md'],
    ],
    [
      'a link that leads out of the project',
      {},
      async (project) => {
        await put(dirname(project), 'shared.md', '# shared\n');
        await rm(join(project, AGENT));
        await symlink('../../../shared.md', join(project, AGENT));
      },
      [AGENT],
    ],
  ];

  it.each(rows)(
    '%s: named like the real run names it, and nothing is written',
    async (_state, options, prepare, expected) => {
      const project = await lab.project('installed');
      await prepare(project);
      const before = await contentsBelow(dirname(project));

      const preview = await run(project, { ...options, dryRun: true });

      expect(await contentsBelow(dirname(project))).toEqual(before);
      expect(preview.retiredBackupDir).toBeUndefined();
      const real = await run(project, options);
      expect(replaced(preview)).toEqual(replaced(real));
      const { rules, files, links } = replaced(preview);
      const named = [...rules, ...files.map(({ path }) => path), ...links.map(({ path }) => path)];
      expect(named.sort()).toEqual([...expected].sort());
    },
    SLOW_TEST_MS
  );

  it(
    'says it on the screen, as a plan',
    async () => {
      const project = await lab.project('installed');
      for (const path of [RULE, AGENT]) await edit(project, path);
      await forget(project, RULE);

      const { output } = await lab.update({ dryRun: true })(project);

      const shown = output.join('\n');
      expect(shown).toContain(i18n.t('cli.update.protectedWouldBackUp', { count: '1' }));
      expect(shown).toContain(`  - ${RULE}`);
      expect(shown).toContain(i18n.t('cli.replacedFiles.wouldSave', { count: '1' }));
      expect(shown).toContain(`  - ${AGENT} -> claude/agents/lang-python-expert.md`);
      // Nothing was synced, updated or completed
      expect(shown).not.toContain('Components synced');
      expect(shown).not.toContain('Update complete');
      expect(shown).not.toContain('✓');
      expect(shown).toContain('~ agents would be updated');
      expect(shown).toContain(i18n.t('cli.update.summaryDryRun', { updated: '2', skipped: '4' }));
    },
    SLOW_TEST_MS
  );

  it.skipIf(asRoot)(
    'names what the real run cannot write, and is not a failure itself',
    async () => {
      const project = await lab.project('installed');
      for (const path of [AGENT, '.claude/statusline.sh']) {
        await edit(project, path);
        await chmod(join(project, path), 0o444);
      }

      const preview = await run(project, { dryRun: true });

      expect(preview.success).toBe(true);
      expect(preview.failedComponents).toBeUndefined();
      expect(preview.failedRepairs).toBeUndefined();
      expect(preview.wouldFail).toEqual([
        `agents: ${AGENT}: it is read-only`,
        '.claude/statusline.sh: it is read-only',
      ]);
      const { output } = await lab.update({ dryRun: true })(project);
      expect(output.join('\n')).toContain(`would fail: agents: ${AGENT}`);
      const real = await run(project);
      expect(real.failedComponents).toEqual(['agents']);
      expect(real.failedRepairs).toEqual(['.claude/statusline.sh: it is read-only']);
    },
    SLOW_TEST_MS
  );

  it(
    'makes no folder that the project lacks',
    async () => {
      const project = await lab.project('empty');
      const result = await run(project, { dryRun: true });
      expect(result.updatedComponents).toHaveLength(6);
      expect(result.wouldFail).toBeUndefined();
      expect(await contentsBelow(project)).toEqual(new Map());
      await expect(lstat(join(project, '.claude'))).rejects.toThrow('ENOENT');
    },
    SLOW_TEST_MS
  );
});

describe('a run that changes nothing', () => {
  it(
    'the first update after init: init has installed every file that update writes',
    async () => {
      const project = await lab.project('empty');
      expect((await lab.init(project)).failure).toBeNull();
      const before = await contentsBelow(project);

      const result = await run(project);

      expect(result.unchanged).toBe(true);
      expect(result.rewrittenRootFiles).toEqual([]);
      expect(await contentsBelow(project)).toEqual(before);
    },
    SLOW_TEST_MS
  );

  it(
    'update --force again neither writes nor saves CLAUDE.md, and does not claim it',
    async () => {
      const project = await lab.project('installed');
      await edit(project, 'CLAUDE.md');
      const update = lab.update({ force: true });
      expect((await update(project)).output.join('\n')).toContain('force-updated: CLAUDE.md');
      expect(await backupFolders(project)).toHaveLength(1);
      const { mtimeMs } = await lstat(join(project, 'CLAUDE.md'));

      const again = await update(project);

      expect(again.failure).toBeNull();
      expect(again.output.join('\n')).not.toContain('force-updated: CLAUDE.md');
      expect((await lstat(join(project, 'CLAUDE.md'))).mtimeMs).toBe(mtimeMs);
      expect(await backupFolders(project)).toHaveLength(1);
    },
    SLOW_TEST_MS
  );

  it(
    'a project without version records is copied once, then left alone, and one changed file is found',
    async () => {
      const project = await lab.project('installed');
      const config = JSON.parse(await text(project, '.omcustomrc.json'));
      // What a version before 2.0.45 left behind
      await put(project, '.omcustomrc.json', JSON.stringify({ ...config, componentVersions: {} }));

      expect((await run(project)).updatedComponents).toHaveLength(6);
      const before = await contentsBelow(project);
      const second = await run(project);
      expect(second.unchanged).toBe(true);
      expect(second.skippedComponents).toHaveLength(6);
      expect(await contentsBelow(project)).toEqual(before);

      await edit(project, AGENT);
      expect((await run(project)).updatedComponents).toEqual(['agents']);
      expect(await text(project, AGENT)).toBe(before.get(AGENT) ?? '');
    },
    SLOW_TEST_MS
  );
});

it(
  'the rules index that --all replaces is named with the other files',
  async () => {
    const project = await lab.project('installed');
    await edit(project, INDEX);
    const { reportProjectUpdateResult } = await import('../../../src/cli/update.js');
    const { output } = await lab.run(project, async () => {
      const result = await update({ targetDir: project, batch: true });
      reportProjectUpdateResult({ name: 'p', version: null }, result, '0.0.0');
    });
    expect(output.join('\n')).toContain(`  - ${INDEX} -> claude/rules/index.yaml`);
    const [folder = ''] = await backupFolders(project);
    expect(await text(project, `${folder}/retired/claude/rules/index.yaml`)).toContain('MY TEXT');
  },
  SLOW_TEST_MS
);
