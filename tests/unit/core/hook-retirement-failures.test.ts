/**
 * Retired and replaced hooks (#2143) when something is in the way or unusual: a file that cannot be
 * read or written, a link, a missing list in the package; and whether `init`, `update`, `doctor`,
 * their dry runs and their messages agree about it. The made-up release is tests/helpers/hook-lab.ts.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { chmod, lstat, readdir, readlink, rm, symlink, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { type CheckResult, checkOrphans, printCheck } from '../../../src/cli/doctor.js';
import { initCommand } from '../../../src/cli/init.js';
import { unitOf } from '../../../src/core/called-files.js';
import { loadConfig, saveConfig } from '../../../src/core/config.js';
import { findCalledScripts, findOwnHooks } from '../../../src/core/hook-group-merge.js';
import { syncHooksSettings } from '../../../src/core/hooks-settings-sync.js';
import { parseRetiredHooks, type RetiredHook } from '../../../src/core/retired-hooks.js';
import type { UpdateResult } from '../../../src/core/updater.js';
import { initI18n } from '../../../src/i18n/index.js';
import {
  allNew,
  brokenScripts,
  call,
  command,
  EDITS,
  HOOKS_DIR,
  HOOKS_JSON,
  type HookLab,
  type Hooks,
  identityOf,
  type LabHook,
  LOCAL,
  MERGED,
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
  SHARED,
  scriptBody,
  sha256,
  toHooks,
  toHooksJson,
} from '../../helpers/hook-lab.js';

// Permissions do not hold the root user back
const itAsUser = it.skipIf(process.getuid?.() === 0);

let lab: HookLab;
beforeEach(async () => {
  lab = await openHookLab();
});
afterEach(async () => {
  await initI18n('en');
  await lab.close();
});

const COMMANDS = {
  update: () => lab.update(),
  init: () => lab.init(),
  'doctor --fix': () => lab.doctorFix(),
};
const ALL = Object.keys(COMMANDS) as (keyof typeof COMMANDS)[];
const localNames = async (): Promise<string[]> => namesOf(await lab.hooks(LOCAL));
const inProject = (path: string): string => join(lab.project, path);
const modeOf = async (path: string): Promise<number> => (await lstat(inProject(path))).mode & 0o777;
/** Without the ones that have no successor: what stays where nothing may be replaced */
const PINNED = namesOf(
  toHooks([...Object.values(SAME), ...REPLACED.map((name): LabHook => OLD[name])])
);

describe('a link in the place of a retired script', () => {
  for (const [kind, target] of [
    ['that leads to a file of the project', '../../../own/collector.sh'],
    ['that leads nowhere', '../../../own/gone.sh'],
  ] as const) {
    for (const name of ALL) {
      it(`${kind}: ${name} keeps the link and the registration`, async () => {
        await lab.seed({ version: 'current' });
        await lab.put('own/collector.sh', '# mine\n');
        await unlink(inProject(SCRIPT.collector));
        await symlink(target, inProject(SCRIPT.collector));

        await COMMANDS[name]();

        expect(await localNames()).toContain('old collector');
        expect(await readlink(inProject(SCRIPT.collector))).toBe(target);
      });
    }
  }
});

