/**
 * The session cost cap hook is retired: no project that uses omcustom caps its accumulated session
 * cost. `update` and `init` unregister `cost-cap-advisor.sh` and `update` moves the script like any
 * other retired file, without losing anything of the user's and without leaving a registration that
 * points at a missing script.
 *
 * Each project is an up-to-date install plus what v2.0.50 had for this hook: the script (the shipped
 * bytes, from the fixture), its lockfile entry and its registration. The real retired list is used.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { checkOrphans } from '../../../src/cli/doctor.js';
import * as codexInstaller from '../../../src/core/codex-installer.js';
import { getDefaultConfig, getDefaultPreferences, saveConfig } from '../../../src/core/config.js';
import {
  inspectHookRegistration,
  registerMissingHooks,
} from '../../../src/core/hook-registration.js';
import { install } from '../../../src/core/installer.js';
import { COST_CAP_SCRIPT } from '../../../src/core/retired-hooks.js';
import { type UpdateResult, update } from '../../../src/core/updater.js';
import { i18n, initI18n } from '../../../src/i18n/index.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';
import { installShippedFiles } from '../../helpers/installed-state.js';

const SHIPPED_SCRIPT = await readFile(
  resolve(import.meta.dir, '../../fixtures/retired/cost-cap-advisor-v2.0.50.sh'),
  'utf-8'
);

const SHARED = '.claude/settings.json';
const LOCAL = '.claude/settings.local.json';
const HOOKS_JSON = '.claude/hooks/hooks.json';
const LOCKFILE = '.omcustom.lock.json';

// biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell variable, not a template
const COMMAND = 'bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/scripts/cost-cap-advisor.sh"';
const OWN_COMMAND = 'bash my-own-hook.sh';
const SHIPPED_MATCHER = 'Edit|Write|Bash|Task|Agent';
const DESCRIPTION =
  'Advisory cost cap monitoring — warn when session cost approaches configurable limit';

interface Hook {
  type: string;
  command: string;
  continueOnBlock?: boolean;
}
interface Group {
  matcher?: string;
  hooks: Hook[];
  description?: string;
}
interface Settings {
  hooks?: Record<string, Group[]>;
  env?: Record<string, string>;
  permissions?: { allow: string[] };
}

const costCapGroup = (...extra: Hook[]): Group => ({
  matcher: SHIPPED_MATCHER,
  hooks: [{ type: 'command', command: COMMAND, continueOnBlock: true }, ...extra],
  description: DESCRIPTION,
});

const sha256 = (content: string): string => createHash('sha256').update(content).digest('hex');

let project: string;
let registry: string;
let previousRegistry: string | undefined;
let spies: Array<{ mockRestore(): void }>;

async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(join(project, path)), { recursive: true });
  await writeFile(join(project, path), content);
}

const putJson = (path: string, value: unknown): Promise<void> =>
  put(path, `${JSON.stringify(value, null, 2)}\n`);

const text = (path: string): Promise<string> => readFile(join(project, path), 'utf-8');

const settings = async (path: string): Promise<Settings> =>
  JSON.parse(await text(path)) as Settings;

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(join(project, path));
    return true;
  } catch {
    return false;
  }
}

/** The settings files the hook was unregistered from, by the report of an update. */
const unregisteredFrom = ({ hookRetirement }: UpdateResult): string[] =>
  (hookRetirement?.unregistered ?? [])
    .filter(({ label }) => label === COST_CAP_SCRIPT)
    .map(({ file }) => (file === 'shared' ? SHARED : LOCAL));

/** Every command registered in one settings file. */
async function commands(path: string): Promise<string[]> {
  const { hooks } = await settings(path);
  return Object.values(hooks ?? {})
    .flat()
    .flatMap((group) => group.hooks.map((hook) => hook.command));
}

/** Where the retired script went, relative to the project. */
async function backedUpScripts(): Promise<string[]> {
  const found: string[] = [];
  for (const name of await readdir(project)) {
    if (!name.startsWith('.omcustom-backup-')) continue;
    const path = `${name}/retired/claude/hooks/scripts/cost-cap-advisor.sh`;
    if (await exists(path)) found.push(path);
  }
  return found;
}

