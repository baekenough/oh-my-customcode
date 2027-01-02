/**
 * Which projects `omcustom update` acts on: the list in a terminal preselects registered projects
 * only, and `--all --dry-run` leaves the registry alone.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import {
  appendFile,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as prompts from '@inquirer/prompts';
import { updateCommand } from '../../../src/cli/update.js';
import * as codexInstaller from '../../../src/core/codex-installer.js';
import { install } from '../../../src/core/installer.js';
import { _setRegistryDirForTesting, registerProject } from '../../../src/core/registry.js';
import { i18n, initI18n } from '../../../src/i18n/index.js';

const AGENT = '.claude/agents/lang-python-expert.md';
const LOCKFILE = '.omcustom.lock.json';
const SLOW_TEST_MS = 60_000;

interface Choice {
  name: string;
  value: string;
  checked: boolean;
}

let home: string;
let registryFile: string;
let lines: string[];
let choices: Choice[];
let selected: string[];
let spies: Array<{ mockRestore: () => void }>;
const cwd = process.cwd();
const originalHome = process.env.HOME;
const originalExitCode = process.exitCode;
const isTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');

beforeEach(async () => {
  await initI18n('en');
  lines = [];
  choices = [];
  selected = [];
  const record = (...args: unknown[]): void => {
    lines.push(args.join(' '));
  };
  spies = [
    spyOn(codexInstaller, 'isCodexInstalled').mockReturnValue(true),
    spyOn(codexInstaller, 'installCodex').mockReturnValue(false),
    spyOn(prompts, 'checkbox').mockImplementation((async (config: { choices: Choice[] }) => {
      choices = config.choices;
      return selected;
    }) as never),
    ...(['log', 'warn', 'error', 'info'] as const).map((method) =>
      spyOn(console, method).mockImplementation(record)
    ),
    spyOn(process.stdout, 'write').mockImplementation(() => true),
    spyOn(process.stderr, 'write').mockImplementation(() => true),
  ];
  home = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-selection-')));
  process.env.HOME = home;
  _setRegistryDirForTesting(join(home, '.registry'));
  registryFile = join(home, '.registry/projects.json');
  await mkdir(join(home, 'here'));
  process.chdir(join(home, 'here'));
});

afterEach(async () => {
  process.chdir(cwd);
  process.env.HOME = originalHome;
  process.exitCode = originalExitCode ?? 0;
  if (isTty) Object.defineProperty(process.stdout, 'isTTY', isTty);
  else Reflect.deleteProperty(process.stdout, 'isTTY');
  _setRegistryDirForTesting(undefined);
  for (const spy of spies) spy.mockRestore();
  await rm(home, { recursive: true, force: true });
});

const run = (options: Parameters<typeof updateCommand>[0]) =>
  updateCommand({ skipSelf: true, ...options }, () => ({
    checked: false,
    currentVersion: '0.0.0',
    latestVersion: null,
    updateAvailable: false,
    usedCache: false,
  }));

/** Two installed projects, recorded at an old version, with an edited agent each. */
async function twoProjects(): Promise<[string, string]> {
  const a = join(home, 'a');
  const b = join(home, 'b');
  await mkdir(a);
  await install({ targetDir: a, language: 'en' });
  const lockfile = JSON.parse(await readFile(join(a, LOCKFILE), 'utf-8'));
  await writeFile(join(a, LOCKFILE), JSON.stringify({ ...lockfile, version: '1.0.0' }));
  await appendFile(join(a, AGENT), 'MY TEXT');
  await cp(a, b, { recursive: true });
  return [a, b];
}

/** How often a run with the list tries to install a missing Codex, outside of CI and tests. */
async function installsOfCodex(): Promise<number> {
  const names = ['CI', 'GITHUB_ACTIONS', 'TF_BUILD', 'NODE_ENV', 'BUN_ENV'];
  const saved = names.map((name) => [name, process.env[name]] as const);
  const installs = spyOn(codexInstaller, 'installCodex').mockReturnValue(false);
  const isInstalled = spyOn(codexInstaller, 'isCodexInstalled').mockReturnValue(false);
  installs.mockClear();
  for (const name of names) delete process.env[name];
  try {
    await run({});
    return installs.mock.calls.length;
  } finally {
    for (const [name, value] of saved) if (value !== undefined) process.env[name] = value;
    installs.mockReturnValue(false);
    isInstalled.mockReturnValue(true);
  }
}

