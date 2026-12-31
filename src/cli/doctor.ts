/**
 * omcustom doctor command
 * Checks and fixes configuration issues
 */

import { constants, promises as fs, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureBackupGitignore } from '../core/backup-layout.js';
import { getCodexVersion, installCodex, isCodexInstalled } from '../core/codex-installer.js';
import { ConfigUnreadableError, isCustomPath, loadConfig } from '../core/config.js';
import { checkFrameworkVersion } from '../core/doctor-framework.js';
import {
  AUTO_REGISTER_HOOKS_SETTING,
  type HookRegistrationState,
  inspectHookRegistration,
  isHookRegistrationDisabled,
  registerMissingHooks,
} from '../core/hook-registration.js';
import { getProviderLayout } from '../core/layout.js';
import { computeFileHash, readLockfile } from '../core/lockfile.js';
import { findBusyLock } from '../core/project-lock.js';
import {
  isLockError,
  lockErrorText,
  lockProject,
  refuseInterruptedInit,
} from '../core/project-lock-message.js';
import { makeProjectFolder } from '../core/project-path.js';
import { ReplaceGuard, RunBackup } from '../core/replace-guard.js';
import { loadDeprecatedFiles, loadRetiredTemplatePaths } from '../core/retired-template-paths.js';
import { type Decision, ownershipOf } from '../core/retirement.js';
import { checkSelfUpdate } from '../core/self-update.js';
import { findBrokenSkillReferences } from '../core/skill-references.js';
import {
  hookOptionsOf,
  isPathPreserved,
  isSourceProject,
  loadCustomizationManifest,
  loadDeletionCustomizations,
  previewRetirement,
  UNREADABLE_MANIFEST,
} from '../core/updater.js';
import { i18n } from '../i18n/index.js';
import { readSortedDirectory } from '../utils/fs.js';
import { parseJson } from '../utils/parse.js';
import { parseYaml } from '../utils/parse-yaml.js';
import { describeCall, printHookChanges } from './hook-report.js';
import { printReplacedFiles } from './replaced-files.js';
import { describeSkillReference, skillsMissingHeader } from './skill-report.js';

/**
 * Options for the doctor command
 */
export interface DoctorOptions {
  /** Automatically fix issues that can be fixed */
  fix?: boolean;
  /** Run in quiet mode (only show errors) */
  quiet?: boolean;
  /** Check for oh-my-customcode updates */
  updates?: boolean;
}

/**
 * Status of a single check
 */
export type CheckStatus = 'pass' | 'warn' | 'fail';

/**
 * Result of a single diagnostic check
 */
export interface CheckResult {
  name: string;
  status: CheckStatus;
  message: string;
  fixable: boolean;
  /** `--fix` also repairs this check when its status is 'warn' (default: only 'fail') */
  fixOnWarn?: boolean;
  fixed?: boolean;
  details?: string[];
  /** How many of the details are printed at least (default: 5) */
  shownDetails?: number;
}

/**
 * Result of the doctor command
 */
export interface DoctorResult {
  success: boolean;
  checks: CheckResult[];
  passCount: number;
  warnCount: number;
  failCount: number;
  fixedCount: number;
}

/**
 * Check if a path exists
 */
async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await fs.access(targetPath, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Check if a path is a directory
 */
async function isDirectory(targetPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(targetPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

/** Why nothing can be reached through a link; null when something can. */
async function describeBrokenLink(link: string): Promise<string | null> {
  const symlinks = 'cli.doctor.checks.symlinks';
  try {
    await fs.stat(link);
    return null;
  } catch (err) {
    const { code = String(err) } = err as NodeJS.ErrnoException;
    return ['ENOENT', 'ENOTDIR'].includes(code)
      ? i18n.t(`${symlinks}.targetMissing`)
      : i18n.t(`${symlinks}.targetUnchecked`, { reason: code });
  }
}

/**
 * Recursively find all files matching a pattern in a directory
 */
async function findFiles(dir: string, pattern: RegExp): Promise<string[]> {
  const results: string[] = [];

  try {
    const entries = await readSortedDirectory(dir);

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        const subResults = await findFiles(fullPath, pattern);
        results.push(...subResults);
      } else if (entry.isFile() && pattern.test(entry.name)) {
        results.push(fullPath);
      }
    }
  } catch {
    // Ignore errors (permission issues, etc.)
  }

  return results;
}

/**
 * Collect symlinks from a refs directory
 */
async function collectSymlinksFromRefsDir(refsDir: string): Promise<string[]> {
  const symlinks: string[] = [];
  try {
    const entries = await readSortedDirectory(refsDir);
    for (const entry of entries) {
      const entryPath = path.join(refsDir, entry.name);
      try {
        const stat = await fs.lstat(entryPath);
        if (stat.isSymbolicLink()) {
          symlinks.push(entryPath);
        }
      } catch {
        // Ignore errors
      }
    }
  } catch {
    // Ignore errors
  }
  return symlinks;
}

/**
 * Find all symlinks in refs/ directories
 */
async function findRefsSymlinks(dir: string): Promise<string[]> {
  const results: string[] = [];

  try {
    const entries = await readSortedDirectory(dir);

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      const fullPath = path.join(dir, entry.name);

      if (entry.name === 'refs') {
        const symlinks = await collectSymlinksFromRefsDir(fullPath);
        results.push(...symlinks);
      } else {
        const subResults = await findRefsSymlinks(fullPath);
        results.push(...subResults);
      }
    }
  } catch {
    // Ignore errors
  }

  return results;
}