/** An install of v2.0.50 as far as the cost cap hook goes; everything else is current. */
async function seedPreviousInstall(
  options: { local?: Group[]; shared?: Group[]; preserveFiles?: string[] } = {}
): Promise<void> {
  const config = getDefaultConfig();
  config.version = '2.0.50';
  config.preserveFiles = options.preserveFiles ?? [];
  // Only the cost cap hook is under test: no other hook is added next to the fixtures
  config.preferences = { ...getDefaultPreferences(), autoRegisterHooks: false };
  await saveConfig(project, config);
  await installShippedFiles(project);

  await put(COST_CAP_SCRIPT, SHIPPED_SCRIPT);
  const lock = JSON.parse(await text(LOCKFILE)) as { files: Record<string, unknown> };
  lock.files[COST_CAP_SCRIPT] = {
    templateHash: sha256(SHIPPED_SCRIPT),
    size: Buffer.byteLength(SHIPPED_SCRIPT),
    component: 'hooks',
  };
  await putJson(LOCKFILE, lock);

  await putJson(LOCAL, {
    env: { CLAUDE_COST_CAP: '20' },
    permissions: { allow: ['Bash(ls:*)'] },
    hooks: { PostToolUse: options.local ?? [costCapGroup()] },
  });
  if (options.shared) await putJson(SHARED, { hooks: { PostToolUse: options.shared } });
}

beforeEach(async () => {
  project = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-cost-cap-')));
  registry = await mkdtemp(join(tmpdir(), 'omcustom-cost-cap-registry-'));
  previousRegistry = process.env.OMCUSTOM_REGISTRY_DIR;
  process.env.OMCUSTOM_REGISTRY_DIR = registry;
  spies = [
    spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden')),
    spyOn(childProcess, 'execSync').mockImplementation(() => {
      throw new Error('external synchronous command forbidden');
    }),
    spyOn(codexInstaller, 'isCodexInstalled').mockReturnValue(true),
    spyOn(codexInstaller, 'installCodex').mockReturnValue(false),
    ...(['log', 'info', 'warn', 'error'] as const).map((method) =>
      spyOn(console, method).mockImplementation(() => {})
    ),
  ];
});

afterEach(async () => {
  for (const spy of spies) spy.mockRestore();
  if (previousRegistry === undefined) delete process.env.OMCUSTOM_REGISTRY_DIR;
  else process.env.OMCUSTOM_REGISTRY_DIR = previousRegistry;
  await rm(project, { recursive: true, force: true });
  await rm(registry, { recursive: true, force: true });
});

