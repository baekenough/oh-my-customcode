/**
 * Cases of #2149 as they were reported, each from the command to the files and the output. The rules
 * behind them have tests of their own; these fail when the parts do not work together.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmod, lstat, readFile, realpath, rm, stat, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { SettingsHookEntry } from '../../../src/core/hooks-settings.js';
import { lab, put, useLossLab } from '../../helpers/loss-lab.js';
import { copyPackage, type PackageCopy } from '../../helpers/package-copy.js';
import { hook, LOCAL, SHARED } from '../../helpers/reinstall-lab.js';

useLossLab();

const SLOW_TEST_MS = 120_000;
const isRoot = process.getuid?.() === 0;
const RTK = '.claude/hooks/scripts/rtk-intercept.sh';
/** Retired without a successor: its registration goes also when the other file cannot be used */
const RETIRED = '.claude/hooks/scripts/cost-cap-advisor.sh';

type Hooks = Record<string, SettingsHookEntry[]>;
const text = (project: string, path: string): Promise<string> =>
  readFile(join(project, path), 'utf-8');
const hooksOf = async (project: string, path: string): Promise<Hooks> =>
  JSON.parse(await text(project, path)).hooks;
const group = (command: string, matcher = 'Bash') => ({
  matcher,
  hooks: [{ type: 'command', command }],
});

/** Whether one line has all the words: the wording differs with what was selected. */
const saysOf = (said: string | null, ...words: string[]): boolean =>
  (said ?? '').split('\n').some((line) => words.every((word) => line.includes(word)));

/** Event, matcher and hook of everything that is registered, in a repeatable order. */
const registrations = (hooks: Hooks): string[] =>
  Object.entries(hooks)
    .flatMap(([event, groups]) =>
      groups.flatMap(({ matcher, hooks: found }) =>
        found.map((item) => JSON.stringify([event, matcher ?? '', item]))
      )
    )
    .sort();

describe('H11: init, and one settings file is a link to the other', () => {
  const OWN = 'echo of-the-user';
  const FORMS = [
    [LOCAL, SHARED],
    [SHARED, LOCAL],
  ] as const;

  for (const [link, file] of FORMS) {
    it.each([
      ['with the hooks of now', true],
      ['with hooks of the user only', false],
    ])(`${link} is the link, %s: one file, every hook once`, async (_state, isWired) => {
      const project = await lab.project('installed');
      const settings = JSON.parse(await text(project, LOCAL));
      const wanted: Hooks = structuredClone(settings.hooks);
      // One hook in a group of its own, and one in a group of omcustom
      const own = { type: 'command', command: `${OWN}-alone` };
      const beside = { type: 'command', command: `${OWN}-beside` };
      const [first] = wanted.Stop ?? [];
      if (!first) throw new Error('no Stop hook is shipped');
      const mine = { Stop: [{ matcher: '*', hooks: [beside] }], MyEvent: [{ hooks: [own] }] };
      if (isWired) {
        first.hooks.push(beside);
        settings.hooks = { ...wanted, MyEvent: mine.MyEvent };
      } else settings.hooks = mine;
      const expected = registrations(
        isWired
          ? settings.hooks
          : { ...wanted, Stop: [...mine.Stop, ...(wanted.Stop ?? [])], MyEvent: mine.MyEvent }
      );
      for (const path of [SHARED, LOCAL]) await rm(join(project, path), { force: true });
      await put(project, file, JSON.stringify({ ...settings, mine: 1 }));
      await symlink(file.replace('.claude/', ''), join(project, link));

      for (const _run of [1, 2]) {
        expect((await lab.init(project)).failure).toBeNull();

        expect((await lstat(join(project, link))).isSymbolicLink()).toBe(true);
        expect((await lstat(join(project, file))).isFile()).toBe(true);
        expect(await realpath(join(project, link))).toBe(await realpath(join(project, file)));
        expect(registrations(await hooksOf(project, file))).toEqual(expected);
        expect(JSON.parse(await text(project, file)).mine).toBe(1);
      }
    });
  }
});

describe('N07: init, and a hook calls a script below guides/', () => {
  it.each([
    ['a guide of the user', 'guides/mine/check.sh'],
    ['a guide that omcustom ships', 'guides/agent-eval/check.sh'],
  ])('%s: the script is back, and the call works', async (_kind, script) => {
    const project = await lab.project('installed');
    const helper = script.replace('check.sh', 'lib/word.sh');
    await put(project, script, '#!/bin/sh\n. "$(dirname "$0")/lib/word.sh"\necho "$WORD"\n');
    await put(project, helper, 'WORD=FOUND\n');
    await chmod(join(project, script), 0o755);
    const command = `"\${CLAUDE_PROJECT_DIR:-.}"/${script}`;
    const settings = JSON.parse(await text(project, LOCAL));
    settings.hooks.MyEvent = hook(command).hooks.Stop;
    await put(project, LOCAL, JSON.stringify(settings));

    const { failure, output } = await lab.init(project);

    expect(failure).toBeNull();
    expect((await stat(join(project, script))).mode & 0o777).toBe(0o755);
    const [entry] = (await hooksOf(project, LOCAL)).MyEvent ?? [];
    const run = spawnSync('/bin/sh', ['-c', entry?.hooks[0]?.command ?? 'exit 9'], {
      cwd: '/',
      env: { PATH: process.env.PATH, CLAUDE_PROJECT_DIR: project },
      encoding: 'utf-8',
    });
    expect([run.status, run.stdout, run.stderr]).toEqual([0, 'FOUND\n', '']);
    const unit = script.replace('/check.sh', '');
    expect(output.join('\n')).toContain(
      `Put back from the backup what this version does not ship of ${unit}.`
    );
  });
});

