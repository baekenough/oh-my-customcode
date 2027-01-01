/**
 * Project folders for the "no command loses a user's text" tests (#2128): an installed project, one
 * that an older version installed, and an empty one, plus the commands run on copies of them.
 *
 * `update --all` is not run from here: it needs projects under HOME, and skips others silently.
 *
 * While the lab lives, HOME and TMPDIR are folders of its own, so that nothing is written into those
 * of whoever runs the tests. The commands ask neither npm for the latest version (no network) nor
 * codex for its version. A child started with `Bun.spawn` or `Bun.spawnSync` needs `env` to get the
 * two folders: without it, Bun 1.4.5 gives it the environment of its own start.
 */

import { afterAll, beforeAll, onTestFinished, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { doctorCommand } from '../../src/cli/doctor.js';
import { initCommand } from '../../src/cli/init.js';
import { printUpdateResults } from '../../src/cli/update.js';
import * as codexInstaller from '../../src/core/codex-installer.js';
import { _setRegistryDirForTesting } from '../../src/core/registry.js';
import * as selfUpdate from '../../src/core/self-update.js';
import { type UpdateOptions, update } from '../../src/core/updater.js';
import { i18n, initI18n } from '../../src/i18n/index.js';
import { resolveTemplatePath } from '../../src/utils/fs.js';

export const LOCKFILE = '.omcustom.lock.json';
export type FolderState = 'empty' | 'installed' | 'older';

/** What a command did: `failure` names the step that failed, as the user sees it. */
export interface CommandOutcome {
  failure: string | null;
  output: string[];
}

export type Command = (project: string) => Promise<CommandOutcome>;

export interface LossLab {
  root: string;
  /** A copy in its own directory, available until the current test finishes. */
  project(state: FolderState): Promise<string>;
  /** What `project('installed')` copies. Not to be changed, but to be copied and prepared further */
  installed: string;
  /** The same as `project` of a folder that the test file has prepared */
  copyOf(prepared: string): Promise<string>;
  init: Command;
  snapshot: Command;
  update(options?: Partial<UpdateOptions>): Command;
  doctorFix: Command;
  /** Run anything in a project folder, with its output captured */
  run(project: string, action: () => Promise<void>): Promise<CommandOutcome>;
}

export const sha256 = (bytes: string | Buffer): string =>
  createHash('sha256').update(bytes).digest('hex');

/** Regular files and links below `dir`, relative to it with '/'; links are not followed. */
export async function filesBelow(dir: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await walk(path);
      else found.push(relative(dir, path).split(sep).join('/'));
    }
  };
  await walk(dir);
  return found.sort();
}

export const UNREADABLE = '(cannot be read)';

/** The content of every regular file below `dir`, by path. */
export async function contentsBelow(dir: string): Promise<Map<string, string>> {
  const contents = new Map<string, string>();
  for (const path of await filesBelow(dir)) {
    const full = join(dir, path);
    contents.set(
      path,
      (await lstat(full)).isSymbolicLink()
        ? `link:${await readlink(full)}`
        : await readFile(full, 'latin1').catch((err: NodeJS.ErrnoException) => {
            // A file of a permission test: its text cannot be compared, but nobody else's is lost
            if (err.code !== 'EACCES') throw err;
            return UNREADABLE;
          })
    );
  }
  return contents;
}

export async function put(project: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(project, path)), { recursive: true });
  await writeFile(join(project, path), content);
}

/** Who besides the owner can read the file: `g`, `o`, `go` or nobody, given the folders it is in. */
export async function readersOf(project: string, path: string): Promise<string> {
  const mode = async (at: string): Promise<number> => (await stat(join(project, at))).mode;
  let bits = (await mode(path)) >> 2;
  for (let dir = dirname(path); dir !== '.'; dir = dirname(dir)) bits &= await mode(dir);
  return `${bits & 0o010 ? 'g' : ''}${bits & 0o001 ? 'o' : ''}`;
}

/** Whether nobody can read the file who is not in `readers`. */
export const isAsPrivate = async (
  project: string,
  path: string,
  readers: string
): Promise<boolean> => [...(await readersOf(project, path))].every((who) => readers.includes(who));

