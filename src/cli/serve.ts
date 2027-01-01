/**
 * Background web server management for omcustom CLI
 * Manages the lifecycle of the packages/serve SvelteKit server process
 *
 * State file (`~/.omcustom-serve.pid`, the "PID file" below) — design decisions (#1825, #2148):
 * - It holds one record: a start in progress (`starting:<pid>:<nonce>`), or a
 *   server as JSON with its PID, port, public ID and secret. Older versions wrote
 *   the PID alone.
 * - A server counts as running only when the program on its port returns its ID.
 *   The PID alone proves nothing: after a crash or a reboot another program can
 *   have it. Its only use is to see that a server is gone, and to name it.
 * - No process is ever signalled by a recorded PID. `web stop` asks the server to
 *   end, with the secret that only this user can read.
 * - A start that ends without running cleanup (e.g. SIGKILL; this module
 *   installs no signal handlers) after the spawn but before the record is written
 *   leaves a detached server that nothing tracks. Accepted limit.
 * - The protocol is not collapsed into one `wx` lock file that serialises every
 *   operation. That would rewrite a design that has passed two adversarial
 *   reviews (#1822), for a regression risk larger than the gain.
 * - Processes in different PID namespaces that share one HOME (e.g. containers
 *   with a mounted home) are unsupported: a PID recorded in one namespace
 *   means nothing in another.
 */

import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import {
  access,
  type FileHandle,
  link,
  open,
  readdir,
  readFile,
  readlink,
  rename,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { type HomeSources, resolveHomeDir } from '../utils/home.js';
import { parseJson } from '../utils/parse.js';
import {
  isPortInUse,
  probeServer,
  requestStop,
  SERVER_ADDRESS,
  SERVER_ID_VARIABLE,
  SERVER_SECRET_VARIABLE,
  serverUrl,
  waitUntilServing,
} from './serve-client.js';

export const DEFAULT_PORT = 4321;

/** The user's setting for the port, for commands that are not given `--port`. */
const PORT_VARIABLE = 'OMCUSTOM_PORT';

/** Thrown by {@link resolvePort}; `source` is the option or the variable with the bad value. */
export class InvalidPortError extends Error {
  readonly source: string;
  readonly value: string;

  constructor(source: string, value: string) {
    super(`Invalid port in ${source}: ${value}`);
    this.name = 'InvalidPortError';
    this.source = source;
    this.value = value;
  }
}

/**
 * The port for a command: `--port`, else `OMCUSTOM_PORT`, else {@link DEFAULT_PORT}. An empty
 * variable counts as not set.
 *
 * @throws {InvalidPortError} when the value that applies is not a whole number from 1 to 65535
 */
export function resolvePort(option?: string): number {
  const [source, value] =
    option === undefined ? [PORT_VARIABLE, process.env[PORT_VARIABLE]] : ['--port', option];
  if (option === undefined && (value === undefined || value === '')) {
    return DEFAULT_PORT;
  }
  const port = /^\d+$/.test(value ?? '') ? Number(value) : 0;
  if (port < 1 || port > 65535) {
    throw new InvalidPortError(source, String(value));
  }
  return port;
}

const PID_FILE_NAME = '.omcustom-serve.pid';

/** Beside the state file: the output of the last server that was started in the background. */
const LOG_FILE_NAME = '.omcustom-serve.log';

/**
 * Prefix of the variables that configure the server: `envPrefix` in packages/serve/vite.config.ts.
 * The server stops at a variable with this prefix that it does not know, so nothing else may use it.
 *
 * @internal exported for tests only
 */
export const SERVER_ENV_PREFIX = 'OMCUSTOM_WEB_';

/** Inherited variables that would change where the server listens, or who may stop it. */
const DROPPED_VARIABLES = new Set([
  'LISTEN_PID',
  'LISTEN_FDS',
  SERVER_ID_VARIABLE,
  SERVER_SECRET_VARIABLE,
]);

/** The environment of a server for `projectRoot` on `port`. */
export function serverEnv(projectRoot: string, port: number): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(
    ([name]) => !name.startsWith(SERVER_ENV_PREFIX) && !DROPPED_VARIABLES.has(name)
  );
  return {
    ...Object.fromEntries(inherited),
    [`${SERVER_ENV_PREFIX}PORT`]: String(port),
    [`${SERVER_ENV_PREFIX}HOST`]: SERVER_ADDRESS,
    [`${SERVER_ENV_PREFIX}ORIGIN`]: serverUrl(port),
    [`${SERVER_ENV_PREFIX}SHUTDOWN_TIMEOUT`]: String(SHUTDOWN_TIMEOUT_MS / 1000),
    OMCUSTOM_PROJECT_ROOT: projectRoot,
  };
}

/** How long the server lets open requests finish after it was asked to stop. */
const SHUTDOWN_TIMEOUT_MS = 10_000;

/** How long `web stop` waits for the end of the server. */
export const STOP_TIMEOUT_MS = SHUTDOWN_TIMEOUT_MS + 5_000;

/** How long a server that this start gives up gets to end by itself before it is killed. */
const GIVE_UP_TIMEOUT_MS = 3_000;

/** How often a wait looks again whether a process is gone. */
const GONE_POLL_INTERVAL_MS = 50;

/**
 * Age (by mtime) up to which a server record without an answering server is a server that is still
 * booting. Longer than the start waits for it.
 *
 * @internal exported for tests only
 */
export const BOOT_MAX_AGE_MS = 30_000;

