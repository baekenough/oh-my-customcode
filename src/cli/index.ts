#!/usr/bin/env node
/**
 * oh-my-customcode CLI entry point
 * Main CLI application using Commander.js
 */

import { createRequire } from 'node:module';
import { Command, Option } from 'commander';
import { formatPreflightWarnings, runPreflightCheck } from '../core/preflight.js';
import { unregisterProject } from '../core/registry.js';
import { autoSelfUpdate } from '../core/self-update.js';
import { detectLanguage, i18n, initI18n } from '../i18n/index.js';
import { doctorCommand } from './doctor.js';
import { initAction } from './init.js';
import { listCommand } from './list.js';
import { projectsCommand } from './projects.js';
import { securityCommand } from './security.js';
import { serveCommand, serveStopCommand } from './serve-commands.js';
import { syncCommand } from './sync.js';
import { updateCommand } from './update.js';
import {
  webOpenCommand,
  webStartCommand,
  webStatusCommand,
  webStopCommand,
} from './web-commands.js';

// Read version from package.json
const require = createRequire(import.meta.url);
const packageJson = require('../../package.json');

/** Self-update before init; a failure only prints the one-line notice. */
function runInitSelfUpdate(skip: boolean): void {
  try {
    autoSelfUpdate({ currentVersion: packageJson.version, command: 'init', skip });
  } catch (error) {
    console.warn(
      i18n.t('cli.selfUpdate.autoFailed', {
        package: 'oh-my-customcode',
        current: packageJson.version,
        reason: error instanceof Error ? error.message : String(error),
      })
    );
  }
}

/**
 * Creates and configures the CLI program
 */
