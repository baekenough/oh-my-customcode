/**
 * `update --all` runs the update on every registered project and lets the content decide, so a
 * failed, partial or interrupted run repairs itself (#2127). The report states what happened. Uses
 * the real registry under a temporary HOME.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { doctorCommand } from '../../../src/cli/doctor.js';
import { initAction } from '../../../src/cli/init.js';
import { listCommand } from '../../../src/cli/list.js';
import { updateCommand } from '../../../src/cli/update.js';
import * as codexInstaller from '../../../src/core/codex-installer.js';
import type { OmccConfig } from '../../../src/core/config.js';
import { install } from '../../../src/core/installer.js';
import * as lockfileModule from '../../../src/core/lockfile.js';
import {
  _setRegistryDirForTesting,
  readRegistry,
  registerProject,
} from '../../../src/core/registry.js';
import { type UpdateOptions, update } from '../../../src/core/updater.js';
import { i18n, initI18n } from '../../../src/i18n/index.js';
import * as fsUtils from '../../../src/utils/fs.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';
import { putLockfile } from '../../helpers/lockfile-file.js';

const CONFIG = '.omcustomrc.json';
const SKILL = '.claude/skills/dev-review/SKILL.md';
const HOOK = '.claude/hooks/scripts/stage-blocker.sh';
const SLOW_TEST_MS = 60_000;

let home: string;
let project: string;
let latest: string;
let lines: string[];
let spies: Array<{ mockRestore: () => void }>;
let cwd: string;
let originalHome: string | undefined;
let originalExitCode: typeof process.exitCode;

const config = async (): Promise<OmccConfig> =>
  JSON.parse(await readFile(join(project, CONFIG), 'utf-8'));
const run = (options: Partial<UpdateOptions> = {}) => update({ targetDir: project, ...options });
const batch = (options: Parameters<typeof updateCommand>[0] = {}) =>
  updateCommand({ ...options, all: true, skipSelf: true }, () => ({
    checked: false,
    currentVersion: '0.0.0',
    latestVersion: null,
    updateAvailable: false,
    usedCache: false,
  }));

const INDEX = '.claude/rules/index.yaml';
const sha = (content: string): string => createHash('sha256').update(content).digest('hex');
const output = (): string => lines.join('\n');
const text = (path: string): Promise<string> => readFile(join(project, path), 'utf-8');
const shipped = (path: string): Promise<string> => readFile(resolveTemplatePath(path), 'utf-8');
const done = (updated: number, unchanged: number, failed: number): string =>
  i18n.t('cli.update.allDone', {
    updated: String(updated),
    unchanged: String(unchanged),
    failed: String(failed),
  });

/** What an older release leaves behind: other content, recorded in the lockfile as its own. */
async function leftByOlderRelease(path: string): Promise<void> {
  await writeFile(join(project, path), 'from an older release\n');
  const lockfile = await lockfileModule.readLockfile(project);
  if (!lockfile) throw new Error('no lockfile');
  lockfile.files[path].templateHash = sha('from an older release\n');
  await putLockfile(project, lockfile);
}

async function editConfig(change: (current: OmccConfig) => void): Promise<void> {
  const current = await config();
  change(current);
  await writeFile(join(project, CONFIG), JSON.stringify(current));
}

/** An installed project recorded at an old version, as an earlier release left it. */
async function installedAt(version: string, records: 'none' | 'kept'): Promise<void> {
  await install({ targetDir: project, language: 'en' });
  await run();
  await editConfig((current) => {
    current.version = version;
    if (records === 'none') current.componentVersions = {};
  });
  await registerProject(project, version);
}

beforeEach(async () => {
  await initI18n('en');
  lines = [];
  const record = (...args: unknown[]): void => {
    lines.push(args.join(' '));
  };
  spies = [
    spyOn(codexInstaller, 'isCodexInstalled').mockReturnValue(true),
    spyOn(codexInstaller, 'installCodex').mockReturnValue(false),
    spyOn(console, 'log').mockImplementation(record),
    spyOn(console, 'warn').mockImplementation(record),
    spyOn(console, 'error').mockImplementation(record),
    spyOn(console, 'info').mockImplementation(record),
    spyOn(process.stdout, 'write').mockImplementation(() => true),
  ];
  cwd = process.cwd();
  originalHome = process.env.HOME;
  originalExitCode = process.exitCode;
  home = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-batch-')));
  process.env.HOME = home;
  _setRegistryDirForTesting(join(home, '.registry'));
  project = join(home, 'project');
  await mkdir(project);
  latest = JSON.parse(await readFile(resolveTemplatePath('manifest.json'), 'utf-8')).version;
});

afterEach(async () => {
  process.chdir(cwd);
  process.env.HOME = originalHome;
  process.exitCode = originalExitCode ?? 0;
  _setRegistryDirForTesting(undefined);
  for (const spy of spies) spy.mockRestore();
  await rm(home, { recursive: true, force: true });
});

