/**
 * Retirement of ontology-rag in installed projects (#1960).
 *
 * oh-my-customcode no longer ships ontology-rag. `update` removes only what it wrote itself:
 * the `ontology-rag` server in `.mcp.json` when it is exactly one of the shapes init wrote. The
 * shipped `.claude/ontology/**` files go through the retired template list, and a project
 * `.venv` is never touched (it may belong to the user's own Python project): when ontology-rag is
 * installed there, the caller only prints a notice.
 */

import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chmod, writeFile } from '../utils/disk.js';
import { parseJson } from '../utils/parse.js';
import { assertReplaceable } from './project-path.js';
import type { RunBackup } from './run-backup.js';
import {
  ChangedMeanwhileError,
  type KeptOriginal,
  removeLeftovers,
  replaceOriginal,
} from './user-file.js';

/** The project-relative MCP configuration file Claude Code reads. */
export const MCP_CONFIG_FILE = '.mcp.json';

/** The server name init registered in `.mcp.json`. */
export const ONTOLOGY_RAG_SERVER = 'ontology-rag';

/**
 * The `command` and `ONTOLOGY_DIR` values init wrote: `python` from 78046c8d (2026-02-13), then
 * `.venv/bin/python` from bf24062b (2026-02-17). Both built ONTOLOGY_DIR as
 * `join(layout.rootDir, 'ontology')`; `.codex` was a layout rootDir only before 2b4c6ef0
 * (Claude-only, 2026-02-13), so only the `python` shape can carry `.codex/ontology`.
 */
const WRITTEN_SHAPES: ReadonlyArray<{ command: string; ontologyDirs: readonly string[] }> = [
  { command: '.venv/bin/python', ontologyDirs: ['.claude/ontology'] },
  { command: 'python', ontologyDirs: ['.claude/ontology', '.codex/ontology'] },
];

const SERVER_ARGS = ['-m', 'ontology_rag.mcp_server'] as const;

type JsonObject = Record<string, unknown>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: JsonObject, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

/**
 * Whether `entry` deep-equals, with exact key sets, an `ontology-rag` server entry init wrote:
 * `{type:'stdio', command, args:['-m','ontology_rag.mcp_server'], env:{ONTOLOGY_DIR}}` with one of
 * the {@link WRITTEN_SHAPES}. Anything else is a user's entry and is kept.
 */
export function isOmcustomOntologyRagEntry(entry: unknown): boolean {
  if (!isJsonObject(entry) || !hasExactKeys(entry, ['type', 'command', 'args', 'env'])) {
    return false;
  }
  const { type, command, args, env } = entry;
  if (type !== 'stdio') return false;
  if (
    !Array.isArray(args) ||
    args.length !== SERVER_ARGS.length ||
    !SERVER_ARGS.every((arg, index) => args[index] === arg)
  ) {
    return false;
  }
  if (!isJsonObject(env) || !hasExactKeys(env, ['ONTOLOGY_DIR'])) return false;
  const shape = WRITTEN_SHAPES.find((candidate) => candidate.command === command);
  const dir = env.ONTOLOGY_DIR;
  return shape !== undefined && typeof dir === 'string' && shape.ontologyDirs.includes(dir);
}

/** What {@link planMcpConfigRewrite} decided for one `.mcp.json` text. */
export type McpConfigPlan =
  /** No `ontology-rag` server entry: nothing to do or report. */
  | { kind: 'absent' }
  /** An `ontology-rag` entry that init did not write as is: kept. */
  | { kind: 'kept' }
  /** The text cannot be checked (malformed JSON, or not a JSON object). */
  | { kind: 'unreadable'; detail: string }
  /** The entry is init's: `content` is the file without it. */
  | { kind: 'remove'; content: string };

/**
 * Plan the rewrite of `.mcp.json` text. On removal the file is the `JSON.parse` result without
 * the `ontology-rag` server, written as `JSON.stringify(next, null, 2)` plus a newline; an emptied
 * `mcpServers` stays as `{}`. That round-trip keeps every other server and top-level key and
 * value, but not always their text or value: integer-like keys (`"2"`, `"10"`) move ahead of the
 * other keys in ascending order, the other keys keep their order, numbers are written back from
 * doubles (`1.0` becomes `1`, digits beyond double precision are lost, a number beyond double
 * range such as `1e400` becomes `null`, and `-0` becomes `0`), a duplicated key keeps only its
 * last value, and the original formatting is replaced.
 */