describe('update retires the session cost cap hook', () => {
  it('unregisters it from both settings files and moves the script, once', async () => {
    await seedPreviousInstall({ shared: [costCapGroup()] });

    const result = await update({ targetDir: project });

    expect(result.success).toBe(true);
    expect(await commands(LOCAL)).toEqual([]);
    expect(await commands(SHARED)).toEqual([]);
    expect(unregisteredFrom(result)).toEqual([SHARED, LOCAL]);
    expect(result.hookRetirement?.inUse).toEqual({});
    expect(await exists(COST_CAP_SCRIPT)).toBe(false);
    const [backup, ...more] = await backedUpScripts();
    expect(more).toEqual([]);
    expect(await text(backup ?? '')).toBe(SHIPPED_SCRIPT);
    // Everything else the user has there stays, the now useless env entry included
    const local = await settings(LOCAL);
    expect(local.env).toEqual({ CLAUDE_COST_CAP: '20' });
    expect(local.permissions).toEqual({ allow: ['Bash(ls:*)'] });
    const lock = JSON.parse(await text(LOCKFILE)) as { files: Record<string, unknown> };
    expect(Object.keys(lock.files)).not.toContain(COST_CAP_SCRIPT);

    const before = [await text(LOCAL), await text(SHARED)];
    const repeat = await update({ targetDir: project });

    expect(repeat.success).toBe(true);
    expect(unregisteredFrom(repeat)).toEqual([]);
    expect([await text(LOCAL), await text(SHARED)]).toEqual(before);
    expect(await backedUpScripts()).toHaveLength(1);
  });

  it("keeps the user's own hooks, in the same matcher group and in other groups", async () => {
    const own: Hook = { type: 'command', command: OWN_COMMAND };
    const other: Group = { matcher: 'Bash', hooks: [own] };
    await seedPreviousInstall({ local: [costCapGroup(own), other] });

    await update({ targetDir: project });

    expect((await settings(LOCAL)).hooks).toEqual({
      PostToolUse: [{ matcher: SHIPPED_MATCHER, hooks: [own], description: DESCRIPTION }, other],
    });
    expect(await exists(COST_CAP_SCRIPT)).toBe(false);
  });

  it('removes the other spellings of the call, whatever the matcher', async () => {
    const spellings = [
      `bash ${COST_CAP_SCRIPT}`,
      `./${COST_CAP_SCRIPT}`,
      `bash "$CLAUDE_PROJECT_DIR"/${COST_CAP_SCRIPT}`,
      `bash "${project}/${COST_CAP_SCRIPT}"`,
    ];
    await seedPreviousInstall({
      local: [
        { matcher: 'Read', hooks: spellings.map((command) => ({ type: 'command', command })) },
      ],
    });

    await update({ targetDir: project });

    expect(await commands(LOCAL)).toEqual([]);
  });

  it('keeps an edited script in place, reports it, and still removes the registration', async () => {
    await seedPreviousInstall();
    const edited = `${SHIPPED_SCRIPT}\n# my own limit\n`;
    await put(COST_CAP_SCRIPT, edited);

    for (const run of [1, 2]) {
      const result = await update({ targetDir: project });

      expect({ run, success: result.success }).toEqual({ run, success: true });
      expect(await text(COST_CAP_SCRIPT)).toBe(edited);
      expect(await commands(LOCAL)).toEqual([]);
      if (run === 1) {
        expect(result.orphanRetirement?.preserved).toContainEqual({
          path: COST_CAP_SCRIPT,
          reason: 'its content was never shipped',
          keptBy: 'own',
          files: [COST_CAP_SCRIPT],
        });
        expect(unregisteredFrom(result)).toEqual([LOCAL]);
      }
    }
  });

  it('keeps the script while a longer command of the user still runs it', async () => {
    const command = `CLAUDE_COST_CAP=9 ${COMMAND}`;
    await seedPreviousInstall({
      local: [{ matcher: 'Bash', hooks: [{ type: 'command', command }] }],
    });

    for (const run of [1, 2]) {
      const result = await update({ targetDir: project });

      expect({ run, success: result.success }).toEqual({ run, success: true });
      expect(await commands(LOCAL)).toEqual([command]);
      expect(await text(COST_CAP_SCRIPT)).toBe(SHIPPED_SCRIPT);
      expect(unregisteredFrom(result)).toEqual([]);
      expect(result.hookRetirement?.inUse).toEqual({ [COST_CAP_SCRIPT]: [LOCAL] });
      const warnings = result.warnings.join('\n');
      expect(warnings).toContain(`${COST_CAP_SCRIPT}: still named in ${LOCAL}`);
      // The command can carry secrets: only its event, matcher and script path are named
      expect(warnings).not.toContain('CLAUDE_COST_CAP=9');
    }
  });

  it('keeps the script while a settings file that names it cannot be read', async () => {
    await seedPreviousInstall();
    const broken = `${await text(LOCAL)}{ broken`;
    await put(LOCAL, broken);

    const result = await update({ targetDir: project });

    expect(await text(LOCAL)).toBe(broken);
    expect(await text(COST_CAP_SCRIPT)).toBe(SHIPPED_SCRIPT);
    expect(result.warnings.join('\n')).toContain(`${COST_CAP_SCRIPT}: still named in ${LOCAL}`);

    await put(LOCAL, broken.replace('{ broken', ''));
    await update({ targetDir: project });

    expect(await commands(LOCAL)).toEqual([]);
    expect(await exists(COST_CAP_SCRIPT)).toBe(false);
  });

  it('keeps a script the preserve settings cover, without its registration', async () => {
    await seedPreviousInstall({ preserveFiles: ['.claude/hooks'] });

    const result = await update({ targetDir: project });

    expect(await text(COST_CAP_SCRIPT)).toBe(SHIPPED_SCRIPT);
    expect(await commands(LOCAL)).toEqual([]);
    expect(result.orphanRetirement?.preserved).toContainEqual({
      path: COST_CAP_SCRIPT,
      reason: 'explicitly preserved',
      keptBy: 'preserve-settings',
    });
  });

  it('names the same changes on a dry run and makes none', async () => {
    await seedPreviousInstall({ shared: [costCapGroup()] });
    const before = [await text(LOCAL), await text(SHARED), await text(LOCKFILE)];

    const result = await update({ targetDir: project, dryRun: true });

    expect([await text(LOCAL), await text(SHARED), await text(LOCKFILE)]).toEqual(before);
    expect(await text(COST_CAP_SCRIPT)).toBe(SHIPPED_SCRIPT);
    expect(unregisteredFrom(result)).toEqual([SHARED, LOCAL]);
    expect(result.orphanRetirement?.wouldRemove).toContain(COST_CAP_SCRIPT);
  });

  it('leaves the hook alone on an update that does not cover hooks', async () => {
    await seedPreviousInstall();
    const before = await text(LOCAL);

    await update({ targetDir: project, components: ['skills'] });

    expect(await text(LOCAL)).toBe(before);
    expect(await text(COST_CAP_SCRIPT)).toBe(SHIPPED_SCRIPT);
  });

  it('does it when the hooks component has other updates', async () => {
    await seedPreviousInstall();
    const shipped = await readFile(resolveTemplatePath(HOOKS_JSON), 'utf-8');
    const old = JSON.parse(shipped) as { hooks: Record<string, Group[]> };
    old.hooks.PostToolUse?.push(costCapGroup());
    const oldText = `${JSON.stringify(old, null, 2)}\n`;
    await put(HOOKS_JSON, oldText);
    const lock = JSON.parse(await text(LOCKFILE)) as { files: Record<string, unknown> };
    lock.files[HOOKS_JSON] = {
      templateHash: sha256(oldText),
      size: Buffer.byteLength(oldText),
      component: 'hooks',
    };
    await putJson(LOCKFILE, lock);

    const result = await update({ targetDir: project, components: ['hooks'] });

    expect(result.updatedComponents).toContain('hooks');
    expect(await text(HOOKS_JSON)).toBe(shipped);
    expect(await commands(LOCAL)).toEqual([]);
    expect(await exists(COST_CAP_SCRIPT)).toBe(false);
  });

  it('does not register it again from a preserved hooks.json of an older release', async () => {
    await seedPreviousInstall({ preserveFiles: [HOOKS_JSON] });
    const config = JSON.parse(await text('.omcustomrc.json')) as {
      preferences: { autoRegisterHooks: boolean };
    };
    config.preferences.autoRegisterHooks = true;
    await putJson('.omcustomrc.json', config);
    // hooks.json writes matchers as expressions
    const matcher = SHIPPED_MATCHER.split('|')
      .map((tool) => `tool == "${tool}"`)
      .join(' || ');
    await putJson(HOOKS_JSON, { hooks: { PostToolUse: [{ ...costCapGroup(), matcher }] } });

    const result = await update({ targetDir: project });

    expect(result.hookRegistration).toEqual({ registered: 0, wouldRegister: 0 });
    expect(await commands(LOCAL)).toEqual([]);
    expect(await exists(COST_CAP_SCRIPT)).toBe(false);
  });
});

