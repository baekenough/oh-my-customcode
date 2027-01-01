/**
 * Pre-flight checks for CLI tool versions
 * Checks if claude-code CLI tool needs upgrading via Homebrew
 */

import { isCiEnvironment } from '../utils/ci.js';
import { parseJson } from '../utils/parse.js';
import { askProgram } from '../utils/run-program.js';

/**
 * CLI tool information
 */
export interface CliTool {
  /** Tool name */
  name: string;
  /** Whether the tool is installed */
  installed: boolean;
  /** Current installed version */
  currentVersion: string | null;
  /** Latest available version */
  latestVersion: string | null;
  /** Whether an update is available */
  updateAvailable: boolean;
  /** Installation method detected */
  installMethod: 'homebrew' | 'npm' | 'unknown';
}

/**
 * Pre-flight check result
 */
export interface PreflightResult {
  /** Tool check results */
  tools: CliTool[];
  /** Whether any updates are available */
  hasUpdates: boolean;
  /** Warning messages */
  warnings: string[];
  /** Whether the check was skipped */
  skipped: boolean;
  /** Reason for skipping */
  skipReason?: string;
}

/**
 * Pre-flight check options
 */
export interface PreflightOptions {
  /** Skip version check */
  skip?: boolean;
  /** Specific tools to check (default: all) */
  tools?: string[];
  /** Timeout in milliseconds of all steps together (default: 5000) */
  timeout?: number;
  /**
   * Override the internal tool collection function (for testing only).
   * When provided, this function is called instead of collectToolResults.
   * Supports both synchronous and asynchronous collectors.
   * @internal
   */
  _collectFn?: (toolNames: string[]) => PreflightResult | Promise<PreflightResult>;
}

/**
 * Homebrew info output structure (simplified)
 */
interface BrewInfo {
  casks?: Array<{
    token: string;
    version: string;
    installed?: string | null;
  }>;
  formulae?: Array<{
    name: string;
    versions: {
      stable: string;
    };
    installed?: Array<{
      version: string;
    }>;
  }>;
}

/**
 * Homebrew outdated output structure
 */
interface BrewOutdated {
  casks?: Array<{
    name: string;
    installed_versions: string[];
    current_version: string;
  }>;
  formulae?: Array<{
    name: string;
    installed_versions: string[];
    current_version: string;
  }>;
}

/**
 * Check if running in CI environment
 */
export function isCI(): boolean {
  return isCiEnvironment() || process.env.OMCUSTOM_SKIP_PREFLIGHT === 'true';
}

/** The most that all steps of a check may take together, and one of them alone. */
const DEFAULT_TIMEOUT_MS = 5000;
const STEP_TIMEOUT_MS = 3000;

/** Runs one step of a check and returns its output; throws when it fails or there is no time left. */
type RunStep = (command: string, args: string[]) => string;

/**
 * Steps that share the time until `deadline` (of `performance.now()`). They block this process, so
 * no timer can end them: each one gets what is left, see {@link askProgram}.
 */
function stepsUntil(deadline: number): RunStep {
  return (command, args) => {
    // Whole milliseconds, and never 0, which means no limit
    const left = Math.ceil(deadline - performance.now());
    if (left <= 0) throw new Error('no time left for the version check');
    return askProgram(command, args, Math.min(left, STEP_TIMEOUT_MS));
  };
}

/**
 * Check if Homebrew is available
 */
function hasHomebrew(run: RunStep): boolean {
  try {
    run('which', ['brew']);
    return true;
  } catch {
    return false;
  }
}

/**
 * Get tool information from Homebrew
 */
