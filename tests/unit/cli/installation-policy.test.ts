/**
 * Every command that writes into a project first asks what the folder is and at which version
 * (#2127). The full table of command x state x version, run against real installs.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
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
import { dirname, join, resolve } from 'node:path';
import { initCommand } from '../../../src/cli/init.js';
import { updateCommand } from '../../../src/cli/update.js';
import { backupEntryName } from '../../../src/core/backup-layout.js';
import * as codexInstaller from '../../../src/core/codex-installer.js';
import { install } from '../../../src/core/installer.js';
import { _setRegistryDirForTesting, registerProject } from '../../../src/core/registry.js';
import { installFromSnapshot } from '../../../src/core/snapshot.js';
import { update } from '../../../src/core/updater.js';
import { i18n, initI18n } from '../../../src/i18n/index.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';

const CONFIG = '.omcustomrc.json';
const LOCKFILE = '.omcustom.lock.json';
const GUIDE = 'guides/agent-eval/README.md';
const NEWER = '9.9.9';
const OLDER = '0.0.1';
const BOM = '\uFEFF';
const SLOW_TEST_MS = 60_000;
const CLI = resolve(import.meta.dir, '../../../src/cli/index.ts');

let home: string;
let project: string;
let runner: string;
let latest: string;
let lines: string[];
let spies: Array<{ mockRestore: () => void }>;
let cwd: string;
let originalHome: string | undefined;
let originalExitCode: typeof process.exitCode;

const at = (path: string): string => join(project, path);
const text = (path: string): Promise<string> => readFile(at(path), 'utf-8');
const put = async (path: string, content: string): Promise<void> => {
  await mkdir(dirname(at(path)), { recursive: true });
  await writeFile(at(path), content);
};
const editJson = async (
  path: string,
  change: (current: Record<string, unknown>) => void
): Promise<void> => {
  const current = JSON.parse(await text(path));
  change(current);
  await writeFile(at(path), JSON.stringify(current, null, 2));
};
const registryFile = (): string => join(home, '.registry', 'projects.json');
const output = (): string => lines.join('\n');
const batch = (options: Parameters<typeof updateCommand>[0] = {}) =>
  updateCommand({ ...options, all: true, skipSelf: true }, () => ({
    checked: false,
    currentVersion: '0.0.0',
    latestVersion: null,
    updateAvailable: false,
    usedCache: false,
  }));

/** Every file under the project with its content hash and modification time. */
async function fingerprint(): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await walk(path);
      else {
        const hash = createHash('sha256')
          .update(await readFile(path))
          .digest('hex');
        found[path] = `${hash} ${(await stat(path)).mtimeMs}`;
      }
    }
  };
  await walk(project);
  return found;
}

/** An up-to-date project and a snapshot, made by the first test that needs them; tests copy them. */
let prepared: string;
beforeAll(async () => {
  prepared = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-policy-prepared-')));
});
afterAll(() => rm(prepared, { recursive: true, force: true }));

async function preparedOnce(name: string, make: (dir: string) => Promise<void>): Promise<string> {
  const dir = join(prepared, name);
  if (!existsSync(dir)) await make(dir);
  return dir;
}

/** An up-to-date, registered project. */
async function installed(): Promise<void> {
  const source = await preparedOnce('project', async (dir) => {
    await install({ targetDir: dir, language: 'en' });
    await update({ targetDir: dir });
  });
  await rm(project, { recursive: true });
  await cp(source, project, { recursive: true });
  await registerProject(project, latest);
}

/** Make every record state `version`: config, lockfile and registry. */
async function recordEverywhere(version: string): Promise<void> {
  await editJson(CONFIG, (current) => {
    current.version = version;
    current.componentVersions = { skills: version };
  });
  await editJson(LOCKFILE, (current) => {
    current.templateVersion = version;
    current.generatorVersion = version;
  });
  await registerProject(project, version);
}

/** A folder that holds only the user's own files. */
async function userFolder(): Promise<void> {
  await put('README.md', 'my project\n');
  await put(GUIDE, 'MY NOTES\n');
}

async function snapshotOfAnInstall(): Promise<string> {
  const source = await preparedOnce('source', async (dir) => {
    await install({ targetDir: dir, language: 'en' });
  });
  return preparedOnce('snapshot', async (snapshot) => {
    await mkdir(snapshot);
    for (const name of ['.claude', 'guides', 'CLAUDE.md']) {
      await cp(join(source, name), join(snapshot, name), { recursive: true });
    }
  });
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
  home = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-policy-')));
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
  process.chdir(cwd);
  process.env.HOME = originalHome;
  process.exitCode = originalExitCode ?? 0;
  _setRegistryDirForTesting(undefined);
  for (const spy of spies) spy.mockRestore();
  await rm(home, { recursive: true, force: true });
});

