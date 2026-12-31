/**
 * Nothing outside the project is written or deleted, and no file that is not provably ours is
 * replaced without a copy, also at the place of the lockfile and behind links (v2.0.48 review).
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import * as fsPromises from 'node:fs/promises';
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  generateAndWriteLockfileForDir,
  readLockfileState,
  recordInstalledVersion,
} from '../../../src/core/lockfile.js';
import { followPath, realPlace } from '../../../src/core/project-path.js';
import { _setRegistryDirForTesting, registerProject } from '../../../src/core/registry.js';
import { applyUpdates } from '../../../src/core/updater.js';
import { writeProjectFile } from '../../../src/core/user-file.js';
import { i18n } from '../../../src/i18n/index.js';
import { beforePlacing } from '../../helpers/before-placing.js';
import {
  type Command,
  contentsBelow,
  LOCKFILE,
  lab,
  put,
  useLossLab,
} from '../../helpers/loss-lab.js';

const SLOW_TEST_MS = 60_000;
const asRoot = process.getuid?.() === 0;
const CONFIG = '.omcustomrc.json';

useLossLab();

const spies: Array<{ mockRestore: () => void }> = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

const COMMANDS: [string, () => Command][] = [
  ['init', () => lab.init],
  ['init --from-snapshot', () => lab.snapshot],
  ['update --force', () => lab.update({ force: true })],
];

/** The state of the reviewer: an installation whose config is one version behind */
async function older(): Promise<string> {
  const project = await lab.project('installed');
  const config = JSON.parse(await readFile(join(project, CONFIG), 'utf-8'));
  await put(project, CONFIG, JSON.stringify({ ...config, version: '2.0.46' }));
  return project;
}

describe('the place of the lockfile', () => {
  const NOTES = ['USER_NOTES_LOCK\n', '{"mine": "USER_JSON_LOCK"}\n', '["USER_LIST"]\n'];

  for (const [name, command] of COMMANDS) {
    it.each(NOTES)(
      `${name}: a link to a note in the project, %j: saved before it is replaced`,
      async (note) => {
        const project = await older();
        await put(project, 'notes.md', note);
        await rm(join(project, LOCKFILE));
        await symlink('notes.md', join(project, LOCKFILE));

        const { output } = await command()(project);

        const holding = [...(await contentsBelow(project))].filter(([, text]) => text === note);
        // In a backup that the command names
        expect(holding).toHaveLength(1);
        expect(holding[0]?.[0]).toEndWith('/omcustom.lock.json');
        expect(output).toContain(`  - ${LOCKFILE} -> omcustom.lock.json`);
      },
      SLOW_TEST_MS
    );

    it(
      `${name}: a link through a linked folder to a missing file outside: nothing is made there`,
      async () => {
        const project = await older();
        const parent = dirname(project);
        await mkdir(join(parent, 'cache'));
        await symlink('../cache', join(project, 'cache'));
        await rm(join(project, LOCKFILE));
        await symlink('cache/../project-lock.json', join(project, LOCKFILE));

        await command()(project);

        expect((await fsPromises.readdir(parent)).sort()).toEqual(['cache', 'project']);
        expect(await fsPromises.readdir(join(parent, 'cache'))).toEqual([]);
        expect((await lstat(join(project, LOCKFILE))).isFile()).toBe(true);
      },
      SLOW_TEST_MS
    );
  }

  it('tells no file, one that cannot be read, another format and our own apart', async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-lock-')));
    const state = async (text: string | null) => {
      if (text !== null) await put(dir, LOCKFILE, text);
      return readLockfileState(dir);
    };
    expect(await state(null)).toMatchObject({ kind: 'absent', read: { bytes: null } });
    expect(await state('no json')).toMatchObject({ isRecord: false, isOurs: false });
    expect(await state('{"a": 1}')).toMatchObject({ isRecord: false, isOurs: false });
    const ours = { lockfileVersion: 1, generatorVersion: '1', templateVersion: '1', files: {} };
    expect(await state(JSON.stringify(ours))).toMatchObject({ isRecord: true, isOurs: true });
    expect(await state(JSON.stringify({ ...ours, note: 'MINE' }))).toMatchObject({
      isRecord: true,
      isOurs: false,
    });
    await rm(join(dir, LOCKFILE));
    await mkdir(join(dir, LOCKFILE));
    expect((await readLockfileState(dir)).kind).toBe('unreadable');
    // Nothing takes the place of what cannot be read
    expect((await generateAndWriteLockfileForDir(dir)).warning).toBeDefined();
    expect((await lstat(join(dir, LOCKFILE))).isDirectory()).toBe(true);
    await rm(dir, { recursive: true });
  });

  it('a snapshot install keeps the time of the first one and every other key', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'omcustom-lock-'));
    const read = async () => JSON.parse(await readFile(join(dir, LOCKFILE), 'utf-8'));
    await recordInstalledVersion(dir, '1.0.0');
    const first = await read();
    expect(first).toMatchObject({ version: '1.0.0' });
    await put(dir, LOCKFILE, JSON.stringify({ ...first, installedAt: '2026-01-01', own: 'KEPT' }));
    await recordInstalledVersion(dir, '1.1.0');
    expect(await read()).toMatchObject({
      version: '1.1.0',
      installedAt: '2026-01-01',
      own: 'KEPT',
    });
    await rm(dir, { recursive: true });
  });

  it(
    'init writes it once, with the version, and reports when that fails',
    async () => {
      const project = await lab.project('empty');
      let writes = 0;
      const spy = beforePlacing((to) => {
        if (to.endsWith(LOCKFILE)) writes++;
      });
      spies.push(spy);
      expect((await lab.init(project)).failure).toBeNull();
      expect(writes).toBe(1);
      const lock = JSON.parse(await readFile(join(project, LOCKFILE), 'utf-8'));
      expect(lock.version).toBe(lock.generatorVersion);
      expect(lock.installedAt).toBeDefined();
      spy.mockRestore();

      const other = await lab.project('empty');
      spies.push(
        beforePlacing((to) => {
          if (to.endsWith(LOCKFILE)) throw new Error('EIO: i/o error');
        })
      );
      const { failure, output } = await lab.init(other);
      expect(failure).toContain(LOCKFILE);
      expect(output.join('\n')).toContain(i18n.t('cli.init.finishedWithErrors'));
      expect(output.join('\n')).not.toContain(i18n.t('cli.init.success'));
    },
    SLOW_TEST_MS
  );
});