/**
 * A start in progress records `starting:<starter pid>:<nonce>` in the state file
 * until the server's record replaces it. The nonce makes every claim distinct, so
 * a claim can be told apart from another claim made by the same process.
 */
const STARTING_RECORD = /^starting:([1-9]\d*):/;

/** What older versions wrote for a server: its PID alone. */
const OLD_RECORD = /^[1-9]\d*$/;

/** Never overwrites, and readable by the user only: the record holds the server's secret. */
const STATE_FILE_OPTIONS = { encoding: 'utf-8', flag: 'wx', mode: 0o600 } as const;

/** Largest PID `process.kill` accepts (int32). */
const MAX_PID = 2147483647;

/** How often a start re-tries to claim the PID file after removing a stale record. */
const MAX_CLAIM_ATTEMPTS = 3;

/**
 * Age (by mtime) after which a `starting` claim is stale even though its
 * starter PID is alive — that PID may have been reused by an unrelated
 * process after the starter died. Between claim and PID record a start only
 * spawns and renames a file (milliseconds), so a minute is far beyond any
 * real start while bounding how long a leftover claim can block new starts.
 *
 * @internal exported for tests only
 */
export const CLAIM_MAX_AGE_MS = 60_000;

/**
 * Age (by mtime) below which a record that may be partially written (see
 * {@link isPossiblyPartialRecord}) is not reclaimed. Where hard links are
 * unsupported, a record is created with `O_EXCL` and its content written
 * afterwards, so a reader may see it empty or cut short for a moment; ten
 * seconds covers that write with a wide margin.
 *
 * @internal exported for tests only
 */
export const PARTIAL_RECORD_GRACE_MS = 10_000;

/**
 * How long a reader waits before reading an absent PID file once more. A
 * remover takes the PID file away and may put it back a moment later (see
 * {@link removePidFileWhen}), so one absent read is not proof of absence.
 */
const ABSENT_RETRY_DELAY_MS = 10;

/**
 * `link` errors meaning the filesystem does not support hard links (e.g.
 * FAT32/exFAT: `ENOTSUP` on macOS, `EPERM` on Linux), so exclusive creation
 * falls back to an `O_EXCL` write.
 */
const HARD_LINK_UNSUPPORTED = new Set(['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV']);

/**
 * Names of the staged (`.tmp`) and taken (`.taken`) siblings of the PID file,
 * as made by {@link siblingPath}: `<PID file name>.<pid>.<uuid>.<suffix>`.
 */
const SIBLING_REMNANT =
  /^\.omcustom-serve\.pid\.(\d+)\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:tmp|taken)$/;

/** A record that cannot be confirmed: see {@link ServeState}. `port` is absent in old records. */
export interface UnconfirmedServer {
  status: 'unconfirmed';
  pid: number;
  port?: number;
  pidFile: string;
}

/**
 * A state file that exists but says nothing: it cannot be read (`error`), or it holds no valid record
 * (`error` is `null`). A server may run all the same.
 */
export interface UnreadableRecord {
  status: 'unreadable';
  pidFile: string;
  error: string | null;
}

/**
 * What the state file and the server on its port say:
 * - `running`: the server answers with its ID
 * - `starting`: a start is in progress; there is no address yet
 * - `unreadable`: see {@link UnreadableRecord}
 * - `unconfirmed`: the recorded process exists, but no server answers with the ID (or the record
 *   is of an older version and has none). It can be a server that hangs, or another program
 * - `stopped`: nothing is recorded, or the recorded process is gone
 */
export type ServeState =
  | { status: 'running'; pid: number; port: number }
  | { status: 'starting' }
  | UnconfirmedServer
  | UnreadableRecord
  | { status: 'stopped' };

/**
 * What {@link startServeBackground} did, so a caller never reports a server it
 * did not start:
 * - `started`: this call spawned the server, it is recorded and it answers
 * - `already-running`: another server is running, on `port`
 * - `starting-elsewhere`: another start is in progress, or this call lost the
 *   race for the state file and ended the server it had spawned
 * - `unconfirmed`: the recorded process may be a server that hangs; nothing was started
 * - `build-missing` / `port-in-use` / `spawn-failed`: nothing was started and nothing runs
 * - `not-serving`: the server was spawned, but it `exited` or did not answer in time
 *   (`timeout`, then it was ended). Its record is removed; `output` holds the last
 *   lines it wrote and `logFile` all of them (`null` when the log could not be created)
 * - `not-ended`: this call had to give up the server it spawned, for any of the reasons above, but
 *   its process still exists after SIGKILL
 */
export type ServeStartResult =
  | { status: 'started'; pid: number }
  | { status: 'already-running'; pid: number; port: number }
  | { status: 'starting-elsewhere' }
  | UnconfirmedServer
  | { status: 'build-missing' }
  | { status: 'port-in-use' }
  | { status: 'spawn-failed' }
  | { status: 'not-ended'; pid: number; port: number }
  | {
      status: 'not-serving';
      reason: 'exited' | 'timeout';
      output: string;
      logFile: string | null;
    };

/**
 * What {@link stopServe} did:
 * - `stopped`: the server accepted the request and is gone
 * - `still-running`: it accepted the request, but its process still exists; the record stays
 * - `starting` / `unconfirmed` / `unreadable`: see {@link ServeState}; nothing was done
 * - `not-running`: no server runs. A record whose process is gone was removed
 */
export type ServeStopResult =
  | { status: 'stopped' }
  | { status: 'still-running'; pid: number; port: number }
  | { status: 'starting' }
  | UnconfirmedServer
  | UnreadableRecord
  | { status: 'not-running' };