describe('the retired RTK script', () => {
  const RTK = `${HOOKS_DIR}/scripts/rtk-intercept.sh`;
  const rtkHook: LabHook = { ...SAME.audit, description: 'RTK', hook: command(call(RTK)) };
  const seedRtk = async (hook: LabHook, preserveFiles: string[] = []): Promise<void> => {
    await lab.putTemplate(
      'retired-template-paths.json',
      JSON.stringify({
        description: 'lab',
        schemaVersion: 1,
        paths: [...Object.values(SCRIPT), RTK].map((path) => ({
          path,
          sha256: [sha256(scriptBody(path))],
        })),
      })
    );
    const local = toHooks([...NEW_HOOKS, hook]);
    await lab.seed({ version: 'current', local, preserveFiles });
    await lab.put(RTK, '# mine\n');
  };

  for (const name of ALL) {
    it(`${name} takes the hook out, though the script was edited and is preserved`, async () => {
      await seedRtk(rtkHook, [RTK]);

      await COMMANDS[name]();

      expect(await localNames()).toEqual(allNew());
    });
  }

  const longer = { ...rtkHook, hook: command(`${call(RTK)} || true`) };
  const NAMING: [string, () => Promise<void>][] = [
    ['a longer command', () => seedRtk(longer)],
    [
      'the status line',
      async () => {
        await seedRtk(rtkHook);
        const settings = JSON.parse(await lab.text(LOCAL)) as Record<string, unknown>;
        settings.statusLine = { type: 'command', command: call(RTK) };
        await lab.put(LOCAL, JSON.stringify(settings));
      },
    ],
  ];
  for (const [state, seed] of NAMING) {
    for (const name of ['update', 'init'] as const) {
      it(`${name} keeps the script while ${state} names it, and says so`, async () => {
        await seed();

        const { warnings } = await COMMANDS[name]();

        expect(await lab.text(RTK)).toBe('# mine\n');
        expect(warnings.some((text) => text.includes(RTK) && text.includes(LOCAL))).toBe(true);
        expect(await brokenScripts(lab)).toEqual([]);
      });
    }
  }

  for (const [state, mode, content] of [
    ['is not JSON', 0o644, `{ "hooks": "${RTK}", broken`],
    ['cannot be read', 0o000, undefined],
    ['cannot be written', 0o444, undefined],
  ] as const) {
    for (const components of [undefined, ['rules' as const]]) {
      const run = components ? 'update --rules' : 'update';
      itAsUser(`${run} keeps the script when a settings file ${state}`, async () => {
        await seedRtk(rtkHook);
        if (content !== undefined) await lab.put(LOCAL, content);
        await chmod(inProject(LOCAL), mode);

        const { warnings } = await lab.update(components ? { components } : {});

        expect(await lab.has(RTK)).toBe(true);
        const reason = mode === 0 ? `${LOCAL} cannot be read or listed` : `still named in ${LOCAL}`;
        expect(warnings.join('\n')).toContain(`${RTK}: ${reason}`);
      });
    }
  }

  it('a dry run says the same as the run without the list of retired hooks, too', async () => {
    await seedRtk(rtkHook);
    await lab.put(LOCAL, JSON.stringify({ hooks: toHooks([rtkHook, OLD.collector]) }));
    await rm(join(lab.release, 'templates', 'retired-hooks.json'));

    const planned = reportOf(await lab.update({ dryRun: true }));

    expect(planned).toMatchObject({ unregistered: [{ label: RTK }], replaced: [], kept: [] });
    expect(reportOf(await lab.update())).toEqual(planned);
    // Like every other script while the list is missing
    expect(await lab.has(RTK)).toBe(true);
  });

  it('init puts it back when the package has no list of retired hooks', async () => {
    await seedRtk(rtkHook);
    await rm(join(lab.release, 'templates', 'retired-hooks.json'));

    await lab.init();

    expect(await localNames()).toHaveLength(allNew().length + 1);
    expect(await brokenScripts(lab)).toEqual([]);
  });

  it('update keeps it for a hook that this very run registers, and the dry run knows', async () => {
    const text = 'cd .claude/hooks/scripts && bash rtk-intercept.sh';
    await seedRtk(rtkHook, [HOOKS_JSON]);
    const { hooks } = toHooksJson(NEW_HOOKS);
    hooks.Stop?.push({ matcher: '*', description: 'mine', hooks: [command(text)] });
    await lab.put(HOOKS_JSON, JSON.stringify({ hooks }));

    const planned = await lab.update({ dryRun: true });
    await lab.update();

    expect(await localNames()).toEqual(allNew(`user ${text}`));
    expect(await lab.has(RTK)).toBe(true);
    expect(planned.rtkRetirement?.wouldRemove).toEqual([]);
  });

  it('a dry run reports the hooks that the run reports', async () => {
    await seedRtk(rtkHook);

    const planned = reportOf(await lab.update({ dryRun: true }));

    expect(planned.unregistered).toEqual([{ file: 'local', event: 'Stop', label: RTK }]);
    expect(reportOf(await lab.update())).toEqual(planned);
  });
});

it('a script stays while a command holds its path in a variable', async () => {
  const own = { ...SAME.audit, hook: command(`p=${inProject(SCRIPT.collector)} && bash "$p"`) };
  await lab.seed({ version: 'current', local: toHooks([...OLD_HOOKS, own]) });

  await lab.update();

  expect(await lab.has(SCRIPT.collector)).toBe(true);
});

