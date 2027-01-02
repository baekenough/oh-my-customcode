/**
 * Which files the settings of a project call. A file that is called must not be moved away, so
 * unclear means called; the near misses show that not everything is.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';
import { chmod, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  type CallSource,
  type Calls,
  type CallView,
  resolveCalls,
  unitOf,
} from '../../../src/core/called-files.js';
import { sha256 } from '../../helpers/loss-lab.js';
import { asRoot } from '../../helpers/replaced-files.js';

const LOCAL = '.claude/settings.local.json';
const SHARED = '.claude/settings.json';
const AGORA = '.claude/skills/agora';
const HOOK = '.claude/hooks/scripts/go.sh';
const GUIDE = 'guides/java21';

let project: string;

beforeEach(async () => {
  project = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-calls-')));
  for (const path of [
    `${AGORA}/SKILL.md`,
    `${AGORA}/scripts/run.sh`,
    '.claude/skills/other/SKILL.md',
    '.claude/skills/other/tool.sh',
    HOOK,
    '.claude/hooks/scripts/stay.sh',
    `${GUIDE}/check.sh`,
    '.claude/agents/tutor-go.md',
  ]) {
    await put(path, '# nothing\n');
  }
});

afterEach(async () => {
  await chmod(join(project, AGORA), 0o755).catch(() => undefined);
  await rm(project, { recursive: true, force: true });
});

async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(join(project, path)), { recursive: true });
  await writeFile(join(project, path), content);
}

async function linkTo(path: string, target: string): Promise<void> {
  await mkdir(dirname(join(project, path)), { recursive: true });
  await symlink(target, join(project, path));
}

const hook = (command: string): CallSource => ({
  content: {
    path: LOCAL,
    settings: { hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] } },
  },
  places: [LOCAL],
});

const find = (source: CallSource, view: Partial<CallView> = {}): Promise<Calls> =>
  resolveCalls([source], {
    targetDir: project,
    isShipped: async () => false,
    registrations: async () => new Set<string>(),
    ...view,
  });

const isCalled = async (command: string, path: string): Promise<boolean> =>
  (await find(hook(command))).callersOf(path).length > 0;

describe('unitOf', () => {
  it.each([
    [`${AGORA}/scripts/run.sh`, AGORA],
    [AGORA, AGORA],
    ['guides/java21/deep/x.md', GUIDE],
    [HOOK, HOOK],
    ['.claude/agents/a.md', '.claude/agents/a.md'],
  ])('%s belongs to %s', (path, unit) => {
    expect(unitOf(path)).toBe(unit);
  });
});

describe('what a command calls', () => {
  // The path as it can be written, each with a near miss
  it.each([
    ['as it is', 'bash .claude/skills/agora/scripts/run.sh', 'bash .claude/skills/agora2/run2.sh'],
    ['behind ./', 'bash ./.claude/skills/agora/scripts/run.sh', 'bash ./agora/run2.sh'],
    [
      'behind the variable',
      'bash "$CLAUDE_PROJECT_DIR/.claude/skills/agora/scripts/run.sh"',
      'bash "$CLAUDE_PROJECT_DIR/agora"',
    ],
    [
      'behind the variable with a default',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell text
      'bash "${CLAUDE_PROJECT_DIR:-.}/.claude/skills/agora/scripts/run.sh"',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell text
      'bash "${CLAUDE_PROJECT_DIR:-.}"/.claude/agora.sh',
    ],
    ['in single quotes', "bash '.claude/skills/agora/scripts/run.sh'", "echo 'agora'"],
    ['in a list of commands', 'true;(.claude/skills/agora/scripts/run.sh)&&true', 'true;agora'],
    ['as an option', 'x --with=.claude/skills/agora/SKILL.md', 'x --with=agora'],
    // Rule 4: by the end of a path, or by the name of the folder
    ['after a cd', 'cd .claude && bash skills/agora/scripts/run.sh', 'cd .claude && ls skills'],
    ['by its last two parts', 'bash "$HERE/scripts/run.sh"', 'bash "$HERE/run.sh"'],
    ['by the folder alone', 'cd "$HERE/skills/agora" && ./run.sh', 'cd "$HERE/skills/agora-2"'],
    // Rule 6: a pattern or an unknown variable in a path
    ['by a pattern', 'for f in .claude/skills/*/run.sh; do $f; done', 'ls *.sh'],
    ['by an unknown variable', 'bash .claude/skills/$NAME/run.sh', 'bash "$NAME"'],
    ['by a pattern far above', 'cat .claude/**', 'git add src/**'],
  ])('a path %s', async (_how, called, notCalled) => {
    expect(await isCalled(called, AGORA)).toBe(true);
    expect(await isCalled(notCalled, AGORA)).toBe(false);
  });

  it('the absolute path of the project', async () => {
    expect(await isCalled(`bash ${project}/${AGORA}/scripts/run.sh`, AGORA)).toBe(true);
  });

  it('a hook script also by its name alone, and only as a whole word', async () => {
    expect(await isCalled('cd "$DIR" && bash go.sh', HOOK)).toBe(true);
    expect(await isCalled('bash cargo.sh; bash go.sh.bak; bash go.shx', HOOK)).toBe(false);
    // Not so a file elsewhere
    expect(await isCalled('bash run.sh', AGORA)).toBe(false);
  });

  it('a guide, and an agent by its whole path', async () => {
    expect(await isCalled('bash guides/java21/check.sh', GUIDE)).toBe(true);
    expect(await isCalled('bash guides/java', GUIDE)).toBe(false);
    expect(await isCalled('cat agents/tutor-go.md', '.claude/agents/tutor-go.md')).toBe(true);
  });

  it('a pattern calls everything below its fixed part, and nothing beside it', async () => {
    const calls = await find(hook('for f in .claude/hooks/scripts/*.sh; do bash $f; done'));
    expect(calls.callersOf('.claude/hooks/scripts/stay.sh')).toEqual([LOCAL]);
    expect(calls.callersOf(AGORA)).toEqual([]);
    expect(calls.callersOf(GUIDE)).toEqual([]);
  });

  it('the pattern of a matcher or a permission rule calls nothing', async () => {
    const calls = await find({
      content: {
        path: LOCAL,
        settings: {
          permissions: { allow: ['Bash(git *)', 'Edit(.claude/**)', 'Read(guides/**)'] },
          hooks: { PreToolUse: [{ matcher: '*', hooks: [] }] },
        },
      },
      places: [LOCAL],
    });
    for (const path of [AGORA, HOOK, GUIDE]) expect(calls.callersOf(path)).toEqual([]);
  });

  it('a permission rule for a command does', async () => {
    const calls = await find({
      content: { path: LOCAL, settings: { permissions: { allow: ['Bash(.claude/skills/*:*)'] } } },
      places: [LOCAL],
    });
    expect(calls.callersOf(AGORA)).toEqual([LOCAL]);
  });

  it('a name with a space', async () => {
    await put('.claude/skills/my skill/run.sh', '');
    await put('.claude/skills/my own/run.sh', '');
    const calls = await find(hook('bash ".claude/skills/my skill/run.sh"'));
    expect(calls.callersOf('.claude/skills/my skill')).toEqual([LOCAL]);
    expect(calls.callersOf('.claude/skills/my own')).toEqual([]);
  });

  it('the name in other letters, which some file systems take for the same', async () => {
    expect(await isCalled('bash .claude/Skills/AGORA/scripts/run.sh', AGORA)).toBe(true);
  });
});

