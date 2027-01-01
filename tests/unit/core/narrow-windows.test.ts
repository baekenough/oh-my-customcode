/**
 * Somebody else writes in the last moment that a command leaves open: after the read-back of an
 * original, while a folder of the backup is made, between two writes. What the user wrote is somewhere
 * afterwards, and nothing is written to a file that was not looked at.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { checkHooks } from '../../../src/cli/doctor.js';
import { initAction } from '../../../src/cli/init.js';
import {
  ensureBackupGitignore,
  renameNestedInstructionFilesDetailed,
} from '../../../src/core/backup-layout.js';
import { loadConfig, readConfig, saveConfig, updateConfig } from '../../../src/core/config.js';
import { registerMissingHooks } from '../../../src/core/hook-registration.js';
import { syncHooksSettings } from '../../../src/core/hooks-settings-sync.js';
import { findRoots, InitTransaction } from '../../../src/core/init-rollback.js';
import { copyTemplates, install } from '../../../src/core/installer.js';
import {
  LOCKFILE_NAME,
  readLockfile,
  recordInstalledVersion,
  replaceLockfile,
} from '../../../src/core/lockfile.js';
import { ReplaceGuard, RunBackup } from '../../../src/core/replace-guard.js';
import * as retiredLists from '../../../src/core/retired-template-paths.js';
import { installFromSnapshot } from '../../../src/core/snapshot.js';
import { exportSnapshot } from '../../../src/core/sync.js';
import { applyUpdates, type UpdateOptions, update } from '../../../src/core/updater.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';
import * as logger from '../../../src/utils/logger.js';
import { envWithoutGit } from '../../helpers/git-env.js';
import {
  backupFolders,
  contentsBelow,
  filesBelow,
  lab,
  put,
  sha256,
  useLossLab,
} from '../../helpers/loss-lab.js';

useLossLab();

const SHARED = '.claude/settings.json';
const CONFIG = '.omcustomrc.json';
const LATE = 'the last words\n';
const CHANGED = 'it changed during this run';
const text = (project: string, path: string): Promise<string> =>
  readFile(join(project, path), 'utf-8');
const json = async (project: string, path: string) => JSON.parse(await text(project, path));
const exists = (project: string, path: string): Promise<boolean> =>
  lstat(join(project, path)).then(
    () => true,
    () => false
  );
const holdersOf = async (project: string, part: string): Promise<string[]> =>
  [...(await contentsBelow(project))].filter(([, now]) => now.includes(part)).map(([path]) => path);
const outcome = (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => 'done',
    (err: Error) => err.message
  );
const gitInit = (project: string): void => {
  execFileSync('git', ['init', '-q'], { cwd: project, env: envWithoutGit({ pinConfig: true }) });
};

/** Save as an editor does that makes a new file */
async function saveAs(project: string, path: string, content: string): Promise<void> {
  await writeFile(join(project, 'editor.tmp'), content);
  await rename(join(project, 'editor.tmp'), join(project, path));
}
async function relink(project: string, path: string, target: string): Promise<void> {
  await symlink(target, join(project, 'editor.link'));
  await rename(join(project, 'editor.link'), join(project, path));
}

const spies: { mockRestore(): void }[] = [];
const editors: fsp.FileHandle[] = [];
afterEach(async () => {
  for (const spy of spies.splice(0).reverse()) spy.mockRestore();
  // One that a failed test left open would fail a later test when it is collected
  for (const editor of editors.splice(0)) await editor.close().catch(() => undefined);
});

type Operation = 'rename' | 'unlink' | 'mkdir' | 'readFile';
/** Do `edit` once, right before (or after) the first call of `name` that `isMeant` */
function around(
  name: Operation,
  isMeant: (path: string, to: string) => boolean,
  edit: () => Promise<unknown>,
  when: 'before' | 'after' = 'before'
): () => boolean {
  const original = Reflect.get(fsp, name) as (...args: unknown[]) => Promise<unknown>;
  let isDone = false;
  spies.push(
    spyOn(fsp, name as 'rm').mockImplementation((async (...args: unknown[]) => {
      const isNow = !isDone && isMeant(String(args[0]), String(args[1]));
      isDone ||= isNow;
      if (isNow && when === 'before') await edit();
      const result = await original(...args);
      if (isNow && when === 'after') await edit();
      return result;
    }) as never)
  );
  return () => isDone;
}

const lstatOrNothing = (path: string): boolean => {
  try {
    return lstatSync(path) !== null;
  } catch {
    return false;
  }
};
const isInode = (path: string, ino: number): boolean => {
  try {
    return lstatSync(path).ino === ino;
  } catch {
    return false;
  }
};

/** An editor that opened `path` before the run and still has it open when that is over */
async function openEditor(path: string) {
  const editor = await open(path, 'r+');
  editors.push(editor);
  const { ino } = await stat(path);
  const write = async (): Promise<void> => {
    await editor.truncate(0);
    await editor.write(LATE, 0);
  };
  return {
    ino,
    write,
    async end(): Promise<void> {
      await write();
      await editor.close();
    },
  };
}

