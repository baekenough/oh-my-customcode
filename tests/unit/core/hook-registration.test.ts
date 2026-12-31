/**
 * `omcustom update` registers the omcustom hooks that no project settings file registers (#2117).
 * Runs the real `update()` with the packaged templates; only the external CLI checks are spied.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import packageJson from '../../../package.json';
import { printUpdateResults, reportProjectUpdateResult } from '../../../src/cli/update.js';
import * as codexInstaller from '../../../src/core/codex-installer.js';
import { getDefaultConfig, getDefaultPreferences } from '../../../src/core/config.js';
import {
  inspectHookRegistration,
  registerMissingHooks,
} from '../../../src/core/hook-registration.js';
import {
  convertHooksJson,
  type RawHooksJson,
  type SettingsHooksBlock,
} from '../../../src/core/hooks-settings.js';
import { type UpdateOptions, update } from '../../../src/core/updater.js';
import { initI18n } from '../../../src/i18n/index.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';
import { overwriteConfig } from '../../helpers/config-file.js';
import { installShippedFiles } from '../../helpers/installed-state.js';

const HOOKS_JSON = '.claude/hooks/hooks.json';
const SHARED = '.claude/settings.json';
const LOCAL = '.claude/settings.local.json';

// biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell variable, not a template
const ANCHOR = '${CLAUDE_PROJECT_DIR:-.}';

interface Group {
  matcher?: string;
  description?: string;
  hooks: Array<{ type: string; command?: string; prompt?: string; timeout?: number }>;
}
interface Settings extends Record<string, unknown> {
  hooks: Record<string, Group[]>;
}

const pretty = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const command = (text: string) => ({ type: 'command', command: text });

let project: string;
let generated: SettingsHooksBlock;
let total: number;
const spies: Array<{ mockRestore: () => void }> = [];

const countHooks = (hooks: Record<string, Array<{ hooks: unknown[] }>>): number =>
  Object.values(hooks)
    .flat()
    .reduce((sum, group) => sum + group.hooks.length, 0);

async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(join(project, path)), { recursive: true });
  await writeFile(join(project, path), content);
}
const read = (path: string): Promise<string> => readFile(join(project, path), 'utf-8');
const readSettings = async (path = LOCAL): Promise<Settings> =>
  JSON.parse(await read(path)) as Settings;

async function configure(autoRegisterHooks?: boolean): Promise<void> {
  const config = getDefaultConfig();
  config.version = '0.1.0';
  if (autoRegisterHooks !== undefined) {
    config.preferences = { ...getDefaultPreferences(), autoRegisterHooks };
  }
  await overwriteConfig(project, config);
}

const runUpdate = (options: Partial<UpdateOptions> = {}) =>
  update({ targetDir: project, ...options });

/** How many times each standalone script call is registered under one event across both files. */
function scriptCalls(event: string, script: string, ...settings: Settings[]): number {
  return settings
    .flatMap((s) => s.hooks?.[event] ?? [])
    .flatMap((group) => group.hooks)
    .filter((hook) => hook.command?.includes(script)).length;
}

beforeEach(async () => {
  spies.push(
    spyOn(codexInstaller, 'isCodexInstalled').mockReturnValue(true),
    spyOn(codexInstaller, 'installCodex').mockReturnValue(false)
  );
  project = await mkdtemp(join(tmpdir(), 'omcustom-hook-registration-'));
  const template = await readFile(resolveTemplatePath(HOOKS_JSON), 'utf-8');
  generated = convertHooksJson(JSON.parse(template) as RawHooksJson).hooks;
  total = countHooks(generated);
  await configure();
  // The reported state: scripts and hooks.json on disk, nothing registered anywhere.
  await cp(resolveTemplatePath('.claude/hooks'), join(project, '.claude/hooks'), {
    recursive: true,
  });
  await put(LOCAL, pretty({ statusLine: { type: 'command', command: 'x', refreshInterval: 10 } }));
});

afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  await rm(project, { recursive: true, force: true });
});

