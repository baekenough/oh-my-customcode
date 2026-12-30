/**
 * `omcustom doctor` reports hooks that are on disk but registered in no project settings file, and
 * `--fix` registers them (#2117). Runs the real `doctorCommand()` in a temp project.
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
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type CheckResult, doctorCommand } from '../../../src/cli/doctor.js';
import * as codexInstaller from '../../../src/core/codex-installer.js';
import { getDefaultConfig, getDefaultPreferences, saveConfig } from '../../../src/core/config.js';
import {
  convertHooksJson,
  type RawHooksJson,
  type SettingsHooksBlock,
} from '../../../src/core/hooks-settings.js';
import { initI18n } from '../../../src/i18n/index.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';

describe('doctor hook registration check (#2117)', () => {
  let project: string;
  let localPath: string;
  let sharedPath: string;
  let generated: SettingsHooksBlock;
  let total: number;
  let output: string[];
  let spies: Array<{ mockRestore: () => void }>;

  beforeEach(async () => {
    await initI18n('en');
    project = await mkdtemp(join(tmpdir(), 'omcustom-doctor-hook-wiring-'));
    localPath = join(project, '.claude', 'settings.local.json');
    sharedPath = join(project, '.claude', 'settings.json');
    const template = await readFile(resolveTemplatePath('.claude/hooks/hooks.json'), 'utf-8');
    generated = convertHooksJson(JSON.parse(template) as RawHooksJson).hooks;
    total = Object.values(generated)
      .flat()
      .reduce((sum, group) => sum + group.hooks.length, 0);
    for (const dir of ['rules', 'agents', 'skills/x', 'contexts']) {
      await mkdir(join(project, '.claude', dir), { recursive: true });
    }
    // With the scripts: a registered one that is not there is reported as well
    await cp(resolveTemplatePath('.claude/hooks'), join(project, '.claude', 'hooks'), {
      recursive: true,
    });
    await mkdir(join(project, 'guides', 'x'), { recursive: true });
    await writeFile(join(project, 'CLAUDE.md'), '# Project\n');
    await writeFile(join(project, '.claude', 'hooks', 'hooks.json'), template);
    await writeFile(localPath, '{\n  "mine": 1\n}\n');
    output = [];
    const capture = (...args: unknown[]) => {
      output.push(args.join(' '));
    };
    spies = [
      spyOn(process, 'cwd').mockReturnValue(project),
      spyOn(codexInstaller, 'isCodexInstalled').mockReturnValue(true),
      spyOn(codexInstaller, 'getCodexVersion').mockReturnValue('stub'),
      spyOn(console, 'log').mockImplementation(capture),
      spyOn(console, 'warn').mockImplementation(capture),
    ];
  });

  afterEach(async () => {
    for (const spy of spies) spy.mockRestore();
    await rm(project, { recursive: true, force: true });
  });

  async function runDoctor(fix = false): Promise<{ hooks: CheckResult; success: boolean }> {
    const result = await doctorCommand({ fix });
    const hooks = result.checks.find((check) => check.name === 'Hooks');
    if (!hooks) throw new Error('no Hooks check');
    return { hooks, success: result.success };
  }

  it('fails when no hook is registered, naming up to five', async () => {
    const { hooks, success } = await runDoctor();

    expect(success).toBe(false);
    expect(hooks).toMatchObject({ status: 'fail', fixable: true });
    expect(hooks.message).toContain(`0 of ${total} hooks`);
    expect(hooks.message).toContain("'omcustom doctor --fix' or 'omcustom update'");
    const text = output.join('\n');
    expect(text).toContain('- PreToolUse[Write|Edit] scripts/stage-blocker.sh');
    expect(text).toContain(`... and ${total - 5} more`);
  });

  it('--fix registers them, keeps other keys, and the next run passes', async () => {
    const { hooks, success } = await runDoctor(true);

    expect(success).toBe(true);
    expect(hooks.fixed).toBe(true);
    const raw = await readFile(localPath, 'utf-8');
    expect(JSON.parse(raw)).toEqual({ mine: 1, hooks: generated });

    const next = await runDoctor(true);
    expect(next.hooks).toMatchObject({ status: 'pass', fixable: false });
    expect(next.hooks.fixed).toBeUndefined();
    expect(await readFile(localPath, 'utf-8')).toBe(raw);
  });

  it('warns when hooks are partly registered, and --fix adds the rest', async () => {
    const { Stop, ...rest } = generated;
    await writeFile(localPath, JSON.stringify({ hooks: rest }));

    const before = await runDoctor();
    expect(before.success).toBe(true);
    expect(before.hooks.status).toBe('warn');
    expect(before.hooks.message).toContain(`${Stop?.length} of ${total} are missing`);
    expect(before.hooks.details).toHaveLength(Stop?.length ?? 0);

    const result = await doctorCommand({ fix: true });
    expect(result.fixedCount).toBe(1);
    expect(result.checks.filter((c) => c.status === 'warn' && !c.fixed)).toHaveLength(
      result.warnCount
    );
    expect((await runDoctor()).hooks.status).toBe('pass');
  });

  it('passes when only settings.json registers the hooks', async () => {
    await writeFile(sharedPath, JSON.stringify({ hooks: generated }));

    expect((await runDoctor(true)).hooks.status).toBe('pass');
    expect(await readFile(localPath, 'utf-8')).toBe('{\n  "mine": 1\n}\n');
  });

  it('reports the state without failing when automatic registration is off, and --fix leaves it', async () => {
    await saveConfig(project, {
      ...getDefaultConfig(),
      preferences: { ...getDefaultPreferences(), autoRegisterHooks: false },
    });

    const { hooks, success } = await runDoctor(true);

    expect(success).toBe(true);
    expect(hooks).toMatchObject({ status: 'pass', fixable: false });
    expect(hooks.message).toContain(`${total} of ${total} hooks are not registered`);
    expect(hooks.message).toContain('preferences.autoRegisterHooks is false');
    expect(await readFile(localPath, 'utf-8')).toBe('{\n  "mine": 1\n}\n');
  });

  it('fails on a malformed settings file and never rewrites it', async () => {
    await writeFile(localPath, '{ bad');

    const { hooks, success } = await runDoctor(true);

    expect(success).toBe(false);
    expect(hooks).toMatchObject({ status: 'fail', fixable: false });
    expect(hooks.message).toContain('.claude/settings.local.json is not valid JSON');
    expect(await readFile(localPath, 'utf-8')).toBe('{ bad');
  });

  it('--fix follows a settings file that is a link to another file of the project', async () => {
    const target = join(project, 'elsewhere.json');
    await writeFile(target, '{"mine": 1}');
    await rm(localPath);
    await symlink(target, localPath);

    expect((await runDoctor(true)).hooks.fixed).toBe(true);
    expect((await lstat(localPath)).isSymbolicLink()).toBe(true);
    const settings = JSON.parse(await readFile(target, 'utf-8'));
    expect(settings.mine).toBe(1);
    expect(settings.hooks).toBeDefined();
  });

  it.skipIf(process.getuid?.() === 0)('says why --fix could not write', async () => {
    await writeFile(localPath, '{}');
    await chmod(localPath, 0o444);

    const { hooks, success } = await runDoctor(true);

    expect(success).toBe(false);
    expect(hooks.fixed).toBeUndefined();
    expect(output.join('\n')).toContain('EACCES');
    expect(await readFile(localPath, 'utf-8')).toBe('{}');
  });

  it('--fix still creates a missing hooks directory', async () => {
    await rm(join(project, '.claude', 'hooks'), { recursive: true });

    expect((await runDoctor(true)).hooks.fixed).toBe(true);
  });
});