describe('settings.local.json is a link to settings.json', () => {
  for (const name of ['update', 'doctor --fix'] as const) {
    it(`${name} replaces a hook once, and the next run changes nothing`, async () => {
      await lab.seed({ version: 'current', local: null, shared: toHooks(OLD_HOOKS) });
      await symlink('settings.json', inProject(LOCAL));

      await COMMANDS[name]();

      expect(await localNames()).toEqual(allNew());
      const text = await lab.text(SHARED);
      await COMMANDS[name]();
      expect(await lab.text(SHARED)).toBe(text);
    });
  }

  it('sync:hooks writes nothing: the generated file has no hooks of the user', async () => {
    await lab.seed({ version: 'current', local: null, shared: toHooks(NEW_HOOKS) });
    await symlink('settings.json', inProject(LOCAL));
    await lab.put(`templates/${HOOKS_JSON}`, await lab.text(HOOKS_JSON));
    await lab.put(`templates/${SHARED}`, '{}\n');

    for (const local of [true, false]) {
      await expect(syncHooksSettings({ rootDir: lab.project, local })).rejects.toThrow(
        `${LOCAL} and ${SHARED} are one file`
      );
    }

    expect(await lab.text(`templates/${SHARED}`)).toBe('{}\n');
    expect(await localNames()).toEqual(allNew());
  });
});

describe('the script of a new hook is not there', () => {
  const script = `${HOOKS_DIR}/scripts/lab-edit-checks.sh`;
  const STATES: Record<string, readonly LabHook[]> = {
    'the old hook goes on': [...NEW_HOOKS.filter((item) => item !== NEW.merged), OLD.alpha],
    'the new hook is not added': NEW_HOOKS.filter((item) => item !== NEW.merged),
  };
  for (const [state, hooks] of Object.entries(STATES)) {
    for (const name of ['update', 'doctor --fix'] as const) {
      it(`${name}: ${state}, and the script is named`, async () => {
        const local = toHooks(hooks);
        await lab.seed({ version: 'current', local, preserveFiles: [script] });
        await unlink(inProject(script));

        const planned = await lab.update({ dryRun: true });
        const result = await COMMANDS[name]();

        expect(await localNames()).toEqual(namesOf(local));
        expect(reportOf(planned).replaced).toEqual([]);
        const said = 'warnings' in result ? result.warnings : (result.details ?? []);
        expect(said.join('\n')).toContain(script);
      });
    }
  }

  // Whether hooks.json itself is copied has no say in it
  for (const [kind, preserveFiles] of [
    ['replaced', []],
    ['preserved and new', [HOOKS_JSON]],
  ] as const) {
    it(`a dry run counts the scripts that the update brings: hooks.json ${kind}`, async () => {
      await lab.seed({ preserveFiles: [...preserveFiles] });
      await lab.put(HOOKS_JSON, JSON.stringify(toHooksJson(NEW_HOOKS)));
      await unlink(inProject(script));

      const planned = await lab.update({ dryRun: true });
      const result = await lab.update();

      expect(reportOf(result)).toEqual(reportOf(planned));
      expect(planned.warnings.join('\n')).not.toContain('is not there');
      expect(await localNames()).toEqual(allNew());
    });
  }
});

it('a preserved hooks.json with a hook in the old and the new version registers the new one', async () => {
  await lab.seed({ version: 'current', preserveFiles: [HOOKS_JSON] });
  await lab.put(HOOKS_JSON, JSON.stringify(toHooksJson([...NEW_HOOKS, OLD.notify])));

  await lab.update();

  expect(await localNames()).toEqual(allNew());
  const { hookRegistration, ...second } = await lab.update();
  expect(hookRegistration?.registered).toBe(0);
  expect(reportOf(second as UpdateResult).replaced).toEqual([]);
});

