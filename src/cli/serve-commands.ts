/**
 * CLI command handlers for `omcustom serve` and `omcustom serve-stop`
 */

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { i18n } from '../i18n/index.js';
import {
  type FindServeBuildDirOptions,
  findServeBuildDir,
  getServeState,
  InvalidPortError,
  resolvePort,
  ServePidFileError,
  type ServeStartResult,
  STOP_TIMEOUT_MS,
  serverEnv,
  startServeBackground,
  stopServe,
  type UnconfirmedServer,
  type UnreadableRecord,
} from './serve.js';
import { isPortInUse, LISTEN_TIMEOUT_MS, serverUrl } from './serve-client.js';

export interface ServeCommandOptions {
  port?: string;
  foreground?: boolean;
  /**
   * Override the project root used to find the build directory.
   * Intended for test isolation only — not exposed in the CLI.
   */
  _projectRoot?: string;
}

/**
 * Handler for `omcustom serve [--port 4321] [--foreground]`
 */
export async function serveCommand(options: ServeCommandOptions): Promise<void> {
  const port = portOrExit(options.port);

  const cwd = options._projectRoot ?? process.cwd();
  // When _projectRoot is explicitly set (test isolation), skip the npm fallback
  // so real build artifacts do not interfere with tests expecting a missing build.
  const buildDirOpts: FindServeBuildDirOptions = {
    skipNpmFallback: options._projectRoot !== undefined,
  };

  if (options.foreground === true) {
    await runForeground(cwd, port, buildDirOpts);
    return;
  }

  let result: ServeStartResult;
  try {
    result = await startServeBackground(cwd, port, buildDirOpts);
  } catch (error: unknown) {
    if (!(error instanceof ServePidFileError)) {
      throw error;
    }
    console.error(describePidFileError(error));
    process.exit(1);
  }

  // The port to name is the one of the server in question: a server that was
  // already running can listen on another one than `port`.
  switch (result.status) {
    case 'started':
      console.log(i18n.t('cli.web.start.started', { url: serverUrl(port) }));
      return;
    case 'already-running':
      console.log(
        i18n.t('cli.web.start.alreadyRunning', { pid: result.pid, url: serverUrl(result.port) })
      );
      return;
    case 'starting-elsewhere':
      console.log(i18n.t('cli.web.start.startingElsewhere'));
      return;
    default:
      console.error(describeStartFailure(result, port));
      process.exit(1);
  }
}

type StartFailure = Exclude<
  ServeStartResult,
  { status: 'started' | 'already-running' | 'starting-elsewhere' }
>;

/** User-facing reason why a start ended without a server. */
function describeStartFailure(result: StartFailure, port: number): string {
  switch (result.status) {
    case 'unconfirmed':
      return describeUnconfirmed(result);
    case 'build-missing':
      return i18n.t('cli.web.start.buildMissing');
    case 'port-in-use':
      return i18n.t('cli.web.start.portInUse', { port });
    case 'not-serving':
      return describeNotServing(result);
    case 'not-ended': {
      const { pid } = result;
      return i18n.t('cli.web.start.notEnded', {
        pid,
        port: result.port,
        command: checkCommand(pid),
      });
    }
    case 'spawn-failed':
      return i18n.t('cli.web.start.failed');
  }
}

/** User-facing message for a record that does not tell whether the server runs. */
export function describeUnconfirmed(state: UnconfirmedServer | UnreadableRecord): string {
  const { pidFile } = state;
  if (state.status === 'unreadable') {
    return state.error === null
      ? i18n.t('cli.web.damaged', { path: pidFile })
      : i18n.t('cli.web.unreadable', { path: pidFile, error: state.error });
  }
  const { pid, port } = state;
  const command = checkCommand(pid);
  return port === undefined
    ? i18n.t('cli.web.unconfirmedOld', { pid, path: pidFile, command })
    : i18n.t('cli.web.unconfirmed', { pid, port, path: pidFile, command });
}

/** A command with which the user sees what the process is. */
function checkCommand(pid: number): string {
  return process.platform === 'win32' ? `tasklist /V /FI "PID eq ${pid}"` : `ps -fp ${pid}`;
}