it.each([
  ['hooks that are a text', `bash ${HOOK}`],
  ['an event that is a text', { Stop: `bash ${HOOK}` }],
  ['an event that is a group', { Stop: { hooks: [{ command: `bash ${HOOK}` }] } }],
  ['a group that is a text', { Stop: [`bash ${HOOK}`] }],
  ['a group without hooks', { Stop: [{ command: `bash ${HOOK}` }] }],
  ['a group with one hook in place of a list', { Stop: [{ hooks: { command: `bash ${HOOK}` } }] }],
  ['a hook that is a text', { Stop: [{ hooks: [`bash ${HOOK}`] }] }],
])('%s: what they name is called', async (_name, hooks) => {
  const calls = await find({ content: { path: LOCAL, settings: { hooks } }, places: [LOCAL] });
  expect(calls.callersOf(HOOK)).toEqual([LOCAL]);
  expect(calls.callersOf('.claude/hooks/scripts/stay.sh')).toEqual([]);
});

describe('links', () => {
  it('a hook script by its name that is a link to a skill (H01)', async () => {
    await rm(join(project, HOOK));
    await linkTo(HOOK, '../../skills/agora/scripts/run.sh');
    const calls = await find(hook('cd "$DIR"; bash go.sh'));
    expect(calls.callersOf(HOOK)).toEqual([LOCAL]);
    expect(calls.callersOf(AGORA)).toEqual([LOCAL]);
  });

  it('an alias in between, and a folder that is a link', async () => {
    await linkTo('.claude/bin/own-alias.sh', 'second.sh');
    await linkTo('.claude/bin/second.sh', '../skills/agora/scripts/run.sh');
    await linkTo('via', '.claude/skills/other');
    const calls = await find(hook('.claude/bin/own-alias.sh; via/tool.sh'));
    expect(calls.callersOf('.claude/bin/second.sh')).toEqual([LOCAL]);
    expect(calls.callersOf(AGORA)).toEqual([LOCAL]);
    expect(calls.callersOf('.claude/skills/other')).toEqual([LOCAL]);
    expect(calls.callersOf(GUIDE)).toEqual([]);
  });

  it('one that leads back to itself is unclear, and its unit is called', async () => {
    await linkTo(`${AGORA}/loop.sh`, 'loop.sh');
    const calls = await find(hook('bash .claude/skills/agora/loop.sh'));
    expect(calls.callersOf(AGORA)).toEqual([LOCAL]);
    expect(calls.unclear.map(({ path }) => path)).toContain(`${AGORA}/loop.sh`);
  });

  it('the places of a settings file itself', async () => {
    const calls = await find({
      content: { path: LOCAL, settings: {} },
      places: [LOCAL, `${AGORA}/settings.json`],
    });
    expect(calls.callersOf(AGORA)).toEqual([LOCAL]);
    expect(calls.callersOf('.claude/skills/other')).toEqual([]);
  });
});

