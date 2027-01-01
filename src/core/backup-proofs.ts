/**
 * Proofs that an old file holds nothing of the user's that would be lost with it: each one looks at the
 * bytes of the old file, and at the project as it is now. Whatever a proof does not recognise is no
 * proof, and the file stays in the backup.
 */

import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { resolveTemplatePath } from '../utils/fs.js';
import { parseJson } from '../utils/parse.js';
import { CONFIG_FILE } from './config.js';
import { parseEntryDoc } from './entry-merger.js';
import { GIT_WORKFLOW_PLACEHOLDER, renderGitWorkflowSection } from './git-workflow.js';
import { compareSemver } from './installation.js';
import { getEntryTemplateName } from './layout.js';
import {
  isTrustedLockfile,
  LOCKFILE_COMPONENTS,
  LOCKFILE_NAME,
  type Lockfile,
  managedEntryHash,
  resolveLockfileComponent,
} from './lockfile.js';
import { hasPlainCounts } from './scope-filter.js';
import { entryDocHash, registrationHash, type ShippedContentFile } from './shipped-content.js';

/** What the proofs know besides the bytes. */
export interface ProofContext {
  targetDir: string;
  list: ShippedContentFile;
  /** The version of this omcustom */
  version: string;
  /** The lockfile from before the run. It can speak for a file of the user's, never against it */
  before: Lockfile | null;
  /** The files that may be deleted, by {@link identityOf}: none of them proves another one */
  candidates: ReadonlySet<string>;
}

type Proof = (bytes: Buffer, context: ProofContext, path: string) => Promise<boolean>;
type Json = Record<string, unknown>;

const sha256 = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');

const isPlain = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Throws for anything that is no UTF-8: read loosely, a damaged text looks like the original. */
const readText = (bytes: Buffer): string =>
  new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);

/** Tells files apart, whatever their names are; null when nothing is there. */
export async function identityOf(place: string): Promise<string | null> {
  const found = await lstat(place, { bigint: true }).catch(() => null);
  return found === null ? null : `${found.dev}:${found.ino}`;
}

/** The text with LF, when every one of its line ends is CRLF; else null. */
function withLineFeeds(text: string): string | null {
  const isMixed = /(?:^|[^\r])\n|\r(?!\n)/.test(text);
  return isMixed || !text.includes('\r\n') ? null : text.replaceAll('\r\n', '\n');
}

/**
 * The present file at a project path. Throws when it is reached through a link, or is one of the
 * files that may be deleted: it would not stay.
 */
async function readPresent({ targetDir, candidates }: ProofContext, path: string): Promise<Buffer> {
  let place = targetDir;
  for (const part of path.split('/')) {
    place = join(place, part);
    if ((await lstat(place)).isSymbolicLink()) throw new Error('it is reached through a link');
  }
  if (!(await lstat(place)).isFile()) throw new Error('it is no regular file');
  if (candidates.has((await identityOf(place)) ?? '')) throw new Error('it is in the backup');
  return readFile(place);
}

/**
 * The value of a JSON text that says nothing else: written again, it is the same text apart from the
 * white space between its parts. So no key is there twice, and no number or escape changes. Throws for
 * any other text.
 */
function readStrictJson(bytes: Buffer): { value: unknown; hasBom: boolean } {
  const decoded = readText(bytes);
  const hasBom = decoded.startsWith('\uFEFF');
  const text = hasBom ? decoded.slice(1) : decoded;
  const value = parseJson(text);
  const compact = text.replace(/("(?:[^"\\]|\\.)*")|\s+/g, '$1');
  if (compact !== JSON.stringify(value)) throw new Error('it cannot be written the same again');
  return { value, hasBom };
}

/** {@link readStrictJson} for an object without a byte order mark. */
function readStrictObject(bytes: Buffer): Json {
  const { value, hasBom } = readStrictJson(bytes);
  if (!isPlain(value) || hasBom) throw new Error('it is no plain object');
  return value;
}

const isSame = (value: unknown, now: Json, key: string): boolean =>
  Object.hasOwn(now, key) && isDeepStrictEqual(value, now[key]);

const isTime = (value: unknown): boolean => {
  const time = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return !Number.isNaN(time) && new Date(time).toISOString() === value;
};
const isHash = (value: unknown): boolean =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isCount = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;

/** A version that omcustom had once, or has now. */
const isReleased = (value: unknown, { list, version }: ProofContext): boolean =>
  value === version || list.versions.includes(value as string);

/**
 * A file that a release shipped at exactly this path, also with CRLF in place of every LF. An old
 * version that the user put back on purpose stays: then a trusted lockfile recorded another one.
 */