describe('IT-01: the last name of an original that may hold a text of the user stays', () => {
  const guardOf = (project: string): ReplaceGuard =>
    new ReplaceGuard(project, new RunBackup(project, '.omcustom-backup-'));
  type Writer = [path: string, run: (project: string) => Promise<unknown>];
  const WRITERS: Record<string, Writer> = {
    '.gitignore': ['.gitignore', (project) => ensureBackupGitignore(project)],
    'the config': [CONFIG, (project) => updateConfig(project, { language: 'ko' })],
    'a file of which only the mode changes': [
      'mine.sh',
      async (project) => {
        const source = join(project, 'source.sh');
        await writeFile(source, 'start\n');
        await chmod(source, 0o755);
        await guardOf(project).copyFile(source, join(project, 'mine.sh'));
      },
    ],
    'a lockfile with a key of the user': [
      LOCKFILE_NAME,
      async (project) => {
        const lockfile = await readLockfile(project);
        if (lockfile) await replaceLockfile(project, { ...lockfile, templateVersion: '9.9.9' });
      },
    ],
  };
  it.each(Object.entries(WRITERS))('%s', async (_name, [path, run]) => {
    const project = await lab.project('installed');
    gitInit(project);
    await mkdir(join(project, '.omcustom-backup-1'));
    await put(project, '.gitignore', 'mine\n');
    await put(project, 'mine.sh', 'start\n');
    await put(
      project,
      LOCKFILE_NAME,
      JSON.stringify({ ...(await json(project, LOCKFILE_NAME)), notes: 'mine' }, null, 2)
    );
    const editor = await openEditor(join(project, path));
    await run(project);
    expect(isInode(join(project, path), editor.ino)).toBe(false);
    await editor.end();
    expect(await holdersOf(project, LATE)).toEqual([expect.stringMatching(/^\.omcustom-backup-/)]);
  });

  it('what the run itself wrote stays too when it writes the file again', async () => {
    const project = await lab.project('empty');
    const guard = guardOf(project);
    await guard.writeText(join(project, 'mine.md'), 'one');
    const editor = await openEditor(join(project, 'mine.md'));
    await guard.writeText(join(project, 'mine.md'), 'two');
    await editor.end();
    expect(await holdersOf(project, LATE)).toHaveLength(1);
  });

  it('an editor replaces the file by a new one: the old one stays too', async () => {
    const project = await lab.project('empty');
    await put(project, 'mine.md', 'start');
    const editor = await openEditor(join(project, 'mine.md'));
    around(
      'readFile',
      (at) => at.includes('-backup-'),
      () => saveAs(project, 'mine.md', 'new one')
    );
    const guard = guardOf(project);
    const said = await outcome(guard.writeText(join(project, 'mine.md'), 'packaged'));
    await editor.end();
    expect(said).toContain(CHANGED);
    expect(await text(project, 'mine.md')).toBe('new one');
    const [kept = ''] = await holdersOf(project, LATE);
    expect(kept).toContain('-backup-');
    expect(said).toContain(kept);
  });

  it('only what equals a shipped version leaves no backup, and an update without changes none', async () => {
    const project = await lab.project('installed');
    const lock = await json(project, LOCKFILE_NAME);
    const paths = ['.claude/agents/arch-documenter.md', '.claude/skills/dev-review/SKILL.md'];
    for (const path of paths) {
      await put(project, path, 'from an older release\n');
      const size = 'from an older release\n'.length;
      const templateHash = sha256('from an older release\n');
      lock.files[path] = { ...lock.files[path], templateHash, size };
    }
    await put(project, LOCKFILE_NAME, JSON.stringify(lock, null, 2));
    expect((await lab.update()(project)).failure).toBeNull();
    for (const path of paths) expect(await text(project, path)).not.toContain('older release');
    const folders = await backupFolders(project);
    const kept = await Promise.all(folders.map((folder) => filesBelow(join(project, folder))));
    const isAsked = (path: string): boolean => /lock\.json|agents\/|skills\//.test(path);
    // The old lockfile goes too: it holds only what omcustom wrote
    expect(kept.flat().filter(isAsked)).toEqual([]);
    // Nothing changes any more
    const after = await contentsBelow(project);
    expect((await lab.update()(project)).failure).toBeNull();
    expect(await contentsBelow(project)).toEqual(after);
  });
});

describe('IT-02: instruction files in a backup, without hard links', () => {
  it('keep their name, the open file and a warning', async () => {
    const project = await lab.project('empty');
    const path = 'guides/topic/CLAUDE.md';
    await put(project, path, 'start');
    const editor = await openEditor(join(project, path));
    const said: string[] = [];
    const failure = Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP' });
    spies.push(
      spyOn(fsp, 'link').mockRejectedValue(failure),
      spyOn(logger, 'warn').mockImplementation((key, values) => {
        said.push(`${key} ${JSON.stringify(values)}`);
      })
    );
    const { renamed } = await renameNestedInstructionFilesDetailed(join(project, 'guides'));
    await editor.end();
    expect(renamed).toBe(0);
    expect(await text(project, path)).toBe(LATE);
    expect(said).toEqual([expect.stringContaining(path)]);
  });
});

