/**
 * The states of a project in which hooks are retired or replaced (#2143), as a table: what each
 * command leaves in the two settings files, and which retired scripts stay. For every row no
 * registration may be left without its script. The other tests are in hook-retirement-loss.test.ts
 * and hook-retirement.test.ts; the made-up release is tests/helpers/hook-lab.ts.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmod, rm, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  allNew,
  brokenScripts,
  call,
  command,
  HOOKS_DIR,
  HOOKS_JSON,
  type HookLab,
  type LabHook,
  LOCAL,
  NEW,
  NEW_HOOKS,
  namesOf,
  OLD,
  OLD_HOOKS,
  openHookLab,
  REPLACED,
  reportOf,
  SAME,
  SCRIPT,
  type SeedOptions,
  SHARED,
  scriptBody,
  toHooks,
} from '../../helpers/hook-lab.js';

// Permissions do not hold the root user back
const itAsUser = it.skipIf(process.getuid?.() === 0);

let lab: HookLab;
beforeEach(async () => {
  lab = await openHookLab();
});
afterEach(async () => {
  await lab.close();
});

type ScriptName = keyof typeof SCRIPT;
const COMMANDS = {
  update: () => lab.update(),
  init: () => lab.init(),
  'doctor --fix': () => lab.doctorFix(),
};
type CommandName = keyof typeof COMMANDS;
const ALL = Object.keys(COMMANDS) as CommandName[];

interface State {
  /** The policy of the design, section 2 */
  policy: string;
  state: string;
  commands: readonly CommandName[];
  seed: SeedOptions;
  prepare?: () => Promise<void>;
  /** Names of the registrations afterwards; a string is the exact text of the file */
  local: readonly string[] | string;
  shared?: readonly string[] | string;
  /** Retired scripts that are still there. Doctor moves none, so it is not asked for them. */
  scripts: readonly ScriptName[];
}

const SAME_HOOKS = Object.values(SAME);
/** Without the ones that have no successor: what stays where nothing may be replaced */
const PINNED = namesOf(toHooks([...SAME_HOOKS, ...REPLACED.map((name) => OLD[name])]));
const SAME_NAMES = namesOf(toHooks(SAME_HOOKS));
const without = (names: readonly string[], ...gone: string[]): string[] =>
  names.filter((name) => !gone.includes(name));
const also = (names: readonly string[], ...more: string[]): string[] => [...names, ...more].sort();

const BROKEN = `{ "hooks": "${SCRIPT.collector}", broken`;
const breakFile = (path: string) => () => lab.put(path, BROKEN);
const setMode = (path: string, mode: number) => () => chmod(join(lab.project, path), mode);
const everything: ScriptName[] = ['collector', 'injector', 'escalation', 'reminder', 'costCap'];
const edited = `${scriptBody(SCRIPT.advisor)}# mine\n`;

