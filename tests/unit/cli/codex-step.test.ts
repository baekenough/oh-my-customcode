/**
 * The last step of `init` and `update`: a missing Codex CLI. Every case runs the real CLI entry, on a PATH
 * whose `which`, `npm` and `brew` are stand-ins: no installer ever runs. The stand-in for npm
 * notes what it was called with and which projects were locked at that moment.
 */

import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { installMissingCodex } from '../../../src/cli/codex-step.js';
import type { InstallerDeps } from '../../../src/core/codex-installer.js';
import { LOCK_FILE } from '../../../src/core/project-lock.js';
import { i18n, initI18n } from '../../../src/i18n/index.js';
import { endGroup, waitFor } from '../../helpers/wait-for.js';

const CLI = resolve(import.meta.dir, '../../../src/cli/index.ts');
const AGENT = '.claude/agents/lang-python-expert.md';
const CALL = 'npm install -g @openai/codex';
const SUCCESS = 'Successfully initialized';
const SLOW_TEST_MS = 120_000;
/** For each of the two waits of a run: both together stay below the limit of the test */
const WAIT_MS = 50_000;
const asRoot = process.getuid?.() === 0;

/** What npm does after its call was noted. `$LOG` and `$BIN` are set. */
const NPM = {
  installs: `printf '#!/bin/sh\\n' > "$BIN/codex"; chmod 755 "$BIN/codex"`,
  fails: 'exit 1',
  // Cleans up at Ctrl+C and ends by the same signal, as npm does; ends by itself after a while
  waits: `trap 'trap "" INT; sleep 0.5; echo cleaned >> "$LOG"; trap - INT; kill -INT $$' INT
: > "$LOG.ready"
i=0; while [ $i -lt 200 ]; do sleep 0.1; i=$((i+1)); done; echo finished >> "$LOG"`,
};

let root: string;
/** An up-to-date installation, copied for each case */
let installed: string;
let version: string;
let count = 0;

interface Place {
  folder: string;
  projects: string[];
  /** Calls of brew and npm, with what was locked */
  log: () => Promise<string[]>;
  /** What `which` was asked for */
  asked: () => Promise<string[]>;
  run: (options: { args: string[]; cwd?: string; env?: NodeJS.ProcessEnv }) => Promise<Outcome>;
}
interface Outcome {
  exit: number | string | null;
  lines: string[];
  /** The log at the moment when omcustom ended */
  log: string[];
}

