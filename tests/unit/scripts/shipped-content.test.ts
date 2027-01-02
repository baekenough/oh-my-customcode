/**
 * The list of everything that earlier releases shipped (templates/shipped-content.json): how it is made
 * from release tags, what it leaves out, and when it is refused. On throwaway repositories, so that it
 * runs in shallow checkouts too; the last block looks at the packaged file.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  generateRetiredHooks,
  generateShippedContent,
  main,
  serializeShippedContent,
} from '../../../scripts/generate-retired-template-paths.js';
import {
  entryDocHash,
  parseShippedContent,
  registrationHash,
  registrationHashes,
} from '../../../src/core/shipped-content.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';
import { envWithoutGit } from '../../helpers/git-env.js';
import { sha256 } from '../../helpers/loss-lab.js';

const AGENT = '.claude/agents/one.md';
const STATUS = '.claude/statusline.sh';
const DOC = 'tree\nskills/ # Skills (10 directories)\nagents/ # Agents (2 files)\n';
const LIST = 'templates/shipped-content.json';

let scratch: string;
let repo: string;

function git(...args: string[]): void {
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
  });
}

async function put(path: string, content: string): Promise<void> {
  await mkdir(dirname(join(repo, path)), { recursive: true });
  await writeFile(join(repo, path), content);
}

/** Commit these templates, and tag the commit */
async function commit(files: Record<string, string>, tag?: string): Promise<void> {
  for (const [path, content] of Object.entries(files)) await put(`templates/${path}`, content);
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', tag ?? 'work');
  if (tag) git('tag', tag);
}

const setVersion = (version: string): Promise<void> =>
  put('package.json', JSON.stringify({ version }));

const hook = { type: 'command', command: 'echo one' };
const group = { matcher: 'Bash', hooks: [hook], description: 'One hook' };
const hooksJson = JSON.stringify({ hooks: { PreToolUse: [group] } });
/** As far as the generator reads it */
const CONVERTER = `export const CLASSIFICATION_TABLE: ClassificationEntry[] = [
  { event: 'PreToolUse',
    description: 'Another hook',
    decision: 'wrap-guard',
    reason: '' },
];
`;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'omcustom-shipped-'));
  repo = join(scratch, 'repo');
  await mkdir(repo);
  git('init', '-q', '-b', 'main');
  await put('src/core/hooks-settings.ts', CONVERTER);
  await setVersion('1.2.0');
  const first = {
    [AGENT]: 'v1\n',
    [STATUS]: 'status v1\n',
    'CLAUDE.md.en': DOC,
    'CLAUDE.md.ko': 'ko',
  };
  await commit({ ...first, '.claude/hooks/hooks.json': hooksJson }, 'v1.1.53');
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

const filesOf = (): Record<string, string[]> => generateShippedContent(repo).files;

