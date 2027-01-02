/**
 * A second `update` at the same version skips the components it would not change (#2127), and the
 * skip never hides a repair. Runs the real `init` and `update` with the packaged templates.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { printUpdateResults, reportProjectUpdateResult } from '../../../src/cli/update.js';
import * as codexInstaller from '../../../src/core/codex-installer.js';
import {
  getDefaultConfig,
  type OmccConfig,
  saveConfig,
  setConfigValue,
} from '../../../src/core/config.js';
import { install } from '../../../src/core/installer.js';
import { LOCKFILE_NAME, readLockfile } from '../../../src/core/lockfile.js';
import * as retiredPaths from '../../../src/core/retired-template-paths.js';
import {
  type UpdateComponent,
  type UpdateOptions,
  type UpdateResult,
  update,
} from '../../../src/core/updater.js';
import { i18n, initI18n } from '../../../src/i18n/index.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';

const ALL: UpdateComponent[] = ['rules', 'agents', 'skills', 'guides', 'hooks', 'contexts'];
const SKILL = '.claude/skills/dev-review/SKILL.md';
const MUST_RULE = '.claude/rules/MUST-safety.md';
const RULE_INDEX = '.claude/rules/index.yaml';
const HOOK = '.claude/hooks/scripts/stage-blocker.sh';
const STATUSLINE = '.claude/statusline.sh';
const SETTINGS = '.claude/settings.local.json';
const CONFIG = '.omcustomrc.json';
const EDIT = 'edited by the user\n';
const PAST = new Date('2020-01-01T00:00:00.000Z');
const SLOW_TEST_MS = 60_000;

let project: string;
let spies: Array<{ mockRestore: () => void }>;

const read = (path: string): Promise<string> => readFile(join(project, path), 'utf-8');
const template = (path: string): Promise<string> => readFile(resolveTemplatePath(path), 'utf-8');
const version = async (): Promise<string> => JSON.parse(await template('manifest.json')).version;
const config = async (): Promise<OmccConfig> => JSON.parse(await read(CONFIG));
const run = (options: Partial<UpdateOptions> = {}): Promise<UpdateResult> =>
  update({ targetDir: project, ...options });
const sha = (content: string): string => createHash('sha256').update(content).digest('hex');

async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(join(project, path)), { recursive: true });
  await writeFile(join(project, path), content);
}

async function exists(path: string): Promise<boolean> {
  return stat(join(project, path)).then(
    () => true,
    () => false
  );
}

async function editConfig(change: (current: OmccConfig) => void): Promise<void> {
  const current = await config();
  change(current);
  await writeFile(join(project, CONFIG), JSON.stringify(current, null, 2));
}

async function walk(relative = ''): Promise<string[]> {
  const paths: string[] = [];
  for (const entry of await readdir(join(project, relative), { withFileTypes: true })) {
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    paths.push(path);
    if (entry.isDirectory()) paths.push(...(await walk(path)));
  }
  return paths;
}

/** Backdate every file and directory, so any later write shows. */
async function backdate(): Promise<string[]> {
  const paths = await walk();
  for (const path of [...paths].reverse()) await utimes(join(project, path), PAST, PAST);
  return paths.sort();
}

/** The paths that were written, created or removed since `before = await backdate()`. */
async function changedSince(before: string[]): Promise<string[]> {
  const after = await walk();
  const changed = before.filter((path) => !after.includes(path));
  for (const path of after) {
    const { mtimeMs } = await stat(join(project, path));
    if (!before.includes(path) || mtimeMs !== PAST.getTime()) changed.push(path);
  }
  return changed.sort();
}

/** Record `content` as what an earlier build of this same version installed at `path`. */
async function installedByEarlierBuild(path: string, content: string): Promise<void> {
  await put(path, content);
  const lockfile = await readLockfile(project);
  if (!lockfile) throw new Error('no lockfile');
  lockfile.files[path] = { ...lockfile.files[path], templateHash: sha(content) };
  await writeFile(join(project, LOCKFILE_NAME), JSON.stringify(lockfile, null, 2));
}

