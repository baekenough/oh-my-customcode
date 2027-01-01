/**
 * Every way to protect a file holds in `omcustom update`, for every component and at every depth,
 * and protects nothing it does not name. Runs the real `update()` with the packaged templates.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { printUpdateResults, reportProjectUpdateResult } from '../../../src/cli/update.js';
import * as codexInstaller from '../../../src/core/codex-installer.js';
import { getDefaultConfig, type OmccConfig, saveConfig } from '../../../src/core/config.js';
import { readLockfile } from '../../../src/core/lockfile.js';
import {
  type CustomizationManifest,
  resolveCustomizations,
  type UpdateOptions,
  type UpdateResult,
  update,
} from '../../../src/core/updater.js';
import { initI18n } from '../../../src/i18n/index.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';

const SKILL = '.claude/skills/herdr-delegate/SKILL.md';
const OTHER_SKILL = '.claude/skills/dev-review/SKILL.md';
const NESTED_SCRIPT = '.claude/skills/herdr-delegate/scripts/hc-detect.sh';
const RULE = '.claude/rules/SHOULD-interaction.md';
const MUST_RULE = '.claude/rules/MUST-safety.md';
const HOOK = '.claude/hooks/scripts/stage-blocker.sh';
const AGENT = '.claude/agents/lang-golang-expert.md';
const SOUL = '.claude/agents/souls/lang-golang-expert.soul.md';
const CONTEXT = '.claude/contexts/dev.md';
const GUIDE = 'guides/hook-data-flow/README.md';
const OTHER_GUIDE = 'guides/agent-eval/README.md';
const EDIT = 'edited by the user\n';

let project: string;
let spies: Array<{ mockRestore: () => void }>;

const read = (path: string): Promise<string> => readFile(join(project, path), 'utf-8');
const template = (path: string): Promise<string> => readFile(resolveTemplatePath(path), 'utf-8');

async function put(path: string, content = EDIT): Promise<void> {
  await mkdir(dirname(join(project, path)), { recursive: true });
  await writeFile(join(project, path), content);
}

async function configure(overrides: Partial<OmccConfig> = {}): Promise<void> {
  await saveConfig(project, { ...getDefaultConfig(), version: '0.1.0', ...overrides });
}

const writeManifest = (lists: Record<string, unknown>): Promise<void> =>
  put('.omcustom-customizations.json', JSON.stringify(lists));

const run = (options: Partial<UpdateOptions> = {}) => update({ targetDir: project, ...options });

/** An installed, up-to-date project (with a lockfile), then the given user edits. */
async function installThenEdit(...paths: string[]): Promise<void> {
  await configure();
  await run();
  for (const path of paths) await put(path);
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

beforeEach(async () => {
  spies = [
    spyOn(codexInstaller, 'isCodexInstalled').mockReturnValue(true),
    spyOn(codexInstaller, 'installCodex').mockReturnValue(false),
  ];
  project = await mkdtemp(join(tmpdir(), 'omcustom-preserve-nested-'));
});

afterEach(async () => {
  for (const spy of spies) spy.mockRestore();
  await rm(project, { recursive: true, force: true });
});

describe('preserveFiles in update()', () => {
  it.each([
    SKILL,
    NESTED_SCRIPT,
    RULE,
    HOOK,
    AGENT,
    SOUL,
    CONTEXT,
    GUIDE,
  ])('keeps %s through two updates and counts exactly one file', async (path) => {
    await put(path);
    await configure({ preserveFiles: [path] });

    for (const options of [{}, { force: true }]) {
      const result = await run(options);
      expect(result.success).toBe(true);
      expect(await read(path)).toBe(EDIT);
      expect(result.preservedFiles).toEqual([path]);
    }
  });

  it.each([
    '.claude/skills/herdr-delegate/',
    '.claude/skills/herdr-delegate',
    './.claude/skills/herdr-delegate//',
    '.claude/rules/../skills/herdr-delegate',
  ])('keeps a directory given as %s, at every depth', async (entry) => {
    await put(SKILL);
    await put(NESTED_SCRIPT);
    await put('.claude/skills/herdr-delegate/mine/notes.md');
    await configure({ preserveFiles: [entry] });

    const result = await run();

    expect(await read(SKILL)).toBe(EDIT);
    expect(await read(NESTED_SCRIPT)).toBe(EDIT);
    expect(result.preservedFiles.sort()).toEqual([
      SKILL,
      '.claude/skills/herdr-delegate/mine/notes.md',
      NESTED_SCRIPT,
    ]);
    // Nothing is copied into a kept directory.
    await expect(stat(join(project, dirname(NESTED_SCRIPT), 'hc-launch.sh'))).rejects.toThrow();
    expect(await read(OTHER_SKILL)).toBe(await template(OTHER_SKILL));
  });

  it.each(['.claude/skills/', '.claude'])('keeps a whole component named by %s', async (entry) => {
    await put(SKILL);
    await configure({ preserveFiles: [entry] });

    const result = await run({ components: ['skills'] });

    expect(await read(SKILL)).toBe(EDIT);
    expect(result.preservedFiles).toEqual([SKILL]);
    await expect(stat(join(project, OTHER_SKILL))).rejects.toThrow();
  });

  it('protects neither the same file name elsewhere nor a longer name', async () => {
    const others = [OTHER_SKILL, OTHER_GUIDE, '.claude/skills/dev-refactor/SKILL.md'];
    for (const path of [SKILL, GUIDE, ...others]) await put(path);
    await configure({
      preserveFiles: [
        SKILL,
        GUIDE,
        '.claude/skills/SKILL.md',
        '.claude/skills/dev-re',
        'README.md',
      ],
    });

    const result = await run();

    for (const path of others) expect(await read(path)).toBe(await template(path));
    expect(await read(SKILL)).toBe(EDIT);
    expect(await read(GUIDE)).toBe(EDIT);
    expect(result.preservedFiles.sort()).toEqual([SKILL, GUIDE].sort());
  });

  it('does not count, or create, a preserved path that does not exist', async () => {
    await configure({ preserveFiles: [SKILL, '.claude/skills/none/', '.claude/rules-old/x.md'] });

    const result = await run();

    expect(result.preservedFiles).toEqual([]);
    await expect(stat(join(project, SKILL))).rejects.toThrow();
  });

  it('does not create a preserved directory that the user removed', async () => {
    await configure({ preserveFiles: ['.claude/skills/herdr-delegate/'] });

    await run();

    await expect(stat(join(project, '.claude/skills/herdr-delegate'))).rejects.toThrow();
  });

  it('--force-overwrite-all overwrites, as documented', async () => {
    await put(SKILL);
    await put(MUST_RULE);
    await configure({ preserveFiles: [SKILL] });
    await writeManifest({ preserveFiles: [MUST_RULE] });

    const result = await run({ forceOverwriteAll: true });

    expect(await read(SKILL)).toBe(await template(SKILL));
    expect(await read(MUST_RULE)).toBe(await template(MUST_RULE));
    expect(result.preservedFiles).toEqual([]);
  });

  it('keeps the files next to the components: statusline.sh by directory entry, CLAUDE.md', async () => {
    await put('.claude/schemas/tool-inputs.json');
    await put('CLAUDE.md');
    await configure({ preserveFiles: ['.claude/schemas/', './CLAUDE.md'] });

    for (const options of [{}, { force: true }]) {
      const result = await run(options);
      expect(await read('.claude/schemas/tool-inputs.json')).toBe(EDIT);
      expect(await read('CLAUDE.md')).toBe(EDIT);
      expect(result.preservedFiles.sort()).toEqual([
        '.claude/schemas/tool-inputs.json',
        'CLAUDE.md',
      ]);
    }
  });

  it('--hard does not rewrite the name of a preserved file', async () => {
    const renamed = (await template(SKILL)).replace(/^name: .*$/m, 'name: mine');
    await configure({ preserveFiles: [SKILL] });
    await put(SKILL, renamed);
    await run();

    const result = await run({ hard: true });

    expect(await read(SKILL)).toBe(renamed);
    expect(result.namespaceSynced).toEqual([]);
  });
});

describe('the customization manifest and customComponents in update()', () => {
  it.each([
    'preserveFiles',
    'modifiedFiles',
    'customComponents',
  ])('keeps a nested file listed in %s of the manifest, even as the only list', async (list) => {
    await put(SKILL);
    await put(OTHER_SKILL);
    await configure();
    await writeManifest({ [list]: [SKILL] });

    const result = await run();

    expect(result.success).toBe(true);
    expect(await read(SKILL)).toBe(EDIT);
    expect(await read(OTHER_SKILL)).toBe(await template(OTHER_SKILL));
    expect(result.preservedFiles).toEqual([SKILL]);
  });

  it.each([
    'modifiedFiles',
    'customComponents',
  ])('resolveCustomizations keeps a manifest whose only list is %s', (list) => {
    const manifest = { [list]: [SKILL] } as unknown as CustomizationManifest;
    expect(resolveCustomizations(manifest, [], project)).toBe(manifest);
  });

  it('keeps a managed:false component that shadows a shipped nested file', async () => {
    await put(SOUL);
    await configure({
      customComponents: [{ type: 'agent', name: 'soul', path: SOUL, managed: false }],
    });

    const result = await run();

    expect(await read(SOUL)).toBe(EDIT);
    expect(result.preservedFiles).toEqual([SOUL]);
  });
});

describe('the built-in protected list (MUST rules) in update()', () => {
  it('keeps an edited MUST rule through repeated full and partial updates', async () => {
    await installThenEdit(MUST_RULE, RULE);

    const runs: Array<Partial<UpdateOptions>> = [
      {},
      { components: ['skills'] },
      {},
      { force: true },
    ];
    for (const options of runs) {
      const result = await run(options);
      expect(await read(MUST_RULE)).toBe(EDIT);
      expect(result.preservedFiles).toEqual(options.components ? [] : [MUST_RULE]);
    }
    // Only MUST rules are protected without being named.
    expect(await read(RULE)).toBe(await template(RULE));
  });

  it('updates an unmodified MUST rule of an older version, also after a partial update', async () => {
    await installThenEdit(MUST_RULE);
    const lock = JSON.parse(await read('.omcustom.lock.json'));
    const { createHash } = await import('node:crypto');
    lock.files[MUST_RULE].templateHash = createHash('sha256').update(EDIT).digest('hex');
    await put('.omcustom.lock.json', JSON.stringify(lock));

    await run({ components: ['skills'] });
    expect(await read(MUST_RULE)).toBe(EDIT);
    const result = await run();

    expect(await read(MUST_RULE)).toBe(await template(MUST_RULE));
    expect(result.preservedFiles).toEqual([]);
  });

  const OTHER_MUST = '.claude/rules/MUST-permissions.md';
  /** The backup folders that hold a rule; every changed config is in one too */
  const backups = async () =>
    (await readdir(project)).filter(
      (name) =>
        name.startsWith('.omcustom-backup-') &&
        existsSync(join(project, name, 'retired/claude/rules'))
    );
  const dropLockEntry = async (path: string) => {
    const lock = JSON.parse(await read('.omcustom.lock.json'));
    delete lock.files[path];
    await put('.omcustom.lock.json', JSON.stringify(lock));
  };

  it.each([
    'no lockfile',
    'no lockfile entry',
  ])('backs up a differing MUST rule of unknown origin (%s), updates it, and does so once', async (origin) => {
    if (origin === 'no lockfile') {
      await put(MUST_RULE);
      await configure();
    } else {
      await installThenEdit(MUST_RULE);
      await dropLockEntry(MUST_RULE);
    }

    const result = await run();

    expect(await read(MUST_RULE)).toBe(await template(MUST_RULE));
    expect(await read(OTHER_MUST)).toBe(await template(OTHER_MUST));
    expect(result.preservedFiles).toEqual([]);
    const [name] = await backups();
    expect(result.retiredBackupDir).toBe(join(project, name ?? '', 'retired'));
    expect(result.replacedFiles?.files.map(({ path }) => path) ?? []).not.toContain(MUST_RULE);
    expect(result.protectedFiles).toEqual({ keptEdited: [], backedUp: [MUST_RULE] });
    // The backup holds no `.claude` directory, so the old rule is never loaded.
    expect(await read(`${name}/retired/claude/rules/MUST-safety.md`)).toBe(EDIT);

    const lock = (await readLockfile(project))?.files;
    const second = await run();
    expect(second.protectedFiles).toBeUndefined();
    expect(await backups()).toEqual([name ?? '']);
    expect((await readLockfile(project))?.files).toEqual(lock);
    expect(await read(MUST_RULE)).toBe(await template(MUST_RULE));
  });

  it('still treats the origin as unknown after a partial update of another component', async () => {
    await put(MUST_RULE);
    await configure();

    await run({ components: ['skills'] });
    expect(await read(MUST_RULE)).toBe(EDIT);
    expect(await backups()).toEqual([]);
    const result = await run();

    expect(result.protectedFiles?.backedUp).toEqual([MUST_RULE]);
    expect(await read(MUST_RULE)).toBe(await template(MUST_RULE));
  });

  it('uses the folder of --backup', async () => {
    await put(MUST_RULE);
    await configure();

    const result = await run({ backup: true });

    const [name, ...others] = await backups();
    expect(others).toEqual([]);
    expect(result.retiredBackupDir).toBe(join(project, name ?? '', 'retired'));
    expect(await read(`${name}/retired/claude/rules/MUST-safety.md`)).toBe(EDIT);
  });

  it('leaves the rule alone and fails the component when it cannot be backed up', async () => {
    await put(MUST_RULE);
    await configure();
    const now = '2026-01-02T03:04:05.678Z';
    const clock = spyOn(Date.prototype, 'toISOString').mockReturnValue(now);
    try {
      // A file where the backup folder has to go
      await put(`.omcustom-backup-${now.replace(/[:.]/g, '-')}`, 'in the way');
      const result = await run();

      expect(result.success).toBe(true);
      expect(await read(MUST_RULE)).toBe(EDIT);
      expect(result.failedComponents).toEqual(['rules']);
      expect(result.protectedFiles).toBeUndefined();
      expect(result.warnings.filter((w) => w.includes(MUST_RULE))).toEqual([
        expect.stringContaining('could not be backed up'),
      ]);
      expect(await read(OTHER_MUST)).toBe(await template(OTHER_MUST));
    } finally {
      clock.mockRestore();
    }
    // Not recorded as edited: the next update tries again
    expect((await run()).protectedFiles?.backedUp).toEqual([MUST_RULE]);
  });

  it('backs up the file behind a symlinked MUST rule of unknown origin, and keeps the link', async () => {
    await put('shared.md');
    await mkdir(dirname(join(project, MUST_RULE)), { recursive: true });
    await symlink(join(project, 'shared.md'), join(project, MUST_RULE));
    await configure();

    const result = await run();

    expect((await lstat(join(project, MUST_RULE))).isSymbolicLink()).toBe(true);
    expect(await read('shared.md')).toBe(await template(MUST_RULE));
    expect(result.protectedFiles?.backedUp).toEqual([MUST_RULE]);
    // The old config holds nothing of the user's, so it is not among the copies
    expect(result.replacedFiles?.files ?? []).toEqual([]);
    const [name] = await backups();
    expect(await read(`${name}/retired/claude/rules/MUST-safety.md`)).toBe(EDIT);
  });

  it('a preserveFiles entry keeps the rule whatever the lockfile knows', async () => {
    await put(MUST_RULE);
    await configure({ preserveFiles: [MUST_RULE] });

    for (let i = 0; i < 2; i++) {
      const result = await run();
      expect(await read(MUST_RULE)).toBe(EDIT);
      expect(result.preservedFiles).toEqual([MUST_RULE]);
      expect(result.protectedFiles).toBeUndefined();
    }
    expect(await backups()).toEqual([]);
  });

  it('names kept edited rules, and deleting one installs the new version as the output says', async () => {
    await installThenEdit(MUST_RULE);
    const result = await run();
    expect(result.protectedFiles).toEqual({ keptEdited: [MUST_RULE], backedUp: [] });

    await initI18n('en');
    const output = printed(() => printUpdateResults(result));
    expect(output).toContain(`  - ${MUST_RULE}`);
    expect(output.join('\n')).toContain('Kept 1 rule(s) that you edited');
    expect(output.join('\n')).toContain("delete it and run 'omcustom update' again");

    await rm(join(project, MUST_RULE));
    expect((await run()).protectedFiles).toBeUndefined();
    expect(await read(MUST_RULE)).toBe(await template(MUST_RULE));
  });

  it('prints a few names and then a count, and the backup folder, also for --all', async () => {
    await initI18n('en');
    const rules = Array.from({ length: 7 }, (_, i) => `.claude/rules/MUST-${i}.md`);
    const result = {
      ...(await run({ dryRun: true })),
      // As a real run: a dry run words it as a plan
      dryRun: false,
      retiredBackupDir: '/p/backup/retired',
    };

    const kept: UpdateResult = { ...result, protectedFiles: { keptEdited: rules, backedUp: [] } };
    const backedUp: UpdateResult = {
      ...result,
      protectedFiles: { keptEdited: [], backedUp: rules },
    };
    for (const print of [
      printUpdateResults,
      (r: UpdateResult) => reportProjectUpdateResult({ name: 'p', version: null }, r, '9.9.9'),
    ]) {
      for (const value of [kept, backedUp]) {
        const output = printed(() => print(value));
        expect(output.filter((line) => line.startsWith('  - .claude/rules/MUST-'))).toHaveLength(5);
        expect(output).toContain('  ... and 2 more');
      }
      expect(printed(() => print(backedUp)).join('\n')).toMatch(
        /Updated 7 rule\(s\).*\/p\/backup\/retired/
      );
    }
  });

  it('records every other file with its hash on disk', async () => {
    await installThenEdit(MUST_RULE);
    const before = await readLockfile(project);
    await run();
    const after = await readLockfile(project);

    expect(after?.files).toEqual(before?.files);
  });
});