describe('update() registers missing hooks (#2117)', () => {
  for (const components of [undefined, ['hooks']] as const) {
    it(`restores every hook on a ${components ? 'hooks-component' : 'full'} update`, async () => {
      const result = await runUpdate({ components: components ? [...components] : undefined });

      expect(result.success).toBe(true);
      expect(result.hookRegistration).toEqual({ registered: total, wouldRegister: 0 });
      const settings = await readSettings();
      expect(settings.hooks).toEqual(generated as unknown as Settings['hooks']);
      expect(settings.statusLine).toEqual({ type: 'command', command: 'x', refreshInterval: 10 });
    });
  }

  it('restores them when the project is already up to date', async () => {
    const { version } = packageJson;
    const components = ['rules', 'agents', 'skills', 'guides', 'hooks', 'contexts'];
    await overwriteConfig(project, {
      ...getDefaultConfig(),
      version,
      componentVersions: Object.fromEntries(components.map((name) => [name, version])),
    });
    await installShippedFiles(project);
    await put(LOCAL, pretty({ mine: 1 }));

    const result = await runUpdate();

    expect(result.updatedComponents).toEqual([]);
    expect(result.hookRegistration).toEqual({ registered: total, wouldRegister: 0 });
    expect(await readSettings()).toEqual({
      mine: 1,
      hooks: generated as unknown as Settings['hooks'],
    });
  });

  it('creates settings.local.json when it does not exist (fresh clone, file is gitignored)', async () => {
    await rm(join(project, LOCAL));

    await runUpdate({ components: ['hooks'] });

    expect((await readSettings()).hooks).toEqual(generated as unknown as Settings['hooks']);
  });

  it('does nothing on an update that leaves out the hooks component', async () => {
    const before = await read(LOCAL);

    const result = await runUpdate({ components: ['rules'] });

    expect(result.hookRegistration).toBeUndefined();
    expect(await read(LOCAL)).toBe(before);
  });

  it('is idempotent: later updates leave the file byte-identical', async () => {
    await runUpdate();
    const first = await read(LOCAL);

    for (const options of [{}, { force: true }, { components: ['hooks' as const], force: true }]) {
      const result = await runUpdate(options);
      expect(result.hookRegistration).toEqual({ registered: 0, wouldRegister: 0 });
      expect(await read(LOCAL)).toBe(first);
    }
  });

  it('registers only what is missing when hooks are partly wired', async () => {
    const hooks = structuredClone(generated) as unknown as Settings['hooks'];
    const { Stop: _stop, ...rest } = hooks;
    // A user edit inside a group that is still complete must survive.
    const edited = rest.SessionStart?.[0]?.hooks[0];
    if (edited) edited.timeout = 99;
    await put(LOCAL, pretty({ hooks: rest }));

    const result = await runUpdate({ components: ['hooks'] });

    const settings = await readSettings();
    expect(result.hookRegistration?.registered).toBe(countHooks({ Stop: hooks.Stop ?? [] }));
    expect(settings.hooks.Stop).toEqual(hooks.Stop);
    expect(settings.hooks.SessionStart).toEqual(rest.SessionStart);
    expect(countHooks(settings.hooks)).toBe(total);
  });

  it('keeps user hooks, other settings keys, key order, BOM and the missing final newline', async () => {
    const mine = { matcher: 'Bash', hooks: [command('printf mine')] };
    const original = {
      first: { a: 1 },
      hooks: { PreToolUse: [mine], MyEvent: [mine] },
      permissions: { allow: ['Read'] },
    };
    await put(LOCAL, `\uFEFF${JSON.stringify(original, null, 2)}`);

    await runUpdate({ components: ['hooks'] });

    const raw = await read(LOCAL);
    expect(raw.startsWith('\uFEFF')).toBe(true);
    expect(raw.endsWith('\n')).toBe(false);
    const settings = JSON.parse(raw.slice(1)) as Settings;
    expect(Object.keys(settings)).toEqual(['first', 'hooks', 'permissions']);
    expect(settings.permissions).toEqual({ allow: ['Read'] });
    expect(settings.hooks.PreToolUse).toEqual([mine, ...((generated.PreToolUse ?? []) as Group[])]);
    expect(settings.hooks.MyEvent).toEqual([mine]);
  });

  it('keeps a user command inside an incomplete omcustom group', async () => {
    const groups = structuredClone(generated.PreToolUse ?? []) as unknown as Group[];
    const group = groups.find(({ hooks }) => hooks.length > 1);
    if (!group) throw new Error('no PreToolUse group with several hooks');
    const partial = { ...group, hooks: [command('printf mine'), ...group.hooks.slice(0, 1)] };
    await put(LOCAL, pretty({ hooks: { PreToolUse: [partial] } }));

    await runUpdate();

    expect((await readSettings()).hooks.PreToolUse).toContainEqual({
      ...partial,
      hooks: [...partial.hooks, ...group.hooks.slice(1)],
    });
  });

  it.each([
    [LOCAL, { hooks: null }, '"hooks" in .claude/settings.local.json is not a JSON object'],
    [
      LOCAL,
      { hooks: { Stop: 'x' } },
      '"hooks.Stop" in .claude/settings.local.json is not an array',
    ],
    [SHARED, { hooks: [] }, '"hooks" in .claude/settings.json is not a JSON object'],
  ])('writes nothing when %s holds %j', async (path, content, problem) => {
    await put(path, pretty(content));
    const before = await read(LOCAL);

    const result = await runUpdate();

    expect(await read(LOCAL)).toBe(before);
    expect(result.warnings.some((w) => w.includes(problem))).toBe(true);
  });

  it('writes nothing when settings.json already registers every hook', async () => {
    await put(SHARED, pretty({ hooks: generated }));
    const before = await read(LOCAL);

    const result = await runUpdate();

    expect(result.hookRegistration).toEqual({ registered: 0, wouldRegister: 0 });
    expect(await read(LOCAL)).toBe(before);
    expect(await readSettings(SHARED)).toEqual({
      hooks: generated as unknown as Settings['hooks'],
    });
  });

  it('registers only the hooks settings.json lacks, so none is registered twice', async () => {
    // The first hook of one group, and every hook of another event
    const groups = Object.entries(generated).flatMap(([event, list]) =>
      list.map((group) => ({ event, group: group as unknown as Group }))
    );
    const split = groups.find(({ group }) => group.hooks.length > 1);
    const whole = groups.find(({ event }) => event !== split?.event)?.event;
    if (!split || !whole) throw new Error('hooks.json has no group for this test');
    const { event, group } = split;
    const all = generated[whole] as unknown as Group[];
    const shared = { ...group, hooks: group.hooks.slice(0, 1) };
    await put(SHARED, pretty({ hooks: { [event]: [shared], [whole]: all } }));

    const result = await runUpdate({ components: ['hooks'] });

    const local = await readSettings();
    expect(result.hookRegistration?.registered).toBe(total - 1 - countHooks({ [whole]: all }));
    expect(local.hooks[whole]).toBeUndefined();
    expect(local.hooks[event]).toContainEqual({ ...group, hooks: group.hooks.slice(1) });
  });

  it('leaves a malformed settings.local.json alone and warns without quoting it', async () => {
    const malformed = '{ "env": { "TOKEN": s3cret-value';
    await put(LOCAL, malformed);

    const result = await runUpdate();

    expect(result.success).toBe(true);
    expect(await read(LOCAL)).toBe(malformed);
    const warning = result.warnings.find((w) =>
      w.startsWith('Hook registrations could not be updated')
    );
    expect(result.hookRegistration).toEqual({ registered: 0, wouldRegister: 0, problem: warning });
    expect(warning).toContain('.claude/settings.local.json is not valid JSON');
    expect(result.warnings.join('\n')).not.toContain('s3cret-value');
  });

  it('registers nothing while settings.json is malformed (it may hold the registrations)', async () => {
    await put(SHARED, '{ bad json');
    const before = await read(LOCAL);

    const result = await runUpdate();

    expect(await read(LOCAL)).toBe(before);
    expect(await read(SHARED)).toBe('{ bad json');
    expect(result.warnings.some((w) => w.includes('.claude/settings.json is not valid JSON'))).toBe(
      true
    );
  });

  it('preferences.autoRegisterHooks: false turns it off and survives the update', async () => {
    await configure(false);
    const before = await read(LOCAL);

    for (let run = 0; run < 2; run++) {
      const result = await runUpdate();
      expect(result.hookRegistration).toBeUndefined();
      expect(await read(LOCAL)).toBe(before);
    }
    const rc = JSON.parse(await read('.omcustomrc.json'));
    expect(rc.preferences.autoRegisterHooks).toBe(false);
  });

  it('a dry run counts the hooks and writes nothing', async () => {
    const before = await read(LOCAL);
    // hooks.json is replaced by the update, so a dry run must count the packaged one.
    await put(HOOKS_JSON, pretty({ hooks: { Stop: [{ hooks: [command('old')] }] } }));

    const result = await runUpdate({ dryRun: true });

    expect(result.hookRegistration).toEqual({ registered: 0, wouldRegister: total });
    expect(await read(LOCAL)).toBe(before);
  });

  it('a dry run counts the installed hooks.json when preserve settings keep it', async () => {
    const config = getDefaultConfig();
    config.version = '0.1.0';
    config.preserveFiles = [HOOKS_JSON];
    await overwriteConfig(project, config);
    await put(HOOKS_JSON, pretty({ hooks: { Stop: [{ hooks: [command('mine')] }] } }));

    const result = await runUpdate({ dryRun: true });

    expect(result.hookRegistration?.wouldRegister).toBe(1);
  });

  it('works after the RTK strip and the re-anchoring: no RTK hook, no second copy', async () => {
    const old = (script: string) => command(`bash .claude/hooks/scripts/${script}`);
    await put(
      LOCAL,
      pretty({
        hooks: {
          PreToolUse: [
            { matcher: 'Bash', hooks: [old('rtk-intercept.sh'), old('bash-cd-advisor.sh')] },
          ],
          // No matcher and '*' both match everything.
          SessionStart: [{ hooks: [old('session-env-check.sh')] }],
        },
      })
    );

    await runUpdate();

    const settings = await readSettings();
    expect(scriptCalls('PreToolUse', 'rtk-intercept.sh', settings)).toBe(0);
    expect(scriptCalls('PreToolUse', 'bash-cd-advisor.sh', settings)).toBe(1);
    expect(scriptCalls('SessionStart', 'session-env-check.sh', settings)).toBe(1);
    expect(countHooks(settings.hooks)).toBe(total);
    const first = await read(LOCAL);
    await runUpdate({ force: true });
    expect(await read(LOCAL)).toBe(first);
  });

  it('writes through a settings.local.json that is a link to a file of the project', async () => {
    await put('elsewhere.json', '{}\n');
    await rm(join(project, LOCAL));
    await symlink(join(project, 'elsewhere.json'), join(project, LOCAL));

    const result = await runUpdate();

    expect(result.failedRepairs).toBeUndefined();
    expect(countHooks(JSON.parse(await read('elsewhere.json')).hooks)).toBe(total);
    expect((await lstat(join(project, LOCAL))).isSymbolicLink()).toBe(true);
  });

  it('--backup keeps the settings as they were before the registration', async () => {
    const before = await read(LOCAL);

    const result = await runUpdate({ backup: true });

    expect(result.hookRegistration?.registered).toBe(total);
    const backup = result.backedUpPaths[0] ?? '';
    const copies = await Promise.all(
      ['.claude', 'claude'].map((dir) =>
        readFile(join(backup, dir, 'settings.local.json'), 'utf-8').catch(() => null)
      )
    );
    expect(copies).toContain(before);
  });

  it('--all prints the registration failure with what to do, once, as one project does', async () => {
    await initI18n('en');
    await put(LOCAL, '{ bad json');
    const result = await runUpdate();
    const printed: string[] = [];
    const spies = (['log', 'warn'] as const).map((name) =>
      spyOn(console, name).mockImplementation((line: string) => {
        printed.push(line);
      })
    );
    try {
      for (const print of [
        () => reportProjectUpdateResult({ name: 'p', version: null }, result, '9.9.9'),
        () => printUpdateResults(result),
      ]) {
        printed.length = 0;
        print();
        const lines = printed.filter((line) => line.includes('settings.local.json is not valid'));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toContain('Hook registrations could not be updated');
        expect(lines[0]).toContain("Fix the file and run 'omcustom update' again");
      }
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('--all prints what of a preserved hooks.json cannot be registered; one project once', async () => {
    await initI18n('en');
    const config = getDefaultConfig();
    config.version = '0.1.0';
    config.preserveFiles = [HOOKS_JSON];
    await overwriteConfig(project, config);
    const retired = '.claude/hooks/scripts/cost-cap-advisor.sh';
    const groups = [
      { matcher: '&& (', hooks: [command('echo mine')] },
      { matcher: 'tool == "Bash"', hooks: [command(`bash ${retired}`)] },
    ];
    await put(HOOKS_JSON, pretty({ hooks: { PreToolUse: groups } }));

    const result = await runUpdate();

    expect(result.hookWarnings).toHaveLength(2);
    expect(result.hookWarnings?.[1]).toContain('still declares 1 hook(s)');
    const printed: string[] = [];
    const spy = spyOn(console, 'warn').mockImplementation((line: string) => {
      printed.push(line);
    });
    try {
      reportProjectUpdateResult({ name: 'p', version: null }, result, '9.9.9');
      expect(printed).toEqual(result.hookWarnings ?? []);
      printed.length = 0;
      printUpdateResults(result);
      for (const warning of result.hookWarnings ?? []) {
        expect(printed.filter((line) => line === warning)).toHaveLength(1);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('a dry run counts the hooks of a project that has no .claude directory yet', async () => {
    await rm(join(project, '.claude'), { recursive: true });

    const result = await runUpdate({ dryRun: true, components: ['hooks'] });

    expect(result.hookRegistration).toEqual({ registered: 0, wouldRegister: total });
    expect(result.warnings).toEqual([]);
    await expect(stat(join(project, '.claude'))).rejects.toThrow();
  });

  it('a dry run with a dangling .claude symlink says that the component would fail', async () => {
    await rm(join(project, '.claude'), { recursive: true });
    await symlink(join(project, 'gone'), join(project, '.claude'));

    const result = await runUpdate({ dryRun: true, components: ['hooks'] });

    // No hooks.json is installed then, so the real run finds nothing to register either
    expect(result.hookRegistration).toEqual({ registered: 0, wouldRegister: 0 });
    expect(result.wouldFailComponents).toEqual(['hooks']);
    expect(result.wouldFail).toEqual([expect.stringContaining('.claude is a broken link')]);
  });

  it('prints the count for one project, for --all and for a dry run, and nothing at zero', async () => {
    await initI18n('en');
    const lines: string[] = [];
    const log = spyOn(console, 'log').mockImplementation((line: string) => {
      lines.push(line);
    });
    try {
      const result = await runUpdate();
      printUpdateResults(result);
      reportProjectUpdateResult({ name: 'p', version: null }, result, '9.9.9');
      expect(lines.filter((l) => l.startsWith(`Registered ${total} missing hook(s)`))).toHaveLength(
        2
      );
      expect(lines.join('\n')).toContain('preferences.autoRegisterHooks');

      lines.length = 0;
      printUpdateResults({ ...result, hookRegistration: { registered: 0, wouldRegister: 3 } });
      expect(lines).toContain('Would register 3 missing hook(s) in .claude/settings.local.json');

      lines.length = 0;
      printUpdateResults({ ...result, hookRegistration: { registered: 0, wouldRegister: 0 } });
      expect(lines.join('\n')).not.toContain('missing hook(s)');
    } finally {
      log.mockRestore();
    }
  });
});

describe('registerMissingHooks / inspectHookRegistration', () => {
  it.each([
    ['absent', null],
    ['blank', ' \n'],
    ['an empty object', '{}'],
    ['an empty hooks block', '{"hooks":{}}'],
  ])('expects nothing when hooks.json is %s', async (_label, content) => {
    if (content === null) await rm(join(project, HOOKS_JSON));
    else await put(HOOKS_JSON, content);
    const before = await read(LOCAL);

    const result = await registerMissingHooks(project);
    expect(result).toMatchObject({ expected: 0, missing: [], registered: 0 });
    expect(result.problem).toBeUndefined();
    expect(await read(LOCAL)).toBe(before);
  });

  it.each([
    ['invalid JSON', '{ nope', 'is not valid JSON (unexpected text at line 1, column 3)'],
    ['a non-array event', '{"hooks":{"Stop":5}}', 'is not a valid hooks file'],
    ['a group without hooks', '{"hooks":{"Stop":[{}]}}', 'is not a valid hooks file'],
  ])('reports hooks.json with %s and writes nothing', async (_label, content, reason) => {
    await put(HOOKS_JSON, content);
    const before = await read(LOCAL);

    const result = await registerMissingHooks(project);

    expect(result.problem).toBe(`.claude/hooks/hooks.json ${reason}`);
    expect(await read(LOCAL)).toBe(before);
  });

  it('reports a settings file whose top level is not an object', async () => {
    await put(LOCAL, '[]');

    expect((await inspectHookRegistration(project)).problem).toBe(
      '.claude/settings.local.json is not a JSON object'
    );
    expect((await registerMissingHooks(project)).registered).toBe(0);
    expect(await read(LOCAL)).toBe('[]');
  });

  it('reports unreadable files', async () => {
    await rm(join(project, LOCAL));
    await mkdir(join(project, LOCAL));
    expect((await registerMissingHooks(project)).problem).toBe(
      '.claude/settings.local.json cannot be read'
    );
    await rm(join(project, HOOKS_JSON));
    await mkdir(join(project, HOOKS_JSON));
    expect((await inspectHookRegistration(project)).problem).toBe(
      '.claude/hooks/hooks.json cannot be read; .claude/settings.local.json cannot be read'
    );
  });

  it('treats a blank settings file as empty and keeps the file mode', async () => {
    await put(LOCAL, '\n');
    await chmod(join(project, LOCAL), 0o600);

    expect((await registerMissingHooks(project)).registered).toBe(total);
    expect((await stat(join(project, LOCAL))).mode & 0o777).toBe(0o600);
  });

  it('refuses a .claude directory that resolves outside the project', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'omcustom-hook-registration-outside-'));
    try {
      await cp(resolveTemplatePath('.claude/hooks'), join(outside, 'hooks'), { recursive: true });
      await rm(join(project, '.claude'), { recursive: true });
      await symlink(outside, join(project, '.claude'));

      const result = await registerMissingHooks(project);

      expect(result.problem).toContain('outside the project, and nothing is written there');
      expect(result.missing).toHaveLength(total);
      await expect(stat(join(outside, 'settings.local.json'))).rejects.toThrow();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('never registers the RTK hook or a cwd-relative command of a stale hooks.json', async () => {
    const entry = (script: string) => ({
      matcher: 'tool == "Bash"',
      hooks: [command(`bash .claude/hooks/scripts/${script}`)],
    });
    await put(
      HOOKS_JSON,
      pretty({ hooks: { PreToolUse: [entry('rtk-intercept.sh'), entry('a.sh')] } })
    );
    await put('.claude/hooks/scripts/a.sh', 'cat\n');

    expect((await registerMissingHooks(project)).registered).toBe(1);
    expect((await readSettings()).hooks).toEqual({
      PreToolUse: [
        { matcher: 'Bash', hooks: [command(`bash "${ANCHOR}/.claude/hooks/scripts/a.sh"`)] },
      ],
    });
  });
});
