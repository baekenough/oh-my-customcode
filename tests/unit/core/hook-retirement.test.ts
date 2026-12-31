/**
 * Retired and replaced hooks: what each command does in each state of a project (#2143). The states in
 * which a user could lose something are in hook-retirement-loss.test.ts; see
 * tests/helpers/hook-lab.ts for the made-up release.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdir, readFile, rm, symlink, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { checkRetiredCalls } from '../../../src/cli/doctor.js';
import { LEGACY_SUCCESSORS } from '../../../src/core/hook-group-merge.js';
import { update } from '../../../src/core/updater.js';
import {
  allNew,
  brokenScripts,
  call,
  command,
  EDITS,
  editDescription,
  HOOKS_DIR,
  HOOKS_JSON,
  type HookLab,
  type Hooks,
  type LabHook,
  LOCAL,
  MERGED,
  NEW,
  NEW_HOOKS,
  namesOf,
  OLD,
  OLD_HOOKS,
  type OldName,
  openHookLab,
  REPLACED,
  RETIRED,
  reportOf,
  SAME,
  SCRIPT,
  SHARED,
  toHooks,
} from '../../helpers/hook-lab.js';

let lab: HookLab;
beforeEach(async () => {
  lab = await openHookLab();
});
afterEach(async () => {
  await lab.close();
});

const localNames = async (): Promise<string[]> => namesOf(await lab.hooks(LOCAL));
const sharedNames = async (): Promise<string[]> => namesOf(await lab.hooks(SHARED));
const settingsTexts = async (): Promise<string[]> =>
  Promise.all([LOCAL, SHARED].map(async (path) => ((await lab.has(path)) ? lab.text(path) : '')));
const editedHook = (name: (typeof EDITS)[number]): LabHook => ({
  ...OLD[name],
  hook: { ...OLD[name].hook, command: `${OLD[name].hook.command}\n# mine` },
});
const editedText = (name: (typeof EDITS)[number]): string =>
  `user ${editedHook(name).hook.command}`;

describe('an unmodified old hook', () => {
  for (const name of Object.keys(OLD) as OldName[]) {
    const isReplaced = REPLACED.includes(name);
    it(`${name}: ${isReplaced ? 'gives way to the current one' : 'goes'}`, async () => {
      await lab.seed({
        version: 'current',
        local: toHooks([...Object.values(SAME), OLD[name]]),
      });

      const result = await lab.update();

      expect(await localNames()).toEqual(allNew());
      const { unregistered, replaced } = reportOf(result);
      expect(unregistered).toHaveLength(isReplaced ? 0 : 1);
      expect(replaced).toHaveLength(isReplaced ? 1 : 0);
      const [named] = [...unregistered, ...replaced];
      expect(named?.event).toBe(OLD[name].event);
      expect(await brokenScripts(lab)).toEqual([]);
    });
  }

  for (const version of ['older', 'current'] as const) {
    it(`all at once, twice, from the ${version} version`, async () => {
      await lab.seed({ version });

      const result = await lab.update();

      expect(result.success).toBe(true);
      expect(await localNames()).toEqual(allNew());
      for (const path of Object.values(SCRIPT)) expect(await lab.has(path)).toBe(false);
      expect(reportOf(result).unregistered).toHaveLength(RETIRED.length);
      expect(reportOf(result).replaced).toHaveLength(REPLACED.length);
      expect(JSON.parse(await lab.text(LOCAL)).permissions).toEqual({ allow: ['Bash(ls:*)'] });

      const before = await settingsTexts();
      const repeat = await lab.update();

      expect(await settingsTexts()).toEqual(before);
      expect(repeat.unchanged).toBe(true);
      expect(reportOf(repeat)).toEqual({ unregistered: [], replaced: [], kept: [], inUse: {} });
    });
  }

  it('init does the same, over both settings files', async () => {
    await lab.seed({ shared: toHooks([OLD.collector, OLD.pause]) });

    await lab.init();

    expect(await localNames()).toEqual(allNew());
    expect(await sharedNames()).toEqual([]);
    expect(await brokenScripts(lab)).toEqual([]);
  });
});

describe('the forms an old hook can have', () => {
  const variants: Record<string, (hooks: Hooks) => void> = {
    'without the group description': (hooks) => {
      for (const group of Object.values(hooks).flat()) delete group.description;
    },
    // Measured: a settings.local.json that something else wrote again had neither key left
    'without the description and without continueOnBlock': (hooks) => {
      for (const group of Object.values(hooks).flat()) {
        delete group.description;
        for (const hook of group.hooks) delete hook.continueOnBlock;
      }
    },
    'without the matcher that means all': (hooks) => {
      for (const group of Object.values(hooks).flat()) {
        if (group.matcher === '*') delete group.matcher;
      }
    },
    'with the tools in another order': (hooks) => {
      for (const group of Object.values(hooks).flat()) {
        group.matcher = group.matcher?.split('|').reverse().join('|');
      }
    },
    'with the relative script path of older releases': (hooks) => {
      for (const hook of Object.values(hooks)
        .flat()
        .flatMap((group) => group.hooks)) {
        hook.command = hook.command?.replace(/^bash "[^"]*?(\.claude\/hooks\/[^"]+)"$/, 'bash $1');
      }
    },
    'with the keys in another order': (hooks) => {
      for (const group of Object.values(hooks).flat()) {
        group.hooks = group.hooks.map(({ type, ...rest }) => ({ ...rest, type }));
      }
    },
  };
  for (const [name, change] of Object.entries(variants)) {
    it(name, async () => {
      const hooks = toHooks(OLD_HOOKS);
      change(hooks);
      await lab.seed({ local: hooks });

      await lab.update();

      expect(await localNames()).toEqual(allNew());
    });
  }

  it('a plain call of a retired script goes, however and wherever it is registered', async () => {
    const spellings = [
      `./${SCRIPT.collector}`,
      `bash "$CLAUDE_PROJECT_DIR"/${SCRIPT.collector}`,
      `bash "${lab.project}/${SCRIPT.collector}"`,
      `bash ${SCRIPT.reminder}`,
      `'${SCRIPT.collector}'`,
      `bash './${SCRIPT.collector}'`,
      `bash '${lab.project}/${SCRIPT.collector}'`,
    ].map((text) => ({ ...SAME.audit, event: 'PreToolUse', matcher: 'Read', hook: command(text) }));
    await lab.seed({ local: toHooks([...OLD_HOOKS, ...spellings]) });

    await lab.update();

    expect(await localNames()).toEqual(allNew());
    expect(await lab.has(SCRIPT.collector)).toBe(false);
  });

  it('single quotes with a variable, more behind them or another folder are of the user', async () => {
    const own = [
      `bash '$CLAUDE_PROJECT_DIR/${SCRIPT.collector}'`,
      `bash '${SCRIPT.collector}' --all`,
      `bash '${SCRIPT.collector}' | cat`,
      `bash '/${SCRIPT.collector}'`,
      `bash '${SCRIPT.collector}`,
    ];
    const hooks = own.map((text) => ({ ...SAME.audit, matcher: 'mine', hook: command(text) }));
    await lab.seed({ local: toHooks([...OLD_HOOKS, ...hooks]) });

    await lab.update();

    expect(await localNames()).toEqual(allNew(...own.map((text) => `user ${text}`)));
    expect(await lab.has(SCRIPT.collector)).toBe(true);
  });

  it('a plain call of a replaced script elsewhere is the wiring of the user: both stay', async () => {
    const own = { ...OLD.advisor, event: 'SessionEnd', description: 'mine' };
    await lab.seed({ local: toHooks([...OLD_HOOKS, own]) });

    await lab.update();

    expect(await localNames()).toEqual(allNew(`user ${own.hook.command}`));
    expect(await lab.has(SCRIPT.advisor)).toBe(true);
  });

  it('the project behind a link: an absolute path of the real folder is recognized', async () => {
    const own = { ...OLD.collector, hook: command(`bash ${lab.project}/${SCRIPT.collector}`) };
    await lab.seed({ local: toHooks([...NEW_HOOKS, own]) });
    const link = join(dirname(lab.project), 'link');
    await symlink(lab.project, link);

    await update({ targetDir: link });

    expect(await localNames()).toEqual(allNew());
    expect(await lab.has(SCRIPT.collector)).toBe(false);
  });
});

describe('several hooks that one replaces', () => {
  const rest = OLD_HOOKS.filter((item) => !EDITS.some((name) => item === OLD[name]));

  it('an edited one stays next to the new hook, and the user is told once', async () => {
    await lab.seed({ local: toHooks([...rest, editedHook('alpha'), OLD.beta, OLD.gamma]) });

    const result = await lab.update();

    expect(await localNames()).toEqual(allNew(editedText('alpha')));
    const kept = { label: editDescription('alpha'), reason: 'own', beside: MERGED };
    expect(reportOf(result).kept).toEqual([expect.objectContaining(kept)]);
    for (const all of [false, true]) {
      expect(lab.printed(result, all)).toContain(`${editDescription('alpha')} -> ${MERGED}`);
    }
    const repeat = await lab.update();
    expect(await localNames()).toEqual(allNew(editedText('alpha')));
    expect(lab.printed(repeat)).not.toContain(MERGED);
  });

  it('it is told as well when the edited one is in the other settings file', async () => {
    await lab.seed({
      shared: toHooks([editedHook('alpha')]),
      local: toHooks([...rest, OLD.beta, OLD.gamma]),
    });

    const { kept } = reportOf(await lab.update());

    expect(await sharedNames()).toEqual([editedText('alpha')]);
    expect(await localNames()).toEqual(allNew());
    expect(kept).toEqual([expect.objectContaining({ beside: MERGED })]);
  });

  it('when all are edited they stand for the new one, which is not added', async () => {
    const successors = LEGACY_SUCCESSORS as Record<string, string>;
    for (const name of EDITS) successors[editDescription(name)] = MERGED;
    try {
      await lab.seed({ local: toHooks([...rest, ...EDITS.map(editedHook)]) });

      await lab.update();

      const names = await localNames();
      expect(names).toEqual(expect.arrayContaining(EDITS.map(editedText)));
      expect(names).not.toContain('new merged');
    } finally {
      for (const name of EDITS) delete successors[editDescription(name)];
    }
  });

  it('a hook of the user in a group that changed does not keep the new version out', async () => {
    const own = { ...OLD.notify, hook: command('bash mine.sh') };
    await lab.seed({ local: toHooks([...OLD_HOOKS, own]) });

    const result = await lab.update();

    expect(await localNames()).toEqual(allNew('user bash mine.sh'));
    expect(reportOf(result).kept).toEqual([]);
  });
});

describe('runs that must not change the settings', () => {
  it('update of other components', async () => {
    await lab.seed();
    const before = await settingsTexts();

    await lab.update({ components: ['rules'] });

    expect(await settingsTexts()).toEqual(before);
    for (const path of Object.values(SCRIPT)) expect(await lab.has(path)).toBe(true);
  });

  it('--hooks alone does what a full update does', async () => {
    await lab.seed();

    await lab.update({ components: ['hooks'] });

    expect(await localNames()).toEqual(allNew());
    expect(await brokenScripts(lab)).toEqual([]);
  });

  for (const version of ['older', 'current'] as const) {
    it(`a dry run says what the real run does (${version} version)`, async () => {
      const own = { ...OLD.reminder, hook: command(`${call(SCRIPT.reminder)} || true`) };
      await lab.seed({
        version,
        shared: toHooks([OLD.pause, OLD.advisor, own]),
        local: toHooks([...OLD_HOOKS, editedHook('alpha')]),
      });
      const before = await settingsTexts();

      const preview = await lab.update({ dryRun: true });

      expect(await settingsTexts()).toEqual(before);
      for (const path of Object.values(SCRIPT)) expect(await lab.has(path)).toBe(true);
      expect(lab.printed(preview)).toContain('Would unregister');
      const real = await lab.update();
      expect(reportOf(preview)).toEqual(reportOf(real));
      expect(reportOf(real).unregistered).toHaveLength(RETIRED.length + 1);
      expect(preview.hookRegistration?.wouldRegister).toBe(real.hookRegistration?.registered);
      expect(preview.orphanRetirement?.wouldRemove).toEqual(real.orphanRetirement?.removed ?? []);
    });
  }

  it('a package without a usable registry takes nothing out', async () => {
    await lab.seed();
    await lab.putTemplate('retired-hooks.json', '{ broken');

    const result = await lab.update();

    expect(await localNames()).toEqual(expect.arrayContaining(namesOf(toHooks(OLD_HOOKS))));
    expect(await brokenScripts(lab)).toEqual([]);
    expect(result.warnings.join('\n')).toContain('retired-hooks.json');
  });
});

describe('what is said and recorded', () => {
  it('names every hook, for one project and for --all', async () => {
    await lab.seed();
    const result = await lab.update();

    for (const all of [false, true]) {
      const text = lab.printed(result, all);
      expect(text).toContain(`Unregistered ${RETIRED.length} hook(s)`);
      expect(text).toContain(`Stop: ${SCRIPT.collector}`);
      expect(text).toContain(`PreToolUse: ${OLD.pause.description}`);
      expect(text).toContain(`Replaced ${REPLACED.length} hook(s)`);
      expect(text).not.toContain('read the rules again');
    }
  });

  it('a run that changes only settings.json did change something', async () => {
    await lab.seed({
      version: 'current',
      shared: toHooks([OLD.pause]),
      local: toHooks(NEW_HOOKS),
    });

    const preview = await lab.update({ dryRun: true });
    const result = await lab.update();

    for (const run of [preview, result]) {
      expect(run.unchanged).not.toBe(true);
      expect(run.mergedFiles).toContain(SHARED);
      expect(run.mergedFiles).not.toContain(LOCAL);
    }
  });

  it('a declined move keeps the files; the next run asks again and settles it', async () => {
    await lab.seed();

    await lab.update({ confirmOrphanRemoval: async () => false });

    expect(await localNames()).toEqual(allNew());
    expect(await lab.has(SCRIPT.collector)).toBe(true);

    await lab.update({ confirmOrphanRemoval: async () => true });

    expect(await localNames()).toEqual(allNew());
    expect(await lab.has(SCRIPT.collector)).toBe(false);
  });
});

describe('calls that the user has to look at', () => {
  const longer = `TOKEN=secret bash ${SCRIPT.collector} | tee log`;
  const own: LabHook = { ...OLD.collector, description: 'mine', hook: command(longer) };
  const STILL = 'hook(s) still call a retired script. The script stays as long as they do:';
  const LINE = `Stop: ${SCRIPT.collector} (${LOCAL})`;

  it('every run names a hook that still calls a retired script, never its command', async () => {
    await lab.seed({ local: toHooks([...NEW_HOOKS, own]) });

    for (const options of [{ dryRun: true }, {}, {}, { components: ['rules'] as const }]) {
      const result = await lab.update({
        ...options,
        components: options.components && [...options.components],
      });
      for (const all of [false, true]) {
        const text = lab.printed(result, all);
        expect(text).toContain(`1 ${STILL}\n  - ${LINE}`);
        expect(text).not.toContain('secret');
      }
    }
    const check = await checkRetiredCalls(lab.project);
    expect(check).toMatchObject({ status: 'warn', fixable: false, details: [LINE] });
    expect((await lab.init()).hookCalls?.retired).toHaveLength(1);
    expect(await lab.has(SCRIPT.collector)).toBe(true);
  });

  it('says how often the same one is there, and nothing without one', async () => {
    const twice = { ...own, description: 'mine too' };
    await lab.seed({ version: 'current', local: toHooks([...NEW_HOOKS, own, twice]) });
    expect(lab.printed(await lab.update())).toContain(`2 ${STILL}\n  - ${LINE} x2`);

    await lab.put(LOCAL, JSON.stringify({ hooks: toHooks(NEW_HOOKS) }));
    expect(lab.printed(await lab.update())).not.toContain(STILL);
    expect(await checkRetiredCalls(lab.project)).toBeNull();
  });

  it('one that the run named as kept is not named twice, and named by every later run', async () => {
    await lab.seed();
    await lab.put(SCRIPT.collector, '#!/bin/bash\n# mine\n');

    const first = lab.printed(await lab.update());
    expect(first).toContain('Kept 1 retired hook(s)');
    expect(first).not.toContain(STILL);
    expect(lab.printed(await lab.update())).toContain(`1 ${STILL}\n  - ${LINE}`);
  });

  it('names called files that are missing, and the newest copy of each', async () => {
    const mine = [`${HOOKS_DIR}/scripts/mine.sh`, `${HOOKS_DIR}/scripts/lost.sh`];
    const calls = mine.map((path) => ({ ...SAME.audit, description: 'mine', hook: command(path) }));
    await lab.seed({ version: 'current', local: toHooks([...NEW_HOOKS, ...calls]) });
    const inBackup = 'claude/hooks/scripts/mine.sh';
    await lab.put(`.claude-backup-20261201000000/${inBackup}`, 'old');
    await lab.put(`.omcustom-backup-20261202000000/retired/${inBackup}`, 'new');

    const result = await lab.update();

    expect(lab.printed(result, true)).toContain(
      [
        '2 file(s) that your hooks call are missing. Where a backup has a copy, it is named. Copy it back or remove the hook:',
        `  - ${mine[0]} -> .omcustom-backup-20261202000000/retired/${inBackup}`,
        `  - ${mine[1]}`,
      ].join('\n')
    );
    expect(result.success).toBe(true);
    // A new installation cannot bring them back either
    expect((await lab.init()).hookCalls?.missing.map(({ path }) => path)).toEqual(mine);
  });
});

describe('a hooks.json or settings file that cannot be used as it is', () => {
  const unusable: Record<string, string | null> = {
    'is missing': null,
    'is empty': '',
    'declares nothing': '{ "hooks": {} }',
    'is not JSON': '{ broken',
  };
  for (const [name, content] of Object.entries(unusable)) {
    it(`hooks.json ${name}: hooks without a successor go, the others stay`, async () => {
      await lab.seed({ version: 'current', preserveFiles: [HOOKS_JSON] });
      if (content === null) await unlink(join(lab.project, HOOKS_JSON));
      else await lab.put(HOOKS_JSON, content);

      await lab.update();

      expect(await localNames()).toEqual(
        namesOf(toHooks([...Object.values(SAME), ...REPLACED.map((old) => OLD[old])]))
      );
      expect(await brokenScripts(lab)).toEqual([]);
    });
  }

  for (const hooks of ['null', '[]', '{ "PreToolUse": "bad" }']) {
    it(`"hooks": ${hooks} in settings.json is left alone`, async () => {
      await lab.seed({ version: 'current' });
      const odd = `{ "hooks": ${hooks} }`;
      await lab.put(SHARED, odd);

      await lab.update();

      expect(await lab.text(SHARED)).toBe(odd);
      const names = await localNames();
      expect(names).not.toContain('old pause');
      expect(names).toEqual(expect.arrayContaining(REPLACED.map((old) => `old ${old}`)));
      expect(await brokenScripts(lab)).toEqual([]);
    });
  }

  it('settings.json that leads out of the project: the outside file is not touched', async () => {
    await lab.seed({ version: 'current', local: toHooks(NEW_HOOKS) });
    const outside = join(dirname(lab.project), 'dotfiles', 'settings.json');
    await mkdir(dirname(outside));
    const text = JSON.stringify({ hooks: toHooks([OLD.pause]) });
    await Bun.write(outside, text);
    await symlink(outside, join(lab.project, SHARED));

    await lab.update();

    expect(await readFile(outside, 'utf-8')).toBe(text);
    expect(await sharedNames()).toEqual([]);
  });
});

describe('doctor', () => {
  it('names outdated hooks after a teammate updated, and --fix replaces them', async () => {
    await lab.seed({ version: 'current' });
    for (const path of Object.values(SCRIPT)) await rm(join(lab.project, path));

    const check = await lab.doctor();

    expect(check.status).toBe('warn');
    expect(check.details?.join('\n')).toContain(SCRIPT.collector);
    expect(check.details?.join('\n')).toContain(OLD.pause.description);

    expect(await lab.doctorFix()).toMatchObject({ status: 'pass' });
    expect(await localNames()).toEqual(allNew());
    expect(await brokenScripts(lab)).toEqual([]);
  });

  it('with registration off: names them, and --fix only takes out what is retired', async () => {
    await lab.seed({ version: 'current', autoRegisterHooks: false });

    expect((await lab.doctor()).status).toBe('warn');
    await lab.doctorFix();

    const names = await localNames();
    expect(names.filter((name) => name.startsWith('new'))).toEqual([]);
    expect(names).toEqual(expect.arrayContaining(REPLACED.map((old) => `old ${old}`)));
    expect(names.filter((name) => RETIRED.some((old) => name === `old ${old}`))).toEqual([]);
  });

  it('changes nothing while the config cannot be read', async () => {
    await lab.seed({ version: 'current' });
    await lab.put('.omcustomrc.json', '{ broken');
    const before = await settingsTexts();

    await lab.doctorFix();

    expect(await settingsTexts()).toEqual(before);
  });

  it('names a script that is not there, also with arguments and behind a broken link', async () => {
    const own = `${HOOKS_DIR}/mine.sh`;
    const guardedCall = `[ -f ${HOOKS_DIR}/optional.sh ] && bash ${HOOKS_DIR}/optional.sh`;
    await lab.seed({
      version: 'current',
      local: toHooks([
        ...NEW_HOOKS,
        { ...SAME.audit, description: 'mine', hook: command(call(own, ' --quick')) },
        { ...SAME.audit, description: 'mine', hook: command(guardedCall) },
      ]),
    });
    await unlink(join(lab.project, `${HOOKS_DIR}/scripts/lab-audit.sh`));
    await symlink('nowhere.sh', join(lab.project, `${HOOKS_DIR}/scripts/lab-audit.sh`));

    const check = await lab.doctor();

    expect(check).toMatchObject({ status: 'warn', fixable: false });
    const text = check.details?.join('\n') ?? '';
    expect(text).toContain(own);
    expect(text).toContain('lab-audit.sh');
    expect(text).not.toContain('optional.sh');
  });

  it('passes for the current hooks', async () => {
    await lab.seed({ version: 'current', local: toHooks(NEW_HOOKS) });

    expect(await lab.doctor()).toMatchObject({ status: 'pass' });
  });

  it('NEW and OLD share no registration, so none of the above passes by accident', () => {
    const now = namesOf(toHooks(Object.values(NEW)));
    expect(now.every((name) => name.startsWith('new'))).toBe(true);
  });
});
