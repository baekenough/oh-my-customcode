/**
 * What the releases before this one shipped, by hash: the files at their project paths, the entry
 * document, and the hook registrations that were written into settings. Content that is in here came from
 * omcustom, whoever put it where it is. What this version ships is not in the list: the package has it.
 */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolveTemplatePath } from '../utils/fs.js';
import { parseJson } from '../utils/parse.js';
import { sortKeys } from './retired-hooks.js';
import { withoutCounts } from './scope-filter.js';

export const SHIPPED_CONTENT_FILE = 'shipped-content.json';
export const SHIPPED_CONTENT_SCHEMA_VERSION = 1;

/** `templates/shipped-content.json`. Every hash is a SHA-256. */
export interface ShippedContentFile {
  description: string;
  schemaVersion: typeof SHIPPED_CONTENT_SCHEMA_VERSION;
  /** Every version number that a release had, or its templates */
  versions: string[];
  /** By project path, of every version that was shipped there */
  files: Record<string, string[]>;
  /** {@link entryDocHash} of every entry document template */
  entryDocs: string[];
  /** {@link registrationHashes} of every hook that was written into settings */
  registrations: string[];
}

const hashOf = (content: string): string => createHash('sha256').update(content).digest('hex');

/** An entry document template, with the placeholder for the git section and without the counts. */
export const entryDocHash = (template: string): string => hashOf(withoutCounts(template));

/**
 * One hook with everything that is said about it: its event, all fields of its group and the whole
 * hook object.
 */
export const registrationHash = (
  event: string,
  { hooks: _, ...group }: Record<string, unknown>,
  hook: unknown
): string => hashOf(JSON.stringify(sortKeys([event, group, hook])));

/**
 * The hashes of the hooks of a group that omcustom writes. Each one also without the `description` of
 * the group and without its `continueOnBlock`: settings were seen that had lost them, see
 * `hookIdentity`. Another value of them is the user's.
 */
export function registrationHashes(event: string, group: Record<string, unknown>): string[] {
  const { description: _, ...bare } = group;
  const hooks = Array.isArray(group.hooks) ? (group.hooks as Record<string, unknown>[]) : [];
  return hooks.flatMap((hook) => {
    const { continueOnBlock: __, ...short } = hook;
    return [group, bare].flatMap((fields) =>
      [hook, short].map((form) => registrationHash(event, fields, form))
    );
  });
}

const isHashList = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every((hash) => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash));

/** @throws when any part is not as it was generated: then nothing may be taken for shipped */
export function parseShippedContent(data: unknown): ShippedContentFile {
  const { schemaVersion, versions, files, entryDocs, registrations } = (data ??
    {}) as ShippedContentFile;
  if (schemaVersion !== SHIPPED_CONTENT_SCHEMA_VERSION) {
    throw new Error(`unsupported shipped content schemaVersion: ${String(schemaVersion)}`);
  }
  const isVersions =
    Array.isArray(versions) &&
    versions.length > 0 &&
    versions.every((version) => typeof version === 'string' && /^\d+\.\d+\.\d+$/.test(version));
  if (!isVersions) throw new Error('shipped content "versions" is no list of versions');
  if (typeof files !== 'object' || files === null || Array.isArray(files)) {
    throw new Error('shipped content "files" must be an object');
  }
  const wrong = Object.entries({ ...files, entryDocs, registrations }).find(
    ([, hashes]) => !isHashList(hashes)
  );
  if (wrong !== undefined) throw new Error(`shipped content "${wrong[0]}" is no list of hashes`);
  if (Object.keys(files).length === 0) throw new Error('shipped content has no files');
  return data as ShippedContentFile;
}

/** @throws when the list is missing or damaged: then nothing may be taken for shipped */
export async function loadShippedContent(
  filePath: string = resolveTemplatePath(SHIPPED_CONTENT_FILE)
): Promise<ShippedContentFile> {
  return parseShippedContent(parseJson(await readFile(filePath, 'utf-8'), SHIPPED_CONTENT_FILE));
}