/** {@link resolvePort}, or an error message and exit code 1 for an invalid value. */
export function portOrExit(option?: string): number {
  try {
    return resolvePort(option);
  } catch (error: unknown) {
    if (!(error instanceof InvalidPortError)) {
      throw error;
    }
    const { source, value } = error;
    console.error(i18n.t('cli.web.invalidPort', { source, value }));
    process.exit(1);
  }
}

/** User-facing report of a server that was spawned but does not serve, with its last output. */
function describeNotServing(result: Extract<ServeStartResult, { status: 'not-serving' }>): string {
  const reason =
    result.reason === 'exited'
      ? i18n.t('cli.web.start.exited')
      : i18n.t('cli.web.start.notListening', { seconds: LISTEN_TIMEOUT_MS / 1000 });
  const log =
    result.logFile === null
      ? i18n.t('cli.web.start.noLog')
      : i18n.t('cli.web.start.log', { path: result.logFile });
  // not passed to i18n: the output may contain anything, including placeholders
  return [reason, log, ...(result.output === '' ? [] : ['', result.output])].join('\n');
}

/**
 * User-facing explanation of why the server's PID could not be recorded.
 */
function describePidFileError(error: ServePidFileError): string {
  if (error.reason === 'home-unresolved') {
    return i18n.t('cli.web.start.homeUnresolved');
  }
  const cause = error.cause instanceof Error ? error.cause.message : String(error.cause);
  return i18n.t('cli.web.start.pidNotWritable', { path: String(error.pidFile), error: cause });
}

/**
 * Handler for `omcustom serve-stop`. Exits with 1 when a server may be left running.
 */
export async function serveStopCommand(): Promise<void> {
  const result = await stopServe();
  switch (result.status) {
    case 'stopped':
      console.log(i18n.t('cli.web.stop.stopped'));
      return;
    case 'not-running':
      console.log(i18n.t('cli.web.stop.notRunning'));
      return;
    case 'starting':
      console.error(i18n.t('cli.web.stop.starting'));
      break;
    case 'still-running':
      console.error(
        i18n.t('cli.web.stop.stillRunning', {
          pid: result.pid,
          port: result.port,
          seconds: STOP_TIMEOUT_MS / 1000,
          command: checkCommand(result.pid),
        })
      );
      break;
    case 'unconfirmed':
    case 'unreadable':
      console.error(describeUnconfirmed(result));
      break;
  }
  process.exit(1);
}

/**
 * Run the SvelteKit server in the foreground (blocking).
 * Exits the current process with an error if the build is missing, another program uses the port, or
 * the server fails; the server's own output goes to the terminal. The server is not recorded: only
 * its terminal ends it.
 */
async function runForeground(
  projectRoot: string,
  port: number,
  buildDirOpts?: FindServeBuildDirOptions
): Promise<void> {
  const buildDir = findServeBuildDir(projectRoot, buildDirOpts);
  if (buildDir === null) {
    console.error(i18n.t('cli.web.start.buildMissing'));
    process.exit(1);
  }

  if (await isPortInUse(port)) {
    const state = await getServeState();
    if (state.status === 'running' && state.port === port) {
      const { pid } = state;
      console.log(i18n.t('cli.web.start.alreadyRunning', { pid, url: serverUrl(port) }));
      return;
    }
    console.error(i18n.t('cli.web.start.portInUse', { port }));
    process.exit(1);
  }

  console.log(i18n.t('cli.web.start.foreground', { url: serverUrl(port) }));

  const { error, status, signal } = spawnSync('node', [join(buildDir, 'index.js')], {
    env: serverEnv(projectRoot, port),
    stdio: 'inherit',
  });
  // The server ends with 0 after SIGINT and SIGTERM; before it is ready these signals end it
  // directly. Any other signal is a crash or a kill.
  const stoppedByUser = signal === 'SIGINT' || signal === 'SIGTERM';
  if (error !== undefined || (status !== 0 && !stoppedByUser)) {
    console.error(i18n.t('cli.web.start.failed'));
    process.exit(1);
  }
}
