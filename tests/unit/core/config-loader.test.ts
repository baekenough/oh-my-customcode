/**
 * The one config loader (#2127): a file that is there is read, validated and migrated in memory, or
 * every entry point stops without changing anything. The table lists what each input must do.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { doctorCommand } from '../../../src/cli/doctor.js';
import { initAction } from '../../../src/cli/init.js';
import { listCommand } from '../../../src/cli/list.js';
import * as projects from '../../../src/cli/projects.js';
import { updateCommand } from '../../../src/cli/update.js';
import * as codexInstaller from '../../../src/core/codex-installer.js';
import {
  ConfigUnreadableError,
  getDefaultConfig,
  loadConfig,
  type OmccConfig,
  saveConfig,
} from '../../../src/core/config.js';
import { install } from '../../../src/core/installer.js';
import { _setRegistryDirForTesting } from '../../../src/core/registry.js';
import { installFromSnapshot } from '../../../src/core/snapshot.js';
import { type UpdateOptions, update } from '../../../src/core/updater.js';
import { initI18n } from '../../../src/i18n/index.js';

const CONFIG = '.omcustomrc.json';
const SETTINGS = '.claude/settings.local.json';
const SKILL = '.claude/skills/dev-review/SKILL.md';
const GUIDE = 'guides/agent-eval/README.md';
const EDIT = 'edited by the user\n';
const SLOW_TEST_MS = 60_000;
const NO_VERSION_CHECK = () => ({
  checked: false,
  currentVersion: '0.0.0',
  latestVersion: null,
  updateAvailable: false,
  usedCache: false,
});

let root: string;
let project: string;
let snapshot: string;
let cwd: string;
let spies: Array<{ mockRestore: () => void }> = [];
const originalExitCode = process.exitCode;

const read = (path: string): Promise<string> => readFile(join(project, path), 'utf-8');

/** Every file, directory and link of the project with its content and mtime. */
async function state(directory = project, prefix = ''): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(directory, entry.name);
    const stats = await lstat(full);
    let content = 'directory';
    if (stats.isSymbolicLink()) content = `link ${await readlink(full)}`;
    else if (stats.isFile()) {
      content = await readFile(full).then(
        (bytes) => createHash('sha256').update(bytes).digest('hex'),
        () => 'unreadable'
      );
    }
    result[path] = `${content} ${stats.mode} ${stats.mtimeMs}`;
    if (entry.isDirectory()) Object.assign(result, await state(full, path));
  }
  return result;
}

const run = (options: Partial<UpdateOptions> = {}) => update({ targetDir: project, ...options });

const batch = (options: Parameters<typeof updateCommand>[0]) =>
  updateCommand({ ...options, skipSelf: true }, NO_VERSION_CHECK);

/** Each way a user reaches the config. Every one must leave an unreadable project alone. */
const ENTRY_POINTS: Array<[string, () => Promise<unknown>]> = [
  ['init', () => initAction({ yes: true })],
  ['init --from-snapshot', () => initAction({ fromSnapshot: snapshot })],
  ['installFromSnapshot', () => installFromSnapshot(project, snapshot, {})],
  ['install', () => install({ targetDir: project, language: 'en', backup: true })],
  ['update', () => run()],
  ['update --dry-run', () => run({ dryRun: true })],
  ['update --force', () => run({ force: true, backup: true })],
  ['update --force-overwrite-all', () => run({ forceOverwriteAll: true })],
  ['update --all', () => batch({ all: true })],
  ['doctor', () => doctorCommand()],
  ['doctor --fix', () => doctorCommand({ fix: true })],
  ['list', () => listCommand('all', {})],
];

beforeAll(async () => {
  await initI18n('en');
  root = await mkdtemp(join(tmpdir(), 'omcustom-config-loader-'));
  project = join(root, 'project');
  snapshot = join(root, 'snapshot');
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  cwd = process.cwd();
  _setRegistryDirForTesting(join(root, '.registry'));
  spies = [
    spyOn(codexInstaller, 'isCodexInstalled').mockReturnValue(true),
    spyOn(codexInstaller, 'installCodex').mockReturnValue(false),
    // The real codex writes into ~/.codex
    spyOn(codexInstaller, 'getCodexVersion').mockReturnValue(null),
    spyOn(console, 'log').mockImplementation(() => {}),
    spyOn(console, 'warn').mockImplementation(() => {}),
    spyOn(console, 'error').mockImplementation(() => {}),
    spyOn(console, 'info').mockImplementation(() => {}),
  ];
});

afterEach(() => {
  process.chdir(cwd);
  process.exitCode = originalExitCode ?? 0;
  _setRegistryDirForTesting(undefined);
  for (const spy of spies) spy.mockRestore();
});