export const backupFolders = async (project: string): Promise<string[]> =>
  (await readdir(project)).filter((name) => /^\.(claude|omcustom)-backup-/.test(name)).sort();

/** Record `content` as what an older version shipped at `path`, in a lockfile of that version. */
async function shippedByOlderVersion(project: string, paths: readonly string[]): Promise<void> {
  const lockPath = join(project, LOCKFILE);
  const lock = JSON.parse(await readFile(lockPath, 'utf-8'));
  for (const path of paths) {
    const old = path.endsWith('.json') ? '{"old": true}\n' : `# shipped by an older version\n`;
    await put(project, path, old);
    if (lock.files[path]) {
      lock.files[path] = { ...lock.files[path], templateHash: sha256(old), size: old.length };
    }
  }
  // Lockfiles of older versions do not say that they record shipped content
  delete lock.recordsShipped;
  await writeFile(lockPath, JSON.stringify(lock, null, 2));
}

// Explicit: bun applies the preload default to the first file of a serial run only
const HOOK_MS = 60_000;

async function unlockDirectories(path: string): Promise<void> {
  if (!(await lstat(path)).isDirectory()) return;
  await chmod(path, 0o700);
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isDirectory()) await unlockDirectories(join(path, entry.name));
  }
}

async function removeFolder(path: string): Promise<void> {
  const remove = () => rm(path, { recursive: true, force: true });
  try {
    await remove();
  } catch (err) {
    // Bun can report ENOTEMPTY when a test leaves a non-writable directory behind.
    const { code } = err as NodeJS.ErrnoException;
    if (code !== 'EACCES' && code !== 'EPERM' && code !== 'ENOTEMPTY') throw err;
    await unlockDirectories(path);
    await remove();
  }
}

/** The lab of the running test file, see {@link useLossLab}. */
export let lab: LossLab;

/** Share the templates and registry within the current suite. */
export function useLossLab(): void {
  let setup: ReturnType<typeof createLossLab> | undefined;
  beforeAll(async () => {
    setup = createLossLab();
    ({ lab } = await setup);
  }, HOOK_MS);
  // A hook that runs out of time leaves its work running while bun goes on to afterAll, so wait for
  // the setup here. One that failed has cleaned up and was reported by beforeAll.
  afterAll(async () => {
    const made = await setup?.catch(() => undefined);
    await made?.dispose();
  }, HOOK_MS);
}

/** What the console has printed during the running command */
interface Captured {
  output: string[];
}

