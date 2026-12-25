/**
 * No command replaces a user's text without keeping it (#2128). The table states, for every class
 * of path a command can write, where a user's text is afterwards; the property test edits random
 * files and runs random commands. Both also require that no step failed: a step that writes nothing
 * loses nothing either. The property test also gives files and folders random modes: nobody may read a
 * text afterwards, in its file or in a backup, who could not read it before.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { chmod, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { resolveTemplatePath } from '../../../src/utils/fs.js';
import {
  type Command,
  type CommandOutcome,
  contentsBelow,
  createLossLab,
  type FolderState,
  filesBelow,
  isAsPrivate,
  LOCKFILE,
  type LossLab,
  put,
  readersOf,
  sha256,
} from '../../helpers/loss-lab.js';

/**
 * `kept`: untouched. `merged`: rewritten, the text is still in the file. `saved`: replaced, the text
 * is in a backup. `lost`: documented (README and docs/guide/commands.md).
 */
type Fate = 'kept' | 'merged' | 'saved' | 'lost';

interface PathClass {
  path: string;
  /** Per command; `update` in a folder without records, then in an installed one */
  init: Fate;
  snapshot: Fate;
  update: [Fate, Fate];
  /** Only where `--force-overwrite-all` differs from `update` in an installed folder */
  overwriteAll?: Fate;
}

const shipped = (path: string): PathClass => ({
  path,
  init: 'saved',
  snapshot: 'saved',
  update: ['saved', 'saved'],
});
const own = (path: string, init: Fate = 'saved'): PathClass => ({
  path,
  init,
  snapshot: 'kept',
  update: ['kept', 'kept'],
});

const CLASSES: Record<string, PathClass> = {
  'rule MUST': {
    ...shipped('.claude/rules/MUST-safety.md'),
    update: ['saved', 'kept'],
    overwriteAll: 'saved',
  },
  rule: shipped('.claude/rules/SHOULD-ecomode.md'),
  'rules index': shipped('.claude/rules/index.yaml'),
  agent: shipped('.claude/agents/lang-python-expert.md'),
  'agent soul': shipped('.claude/agents/souls/lang-golang-expert.soul.md'),
  skill: shipped('.claude/skills/dev-review/SKILL.md'),
  'package-scope skill': {
    ...shipped('.claude/skills/npm-publish/SKILL.md'),
    snapshot: 'kept',
  },
  guide: shipped('guides/agent-eval/README.md'),
  'top-level guide file': shipped('guides/index.yaml'),
  'hooks.json': shipped('.claude/hooks/hooks.json'),
  'hook script': shipped('.claude/hooks/scripts/stuck-detector.sh'),
  context: shipped('.claude/contexts/dev.md'),
  statusline: shipped('.claude/statusline.sh'),
  schema: shipped('.claude/schemas/tool-inputs.json'),
  'tests/tsconfig.json': {
    path: 'tests/tsconfig.json',
    init: 'saved',
    snapshot: 'kept',
    update: ['kept', 'kept'],
  },
  'settings.json': {
    path: '.claude/settings.json',
    init: 'merged',
    snapshot: 'saved',
    update: ['kept', 'kept'],
  },
  'settings.local.json': {
    path: '.claude/settings.local.json',
    init: 'merged',
    snapshot: 'saved',
    update: ['merged', 'kept'],
  },
  'CLAUDE.md': {
    path: 'CLAUDE.md',
    init: 'saved',
    snapshot: 'saved',
    update: ['merged', 'merged'],
  },
  '.mcp.json': own('.mcp.json', 'kept'),
  '.gitignore': own('.gitignore', 'kept'),
  'AGENTS.md': own('AGENTS.md', 'kept'),
  'own test': own('tests/own.test.ts', 'kept'),
  'own agent': own('.claude/agents/my-own.md'),
  'own skill': own('.claude/skills/my-own/SKILL.md'),
  'own guide': own('guides/my-own/README.md'),
  'nested CLAUDE.md': own('guides/agent-eval/CLAUDE.md'),
  'agent memory': own('.claude/agent-memory/x/MEMORY.md', 'kept'),
  'output style': { ...own('.claude/output-styles/korean-engineer.md'), snapshot: 'saved' },
  config: { ...own('.claude/config/required-plugins.json'), snapshot: 'saved' },
  profile: { ...own('.claude/profiles/minimal.json'), snapshot: 'saved' },
  'deprecated file': {
    path: '.claude/rules/SHOULD-agent-teams.md',
    init: 'saved',
    snapshot: 'kept',
    update: ['saved', 'saved'],
  },
  'install-hooks.sh': {
    path: '.claude/install-hooks.sh',
    init: 'saved',
    snapshot: 'kept',
    update: ['saved', 'saved'],
  },
  'retired file': own('guides/java21/index.yaml'),
  // Deleted without a backup on purpose (README, "Legacy RTK retirement")
  'RTK leftover': {
    path: '.claude/skills/rtk-exec/SKILL.md',
    init: 'saved',
    snapshot: 'kept',
    update: ['lost', 'lost'],
  },
};