/** An install whose hooks are not registered and which has a broken link: work for every command. */
async function damagedInstall(): Promise<void> {
  await rm(project, { recursive: true, force: true });
  await rm(snapshot, { recursive: true, force: true });
  await mkdir(project, { recursive: true });
  await install({ targetDir: project, language: 'en' });
  await cp(join(project, '.claude'), join(snapshot, '.claude'), { recursive: true });
  await cp(join(project, 'guides'), join(snapshot, 'guides'), { recursive: true });
  const settings = JSON.parse(await read(SETTINGS));
  delete settings.hooks;
  await writeFile(join(project, SETTINGS), JSON.stringify(settings));
  await mkdir(join(project, '.claude/skills/analysis/refs'), { recursive: true });
  await symlink(join(root, 'nowhere'), join(project, '.claude/skills/analysis/refs/broken'));
  await writeFile(join(project, SKILL), EDIT);
  await writeFile(join(project, GUIDE), EDIT);
}

/** A config that loads: everything a user can set, with values. */
function validConfig(): Record<string, unknown> {
  return {
    ...getDefaultConfig(),
    version: '0.1.0',
    domain: 'backend',
    preserveFiles: [SKILL, GUIDE],
    customComponents: [{ type: 'skill', name: 'own', path: '.claude/skills/own', managed: false }],
    preferences: { ...getDefaultConfig().preferences, autoRegisterHooks: false },
    agents: {},
    eval: { enabled: false, dbDriver: 'sqlite', sqlitePath: 'x.db', autoCollectOnStop: false },
  };
}

type Row = [
  name: string,
  content: (valid: Record<string, unknown>) => string,
  field: string | null,
];

const set =
  (key: string, value: unknown): Row[1] =>
  (valid) =>
    JSON.stringify({ ...valid, [key]: value });

/** `[field, bad value, reported field]`: a protective or chosen field, one bad value each. */
const BAD_FIELDS: Array<[string, unknown, string]> = [
  ['configVersion', '1', 'configVersion'],
  ['configVersion', null, 'configVersion'],
  ['version', true, 'version'],
  ['version', null, 'version'],
  ['language', 'fr', 'language'],
  ['language', null, 'language'],
  ['domain', 5, 'domain'],
  ['domain', null, 'domain'],
  ['sourceRepo', 5, 'sourceRepo'],
  ['sourceRepo', null, 'sourceRepo'],
  ['teamMode', 'yes', 'teamMode'],
  ['teamMode', null, 'teamMode'],
  ['preserveFiles', 'x', 'preserveFiles'],
  ['preserveFiles', {}, 'preserveFiles'],
  ['preserveFiles', null, 'preserveFiles'],
  ['preserveFiles', [SKILL, 42, GUIDE], 'preserveFiles[1]'],
  ['preserveFiles', [SKILL, {}], 'preserveFiles[1]'],
  ['preserveFiles', [SKILL, null], 'preserveFiles[1]'],
  ['preserveFiles', [SKILL, '../outside'], 'preserveFiles[1]'],
  ['preserveFiles', ['/etc/hosts'], 'preserveFiles[0]'],
  ['customComponents', {}, 'customComponents'],
  ['customComponents', null, 'customComponents'],
  ['customComponents', [null], 'customComponents[0]'],
  ['customComponents', [5], 'customComponents[0]'],
  ['customComponents', [{}], 'customComponents[0].path'],
  ['customComponents', [{ path: 5 }], 'customComponents[0].path'],
  ['customComponents', [{ path: '../x' }], 'customComponents[0].path'],
  ['customComponents', [{ path: SKILL, managed: 'no' }], 'customComponents[0].managed'],
  ['preferences', [], 'preferences'],
  ['preferences', null, 'preferences'],
  ['preferences', { autoRegisterHooks: 'false' }, 'preferences.autoRegisterHooks'],
  ['preferences', { autoRegisterHooks: null }, 'preferences.autoRegisterHooks'],
  ['preferences', { autoBackup: 1 }, 'preferences.autoBackup'],
  ['preferences', { confirmPrompts: 'no' }, 'preferences.confirmPrompts'],
  ['preferences', { colors: 'x' }, 'preferences.colors'],
  ['preferences', { showProgress: 'x' }, 'preferences.showProgress'],
  ['preferences', { logLevel: 'loud' }, 'preferences.logLevel'],
  ['autoUpdate', 5, 'autoUpdate'],
  ['autoUpdate', null, 'autoUpdate'],
  ['autoUpdate', { enabled: 'no' }, 'autoUpdate.enabled'],
  ['autoUpdate', { components: [1] }, 'autoUpdate.components[0]'],
  ['eval', 5, 'eval'],
  ['eval', null, 'eval'],
  ['eval', { enabled: 'no' }, 'eval.enabled'],
  ['agents', [], 'agents'],
  ['agents', null, 'agents'],
];