/**
 * Why {@link startServeBackground} refused to (keep) a server running:
 * - `home-unresolved`: the home directory is empty or relative, so there is no PID file location
 * - `pid-not-writable`: the PID file (or its directory) cannot be written
 */
export type ServePidFileFailure = 'home-unresolved' | 'pid-not-writable';

/**
 * Thrown by {@link startServeBackground} when the server's PID cannot be recorded.
 * A detached server without a recorded PID could never be found or stopped again.
 */
export class ServePidFileError extends Error {
  readonly reason: ServePidFileFailure;
  /** The PID file path, or `null` when no location could be resolved */
  readonly pidFile: string | null;

  constructor(reason: ServePidFileFailure, pidFile: string | null, options?: ErrorOptions) {
    super(
      reason === 'home-unresolved'
        ? 'Cannot resolve the serve PID file: the home directory is empty or relative'
        : `Cannot write the serve PID file: ${pidFile}`,
      options
    );
    this.name = 'ServePidFileError';
    this.reason = reason;
    this.pidFile = pidFile;
  }
}

/**
 * Path of the serve PID file (`<home>/.omcustom-serve.pid`).
 *
 * The home directory is resolved on EVERY call (never memoised), so a change
 * to `process.env.HOME` is picked up by the next call.
 *
 * Returns `null` when the resolved home is empty or relative: a relative home
 * would make the PID location depend on the current directory, so `serve` and
 * `serve-stop` run from different directories would disagree about whether a
 * server is running. {@link getServeState} and {@link stopServe} treat `null` as
 * "no PID file can exist"; {@link startServeBackground} throws
 * {@link ServePidFileError} `home-unresolved` instead.
 *
 * @param sources - Home-directory sources override (for tests)
 */
export function resolveServePidFile(sources?: HomeSources): string | null {
  const home = resolveHomeDir(sources);
  // An unresolvable home is '' — not absolute either
  if (!isAbsolute(home)) {
    return null;
  }
  return join(home, PID_FILE_NAME);
}

export interface FindServeBuildDirOptions {
  /**
   * When true, skips the npm package fallback path.
   * This is intended for test isolation to prevent real build artifacts
   * from interfering with tests that expect a missing build directory.
   */
  skipNpmFallback?: boolean;
  /**
   * Package root whose `packages/serve/build` is checked by the npm fallback.
   * Defaults to the omcustom package root, resolved two levels above this
   * module (`dist/cli/` when compiled, `src/cli/` from source). Ignored when
   * `skipNpmFallback` is true. Tests inject a temp directory here so they never
   * write into the repository's own `packages/serve`.
   */
  npmPackageRoot?: string;
}

/**
 * Find the built SvelteKit server directory.
 * Checks two locations in order: the local monorepo
 * `<projectRoot>/packages/serve/build`, then the npm fallback
 * `<npmPackageRoot>/packages/serve/build` (the omcustom package root relative
 * to this module unless `options.npmPackageRoot` overrides it). Returns the
 * first directory containing `index.js`, or null when neither does.
 */
export function findServeBuildDir(
  projectRoot: string,
  options?: FindServeBuildDirOptions
): string | null {
  // 1. Monorepo: packages/serve/build (dev / local install)
  const localBuild = join(projectRoot, 'packages', 'serve', 'build');
  if (existsSync(join(localBuild, 'index.js'))) return localBuild;

  // 2. npm global: installed next to dist/ inside the omcustom package
  // __dirname is dist/cli/ when compiled, so go up two levels to package root
  if (options?.skipNpmFallback !== true) {
    const npmPackageRoot = options?.npmPackageRoot ?? join(import.meta.dirname, '..', '..');
    const npmBuild = join(npmPackageRoot, 'packages', 'serve', 'build');
    if (existsSync(join(npmBuild, 'index.js'))) return npmBuild;
  }

  return null;
}

/** The state file's record of a server. */
interface ServerRecord {
  pid: number;
  port: number;
  /** Returned by the server to everybody: tells it from another program on the port. */
  id: string;
  /** Lets its holder stop the server; the state file is readable by the user only. */
  secret: string;
}

/** A parsed state file: a server, a server of an older version, or a start in progress. */
type StateRecord =
  | ({ kind: 'server' } & ServerRecord)
  | { kind: 'old'; pid: number }
  | { kind: 'claim'; pid: number };

/** Only a real PID: `process.kill` rejects anything else with an error that would read as alive. */
function isPid(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= MAX_PID;
}

/** Parse the contents of the state file. Returns `null` for anything that is no record. */
function parseRecord(raw: string): StateRecord | null {
  const text = raw.trim();
  const claim = STARTING_RECORD.exec(text);
  if (claim !== null || OLD_RECORD.test(text)) {
    const pid = Number(claim === null ? text : claim[1]);
    return isPid(pid) ? { kind: claim === null ? 'old' : 'claim', pid } : null;
  }
  return parseServerRecord(text);
}

/** The JSON part of {@link parseRecord}. */
function parseServerRecord(text: string): StateRecord | null {
  let value: Partial<ServerRecord> | null;
  try {
    value = parseJson(text) as Partial<ServerRecord> | null;
  } catch {
    return null;
  }
  const { pid, port, id, secret } = value ?? {};
  const isText = (field: unknown): field is string => typeof field === 'string' && field !== '';
  const isPort = Number.isInteger(port) && Number(port) >= 1 && Number(port) <= 65535;
  return isPid(pid) && isPort && isText(id) && isText(secret)
    ? { kind: 'server', pid, port: port as number, id, secret }
    : null;
}