export function isShippedFile(
  path: string,
  bytes: Buffer,
  { list, before }: Pick<ProofContext, 'list' | 'before'>
): boolean {
  const unix = withLineFeeds(bytes.toString('latin1'));
  const hashes = [sha256(bytes), ...(unix === null ? [] : [sha256(Buffer.from(unix, 'latin1'))])];
  const shipped = Object.hasOwn(list.files, path) ? (list.files[path] ?? []) : [];
  if (!hashes.some((hash) => shipped.includes(hash))) return false;
  if (!isTrustedLockfile(before) || !Object.hasOwn(before.files, path)) return true;
  return hashes.includes(before.files[path]?.templateHash ?? '');
}

/** One file entry of a lockfile. Its path is a text too: a release shipped it, or it is still there. */
function isGeneratedEntry(path: string, entry: unknown, now: Json, list: ShippedContentFile) {
  if (isPlain(now.files) && isSame(entry, now.files, path)) return true;
  if (!isPlain(entry) || Object.keys(entry).length !== 3) return false;
  const { templateHash, size, component } = entry;
  const isOfPath = component === resolveLockfileComponent(path) && component !== 'unknown';
  return Object.hasOwn(list.files, path) && isOfPath && isHash(templateHash) && isCount(size);
}

/** The first version that wrote a field of the lockfile. The running one writes them all. */
const WRITTEN_SINCE = { recordsShipped: '2.0.46', managedEntryHash: '2.0.53' } as const;

const writes = (
  generator: unknown,
  field: keyof typeof WRITTEN_SINCE,
  { version }: ProofContext
): boolean =>
  typeof generator === 'string' &&
  (generator === version || compareSemver(generator, WRITTEN_SINCE[field]) >= 0);

/** In every lockfile, and those that are written together or not at all. */
const REQUIRED = [
  'lockfileVersion',
  'generatorVersion',
  'generatedAt',
  'templateVersion',
  'files',
] as const;
const INSTALL_RECORD = ['version', 'installedAt', 'updatedAt'] as const;

/** Whether the fields are together as omcustom writes them: a part of a lockfile is something else. */
function hasGeneratedShape(old: Json, context: ProofContext): boolean {
  const has = (key: string): boolean => Object.hasOwn(old, key);
  const isWhole = REQUIRED.every(has);
  const isRecorded = INSTALL_RECORD.every(has) || !INSTALL_RECORD.some(has);
  const areKnown = (['recordsShipped', 'managedEntryHash'] as const).every(
    (key) => !has(key) || writes(old.generatorVersion, key, context)
  );
  return isWhole && isRecorded && areKnown;
}

/** A lockfile as omcustom generates it, and nothing else in it at any level. */
const lockfileProof: Proof = async (bytes, context) => {
  const old = readStrictObject(bytes);
  if (!hasGeneratedShape(old, context)) return false;
  const now = readStrictObject(await readPresent(context, LOCKFILE_NAME));
  const isVersion = (value: unknown): boolean => isReleased(value, context);
  const fields: Record<string, (value: unknown) => boolean> = {
    lockfileVersion: (value) => value === 1,
    generatorVersion: isVersion,
    generatedAt: isTime,
    templateVersion: isVersion,
    recordsShipped: (value) => value === true,
    managedEntryHash: isHash,
    version: isVersion,
    installedAt: isTime,
    updatedAt: isTime,
    files: (value) =>
      isPlain(value) &&
      Object.entries(value).every(([path, entry]) =>
        isGeneratedEntry(path, entry, now, context.list)
      ),
  };
  return Object.entries(old).every(
    ([key, value]) =>
      isSame(value, now, key) || (Object.hasOwn(fields, key) && fields[key]?.(value) === true)
  );
};

/** The config as omcustom rewrites it: only versions and the time of the run may be other ones now. */
const configProof: Proof = async (bytes, context) => {
  const old = readStrictObject(bytes);
  const now = readStrictObject(await readPresent(context, CONFIG_FILE));
  const isVersion = (value: unknown): boolean => isReleased(value, context);
  const areVersions = (value: unknown, present: unknown): boolean =>
    isPlain(value) &&
    isPlain(present) &&
    Object.entries(value).every(
      ([name, version]) =>
        isSame(version, present, name) ||
        (LOCKFILE_COMPONENTS.some((known) => known === name) && isVersion(version))
    );
  return Object.entries(old).every(([key, value]) => {
    if (isSame(value, now, key)) return true;
    if (key === 'version') return isVersion(value);
    if (key === 'lastUpdated') return isTime(value);
    return key === 'componentVersions' && areVersions(value, now[key]);
  });
};

/** One hook of a settings file with all that is said about it, or a group or event without any. */
type Registration = { event: string; group: Json; hook: unknown };