/** The project of {@link installAndUpdate}, made by the first test that needs it. */
let prepared: string | undefined;
afterAll(async () => {
  if (prepared !== undefined) await rm(prepared, { recursive: true, force: true });
});

/** init, then one update: the state a second update starts from. Every test gets a copy. */
async function installAndUpdate(): Promise<void> {
  if (prepared === undefined) {
    const dir = await mkdtemp(join(tmpdir(), 'omcustom-same-version-prepared-'));
    await install({ targetDir: dir, language: 'en' });
    await update({ targetDir: dir });
    prepared = dir;
  }
  await rm(project, { recursive: true });
  await cp(prepared, project, { recursive: true });
}

function printed(print: () => unknown): string[] {
  const lines: string[] = [];
  const spy = spyOn(console, 'log').mockImplementation((line: string) => {
    lines.push(line);
  });
  try {
    print();
  } finally {
    spy.mockRestore();
  }
  return lines;
}

const modeOf = async (path: string): Promise<number> =>
  (await stat(join(project, path))).mode & 0o777;

/** The single backup of the run, and the original bytes it must hold for `.claude/<file>`. */
async function backedUp(result: UpdateResult, file: string): Promise<string> {
  expect(result.backedUpPaths).toHaveLength(1);
  return readFile(join(result.backedUpPaths[0] ?? '', 'claude', file), 'utf-8');
}

beforeEach(async () => {
  await initI18n('en');
  spies = [
    spyOn(codexInstaller, 'isCodexInstalled').mockReturnValue(true),
    spyOn(codexInstaller, 'installCodex').mockReturnValue(false),
  ];
  project = await mkdtemp(join(tmpdir(), 'omcustom-same-version-'));
});

afterEach(async () => {
  for (const spy of spies) spy.mockRestore();
  await rm(project, { recursive: true, force: true });
});

describe('a second update at the same version (#2127)', () => {
  it(
    'init records the version of every component it installed',
    async () => {
      await install({ targetDir: project, language: 'en' });
      const latest = await version();
      expect((await config()).componentVersions).toEqual(
        Object.fromEntries(ALL.map((component) => [component, latest]))
      );
    },
    SLOW_TEST_MS
  );

  it(
    'init records nothing for a component it left alone',
    async () => {
      await put('.claude/rules/own.md', EDIT);
      await install({ targetDir: project, language: 'en' });
      expect(Object.keys((await config()).componentVersions ?? {})).not.toContain('rules');
      const result = await run();
      expect(result.updatedComponents).toContain('rules');
      expect(await read(MUST_RULE)).toBe(await template(MUST_RULE));
    },
    SLOW_TEST_MS
  );

  it(
    'skips every component, writes nothing and makes no backup',
    async () => {
      await installAndUpdate();
      const before = await backdate();
      const result = await run({ backup: true });
      expect(result.success).toBe(true);
      expect(result.updatedComponents).toEqual([]);
      expect(result.skippedComponents).toEqual(ALL);
      expect(result.backedUpPaths).toEqual([]);
      expect(await changedSince(before)).toEqual([]);
    },
    SLOW_TEST_MS
  );

  it(
    'processes an install without recorded versions once, then skips',
    async () => {
      await installAndUpdate();
      await editConfig((current) => {
        current.componentVersions = {};
      });
      const first = await run();
      expect(first.updatedComponents).toEqual(ALL);
      expect(Object.keys((await config()).componentVersions ?? {}).sort()).toEqual([...ALL].sort());
      const second = await run();
      expect(second.skippedComponents).toEqual(ALL);
    },
    SLOW_TEST_MS
  );

  it.each([
    ['--force', { force: true }],
    ['--force-overwrite-all', { forceOverwriteAll: true }],
  ])(
    '%s goes through every component, and counts the one that differs',
    async (_name, options) => {
      await installAndUpdate();
      const again = await run(options);
      expect(again.updatedComponents).toEqual([]);
      expect(again.skippedComponents).toEqual(ALL);
      expect(again.unchanged).toBe(true);
      await put(SKILL, EDIT);
      const result = await run(options);
      expect(result.updatedComponents).toEqual(['skills']);
      expect(result.unchanged).toBeUndefined();
    },
    SLOW_TEST_MS
  );
});

