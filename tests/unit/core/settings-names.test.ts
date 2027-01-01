/**
 * The names of the files that a command writes: `settings.json` and `settings.local.json` as one file,
 * a name that somebody gives to another file meanwhile, and two names of omcustom for one file.
 */

import { describe, expect, it, spyOn } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import {
  link,
  mkdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { syncHooksSettings } from '../../../src/core/hooks-settings-sync.js';
import { ReplaceGuard, RunBackup } from '../../../src/core/replace-guard.js';
import { openSettings, type SettingsSession } from '../../../src/core/settings-file.js';
import { update } from '../../../src/core/updater.js';
import { afterPlacing } from '../../helpers/before-placing.js';
import { backupFolders, contentsBelow, lab, put, useLossLab } from '../../helpers/loss-lab.js';

useLossLab();

const SHARED = '.claude/settings.json';
const LOCAL = '.claude/settings.local.json';
const CONFIG = '.omcustomrc.json';
const EDIT = '{"mine": "only in the editor"}\n';
const RTK_HOOK = {
  hooks: {
    PreToolUse: [
      {
        matcher: 'Bash',
        hooks: [{ type: 'command', command: 'bash .claude/hooks/scripts/rtk-intercept.sh' }],
      },
    ],
  },
};
const text = (project: string, path: string): Promise<string> =>
  readFile(join(project, path), 'utf-8');
const inoOf = async (project: string, path: string): Promise<number> =>
  (await stat(join(project, path))).ino;
const guardOf = (project: string): ReplaceGuard =>
  new ReplaceGuard(project, new RunBackup(project, '.omcustom-backup-'));

/** Save as an editor does that makes a new file */
async function saveAs(project: string, path: string, content = EDIT): Promise<void> {
  await writeFile(join(project, 'editor.tmp'), content);
  await rename(join(project, 'editor.tmp'), join(project, path));
}

/** `settings.json` and `settings.local.json` are one file */
async function oneFile(form: string, content = '{"a": 1}'): Promise<string> {
  const project = await lab.project('installed');
  for (const path of [SHARED, LOCAL]) await rm(join(project, path), { force: true });
  await put(project, LOCAL, content);
  if (form === 'a hard link') await link(join(project, LOCAL), join(project, SHARED));
  else await symlink('settings.local.json', join(project, SHARED));
  return project;
}

function plan(session: SettingsSession): void {
  const file = session.file('local');
  file.planned = { ...file.planned, added: true };
}

describe('a name of one settings file that somebody changes meanwhile', () => {
  const FORMS = ['a hard link', 'a link'] as const;
  type Edit = [name: string, edit: (project: string) => Promise<void>];
  const EDITS: Edit[] = [
    ['saved as a file of its own', (project) => saveAs(project, SHARED)],
    [
      'made a link to a third file',
      async (project) => {
        await put(project, 'config/third.json', EDIT);
        await rm(join(project, SHARED));
        await symlink('../config/third.json', join(project, SHARED));
      },
    ],
  ];

  for (const form of FORMS) {
    it.each(EDITS)(`${form}, %s after the read: nothing is written`, async (_name, edit) => {
      const project = await oneFile(form);
      const session = await openSettings(project);
      expect(session.isOneFile).toBe(true);
      plan(session);
      await edit(project);

      await session.commit(guardOf(project));

      expect(await text(project, SHARED)).toBe(EDIT);
      expect(await text(project, LOCAL)).toBe('{"a": 1}');
      expect(session.problems.map(({ problem }) => problem)).toEqual([
        expect.stringContaining('it changed during this run'),
      ]);
      expect(await backupFolders(project)).toEqual([]);
    });
  }

  it('a hard link, right before it gets the new file: it stays, and is named', async () => {
    const project = await oneFile('a hard link');
    const session = await openSettings(project);
    plan(session);
    const original = fsp.rename;
    let isDone = false;
    const spy = spyOn(fsp, 'rename').mockImplementation((async (from: string, to: string) => {
      const result = await original(from, to);
      if (!isDone && to.startsWith(join(project, '.claude/settings'))) {
        isDone = true;
        const other = to.endsWith('settings.json') ? LOCAL : SHARED;
        await writeFile(join(project, 'editor.tmp'), EDIT);
        await original(join(project, 'editor.tmp'), join(project, other));
      }
      return result;
    }) as typeof fsp.rename);
    await session.commit(guardOf(project)).finally(() => spy.mockRestore());

    expect(isDone).toBe(true);
    const contents = [await text(project, SHARED), await text(project, LOCAL)];
    expect(contents).toContain(EDIT);
    expect(contents).toContainEqual(expect.stringContaining('added'));
    expect(session.problems).toHaveLength(1);
  });

  it('update leaves the new file alone, whenever it appears', async () => {
    const failures: (string | null)[] = [];
    for (let at = 1, isDone = true; isDone; at++) {
      const project = await oneFile('a hard link', JSON.stringify(RTK_HOOK));
      const original = fsp.readFile;
      let reads = 0;
      isDone = false;
      const spy = spyOn(fsp, 'readFile').mockImplementation((async (
        path: string,
        ...rest: never[]
      ) => {
        const content = await original(path, ...rest);
        if (/settings(\.local)?\.json$/.test(String(path)) && ++reads === at) {
          isDone = true;
          await saveAs(project, SHARED);
        }
        return content;
      }) as typeof fsp.readFile);
      const { failure } = await lab
        .update()(project)
        .finally(() => spy.mockRestore());
      if (!isDone) break;
      expect([at, await text(project, SHARED)]).toEqual([at, EDIT]);
      failures.push(failure);
    }
    expect(failures.length).toBeGreaterThan(2);
    expect(failures).toContainEqual(expect.stringContaining('it changed during this run'));
  });
});

describe('two names of one file by a hard link', () => {
  /** On macOS, `realpath` of one name can return the other one */
  function otherNames(project: string): { mockRestore(): void } {
    const original = fsp.realpath;
    const [one, other] = [join(project, SHARED), join(project, LOCAL)];
    return spyOn(fsp, 'realpath').mockImplementation((async (path: string) => {
      const real = await original(path);
      if (path !== one && path !== other) return real;
      const [a, b] = await Promise.all([one, other].map((at) => stat(at).catch(() => null)));
      if (a === null || a.ino !== b?.ino) return real;
      return path === one ? other : one;
    }) as typeof fsp.realpath);
  }

  it.each([
    false,
    true,
  ])('update writes once and both are the new file (names mixed up: %p)', async (isMixed) => {
    // `1.0` cannot be written the same again, so the copy of this file stays and can be counted
    const old = JSON.stringify({ ...RTK_HOOK, mine: 1 }).replace('"mine":1', '"mine":1.0');
    const project = await oneFile('a hard link', old);
    await put(project, '.claude/hooks/scripts/rtk-intercept.sh', 'exit 0\n');
    const spy = isMixed ? otherNames(project) : null;
    const { failure } = await lab
      .update()(project)
      .finally(() => spy?.mockRestore());

    expect(failure).toBeNull();
    expect(await inoOf(project, SHARED)).toBe(await inoOf(project, LOCAL));
    expect(await text(project, SHARED)).not.toContain('rtk-intercept');
    expect(JSON.parse(await text(project, LOCAL)).mine).toBe(1);
    const backups = [...(await contentsBelow(project)).keys()].filter((path) =>
      /-backup-.*settings/.test(path)
    );
    expect(backups).toHaveLength(1);
  });

  it.each([false, true])('init brings both names back (mixed up: %p)', async (isMixed) => {
    const project = await oneFile('a hard link', '{"mine": 1}');
    const spy = isMixed ? otherNames(project) : null;
    const { failure } = await lab.init(project).finally(() => spy?.mockRestore());
    expect(failure).toBeNull();
    expect(await inoOf(project, SHARED)).toBe(await inoOf(project, LOCAL));
    expect(JSON.parse(await text(project, SHARED)).mine).toBe(1);
  });

  it('init stops when only one of them is in a folder that moves', async () => {
    const project = await oneFile('a hard link', '{"mine": 1}');
    await rm(join(project, SHARED));
    await mkdir(join(project, 'config'));
    await link(join(project, LOCAL), join(project, 'config/s.json'));
    await symlink('../config/s.json', join(project, SHARED));
    const before = await contentsBelow(project);
    const { failure } = await lab.init(project);
    expect(failure).toContain('Nothing was changed');
    expect(failure).toContain(SHARED);
    expect(await contentsBelow(project)).toEqual(before);
  });
});

describe('one file under two names that omcustom writes', () => {
  const link2 = async (project: string, path: string, target: string): Promise<void> => {
    await mkdir(dirname(join(project, path)), { recursive: true });
    await rm(join(project, path), { force: true });
    await symlink(target, join(project, path));
  };
  const hard = async (project: string, path: string, other: string): Promise<void> => {
    await rm(join(project, path), { force: true });
    await link(join(project, other), join(project, path));
  };
  type Make = (project: string) => Promise<void>;
  const SETTINGS: [string, Make][] = [
    [
      'settings.json and CLAUDE.md lead to a third file',
      async (project) => {
        await put(project, 'cfg/doc', '{"mine": 1}');
        await link2(project, SHARED, '../cfg/doc');
        await link2(project, 'CLAUDE.md', 'cfg/doc');
      },
    ],
    ['settings.json is a hard link to the config', (project) => hard(project, SHARED, CONFIG)],
  ];
  const OTHERS: [string, Make][] = [
    [
      'the config and CLAUDE.md lead to a third file',
      async (project) => {
        await put(project, 'cfg/doc', await text(project, CONFIG));
        await link2(project, CONFIG, 'cfg/doc');
        await link2(project, 'CLAUDE.md', 'cfg/doc');
      },
    ],
    [
      'the lockfile is a hard link to the config',
      (project) => hard(project, '.omcustom.lock.json', CONFIG),
    ],
  ];

  it.each([...SETTINGS, ...OTHERS])('%s: init stops before a change', async (_name, make) => {
    const project = await lab.project('installed');
    await make(project);
    const before = await contentsBelow(project);
    const { failure } = await lab.init(project);
    expect(failure).toContain('Nothing was changed');
    expect(await contentsBelow(project)).toEqual(before);
  });

  it.each(SETTINGS)('%s: update fails and leaves both alone', async (_name, make) => {
    const project = await lab.project('installed');
    await make(project);
    const [shared, local, config] = await Promise.all(
      [SHARED, LOCAL, CONFIG].map((path) => text(project, path))
    );
    const { failure } = await lab.update({ force: true })(project);
    expect(failure).toMatch(/lead(s)? to|one file/);
    expect(await text(project, LOCAL)).toBe(local ?? '');
    expect(JSON.parse(await text(project, SHARED))).toEqual(JSON.parse(shared ?? ''));
    expect(JSON.parse(await text(project, CONFIG)).language).toBe(
      JSON.parse(config ?? '').language
    );
  });

  it.each(OTHERS)('%s: update writes nothing', async (_name, make) => {
    const project = await lab.project('older');
    await make(project);
    const before = await contentsBelow(project);
    const { failure } = await lab.update()(project);
    expect(failure).toContain(CONFIG);
    expect(await contentsBelow(project)).toEqual(before);
  });

  it.each([
    LOCAL,
    CONFIG,
    '.omcustom.lock.json',
    'tests/tsconfig.json',
  ])('a shipped script that leads to %s: nothing is written through it', async (path) => {
    const project = await lab.project('older');
    const script = '.claude/hooks/scripts/stuck-detector.sh';
    await put(project, 'tests/tsconfig.json', '{"mine": 1}');
    await link2(project, script, `../../../${path}`);
    for (const command of [lab.update({ force: true }), lab.init]) {
      expect((await command(project)).failure).toBeNull();
      // Nor is it something that each update has to repair
      const again = await update({ targetDir: project, dryRun: true });
      expect(again.updatedComponents).toEqual([]);
      expect(() => JSON.parse(readFileSync(join(project, path), 'utf-8'))).not.toThrow();
    }
    // The new installation has the script
    expect(await text(project, script)).toStartWith('#!');
  });

  describe('sync:hooks', () => {
    const TEMPLATE = 'templates/.claude/settings.json';
    async function repository(): Promise<string> {
      const project = await lab.project('installed');
      const hooks = await text(project, '.claude/hooks/hooks.json');
      await put(project, 'templates/.claude/hooks/hooks.json', hooks);
      await put(project, SHARED, '{"mine": 1}');
      await put(project, TEMPLATE, '{"mine": 2}');
      return project;
    }
    it.each<[string, Make]>([
      ['a link to the config', (project) => link2(project, TEMPLATE, `../../${CONFIG}`)],
      ['a hard link to the config', (project) => hard(project, TEMPLATE, CONFIG)],
      ['a link to CLAUDE.md', (project) => link2(project, TEMPLATE, '../../CLAUDE.md')],
      ['a link to the other target', (project) => link2(project, TEMPLATE, `../../${SHARED}`)],
      ['a hard link to the other target', (project) => hard(project, TEMPLATE, SHARED)],
      ['a link to the local settings', (project) => link2(project, TEMPLATE, `../../${LOCAL}`)],
      ['a hard link to the local settings', (project) => hard(project, TEMPLATE, LOCAL)],
      ['the other target as the local one', (project) => hard(project, SHARED, LOCAL)],
      ['the other target as a link', (project) => link2(project, SHARED, 'settings.local.json')],
      ['a link to its source', (project) => link2(project, TEMPLATE, 'hooks/hooks.json')],
    ])('stops for %s, before a change', async (_name, make) => {
      const project = await repository();
      if (_name.includes('CLAUDE.md')) await put(project, 'CLAUDE.md', '{"mine": 3}');
      await make(project);
      const before = await contentsBelow(project);
      for (const local of [false, true]) {
        const said = await syncHooksSettings({ rootDir: project, local }).then(
          () => 'ran',
          (err: Error) => err.message
        );
        expect(said).toMatch(/are one file|leads to/);
      }
      expect(await contentsBelow(project)).toEqual(before);
    });
  });
});

describe('init with files that are behind a link in a folder that moves', () => {
  type Check = (now: string, project: string) => Promise<void> | void;
  const OLD_PART = '<!-- omcustom:start -->\nOLD PART\n<!-- omcustom:end -->\n';
  it.each<[path: string, content: string, check: Check]>([
    [
      CONFIG,
      '{"version": "1.0.0", "preserveFiles": ["notes/mine.md"]}',
      (now) => {
        expect(JSON.parse(now).preserveFiles).toContain('notes/mine.md');
        expect(JSON.parse(now).version).not.toBe('1.0.0');
      },
    ],
    [
      'CLAUDE.md',
      `# MINE\n${OLD_PART}`,
      async (now, project) => {
        expect(now).not.toContain('OLD PART');
        const kept = [...(await contentsBelow(project))].filter(([, text]) =>
          text.startsWith('# MINE')
        );
        expect(kept.map(([path]) => path)).toContainEqual(expect.stringContaining('/changed/'));
      },
    ],
    [
      '.omcustom.lock.json',
      '{"files": {}, "old": true}',
      (now) => expect(Object.keys(JSON.parse(now).files)).not.toEqual([]),
    ],
    [
      'tests/tsconfig.json',
      '{"mine": 1}',
      (now) => expect(JSON.parse(now)).toHaveProperty('compilerOptions'),
    ],
  ])('%s: there again, and written through its link', async (path, content, check) => {
    const project = await lab.project('installed');
    const depth = path.includes('/') ? '../' : '';
    await put(project, path, content);
    await rename(join(project, path), join(project, '.claude/place'));
    // Through a second link, which is in the folder as well
    await symlink('place', join(project, '.claude/via'));
    await symlink(`${depth}.claude/via`, join(project, path));

    expect((await lab.init(project)).failure).toBeNull();

    expect(await readlink(join(project, path))).toBe(`${depth}.claude/via`);
    expect(await readlink(join(project, '.claude/via'))).toBe('place');
    await check(await text(project, path), project);
    expect((await lab.update()(project)).failure).toBeNull();
  });

  it('agent memory: every link on the way comes back', async () => {
    const project = await lab.project('installed');
    await put(project, '.claude/notes/memo', 'MEMO\n');
    await symlink('notes/memo', join(project, '.claude/via'));
    await mkdir(join(project, '.claude/agent-memory/my'), { recursive: true });
    await symlink('../../via', join(project, '.claude/agent-memory/my/also'));

    expect((await lab.init(project)).failure).toBeNull();

    expect(await readlink(join(project, '.claude/via'))).toBe('notes/memo');
    expect(await text(project, '.claude/agent-memory/my/also')).toBe('MEMO\n');
  });
});

describe('what init reads back at the end', () => {
  /** Runs init and `damage` right after the lockfile got its place */
  async function damaged(project: string, damage: () => Promise<unknown>): Promise<string> {
    const lockfile = join(project, '.omcustom.lock.json');
    let isDone = false;
    const spy = afterPlacing(async (to) => {
      if (to !== lockfile || isDone) return;
      isDone = true;
      await damage();
    });
    const { failure } = await lab.init(project);
    spy.mockRestore();
    expect(isDone).toBe(true);
    return failure ?? 'nothing';
  }

  it('a script that this release registers for the first time', async () => {
    const project = await lab.project('installed');
    const script = '.claude/hooks/scripts/stage-blocker.sh';
    await rm(join(project, script));
    const settings = JSON.parse(await text(project, LOCAL));
    await put(project, LOCAL, JSON.stringify({ ...settings, hooks: {} }));
    const said = await damaged(project, () => rm(join(project, script)));
    expect(said).toContain(`${script}, which your settings call, is missing`);
    expect(said).toContain('The project is as it was before');
  });

  it('the text of a link, also when it leads to the same file', async () => {
    const project = await oneFile('a link', '{"mine": 1}');
    const said = await damaged(project, async () => {
      await rm(join(project, SHARED));
      await symlink('./settings.local.json', join(project, SHARED));
    });
    expect(said).toContain(SHARED);
    expect(said).toContain('The project is as it was before');
    expect(await readlink(join(project, SHARED))).toBe('settings.local.json');
  });
});
