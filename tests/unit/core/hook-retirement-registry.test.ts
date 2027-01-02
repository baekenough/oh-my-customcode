/**
 * The registry of outdated hook registrations (#2143): what identifies a hook, what the file may hold,
 * and how the generator makes it from release tags. The generator runs on throwaway repositories
 * whose releases carry their own hooks.json and converter; the last block looks at the packaged file.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { generateRetiredHooks, main } from '../../../scripts/generate-retired-template-paths.js';
import { LEGACY_SUCCESSORS } from '../../../src/core/hook-group-merge.js';
import {
  buildGuardedCommand,
  convertHooksJson,
  type RawHooksJson,
} from '../../../src/core/hooks-settings.js';
import {
  hookIdentity,
  parseRetiredHooks,
  type RetiredHooksFile,
} from '../../../src/core/retired-hooks.js';
import { envWithoutGit } from '../../helpers/git-env.js';
import {
  call,
  command,
  guarded,
  identityOf,
  type LabHook,
  listHooks,
  NEW,
  OLD,
  PAUSE_BODY,
  registryFile,
  SCRIPT,
  type toHooks,
  toHooksJson,
} from '../../helpers/hook-lab.js';

const ROOT = resolve(import.meta.dir, '../../..');

describe('the text of the guard around a hook', () => {
  it('never changes: outdated hooks of older releases are recognized by it', () => {
    const condition = '((.tool_input.command // "") | test("git push"))';
    expect(buildGuardedCommand(condition, PAUSE_BODY)).toBe(
      guarded('command', 'git push', PAUSE_BODY)
    );
  });

  it('the made-up hooks.json converts to the made-up settings', () => {
    const { hooks } = convertHooksJson(toHooksJson(Object.values(OLD)) as RawHooksJson);
    const identities = (list: LabHook[]) => list.map(identityOf).sort();
    expect(identities(listHooks(hooks as ReturnType<typeof toHooks>))).toEqual(
      identities(Object.values(OLD))
    );
  });
});

describe('the identity of a registration', () => {
  it('is event, matcher as a set, and the whole hook', async () => {
    const of = ({ event, matcher, hook }: LabHook) => hookIdentity(event, matcher, hook);

    for (const item of [...Object.values(OLD), ...Object.values(NEW)]) {
      expect(of(item)).toBe(identityOf(item));
    }
    const { event, hook } = OLD.costCap;
    expect(hookIdentity(event, 'Edit|Bash', hook)).toBe(hookIdentity(event, ' Bash | Edit ', hook));
    expect(hookIdentity('Stop', undefined, hook)).toBe(hookIdentity('Stop', '*', hook));
    expect(hookIdentity('Stop', '', hook)).toBe(hookIdentity('Stop', '*', hook));
    const others = [
      hookIdentity('Stop', 'Edit|Bash', hook),
      hookIdentity(event, 'Edit', hook),
      hookIdentity(event, 'Edit|Bash', { ...hook, timeout: 5 }),
      hookIdentity(event, 'Edit|Bash', { ...hook, continueOnBlock: false }),
      hookIdentity(event, 'Edit|Bash', { ...hook, command: `${hook.command} ` }),
    ];
    expect(others).not.toContain(of(OLD.costCap));
  });
});

describe('the registry file', () => {
  it('is read by hash', async () => {
    const found = parseRetiredHooks(registryFile());
    expect(found.size).toBe(Object.keys(OLD).length);
    expect(found.get(identityOf(OLD.alpha))?.replacedBy).toBe(identityOf(NEW.merged));
    expect(found.get(identityOf(OLD.pause))?.replacedBy).toBeUndefined();
  });

  const [hash, other] = [identityOf(OLD.pause), identityOf(OLD.prompt)];
  const invalid: Record<string, unknown> = {
    'another schema version': { schemaVersion: 2, hooks: [] },
    'no list': { schemaVersion: 1 },
    'no object': null,
    'an entry without a hash': { schemaVersion: 1, hooks: [{ event: 'Stop', hashes: [] }] },
    'a hash in upper case': {
      schemaVersion: 1,
      hooks: [{ event: 'Stop', hashes: [hash.toUpperCase()] }],
    },
    'a successor that is no hash': {
      schemaVersion: 1,
      hooks: [{ event: 'Stop', replacedBy: 'Lab: x', hashes: [hash] }],
    },
    'the same hash twice': {
      schemaVersion: 1,
      hooks: [
        { event: 'Stop', hashes: [hash, other] },
        { event: 'Stop', hashes: [other] },
      ],
    },
  };
  for (const [name, data] of Object.entries(invalid)) {
    it(`is refused with ${name}`, async () => {
      expect(() => parseRetiredHooks(data)).toThrow();
    });
  }
});

describe('the generator', () => {
  let repo: string;

  const git = (...args: string[]): string =>
    execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], {
      cwd: repo,
      env: {
        ...envWithoutGit({ pinConfig: true }),
        GIT_AUTHOR_NAME: 'Lab',
        GIT_AUTHOR_EMAIL: 'lab@example.invalid',
        GIT_COMMITTER_NAME: 'Lab',
        GIT_COMMITTER_EMAIL: 'lab@example.invalid',
      },
      stdio: 'pipe',
    }).toString();
  const put = async (path: string, content: string): Promise<void> => {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), content);
  };

  /** The converter source of a release, as far as the generator reads it. */
  const converter = (decision: string): string =>
    `export const CLASSIFICATION_TABLE: ClassificationEntry[] = [
  {
    event: 'PreToolUse',
    description:
      '${OLD.pause.description}',
    decision: '${decision}',
    reason:
      'one that names decision: and event: too',
  },
];
`;
  /** Commit a state, and tag it when it is a release. */
  async function commit(
    hooks: readonly LabHook[],
    { tag, decision = 'wrap-guard' }: { tag?: string; decision?: string | null } = {}
  ): Promise<void> {
    await put('templates/.claude/hooks/hooks.json', JSON.stringify(toHooksJson(hooks)));
    if (decision !== null) await put('src/core/hooks-settings.ts', converter(decision));
    git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', tag ?? 'work');
    if (tag) git('tag', tag);
  }
  const generate = async (): Promise<RetiredHooksFile> => generateRetiredHooks(repo);
  const hashesOf = ({ hooks }: RetiredHooksFile): string[] =>
    hooks.flatMap((entry) => entry.hashes).sort();
  const raw = { ...OLD.pause, hook: command(PAUSE_BODY) };

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'omcustom-hook-registry-'));
    git('init', '-q', '-b', 'main');
    await writeFile(join(repo, 'package.json'), '{"version": "1.9.0"}');
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
  });

  it('records what a release wrote and the working tree no longer has, with its successor', async () => {
    await commit([OLD.pause, OLD.notify, OLD.budget, OLD.collector], { tag: 'v1.1.53' });
    await commit([NEW.notify, NEW.budget]);

    const file = await generate();

    expect(hashesOf(file)).toEqual(
      [OLD.pause, OLD.notify, OLD.budget, OLD.collector].map(identityOf).sort()
    );
    expect(await successorOf(OLD.notify)).toBe(identityOf(NEW.notify));
    expect(await successorOf(OLD.budget)).toBe(identityOf(NEW.budget));
    expect(await successorOf(OLD.pause)).toBeUndefined();
    expect(await successorOf(OLD.collector)).toBeUndefined();
  });

  it('a hook of a group whose other hooks stay has no successor', async () => {
    const stays = { ...OLD.escalation, hook: command('echo stays') };
    await commit([stays, OLD.escalation], { tag: 'v1.1.53' });
    await commit([stays]);

    const [entry] = (await generate()).hooks;

    expect(entry?.script).toContain('lab-escalation.sh');
    expect(entry?.replacedBy).toBeUndefined();
  });

  // Two calls of one script in one event, each with a group and arguments of its own (N-H1)
  const pack = (args: string, matcher: string): LabHook => ({
    event: 'PreToolUse',
    matcher,
    description: `Lab: pack for ${args}`,
    hook: { ...OLD.injector.hook, command: call(SCRIPT.injector, ` ${args}`) },
  });
  const [release, delegation] = [pack('commit-release', 'Bash'), pack('delegation', 'Agent')];
  const successorOf = async (item: LabHook): Promise<string | undefined> =>
    (await generate()).hooks.find(({ hashes }) => hashes.includes(identityOf(item)))?.replacedBy;

  it('another call of the script that was there before did not replace the one that went', async () => {
    await commit([release, delegation], { tag: 'v1.1.53' });
    await commit([delegation]);

    expect(await successorOf(release)).toBeUndefined();
  });

  it('of two calls of a script, the one with the same arguments is the successor', async () => {
    const narrowed = { ...release, matcher: 'Bash|Write', description: 'Lab: reworded' };
    await commit([release, delegation], { tag: 'v1.1.53' });
    await commit([narrowed, delegation]);

    expect(await successorOf(release)).toBe(identityOf(narrowed));
  });

  it('a call with new arguments replaces the only one that was there', async () => {
    await commit([release], { tag: 'v1.1.53' });
    await commit([delegation]);

    expect(await successorOf(release)).toBe(identityOf(delegation));
  });

  it('a hook without a description is not the successor of another without one', async () => {
    const bare = (item: LabHook, text: string): LabHook => {
      const { description: _none, ...rest } = item;
      return { ...rest, hook: command(text) } as LabHook;
    };
    const old = bare(OLD.notify, 'echo old');
    await commit([old], { tag: 'v1.1.53' });
    await commit([bare(OLD.notify, 'echo one'), bare(OLD.notify, 'echo two')]);

    expect(await successorOf(old)).toBeUndefined();
  });

  it('stops when several hooks could be the successor, and asks which one it is', async () => {
    await commit([release], { tag: 'v1.1.53' });
    await commit([delegation, pack('review', 'Read')]);

    await expect(generate()).rejects.toThrow('2 possible successors');

    const successors = LEGACY_SUCCESSORS as Record<string, string>;
    successors[release.description] = delegation.description;
    try {
      expect(await successorOf(release)).toBe(identityOf(delegation));
    } finally {
      delete successors[release.description];
    }
  });

  it('leaves out what no release wrote into settings', async () => {
    // Before v1.1.53 there was no converter: hooks.json was not wired, also not this home script
    const home = { ...OLD.collector, hook: command('~/.claude/hooks/lab/session-end.sh') };
    await commit([home, OLD.prompt], { tag: 'v1.0.0', decision: null });
    await commit([OLD.pause], { tag: 'v1.1.53' });
    // A draft that never was in a release
    await commit([{ ...OLD.notify, hook: command('echo draft') }]);
    await commit([]);

    const hashes = hashesOf(await generate());

    expect(hashes).toEqual([identityOf(OLD.pause)]);
    expect(hashes).not.toContain(identityOf(raw));
  });

  it('gives the same result whatever commits lie between the releases', async () => {
    await commit([OLD.pause, OLD.notify], { tag: 'v1.1.53' });
    await commit([OLD.beta]);
    await commit([NEW.notify]);
    const before = await generate();

    // What a squash merge leaves
    git('reset', '-q', '--soft', 'v1.1.53');
    git('commit', '-q', '-m', 'squashed');

    expect(await generate()).toEqual(before);
  });

  it('records both forms when a release changed how a hook is written', async () => {
    await commit([OLD.pause], { tag: 'v1.1.53', decision: 'drop-condition' });
    await commit([OLD.pause], { tag: 'v1.1.54', decision: 'wrap-guard' });

    await commit([], {});
    expect(hashesOf(await generate())).toEqual([OLD.pause, raw].map(identityOf).sort());
  });

  it('records the old guard of the development server hook, with the quiet one after it', async () => {
    const isDevServer = ({ description }: { description?: string }): boolean =>
      description?.includes('foreground dev server') === true;
    const hooksJson = JSON.parse(
      await readFile(join(ROOT, 'templates/.claude/hooks/hooks.json'), 'utf-8')
    ) as RawHooksJson;
    const PreToolUse = hooksJson.hooks.PreToolUse?.filter(isDevServer) ?? [];
    const description = PreToolUse[0]?.description ?? '';
    const release = (decision: string): string => {
      const text = converter(decision).replace(OLD.pause.description ?? '', description);
      expect(text).toContain(description);
      return text;
    };
    await put('templates/.claude/hooks/hooks.json', JSON.stringify({ hooks: { PreToolUse } }));
    for (const [tag, decision] of [
      ['v1.1.53', 'wrap-guard'],
      ['v1.1.54', 'quiet-guard'],
    ] as const) {
      await put('src/core/hooks-settings.ts', release(decision));
      git('add', '-A');
      git('commit', '-q', '-m', tag);
      git('tag', tag);
    }

    const { hooks } = await generate();

    const [group] = convertHooksJson({ hooks: { PreToolUse } }).hooks.PreToolUse ?? [];
    const quiet = group?.hooks[0];
    const [, condition = ''] = /jq -e '(.*?)' >/.exec(quiet?.command ?? '') ?? [];
    const command = buildGuardedCommand(condition, PreToolUse[0]?.hooks[0]?.command ?? '');
    const idOf = (hook: object) => hookIdentity('PreToolUse', group?.matcher, hook as never);
    expect(hooks).toEqual([
      {
        event: 'PreToolUse',
        description,
        replacedBy: idOf(quiet ?? {}),
        hashes: [idOf({ ...quiet, command })],
      },
    ]);
  });

  it('drops a hook that is shipped again', async () => {
    await commit([OLD.notify], { tag: 'v1.1.53' });
    await commit([], { tag: 'v1.1.54' });
    expect(hashesOf(await generate())).toEqual([identityOf(OLD.notify)]);

    await commit([OLD.notify]);

    expect(hashesOf(await generate())).toEqual([]);
  });

  it('refuses a checkout without the release tags, and a release it does not understand', async () => {
    await commit([OLD.notify], { tag: 'v1.1.60' });
    await expect(generate()).rejects.toThrow('tags');

    git('tag', 'v1.1.53');
    await put(
      'src/core/hooks-settings.ts',
      'export const CLASSIFICATION_TABLE = [\n  other,\n];\n'
    );
    git('commit', '-q', '-am', 'odd');
    git('tag', 'v1.1.61');
    await expect(generate()).rejects.toThrow('classification');

    await put('src/core/hooks-settings.ts', converter('another-guard'));
    git('commit', '-q', '-am', 'a later decision');
    git('tag', '-f', 'v1.1.61');
    await expect(generate()).rejects.toThrow('understood 0 of 1 classification entries');
  });

  it('--check notices a stale file, and passes after a run without it', async () => {
    await put('templates/deprecated-files.json', '{"description":"","files":[]}');
    await put('package.json', '{ "version": "1.1.54" }');
    await put('templates/CLAUDE.md.en', 'entry doc\n');
    await commit([OLD.notify], { tag: 'v1.1.53' });
    await commit([]);

    const spies = (['log', 'error'] as const).map((method) =>
      spyOn(console, method).mockImplementation(() => {})
    );
    try {
      expect(main(['--check'], repo)).toBe(1);
      expect(main([], repo)).toBe(0);
      expect(main(['--check'], repo)).toBe(0);
      await commit([OLD.notify]);
      expect(main(['--check'], repo)).toBe(1);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });

  it('runs without installed packages, as the CI job does', async () => {
    const bare = join(repo, 'bare');
    for (const dir of ['src', 'scripts']) {
      await cp(join(ROOT, dir), join(bare, dir), { recursive: true });
    }
    await cp(join(ROOT, 'package.json'), join(bare, 'package.json'));

    const { status, stderr } = spawnSync(
      process.execPath,
      ['--no-install', '-e', "await import('./scripts/generate-retired-template-paths.ts')"],
      { cwd: bare, encoding: 'utf-8' }
    );

    expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
  });
});

describe('the packaged registry', () => {
  // Red until the generator ran after the last change of hooks.json
  it('holds nothing that is shipped now, and names only current successors', async () => {
    const read = async (path: string): Promise<unknown> =>
      JSON.parse(await readFile(join(ROOT, 'templates', path), 'utf-8'));
    const { hooks } = convertHooksJson((await read('.claude/hooks/hooks.json')) as RawHooksJson);
    const current = Object.entries(hooks).flatMap(([event, groups]) =>
      groups.flatMap((group) => group.hooks.map((hook) => hookIdentity(event, group.matcher, hook)))
    );

    const retired = parseRetiredHooks(await read('retired-hooks.json'));

    expect([...retired.keys()].filter((hash) => current.includes(hash))).toEqual([]);
    const successors = [...retired.values()].flatMap(({ replacedBy }) => replacedBy ?? []);
    expect(successors.filter((hash) => !current.includes(hash))).toEqual([]);
  });

  it('names no path outside the project', async () => {
    const text = await readFile(join(ROOT, 'templates/retired-hooks.json'), 'utf-8');
    expect(text).not.toMatch(/~\/|\$HOME/);
  });
});