describe('a same-version update still repairs', () => {
  it.each([
    ['a deleted skill file', 'skills', SKILL],
    ['a deleted rule', 'rules', MUST_RULE],
    ['a deleted rules index', 'rules', RULE_INDEX],
    ['a deleted hook script', 'hooks', HOOK],
    ['a deleted guide', 'guides', 'guides/agent-eval/README.md'],
    ['a deleted agent', 'agents', '.claude/agents/lang-golang-expert.md'],
    ['a deleted context', 'contexts', '.claude/contexts/dev.md'],
  ])(
    '%s',
    async (_name, component, path) => {
      await installAndUpdate();
      await rm(join(project, path));
      const result = await run();
      expect(result.updatedComponents).toEqual([component as UpdateComponent]);
      expect(result.skippedComponents).toEqual(ALL.filter((name) => name !== component));
      expect(await read(path)).toBe(await template(path));
    },
    SLOW_TEST_MS
  );

  it(
    'a damaged file',
    async () => {
      await installAndUpdate();
      await put(SKILL, (await template(SKILL)).slice(0, 20));
      const result = await run();
      expect(result.updatedComponents).toEqual(['skills']);
      expect(await read(SKILL)).toBe(await template(SKILL));
    },
    SLOW_TEST_MS
  );

  it(
    'a shipped script that lost its executable bit',
    async () => {
      await installAndUpdate();
      expect((await stat(resolveTemplatePath(HOOK))).mode & 0o100).not.toBe(0);
      await chmod(join(project, HOOK), 0o644);
      const result = await run();
      expect(result.updatedComponents).toEqual(['hooks']);
      expect((await stat(join(project, HOOK))).mode & 0o100).not.toBe(0);
    },
    SLOW_TEST_MS
  );

  it(
    'a rules index from an earlier build of this version',
    async () => {
      await installAndUpdate();
      const shipped = await read(RULE_INDEX);
      await installedByEarlierBuild(RULE_INDEX, shipped.replace(/title: .*/, 'title: Earlier'));
      const result = await run();
      expect(result.updatedComponents).toEqual(['rules']);
      expect(await read(RULE_INDEX)).toBe(shipped);
    },
    SLOW_TEST_MS
  );

  it.each([
    ['a skill', 'skills', SKILL],
    ['a MUST rule the user did not edit', 'rules', MUST_RULE],
  ])(
    'template content that differs at an equal version: %s',
    async (_name, component, path) => {
      await installAndUpdate();
      await installedByEarlierBuild(path, 'shipped by an earlier build\n');
      const result = await run();
      expect(result.updatedComponents).toEqual([component as UpdateComponent]);
      expect(await read(path)).toBe(await template(path));
    },
    SLOW_TEST_MS
  );

  it(
    'an unreadable lockfile, and a lockfile that records something else than what is installed',
    async () => {
      await installAndUpdate();
      await put(LOCKFILE_NAME, '{');
      expect((await run()).updatedComponents).toEqual(ALL);
      const lockfile = await readLockfile(project);
      if (!lockfile) throw new Error('the lockfile was not restored');
      lockfile.files[MUST_RULE].templateHash = sha('stale');
      await writeFile(join(project, LOCKFILE_NAME), JSON.stringify(lockfile, null, 2));
      expect((await run()).updatedComponents).toEqual(['rules']);
      expect((await readLockfile(project))?.files[MUST_RULE].templateHash).toBe(
        sha(await template(MUST_RULE))
      );
    },
    SLOW_TEST_MS
  );

  it(
    'a missing lockfile is not by itself a reason to copy, and hides no missing file',
    async () => {
      await installAndUpdate();
      await rm(join(project, LOCKFILE_NAME));
      expect((await run()).updatedComponents).toEqual([]);
      expect(await exists(LOCKFILE_NAME)).toBe(false);
      await rm(join(project, HOOK));
      expect((await run()).updatedComponents).toEqual(['hooks']);
      expect(await exists(HOOK)).toBe(true);
      expect((await readLockfile(project))?.files[HOOK]).toBeDefined();
    },
    SLOW_TEST_MS
  );

  it(
    'a deleted root file and a deleted entry doc',
    async () => {
      await installAndUpdate();
      const entry = await read('CLAUDE.md');
      await rm(join(project, STATUSLINE));
      await rm(join(project, 'CLAUDE.md'));
      const result = await run();
      expect(result.updatedComponents).toEqual([]);
      expect(await read(STATUSLINE)).toBe(await template(STATUSLINE));
      expect(await read('CLAUDE.md')).toBe(entry);
      const before = await backdate();
      await run();
      expect(await changedSince(before)).toEqual([]);
    },
    SLOW_TEST_MS
  );

  it(
    'an entry doc whose managed block differs from the template, keeping the custom part',
    async () => {
      await installAndUpdate();
      const entry = await read('CLAUDE.md');
      await put('CLAUDE.md', `${entry.replace('<!-- omcustom:end -->', 'old\n$&')}\n\n## Mine\n`);
      await run();
      expect(await read('CLAUDE.md')).toBe(`${entry}\n\n## Mine\n`);
    },
    SLOW_TEST_MS
  );

  it(
    'missing hook registrations',
    async () => {
      await installAndUpdate();
      const settings = JSON.parse(await read(SETTINGS));
      delete settings.hooks;
      await put(SETTINGS, JSON.stringify(settings, null, 2));
      const result = await run();
      expect(result.updatedComponents).toEqual([]);
      expect(result.hookRegistration?.registered).toBeGreaterThan(0);
      expect(JSON.parse(await read(SETTINGS)).hooks).toBeDefined();
    },
    SLOW_TEST_MS
  );

  it(
    'a retired file that reappeared is moved to the backup',
    async () => {
      await installAndUpdate();
      const path = '.claude/contexts/retired-by-test.md';
      await installedByEarlierBuild(SKILL, await template(SKILL));
      await put(path, 'retired\n');
      const lockfile = await readLockfile(project);
      if (!lockfile) throw new Error('no lockfile');
      lockfile.files[path] = { templateHash: sha('retired\n'), size: 8, component: 'contexts' };
      await writeFile(join(project, LOCKFILE_NAME), JSON.stringify(lockfile, null, 2));
      spies.push(
        spyOn(retiredPaths, 'loadRetiredTemplatePaths').mockResolvedValue([
          { path, sha256: [sha('retired\n')] },
        ])
      );
      const result = await run();
      expect(result.updatedComponents).toEqual([]);
      expect(result.orphanRetirement?.removed).toEqual([path]);
      expect(await exists(path)).toBe(false);
    },
    SLOW_TEST_MS
  );
});

