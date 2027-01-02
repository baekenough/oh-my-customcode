/**
 * What counts as a call in a hook that omcustom wrote, and why a path counts as called (#2153).
 */

import { afterAll, afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  type CallReason,
  Calls,
  keyOf,
  PROJECT_PATH,
  resolveCalls,
  unitOf,
} from '../../../src/core/called-files.js';
import { migrateHookCommands } from '../../../src/core/hook-command-migration.js';
import {
  convertHooksJson,
  type RawHookEntry,
  type RawHooksJson,
} from '../../../src/core/hooks-settings.js';
import { callText, callViewOf } from '../../../src/core/retirement.js';
import * as shippedContent from '../../../src/core/shipped-content.js';
import { i18n, initI18n } from '../../../src/i18n/index.js';
import * as files from '../../../src/utils/fs.js';
import { asRoot } from '../../helpers/replaced-files.js';

const LOCAL = '.claude/settings.local.json';
const ONE = '.claude/skills/one';
const PATTERN = '- .claude/*\n';

let project: string;

beforeEach(async () => {
  await initI18n('en');
  project = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-proof-')));
  await put(`${ONE}/SKILL.md`, 'nothing\n');
});

afterEach(async () => {
  await chmod(join(project, '.claude/skills/closed'), 0o700).catch(() => undefined);
  await rm(project, { recursive: true, force: true });
});

// Other test files read English texts
afterAll(() => initI18n('en'));

async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(join(project, path)), { recursive: true });
  await writeFile(join(project, path), content);
}

const raw = async (): Promise<RawHooksJson> =>
  JSON.parse(await readFile(files.resolveTemplatePath('.claude/hooks/hooks.json'), 'utf-8'));
/** The hooks of a hooks.json as they are written into settings. */
const written = (json: RawHooksJson) =>
  migrateHookCommands({ hooks: convertHooksJson(json).hooks }).settings.hooks;
const view = () => callViewOf(project, null);
const callsOf = (settings: unknown, isProven = true): Promise<Calls> =>
  resolveCalls([{ content: { path: LOCAL, settings }, places: [LOCAL] }], {
    ...view(),
    ...(isProven ? {} : { registrations: async () => new Set<string>() }),
  });

/** The shipped group whose text names README.md. */
async function noticeGroup() {
  const group = written(await raw()).PreToolUse?.find(({ hooks }) =>
    hooks.some(({ command }) => command?.includes('README.md'))
  );
  if (group === undefined) throw new Error('no shipped hook names README.md any more');
  return group;
}

describe('the words of a shipped hook', () => {
  beforeEach(() => put('README.md', PATTERN));

  it('are no calls, unless it cannot be proven', async () => {
    const hooks = { PreToolUse: [await noticeGroup()] };
    expect((await callsOf({ hooks })).callersOf(ONE)).toEqual([]);
    expect((await callsOf({ hooks }, false)).callersOf(ONE)).toEqual([LOCAL]);
  });

  it('nor in the forms that lost a field', async () => {
    const { description: _, ...bare } = await noticeGroup();
    expect((await callsOf({ hooks: { PreToolUse: [bare] } })).callersOf(ONE)).toEqual([]);
  });

  it.each([
    ['another description', { description: 'mine' }],
    ['a field more', { note: 'mine' }],
    ['another matcher', { matcher: 'Edit' }],
  ])('are calls with %s', async (_name, change) => {
    const group = { ...(await noticeGroup()), ...change };
    expect((await callsOf({ hooks: { PreToolUse: [group] } })).callersOf(ONE)).toEqual([LOCAL]);
  });

  it('are calls with a field more in the hook itself', async () => {
    const group = await noticeGroup();
    const hooks = group.hooks.map((hook) => ({ ...hook, timeout: 10 }));
    const calls = await callsOf({ hooks: { PreToolUse: [{ ...group, hooks }] } });
    expect(calls.waysTo(ONE)).toEqual([[LOCAL, 'README.md']]);
  });

  it('are calls in another event, in the status line and in env', async () => {
    const group = await noticeGroup();
    expect((await callsOf({ hooks: { PostToolUse: [group] } })).callersOf(ONE)).toEqual([LOCAL]);
    for (const other of [
      { statusLine: { command: 'cat README.md' } },
      { env: { A: 'README.md' } },
    ]) {
      const settings = { hooks: { PreToolUse: [group] }, ...other };
      expect((await callsOf(settings)).callersOf(ONE)).toEqual([LOCAL]);
    }
  });

  it('do not hide a hook of the user in the same group', async () => {
    const group = await noticeGroup();
    await put('docs/x.md', `bash ${ONE}/run.sh\n`);
    const withOwn = (command: string) => ({
      hooks: { PreToolUse: [{ ...group, hooks: [...group.hooks, { type: 'command', command }] }] },
    });
    expect((await callsOf(withOwn('true'))).callersOf(ONE)).toEqual([]);
    const calls = await callsOf(withOwn('cat docs/x.md'));
    expect(calls.waysTo(ONE)).toEqual([[LOCAL, 'docs/x.md']]);
  });
});