describe('update --all runs every registered project', () => {
  it(
    'leaves an unchanged project alone and says it is up to date',
    async () => {
      await installedAt(latest, 'kept');
      const paths = [CONFIG, '.omcustom.lock.json', SKILL, 'CLAUDE.md'];
      const mtimes = async () =>
        Promise.all(paths.map(async (path) => (await stat(join(project, path))).mtimeMs));
      const before = await mtimes();
      const registry = await readRegistry();
      await batch();
      expect(await mtimes()).toEqual(before);
      expect(await readRegistry()).toEqual(registry);
      expect(output()).toContain(i18n.t('cli.update.allProjectUpToDate'));
      expect(output()).toContain(done(0, 1, 0));
    },
    SLOW_TEST_MS
  );

  it.each([
    ['a skill', 'skills', SKILL],
    ['a hook script', 'hooks', HOOK],
  ])(
    'restores %s that an older release put back between partial runs',
    async (_name, component, path) => {
      await installedAt('0.1.0', 'none');
      await batch({ skills: true, hooks: true });
      await leftByOlderRelease(path);
      await batch({ rules: true, agents: true, guides: true, contexts: true });
      await batch();
      expect(await text(path)).toBe(await shipped(path));
      expect(output()).toContain(
        i18n.t('cli.update.allProjectUpdatedComponents', { components: component })
      );
    },
    SLOW_TEST_MS
  );

  it(
    'retries a failed component',
    async () => {
      await installedAt('0.1.0', 'none');
      await writeFile(join(project, SKILL), 'short\n');
      await chmod(join(project, SKILL), 0o000);
      await batch();
      expect(output()).toContain(done(0, 0, 1));
      await chmod(join(project, SKILL), 0o644);
      await batch();
      expect(await text(SKILL)).toBe(await shipped(SKILL));
    },
    SLOW_TEST_MS
  );

  it(
    'reports a rules index that cannot be written as a failure of rules, and repairs it next time',
    async () => {
      await installedAt(latest, 'kept');
      await rm(join(project, INDEX));
      await chmod(join(project, '.claude/rules'), 0o555);
      await batch();
      await chmod(join(project, '.claude/rules'), 0o755);
      expect(output()).toContain('Failed to update rules: the rules index was not written');
      expect(output()).toContain(done(0, 0, 1));
      expect(Object.keys((await config()).componentVersions ?? {})).not.toContain('rules');
      await batch();
      expect(await text(INDEX)).toBe(await shipped(INDEX));
    },
    SLOW_TEST_MS
  );

  it(
    'records nothing for a run that stops before the lockfile is written',
    async () => {
      await installedAt('0.1.0', 'none');
      await rm(join(project, INDEX));
      const before = await text(CONFIG);
      spies.push(
        spyOn(lockfileModule, 'generateAndWriteLockfileForDir').mockRejectedValue(
          new Error('interrupted')
        )
      );
      const result = await run();
      expect(result.success).toBe(false);
      expect(await text(CONFIG)).toBe(before);
    },
    SLOW_TEST_MS
  );

  it(
    'repairs a project that records everything as current but lacks a file',
    async () => {
      await installedAt(latest, 'kept');
      await rm(join(project, INDEX));
      await batch();
      expect(await text(INDEX)).toBe(await shipped(INDEX));
    },
    SLOW_TEST_MS
  );

  it(
    'reports a version change only once, when the recorded version changed',
    async () => {
      await installedAt('0.1.0', 'none');
      await batch({ skills: true });
      const change = i18n.t('cli.update.allProjectUpdated', { from: '0.1.0', to: latest });
      expect(output()).toContain(change);
      expect(output()).toContain(
        i18n.t('cli.update.allProjectUpdatedComponents', { components: 'skills' })
      );
      expect((await config()).version).toBe(latest);
      lines = [];
      await batch({ skills: true });
      expect(output()).toContain(i18n.t('cli.update.allProjectUpToDate'));
      expect(output()).not.toContain('→');
      expect(output()).toContain(done(0, 1, 0));
    },
    SLOW_TEST_MS
  );

  it(
    'does not claim a version change on a dry run',
    async () => {
      await installedAt('0.1.0', 'none');
      const before = await text(CONFIG);
      await batch({ dryRun: true });
      expect(output()).not.toContain('→');
      expect(output()).toContain(
        i18n.t('cli.update.allDryRunDone', { updated: '1', unchanged: '0', failed: '0' })
      );
      expect(await text(CONFIG)).toBe(before);
    },
    SLOW_TEST_MS
  );

  it(
    'skips a project newer than the CLI without counting a failure',
    async () => {
      await installedAt('99.0.0', 'kept');
      const before = await text(CONFIG);
      await batch();
      expect(output()).toContain('Downgrade prevented');
      expect(output()).toContain(done(0, 0, 0));
      expect(await text(CONFIG)).toBe(before);
    },
    SLOW_TEST_MS
  );

  it(
    'list and doctor work on a partly updated project',
    async () => {
      await installedAt('0.1.0', 'none');
      await run({ components: ['skills'] });
      process.chdir(project);
      expect((await listCommand('all', {})).success).toBe(true);
      const result = await doctorCommand();
      expect(result.checks.map((check) => check.name)).not.toContain('Config');
    },
    SLOW_TEST_MS
  );
});

describe('init', () => {
  it(
    'ignores an unknown field, whatever its value',
    async () => {
      await writeFile(join(project, CONFIG), '{"pendingComponents":5}');
      process.chdir(project);
      const result = await initAction({ yes: true });
      expect(result.success).toBe(true);
      expect(result.failed).toBeUndefined();
      expect((await config()).version).toBe(latest);
    },
    SLOW_TEST_MS
  );

  it.each([
    [
      'a component cannot be copied',
      async (): Promise<void> => {
        const copy = fsUtils.copyDirectory;
        spies.push(
          spyOn(fsUtils, 'copyDirectory').mockImplementation(async (src, dest, options) => {
            if (dest.endsWith('.claude/rules')) throw new Error('cannot copy');
            await copy(src, dest, options);
          })
        );
      },
    ],
    [
      // The test config is written after the components: its parent is a file
      'the install stops after it started',
      (): Promise<void> => writeFile(join(project, 'tests'), 'not a directory'),
    ],
  ])(
    'exits non-zero when %s',
    async (_name, block) => {
      await block();
      process.chdir(project);
      const result = await initAction({ yes: true });
      expect(result.failed).toBe(true);
      expect(process.exitCode).toBe(1);
    },
    SLOW_TEST_MS
  );
});