/**
 * Count directories in a path (one level deep)
 */
async function countDirectories(dirPath: string): Promise<number> {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  return entries.filter((e) => e.isDirectory()).length;
}

/**
 * Count agent .md files in flat {root}/agents/ directory
 * Official format: {root}/agents/{prefix}-{name}.md
 */
async function countAgents(agentsDir: string): Promise<number> {
  let count = 0;

  try {
    const entries = await fs.readdir(agentsDir, { withFileTypes: true });

    for (const entry of entries) {
      // Count .md files (flat structure in official Claude Code format)
      if (entry.isFile() && entry.name.endsWith('.md')) {
        count++;
      }
    }
  } catch {
    // Ignore errors
  }

  return count;
}

/**
 * Check if entry doc exists
 * @param targetDir - Target directory
 * @param entryFile - Entry file name (CLAUDE.md or AGENTS.md)
 * @returns Check result
 */
export async function checkEntryDoc(targetDir: string, entryFile: string): Promise<CheckResult> {
  const entryPath = path.join(targetDir, entryFile);
  const exists = await pathExists(entryPath);

  return {
    name: entryFile,
    status: exists ? 'pass' : 'fail',
    message: exists
      ? i18n.t('cli.doctor.checks.entryMd.pass', { entry: entryFile })
      : i18n.t('cli.doctor.checks.entryMd.fail', { entry: entryFile }),
    fixable: false, // Entry doc should be created by init, not auto-fixed
  };
}

// Backward compatibility for older callers/tests
export async function checkClaudeMd(targetDir: string): Promise<CheckResult> {
  return checkEntryDoc(targetDir, 'CLAUDE.md');
}

/**
 * Check if rules directory exists and has required files
 * @param targetDir - Target directory
 * @returns Check result
 */
export async function checkRules(
  targetDir: string,
  rootDir: string = '.claude'
): Promise<CheckResult> {
  const rulesDir = path.join(targetDir, rootDir, 'rules');
  const exists = await isDirectory(rulesDir);

  if (!exists) {
    return {
      name: 'Rules',
      status: 'fail',
      message: i18n.t('cli.doctor.checks.rules.fail'),
      fixable: true,
    };
  }

  // Check if there are any rule files
  const ruleFiles = await findFiles(rulesDir, /\.md$/);

  if (ruleFiles.length === 0) {
    return {
      name: 'Rules',
      status: 'warn',
      message: `${i18n.t('cli.doctor.checks.rules.fail')} (0 files found)`,
      fixable: false,
    };
  }

  return {
    name: 'Rules',
    status: 'pass',
    message: `${i18n.t('cli.doctor.checks.rules.pass')} (${ruleFiles.length} files)`,
    fixable: false,
  };
}

/**
 * Check if agents directory exists and has expected count
 * Official format: {root}/agents/
 * @param targetDir - Target directory
 * @returns Check result
 */
export async function checkAgents(
  targetDir: string,
  rootDir: string = '.claude'
): Promise<CheckResult> {
  const agentsDir = path.join(targetDir, rootDir, 'agents');
  const exists = await isDirectory(agentsDir);

  if (!exists) {
    return {
      name: 'Agents',
      status: 'fail',
      message: i18n.t('cli.doctor.checks.agents.fail'),
      fixable: true,
    };
  }

  const agentCount = await countAgents(agentsDir);

  if (agentCount === 0) {
    return {
      name: 'Agents',
      status: 'warn',
      message: `${i18n.t('cli.doctor.checks.agents.fail')} (0 agents found)`,
      fixable: false,
    };
  }

  return {
    name: 'Agents',
    status: 'pass',
    message: `${i18n.t('cli.doctor.checks.agents.pass')} (${agentCount} agents)`,
    fixable: false,
  };
}

/**
 * Check if all symlinks in the refs/ folders of the skills are valid; other links are not looked at
 * Official format: {root}/agents/, {root}/skills/
 *
 * Never fixable: nothing records whether omcustom or the user made a link.
 * @param targetDir - Target directory
 * @returns Check result
 */
export async function checkSymlinks(
  targetDir: string,
  rootDir: string = '.claude'
): Promise<CheckResult> {
  const skillsDir = path.join(targetDir, rootDir, 'skills');
  const symlinks = 'cli.doctor.checks.symlinks';
  const details: string[] = [];
  // Agents are flat .md files, without refs
  for (const link of await findRefsSymlinks(skillsDir)) {
    const reason = await describeBrokenLink(link);
    if (reason !== null) details.push(`${path.relative(targetDir, link)}: ${reason}`);
  }
  if (details.length === 0) {
    return {
      name: 'Symlinks',
      status: 'pass',
      message: i18n.t(`${symlinks}.pass`),
      fixable: false,
    };
  }
  const message = i18n.t(`${symlinks}.warn`, { count: String(details.length) });
  return { name: 'Symlinks', status: 'warn', message, fixable: false, details };
}

/**
 * Check if index.yaml files are valid
 * @param targetDir - Target directory
 * @returns Check result
 */
