/**
 * A private text stays private: with a marked text in every kind of private place, no command
 * brings it into a snapshot (content, name, size or hash) or prints it, also when the file is
 * damaged and the command has to say so.
 */

import { describe, expect, it, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmod, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Command as Program } from 'commander';
import { doctorCommand } from '../../../src/cli/doctor.js';
import { listCommand } from '../../../src/cli/list.js';
import { projectsCommand } from '../../../src/cli/projects.js';
import { securityCommand } from '../../../src/cli/security.js';
import { syncCommand } from '../../../src/cli/sync.js';
import { updateCommand } from '../../../src/cli/update.js';
import { exportSnapshot, syncCheck } from '../../../src/core/sync.js';
import { contentsBelow, LOCKFILE, lab, put, useLossLab } from '../../helpers/loss-lab.js';

const SLOW_TEST_MS = 180_000;
const LOCAL_SETTINGS = '.claude/settings.local.json';
/** In every private text, also as the first word, which some parsers quote. */
const CANARY = 'CANARYFAKE';
/** In the names below private folders. */
const NAME = 'canaryname';

/** Private places of a project; the text of each one is different, so that a hash tells which. */
const PRIVATE = [
  '.env',
  '.env.local',
  'keys/server.pem',
  '.git/config',
  `private/${NAME}.md`,
  '.claude/.env',
  '.claude/.ENV.local',
  '.claude/tls.key',
  '.claude/skills/dev-review/.env',
  `.claude/skills/dev-review/.git/${NAME}`,
  '.claude/rules/id_rsa',
  '.claude/settings.local.json',
  '.claude/hooks/Settings.Local.json',
  `.claude/agent-memory/x/${NAME}.md`,
  `.claude/agent-memory-local/x/${NAME}.md`,
  `.claude/outputs/sessions/${NAME}.md`,
  `.claude/skills/dev-review/Outputs/${NAME}.md`,
  'guides/golang/.env.production',
  'guides/store.P12',
];
/** Links of ordinary names to private places. */
const LINKS: Record<string, string> = {
  '.claude/rules/one.md': '../../.env',
  '.claude/agents/two.md': '../settings.local.json',
  '.claude/agents/three.md': `../agent-memory/x/${NAME}.md`,
  '.claude/skills/four': '../../private',
  '.claude/skills/dev-review/five.md': '../../rules/id_rsa',
  'guides/six': '../.git',
  'guides/golang/seven.md': '../../keys/server.pem',
};
const textOf = (path: string): string => `${CANARY} in ${path}\n`;
const contentOf = (path: string): string =>
  path.endsWith('.json') ? JSON.stringify({ env: { T: textOf(path) } }) : textOf(path);

async function withPrivatePlaces(): Promise<string> {
  const project = await lab.project('older');
  for (const path of PRIVATE) await put(project, path, contentOf(path));
  for (const [path, to] of Object.entries(LINKS)) await symlink(to, join(project, path));
  return project;
}

