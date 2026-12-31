/**
 * What `update` may write to and what it reports (#2127): `--all` writes only to registered
 * projects, a project newer than this CLI is never written, and a repair that could not be written
 * is reported as failed. Uses the real registry under a temporary HOME.
 */

import { afterEach, beforeEach, describe, expect, it, onTestFinished, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { printUpdateResults, updateCommand } from '../../../src/cli/update.js';
import * as codexInstaller from '../../../src/core/codex-installer.js';
import { install } from '../../../src/core/installer.js';
import * as lockfileModule from '../../../src/core/lockfile.js';
import {
  _setRegistryDirForTesting,
  readRegistry,
  registerProject,
  unregisterProject,
} from '../../../src/core/registry.js';
import * as retiredPaths from '../../../src/core/retired-template-paths.js';
import * as retiredModule from '../../../src/core/retired-template-paths.js';
import { installFromSnapshot } from '../../../src/core/snapshot.js';
import { type UpdateOptions, update } from '../../../src/core/updater.js';
import { i18n, initI18n } from '../../../src/i18n/index.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';
import { putLockfile } from '../../helpers/lockfile-file.js';

const CONFIG = '.omcustomrc.json';
const LOCKFILE = '.omcustom.lock.json';
const SETTINGS = '.claude/settings.local.json';
const GUIDE = 'guides/agent-eval/README.md';
const RETIRED = '.claude/contexts/retired-by-test.md';
const NEWER = '9.9.9';
const SLOW_TEST_MS = 60_000;

let home: string;
let project: string;
let runner: string;
let latest: string;
let lines: string[];
let spies: Array<{ mockRestore: () => void }>;
let locked: string[];
let cwd: string;
let originalHome: string | undefined;
let originalExitCode: typeof process.exitCode;

const sha = (content: string): string => createHash('sha256').update(content).digest('hex');
const at = (path: string): string => join(project, path);
const text = (path: string): Promise<string> => readFile(at(path), 'utf-8');
const json = async (path: string): Promise<Record<string, unknown>> => JSON.parse(await text(path));
const put = async (path: string, content: string): Promise<void> => {
  await mkdir(dirname(at(path)), { recursive: true });
  await writeFile(at(path), content);
};
const editJson = async (
  path: string,
  change: (current: Record<string, unknown>) => void
): Promise<void> => {
  const current = await json(path);
  change(current);
  await writeFile(at(path), JSON.stringify(current, null, 2));
};
const run = (options: Partial<UpdateOptions> = {}) => update({ targetDir: project, ...options });
const batch = (options: Parameters<typeof updateCommand>[0] = {}) =>
  updateCommand({ ...options, all: true, skipSelf: true }, () => ({
    checked: false,
    currentVersion: '0.0.0',
    latestVersion: null,
    updateAvailable: false,
    usedCache: false,
  }));
const output = (): string => lines.join('\n');
const done = (updated: number, unchanged: number, failed: number): string =>
  i18n.t('cli.update.allDone', {
    updated: String(updated),
    unchanged: String(unchanged),
    failed: String(failed),
  });

/** Every file under the project with its content hash and modification time. */
async function fingerprint(dir: string = project): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await walk(path);
      else found[path] = `${sha(await readFile(path, 'utf-8'))} ${(await stat(path)).mtimeMs}`;
    }
  };
  await walk(dir);
  return found;
}

/** An up-to-date, registered project. */
async function installed(): Promise<void> {
  await install({ targetDir: project, language: 'en' });
  await run();
  await registerProject(project, latest);
}

/** Make a path unwritable until the end of the test. */
async function lock(path: string, mode: number): Promise<void> {
  locked.push(at(path));
  await chmod(at(path), mode);
}

beforeEach(async () => {
  await initI18n('en');
  lines = [];
  locked = [];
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
  home = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-safety-')));
  process.env.HOME = home;
  _setRegistryDirForTesting(join(home, '.registry'));
  project = join(home, 'project');
  runner = join(home, 'runner');
  await mkdir(project);
  await mkdir(runner);
  process.chdir(runner);
  latest = JSON.parse(await readFile(resolveTemplatePath('manifest.json'), 'utf-8')).version;
});

afterEach(async () => {
  for (const path of locked) await chmod(path, 0o755).catch(() => undefined);
  process.chdir(cwd);
  process.env.HOME = originalHome;
  process.exitCode = originalExitCode ?? 0;
  _setRegistryDirForTesting(undefined);
  for (const spy of spies) spy.mockRestore();
  await rm(home, { recursive: true, force: true });
});