describe('where a path really leads', () => {
  let root: string;
  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-place-')));
    await put(root, 'outside/deep/file', 'x');
    await mkdir(join(root, 'project'));
    await symlink('../outside/deep', join(root, 'project/cache'));
    await symlink('cache/../new.json', join(root, 'project/out'));
    await symlink('sub/../new.json', join(root, 'project/in'));
    await symlink('loop', join(root, 'project/loop'));
  });
  afterAll(() => rm(root, { recursive: true }));

  it('follows a link before the `..` behind it', async () => {
    expect(await realPlace(join(root, 'project/out'))).toBe(join(root, 'outside/new.json'));
    expect(await realPlace(join(root, 'project/in'))).toBe(join(root, 'project/new.json'));
    expect(await followPath(`${root}/project/cache/../new.json`)).toBe(
      join(root, 'outside/new.json')
    );
    expect(realPlace(join(root, 'project/loop'))).rejects.toThrow('leads back to itself');
  });

  it('writes a merged file in the project only', async () => {
    const project = join(root, 'project');
    expect(await writeProjectFile(project, join(project, 'in'), 'A')).toBe(true);
    expect(await readFile(join(project, 'new.json'), 'utf-8')).toBe('A');
    expect((await lstat(join(project, 'in'))).isSymbolicLink()).toBe(true);
    // The same again changes nothing, and a preview writes nothing
    expect(await writeProjectFile(project, join(project, 'in'), 'A')).toBe(false);
    expect(await writeProjectFile(project, join(project, 'in'), 'B', { preview: true })).toBe(true);
    expect(await readFile(join(project, 'new.json'), 'utf-8')).toBe('A');

    await writeProjectFile(project, join(project, 'out'), 'C');
    expect((await lstat(join(project, 'out'))).isFile()).toBe(true);
    expect((await fsPromises.readdir(join(root, 'outside'))).sort()).toEqual(['deep']);
    expect(writeProjectFile(project, join(project, 'cache/x.json'), 'D')).rejects.toThrow(
      'outside the project'
    );
  });

  it.skipIf(asRoot)('does not replace a merged file that it cannot read or write', async () => {
    const project = join(root, 'project');
    for (const mode of [0o000, 0o444]) {
      await put(project, 'locked.json', 'MINE');
      await chmod(join(project, 'locked.json'), mode);
      expect(writeProjectFile(project, join(project, 'locked.json'), 'NEW')).rejects.toThrow();
      await chmod(join(project, 'locked.json'), 0o644);
      expect(await readFile(join(project, 'locked.json'), 'utf-8')).toBe('MINE');
    }
  });

  it('applyUpdates saves what it replaces', async () => {
    const project = join(root, 'project');
    await put(project, 'a/b.md', 'MY TEXT');
    await applyUpdates(project, [{ path: 'a/b.md', content: 'NEW' }]);
    const texts = [...(await contentsBelow(project)).values()];
    expect(texts).toContain('NEW');
    expect(texts).toContain('MY TEXT');
  });
});