describe('IT-03: a link that leads elsewhere since it was read', () => {
  const TEMPLATE = 'templates/.claude/settings.json';

  it('sync:hooks: between its two writes', async () => {
    const project = await lab.project('empty');
    const hooks = await readFile(resolveTemplatePath('.claude/hooks/hooks.json'), 'utf-8');
    for (const base of ['', 'templates/']) {
      await put(project, `${base}.claude/hooks/hooks.json`, hooks);
    }
    for (const path of [SHARED, CONFIG, 'cfg']) await put(project, path, '{}');
    await symlink('../../cfg', join(project, TEMPLATE));
    const isDone = around(
      'rename',
      (_from, to) => to === join(project, SHARED),
      () => relink(project, TEMPLATE, `../../${CONFIG}`),
      'after'
    );
    const said = await outcome(syncHooksSettings({ rootDir: project }));
    expect(isDone()).toBe(true);
    expect(said).toContain(CHANGED);
    expect(await text(project, CONFIG)).toBe('{}');
  });

  it('the config: to a file with the same bytes', async () => {
    const project = await lab.project('empty');
    for (const name of ['one', 'two']) await put(project, name, '{"mine": 1}');
    await symlink('one', join(project, CONFIG));
    const { config, version } = await readConfig(project);
    await relink(project, CONFIG, 'two');
    config.language = 'ko';
    expect(await outcome(saveConfig(project, config, { version }))).toContain(CHANGED);
    expect(await outcome(saveConfig(project, config))).toContain(CHANGED);
    for (const name of ['one', 'two']) expect(await text(project, name)).toBe('{"mine": 1}');
  });

  /** A project in which `path` is a link to `cfg/one`, and `cfg/two` holds the same */
  async function linked(path: string): Promise<{ project: string; start: string; back: string }> {
    const project = await lab.project('older');
    gitInit(project);
    await put(project, '.gitignore', 'mine\n');
    if (path === 'CLAUDE.md') await put(project, path, '# MINE\n');
    if (path === LOCKFILE_NAME) {
      await put(project, path, JSON.stringify({ ...(await json(project, path)), notes: 'mine' }));
    }
    const start = await text(project, path);
    const back = '../'.repeat(path.split('/').length - 1);
    await rm(join(project, path));
    for (const name of ['one', 'two']) await put(project, `cfg/${name}`, start);
    await symlink(`${back}cfg/one`, join(project, path));
    return { project, start, back };
  }

  it.each([
    'CLAUDE.md',
    LOCKFILE_NAME,
    '.gitignore',
  ])('update: %s, whenever it happens', async (path) => {
    for (let at = 1, isDone = true; isDone && at < 12; at++) {
      const { project, start, back } = await linked(path);
      const { readFile: read } = fsp;
      let reads = 0;
      isDone = false;
      const spy = spyOn(fsp, 'readFile').mockImplementation((async (
        from: string,
        ...rest: never[]
      ) => {
        const content = await read(from, ...rest);
        if (from === join(project, path) && ++reads === at) {
          isDone = true;
          await relink(project, path, `${back}cfg/two`);
        }
        return content;
      }) as typeof read);
      await update({ targetDir: project }).finally(() => spy.mockRestore());
      if (!isDone) break;
      const [one, two] = [await text(project, 'cfg/one'), await text(project, 'cfg/two')];
      // Read again after the change, `two` is what the run has looked at: then its text is kept
      if (two !== start) {
        expect([at, await holdersOf(project, start)]).toEqual([
          at,
          expect.arrayContaining([expect.stringContaining('-backup-')]),
        ]);
      }
      expect([at, one]).toEqual([at, start]);
    }
  }, 120_000);

  it('a write is refused when the way to the file is another one than at the read', async () => {
    const project = await lab.project('empty');
    for (const name of ['one', 'two']) await put(project, name, 'start');
    await symlink('one', join(project, 'link.md'));
    await symlink('link.md', join(project, 'first.md'));
    const { readUserFile, replaceUserFile } = await import('../../../src/core/user-file.js');
    const seen = await readUserFile(join(project, 'first.md'));
    // The first link stays as it is; the second one changes
    await relink(project, 'link.md', 'two');
    const change = { read: seen.bytes, place: seen.place, next: 'packaged' };
    const backup = new RunBackup(project, '.omcustom-backup-');
    const run = replaceUserFile(project, join(project, 'first.md'), change, backup);
    expect(await outcome(run)).toContain(CHANGED);
    for (const name of ['one', 'two']) expect(await text(project, name)).toBe('start');
  });
});

describe('IT-04: a config whose version nobody knows', () => {
  it('a copy, after the file became another one', async () => {
    const project = await lab.project('empty');
    await put(project, 'one', '{"mine": "v1"}');
    await put(project, 'two', '{"mine": "v2"}');
    await symlink('one', join(project, CONFIG));
    const copy = { ...(await loadConfig(project)), language: 'ko' as const };
    await relink(project, CONFIG, 'two');
    expect(await outcome(saveConfig(project, copy))).not.toBe('done');
    expect(await text(project, 'two')).toBe('{"mine": "v2"}');
  });

  it('a copy is refused as long as it says no version, and goes with it', async () => {
    const project = await lab.project('installed');
    const { config, version } = await readConfig(project);
    const copy = { ...config, language: 'ko' as const };
    expect(await outcome(saveConfig(project, copy))).toContain(CONFIG);
    await saveConfig(project, copy, { version });
    expect((await loadConfig(project)).language).toBe('ko');
  });

  it.each([true, false])('the file is gone (version stated: %p)', async (isStated) => {
    const project = await lab.project('installed');
    const { config, version } = await readConfig(project);
    await rename(join(project, CONFIG), join(project, 'moved'));
    config.language = 'ko';
    const said = await outcome(saveConfig(project, config, isStated ? { version } : {}));
    expect(said).toContain(CHANGED);
    expect(await exists(project, CONFIG)).toBe(false);
  });
});