it('a settings file that is not JSON is a problem, also when hooks.json declares nothing', async () => {
  const shared = toHooks([OLD.pause]);
  await lab.seed({ version: 'current', shared });
  await lab.put(HOOKS_JSON, '{ "hooks": {} }');
  await lab.put(`templates/${HOOKS_JSON}`, '{ "hooks": {} }');
  await lab.put(`templates/${SHARED}`, '{}\n');
  await lab.put(LOCAL, '{ broken');

  expect(await lab.doctor()).toMatchObject({ status: 'fail' });
  await expect(syncHooksSettings({ rootDir: lab.project, local: true })).rejects.toThrow(LOCAL);
  expect(await lab.hooks(SHARED)).toEqual(shared);
});

describe('a package without the list of retired files', () => {
  for (const name of ALL) {
    it(`${name}: a hook and the script it calls stay, edited or not`, async () => {
      await lab.seed({ version: 'current' });
      await lab.put(SCRIPT.collector, '# mine\n');
      await rm(join(lab.release, 'templates', 'retired-template-paths.json'));

      await COMMANDS[name]();

      expect(await localNames()).toEqual(namesOf(toHooks(OLD_HOOKS)));
      expect(await brokenScripts(lab)).toEqual([]);
      expect(await lab.text(SCRIPT.collector)).toBe('# mine\n');
    });
  }
});

describe('a settings.json that cannot be read', () => {
  itAsUser('init stops before the first change, every time', async () => {
    await lab.seed({ shared: toHooks([OLD.collector]) });
    await chmod(inProject(SHARED), 0o000);

    const entries = await readdir(lab.project);

    for (const _run of [1, 2]) {
      const { success, error } = await lab.init();
      expect(success).toBe(false);
      expect(error).toStartWith('init stopped. Nothing was changed. ');
      expect(error).toContain(SHARED);
      expect(await localNames()).toEqual(namesOf(toHooks(OLD_HOOKS)));
      for (const path of Object.values(SCRIPT)) expect(await lab.has(path)).toBe(true);
      expect(await modeOf(SHARED)).toBe(0o000);
      expect(await readdir(lab.project)).toEqual(entries);
    }
  });
});

describe('a settings file that cannot be written', () => {
  const [alpha, beta] = [toHooks([OLD.alpha]), toHooks([OLD.beta])];

  for (const name of ['update', 'doctor --fix'] as const) {
    itAsUser(`${name}: no check gets lost when settings.json should get the new hook`, async () => {
      await lab.seed({ version: 'current', shared: alpha, local: beta });
      await chmod(inProject(SHARED), 0o444);

      await COMMANDS[name]();

      expect(namesOf(await lab.hooks(SHARED))).toEqual(['old alpha']);
      expect(await localNames()).toEqual(['old beta']);

      await chmod(inProject(SHARED), 0o644);
      await COMMANDS[name]();
      const names = [...namesOf(await lab.hooks(SHARED)), ...(await localNames())].sort();
      expect(names).toEqual(allNew());
    });
  }

  for (const path of [SHARED, LOCAL]) {
    itAsUser(`${path}: the report says only what is true of the files afterwards`, async () => {
      const own = { ...OLD.alpha, hook: command('bash mine.sh') };
      await lab.seed({
        version: 'current',
        shared: toHooks([OLD.pause, own]),
        local: toHooks([...OLD_HOOKS]),
      });
      await chmod(inProject(path), 0o444);

      const report = reportOf(await lab.update());

      const registered = [...namesOf(await lab.hooks(SHARED)), ...(await localNames())];
      const changed = path === SHARED ? [] : ['old pause'];
      expect(report.unregistered.map(({ label }) => label)).toEqual(
        changed.map(() => OLD.pause.description)
      );
      expect(report.replaced).toEqual([]);
      expect(registered).not.toContain('new merged');
      expect(report.kept.filter(({ beside }) => beside !== undefined)).toEqual([]);
    });
  }

  for (const dryRun of [false, true]) {
    itAsUser(
      `registration is off${dryRun ? ', dry run' : ''}: it is a failure as well`,
      async () => {
        await lab.seed({ version: 'current', autoRegisterHooks: false });
        await chmod(inProject(LOCAL), 0o444);

        const result = await lab.update({ dryRun });

        const failures = dryRun ? result.wouldFail : result.failedRepairs;
        expect(failures).toHaveLength(1);
        expect(failures?.[0]).toContain(LOCAL);
        expect(failures?.[0]).not.toContain('Missing hooks');
        expect(result.unchanged).not.toBe(true);
      }
    );
  }

  it('a list that cannot be read is a failure with registration off, too', async () => {
    await lab.seed({ version: 'current', autoRegisterHooks: false });
    await lab.putTemplate('retired-hooks.json', '{ broken');

    const { failedRepairs = [], unchanged } = await lab.update();

    expect(failedRepairs).toHaveLength(1);
    expect(failedRepairs[0]).toContain('retired-hooks.json');
    expect(failedRepairs[0]).not.toContain('settings.local.json');
    expect(unchanged).not.toBe(true);
  });
});