/**
 * Whether a process with this PID may exist (signal 0: a check, nothing is delivered).
 *
 * Only `ESRCH` proves a process is gone. `EPERM` means it exists but belongs to
 * another user, and any other errno proves nothing, so both count as alive:
 * wrongly reclaiming a live server's record would let a second server start.
 */
function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return errorCode(error) !== 'ESRCH';
  }
}

/** Wait until the process is gone. `false` when it still exists after `timeoutMs`. */
async function waitUntilGone(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (isProcessAlive(pid)) {
    if (Date.now() >= deadline) {
      return false;
    }
    await delay(GONE_POLL_INTERVAL_MS);
  }
  return true;
}

/** The errno code of a caught error, if any. */
function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

/**
 * Whether the file at `path` was last modified at least `ms` ago. A file whose
 * age cannot be read counts as younger: nothing is reclaimed on a guess.
 */
async function isOlderThan(path: string, ms: number): Promise<boolean> {
  try {
    const { mtimeMs } = await stat(path);
    return Date.now() - mtimeMs >= ms;
  } catch {
    return false;
  }
}

/** The state of a record, and whether a new start may replace an `unconfirmed` one. */
interface Judgement {
  state: ServeState;
  replaceable: boolean;
}

/**
 * Judge the record in the state file: see {@link ServeState}.
 *
 * An `unconfirmed` record is replaceable when its server certainly does not serve: nothing
 * listens on its port, or another program answers there. It is not when that could not be found
 * out (the server may hang, and its record is the only way to stop it), or when an older version
 * wrote it.
 */
async function judge(pidFile: string, record: StateRecord): Promise<Judgement> {
  const { kind, pid } = record;
  if (!isProcessAlive(pid)) {
    return { state: { status: 'stopped' }, replaceable: true };
  }
  if (kind === 'claim') {
    const stale = await isOlderThan(pidFile, CLAIM_MAX_AGE_MS);
    return { state: { status: stale ? 'stopped' : 'starting' }, replaceable: stale };
  }
  if (kind === 'old') {
    return { state: { status: 'unconfirmed', pid, pidFile }, replaceable: false };
  }
  const { port, id } = record;
  const answer = await probeServer(port, id);
  if (answer === 'ours') {
    return { state: { status: 'running', pid, port }, replaceable: false };
  }
  if (answer !== 'other' && !(await isOlderThan(pidFile, BOOT_MAX_AGE_MS))) {
    return { state: { status: 'starting' }, replaceable: false };
  }
  return {
    state: { status: 'unconfirmed', pid, port, pidFile },
    replaceable: answer !== 'unknown',
  };
}

/**
 * Read the PID file for a reader. When it is absent, wait
 * {@link ABSENT_RETRY_DELAY_MS} and read it once more: a remover may have
 * taken it away for a moment and be about to put it back.
 *
 * @throws the second read's error (e.g. `ENOENT` when it is still absent), or
 *   the first read's error when that is not `ENOENT`
 */
async function readPidFileSettled(pidFile: string): Promise<string> {
  try {
    return await readFile(pidFile, 'utf-8');
  } catch (error: unknown) {
    if (errorCode(error) !== 'ENOENT') {
      throw error;
    }
  }
  await delay(ABSENT_RETRY_DELAY_MS);
  return readFile(pidFile, 'utf-8');
}

/**
 * The state file's contents, or `null` when there is no such file.
 *
 * @throws when the file exists but cannot be read
 */
async function readStateFile(pidFile: string): Promise<string | null> {
  try {
    return await readPidFileSettled(pidFile);
  } catch (error: unknown) {
    if (['ENOENT', 'ENOTDIR'].includes(errorCode(error) ?? '')) {
      return null;
    }
    throw error;
  }
}

/** The state, with the record it comes from when there is a valid one. */
interface Inspection {
  state: ServeState;
  found?: { pidFile: string; raw: string; record: StateRecord };
}

/** Read and judge the state file. Changes nothing. */
async function inspect(): Promise<Inspection> {
  const pidFile = resolveServePidFile();
  if (pidFile === null) {
    return { state: { status: 'stopped' } };
  }
  let raw: string | null;
  try {
    raw = await readStateFile(pidFile);
  } catch (error: unknown) {
    return { state: { status: 'unreadable', pidFile, error: String(error) } };
  }
  if (raw === null) {
    return { state: { status: 'stopped' } };
  }
  const record = parseRecord(raw);
  if (record === null) {
    const starting = await isBeingWritten(pidFile, raw);
    return {
      state: starting ? { status: 'starting' } : { status: 'unreadable', pidFile, error: null },
    };
  }
  const { state } = await judge(pidFile, record);
  return { state, found: { pidFile, raw, record } };
}

/** The state of the recorded server. A read only: a stale record is not removed here. */
export async function getServeState(): Promise<ServeState> {
  return (await inspect()).state;
}

/**
 * What a start reports when the state file's contents `raw` forbid it to start, or `null` when it
 * may replace them.
 */
async function heldResult(pidFile: string, raw: string): Promise<ServeStartResult | null> {
  const record = parseRecord(raw);
  if (record === null) {
    return (await isBeingWritten(pidFile, raw)) ? { status: 'starting-elsewhere' } : null;
  }
  const { state, replaceable } = await judge(pidFile, record);
  if (replaceable) {
    return null;
  }
  switch (state.status) {
    case 'running':
      return { status: 'already-running', pid: state.pid, port: state.port };
    case 'unconfirmed':
      return state;
    default:
      return { status: 'starting-elsewhere' };
  }
}