describe('doctor --fix', () => {
  it(
    'names a broken link, in the project and in an external folder, and removes none',
    async () => {
      const project = await lab.project('installed');
      const parent = dirname(project);
      const skills = join(project, '.claude/skills');
      await put(project, '.claude/skills/own/refs/keep.md', 'x');
      await symlink('absent', join(skills, 'own/refs/gone'));
      expect((await lab.doctorFix(project)).output.join('\n')).toContain('own/refs/gone');
      expect((await lstat(join(skills, 'own/refs/gone'))).isSymbolicLink()).toBe(true);

      await rm(skills, { recursive: true });
      await put(parent, 'shared/dev/refs/keep.md', 'x');
      await symlink('absent', join(parent, 'shared/dev/refs/gone'));
      await symlink('../../shared', skills);
      const before = await contentsBelow(join(parent, 'shared'));

      const { output } = await lab.doctorFix(project);

      expect(await contentsBelow(join(parent, 'shared'))).toEqual(before);
      const shown = output.join('\n');
      expect(shown).toContain('Symlinks');
      expect(shown).toContain('.claude/skills/dev/refs/gone');
    },
    SLOW_TEST_MS
  );
});

describe('a hard link to a file outside the project', () => {
  const STATUSLINE = '.claude/statusline.sh';
  /** The script of the reviewer: the shipped text, private, and shared with a place outside */
  async function withHardLink(dir: string): Promise<string> {
    const outside = join(dirname(dir), 'shared-statusline.sh');
    await put(dirname(dir), 'shared-statusline.sh', await readFile(join(dir, STATUSLINE), 'utf-8'));
    await chmod(outside, 0o600);
    await rm(join(dir, STATUSLINE));
    await fsPromises.link(outside, join(dir, STATUSLINE));
    return outside;
  }

  it.each([
    ['update', () => lab.update()],
    ['update --force', () => lab.update({ force: true })],
    ['init --from-snapshot', () => lab.snapshot],
    ['init', () => lab.init],
  ] as [string, () => Command][])(
    '%s: the project gets a file of its own, and the outside one keeps its mode and text',
    async (_name, command) => {
      const project = await lab.project('installed');
      const outside = await withHardLink(project);
      const before = await fsPromises.stat(outside);

      expect((await command()(project)).failure).toBeNull();

      const after = await fsPromises.stat(outside);
      expect([after.mode, after.mtimeMs, after.size]).toEqual([
        before.mode,
        before.mtimeMs,
        before.size,
      ]);
      const own = await fsPromises.stat(join(project, STATUSLINE));
      expect(own.ino).not.toBe(after.ino);
      // Executable for the owner, who alone could read the old one
      expect(own.mode & 0o777).toBe(0o700);
    },
    SLOW_TEST_MS
  );

  it(
    'sync --export --force: the same for a script of the target',
    async () => {
      const project = await lab.project('installed');
      const target = await lab.project('installed');
      const outside = await withHardLink(target);
      const { exportSnapshot } = await import('../../../src/core/sync.js');
      expect((await exportSnapshot(project, target, { force: true })).success).toBe(true);
      expect((await fsPromises.stat(outside)).mode & 0o777).toBe(0o600);
      expect((await fsPromises.stat(join(target, STATUSLINE))).mode & 0o777).toBe(0o700);
    },
    SLOW_TEST_MS
  );

  it.skipIf(asRoot)(
    'a read-only script with another mode is refused, like one with another text',
    async () => {
      const project = await lab.project('installed');
      await chmod(join(project, STATUSLINE), 0o444);
      const { failure } = await lab.update()(project);
      expect(failure).toContain(`${STATUSLINE}: it is read-only`);
      expect((await fsPromises.stat(join(project, STATUSLINE))).mode & 0o777).toBe(0o444);
    },
    SLOW_TEST_MS
  );
});