describe('update --all writes only to registered projects', () => {
  /** A copy of an install that was never registered, with an edited guide. */
  async function unregisteredCopy(): Promise<void> {
    await installed();
    await unregisterProject(project);
    await put(GUIDE, 'MY NOTES\n');
  }

  it.each([
    { registry: 'that never had an entry', gone: false, dryRun: false },
    { registry: 'whose only folder is gone', gone: true, dryRun: false },
    { registry: 'that never had an entry (dry run)', gone: false, dryRun: true },
  ])(
    'with a registry $registry, a found folder is named and left alone',
    async ({ gone, dryRun }) => {
      await unregisteredCopy();
      if (gone) await registerProject(join(home, 'gone'), latest);
      const before = await fingerprint();

      await batch({ dryRun });

      expect(await fingerprint()).toEqual(before);
      expect((await readRegistry()).projects).toEqual({});
      expect(output()).toContain(i18n.t('cli.update.allFoundUnregistered', { path: project }));
      expect(output()).toContain('omcustom update');
      expect(output()).not.toContain(done(1, 0, 0));
    },
    SLOW_TEST_MS
  );

  it(
    'leaves the current folder alone when it is not registered',
    async () => {
      await unregisteredCopy();
      process.chdir(project);
      const before = await fingerprint();

      await batch();

      expect(await fingerprint()).toEqual(before);
      expect((await readRegistry()).projects).toEqual({});
    },
    SLOW_TEST_MS
  );
});

type Source = (version: string) => Promise<void>;

const setLockfile =
  (field: string): Source =>
  (version) =>
    editJson(LOCKFILE, (current) => {
      current[field] = version;
    });

const SOURCES: Array<{ source: string; set: Source }> = [
  {
    source: 'the config version',
    set: (version) =>
      editJson(CONFIG, (current) => {
        current.version = version;
      }),
  },
  {
    source: 'a component version',
    set: (version) =>
      editJson(CONFIG, (current) => {
        current.componentVersions = { skills: version };
      }),
  },
  { source: 'the lockfile version', set: setLockfile('version') },
  { source: 'the lockfile templateVersion', set: setLockfile('templateVersion') },
  { source: 'the lockfile generatorVersion', set: setLockfile('generatorVersion') },
  { source: 'the registry entry', set: (version) => registerProject(project, version) },
];

describe('a project newer than this CLI is never written', () => {
  /** What a team snapshot gives: the files of the provider folder, the guides and CLAUDE.md. */
  async function snapshotOfAnInstall(): Promise<string> {
    const snapshot = join(home, 'snapshot');
    await mkdir(snapshot);
    for (const name of ['.claude', 'guides', 'CLAUDE.md']) {
      await cp(at(name), join(snapshot, name), { recursive: true });
    }
    return snapshot;
  }

  it.each(SOURCES)(
    '$source alone blocks single, --force, --dry-run and --all',
    async ({ set }) => {
      await installed();
      await set(NEWER);
      await put(GUIDE, 'MY NOTES\n');
      const before = await fingerprint();

      for (const options of [
        {},
        { force: true },
        { forceOverwriteAll: true },
        { dryRun: true },
        { components: ['guides' as const] },
      ]) {
        const result = await run(options);
        expect(result.downgradeBlocked).toBe(true);
        expect(result.error).toContain(`v${NEWER}`);
      }
      await batch();
      await batch({ force: true });

      expect(await fingerprint()).toEqual(before);
      expect(output()).toContain('Downgrade prevented');
    },
    SLOW_TEST_MS
  );

  it(
    'a value that is not a version does not block',
    async () => {
      await installed();
      await setLockfile('version')('zzz');
      await setLockfile('templateVersion')('99');
      await registerProject(project, 'unknown');

      expect((await run()).downgradeBlocked).toBeUndefined();
    },
    SLOW_TEST_MS
  );

  it(
    'a snapshot installed by a newer release, without a config, is left alone',
    async () => {
      await installed();
      const snapshot = await snapshotOfAnInstall();
      project = join(home, 'from-snapshot');
      await mkdir(project);
      await installFromSnapshot(project, snapshot, {});
      // What the newer release records
      await setLockfile('version')(NEWER);
      await registerProject(project, NEWER);
      await put(GUIDE, 'MY NOTES\n');
      const before = await fingerprint();

      await batch({ dryRun: true });
      await batch();

      expect(await fingerprint()).toEqual(before);
      expect(existsSync(at(CONFIG))).toBe(false);
      expect((await readRegistry()).projects[project]?.version).toBe(NEWER);
    },
    SLOW_TEST_MS
  );

  it(
    'a snapshot install records its version in an existing config, and makes none',
    async () => {
      await installed();
      const snapshot = await snapshotOfAnInstall();
      await editJson(CONFIG, (current) => {
        current.version = '0.0.1';
        current.language = 'ko';
      });

      expect((await installFromSnapshot(project, snapshot, {})).success).toBe(true);

      expect(await json(CONFIG)).toMatchObject({ version: latest, language: 'ko' });
    },
    SLOW_TEST_MS
  );
});