/** The registration of the hook as hooks.json writes it, with `command` as its call. */
function declaration(command: string): { hooks: { PostToolUse: Group[] } } {
  const matcher = SHIPPED_MATCHER.split('|')
    .map((tool) => `tool == "${tool}"`)
    .join(' || ');
  return {
    hooks: {
      PostToolUse: [{ matcher, description: DESCRIPTION, hooks: [{ type: 'command', command }] }],
    },
  };
}

async function turnRegistrationOn(): Promise<void> {
  const config = JSON.parse(await text('.omcustomrc.json')) as {
    preferences: { autoRegisterHooks: boolean };
  };
  config.preferences.autoRegisterHooks = true;
  await putJson('.omcustomrc.json', config);
}

describe('a preserved hooks.json that still declares the hook', () => {
  const forms: Array<[string, () => string]> = [
    ['as shipped', () => COMMAND],
    ['by absolute path', () => `bash "${project}/${COST_CAP_SCRIPT}"`],
    ['inside a longer command', () => `CLAUDE_COST_CAP=9 ${COMMAND}`],
  ];

  for (const [form, command] of forms) {
    it(`is never registered from it (${form}), and is named`, async () => {
      await seedPreviousInstall({ preserveFiles: [HOOKS_JSON] });
      await turnRegistrationOn();
      await putJson(HOOKS_JSON, declaration(command()));
      const declared = await text(HOOKS_JSON);

      const result = await update({ targetDir: project });
      const repair = await registerMissingHooks(project);

      expect(await commands(LOCAL)).toEqual([]);
      expect(repair.registered).toBe(0);
      expect(await exists(COST_CAP_SCRIPT)).toBe(false);
      expect(await text(HOOKS_JSON)).toBe(declared);
      expect(result.warnings.join('\n')).toContain(`${HOOKS_JSON} still declares`);
    });
  }

  it('says nothing about a hooks.json that update replaced', async () => {
    await seedPreviousInstall();

    const result = await update({ targetDir: project });

    expect(result.warnings.join('\n')).not.toContain('still declares');
  });
});

