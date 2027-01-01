/**
 * When an old file is proven to hold nothing of the user's: each case starts from a good one and
 * changes one thing. Anything that a proof does not know must be refused.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  link,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { identityOf, type ProofContext, provesOurs } from '../../../src/core/backup-proofs.js';
import {
  GIT_WORKFLOW_PLACEHOLDER,
  injectGitWorkflowSection,
  renderGitWorkflowSection,
} from '../../../src/core/git-workflow.js';
import { type Lockfile, type LockfileEntry, managedEntryHash } from '../../../src/core/lockfile.js';
import { entryDocHash, registrationHashes } from '../../../src/core/shipped-content.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';
import { LOCKFILE, put, sha256 } from '../../helpers/loss-lab.js';

const AGENT = '.claude/agents/one.md';
const GONE = '.claude/ontology/old.yaml';
const V1 = '# one\nold words\n';
const V2 = '# one\nnew words\n';
const NOW = '9.9.9';

let project: string;
let context: ProofContext;

beforeEach(async () => {
  project = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-proofs-')));
  context = {
    targetDir: project,
    version: NOW,
    before: null,
    candidates: new Set(),
    list: {
      description: '',
      schemaVersion: 1,
      versions: ['1.0.0', '2.0.10', '2.0.53'],
      files: { [AGENT]: [sha256(V1), sha256(V2)], [GONE]: [sha256('x')] },
      entryDocs: [],
      registrations: [],
    },
  };
});
afterEach(async () => {
  await rm(project, { recursive: true, force: true });
});

const proves = async (
  path: string,
  bytes: string | Buffer,
  other: Partial<ProofContext> = {}
): Promise<boolean> =>
  // The sweep keeps a file whose proof throws
  provesOurs(path, Buffer.from(bytes as string), { ...context, ...other }).catch(() => false);

describe('a shipped file', () => {
  const crlf = V1.replaceAll('\n', '\r\n');

  it.each<[string, string, string, boolean]>([
    ['an old version', AGENT, V1, true],
    ['the same with CRLF everywhere', AGENT, crlf, true],
    ['CRLF in one line only', AGENT, V1.replace('\n', '\r\n'), false],
    ['a CR alone', AGENT, `${crlf}\r`, false],
    ['one more space', AGENT, `${V1} `, false],
    ['a byte order mark', AGENT, `\uFEFF${V1}`, false],
    ['nothing in it', AGENT, '', false],
    ['the same at another path', '.claude/agents/two.md', V1, false],
    ['the same with another spelling of the path', '.claude/agents/One.md', V1, false],
    ['a path that only every object has', 'constructor', V1, false],
  ])('%s', async (_name, path, text, expected) => {
    expect(await proves(path, text)).toBe(expected);
  });

  const lock = (text: string, recordsShipped = true): Lockfile =>
    ({
      lockfileVersion: 1,
      generatorVersion: '2.0.50',
      generatedAt: '',
      templateVersion: '2.0.50',
      ...(recordsShipped ? { recordsShipped } : {}),
      files: { [AGENT]: { templateHash: sha256(text), size: 1, component: 'agents' } },
    }) as Lockfile;

  it('an old version that the user put back stays: a trusted lockfile knows the later one', async () => {
    expect(await proves(AGENT, V1, { before: lock(V2) })).toBe(false);
    expect(await proves(AGENT, crlf, { before: lock(V2) })).toBe(false);
    expect(await proves(AGENT, V2, { before: lock(V2) })).toBe(true);
    expect(await proves(AGENT, crlf, { before: lock(V1) })).toBe(true);
    // One that is not trusted can hold what was on the disk, and says nothing
    expect(await proves(AGENT, V1, { before: lock(V2, false) })).toBe(true);
  });

  it('a lockfile does not make a file a shipped one', async () => {
    expect(await proves(AGENT, 'my words', { before: lock('my words') })).toBe(false);
  });
});

describe('a lockfile', () => {
  const time = '2026-12-31T01:02:03.004Z';
  const entry = (component = 'agents'): LockfileEntry =>
    ({ templateHash: sha256(V1), size: 17, component }) as LockfileEntry;
  type Lock = Record<string, unknown> & { files: Record<string, unknown> };
  const good = (): Lock => ({
    lockfileVersion: 1,
    generatorVersion: '2.0.53',
    generatedAt: time,
    templateVersion: '1.0.0',
    recordsShipped: true,
    version: '2.0.10',
    installedAt: time,
    updatedAt: time,
    managedEntryHash: sha256('region'),
    files: { [AGENT]: entry(), [GONE]: entry('ontology') },
  });
  const write = (value: unknown): string => JSON.stringify(value, null, 2);

  beforeEach(async () => {
    const files = { '.claude/agents/own.md': entry() };
    await put(project, LOCKFILE, `${write({ ...good(), generatorVersion: NOW, files })}\n`);
  });

  it.each<[string, (lock: Lock) => string]>([
    ['as it was written', write],
    ['with a line end', (lock) => `${write(lock)}\n`],
    ['with CRLF and tabs', (lock) => JSON.stringify(lock, null, '\t').replaceAll('\n', '\r\n')],
    ['in one line', (lock) => JSON.stringify(lock)],
    ['of this version', (lock) => write({ ...lock, generatorVersion: NOW })],
    [
      'without the fields that came later',
      ({ lockfileVersion, generatedAt, templateVersion, files }) =>
        write({ lockfileVersion, generatorVersion: '2.0.10', generatedAt, templateVersion, files }),
    ],
    [
      'with a path that no release shipped, which is still there',
      (lock) => write({ ...lock, files: { '.claude/agents/own.md': entry() } }),
    ],
  ])('goes %s', async (_name, text) => {
    expect(await proves(LOCKFILE, text(good()))).toBe(true);
  });

  it.each<[string, (lock: Lock) => unknown]>([
    ['a field of the user', (lock) => ({ ...lock, note: 'mine' })],
    ['words in the field for the region', (lock) => ({ ...lock, managedEntryHash: 'ask Anna' })],
    ['an empty field of the user', (lock) => ({ ...lock, note: {} })],
    ['a field that every object has', (lock) => ({ ...lock, constructor: 1 })],
    [
      'a path of the user',
      (lock) => ({ ...lock, files: { 'guides/call Anna on 8 January.md': entry('guides') } }),
    ],
    [
      'a path that is no path',
      (lock) => ({ ...lock, files: { 'note: keep this': entry('unknown') } }),
    ],
    ['a field in an entry', (lock) => ({ ...lock, files: { [AGENT]: { ...entry(), why: 'x' } } })],
    ['an entry of another component', (lock) => ({ ...lock, files: { [AGENT]: entry('rules') } })],
    [
      'a hash that is none',
      (lock) => ({ ...lock, files: { [AGENT]: { ...entry(), templateHash: 'x' } } }),
    ],
    ['a size that is none', (lock) => ({ ...lock, files: { [AGENT]: { ...entry(), size: 1.5 } } })],
    ['an entry as a list', (lock) => ({ ...lock, files: { [AGENT]: [1, 2, 3] } })],
    ['files as a list', (lock) => ({ ...lock, files: [] })],
    ['a version that never was', (lock) => ({ ...lock, version: '2026.12.31' })],
    ['words as a version', (lock) => ({ ...lock, templateVersion: 'ask Anna' })],
    ['words as a time', (lock) => ({ ...lock, generatedAt: 'Thursday' })],
    ['a time in another form', (lock) => ({ ...lock, installedAt: '2026-12-31' })],
    ['another schema', (lock) => ({ ...lock, lockfileVersion: 2 })],
    ['a mark with another value', (lock) => ({ ...lock, recordsShipped: 'yes' })],
    ['a list', (lock) => [lock]],
  ])('stays with %s', async (_name, change) => {
    expect(await proves(LOCKFILE, write(change(good())))).toBe(false);
  });

  // C04: what is there is valid, but no version of ours writes it like that
  it.each([
    'lockfileVersion',
    'generatorVersion',
    'generatedAt',
    'templateVersion',
    'files',
    'version',
    'installedAt',
    'updatedAt',
  ])('stays without %s alone', async (key) => {
    const { [key]: _, ...part } = good();
    expect(await proves(LOCKFILE, write(part))).toBe(false);
  });

  it.each<[string, unknown]>([
    ['only a date', { updatedAt: '2021-04-03T15:30:00.000Z' }],
    ['nothing', {}],
    [
      'a mark that came later',
      { ...good(), generatorVersion: '2.0.10', managedEntryHash: undefined },
    ],
    [
      'a record of the region that came later',
      { ...good(), generatorVersion: '2.0.52', templateVersion: '2.0.10' },
    ],
  ])('stays with %s', async (_name, lock) => {
    context.list.versions.push('2.0.52');
    expect(await proves(LOCKFILE, write(lock))).toBe(false);
  });

  it('goes with the marks of its own version', async () => {
    context.list.versions.push('2.0.46');
    const { managedEntryHash: _, ...lock } = good();
    expect(await proves(LOCKFILE, write({ ...lock, generatorVersion: '2.0.46' }))).toBe(true);
    expect(await proves(LOCKFILE, write({ ...good(), generatorVersion: NOW }))).toBe(true);
  });

  const text = write(good());
  const head = '"lockfileVersion": 1,';
  it.each<[string, string | Buffer]>([
    ['a key twice', text.replace(head, `"version": "my words", ${head}`)],
    ['a number that is written in another way', text.replace(head, '"lockfileVersion": 1.0,')],
    ['an escape', text.replace('"2.0.10"', '"2.0.\\u00310"')],
    ['a space in a text', text.replace('"2.0.10"', '"2.0.10 "')],
    ['keys in an order that is not kept', text.replace(head, `"b": 1, "1": 1, ${head}`)],
    ['a byte order mark', `\uFEFF${text}`],
    ['words behind it', `${text}\nmy words`],
    ['a byte that is no UTF-8', Buffer.concat([Buffer.from(text), Buffer.from([0xe9])])],
    ['nothing in it', ''],
  ])('stays with %s', async (_name, changed) => {
    expect(changed).not.toBe(text);
    expect(await proves(LOCKFILE, changed)).toBe(false);
  });

  it('stays when a path of it is no UTF-8, also when the damaged one is there now', async () => {
    const files = { 'guides/caf\uFFFD.md': entry('guides') };
    await put(project, LOCKFILE, write({ ...good(), files }));
    const damaged = Buffer.from(write({ ...good(), files: { 'guides/caf#.md': entry('guides') } }));
    damaged[damaged.indexOf('#')] = 0xe9;
    expect(await proves(LOCKFILE, damaged)).toBe(false);
    expect(await proves(LOCKFILE, write({ ...good(), files }))).toBe(true);
  });

  it('stays when the present one is missing, is no JSON, or depends on the backup', async () => {
    const at = join(project, LOCKFILE);
    const isProven = (other?: Partial<ProofContext>): Promise<boolean> =>
      proves(LOCKFILE, text, other);
    expect(await isProven()).toBe(true);

    const identity = (await identityOf(at)) ?? '';
    expect(await isProven({ candidates: new Set([identity]) })).toBe(false);

    await rename(at, join(project, 'kept.json'));
    expect(await isProven()).toBe(false);
    await symlink('kept.json', at);
    expect(await isProven()).toBe(false);

    await unlink(at);
    await put(project, LOCKFILE, '{');
    expect(await isProven()).toBe(false);
  });

  it('two names of one file are one file', async () => {
    await link(join(project, LOCKFILE), join(project, 'second.json'));
    const [one, two] = await Promise.all(
      [LOCKFILE, 'second.json'].map((name) => identityOf(join(project, name)))
    );
    expect(one).toBe(two as string);
    expect(await identityOf(join(project, 'nothing'))).toBeNull();
  });
});

describe('a config', () => {
  const CONFIG = '.omcustomrc.json';
  const time = '2026-12-31T01:02:03.004Z';
  const versions = { rules: '2.0.10', agents: '2.0.10', skills: '1.0.0', ontology: '2.0.7' };
  type Config = Record<string, unknown>;
  const good = (): Config => ({
    configVersion: 1,
    version: '2.0.10',
    language: 'ko',
    lastUpdated: time,
    installedComponents: [],
    componentVersions: versions,
    autoUpdate: {},
    preserveFiles: ['CLAUDE.md', 'guides/mine/'],
  });
  const write = (value: unknown): string => JSON.stringify(value, null, 2);

  beforeEach(async () => {
    const componentVersions = {
      rules: NOW,
      agents: NOW,
      skills: NOW,
      hooks: NOW,
      ontology: '2.0.7',
    };
    const now = {
      ...good(),
      version: NOW,
      lastUpdated: '2027-01-01T00:00:00.000Z',
      componentVersions,
    };
    await put(project, CONFIG, write({ ...now, domain: 'backend' }));
  });

  it.each<[string, (config: Config) => unknown]>([
    ['as it was written, with a retired component', (config) => config],
    ['with keys in another order', ({ language, ...rest }) => ({ ...rest, language })],
    ['without versions of components', ({ componentVersions: _, ...rest }) => rest],
  ])('goes %s', async (_name, change) => {
    expect(await proves(CONFIG, write(change(good())))).toBe(true);
  });

  it.each<[string, (config: Config) => unknown]>([
    ['a field of the user', (config) => ({ ...config, note: 'mine' })],
    ['an empty field that is gone', (config) => ({ ...config, customs: {} })],
    ['another value', (config) => ({ ...config, language: 'en' })],
    [
      'a list with one more',
      (config) => ({ ...config, preserveFiles: ['CLAUDE.md', 'guides/mine/', 'x'] }),
    ],
    [
      'a list in another order',
      (config) => ({ ...config, preserveFiles: ['guides/mine/', 'CLAUDE.md'] }),
    ],
    ['another config format', (config) => ({ ...config, configVersion: 0 })],
    [
      'a version that never was',
      (config) => ({ ...config, componentVersions: { skills: '2026.12.31' } }),
    ],
    ['words as a version', (config) => ({ ...config, componentVersions: { skills: 'ask Anna' } })],
    ['a component of the user', (config) => ({ ...config, componentVersions: { ours: '1.0.0' } })],
    [
      'another version of a retired one',
      (config) => ({ ...config, componentVersions: { ontology: '1.0.0' } }),
    ],
    ['versions as a list', (config) => ({ ...config, componentVersions: ['1.0.0'] })],
    ['a main version that never was', (config) => ({ ...config, version: '7.7.7' })],
    ['words as a time', (config) => ({ ...config, lastUpdated: 'Thursday' })],
  ])('stays with %s', async (_name, change) => {
    expect(await proves(CONFIG, write(change(good())))).toBe(false);
  });

  it('stays with a key twice, or a byte order mark', async () => {
    const text = write(good());
    expect(await proves(CONFIG, text)).toBe(true);
    expect(await proves(CONFIG, text.replace('{', '{"language":"my words",'))).toBe(false);
    expect(await proves(CONFIG, `\uFEFF${text}`)).toBe(false);
  });
});

describe('settings', () => {
  type Json = Record<string, unknown>;
  const SETTINGS = '.claude/settings.local.json';
  const hook = (command: string, more: Json = {}): Json => ({ type: 'command', command, ...more });
  const group = (command: string, more: Json = {}): Json => ({
    matcher: 'Bash',
    hooks: [hook(command)],
    ...more,
  });
  const old = group('old', { description: 'ours' });
  const mine = group('mine', { description: 'my words' });
  const fresh = group('fresh', { description: 'ours' });
  const present: Json = {
    permissions: { allow: ['Bash(ls:*)'] },
    empty: {},
    hooks: { PreToolUse: [fresh, mine], Stop: [] },
  };
  const write = (value: unknown): string => JSON.stringify(value, null, 2);

  beforeEach(async () => {
    context.list.registrations = registrationHashes('PreToolUse', {
      ...old,
      hooks: [hook('old', { continueOnBlock: true })],
    });
    await put(project, SETTINGS, write(present));
  });
  const provesHooks = (hooks: unknown, others: Json = {}): Promise<boolean> =>
    proves(SETTINGS, write({ ...others, hooks }));

  it.each<[string, unknown]>([
    ['one that a release wrote is gone', { PreToolUse: [old, mine] }],
    ['it was there twice', { PreToolUse: [old, old] }],
    ['without the description, which is ours', { PreToolUse: [group('old')] }],
    ['an event without any, which is still there', { Stop: [], PreToolUse: [old] }],
    ['no hooks at all', undefined],
  ])('go: %s', async (_name, hooks) => {
    expect(await provesHooks(hooks)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['a hook of the user is gone', { PreToolUse: [old, group('mine too')] }],
    ['one of two equal ones is gone', { PreToolUse: [mine, mine] }],
    ['the description is the one of the user', { PreToolUse: [{ ...old, description: 'mine' }] }],
    ['the group has a field of the user', { PreToolUse: [{ ...old, note: 'mine' }] }],
    [
      'the hook has a field of the user',
      { PreToolUse: [{ ...old, hooks: [hook('old', { note: 1 })] }] },
    ],
    [
      'it has another value',
      { PreToolUse: [{ ...old, hooks: [hook('old', { continueOnBlock: false })] }] },
    ],
    ['another matcher', { PreToolUse: [{ ...old, matcher: 'Edit' }] }],
    ['at another event', { Stop: [old] }],
    ['a group without hooks', { PreToolUse: [{ matcher: 'my words', hooks: [] }] }],
    ['an event without any group', { 'ask Anna before the release': [] }],
    ['words as a group', { PreToolUse: ['my words', old] }],
    ['words as a hook', { PreToolUse: [{ ...old, hooks: ['my words', hook('old')] }] }],
    ['a list as a hook', { PreToolUse: [{ ...old, hooks: [['my words']] }] }],
    ['hooks that are no list', { PreToolUse: [{ ...old, hooks: 'disabled' }] }],
    ['an event that is no list', { PreToolUse: old }],
    ['hooks as a list', [old]],
    ['hooks that are nothing', null],
  ])('stay: %s', async (_name, hooks) => {
    expect(await provesHooks(hooks)).toBe(false);
  });

  it('stay with words as a hook, also when they are still there', async () => {
    const odd = { PreToolUse: [{ ...mine, hooks: ['my words'] }] };
    await put(project, SETTINGS, write({ hooks: odd }));
    expect(await provesHooks(odd)).toBe(false);
  });

  it.each<[string, Json, boolean]>([
    ['the same', { permissions: { allow: ['Bash(ls:*)'] }, empty: {} }, true],
    ['a key that is gone', { env: { MEMO: 'mine' } }, false],
    ['an empty one that is gone', { custom: {} }, false],
    ['a value deep inside', { permissions: { allow: ['Bash(cat:*)'] } }, false],
    ['one more deep inside', { permissions: { allow: ['Bash(ls:*)'], deny: [] } }, false],
  ])('outside of the hooks: %s', async (_name, others, expected) => {
    expect(await provesHooks({ PreToolUse: [old] }, others)).toBe(expected);
  });

  it('empty hooks that are gone are no proof, like every other empty object', async () => {
    expect(await provesHooks({})).toBe(true);
    await put(project, SETTINGS, write({ permissions: {} }));
    expect(await provesHooks({})).toBe(false);
    // What a release wrote may leave nothing behind
    expect(await provesHooks({ PreToolUse: [old] })).toBe(true);
  });

  it('a byte order mark is no matter when both have it', async () => {
    const text = `\uFEFF${write({ hooks: { PreToolUse: [old] } })}`;
    expect(await proves(SETTINGS, text)).toBe(false);
    await put(project, SETTINGS, `\uFEFF${write(present)}`);
    expect(await proves(SETTINGS, text)).toBe(true);
    expect(await proves(SETTINGS, text.slice(1))).toBe(false);
  });

  it('stay when the folder of the present file is a link', async () => {
    const text = write({ hooks: { PreToolUse: [old] } });
    expect(await proves(SETTINGS, text)).toBe(true);
    await rename(join(project, '.claude'), join(project, 'real'));
    await symlink('real', join(project, '.claude'));
    expect(await proves(SETTINGS, text)).toBe(false);
  });

  it('the other settings file has the same proof, and looks at itself', async () => {
    const text = write({ hooks: { PreToolUse: [old, mine] } });
    await put(project, '.claude/settings.json', '{}');
    expect(await proves('.claude/settings.json', text)).toBe(false);
    await put(project, '.claude/settings.json', write(present));
    expect(await proves('.claude/settings.json', text)).toBe(true);
  });
});

describe('an entry document', () => {
  const DOC = 'CLAUDE.md';
  const START = '# Mine\n<!-- omcustom:start -->\n';
  const END = '<!-- omcustom:end -->\nbelow\n';
  const TEMPLATE = `# AI\nskills/ # Skills (7 directories)\n${GIT_WORKFLOW_PLACEHOLDER}\nend\n`;
  const git = (): string => renderGitWorkflowSection(project, 'en');
  const region = (section = git()): string =>
    `${TEMPLATE.replace(GIT_WORKFLOW_PLACEHOLDER, section)}\n`;
  const doc = (managed: string): string => `${START}${managed}${END}`;
  const recording = (
    hash: string | undefined,
    recordsShipped = true,
    generatorVersion = '2.0.53'
  ): Partial<ProofContext> => ({
    before: {
      lockfileVersion: 1,
      generatorVersion,
      generatedAt: '',
      templateVersion: '',
      ...(recordsShipped ? { recordsShipped } : {}),
      ...(hash === undefined ? {} : { managedEntryHash: hash }),
      files: {},
    } as Lockfile,
  });

  beforeEach(async () => {
    context.list.entryDocs = [entryDocHash(TEMPLATE)];
    await put(project, DOC, doc('the new text\n'));
  });

  describe('with a record of what was written', () => {
    const wrote = TEMPLATE.replace(GIT_WORKFLOW_PLACEHOLDER, 'the branches of last week');
    const record = recording(managedEntryHash(wrote));

    it.each<[string, string, boolean]>([
      ['as it was written', doc(wrote), true],
      ['with CRLF in all of the region', doc(wrote.replaceAll('\n', '\r\n')), true],
      ['with CRLF in one line', doc(wrote.replace('\n', '\r\n')), false],
      ['another count', doc(wrote.replace('(7 ', '(8 ')), false],
      ['a word more', doc(wrote.replace('end', 'end of mine')), false],
      ['a space at the end', doc(`${wrote} \n`), false],
      ['another line above', doc(wrote).replace('# Mine', '# Mine, once'), false],
      ['another line below', `${doc(wrote)}more\n`, false],
      ['a marker with a space behind it', doc(wrote).replace('start -->', 'start --> '), false],
      ['no markers', wrote, false],
      ['a second region', `${doc(wrote)}${doc(wrote)}`, false],
    ])('%s', async (_name, text, expected) => {
      expect(await proves(DOC, text, record)).toBe(expected);
    });

    // C03
    it('a record in the lockfile of a version that did not write one says nothing', async () => {
      const older = recording(managedEntryHash(wrote), true, '2.0.52');
      expect(await proves(DOC, doc(wrote), older)).toBe(false);
      expect(await proves(DOC, doc(region()), older)).toBe(true);
      expect(await proves(DOC, doc(wrote), recording(managedEntryHash(wrote), true, NOW))).toBe(
        true
      );
    });

    it('the text of a release that was not the last one written here', async () => {
      expect(await proves(DOC, doc(region()), record)).toBe(false);
      expect(await proves(DOC, doc(region()))).toBe(true);
    });

    it('bytes that are no UTF-8 are not taken for what they look like', async () => {
      const damaged = Buffer.from(`${doc(wrote)}caf#\n`);
      damaged[damaged.lastIndexOf('#')] = 0xe9;
      const looksLike = (managed: string): string => `${doc(managed)}caf\uFFFD\n`;
      await put(project, DOC, looksLike('the new text\n'));
      expect(damaged.toString()).toBe(looksLike(wrote));
      expect(await proves(DOC, damaged, record)).toBe(false);
      expect(await proves(DOC, looksLike(wrote), record)).toBe(true);
    });
  });

  it.each<[string, () => string, boolean]>([
    ['as a release rendered it', () => region(), true],
    ['with another count', () => region().replace('(7 ', '(114 '), true],
    ['with CRLF', () => region().replaceAll('\n', '\r\n'), true],
    ['a count that the tool cannot write', () => region().replace('(7 ', '(0037 '), false],
    ['a count that is a message', () => region().replace('(7 ', '(20270108 '), false],
    ['a branch row less', () => region(git().split('\n').slice(0, -1).join('\n')), false],
    ['the section twice', () => region(`${git()}\n${git()}`), false],
    // C05
    ['the placeholder in place of the section', () => region(GIT_WORKFLOW_PLACEHOLDER), false],
    ['a word more', () => region().replace('end', 'end of mine'), false],
    ['a line end more', () => `${region()}\n`, false],
    ['without the last line end', () => region().slice(0, -1), false],
  ])('without a record: %s', async (_name, managed, expected) => {
    expect(await proves(DOC, doc(managed()))).toBe(expected);
    expect(await proves(DOC, doc(managed()), recording(undefined))).toBe(expected);
    // A lockfile that is not trusted says nothing
    expect(await proves(DOC, doc(managed()), recording(sha256('x'), false))).toBe(expected);
  });

  it.each([
    'en',
    'ko',
  ] as const)('without a record, no count may be missing: %s', async (language) => {
    const template = await readFile(resolveTemplatePath(`CLAUDE.md.${language}`), 'utf-8');
    const text = injectGitWorkflowSection(template, project, language);
    expect(await proves(DOC, doc(`${text}\n`))).toBe(true);
    const counts = [...text.matchAll(/(?<=\()\d+(?= (?:디렉토리|directories|파일|files)\))/g)];
    expect(counts).toHaveLength(2);
    for (const { 0: count, index } of counts) {
      const edited = text.slice(0, index) + text.slice(index + count.length);
      expect(await proves(DOC, doc(`${edited}\n`))).toBe(false);
      const other = `${text.slice(0, index)}7${text.slice(index + count.length)}`;
      expect(await proves(DOC, doc(`${other}\n`))).toBe(true);
    }
  });

  it('without a record, the template of this version counts too', async () => {
    context.list.entryDocs = [sha256('another')];
    const template = await readFile(resolveTemplatePath('CLAUDE.md.ko'), 'utf-8');
    const text = injectGitWorkflowSection(template, project, 'ko');
    expect(await proves(DOC, doc(`${text}\n`))).toBe(true);
    expect(await proves(DOC, doc(`${text}mine\n`))).toBe(false);
  });
});

describe('a .gitignore', () => {
  it.each<[string, string | Buffer, string | Buffer, boolean]>([
    ['lines were added', 'a\nb', 'a\nb\n.omcustom-backup-*\n', true],
    ['nothing was added', 'a\n', 'a\n', true],
    ['a line is gone', 'a\n# until March\n', 'a\n', false],
    ['a line is in front now', 'a\n', 'b\na\n', false],
    ['bytes that are no text', Buffer.from([0xe9, 0x0a]), Buffer.from([0xe9, 0x0a, 0x61]), true],
    ['what only looks like them', Buffer.from([0xe9, 0x0a]), '\uFFFD\n', false],
  ])('%s', async (_name, old, now, expected) => {
    await writeFile(join(project, '.gitignore'), now);
    expect(await proves('.gitignore', old)).toBe(expected);
  });

  it('a link to the copy proves nothing', async () => {
    await put(project, 'copy/gitignore', 'a\n');
    await symlink('copy/gitignore', join(project, '.gitignore'));
    expect(await proves('.gitignore', 'a\n')).toBe(false);
  });
});

it('a file that nothing is known about stays, whatever is in it', async () => {
  for (const path of ['.mcp.json', '.claude/rules/index.yaml', 'AGENTS.md', 'notes.md']) {
    await put(project, path, '{}');
    expect([path, await proves(path, '{}')]).toEqual([path, false]);
  }
});