describe('the files', () => {
  it('every version of every earlier release, also at paths that are gone', async () => {
    await commit({ [AGENT]: 'v2\n', 'guides/old.md': 'old\n' }, 'v1.1.60');
    git('rm', '-q', 'templates/guides/old.md');
    await commit({ [AGENT]: 'v1\n' }, 'v1.1.100');

    expect(filesOf()).toEqual({
      [AGENT]: [sha256('v1\n'), sha256('v2\n')].sort(),
      '.claude/hooks/hooks.json': [sha256(hooksJson)],
      [STATUS]: [sha256('status v1\n')],
      'guides/old.md': [sha256('old\n')],
    });
  });

  it.each<[string, () => Promise<void>]>([
    ['a commit that no release holds', () => commit({ [AGENT]: 'draft\n' })],
    ['the version in package.json', () => commit({ [AGENT]: 'now\n' }, 'v1.2.0')],
    ['a later release', () => commit({ [AGENT]: 'later\n' }, 'v1.10.0')],
    ['a candidate', () => commit({ [AGENT]: 'rc\n' }, 'v1.1.99-rc.1')],
    ['a tag of something else', () => commit({ [AGENT]: 'other\n' }, 'serve-v1.1.0')],
    [
      'a link, and what no project gets at this path',
      async () => {
        await symlink('one.md', join(repo, 'templates/.claude/agents/link.md'));
        await commit({ 'manifest.json': '{}', 'README.md': 'x' }, 'v1.1.54');
      },
    ],
  ])('not %s', async (_name, add) => {
    const before = filesOf();
    await add();
    expect(filesOf()).toEqual(before);
  });

  it('the same with and without a tag that was never a release', async () => {
    const before = generateShippedContent(repo);
    const manifest = (version: string) => ({ 'manifest.json': JSON.stringify({ version }) });
    const old = { 'CLAUDE.md.en': 'old', 'guides/draft.md': 'draft\n', ...manifest('0.46.0') };
    await commit(old, 'v0.46.0');
    await commit({ 'CLAUDE.md.en': DOC, ...manifest('1.1.53') });
    expect(generateShippedContent(repo)).toEqual(before);

    // Its neighbour is one
    await commit({ [AGENT]: 'real\n' }, 'v0.46.1');
    const { files, versions } = generateShippedContent(repo);
    expect(files[AGENT]).toContain(sha256('real\n'));
    expect(versions).toContain('0.46.1');
    expect(versions).not.toContain('0.46.0');
  });

  describe('a release without a tag', () => {
    const idOf = (name: string): string =>
      execFileSync('git', ['rev-parse', name], {
        cwd: repo,
        env: envWithoutGit({ pinConfig: true }),
        encoding: 'utf-8',
      }).trim();

    it('counts by its commit, also when somebody tagged another one', async () => {
      await commit({ [AGENT]: 'untagged\n', 'guides/old.md': 'old\n' });
      const untagged = new Map([['1.1.60', idOf('HEAD')]]);
      await commit({ [AGENT]: 'later\n' });
      const before = generateShippedContent(repo, new Map());
      const after = generateShippedContent(repo, untagged);
      expect(after.versions).toEqual([...before.versions, '1.1.60'].sort());
      expect(after.files).toEqual({
        ...before.files,
        [AGENT]: [sha256('v1\n'), sha256('untagged\n')].sort(),
        'guides/old.md': [sha256('old\n')],
      });

      git('tag', 'v1.1.60');
      expect(generateShippedContent(repo, untagged)).toEqual(after);
    });

    it('is an error when its commit is missing, and of no matter to an older checkout', async () => {
      const gone = new Map([['1.1.60', 'f'.repeat(40)]]);
      expect(() => generateShippedContent(repo, gone)).toThrow(
        `lacks commit ${'f'.repeat(40)}, from which 1.1.60 was published without a tag`
      );
      expect(generateShippedContent(repo, new Map([['1.2.0', 'f'.repeat(40)]])).versions).toEqual([
        '1.1.53',
      ]);
    });

    it('is an error when the repository has something else under that hash', () => {
      const tree = new Map([['1.1.60', idOf('HEAD^{tree}')]]);
      expect(() => generateShippedContent(repo, tree)).toThrow('lacks commit ');
    });

    it('2.0.0 is one: this repository has no such commit, and the run says so', async () => {
      await setVersion('2.0.1');
      expect(() => generateShippedContent(repo)).toThrow('from which 2.0.0 was published');
    });
  });

  it('a script counts as well, and the order of the tags does not matter', async () => {
    await put('templates/.claude/hooks/scripts/one.sh', 'echo\n');
    await chmod(join(repo, 'templates/.claude/hooks/scripts/one.sh'), 0o755);
    await commit({}, 'v1.1.70');
    await commit({ [AGENT]: 'late fix\n' }, 'v1.1.54');
    const files = filesOf();
    expect(files['.claude/hooks/scripts/one.sh']).toEqual([sha256('echo\n')]);
    expect(files[AGENT]).toEqual([sha256('v1\n'), sha256('late fix\n')].sort());
    expect(Object.keys(files)).toEqual(Object.keys(files).sort());
  });
});