describe("a user's command that names a script like the retired one", () => {
  const external = 'bash "/opt/other/.claude/hooks/scripts/cost-cap-advisor.sh"';

  async function seedWithExternal(): Promise<void> {
    await seedPreviousInstall({ preserveFiles: [HOOKS_JSON] });
    await turnRegistrationOn();
    const shipped = JSON.parse(await readFile(resolveTemplatePath(HOOKS_JSON), 'utf-8')) as {
      hooks: Record<string, Group[]>;
    };
    // The installed file is the shipped one plus the user's own command next to the old hook
    const declared = declaration(COMMAND);
    declared.hooks.PostToolUse[0]?.hooks.push({ type: 'command', command: external });
    shipped.hooks.PostToolUse?.push(...declared.hooks.PostToolUse);
    await putJson(HOOKS_JSON, shipped);
    // Every shipped hook is registered already, next to the retired one
    await registerMissingHooks(project, { isCopied: () => true });
  }

  it('is not taken for the retired registration by the doctor', async () => {
    await seedWithExternal();

    const state = await inspectHookRegistration(project);

    expect(state.missing.map(({ label }) => label)).toEqual(['scripts/cost-cap-advisor.sh']);
  });

  it('is counted by a dry run as the real run registers it', async () => {
    await seedWithExternal();

    const preview = await update({ targetDir: project, dryRun: true });
    const result = await update({ targetDir: project });

    expect(result.hookRegistration?.registered).toBe(1);
    expect(preview.hookRegistration?.wouldRegister).toBe(1);
    expect(await commands(LOCAL)).toContain(external);
  });
});

describe('what is said while the script is kept or a file cannot be read', () => {
  beforeAll(() => initI18n('en'));

  const orphanDetails = async (): Promise<string> =>
    ((await checkOrphans(project))?.details ?? []).join('\n');
  const stillRun = (files: string): string =>
    i18n.t('cli.update.unitKept', {
      path: COST_CAP_SCRIPT,
      reason: `still named in ${files}, or that file cannot be read`,
    });
  const moved = (): string =>
    i18n.t('cli.doctor.checks.orphans.unmodified', { path: COST_CAP_SCRIPT });

  it('doctor does not announce a move that update will not make', async () => {
    await seedPreviousInstall({
      local: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `X=1 ${COMMAND}` }] }],
    });
    expect(await orphanDetails()).toBe(stillRun(LOCAL));

    await put(LOCAL, '{ broken cost-cap-advisor.sh');
    expect(await orphanDetails()).toBe(stillRun(LOCAL));

    await putJson(LOCAL, { hooks: { PostToolUse: [costCapGroup()] } });
    expect(await orphanDetails()).toBe(moved());
  });

  it('update does not claim the settings were left unchanged when it changed one', async () => {
    await seedPreviousInstall();
    await turnRegistrationOn();
    await put(SHARED, '{ broken');

    const result = await update({ targetDir: project });

    expect(await commands(LOCAL)).not.toContain(COMMAND);
    const warnings = result.warnings.join('\n');
    expect(warnings).toContain('Hook registrations could not be updated');
    expect(warnings).not.toContain('left unchanged');
  });
});