/** Template folders and root files that a command writes, by the first class above that covers one */
const COVERED = [
  ...['rules', 'agents', 'skills', 'hooks', 'contexts', 'schemas'].map(
    (name) => `.claude/${name}/`
  ),
  ...['output-styles', 'config', 'profiles'].map((name) => `.claude/${name}/`),
  '.claude/statusline.sh',
  '.claude/settings.json',
  'guides/',
  'tests/tsconfig.json',
];

const SLOW_TEST_MS = 180_000;
const COMPONENTS = {
  rules: ['.claude/rules/'],
  agents: ['.claude/agents/'],
  skills: ['.claude/skills/'],
  guides: ['guides/'],
  hooks: ['.claude/hooks/', '.claude/settings'],
  contexts: ['.claude/contexts/'],
} as const;

let lab: LossLab;

beforeAll(async () => {
  lab = await createLossLab();
});
afterAll(() => lab.dispose());

/** Add `text` to a file (made when it is missing) in a way its format allows. */
async function plant(project: string, path: string, text: string): Promise<string> {
  const before = await readFile(join(project, path), 'utf-8').catch(() => null);
  let content: string;
  if (path.endsWith('.json')) {
    const data = before === null ? {} : JSON.parse(before);
    content = `${JSON.stringify({ ...data, _note: text }, null, 2)}\n`;
  } else {
    content = `${before ?? ''}\n# ${text}\n`;
  }
  await put(project, path, content);
  return content;
}

function fateOf(
  contents: ReadonlyMap<string, string>,
  path: string,
  text: string,
  planted: string
): { fate: Fate; backups: string[] } {
  const holding = [...contents].filter(([, content]) => content.includes(text)).map(([p]) => p);
  const live = contents.get(path);
  let fate: Fate = holding.length > 0 ? 'saved' : 'lost';
  if (holding.includes(path)) {
    fate = live === Buffer.from(planted).toString('latin1') ? 'kept' : 'merged';
  }
  return { fate, backups: holding.filter((p) => p !== path) };
}

async function runTable(
  state: 'without records' | 'installed' | 'older',
  command: Command,
  expected: (row: PathClass) => Fate
): Promise<{ outcome: CommandOutcome; project: string }> {
  const project = await lab.project(state === 'without records' ? 'empty' : state);
  const planted = new Map<string, string>();
  for (const [name, { path }] of Object.entries(CLASSES)) {
    planted.set(name, await plant(project, path, `TEXT(${name})`));
  }

  const outcome = await command(project);

  expect(outcome.failure).toBeNull();
  const actual: Record<string, Fate> = {};
  const wanted: Record<string, Fate> = {};
  const contents = await contentsBelow(project);
  for (const [name, row] of Object.entries(CLASSES)) {
    const found = fateOf(contents, row.path, `TEXT(${name})`, planted.get(name) ?? '');
    actual[name] = found.fate;
    wanted[name] = expected(row);
    // Nothing in a backup may load as an instruction file
    for (const path of found.backups) expect(path).not.toMatch(/(^|\/)(CLAUDE|AGENTS)\.md$/i);
  }
  expect(actual).toEqual(wanted);
  return { outcome, project };
}