/**
 * Start the SvelteKit web server as a detached background process.
 *
 * A detached server that is not recorded could never be found or stopped
 * again, so the state file is claimed before the spawn and replaced after it.
 * Steps, in order:
 * 1. Resolve the state file location; when none can be resolved (empty or
 *    relative home), throw {@link ServePidFileError} `home-unresolved` — even
 *    when the build is missing, since nothing can be checked without a location.
 * 2. The recorded server runs, starts or may hang — return that (see {@link heldResult}). The
 *    state file exists but cannot be read — throw {@link ServePidFileError} `pid-not-writable`.
 * 3. Build missing — return `build-missing`.
 * 4. Directory of the state file not writable — throw {@link ServePidFileError}
 *    `pid-not-writable` without spawning.
 *    Something already accepts connections on `port` — return `port-in-use`, unless a record has
 *    appeared since step 2: then it can be that start's server, and step 2 decides again.
 * 5. Claim the state file by creating it exclusively with a `starting` record
 *    (see {@link claimPidFile}). When a record that must stay already holds it (another
 *    start won the race), return as in step 2 without spawning. A stale record is
 *    removed and the claim re-tried, up to {@link MAX_CLAIM_ATTEMPTS}
 *    attempts; when they run out, return `starting-elsewhere`. When the
 *    claim cannot be created or the existing file cannot be read, throw
 *    {@link ServePidFileError} `pid-not-writable` without spawning.
 * 6. Spawn. When the spawn itself fails (`child.pid` is `undefined`), remove
 *    the claim and return `spawn-failed`: no process exists. When it throws, remove
 *    the claim and throw the same error.
 * 7. Record the server (see {@link recordServer}): where the path
 *    is empty — a remover may have taken the claim away for a moment — the
 *    record is created exclusively, so a claim put back later cannot replace
 *    it; where the path still holds this start's claim, the claim is replaced.
 *    When the path holds anything else (another start reclaimed the claim,
 *    e.g. after {@link CLAIM_MAX_AGE_MS}), end the child and return
 *    as in step 2 for what took its place, leaving the other record untouched. When the
 *    record cannot be written or the state file cannot be read, end the child, remove the
 *    claim, and throw {@link ServePidFileError} `pid-not-writable`.
 * 8. Wait until this very server answers on `port` (see {@link waitUntilServing}). When it
 *    exits before that or takes too long, end it, remove its record and return
 *    `not-serving`. The record is written before the wait, so an interrupted start still
 *    leaves a server that `web stop` finds.
 *
 * Wherever a child is ended and still exists afterwards, the result is `not-ended` instead.
 *
 * Reading the claim and replacing it are two operations: a record written
 * between them is still overwritten.
 *
 * @param projectRoot - Absolute path to the project root (used to find build dir)
 * @param port - TCP port to bind (default: 4321)
 * @param buildDirOpts - Options forwarded to findServeBuildDir (e.g. skipNpmFallback for tests)
 * @returns what the call did; only `started` means it started a server
 * @throws {ServePidFileError} when the server cannot be recorded
 */
export async function startServeBackground(
  projectRoot: string,
  port: number = DEFAULT_PORT,
  buildDirOpts?: FindServeBuildDirOptions
): Promise<ServeStartResult> {
  const pidFile = resolveServePidFile();
  if (pidFile === null) {
    // no stable location — do not spawn an untrackable server
    throw new ServePidFileError('home-unresolved', null);
  }

  const held = await heldNow(pidFile);
  if (held !== null) {
    return held;
  }

  const buildDir = findServeBuildDir(projectRoot, buildDirOpts);
  if (buildDir === null) {
    // Build not present (serve package not installed / not yet built)
    return { status: 'build-missing' };
  }

  try {
    await access(dirname(pidFile), constants.W_OK);
  } catch (error: unknown) {
    throw new ServePidFileError('pid-not-writable', pidFile, { cause: error });
  }

  if (await isPortInUse(port)) {
    return (await heldNow(pidFile)) ?? { status: 'port-in-use' };
  }

  let claimed: ClaimResult;
  try {
    claimed = await claimPidFile(pidFile);
  } catch (error: unknown) {
    throw new ServePidFileError('pid-not-writable', pidFile, { cause: error });
  }
  if ('held' in claimed) {
    return claimed.held; // another start holds the state file — it owns the spawn
  }
  return launch(pidFile, claimed.claim, buildDir, projectRoot, port);
}

/**
 * {@link heldResult} for what the state file holds now.
 *
 * @throws {ServePidFileError} when the file exists but cannot be read
 */
async function heldNow(pidFile: string): Promise<ServeStartResult | null> {
  let raw: string | null;
  try {
    raw = await readStateFile(pidFile);
  } catch (error: unknown) {
    throw new ServePidFileError('pid-not-writable', pidFile, { cause: error });
  }
  return raw === null ? null : heldResult(pidFile, raw);
}