export async function checkIndexFiles(targetDir: string): Promise<CheckResult> {
  const indexFiles = await findFiles(targetDir, /^index\.yaml$/);
  const invalidFiles: string[] = [];

  for (const indexFile of indexFiles) {
    try {
      const content = await fs.readFile(indexFile, 'utf-8');
      parseYaml(content);
    } catch (_error) {
      invalidFiles.push(indexFile);
    }
  }

  if (invalidFiles.length > 0) {
    return {
      name: 'Index files',
      status: 'fail',
      message: `${i18n.t('cli.doctor.checks.index.fail')} (${invalidFiles.length} invalid)`,
      fixable: false,
      details: invalidFiles.map((f) => path.relative(targetDir, f)),
    };
  }

  if (indexFiles.length === 0) {
    return {
      name: 'Index files',
      status: 'warn',
      message: `${i18n.t('cli.doctor.checks.index.pass')} (0 files found)`,
      fixable: false,
    };
  }

  return {
    name: 'Index files',
    status: 'pass',
    message: `${i18n.t('cli.doctor.checks.index.pass')} (${indexFiles.length} files)`,
    fixable: false,
  };
}

/**
 * Check if skills directory exists
 * Official format: {root}/skills/
 * @param targetDir - Target directory
 * @returns Check result
 */
export async function checkSkills(
  targetDir: string,
  rootDir: string = '.claude'
): Promise<CheckResult> {
  const skillsDir = path.join(targetDir, rootDir, 'skills');
  const exists = await isDirectory(skillsDir);

  if (!exists) {
    return {
      name: 'Skills',
      status: 'fail',
      message: i18n.t('cli.doctor.checks.skills.fail'),
      fixable: true,
    };
  }

  // Count skill categories
  const categoryCount = await countDirectories(skillsDir);

  if (categoryCount === 0) {
    return {
      name: 'Skills',
      status: 'warn',
      message: `${i18n.t('cli.doctor.checks.skills.fail')} (0 categories found)`,
      fixable: false,
    };
  }

  return {
    name: 'Skills',
    status: 'pass',
    message: `${i18n.t('cli.doctor.checks.skills.pass')} (${categoryCount} categories)`,
    fixable: false,
  };
}

/**
 * Check if guides directory exists
 * @param targetDir - Target directory
 * @returns Check result
 */
export async function checkGuides(targetDir: string): Promise<CheckResult> {
  const guidesDir = path.join(targetDir, 'guides');
  const exists = await isDirectory(guidesDir);

  if (!exists) {
    return {
      name: 'Guides',
      status: 'fail',
      message: 'guides/ directory not found',
      fixable: true,
    };
  }

  const topicCount = await countDirectories(guidesDir);

  if (topicCount === 0) {
    return {
      name: 'Guides',
      status: 'warn',
      message: 'guides/ directory is empty (0 topics found)',
      fixable: false,
    };
  }

  return {
    name: 'Guides',
    status: 'pass',
    message: `Guides OK (${topicCount} topics)`,
    fixable: false,
  };
}

/** The hooks of the project as its settings say they should be, and whether missing ones are added. */
async function inspectHooks(
  targetDir: string,
  rootDir: string
): Promise<{ register: boolean; state: HookRegistrationState }> {
  // With an unreadable config the setting is unknown: report everything, and fixIssues() does not
  // register anything
  const config = (await readConfigProblem(targetDir)) ? null : await loadConfig(targetDir);
  const register = config === null || !isHookRegistrationDisabled(config);
  const settings = config === null ? {} : await hookOptionsOf({ targetDir }, config);
  return { register, state: await inspectHookRegistration(targetDir, { rootDir, ...settings }) };
}

/** Name the hooks that call a retired script and stay; no check at all when there is none. */
export async function checkRetiredCalls(
  targetDir: string,
  rootDir: string = '.claude'
): Promise<CheckResult | null> {
  const { retired } = (await inspectHooks(targetDir, rootDir)).state.calls;
  if (retired.length === 0) return null;
  return {
    name: 'Retired scripts',
    status: 'warn',
    message: i18n.t('hooksStillCalling', { count: String(retired.length) }),
    fixable: false,
    details: retired.map(describeCall),
    shownDetails: retired.length,
  };
}

/**
 * Compare the hooks hooks.json declares with the ones the project's settings files register
 * (#2117): Claude Code runs only registered hooks, so files alone do not mean they work. None
 * registered is a 'fail', some missing a 'warn'; `--fix` repairs both. With automatic registration
 * turned off the state is reported on a 'pass'.
 */