describe('which versions are recorded', () => {
  it(
    'a partial update records only the components it selected',
    async () => {
      await installAndUpdate();
      await editConfig((current) => {
        current.componentVersions = {};
      });
      const result = await run({ components: ['skills'] });
      expect(result.updatedComponents).toEqual(['skills']);
      expect((await config()).componentVersions).toEqual({ skills: await version() });
      expect((await run({ components: ['skills'] })).skippedComponents).toEqual(['skills']);
      expect((await run()).updatedComponents).toEqual(ALL.filter((name) => name !== 'skills'));
    },
    SLOW_TEST_MS
  );

  it(
    'a component that failed is not recorded, and an earlier record is dropped',
    async () => {
      await installAndUpdate();
      await rm(join(project, '.claude/rules'), { recursive: true });
      await writeFile(join(project, '.claude/rules'), 'not a directory');
      const result = await run({ force: true });
      expect(result.failedComponents).toEqual(['rules']);
      expect(Object.keys((await config()).componentVersions ?? {}).sort()).toEqual(
        ALL.filter((name) => name !== 'rules').sort()
      );
    },
    SLOW_TEST_MS
  );
});

describe('kept user edits', () => {
  it(
    'do not keep a component outdated, and are still reported',
    async () => {
      await installAndUpdate();
      await put(SKILL, EDIT);
      await put(MUST_RULE, EDIT);
      await editConfig((current) => {
        current.preserveFiles = [SKILL];
      });
      const before = await backdate();
      const result = await run();
      expect(result.skippedComponents).toEqual(ALL);
      expect(result.preservedFiles).toContain(SKILL);
      expect(result.preservedFiles).toContain(MUST_RULE);
      expect(result.protectedFiles).toEqual({ keptEdited: [MUST_RULE], backedUp: [] });
      expect(await changedSince(before)).toEqual([]);
    },
    SLOW_TEST_MS
  );

  it(
    'are reported for root files and the entry doc too',
    async () => {
      await installAndUpdate();
      await put(STATUSLINE, EDIT);
      await put('CLAUDE.md', EDIT);
      await editConfig((current) => {
        current.preserveFiles = [STATUSLINE, 'CLAUDE.md'];
      });
      const before = await backdate();
      const result = await run();
      expect(result.skippedComponents).toEqual(ALL);
      expect(result.preservedFiles.sort()).toEqual([STATUSLINE, 'CLAUDE.md']);
      expect(await changedSince(before)).toEqual([]);
    },
    SLOW_TEST_MS
  );

  it(
    'a rules index with a project entry is not rewritten',
    async () => {
      await install({ targetDir: project, language: 'en' });
      await put('.claude/rules/PROJECT-own.md', '# own\n');
      await put(
        RULE_INDEX,
        `${await read(RULE_INDEX)}  - id: PROJ\n    path: PROJECT-own.md\n    title: own\n`
      );
      await run();
      expect(await read(RULE_INDEX)).toContain('PROJECT-own.md');
      const before = await backdate();
      const result = await run();
      expect(result.skippedComponents).toEqual(ALL);
      expect(await changedSince(before)).toEqual([]);
    },
    SLOW_TEST_MS
  );

  it(
    'a rules index that cannot be parsed is kept, and the warning is repeated',
    async () => {
      await installAndUpdate();
      await put(RULE_INDEX, 'rules: [\n');
      const before = await backdate();
      const result = await run();
      expect(result.skippedComponents).toEqual(ALL);
      expect(result.warnings.join('\n')).toContain(`Kept ${RULE_INDEX} unchanged`);
      expect(await changedSince(before)).toEqual([]);
    },
    SLOW_TEST_MS
  );
});