describe('a hook that is taken for shipped', () => {
  const group = (command: string, description = 'x') => ({
    description,
    hooks: [{ type: 'command', command }],
  });
  const callsOfShipped = async (one: ReturnType<typeof group>): Promise<Calls> => {
    const ours = new Set(shippedContent.registrationHashes('Stop', one));
    const content = { path: LOCAL, settings: { hooks: { Stop: [one] } } };
    return resolveCalls([{ content, places: [] }], { ...view(), registrations: async () => ours });
  };

  it('calls scripts of a hook, a skill and a guide, and nothing beside them', async () => {
    for (const path of ['.claude/hooks/scripts/a.sh', `${ONE}/run.sh`, 'guides/two/check.sh']) {
      await put(path, 'true\n');
      await put('.claude/skills/other/SKILL.md', 'x\n');
      const calls = await callsOfShipped(group(`bash "$CLAUDE_PROJECT_DIR/${path}" README.md`));
      expect(calls.callersOf(path)).toEqual([LOCAL]);
      expect(calls.callersOf('.claude/skills/other')).toEqual([]);
    }
  });

  it('calls a script in any text of it', async () => {
    await put('.claude/hooks/scripts/a.sh', 'true\n');
    const hook = { type: 'command', command: 'bash', args: ['.claude/hooks/scripts/a.sh'] };
    const calls = await callsOfShipped({ description: 'x', hooks: [hook] });
    expect(calls.callersOf('.claude/hooks/scripts/a.sh')).toEqual([LOCAL]);
  });

  it('calls nothing by its description, which the one of a user does', async () => {
    await put('README.md', PATTERN);
    const one = group('true', 'see README.md');
    expect((await callsOfShipped(one)).callersOf(ONE)).toEqual([]);
    expect((await callsOf({ hooks: { Stop: [one] } })).callersOf(ONE)).toEqual([LOCAL]);
  });
});

/**
 * The first hook of each script that is not shipped any more, by release: v1.1.91 is the last one with
 * relative commands, then come v1.1.106 for the RTK script and v2.0.50 for the others. Made from
 * `git show <tag>:templates/.claude/hooks/hooks.json` with convertHooksJson. No row can be made up: the
 * hash of each has to be in the list of the package.
 */
const RETIRED: { tag: string; script: string; event: string; group: RawHookEntry }[] = JSON.parse(
  readFileSync(join(import.meta.dir, '../../fixtures/retired/retired-script-hooks.json'), 'utf-8')
);

describe('a script that is not shipped any more', () => {
  it('is in the list with both forms of its command', () => {
    expect(RETIRED).toHaveLength(30);
    expect(new Set(RETIRED.map(({ script }) => script)).size).toBe(15);
  });

  // Without a README.md: one with a pattern would call everything, and hide a lost call
  it.each(RETIRED)('$script of $tag is called as long as its hook is there', async (row) => {
    const { script, event, group } = row;
    const { registrations } = await shippedContent.loadShippedContent();
    const hash = shippedContent.registrationHash(event, { ...group }, group.hooks[0]);
    expect(registrations).toContain(hash);
    await put(script, 'true\n');
    await put('.claude/hooks/scripts/nobody.sh', 'true\n');
    const calls = await callsOf({ hooks: { [event]: [group] } });
    expect(calls.reasonsFor(script)).toEqual([{ kind: 'named', way: [LOCAL] }]);
    expect(calls.reasonsFor('.claude/hooks/scripts/nobody.sh')).toEqual([]);
  });
});