describe('the retired hooks', () => {
  it('are described as the newest release did that had them, v1.1.100 after v1.1.99', async () => {
    const shipAs = (description: string, tag?: string): Promise<void> => {
      const hooks = { PreToolUse: [{ ...group, description }] };
      return commit({ '.claude/hooks/hooks.json': JSON.stringify({ hooks }) }, tag);
    };
    await shipAs('Newer words', 'v1.1.100');
    await shipAs('Older words', 'v1.1.99');
    await commit({ '.claude/hooks/hooks.json': '{"hooks":{}}' });
    const { hooks } = generateRetiredHooks(repo);
    expect(hooks.map(({ description }) => description)).toEqual(['Newer words']);
  });
});

describe('the versions', () => {
  it('of the earlier tags, and of their templates, which were counted on their own once', async () => {
    await commit({ 'manifest.json': '{"version":"0.9.1"}' }, 'v1.1.54');
    await commit({ 'manifest.json': '{"version":"1.1.55"}' }, 'v1.1.55');
    await commit({ 'manifest.json': '{"version":"1.2.0"}' }, 'v1.2.0');
    expect(generateShippedContent(repo).versions).toEqual(['0.9.1', '1.1.53', '1.1.54', '1.1.55']);
  });
});

describe('the entry documents', () => {
  it('both languages, whatever counts they name', async () => {
    await commit({ 'CLAUDE.md.en': DOC.replace('10', '11').replace('(2', '(3') }, 'v1.1.54');
    await commit({ 'CLAUDE.md': 'of this repository', 'CLAUDE.md.ko': 'ko 2' }, 'v1.1.55');
    const { entryDocs } = generateShippedContent(repo);
    expect(entryDocs).toEqual([DOC, 'ko', 'ko 2'].map(entryDocHash).sort());
    expect(entryDocs).not.toContain(entryDocHash(DOC.replace('tree', 'my tree')));
  });
});

describe('the registrations', () => {
  it('hold what a release wrote, also without the fields that settings can lose', () => {
    const { registrations } = generateShippedContent(repo);
    const { description: _, ...bare } = group;
    const isListed = (fields: object, form: object): boolean =>
      registrations.includes(registrationHash('PreToolUse', { ...fields }, form));
    expect(isListed(group, hook)).toBe(true);
    expect(isListed(bare, hook)).toBe(true);
    // Anything else that somebody wrote there is the user's
    expect(isListed({ ...group, description: 'My words' }, hook)).toBe(false);
    expect(isListed({ ...group, note: 'mine' }, hook)).toBe(false);
    expect(isListed({ ...group, matcher: 'Bash|Edit' }, hook)).toBe(false);
    expect(isListed(group, { ...hook, timeout: 7 })).toBe(false);
    expect(registrations).not.toContain(registrationHash('PostToolUse', group, hook));
  });

  it('the order of keys says nothing, another value of a lost field does', () => {
    const one = { ...hook, continueOnBlock: true };
    const hashes = registrationHashes('Stop', { description: 'd', hooks: [one] });
    expect(hashes).toHaveLength(4);
    const turned = Object.fromEntries(Object.entries(one).reverse());
    expect(hashes).toContain(registrationHash('Stop', { hooks: [], description: 'd' }, turned));
    expect(hashes).toContain(registrationHash('Stop', {}, hook));
    expect(hashes).not.toContain(registrationHash('Stop', {}, { ...one, continueOnBlock: false }));
    expect(registrationHashes('Stop', { description: 'no hooks' })).toEqual([]);
  });
});