/** Point the variables at folders below `root`; returns what puts the old values back. */
async function ownFolders(root: string): Promise<() => void> {
  const folders = { HOME: join(root, 'home'), TMPDIR: join(root, 'tmp') };
  const old = Object.keys(folders).map((name) => [name, process.env[name]] as const);
  for (const [name, folder] of Object.entries(folders)) {
    await mkdir(folder);
    process.env[name] = folder;
  }
  return () => {
    for (const [name, value] of old) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

async function createLossLab(): Promise<{ lab: LossLab; dispose(): Promise<void> }> {
  await initI18n('en');
  await i18n.changeLanguage('en');
  const captured: Captured = { output: [] };
  const record = (...args: unknown[]): void => {
    captured.output.push(args.join(' '));
  };
  const spies = [
    spyOn(codexInstaller, 'isCodexInstalled').mockReturnValue(true),
    spyOn(codexInstaller, 'installCodex').mockReturnValue(false),
    spyOn(codexInstaller, 'getCodexVersion').mockReturnValue(null),
    spyOn(selfUpdate, 'checkSelfUpdate').mockReturnValue({
      checked: false,
      updateAvailable: false,
      latestVersion: null,
      usedCache: false,
    }),
    spyOn(console, 'log').mockImplementation(record),
    spyOn(console, 'warn').mockImplementation(record),
    spyOn(console, 'error').mockImplementation(record),
    spyOn(console, 'info').mockImplementation(record),
  ];
  let root: string | undefined;
  let restoreFolders: (() => void) | undefined;
  const dispose = async (): Promise<void> => {
    _setRegistryDirForTesting(undefined);
    for (const spy of spies) spy.mockRestore();
    restoreFolders?.();
    if (root !== undefined) await removeFolder(root);
  };
  try {
    // Two steps, so that the folder is removed also when resolving its path fails
    root = await mkdtemp(join(tmpdir(), 'omcustom-loss-'));
    root = await realpath(root);
    restoreFolders = await ownFolders(root);
    return { lab: await prepareLab(root, captured), dispose };
  } catch (err) {
    // The setup error is the one to report; a cleanup error must not replace it
    await dispose().catch((cleanup) => console.error(cleanup));
    throw err;
  }
}

async function prepareLab(root: string, captured: Captured): Promise<LossLab> {
  _setRegistryDirForTesting(join(root, 'registry'));

  const inProject = async (
    project: string,
    run: () => Promise<string | null>
  ): Promise<CommandOutcome> => {
    captured.output = [];
    const cwd = spyOn(process, 'cwd').mockReturnValue(project);
    // A command that fails sets it, and the test run would end with it
    const { exitCode } = process;
    try {
      return { failure: await run(), output: captured.output };
    } finally {
      cwd.mockRestore();
      process.exitCode = exitCode ?? 0;
    }
  };
  const failedInit = (result: { failed?: true; errors?: string[] }): string | null =>
    result.failed ? [...(result.errors ?? []), ...captured.output].join('\n') : null;

  const init: Command = (project) =>
    inProject(project, async () => failedInit(await initCommand({ yes: true, lang: 'en' })));
  const templates = resolveTemplatePath('');
  const snapshotDir = join(root, 'snapshot');
  const snapshot: Command = (project) =>
    inProject(project, async () =>
      failedInit(await initCommand({ yes: true, lang: 'en', fromSnapshot: snapshotDir }))
    );
  const updateWith =
    (options: Partial<UpdateOptions> = {}): Command =>
    (project) =>
      inProject(project, async () => {
        const result = await update({ targetDir: project, ...options });
        printUpdateResults(result);
        const failed = [
          ...(result.error ? [result.error] : []),
          ...(result.failedComponents ?? []),
          ...(result.failedRepairs ?? []),
        ];
        return failed.length > 0 ? [...failed, ...result.warnings].join('\n') : null;
      });
  const doctorFix: Command = (project) =>
    inProject(project, async () => {
      await doctorCommand({ fix: true });
      return null;
    });

  const states: Record<FolderState, string> = {
    empty: join(root, 'state-empty'),
    installed: join(root, 'state-installed'),
    older: join(root, 'state-older'),
  };
  await mkdir(states.empty);
  await mkdir(states.installed);
  const installed = await init(states.installed);
  if (installed.failure !== null) throw new Error(installed.failure);
  await cp(states.installed, states.older, { recursive: true });
  await shippedByOlderVersion(states.older, [
    '.claude/agents/arch-documenter.md',
    '.claude/agents/lang-python-expert.md',
    '.claude/contexts/dev.md',
    '.claude/hooks/scripts/stuck-detector.sh',
    '.claude/rules/MUST-permissions.md',
    '.claude/rules/SHOULD-ecomode.md',
    '.claude/skills/dev-review/SKILL.md',
    '.claude/statusline.sh',
    'guides/agent-eval/README.md',
  ]);
  // A team snapshot also holds folders that init does not install
  await cp(states.installed, snapshotDir, { recursive: true });
  for (const folder of ['output-styles', 'config', 'profiles']) {
    await cp(join(templates, '.claude', folder), join(snapshotDir, '.claude', folder), {
      recursive: true,
    });
  }
  await writeFile(join(snapshotDir, 'CLAUDE.md'), '# Team instructions\n');

  let count = 0;
  const copyOf = async (prepared: string): Promise<string> => {
    const folder = join(root, `case-${++count}`);
    onTestFinished(() => removeFolder(folder), HOOK_MS);
    const project = join(folder, 'project');
    await mkdir(folder);
    await cp(prepared, project, { recursive: true });
    return project;
  };
  const instance: LossLab = {
    root,
    project: (state) => copyOf(states[state]),
    installed: states.installed,
    copyOf,
    init,
    snapshot,
    update: updateWith,
    doctorFix,
    run: (project, action) =>
      inProject(project, async () => {
        await action();
        return null;
      }),
  };
  return instance;
}
