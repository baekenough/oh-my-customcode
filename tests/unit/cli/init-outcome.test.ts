/**
 * What `omcustom init` says at its end: settings that cannot be used stop it before the first change,
 * a file that could not be written is a failure of the run, and the outcome is the last line.
 */

import { describe, expect, it } from 'bun:test';
import { chmod, mkdir, readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { initCommand } from '../../../src/cli/init.js';
import { i18n } from '../../../src/i18n/index.js';
import {
  type Command,
  type CommandOutcome,
  LOCKFILE,
  lab,
  put,
  useLossLab,
} from '../../helpers/loss-lab.js';

const SLOW_TEST_MS = 60_000;
const asRoot = process.getuid?.() === 0;

useLossLab();

const COMMANDS: [string, () => Command][] = [
  ['init', () => lab.init],
  ['init --from-snapshot', () => lab.snapshot],
];

function expectFailed({ failure, output }: CommandOutcome): void {
  expect(failure).not.toBeNull();
  expect(output.at(-1)).toBe(i18n.t('cli.init.finishedWithErrors'));
  expect(output.join('\n')).not.toMatch(/Successfully initialized|Installed from snapshot:/);
}

async function expectStopped(outcome: CommandOutcome, project: string): Promise<void> {
  expect(outcome.failure).not.toBeNull();
  expect(outcome.output.at(-1)).toStartWith('init stopped. Nothing was changed. ');
  expect((await readdir(project)).filter((entry) => /backup/.test(entry))).toEqual([]);
}

describe('init', () => {
  it.each(COMMANDS)(
    '%s that succeeds says so in its last line',
    async (_name, command) => {
      const { failure, output } = await command()(await lab.project('installed'));
      expect(failure).toBeNull();
      expect(output.at(-1)).toBe(i18n.t('cli.init.success'));
    },
    SLOW_TEST_MS
  );

  it.skipIf(asRoot)(
    'a snapshot over a read-only lockfile: the last line is the failure; init makes a new one',
    async () => {
      const project = await lab.project('installed');
      await chmod(join(project, LOCKFILE), 0o444);
      expectFailed(await lab.snapshot(project));
      expect((await lab.init(project)).failure).toBeNull();
    },
    SLOW_TEST_MS
  );

  it.each(['settings.local.json', 'settings.json'])(
    'a broken %s: nothing is installed, and the file is named',
    async (name) => {
      const project = await lab.project('installed');
      await put(project, `.claude/${name}`, '{ BROKEN_CANARY');

      const outcome = await lab.init(project);

      await expectStopped(outcome, project);
      const said = outcome.output.join('\n');
      expect(said).toContain(`.claude/${name}`);
      expect(said).not.toContain('CANARY');
      expect(await readFile(join(project, '.claude', name), 'utf-8')).toBe('{ BROKEN_CANARY');
    },
    SLOW_TEST_MS
  );

  it.skipIf(asRoot)(
    'settings that cannot even be read stop it too; an "env" that is no object does not',
    async () => {
      const project = await lab.project('installed');
      await chmod(join(project, '.claude/settings.local.json'), 0o000);
      const outcome = await lab.init(project);
      await expectStopped(outcome, project);
      await chmod(join(project, '.claude/settings.local.json'), 0o644);

      const other = await lab.project('installed');
      await put(other, '.claude/settings.json', '{"env": "text"}');
      const second = await lab.init(other);
      expectFailed(second);
      expect(second.output.join('\n')).toContain('"env" is not an object');
    },
    SLOW_TEST_MS
  );

  it('a snapshot path that is wrong, or holds no .claude, is named', async () => {
    const project = await lab.project('empty');
    const empty = join(dirname(project), 'no-snapshot');
    await mkdir(empty);
    for (const [path, reason] of [
      [join(empty, 'missing'), 'Snapshot path not found: '],
      [empty, 'Invalid snapshot: missing .claude/ directory in '],
    ]) {
      const { output } = await lab.run(project, async () => {
        const result = await initCommand({ yes: true, lang: 'en', fromSnapshot: path });
        expect(result.failed).toBe(true);
      });
      expect(output).toEqual([`${reason}${path}`]);
      expect(await readdir(project)).toEqual([]);
    }
  });

  it.skipIf(asRoot)(
    'an install that stops says why in its last line',
    async () => {
      const project = await lab.project('empty');
      await chmod(project, 0o555);
      const { failure, output } = await lab.init(project);
      await chmod(project, 0o755);
      expect(failure).not.toBeNull();
      expect(output.at(-1)).not.toContain('Successfully');
      expect(await readdir(dirname(project))).toEqual(['project']);
    },
    SLOW_TEST_MS
  );
});