describe('where a text ends up', () => {
  it('names every kind of file the templates hold', async () => {
    const templates = resolveTemplatePath('');
    const found = [
      ...(await filesBelow(join(templates, '.claude'))).map((path) => `.claude/${path}`),
      ...(await filesBelow(join(templates, 'guides'))).map((path) => `guides/${path}`),
      ...(await filesBelow(join(templates, 'tests'))).map((path) => `tests/${path}`),
    ];
    expect(found.filter((path) => !COVERED.some((known) => path.startsWith(known)))).toEqual([]);
  });

  type State = 'without records' | 'installed' | 'older';
  const states: State[] = ['without records', 'installed', 'older'];
  const at = (state: State) => (state === 'without records' ? 0 : 1);

  it.each(states)(
    'init, %s',
    async (state) => {
      await runTable(state, lab.init, (row) => {
        // The merge changes nothing in an installed project
        if (state !== 'without records' && row.init === 'merged') return 'kept';
        return row.init;
      });
    },
    SLOW_TEST_MS
  );

  it.each(states)(
    'init --from-snapshot, %s',
    async (state) => {
      await runTable(state, lab.snapshot, (row) => row.snapshot);
    },
    SLOW_TEST_MS
  );

  it.each(states)(
    'update, %s',
    async (state) => {
      await runTable(state, lab.update(), (row) => row.update[at(state)]);
    },
    SLOW_TEST_MS
  );

  it.each(states)(
    'update --force, %s',
    async (state) => {
      await runTable(state, lab.update({ force: true }), (row) =>
        row.path === 'CLAUDE.md' ? 'saved' : row.update[at(state)]
      );
    },
    SLOW_TEST_MS
  );

  it.each(states)(
    'update --force-overwrite-all, %s',
    async (state) => {
      await runTable(state, lab.update({ forceOverwriteAll: true }), (row) =>
        at(state) === 1 ? (row.overwriteAll ?? row.update[1]) : row.update[0]
      );
    },
    SLOW_TEST_MS
  );

  it.each(
    states.flatMap((state) =>
      (Object.keys(COMPONENTS) as (keyof typeof COMPONENTS)[]).map(
        (name): [keyof typeof COMPONENTS, State] => [name, state]
      )
    )
  )(
    'update --%s, %s',
    async (component, state) => {
      const covers = (path: string): boolean =>
        COMPONENTS[component].some((prefix) => path.startsWith(prefix));
      await runTable(state, lab.update({ components: [component] }), (row) => {
        if (row.update[0] === 'lost') return 'lost';
        // Deprecated files are only looked at by a full update
        if (row === CLASSES['deprecated file'] || !covers(row.path)) return 'kept';
        return row.update[at(state)];
      });
    },
    SLOW_TEST_MS
  );

  it.each(states)(
    'doctor --fix and update --dry-run change nothing here, %s',
    async (state) => {
      for (const command of [lab.update({ dryRun: true }), lab.doctorFix]) {
        const { outcome } = await runTable(state, command, () => 'kept').catch((err) => {
          // Without any registered hook, doctor registers them: a merge
          if (command !== lab.doctorFix || state !== 'without records') throw err;
          return { outcome: { failure: null } };
        });
        expect(outcome.failure).toBeNull();
      }
    },
    SLOW_TEST_MS
  );

  it(
    'CLAUDE.md: update replaces the text between the markers, which --force and init save',
    async () => {
      const inside = async (command: Command): Promise<string[]> => {
        const project = await lab.project('installed');
        const doc = await readFile(join(project, 'CLAUDE.md'), 'utf-8');
        await put(project, 'CLAUDE.md', doc.replace('\n', '\nINSIDE THE MARKERS\n'));
        expect((await command(project)).failure).toBeNull();
        return [...(await contentsBelow(project))]
          .filter(([, content]) => content.includes('INSIDE THE MARKERS'))
          .map(([path]) => path);
      };
      expect(await inside(lab.update())).toEqual([]);
      expect(await inside(lab.update({ force: true }))).toHaveLength(1);
      expect(await inside(lab.init)).toHaveLength(1);
      expect(await inside(lab.snapshot)).toHaveLength(1);
    },
    SLOW_TEST_MS
  );
});