function getToolInfoFromBrew(toolName: string, run: RunStep): CliTool {
  const tool: CliTool = {
    name: toolName,
    installed: false,
    currentVersion: null,
    latestVersion: null,
    updateAvailable: false,
    installMethod: 'homebrew',
  };

  try {
    // Check brew info for installed version and latest version
    const infoOutput = run('brew', ['info', '--json=v2', toolName]);

    const info = parseJson(infoOutput, 'the output of brew info') as BrewInfo;

    // Check casks first (claude-code is typically installed as a cask)
    if (info.casks && info.casks.length > 0) {
      const cask = info.casks[0];
      tool.latestVersion = cask.version;
      tool.currentVersion = cask.installed || null;
      tool.installed = cask.installed !== null;
    }

    // Fallback to formulae if not found in casks
    if (!tool.installed && info.formulae && info.formulae.length > 0) {
      const formula = info.formulae[0];
      tool.latestVersion = formula.versions.stable;
      if (formula.installed && formula.installed.length > 0) {
        tool.currentVersion = formula.installed[0].version;
        tool.installed = true;
      }
    }

    // Check if update is available
    if (tool.installed && tool.currentVersion && tool.latestVersion) {
      tool.updateAvailable = tool.currentVersion !== tool.latestVersion;
    }
  } catch {
    // If brew info fails, tool might not be available via Homebrew
    // Try other methods
  }

  return tool;
}

/** Executable name on PATH for a Homebrew tool name (the `claude-code` cask installs `claude`). */
function binaryNameFor(toolName: string): string {
  return toolName === 'claude-code' ? 'claude' : toolName;
}

/**
 * Get tool information from the executable on PATH.
 *
 * Never uses `npx`: off a TTY it assumes yes and would download and run an unrelated npm package
 * named after the tool (`claude-code` is not Anthropic's package).
 */
function getToolInfoFromNpm(toolName: string, run: RunStep): CliTool {
  const tool: CliTool = {
    name: toolName,
    installed: false,
    currentVersion: null,
    latestVersion: null,
    updateAvailable: false,
    installMethod: 'npm',
  };

  try {
    const versionOutput = run(binaryNameFor(toolName), ['--version']);

    // e.g. "2.1.296 (Claude Code)" -> "2.1.296"
    const trimmed = versionOutput.trim();
    const version = trimmed.match(/\d+\.\d+\.\d+\S*/)?.[0] ?? trimmed;
    if (version) {
      tool.installed = true;
      tool.currentVersion = version;
    }
  } catch {
    // Executable not found or not runnable
  }

  return tool;
}

/**
 * Get tool information (tries multiple methods)
 */
function getToolInfo(toolName: string, run: RunStep): CliTool {
  // Try Homebrew first
  if (hasHomebrew(run)) {
    const brewTool = getToolInfoFromBrew(toolName, run);
    if (brewTool.installed) {
      return brewTool;
    }
  }

  // Fallback to npm
  const npmTool = getToolInfoFromNpm(toolName, run);
  if (npmTool.installed) {
    return npmTool;
  }

  // Tool not found
  return {
    name: toolName,
    installed: false,
    currentVersion: null,
    latestVersion: null,
    updateAvailable: false,
    installMethod: 'unknown',
  };
}

/**
 * Check for outdated tools via Homebrew
 */
function checkOutdated(tools: CliTool[], run: RunStep): void {
  if (!hasHomebrew(run)) return;

  try {
    const toolNames = tools.map((t) => t.name);
    const outdatedOutput = run('brew', ['outdated', '--json=v2', ...toolNames]);

    const outdated = parseJson(outdatedOutput, 'the output of brew outdated') as BrewOutdated;

    // Update tools with outdated information
    const outdatedCasks = outdated.casks || [];
    const outdatedFormulae = outdated.formulae || [];

    for (const tool of tools) {
      const outdatedCask = outdatedCasks.find((c) => c.name === tool.name);
      const outdatedFormula = outdatedFormulae.find((f) => f.name === tool.name);

      if (outdatedCask) {
        tool.latestVersion = outdatedCask.current_version;
        tool.updateAvailable = true;
      } else if (outdatedFormula) {
        tool.latestVersion = outdatedFormula.current_version;
        tool.updateAvailable = true;
      }
    }
  } catch {
    // Ignore errors (tools might not be outdated, or brew outdated failed)
  }
}