export function planMcpConfigRewrite(text: string): McpConfigPlan {
  let parsed: unknown;
  try {
    parsed = parseJson(text);
  } catch (err) {
    return { kind: 'unreadable', detail: err instanceof Error ? err.message : String(err) };
  }
  if (!isJsonObject(parsed)) return { kind: 'unreadable', detail: 'not a JSON object' };
  const servers = parsed.mcpServers;
  if (!isJsonObject(servers) || !Object.hasOwn(servers, ONTOLOGY_RAG_SERVER)) {
    return { kind: 'absent' };
  }
  if (!isOmcustomOntologyRagEntry(servers[ONTOLOGY_RAG_SERVER])) return { kind: 'kept' };
  const next = {
    ...parsed,
    mcpServers: Object.fromEntries(
      Object.entries(servers).filter(([name]) => name !== ONTOLOGY_RAG_SERVER)
    ),
  };
  return { kind: 'remove', content: `${JSON.stringify(next, null, 2)}\n` };
}

/** Why `.mcp.json` must not be rewritten even when it holds init's entry. */
export type McpConfigPreservedBy =
  /** The preserve settings cover `.mcp.json`. */
  | 'preserve-settings'
  /** The customization manifest exists but cannot be read, so every deletion is kept. */
  | 'unreadable-manifest';

/** Why an `ontology-rag` entry was left in `.mcp.json`. */
export type McpEntryKeptReason =
  /** It differs from every shape init wrote. */
  | 'modified'
  /** `.mcp.json` is covered by the preserve settings. */
  | 'preserved'
  /** The customization manifest cannot be read. */
  | 'manifest-unreadable'
  /** `.mcp.json` is a symlink or not a regular file. */
  | 'not-regular'
  /** The file changed while it was being backed up. */
  | 'changed';

/** The outcome for the `ontology-rag` server entry in `.mcp.json`. */
export type McpEntryRetirement =
  /** `late`: somebody wrote into the original while it was replaced, or may have */
  | { status: 'removed'; backupPath: string; late?: KeptOriginal }
  | { status: 'would-remove' }
  /** `backupPath`: where the file is that somebody replaced meanwhile */
  | { status: 'kept'; reason: McpEntryKeptReason; backupPath?: string }
  | { status: 'unreadable'; detail: string }
  | { status: 'failed'; detail: string };

export interface McpConfigRetirementOptions {
  dryRun: boolean;
  /** Non-null when `.mcp.json` must be kept as it is (checked before `dryRun`). */
  preservedBy: McpConfigPreservedBy | null;
  /** Gets the original */
  backup: RunBackup;
}

/** Strict UTF-8: invalid bytes throw instead of becoming U+FFFD; a BOM is kept in the text. */
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * {@link planMcpConfigRewrite} for the file bytes. Bytes that are not valid UTF-8 are unreadable:
 * decoding them leniently would rewrite other servers' entries with U+FFFD.
 */
function planMcpConfigBytes(original: Buffer): McpConfigPlan {
  let text: string;
  try {
    text = UTF8.decode(original);
  } catch {
    return { kind: 'unreadable', detail: 'not valid UTF-8' };
  }
  return planMcpConfigRewrite(text);
}

