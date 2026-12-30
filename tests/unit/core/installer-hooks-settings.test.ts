/**
 * `omcustom init` registers the hooks of `.claude/hooks/hooks.json` in settings.local.json (#1623):
 * Claude Code does not load hooks.json, so without that step no installed hook would run. What a
 * registration does with hooks that are there already is tested in hook-retirement*.test.ts.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as codexInstaller from '../../../src/core/codex-installer.js';
import { convertHooksJson, type RawHooksJson } from '../../../src/core/hooks-settings.js';
import { type InstallOptions, install } from '../../../src/core/installer.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';

const HOOKS_JSON = '.claude/hooks/hooks.json';
const LOCAL = '.claude/settings.local.json';

describe('installer hooks.json -> settings.local.json wiring (#1623)', () => {
  let project: string;
  let spies: Array<{ mockRestore(): void }>;

  beforeEach(async () => {
    project = await mkdtemp(join(tmpdir(), 'omcustom-installer-hooks-settings-test-'));
    spies = [
      spyOn(codexInstaller, 'isCodexInstalled').mockReturnValue(true),
      ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
        spyOn(console, method).mockImplementation(() => {})
      ),
    ];
  });

  afterEach(async () => {
    for (const spy of spies) spy.mockRestore();
    await rm(project, { recursive: true, force: true });
  });

  const runInstall = (options: Partial<InstallOptions> = {}) =>
    install({ targetDir: project, skipConfirm: true, ...options });
  const put = async (path: string, content: string): Promise<void> => {
    await mkdir(dirname(join(project, path)), { recursive: true });
    await writeFile(join(project, path), content);
  };
  const settings = async (): Promise<Record<string, unknown>> =>
    JSON.parse(await readFile(join(project, LOCAL), 'utf-8'));

  it('registers every hook of hooks.json', async () => {
    const result = await runInstall();

    expect(result.success).toBe(true);
    const shipped = JSON.parse(await readFile(resolveTemplatePath(HOOKS_JSON), 'utf-8'));
    expect((await settings()).hooks).toEqual(convertHooksJson(shipped as RawHooksJson).hooks);
  });

  it('preserves existing settings.local.json keys next to statusLine and hooks', async () => {
    await put(LOCAL, JSON.stringify({ enableAllProjectMcpServers: true }));

    const result = await runInstall();

    expect(result.success).toBe(true);
    const content = await settings();
    expect(content.enableAllProjectMcpServers).toBe(true);
    expect(content.statusLine).toBeDefined();
    expect(content.hooks).toBeDefined();
  });

  it('registers nothing when the hooks component is not installed', async () => {
    const result = await runInstall({ components: ['rules'] });

    expect(result.success).toBe(true);
    expect((await settings()).hooks).toBeUndefined();
  });

  // Without a backup or --force, an existing hooks.json stays
  it('says which hooks of an existing hooks.json could not be converted', async () => {
    const hook = { type: 'command', command: 'echo mine' };
    const groups = [
      { matcher: '&& (', hooks: [hook] },
      { matcher: 'Bash', hooks: [hook] },
    ];
    await put(HOOKS_JSON, JSON.stringify({ hooks: { PreToolUse: groups } }));

    const result = await runInstall();

    expect(result.success).toBe(true);
    expect(result.warnings.join('\n')).toContain('matcher could not be auto-converted');
    expect((await settings()).hooks).toEqual({ PreToolUse: [groups[1]] });
  });

  it('names a hooks.json that is not JSON, and installs the rest', async () => {
    await put(HOOKS_JSON, '{ broken');

    const result = await runInstall();

    expect(result.success).toBe(true);
    expect(result.warnings.join('\n')).toContain('hooks were NOT installed');
    expect(result.notWritten).toContain(LOCAL);
    const content = await settings();
    expect(content.statusLine).toBeDefined();
    expect(content.hooks).toBeUndefined();
  });
});