/** Everything in the `hooks` of a settings file. Throws for what is no hook in a group of an event. */
function listRegistrations(hooks: unknown): Registration[] {
  if (hooks === undefined) return [];
  if (!isPlain(hooks)) throw new Error('the hooks are no object');
  return Object.entries(hooks).flatMap(([event, groups]) => {
    if (!Array.isArray(groups)) throw new Error('an event is no list');
    // Its name is a text too
    if (groups.length === 0) return [{ event, group: {}, hook: 'no group' }];
    return groups.flatMap((group: unknown) => {
      if (!isPlain(group) || !Array.isArray(group.hooks)) throw new Error('a group is none');
      if (!group.hooks.every(isPlain)) throw new Error('a hook is none');
      const found = group.hooks.length === 0 ? ['no hook'] : group.hooks;
      return found.map((hook: unknown) => ({ event, group, hook }));
    });
  });
}

/** Settings: every hook that is gone is one that a release wrote, and nothing else is gone. */
const settingsProof: Proof = async (bytes, context, path) => {
  const old = readStrictJson(bytes);
  const now = readStrictJson(await readPresent(context, path));
  if (!isPlain(old.value) || !isPlain(now.value) || old.hasBom !== now.hasBom) return false;
  const { hooks, ...others } = old.value;
  const present = now.value;
  if (!Object.entries(others).every(([key, value]) => isSame(value, present, key))) return false;
  // Empty ones are a value of the user's as any other key
  if (isPlain(hooks) && Object.keys(hooks).length === 0 && present.hooks === undefined)
    return false;
  const shipped = new Set(context.list.registrations);
  const keyOf = ({ event, group, hook }: Registration) => registrationHash(event, group, hook);
  const left = new Map<string, number>();
  for (const key of listRegistrations(present.hooks).map(keyOf)) {
    left.set(key, (left.get(key) ?? 0) + 1);
  }
  return listRegistrations(hooks).every((registration) => {
    const key = keyOf(registration);
    const count = left.get(key) ?? 0;
    left.set(key, count - 1);
    return count > 0 || shipped.has(key);
  });
};

/** Where a count was taken out of a region: no template has that, but without its counts it looks so. */
const MISSING_COUNT = /\( (?:디렉토리|directories|파일|files)\)/;

/**
 * Whether a region is a shipped template, for projects whose lockfile does not say what was written. The
 * git section has to be the one that the repository gives now: it is never taken from the document.
 */
async function isShippedRegion(region: string, { targetDir, list }: ProofContext) {
  if (!hasPlainCounts(region) || MISSING_COUNT.test(region) || !region.endsWith('\n')) return false;
  const text = region.slice(0, -1);
  const templates = new Set(list.entryDocs);
  for (const language of ['en', 'ko'] as const) {
    const template = resolveTemplatePath(getEntryTemplateName(language));
    templates.add(entryDocHash(await readFile(template, 'utf-8')));
  }
  return (['en', 'ko'] as const).some((language) => {
    const parts = text.split(renderGitWorkflowSection(targetDir, language));
    return parts.length === 2 && templates.has(entryDocHash(parts.join(GIT_WORKFLOW_PLACEHOLDER)));
  });
}

/** The entry document: nothing changed around the region, and the region is as omcustom wrote it. */
const entryDocProof: Proof = async (bytes, context, path) => {
  const old = parseEntryDoc(readText(bytes));
  const now = parseEntryDoc(readText(await readPresent(context, path)));
  if (old.kind !== 'region' || now.kind !== 'region') return false;
  if (old.before !== now.before || old.after !== now.after) return false;
  const region = withLineFeeds(old.managed) ?? old.managed;
  const { before } = context;
  const isRecord =
    isTrustedLockfile(before) && writes(before.generatorVersion, 'managedEntryHash', context);
  const recorded = isRecord ? before.managedEntryHash : undefined;
  if (recorded !== undefined) return recorded === managedEntryHash(region);
  return isShippedRegion(region, context);
};

/** Lines were only added at the end. */
const gitignoreProof: Proof = async (bytes, context, path) =>
  (await readPresent(context, path)).subarray(0, bytes.length).equals(bytes);

/** Files that omcustom writes into or generates. For every other one, only a shipped version goes. */
const PROOFS: ReadonlyMap<string, Proof> = new Map([
  [LOCKFILE_NAME, lockfileProof],
  [CONFIG_FILE, configProof],
  ['.claude/settings.json', settingsProof],
  ['.claude/settings.local.json', settingsProof],
  ['CLAUDE.md', entryDocProof],
  ['.gitignore', gitignoreProof],
]);

/** Whether an old file, which was at `path`, is proven to hold nothing of the user's. */
export async function provesOurs(
  path: string,
  bytes: Buffer,
  context: ProofContext
): Promise<boolean> {
  const proof = PROOFS.get(path);
  return proof === undefined ? isShippedFile(path, bytes, context) : proof(bytes, context, path);
}