describe('doctor --fix does not hide what is left', () => {
  const missing = `${HOOKS_DIR}/mine.sh`;
  const own: LabHook = { ...SAME.audit, description: 'mine', hook: command(call(missing)) };

  it('a missing script is still named after the outdated hook next to it went', async () => {
    await lab.seed({ version: 'current', local: toHooks([...NEW_HOOKS, OLD.pause, own]) });

    expect(await lab.doctorFix()).toMatchObject({
      status: 'warn',
      details: [`the script is missing: ${missing}`],
    });
    expect(await localNames()).not.toContain('old pause');
  });

  itAsUser('a file that could not be written makes the check fail', async () => {
    const shared = toHooks([OLD.pause]);
    await lab.seed({ version: 'current', shared, local: toHooks([...NEW_HOOKS]) });
    await chmod(inProject(SHARED), 0o444);

    const check = await lab.doctorFix();

    expect(check).toMatchObject({ status: 'fail' });
    expect(check.message).toContain(SHARED);
  });
});

describe('what doctor says about a leftover script is what update does', () => {
  const longer = { ...SAME.audit, hook: command(`${call(SCRIPT.reminder)} || true`) };
  // What the line of a script has to say that does not go to the backup
  const STILL_RUN = `still named in ${LOCAL}`;
  const STATES: [string, () => Promise<void>, Partial<Record<keyof typeof SCRIPT, string>>][] = [
    ['an older version', () => lab.seed(), {}],
    ['the current version', () => lab.seed({ version: 'current' }), {}],
    [
      'a preserved hooks.json',
      () => lab.seed({ preserveFiles: [HOOKS_JSON], oldHooksJson: true }),
      { advisor: STILL_RUN },
    ],
    [
      'a hooks.json that the customizations name',
      async () => {
        await lab.seed({ oldHooksJson: true });
        await lab.put(
          '.omcustom-customizations.json',
          JSON.stringify({ preserveFiles: [HOOKS_JSON] })
        );
      },
      { advisor: STILL_RUN },
    ],
    ['registration off', () => lab.seed({ autoRegisterHooks: false }), { advisor: STILL_RUN }],
    [
      'a preserved script',
      () => lab.seed({ preserveFiles: [SCRIPT.collector] }),
      // Only counted: the user decided it
      { collector: '' },
    ],
    [
      'a longer command',
      () => lab.seed({ local: toHooks([...OLD_HOOKS, longer]) }),
      { reminder: STILL_RUN },
    ],
    [
      'an edited script',
      async () => {
        await lab.seed();
        await lab.put(SCRIPT.advisor, '# mine\n');
      },
      { advisor: 'yours and stay' },
    ],
  ];
  for (const [state, seed, staying] of STATES) {
    it(state, async () => {
      await seed();

      const details = (await checkOrphans(lab.project))?.details ?? [];
      await lab.update();

      for (const [name, path] of Object.entries(SCRIPT)) {
        const line = details.find((text) => text.includes(path));
        const reason = staying[name as keyof typeof SCRIPT];
        if (reason === '') expect(line).toBeUndefined();
        else expect(line).toContain(reason ?? "'omcustom update' removes it");
        expect(await lab.has(path)).toBe(reason !== undefined);
      }
    });
  }
});