/** Bookkeeping: a wrong value is tolerated (it costs a reprocess, never user content). */
const TOLERATED: Array<[string, unknown]> = [
  ['componentVersions', 'x'],
  ['componentVersions', null],
  ['componentVersions', { skills: 5 }],
  ['installedComponents', 'x'],
  ['installedComponents', null],
  ['installedAt', 5],
  ['lastUpdated', null],
  ['pendingComponents', 5],
  // Entries that name nothing are ignored when applied, so they are no problem to load
  ['preserveFiles', ['', '/', './']],
  ['verifiedComponents', { skills: true }],
  ['anUnknownField', 1],
];

const FILE_ROWS: Row[] = [
  ['a valid file', (valid) => JSON.stringify(valid), null],
  ['a byte order mark', (valid) => `\uFEFF${JSON.stringify(valid)}`, null],
  ['CRLF line ends', (valid) => JSON.stringify(valid, null, 2).replace(/\n/g, '\r\n'), null],
  [
    'a byte order mark and CRLF',
    (v) => `\uFEFF${JSON.stringify(v, null, 2).replace(/\n/g, '\r\n')}`,
    null,
  ],
  ['an empty object', () => '{}', null],
  ['truncated JSON', (valid) => JSON.stringify(valid).slice(0, -1), ''],
  ['an empty file', () => '', ''],
  ['an array', () => '[]', '(file)'],
  ['null', () => 'null', '(file)'],
  ['a string', () => '"x"', '(file)'],
];

const UNREADABLE: Row[] = [
  ...FILE_ROWS.filter(([, , field]) => field !== null),
  ...BAD_FIELDS.map(
    ([key, value, field]): Row => [`${key}=${JSON.stringify(value)}`, set(key, value), field]
  ),
];

const READABLE: Row[] = [
  ...FILE_ROWS.filter(([, , field]) => field === null),
  ...TOLERATED.map(
    ([key, value]): Row => [`${key}=${JSON.stringify(value)}`, set(key, value), null]
  ),
];

describe('loader table', () => {
  beforeAll(damagedInstall, SLOW_TEST_MS);

  async function place(content: string): Promise<void> {
    await rm(join(project, CONFIG), { force: true });
    await writeFile(join(project, CONFIG), content);
  }

  it('a missing file gives the defaults', async () => {
    await rm(join(project, CONFIG), { force: true });
    expect(await loadConfig(project)).toEqual(getDefaultConfig());
  });

  it.each(READABLE)('loads and writes nothing: %s', async (_name, content) => {
    await place(content(validConfig()));
    const before = await state();
    await loadConfig(project);
    expect(await state()).toEqual(before);
  });

  it.each(UNREADABLE)('rejects and names the field: %s', async (_name, content, field) => {
    await place(content(validConfig()));
    const failure = await loadConfig(project).then(
      () => null,
      (error: unknown) => error
    );
    expect(failure).toBeInstanceOf(ConfigUnreadableError);
    expect((failure as ConfigUnreadableError).message).toContain(join(project, CONFIG));
    expect((failure as ConfigUnreadableError).field ?? '').toBe(field ?? '');
  });

  async function expectNothingChanged(): Promise<void> {
    process.chdir(project);
    spies.push(
      spyOn(projects, 'findProjects').mockResolvedValue([
        {
          name: 'project',
          path: project,
          version: '0.1.0',
          installedAt: null,
          updatedAt: null,
          status: 'outdated',
          detectionMethod: 'registry',
        },
      ])
    );
    const before = await state();
    for (const [name, entry] of ENTRY_POINTS) {
      process.exitCode = 0;
      await entry();
      expect([name, await state()]).toEqual([name, before]);
      // The commands that must report a failure to the shell
      if (name.startsWith('init') || name === 'update --all') {
        expect([name, process.exitCode]).toEqual([name, 1]);
      }
    }
  }

  it.each(UNREADABLE)(
    'no entry point changes a file: %s',
    async (_name, content) => {
      await place(content(validConfig()));
      await expectNothingChanged();
    },
    SLOW_TEST_MS
  );

  it(
    'no entry point changes a file: a file without read permission',
    async () => {
      await place(JSON.stringify(validConfig()));
      await chmod(join(project, CONFIG), 0o000);
      try {
        await expect(loadConfig(project)).rejects.toThrow(ConfigUnreadableError);
        await expectNothingChanged();
      } finally {
        await chmod(join(project, CONFIG), 0o644);
      }
    },
    SLOW_TEST_MS
  );

  it(
    'no entry point changes a file: a link that points nowhere',
    async () => {
      await rm(join(project, CONFIG), { force: true });
      await symlink(join(root, 'no-config'), join(project, CONFIG));
      try {
        await expect(loadConfig(project)).rejects.toThrow(ConfigUnreadableError);
        await expectNothingChanged();
      } finally {
        await rm(join(project, CONFIG), { force: true });
      }
    },
    SLOW_TEST_MS
  );
});