describe('the list in a terminal', () => {
  beforeEach(() => {
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
  });

  it(
    'does not preselect folders that nobody registered, and says that they are not',
    async () => {
      const [a, b] = await twoProjects();

      await run({});

      expect(choices.map(({ value }) => value).sort()).toEqual([a, b]);
      expect(choices.map(({ checked }) => checked)).toEqual([false, false]);
      expect(choices.every(({ name }) => name.endsWith('[not registered]'))).toBe(true);
      expect(await readFile(join(a, AGENT), 'utf-8')).toContain('MY TEXT');
    },
    SLOW_TEST_MS
  );

  it(
    'an empty selection updates nothing, also not the folder it is run in',
    async () => {
      const [a, b] = await twoProjects();
      // The current folder is at the latest version, and nobody registered either of them
      const config = await readFile(join(a, '.omcustomrc.json'), 'utf-8');
      const lockfile = JSON.parse(await readFile(join(a, LOCKFILE), 'utf-8'));
      lockfile.version = lockfile.generatorVersion;
      await writeFile(join(a, LOCKFILE), JSON.stringify(lockfile));
      process.chdir(a);

      await run({});

      expect(lines.join('\n')).toContain('No projects selected');
      expect(await readFile(join(a, '.omcustomrc.json'), 'utf-8')).toBe(config);
      expect(await readFile(join(a, AGENT), 'utf-8')).toContain('MY TEXT');

      selected = [b];
      await run({});
      expect(await readFile(join(b, AGENT), 'utf-8')).not.toContain('MY TEXT');
      expect(await readFile(join(a, AGENT), 'utf-8')).toContain('MY TEXT');
    },
    SLOW_TEST_MS
  );

  it(
    'preselects outdated registered projects as before',
    async () => {
      for (const project of await twoProjects()) await registerProject(project, '1.0.0');

      await run({});

      expect(choices.map(({ checked }) => checked)).toEqual([true, true]);
      expect(choices.some(({ name }) => name.includes('not registered'))).toBe(false);
    },
    SLOW_TEST_MS
  );

  it(
    'installs Codex once for all selected projects',
    async () => {
      const [a, b] = await twoProjects();
      for (const project of [a, b]) await registerProject(project, '1.0.0');
      selected = [a, b];
      expect(await installsOfCodex()).toBe(1);
    },
    SLOW_TEST_MS
  );

  it(
    'installs Codex when only the folder it is run in went through, which is at the latest version',
    async () => {
      const [here, broken] = await twoProjects();
      const config = JSON.parse(await readFile(join(here, '.omcustomrc.json'), 'utf-8'));
      await install({ targetDir: here, language: 'en', force: true });
      await registerProject(here, config.version);
      await registerProject(broken, '1.0.0');
      await writeFile(join(broken, '.omcustomrc.json'), '{ not json');
      process.chdir(here);
      selected = [broken];
      expect(await installsOfCodex()).toBe(1);
      expect(process.exitCode).toBe(1);
      // Without it, no project went through
      process.chdir(join(home, 'here'));
      expect(await installsOfCodex()).toBe(0);
    },
    SLOW_TEST_MS
  );

  it.skipIf(process.getuid?.() === 0)(
    'a project that fails does not end the run before the others',
    async () => {
      const [a, b] = await twoProjects();
      for (const project of [a, b]) await registerProject(project, '1.0.0');
      // Stops before any write
      await writeFile(join(a, '.omcustomrc.json'), '{ not json');
      selected = [a, b];
      const exit = spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`process.exit(${code})`);
      }) as never);

      await run({}).finally(() => exit.mockRestore());

      expect(process.exitCode).toBe(1);
      expect(exit).not.toHaveBeenCalled();
      expect(await readFile(join(b, AGENT), 'utf-8')).not.toContain('MY TEXT');
      await chmod(join(a, '.omcustomrc.json'), 0o644);
    },
    SLOW_TEST_MS
  );
});

