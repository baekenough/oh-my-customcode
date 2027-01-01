/**
 * Every command that writes into a project: with a lock of another run, or with the marker of an
 * interrupted `init`, it changes nothing and says why, and while it writes it holds the lock.
 */

import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { AsyncResource } from 'node:async_hooks';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { chmod, mkdir, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { type CheckResult, doctorCommand, fixIssues } from '../../../src/cli/doctor.js';
import { initCommand } from '../../../src/cli/init.js';
import { updateCommand } from '../../../src/cli/update.js';
import * as wizard from '../../../src/cli/wizard.js';
import {
  deleteConfig,
  getDefaultConfig,
  removeAgentConfig,
  saveConfig,
  setAgentConfig,
  setConfigValue,
  updateConfig,
} from '../../../src/core/config.js';
import { syncHooksSettings } from '../../../src/core/hooks-settings-sync.js';
import { copyTemplates, createDirectoryStructure, install } from '../../../src/core/installer.js';
import { INIT_MARKER, LOCK_FILE, withProjectLock } from '../../../src/core/project-lock.js';
import { RunBackup } from '../../../src/core/run-backup.js';
import { installFromSnapshot } from '../../../src/core/snapshot.js';
import { exportSnapshot, syncCheck } from '../../../src/core/sync.js';
import { applyUpdates, update } from '../../../src/core/updater.js';
import { i18n } from '../../../src/i18n/index.js';
import { envWithoutGit } from '../../helpers/git-env.js';
import { type Access, watchedChild, watchLocks } from '../../helpers/lock-watch.js';
import { contentsBelow, lab, useLossLab } from '../../helpers/loss-lab.js';
import { pidSpace } from '../../helpers/pid-space.js';

useLossLab();

const REPOSITORY = join(import.meta.dir, '../../..');
const SCRIPT = join(REPOSITORY, 'scripts/sync-source-lockfile.ts');
const CONFIG = '.omcustomrc.json';
const SLOW_TEST_MS = 120_000;
const isRoot = process.getuid?.() === 0;

const text = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const agent = { version: '1', source: 'local', lastUpdated: '', hasLocalModifications: false };
/** Found before the call, so that only what `fixIssues` itself reads is watched */
const NO_HOOKS_FOLDER: CheckResult = { name: 'Hooks', status: 'fail', message: '', fixable: true };

type Entry = (project: string) => Promise<string>;
/** The reason why a call threw */
const thrown =
  (call: (project: string) => Promise<unknown>): Entry =>
  (project) =>
    call(project).then(() => 'ran', text);

/** What each entry says when it does not run; `ran` when it does */
const ENTRIES: Record<string, Entry> = {
  update: async (project) => (await update({ targetDir: project })).error ?? 'ran',
  'update of one component': async (project) =>
    (await update({ targetDir: project, components: ['rules'], force: true })).error ?? 'ran',
  'the update command': async (project) => {
    const { output } = await lab.run(project, () => updateCommand({ skipSelf: true }));
    return output.join('\n');
  },
  applyUpdates: thrown((project) => applyUpdates(project, [{ path: 'new.md', content: 'x' }])),
  'doctor --fix': async (project) => {
    let failures = 0;
    const { output } = await lab.run(project, async () => {
      failures = (await doctorCommand({ fix: true })).failCount;
    });
    return failures > 0 ? output.join('\n') : 'ran';
  },
  'export of the project': async (project) =>
    (await exportSnapshot(project, `${project}-export`)).error ?? 'ran',
  'sync:hooks': thrown((project) => syncHooksSettings({ rootDir: project })),
  'sync-source-lockfile': async (project) => {
    // With `env`: Bun.spawnSync would otherwise not see the HOME of the lab
    const env = { ...process.env };
    const child = Bun.spawnSync([process.execPath, SCRIPT], { cwd: project, env });
    return child.exitCode === 1 ? child.stderr.toString() : 'ran';
  },
  copyTemplates: thrown((project) => copyTemplates(project, 'guides', { overwrite: true })),
  createDirectoryStructure: thrown(createDirectoryStructure),
  updateConfig: thrown((project) => updateConfig(project, { language: 'ko' })),
  setConfigValue: thrown((project) => setConfigValue(project, 'language', 'ko')),
  deleteConfig: thrown(deleteConfig),
  setAgentConfig: thrown((project) => setAgentConfig(project, 'a', { ...agent, enabled: true })),
  removeAgentConfig: thrown((project) => removeAgentConfig(project, 'a')),
  // The version is read before anybody watches
  saveConfig: thrown((project) => {
    const version = { bytes: readFileSync(join(project, CONFIG)) };
    return saveConfig(project, getDefaultConfig(), { version });
  }),
  fixIssues: thrown((project) => fixIssues([NO_HOOKS_FOLDER], project)),
};
/** These repair an interrupted init, so only a lock stops them */
const INSTALLERS: Record<string, Entry> = {
  install: async (project) => (await install({ targetDir: project, backup: true })).error ?? 'ran',
  'the init command': async (project) => {
    const { failure } = await lab.init(project);
    return failure ?? 'ran';
  },
  installFromSnapshot: async (project) => {
    const snapshot = join(lab.root, 'snapshot');
    const result = await installFromSnapshot(project, snapshot, {});
    return result.errors?.join('\n') ?? 'ran';
  },
};

const lockOf = (changes: object = {}): string =>
  JSON.stringify({
    schemaVersion: 1,
    runId: '11111111-1111-4111-8111-111111111111',
    pid: 1,
    host: hostname(),
    space: pidSpace(),
    startedAt: '2026-01-02T03:04:05.678Z',
    command: 'doctor --fix',
    ...changes,
  });
const putLock = (dir: string): Promise<void> => writeFile(join(dir, LOCK_FILE), lockOf());
const putMarker = (dir: string): Promise<void> => writeFile(join(dir, INIT_MARKER), '{}');

/** An installed project with something left to do for every entry. */
async function outdated(): Promise<string> {
  const project = await lab.project('older');
  await rm(join(project, '.claude/hooks'), { recursive: true });
  return project;
}

/** Runs `run` as code that is not called by the holder of a lock. */
const rootContext = new AsyncResource('test');
const outside = (run: () => Promise<void>): Promise<void> => rootContext.runInAsyncScope(run);

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('another command is running', () => {
  it.each(Object.entries({ ...ENTRIES, ...INSTALLERS }))(
    '%s changes nothing and names it',
    async (_name, entry) => {
      const project = await outdated();
      await putLock(project);
      const before = await contentsBelow(project);

      const said = await entry(project);

      expect(said).toMatch(/is running in|the project is locked \(running\)/);
      expect(said).toContain('Nothing was written');
      expect(await contentsBelow(project)).toEqual(before);
      expect(existsSync(`${project}-export`)).toBe(false);
    },
    SLOW_TEST_MS
  );

  it('the message says what runs where, in both languages', async () => {
    const project = await lab.project('installed');
    await putLock(project);
    const values = { project, command: 'doctor --fix', pid: 1, time: '2026-01-02T03:04:05.678Z' };

    for (const language of ['en', 'ko'] as const) {
      await i18n.changeLanguage(language);
      const { error } = await update({ targetDir: project });
      expect(error).toBe(i18n.t('lock.running', values));
      expect(error).toContain('doctor --fix');
      expect(error).not.toContain('{{');
    }
  });

  it('a lock that nobody can judge is named with the file to delete', async () => {
    const project = await lab.project('installed');
    await writeFile(join(project, LOCK_FILE), lockOf({ host: 'elsewhere.example' }));

    for (const language of ['en', 'ko'] as const) {
      await i18n.changeLanguage(language);
      const { error = '' } = await update({ targetDir: project });
      expect(error).toContain('elsewhere.example');
      expect(error).not.toContain('{{');
      expect(error.split('\n').slice(1)).toEqual([`  - ${join(project, LOCK_FILE)}`]);
    }
  });

  it('who only reads goes on, and doctor mentions it', async () => {
    const project = await lab.project('installed');
    await putLock(project);
    const before = await contentsBelow(project);

    expect((await update({ targetDir: project, dryRun: true })).error).toBeUndefined();
    expect((await syncCheck(project)).error).toBeUndefined();
    await lab.run(project, async () => {
      const result = await doctorCommand({});
      expect(result.success).toBe(true);
      expect(result.checks).toContainEqual(
        expect.objectContaining({
          name: 'Lock',
          status: 'warn',
          message: expect.stringContaining('is running in'),
        })
      );
    });
    expect(await contentsBelow(project)).toEqual(before);
  });
});

describe('an init was interrupted', () => {
  it.each(Object.entries(ENTRIES))(
    '%s changes nothing and says how to go on',
    async (_name, entry) => {
      const project = await outdated();
      await putMarker(project);
      const before = await contentsBelow(project);

      const said = await entry(project);

      expect(said).toContain('omcustom init --rollback');
      expect(said).toContain('Nothing was written');
      expect(await contentsBelow(project)).toEqual(before);
      expect(existsSync(`${project}-export`)).toBe(false);
    },
    SLOW_TEST_MS
  );

  it('an export says so also when .claude is in the backup of the init', async () => {
    const project = await lab.project('empty');
    await putMarker(project);
    const { success, error } = await exportSnapshot(project, `${project}-export`);
    expect([success, error]).toEqual([false, expect.stringContaining('omcustom init --rollback')]);
  });

  it('who only reads stops as well, and doctor counts it as a failure', async () => {
    const project = await lab.project('installed');
    await putMarker(project);

    expect((await update({ targetDir: project, dryRun: true })).error).toContain('--rollback');
    const check = await syncCheck(project);
    expect(check).toMatchObject({ inSync: false, error: expect.stringContaining('--rollback') });
    await lab.run(project, async () => {
      const result = await doctorCommand({});
      expect(result.success).toBe(false);
      expect(result.checks.filter(({ status }) => status === 'fail')).toEqual([
        expect.objectContaining({ name: 'Init', message: expect.stringContaining('--rollback') }),
      ]);
    });
  });

  it('the commands say where to run them, unless that is the current folder', async () => {
    const project = await lab.project('installed');
    await putMarker(project);
    const errorOf = async (batch: boolean): Promise<string> => {
      let error: string | undefined;
      await lab.run(project, async () => {
        ({ error } = await update({ targetDir: project, batch }));
      });
      return error ?? '';
    };
    expect(await errorOf(false)).toBe(i18n.t('interruptedInit', { project }));
    expect(await errorOf(true)).toContain(`'cd ${project} && omcustom init --rollback'`);

    const spaced = join(project, 'My $HOME "x"');
    await mkdir(spaced);
    await putMarker(spaced);
    const { error } = await update({ targetDir: spaced });
    expect(error).toContain(`'cd "${project}/My \\$HOME \\"x\\"" && omcustom init'`);
  });
});

describe('a run was killed while a file of the user had no name (no hard links)', () => {
  /** What such a run leaves: the original beside its place, and a note */
  async function movedAside(project: string, path: string): Promise<string> {
    const [aside, original] = ['aside', 'original'].map(
      (ending) => `${path}.omcustom-12-0123456789ab.${ending}`
    ) as [string, string];
    const backup = new RunBackup(project, '.omcustom-backup-');
    await backup.note({ kind: 'moved', file: path, places: [aside, original] });
    await rename(join(project, path), join(project, aside));
    return aside;
  }

  it('the next command puts the original back before it reads anything', async () => {
    const project = await lab.project('installed');
    const paths = ['CLAUDE.md', '.claude/settings.local.json', 'guides/index.yaml', CONFIG];
    const asides: string[] = [];
    for (const path of paths) asides.push(await movedAside(project, path));
    expect((await lab.update()(project)).failure).toBeNull();
    const installed = await contentsBelow(await lab.project('installed'));
    const now = await contentsBelow(project);
    for (const path of paths) expect(now.get(path)).toBe(installed.get(path) ?? '');
    expect(asides.filter((path) => now.has(path))).toEqual([]);
    expect([...now.keys()].filter((path) => path.includes('note-'))).toEqual([]);
  });

  it('one whose place has a file is named once, with its path, and stays', async () => {
    const project = await lab.project('installed');
    const path = join(project, await movedAside(project, 'CLAUDE.md'));
    const original = await fsp.readFile(path, 'utf-8');
    await writeFile(join(project, 'CLAUDE.md'), '# saved meanwhile\n');
    const { output } = await lab.init(project);
    expect(output.filter((line) => line === i18n.t('originalLeft', { path }))).toHaveLength(1);
    expect(await fsp.readFile(path, 'utf-8')).toBe(original);
  });
});

describe('two projects at once', () => {
  it.each([
    ['lock', putLock, 'is running in'],
    ['marker', putMarker, '--rollback'],
  ] as const)('a snapshot with a %s is not installed', async (_name, put, reason) => {
    const project = await lab.project('installed');
    const snapshot = await lab.project('installed');
    await put(snapshot);
    const before = await contentsBelow(project);

    const result = await installFromSnapshot(project, snapshot, {});

    expect(result.failed).toBe(true);
    expect(result.errors?.join('\n')).toContain(reason);
    expect(result.errors?.join('\n')).toContain(snapshot);
    expect(await contentsBelow(project)).toEqual(before);
  });

  it('a snapshot that changes while it is installed is a failure', async () => {
    const project = await lab.project('installed');
    const snapshot = await lab.project('installed');
    const [first, last] = ['.claude/agents/arch-documenter.md', 'CLAUDE.md'];
    const copy = fsp.readFile;
    let isChanged = false;
    const spy = spyOn(fsp, 'readFile').mockImplementation((async (
      path: string,
      ...rest: never[]
    ) => {
      const content = await copy(path, ...rest);
      if (path === join(snapshot, first) && !isChanged) {
        isChanged = true;
        for (const name of [first, last]) await writeFile(join(snapshot, name), 'after');
      }
      return content;
    }) as typeof fsp.readFile);
    const result = await installFromSnapshot(project, snapshot, {}).finally(() =>
      spy.mockRestore()
    );
    expect(isChanged).toBe(true);
    expect(result.errors?.join('\n')).toBe(
      `${snapshot} changed while it was installed. Run the command again`
    );
    expect((await installFromSnapshot(project, snapshot, {})).failed).toBeUndefined();
  });

  it.each([
    ['lock', putLock, 'is running in'],
    ['marker', putMarker, '--rollback'],
  ] as const)('nothing is exported into a folder with a %s', async (_name, put, reason) => {
    const project = await lab.project('installed');
    const target = `${project}-export`;
    expect((await exportSnapshot(project, target)).success).toBe(true);
    await writeFile(join(project, 'guides/new.md'), 'new');
    await put(target);
    const before = await contentsBelow(target);

    const result = await exportSnapshot(project, target);

    expect(result).toMatchObject({ success: false, error: expect.stringContaining(reason) });
    expect(await contentsBelow(target)).toEqual(before);
  });

  it('a project around the target is locked, and no folder of the attempt stays', async () => {
    const project = await lab.project('installed');
    const other = await lab.project('installed');
    await putLock(other);

    const result = await exportSnapshot(project, join(other, 'a/b/snapshot'));

    expect(result.error).toContain('is running in');
    expect(existsSync(join(other, 'a'))).toBe(false);
    await rm(join(other, LOCK_FILE));
    expect((await exportSnapshot(project, join(other, 'a/b/snapshot'))).success).toBe(true);
    expect((await readdir(other)).filter((name) => name.startsWith(LOCK_FILE))).toEqual([]);
  });

  it('a target in a project is locked itself as well: another run may just be starting there', async () => {
    const source = await lab.project('installed');
    const around = await lab.project('installed');
    const target = join(around, 'sub');
    await mkdir(target);
    await withProjectLock(target, 'init', () =>
      outside(async () => {
        const result = await exportSnapshot(source, target);
        expect(result).toMatchObject({ success: false, error: expect.stringContaining("'init'") });
        expect(await readdir(target)).toEqual([LOCK_FILE]);
      })
    );
    expect((await exportSnapshot(source, target)).success).toBe(true);
  });

  it('a new target that somebody uses before it is locked is refused', async () => {
    const source = await lab.project('installed');
    const target = `${source}-export`;
    const folderOf = fsp.mkdir;
    let isUsed = false;
    // The export makes the folder, and looks at it again when it has the lock
    const spy = spyOn(fsp, 'mkdir').mockImplementation((async (path: string, ...rest: never[]) => {
      const made = await folderOf(path, ...rest);
      if (path === target && !isUsed) {
        isUsed = true;
        await writeFile(join(target, 'theirs.md'), 'theirs');
      }
      return made;
    }) as typeof fsp.mkdir);
    const result = await exportSnapshot(source, target).finally(() => spy.mockRestore());
    expect(isUsed).toBe(true);
    expect(result.success).toBe(false);
    expect(result.refused).toBeDefined();
    expect([...(await contentsBelow(target))]).toEqual([['theirs.md', 'theirs']]);
  });

  it('two exports into each other: none waits, and one of them runs', async () => {
    const [one, other] = [await lab.project('installed'), await lab.project('installed')];
    const pairs = [
      [one, join(other, 'x')],
      [other, join(one, 'x')],
    ] as const;
    const results = await Promise.all(pairs.map(([from, to]) => exportSnapshot(from, to)));

    expect(results.some(({ success }) => success)).toBe(true);
    for (const [index, { success, error }] of results.entries()) {
      const target = pairs[index]?.[1] ?? '';
      expect(existsSync(target)).toBe(success);
      if (!success) expect(error).toContain('is running in');
    }
    for (const project of [one, other]) expect(await readdir(project)).not.toContain(LOCK_FILE);
  });

  it.skipIf(isRoot)('a source that can only be read has to stay as it is meanwhile', async () => {
    const source = await lab.project('installed');
    const target = `${source}-export`;
    await chmod(source, 0o555);
    expect((await exportSnapshot(source, target)).success).toBe(true);
    const first = await contentsBelow(target);

    // Somebody else, who may write there, updates it while it is copied
    const [a, b] = ['CLAUDE.md', 'guides/index.yaml'].map((name) => join(source, name));
    const readOf = fsp.readFile;
    let isChanged = false;
    const spy = spyOn(fsp, 'readFile').mockImplementation((async (
      path: string,
      ...rest: never[]
    ) => {
      const content = await readOf(path, ...rest);
      if (!isChanged && [a, b].includes(path) && existsSync(target)) {
        isChanged = true;
        for (const file of [a, b]) await writeFile(file ?? '', 'after');
      }
      return content;
    }) as typeof fsp.readFile);
    const result = await exportSnapshot(source, target).finally(() => spy.mockRestore());
    await chmod(source, 0o755);
    expect(isChanged).toBe(true);
    expect(result.success).toBe(false);
    expect(result.error).toContain('changed during the export');
    // No record says that this is a snapshot of one state
    const lockfile = '.omcustom.lock.json';
    expect((await contentsBelow(target)).get(lockfile)).toBe(first.get(lockfile) ?? '');
  });

  it('an export into the project itself shares its lock', async () => {
    const project = await lab.project('installed');
    expect((await exportSnapshot(project, join(project, 'snapshot'))).success).toBe(true);
  });

  it('a target with only a lock in it is still empty', async () => {
    const project = await lab.project('installed');
    const target = `${project}-export`;
    await mkdir(target);
    const dead = Bun.spawn(['true']);
    await dead.exited;
    await writeFile(join(target, LOCK_FILE), lockOf({ pid: dead.pid }));

    expect((await exportSnapshot(project, target)).success).toBe(true);
    expect(await readdir(target)).not.toContain(LOCK_FILE);
  });
});

/** What was read or changed while nobody held the lock, or another run than at the beginning did. */
const outsideOneRun = (accesses: readonly Access[]): string[] => {
  const run = accesses.find((access) => access.run !== null)?.run;
  return accesses.filter((access) => access.run === null || access.run !== run).map((a) => a.what);
};

describe('while a command writes', () => {
  const WRITERS = { ...ENTRIES, ...INSTALLERS };
  const {
    'sync-source-lockfile': _child,
    'sync:hooks': _repository,
    'export of the project': _export,
    ...inProcess
  } = WRITERS;

  it.each(Object.entries(inProcess))(
    '%s holds the lock from its first read to its last change, and leaves none',
    async (_name, entry) => {
      const project = await outdated();
      await setAgentConfig(project, 'a', { ...agent, enabled: false });

      const found = await watchLocks([project], () => entry(project));

      expect(outsideOneRun(found)).toEqual([]);
      expect(found.some(({ kind }) => kind === 'change')).toBe(true);
      expect((await readdir(project)).filter((name) => name.startsWith(LOCK_FILE))).toEqual([]);
    },
    SLOW_TEST_MS
  );

  it('an export holds the source, the target and the project around it', async () => {
    const source = await lab.project('installed');
    const around = await lab.project('installed');
    const target = join(around, 'a/snapshot');
    const result = { success: false };
    const found = await watchLocks([source, target], async () => {
      Object.assign(result, await exportSnapshot(source, target));
    });
    expect(result.success).toBe(true);
    for (const project of [source, target]) {
      const own = found.filter((access) => access.project === project);
      expect([project, outsideOneRun(own)]).toEqual([project, []]);
      expect(own.length).toBeGreaterThan(100);
    }
    const inAround = await watchLocks([around], () => exportSnapshot(source, `${target}-2`));
    // The folder is made first: nobody can lock one that is not there
    expect(outsideOneRun(inAround).filter((what) => !what.startsWith('mkdir'))).toEqual([]);
  });

  it('the scripts of this repository hold it too', async () => {
    const project = join(lab.root, 'repository');
    const files = ['.claude/hooks/hooks.json', '.claude/settings.json'];
    for (const name of [...files, ...files.map((file) => `templates/${file}`)]) {
      await mkdir(dirname(join(project, name)), { recursive: true });
      await fsp.copyFile(join(REPOSITORY, name), join(project, name));
    }
    for (const name of [files[1] ?? '', `templates/${files[1]}`]) {
      await writeFile(join(project, name), '{ "hooks": {}, "mine": 1 }');
    }
    const changes: string[] = [];
    const found = await watchLocks([project], async () => {
      const { files } = await syncHooksSettings({ rootDir: project });
      changes.push(...files.map(({ status }) => status));
    });
    expect(changes).toEqual(['updated', 'updated']);
    expect(outsideOneRun(found)).toEqual([]);

    const older = await lab.project('older');
    execFileSync('git', ['init', '-q'], { cwd: older, env: envWithoutGit({ pinConfig: true }) });
    await rm(join(older, '.omcustom.lock.json'));
    const byScript = watchedChild([SCRIPT], older, join(lab.root, 'log'));
    expect(byScript.some(({ kind }) => kind === 'change')).toBe(true);
    expect(outsideOneRun(byScript)).toEqual([]);
  });

  it('the check above does find an access without the lock, or with the one of another', async () => {
    const project = await lab.project('empty');
    const path = join(project, 'x');
    const found = await watchLocks([project], async () => {
      await fsp.writeFile(path, '');
      await withProjectLock(project, 'one', () => fsp.readFile(path));
      await withProjectLock(project, 'other', () => fsp.writeFile(path, ''));
    });
    expect(outsideOneRun(found)).toEqual(['writeFile x', 'writeFile x']);
  });

  it('init holds it also while it asks', async () => {
    const project = await lab.project('installed');
    let other: string | undefined;
    const spies = [
      spyOn(wizard, 'isInteractiveMode').mockReturnValue(true),
      spyOn(wizard, 'runInitWizard').mockImplementation(async () => {
        // Another process
        const env = { ...process.env };
        const child = Bun.spawnSync([process.execPath, SCRIPT], { cwd: project, env });
        other = child.stderr.toString();
        return { lang: 'en', domain: undefined, teamMode: false, cancelled: true };
      }),
    ];
    const { failure } = await lab.run(project, async () => {
      await initCommand({});
    });
    for (const spy of spies) spy.mockRestore();
    expect(failure).toBeNull();
    expect(other).toContain('the project is locked (running)');
    expect(existsSync(join(project, LOCK_FILE))).toBe(false);
  });

  it.skipIf(isRoot)('a project that cannot be locked is left alone', async () => {
    const project = await outdated();
    await chmod(project, 0o555);
    const before = await contentsBelow(project);
    const { error } = await update({ targetDir: project });
    await chmod(project, 0o755);
    expect(error).toContain(`${project} cannot be locked: EACCES`);
    expect(await contentsBelow(project)).toEqual(before);
  });
});

describe('a folder that does not exist', () => {
  it('a batch says that nothing is installed there, and nothing makes the folder', async () => {
    const missing = join(await lab.project('empty'), 'missing');
    expect(await update({ targetDir: missing, batch: true })).toMatchObject({
      success: true,
      notInstalled: true,
    });
    await deleteConfig(missing);
    await removeAgentConfig(missing, 'a');
    expect(existsSync(missing)).toBe(false);
  });

  /** `project` is missing for the first look at it, and there again for the second */
  async function awayAtFirst(project: string, run: () => Promise<unknown>): Promise<void> {
    let isAway = true;
    const spies = ['access', 'stat', 'lstat', 'realpath'].map((name) => {
      const original = Reflect.get(fsp, name) as (...args: unknown[]) => Promise<unknown>;
      return spyOn(fsp, name as 'stat').mockImplementation((async (...args: unknown[]) => {
        if (isAway && args[0] === project) {
          isAway = false;
          throw Object.assign(new Error('ENOENT: away'), { code: 'ENOENT' });
        }
        return original(...args);
      }) as typeof fsp.stat);
    });
    try {
      await run();
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(isAway).toBe(false);
  }

  it.each([
    ['update'],
    ['deleteConfig'],
    ['removeAgentConfig'],
  ])('one that comes back is not written without its lock (%s)', async (name) => {
    const project = await outdated();
    await setAgentConfig(project, 'a', { ...agent, enabled: false });
    await putMarker(project);
    await withProjectLock(
      project,
      'init',
      async () => {
        const before = await contentsBelow(project);
        // Not in the context that holds the lock
        const run = {
          update: () => update({ targetDir: project, batch: true, components: ['guides'] }),
          deleteConfig: () => deleteConfig(project),
          removeAgentConfig: () => removeAgentConfig(project, 'a'),
        }[name];
        await outside(() => awayAtFirst(project, () => run?.().catch(() => undefined) as never));
        expect(await contentsBelow(project)).toEqual(before);
      },
      { marker: 'allow' }
    );
  });

  it.skipIf(isRoot)('one that cannot be looked at is a failure, not a missing one', async () => {
    const parent = await lab.project('empty');
    const project = join(parent, 'project');
    await mkdir(project);
    await chmod(parent, 0o000);
    try {
      const result = await update({ targetDir: project, batch: true });
      expect(result.notInstalled).toBeUndefined();
      expect(result).toMatchObject({ success: false, error: expect.stringContaining('EACCES') });
      expect(await thrown(deleteConfig)(project)).toContain('EACCES');
      expect(await thrown((dir) => removeAgentConfig(dir, 'a'))(project)).toContain('EACCES');
    } finally {
      await chmod(parent, 0o755);
    }
  });

  it('a single update, install and the config functions make it', async () => {
    const parent = await lab.project('empty');
    await setConfigValue(join(parent, 'config'), 'language', 'ko');
    expect(existsSync(join(parent, 'config', CONFIG))).toBe(true);
    await update({ targetDir: join(parent, 'update') });
    expect(existsSync(join(parent, 'update', CONFIG))).toBe(true);
    await createDirectoryStructure(join(parent, 'structure'));
    expect(existsSync(join(parent, 'structure/.claude'))).toBe(true);
  });
});

describe('a project behind a link', () => {
  it('is locked by both of its names', async () => {
    const project = await lab.project('installed');
    const moved = `${project}-real`;
    await rename(project, moved);
    await symlink(moved, project);
    await putLock(moved);
    expect((await update({ targetDir: project })).error).toContain('is running in');
  });
});
