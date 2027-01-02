/**
 * The six states in which a user could lose something when omcustom retires or replaces hooks (#2143):
 * an edited script, hooks that only look like omcustom's, a script that is still named, the user's
 * hooks in omcustom's groups at `init`, settings files that cannot be used, and settings that a team
 * shares. See tests/helpers/hook-lab.ts for the made-up release.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmod, stat, symlink, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import {
  allNew,
  brokenScripts,
  call,
  command,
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
  PAUSE_BODY,
  REPLACED,
  reportOf,
  SAME,
  SCRIPT,
  SHARED,
  scriptBody,
  toHooks,
} from '../../helpers/hook-lab.js';

// Permissions do not hold the root user back
const itAsUser = it.skipIf(process.getuid?.() === 0);
const VERSIONS = ['older', 'current'] as const;

let lab: HookLab;
beforeEach(async () => {
  lab = await openHookLab();
});
afterEach(async () => {
  await lab.close();
});

const localNames = async (): Promise<string[]> => namesOf(await lab.hooks(LOCAL));
const sharedNames = async (): Promise<string[]> => namesOf(await lab.hooks(SHARED));

describe('1. a retired script that the user edited', () => {
  const edited = `${scriptBody(SCRIPT.collector)}# mine\n`;
  const commands: Record<string, () => Promise<unknown>> = {
    'update that copies files': () => lab.update(),
    'update with nothing to copy': () => lab.update(),
    init: () => lab.init(),
    'init without a backup': () => lab.init({ backup: false, force: true }),
    'doctor --fix': () => lab.doctorFix(),
  };
  for (const [name, runCommand] of Object.entries(commands)) {
    it(`keeps the file and its registration: ${name}`, async () => {
      await lab.seed({ version: name.includes('nothing') ? 'current' : 'older' });
      if (name.startsWith('doctor')) await lab.seed({ version: 'current' });
      await lab.put(SCRIPT.collector, edited);

      await runCommand();

      expect(await lab.text(SCRIPT.collector)).toBe(edited);
      expect(await localNames()).toEqual(allNew('old collector'));
      expect(await brokenScripts(lab)).toEqual([]);
    });
  }

  it('is named by the update that changed the other hooks, and by no later one', async () => {
    await lab.seed();
    await lab.put(SCRIPT.collector, edited);

    const result = await lab.update();

    expect(reportOf(result).kept).toEqual([
      expect.objectContaining({ label: SCRIPT.collector, reason: 'edited-script' }),
    ]);
    expect(lab.printed(result)).toContain('Kept 1 retired hook(s)');
    expect(lab.printed(await lab.update())).not.toContain('Kept 1 retired hook(s)');
  });

  it('counts a link in its place as edited, without looking at what it leads to', async () => {
    await lab.seed({ version: 'current' });
    await lab.put('own/collector.sh', scriptBody(SCRIPT.collector));
    await unlink(join(lab.project, SCRIPT.collector));
    await symlink('../../../own/collector.sh', join(lab.project, SCRIPT.collector));

    await lab.update();

    expect(await localNames()).toEqual(allNew('old collector'));
    expect(await brokenScripts(lab)).toEqual([]);
  });

  it('keeps one that the preserve settings name, though it is not edited', async () => {
    await lab.seed({ preserveFiles: [SCRIPT.collector] });

    await lab.update();

    expect(await lab.has(SCRIPT.collector)).toBe(true);
    expect(await localNames()).toEqual(allNew('old collector'));
  });

  it('makes one exception: the cost cap is unregistered, and the edited file stays', async () => {
    await lab.seed();
    await lab.put(SCRIPT.costCap, edited);

    await lab.update();

    expect(await lab.text(SCRIPT.costCap)).toBe(edited);
    expect(await localNames()).toEqual(allNew());
  });
});

describe('2. hooks of the user that look like omcustom hooks', () => {
  const home = '~/.claude/hooks/scripts/lab-collector.sh';
  const own: LabHook[] = [
    // The script of the same name in the home directory
    { ...OLD.collector, hook: command(home) },
    { ...OLD.collector, hook: command(`bash /opt/other/${SCRIPT.collector}`) },
    // The text of the old hook as its upstream project has it: no release wrote it without a guard
    { ...OLD.pause, hook: command(PAUSE_BODY) },
    // One byte, one key, the matcher, the condition
    { ...OLD.prompt, hook: { ...OLD.prompt.hook, prompt: `${OLD.prompt.hook.prompt} ` } },
    { ...OLD.alpha, hook: { ...OLD.alpha.hook, timeout: 30 } },
    { ...OLD.gamma, hook: { ...OLD.gamma.hook, continueOnBlock: false } },
    { ...OLD.notify, matcher: 'permission_prompt' },
    {
      ...OLD.beta,
      hook: { ...OLD.beta.hook, command: String(OLD.beta.hook.command).replace('(beta)', '(b)') },
    },
  ];

  for (const commandName of ['update', 'init', 'doctorFix'] as const) {
    it(`leaves all of them alone, in both files: ${commandName}`, async () => {
      const described = own.map((item) => ({ ...item, description: 'mine' }));
      await lab.seed({
        version: 'current',
        shared: toHooks(described),
        local: toHooks([...OLD_HOOKS, ...described]),
      });
      const before = await lab.hooks(SHARED);

      await lab[commandName]();

      expect(await lab.hooks(SHARED)).toEqual(before);
      const texts = own.map(({ hook }) => `user ${hook.command ?? hook.prompt}`);
      expect(await localNames()).toEqual(allNew(...texts));
      // Its name is in the settings, whatever path is before it
      expect(await lab.has(SCRIPT.collector)).toBe(true);
    });
  }
});

it('a script whose name only starts or ends like a retired one does not keep that one', async () => {
  const similar = [`${SCRIPT.collector}.local`, SCRIPT.collector.replace('lab-', 'my-lab-')];
  const own = similar.map((path): LabHook => ({ ...OLD.collector, hook: command(call(path)) }));
  await lab.seed({ version: 'current', local: toHooks([...OLD_HOOKS, ...own]) });

  await lab.update();

  expect(await localNames()).toEqual(allNew(...own.map(({ hook }) => `user ${hook.command}`)));
  expect(await lab.has(SCRIPT.collector)).toBe(false);
});

describe('3. a script that a settings file still names', () => {
  for (const version of VERSIONS) {
    describe(`update of a project at the ${version} version`, () => {
      it('stays while a longer command of the user runs it', async () => {
        const own = `SECRET=1 ${call(SCRIPT.collector)} && echo ok`;
        await lab.seed({
          version,
          local: toHooks([...OLD_HOOKS, { ...OLD.collector, hook: command(own) }]),
        });

        for (const _run of [1, 2]) {
          const result = await lab.update();

          expect(await localNames()).toEqual(allNew(`user ${own}`));
          expect(await lab.text(SCRIPT.collector)).toBe(scriptBody(SCRIPT.collector));
          expect(await brokenScripts(lab)).toEqual([]);
          expect(reportOf(result).inUse).toEqual({ [SCRIPT.collector]: [LOCAL] });
          expect(lab.printed(result)).not.toContain('SECRET');
          expect(lab.printed(result, true)).toContain(SCRIPT.collector);
        }
      });

      it('stays when something else than a hook names it', async () => {
        await lab.seed({ version });
        const settings = JSON.parse(await lab.text(LOCAL)) as Record<string, unknown>;
        settings.statusLine = { type: 'command', command: call(SCRIPT.reminder) };
        await lab.put(LOCAL, JSON.stringify(settings));

        await lab.update();

        expect(await lab.has(SCRIPT.reminder)).toBe(true);
        expect(await localNames()).toEqual(allNew());
      });

      it('stays with its hook when automatic registration is off, and nothing is added', async () => {
        await lab.seed({ version, autoRegisterHooks: false });

        for (const _run of [1, 2]) {
          await lab.update();

          expect(await localNames()).toEqual(
            namesOf(toHooks([...Object.values(SAME), ...REPLACED.map((name) => OLD[name])]))
          );
          expect(await lab.has(SCRIPT.advisor)).toBe(true);
          expect(await lab.has(SCRIPT.collector)).toBe(false);
          expect(await brokenScripts(lab)).toEqual([]);
        }
      });

      it('stays with its hook when the preserved hooks.json declares the old one', async () => {
        await lab.seed({ version, preserveFiles: [HOOKS_JSON], oldHooksJson: true });
        const declared = await lab.text(HOOKS_JSON);

        const result = await lab.update();

        // Hooks without a successor go and are not registered from it again
        expect(await localNames()).toEqual(
          namesOf(toHooks([...Object.values(SAME), ...REPLACED.map((name) => OLD[name])]))
        );
        expect(await lab.has(SCRIPT.advisor)).toBe(true);
        expect(await brokenScripts(lab)).toEqual([]);
        expect(await lab.text(HOOKS_JSON)).toBe(declared);
        expect(result.warnings.join('\n')).toContain('still declares');
      });

      for (const [name, broken] of Object.entries({
        'settings.json': SHARED,
        'settings.local.json': LOCAL,
      })) {
        it(`stays when ${name} names it and is not JSON`, async () => {
          await lab.seed({ version, shared: toHooks([OLD.collector, OLD.advisor]) });
          await lab.put(broken, `${await lab.text(broken)}{ broken`);
          const text = await lab.text(broken);

          await lab.update();

          expect(await lab.text(broken)).toBe(text);
          expect(await lab.has(SCRIPT.collector)).toBe(true);
          expect(await lab.has(SCRIPT.advisor)).toBe(true);
          expect(await brokenScripts(lab)).toEqual([]);
        });
      }

      itAsUser('stays when settings.local.json cannot be written', async () => {
        await lab.seed({ version });
        await chmod(join(lab.project, LOCAL), 0o444);

        const result = await lab.update();

        expect(await localNames()).toEqual(namesOf(toHooks(OLD_HOOKS)));
        expect(await brokenScripts(lab)).toEqual([]);
        expect(result.failedRepairs?.length ?? 0).toBeGreaterThan(0);
        expect(reportOf(result).unregistered).toEqual([]);
      });

      itAsUser('stays when settings.local.json cannot be read, whatever it may name', async () => {
        await lab.seed({ version });
        await chmod(join(lab.project, LOCAL), 0o000);

        await lab.update();

        for (const path of Object.values(SCRIPT)) expect(await lab.has(path)).toBe(true);
      });
    });
  }

  it('is put back by init while a longer command of the user runs it', async () => {
    const own = `${call(SCRIPT.reminder)} || true`;
    await lab.seed({ local: toHooks([...OLD_HOOKS, { ...OLD.reminder, hook: command(own) }]) });

    const result = await lab.init();

    expect(await localNames()).toEqual(allNew(`user ${own}`));
    expect(await lab.text(SCRIPT.reminder)).toBe(scriptBody(SCRIPT.reminder));
    expect(result.warnings.join('\n')).toContain(SCRIPT.reminder);
  });
});

describe('3b. init that could not put a script back', () => {
  itAsUser('stops before the first change and names it', async () => {
    const own = `${call(SCRIPT.reminder)} || true`;
    await lab.seed({ local: toHooks([...NEW_HOOKS, { ...OLD.reminder, hook: command(own) }]) });
    await chmod(join(lab.project, SCRIPT.reminder), 0o000);

    const { success, error } = await lab.init();

    expect(success).toBe(false);
    expect(error).toContain(
      `${SCRIPT.reminder} cannot be read or listed, and your settings lead to it:`
    );
    expect(await localNames()).toContain(`user ${own}`);
    expect(await lab.has(SCRIPT.reminder)).toBe(true);
  });
});

describe("4. the user's hooks in omcustom's groups at init", () => {
  const sibling = (item: LabHook, name: string): LabHook => ({
    ...item,
    hook: command(`bash mine-${name}.sh`),
  });
  const siblings = [
    sibling(SAME.teams, 'in-a-group-that-stays'),
    sibling(OLD.notify, 'in-a-group-that-changed'),
    sibling(OLD.pause, 'in-a-group-that-went'),
  ];
  const editedNotify = { ...OLD.notify, hook: command('echo done, edited') };

  for (const options of [{}, { backup: false, force: true }]) {
    const title = options.backup === false ? ' without a backup' : '';
    it(`stay${title}`, async () => {
      await lab.seed({ local: toHooks([...OLD_HOOKS, ...siblings]) });

      await lab.init(options);

      const texts = siblings.map(({ hook }) => `user ${hook.command}`);
      expect(await localNames()).toEqual(allNew(...texts));
    });

    it(`an edited hook stays${title}, and no second version is added next to it`, async () => {
      const others = OLD_HOOKS.filter((item) => item !== OLD.notify);
      await lab.seed({ local: toHooks([...others, editedNotify]) });

      await lab.init(options);

      const names = await localNames();
      expect(names).toContain('user echo done, edited');
      expect(names.filter((name) => name.endsWith(' notify'))).toEqual([]);
    });
  }

  it('hooks that are all in settings.json are not registered a second time', async () => {
    const shared = toHooks([...Object.values(SAME), ...Object.values(NEW)]);
    await lab.seed({ local: {}, shared });

    await lab.init();

    expect(await lab.hooks(SHARED)).toEqual(shared);
    expect(await localNames()).toEqual([]);
  });
});

describe('5. a settings.json that init cannot use', () => {
  it('stays in place as it was when it is not JSON, and so does the script it names', async () => {
    await lab.seed();
    const broken = `{ "hooks": "${SCRIPT.collector}", broken`;
    await lab.put(SHARED, broken);
    await chmod(join(lab.project, SHARED), 0o600);

    const result = await lab.init();

    expect(await lab.text(SHARED)).toBe(broken);
    expect((await stat(join(lab.project, SHARED))).mode & 0o777).toBe(0o600);
    expect(await lab.has(SCRIPT.collector)).toBe(true);
    expect(result.error).toContain(`init stopped. Nothing was changed. ${SHARED}`);
  });

  itAsUser('stays in its place unread when it cannot be read', async () => {
    await lab.seed({ shared: {} });
    const before = await lab.text(SHARED);
    await chmod(join(lab.project, SHARED), 0o000);

    const result = await lab.init({ agentTeams: true });

    expect(result.error).toContain(`init stopped. Nothing was changed. ${SHARED}`);
    await chmod(join(lab.project, SHARED), 0o600);
    expect(await lab.text(SHARED)).toBe(before);
  });
});

describe('6. hooks in the settings.json that a team shares', () => {
  for (const commandName of ['update', 'init', 'doctorFix'] as const) {
    it(`a replaced hook stays in that file: ${commandName}`, async () => {
      await lab.seed({ version: 'current', shared: toHooks(OLD_HOOKS), local: {} });

      await lab[commandName]();

      expect(await sharedNames()).toEqual(allNew());
      expect(await localNames()).toEqual([]);
      expect(await brokenScripts(lab)).toEqual([]);
    });
  }

  it('the other hooks of a group are not put into it', async () => {
    const shared: LabHook[] = [SAME.delegation, OLD.escalation, OLD.advisor, OLD.notify];
    const local = OLD_HOOKS.filter((item) => !shared.includes(item));
    await lab.seed({ version: 'current', shared: toHooks(shared), local: toHooks(local) });

    await lab.update();

    expect(await sharedNames()).toEqual(['new advisor', 'new notify', 'same delegation']);
    expect([...(await sharedNames()), ...(await localNames())].sort()).toEqual(allNew());
  });

  it('an old hook in one file goes when the other has the new one: nothing runs twice', async () => {
    await lab.seed({
      version: 'current',
      shared: toHooks([OLD.advisor, OLD.alpha]),
      local: toHooks([...Object.values(SAME), ...Object.values(NEW)]),
    });

    await lab.update();

    expect(await sharedNames()).toEqual([]);
    expect(await localNames()).toEqual(allNew());
  });

  it('the same old hooks in both files end up registered once', async () => {
    await lab.seed({ shared: toHooks(OLD_HOOKS) });

    await lab.update();

    expect(await sharedNames()).toEqual(allNew());
    expect(await localNames()).toEqual(namesOf(toHooks(Object.values(SAME))));
    expect(await brokenScripts(lab)).toEqual([]);
  });
});