const STATES: State[] = [
  {
    policy: 'P2',
    state: 'the old hook is in settings.local.json and the new one in settings.json',
    commands: ALL,
    seed: { version: 'current', shared: toHooks([NEW.advisor, NEW.merged]) },
    local: without(allNew(), 'new advisor', 'new merged'),
    shared: ['new advisor', 'new merged'],
    scripts: [],
  },
  {
    policy: 'P7',
    state: 'the user edited a script that another one replaced',
    commands: ALL,
    seed: { version: 'current' },
    prepare: () => lab.put(SCRIPT.advisor, edited),
    local: also(without(allNew(), 'new advisor'), 'old advisor'),
    scripts: ['advisor'],
  },
  // Hooks that call a script stay with it, the cost cap apart; the others go or are replaced.
  // `init` does not keep preserved files: it puts back what a settings file names.
  ...(['update', 'init', 'doctor --fix'] as const).map(
    (name): State => ({
      policy: 'P7, P8',
      state: 'preserveFiles names the whole hooks folder',
      commands: [name],
      seed: { version: 'current', preserveFiles: [HOOKS_DIR] },
      local: also(
        without(allNew(), 'new advisor'),
        ...['old advisor', 'old collector', 'old escalation', 'old injector', 'old reminder']
      ),
      scripts: [
        ...(name === 'update' ? (['costCap'] as const) : []),
        ...(['advisor', 'collector', 'escalation', 'injector', 'reminder'] as const),
      ],
    })
  ),
  {
    policy: 'P7',
    state: 'preserveFiles names one retired script',
    commands: ['init', 'doctor --fix'],
    seed: { version: 'current', preserveFiles: [SCRIPT.collector] },
    local: allNew('old collector'),
    scripts: ['collector'],
  },
  {
    policy: 'P8',
    state: 'preserveFiles names the cost cap script',
    commands: ['update'],
    seed: { preserveFiles: [SCRIPT.costCap] },
    local: allNew(),
    scripts: ['costCap'],
  },
  {
    policy: 'P9, P17',
    state: 'the status line calls a retired script',
    commands: ['update', 'init'],
    seed: {},
    prepare: async () => {
      const settings = JSON.parse(await lab.text(LOCAL)) as Record<string, unknown>;
      settings.statusLine = { type: 'command', command: call(SCRIPT.reminder) };
      await lab.put(LOCAL, JSON.stringify(settings));
    },
    local: allNew(),
    scripts: ['reminder'],
  },
  {
    policy: 'P10',
    state: 'hooks.json is the preserved one of the old release',
    commands: ['update', 'doctor --fix'],
    seed: { version: 'current', preserveFiles: [HOOKS_JSON], oldHooksJson: true },
    local: PINNED,
    scripts: ['advisor'],
  },
  {
    policy: 'P10',
    state: 'the same, and no settings file registers anything',
    commands: ['update', 'doctor --fix'],
    seed: { version: 'current', preserveFiles: [HOOKS_JSON], oldHooksJson: true, local: null },
    local: PINNED,
    scripts: ['advisor'],
  },
  {
    policy: 'P11',
    state: 'registration is off and a shipped hook is not registered',
    commands: ALL,
    seed: {
      version: 'current',
      autoRegisterHooks: false,
      local: toHooks(OLD_HOOKS.filter((item) => item !== SAME.audit)),
    },
    local: without(PINNED, 'same audit'),
    scripts: ['advisor'],
  },
  {
    policy: 'P12',
    state: 'settings.json is not JSON',
    commands: ['update', 'doctor --fix'],
    seed: { version: 'current' },
    prepare: breakFile(SHARED),
    local: PINNED,
    shared: BROKEN,
    scripts: ['advisor', 'collector'],
  },
  {
    policy: 'P18',
    state: 'settings.json is not JSON: nothing is installed, and everything stays',
    commands: ['init'],
    seed: { version: 'current' },
    prepare: breakFile(SHARED),
    local: namesOf(toHooks(OLD_HOOKS)),
    shared: BROKEN,
    scripts: Object.keys(SCRIPT) as ScriptName[],
  },
  {
    policy: 'P12',
    state: 'settings.local.json is not JSON',
    commands: ['update', 'doctor --fix'],
    seed: { version: 'current', shared: toHooks(OLD_HOOKS) },
    prepare: breakFile(LOCAL),
    local: BROKEN,
    shared: PINNED,
    scripts: ['advisor', 'collector'],
  },
  {
    policy: 'P12',
    state: 'the hooks of settings.local.json have an odd shape',
    commands: ['update'],
    seed: { version: 'current', shared: toHooks(OLD_HOOKS) },
    prepare: () => lab.put(LOCAL, '{ "hooks": { "Stop": "odd" } }'),
    local: '{ "hooks": { "Stop": "odd" } }',
    shared: PINNED,
    scripts: ['advisor'],
  },
  {
    policy: 'P13',
    state: 'settings.json cannot be written, and both files hold the old hooks',
    commands: ['update', 'doctor --fix'],
    seed: { version: 'current', shared: toHooks(OLD_HOOKS) },
    prepare: setMode(SHARED, 0o444),
    // The old hooks still run, with their scripts; nothing is written that relies on the other file
    local: namesOf(toHooks(OLD_HOOKS)),
    shared: namesOf(toHooks(OLD_HOOKS)),
    scripts: ['advisor', ...everything],
  },
  {
    policy: 'P17, P5',
    state: 'both files hold the old hooks',
    commands: ['init', 'doctor --fix'],
    seed: { version: 'current', shared: toHooks(OLD_HOOKS) },
    local: SAME_NAMES,
    shared: allNew(),
    scripts: [],
  },
  {
    policy: 'P18',
    state: 'settings.local.json is not JSON: nothing is installed, and everything stays',
    commands: ['init'],
    seed: {},
    prepare: breakFile(LOCAL),
    local: BROKEN,
    scripts: Object.keys(SCRIPT) as ScriptName[],
  },
  {
    policy: 'preserveFiles',
    state: 'the settings files are preserved: hooks in them are kept in line all the same',
    commands: ALL,
    seed: {
      version: 'current',
      preserveFiles: [SHARED, LOCAL],
      shared: toHooks([OLD.advisor, OLD.pause]),
    },
    local: without(allNew(), 'new advisor'),
    shared: ['new advisor'],
    scripts: [],
  },
];

