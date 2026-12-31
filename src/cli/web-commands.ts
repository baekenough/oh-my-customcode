/**
 * CLI command handlers for `omcustom web` subcommand group.
 * Delegates to serve-commands.ts for the actual implementation.
 */

import { i18n } from '../i18n/index.js';
import { openBrowser } from './open-browser.js';
import { getServeState } from './serve.js';
import { serverUrl } from './serve-client.js';
import {
  describeUnconfirmed,
  portOrExit,
  type ServeCommandOptions,
  serveCommand,
  serveStopCommand,
} from './serve-commands.js';

export type { ServeCommandOptions } from './serve-commands.js';

/**
 * Handler for `omcustom web start [--port 4321] [--foreground]`
 * Delegates to serveCommand.
 */
export async function webStartCommand(options: ServeCommandOptions): Promise<void> {
  await serveCommand(options);
}

/**
 * Handler for `omcustom web stop`
 * Delegates to serveStopCommand.
 */
export async function webStopCommand(): Promise<void> {
  await serveStopCommand();
}

/**
 * Handler for `omcustom web status`
 * Reports the state of the recorded server. An address is only shown for a server that answers.
 */
export async function webStatusCommand(): Promise<void> {
  const state = await getServeState();
  switch (state.status) {
    case 'running':
      console.log(i18n.t('cli.web.status.running', { url: serverUrl(state.port) }));
      return;
    case 'starting':
      console.log(i18n.t('cli.web.status.starting'));
      return;
    case 'unconfirmed':
    case 'unreadable':
      console.log(describeUnconfirmed(state));
      return;
    case 'stopped':
      console.log(i18n.t('cli.web.status.notRunning'));
      console.log(i18n.t('cli.web.status.startHint'));
  }
}

/**
 * Handler for `omcustom web open [--port <port>]`
 * Opens the server that answers, in the default browser. Anything else is a failure (exit 1): no
 * such server, a server on another port than `--port`, or no browser.
 */
export async function webOpenCommand(options: { port?: string }): Promise<void> {
  const requested = options.port === undefined ? undefined : portOrExit(options.port);

  const state = await getServeState();
  if (state.status !== 'running') {
    console.error(
      state.status === 'unconfirmed' || state.status === 'unreadable'
        ? describeUnconfirmed(state)
        : i18n.t(
            state.status === 'starting' ? 'cli.web.status.starting' : 'cli.web.open.notRunningWarn'
          )
    );
    process.exit(1);
  }
  const { port } = state;
  if (requested !== undefined && requested !== port) {
    console.error(i18n.t('cli.web.open.otherPort', { requested, port }));
    process.exit(1);
  }
  const url = serverUrl(port);
  if (!(await openBrowser(url))) {
    console.error(i18n.t('cli.web.open.noBrowser', { url }));
    process.exit(1);
  }
  console.log(i18n.t('cli.web.open.opening', { url }));
}
