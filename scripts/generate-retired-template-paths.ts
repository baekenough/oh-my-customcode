/**
 * Regenerate templates/retired-template-paths.json (#1935), templates/retired-hooks.json (#2143), the
 * hashes in templates/deprecated-files.json and templates/shipped-content.json from git history.
 *
 *   bun run scripts/generate-retired-template-paths.ts           # write the file
 *   bun run scripts/generate-retired-template-paths.ts --check   # exit 1 when it is stale
 *
 * A path is retired when some commit reachable from HEAD added, modified or deleted
 * `templates/<path>`, `<path>` lies inside a lockfile component, and `templates/<path>` does not
 * exist in the working tree. History is read with `--no-renames`, so a renamed file's old path is
 * a deletion and is listed; `-m` also reads merge commits against each parent. For every path,
 * the SHA-256 of each regular-file blob it ever had (both sides of every change) is recorded.
 *
 * A hook registration is retired when a release (a `v*` tag that has the converter, so v1.1.53 and
 * later: older ones wrote no hooks into settings) wrote it and the working tree no longer does. Only
 * what a release really wrote is recorded, in the exact form it wrote.
 *
 * The shipped content is what the releases before the version in package.json shipped, by their tags (and
 * by a commit where a release has no tag):
 * it changes only when that version does, and has to be generated again then.
 *
 * Runs without installed packages in CI: it and what it imports use Node's own modules only.
 *
 * Requires a git checkout with full history: a shallow clone would silently drop paths retired
 * before its cut-off, so generation refuses to run there.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rewriteRelativeHookCommand } from '../src/core/hook-command-migration.js';
import { LEGACY_SUCCESSORS } from '../src/core/hook-group-merge.js';
import {
  type ClassificationEntry,
  convertHooksJson,
  HOOK_DECISIONS,
  type HookDecision,
  type RawHooksJson,
  type SettingsHookCommand,
} from '../src/core/hooks-settings.js';
import {
  hookIdentity,
  parseRetiredHooks,
  RETIRED_HOOKS_FILE,
  RETIRED_HOOKS_SCHEMA_VERSION,
  type RetiredHook,
  type RetiredHookEntry,
  type RetiredHooksFile,
} from '../src/core/retired-hooks.js';
import {
  DEPRECATED_FILES_FILE,
  type DeprecatedFilesFile,
  isRetirablePath,
  RETIRED_TEMPLATE_PATHS_DESCRIPTION,
  RETIRED_TEMPLATE_PATHS_FILE,
  RETIRED_TEMPLATE_PATHS_SCHEMA_VERSION,
  type RetiredTemplatePathsFile,
} from '../src/core/retired-template-paths.js';
import {
  entryDocHash,
  parseShippedContent,
  registrationHashes,
  SHIPPED_CONTENT_FILE,
  SHIPPED_CONTENT_SCHEMA_VERSION,
  type ShippedContentFile,
} from '../src/core/shipped-content.js';

const TEMPLATES_PREFIX = 'templates/';

/** Environment for git children: drop every `GIT_*` variable so git resolves `repoRoot` itself. */
function gitEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
}