/** Steps 6 to 8 of {@link startServeBackground}, with the state file claimed by `claim`. */
async function launch(
  pidFile: string,
  claim: string,
  buildDir: string,
  projectRoot: string,
  port: number
): Promise<ServeStartResult> {
  const logPath = join(dirname(pidFile), LOG_FILE_NAME);
  const log = await createServerLog(logPath);
  const id = randomUUID();
  const secret = randomUUID();
  let child: ChildProcess;
  try {
    child = spawnServer(buildDir, log?.fd ?? 'ignore', {
      ...serverEnv(projectRoot, port),
      [SERVER_ID_VARIABLE]: id,
      [SERVER_SECRET_VARIABLE]: secret,
    });
  } catch (error: unknown) {
    await removePidFileIf(pidFile, claim); // this process may live on, and the claim with it
    throw error;
  } finally {
    await closeLog(log); // the server has its own descriptor
  }

  if (child.pid === undefined) {
    // spawn failed — no process exists that would need tracking
    await removePidFileIf(pidFile, claim);
    return { status: 'spawn-failed' };
  }

  const { pid } = child;
  const server: ServerRecord = { pid, port, id, secret };
  const failure = await recordAndWait(child, pidFile, claim, server, log === null ? null : logPath);
  if (failure === null) {
    return { status: 'started', pid };
  }
  // Do not leave a server running that nothing tracks or that does not serve. While it still
  // exists, its record stays.
  return (await endChild(child)) ? failure() : { status: 'not-ended', pid, port };
}

/**
 * Steps 7 and 8 of {@link startServeBackground}.
 *
 * @returns `null` when the server is recorded and answers. Otherwise the server is of no use: end
 *   it, then call the returned function, which cleans up and gives the result of the start
 */
async function recordAndWait(
  child: ChildProcess,
  pidFile: string,
  claim: string,
  server: ServerRecord,
  logFile: string | null
): Promise<(() => Promise<ServeStartResult>) | null> {
  const record = JSON.stringify(server);
  let outcome: Awaited<ReturnType<typeof recordServer>>;
  try {
    outcome = await recordServer(pidFile, claim, record);
  } catch (error: unknown) {
    // e.g. permissions changed, or the state file became unreadable
    return async () => {
      await removePidFileIf(pidFile, claim);
      throw new ServePidFileError('pid-not-writable', pidFile, { cause: error });
    };
  }
  if (!outcome.recorded) {
    // The claim was lost (taken over as stale): the state file is another
    // start's to record. Do not overwrite it. What took its place decides the result.
    const { lost } = outcome;
    return () => lostResult(pidFile, lost);
  }

  const reason = await waitUntilServing(child, server.port, server.id);
  if (reason !== 'serving') {
    return async () => {
      await removePidFileIf(pidFile, record);
      const output = logFile === null ? '' : await readLogTail(logFile);
      return { status: 'not-serving', reason, output, logFile };
    };
  }
  const current = await readFile(pidFile, 'utf-8').catch(() => null);
  return current === record ? null : () => lostResult(pidFile, current); // nothing could find it again
}

/** Spawn the server of `buildDir`, detached from this process, with its output going to `output`. */
function spawnServer(
  buildDir: string,
  output: number | 'ignore',
  env: NodeJS.ProcessEnv
): ChildProcess {
  const child = spawn('node', [join(buildDir, 'index.js')], {
    env,
    stdio: ['ignore', output, output],
    detached: true,
  });
  // A failed spawn (e.g. `node` not on PATH) reports itself through an
  // asynchronous 'error' event; with no listener that event crashes the CLI
  // with a stack trace. The caller sees the missing PID. Node may also emit
  // 'error' when a signal cannot be delivered (subprocess.kill() docs);
  // endChild notices that itself.
  child.on('error', () => {
    // intentionally ignored — see above
  });
  child.unref();
  return child;
}

/** What a start reports that found `raw` in place of its own record. */
async function lostResult(pidFile: string, raw: string | null): Promise<ServeStartResult> {
  const held = raw === null ? null : await heldResult(pidFile, raw);
  return held ?? { status: 'starting-elsewhere' };
}

/**
 * End a server that this very call spawned: SIGTERM, then SIGKILL. Its PID cannot be reused
 * before this process has seen its exit.
 *
 * @returns `false` when it still exists after both
 */
async function endChild(child: ChildProcess): Promise<boolean> {
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    child.kill(signal);
    const deadline = Date.now() + GIVE_UP_TIMEOUT_MS;
    while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
      await delay(GONE_POLL_INTERVAL_MS);
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      return true;
    }
  }
  return false;
}

/**
 * Create the empty log file that receives the output of a new server. Only the user can read it.
 *
 * @returns `null` when it cannot be created; the server then runs without a log
 * @internal exported for tests only
 */
export async function createServerLog(logFile: string): Promise<FileHandle | null> {
  let log: FileHandle | null = null;
  try {
    log = await open(logFile, 'w', 0o600);
    await log.chmod(0o600); // the mode above only applies to a new file
    return log;
  } catch {
    await closeLog(log);
    return null;
  }
}

/**
 * Close this process's descriptor of the log. A failure is ignored: it says nothing about the
 * server, and thrown it would replace the error of a failed spawn, or lose track of a server.
 */
async function closeLog(log: FileHandle | null): Promise<void> {
  await log?.close().catch(() => {});
}

/** Enough for the message above a Node stack trace. */
const LOG_TAIL_LINES = 20;

/**
 * The last lines of the server's output, or an empty string when there is none.
 *
 * @internal exported for tests only
 */
export async function readLogTail(logFile: string): Promise<string> {
  try {
    const lines = (await readFile(logFile, 'utf-8')).trimEnd().split('\n');
    return lines.slice(-LOG_TAIL_LINES).join('\n');
  } catch {
    return '';
  }
}