describe('settings.local.json that is a link', () => {
  const LOCAL = '.claude/settings.local.json';
  it.each([
    ['inside the project', '../my-local-settings.json', true],
    ['outside the project', '../../outside-settings.json', false],
  ])(
    'to a file %s: the missing hooks are registered, and the run succeeds',
    async (_where, to, isInside) => {
      const project = await lab.project('installed');
      const file = join(project, '.claude', to);
      await put(dirname(file), to.split('/').at(-1) ?? '', '{"model": "MINE"}\n');
      await rm(join(project, LOCAL));
      await symlink(to, join(project, LOCAL));

      const { failure, output } = await lab.update()(project);

      expect(failure).toBeNull();
      const settings = JSON.parse(await readFile(join(project, LOCAL), 'utf-8'));
      expect(settings.model).toBe('MINE');
      expect(Object.keys(settings.hooks).length).toBeGreaterThan(0);
      expect((await lstat(join(project, LOCAL))).isSymbolicLink()).toBe(isInside);
      if (!isInside) {
        expect(await readFile(file, 'utf-8')).toBe('{"model": "MINE"}\n');
        expect(output).toContain(`  - ${LOCAL} -> ${to}`);
      }
      expect(output.join('\n')).not.toContain('could not safely migrate');
    },
    SLOW_TEST_MS
  );
});

describe('the registry', () => {
  let home: string;
  let file: string;
  beforeAll(async () => {
    home = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-registry-')));
    file = join(home, 'reg/projects.json');
  });
  afterAll(async () => {
    _setRegistryDirForTesting(join(lab.root, 'registry'));
    await rm(home, { recursive: true });
  });

  it('is read again right before the write, and replaced in one step', async () => {
    _setRegistryDirForTesting(join(home, 'reg'));
    await registerProject('/p/one', '1.0.0');
    await chmod(file, 0o600);
    const registry = JSON.parse(await readFile(file, 'utf-8'));
    registry.projects['/p/other'] = registry.projects['/p/one'];
    const changed = JSON.stringify(registry);
    // Another process writes its entry while this one prepares
    const mkdirReal = fsPromises.mkdir;
    const other = spyOn(fsPromises, 'mkdir').mockImplementation((async (path, options) => {
      await fsPromises.writeFile(file, changed);
      return mkdirReal(path, options);
    }) as typeof fsPromises.mkdir);
    spies.push(other);
    await registerProject('/p/two', '1.0.0');
    other.mockRestore();
    const names = async () =>
      Object.keys(JSON.parse(await readFile(file, 'utf-8')).projects).sort();
    expect(await names()).toEqual(['/p/one', '/p/other', '/p/two']);
    expect((await fsPromises.stat(file)).mode & 0o777).toBe(0o600);

    // A write that fails half way leaves the old one
    spies.push(
      spyOn(fsPromises, 'rename').mockImplementation(async () => {
        throw new Error('ENOSPC');
      })
    );
    expect(registerProject('/p/three', '1.0.0')).rejects.toThrow('ENOSPC');
    expect(await names()).toEqual(['/p/one', '/p/other', '/p/two']);
    expect(await fsPromises.readdir(dirname(file))).toEqual(['projects.json']);
  });

  it('that is a link stays one', async () => {
    _setRegistryDirForTesting(join(home, 'linked'));
    await put(home, 'dotfiles/projects.json', '{"projects": {}}');
    await mkdir(join(home, 'linked'));
    await symlink('../dotfiles/projects.json', join(home, 'linked/projects.json'));
    await registerProject('/p/one', '1.0.0');
    expect((await lstat(join(home, 'linked/projects.json'))).isSymbolicLink()).toBe(true);
    expect(await readFile(join(home, 'dotfiles/projects.json'), 'utf-8')).toContain('/p/one');
  });
});

