/**
 * Project folders for the "no command loses a user's text" tests (#2128): an installed project, one
 * that an older version installed, and an empty one, plus the commands run on copies of them.
 *
 * `update --all` is not run from here: it needs projects under HOME, and skips others silently.
 */

import { afterAll, beforeAll, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import {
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
  /** A copy of the folder in this state, in a directory of its own */
  project(state: FolderState): Promise<string>;
  init: Command;
  snapshot: Command;
  update(options?: Partial<UpdateOptions>): Command;
  doctorFix: Command;
  /** Run anything in a project folder, with its output captured */
  run(project: string, action: () => Promise<void>): Promise<CommandOutcome>;
  dispose(): Promise<void>;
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

/** The lab of the running test file, see {@link useLossLab}. */
export let lab: LossLab;

/** One lab for all tests of the file that calls this. */
export function useLossLab(): void {
  beforeAll(async () => {
    lab = await createLossLab();
  });
  afterAll(() => lab.dispose());
}

export async function createLossLab(): Promise<LossLab> {
  await initI18n('en');
  await i18n.changeLanguage('en');
  let output: string[] = [];
  const record = (...args: unknown[]): void => {
    output.push(args.join(' '));
  };
  const spies = [
    spyOn(codexInstaller, 'isCodexInstalled').mockReturnValue(true),
    spyOn(codexInstaller, 'installCodex').mockReturnValue(false),
    spyOn(console, 'log').mockImplementation(record),
    spyOn(console, 'warn').mockImplementation(record),
    spyOn(console, 'error').mockImplementation(record),
    spyOn(console, 'info').mockImplementation(record),
  ];
  const root = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-loss-')));
  _setRegistryDirForTesting(join(root, 'registry'));

  const inProject = async (
    project: string,
    run: () => Promise<string | null>
  ): Promise<CommandOutcome> => {
    output = [];
    const cwd = spyOn(process, 'cwd').mockReturnValue(project);
    // A command that fails sets it, and the test run would end with it
    const { exitCode } = process;
    try {
      return { failure: await run(), output };
    } finally {
      cwd.mockRestore();
      process.exitCode = exitCode ?? 0;
    }
  };
  const failedInit = (result: { failed?: true; errors?: string[] }): string | null =>
    result.failed ? [...(result.errors ?? []), ...output].join('\n') : null;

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
  return {
    root,
    async project(state) {
      const project = join(root, `case-${++count}`, 'project');
      await mkdir(dirname(project));
      await cp(states[state], project, { recursive: true });
      return project;
    },
    init,
    snapshot,
    update: updateWith,
    doctorFix,
    run: (project, action) =>
      inProject(project, async () => {
        await action();
        return null;
      }),
    async dispose() {
      _setRegistryDirForTesting(undefined);
      for (const spy of spies) spy.mockRestore();
      await rm(root, { recursive: true, force: true });
    },
  };
}