describe('--dry-run', () => {
  it(
    'names the same updated and skipped components as the real run and writes nothing',
    async () => {
      await installAndUpdate();
      for (const damage of [async () => {}, () => rm(join(project, SKILL))]) {
        await damage();
        const before = await backdate();
        const dry = await run({ dryRun: true });
        expect(await changedSince(before)).toEqual([]);
        const real = await run();
        expect(dry.updatedComponents).toEqual(real.updatedComponents);
        expect(dry.skippedComponents).toEqual(real.skippedComponents);
        expect(dry.wouldPreserveFiles ?? []).toEqual(real.preservedFiles);
      }
    },
    SLOW_TEST_MS
  );

  it(
    'writes nothing on a legacy install and reports all six as updated',
    async () => {
      await saveConfig(project, { ...getDefaultConfig(), version: '0.1.0' });
      const dry = await run({ dryRun: true });
      expect(dry.updatedComponents).toEqual(ALL);
    },
    SLOW_TEST_MS
  );
});

describe('a version record alone never hides a missing file', () => {
  it(
    'a config copied into an empty project installs everything',
    async () => {
      await installAndUpdate();
      const copied = await read(CONFIG);
      await rm(project, { recursive: true, force: true });
      await put(CONFIG, copied);
      const result = await run();
      expect(result.updatedComponents).toEqual(ALL);
      expect(await read(SKILL)).toBe(await template(SKILL));
      expect(await read(STATUSLINE)).toBe(await template(STATUSLINE));
      expect(await exists('CLAUDE.md')).toBe(true);
    },
    SLOW_TEST_MS
  );

  it.each([
    ['no other field', undefined],
    ['a value of the wrong type beside it', { skills: true }],
  ])(
    'bare componentVersions, %s, restores a missing skill and root file',
    async (_name, extra) => {
      await installAndUpdate();
      const current = await config();
      await put(
        CONFIG,
        JSON.stringify({
          version: current.version,
          componentVersions: current.componentVersions,
          verifiedComponents: extra,
        })
      );
      await rm(join(project, SKILL));
      await rm(join(project, STATUSLINE));
      const result = await run();
      expect(result.success).toBe(true);
      expect(result.updatedComponents).toEqual(['skills']);
      expect(await read(SKILL)).toBe(await template(SKILL));
      expect(await read(STATUSLINE)).toBe(await template(STATUSLINE));
    },
    SLOW_TEST_MS
  );
});