describe('the names in the report', () => {
  const withoutDescriptions = (hooks: Hooks): Hooks => {
    for (const group of Object.values(hooks).flat()) delete group.description;
    return hooks;
  };

  it('a hook in a group without a description has the one it was shipped with', async () => {
    const shared = toHooks([OLD.prompt]);
    for (const group of shared.PostCompact ?? []) group.description = ' ';
    await lab.seed({ local: withoutDescriptions(toHooks(OLD_HOOKS)), shared });

    const result = await lab.update();
    const { unregistered, replaced } = reportOf(result);

    const labels = [...unregistered, ...replaced].map(({ label }) => label);
    expect(labels).toContain(OLD.pause.description);
    for (const name of EDITS) expect(labels).toContain(OLD[name].description);
    expect(labels.filter((label) => label === OLD.prompt.description)).toHaveLength(2);
    expect(labels.join('\n')).not.toContain('without a description');
  });

  it('the number above a list is the number of lines below it', async () => {
    await lab.seed({ shared: toHooks(OLD_HOOKS) });

    const lines = lab.printed(await lab.update()).split('\n');

    const headers = lines.flatMap((line, index) => {
      const count = /(?:Unregistered|Replaced) (\d+) hook/.exec(line)?.[1];
      return count === undefined ? [] : [{ count: Number(count), index }];
    });
    expect(headers).toHaveLength(2);
    for (const { count, index } of headers) {
      const rest = lines.slice(index + 1);
      const end = rest.findIndex((line) => !line.startsWith('  - '));
      expect(end === -1 ? rest.length : end).toBe(count);
    }
  });

  // Groups that share a description: in two events, and in one event with and without a successor
  it('a hook of the user is judged by the event and the description of its group', () => {
    const own = (event: string, description: string): LabHook => ({
      event,
      matcher: 'Edit',
      description,
      hook: command('bash mine.sh'),
    });
    const generated = toHooks([NEW.merged, { ...SAME.audit, description: 'twice' }]);
    const settings = {
      shared: undefined,
      local: toHooks([NEW.merged, own('PreToolUse', 'twice'), own('PostToolUse', 'mixed')]),
    };
    const entry = { event: 'PostToolUse', description: 'mixed' };
    const hooks = new Map<string, RetiredHook>([
      ['1', { event: 'PreToolUse', description: 'twice' }],
      ['2', { ...entry, replacedBy: identityOf(NEW.merged) }],
      ['3', entry],
    ]);
    const nothing = { scripts: [], keptScripts: new Set<string>(), goneScripts: [] };

    const kept = findOwnHooks(settings, generated, { hooks, ...nothing, projectDirs: [] });

    expect(kept).toEqual([
      { file: 'local', event: 'PostToolUse', label: 'mixed', reason: 'own', beside: MERGED },
      { file: 'local', event: 'PreToolUse', label: 'twice', reason: 'own' },
    ]);
  });
});

describe('every command names what it did to the hooks', () => {
  const own = { ...OLD.alpha, hook: command('bash mine.sh') };
  const LINES = {
    en: ['Unregistered 8 hook(s)', 'Replaced 6 hook(s)', 'Kept 1 hook(s) of yours'],
    ko: ['훅 8개', '훅 6개', '훅 1개'],
  };
  const RUNS = {
    update: async () => {
      lab.printed(await lab.update());
    },
    init: async () => {
      const cwd = spyOn(process, 'cwd').mockReturnValue(lab.project);
      try {
        await initCommand({ yes: true, lang: 'en' });
      } finally {
        cwd.mockRestore();
      }
    },
    'doctor --fix': () => lab.doctorFix(),
  };
  for (const language of ['en', 'ko'] as const) {
    for (const [name, run] of Object.entries(RUNS)) {
      it(`${name}, ${language}`, async () => {
        await lab.seed({ version: 'current', local: toHooks([...OLD_HOOKS, own]) });
        await initI18n(language);

        const text = await lab.output(run);

        for (const line of LINES[language]) expect(text).toContain(line);
        for (const label of [OLD.pause.description, SCRIPT.collector, SCRIPT.advisor]) {
          expect(text).toContain(label);
        }
        expect(text).toContain(`${OLD.alpha.description} -> ${MERGED}`);
      });
    }
  }
});

