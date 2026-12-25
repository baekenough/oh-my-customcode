/**
 * E2E: the real CLI keeps what it replaces (#2128), one run per command. The table of all cases is
 * in tests/unit/core/no-lost-text.test.ts.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'bun';
import { backupFolders, contentsBelow, put } from '../helpers/loss-lab.js';

const cliPath = join(import.meta.dir, '../../src/cli/index.ts');
const SLOW_TEST_MS = 120_000;
const TESTS_CONFIG = 'tests/tsconfig.json';
const GUIDE = 'guides/agent-eval/README.md';

describe('E2E: replaced files', () => {
  let root: string;
  let project: string;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-e2e-loss-')));
    project = join(root, 'project');
    await mkdir(project);
    // `which codex` must find something, or init would install it
    await mkdir(join(root, 'bin'));
    await writeFile(join(root, 'bin/codex'), '#!/bin/sh\nexit 0\n');
    await chmod(join(root, 'bin/codex'), 0o755);
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  async function cli(...args: string[]): Promise<{ exitCode: number; output: string }> {
    const child = spawn({
      cmd: [process.execPath, cliPath, '--skip-version-check', ...args],
      cwd: project,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...process.env,
        PATH: `${join(root, 'bin')}:${process.env.PATH}`,
        HOME: root,
        LANG: 'en_US.UTF-8',
        CI: 'true',
        OMCUSTOM_REGISTRY_DIR: join(root, 'registry'),
        OMCUSTOM_SKIP_SELF_UPDATE: 'true',
      },
    });
    const [stdout, stderr] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { exitCode: await child.exited, output: stdout + stderr };
  }
  const holding = async (line: string): Promise<string[]> =>
    [...(await contentsBelow(project))].filter(([, c]) => c.includes(line)).map(([path]) => path);

  it(
    'init again saves an edited tests/tsconfig.json; a quiet update makes no folder',
    async () => {
      expect((await cli('init', '--yes')).exitCode).toBe(0);
      const config = await readFile(join(project, TESTS_CONFIG), 'utf-8');
      await put(project, TESTS_CONFIG, `${config}// MY TEXT\n`);

      const { exitCode, output } = await cli('init', '--yes');

      expect(exitCode).toBe(0);
      const [folder = '', ...others] = await backupFolders(project);
      expect(others).toEqual([]);
      expect(await holding('MY TEXT')).toEqual([`${folder}/${TESTS_CONFIG}`]);
      expect(output).toContain(`${TESTS_CONFIG} -> ${TESTS_CONFIG}`);
      expect(output).toContain(join(project, folder));

      expect((await cli('update')).exitCode).toBe(0);
      const before = await contentsBelow(project);
      expect((await cli('update')).exitCode).toBe(0);
      expect(await contentsBelow(project)).toEqual(before);
      expect(await backupFolders(project)).toEqual([folder]);
    },
    SLOW_TEST_MS
  );

  it.each(['update', 'update --force-overwrite-all', 'update --guides'])(
    '%s in a folder without records saves the guide it replaces',
    async (command) => {
      await put(project, GUIDE, 'MY TEXT\n');

      const { exitCode, output } = await cli(...command.split(' '));

      expect(exitCode).toBe(0);
      const [folder = ''] = await backupFolders(project);
      expect(await holding('MY TEXT')).toEqual([`${folder}/retired/${GUIDE}`]);
      expect(output).toContain(`${GUIDE} -> ${GUIDE}`);
    },
    SLOW_TEST_MS
  );
});