/** A folder with these projects, all registered, and with stand-ins of its own. */
async function place(npm: keyof typeof NPM, ...names: string[]): Promise<Place> {
  const folder = join(root, `case-${++count}`);
  const bin = join(folder, 'bin');
  const logFile = join(folder, 'log');
  await mkdir(bin, { recursive: true });
  const askedFile = join(folder, 'asked');
  for (const file of [logFile, askedFile]) await writeFile(file, '');
  const note = (name: string): string =>
    `#!/bin/sh\nLOG='${logFile}'; BIN='${bin}'\n` +
    `echo "${name} $*" >> "$LOG"\n` +
    `for f in '${folder}'/*/${LOCK_FILE}; do [ -e "$f" ] && echo "locked $f" >> "$LOG"; done\n`;
  const programs = {
    which: `#!/bin/sh\necho "$1" >> '${askedFile}'\n[ -x '${bin}'/"$1" ]\n`,
    npm: `${note('npm')}${NPM[npm]}\n`,
    brew: `${note('brew')}exit 1\n`,
  };
  for (const [name, text] of Object.entries(programs)) {
    await writeFile(join(bin, name), text, { mode: 0o755 });
  }
  const projects = names.map((name) => join(folder, name));
  for (const project of projects) await cp(installed, project, { recursive: true });
  const registry = join(folder, '.registry');
  await mkdir(registry);
  const now = new Date().toISOString();
  const entry = { version, installedAt: now, updatedAt: now };
  await writeFile(
    join(registry, 'projects.json'),
    JSON.stringify({ projects: Object.fromEntries(projects.map((path) => [path, entry])) })
  );

  const linesOf = async (file: string): Promise<string[]> =>
    (await readFile(file, 'utf-8')).split('\n').filter((line) => line !== '');
  const readLog = (): Promise<string[]> => linesOf(logFile);
  const { CI: _, GITHUB_ACTIONS: __, TF_BUILD: ___, NODE_ENV, BUN_ENV, ...rest } = process.env;
  return {
    folder,
    projects,
    log: readLog,
    asked: () => linesOf(askedFile),
    run: async ({ args, cwd = projects[0] ?? folder, env = {} }) => {
      // A group of its own: that is who gets Ctrl+C
      const child = spawn(process.execPath, [CLI, '--skip-version-check', ...args], {
        cwd,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...rest,
          PATH: `${bin}:${process.env.PATH}`,
          HOME: folder,
          LANG: 'en_US.UTF-8',
          OMCUSTOM_REGISTRY_DIR: registry,
          OMCUSTOM_SKIP_SELF_UPDATE: 'true',
          OMCUSTOM_SKIP_PREFLIGHT: 'true',
          BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(root, 'transpiled'),
          ...env,
        },
      });
      let output = '';
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding('utf8').on('data', (text: string) => {
          output += text;
        });
      }
      const isRunning = () => child.exitCode === null && child.signalCode === null;
      let ended: Omit<Outcome, 'lines'> | undefined;
      child.on('exit', async (code, signal) => {
        ended = { exit: signal ?? code, log: await readLog() };
      });
      let isClosed = false;
      child.on('close', () => {
        isClosed = true;
      });
      try {
        if (npm === 'waits') {
          const ready = `${logFile}.ready`; // npm runs, and its trap is set
          await waitFor(() => existsSync(ready) || !isRunning(), 'the start of npm', WAIT_MS);
          if (isRunning()) endGroup(child, 'SIGINT');
        }
        await waitFor(() => ended !== undefined && isClosed, 'the end of omcustom', WAIT_MS);
      } finally {
        if (isRunning()) endGroup(child);
      }
      const { exit, log } = ended as Omit<Outcome, 'lines'>;
      return { exit, log, lines: output.split('\n').filter((line) => line.trim() !== '') };
    },
  };
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-codex-step-')));
  installed = join(root, 'installed');
  await mkdir(installed);
  const { run } = await place('fails');
  expect((await run({ args: ['init', '--yes', '--lang', 'en'], cwd: installed })).exit).toBe(0);
  ({ version } = JSON.parse(await readFile(join(installed, '.omcustomrc.json'), 'utf-8')));
}, SLOW_TEST_MS);
afterAll(() => rm(root, { recursive: true, force: true }));

/** Without the paths, which have the name of this test in them */
const codexLines = ({ lines }: Outcome): string[] =>
  lines.filter((line) => /codex/i.test(line.replaceAll(root, '')));
const INIT = ['init', '--yes', '--lang', 'en'];

async function emptyFolder({ folder }: Place): Promise<string> {
  const project = join(folder, 'new');
  await mkdir(project);
  return project;
}