describe('what doctor prints', () => {
  const missing = `${HOOKS_DIR}/mine.sh`;
  const own: LabHook = { ...SAME.audit, description: 'mine', hook: command(call(missing)) };
  const printedBy = (check: CheckResult) => lab.output(async () => printCheck(check));

  it('names missing scripts and outdated hooks before the hooks to register, and all of them', async () => {
    const old = Object.values(OLD);
    await lab.seed({ version: 'current', local: toHooks([...old, own]) });

    const lines = (await printedBy(await lab.doctor())).split('\n').slice(1);

    expect(lines[0]).toContain(missing);
    expect(lines.filter((line) => line.includes('outdated:'))).toHaveLength(old.length);
    expect(lines.at(-1)).toMatch(/\.\.\. and \d+ more/);
  });

  for (const [state, broken] of [
    ['settings.json', SHARED],
    ['hooks.json', HOOKS_JSON],
  ] as const) {
    it(`says what it knows when ${state} is broken, and --fix does what update does`, async () => {
      await lab.seed({ version: 'current', local: toHooks([...OLD_HOOKS, own]) });
      await lab.put(broken, '{ broken');

      const check = await lab.doctor();

      expect(check).toMatchObject({ status: 'fail', fixable: true });
      const text = await printedBy(check);
      for (const name of [missing, SCRIPT.collector, OLD.pause.description]) {
        expect(text).toContain(name);
      }
      expect(text).not.toContain(SCRIPT.advisor);
      expect(await lab.doctorFix()).toMatchObject({ status: 'fail' });
      expect(await localNames()).toEqual([...PINNED, `user ${own.hook.command}`].sort());
    });
  }
});

it('hooks as they are shipped are not the user’s, whatever hooks.json the project keeps', async () => {
  for (const text of ['', '{ "hooks": {} }', '{ broken']) {
    const local = toHooks(NEW_HOOKS);
    await lab.seed({ version: 'current', preserveFiles: [HOOKS_JSON], local });
    await lab.put(HOOKS_JSON, text);

    expect(reportOf(await lab.update()).kept).toEqual([]);
  }
});

describe('an event that loses its last hook', () => {
  // The new release has nothing for PostCompact and SessionStart
  const own = { ...OLD.prompt, description: 'mine', hook: command('bash mine.sh') };
  const RUNS = {
    ...COMMANDS,
    'sync:hooks --local': async () => {
      const settings = JSON.stringify({ hooks: toHooks(NEW_HOOKS) });
      await lab.put(SHARED, settings);
      await lab.put(`templates/${HOOKS_JSON}`, await lab.text(HOOKS_JSON));
      await lab.put(`templates/${SHARED}`, settings);
      await syncHooksSettings({ rootDir: lab.project, local: true });
    },
  };
  for (const [name, run] of Object.entries(RUNS)) {
    it(`${name} leaves neither an empty event nor an empty group`, async () => {
      await lab.seed({ version: 'current', local: toHooks([...OLD_HOOKS, own]) });

      await run();

      const hooks = await lab.hooks(LOCAL);
      expect(hooks.SessionStart).toBeUndefined();
      expect(hooks.PostCompact).toEqual(toHooks([own]).PostCompact);
      for (const groups of Object.values(hooks)) {
        expect(groups.length).toBeGreaterThan(0);
        for (const group of groups) expect(group.hooks.length).toBeGreaterThan(0);
      }
      expect(await lab.doctor()).toMatchObject({ status: 'pass' });
    });
  }
});

describe('messages', () => {
  it('a hooks.json entry that cannot be converted is named by update', async () => {
    const odd: LabHook = { ...SAME.audit, event: 'PreToolUse', hook: command('echo mine') };
    await lab.seed({ version: 'current', preserveFiles: [HOOKS_JSON] });
    const { hooks } = toHooksJson(NEW_HOOKS);
    hooks.PreToolUse?.push({ matcher: '&& (', hooks: [odd.hook] });
    await lab.put(HOOKS_JSON, JSON.stringify({ hooks }));

    const { warnings } = await lab.update();

    expect(warnings.join('\n')).toContain('could not be auto-converted');
  });

  it('init stops when the list of the package cannot be read, and names it', async () => {
    await lab.seed();
    await lab.putTemplate('retired-hooks.json', '{ broken');

    const { error } = await lab.init();

    expect(error).toContain('The oh-my-customcode package is damaged');
    expect(error).toContain('retired-hooks.json');
    for (const path of Object.values(SCRIPT)) expect(await lab.has(path)).toBe(true);
  });

  it('doctor sends to --fix or to the settings file, whichever helps', async () => {
    const own = { ...SAME.audit, hook: command(call(`${HOOKS_DIR}/mine.sh`)) };
    await lab.seed({ version: 'current', local: toHooks([...NEW_HOOKS, own]) });
    const missing = await lab.doctor();
    expect(missing.message).not.toContain("Run 'omcustom update'");
    expect(missing.message).toContain('settings');

    await lab.seed({ version: 'current', local: toHooks([...NEW_HOOKS, OLD.pause]) });
    expect((await lab.doctor()).message).toContain("'omcustom doctor --fix'");
  });
});