async function checkHookWiring(
  targetDir: string,
  rootDir: string,
  fileCount: number
): Promise<CheckResult> {
  const { register, state } = await inspectHooks(targetDir, rootDir);
  const { expected, missing, problem, outdated, calls } = state;
  const stale = [
    ...calls.missing.map(({ path, copy }) => {
      const text = i18n.t('cli.doctor.checks.hooks.broken', { path });
      return copy ? `${text}. ${i18n.t('cli.doctor.checks.hooks.copy', { copy })}` : text;
    }),
    ...outdated.map(({ event, label }) =>
      i18n.t('cli.doctor.checks.hooks.outdated', { hook: `${event} ${label}` })
    ),
  ];
  const isOutdated = outdated.length > 0;
  if (problem !== undefined) {
    return {
      name: 'Hooks',
      status: 'fail',
      message: i18n.t('cli.doctor.checks.hooks.unreadable', { reason: problem }),
      fixable: isOutdated,
      fixOnWarn: isOutdated,
      details: stale,
      shownDetails: stale.length,
    };
  }
  const ok = `Hooks OK (${fileCount} files)`;
  const count = String(missing.length);
  const total = String(expected);
  if (!register || missing.length === 0) {
    const note =
      missing.length === 0
        ? ''
        : `; ${i18n.t('cli.doctor.checks.hooks.registrationOff', {
            count,
            total,
            setting: AUTO_REGISTER_HOOKS_SETTING,
          })}`;
    if (stale.length === 0) {
      return { name: 'Hooks', status: 'pass', message: `${ok}${note}`, fixable: false };
    }
    return {
      name: 'Hooks',
      status: 'warn',
      message: `${i18n.t(`cli.doctor.checks.hooks.${isOutdated ? 'stale' : 'missingScripts'}`, {
        count: String(stale.length),
      })}${note}`,
      fixable: isOutdated,
      fixOnWarn: isOutdated,
      details: stale,
      shownDetails: stale.length,
    };
  }

  const details = [
    ...stale,
    ...missing.map(
      ({ event, matcher, label }) => `${event}${matcher ? `[${matcher}]` : ''} ${label}`
    ),
  ];
  const none = missing.length === expected;
  return {
    name: 'Hooks',
    status: none ? 'fail' : 'warn',
    message: i18n.t(
      none ? 'cli.doctor.checks.hooks.notWired' : 'cli.doctor.checks.hooks.partlyWired',
      { count, total }
    ),
    fixable: true,
    fixOnWarn: true,
    details,
    shownDetails: stale.length,
  };
}

/** Bring the registrations in line with hooks.json; returns the check as it is afterwards. */
async function fixHookWiring(targetDir: string, rootDir: string): Promise<CheckResult> {
  const settings = await hookOptionsOf({ targetDir }, await loadConfig(targetDir));
  const guard = new ReplaceGuard(targetDir, new RunBackup(targetDir, '.omcustom-backup-'));
  const outcome = await registerMissingHooks(targetDir, { rootDir, guard, ...settings });
  printHookChanges(outcome);
  if (guard.replaced) await ensureBackupGitignore(targetDir, { guard });
  printReplacedFiles(guard.replaced);
  const left = await checkHooks(targetDir, rootDir);
  if (outcome.problem === undefined) return left;
  const message = i18n.t('cli.doctor.checks.hooks.unreadable', { reason: outcome.problem });
  return { ...left, status: 'fail', message, fixable: false };
}

/** Whether the user's settings keep `folder`, so that update does not fill it. */
async function isKept(targetDir: string, folder: string): Promise<boolean> {
  // What cannot be read keeps nothing here; the config check names it
  if (await readConfigProblem(targetDir)) return false;
  const manifest = await loadDeletionCustomizations({ targetDir });
  const customizations = manifest === UNREADABLE_MANIFEST ? null : manifest;
  return isPathPreserved(folder, await loadConfig(targetDir), customizations);
}

/**
 * Check if hooks directory exists, has expected files, and its hooks are registered
 * @param targetDir - Target directory
 * @returns Check result
 */
export async function checkHooks(
  targetDir: string,
  rootDir: string = '.claude'
): Promise<CheckResult> {
  const hooksDir = path.join(targetDir, rootDir, 'hooks');
  const exists = await isDirectory(hooksDir);
  const hookFiles = exists ? await findFiles(hooksDir, /\.(sh|json|yaml)$/) : [];
  const wiring = await checkHookWiring(targetDir, rootDir, hookFiles.length);
  if (hookFiles.length > 0) return wiring;

  // The registered hooks are still there, and what they call is not
  const { details = [], shownDetails } = wiring;
  const found = {
    ...wiring,
    details: wiring.status === 'fail' ? [wiring.message, ...details] : details,
    shownDetails: (shownDetails ?? 0) + 1,
  };
  if (exists) {
    const folder = `${rootDir}/hooks`;
    const key = (await isKept(targetDir, folder)) ? 'folderEmptyKept' : 'folderEmpty';
    const message = i18n.t(`cli.doctor.checks.hooks.${key}`, { path: folder });
    return { ...found, status: wiring.status === 'fail' ? 'fail' : 'warn', message };
  }
  const message = `${rootDir}/hooks/ directory not found`;
  return { ...found, status: 'fail', message, fixable: true };
}

/**
 * Check if Codex CLI is installed for AI-assisted development
 */
export async function checkCodex(): Promise<CheckResult> {
  if (!isCodexInstalled()) {
    return {
      name: 'Codex',
      status: 'warn',
      message: 'Codex CLI not installed — install manually: npm install -g @openai/codex',
      fixable: true,
    };
  }

  const version = getCodexVersion();
  return {
    name: 'Codex',
    status: 'pass',
    message: `Codex CLI OK (${version ?? 'unknown version'})`,
    fixable: false,
  };
}

/**
 * Check if contexts directory exists
 * @param targetDir - Target directory
 * @returns Check result
 */