describe('what a called script calls', () => {
  it('is called too, through any number of scripts', async () => {
    await put('tools/one.sh', 'bash .claude/hooks/scripts/go.sh\n');
    await put(HOOK, '#!/bin/sh\nexec "$DIR/skills/agora/scripts/run.sh"\n');
    const calls = await find(hook('sh tools/one.sh'));
    expect(calls.callersOf(HOOK)).toEqual([LOCAL]);
    expect(calls.callersOf(AGORA)).toEqual([LOCAL]);
    expect(calls.callersOf('.claude/hooks/scripts/stay.sh')).toEqual([]);
  });

  it('is found behind the first MiB', async () => {
    await put(HOOK, `${'# filler\n'.repeat(130_000)}bash .claude/skills/agora/scripts/run.sh\n`);
    expect(await isCalled(`bash ${HOOK}`, AGORA)).toBe(true);
  });

  it('does not count for content that the package ships', async () => {
    await put(HOOK, 'bash .claude/skills/agora/scripts/run.sh\n');
    const shipped = await find(hook(`bash ${HOOK}`), { isShipped: async (path) => path === HOOK });
    expect(shipped.callersOf(HOOK)).toEqual([LOCAL]);
    expect(shipped.callersOf(AGORA)).toEqual([]);
  });

  it('is followed through a shipped script only when that one was edited', async () => {
    await put('tools/one.sh', `bash ${HOOK}\n`);
    await put(HOOK, 'bash .claude/hooks/scripts/stay.sh\n');
    await put('.claude/hooks/scripts/stay.sh', 'bash .claude/skills/agora/scripts/run.sh\n');
    const shipped = sha256('bash .claude/hooks/scripts/stay.sh\n');
    const isShipped = async (path: string, hash: string): Promise<boolean> =>
      path === HOOK && hash === shipped;
    const chain = hook('sh tools/one.sh');
    expect((await find(chain, { isShipped })).paths).toEqual([HOOK, LOCAL, 'tools/one.sh']);

    await put(HOOK, 'bash .claude/hooks/scripts/stay.sh\n# edited\n');
    const calls = await find(chain, { isShipped });
    expect(calls.callersOf('.claude/hooks/scripts/stay.sh')).toEqual([LOCAL]);
    expect(calls.callersOf(AGORA)).toEqual([LOCAL]);
  });

  it('is looked up on disk for each word of a script of the user, and for none of a shipped one', async () => {
    await put(HOOK, Array.from({ length: 200 }, (_, n) => `cat words/${n}.txt`).join('\n'));
    const lstat = spyOn(fsp, 'lstat');
    const lookUps = async (isShipped: boolean): Promise<number> => {
      lstat.mockClear();
      await find(hook(`bash ${HOOK}`), { isShipped: async () => isShipped });
      return lstat.mock.calls.filter(([path]) => String(path).includes('/words/')).length;
    };
    try {
      expect([await lookUps(false), await lookUps(true)]).toEqual([200, 0]);
    } finally {
      lstat.mockRestore();
    }
  });

  it('a link that leads nowhere is unclear when a script of the user names it, not a shipped one', async () => {
    await linkTo('.claude/loop.sh', 'loop.sh');
    await put(HOOK, 'bash .claude/loop.sh\n');
    const own = await find(hook(`bash ${HOOK}`));
    expect(own.unclear.map(({ path }) => path)).toEqual(['.claude/loop.sh']);
    const shipped = await find(hook(`bash ${HOOK}`), { isShipped: async () => true });
    expect([shipped.unclear, shipped.callersOf('.claude/loop.sh')]).toEqual([[], []]);
    // Called by the settings as well, it is unclear whatever the shipped script says
    const both = await find(hook(`bash ${HOOK}; .claude/loop.sh`), { isShipped: async () => true });
    expect(both.unclear.map(({ path }) => path)).toEqual(['.claude/loop.sh']);
  });

  it('is not looked for in a file that nobody calls', async () => {
    for (const path of ['.claude/hooks/scripts/stay.sh', 'notes.md']) {
      await put(path, 'bash .claude/skills/agora/scripts/run.sh\n');
    }
    const calls = await find(hook(`bash ${HOOK} other.md`));
    expect(calls.callersOf(AGORA)).toEqual([]);
  });

  it.each([
    'desk.txt',
    'go.md',
    'NOTES.TXT',
    'desk',
  ])('is looked for in tools/%s: a shell runs it whatever its name is', async (name) => {
    await put(`tools/${name}`, 'bash .claude/skills/agora/scripts/run.sh\n');
    expect(await isCalled(`bash tools/${name}`, AGORA)).toBe(true);
  });

  it('is not looked for in what omcustom keeps itself, which names folders and runs nothing', async () => {
    const ours = ['CLAUDE.md', '.omcustomrc.json', '.omcustom.lock.json'];
    for (const path of ours) await put(path, 'see .claude/skills/agora/scripts/run.sh\n');
    await symlink('CLAUDE.md', join(project, 'AGENTS.md'));
    await put('tools/mine.sh', `# see AGENTS.md and ${ours.join(', ')}\n`);
    const calls = await find(hook('bash tools/mine.sh'));
    expect(calls.paths).toEqual(expect.arrayContaining([...ours, 'AGENTS.md']));
    expect(calls.callersOf(AGORA)).toEqual([]);
  });

  it('two scripts that call each other end', async () => {
    await put(HOOK, 'bash .claude/hooks/scripts/stay.sh\n');
    await put('.claude/hooks/scripts/stay.sh', `bash ${HOOK}\n`);
    expect(await isCalled(`bash ${HOOK}`, '.claude/hooks/scripts/stay.sh')).toBe(true);
  });
});