export function createProgram(): Command {
  const program = new Command();

  program
    .name('omcustom')
    .description(i18n.t('cli.description'))
    .version(packageJson.version, '-v, --version', i18n.t('cli.versionOption'))
    .option('--skip-version-check', 'Skip CLI version pre-flight check');

  // omcustom init [--lang en|ko] [--domain <domain>] [--yes]
  program
    .command('init')
    .description(i18n.t('cli.init.description'))
    .option('-l, --lang <language>', i18n.t('cli.init.langOption'))
    .option('--domain <domain>', i18n.t('cli.init.domainOption'))
    .option('--yes', 'Skip interactive wizard, use defaults')
    .option('--from-snapshot <path>', 'Install from a pre-configured team snapshot directory')
    .option('--no-agent-teams', i18n.t('cli.init.noAgentTeamsOption'))
    .option('--skip-self', 'Skip self-update of oh-my-customcode package')
    .option('--force', i18n.t('cli.init.forceOption'))
    .addOption(
      new Option('--rollback', i18n.t('cli.init.rollbackOption')).conflicts('fromSnapshot')
    )
    .action(async ({ force, ...options }) => {
      // Only lifts the refusal of a newer project: every backup stays
      await initAction({ ...options, allowNewer: force });
    });

  // omcustom update
  program
    .command('update')
    .description(i18n.t('cli.update.description'))
    .option('--dry-run', i18n.t('cli.update.dryRunOption'))
    .option('--force', i18n.t('cli.update.forceOption'))
    .option('--force-overwrite-all', i18n.t('cli.update.forceOverwriteAllOption'))
    .option('--hard', i18n.t('cli.update.hardOption'))
    .option('--backup', i18n.t('cli.update.backupOption'))
    .option('--agents', i18n.t('cli.update.agentsOption'))
    .option('--skills', i18n.t('cli.update.skillsOption'))
    .option('--rules', i18n.t('cli.update.rulesOption'))
    .option('--guides', i18n.t('cli.update.guidesOption'))
    .option('--hooks', i18n.t('cli.update.hooksOption'))
    .option('--contexts', i18n.t('cli.update.contextsOption'))
    .option('--all', i18n.t('cli.update.allOption'))
    .option('--yes', i18n.t('cli.update.yesOption'))
    .option('--skip-self', 'Skip self-update of oh-my-customcode package')
    .action(async (options) => {
      await updateCommand(options);
    });

  // omcustom list [type] [--format table|json|simple]
  program
    .command('list')
    .description(i18n.t('cli.list.description'))
    .argument('[type]', i18n.t('cli.list.typeArgument'), 'all')
    .option('-f, --format <format>', 'Output format: table, json, or simple', 'table')
    .option('--verbose', 'Show detailed information')
    .action(async (type, options) => {
      await listCommand(type, {
        format: options.format,
        verbose: options.verbose,
      });
    });

  // omcustom sync [--check] [--reference <path>] [--export <path>]
  syncCommand(program);

  // omcustom doctor
  program
    .command('doctor')
    .description(i18n.t('cli.doctor.description'))
    .option('--fix', i18n.t('cli.doctor.fixOption'))
    .option('--updates', i18n.t('cli.doctor.updatesOption'))
    .action(async (options) => {
      // A check that still fails at the end is a failure; a repaired one is not
      const result = await doctorCommand(options);
      if (!result.success) process.exitCode = 1;
    });

  // omcustom security
  program
    .command('security')
    .description(i18n.t('cli.security.description'))
    .option('--verbose', i18n.t('cli.security.verboseOption'))
    .action(async (options) => {
      const result = await securityCommand(options);
      process.exitCode = result.success ? 0 : 1;
    });

  // omcustom web — subcommand group for Web UI management
  const web = program.command('web').description(i18n.t('cli.web.description'));

  // omcustom web start [--port 4321] [--foreground]
  web
    .command('start')
    .description(i18n.t('cli.web.start.description'))
    .option('-p, --port <port>', i18n.t('cli.web.start.portOption'))
    .option('--foreground', i18n.t('cli.web.start.foregroundOption'))
    .action(async (options) => {
      await webStartCommand(options);
    });

  // omcustom web stop
  web
    .command('stop')
    .description(i18n.t('cli.web.stop.description'))
    .action(async () => {
      await webStopCommand();
    });

  // omcustom web status
  web
    .command('status')
    .description(i18n.t('cli.web.status.description'))
    .action(async () => {
      await webStatusCommand();
    });

  // omcustom web open [--port 4321]
  web
    .command('open')
    .description(i18n.t('cli.web.open.description'))
    .option('-p, --port <port>', i18n.t('cli.web.open.portOption'))
    .action(async (options) => {
      await webOpenCommand(options);
    });

  // Default action for `omcustom web` (no subcommand): show status
  web.action(async () => {
    await webStatusCommand();
  });

  // omcustom serve — deprecated alias for `omcustom web start`
  program
    .command('serve')
    .description('(Deprecated) Start the Web UI server — use `omcustom web start` instead')
    .option('-p, --port <port>', i18n.t('cli.web.start.portOption'))
    .option('--foreground', i18n.t('cli.web.start.foregroundOption'))
    .action(async (options) => {
      console.warn(i18n.t('cli.web.deprecated.serve'));
      await serveCommand(options);
    });

  // omcustom serve-stop — deprecated alias for `omcustom web stop`
  program
    .command('serve-stop')
    .description('(Deprecated) Stop the Web UI server — use `omcustom web stop` instead')
    .action(async () => {
      console.warn(i18n.t('cli.web.deprecated.serveStop'));
      await serveStopCommand();
    });

  // omcustom projects [--format table|json|simple] [--path <dir>] [--migrate] [--clean]
  program
    .command('projects')
    .description('List all projects on this machine where oh-my-customcode is installed')
    .option('-f, --format <format>', 'Output format: table, json, or simple', 'table')
    .option(
      '--path <dir>',
      'Additional search directory (can be specified multiple times)',
      (val: string, prev: string[]) => [...prev, val],
      [] as string[]
    )
    .option(
      '--migrate',
      'Scan for existing projects with lock files and import them into the registry'
    )
    .option('--clean', 'Remove registry entries whose project paths no longer exist on disk')
    .action(async (options) => {
      await projectsCommand({
        format: options.format,
        paths: options.path,
        migrate: options.migrate,
        clean: options.clean,
      });
    });

  // omcustom unregister [path]
  program
    .command('unregister [path]')
    .description('Remove a project from the local registry')
    .action(async (projectPath?: string) => {
      const targetPath = projectPath ?? process.cwd();
      try {
        await unregisterProject(targetPath);
        console.log(`  프로젝트가 레지스트리에서 제거되었습니다: ${targetPath}`);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        console.error(`  레지스트리 제거 실패: ${msg}`);
        process.exitCode = 1;
      }
    });

  // Pre-flight hook: run before any command
  program.hook('preAction', async (thisCommand, actionCommand) => {
    const opts = thisCommand.optsWithGlobals() as { skipVersionCheck?: boolean };
    const skipCheck = opts.skipVersionCheck || false;

    const cmdName = actionCommand.name();
    const parentName = (actionCommand.parent as Command | undefined)?.name();

    // Skip pre-flight for serve/serve-stop/web subcommands (fast server ops)
    const isServeCmd = cmdName === 'serve' || cmdName === 'serve-stop';
    const isWebCmd = cmdName === 'web' || parentName === 'web';
    if (isServeCmd || isWebCmd) {
      return;
    }

    // Undoing an interrupted init needs neither the network nor another version
    if (cmdName === 'init' && actionCommand.opts().rollback) return;

    if (cmdName === 'init') {
      runInitSelfUpdate(skipCheck || Boolean(actionCommand.opts().skipSelf));
    }

    const result = await runPreflightCheck({ skip: skipCheck });

    if (result.hasUpdates) {
      const warnings = formatPreflightWarnings(result);
      console.warn(warnings);
      console.warn(''); // Empty line for spacing
    }
  });

  return program;
}

/**
 * Main entry point
 */
async function main(): Promise<void> {
  // Initialize i18n with detected language
  const lang = detectLanguage();
  await initI18n(lang);

  // Create and run the CLI program
  const program = createProgram();
  await program.parseAsync(process.argv);
}

// Run main if this is the entry point
main().catch((error) => {
  console.error(i18n.t('cli.error.unexpected'), error);
  process.exit(1);
});

export { main };
