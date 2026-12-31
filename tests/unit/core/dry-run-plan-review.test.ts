/**
 * The findings of the v2.0.48 reviews about `update --dry-run`, each with its input: see
 * dry-run-plan.test.ts.
 */

import { describe, expect, it, onTestFinished, spyOn } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import * as retiredModule from '../../../src/core/retired-template-paths.js';
import type { UpdateOptions } from '../../../src/core/updater.js';
import { i18n } from '../../../src/i18n/index.js';
import {
  AGENT,
  asRoot,
  CHANGES,
  type Change,
  CONFIG,
  compare,
  DEPRECATED,
  edit,
  editJson,
  fingerprint,
  INDEX,
  LOCAL,
  lock,
  named,
  run,
  TEST_MS,
  text,
} from '../../helpers/dry-run-plan.js';
import { backupFolders, LOCKFILE, lab, put, sha256, useLossLab } from '../../helpers/loss-lab.js';

useLossLab();

describe.skipIf(asRoot)('what the review of v2.0.48 found', () => {
  it(
    'a config that cannot be written stops both, and the dry run lists no replacement',
    async () => {
      const { preview, real } = await compare(['edited agent', 'read-only config'], {});
      expect(real).toMatchObject({ success: false, configError: true });
      expect(preview.success).toBe(true);
      expect(preview.wouldFail).toEqual([expect.stringContaining(`${CONFIG}: `)]);
      expect(preview.replacedFiles).toBeUndefined();
      expect(preview.updatedComponents).toEqual([]);
    },
    TEST_MS
  );

  it.each([
    [LOCKFILE, 'read-only lockfile', 'edited agent'],
    [`hook registration: ${LOCAL} cannot be written`, 'read-only settings', 'no hooks registered'],
    [
      `hook registration: ${LOCAL} cannot be written`,
      'read-only settings',
      'status line without interval',
    ],
  ])(
    '%s that cannot be written: named by both (%s, %s)',
    async (target, state, reason) => {
      const { preview, real } = await compare([reason, state], {});
      expect(preview.wouldFail).toContainEqual(expect.stringContaining(`${target}: `));
      expect(real.failedRepairs).toContainEqual(expect.stringContaining(`${target}: `));
      expect(preview.mergedFiles).toBeUndefined();
    },
    TEST_MS
  );

  it.each(['read-only rules index', 'closed rules folder'])(
    'an edited index with a %s: named as a failure, and no backup announced',
    async (state) => {
      const { preview } = await compare(['edited rules index', state], {});
      expect(preview.wouldFailComponents).toEqual(['rules']);
      expect(preview.replacedFiles?.files.map(({ path }) => path) ?? []).not.toContain(INDEX);
    },
    TEST_MS
  );

  it.each<[string, Change[], Partial<UpdateOptions>, string]>([
    ['a missing rules index', ['missing rules index', 'closed rules folder'], {}, 'rules'],
    ['a folder to move', ['RTK leftovers', 'closed skills folder'], {}, '.claude/skills/rtk-exec'],
    ['the lock', ['no hooks registered', 'closed project'], { backup: true }, 'lock'],
    [
      '--backup',
      ['unreadable deprecated file', 'no hooks registered'],
      { backup: true },
      '--backup',
    ],
  ])(
    '%s that cannot be written or read (%j, %j): named by both',
    async (_what, changes, options, target) => {
      const { preview, real } = await compare(changes, options);
      expect(named(preview).failures).toEqual([target]);
      expect(named(real).failures).toEqual([target]);
    },
    TEST_MS
  );

  it(
    'the dry run says each failure once, as a prediction',
    async () => {
      const project = await lab.project('installed');
      const changes = ['no hooks registered', 'status line without interval'];
      const closed = ['read-only settings', 'read-only lockfile', 'edited agent'];
      for (const name of [...changes, ...closed]) await CHANGES[name]?.(project);

      const { output } = await lab.update({ dryRun: true, force: true })(project);

      const shown = output.join('\n');
      expect(shown).not.toMatch(/Failed to|could not be updated/);
      const about = output
        .join('\n')
        .split('\n')
        .filter((line) => line.includes(LOCKFILE));
      expect(about).toHaveLength(1);
      expect(about[0]).toContain('would fail: ');
    },
    TEST_MS
  );

  it(
    '.gitignore is named when it would be made or changed, and a failure is said',
    async () => {
      const project = await lab.project('installed');
      for (const name of ['git repository', 'edited agent']) await CHANGES[name]?.(project);
      const dry = await run(project, { dryRun: true });
      expect(dry.mergedFiles).toEqual(['.gitignore']);
      const real = await run(project, {});
      expect(real.mergedFiles).toEqual(['.gitignore']);
      expect(await text(project, '.gitignore')).toContain('.omcustom-backup-*/');
      await edit(project, AGENT);
      expect((await run(project, { dryRun: true })).mergedFiles).toBeUndefined();

      await put(project, '.gitignore', 'node_modules\n');
      await lock(project, '.gitignore');
      const predicted = await lab.update({ dryRun: true })(project);
      expect(predicted.output.join('\n')).toContain('.gitignore could not be updated');
      const { failure, output } = await lab.update()(project);
      expect(failure).toBeNull();
      expect(output.join('\n')).toContain('Could not update .gitignore');
      expect(await text(project, '.gitignore')).toBe('node_modules\n');
    },
    TEST_MS
  );

  it(
    'a deprecated file is named as moved, not as kept',
    async () => {
      const project = await lab.project('installed');
      await CHANGES['deprecated files']?.(project);
      const paths = [DEPRECATED, '.claude/uninstall-hooks.sh'];
      const entry = { reason: 'Renamed', since: '1', sha256: [sha256('MY TEXT')] };
      const spy = spyOn(retiredModule, 'loadDeprecatedFiles').mockResolvedValue(
        paths.map((path) => ({ ...entry, path }))
      );
      onTestFinished(() => spy.mockRestore());

      const { output } = await lab.update({ dryRun: true })(project);

      const shown = output.join('\n');
      expect(shown).toContain(`  - ${DEPRECATED}`);
      expect(shown).toContain(
        i18n.t('cli.update.deprecatedWouldMove', {
          count: '2',
          path: '.omcustom-backup-<timestamp>/retired',
        })
      );
      expect(shown).not.toContain('Orphan retirement preserved');
      const real = await lab.update()(project);
      expect(real.output.join('\n')).toContain(`  - ${DEPRECATED}`);
    },
    TEST_MS
  );

  it(
    'a dry run names every path, without a limit',
    async () => {
      const project = await lab.project('installed');
      const agents = (await readdir(join(project, '.claude/agents')))
        .filter((name) => name.endsWith('.md'))
        .map((name) => `.claude/agents/${name}`);
      const [edited, readOnly] = [agents.slice(0, 12), agents.slice(12, 19)];
      for (const path of [...edited, ...readOnly]) await edit(project, path);
      for (const path of readOnly) await lock(project, path);

      const { output } = await lab.update({ dryRun: true })(project);

      const shown = output.join('\n');
      for (const path of edited) expect(shown).toContain(`  - ${path} -> `);
      for (const path of readOnly) expect(shown).toContain(`${path}: it is read-only`);
      expect(shown).not.toContain('more');
    },
    TEST_MS
  );

  it.each([{ force: true }, { force: true, forceOverwriteAll: true }])(
    '%j again without a difference writes nothing and counts nothing',
    async (options) => {
      const project = await lab.project('installed');
      expect((await run(project, options)).success).toBe(true);
      // The project, what is around it, and the registry
      const everything = async (): Promise<string[]> => [
        // The lock comes and goes in the project folder itself, which changes its time
        ...(await fingerprint(dirname(project))).filter((line) => !line.startsWith('project ')),
        ...(await fingerprint(join(lab.root, 'registry'))),
      ];
      const before = await everything();

      const preview = await run(project, { ...options, dryRun: true });
      const again = await run(project, options);

      expect(await everything()).toEqual(before);
      for (const result of [preview, again]) {
        expect(result.updatedComponents).toEqual([]);
        expect(result.unchanged).toBe(true);
      }
      expect(await backupFolders(project)).toEqual([]);
    },
    TEST_MS
  );

  it(
    '"Already up to date" is not said while a repair is pending',
    async () => {
      const project = await lab.project('installed');
      await lab.update()(project);
      await editJson(project, LOCKFILE, (lockfile) => {
        const versions = { version: '2.1', generatorVersion: '2.1', templateVersion: '2.1' };
        Object.assign(lockfile, versions);
      });
      const said = i18n.t('update.no_updates');
      for (const options of [{ dryRun: true }, {}]) {
        const { output } = await lab.update(options)(project);
        expect(output.join('\n')).not.toMatch(/up to date|No updates/i);
        expect(output.join('\n')).not.toContain(said);
        expect(output.join('\n')).toContain(`  - ${LOCKFILE}`);
      }
      const { output } = await lab.update()(project);
      expect(output.join('\n')).toMatch(/up to date|No updates/i);
    },
    TEST_MS
  );
});
