/**
 * What happens around a replaced file (#2128): a backup that cannot be made, and the backup folder.
 * Links, the proofs of the lockfile and merged files have files beside this one, which run in
 * parallel.
 */

import { describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmod, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { updateCommand } from '../../../src/cli/update.js';
import { _setRegistryDirForTesting, registerProject } from '../../../src/core/registry.js';
import { i18n } from '../../../src/i18n/index.js';
import * as fsUtils from '../../../src/utils/fs.js';
import { envWithoutGit } from '../../helpers/git-env.js';
import {
  backupFolders,
  type Command,
  contentsBelow,
  LOCKFILE,
  type LossLab,
  lab,
  put,
  useLossLab,
} from '../../helpers/loss-lab.js';
import {
  AGENT,
  asRoot,
  edit,
  GUIDE,
  holding,
  SLOW_TEST_MS,
  TESTS_CONFIG,
  template,
  text,
  withStoppedClock,
} from '../../helpers/replaced-files.js';

useLossLab();

describe('a backup that fails', () => {
  it.skipIf(asRoot).each(['guides', '.claude'])(
    'init saves file by file when %s/ cannot be moved',
    async (folder) => {
      const project = await lab.project('installed');
      const path = folder === 'guides' ? GUIDE : AGENT;
      await edit(project, path, 'MY TEXT');
      await chmod(join(project, folder), 0o555);

      const { failure } = await lab.init(project);
      await chmod(join(project, folder), 0o755);

      expect(failure).toBeNull();
      expect(await text(project, path)).toBe(await template(path));
      const [saved, ...others] = await holding(project, 'MY TEXT');
      expect(others).toEqual([]);
      expect(saved).toMatch(/^\.claude-backup-[^/]+\/(claude|guides)\//);
    },
    SLOW_TEST_MS
  );

  it.skipIf(asRoot)(
    'init with a file it cannot write leaves a complete project and fails',
    async () => {
      const project = await lab.project('installed');
      await put(project, '.claude/settings.json', '{"env":{"MINE":"1"}}');
      await put(project, '.claude/agent-memory/me.md', 'MY MEMORY');
      await edit(project, TESTS_CONFIG, 'MY TEST SETUP');
      await chmod(join(project, TESTS_CONFIG), 0o444);
      await edit(project, AGENT, 'MY TEXT');

      const { failure } = await lab.init(project);

      expect(failure).toContain(TESTS_CONFIG);
      expect(JSON.parse(await text(project, '.claude/settings.json')).env.MINE).toBe('1');
      expect(await text(project, '.claude/agent-memory/me.md')).toBe('MY MEMORY');
      expect(await text(project, 'CLAUDE.md')).toContain('omcustom:start');
      expect(JSON.parse(await text(project, LOCKFILE)).files[AGENT]).toBeDefined();
      expect(await holding(project, 'MY TEXT')).toHaveLength(1);
      // Not replaced, so there is no copy that says otherwise
      expect(await holding(project, 'MY TEST SETUP')).toEqual([TESTS_CONFIG]);
    },
    SLOW_TEST_MS
  );

  it(
    'init that stops halfway still gives settings and memory back',
    async () => {
      const project = await lab.project('installed');
      await put(project, '.claude/settings.json', '{"env":{"MINE":"1"}}');
      await put(project, '.claude/agent-memory/me.md', 'MY MEMORY');
      // After the backup moved .claude/ away: the package has no templates
      const spy = spyOn(fsUtils, 'getPackageRoot').mockReturnValue(join(lab.root, 'nowhere'));

      const { failure } = await lab.init(project).finally(() => spy.mockRestore());

      expect(failure).toContain('Template directory not found');
      expect(JSON.parse(await text(project, '.claude/settings.json')).env.MINE).toBe('1');
      expect(await text(project, '.claude/agent-memory/me.md')).toBe('MY MEMORY');
    },
    SLOW_TEST_MS
  );

  it.skipIf(asRoot)(
    'git ignores the folder of an init that could move nothing',
    async () => {
      const project = await lab.project('installed');
      execFileSync('git', ['init', '-q'], { cwd: project, env: envWithoutGit() });
      for (const path of ['guides', 'CLAUDE.md']) {
        await rm(join(project, path), { recursive: true });
      }
      await edit(project, AGENT, 'MY TEXT');
      await chmod(join(project, '.claude'), 0o555);

      const { failure } = await lab.init(project);
      await chmod(join(project, '.claude'), 0o755);

      expect(failure).toBeNull();
      expect(await backupFolders(project)).toHaveLength(1);
      expect(await text(project, '.gitignore')).toContain('.claude-backup-*/');
    },
    SLOW_TEST_MS
  );

  const commands: [string, (l: LossLab) => Command, string][] = [
    ['init', (l) => l.init, '.claude-backup-'],
    ['init --from-snapshot', (l) => l.snapshot, '.claude-backup-'],
    ['update', (l) => l.update(), '.omcustom-backup-'],
  ];
  it.each(commands)(
    '%s does not write a file it could not save, and says so',
    async (_name, command, prefix) => {
      const project = await lab.project('installed');
      const edited = [AGENT, GUIDE];
      for (const path of edited) await edit(project, path, 'MY TEXT');
      const before = await Promise.all(edited.map((path) => text(project, path)));

      const { failure } = await withStoppedClock(async (stamp) => {
        await put(project, `${prefix}${stamp}`, 'a file where the folder has to go');
        return command(lab)(project);
      });

      expect(await Promise.all(edited.map((path) => text(project, path)))).toEqual(before);
      for (const path of edited) expect(failure).toContain(path);
      expect(failure).toContain('not a directory');
    },
    SLOW_TEST_MS
  );
});

describe('CLAUDE.md', () => {
  it(
    'text between the markers is saved when the folder has no records',
    async () => {
      const project = await lab.project('installed');
      const doc = await text(project, 'CLAUDE.md');
      await put(project, 'CLAUDE.md', doc.replace('\n', '\nMY TEXT\n'));
      await rm(join(project, LOCKFILE));
      await rm(join(project, '.omcustomrc.json'));

      expect((await lab.update()(project)).failure).toBeNull();

      expect(await holding(project, 'MY TEXT')).toEqual([
        expect.stringContaining('/retired/CLAUDE.md.backup'),
      ]);
    },
    SLOW_TEST_MS
  );
});

describe('the backup folder', () => {
  it(
    'no edits: update makes no folder and prints nothing new, twice',
    async () => {
      const project = await lab.project('installed');
      // The first update still adds the files that init does not install
      expect((await lab.update()(project)).failure).toBeNull();
      expect(await backupFolders(project)).toEqual([]);
      for (let run = 0; run < 2; run++) {
        const before = await contentsBelow(project);
        const { failure, output } = await lab.update()(project);
        expect(failure).toBeNull();
        expect(await contentsBelow(project)).toEqual(before);
        expect(output.join('\n')).not.toContain('previous versions');
      }
    },
    SLOW_TEST_MS
  );

  it.each([
    ['init', (l: LossLab) => l.init],
    ['init --from-snapshot', (l: LossLab) => l.snapshot],
    ['update', (l: LossLab) => l.update()],
  ] as [string, (l: LossLab) => Command][])(
    'nothing to save in an empty folder: %s makes none',
    async (_name, command) => {
      const project = await lab.project('empty');
      const { failure, output } = await command(lab)(project);
      expect(failure).toBeNull();
      expect(await backupFolders(project)).toEqual([]);
      expect(output.join('\n')).not.toContain('previous versions');
    },
    SLOW_TEST_MS
  );

  it.each([
    ['init', (l: LossLab) => l.init],
    ['init --from-snapshot', (l: LossLab) => l.snapshot],
    ['update', (l: LossLab) => l.update()],
    ['update --backup', (l: LossLab) => l.update({ backup: true })],
  ] as [string, (l: LossLab) => Command][])(
    'two runs at the same time stamp do not share one: %s',
    async (_name, command) => {
      const project = await lab.project('installed');
      await withStoppedClock(async () => {
        for (const line of ['FIRST TEXT', 'SECOND TEXT']) {
          await edit(project, AGENT, line);
          expect((await command(lab)(project)).failure).toBeNull();
        }
      });

      const folders = await backupFolders(project);
      expect(folders).toHaveLength(2);
      const holders = await Promise.all(
        ['FIRST TEXT', 'SECOND TEXT'].map(async (line) =>
          (await holding(project, line)).map((path) => path.split('/')[0])
        )
      );
      expect(new Set(holders[0]).size).toBe(1);
      expect(new Set(holders[1]).size).toBe(1);
      expect(holders[0]?.[0]).not.toBe(holders[1]?.[0]);
    },
    SLOW_TEST_MS
  );

  it.each([
    ['update', (l: LossLab) => l.update(), '.omcustom-backup-*/'],
    ['init --from-snapshot', (l: LossLab) => l.snapshot, '.claude-backup-*/'],
    ['init', (l: LossLab) => l.init, '.claude-backup-*/'],
  ] as [string, (l: LossLab) => Command, string][])(
    'is ignored by git after %s',
    async (_name, command, pattern) => {
      const project = await lab.project('empty');
      execFileSync('git', ['init', '-q'], { cwd: project, env: envWithoutGit() });
      await put(project, GUIDE, 'MY TEXT\n');
      // init only replaces something when there is a .claude/
      await put(project, AGENT, 'MY TEXT\n');

      expect((await command(lab)(project)).failure).toBeNull();

      const [folder = ''] = await backupFolders(project);
      expect(await text(project, '.gitignore')).toContain(pattern);
      execFileSync('git', ['check-ignore', '-q', folder], { cwd: project, env: envWithoutGit() });
    },
    SLOW_TEST_MS
  );

  it(
    'names at most ten replaced files, and where they are',
    async () => {
      const project = await lab.project('installed');
      const agents = (await readdir(join(project, '.claude/agents')))
        .filter((name) => name.endsWith('.md'))
        .slice(0, 12);
      for (const name of agents) await edit(project, `.claude/agents/${name}`, 'MY TEXT');

      const { output } = await lab.update()(project);

      const [folder = ''] = await backupFolders(project);
      const start = output.findIndex((line) => line.includes('previous versions'));
      expect(output[start]).toContain('12');
      expect(output[start]).toContain(join(folder, 'retired'));
      expect(output.slice(start + 1, start + 11).every((l) => l.includes('.claude/agents/'))).toBe(
        true
      );
      expect(output[start + 11]).toContain(i18n.t('cli.update.andMore', { count: '2' }));
    },
    SLOW_TEST_MS
  );

  it(
    'update --all names them for each project',
    async () => {
      const project = await lab.project('installed');
      await edit(project, AGENT, 'MY TEXT');
      // Without the projects of the other tests, which --all would update as well
      _setRegistryDirForTesting(join(lab.root, 'registry-of-one'));
      await registerProject(project, '2.0.0');
      const home = process.env.HOME;
      process.env.HOME = lab.root;
      const { output } = await lab.run(project, async () => {
        await updateCommand({ all: true, skipSelf: true }, () => ({
          checked: false,
          currentVersion: '0.0.0',
          latestVersion: null,
          updateAvailable: false,
          usedCache: false,
        }));
      });
      process.env.HOME = home;
      _setRegistryDirForTesting(join(lab.root, 'registry'));

      const [folder = ''] = await backupFolders(project);
      expect(output).toContain(
        i18n.t('cli.replacedFiles.saved', { count: '1', path: join(project, folder, 'retired') })
      );
      expect(output).toContain(`  - ${AGENT} -> claude/agents/lang-python-expert.md`);
    },
    SLOW_TEST_MS
  );

  const failing: [string, (l: LossLab) => Command][] = [
    ['init', (l) => l.init],
    ['init --from-snapshot', (l) => l.snapshot],
    ['update', (l) => l.update()],
  ];
  it.skipIf(asRoot).each(failing)(
    'is named by a run that fails as well: %s',
    async (name, command) => {
      const project = await lab.project('installed');
      const first = name === 'init' ? TESTS_CONFIG : AGENT;
      await edit(project, first, 'MY TEXT');
      // A file that cannot be replaced, in a folder that init does not move away
      const blocked = name === 'init' ? 'guides' : GUIDE;
      if (name === 'init') {
        await edit(project, GUIDE, 'MY GUIDE');
        await chmod(join(project, 'guides/agent-eval'), 0o555);
        await chmod(join(project, 'guides'), 0o555);
      } else {
        await edit(project, GUIDE, 'MY GUIDE');
        await chmod(join(project, GUIDE), 0o444);
      }

      const { failure, output } = await command(lab)(project);
      for (const path of ['guides', 'guides/agent-eval']) await chmod(join(project, path), 0o755);

      expect(failure).toContain(blocked);
      expect(await holding(project, 'MY GUIDE')).toEqual([GUIDE]);
      expect(output.some((line) => line.startsWith(`  - ${first} -> `))).toBe(true);
    },
    SLOW_TEST_MS
  );

  it(
    'holds both a CLAUDE.md and a CLAUDE.md.backup of one folder',
    async () => {
      const project = await lab.project('empty');
      const snapshot = join(lab.root, 'snapshot');
      const names = ['CLAUDE.md', 'CLAUDE.md.backup'].map((name) => `guides/agent-eval/${name}`);
      try {
        for (const path of names) {
          await put(snapshot, path, 'theirs\n');
          await put(project, path, `mine: ${path}\n`);
        }
        expect((await lab.snapshot(project)).failure).toBeNull();
        for (const path of names) {
          expect(await holding(project, `mine: ${path}\n`)).toHaveLength(1);
          expect(await text(project, path)).toBe('theirs\n');
        }
      } finally {
        for (const path of names) await rm(join(snapshot, path), { force: true });
      }
    },
    SLOW_TEST_MS
  );
});