describe('big and linked files', () => {
  it('a script of more than one block, with a path in every line, is read to its end', async () => {
    const lines = Array.from({ length: 3000 }, (_, n) => `cat src/${n}.txt lib/${n}.txt etc/${n}`);
    await put('tools/big.sh', [...lines, 'bash .claude/skills/other/tool.sh'].join('\n'));
    const calls = await find(hook('bash tools/big.sh'));
    expect(calls.unclear).toEqual([]);
    expect(calls.callersOf('.claude/skills/other')).toEqual([LOCAL]);
  });

  // A small one is hashed before its words are looked for, a big one meanwhile: the answers are the same
  const MIB = 1024 * 1024;
  const CALL = 'bash .claude/skills/other/tool.sh\n';
  describe.each([CALL.length, MIB, MIB + 1, 3 * MIB])('a script of %d bytes', (size) => {
    const script = CALL.padStart(size, '\n#');
    const isShipped = async (_path: string, hash: string): Promise<boolean> =>
      hash === sha256(script);
    const look = (): Promise<Calls> => find(hook('bash tools/one.sh'), { isShipped });

    it('calls nothing else when it is shipped, and does when it was changed', async () => {
      await put('tools/one.sh', script);
      expect((await look()).callersOf('.claude/skills/other')).toEqual([]);
      await put('tools/one.sh', `${script} `);
      expect((await look()).callersOf('.claude/skills/other')).toEqual([LOCAL]);
    });

    it.skipIf(asRoot)('may call everything when it cannot be read', async () => {
      await put('tools/one.sh', script);
      await chmod(join(project, 'tools/one.sh'), 0o000);
      const calls = await look();
      expect(calls.unclear.map(({ path }) => path)).toEqual(['tools/one.sh']);
      expect(calls.reasonsFor('.claude/skills/other')).toEqual([
        { kind: 'unreadable', way: [LOCAL, 'tools/one.sh'] },
      ]);
    });
  });

  it('files behind a linked .claude have their usual names', async () => {
    await mkdir(join(project, 'real'));
    await rename(join(project, '.claude'), join(project, 'real/claude'));
    await symlink('real/claude', join(project, '.claude'));
    const asked: string[] = [];
    const isShipped = async (path: string): Promise<boolean> => asked.push(path) > 0;
    const calls = await find(hook(`bash ${HOOK}`), { isShipped });
    expect(asked).toEqual([HOOK]);
    expect(calls.paths.filter((path) => path.startsWith('real'))).toEqual([]);
    expect(calls.callersOf(HOOK)).toEqual([LOCAL]);
  });
});