describe('N15: update, and settings with an RTK hook have a wrong shape', () => {
  const rtk = group(`bash ${RTK}`);
  const SHAPES = [
    [
      'an event that is no list',
      { PreToolUse: [rtk], Stop: 'x' },
      ['"hooks.Stop"', 'is not an array'],
    ],
    ['hooks that are a list', [rtk], ['"hooks"', 'is not a JSON object']],
  ] as const;

  for (const path of [SHARED, LOCAL]) {
    it.each(SHAPES)(`${path}, %s: the file and the script stay`, async (_shape, hooks, problem) => {
      const project = await lab.project('installed');
      const content = JSON.stringify({ mine: 1, hooks });
      await put(project, path, content);
      await put(project, RTK, 'exit 0\n');

      for (const options of [{}, { components: ['rules' as const] }]) {
        const { failure, output } = await lab.update(options)(project);

        // Not null: the command ends with 1
        expect(saysOf(failure, path, ...problem)).toBe(true);
        expect(saysOf(output.join('\n'), path, ...problem)).toBe(true);
        expect(await text(project, path)).toBe(content);
        expect(await text(project, RTK)).toBe('exit 0\n');
      }
    });
  }
});

describe('N19: one settings file cannot be read, and the other one cannot be written', () => {
  const locked: string[] = [];
  afterEach(async () => {
    for (const path of locked.splice(0)) await chmod(path, 0o644).catch(() => undefined);
  });

  for (const [unreadable, readOnly] of [
    [SHARED, LOCAL],
    [LOCAL, SHARED],
  ] as const) {
    it.skipIf(isRoot).each(['update', 'update --rules', 'doctor --fix'])(
      `${unreadable} and ${readOnly}: %s names both`,
      async (command) => {
        const project = await lab.project('installed');
        await put(project, unreadable, '{}');
        // With the RTK hook every selection of components has something to write
        const hooks = { PreToolUse: [group(`bash ${RETIRED}`), group(`bash ${RTK}`)] };
        const content = JSON.stringify({ hooks });
        await put(project, readOnly, content);
        for (const [path, mode] of [
          [unreadable, 0o000],
          [readOnly, 0o444],
        ] as const) {
          await chmod(join(project, path), mode);
          locked.push(join(project, path));
        }

        const run =
          command === 'doctor --fix'
            ? lab.doctorFix
            : lab.update(command === 'update' ? {} : { components: ['rules'] });
        const { failure, output } = await run(project);

        const said = output.join('\n');
        expect(saysOf(said, unreadable, 'cannot be read')).toBe(true);
        expect(saysOf(said, readOnly, 'cannot be written')).toBe(true);
        if (command !== 'doctor --fix') {
          expect(saysOf(failure, unreadable, 'cannot be read')).toBe(true);
          expect(saysOf(failure, readOnly, 'cannot be written')).toBe(true);
        }
        expect(await text(project, readOnly)).toBe(content);
      }
    );
  }
});

describe('L3: sync:hooks --local, and a converter warning stops it', () => {
  // Groups that omcustom no longer ships: a hook in one of them counts as the user's
  const GENERATED = 'Log PR URL and provide review command after PR creation';
  const OWN = 'Advisory cost cap monitoring — warn when session cost approaches configurable limit';
  const HOOKS_JSON = '.claude/hooks/hooks.json';
  let copy: PackageCopy | undefined;
  afterEach(async () => {
    await copy?.dispose();
    copy = undefined;
  }, SLOW_TEST_MS);

  it.each([
    ['is about to be generated', false],
    ['is in settings.json already', true],
  ])(
    'a hook that %s is not shown as one of the user',
    async (_state, isGenerated) => {
      copy = await copyPackage();
      const { root, run } = copy;
      const sync = () => run('scripts/sync-hooks-settings.ts', ['--local'], root);
      const declare = async (event: string, entry: object): Promise<void> => {
        const source = JSON.parse(await text(root, HOOKS_JSON));
        source.hooks[event].push(entry);
        await put(root, HOOKS_JSON, JSON.stringify(source));
      };
      await declare('PostToolUse', {
        ...group('echo generated', 'tool == "Bash"'),
        description: GENERATED,
      });
      if (isGenerated) expect((await sync()).exitCode).toBe(0);
      expect((await text(root, SHARED)).includes('echo generated')).toBe(isGenerated);
      await declare('PreToolUse', group('echo odd', '&& ('));
      // The names are printed when the run would change a hook: the one of a retired script
      const own = { ...group('echo of-the-user'), description: OWN };
      const local = { hooks: { PreToolUse: [group(`bash ${RETIRED}`)], PostToolUse: [own] } };
      await put(root, LOCAL, JSON.stringify(local));
      const files = [SHARED, LOCAL, `templates/${SHARED}`];
      const contents = await Promise.all(files.map((path) => text(root, path)));

      const { exitCode, output } = await sync();

      expect(exitCode).toBe(1);
      expect(output).toContain('converter warnings present; nothing was written');
      expect(output).toContain(`  - PostToolUse: ${OWN}`);
      expect(output).not.toContain(GENERATED);
      expect(await Promise.all(files.map((path) => text(root, path)))).toEqual(contents);
    },
    SLOW_TEST_MS
  );
});