/** written, reported as not installed, stopped (state unknown), refused as a downgrade */
type Outcome = 'W' | 'N' | 'S' | 'R';
const ENTRIES = ['update --all', 'update', 'init', 'init --from-snapshot'] as const;
type Entry = (typeof ENTRIES)[number];

interface Row {
  state: string;
  setUp: () => Promise<void>;
  /** In the order of ENTRIES */
  expected: [Outcome, Outcome, Outcome, Outcome];
}

/** An install that lost a guide, so that a write can be seen. */
const installLostGuide = (change: () => Promise<void>) => async (): Promise<void> => {
  await installed();
  await change();
  await rm(at(GUIDE));
};

const breakLockfile = (content: string) => (): Promise<void> => put(LOCKFILE, content);

const unusableVersion = (): Promise<void> =>
  editJson(CONFIG, (current) => {
    current.version = 'latest';
  });

const TABLE: Row[] = [
  {
    state: 'none, registry says the same version',
    setUp: async () => {
      await userFolder();
      await registerProject(project, latest);
    },
    expected: ['N', 'W', 'W', 'W'],
  },
  {
    state: 'none, registry says a newer version',
    setUp: async () => {
      await userFolder();
      await registerProject(project, NEWER);
    },
    expected: ['N', 'W', 'W', 'W'],
  },
  {
    state: 'installed, older',
    setUp: installLostGuide(() => recordEverywhere(OLDER)),
    expected: ['W', 'W', 'W', 'W'],
  },
  {
    state: 'installed, same version',
    setUp: installLostGuide(async () => undefined),
    expected: ['W', 'W', 'W', 'W'],
  },
  {
    state: 'installed, newer',
    setUp: installLostGuide(() => recordEverywhere(NEWER)),
    expected: ['R', 'R', 'R', 'R'],
  },
  {
    state: 'config unreadable',
    setUp: installLostGuide(() => put(CONFIG, '{')),
    expected: ['S', 'S', 'S', 'S'],
  },
  {
    state: 'config unreadable, newer elsewhere',
    setUp: installLostGuide(async () => {
      await recordEverywhere(NEWER);
      await put(CONFIG, '{');
    }),
    expected: ['S', 'S', 'S', 'S'],
  },
  {
    state: 'config without a usable version',
    setUp: installLostGuide(unusableVersion),
    expected: ['S', 'W', 'W', 'W'],
  },
  {
    state: 'config without a usable version, newer elsewhere',
    setUp: installLostGuide(async () => {
      await recordEverywhere(NEWER);
      await unusableVersion();
    }),
    expected: ['R', 'R', 'R', 'R'],
  },
  {
    state: 'config without a usable version, newer in its component versions only',
    setUp: installLostGuide(async () => {
      await unusableVersion();
      await editJson(CONFIG, (current) => {
        current.componentVersions = { skills: NEWER };
      });
    }),
    expected: ['R', 'R', 'R', 'R'],
  },
  {
    state: 'config without a usable version, lockfile unreadable, nothing else',
    setUp: installLostGuide(async () => {
      await editJson(CONFIG, (current) => {
        current.version = 'latest';
        delete current.componentVersions;
      });
      await breakLockfile('{')();
      await registerProject(project, 'unknown');
    }),
    expected: ['S', 'W', 'W', 'W'],
  },
  {
    state: 'lockfile unreadable, no other record of a version',
    setUp: installLostGuide(async () => {
      await editJson(CONFIG, (current) => {
        delete current.version;
        delete current.componentVersions;
      });
      await breakLockfile('{')();
      await registerProject(project, 'unknown');
    }),
    expected: ['S', 'S', 'W', 'W'],
  },
  {
    state: 'lockfile unreadable, older',
    setUp: installLostGuide(async () => {
      await recordEverywhere(OLDER);
      await breakLockfile('{')();
    }),
    expected: ['S', 'W', 'W', 'W'],
  },
  {
    state: 'lockfile without a version, same version',
    setUp: installLostGuide(breakLockfile('{}')),
    expected: ['S', 'W', 'W', 'W'],
  },
  {
    state: 'lockfile unreadable, newer',
    setUp: installLostGuide(async () => {
      await recordEverywhere(NEWER);
      await breakLockfile('{')();
    }),
    expected: ['R', 'R', 'R', 'R'],
  },
];