describe('the proof', () => {
  it('comes from the package, not from the hooks.json of the project', async () => {
    const mine = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'cat README.md' }] }] } };
    await put('.claude/hooks/hooks.json', JSON.stringify(mine));
    await put('README.md', PATTERN);
    expect((await callsOf(mine)).callersOf(ONE)).toEqual([LOCAL]);
  });

  it('has every form of what this version ships, also when the list lacks it', async () => {
    const list = await shippedContent.loadShippedContent();
    const spy = spyOn(shippedContent, 'loadShippedContent').mockResolvedValue({
      ...list,
      registrations: ['0'.repeat(64)],
    });
    try {
      const found = await view().registrations();
      for (const [event, groups] of Object.entries(written(await raw()))) {
        for (const { description: _, ...group } of groups) {
          for (const { continueOnBlock: __, ...hook } of group.hooks) {
            expect(found.has(shippedContent.registrationHash(event, group, hook))).toBe(true);
          }
        }
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('has a relative command in the anchored form that is written, too', async () => {
    const group = { hooks: [{ type: 'command', command: 'bash .claude/hooks/scripts/new.sh' }] };
    const spy = spyOn(files, 'readTextFile').mockResolvedValue(
      JSON.stringify({ hooks: { Stop: [group] } })
    );
    try {
      const found = await view().registrations();
      const [anchored] = written({ hooks: { Stop: [group] } }).Stop ?? [];
      expect(anchored?.hooks[0]?.command).toContain('CLAUDE_PROJECT_DIR');
      for (const hook of [group.hooks[0], anchored?.hooks[0]]) {
        expect(found.has(shippedContent.registrationHash('Stop', {}, hook))).toBe(true);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    ['is missing', () => Promise.reject(new Error('ENOENT'))],
    ['is damaged', () => Promise.resolve('{ broken')],
  ])('is empty when the hooks.json of the package %s', async (_name, read) => {
    const spy = spyOn(files, 'readTextFile').mockImplementation(read);
    try {
      expect((await view().registrations()).size).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('is empty without the list', async () => {
    const spy = spyOn(shippedContent, 'loadShippedContent').mockRejectedValue(new Error('damaged'));
    try {
      expect((await view().registrations()).size).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });
});

/** Every file that the package has below the two folders, by project path. */
async function packagedFiles(): Promise<string[]> {
  const list = async (dir: string): Promise<string[]> => {
    const entries = await readdir(files.resolveTemplatePath(dir), { withFileTypes: true });
    const nested = entries.map((entry) => {
      const path = `${dir}/${entry.name}`;
      return entry.isDirectory() ? list(path) : [path];
    });
    return (await Promise.all(nested)).flat();
  };
  return [...(await list('.claude')), ...(await list('guides'))];
}

function textsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  return typeof value === 'object' && value !== null ? Object.values(value).flatMap(textsOf) : [];
}

/** What is wrong with the hooks of a release: a file that only all words find, and a path that is none. */
async function findLostCalls(json: RawHooksJson): Promise<string[]> {
  const packaged = await packagedFiles();
  for (const path of packaged) await put(path, '');
  const hooks = Object.fromEntries(
    Object.entries(written(json)).map(([event, groups]) => [
      event,
      // What is said about a group runs nothing
      groups.map((group) => ({ hooks: group.hooks })),
    ])
  );
  const ours = new Set(
    Object.entries(hooks).flatMap(([event, groups]) =>
      groups.flatMap((group) => shippedContent.registrationHashes(event, { ...group }))
    )
  );
  const source = { content: { path: LOCAL, settings: { hooks } }, places: [] };
  const empty = { ...view(), isShipped: async () => true };
  const all = await resolveCalls([source], { ...empty, registrations: async () => new Set() });
  const counted = await resolveCalls([source], { ...empty, registrations: async () => ours });
  const isOne = (path: string): boolean =>
    path.startsWith('.claude/') || path.startsWith('guides/');
  const lost = all.paths.filter((path) => isOne(path) && !counted.paths.includes(path));
  const named = textsOf(hooks).flatMap((text) => text.match(PROJECT_PATH) ?? []);
  return [...lost, ...new Set(named.filter((path) => !packaged.includes(path)))];
}

describe('the hooks of this release', () => {
  it('run only scripts that count, and name nothing else below the two folders', async () => {
    expect(await findLostCalls(await raw())).toEqual([]);
  });

  it('may run one at the end of a line', async () => {
    const command = 'bash .claude/hooks/scripts/audit-log.sh\nexit 0';
    const hooks = { Stop: [{ hooks: [{ type: 'command', command }] }] };
    expect(await findLostCalls({ hooks })).toEqual([]);
  });

  const script = 'bash "$' + '{CLAUDE_PROJECT_DIR:-.}/.claude/hooks/scripts/audit-log.sh"';
  it.each([
    ['a script behind cd', 'cd .claude && bash hooks/scripts/audit-log.sh', undefined],
    ['a pattern in a message', 'echo "see .claude/skills/*"', undefined],
    ['a link to a site', 'echo https://example.com/guides/intro', undefined],
    // The converter writes the condition into the command
    [
      'a pattern in a condition',
      script,
      'tool == "Write" && tool_input.file_path matches "\\\\.claude/skills/.*"',
    ],
  ])('the check finds %s', async (_name, command, matcher) => {
    const entry = { hooks: [{ type: 'command', command }], ...(matcher ? { matcher } : {}) };
    expect(await findLostCalls({ hooks: { PreToolUse: [entry] } })).not.toEqual([]);
  });
});

describe('why a path counts as called', () => {
  const own = (command: string) => ({
    hooks: { Stop: [{ hooks: [{ type: 'command', command }] }] },
  });

  it.skipIf(asRoot)(
    'a folder behind a pattern that cannot be listed: every unit may be called',
    async () => {
      await put('.claude/skills/closed/SKILL.md', 'x');
      await chmod(join(project, '.claude/skills/closed'), 0o000);
      await put('README.md', '- .claude/skills/clos*\n- .claude/agents/*\n');
      await put('guides/two/a.md', 'x');
      const calls = await callsOf(own('cat README.md'));
      // `.claude/skills` is what the pattern means, so a guide is asked for
      expect(calls.reasonsFor('guides/two')).toEqual([
        { kind: 'unreadable', way: ['.claude/skills/closed'] },
      ]);
      expect(calls.callersOf('guides/two')).toEqual([]);
    }
  );

  it.skipIf(asRoot)(
    'one that cannot be read is named with every way, and only when nothing names the unit',
    async () => {
      await put('README.md', 'x');
      await chmod(join(project, 'README.md'), 0o000);
      const source = (path: string, command: string) => ({
        content: { path, settings: own(command) },
        places: [path],
      });
      const shared = source('.claude/settings.json', 'cat README.md');
      const both = await resolveCalls([shared, source(LOCAL, 'cat README.md')], view());
      expect(both.reasonsFor(ONE)).toEqual([
        { kind: 'unreadable', way: ['.claude/settings.json', 'README.md'] },
        { kind: 'unreadable', way: [LOCAL, 'README.md'] },
      ]);
      const named = await resolveCalls([shared, source(LOCAL, `cat ${ONE}/SKILL.md`)], view());
      expect(named.unclear).toHaveLength(1);
      expect(named.reasonsFor(ONE)).toEqual([{ kind: 'named', way: [LOCAL] }]);
    }
  );

  it('settings that nothing is known of, and a list of hooks that cannot be read', async () => {
    const calls = new Calls(
      [
        { path: LOCAL, scope: 'all' },
        { path: 'the list', scope: 'hooks' },
      ],
      [],
      new Map()
    );
    const all: CallReason = { kind: 'unreadable', way: [LOCAL] };
    expect(calls.reasonsFor(ONE)).toEqual([all]);
    expect(calls.reasonsFor('.claude/hooks/scripts/a.sh')).toEqual([
      all,
      { kind: 'no-hook-list', way: ['the list'] },
    ]);
  });

  it('ends for a tree with a circle', () => {
    const tree = new Map([
      ['a.md', 'b.md'],
      ['b.md', 'a.md'],
    ]);
    expect(new Calls([], [], new Map([[LOCAL, tree]])).waysTo('a.md')).toEqual([
      [LOCAL, 'a.md', 'b.md'],
    ]);
  });

  it('a unit by the nearest of its files', async () => {
    await put('README.md', `${ONE}/z.sh\n`);
    await put(`${ONE}/a.sh`, '');
    await put(`${ONE}/z.sh`, '');
    const calls = await callsOf(own(`cat README.md ${ONE}/a.sh`));
    expect(calls.waysTo(ONE)).toEqual([[LOCAL]]);
  });

  it('by the file that is nearer to the settings', async () => {
    await put('README.md', `${ONE}/SKILL.md docs/far.md\n`);
    await put('docs/far.md', `${ONE}/SKILL.md\n`);
    const calls = await callsOf(own('cat README.md'));
    expect(calls.waysTo(ONE)).toEqual([[LOCAL, 'README.md']]);
  });

  it('ends for files that name each other, and names one way', async () => {
    await put('a.md', 'a.md b.md\n');
    await put('b.md', `a.md ${ONE}/SKILL.md\n`);
    const calls = await callsOf(own('cat a.md'));
    expect(calls.waysTo(ONE)).toEqual([[LOCAL, 'a.md', 'b.md']]);
  });

  it('what init and update say around it, in both languages', async () => {
    const texts = () => [
      i18n.t('init.putBack', { path: ONE, reason: 'R' }),
      i18n.t('init.callUnreadable', { path: 'a.md', ways: 'W' }),
      i18n.t('cli.update.preservedFiles', { count: '1' }),
    ];
    expect(texts()).toMatchInlineSnapshot(`
      [
        "Put back from the backup what this version does not ship of .claude/skills/one. Found before installing: R",
        "a.md cannot be read or listed, and your settings lead to it: W. Allow access (for example with chmod) or remove every entry that names it, then run 'omcustom init' again.",
        "1 file(s) or folder(s) stay as they are",
      ]
    `);
    await initI18n('ko');
    expect(texts()).toMatchInlineSnapshot(`
      [
        ".claude/skills/one에서 이 버전이 배포하지 않는 것을 백업에서 되돌려 놓았습니다. 설치 전에 확인한 이유: R",
        "설정에서 이어지는 a.md을(를) 읽거나 나열할 수 없습니다: W. 접근 권한을 주거나(예: chmod) 이름이 적힌 항목을 모두 지운 뒤 'omcustom init'을 다시 실행하십시오.",
        "그대로 두는 파일·폴더: 1개",
      ]
    `);
  });

  it('says so in both languages', async () => {
    const reasons: CallReason[] = [
      { kind: 'named', way: [LOCAL] },
      { kind: 'named', way: [LOCAL, 'README.md'] },
      { kind: 'unreadable', way: [LOCAL, 'a.md', 'b.md'] },
      { kind: 'unreadable', way: ['x'] },
      { kind: 'no-hook-list', way: ['the list'] },
    ];
    const texts = () => reasons.map((reason) => callText([reason]));
    expect(texts()).toMatchInlineSnapshot(`
      [
        "still named in .claude/settings.local.json (itself, a file in it, a folder above it, or a link to it)",
        "still named in README.md (itself, a file in it, a folder above it, or a link to it), which is reached from .claude/settings.local.json",
        "b.md cannot be read or listed, so what it calls is not known (reached from .claude/settings.local.json → a.md)",
        "x cannot be read or listed, so what it calls is not known",
        "the list of retired hooks in this package cannot be read, so it is not known whether a hook needs it",
      ]
    `);
    await initI18n('ko');
    expect(texts()).toMatchInlineSnapshot(`
      [
        ".claude/settings.local.json에 이 항목, 그 안의 파일, 그 상위 폴더 또는 이 항목으로 가는 링크가 아직 적혀 있습니다",
        "README.md에 이 항목, 그 안의 파일, 그 상위 폴더 또는 이 항목으로 가는 링크가 아직 적혀 있습니다 (.claude/settings.local.json에서 이어집니다)",
        "b.md을(를) 읽거나 나열할 수 없어 무엇을 부르는지 알 수 없습니다 (.claude/settings.local.json → a.md에서 이어집니다)",
        "x을(를) 읽거나 나열할 수 없어 무엇을 부르는지 알 수 없습니다",
        "이 패키지의 폐기된 훅 목록을 읽을 수 없어 필요로 하는 훅이 있는지 알 수 없습니다",
      ]
    `);
  });
});

it('a list of hooks has one text, however it was reached', () => {
  const textOf = (way: string[]): string => callText([{ kind: 'no-hook-list', way }]);
  expect(textOf([LOCAL, 'the list'])).toBe(textOf(['the list']));
});

describe('reasonsFor is empty exactly when nothing could call the path before', () => {
  /** `Calls.possibleCallersOf` of v2.0.53 */
  function before(
    unknown: { path: string; scope: 'all' | 'hooks' }[],
    unclear: { path: string; reason: string }[],
    trees: Map<string, Map<string, string | null>>,
    path: string
  ): string[] {
    const callers = new Map<string, Set<string>>();
    for (const [source, paths] of trees) {
      for (const at of paths.keys()) {
        for (const key of new Set([keyOf(at), keyOf(unitOf(at))])) {
          callers.set(key, (callers.get(key) ?? new Set()).add(source));
        }
      }
    }
    const known = [...(callers.get(keyOf(path)) ?? [])];
    const open = unknown
      .filter(({ scope }) => scope === 'all' || path.startsWith('.claude/hooks/'))
      .map((file) => file.path);
    return [...new Set([...known, ...open, ...unclear.map((call) => call.path)])];
  }

  const PATHS = [
    '.claude/skills/foo',
    '.claude/Skills/Foo/run.sh',
    '.claude/skills/foo/lib/a.sh',
    '.claude/skills/caf\u00e9/a.sh',
    '.claude/skills/cafe\u0301/b.sh',
    '.claude/skills',
    '.claude/hooks/Scripts/X.sh',
    '.claude/hooks/scripts/x.sh',
    'guides/java/a.md',
    'guides/java',
    'README.md',
    'tools/a.sh',
  ];

  it('for 3,000 made-up trees', () => {
    // A fixed row of numbers, so that a failure can be repeated
    let seed = 2153;
    const next = (limit: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return Math.floor((seed / 2_147_483_648) * limit);
    };
    const some = <T>(items: readonly T[], share: number): T[] =>
      items.filter(() => next(100) < share);
    let empty = 0;
    for (let round = 0; round < 3000; round++) {
      const trees = new Map(
        some([LOCAL, '.claude/settings.json'], 70).map((source) => {
          const tree = new Map<string, string | null>();
          for (const path of some(PATHS, 15)) {
            const known = [...tree.keys()];
            tree.set(
              path,
              known.length > 0 && next(2) === 0 ? (known[next(known.length)] ?? null) : null
            );
          }
          return [source, tree] as const;
        })
      );
      const unclear = some(PATHS, 2).map((path) => ({ path, reason: 'x' }));
      const unknown = [
        ...some([{ path: 's', scope: 'all' as const }], 5),
        ...some([{ path: 'l', scope: 'hooks' as const }], 10),
      ];
      const calls = new Calls(unknown, unclear, trees);
      for (const path of PATHS) {
        const reasons = calls.reasonsFor(path);
        const old = before(unknown, unclear, trees, path);
        if (reasons.length === 0) empty++;
        expect([round, path, reasons.length === 0]).toEqual([round, path, old.length === 0]);
        for (const { way } of reasons) expect(way.length).toBeGreaterThan(0);
        expect(calls.waysTo(path).map(([source]) => source)).toEqual(
          calls.callersOf(path).filter((source) => trees.has(source as string))
        );
      }
    }
    // Both answers occur
    expect(empty).toBeGreaterThan(3000);
    expect(empty).toBeLessThan(33_000);
  });
});