/** Everything that a command prints, also past the console, and whether it asked to exit. */
async function printed(project: string, action: () => Promise<unknown>): Promise<string> {
  const direct: string[] = [];
  const record = (...args: unknown[]): never => {
    direct.push(args.map(String).join(' '));
    return true as never;
  };
  const spies = [
    spyOn(process.stdout, 'write').mockImplementation(record),
    spyOn(process.stderr, 'write').mockImplementation(record),
    spyOn(process, 'emitWarning').mockImplementation(record),
    spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exit');
    }),
  ];
  try {
    const { output } = await lab.run(project, async () => {
      // What a command throws is printed by the program
      await action().catch((err: Error) => direct.push(`${err.message}\n${err.stack}`));
    });
    return [...output, ...direct].join('\n');
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

async function sync(...args: string[]): Promise<void> {
  const program = new Program().exitOverride();
  syncCommand(program);
  await program.parseAsync(['node', 'omcustom', 'sync', ...args]);
}

const COMMANDS: [string, (project: string) => Promise<unknown>][] = [
  ['init', (project) => print(lab.init(project))],
  ['init --from-snapshot', (project) => print(lab.snapshot(project))],
  ['update', () => updateCommand({})],
  ['update --dry-run', () => updateCommand({ dryRun: true })],
  ['update --force --backup', () => updateCommand({ force: true, backup: true })],
  ['update --all', () => updateCommand({ all: true })],
  ['doctor', () => doctorCommand({})],
  ['doctor --fix', () => doctorCommand({ fix: true })],
  ['sync', () => sync()],
  ['sync --export', () => sync('--export', join(process.cwd(), '../target'))],
  ['list', () => listCommand('all', {})],
  ['projects', () => projectsCommand({})],
  ['security', () => securityCommand({})],
];
/** The lab starts a new record for its own commands: hand it over to the outer one. */
async function print(run: ReturnType<typeof lab.init>): Promise<void> {
  const { output, failure } = await run;
  process.stdout.write([...output, failure ?? ''].join('\n'));
}

describe('a snapshot', () => {
  useLossLab();

  const targets: [string, boolean][] = [
    ['a new folder', false],
    ['an earlier export', true],
  ];
  it.each(targets)(
    'in %s holds no private text, no name, no size and no hash of one',
    async (_where, isAgain) => {
      const project = await withPrivatePlaces();
      const target = join(dirname(project), 'target');
      if (isAgain) expect((await exportSnapshot(project, target)).success).toBe(true);
      const result = await exportSnapshot(project, target);
      expect(result.error).toBeUndefined();

      const contents = await contentsBelow(target);
      const holding = [...contents].filter(
        ([path, content]) =>
          content.includes(CANARY) || content.includes(NAME) || path.includes(NAME)
      );
      expect(holding.map(([path]) => path)).toEqual([]);
      for (const path of [...PRIVATE, ...Object.keys(LINKS)]) {
        expect([path, contents.has(path)]).toEqual([path, false]);
      }
      const lockfile = contents.get(LOCKFILE) ?? '';
      expect(Object.keys(JSON.parse(lockfile).files).length).toBeGreaterThan(100);
      for (const path of PRIVATE) {
        const hash = createHash('sha256').update(contentOf(path)).digest('hex');
        expect(lockfile).not.toContain(hash);
        expect(lockfile).not.toContain(`"${path}"`);
      }
      // Each one that is left out by its name or as a link is named
      const named = new Set(result.notExported?.map(({ path }) => path));
      expect(Object.keys(LINKS).filter((path) => !named.has(path))).toEqual([]);
    },
    SLOW_TEST_MS
  );
});

describe('the project that made a snapshot', () => {
  useLossLab();

  it(
    'is in sync with it, although private files are missing there; a new file is a difference',
    async () => {
      const project = await withPrivatePlaces();
      const target = join(dirname(project), 'target');
      expect((await exportSnapshot(project, target)).success).toBe(true);
      const { inSync, added, removed, modified } = await syncCheck(project, { reference: target });
      expect({ inSync, added, removed, modified }).toEqual({
        inSync: true,
        added: [],
        removed: [],
        modified: [],
      });
      await put(project, '.claude/agents/new.md', '# new\n');
      await put(project, '.claude/rules/MUST-safety.md', '# edited\n');
      const changed = await syncCheck(project, { reference: target });
      expect(changed.added).toEqual(['.claude/agents/new.md']);
      expect(changed.modified).toEqual(['.claude/rules/MUST-safety.md']);
      expect(changed.inSync).toBe(false);
    },
    SLOW_TEST_MS
  );
});

describe('what a command prints', () => {
  useLossLab();

  it.each(COMMANDS)(
    '%s: no private text of a project',
    async (_name, command) => {
      const project = await withPrivatePlaces();
      const output = await printed(project, () => command(project));
      expect(output).not.toBe('');
      expect(output).not.toContain(CANARY);
    },
    SLOW_TEST_MS
  );

  /** Every file that a command parses, with the texts that a slip of the hand leaves. */
  const JSON_TEXTS = [`${CANARY}`, `{"T": "x" ${CANARY}: 1}`, `{"T": "${CANARY}`];
  const DAMAGED: [string, string[]][] = [
    ['.claude/settings.json', JSON_TEXTS],
    [LOCAL_SETTINGS, JSON_TEXTS],
    ['.claude/hooks/hooks.json', JSON_TEXTS],
    ['.mcp.json', JSON_TEXTS],
    ['.omcustomrc.json', JSON_TEXTS],
    [LOCKFILE, JSON_TEXTS],
    ['package.json', JSON_TEXTS],
    ['.omcustom-customizations.json', JSON_TEXTS],
    [
      '.claude/rules/index.yaml',
      [
        `rules:\n  - id: [${CANARY}\n`,
        `rules:\n  - {id: 1, path: my.md, x: *${CANARY}}\n`,
        `? {${CANARY}: 1}\n: 2\nrules:\n  - {id: 1, path: my.md, x: !${CANARY} y}\n`,
      ],
    ],
  ];

  it.each(DAMAGED)(
    '%s that cannot be parsed: no command quotes it',
    async (path, texts) => {
      const quoting: string[] = [];
      let isNamed = false;
      for (const [index, [name, command]] of COMMANDS.entries()) {
        const project = await lab.project('older');
        await put(project, '.claude/rules/my.md', '# mine\n');
        await put(project, path, texts[index % texts.length] ?? '');
        const output = await printed(project, () => command(project));
        if (output.includes(CANARY)) quoting.push(name);
        if (output.includes(path.split('/').at(-1) ?? path)) isNamed = true;
      }
      expect(quoting).toEqual([]);
      expect(isNamed).toBe(true);
    },
    SLOW_TEST_MS
  );

  it(
    'settings.local.json that cannot be parsed: each command says what is wrong and where',
    async () => {
      const detail = 'is not valid JSON (unexpected text at line 2, column 8)';
      for (const [name, command] of COMMANDS) {
        if (!['init', 'update', 'doctor'].includes(name)) continue;
        const project = await lab.project('installed');
        await put(project, LOCAL_SETTINGS, `{\n  "T": ${CANARY}\n}`);
        const output = await printed(project, () => command(project));
        expect([name, output.includes(detail)]).toEqual([name, true]);
        expect(output).not.toContain(CANARY);
      }
    },
    SLOW_TEST_MS
  );

  it.skipIf(process.getuid?.() === 0)(
    'a file that nobody can read is named, with a reason',
    async () => {
      const project = await lab.project('installed');
      await put(project, LOCAL_SETTINGS, contentOf(LOCAL_SETTINGS));
      await chmod(join(project, LOCAL_SETTINGS), 0o000);
      const output = await printed(project, () => updateCommand({}));
      expect(output).toContain('settings.local.json');
      expect(output).not.toContain(CANARY);
    },
    SLOW_TEST_MS
  );
});