describe('a read-only config that a run would have to write', () => {
  async function readOnly(change: (config: Record<string, unknown>) => void): Promise<string> {
    await damagedInstall();
    const config = JSON.parse(await read(CONFIG));
    config.preserveFiles = [SKILL];
    change(config);
    await writeFile(join(project, CONFIG), JSON.stringify(config));
    // Work for update: a shipped file is missing
    await rm(join(project, '.claude/contexts/dev.md'));
    await chmod(join(project, CONFIG), 0o444);
    return read(CONFIG);
  }

  afterEach(async () => {
    await chmod(join(project, CONFIG), 0o644);
  });

  it.each([
    ['current format', (_: Record<string, unknown>) => {}],
    [
      'an older format',
      (config: Record<string, unknown>) => {
        config.configVersion = 0;
      },
    ],
  ])(
    'stops before the first change: %s',
    async (_name, change) => {
      const original = await readOnly(change);
      process.chdir(project);
      const before = await state();
      for (const options of [{}, { force: true, backup: true }, { forceOverwriteAll: true }]) {
        const result = await run(options);
        expect(result.success).toBe(false);
        expect(result.configError).toBe(true);
        expect(result.error).toContain(join(project, CONFIG));
      }
      expect((await install({ targetDir: project, language: 'en', backup: true })).success).toBe(
        false
      );
      expect((await run({ dryRun: true })).success).toBe(true);
      await doctorCommand();
      await listCommand('all', {});
      expect(await state()).toEqual(before);
      // These write other files, never the config
      await installFromSnapshot(project, snapshot, {});
      await doctorCommand({ fix: true });
      expect(await read(CONFIG)).toBe(original);
    },
    SLOW_TEST_MS
  );
});

describe('migration of an older format', () => {
  async function olderInstall(config: Partial<OmccConfig> = {}): Promise<string> {
    await damagedInstall();
    await run({ forceOverwriteAll: true });
    const current = JSON.parse(await read(CONFIG));
    await writeFile(
      join(project, CONFIG),
      JSON.stringify({ ...current, ...config, configVersion: 0 })
    );
    return read(CONFIG);
  }

  const noRegistration = { preferences: { autoRegisterHooks: false } } as Partial<OmccConfig>;

  async function removeRegistrations(): Promise<void> {
    const settings = JSON.parse(await read(SETTINGS));
    delete settings.hooks;
    await writeFile(join(project, SETTINGS), JSON.stringify(settings));
  }

  it(
    'keeps every value the file held, in memory and on disk',
    async () => {
      await olderInstall({
        ...noRegistration,
        autoUpdate: { enabled: true, checkIntervalHours: 1, autoApplyMinor: true },
      });
      await removeRegistrations();
      const loaded = await loadConfig(project);
      expect(loaded.configVersion).toBe(1);
      expect(loaded.preferences?.autoRegisterHooks).toBe(false);
      expect(loaded.autoUpdate?.enabled).toBe(true);
      const result = await run();
      expect(result.success).toBe(true);
      expect(result.hookRegistration).toBeUndefined();
      expect(JSON.parse(await read(SETTINGS)).hooks).toBeUndefined();
      const written = JSON.parse(await read(CONFIG));
      expect(written.configVersion).toBe(1);
      expect(written.preferences.autoRegisterHooks).toBe(false);
      expect(written.autoUpdate.checkIntervalHours).toBe(1);
    },
    SLOW_TEST_MS
  );

  it(
    'is written after the backup, which holds the original',
    async () => {
      const original = await olderInstall();
      const before = await state();
      expect((await run({ dryRun: true, backup: true })).backedUpPaths).toEqual([]);
      expect(await state()).toEqual(before);
      const result = await run({ backup: true });
      expect(result.backedUpPaths).toHaveLength(1);
      expect(await readFile(join(result.backedUpPaths[0] ?? '', 'omcustomrc.json'), 'utf-8')).toBe(
        original
      );
      expect(JSON.parse(await read(CONFIG)).configVersion).toBe(1);
    },
    SLOW_TEST_MS
  );
});

describe('saveConfig', () => {
  beforeAll(damagedInstall, SLOW_TEST_MS);

  it('refuses to replace a file it cannot read', async () => {
    await writeFile(join(project, CONFIG), '{');
    await expect(saveConfig(project, getDefaultConfig())).rejects.toThrow(ConfigUnreadableError);
    expect(await read(CONFIG)).toBe('{');
  });
});
