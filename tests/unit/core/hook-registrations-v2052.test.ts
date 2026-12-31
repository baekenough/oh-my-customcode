/**
 * Two registrations changed in v2.0.52: r007-r008-drift-advisor.sh left SubagentStop, where the stopping
 * subagent got the notice that was meant for the main conversation, and session-env-check.sh also runs
 * for a forked session. An update brings an install of v2.0.51 there; its hooks are in the fixture.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as childProcess from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import * as codexInstaller from '../../../src/core/codex-installer.js';
import { getDefaultConfig, saveConfig } from '../../../src/core/config.js';
import { update } from '../../../src/core/updater.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';
import { installShippedFiles } from '../../helpers/installed-state.js';

interface Hook {
  type: string;
  command: string;
  timeout?: number;
}
interface Group {
  matcher?: string;
  hooks: Hook[];
  description?: string;
}
type Hooks = Record<string, Group[]>;

const FILES = ['.claude/settings.json', '.claude/settings.local.json'];
const DRIFT = 'r007-r008-drift-advisor.sh';
const ENV_CHECK = 'session-env-check.sh';
const OWN: Hook = { type: 'command', command: 'bash my-own-hook.sh' };

const readHooks = async (path: string): Promise<Hooks> =>
  (JSON.parse(await readFile(path, 'utf-8')) as { hooks: Hooks }).hooks;
const OLD = await readHooks(
  resolve(import.meta.dir, '../../fixtures/retired/settings-hooks-v2.0.51.json')
);
const NOW = await readHooks(resolveTemplatePath('.claude/settings.json'));

/** Event, matcher and command of every registration, in a repeatable order. */
const registrations = (hooks: Hooks): string[][] =>
  Object.entries(hooks)
    .flatMap(([event, groups]) =>
      groups.flatMap(({ matcher = '', hooks: list }) =>
        list.map(({ command }) => [event, matcher, command])
      )
    )
    .sort((a, b) => (a.join() < b.join() ? -1 : 1));
const callsOf = (hooks: Hooks, script: string): string[][] =>
  registrations(hooks)
    .filter(([, , command]) => command.includes(script))
    .map(([event, matcher]) => [event, matcher]);

/** The group of v2.0.51 with this script. */
function groupOf(hooks: Hooks, event: string, script: string): Group {
  const group = hooks[event]?.find((g) => g.hooks.some(({ command }) => command.includes(script)));
  if (!group) throw new Error(`v2.0.51 has no ${script} on ${event}`);
  return group;
}

let project: string;
let registry: string;
let previousRegistry: string | undefined;
let spies: Array<{ mockRestore(): void }>;

beforeEach(async () => {
  project = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-registrations-')));
  registry = await mkdtemp(join(tmpdir(), 'omcustom-registrations-registry-'));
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

/** The hooks of both settings files: an update adds new ones to settings.local.json. */
async function registered(): Promise<Hooks> {
  const all: Hooks = {};
  for (const file of FILES) {
    const hooks = await readHooks(join(project, file)).catch((): Hooks => ({}));
    for (const [event, groups] of Object.entries(hooks ?? {})) {
      all[event] = [...(all[event] ?? []), ...groups];
    }
  }
  return all;
}

/** Update a project whose settings file holds these hooks; returns what is registered afterwards. */
async function updated(file: string, hooks: Hooks): Promise<Hooks> {
  const config = getDefaultConfig();
  config.version = '2.0.51';
  await saveConfig(project, config);
  await installShippedFiles(project);
  await mkdir(dirname(join(project, file)), { recursive: true });
  await writeFile(
    join(project, file),
    `${JSON.stringify({ permissions: { allow: ['Bash(ls:*)'] }, hooks }, null, 2)}\n`
  );
  expect((await update({ targetDir: project })).success).toBe(true);
  return registered();
}

describe('what is registered', () => {
  it('the drift advisor runs for the main conversation only', () => {
    expect(callsOf(NOW, DRIFT).map(([event]) => event)).toEqual([
      'PostToolUse',
      'UserPromptSubmit',
    ]);
  });

  it('the environment check also runs for a forked session', () => {
    expect(callsOf(NOW, ENV_CHECK)).toEqual([['SessionStart', 'startup|resume|clear|fork']]);
  });
});

describe('an update of v2.0.51', () => {
  for (const file of FILES) {
    it(`brings ${file} to the registrations of now, each once`, async () => {
      const after = await updated(file, structuredClone(OLD));
      expect(registrations(after)).toEqual(registrations(NOW));

      expect((await update({ targetDir: project })).success).toBe(true);
      expect(await registered()).toEqual(after);
    });
  }

  it('leaves the hooks of the user in the same groups', async () => {
    const hooks = structuredClone(OLD);
    groupOf(hooks, 'SubagentStop', DRIFT).hooks.push(OWN);
    groupOf(hooks, 'SessionStart', ENV_CHECK).hooks.push(OWN);

    const after = await updated(FILES[1], hooks);

    expect(callsOf(after, OWN.command)).toEqual([
      ['SessionStart', 'startup|resume|clear'],
      ['SubagentStop', '*'],
    ]);
    expect(callsOf(after, DRIFT)).toEqual(callsOf(NOW, DRIFT));
    expect(callsOf(after, ENV_CHECK)).toEqual(callsOf(NOW, ENV_CHECK));
  });

  it('leaves registrations that the user changed, and adds no second one', async () => {
    const hooks = structuredClone(OLD);
    const drift = groupOf(hooks, 'SubagentStop', DRIFT).hooks.find(({ command }) =>
      command.includes(DRIFT)
    );
    if (!drift) throw new Error('v2.0.51 has no such hook');
    drift.timeout = 7;
    groupOf(hooks, 'SessionStart', ENV_CHECK).matcher = 'startup';

    const after = await updated(FILES[1], hooks);

    expect(groupOf(after, 'SubagentStop', DRIFT).hooks).toContainEqual(drift);
    expect(callsOf(after, ENV_CHECK)).toEqual([['SessionStart', 'startup']]);
  });
});