for (const { policy, state, commands, seed, prepare, local, shared, scripts } of STATES) {
  describe(`${policy}: ${state}`, () => {
    for (const name of commands) {
      (policy === 'P13' ? itAsUser : it)(name, async () => {
        await lab.seed(seed);
        await prepare?.();

        await COMMANDS[name]();

        const found = async (path: string, expected: readonly string[] | string) =>
          typeof expected === 'string' ? lab.text(path) : namesOf(await lab.hooks(path));
        expect(await found(LOCAL, local)).toEqual(local as string);
        if (shared !== undefined) expect(await found(SHARED, shared)).toEqual(shared as string);
        expect(await brokenScripts(lab)).toEqual([]);
        if (name === 'doctor --fix') return;
        const left = [];
        for (const [script, path] of Object.entries(SCRIPT)) {
          if (await lab.has(path)) left.push(script);
        }
        expect(left.sort()).toEqual([...scripts].sort());
      });
    }
  });
}

describe('P12: settings.json that cannot be read', () => {
  itAsUser('nothing is replaced, and every script stays', async () => {
    await lab.seed({ shared: toHooks([OLD.collector]) });
    await setMode(SHARED, 0o000)();

    await lab.update();

    expect(namesOf(await lab.hooks(LOCAL))).toEqual(PINNED);
    for (const path of Object.values(SCRIPT)) expect(await lab.has(path)).toBe(true);
  });
});

describe('P20: a package without the list of retired hooks', () => {
  for (const change of ['is missing', 'is not JSON'] as const) {
    it(`${change}: no hook goes and no script moves, named or not`, async () => {
      // No settings file names the scripts
      await lab.seed({ local: toHooks([...NEW_HOOKS, OLD.pause]) });
      const list = 'retired-hooks.json';
      if (change === 'is missing') await rm(join(lab.release, 'templates', list));
      else await lab.putTemplate(list, '{ broken');

      const result = await lab.update();

      expect(namesOf(await lab.hooks(LOCAL))).toEqual(allNew('old pause'));
      for (const path of Object.values(SCRIPT)) expect(await lab.has(path)).toBe(true);
      expect(result.failedRepairs?.length).toBe(1);
      expect(result.warnings.join('\n')).toContain('list of retired hooks');
      expect(await lab.doctor()).toMatchObject({ status: 'fail', fixable: false });
    });
  }

  it('the list of retired files is missing: an edited script keeps its hook', async () => {
    await lab.seed();
    await lab.put(SCRIPT.collector, 'mine');
    await lab.putTemplate('retired-template-paths.json', '{ broken');

    await lab.update();

    expect(namesOf(await lab.hooks(LOCAL))).toEqual(namesOf(toHooks(OLD_HOOKS)));
  });
});