describe('--backup before the first write of a run that copies no component', () => {
  async function removeRegistrations(): Promise<void> {
    const settings = JSON.parse(await read(SETTINGS));
    delete settings.hooks;
    await put(SETTINGS, JSON.stringify(settings, null, 2));
  }

  async function oldForms(): Promise<void> {
    const settings = JSON.parse(await read(SETTINGS));
    settings.statusLine = { type: 'command', command: '.claude/statusline.sh', padding: 0 };
    await put(SETTINGS, JSON.stringify(settings, null, 2));
  }

  async function noRefreshInterval(): Promise<void> {
    const settings = JSON.parse(await read(SETTINGS));
    delete settings.statusLine.refreshInterval;
    await put(SETTINGS, JSON.stringify(settings, null, 2));
  }

  it.each([
    ['missing hook registrations', removeRegistrations],
    ['an old statusLine command without refreshInterval', oldForms],
    ['only refreshInterval missing', noRefreshInterval],
  ])(
    'backs up the original: %s',
    async (_name, damage) => {
      await installAndUpdate();
      await damage();
      const original = await read(SETTINGS);
      const dry = await run({ backup: true, dryRun: true });
      expect(dry.backedUpPaths).toEqual([]);
      expect(await read(SETTINGS)).toBe(original);
      const result = await run({ backup: true });
      expect(result.updatedComponents).toEqual([]);
      expect(await read(SETTINGS)).not.toBe(original);
      expect(await backedUp(result, 'settings.local.json')).toBe(original);
    },
    SLOW_TEST_MS
  );

  it(
    'backs up a lockfile-only cleanup of a modified leftover too',
    async () => {
      await installAndUpdate();
      const path = '.claude/contexts/retired-by-test.md';
      await put(path, 'edited leftover\n');
      const lockfile = await readLockfile(project);
      if (!lockfile) throw new Error('no lockfile');
      lockfile.files[path] = { templateHash: sha('retired\n'), size: 8, component: 'contexts' };
      await writeFile(join(project, LOCKFILE_NAME), JSON.stringify(lockfile, null, 2));
      spies.push(
        spyOn(retiredPaths, 'loadRetiredTemplatePaths').mockResolvedValue([
          { path, sha256: [sha('retired\n')] },
        ])
      );
      const result = await run({ backup: true });
      expect(result.backedUpPaths).toHaveLength(1);
      expect((await readLockfile(project))?.files[path]).toBeUndefined();
    },
    SLOW_TEST_MS
  );
});

describe('a config that cannot be read', () => {
  const broken: Array<[string, (text: string) => string]> = [
    ['cut off JSON', (text) => text.trimEnd().slice(0, -1)],
    ['not an object', () => '[]'],
    [
      'preserveFiles that is not a list',
      (text) => text.replace('"preserveFiles": [', '"preserveFiles": "x", "was": ['),
    ],
  ];

  async function breakConfig(damage: (text: string) => string): Promise<string> {
    await installAndUpdate();
    await editConfig((current) => {
      current.preserveFiles = [SKILL];
    });
    await put(SKILL, EDIT);
    const text = damage(await read(CONFIG));
    await put(CONFIG, text);
    return text;
  }

  it.each(broken)(
    'stops update before any write: %s',
    async (_name, damage) => {
      const text = await breakConfig(damage);
      const before = await backdate();
      for (const options of [{ dryRun: true }, {}, { force: true, backup: true }]) {
        const result = await run(options);
        expect(result.success).toBe(false);
        expect(result.error).toContain(join(project, CONFIG));
        expect(result.updatedComponents).toEqual([]);
      }
      expect(await changedSince(before)).toEqual([]);
      expect(await read(CONFIG)).toBe(text);
      expect(await read(SKILL)).toBe(EDIT);
    },
    SLOW_TEST_MS
  );

  it(
    'stops init and the config setters too',
    async () => {
      const text = await breakConfig((current) => current.trimEnd().slice(0, -1));
      const before = await backdate();
      const result = await install({ targetDir: project, language: 'en', backup: true });
      expect(result.success).toBe(false);
      expect(result.error).toContain(join(project, CONFIG));
      await expect(setConfigValue(project, 'language', 'ko')).rejects.toThrow(CONFIG);
      expect(await changedSince(before)).toEqual([]);
      expect(await read(CONFIG)).toBe(text);
    },
    SLOW_TEST_MS
  );

  it(
    'a config saved with a byte order mark is read, not replaced',
    async () => {
      await breakConfig((text) => `\uFEFF${text}`);
      const result = await run();
      expect(result.success).toBe(true);
      expect(await read(SKILL)).toBe(EDIT);
    },
    SLOW_TEST_MS
  );

  it(
    '--dry-run does not write a config migration',
    async () => {
      await installAndUpdate();
      await editConfig((current) => {
        current.configVersion = 0;
      });
      const before = await backdate();
      expect((await run({ dryRun: true })).success).toBe(true);
      expect(await changedSince(before)).toEqual([]);
    },
    SLOW_TEST_MS
  );
});