describe('when it is made', () => {
  const quiet = (run: () => number): { code: number; said: string } => {
    const spies = (['log', 'error'] as const).map((name) =>
      spyOn(console, name).mockImplementation(() => {})
    );
    try {
      const code = run();
      return { code, said: spies.flatMap((spy) => spy.mock.calls.flat()).join('\n') };
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  };

  it('a change of a template leaves it as it is, a new version makes it stale', async () => {
    await put('templates/deprecated-files.json', '{"description":"","files":[]}');
    await commit({});
    expect(quiet(() => main([], repo)).code).toBe(0);
    await commit({ [AGENT]: 'v2\n' }, 'v1.2.0');
    expect(quiet(() => main(['--check'], repo)).said).toContain(
      'shipped-content.json is up to date'
    );
    await setVersion('1.2.1');
    const { code, said } = quiet(() => main(['--check'], repo));
    expect(code).toBe(1);
    expect(said).toContain('templates/shipped-content.json is stale');
    expect(said).toContain('one that was never pushed changes the list');
    expect(quiet(() => main([], repo)).code).toBe(0);
    expect(quiet(() => main(['--check'], repo)).code).toBe(0);
    const { files } = JSON.parse(await readFile(join(repo, LIST), 'utf-8'));
    expect(files[AGENT]).toContain(sha256('v2\n'));
  });

  it('is the same text each time, with one line for each list', () => {
    const text = serializeShippedContent(generateShippedContent(repo));
    expect(serializeShippedContent(generateShippedContent(repo))).toBe(text);
    expect(JSON.parse(text)).toEqual(generateShippedContent(repo));
    expect(text).toContain(`\n    "${AGENT}": [ "${sha256('v1\n')}" ],\n`);
  });

  it('refuses a shallow clone, and one without the release tags', () => {
    const clone = (name: string, ...options: string[]): string => {
      git('clone', '-q', ...options, `file://${repo}`, join(scratch, name));
      return join(scratch, name);
    };
    expect(() => generateShippedContent(clone('shallow', '--depth', '1'))).toThrow('shallow clone');
    expect(() => generateShippedContent(clone('without-tags', '--no-tags'))).toThrow(
      'lacks the release tags (git fetch --tags)'
    );
  });
});

describe('a list that is not as it was made is refused', () => {
  const hash = sha256('x');
  const good = {
    schemaVersion: 1,
    versions: ['1.0.0'],
    files: { a: [hash] },
    entryDocs: [hash],
    registrations: [hash],
  };

  it('the one that is', () => {
    expect(parseShippedContent(good)).toEqual(good as never);
  });

  it.each<[string, unknown]>([
    ['nothing', null],
    ['another schema', { ...good, schemaVersion: 2 }],
    ['no versions', { ...good, versions: [] }],
    ['words as a version', { ...good, versions: ['1.0.0', 'ask Anna'] }],
    ['no files', { ...good, files: {} }],
    ['files as a list', { ...good, files: [[hash]] }],
    ['a path without hashes', { ...good, files: { a: [] } }],
    ['a cut hash', { ...good, files: { a: [hash.slice(1)] } }],
    ['no entry documents', { ...good, entryDocs: undefined }],
    ['registrations that are none', { ...good, registrations: [1] }],
  ])('%s', (_name, data) => {
    expect(() => parseShippedContent(data)).toThrow();
  });
});

describe('the packaged list', () => {
  it('is valid, and knows the files that no lockfile records', async () => {
    const text = await readFile(resolveTemplatePath('shipped-content.json'), 'utf-8');
    const { files, entryDocs, registrations } = parseShippedContent(JSON.parse(text));
    expect(files[STATUS]?.length).toBeGreaterThan(10);
    expect(files['.claude/schemas/tool-inputs.json']).toBeDefined();
    expect(Object.keys(files).length).toBeGreaterThan(400);
    expect(entryDocs.length).toBeGreaterThan(50);
    expect(registrations.length).toBeGreaterThan(200);
  });

  it('has 2.0.0, which npm offers and no tag names', async () => {
    const text = await readFile(resolveTemplatePath('shipped-content.json'), 'utf-8');
    const { files, versions } = parseShippedContent(JSON.parse(text));
    expect(versions).toContain('2.0.0');
    const onlyThere = {
      '.claude/rules/SHOULD-memory-integration.md': '6311b3b104c5',
      'guides/external-tools/ecc-absorption-decisions.md': '31367acb0072',
      'guides/multi-provider-exec/README.md': '104bcb6c9580',
    };
    for (const [path, start] of Object.entries(onlyThere)) {
      expect(files[path]?.filter((hash) => hash.startsWith(start))).toHaveLength(1);
    }
  });
});