describe('P3, P4: hooks of the user in groups of omcustom', () => {
  const mine = (item: LabHook): LabHook => ({ ...item, hook: command('bash mine.sh') });

  it('keep their group as it was, matcher and description included', async () => {
    const groups = [OLD.pause, OLD.budget, OLD.spawnLine];
    await lab.seed({ local: toHooks([...OLD_HOOKS, ...groups.map(mine)]) });

    await lab.update();

    const left = Object.values(await lab.hooks(LOCAL)).flat();
    for (const { matcher, description } of [OLD.pause, OLD.budget]) {
      expect(left).toContainEqual({ matcher, description, hooks: [mine(OLD.pause).hook] });
    }
    // This group goes on with the hooks that are still shipped
    const spawn = left.filter(({ description }) => description === OLD.spawnLine.description);
    expect(spawn).toHaveLength(1);
    expect(spawn[0]?.hooks).toContainEqual(mine(OLD.spawnLine).hook);
  });

  it('an edited hook of a group that went is named, without a hook that runs next to it', async () => {
    const own = { ...OLD.pause, hook: command(`${OLD.pause.hook.command}\n# mine`) };
    await lab.seed({ local: toHooks([...OLD_HOOKS.filter((item) => item !== OLD.pause), own]) });

    const result = await lab.update();

    const { description: label } = OLD.pause;
    const expected = { file: 'local' as const, event: 'PreToolUse', label, reason: 'own' as const };
    expect(reportOf(result).kept).toEqual([expected]);
    expect(lab.printed(result)).toContain('Kept 1 hook(s) of yours in groups');
  });

  it('nothing is printed by a run that changed no registration', async () => {
    const own = { ...OLD.pause, hook: command('bash mine.sh') };
    await lab.seed({ local: toHooks([...NEW_HOOKS, own]) });

    const result = await lab.update();

    expect(reportOf(result).kept).toHaveLength(1);
    expect(lab.printed(result)).not.toContain('Kept');
  });

  it('hooks that stay in an older version are named with the reason', async () => {
    await lab.seed({ autoRegisterHooks: false });

    const result = await lab.update();

    const kept = reportOf(result).kept.filter(({ reason }) => reason === 'outdated');
    expect(kept).toHaveLength(REPLACED.length);
    for (const all of [false, true]) {
      const text = lab.printed(result, all);
      expect(text).toContain(`Kept ${REPLACED.length} hook(s) of an older version`);
      expect(text).toContain(`UserPromptSubmit: ${SCRIPT.advisor}`);
    }
  });
});

describe('P10, P19: what doctor says', () => {
  const missing = `${HOOKS_DIR}/mine.sh`;
  const own: LabHook = { ...SAME.audit, description: 'mine', hook: command(call(missing)) };

  it('names outdated hooks and missing scripts together, in either file', async () => {
    await lab.seed({
      version: 'current',
      shared: toHooks([own]),
      local: toHooks([...NEW_HOOKS, OLD.pause]),
    });

    const check = await lab.doctor();

    expect(check).toMatchObject({ status: 'warn', fixable: true });
    expect(check.message).toContain(
      '2 finding(s): registered hooks that are outdated, or scripts that are not there'
    );
    expect(check.details).toEqual([
      `the script is missing: ${missing}`,
      `outdated: PreToolUse ${OLD.pause.description}`,
    ]);
    // What --fix cannot do stays a warning
    expect(await lab.doctorFix()).toMatchObject({
      status: 'warn',
      fixable: false,
      details: [`the script is missing: ${missing}`],
    });
  });

  it('a script is missing only for a hook that would stay or should be registered', async () => {
    const present = NEW_HOOKS.filter((item) => item !== SAME.audit);
    await lab.seed({ version: 'current', local: toHooks([...present, OLD.collector]) });
    // One belongs to an outdated hook, the other to a hook that is not registered
    await unlink(join(lab.project, SCRIPT.collector));
    await unlink(join(lab.project, HOOKS_DIR, 'scripts', 'lab-audit.sh'));

    const { details = [] } = await lab.doctor();

    expect(details).toEqual([
      `the script is missing: ${HOOKS_DIR}/scripts/lab-audit.sh`,
      `outdated: Stop ${SCRIPT.collector}`,
    ]);
  });

  it('lists them before the hooks that are not registered', async () => {
    const present = NEW_HOOKS.filter((item) => item !== SAME.audit);
    await lab.seed({ version: 'current', local: toHooks([...present, OLD.pause]) });

    const check = await lab.doctor();

    expect(check.message).toContain('Hooks are partly registered: 1 of');
    expect(check.details).toEqual([
      `outdated: PreToolUse ${OLD.pause.description}`,
      'Stop[*] scripts/lab-audit.sh',
    ]);
  });

  it('with a preserved old hooks.json: only what goes is outdated, and it passes afterwards', async () => {
    await lab.seed({ version: 'current', preserveFiles: [HOOKS_JSON], oldHooksJson: true });

    const { details = [] } = await lab.doctor();

    expect(details.join('\n')).toContain(SCRIPT.collector);
    expect(details.join('\n')).not.toContain(SCRIPT.advisor);
    await unlink(join(lab.project, SCRIPT.collector));
    expect(await lab.doctorFix()).toMatchObject({ status: 'pass' });
  });
});