describe('a script deleted by hand, its registration left behind', () => {
  for (const owned of [true, false]) {
    it(`is unregistered by a full update (lock entry ${owned ? 'present' : 'gone'})`, async () => {
      await seedPreviousInstall();
      await rm(join(project, COST_CAP_SCRIPT));
      if (!owned) {
        const lock = JSON.parse(await text(LOCKFILE)) as { files: Record<string, unknown> };
        delete lock.files[COST_CAP_SCRIPT];
        await putJson(LOCKFILE, lock);
      }

      const result = await update({ targetDir: project });

      expect(result.success).toBe(true);
      expect(await commands(LOCAL)).toEqual([]);
    });
  }

  it('is still unregistered by a full update after a partial one', async () => {
    await seedPreviousInstall();
    await rm(join(project, COST_CAP_SCRIPT));

    await update({ targetDir: project, components: ['rules'] });
    await update({ targetDir: project });

    expect(await commands(LOCAL)).toEqual([]);
  });
});

describe('init over a previous installation', () => {
  it('leaves the hook registered in neither settings file', async () => {
    const own: Hook = { type: 'command', command: OWN_COMMAND };
    await seedPreviousInstall({ local: [costCapGroup(own)], shared: [costCapGroup()] });

    const result = await install({ targetDir: project, backup: true, skipConfirm: true });

    expect(result.success).toBe(true);
    expect(await commands(LOCAL)).not.toContain(COMMAND);
    expect(await commands(LOCAL)).toContain(OWN_COMMAND);
    expect(await commands(SHARED)).toEqual([]);
    expect(await exists(COST_CAP_SCRIPT)).toBe(false);
  });

  for (const file of [LOCAL, SHARED]) {
    it(`puts the script back while a longer command in ${file} still runs it`, async () => {
      const command = `CLAUDE_COST_CAP=9 ${COMMAND}`;
      const group: Group = { matcher: 'Bash', hooks: [{ type: 'command', command }] };
      await seedPreviousInstall(
        file === LOCAL ? { local: [group] } : { local: [], shared: [group] }
      );

      const result = await install({ targetDir: project, backup: true, skipConfirm: true });

      expect(result.success).toBe(true);
      expect(await commands(file)).toContain(command);
      expect(await text(COST_CAP_SCRIPT)).toBe(SHIPPED_SCRIPT);
      const warnings = result.warnings.join('\n');
      expect(warnings).toContain(`${COST_CAP_SCRIPT} is not shipped, but was put back`);
      expect(warnings).not.toContain('CLAUDE_COST_CAP=9');
    });
  }
});

describe('the retired hook', () => {
  it('is wired nowhere in what oh-my-customcode ships', async () => {
    for (const path of [HOOKS_JSON, SHARED]) {
      expect(await readFile(resolveTemplatePath(path), 'utf-8')).not.toContain('cost-cap');
    }
    for (const dir of ['.claude/hooks/scripts', '.claude']) {
      for (const name of await readdir(resolveTemplatePath(dir))) {
        if (!name.endsWith('.sh')) continue;
        const source = await readFile(resolveTemplatePath(`${dir}/${name}`), 'utf-8');
        expect({ name, caps: source.includes('CLAUDE_COST_CAP') }).toEqual({ name, caps: false });
      }
    }
  });

  it('leaves the settings without touching the hooks next to it', async () => {
    const own: Hook = { type: 'command', command: OWN_COMMAND };
    const elsewhere: Hook = {
      type: 'command',
      command: 'bash "$HOME/tools/.claude/hooks/scripts/cost-cap-advisor.sh"',
    };
    await seedPreviousInstall({ local: [costCapGroup(own, elsewhere)] });

    await registerMissingHooks(project, { register: false });

    expect((await settings(LOCAL)).hooks).toEqual({
      PostToolUse: [
        { matcher: SHIPPED_MATCHER, hooks: [own, elsewhere], description: DESCRIPTION },
      ],
    });
  });
});