describe('before a unit moves', () => {
  const MAUVE = '.claude/skills/mauve';
  const SHIPPED = 'echo shipped once\n';
  const statusLine = (command: string) => ({ statusLine: { type: 'command', command } });

  beforeEach(() => {
    const list = [{ path: `${MAUVE}/run.sh`, sha256: [sha256(SHIPPED)] }];
    spies.push(spyOn(retiredLists, 'loadRetiredTemplatePaths').mockResolvedValue(list));
  });

  async function withSkill(): Promise<string> {
    const project = await lab.project('installed');
    await put(project, `${MAUVE}/run.sh`, SHIPPED);
    const lock = await json(project, LOCKFILE_NAME);
    lock.files[`${MAUVE}/run.sh`] = {
      templateHash: sha256(SHIPPED),
      size: SHIPPED.length,
      component: 'skills',
    };
    await put(project, LOCKFILE_NAME, JSON.stringify(lock, null, 2));
    return project;
  }
  const run = (project: string, options: Partial<UpdateOptions> = {}) =>
    update({ targetDir: project, confirmOrphanRemoval: async () => true, ...options });

  it('IT-05: the lockfile says something else since the question', async () => {
    const project = await withSkill();
    const result = await run(project, {
      confirmOrphanRemoval: async () => {
        const lock = await json(project, LOCKFILE_NAME);
        lock.files[`${MAUVE}/run.sh`].templateHash = '1'.repeat(64);
        await put(project, LOCKFILE_NAME, JSON.stringify(lock, null, 2));
        return true;
      },
    });
    expect(await exists(project, `${MAUVE}/run.sh`)).toBe(true);
    expect(result.failedRepairs?.join('\n')).toContain(MAUVE);
    const { files } = await json(project, LOCKFILE_NAME);
    expect(files[`${MAUVE}/run.sh`].templateHash).toBe('1'.repeat(64));
  });

  it.each<[string, (project: string) => Promise<void>]>([
    [
      'a call',
      (project) => put(project, SHARED, JSON.stringify(statusLine(`bash ${MAUVE}/run.sh`))),
    ],
    [
      'a preserve setting',
      async (project) =>
        put(
          project,
          CONFIG,
          JSON.stringify({ ...(await json(project, CONFIG)), preserveFiles: [MAUVE] })
        ),
    ],
    ['a file in the unit', (project) => put(project, `${MAUVE}/mine.md`, 'mine')],
  ])('IT-06: %s while its place in the backup is made', async (_name, edit) => {
    const project = await withSkill();
    const isDone = around(
      'mkdir',
      (at) => at.includes('-backup-') && at.endsWith('/skills'),
      () => edit(project)
    );
    const result = await run(project);
    expect(isDone()).toBe(true);
    expect(await exists(project, `${MAUVE}/run.sh`)).toBe(true);
    expect(result.failedRepairs?.join('\n')).toMatch(/mauve.*Run the command again/);
  });

  it.each([
    'AGENTS.md',
    'CLAUDE.md',
    'desk.md',
  ])('IS-04: tools/%s, which the status line runs, is read', async (name) => {
    const project = await withSkill();
    await put(project, `tools/${name}`, `bash ${MAUVE}/run.sh\n`);
    await put(project, SHARED, JSON.stringify(statusLine(`bash tools/${name}`)));
    await run(project);
    expect(await exists(project, `${MAUVE}/run.sh`)).toBe(true);
  });
});

describe('IT-07: the lockfile is replaced only as it was read', () => {
  const OLD = { version: '2.0.50', installedAt: '2025-10-01', notes: 'initial' };
  const edited = JSON.stringify({ ...OLD, notes: 'editor-final' });

  it.each(['recordInstalledVersion', 'a snapshot install'])('%s', async (name) => {
    const project = await lab.project('empty');
    await put(project, LOCKFILE_NAME, JSON.stringify(OLD));
    const snapshot = await lab.project('empty');
    await put(snapshot, '.claude/agents/a.md', 'source');
    const original = fsp.readFile;
    let isDone = false;
    spies.push(
      spyOn(fsp, 'readFile').mockImplementation((async (path: string, ...rest: never[]) => {
        const isRecorded = new Error().stack?.includes('recordInstalledVersion') === true;
        const content = await original(path, ...rest);
        if (path === join(project, LOCKFILE_NAME) && isRecorded && !isDone) {
          isDone = true;
          await writeFile(path, edited);
        }
        return content;
      }) as typeof original)
    );
    const said =
      name === 'recordInstalledVersion'
        ? await outcome(recordInstalledVersion(project, '2.0.51'))
        : String((await installFromSnapshot(project, snapshot, { force: true })).failed);
    expect(isDone).toBe(true);
    expect(said).toMatch(/it changed during this run|true/);
    expect(await text(project, LOCKFILE_NAME)).toBe(edited);
  });

  it('update: an edit since its first read', async () => {
    const project = await lab.project('older');
    const lock = await json(project, LOCKFILE_NAME);
    const later = JSON.stringify({ ...lock, notes: 'editor-final' }, null, 2);
    // What decides about the run is read first; this is the read that the new lockfile is made from
    const { readFile: read } = fsp;
    let reads = 0;
    spies.push(
      spyOn(fsp, 'readFile').mockImplementation((async (path: string, ...rest: never[]) => {
        const content = await read(path, ...rest);
        if (path === join(project, LOCKFILE_NAME) && ++reads === 2) await writeFile(path, later);
        return content;
      }) as typeof read)
    );
    const { failedRepairs } = await update({ targetDir: project });
    expect(reads).toBeGreaterThan(1);
    expect(await text(project, LOCKFILE_NAME)).toBe(later);
    expect(failedRepairs?.join('\n')).toContain(LOCKFILE_NAME);
  });
});

describe('two names for one target', () => {
  it.each([CONFIG, SHARED])('IT-08: .gitignore is a link to %s', async (path) => {
    const project = await lab.project('installed');
    gitInit(project);
    await symlink(path, join(project, '.gitignore'));
    const before = await contentsBelow(project);
    for (const run of [lab.init, lab.update({ force: true })]) {
      expect((await run(project)).failure).toContain('.gitignore');
      expect(await contentsBelow(project)).toEqual(before);
    }
    // A caller that compares nothing
    await outcome(updateConfig(project, { language: 'ko' }));
    expect(await text(project, path)).not.toContain('-backup-');
    await json(project, path);
  });

  const AGENTS = ['be-springboot-expert.md', 'db-postgres-expert.md'] as const;
  async function twoAgents(state: 'empty' | 'older' = 'empty'): Promise<string> {
    const project = await lab.project(state);
    await put(project, 'cfg/doc', 'private');
    await mkdir(join(project, '.claude/agents'), { recursive: true });
    for (const name of AGENTS) {
      await rm(join(project, '.claude/agents', name), { force: true });
      await symlink('../../cfg/doc', join(project, '.claude/agents', name));
    }
    return project;
  }
  const RUNS: Record<string, () => Promise<[project: string, isFailed: boolean]>> = {
    install: async () => {
      const project = await twoAgents();
      const result = await install({ targetDir: project, force: true, components: ['agents'] });
      return [project, !result.success];
    },
    update: async () => {
      const project = await twoAgents('older');
      return [project, (await update({ targetDir: project })).error !== undefined];
    },
    installFromSnapshot: async () => {
      const project = await twoAgents();
      const snapshot = await lab.project('empty');
      for (const agent of AGENTS) await put(snapshot, `.claude/agents/${agent}`, agent);
      const { failed } = await installFromSnapshot(project, snapshot, { force: true });
      return [project, failed === true];
    },
    'installFromSnapshot, files that no package has': async () => {
      const project = await lab.project('empty');
      const snapshot = await lab.project('empty');
      await put(project, 'cfg/doc', 'private');
      await mkdir(join(project, '.claude/agents'), { recursive: true });
      for (const name of ['one.md', 'two.md']) {
        await put(snapshot, `.claude/agents/${name}`, name);
        await symlink('../../cfg/doc', join(project, '.claude/agents', name));
      }
      const { failed } = await installFromSnapshot(project, snapshot, { force: true });
      return [project, failed === true];
    },
  };
  it.each(Object.entries(RUNS))('IT-09: two files, %s', async (_name, run) => {
    const [project, isFailed] = await run();
    expect(isFailed).toBe(true);
    expect(await text(project, 'cfg/doc')).toBe('private');
  });

  it('IT-09: the guard refuses a second file for one place', async () => {
    const project = await twoAgents();
    const guard = new ReplaceGuard(project, new RunBackup(project, '.omcustom-backup-'));
    const [one, two] = AGENTS.map((name) => join(project, '.claude/agents', name));
    await guard.writeText(one ?? '', 'one');
    expect(await outcome(guard.writeText(two ?? '', 'two'))).toContain(AGENTS[0]);
  });
});