interface Repair {
  repair: string;
  /** Make the project need the repair */
  breakIt: () => Promise<void>;
  /** The path whose mode makes the write fail */
  blocked: [string, number];
  /** Whether the repair is in place */
  repaired: () => Promise<boolean>;
}

const settings = async () =>
  (await json(SETTINGS)) as {
    hooks?: unknown;
    statusLine: { command: string; refreshInterval?: number };
  };
const editSettings = (change: (current: Awaited<ReturnType<typeof settings>>) => void) =>
  editJson(SETTINGS, (current) => change(current as Awaited<ReturnType<typeof settings>>));

/** A leftover of an earlier release that update moves into the backup. */
async function retiredLeftover(onDisk: boolean): Promise<void> {
  if (onDisk) await put(RETIRED, 'retired\n');
  const lockfile = await lockfileModule.readLockfile(project);
  if (!lockfile) throw new Error('no lockfile');
  lockfile.files[RETIRED] = { templateHash: sha('retired\n'), size: 8, component: 'contexts' };
  await putLockfile(project, lockfile);
  spies.push(
    spyOn(retiredPaths, 'loadRetiredTemplatePaths').mockResolvedValue([
      { path: RETIRED, sha256: [sha('retired\n')] },
    ])
  );
}

const matchesShipped = async (path: string): Promise<boolean> =>
  (await text(path)) === (await readFile(resolveTemplatePath(path), 'utf-8'));