export async function checkContexts(
  targetDir: string,
  rootDir: string = '.claude'
): Promise<CheckResult> {
  const contextsDir = path.join(targetDir, rootDir, 'contexts');
  const exists = await isDirectory(contextsDir);

  if (!exists && (await isSourceProject(targetDir).catch(() => false))) {
    // Not tracked there: `omcustom init` makes the folder in a project, templates/ holds the source
    return {
      name: 'Contexts',
      status: 'warn',
      message: i18n.t('cli.doctor.checks.contexts.sourceProject', { path: `${rootDir}/contexts` }),
      fixable: false,
    };
  }

  if (!exists) {
    return {
      name: 'Contexts',
      status: 'fail',
      message: `${rootDir}/contexts/ directory not found`,
      fixable: true,
    };
  }

  const contextFiles = await findFiles(contextsDir, /\.md$/);

  if (contextFiles.length === 0) {
    return {
      name: 'Contexts',
      status: 'warn',
      message: `${rootDir}/contexts/ directory is empty`,
      fixable: false,
    };
  }

  return {
    name: 'Contexts',
    status: 'pass',
    message: `Contexts OK (${contextFiles.length} files)`,
    fixable: false,
  };
}

/**
 * Check if custom components (managed:false) exist
 * @param targetDir - Target directory
 * @param rootDir - Root directory (.claude)
 * @returns Check result
 */
export async function checkCustomComponents(
  targetDir: string,
  _rootDir: string = '.claude'
): Promise<CheckResult> {
  try {
    const config = await loadConfig(targetDir);
    const customComponents = config.customComponents || [];

    if (customComponents.length === 0) {
      return {
        name: 'Custom components',
        status: 'pass',
        message: 'No custom components configured',
        fixable: false,
      };
    }

    const missing: string[] = [];

    for (const component of customComponents) {
      const fullPath = path.join(targetDir, component.path);
      if (!(await pathExists(fullPath))) {
        missing.push(component.path);
      }
    }

    if (missing.length > 0) {
      return {
        name: 'Custom components',
        status: 'warn',
        message: `Custom components: ${customComponents.length} items (${missing.length} missing)`,
        fixable: false,
        details: missing,
      };
    }

    return {
      name: 'Custom components',
      status: 'pass',
      message: `Custom components: ${customComponents.length} items (managed: false)`,
      fixable: false,
    };
  } catch (err) {
    if (err instanceof ConfigUnreadableError) {
      return {
        name: 'Custom components',
        status: 'warn',
        message: i18n.t('cli.doctor.checks.config.componentsNotChecked'),
        fixable: false,
      };
    }
    return {
      name: 'Custom components',
      status: 'pass',
      message: 'No config file found',
      fixable: false,
    };
  }
}

/** The error naming a config file that exists but cannot be read, else null. */
async function readConfigProblem(targetDir: string): Promise<ConfigUnreadableError | null> {
  try {
    await loadConfig(targetDir);
    return null;
  } catch (err) {
    if (err instanceof ConfigUnreadableError) return err;
    throw err;
  }
}

/** Report a config file that cannot be read; no check at all when it is fine or missing. */
export async function checkConfig(targetDir: string): Promise<CheckResult | null> {
  const problem = await readConfigProblem(targetDir);
  if (problem === null) return null;
  return {
    name: 'Config',
    status: 'fail',
    message: i18n.t('cli.doctor.checks.config.unreadable', {
      path: problem.configPath,
      reason: problem.reason,
    }),
    fixable: false,
  };
}

/**
 * Create missing directories, never through a link that leads out of the project
 * @param targetDir - Target directory
 * @param name - Directory to create, relative to targetDir
 * @returns true if created successfully
 */