function runGit(repoRoot: string, args: string[], input?: string): Buffer {
  // A user's log.showSignature would add GPG output to the parsed log.
  const result = spawnSync('git', ['-c', 'log.showSignature=false', ...args], {
    cwd: repoRoot,
    env: gitEnv(),
    input,
    maxBuffer: 512 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    const detail = result.error?.message ?? String(result.stderr).trim();
    throw new Error(`git ${args[0]} failed in ${repoRoot}: ${detail}`);
  }
  return result.stdout;
}

/**
 * Parse `git log --raw --no-abbrev -z --format=` output into install path → regular-file blob ids.
 * Only paths under `templates/` that `isWanted` are kept; by default those inside a lockfile
 * component.
 */
export function parseRawLog(
  output: string,
  isWanted: (path: string) => boolean = isRetirablePath
): Map<string, Set<string>> {
  const blobs = new Map<string, Set<string>>();
  const tokens = output.split('\0');
  for (let index = 0; index < tokens.length; index++) {
    const header = tokens[index].replace(/^\s+/, '');
    if (!header.startsWith(':')) {
      continue;
    }
    index++;
    const templatePath = tokens[index] ?? '';
    const path = templatePath.slice(TEMPLATES_PREFIX.length);
    if (!templatePath.startsWith(TEMPLATES_PREFIX) || !isWanted(path)) {
      continue;
    }
    const [srcMode, dstMode, srcBlob, dstBlob] = header.slice(1).split(' ');
    const ids = blobs.get(path) ?? new Set<string>();
    for (const [mode, blob] of [
      [srcMode, srcBlob],
      [dstMode, dstBlob],
    ]) {
      if (mode?.startsWith('100') && blob !== undefined && !/^0+$/.test(blob)) {
        ids.add(blob);
      }
    }
    blobs.set(path, ids);
  }
  return blobs;
}

const sha256 = (content: Buffer): string => createHash('sha256').update(content).digest('hex');

/**
 * Parse `git cat-file --batch` output into blob id → `digest` (SHA-256) of the blob content.
 * @throws when git reports an object as missing, the output is truncated, or an id of
 *   `expectedIds` has no entry
 */
export function parseCatFileBatch(
  output: Buffer,
  expectedIds: readonly string[],
  digest: (content: Buffer) => string = sha256
): Map<string, string> {
  const hashes = new Map<string, string>();
  let offset = 0;
  while (offset < output.length) {
    const newline = output.indexOf(0x0a, offset);
    if (newline === -1) {
      throw new Error('truncated git cat-file output');
    }
    const header = output.subarray(offset, newline).toString('utf-8');
    const match = /^([0-9a-f]+) blob (\d+)$/.exec(header);
    if (!match) {
      throw new Error(`unexpected git cat-file output: ${header}`);
    }
    const start = newline + 1;
    const end = start + Number(match[2]);
    if (end > output.length) {
      throw new Error('truncated git cat-file output');
    }
    hashes.set(match[1], digest(output.subarray(start, end)));
    offset = end + 1;
  }
  const absent = expectedIds.filter((id) => !hashes.has(id));
  if (absent.length > 0) {
    throw new Error(`git cat-file did not return blob(s): ${absent.join(', ')}`);
  }
  return hashes;
}

function existsInWorkingTree(repoRoot: string, path: string): boolean {
  try {
    lstatSync(join(repoRoot, TEMPLATES_PREFIX, path));
    return true;
  } catch {
    return false;
  }
}

function sortCodeUnits(values: Iterable<string>): string[] {
  return [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** @throws in a shallow clone, which lacks versions without saying so */
function assertFullHistory(repoRoot: string): void {
  const shallow = runGit(repoRoot, ['rev-parse', '--is-shallow-repository'])
    .toString('utf-8')
    .trim();
  if (shallow !== 'false') {
    throw new Error(
      `${repoRoot} is a shallow clone: retired template paths require full git history ` +
        '(git fetch --unshallow)'
    );
  }
}

/** The digests of blobs, by id. */
function readBlobs(
  repoRoot: string,
  ids: Iterable<string>,
  digest?: (content: Buffer) => string
): Map<string, string> {
  const blobIds = sortCodeUnits(new Set(ids));
  if (blobIds.length === 0) return new Map();
  const output = runGit(repoRoot, ['cat-file', '--batch'], `${blobIds.join('\n')}\n`);
  return parseCatFileBatch(output, blobIds, digest);
}

/**
 * The hashes of every version that the history has of the wanted paths, sorted.
 * @throws when git fails or the checkout is shallow
 */
function readShippedVersions(
  repoRoot: string,
  isWanted: (path: string) => boolean
): Map<string, string[]> {
  assertFullHistory(repoRoot);
  // --full-history: history simplification would prune a side branch whose changes a merge
  // discarded (the merge is TREESAME to its first parent), and with it shipped blob versions.
  // With git 2.52, `-m` already lists those commits (measured); the flag states the requirement
  // instead of relying on that.
  const log = runGit(repoRoot, [
    'log',
    '--full-history',
    '-m',
    '--no-renames',
    '--raw',
    '--no-abbrev',
    '-z',
    '--format=',
    '--',
    TEMPLATES_PREFIX,
  ]).toString('utf-8');
  const blobs = parseRawLog(log, isWanted);
  const hashes = readBlobs(
    repoRoot,
    [...blobs.values()].flatMap((ids) => [...ids])
  );
  return new Map(
    sortCodeUnits(blobs.keys()).map((path) => [
      path,
      sortCodeUnits(new Set([...(blobs.get(path) ?? [])].map((id) => hashes.get(id) ?? ''))),
    ])
  );
}

/**
 * Compute the retired template paths of the checkout at `repoRoot`.
 * @throws when git fails or the checkout is shallow
 */
export function generateRetiredTemplatePaths(repoRoot: string): RetiredTemplatePathsFile {
  const versions = readShippedVersions(
    repoRoot,
    (path) => isRetirablePath(path) && !existsInWorkingTree(repoRoot, path)
  );
  return {
    description: RETIRED_TEMPLATE_PATHS_DESCRIPTION,
    schemaVersion: RETIRED_TEMPLATE_PATHS_SCHEMA_VERSION,
    paths: [...versions].map(([path, sha256]) => ({ path, sha256 })),
  };
}

/**
 * `templates/deprecated-files.json`, which is written by hand, with the hashes of every version that
 * was shipped at each path. Two of these paths are outside the lockfile components.
 * @throws when git fails, or when the history has no version of a path
 */
export function generateDeprecatedFiles(repoRoot: string): DeprecatedFilesFile {
  const file = JSON.parse(
    readFileSync(join(repoRoot, TEMPLATES_PREFIX, DEPRECATED_FILES_FILE), 'utf-8')
  ) as DeprecatedFilesFile;
  const wanted = new Set(file.files.map(({ path }) => path));
  const versions = readShippedVersions(repoRoot, (path) => wanted.has(path));
  const files = file.files.map((entry) => {
    const sha256 = versions.get(entry.path);
    if (sha256 === undefined) throw new Error(`no release shipped ${entry.path}`);
    return { ...entry, sha256 };
  });
  return { ...file, files };
}

const HOOKS_JSON = 'templates/.claude/hooks/hooks.json';
const CONVERTER = 'src/core/hooks-settings.ts';
/** The first release that wrote hooks into settings; without this tag the tags are not there. */
const FIRST_RELEASE_WITH_HOOKS = 'v1.1.53';
const RELEASE_TAG = /^v\d+\.\d+\.\d+$/;
/**
 * Tags that are no release: made in one clone and never pushed. There is no GitHub release 0.46.0, and npm
 * goes from 0.45.3 to 0.46.1. A list that counts such a tag is stale in every other clone, as in CI.
 */
const UNRELEASED_TAGS: ReadonlySet<string> = new Set(['v0.46.0']);
/**
 * Releases without a tag, and the commit that npm names for the package. 2.0.0 was published by mistake
 * in place of 1.1.107: its tag and its GitHub release are gone, the package is still there. The commit is
 * in the history of develop.
 */
const UNTAGGED_RELEASES: ReadonlyMap<string, string> = new Map([
  ['2.0.0', '05a7975a001430d3852267b13093601049a02fac'],
]);

interface Release {
  version: string;
  /** The tag or the commit */
  ref: string;
}

const RETIRED_HOOKS_DESCRIPTION =
  'Hook registrations that a release of oh-my-customcode (v1.1.53 and later) wrote into project ' +
  'settings and that the current one no longer ships (#2143). Generated from the release tags by ' +
  'scripts/generate-retired-template-paths.ts; do not edit by hand. "hashes": SHA-256 of event, ' +
  'matcher and the whole hook. "replacedBy": the hash of the current registration that took over.';

/** One hook of a converted hooks.json. */
interface Registration {
  event: string;
  description?: string;
  script?: string;
  identity: string;
  /** What tells hooks apart: script and arguments, else the hook type */
  key: string;
  /** Keys of what stood next to it: its group, and every script call of the event */
  siblings: string[];
}

function keyOf(hook: SettingsHookCommand): { script?: string; key: string } {
  const command = hook.command ?? '';
  const call = rewriteRelativeHookCommand(command) ?? command;
  const match = /^bash "\$\{CLAUDE_PROJECT_DIR:-\.\}\/(\.claude\/hooks\/[\w./-]+\.sh)"(.*)$/.exec(
    call
  );
  if (match === null) return { key: `inline ${hook.type}` };
  return { script: match[1], key: `${match[1]}${match[2]}` };
}

/** What converting `hooksJson` with the decisions of `table` writes into settings. */
export function listRegistrations(
  hooksJson: RawHooksJson,
  table?: readonly ClassificationEntry[]
): Registration[] {
  return Object.entries(convertHooksJson(hooksJson, table).hooks).flatMap(([event, groups]) => {
    const calls = groups.flatMap(({ hooks }) => hooks.map(keyOf)).filter(({ script }) => script);
    return groups.flatMap(({ matcher, description, hooks }) => {
      const siblings = [...hooks.map(keyOf), ...calls].map(({ key }) => key);
      return hooks.map((hook) => ({
        event,
        description,
        ...keyOf(hook),
        identity: hookIdentity(event, matcher, hook),
        siblings,
      }));
    });
  });
}

/**
 * The CLASSIFICATION_TABLE in the converter source of a release. The old code is not run.
 * @throws when an entry is not understood
 */
export function parseClassification(source: string): ClassificationEntry[] {
  const start = source.indexOf('export const CLASSIFICATION_TABLE');
  const table = source.slice(start, source.indexOf('\n];', start));
  const text = "'((?:[^'\\\\]|\\\\.)*)'";
  const entry = new RegExp(`event: ${text},\\s*description:\\s*${text},\\s*decision: ${text}`, 'g');
  const isDecision = (text: string): text is HookDecision =>
    (HOOK_DECISIONS as readonly string[]).includes(text);
  const entries = [...table.matchAll(entry)].flatMap(([, event, description, decision]) =>
    // An unknown one is left out, and the count below stops the run
    isDecision(decision)
      ? [{ event, description: description.replace(/\\(.)/g, '$1'), decision, reason: '' }]
      : []
  );
  const expected = table.match(/^\s*decision:/gm)?.length ?? 0;
  if (start === -1 || entries.length !== expected || expected === 0) {
    throw new Error(`understood ${entries.length} of ${expected} classification entries`);
  }
  return entries;
}

const numbersOf = (version: string): number[] =>
  version
    .replace(/^v|-.*$/g, '')
    .split('.')
    .map(Number);

/** Below 0 when the first version is the older one. */
function compareVersions(first: string, second: string): number {
  const other = numbersOf(second);
  const differences = numbersOf(first).map((number, at) => number - other[at]);
  return differences.find((difference) => difference !== 0) ?? 0;
}

const readOwnVersion = (repoRoot: string): string =>
  (JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf-8')) as { version: string })
    .version;

/**
 * All releases, oldest first. One of `untagged` counts when it is older than the checkout, and then its
 * commit goes before a tag that somebody made.
 * @throws when the tags or such a commit are missing: the lists would lack a release without saying so
 */
function listReleases(
  repoRoot: string,
  untagged: ReadonlyMap<string, string> = UNTAGGED_RELEASES
): Release[] {
  const tags = runGit(repoRoot, ['tag', '-l', 'v*'])
    .toString('utf-8')
    .split('\n')
    .filter((tag) => RELEASE_TAG.test(tag) && !UNRELEASED_TAGS.has(tag));
  if (!tags.includes(FIRST_RELEASE_WITH_HOOKS)) {
    throw new Error(`${repoRoot} lacks the release tags (git fetch --tags)`);
  }
  const refs = new Map(tags.map((tag) => [tag.slice(1), tag]));
  const own = readOwnVersion(repoRoot);
  for (const [version, commit] of untagged) {
    if (compareVersions(version, own) >= 0) continue;
    if (resolveIds(repoRoot, [`${commit}^{commit}`])[0] !== commit) {
      throw new Error(
        `${repoRoot} lacks commit ${commit}, from which ${version} was published without a tag: ` +
          'it is in the history of develop of baekenough/oh-my-customcode'
      );
    }
    refs.set(version, commit);
  }
  return [...refs]
    .map(([version, ref]) => ({ version, ref }))
    .sort((a, b) => compareVersions(a.version, b.version));
}

/** The ids of objects by name; what does not exist has the name in place of an id. */
function resolveIds(repoRoot: string, names: readonly string[]): string[] {
  const format = '--batch-check=%(objectname)';
  return runGit(repoRoot, ['cat-file', format], `${names.join('\n')}\n`)
    .toString('utf-8')
    .split('\n');
}

/** Every distinct pair of hooks.json and converter that a release shipped, oldest first. */
function readReleases(
  repoRoot: string,
  releases: readonly Release[]
): Array<{ hooksJson: string; converter: string }> {
  const names = releases.flatMap(({ ref }) => [`${ref}:${HOOKS_JSON}`, `${ref}:${CONVERTER}`]);
  const ids = resolveIds(repoRoot, names);
  const pairs = new Set<string>();
  for (let index = 0; index < names.length; index += 2) {
    const pair = ids.slice(index, index + 2);
    if (pair.every((id) => /^[0-9a-f]+$/.test(id))) pairs.add(pair.join(' '));
  }
  const read = (id = ''): string => runGit(repoRoot, ['cat-file', 'blob', id]).toString('utf-8');
  return [...pairs].map((pair) => {
    const [hooksJson, converter] = pair.split(' ');
    return { hooksJson: read(hooksJson), converter: read(converter) };
  });
}

/**
 * The current registration that took the place of an old one. First in the group with the same
 * description, or the one {@link LEGACY_SUCCESSORS} names; then among the calls of the same script.
 * In both, the hook with the same script and arguments goes before a new one, and a hook that already
 * stood next to the old one did not replace it.
 * @throws when several hooks qualify: which one it is has to be stated
 */
function findSuccessor(old: Registration, current: readonly Registration[]): string | undefined {
  const { description = '' } = old;
  const successor = Object.hasOwn(LEGACY_SUCCESSORS, description)
    ? LEGACY_SUCCESSORS[description]
    : description;
  const inEvent = current.filter(({ event }) => event === old.event);
  const groups = [
    inEvent.filter((now) => successor !== '' && now.description === successor),
    inEvent.filter((now) => old.script !== undefined && now.script === old.script),
  ];
  for (const group of groups) {
    const same = group.filter(({ key }) => key === old.key);
    const found = same.length > 0 ? same : group.filter(({ key }) => !old.siblings.includes(key));
    if (found.length > 1) {
      throw new Error(
        `${old.event} hook "${old.description}" (${old.key}) has ${found.length} possible successors: ` +
          'give the one that replaces it a group of its own and name that in LEGACY_SUCCESSORS'
      );
    }
    if (found[0]) return found[0].identity;
  }
  return undefined;
}

/**
 * Compute the retired hook registrations of the checkout at `repoRoot`, which has to have a package.json:
 * a release without a tag counts when it is older than that version.
 * @throws when git fails, the release tags are missing or a release is not understood
 */
export function generateRetiredHooks(repoRoot: string): RetiredHooksFile {
  const current = listRegistrations(
    JSON.parse(readFileSync(join(repoRoot, HOOKS_JSON), 'utf-8')) as RawHooksJson
  );
  const shipped = new Set(current.map(({ identity }) => identity));
  // Later releases win: their groups say what stood next to a hook when it was last shipped
  const retired = new Map<string, RetiredHook>();
  for (const { hooksJson, converter } of readReleases(repoRoot, listReleases(repoRoot))) {
    const registrations = listRegistrations(
      JSON.parse(hooksJson) as RawHooksJson,
      parseClassification(converter)
    );
    for (const old of registrations.filter(({ identity }) => !shipped.has(identity))) {
      const { event, description, script, identity } = old;
      const replacedBy = findSuccessor(old, current);
      retired.set(identity, { event, description, script, replacedBy });
    }
  }
  const entries = new Map<string, RetiredHookEntry>();
  for (const hash of sortCodeUnits(retired.keys())) {
    const hook = retired.get(hash) as RetiredHook;
    const key = JSON.stringify([hook.event, hook.description, hook.script, hook.replacedBy]);
    const entry = entries.get(key) ?? { ...hook, hashes: [] };
    entry.hashes.push(hash);
    entries.set(key, entry);
  }
  const file: RetiredHooksFile = {
    description: RETIRED_HOOKS_DESCRIPTION,
    schemaVersion: RETIRED_HOOKS_SCHEMA_VERSION,
    hooks: sortCodeUnits(entries.keys()).map((key) => entries.get(key) as RetiredHookEntry),
  };
  parseRetiredHooks(file);
  return file;
}

const SHIPPED_CONTENT_DESCRIPTION =
  'SHA-256 of everything that the releases of oh-my-customcode before this version shipped, from ' +
  'their tags: files by project path, entry documents without counts, and hook registrations. ' +
  'Generated by scripts/generate-retired-template-paths.ts; do not edit by hand.';

/** What a release puts at the same path of a project. */
const PROJECT_FILE = /^(?:\.claude|guides)\//;
/** What a release makes the CLAUDE.md of a project from. */
const ENTRY_DOC = /^CLAUDE\.md\.(?:en|ko)$/;

/** The regular files in the templates of these releases: blob ids by path. */
function readTemplateTrees(
  repoRoot: string,
  releases: readonly Release[]
): Map<string, Set<string>> {
  const blobs = new Map<string, Set<string>>();
  const trees = resolveIds(
    repoRoot,
    releases.map(({ ref }) => `${ref}:templates`)
  ).filter((id) => /^[0-9a-f]+$/.test(id));
  for (const tree of new Set(trees)) {
    const entries = runGit(repoRoot, ['ls-tree', '-r', '-z', tree]).toString('utf-8').split('\0');
    for (const entry of entries) {
      const [, blob, path] = /^100\d+ blob ([0-9a-f]+)\t(.+)$/s.exec(entry) ?? [];
      if (blob === undefined || path === undefined) continue;
      blobs.set(path, (blobs.get(path) ?? new Set()).add(blob));
    }
  }
  return blobs;
}

/**
 * Compute `templates/shipped-content.json` of the checkout at `repoRoot`.
 * @throws when git fails, the checkout is shallow or lacks a release
 */
export function generateShippedContent(
  repoRoot: string,
  untagged?: ReadonlyMap<string, string>
): ShippedContentFile {
  assertFullHistory(repoRoot);
  const own = readOwnVersion(repoRoot);
  const releases = listReleases(repoRoot, untagged).filter(
    ({ version }) => compareVersions(version, own) < 0
  );
  const blobs = readTemplateTrees(repoRoot, releases);
  const paths = sortCodeUnits(blobs.keys()).filter((path) => PROJECT_FILE.test(path));
  const idsOf = (path: string): string[] => [...(blobs.get(path) ?? [])];
  const hashes = readBlobs(repoRoot, paths.flatMap(idsOf));
  const entryDocs = readBlobs(
    repoRoot,
    [...blobs.keys()].filter((path) => ENTRY_DOC.test(path)).flatMap(idsOf),
    (content) => entryDocHash(content.toString('utf-8'))
  );
  // Some releases had templates with a version of their own, which projects recorded
  const manifests = resolveIds(
    repoRoot,
    releases.map(({ ref }) => `${ref}:templates/manifest.json`)
  ).filter((id) => /^[0-9a-f]+$/.test(id));
  const versions = readBlobs(repoRoot, manifests, (content) =>
    String((JSON.parse(content.toString('utf-8')) as { version?: unknown }).version)
  );
  const registrations = readReleases(repoRoot, releases).flatMap(({ hooksJson, converter }) => {
    const { hooks } = convertHooksJson(
      JSON.parse(hooksJson) as RawHooksJson,
      parseClassification(converter)
    );
    return Object.entries(hooks).flatMap(([event, groups]) =>
      groups.flatMap((group) => registrationHashes(event, { ...group }))
    );
  });
  return parseShippedContent({
    description: SHIPPED_CONTENT_DESCRIPTION,
    schemaVersion: SHIPPED_CONTENT_SCHEMA_VERSION,
    versions: sortCodeUnits(
      new Set([...releases.map(({ version }) => version), ...versions.values()])
    ).filter((version) => /^\d+\.\d+\.\d+$/.test(version)),
    files: Object.fromEntries(
      paths.map((path) => [
        path,
        sortCodeUnits(new Set(idsOf(path).map((id) => hashes.get(id) ?? ''))),
      ])
    ),
    entryDocs: sortCodeUnits(new Set(entryDocs.values())),
    registrations: sortCodeUnits(new Set(registrations)),
  });
}

/** One line for each list of hashes, so that a diff shows what changed. */
export const serializeShippedContent = (file: ShippedContentFile): string =>
  `${JSON.stringify(file, null, 2).replace(/\[[^\]]*\]/g, (list) => list.replace(/\s+/g, ' '))}\n`;

/** Serialize exactly as committed: 2-space JSON with a trailing newline. */
export function serializeRetiredTemplatePaths(
  file: RetiredTemplatePathsFile | RetiredHooksFile | DeprecatedFilesFile
): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * CLI entry point. Writes the files, or with `--check` compares them.
 * @returns process exit code
 */
export function main(argv: readonly string[], repoRoot: string = process.cwd()): number {
  let files: Array<{ name: string; expected: string; count: string }>;
  try {
    const paths = generateRetiredTemplatePaths(repoRoot);
    const hooks = generateRetiredHooks(repoRoot);
    const deprecated = generateDeprecatedFiles(repoRoot);
    const shipped = generateShippedContent(repoRoot);
    files = [
      {
        name: RETIRED_TEMPLATE_PATHS_FILE,
        expected: serializeRetiredTemplatePaths(paths),
        count: `${paths.paths.length} paths`,
      },
      {
        name: RETIRED_HOOKS_FILE,
        expected: serializeRetiredTemplatePaths(hooks),
        count: `${hooks.hooks.flatMap(({ hashes }) => hashes).length} hooks`,
      },
      {
        name: DEPRECATED_FILES_FILE,
        expected: serializeRetiredTemplatePaths(deprecated),
        count: `${deprecated.files.flatMap(({ sha256 }) => sha256).length} hashes`,
      },
      {
        name: SHIPPED_CONTENT_FILE,
        expected: serializeShippedContent(shipped),
        count: `${Object.keys(shipped.files).length} paths`,
      },
    ];
  } catch (err) {
    console.error(`generate-retired-template-paths: ${(err as Error).message}`);
    return 1;
  }

  let status = 0;
  for (const { name, expected, count } of files) {
    const target = join(repoRoot, 'templates', name);
    if (!argv.includes('--check')) {
      writeFileSync(target, expected, 'utf-8');
      console.log(`generate-retired-template-paths: wrote templates/${name} (${count})`);
      continue;
    }
    let actual: string | null = null;
    try {
      actual = readFileSync(target, 'utf-8');
    } catch {
      // A missing file is reported as stale below.
    }
    if (actual === expected) {
      console.log(`generate-retired-template-paths: ${name} is up to date (${count})`);
      continue;
    }
    console.error(
      `generate-retired-template-paths: templates/${name} is stale; ` +
        'run bun run scripts/generate-retired-template-paths.ts. If it is up to date in another ' +
        'clone, compare the tags: one that was never pushed changes the list ' +
        '(git tag -l "v*", git ls-remote --tags origin)'
    );
    status = 1;
  }
  return status;
}

if (import.meta.main) {
  process.exit(main(process.argv.slice(2)));
}