describe('file modes', () => {
  it(
    'a missing executable bit is put right',
    async () => {
      await installAndUpdate();
      await chmod(join(project, HOOK), 0o744);
      expect((await run()).updatedComponents).toEqual(['hooks']);
      expect(await modeOf(HOOK)).toBe(0o755);
    },
    SLOW_TEST_MS
  );

  // exFAT and FAT32 show every file so: each run would write all of them again
  it(
    'nothing is written when every file is executable',
    async () => {
      await installAndUpdate();
      for (const entry of await readdir(project, { recursive: true, withFileTypes: true })) {
        if (entry.isFile()) await chmod(join(entry.parentPath, entry.name), 0o700);
      }
      const before = await backdate();
      const result = await run({ hard: true });
      expect(result).toMatchObject({ success: true, updatedComponents: [] });
      expect(result.syncedRootFiles ?? []).toEqual([]);
      expect(await changedSince(before)).toEqual([]);
    },
    SLOW_TEST_MS
  );
});

describe('a failed component', () => {
  it(
    'is reported as failed, not as skipped, and the summary says so',
    async () => {
      await installAndUpdate();
      await rm(join(project, '.claude/rules'), { recursive: true });
      await writeFile(join(project, '.claude/rules'), 'not a directory');
      const result = await run();
      expect(result.failedComponents).toEqual(['rules']);
      const lines = printed(() => printUpdateResults(result));
      expect(lines).toContainEqual(expect.stringMatching(/^✗ rules failed: .*is not a directory/));
      expect(lines).not.toContain(i18n.t('cli.update.componentSkipped', { component: 'rules' }));
      expect(lines).toContain(
        i18n.t('cli.update.summaryWithFailures', { updated: '0', skipped: '5', failed: '1' })
      );
      let outcome = '';
      printed(() => {
        outcome = reportProjectUpdateResult({ name: 'p', version: null }, result, '0.0.0');
      });
      expect(outcome).toBe('failed');
    },
    SLOW_TEST_MS
  );
});