/**
 * Record a spawned server in place of this start's claim.
 *
 * An absent path does not mean the claim is lost: a remover that judged an
 * older record stale may have taken the claim away and be about to put it
 * back. So the record is first created exclusively (like the claim, see
 * {@link createPidFileExclusive}) — the remover's put-back then finds the path
 * taken and drops the claim. When the path exists, it is read: this start's
 * claim is replaced with the record (see {@link replacePidFile}); an absent
 * path (taken away again) starts the next attempt, up to
 * {@link MAX_CLAIM_ATTEMPTS}; anything else means the claim was lost.
 *
 * @returns `recorded` when the server was recorded; otherwise `lost` with the
 *   contents found in place of the claim (`null` when none could be read)
 * @throws when the record cannot be written or the state file cannot be read
 */
async function recordServer(
  pidFile: string,
  claim: string,
  record: string
): Promise<{ recorded: true } | { recorded: false; lost: string | null }> {
  for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS; attempt++) {
    if (await createPidFileExclusive(pidFile, record)) {
      return { recorded: true };
    }
    let current: string;
    try {
      current = await readFile(pidFile, 'utf-8');
    } catch (error: unknown) {
      if (errorCode(error) === 'ENOENT') {
        continue; // taken away again since the create failed — try again
      }
      throw error;
    }
    if (current !== claim) {
      return { recorded: false, lost: current };
    }
    await replacePidFile(pidFile, record);
    return { recorded: true };
  }
  return { recorded: false, lost: null };
}

/**
 * Stop the background server: ask it to end, with the secret of its record, and wait until its
 * process is gone. Then the record is removed.
 *
 * No process is signalled. When no server confirms the record or accepts the secret, nothing
 * happens and the record stays (see {@link ServeStopResult}). A record whose server is already gone
 * is removed too: it holds a secret and serves nobody.
 */
export async function stopServe(): Promise<ServeStopResult> {
  const { state, found } = await inspect();
  if (state.status === 'stopped') {
    if (found !== undefined) {
      await removePidFileIf(found.pidFile, found.raw);
    }
    return { status: 'not-running' };
  }
  if (state.status !== 'running') {
    return state;
  }
  const { pidFile, raw, record } = found as NonNullable<Inspection['found']>;
  const { pid, port, secret } = record as ServerRecord; // only such a record can be running
  if (!(await requestStop(port, secret))) {
    return { status: 'unconfirmed', pid, port, pidFile };
  }
  if (!(await waitUntilGone(pid, STOP_TIMEOUT_MS))) {
    return { status: 'still-running', pid, port };
  }
  await removePidFileIf(pidFile, raw);
  return { status: 'stopped' };
}

/** A unique sibling path of the PID file, for staging and taking records. */
function siblingPath(pidFile: string, suffix: string): string {
  return `${pidFile}.${process.pid}.${randomUUID()}.${suffix}`;
}

/**
 * Claim the PID file for a start: create it exclusively with a fresh
 * `starting` record.
 *
 * Before claiming, staged and taken siblings left by dead processes are
 * removed (see {@link removeDeadSiblings}). When the PID file exists, its
 * record is judged (see {@link heldResult}): the claim gives up when the record
 * must stay, or may still be being written; otherwise it is removed and the claim
 * re-tried.
 * A PID path that is a dangling symbolic link is removed as stale (the link
 * itself, never its target).
 *
 * @returns the claim's record, or `held` with what to report instead of a start
 * @throws when the claim cannot be created or an existing PID file cannot be read
 */
async function claimPidFile(pidFile: string): Promise<ClaimResult> {
  await removeDeadSiblings(pidFile);
  const claim = `starting:${process.pid}:${randomUUID()}`;
  for (let attempt = 0; attempt < MAX_CLAIM_ATTEMPTS; attempt++) {
    if (await createPidFileExclusive(pidFile, claim)) {
      return { claim };
    }
    let raw: string;
    try {
      raw = await readFile(pidFile, 'utf-8');
    } catch (error: unknown) {
      if (errorCode(error) === 'ENOENT') {
        // removed since the claim failed, or a dangling symbolic link
        await removeDanglingLink(pidFile);
        continue;
      }
      throw error;
    }
    const held = await heldResult(pidFile, raw);
    if (held !== null) {
      return { held };
    }
    await removePidFileIf(pidFile, raw);
  }
  return { held: { status: 'starting-elsewhere' } };
}

/** The outcome of {@link claimPidFile}. */
type ClaimResult = { claim: string } | { held: ServeStartResult };

/**
 * Whether unparsable PID file contents may be a record still being written:
 * empty, a strict prefix of a `starting:<pid>:` claim, or the beginning of a JSON
 * record. Anything else can never become a valid record and is reclaimed
 * regardless of its age.
 */
function isPossiblyPartialRecord(raw: string): boolean {
  return 'starting:'.startsWith(raw) || /^starting:\d*$/.test(raw) || raw.startsWith('{');
}

/** Whether contents that are no record may become one: a partial record of a start in progress. */
async function isBeingWritten(pidFile: string, raw: string): Promise<boolean> {
  return isPossiblyPartialRecord(raw) && !(await isOlderThan(pidFile, PARTIAL_RECORD_GRACE_MS));
}

/**
 * Remove staged and taken siblings of the PID file (named
 * `<PID file name>.<pid>.<uuid>.tmp|.taken`, see {@link siblingPath}) whose
 * embedded process no longer exists (`ESRCH`) — left behind by a crash.
 * Files of a live process (or one that cannot be signalled, `EPERM`) and any
 * file not matching that exact pattern are kept. Best effort: errors are ignored.
 */
async function removeDeadSiblings(pidFile: string): Promise<void> {
  const dir = dirname(pidFile);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const match = SIBLING_REMNANT.exec(name);
    if (match !== null && !isProcessAlive(Number(match[1]))) {
      await unlinkQuietly(join(dir, name));
    }
  }
}