describe('IT-10: init moves only what it has read', () => {
  type Edit = (project: string) => Promise<void>;
  const EDITS: [string, string, Edit][] = [
    ['the config, as a new file', CONFIG, (project) => saveAs(project, CONFIG, '{"mine": 2}')],
    ['the config, in place', CONFIG, (project) => put(project, CONFIG, '{"mine": 2}')],
    [
      'the lockfile',
      LOCKFILE_NAME,
      (project) => put(project, LOCKFILE_NAME, '{"files": {}, "mine": 2}'),
    ],
    ['settings.json', SHARED, (project) => put(project, SHARED, '{"mine": 2}')],
    [
      'CLAUDE.md, as a new file',
      'CLAUDE.md',
      (project) => saveAs(project, 'CLAUDE.md', '"mine": 2'),
    ],
  ];
  it.each(EDITS)('%s, before the first folder moves', async (_name, path, edit) => {
    const project = await lab.project('installed');
    await put(project, CONFIG, '{"mine": 1}');
    await put(project, SHARED, '{"mine": 1}');
    // CLAUDE.md is the first one that moves
    const isDone = around(
      'rename',
      (from) => from === join(project, path === 'CLAUDE.md' ? 'CLAUDE.md' : '.claude'),
      () => edit(project)
    );
    const { failure } = await lab.init(project);
    expect(isDone()).toBe(true);
    expect(failure).toContain('The project is as it was before');
    expect(await text(project, path)).toContain('"mine": 2');
    expect(await exists(project, '.omcustom-init-unfinished.json')).toBe(false);
  });
});

describe('IT-14: a skill that the customizations keep out', () => {
  it('update --rules does not advise a full update, which would not bring it back', async () => {
    const skill = '.claude/skills/dev-review';
    const adviceOf = async (prepare: (project: string) => Promise<void>) => {
      const project = await lab.project('installed');
      await rm(join(project, skill), { recursive: true });
      const agent = '---\nname: reviewer\nskills: [dev-review]\n---\nLOCAL\n';
      await put(project, '.claude/agents/reviewer.md', agent);
      await prepare(project);
      return (await update({ targetDir: project, components: ['rules'] })).skillReferences;
    };
    const entries = { modifiedFiles: [], preserveFiles: [`${skill}/`] };
    const byManifest = await adviceOf((project) =>
      put(project, '.omcustom-customizations.json', JSON.stringify(entries))
    );
    const byConfig = await adviceOf(async (project) =>
      put(
        project,
        CONFIG,
        JSON.stringify({ ...(await json(project, CONFIG)), preserveFiles: [`${skill}/`] })
      )
    );
    expect(byManifest).toHaveLength(1);
    expect(byManifest).toEqual(byConfig);
  });
});