const REPAIRS: Repair[] = [
  {
    repair: 'hook registration',
    breakIt: () =>
      editSettings((current) => {
        delete current.hooks;
      }),
    blocked: [SETTINGS, 0o444],
    repaired: async () => (await settings()).hooks !== undefined,
  },
  {
    repair: 'status line refreshInterval',
    breakIt: () =>
      editSettings((current) => {
        delete current.statusLine.refreshInterval;
      }),
    blocked: [SETTINGS, 0o444],
    repaired: async () => (await settings()).statusLine.refreshInterval === 10,
  },
  {
    repair: 'old command rewrite',
    breakIt: () =>
      editSettings((current) => {
        current.statusLine.command = '.claude/statusline.sh';
      }),
    blocked: [SETTINGS, 0o444],
    repaired: async () => (await settings()).statusLine.command !== '.claude/statusline.sh',
  },
  {
    repair: 'retired RTK file',
    breakIt: () => put('.claude/hooks/scripts/rtk-intercept.sh', '#!/bin/sh\n'),
    blocked: ['.claude/hooks/scripts', 0o555],
    repaired: async () => !existsSync(at('.claude/hooks/scripts/rtk-intercept.sh')),
  },
  {
    repair: 'retired leftover',
    breakIt: () => retiredLeftover(true),
    blocked: ['.claude/contexts', 0o555],
    repaired: async () => !existsSync(at(RETIRED)),
  },
  {
    repair: 'deprecated file',
    breakIt: async () => {
      const path = '.claude/rules/SHOULD-agent-teams.md';
      await put(path, 'old\n');
      const entry = { path, reason: 'Renamed', since: '0.17.0', sha256: [sha('old\n')] };
      const spy = spyOn(retiredModule, 'loadDeprecatedFiles').mockResolvedValue([entry]);
      onTestFinished(() => spy.mockRestore());
    },
    blocked: ['.claude/rules', 0o555],
    repaired: async () => !existsSync(at('.claude/rules/SHOULD-agent-teams.md')),
  },
  {
    repair: '.mcp.json server entry',
    breakIt: () =>
      put(
        '.mcp.json',
        JSON.stringify({
          mcpServers: {
            'ontology-rag': {
              type: 'stdio',
              command: '.venv/bin/python',
              args: ['-m', 'ontology_rag.mcp_server'],
              env: { ONTOLOGY_DIR: '.claude/ontology' },
            },
          },
        })
      ),
    blocked: ['.mcp.json', 0o444],
    repaired: async () => !(await text('.mcp.json')).includes('ontology-rag'),
  },
  {
    repair: 'root file',
    breakIt: () => put('.claude/statusline.sh', 'old\n'),
    blocked: ['.claude/statusline.sh', 0o444],
    repaired: () => matchesShipped('.claude/statusline.sh'),
  },
  {
    repair: 'entry document',
    breakIt: async () => put('CLAUDE.md', (await text('CLAUDE.md')).replace(/\n## .*\n/, '\n')),
    blocked: ['CLAUDE.md', 0o444],
    repaired: async () => /\n## .*\n/.test(await text('CLAUDE.md')),
  },
  {
    repair: 'lockfile leftover entry',
    breakIt: () => retiredLeftover(false),
    blocked: [LOCKFILE, 0o444],
    repaired: async () => !(await text(LOCKFILE)).includes(RETIRED),
  },
  {
    repair: 'lockfile after a component copy',
    // What an older release leaves behind: other content, recorded in the lockfile as its own
    breakIt: async () => {
      await put(GUIDE, 'from an older release\n');
      const lockfile = await lockfileModule.readLockfile(project);
      if (!lockfile) throw new Error('no lockfile');
      lockfile.files[GUIDE].templateHash = sha('from an older release\n');
      await putLockfile(project, lockfile);
    },
    blocked: [LOCKFILE, 0o444],
    repaired: () => matchesShipped(GUIDE),
  },
];

describe('a repair is reported by whether it was written', () => {
  it.each(REPAIRS)(
    '$repair, writable: repaired and counted as updated',
    async ({ breakIt, repaired }) => {
      await installed();
      await breakIt();
      expect((await run({ dryRun: true })).failedRepairs).toBeUndefined();

      await batch();

      expect(output()).toContain(done(1, 0, 0));
      expect(await repaired()).toBe(true);
    },
    SLOW_TEST_MS
  );

  it.each(REPAIRS)(
    '$repair, not writable: counted as failed, in the batch and alone',
    async ({ breakIt, blocked }) => {
      await installed();
      await breakIt();
      await lock(...blocked);

      await batch();

      expect(output()).toContain(done(0, 0, 1));
      expect(output()).not.toContain(i18n.t('cli.update.allProjectRepaired'));
      expect(output()).not.toContain('✓ updated');
      // As for a failed component
      expect(process.exitCode).toBe(1);

      lines = [];
      const result = await run();
      printUpdateResults(result);

      expect(result.success).toBe(true);
      expect(result.failedRepairs?.length).toBeGreaterThan(0);
      // Once: in the warning that also says what to do, or else in a line of its own
      const repair = result.failedRepairs?.[0] ?? '';
      const line = i18n.t('cli.update.repairFailed', { repair });
      const advice = result.repairAdvice?.[repair];
      expect(output()).toContain(advice ?? line);
      if (advice !== undefined) expect(output()).not.toContain(line);
      expect(result.rewrittenRootFiles ?? []).not.toContain(blocked[0]);
      expect(output()).not.toContain('Update complete');
      expect(output()).not.toContain('Updated from');
    },
    SLOW_TEST_MS
  );

  it(
    'hooks that cannot be checked are a failure even when nothing else is pending',
    async () => {
      await installed();
      await put('.claude/settings.json', '{');
      await editSettings((current) => {
        delete current.hooks;
      });
      expect((await run({ dryRun: true })).failedRepairs).toBeUndefined();

      await batch();

      expect(output()).toContain(done(0, 0, 1));
      expect(output()).not.toContain(i18n.t('cli.update.allProjectUpToDate'));
    },
    SLOW_TEST_MS
  );

  it(
    'a run that writes files says nothing of success when a repair failed',
    async () => {
      await installed();
      await editJson(CONFIG, (current) => {
        current.version = '0.0.1';
      });
      await editSettings((current) => {
        delete current.statusLine.refreshInterval;
      });
      await lock(SETTINGS, 0o444);
      lines = [];

      const result = await run();

      expect(result.failedRepairs?.length).toBeGreaterThan(0);
      expect(output()).not.toContain('Updated from');
    },
    SLOW_TEST_MS
  );
});