describe('checks of what is read', () => {
  it('a called path that leaves the hooks folder is not looked up', () => {
    const calls = ['/../../../outside.sh', '/scripts/../../x.sh', '/scripts/a..b.sh'];
    const local = toHooks(
      calls.map((p) => ({ ...SAME.audit, hook: command(call(HOOKS_DIR + p)) }))
    );
    expect(findCalledScripts({ shared: undefined, local }, [])).toEqual([
      `${HOOKS_DIR}/scripts/a..b.sh`,
    ]);
  });

  it('an entry with an empty event or a successor that is not a text is refused', () => {
    const hashes = [sha256('a')];
    const parse = (entry: object) => () => parseRetiredHooks({ schemaVersion: 1, hooks: [entry] });
    expect(parse({ event: '', hashes })).toThrow('hooks[0]');
    expect(parse({ event: 'Stop', replacedBy: hashes, hashes })).toThrow('hooks[0]');
    expect(parse({ event: 'Stop', replacedBy: hashes[0], hashes })).not.toThrow();
  });
});

describe('a dry run foretells the run', () => {
  const comparable = (result: UpdateResult) => {
    const { unregistered, replaced, kept } = reportOf(result);
    return { unregistered, replaced, kept };
  };

  it('with a hooks.json that is the user’s own component, though everything is overwritten', async () => {
    await lab.seed({ oldHooksJson: true });
    const config = await loadConfig(lab.project);
    config.customComponents = [{ type: 'hook', name: 'mine', path: HOOKS_JSON, managed: false }];
    await saveConfig(lab.project, config);
    const options = { forceOverwriteAll: true };

    const planned = comparable(await lab.update({ ...options, dryRun: true }));

    expect(comparable(await lab.update(options))).toEqual(planned);
  });

  itAsUser('when the hooks folder cannot be written', async () => {
    await lab.seed({ oldHooksJson: true });
    await chmod(inProject(HOOKS_DIR), 0o555);
    await chmod(inProject(HOOKS_JSON), 0o444);

    const preview = await lab.update({ dryRun: true });
    expect(preview.wouldFailComponents).toEqual(['hooks']);
    const planned = comparable(preview);

    expect(comparable(await lab.update())).toEqual(planned);
  });
});

describe('files of the user that the settings name, at init', () => {
  const FILES: [kind: string, path: string, args: string][] = [
    ['a script with arguments', `${HOOKS_DIR}/scripts/mine.sh`, ' --mine'],
    ['a script in a folder of its own', `${HOOKS_DIR}/hud/mine.py`, ''],
    ['a script outside the hooks folder', '.claude/mine/run.sh', ''],
    ['a script of an own skill', '.claude/skills/mine/scripts/run.sh', ' || echo SKILL.md'],
  ];
  for (const [kind, path, args] of FILES) {
    it(`${kind} is put back, with its mode, and named`, async () => {
      const own = { ...SAME.audit, description: 'mine', hook: command(call(path, args)) };
      await lab.seed({ version: 'current', local: toHooks([...NEW_HOOKS, own]) });
      await lab.put(path, '# mine\n');
      await chmod(inProject(path), 0o755);
      await lab.put('.claude/skills/mine/SKILL.md', '# mine\n');

      const { warnings } = await lab.init();

      expect(await lab.text(path)).toBe('# mine\n');
      expect(await modeOf(path)).toBe(0o755);
      const unit = unitOf(path);
      expect(warnings.some((text) => text.includes(`does not ship of ${unit}. `))).toBe(true);
      // A skill comes back as a whole; what nothing names stays in the backup
      expect(await lab.has('.claude/skills/mine/SKILL.md')).toBe(unit !== path);
    });
  }
});