/**
 * Perform the actual tool collection and outdated check. A step that is out of time counts as
 * failed: the result holds what the steps before it found.
 */
function collectToolResults(toolNames: string[], run: RunStep): PreflightResult {
  const tools: CliTool[] = [];

  for (const toolName of toolNames) {
    const tool = getToolInfo(toolName, run);
    tools.push(tool);
  }

  checkOutdated(tools, run);

  const hasUpdates = tools.some((t) => t.updateAvailable);
  return {
    tools,
    hasUpdates,
    warnings: [],
    skipped: false,
  };
}

const TIMED_OUT: PreflightResult = {
  tools: [],
  hasUpdates: false,
  warnings: ['Version check timed out'],
  skipped: true,
  skipReason: 'Timeout',
};

/**
 * Run pre-flight check
 */
export async function runPreflightCheck(options: PreflightOptions = {}): Promise<PreflightResult> {
  const {
    skip = false,
    tools: toolNames = ['claude-code'],
    timeout = DEFAULT_TIMEOUT_MS,
  } = options;
  const deadline = performance.now() + timeout;
  const run = stepsUntil(deadline);
  const { _collectFn = (names: string[]) => collectToolResults(names, run) } = options;

  // Check if should skip
  if (skip) {
    return {
      tools: [],
      hasUpdates: false,
      warnings: [],
      skipped: true,
      skipReason: 'Skipped by --skip-version-check flag',
    };
  }

  if (isCI()) {
    return {
      tools: [],
      hasUpdates: false,
      warnings: [],
      skipped: true,
      skipReason: 'CI environment detected',
    };
  }

  // Check if Homebrew is available
  if (!hasHomebrew(run)) {
    if (performance.now() >= deadline) return TIMED_OUT;
    return {
      tools: [],
      hasUpdates: false,
      warnings: ['Homebrew not found, skipping version check'],
      skipped: true,
      skipReason: 'Homebrew not available',
    };
  }

  // Build a timeout promise, for a collector that waits; the steps above keep the deadline
  // themselves. The timer would keep the process alive after the check
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise: Promise<PreflightResult> = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve(TIMED_OUT);
    }, deadline - performance.now());
  });

  // Build the collection promise
  const collectPromise: Promise<PreflightResult> = (async () => {
    const result = await _collectFn(toolNames);
    return result;
  })().catch((error: unknown) => {
    // Handle errors that escape the collect function
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    return {
      tools: [] as CliTool[],
      hasUpdates: false,
      warnings: [`Pre-flight check failed: ${errorMessage}`],
      skipped: true,
      skipReason: 'Error during check',
    };
  });

  // Race: whichever resolves first wins
  return Promise.race([collectPromise, timeoutPromise]).finally(() => clearTimeout(timer));
}

/**
 * Format pre-flight warnings for display
 */
export function formatPreflightWarnings(result: PreflightResult): string {
  if (!result.hasUpdates) {
    return '';
  }

  const lines: string[] = [];
  const updatesAvailable = result.tools.filter((t) => t.updateAvailable);

  if (updatesAvailable.length === 1) {
    const tool = updatesAvailable[0];
    lines.push(
      `⚠ ${tool.name} ${tool.latestVersion} is available (current: ${tool.currentVersion})`
    );
    lines.push(`  Run: brew upgrade ${tool.name}`);
  } else if (updatesAvailable.length > 1) {
    lines.push('Run the following to upgrade:');
    for (const tool of updatesAvailable) {
      lines.push(
        `  brew upgrade ${tool.name}  # ${tool.latestVersion} available (current: ${tool.currentVersion})`
      );
    }
  }

  lines.push('  Use --skip-version-check to skip this check');

  return lines.join('\n');
}