describe('small cases of the second review', () => {
  it.skipIf(asRoot)(
    'a read-only .mcp.json is left alone, in both runs',
    async () => {
      const project = await lab.project('installed');
      const entry = {
        type: 'stdio',
        command: '.venv/bin/python',
        args: ['-m', 'ontology_rag.mcp_server'],
        env: { ONTOLOGY_DIR: '.claude/ontology' },
      };
      const text = JSON.stringify({ mcpServers: { 'ontology-rag': entry } });
      await put(project, '.mcp.json', text);
      await chmod(join(project, '.mcp.json'), 0o444);
      const dry = await lab.update({ dryRun: true })(project);
      expect(dry.output.join('\n')).toContain('would fail: .mcp.json: ');
      expect((await lab.update()(project)).failure).toContain('.mcp.json: ');
      expect(await readFile(join(project, '.mcp.json'), 'utf-8')).toBe(text);
    },
    SLOW_TEST_MS
  );

  it.skipIf(asRoot)(
    'a CLAUDE.md that cannot be read does not stop the rest of the run',
    async () => {
      const project = await older();
      await chmod(join(project, 'CLAUDE.md'), 0o000);
      const { failure } = await lab.update()(project);
      await chmod(join(project, 'CLAUDE.md'), 0o644);
      expect(failure).toContain('CLAUDE.md: ');
      const config = JSON.parse(await readFile(join(project, CONFIG), 'utf-8'));
      expect(config.version).not.toBe('2.0.46');
    },
    SLOW_TEST_MS
  );

  it(
    'settings that cannot be parsed are reported once',
    async () => {
      const project = await lab.project('installed');
      await lab.update()(project);
      await put(project, '.claude/settings.local.json', '{ not json');
      const { output } = await lab.update()(project);
      const about = output.filter((line) => line.includes('.claude/settings.local.json'));
      // What is wrong and what to do; the closing line only counts
      expect(about).toHaveLength(1);
      expect(about[0]).toContain('Fix the file');
      expect(output.at(-1)).toContain('1 failed');
    },
    SLOW_TEST_MS
  );

  it(
    'an own script with the name of a deprecated one, in other letter case, stays and is named',
    async () => {
      const project = await lab.project('installed');
      await put(project, '.claude/INSTALL-HOOKS.SH', 'MINE');
      const isFolded = (await lstat(join(project, '.claude/install-hooks.sh')).catch(() => null))
        ? i18n.t('cli.update.orphansOwn', { count: '1' })
        : null;
      const { output } = await lab.update()(project);
      expect(output.join('\n')).not.toContain('symlinked directory');
      if (isFolded) expect(output.join('\n')).toContain(isFolded);
      expect(await readFile(join(project, '.claude/INSTALL-HOOKS.SH'), 'utf-8')).toBe('MINE');
    },
    SLOW_TEST_MS
  );

  it(
    'a relative link CLAUDE.md of a snapshot leads to the same file after the install',
    async () => {
      const parent = dirname(await lab.project('empty'));
      const project = join(parent, 'deep/er/project');
      await mkdir(project, { recursive: true });
      await put(parent, 'team/.claude/agents/a.md', 'A');
      await put(parent, 'shared-claude.md', 'SHARED');
      await symlink('../shared-claude.md', join(parent, 'team/CLAUDE.md'));
      await lab.run(project, async () => {
        const { installFromSnapshot } = await import('../../../src/core/snapshot.js');
        expect((await installFromSnapshot(project, join(parent, 'team'), {})).success).toBe(true);
      });
      expect(await readFile(join(project, 'CLAUDE.md'), 'utf-8')).toBe('SHARED');
    },
    SLOW_TEST_MS
  );

  it(
    'update keeps when the project was installed in the lockfile',
    async () => {
      const project = await lab.project('installed');
      const read = async () => JSON.parse(await readFile(join(project, LOCKFILE), 'utf-8'));
      const old = { ...(await read()), installedAt: '2026-01-02T03:04:05.678Z', version: '2.0.40' };
      old.generatorVersion = '2.0.40';
      await put(project, LOCKFILE, JSON.stringify(old));
      expect((await lab.update({ force: true })(project)).failure).toBeNull();
      const now = await read();
      expect(now.installedAt).toBe('2026-01-02T03:04:05.678Z');
      expect(now.version).toBe(now.generatorVersion);
      expect(now.version).not.toBe('2.0.40');

      // Also when only an entry is dropped
      now.files['.claude/hooks/scripts/rtk-intercept.sh'] = Object.values(now.files)[0];
      await put(project, LOCKFILE, JSON.stringify(now));
      await lab.update()(project);
      expect((await read()).installedAt).toBe('2026-01-02T03:04:05.678Z');
      expect(await readFile(join(project, LOCKFILE), 'utf-8')).not.toContain('rtk-intercept');
    },
    SLOW_TEST_MS
  );
});