/** A repeatable stream of numbers in [0, 1) */
function generator(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

/** The lockfile of an older version took some edited files for shipped ones. */
async function misrecord(project: string, paths: readonly string[]): Promise<void> {
  const lock = JSON.parse(await readFile(join(project, LOCKFILE), 'utf-8'));
  for (const path of paths) {
    const content = await readFile(join(project, path));
    if (lock.files[path]) {
      lock.files[path] = {
        ...lock.files[path],
        templateHash: sha256(content),
        size: content.length,
      };
    }
  }
  await put(project, LOCKFILE, JSON.stringify(lock, null, 2));
}

describe('random edits and random commands', () => {
  /** More folders for a thorough run: OMCUSTOM_LOSS_FOLDERS=240 */
  const FOLDERS = Number(process.env.OMCUSTOM_LOSS_FOLDERS ?? 12);
  const SEED = Number(process.env.OMCUSTOM_LOSS_SEED ?? 2128);
  const STATES: FolderState[] = ['empty', 'installed', 'older'];

  const editableFiles = async (): Promise<string[]> => {
    const templates = resolveTemplatePath('');
    return [
      ...(await filesBelow(join(templates, '.claude'))).map((path) => `.claude/${path}`),
      ...(await filesBelow(join(templates, 'guides'))).map((path) => `guides/${path}`),
      'tests/tsconfig.json',
      '.claude/agents/my-own.md',
      'guides/my-own/README.md',
      'guides/agent-eval/CLAUDE.md',
    ];
  };
  const commandsOf = (l: LossLab): [string, Command][] => [
    ['init', l.init],
    ['init --from-snapshot', l.snapshot],
    ['update', l.update()],
    ['update --force', l.update({ force: true })],
    ['update --force-overwrite-all', l.update({ forceOverwriteAll: true })],
    ['update --agents', l.update({ components: ['agents'] })],
    ['update --guides', l.update({ components: ['guides'] })],
    ['update --rules --skills', l.update({ components: ['rules', 'skills'] })],
    ['doctor --fix', l.doctorFix],
  ];

  /** Give some of the files and their folders another mode; who can read each text then. */
  async function randomModes(
    project: string,
    texts: readonly [string, string][],
    random: () => number
  ): Promise<Map<string, string>> {
    const oneOf = (modes: readonly number[]): number =>
      modes[Math.floor(random() * modes.length)] ?? 0o600;
    for (const [path] of texts) {
      const full = join(project, path);
      if (random() < 0.4) await chmod(full, oneOf([0o600, 0o640, 0o604, 0o664]));
      if (random() < 0.1) await chmod(dirname(full), oneOf([0o700, 0o750]));
    }
    const readers = new Map<string, string>();
    for (const [path, text] of texts) readers.set(text, await readersOf(project, path));
    return readers;
  }

  /** The files with a text that somebody can read now who could not before. */
  async function openedFiles(
    project: string,
    contents: ReadonlyMap<string, string>,
    readers: ReadonlyMap<string, string>
  ): Promise<string[]> {
    const opened: string[] = [];
    for (const [path, content] of contents) {
      for (const [text] of content.matchAll(/TEXT\(\d+\.\d+\)/g)) {
        if (!(await isAsPrivate(project, path, readers.get(text) ?? 'go'))) opened.push(path);
      }
    }
    return opened;
  }

  /** Edit files of one folder and run commands in it; how many edited files were replaced. */
  async function check(n: number, random: () => number, files: readonly string[]): Promise<number> {
    const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)] as T;
    const state = STATES[n % STATES.length] ?? 'empty';
    const project = await lab.project(state);
    // Now and then only files outside .claude/, which init then leaves in place
    const from = n % 5 === 4 ? files.filter((path) => !path.startsWith('.claude/')) : files;
    const share = 0.02 + random() * 0.3;
    const texts: [string, string][] = [];
    for (const path of from) {
      if (random() >= share) continue;
      const text = `TEXT(${n}.${texts.length})`;
      await plant(project, path, text);
      texts.push([path, text]);
    }
    if (state === 'older') {
      const recorded = texts.map(([path]) => path).filter(() => random() < 0.5);
      await misrecord(project, recorded);
    }

    const readers = await randomModes(project, texts, random);

    const sequence = Array.from({ length: 1 + Math.floor(random() * 4) }, () =>
      pick(commandsOf(lab))
    );
    const names = sequence.map(([name]) => name).join(', then ');
    const label = `seed ${SEED}, folder ${n} (${state}): ${names}`;
    for (const [name, command] of sequence) {
      // A shell can set any of them
      const umask = process.umask(pick([0o022, 0o002, 0o077]));
      const { failure } = await command(project).finally(() => process.umask(umask));
      if (failure !== null) throw new Error(`${label}: ${name} failed: ${failure}`);
    }

    const contents = await contentsBelow(project);
    const all = [...contents.values()].join('\n');
    const lost = texts.filter(([, text]) => !all.includes(text)).map(([path]) => path);
    expect({ label, lost }).toEqual({ label, lost: [] });
    const opened = await openedFiles(project, contents, readers);
    expect({ label, opened }).toEqual({ label, opened: [] });
    return texts.filter(([path, text]) => !contents.get(path)?.includes(text)).length;
  }

  it(
    'every text is found afterwards',
    async () => {
      const files = await editableFiles();
      const random = generator(SEED);
      let replaced = 0;
      for (let n = 0; n < FOLDERS; n++) replaced += await check(n, random, files);
      // The commands did replace edited files
      expect(replaced).toBeGreaterThan(FOLDERS);
    },
    Math.max(SLOW_TEST_MS, FOLDERS * 5_000)
  );
});