/** Run one command on the project; `failed` is what the command itself says. */
async function runEntry(entry: Entry, snapshot: string): Promise<{ failed: boolean }> {
  if (entry === 'update --all') {
    await batch();
    return { failed: !output().includes(' 0 failed') };
  }
  if (entry === 'update') {
    const result = await update({ targetDir: project });
    lines.push(result.error ?? '');
    return { failed: !result.success };
  }
  if (entry === 'init') {
    process.chdir(project);
    return { failed: (await initCommand({ yes: true })).failed === true };
  }
  return { failed: (await installFromSnapshot(project, snapshot, {})).failed === true };
}

describe('what each command does, by state and version', () => {
  const cases = TABLE.flatMap((row) =>
    ENTRIES.map((entry, index) => ({ ...row, entry, expected: row.expected[index] }))
  );

  it.each(cases)(
    '$entry on $state: $expected',
    async ({ entry, setUp, expected }) => {
      const snapshot = await snapshotOfAnInstall();
      await setUp();
      const before = await fingerprint();
      lines = [];

      const { failed } = await runEntry(entry, snapshot);

      if (expected === 'W') {
        expect(failed).toBe(false);
        expect(await fingerprint()).not.toEqual(before);
        return;
      }
      expect(await fingerprint()).toEqual(before);
      expect(output().includes('Downgrade prevented')).toBe(expected === 'R');
      if (expected === 'N') {
        const path = i18n.t('cli.update.allProjectNotInstalled', { path: project });
        expect(output()).toContain(path);
        expect(failed).toBe(false);
      }
      // A batch reports a newer project as skipped, not as failed
      if (expected === 'S') expect(failed).toBe(true);
      if (expected === 'R') expect(failed).toBe(entry !== 'update --all');
    },
    SLOW_TEST_MS
  );

  it.each(['lockfile unreadable, older', 'lockfile without a version, same version'])(
    'update repairs the lockfile: %s',
    async (state) => {
      await TABLE.find((row) => row.state === state)?.setUp();

      expect((await update({ targetDir: project })).success).toBe(true);

      expect(JSON.parse(await text(LOCKFILE)).templateVersion).toBe(latest);
    },
    SLOW_TEST_MS
  );
});

describe('a config whose version string is unusable', () => {
  it(
    'update writes a valid version and keeps the lists and choices',
    async () => {
      await installed();
      await editJson(CONFIG, (current) => {
        current.version = 'latest';
        current.preserveFiles = [GUIDE];
      });
      await put(GUIDE, 'MY NOTES\n');

      expect((await update({ targetDir: project })).success).toBe(true);

      const config = JSON.parse(await text(CONFIG));
      expect(config.version).toBe(latest);
      // The user's entry, next to the defaults the loader adds
      expect(config.preserveFiles).toContain(GUIDE);
      expect(await text(GUIDE)).toBe('MY NOTES\n');
    },
    SLOW_TEST_MS
  );

  it(
    'update --all names the command that repairs it, and exits 1',
    async () => {
      await installed();
      await unusableVersion();

      await batch();

      expect(output()).toContain(`run 'omcustom update' in ${project} to repair it`);
      expect(process.exitCode).toBe(1);
    },
    SLOW_TEST_MS
  );
});

describe('a lockfile without a usable version, with every file intact', () => {
  it.each([
    {
      input: 'the three version keys removed',
      change: (lockfile: Record<string, unknown>): void => {
        delete lockfile.version;
        delete lockfile.generatorVersion;
        delete lockfile.templateVersion;
      },
    },
    {
      input: 'all three version values "2.1"',
      change: (lockfile: Record<string, unknown>): void => {
        lockfile.version = '2.1';
        lockfile.generatorVersion = '2.1';
        lockfile.templateVersion = '2.1';
      },
    },
  ])(
    '$input: update writes it again once, then --all is up to date',
    async ({ change }) => {
      await installed();
      await editJson(LOCKFILE, change);
      const broken = await text(LOCKFILE);
      const before = await fingerprint();

      const dry = await update({ targetDir: project, dryRun: true });

      expect(dry.rewrittenRootFiles).toContain(LOCKFILE);
      expect(dry.unchanged).toBeUndefined();
      expect(await fingerprint()).toEqual(before);

      const first = await update({ targetDir: project, backup: true });

      expect(first.success).toBe(true);
      expect(first.rewrittenRootFiles).toContain(LOCKFILE);
      expect(JSON.parse(await text(LOCKFILE)).templateVersion).toBe(latest);
      const backup = join(first.backedUpPaths[0] ?? '', backupEntryName(LOCKFILE));
      expect(await readFile(backup, 'utf-8')).toBe(broken);

      const after = await fingerprint();
      expect((await update({ targetDir: project })).unchanged).toBe(true);
      await batch();

      expect(await fingerprint()).toEqual(after);
      expect(output()).toContain(
        i18n.t('cli.update.allDone', { updated: '0', unchanged: '1', failed: '0' })
      );
    },
    SLOW_TEST_MS
  );
});

