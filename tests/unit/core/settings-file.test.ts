/**
 * One session holds what a run reads and writes of `.claude/settings.json` and
 * `settings.local.json`: one object per real file, at most one write each, and the original in the
 * backup.
 */

import { describe, expect, it } from 'bun:test';
import {
  chmod,
  link,
  lstat,
  mkdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { checkHooks } from '../../../src/cli/doctor.js';
import { install } from '../../../src/core/installer.js';
import { ReplaceGuard, RunBackup } from '../../../src/core/replace-guard.js';
import {
  openSettings,
  parseSettings,
  type SettingsName,
  type SettingsSession,
} from '../../../src/core/settings-file.js';
import { type UpdateOptions, update } from '../../../src/core/updater.js';
import { i18n } from '../../../src/i18n/index.js';
import { backupFolders, contentsBelow, lab, put, useLossLab } from '../../helpers/loss-lab.js';
import { asRoot, SLOW_TEST_MS, text } from '../../helpers/replaced-files.js';

useLossLab();

const SHARED = '.claude/settings.json';
const LOCAL = '.claude/settings.local.json';
const OTHER = 'config/settings.json';
const itAsUser = it.skipIf(asRoot);

const guardOf = (project: string): ReplaceGuard =>
  new ReplaceGuard(project, new RunBackup(project, '.omcustom-backup-'));

/** Add a key to the planned content, as the steps of a command do. */
function plan(session: SettingsSession, name: SettingsName, key: string): void {
  const file = session.file(name);
  file.planned = { ...file.planned, [key]: true };
}

async function linkTo(project: string, path: string, target: string): Promise<void> {
  await mkdir(dirname(join(project, path)), { recursive: true });
  await rm(join(project, path), { force: true });
  await symlink(target, join(project, path));
}

const exists = async (path: string): Promise<boolean> =>
  (await lstat(path).catch(() => null)) !== null;

describe('what is read', () => {
  it('two files, one of them missing', async () => {
    const project = await lab.project('empty');
    await put(project, SHARED, '{"model": "MINE"}\n');
    const session = await openSettings(project);

    expect(session.files.map(({ names, state }) => [names, state])).toEqual([
      [['shared'], 'ok'],
      [['local'], 'absent'],
    ]);
    expect(session.isOneFile).toBe(false);
    expect(session.problems).toEqual([]);
    expect(session.current()).toEqual([
      { path: SHARED, settings: { model: 'MINE' } },
      { path: LOCAL, settings: {} },
    ]);
  });

  it.each([
    ['a blank file', ' \n', {}],
    ['a byte order mark alone', '\uFEFF', {}],
    ['an unknown event with a list', '{"hooks": {"MyEvent": []}}', { hooks: { MyEvent: [] } }],
  ])('%s can be used', (_what, content, settings) => {
    expect(parseSettings(content, LOCAL).settings).toEqual(settings);
  });

  it.each([
    ['{ "TOKEN": s3cret', `${LOCAL} is not valid JSON`],
    ['[1]', `${LOCAL} is not a JSON object`],
    ['null', `${LOCAL} is not a JSON object`],
    ['{"hooks": []}', `"hooks" in ${LOCAL} is not a JSON object`],
    ['{"hooks": null}', `"hooks" in ${LOCAL} is not a JSON object`],
    // Also an event that omcustom knows nothing of
    ['{"hooks": {"MyEvent": {}}}', `"hooks.MyEvent" in ${LOCAL} is not an array`],
  ])('%s is refused, without a word of its content', async (content, problem) => {
    const project = await lab.project('empty');
    await put(project, LOCAL, content);
    const session = await openSettings(project);

    expect(session.refused.map(({ path }) => path)).toEqual([LOCAL]);
    expect(session.problems[0]?.problem).toStartWith(problem);
    expect(session.problems[0]?.problem).not.toContain('s3cret');
    expect(session.problems[0]?.advice).toEndWith('Repair the file, then run the command again.');
    expect(session.current()[1]).toEqual({ path: LOCAL, text: content });
  });

  itAsUser('one that cannot be read is refused, and nothing is known of it', async () => {
    const project = await lab.project('empty');
    await put(project, LOCAL, '{}');
    await chmod(join(project, LOCAL), 0);
    const session = await openSettings(project);
    expect(session.problems).toEqual([
      {
        path: LOCAL,
        problem: `${LOCAL} cannot be read`,
        advice: `${LOCAL}: the file cannot be read. Repair the file, then run the command again.`,
      },
    ]);
    expect(session.current()[1]).toEqual({ path: LOCAL, text: null });
  });

  it('a link that leads back to itself, and a folder, are refused', async () => {
    const project = await lab.project('empty');
    await linkTo(project, LOCAL, 'settings.local.json');
    await mkdir(join(project, SHARED));
    const { problems } = await openSettings(project);
    expect(problems.map(({ problem }) => problem)).toEqual([
      `${SHARED} cannot be read`,
      `${LOCAL} cannot be read`,
    ]);
  });
});

describe('both names lead to one file', () => {
  const FORMS: Record<string, (project: string) => Promise<string>> = {
    'settings.local.json is a link to settings.json': async (project) => {
      await put(project, SHARED, '{"a": 1}');
      await linkTo(project, LOCAL, 'settings.json');
      return SHARED;
    },
    'settings.json is a link to settings.local.json': async (project) => {
      await put(project, LOCAL, '{"a": 1}');
      await linkTo(project, SHARED, 'settings.local.json');
      return LOCAL;
    },
    'through a link in between': async (project) => {
      await put(project, SHARED, '{"a": 1}');
      await linkTo(project, '.claude/middle/l.json', '../settings.json');
      await linkTo(project, LOCAL, 'middle/l.json');
      return SHARED;
    },
    'both lead to a third file': async (project) => {
      await put(project, OTHER, '{"a": 1}');
      await linkTo(project, SHARED, `../${OTHER}`);
      await linkTo(project, LOCAL, `../${OTHER}`);
      return OTHER;
    },
  };

  for (const [form, make] of Object.entries(FORMS)) {
    it(`${form}: one object, written once, links as before`, async () => {
      const project = await lab.project('empty');
      const real = await make(project);
      const session = await openSettings(project);
      expect(session.isOneFile).toBe(true);
      expect(session.file('shared')).toBe(session.file('local'));

      plan(session, 'shared', 'one');
      plan(session, 'local', 'two');
      const guard = guardOf(project);
      await session.commit(guard);

      expect(JSON.parse(await text(project, real))).toEqual({ a: 1, one: true, two: true });
      expect(guard.replaced?.files).toHaveLength(1);
      expect((await lstat(join(project, real))).isFile()).toBe(true);
      const again = await openSettings(project);
      expect(again.isOneFile).toBe(true);
      expect(session.current()).toHaveLength(1);
    });
  }

  it('as hard links: both names still are one file afterwards', async () => {
    const project = await lab.project('empty');
    await put(project, SHARED, '{"a": 1}');
    await link(join(project, SHARED), join(project, LOCAL));
    const session = await openSettings(project);
    expect(session.isOneFile).toBe(true);

    plan(session, 'local', 'one');
    const guard = guardOf(project);
    await session.commit(guard);

    expect(session.problems).toEqual([]);
    for (const path of [SHARED, LOCAL]) {
      expect(JSON.parse(await text(project, path))).toEqual({ a: 1, one: true });
    }
    expect((await openSettings(project)).isOneFile).toBe(true);
    expect(guard.replaced?.files).toHaveLength(1);
  });

  it('outside the project: refused, whoever is asked, and left alone', async () => {
    const project = await lab.project('installed');
    const outside = join(dirname(project), 'settings.json');
    await writeFile(outside, '{"mine": 1}\n');
    await linkTo(project, SHARED, outside);
    await linkTo(project, LOCAL, outside);

    const session = await openSettings(project);
    expect(session.refused).toHaveLength(1);
    expect(session.problems[0]?.advice).toBe(
      `${SHARED}, ${LOCAL} lead to one file outside the project (${outside}). It was not changed. Move the file into the project, or make two files.`
    );
    plan(session, 'local', 'one');
    await session.commit(guardOf(project));
    expect(session.file('local').result).toBe('unchanged');

    expect(await checkHooks(project)).toMatchObject({ status: 'fail' });
    const result = await update({ targetDir: project });
    expect(result.failedRepairs).toHaveLength(1);
    expect(await readFile(outside, 'utf-8')).toBe('{"mine": 1}\n');
    expect(await readlink(join(project, LOCAL))).toBe(outside);
  });
});

describe('a name that leads elsewhere', () => {
  it.each([
    '.omcustomrc.json',
    '.omcustom.lock.json',
    'CLAUDE.md',
    '.claude/statusline.sh',
    '.claude/hooks/hooks.json',
    'tests/tsconfig.json',
  ])('%s is written by omcustom itself: refused', async (path) => {
    const project = await lab.project('installed');
    await linkTo(project, LOCAL, `../${path}`);
    const { refused } = await openSettings(project);
    expect(refused.map(({ advice }) => advice)).toEqual([
      `${LOCAL} leads to ${path}, which omcustom writes itself. It was not changed. Make ${LOCAL} a file of its own.`,
    ]);
  });

  it.each([
    [
      'en',
      `${LOCAL} leads to ., which omcustom writes itself. It was not changed. Make ${LOCAL} a file of its own.`,
    ],
    [
      'ko',
      `${LOCAL}이(가) omcustom이 직접 쓰는 .을(를) 가리킵니다. 변경하지 않았습니다. ${LOCAL}을(를) 별도 파일로 만드십시오.`,
    ],
  ] as const)('the project folder itself is named too (%s)', async (language, advice) => {
    const project = await lab.project('empty');
    await linkTo(project, LOCAL, '..');
    try {
      await i18n.changeLanguage(language);
      const { refused } = await openSettings(project);
      expect(refused.map((file) => file.advice)).toEqual([advice]);
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('another file of the project is written there, and the link stays', async () => {
    const project = await lab.project('empty');
    await put(project, OTHER, '{"a": 1}');
    await linkTo(project, SHARED, `../${OTHER}`);
    const session = await openSettings(project);
    plan(session, 'shared', 'one');
    const guard = guardOf(project);
    await session.commit(guard);

    expect(JSON.parse(await text(project, OTHER))).toEqual({ a: 1, one: true });
    expect(await readlink(join(project, SHARED))).toBe(`../${OTHER}`);
    const { folder = '', files = [] } = guard.replaced ?? {};
    expect(await readFile(join(folder, files[0]?.backup ?? ''), 'utf-8')).toBe('{"a": 1}');
  });

  it('one name outside gives way to a file of the project, and is named', async () => {
    const project = await lab.project('empty');
    const outside = join(dirname(project), 'mine.json');
    await writeFile(outside, '{"a": 1}');
    await linkTo(project, SHARED, outside);
    const session = await openSettings(project);
    expect(session.problems).toEqual([]);
    plan(session, 'shared', 'one');
    const guard = guardOf(project);
    await session.commit(guard);

    expect(await readFile(outside, 'utf-8')).toBe('{"a": 1}');
    expect(JSON.parse(await text(project, SHARED))).toEqual({ a: 1, one: true });
    expect(guard.replaced?.links).toEqual([{ path: SHARED, target: outside }]);
  });
});

describe('what is written', () => {
  it('nothing when no step changed anything, or one set what was there', async () => {
    const project = await lab.project('empty');
    await put(project, LOCAL, '{"a":1,   "b":2}');
    const session = await openSettings(project);
    const file = session.file('local');
    file.planned = { ...file.planned, a: 1 };
    const guard = guardOf(project);
    await session.commit(guard);

    expect(session.written).toEqual([]);
    expect(await text(project, LOCAL)).toBe('{"a":1,   "b":2}');
    expect(await exists(join(project, SHARED))).toBe(false);
    expect(await backupFolders(project)).toEqual([]);
  });

  it.each([
    ['a byte order mark and no last line end', '\uFEFF{\n  "a": 1\n}'],
    ['CRLF', '{\r\n  "a": 1\r\n}\r\n'],
    ['LF', '{\n  "a": 1\n}\n'],
  ])('keeps %s', async (_what, before) => {
    const project = await lab.project('empty');
    await put(project, LOCAL, before);
    const session = await openSettings(project);
    plan(session, 'local', 'b');
    await session.commit(guardOf(project));
    const eol = before.includes('\r\n') ? '\r\n' : '\n';
    expect(await text(project, LOCAL)).toBe(before.replace('1', `1,${eol}  "b": true`));
  });

  it('a big integer and a double key are in the backup, which is named', async () => {
    const project = await lab.project('empty');
    const before = '{"n": 12345678901234567890, "model": "a", "model": "b"}';
    await put(project, LOCAL, before);
    await chmod(join(project, LOCAL), 0o600);
    const session = await openSettings(project);
    plan(session, 'local', 'one');
    const guard = guardOf(project);
    await session.commit(guard);

    const { folder = '', files = [] } = guard.replaced ?? {};
    expect(files).toEqual([{ path: LOCAL, backup: 'claude/settings.local.json' }]);
    expect(await readFile(join(folder, 'claude/settings.local.json'), 'utf-8')).toBe(before);
    expect((await lstat(join(project, LOCAL))).mode & 0o777).toBe(0o600);
  });

  itAsUser('settings.json fails: settings.local.json is not written either', async () => {
    const project = await lab.project('empty');
    await put(project, SHARED, '{"a": 1}');
    await put(project, LOCAL, '{"a": 1}');
    await chmod(join(project, SHARED), 0o444);
    const session = await openSettings(project);
    plan(session, 'shared', 'one');
    plan(session, 'local', 'one');
    await session.commit(guardOf(project));

    expect(session.files.map(({ result }) => result)).toEqual(['failed', 'unchanged']);
    expect(session.problems.map(({ problem }) => problem)).toEqual([
      expect.stringContaining(`${SHARED} cannot be written`),
    ]);
    // What is on disk, not what was planned
    expect(session.current()).toEqual([
      { path: SHARED, text: '{"a": 1}' },
      { path: LOCAL, settings: { a: 1 } },
    ]);
    expect(await text(project, LOCAL)).toBe('{"a": 1}');
    expect(await backupFolders(project)).toEqual([]);
  });

  it('a change between read and write wins, and is what counts afterwards', async () => {
    const project = await lab.project('empty');
    await put(project, SHARED, '{"a": 1}');
    const session = await openSettings(project);
    plan(session, 'shared', 'one');
    await put(project, SHARED, '{"a": 2}');
    await session.commit(guardOf(project));

    expect(await text(project, SHARED)).toBe('{"a": 2}');
    expect(session.problems[0]?.problem).toContain('it changed during this run');
    expect(session.current()[0]).toEqual({ path: SHARED, text: '{"a": 2}' });
  });

  it('a file that was made between read and write stays', async () => {
    const project = await lab.project('empty');
    const session = await openSettings(project);
    plan(session, 'local', 'one');
    await put(project, LOCAL, '{"theirs": 1}');
    await session.commit(guardOf(project));
    expect(await text(project, LOCAL)).toBe('{"theirs": 1}');
    expect(session.file('local').result).toBe('failed');
  });

  it('a preview writes nothing and says what would be written', async () => {
    const project = await lab.project('installed');
    const before = await contentsBelow(project);
    const session = await openSettings(project);
    plan(session, 'local', 'one');
    const backup = new RunBackup(project, '.omcustom-backup-');
    await session.commit(new ReplaceGuard(project, backup, { preview: true }));
    expect(session.written.map(({ path }) => path)).toEqual([LOCAL]);
    expect(await contentsBelow(project)).toEqual(before);
  });
});

describe('a refused file gives a failure in every command, once', () => {
  const REFUSED: Record<string, (project: string, path: string) => Promise<void>> = {
    'is not JSON': (project, path) => put(project, path, '{ broken'),
    'is no object': (project, path) => put(project, path, '[]'),
    'has an event that is no list': (project, path) =>
      put(project, path, '{"hooks": {"Stop": "x"}}'),
    'leads to the config': (project, path) => linkTo(project, path, '../.omcustomrc.json'),
  };
  const SELECTIONS: Record<string, Partial<UpdateOptions>> = {
    update: {},
    'update --rules': { components: ['rules'] },
    'update --hooks': { components: ['hooks'] },
    'update --force': { force: true },
    'update --all': { batch: true },
  };

  for (const [form, make] of Object.entries(REFUSED)) {
    for (const path of [SHARED, LOCAL]) {
      it(
        `${path} ${form}`,
        async () => {
          const project = await lab.project('installed');
          await make(project, path);
          const before = await readFile(join(project, path), 'utf-8');

          for (const [name, options] of Object.entries(SELECTIONS)) {
            const planned = await update({ targetDir: project, ...options, dryRun: true });
            const result = await update({ targetDir: project, ...options });
            expect([name, result.failedRepairs?.length]).toEqual([name, 1]);
            expect(result.failedRepairs?.[0]).toContain(path);
            expect(planned.wouldFail).toEqual(result.failedRepairs);
            expect(result.warnings.filter((line) => line.includes(path))).toHaveLength(1);
          }
          expect(await checkHooks(project)).toMatchObject({ status: 'fail' });
          expect((await lab.doctorFix(project)).output.join('\n')).toContain(path);
          expect(await readFile(join(project, path), 'utf-8')).toBe(before);
        },
        SLOW_TEST_MS
      );
    }
  }
});

describe('no settings file changes without its original in the backup', () => {
  const OWN = { model: 'MINE', permissions: { allow: ['Read'] } };
  const command = 'bash .claude/hooks/scripts/bash-cd-advisor.sh';
  const old = { ...OWN, hooks: { PreToolUse: [{ hooks: [{ type: 'command', command }] }] } };
  const COMMANDS: Record<string, (project: string) => Promise<unknown>> = {
    install: (project) => install({ targetDir: project, agentTeams: true }),
    'install --force': (project) => install({ targetDir: project, agentTeams: true, force: true }),
    update: (project) => lab.update()(project),
    'update --hooks': (project) => lab.update({ components: ['hooks'] })(project),
    'doctor --fix': (project) => lab.doctorFix(project),
  };
  for (const [name, run] of Object.entries(COMMANDS)) {
    it(
      name,
      async () => {
        const project = await lab.project('installed');
        // Both in other places, so that their real paths count
        const real = { [SHARED]: 'config/s.json', [LOCAL]: '.claude/own/l.json' };
        const before = new Map<string, string>();
        for (const [path, place] of Object.entries(real)) {
          const content = JSON.stringify({ ...old, path });
          await put(project, place, content);
          before.set(place, content);
          await linkTo(project, path, join(project, place));
        }

        await run(project);

        const now = await contentsBelow(project);
        const changed = [...before].filter(([place, content]) => now.get(place) !== content);
        expect(changed.length).toBeGreaterThan(0);
        const isInBackup = ([path]: [string, string]): boolean => /^\.\w+-backup-/.test(path);
        const kept = new Set([...now].filter(isInBackup).map(([, content]) => content));
        expect(changed.filter(([, content]) => !kept.has(content))).toEqual([]);
      },
      SLOW_TEST_MS
    );
  }
});