describe('--dry-run names what the real run names', () => {
  it(
    'kept files and rules of the components it would update, and the root files',
    async () => {
      await installAndUpdate();
      await editConfig((current) => {
        current.preserveFiles = [SKILL, STATUSLINE];
      });
      await put(SKILL, EDIT);
      await put(STATUSLINE, EDIT);
      await put(MUST_RULE, EDIT);
      await rm(join(project, RULE_INDEX));
      await rm(join(project, '.claude/skills/analysis'), { recursive: true });
      await rm(join(project, 'CLAUDE.md'));
      await rm(join(project, '.claude/schemas/tool-inputs.json'));
      const dry = await run({ dryRun: true });
      const real = await run();
      expect(real.updatedComponents).toEqual(['rules', 'skills']);
      expect(dry.updatedComponents).toEqual(real.updatedComponents);
      expect(dry.wouldPreserveFiles?.sort()).toEqual(real.preservedFiles.sort());
      expect(dry.protectedFiles).toEqual(real.protectedFiles);
      expect(real.rewrittenRootFiles).toEqual(['.claude/schemas/tool-inputs.json', 'CLAUDE.md']);
      expect(dry.rewrittenRootFiles).toEqual(real.rewrittenRootFiles);
      const count = String(real.preservedFiles.length);
      const lines = printed(() => printUpdateResults(dry));
      expect(lines).toContain(i18n.t('cli.update.preservedFiles', { count }));
      expect(lines).toContain(i18n.t('cli.update.rootFilesWouldWrite', { count: '2' }));
      expect(lines).toContain('  - CLAUDE.md');
    },
    SLOW_TEST_MS
  );

  it(
    'does not announce an entry doc that only the restored skills change',
    async () => {
      await installAndUpdate();
      await rm(join(project, '.claude/skills/analysis'), { recursive: true });
      expect((await run({ dryRun: true })).rewrittenRootFiles).toEqual([]);
    },
    SLOW_TEST_MS
  );
});

describe('lockfile entries', () => {
  it(
    'a wrong size or component is corrected',
    async () => {
      await installAndUpdate();
      for (const wrong of [{ size: 1 }, { component: 'agents' }]) {
        const lockfile = await readLockfile(project);
        if (!lockfile) throw new Error('no lockfile');
        const right = { ...lockfile.files[SKILL] };
        lockfile.files[SKILL] = { ...right, ...wrong };
        await writeFile(join(project, LOCKFILE_NAME), JSON.stringify(lockfile, null, 2));
        expect((await run()).updatedComponents).toEqual(['skills']);
        expect((await readLockfile(project))?.files[SKILL]).toEqual(right);
      }
    },
    SLOW_TEST_MS
  );
});

describe('the lockfile entry of the rules index', () => {
  it.each([
    ['a wrong hash', { templateHash: 'f'.repeat(64) }],
    ['a wrong size and component', { size: 1, component: 'skills' }],
    ['no entry', null],
  ])(
    'is repaired: %s',
    async (_name, wrong) => {
      await installAndUpdate();
      const lockfile = await readLockfile(project);
      if (!lockfile) throw new Error('no lockfile');
      const right = { ...lockfile.files[RULE_INDEX] };
      if (wrong === null) delete lockfile.files[RULE_INDEX];
      else lockfile.files[RULE_INDEX] = { ...right, ...wrong };
      await writeFile(join(project, LOCKFILE_NAME), JSON.stringify(lockfile, null, 2));
      expect((await run({ components: ['rules'] })).updatedComponents).toEqual(['rules']);
      expect((await readLockfile(project))?.files[RULE_INDEX]).toEqual(right);
    },
    SLOW_TEST_MS
  );
});

describe('--dry-run --force', () => {
  it(
    'names the entry doc it would replace, as the real run does',
    async () => {
      await installAndUpdate();
      await put('CLAUDE.md', `${await read('CLAUDE.md')}\n\n## Mine\n`);
      expect((await run({ dryRun: true })).rewrittenRootFiles).toEqual([]);
      const dry = await run({ dryRun: true, force: true });
      const real = await run({ force: true });
      expect(dry.rewrittenRootFiles).toEqual(['CLAUDE.md']);
      expect(real.rewrittenRootFiles).toEqual(['CLAUDE.md']);
      expect(await read('CLAUDE.md')).not.toContain('## Mine');
    },
    SLOW_TEST_MS
  );
});

describe('a run that fails', () => {
  it(
    'does not list root files as written',
    async () => {
      await installAndUpdate();
      await rm(join(project, STATUSLINE));
      await chmod(join(project, CONFIG), 0o444);
      const result = await run();
      await chmod(join(project, CONFIG), 0o644);
      expect(result.success).toBe(false);
      expect(await exists(STATUSLINE)).toBe(false);
      const lines = printed(() => printUpdateResults(result));
      expect(lines).not.toContain(i18n.t('cli.update.rootFilesWritten', { count: '1' }));
      expect(lines).not.toContain(`  - ${STATUSLINE}`);
    },
    SLOW_TEST_MS
  );
});