describe('a registered path that now holds another folder', () => {
  it.each([
    { options: {} },
    { options: { guides: true } },
    { options: { skills: true } },
    { options: { force: true } },
    { options: { forceOverwriteAll: true } },
    { options: { dryRun: true } },
  ])(
    'update --all $options leaves it alone',
    async ({ options }) => {
      await installed();
      await rm(project, { recursive: true });
      await userFolder();
      await put('.claude/skills/dev-review/SKILL.md', 'MY SKILL\n');
      const before = await fingerprint();

      await batch(options);

      expect(await fingerprint()).toEqual(before);
      expect(output()).toContain(i18n.t('cli.update.allProjectNotInstalled', { path: project }));
      expect(output()).toContain('omcustom unregister');
    },
    SLOW_TEST_MS
  );
});

describe('a leading BOM hides no record', () => {
  const records = {
    config: async (): Promise<void> => {
      await editJson(CONFIG, (current) => {
        current.version = NEWER;
      });
      await put(CONFIG, BOM + (await text(CONFIG)));
    },
    lockfile: async (): Promise<void> => {
      // As a newer snapshot install leaves it: no config, the version only here
      await rm(at(CONFIG));
      await put(LOCKFILE, `${BOM}{"version":"${NEWER}"}`);
    },
    registry: async (): Promise<void> => {
      await registerProject(project, NEWER);
      await writeFile(registryFile(), BOM + (await readFile(registryFile(), 'utf-8')));
    },
  };

  it.each(Object.entries(records))(
    'the only newer record is in the %s, which starts with a BOM',
    async (_name, setUp) => {
      await installed();
      await setUp();
      await put(GUIDE, 'MY NOTES\n');
      const before = await fingerprint();

      await batch();
      const single = await update({ targetDir: project });

      expect(single.downgradeBlocked).toBe(true);
      expect(output()).toContain('Downgrade prevented');
      expect(await fingerprint()).toEqual(before);
    },
    SLOW_TEST_MS
  );
});

describe('init --force installs over a newer project, with the backup', () => {
  const backups = async (): Promise<string[]> =>
    (await readdir(project)).filter((name) => /^\.(claude|omcustom)-backup-/.test(name));

  async function newerProject(): Promise<void> {
    await installed();
    await recordEverywhere(NEWER);
    await put(GUIDE, 'MY NOTES\n');
  }

  it.each([{ force: true }, { allowNewer: true }])(
    'from a snapshot with %o',
    async (options) => {
      const snapshot = await snapshotOfAnInstall();
      await newerProject();

      expect((await installFromSnapshot(project, snapshot, options)).success).toBe(true);

      expect(await text(GUIDE)).not.toBe('MY NOTES\n');
      expect((await backups()).length).toBeGreaterThan(0);
      // Newer component and lockfile versions stay recorded (documented)
      expect((await update({ targetDir: project })).downgradeBlocked).toBe(true);
    },
    SLOW_TEST_MS
  );

  /** `src/cli/index.ts` runs main() on import, so the CLI runs as a process of its own. */
  const cli = (...args: string[]) =>
    Bun.spawnSync([process.execPath, CLI, '--skip-version-check', 'init', '--yes', ...args], {
      cwd: project,
      env: {
        ...process.env,
        HOME: home,
        OMCUSTOM_REGISTRY_DIR: join(home, '.registry'),
        // codex is never installed from a test run
        CI: '1',
      },
    });

  it(
    'from the command line, where init alone exits 1',
    async () => {
      await newerProject();
      const before = await fingerprint();

      const refused = cli('--skip-self');

      expect(refused.exitCode).toBe(1);
      expect(refused.stderr.toString()).toContain('Downgrade prevented');
      expect(await fingerprint()).toEqual(before);

      const forced = cli('--skip-self', '--force');

      expect(forced.exitCode).toBe(0);
      expect(JSON.parse(await text(CONFIG)).version).toBe(latest);
      expect((await backups()).length).toBeGreaterThan(0);
      expect(existsSync(at(GUIDE))).toBe(true);
    },
    SLOW_TEST_MS
  );
});