describe('unclear means called', () => {
  it('settings that nothing is known of call everything', async () => {
    const calls = await find({ content: { path: LOCAL, text: null }, places: [LOCAL] });
    for (const path of [AGORA, HOOK, GUIDE]) expect(calls.callersOf(path)).toEqual([LOCAL]);
  });

  it('with the scope hooks: every hook script, and nothing else', async () => {
    const list = 'the list of retired hooks of this package';
    const calls = await find({ content: { path: list, text: null, scope: 'hooks' }, places: [] });
    expect(calls.callersOf(HOOK)).toEqual([list]);
    expect(calls.callersOf(AGORA)).toEqual([]);
  });

  it('settings that are not JSON call what their text names', async () => {
    const text = `{ "hooks": "bash \\"$CLAUDE_PROJECT_DIR\\/.claude\\/hooks\\/scripts\\/go.sh\\"", broken`;
    const calls = await find({ content: { path: LOCAL, text }, places: [LOCAL] });
    expect(calls.callersOf(HOOK)).toEqual([LOCAL]);
    expect(calls.callersOf(AGORA)).toEqual([]);
  });

  it.skipIf(asRoot)('a folder that can be entered but not listed (mode 0111)', async () => {
    await chmod(join(project, AGORA), 0o111);
    const calls = await find(hook('bash .claude/skills/agora/scripts/run.sh'));
    expect(calls.callersOf(AGORA)).toEqual([LOCAL]);
    expect(calls.unclear.map(({ path }) => path)).toEqual([AGORA]);
    // One that is not called says nothing
    expect((await find(hook('true'))).unclear).toEqual([]);
  });

  it.skipIf(asRoot)('a script that cannot be read', async () => {
    await chmod(join(project, HOOK), 0o000);
    const { unclear } = await find(hook(`bash ${HOOK}`));
    expect(unclear.map(({ path }) => path)).toEqual([HOOK]);
  });
});

it('names every settings file that calls something, each on its own', async () => {
  const shared = { ...hook(`bash ${HOOK}`), places: [SHARED] };
  const calls = await resolveCalls(
    [{ ...shared, content: { ...shared.content, path: SHARED } }, hook(`bash ${HOOK} && ${AGORA}`)],
    {
      targetDir: project,
      isShipped: async () => false,
      registrations: async () => new Set<string>(),
    }
  );
  expect(calls.callersOf(HOOK)).toEqual([SHARED, LOCAL]);
  expect(calls.callersOf(AGORA)).toEqual([LOCAL]);
});
