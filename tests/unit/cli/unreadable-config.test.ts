/**
 * A config that exists but cannot be read (#2127): `doctor` reports it and `--fix` does nothing the
 * file could forbid; `update --all` processes the other projects and exits non-zero.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { doctorCommand } from '../../../src/cli/doctor.js';
import * as projects from '../../../src/cli/projects.js';
import { updateCommand } from '../../../src/cli/update.js';
import * as codexInstaller from '../../../src/core/codex-installer.js';
import { getDefaultConfig, saveConfig } from '../../../src/core/config.js';
import { install } from '../../../src/core/installer.js';
import { _setRegistryDirForTesting } from '../../../src/core/registry.js';
import { i18n, initI18n } from '../../../src/i18n/index.js';

const CONFIG = '.omcustomrc.json';
const SETTINGS = '.claude/settings.local.json';
const LINK = '.claude/skills/analysis/refs/kept-link';
/** Cut off, as a half-saved file: what it asked for cannot be known. */
const BROKEN = '{"preferences": {"autoRegisterHooks": false}';
const SLOW_TEST_MS = 60_000;

let project: string;
let lines: string[];
let spies: Array<{ mockRestore: () => void }>;
let cwd: string;

const exists = (path: string): Promise<boolean> =>
  lstat(join(project, path)).then(
    () => true,
    () => false
  );

beforeEach(async () => {
  await initI18n('en');
  lines = [];
  const record = (...args: unknown[]): void => {
    lines.push(args.join(' '));
  };
  spies = [
    spyOn(codexInstaller, 'isCodexInstalled').mockReturnValue(true),
    spyOn(codexInstaller, 'installCodex').mockReturnValue(false),
    // The real codex writes into ~/.codex
    spyOn(codexInstaller, 'getCodexVersion').mockReturnValue(null),
    spyOn(console, 'log').mockImplementation(record),
    spyOn(console, 'warn').mockImplementation(record),
    spyOn(console, 'error').mockImplementation(record),
  ];
  cwd = process.cwd();
  project = await mkdtemp(join(tmpdir(), 'omcustom-unreadable-config-'));
  _setRegistryDirForTesting(join(project, '.registry'));
});

afterEach(async () => {
  process.chdir(cwd);
  _setRegistryDirForTesting(undefined);
  for (const spy of spies) spy.mockRestore();
  await rm(project, { recursive: true, force: true });
});

describe('doctor with a config that cannot be read', () => {
  /** An install without hook registrations and with a broken link under skills. */
  async function damaged(config: string | null): Promise<string> {
    await install({ targetDir: project, language: 'en' });
    const settings = JSON.parse(await readFile(join(project, SETTINGS), 'utf-8'));
    delete settings.hooks;
    await writeFile(join(project, SETTINGS), JSON.stringify(settings));
    await mkdir(join(project, LINK, '..'), { recursive: true });
    await symlink(join(project, 'nowhere'), join(project, LINK));
    if (config === null) await rm(join(project, CONFIG));
    else await writeFile(join(project, CONFIG), config);
    process.chdir(project);
    return readFile(join(project, SETTINGS), 'utf-8');
  }

  it(
    'reports the file with its path and what to do',
    async () => {
      await damaged(BROKEN);
      const result = await doctorCommand();
      const check = result.checks.find((c) => c.name === 'Config');
      expect(check?.status).toBe('fail');
      expect(check?.message).toContain(CONFIG);
      expect(check?.message).toContain('Fix the file');
      expect(result.success).toBe(false);
    },
    SLOW_TEST_MS
  );

  it(
    '--fix does not register hooks',
    async () => {
      const settings = await damaged(BROKEN);
      const result = await doctorCommand({ fix: true });
      expect(await readFile(join(project, SETTINGS), 'utf-8')).toBe(settings);
      expect(result.checks.find((c) => c.name === 'Hooks')?.fixed).toBeUndefined();
      expect(lines.join('\n')).toContain(
        i18n.t('cli.doctor.notFixedUnreadableConfig', { name: 'Hooks' })
      );
      expect(await readFile(join(project, CONFIG), 'utf-8')).toBe(BROKEN);
    },
    SLOW_TEST_MS
  );

  it(
    '--fix does not remove a link',
    async () => {
      await damaged(BROKEN);
      await doctorCommand({ fix: true });
      expect(await exists(LINK)).toBe(true);
    },
    SLOW_TEST_MS
  );

  it(
    '--fix still creates a missing directory',
    async () => {
      await damaged(BROKEN);
      await rm(join(project, '.claude/contexts'), { recursive: true });
      await doctorCommand({ fix: true });
      expect(await exists('.claude/contexts')).toBe(true);
    },
    SLOW_TEST_MS
  );

  it(
    'a missing config is normal: no report, and --fix registers the hooks',
    async () => {
      const settings = await damaged(null);
      const result = await doctorCommand({ fix: true });
      expect(result.checks.map((c) => c.name)).not.toContain('Config');
      expect(await readFile(join(project, SETTINGS), 'utf-8')).not.toBe(settings);
      expect(await exists(LINK)).toBe(true);
    },
    SLOW_TEST_MS
  );
});

describe('update --all with one unreadable config', () => {
  const originalExitCode = process.exitCode;
  afterEach(() => {
    process.exitCode = originalExitCode ?? 0;
  });

  it(
    'processes the others, reports the broken project and exits 1',
    async () => {
      const bad = join(project, 'bad');
      const good = join(project, 'good');
      await mkdir(bad);
      await mkdir(good);
      await writeFile(join(bad, CONFIG), BROKEN);
      await saveConfig(good, { ...getDefaultConfig(), version: '0.1.0' });
      const found = [bad, good].map((path) => ({
        name: path === bad ? 'bad' : 'good',
        path,
        version: '0.1.0',
        installedAt: null,
        updatedAt: null,
        status: 'outdated' as const,
        detectionMethod: 'registry' as const,
      }));
      spies.push(spyOn(projects, 'findProjects').mockResolvedValue(found));

      await updateCommand({ all: true, skipSelf: true }, () => ({
        checked: false,
        currentVersion: '0.0.0',
        latestVersion: null,
        updateAvailable: false,
        usedCache: false,
      }));

      expect(process.exitCode).toBe(1);
      expect(await readFile(join(bad, CONFIG), 'utf-8')).toBe(BROKEN);
      expect(await lstat(join(bad, '.claude')).catch(() => null)).toBeNull();
      expect(await lstat(join(good, 'CLAUDE.md')).catch(() => null)).not.toBeNull();
      expect(lines.join('\n')).toContain(join(bad, CONFIG));
      expect(lines.join('\n')).toContain(
        i18n.t('cli.update.allDone', { updated: '1', unchanged: '0', failed: '1' })
      );
    },
    SLOW_TEST_MS
  );
});