/**
 * Create the PID file with `content` only if it does not exist.
 *
 * The content is staged in a unique file and hard-linked into place: `link`
 * fails when the target exists, and the file appears with its content
 * complete, so no reader ever sees an empty or partial record. Where hard
 * links are unsupported ({@link HARD_LINK_UNSUPPORTED}), the PID file is
 * created with `O_EXCL` instead — still exclusive, but a reader may briefly
 * see it empty or partial (see {@link PARTIAL_RECORD_GRACE_MS}).
 *
 * @returns `false` when the PID file already exists
 */
async function createPidFileExclusive(pidFile: string, content: string): Promise<boolean> {
  const staged = siblingPath(pidFile, 'tmp');
  try {
    await writeFile(staged, content, STATE_FILE_OPTIONS);
    await linkExclusive(staged, pidFile, content);
    return true;
  } catch (error: unknown) {
    if (errorCode(error) === 'EEXIST') {
      return false;
    }
    throw error;
  } finally {
    await unlinkQuietly(staged);
  }
}

/**
 * Hard-link `source` to `target`, failing with `EEXIST` when `target` exists.
 * Where hard links are unsupported, write `content` to `target` with `O_EXCL`.
 */
async function linkExclusive(source: string, target: string, content: string): Promise<void> {
  try {
    await link(source, target);
  } catch (error: unknown) {
    if (!HARD_LINK_UNSUPPORTED.has(errorCode(error) ?? '')) {
      throw error;
    }
    await writeFile(target, content, STATE_FILE_OPTIONS);
  }
}

/**
 * Replace the PID file's record with `content` in one step: the content is
 * staged in a unique file and renamed over the PID file, so no reader ever
 * sees an empty or partial record.
 */
async function replacePidFile(pidFile: string, content: string): Promise<void> {
  const staged = siblingPath(pidFile, 'tmp');
  try {
    await writeFile(staged, content, STATE_FILE_OPTIONS);
    await rename(staged, pidFile);
  } catch (error: unknown) {
    await unlinkQuietly(staged);
    throw error;
  }
}

/**
 * Remove the PID file only if it still holds exactly `expected`.
 *
 * Reading the file and then unlinking its path would race with a start that
 * replaced the record in between, deleting that start's fresh claim. Instead
 * the file is taken (see {@link removePidFileWhen}) and the taken file compared:
 * - it holds `expected`: it is deleted;
 * - it holds anything else, or cannot be read: it is put back.
 * A file that holds another record is not even taken: the path is empty for a
 * moment while a record is taken, and another start could claim it then.
 */
async function removePidFileIf(pidFile: string, expected: string): Promise<void> {
  const read = (path: string): Promise<string | null> => readFile(path, 'utf-8').catch(() => null);
  const current = await read(pidFile);
  if (current === null || current === expected) {
    // unreadable after it was taken too — not the record that was judged removable
    await removePidFileWhen(pidFile, async (taken) => (await read(taken)) === expected);
  }
}

/**
 * Remove the PID path when it is a dangling symbolic link: the link itself is
 * removed, never its target. Anything else at the path is left alone.
 */
async function removeDanglingLink(pidFile: string): Promise<void> {
  if (!(await isDanglingLink(pidFile))) {
    return; // gone, or not a dangling symbolic link
  }
  await removePidFileWhen(pidFile, isDanglingLink);
}

/** Whether `path` is a symbolic link whose target does not exist. */
async function isDanglingLink(path: string): Promise<boolean> {
  try {
    await readlink(path);
  } catch {
    return false; // absent, or not a symbolic link
  }
  try {
    await stat(path);
    return false; // the target exists
  } catch {
    return true;
  }
}

/**
 * Remove the PID path only if `isExpected` accepts what was there.
 *
 * The path is first renamed to a unique sibling (one atomic step, so at most
 * one caller takes any given file; a symbolic link is moved as a link) and the
 * taken file is checked:
 * - accepted: it is deleted;
 * - rejected: it is put back. Putting back never overwrites (a hard link, or
 *   an `O_EXCL` write of its content where hard links are unsupported), so
 *   when a newer record has appeared at the path meanwhile, the newer one is
 *   kept and the taken one is deleted (as it is when putting back fails for
 *   any other reason).
 *
 * When the path cannot be taken (already gone, or not movable), nothing happens.
 */
async function removePidFileWhen(
  pidFile: string,
  isExpected: (taken: string) => Promise<boolean>
): Promise<void> {
  const taken = siblingPath(pidFile, 'taken');
  try {
    await rename(pidFile, taken);
  } catch {
    return;
  }
  if (!(await isExpected(taken))) {
    await putBack(taken, pidFile);
  }
  await unlinkQuietly(taken);
}

/** Put a taken file back at the PID path without overwriting; failures are ignored. */
async function putBack(taken: string, pidFile: string): Promise<void> {
  try {
    await link(taken, pidFile);
    return;
  } catch (error: unknown) {
    if (!HARD_LINK_UNSUPPORTED.has(errorCode(error) ?? '')) {
      return; // a newer record holds the path — it wins over the taken one
    }
  }
  try {
    await writeFile(pidFile, await readFile(taken, 'utf-8'), STATE_FILE_OPTIONS);
  } catch {
    // a newer record holds the path, or the taken file is unreadable
  }
}

/**
 * Remove a file, ignoring errors (it may already be absent).
 */
async function unlinkQuietly(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    // ignore — file may already be absent
  }
}