async function createMissingDirectory(targetDir: string, name: string): Promise<boolean> {
  const dirPath = path.join(targetDir, name);
  try {
    await makeProjectFolder(targetDir, dirPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Fix a single check issue
 * @param check - Check result to fix
 * @param targetDir - Target directory
 * @returns true if fixed successfully
 */
async function fixSingleIssue(
  check: CheckResult,
  targetDir: string,
  rootDir: string = '.claude'
): Promise<boolean> {
  const fixMap: Record<string, () => Promise<boolean>> = {
    Rules: () => createMissingDirectory(targetDir, path.join(rootDir, 'rules')),
    Agents: () => createMissingDirectory(targetDir, path.join(rootDir, 'agents')),
    Skills: () => createMissingDirectory(targetDir, path.join(rootDir, 'skills')),
    Guides: () => createMissingDirectory(targetDir, 'guides'),
    Contexts: () => createMissingDirectory(targetDir, path.join(rootDir, 'contexts')),
    Codex: async () => Promise.resolve(installCodex()),
  };

  const fixer = fixMap[check.name];
  return fixer ? fixer() : false;
}

/**
 * Make a missing hooks folder and repair the registrations; returns the check as it is afterwards.
 * `isAllowed`: false while the config, which can forbid a registration, cannot be read.
 */
async function fixHooks(
  targetDir: string,
  rootDir: string,
  isAllowed: boolean
): Promise<CheckResult> {
  await createMissingDirectory(targetDir, path.join(rootDir, 'hooks'));
  if (isAllowed) return fixHookWiring(targetDir, rootDir);
  console.log(i18n.t('cli.doctor.notFixedUnreadableConfig', { name: 'Hooks' }));
  return checkHooks(targetDir, rootDir);
}

/** Whether `--fix` acts on a check: a fixable failure, or a warning that opted in. */
function isAutoFixable(check: CheckResult): boolean {
  return (
    check.fixable && (check.status === 'fail' || (check.status === 'warn' && !!check.fixOnWarn))
  );
}

/**
 * Fix issues that can be automatically fixed
 * @param checks - Check results to fix
 * @param targetDir - Target directory
 * @returns Updated check results with fix status
 */
export const fixIssues = (
  checks: CheckResult[],
  targetDir: string,
  rootDir: string = '.claude'
): Promise<CheckResult[]> =>
  lockProject(targetDir, 'doctor --fix', () => fixEach(checks, targetDir, rootDir));

async function fixEach(
  checks: CheckResult[],
  targetDir: string,
  rootDir: string
): Promise<CheckResult[]> {
  const fixedChecks: CheckResult[] = [];
  // Unknown preferences mean "do not" (#2127)
  const isAllowed = (await readConfigProblem(targetDir)) === null;

  for (const check of checks) {
    if (!isAutoFixable(check)) {
      fixedChecks.push(check);
      continue;
    }
    console.log(i18n.t('cli.doctor.fixing', { name: check.name }));
    // The registrations are checked again: a part of them can be left
    const left = check.name === 'Hooks' ? await fixHooks(targetDir, rootDir, isAllowed) : check;
    const isFixed =
      check.name === 'Hooks'
        ? left.status === 'pass'
        : await fixSingleIssue(check, targetDir, rootDir);
    fixedChecks.push(
      isFixed
        ? { ...check, fixed: true, message: i18n.t('cli.doctor.fixed', { name: check.name }) }
        : left
    );
  }

  return fixedChecks;
}

/**
 * Print check result with appropriate icon
 * @param check - Check result to print
 */
export function printCheck(check: CheckResult): void {
  const icons: Record<CheckStatus, string> = {
    pass: '[PASS]',
    warn: '[WARN]',
    fail: '[FAIL]',
  };

  // A fixed check passes now; its status still says what was found
  const icon = icons[check.fixed ? 'pass' : check.status];
  const fixedLabel = check.fixed ? ' (fixed)' : '';

  console.log(`  ${icon} ${check.name}: ${check.message}${fixedLabel}`);

  // Print details if available (e.g., list of links without a target)
  if (check.details && check.details.length > 0 && !check.fixed) {
    const shown = Math.max(5, check.shownDetails ?? 0);
    for (const detail of check.details.slice(0, shown)) {
      console.log(`         - ${detail}`);
    }
    if (check.details.length > shown) {
      console.log(`         ... and ${check.details.length - shown} more`);
    }
  }
}

/**
 * Read the current package version from package.json
 * @returns Semver string, or '0.0.0' on failure
 */
function readCurrentVersion(): string {
  try {
    const __filename = fileURLToPath(import.meta.url);
    const packageJsonPath = path.resolve(path.dirname(__filename), '../../package.json');
    const packageJson = parseJson(readFileSync(packageJsonPath, 'utf-8')) as { version: string };
    return packageJson.version;
  } catch {
    return '0.0.0';
  }
}

/**
 * Check for lockfile drift: compare recorded template hashes with current file hashes.
 * Returns 'skip' if no lockfile exists (not an omcustom project).
 * Returns 'warn' if any files were modified, added, or removed since install.
 * Returns 'pass' if all files match the recorded hashes.
 * @param targetDir - Target directory containing .omcustom.lock.json
 * @returns Check result indicating lockfile drift status, or null if no lockfile exists
 */
export async function checkLockfileDrift(targetDir: string): Promise<CheckResult | null> {
  const lockfile = await readLockfile(targetDir);

  if (!lockfile) {
    return null;
  }

  const modified: string[] = [];
  const removed: string[] = [];
  // Files that the user manages are no drift. A config that cannot be read names none
  const config = (await readConfigProblem(targetDir)) ? null : await loadConfig(targetDir);
  const tracked = Object.entries(lockfile.files).filter(
    ([path]) => config === null || !isCustomPath(path, config)
  );

  for (const [relativePath, entry] of tracked) {
    const absolutePath = path.join(targetDir, relativePath);
    try {
      const currentHash = await computeFileHash(absolutePath);
      if (currentHash !== entry.templateHash) {
        modified.push(relativePath);
      }
    } catch {
      // File no longer exists
      removed.push(relativePath);
    }
  }

  const driftedFiles = [...modified, ...removed];

  if (driftedFiles.length === 0) {
    return {
      name: 'Lockfile',
      status: 'pass',
      message: `Lockfile OK — no drift detected (${tracked.length} files tracked)`,
      fixable: false,
    };
  }

  const details: string[] = [
    ...modified.map((f) => `modified: ${f}`),
    ...removed.map((f) => `removed: ${f}`),
  ];

  return {
    name: 'Lockfile',
    status: 'warn',
    message: `Lockfile drift detected: ${driftedFiles.length} file(s) changed since install`,
    fixable: false,
    details,
  };
}

/** Skills that agents name and that are not installed; no check at all when there is none. */
export async function checkSkillReferences(targetDir: string): Promise<CheckResult | null> {
  const config = (await readConfigProblem(targetDir)) ? null : await loadConfig(targetDir);
  // As `update` itself; nothing is known of a list that cannot be read
  const manifest = await loadCustomizationManifest(targetDir).catch(() => null);
  const references = await findBrokenSkillReferences(targetDir, {
    coversSkills: false,
    isKept: (path) => config !== null && isPathPreserved(path, config, manifest),
  }).catch(() => []);
  if (references.length === 0) return null;
  return {
    name: 'Skill references',
    status: 'warn',
    message: skillsMissingHeader(references),
    fixable: false,
    details: references.map((reference) => describeSkillReference(reference, targetDir)),
  };
}

/** The line for what `omcustom update` does with one unit; null for one kept by preserve settings. */
function describeUnit(decision: Decision): string | null {
  const { path, kind, files } = decision.unit;
  const listed = (key: string, paths: readonly string[]): string =>
    `${i18n.t(`cli.update.${key}`, { count: String(paths.length) })} ${paths.join(', ')}`;
  if (decision.action === 'move') {
    return kind === 'rtk'
      ? listed('rtkWouldMove', files.length > 0 ? files.map((file) => file.path) : [path])
      : i18n.t('cli.doctor.checks.orphans.unmodified', { path });
  }
  if (decision.why === 'preserved') return null;
  if (decision.why === 'own') return listed('orphansOwn', decision.files ?? [path]);
  return i18n.t('cli.update.unitKept', { path, reason: decision.reason });
}

/**
 * Check for orphans: files that an older version shipped and the current package no longer ships
 * (#1935). Lockfile hash comparison cannot find them because the lockfile only records files the
 * current package ships. Each one is reported as `omcustom update` will treat it, by the same
 * decisions ({@link previewRetirement}). Files that no list names are never flagged.
 *
 * Returns null when the lockfile is damaged or not ours, and when a project without one has no such
 * file. Never throws: a list, config or customization manifest that cannot be loaded yields a
 * 'warn'. Never fixable: moving them belongs to `omcustom update`.
 * @param targetDir - Project directory
 * @param retiredPathsFile - Override for the retired paths file (defaults to the packaged one)
 * @returns Check result named 'Orphans', or null
 */
export async function checkOrphans(
  targetDir: string,
  retiredPathsFile?: string
): Promise<CheckResult | null> {
  const lockfile = await readLockfile(targetDir);
  if ((await ownershipOf(targetDir, lockfile)).kind === 'unknown') return null;

  const orphans = 'cli.doctor.checks.orphans';
  let decisions: Decision[];
  let checked: number;
  try {
    const retired = await loadRetiredTemplatePaths(retiredPathsFile);
    const deprecated = await loadDeprecatedFiles(() => undefined);
    checked = retired.length;
    const customizations = await loadDeletionCustomizations({ targetDir });
    if (customizations === UNREADABLE_MANIFEST) throw new Error(UNREADABLE_MANIFEST);
    const config = await loadConfig(targetDir);
    decisions = await previewRetirement(targetDir, config, { retired, deprecated });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const message = i18n.t(`${orphans}.loadFailed`, { reason });
    return { name: 'Orphans', status: 'warn', message, fixable: false };
  }
  if (lockfile === null && decisions.length === 0) return null;

  const details = decisions.flatMap((decision) => describeUnit(decision) ?? []);
  if (details.length > 0) {
    const message = i18n.t(`${orphans}.warn`, { count: details.length });
    return { name: 'Orphans', status: 'warn', message, fixable: false, details };
  }
  const pass = i18n.t(`${orphans}.pass`, { count: checked });
  const preserved = String(decisions.length);
  const message =
    decisions.length === 0
      ? pass
      : `${pass}; ${i18n.t('cli.update.orphansKeptByPreserveSettings', { count: preserved })}`;
  return { name: 'Orphans', status: 'pass', message, fixable: false };
}

/**
 * Check if the installed framework version (in .omcustomrc.json) is behind the CLI version
 * @param targetDir - Project directory containing .omcustomrc.json
 * @param currentVersion - The CLI's own version (latest)
 * @returns Check result indicating framework drift status, or null if no rc file found
 */
export async function checkFrameworkDrift(
  targetDir: string,
  currentVersion: string
): Promise<CheckResult | null> {
  const result = await checkFrameworkVersion(targetDir, currentVersion);
  if (!result) return null;

  if (result.isOutdated) {
    return {
      name: 'Framework',
      status: 'warn',
      message: i18n.t('cli.doctor.checks.framework.warn', {
        installed: result.installed,
        latest: result.latest,
        behind: String(result.versionsBehind),
      }),
      fixable: false,
    };
  }

  return {
    name: 'Framework',
    status: 'pass',
    message: i18n.t('cli.doctor.checks.framework.pass', { version: result.installed }),
    fixable: false,
  };
}

/**
 * Check if a newer version of oh-my-customcode is available
 * @param currentVersion - The currently installed version
 * @returns Check result indicating update status
 */
export function checkUpdateAvailable(currentVersion: string): CheckResult {
  const result = checkSelfUpdate({ currentVersion });

  if (!result.checked) {
    return {
      name: 'Update',
      status: 'warn',
      message: i18n.t('cli.doctor.updateCheckFailed', { reason: result.reason ?? 'unknown' }),
      fixable: false,
    };
  }

  if (result.updateAvailable && result.latestVersion !== null) {
    return {
      name: 'Update',
      status: 'warn',
      message: i18n.t('cli.doctor.updateAvailable', {
        current: currentVersion,
        latest: result.latestVersion,
      }),
      fixable: false,
      details: result.usedCache ? ['(checked from cache)'] : ['(checked from npm registry)'],
    };
  }

  return {
    name: 'Update',
    status: 'pass',
    message: i18n.t('cli.doctor.updateUpToDate', { version: currentVersion }),
    fixable: false,
  };
}

/** What stops other commands in this project: an interrupted init, or a run that holds the lock. */
export async function checkOtherRuns(targetDir: string): Promise<CheckResult[]> {
  const checks: CheckResult[] = [];
  try {
    await refuseInterruptedInit(targetDir);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    checks.push({ name: 'Init', status: 'fail', message, fixable: false });
  }
  const busy = await findBusyLock(targetDir);
  if (busy !== null) {
    // The files to delete follow the first line
    const [message = '', ...files] = lockErrorText(busy).split('\n');
    const details = files.map((file) => file.replace(/^ *- /, ''));
    checks.push({ name: 'Lock', status: 'warn', message, fixable: false, details });
  }
  return checks;
}

/**
 * Run all diagnostic checks and return the combined list
 */
async function runAllChecks(
  targetDir: string,
  layout: { entryFile: string; rootDir: string },
  packageVersion: string,
  includeUpdates: boolean
): Promise<CheckResult[]> {
  const baseChecks: CheckResult[] = await Promise.all([
    checkEntryDoc(targetDir, layout.entryFile),
    checkRules(targetDir, layout.rootDir),
    checkAgents(targetDir, layout.rootDir),
    checkSkills(targetDir, layout.rootDir),
    checkSymlinks(targetDir, layout.rootDir),
    checkIndexFiles(targetDir),
    checkGuides(targetDir),
    checkHooks(targetDir, layout.rootDir),
    checkContexts(targetDir, layout.rootDir),
    checkCustomComponents(targetDir, layout.rootDir),
    checkCodex(),
  ]);

  // Config check (only when the file exists but cannot be read)
  const configCheck = await checkConfig(targetDir);
  if (configCheck) baseChecks.unshift(configCheck);
  baseChecks.unshift(...(await checkOtherRuns(targetDir)));

  // Framework version drift check (always runs when .omcustomrc.json exists)
  const frameworkCheck = await checkFrameworkDrift(targetDir, packageVersion);
  const checksWithFramework = frameworkCheck ? [...baseChecks, frameworkCheck] : baseChecks;

  // Lockfile drift check (runs when .omcustom.lock.json exists)
  const lockfileCheck = await checkLockfileDrift(targetDir);
  const checksWithLockfile = lockfileCheck
    ? [...checksWithFramework, lockfileCheck]
    : checksWithFramework;

  // Orphan check (runs with the lockfile check: leftovers from retired templates, #1935)
  const orphansCheck = await checkOrphans(targetDir);
  const checksWithOrphans = orphansCheck
    ? [...checksWithLockfile, orphansCheck]
    : checksWithLockfile;

  const references = [
    await checkRetiredCalls(targetDir, layout.rootDir),
    await checkSkillReferences(targetDir),
  ];
  const allChecks = [...checksWithOrphans, ...references.filter((check) => check !== null)];

  // Optionally append update check
  return includeUpdates ? [...allChecks, checkUpdateAvailable(packageVersion)] : allChecks;
}

/**
 * Execute the doctor command
 * @param options - Doctor command options
 * @returns Result of the doctor operation
 */
export async function doctorCommand(options: DoctorOptions = {}): Promise<DoctorResult> {
  const targetDir = process.cwd();
  if (!options.fix) return runDoctor(targetDir, options);
  try {
    // Until the checks after the repair have ended
    return await lockProject(targetDir, 'doctor --fix', () => runDoctor(targetDir, options));
  } catch (err) {
    if (!isLockError(err)) throw err;
    console.error(err.message);
    return { success: false, checks: [], passCount: 0, warnCount: 0, failCount: 1, fixedCount: 0 };
  }
}

async function runDoctor(targetDir: string, options: DoctorOptions): Promise<DoctorResult> {
  console.log(i18n.t('cli.doctor.checking'));
  console.log('');

  const layout = getProviderLayout();
  const packageVersion = readCurrentVersion();

  // Run all checks
  const checksWithUpdate = await runAllChecks(
    targetDir,
    layout,
    packageVersion,
    options.updates ?? false
  );

  // Apply fixes if requested
  let checks: CheckResult[] = checksWithUpdate;
  if (options.fix) {
    const hasFixableIssues = checksWithUpdate.some(isAutoFixable);

    if (hasFixableIssues) {
      console.log(i18n.t('cli.doctor.applyingFixes'));
      console.log('');
      checks = await fixIssues(checksWithUpdate, targetDir, layout.rootDir);
      console.log('');
    }
  }

  // Print results
  for (const check of checks) {
    if (!options.quiet || check.status !== 'pass') {
      printCheck(check);
    }
  }

  // Calculate counts
  const passCount = checks.filter((c) => c.status === 'pass' || c.fixed).length;
  const warnCount = checks.filter((c) => c.status === 'warn' && !c.fixed).length;
  const failCount = checks.filter((c) => c.status === 'fail' && !c.fixed).length;
  const fixedCount = checks.filter((c) => c.fixed).length;

  // Print summary
  console.log('');

  if (failCount === 0) {
    console.log(i18n.t('cli.doctor.passed'));
  } else {
    console.log(i18n.t('cli.doctor.failed'));

    if (!options.fix) {
      const fixableCount = checks.filter((c) => c.status === 'fail' && c.fixable).length;
      if (fixableCount > 0) {
        console.log(i18n.t('cli.doctor.runWithFix', { count: fixableCount }));
      }
    }
  }

  console.log(
    i18n.t('cli.doctor.summary', {
      pass: passCount,
      warn: warnCount,
      fail: failCount,
      fixed: fixedCount,
    })
  );

  return {
    success: failCount === 0,
    checks,
    passCount,
    warnCount,
    failCount,
    fixedCount,
  };
}

export default doctorCommand;