describe('update --all --dry-run', () => {
  it(
    'keeps the entries of missing folders and says that they would be removed',
    async () => {
      const [a] = await twoProjects();
      const gone = join(home, 'gone');
      for (const project of [a, gone]) await registerProject(project, '1.0.0');
      const before = await readFile(registryFile, 'utf-8');

      await run({ all: true, dryRun: true });

      expect(await readFile(registryFile, 'utf-8')).toBe(before);
      expect(lines.join('\n')).toContain('Would remove 1 project(s) from the registry');
      expect(lines).toContain(`  - ${gone}`);
      expect(lines).toContain('Found 1 project(s). Checking each...');

      await run({ all: true });
      expect(Object.keys(JSON.parse(await readFile(registryFile, 'utf-8')).projects)).toEqual([a]);
    },
    SLOW_TEST_MS
  );

  it(
    'with nothing but missing folders registered, looks for others like the real run',
    async () => {
      const [a, b] = await twoProjects();
      await registerProject(join(home, 'gone'), '1.0.0');
      const found = [a, b].map((path) => `found, not registered (nothing written): ${path}`);

      for (const dryRun of [true, false]) {
        lines = [];
        await run({ all: true, dryRun });
        for (const line of found) expect(lines.join('\n')).toContain(line);
      }
    },
    SLOW_TEST_MS
  );

  it.skipIf(process.getuid?.() === 0)(
    'counts a project that would fail apart, and says at the end that nothing was written',
    async () => {
      const [a, b] = await twoProjects();
      for (const project of [a, b]) await registerProject(project, '1.0.0');
      await chmod(join(a, AGENT), 0o444);

      await run({ all: true, dryRun: true, agents: true });

      expect(process.exitCode ?? 0).toBe(0);
      expect(lines.filter((line) => line.includes('would update'))).toHaveLength(1);
      expect(lines.join('\n')).toContain(`would fail: agents: ${AGENT}: it is read-only`);
      expect(lines.slice(-2)).toEqual([
        i18n.t('cli.update.allDryRunDone', { updated: '1', unchanged: '0', failed: '1' }),
        i18n.t('cli.update.dryRunNothingWritten'),
      ]);
    },
    SLOW_TEST_MS
  );

  it(
    'names the root files, in a dry run and in the real one',
    async () => {
      const [a] = await twoProjects();
      await registerProject(a, '1.0.0');
      await run({ all: true });
      const doc = await readFile(join(a, 'CLAUDE.md'), 'utf-8');
      await writeFile(
        join(a, 'CLAUDE.md'),
        `${doc.replace('\n## ', '\nOLD\n\n## ')}\nUSER_OUTER\n`
      );

      lines = [];
      await run({ all: true, dryRun: true });
      expect(lines).toContain(i18n.t('cli.update.rootFilesWouldWrite', { count: '1' }));
      expect(lines).toContain('  - CLAUDE.md');
      lines = [];
      await run({ all: true });
      expect(lines).toContain(i18n.t('cli.update.rootFilesWritten', { count: '1' }));
      expect(lines).toContain('  - CLAUDE.md');
      expect(await readFile(join(a, 'CLAUDE.md'), 'utf-8')).toContain('USER_OUTER');
    },
    SLOW_TEST_MS
  );

  it.each([[{ all: true }], [{ all: true, agents: true }], [{}]])(
    '%j --dry-run: every ending says that nothing was written',
    async (options) => {
      // No project anywhere, or none in this folder
      await run({ ...options, dryRun: true });
      expect(lines.at(-1)).toBe(i18n.t('cli.update.dryRunNothingWritten'));
    },
    SLOW_TEST_MS
  );
});
