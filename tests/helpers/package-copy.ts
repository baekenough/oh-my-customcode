/**
 * The package as a copy in a temporary folder, to run its real entry points without any trace on the
 * machine: with a home, a registry, a state folder and stubs for `npm`, `codex` and `claude` of its
 * own. A test may change the copied templates.
 */

import { cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const REPOSITORY = resolve(import.meta.dir, '../..');
/** What the command line and `sync:hooks` need */
const COPIED = ['src', 'templates', 'package.json', 'scripts/sync-hooks-settings.ts'];
/** What makes the copy a repository of omcustom for `sync:hooks` */
const COPIED_SETTINGS = ['.claude/settings.json', '.claude/hooks'];
const STUBS = ['npm', 'codex', 'claude'];

export interface PackageCopy {
  /** The copied package */
  root: string;
  /** The home folder; projects belong below it */
  home: string;
  /** Run a script of the package; both outputs in one text */
  run(script: string, args: string[], cwd: string): Promise<{ exitCode: number; output: string }>;
  /** Run `omcustom`, without its update of itself */
  omcustom(cwd: string, ...args: string[]): Promise<{ exitCode: number; output: string }>;
  dispose(): Promise<void>;
}

export async function copyPackage(): Promise<PackageCopy> {
  const lab = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-package-')));
  const [root, home, bin] = [join(lab, 'package'), join(lab, 'home'), join(lab, 'bin')];
  for (const path of [...COPIED, ...COPIED_SETTINGS]) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await cp(join(REPOSITORY, path), join(root, path), { recursive: true });
  }
  await symlink(join(REPOSITORY, 'node_modules'), join(root, 'node_modules'));
  await mkdir(home);
  await mkdir(bin);
  for (const name of STUBS) {
    await writeFile(join(bin, name), '#!/bin/sh\necho stub\n', { mode: 0o755 });
  }

  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HOME: home,
    TMPDIR: lab,
    XDG_STATE_HOME: join(lab, 'state'),
    XDG_CONFIG_HOME: join(lab, 'config'),
    OMCUSTOM_REGISTRY_DIR: join(lab, 'registry'),
    OMCUSTOM_SKIP_SELF_UPDATE: 'true',
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(lab, 'transpiled'),
    LANG: 'en_US.UTF-8',
    CI: 'true',
  };
  const run: PackageCopy['run'] = async (script, args, cwd) => {
    const child = Bun.spawn([process.execPath, join(root, script), ...args], {
      cwd,
      env,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { exitCode, output: stdout + stderr };
  };
  return {
    root,
    home,
    run,
    omcustom: (cwd, ...args) => run('src/cli/index.ts', ['--skip-version-check', ...args], cwd),
    dispose: () => rm(lab, { recursive: true, force: true }),
  };
}