describe('init', () => {
  it(
    'installs Codex when the project is free again, and its own outcome is still the last line',
    async () => {
      const here = await place('installs');
      const outcome = await here.run({ args: INIT, cwd: await emptyFolder(here) });
      expect(outcome).toMatchObject({ exit: 0, log: [CALL] });
      expect(codexLines(outcome).at(0)).toContain('about 150 MB');
      expect(codexLines(outcome).at(-1)).toContain('Codex CLI installed');
      expect(outcome.lines.at(-1)).toContain(SUCCESS);
    },
    SLOW_TEST_MS
  );

  it(
    'says nothing about Codex in a CI run, and does not look for it',
    async () => {
      const here = await place('fails');
      const cwd = await emptyFolder(here);
      const outcome = await here.run({ args: INIT, cwd, env: { CI: 'true' } });
      expect(outcome).toMatchObject({ exit: 0, log: [] });
      expect(codexLines(outcome)).toEqual([]);
      expect(await here.asked()).toEqual([]);
    },
    SLOW_TEST_MS
  );

  it(
    'leaves Codex out for a rollback',
    async () => {
      const here = await place('fails', 'a');
      const outcome = await here.run({ args: ['init', '--rollback'] });
      expect(outcome).toMatchObject({ exit: 0, log: [] });
      expect(codexLines(outcome)).toEqual([]);
    },
    SLOW_TEST_MS
  );

  it(
    'leaves Codex out for a snapshot',
    async () => {
      const here = await place('fails', 'snapshot');
      const args = [...INIT, '--from-snapshot', here.projects[0] as string];
      const outcome = await here.run({ args, cwd: await emptyFolder(here) });
      expect(outcome).toMatchObject({ exit: 0, log: [] });
    },
    SLOW_TEST_MS
  );

  it(
    'leaves Codex out when it finished with errors',
    async () => {
      const here = await place('fails', 'a');
      const settings = join(here.projects[0] as string, '.claude/settings.json');
      await writeFile(settings, '{"env": "text"}');
      const outcome = await here.run({ args: INIT });
      expect(outcome).toMatchObject({ exit: 1, log: [] });
      expect(outcome.lines.at(-1)).toContain('with errors');
    },
    SLOW_TEST_MS
  );
});

describe('update', () => {
  it(
    'installs Codex after the report, with no project locked; a failure is no failure of the update',
    async () => {
      const here = await place('fails', 'a');
      const outcome = await here.run({ args: ['update'] });
      expect(outcome).toMatchObject({ exit: 0, log: [CALL] });
      const report = outcome.lines.findIndex((line) => line.includes('Update complete'));
      const step = outcome.lines.findIndex((line) => line.includes('about 150 MB'));
      expect(report).toBeGreaterThan(-1);
      expect(step).toBeGreaterThan(report);
      expect(outcome.lines.at(-1)).toContain(`To install it yourself: ${CALL}`);
    },
    SLOW_TEST_MS
  );

  it(
    '--all: one try for three projects, after the last one',
    async () => {
      const here = await place('fails', 'a', 'b', 'c');
      const outcome = await here.run({ args: ['update', '--all'], cwd: here.folder });
      expect(outcome).toMatchObject({ exit: 0, log: [CALL] });
      const done = outcome.lines.findIndex((line) => line.includes('0 failed'));
      expect(done).toBeGreaterThan(-1);
      expect(outcome.lines.findIndex((line) => line.includes('about 150 MB'))).toBe(done + 1);
    },
    SLOW_TEST_MS
  );

  it(
    'not when the update stopped before it changed anything',
    async () => {
      const here = await place('fails', 'a');
      await writeFile(join(here.projects[0] as string, '.omcustomrc.json'), '{ not json');
      expect(await here.run({ args: ['update'] })).toMatchObject({ exit: 1, log: [] });
    },
    SLOW_TEST_MS
  );

  it.skipIf(asRoot)(
    'a project with a failure does not count, one without is enough',
    async () => {
      const here = await place('fails', 'a', 'b');
      const broken = join(here.projects[0] as string, AGENT);
      await writeFile(broken, 'MY TEXT');
      await chmod(broken, 0o444);
      expect(await here.run({ args: ['update'] })).toMatchObject({ exit: 1, log: [] });
      const all = await here.run({ args: ['update', '--all'], cwd: here.folder });
      expect(all).toMatchObject({ exit: 1, log: [CALL] });
    },
    SLOW_TEST_MS
  );

  it(
    'not on a dry run, in a CI run, in the source project, or for a folder without an installation',
    async () => {
      const here = await place('fails', 'a');
      const [project = ''] = here.projects;
      const runs = [
        await here.run({ args: ['update', '--dry-run'] }),
        await here.run({ args: ['update'], env: { GITHUB_ACTIONS: 'true' } }),
      ];
      await writeFile(join(project, 'package.json'), '{"name": "oh-my-customcode"}');
      runs.push(await here.run({ args: ['update'] }));
      // Still registered
      await rm(project, { recursive: true });
      await mkdir(project);
      runs.push(await here.run({ args: ['update', '--all'] }));
      expect(runs.map(({ exit }) => exit)).toEqual([0, 0, 0, 0]);
      expect(runs.flatMap(codexLines)).toEqual([]);
      expect(await here.log()).toEqual([]);
    },
    SLOW_TEST_MS
  );
});