function errorDetail(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isMissing(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/** Read `.mcp.json`, or null when it does not exist or cannot be read as a file. */
async function readIfPossible(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch {
    return null;
  }
}

/** What {@link inspectMcpConfig} found: a final outcome, or the file to continue with. */
type Inspection =
  | { kind: 'stop'; outcome: McpEntryRetirement | null }
  | { kind: 'file'; regular: boolean; mode: number; original: Buffer };

/** What {@link decideRetirement} concluded: a final outcome, or the content to write. */
type Decision =
  | { kind: 'stop'; outcome: McpEntryRetirement | null }
  | { kind: 'rewrite'; content: string };

/** lstat and read `.mcp.json`; stops when it is missing or cannot be read. */
async function inspectMcpConfig(path: string): Promise<Inspection> {
  let regular: boolean;
  let mode: number;
  try {
    const stat = await lstat(path);
    regular = stat.isFile();
    mode = stat.mode & 0o7777;
  } catch (err) {
    return { kind: 'stop', outcome: isMissing(err) ? null : failed(errorDetail(err)) };
  }

  const original = await readIfPossible(path);
  if (original === null) {
    return { kind: 'stop', outcome: regular ? failed('cannot read .mcp.json') : null };
  }
  return { kind: 'file', regular, mode, original };
}

function failed(detail: string): McpEntryRetirement {
  return { status: 'failed', detail };
}

function stop(outcome: McpEntryRetirement | null): Decision {
  return { kind: 'stop', outcome };
}

/** Decide, from the plan and the options, whether `.mcp.json` is to be rewritten. */
function decideRetirement(
  plan: McpConfigPlan,
  regular: boolean,
  options: McpConfigRetirementOptions
): Decision {
  if (!regular) {
    // A symlink is followed for reading only, so an entry it holds is reported, never removed.
    const holdsEntry = plan.kind === 'kept' || plan.kind === 'remove';
    return stop(holdsEntry ? { status: 'kept', reason: 'not-regular' } : null);
  }
  if (plan.kind === 'absent') return stop(null);
  if (plan.kind === 'unreadable') return stop({ status: 'unreadable', detail: plan.detail });
  if (plan.kind === 'kept') return stop({ status: 'kept', reason: 'modified' });
  if (options.preservedBy === 'preserve-settings') {
    return stop({ status: 'kept', reason: 'preserved' });
  }
  if (options.preservedBy === 'unreadable-manifest') {
    return stop({ status: 'kept', reason: 'manifest-unreadable' });
  }
  return { kind: 'rewrite', content: plan.content };
}

/** Replace the file with `content`, made from `read`; a change since it was read keeps it. */
async function rewrite(
  targetDir: string,
  read: Buffer,
  content: string,
  mode: number,
  backup: RunBackup
): Promise<McpEntryRetirement> {
  const original = { file: join(targetDir, MCP_CONFIG_FILE), read, name: MCP_CONFIG_FILE };
  // Created with the permission bits of the original, never wider
  const make = async (temporary: string): Promise<void> => {
    await writeFile(temporary, content, { flag: 'wx', mode: mode & 0o777 });
    await chmod(temporary, mode & 0o777);
  };
  try {
    await removeLeftovers(targetDir, MCP_CONFIG_FILE);
    const result = await replaceOriginal(targetDir, original, make, backup);
    const isLate = result.editedMeanwhile || result.unread;
    return { status: 'removed', backupPath: result.kept, ...(isLate ? { late: result } : {}) };
  } catch (err) {
    if (err instanceof ChangedMeanwhileError) {
      const { kept } = err;
      return { status: 'kept', reason: 'changed', ...(kept ? { backupPath: kept } : {}) };
    }
    return failed(errorDetail(err));
  }
}

/**
 * Remove init's `ontology-rag` server from `<targetDir>/.mcp.json` (#1960). Returns null when
 * there is nothing to report (no file, no entry). A symlink or non-regular file, a preserved
 * file and a user-edited entry are kept; malformed JSON is reported and left alone; a dry run
 * reports `would-remove` and writes nothing. Otherwise the rewritten content replaces the file, and
 * the original goes into `options.backup`; a change since the file was read keeps it. Never throws.
 */
export async function retireOntologyRagMcpServer(
  targetDir: string,
  options: McpConfigRetirementOptions
): Promise<McpEntryRetirement | null> {
  const path = join(targetDir, MCP_CONFIG_FILE);
  const inspection = await inspectMcpConfig(path);
  if (inspection.kind === 'stop') return inspection.outcome;

  const { regular, mode, original } = inspection;
  const plan = planMcpConfigBytes(original);
  const decision = decideRetirement(plan, regular, options);
  if (decision.kind === 'stop') return decision.outcome;
  try {
    await assertReplaceable(path);
  } catch (err) {
    return failed(errorDetail(err));
  }
  if (options.dryRun) return { status: 'would-remove' };
  return rewrite(targetDir, original, decision.content, mode, options.backup);
}

/**
 * Whether `<targetDir>/.venv/lib/python*\/site-packages` holds an `ontology_rag-*.dist-info`
 * (a regular and an editable install both write one). Reads directories only; never throws.
 */
export async function hasOntologyRagInVenv(targetDir: string): Promise<boolean> {
  const lib = join(targetDir, '.venv', 'lib');
  let versions: string[];
  try {
    versions = await readdir(lib);
  } catch {
    return false;
  }
  for (const version of versions) {
    if (!version.startsWith('python')) continue;
    let packages: string[];
    try {
      packages = await readdir(join(lib, version, 'site-packages'));
    } catch {
      continue;
    }
    if (packages.some((name) => /^ontology_rag-.*\.dist-info$/i.test(name))) return true;
  }
  return false;
}