/** What the code before the third review did right: the corrections of that review must keep it. */
describe('the other protections stay', () => {
  const ENTRY = 'CLAUDE.md';
  async function init(project: string, options: Parameters<typeof initAction>[0]) {
    let failure: string | null = null;
    const { output } = await lab.run(project, async () => {
      const { failed, errors = [] } = await initAction(options);
      if (failed) failure = errors.join('\n');
    });
    return { failure: failure as string | null, output: output.join('\n') };
  }

  describe('IU-01: an export writes to no file that a link leads to', () => {
    const OLD = { lockfileVersion: 1, snapshot: true, files: {} };
    const ROWS: [string, string, boolean][] = [
      ['notes', 'my notes', true],
      ['an export with a note', JSON.stringify({ ...OLD, notes: 'mine' }, null, 2), false],
      [
        'an export with a note further down',
        JSON.stringify({ ...OLD, customizations: { note: 'mine' } }, null, 2),
        false,
      ],
    ];
    it.each(ROWS)('the lockfile is a link to %s', async (_name, content, force) => {
      const project = await lab.project('empty');
      const target = await lab.project('empty');
      await put(project, '.claude/agents/ex.md', 'exported');
      await put(target, 'archive.json', content);
      await symlink('archive.json', join(target, LOCKFILE_NAME));
      const result = await exportSnapshot(project, target, { force });
      expect(result.success).toBe(true);
      expect(await text(target, 'archive.json')).toBe(content);
      expect((await lstat(join(target, LOCKFILE_NAME))).isFile()).toBe(true);
      expect((await json(target, LOCKFILE_NAME)).files['.claude/agents/ex.md']).toBeDefined();
      expect(result.replacedFiles?.links).toEqual([
        { path: LOCKFILE_NAME, target: 'archive.json' },
      ]);
    });

    it('.gitignore is a link', async () => {
      const project = await lab.project('empty');
      const target = await lab.project('empty');
      gitInit(target);
      await put(project, '.claude/agents/ex.md', 'exported');
      await put(target, '.claude/agents/ex.md', 'mine');
      await put(target, 'ignored.txt', 'mine\n');
      await symlink('ignored.txt', join(target, '.gitignore'));
      expect((await exportSnapshot(project, target, { force: true })).success).toBe(true);
      expect(await text(target, 'ignored.txt')).toBe('mine\n');
      expect(await text(target, '.gitignore')).toStartWith('mine\n');
    });
  });

  it.each<[string, (lock: Record<string, unknown>) => object]>([
    ['in customizations', (lock) => ({ ...lock, customizations: { note: 'qx-mine' } })],
    ['as one word', (lock) => ({ ...lock, customizations: 'qx-mine' })],
    ['in components', (lock) => ({ ...lock, components: { rules: 'qx-mine' } })],
    [
      'in an entry',
      (lock) => {
        const [[path, entry] = ['', {}], ...rest] = Object.entries(lock.files as object);
        const files = { [path]: { ...entry, note: 'qx-mine' }, ...Object.fromEntries(rest) };
        return { ...lock, files };
      },
    ],
    ['in a text of ours', (lock) => ({ ...lock, version: 'qx-mine, since May' })],
  ])('a lockfile with a text of the user %s stays in the backup', async (_name, change) => {
    const project = await lab.project('installed');
    const mine = JSON.stringify(change(await json(project, LOCKFILE_NAME)), null, 2);
    await put(project, LOCKFILE_NAME, mine);
    await replaceLockfile(project, { lockfileVersion: 1, files: {} });
    expect(await holdersOf(project, 'qx-mine')).toEqual([
      expect.stringMatching(/^\.omcustom-backup-/),
    ]);
  });

  it('IU-02: a CLAUDE.md that appears after "there is none" is not replaced', async () => {
    const project = await lab.project('empty');
    const isDone = around(
      'readFile',
      (at) => at.endsWith('/templates/CLAUDE.md.en') && !lstatOrNothing(join(project, ENTRY)),
      () => put(project, ENTRY, 'mine'),
      'after'
    );
    const { failure, output } = await init(project, { yes: true, lang: 'en' });
    expect(isDone()).toBe(true);
    expect(failure).not.toBeNull();
    expect(output).toContain(CHANGED);
    expect(await text(project, ENTRY)).toBe('mine');
  });

  describe('init --rollback', () => {
    /** A project in the middle of `init`, in which somebody went on to write */
    async function interrupted(): Promise<string> {
      const project = await lab.project('empty');
      gitInit(project);
      await put(project, ENTRY, 'before');
      await put(project, SHARED, '{"mine": 1}');
      await put(project, '.gitignore', 'mine\n');
      const roots = await findRoots(project);
      await (await InitTransaction.begin(project, '.claude-backup-', roots)).moveAway();
      await put(project, ENTRY, 'after');
      return project;
    }
    const undo = (project: string) => init(project, { rollback: true });

    it('IU-03: names the place of a late edit of .gitignore', async () => {
      const project = await interrupted();
      const editor = await openEditor(join(project, '.gitignore'));
      around(
        'rename',
        (_from, to) => to === join(project, '.gitignore'),
        () => editor.write(),
        'after'
      );
      const { failure, output } = await undo(project);
      await editor.end();
      expect(failure).toBeNull();
      const [kept = ''] = await holdersOf(project, LATE);
      expect(kept).toContain('-backup-');
      expect(output).toContain(kept);
    });

    it('names the .gitignore that it replaced', async () => {
      const project = await interrupted();
      const { output } = await undo(project);
      expect(await text(project, '.gitignore')).toContain('-backup-*/');
      const [kept = ''] = await holdersOf(project, 'mine\n').then((found) =>
        found.filter((path) => path !== '.gitignore')
      );
      expect(output).toContain('  - .gitignore -> gitignore');
      expect(output).toContain(kept.split('/')[0] ?? '');
    });

    it('section 6: stopped before any of its steps, the next run does the rest', async () => {
      const done = await interrupted();
      await undo(done);
      const wanted = await activeFiles(done);
      const LOST = new Error('stopped here');
      let stops = 0;
      for (let at = 1, isStopped = true; isStopped; at++) {
        const project = await interrupted();
        let calls = 0;
        isStopped = false;
        const stopping = (['rename', 'unlink', 'rmdir', 'writeFile', 'link', 'mkdir'] as const).map(
          (name) => {
            const original = Reflect.get(fsp, name) as (...args: unknown[]) => Promise<unknown>;
            return spyOn(fsp, name as 'rm').mockImplementation((async (...args: unknown[]) => {
              // From here on nothing is written any more, as after a kill
              const isIn = args.some((arg) => String(arg).startsWith(project));
              if (isIn && ++calls >= at) {
                isStopped = true;
                throw LOST;
              }
              return original(...args);
            }) as never);
          }
        );
        await undo(project).catch(() => undefined);
        for (const spy of stopping) spy.mockRestore();
        if (!isStopped) break;
        stops++;
        await rm(join(project, '.omcustom-lock'), { force: true });
        await undo(project);
        expect([at, await activeFiles(project)]).toEqual([at, wanted]);
      }
      expect(stops).toBeGreaterThan(20);
    }, 120_000);

    it.each([
      true,
      false,
    ])('IV-01: no folder of a user with our prefix goes (init stopped: %p)', async (isStopped) => {
      const project = isStopped ? await interrupted() : await lab.project('empty');
      const path = '.claude-backup-manual/run.json';
      await put(project, path, '{"comment": "my notes"}');
      expect((await undo(project)).failure).toBeNull();
      expect(await text(project, path)).toBe('{"comment": "my notes"}');
    });

    it('IV-02: names a late edit also when the marker cannot be removed', async () => {
      const project = await interrupted();
      const editor = await openEditor(join(project, '.gitignore'));
      const ignored = (_from: string, to: string) => to === join(project, '.gitignore');
      around('rename', ignored, () => editor.write(), 'after');
      const failing = async (): Promise<never> => {
        throw new Error('EIO');
      };
      around('unlink', (at) => at === join(project, '.omcustom-init-unfinished.json'), failing);
      const { failure } = await undo(project);
      await editor.end();
      const [kept = ''] = await holdersOf(project, LATE);
      expect(kept).toContain('-backup-');
      expect(failure).toContain('EIO');
      expect(failure).toContain(kept);
      expect((await undo(project)).failure).toBeNull();
    });

    /** Everything but the backup folders */
    async function activeFiles(project: string): Promise<[string, string][]> {
      const all = [...(await contentsBelow(project))];
      return all.filter(([path]) => !/-backup-|^\.git\/|^\.omcustom-lock/.test(path)).sort();
    }
  });

  it('IU-04: a preserved file is named by the name that it has in the backup', async () => {
    const project = await lab.project('installed');
    const path = 'guides/private/CLAUDE.md';
    await put(project, path, 'mine');
    const config = await json(project, CONFIG);
    await put(project, CONFIG, JSON.stringify({ ...config, preserveFiles: [path] }));
    const { link } = fsp;
    spies.push(
      spyOn(fsp, 'link').mockImplementation(async (from, to) => {
        const isIt = String(from).includes('-backup-') && String(from).endsWith(path);
        if (isIt) throw Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP' });
        return link(from, to);
      })
    );
    const { output } = await init(project, { yes: true, lang: 'en' });
    const line = output.split('\n').find((text) => text.includes(`- ${path} -> `));
    expect(line).toEndWith(path);
    expect(line).not.toContain('.backup');
  });

  it('IU-05: copyTemplates fails for a file that it does not copy', async () => {
    const [skill, other] = ['.claude/skills/adversarial-review', '.claude/skills/dev-review'];
    const project = await lab.project('empty');
    await mkdir(join(project, skill), { recursive: true });
    await symlink('../dev-review/SKILL.md', join(project, skill, 'SKILL.md'));
    const said = await outcome(copyTemplates(project, skill, { overwrite: true }));
    expect(said).toContain(`${skill}/SKILL.md: it is a link to ${other}/SKILL.md`);
    expect(await exists(project, `${other}/SKILL.md`)).toBe(false);
    // Copied with it, the other file is written under its own name
    expect(await outcome(copyTemplates(project, '.claude/skills', { overwrite: true }))).toBe(
      'done'
    );
    expect(await text(project, `${skill}/SKILL.md`)).toBe(await text(project, `${other}/SKILL.md`));
  });

  it('IV-03: copyTemplates fails for a link beside it to a file that no package has', async () => {
    const project = await lab.project('empty');
    const path = '.claude/schemas/tool-inputs.json';
    await mkdir(join(project, '.claude/schemas'), { recursive: true });
    await symlink('local.json', join(project, path));
    const said = await outcome(copyTemplates(project, '.claude/schemas', { overwrite: true }));
    expect(said).toContain(`${path}: it is a link to .claude/schemas/local.json`);
    expect(await exists(project, '.claude/schemas/local.json')).toBe(false);
  });

  const DIRECTORY = '.claude/skills/dev-refactor/SKILL.md';
  async function linkedToFolder(): Promise<string> {
    const project = await lab.project('empty');
    await mkdir(join(project, '.claude/skills/dev-refactor'), { recursive: true });
    await symlink('../dev-review', join(project, DIRECTORY));
    return project;
  }
  it('IV-03: and for a link to a folder, which is no file of the package either', async () => {
    const project = await linkedToFolder();
    const said = await outcome(copyTemplates(project, '.claude/skills', { overwrite: true }));
    expect(said).toContain(`${DIRECTORY}: `);
  });
  it('IV-03: install does not leave a link to a folder in place of a file without a word', async () => {
    const project = await linkedToFolder();
    const result = await install({ targetDir: project, force: true });
    const said = [result.error, ...result.warnings].join('\n');
    expect([result.failedComponents, said]).toEqual([
      ['skills'],
      expect.stringContaining(`${DIRECTORY}: `),
    ]);
  });

  it.each([true, false])('IV-03: nor does update (the folder is there: %p)', async (isThere) => {
    const project = await lab.project('installed');
    await rm(join(project, DIRECTORY));
    await symlink('../dev-review', join(project, DIRECTORY));
    if (!isThere) await rm(join(project, '.claude/skills/dev-review'), { recursive: true });
    const result = await update({ targetDir: project });
    expect(result.failedComponents).toEqual(['skills']);
    expect(result.warnings.join('\n')).toContain(
      `${DIRECTORY}: it is a link to the folder .claude/skills/dev-review`
    );
    expect(await text(project, '.claude/skills/dev-review/SKILL.md')).toStartWith('---');
  });

  it('a refused link to the project folder itself: the message names that folder', async () => {
    const project = await lab.project('empty');
    const skill = '.claude/skills/dev-refactor';
    await mkdir(join(project, skill), { recursive: true });
    await symlink('../../..', join(project, DIRECTORY));
    expect(await outcome(copyTemplates(project, skill, { overwrite: true }))).toEndWith(
      `${DIRECTORY}: it is a link to the folder .`
    );
  });

  describe('a link of the user to a folder of the package, which is not there', () => {
    const LOCAL = '.claude/settings.local.json';
    const FOLDERS = ['.claude/skills/dev-review', '.claude/schemas', 'tests'];
    const CONTENTS: [string, string | null][] = [
      ['nothing is there', null],
      ['a file is there', '{"mine": true}\n'],
    ];
    const statesOf = (folders: string[]): [string, string, string | null][] =>
      folders.flatMap((folder) =>
        CONTENTS.map(([name, content]): [string, string, string | null] => [folder, name, content])
      );
    async function without(folder: string, content: string | null): Promise<string> {
      const project = await lab.project('installed');
      await rm(join(project, folder), { recursive: true });
      if (content !== null) await put(project, folder, content);
      return project;
    }
    /** What is at the place of the folder */
    const found = (project: string, folder: string): Promise<string | null> =>
      text(project, folder).catch(() => null);

    it.each(
      statesOf(FOLDERS)
    )('IX-01: %s, %s, settings.local.json leads to it', async (folder, _name, content) => {
      for (const command of ['registerMissingHooks', 'doctor --fix']) {
        const project = await without(folder, content);
        await rm(join(project, LOCAL), { force: true });
        await put(project, SHARED, '{}');
        await symlink(join('..', folder), join(project, LOCAL));
        const said =
          command === 'doctor --fix'
            ? (await lab.doctorFix(project)).output.join('\n')
            : (await registerMissingHooks(project)).problem;
        expect([command, await found(project, folder)]).toEqual([command, content]);
        expect(said).toContain(`leads to ${folder},`);
      }
    });

    it.each(
      statesOf([...FOLDERS, '.claude'])
    )('IX-02: %s, %s, .gitignore leads to it', async (folder, _name, content) => {
      const project = await without(folder, content);
      gitInit(project);
      await mkdir(join(project, '.claude-backup-1'));
      await symlink(folder, join(project, '.gitignore'));
      const reasons: string[] = [];
      const onFailure = (reason: string): void => void reasons.push(reason);
      expect(await ensureBackupGitignore(project, { onFailure })).toBe(false);
      expect(await found(project, folder)).toBe(content);
      expect(reasons).toEqual([`it is a link to ${folder}`]);
    });

    it('IX-01: a file of the user in a folder with the name of one of the package is written', async () => {
      const project = await lab.project('installed');
      await rm(join(project, 'tests'), { recursive: true });
      await rm(join(project, LOCAL), { force: true });
      await put(project, 'tests/my-settings.json', '{"mine": true}\n');
      await put(project, SHARED, '{}');
      await symlink('../tests/my-settings.json', join(project, LOCAL));
      expect((await registerMissingHooks(project)).problem).toBeUndefined();
      const written = await text(project, 'tests/my-settings.json');
      expect(written).toContain('"mine": true');
      expect(written).toContain('"hooks"');
    });
  });

  it('IV-04: a file that is not copied does not hide the late edit of another one', async () => {
    const project = await lab.project('empty');
    const [path, link] = ['.claude/contexts/dev.md', '.claude/contexts/review.md'];
    await put(project, path, 'start');
    await symlink('../skills/dev-review/SKILL.md', join(project, link));
    const editor = await openEditor(join(project, path));
    around(
      'rename',
      (_from, to) => to === join(project, path),
      () => editor.write(),
      'after'
    );
    const said = await outcome(copyTemplates(project, '.claude/contexts', { overwrite: true }));
    await editor.end();
    const [kept = ''] = await holdersOf(project, LATE);
    expect(kept).toContain('-backup-');
    expect(said).toContain(kept);
    expect(said).toContain(`${link}: it is a link to`);
  });

  it('IV-04: nor does a later file that applyUpdates cannot write', async () => {
    const project = await lab.project('empty');
    await put(project, 'mine.md', 'start');
    await mkdir(join(project, 'folder.md'));
    const editor = await openEditor(join(project, 'mine.md'));
    around(
      'rename',
      (_from, to) => to === join(project, 'mine.md'),
      () => editor.write(),
      'after'
    );
    const updates = ['mine.md', 'folder.md'].map((path) => ({ path, content: 'new' }));
    const said = await outcome(applyUpdates(project, updates));
    await editor.end();
    const [kept = ''] = await holdersOf(project, LATE);
    expect(kept).toContain('-backup-');
    expect(said).toContain('folder.md: it is not a regular file');
    expect(said).toContain(kept);
  });

  it('a link in place of .gitignore that gives way is named by saveConfig as well', async () => {
    const project = await lab.project('installed');
    gitInit(project);
    const outside = await lab.project('empty');
    await put(outside, 'ignored', 'mine\n');
    await symlink(join(outside, 'ignored'), join(project, '.gitignore'));
    const said: string[] = [];
    spies.push(
      spyOn(logger, 'warn').mockImplementation((key, values) => {
        said.push(`${key} ${JSON.stringify(values)}`);
      })
    );
    await updateConfig(project, { language: 'ko' });
    expect(await text(outside, 'ignored')).toBe('mine\n');
    expect(said).toEqual([expect.stringMatching(/fs\.link_replaced.*\.gitignore/)]);
  });

  it('the folder that keeps the old .gitignore is ignored itself', async () => {
    const project = await lab.project('empty');
    gitInit(project);
    await mkdir(join(project, '.claude-backup-1'));
    await put(project, '.gitignore', 'mine\n');
    expect(await ensureBackupGitignore(project)).toBe(true);
    const git = ['status', '--porcelain', '--untracked-files=all'];
    const env = envWithoutGit({ pinConfig: true });
    const status = execFileSync('git', git, { cwd: project, env, encoding: 'utf-8' });
    expect(status).not.toContain('-backup-');
  });

  it('doctor names a hook whose script in a skill is not there', async () => {
    const project = await lab.project('installed');
    const script = '.claude/skills/mauve/run.sh';
    const settings = await json(project, SHARED);
    const hooks = [{ type: 'command', command: `bash ${script} --all` }];
    settings.hooks = { ...settings.hooks, Stop: [{ hooks }] };
    await put(project, SHARED, JSON.stringify(settings, null, 2));
    await put(project, `.omcustom-backup-1/retired/claude/skills/mauve/run.sh`, 'echo\n');
    const { status, details } = await checkHooks(project);
    expect(status).toBe('warn');
    expect(details?.join('\n')).toMatch(/mauve\/run\.sh.*\.omcustom-backup-1\/retired/);
    await put(project, script, 'echo\n');
    expect((await checkHooks(project)).status).toBe('pass');
  });
});