describe('Ctrl+C while npm installs', () => {
  it.each([
    ['init', INIT, SUCCESS],
    ['update', ['update'], 'The installation was stopped'],
  ])(
    '%s waits until npm has cleaned up, says that it was stopped, and ends with 0',
    async (_name, args, last) => {
      const here = await place('waits', 'a');
      const cwd = args[0] === 'init' ? await emptyFolder(here) : here.projects[0];
      const outcome = await here.run({ args, cwd });
      expect(outcome).toMatchObject({ exit: 0, log: [CALL, 'cleaned'] });
      expect(codexLines(outcome).at(-1)).toContain(`was stopped. To install it yourself: ${CALL}`);
      expect(codexLines(outcome).join('\n')).not.toMatch(/fail|still no/i);
      expect(outcome.lines.at(-1)).toContain(last);
    },
    SLOW_TEST_MS
  );
});

describe('installMissingCodex', () => {
  /** What it says on `system`, outside of a test run. `calls`: every program that it starts */
  async function saidOn(
    system: NodeJS.Platform,
    isInstalled: boolean,
    calls: string[] = []
  ): Promise<string[]> {
    const names = ['CI', 'GITHUB_ACTIONS', 'TF_BUILD', 'NODE_ENV', 'BUN_ENV'];
    const saved = names.map((name) => [name, process.env[name]] as const);
    const said: string[] = [];
    await initI18n('en');
    await i18n.changeLanguage('en');
    const log = spyOn(console, 'log').mockImplementation((line: string) => void said.push(line));
    let isThere = isInstalled;
    const deps: InstallerDeps = {
      getPlatform: () => system,
      ask: (command, args) => {
        calls.push([command, ...args].join(' '));
        if (isThere) return '/bin/codex';
        throw new Error('not found');
      },
      exec: (command, args) => {
        calls.push([command, ...args].join(' '));
        isThere = true;
      },
    };
    for (const name of names) delete process.env[name];
    // Should it start something past `deps`, there is no npm to be found
    const { PATH } = process.env;
    process.env.PATH = join(root, 'nothing');
    try {
      installMissingCodex(deps);
    } finally {
      process.env.PATH = PATH;
      for (const [name, value] of saved) if (value !== undefined) process.env[name] = value;
      log.mockRestore();
    }
    return said;
  }

  it('on another system: says how to install it, and does not claim to do it', async () => {
    const calls: string[] = [];
    const [said = '', ...more] = await saidOn('win32', false, calls);
    expect(said).toContain('does not install it on win32');
    expect(said).toContain(CALL);
    expect(more).toEqual([]);
    expect(calls).toEqual(['which codex']);
  });

  it.each([
    'darwin',
    'linux',
  ] as const)('on %s, whatever this machine is: looks once, installs once, looks once more', async (system) => {
    const calls: string[] = [];
    const said = await saidOn(system, false, calls);
    expect(calls).toEqual(['which codex', CALL, 'which codex']);
    expect(said.at(-1)).toContain('Codex CLI installed');
  });

  it('is silent when codex is there', async () => {
    for (const system of ['win32', 'linux'] as const) {
      const calls: string[] = [];
      expect(await saidOn(system, true, calls)).toEqual([]);
      expect(calls).toEqual(['which codex']);
    }
  });
});
