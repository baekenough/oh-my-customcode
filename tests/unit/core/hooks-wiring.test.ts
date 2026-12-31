/**
 * Hook wiring regression tests (#1767).
 *
 * Defect: hook commands in hooks.json / settings.json referenced `.claude/hooks/...`
 * relative to the session cwd. When a leaked `cd` moved the session cwd off the repo root,
 * every hook failed with exit 127 (non-blocking), so all guards silently failed open.
 *
 * Contract under test:
 *   1. settings.json `hooks` stays in sync with the converter output of hooks.json.
 *   2. No hook command references `.claude/hooks/` cwd-relatively; each is anchored with
 *      `${CLAUDE_PROJECT_DIR:-.}`.
 *   3. Mid-session scripts (PreToolUse/PostToolUse) locate the repo root themselves and do
 *      not depend on cwd.
 *
 * Nothing here writes to tracked files (the converter runs against temp copies).
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mergeHooksIntoSettings } from '../../../src/core/hooks-settings.js';
import { envWithoutGit } from '../../helpers/git-env.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');

// #2048: every script run here gets OMCUSTOM_STATE_DIR = this sandbox (inheritedEnvWithoutGit), so
// session-fixes / env-status state never reaches the real per-user state directory.
const STATE_DIR = mkdtempSync(join(tmpdir(), 'omcc-hooks-wiring-state-'));

// runScript/runIsolatedScript await synchronous children before this file teardown.
afterAll(() => {
  rmSync(STATE_DIR, { recursive: true, force: true });
});

// biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell expansion matched verbatim, not a JS template
const ANCHOR = '${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/';

interface WiringPair {
  label: string;
  hooksJson: string;
  settingsJson: string;
}

const PAIRS: WiringPair[] = [
  {
    label: 'root',
    hooksJson: join(REPO_ROOT, '.claude/hooks/hooks.json'),
    settingsJson: join(REPO_ROOT, '.claude/settings.json'),
  },
  {
    label: 'templates',
    hooksJson: join(REPO_ROOT, 'templates/.claude/hooks/hooks.json'),
    settingsJson: join(REPO_ROOT, 'templates/.claude/settings.json'),
  },
];

// -------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------

/** True when a command references `.claude/hooks/` relative to cwd (not anchored/absolute). */
export function hasCwdRelativeHookRef(command: string): boolean {
  return /(^|[\s"'`(;&|])(\.\/)?\.claude\/hooks\//.test(command);
}

/** True when a command references `.claude/hooks/` at all. */
function referencesHooksDir(command: string): boolean {
  return command.includes('.claude/hooks/');
}

/** Recursively collect every string-valued `command` field. */
function collectCommands(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) {
      collectCommands(item, out);
    }
  } else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === 'command' && typeof value === 'string') {
        out.push(value);
      } else {
        collectCommands(value, out);
      }
    }
  }
  return out;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf-8'));
}

/** Commands that reference `.claude/hooks/` without the CLAUDE_PROJECT_DIR anchor. */
function findUnanchoredHookCommands(commands: string[]): string[] {
  return commands.filter(
    (cmd) => referencesHooksDir(cmd) && (hasCwdRelativeHookRef(cmd) || !cmd.includes(ANCHOR))
  );
}

function assertNoOffenders(label: string, source: string, commands: string[]): void {
  const offenders = findUnanchoredHookCommands(commands);
  if (offenders.length > 0) {
    throw new Error(
      `${label}: ${offenders.length} cwd-relative hook command(s) in ${source} ` +
        `(of ${commands.length} total); expected anchor "${ANCHOR}". ` +
        `First offenders: ${JSON.stringify(offenders.slice(0, 3))}`
    );
  }
}

interface SpawnOutcome {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

/**
 * Copy of process.env without any GIT_-prefixed variable (#1983). Hook scripts call git (for
 * example `git rev-parse --show-toplevel`), so an inherited GIT_DIR or GIT_INDEX_FILE from a
 * parent git context would redirect them to another repository. The strip itself is the shared
 * helper tests/helpers/git-env.ts (`envWithoutGit()`).
 * OMCUSTOM_STATE_DIR is set to this file's sandbox (#2048).
 * OMCUSTOM_CLAUDEMD_* is dropped too: an inherited size limit would silence the body.
 */
function inheritedEnvWithoutGit(): NodeJS.ProcessEnv {
  const env = envWithoutGit({ dropPrefixes: ['OMCUSTOM_CLAUDEMD_'] });
  env.OMCUSTOM_STATE_DIR = STATE_DIR;
  return env;
}

/** Run a script by absolute path with a given cwd/env, bounded by a timeout. */
function runScript(
  scriptPath: string,
  stdinJson: unknown,
  cwd: string,
  projectDir: string | null,
  extraEnv: Record<string, string> = {}
): SpawnOutcome {
  const env: Record<string, string | undefined> = { ...inheritedEnvWithoutGit(), ...extraEnv };
  // Explicitly drop any CLAUDE_PROJECT_DIR inherited from CC / the developer shell.
  delete env.CLAUDE_PROJECT_DIR;
  if (projectDir !== null) {
    env.CLAUDE_PROJECT_DIR = projectDir;
  }
  const result = Bun.spawnSync({
    cmd: ['bash', scriptPath],
    cwd,
    env,
    stdin: new TextEncoder().encode(JSON.stringify(stdinJson)),
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 15_000,
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

// -------------------------------------------------------------------
// Case 1: drift guard (settings.json hooks == converter(hooks.json))
// -------------------------------------------------------------------

describe('hooks wiring: settings.json hooks block matches converter output', () => {
  let scratch = '';

  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'omcustom-hooks-wiring-'));
  });

  afterAll(() => {
    if (scratch) {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  for (const pair of PAIRS) {
    it(`${pair.label}: tracked settings.json hooks deep-equals converter output (run: bun run build)`, async () => {
      const copy = join(scratch, `${pair.label}-settings.json`);
      copyFileSync(pair.settingsJson, copy);

      const { warnings } = await mergeHooksIntoSettings(copy, pair.hooksJson);
      expect(warnings).toEqual([]);

      const tracked = readJson(pair.settingsJson) as { hooks?: unknown };
      const regenerated = readJson(copy) as { hooks?: unknown };
      expect(tracked.hooks).toEqual(regenerated.hooks);
    });
  }
});

// -------------------------------------------------------------------
// Case 2: no cwd-relative hook commands
// -------------------------------------------------------------------

describe('hooks wiring: what compaction does not start (v2.0.51)', () => {
  it.each(PAIRS)('$label: three checks leave out compact, one of them runs for a fork', ({
    settingsJson,
  }) => {
    const { hooks } = readJson(settingsJson) as {
      hooks: { SessionStart: Array<{ matcher: string; hooks: Array<{ command: string }> }> };
    };
    const matchers = Object.fromEntries(
      hooks.SessionStart.flatMap((group) =>
        group.hooks.map(({ command }) => [/([\w-]+)\.sh"( .*)?$/.exec(command)?.[1], group.matcher])
      )
    );
    expect(matchers).toEqual({
      'omcustom-auto-update': 'startup|resume|clear',
      'session-env-check': 'startup|resume|clear|fork',
      'session-autofix': 'startup|resume|clear',
      'plugin-cache-check': '*', // decides by the source itself
      'claude-md-reinject': 'compact',
      'context-pack-injector': 'compact',
    });
  });
});

describe('hooks wiring: cwd-relative detection predicate', () => {
  it.each([
    'bash .claude/hooks/scripts/x.sh',
    'bash ./.claude/hooks/scripts/x.sh',
    '.claude/hooks/scripts/omcustom-auto-update.sh',
  ])('flags cwd-relative command: %s', (command) => {
    expect(hasCwdRelativeHookRef(command)).toBe(true);
  });

  it.each([
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell expansion matched verbatim, not a JS template
    'bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/scripts/x.sh"',
    'echo hello && true',
  ])('does not flag: %s', (command) => {
    expect(hasCwdRelativeHookRef(command)).toBe(false);
  });
});

describe('hooks wiring: no cwd-relative hook commands (#1767)', () => {
  for (const pair of PAIRS) {
    it(`${pair.label} hooks.json: every .claude/hooks command is CLAUDE_PROJECT_DIR-anchored`, () => {
      assertNoOffenders(pair.label, 'hooks.json', collectCommands(readJson(pair.hooksJson)));
    });

    it(`${pair.label} settings.json: every .claude/hooks command is CLAUDE_PROJECT_DIR-anchored`, () => {
      assertNoOffenders(pair.label, 'settings.json', collectCommands(readJson(pair.settingsJson)));
    });
  }
});

// -------------------------------------------------------------------
// Case 3: script-internal paths must not depend on cwd
// -------------------------------------------------------------------

const SCHEMA_VALIDATOR = join(REPO_ROOT, '.claude/hooks/scripts/schema-validator.sh');
const SUBDIR_CWD = join(REPO_ROOT, 'src');

// Input the validator's Bash branch warns about ONLY when the schema file was located.
const DANGEROUS_BASH_INPUT = {
  tool_name: 'Bash',
  tool_input: { command: 'sudo rm -rf /etc' },
};

// #1885: schema-validator.sh delivers its advisory as one stdout line of PreToolUse
// additionalContext JSON (stderr stays empty), so "schema file found" is observed there.
function schemaAdvisoryContext(r: SpawnOutcome): string {
  expect(r.stderr).toBe('');
  expect(r.stdout.trimEnd().split('\n')).toHaveLength(1);
  const parsed = JSON.parse(r.stdout.trim()) as {
    hookSpecificOutput: { hookEventName: string; additionalContext: string };
  };
  expect(parsed.hookSpecificOutput.hookEventName).toBe('PreToolUse');
  return parsed.hookSpecificOutput.additionalContext;
}

describe('hooks wiring: mid-session scripts locate the repo root themselves (#1767)', () => {
  it('fixture sanity: subdirectory cwd and schema file exist', () => {
    expect(existsSync(SUBDIR_CWD)).toBe(true);
    expect(existsSync(join(REPO_ROOT, '.claude/schemas/tool-inputs.json'))).toBe(true);
  });

  describe('schema-validator.sh (observable: additionalContext containing [Schema] = schema file found)', () => {
    it('control: repo-root cwd, no CLAUDE_PROJECT_DIR -> advisory emitted', () => {
      const r = runScript(SCHEMA_VALIDATOR, DANGEROUS_BASH_INPUT, REPO_ROOT, null);
      expect(r.exitCode).toBe(0);
      expect(schemaAdvisoryContext(r)).toContain('[Schema]');
    });

    it('subdirectory cwd, CLAUDE_PROJECT_DIR deleted -> still validates', () => {
      const r = runScript(SCHEMA_VALIDATOR, DANGEROUS_BASH_INPUT, SUBDIR_CWD, null);
      expect(r.exitCode).toBe(0);
      expect(schemaAdvisoryContext(r)).toContain('[Schema]');
    });

    it('subdirectory cwd, CLAUDE_PROJECT_DIR=<repo root> -> validates', () => {
      const r = runScript(SCHEMA_VALIDATOR, DANGEROUS_BASH_INPUT, SUBDIR_CWD, REPO_ROOT);
      expect(r.exitCode).toBe(0);
      expect(schemaAdvisoryContext(r)).toContain('[Schema]');
    });

    // Negative control (#1885): when the schema file is NOT found the script stays silent,
    // so a [Schema] additionalContext really does mean "schema file found".
    it('CLAUDE_PROJECT_DIR without a schema file -> silent (empty stdout and stderr)', () => {
      const r = runScript(SCHEMA_VALIDATOR, DANGEROUS_BASH_INPUT, SUBDIR_CWD, tmpdir());
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toBe('');
      expect(r.stderr).toBe('');
    });
  });
});

// -------------------------------------------------------------------
// Case 4 (C-T1, #1770): SessionStart scripts resolve the project root from CLAUDE_PROJECT_DIR
// -------------------------------------------------------------------

describe('hooks wiring: SessionStart scripts honor CLAUDE_PROJECT_DIR from a subdirectory cwd (#1770)', () => {
  const CLAUDE_MD_REINJECT = join(REPO_ROOT, '.claude/hooks/scripts/claude-md-reinject.sh');

  const REINJECT_MARKER = 'FIXTURE-ROOT-CLAUDE-MD-MARKER-1770';
  const CWD_ONLY_MARKER = 'CWD-ONLY-CLAUDE-MD-MARKER-1770';
  const hasJq = Bun.which('jq') !== null;

  let fixtureRoot = '';
  let fixtureSub = '';
  let plainCwd = ''; // non-git tmp dir with its own files (fallback-to-cwd negative cases)
  let plainEmptyCwd = ''; // non-git tmp dir with no project files at all

  beforeAll(() => {
    fixtureRoot = mkdtempSync(join(tmpdir(), 'omcustom-hooks-c-t1-root-'));
    fixtureSub = join(fixtureRoot, 'packages', 'deep');
    mkdirSync(fixtureSub, { recursive: true });

    // reinject fixture
    writeFileSync(join(fixtureRoot, 'CLAUDE.md'), `# Fixture\n\n${REINJECT_MARKER}\n`);

    // negative-case cwd with its own (different) files; tmpdir is not inside a git repo
    plainCwd = mkdtempSync(join(tmpdir(), 'omcustom-hooks-c-t1-plain-'));
    writeFileSync(join(plainCwd, 'CLAUDE.md'), `# Plain\n\n${CWD_ONLY_MARKER}\n`);
    plainEmptyCwd = mkdtempSync(join(tmpdir(), 'omcustom-hooks-c-t1-empty-'));
  });

  afterAll(() => {
    for (const dir of [fixtureRoot, plainCwd, plainEmptyCwd]) {
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  function additionalContext(stdout: string): string {
    const parsed = JSON.parse(stdout) as {
      hookSpecificOutput?: { additionalContext?: string };
    };
    return parsed.hookSpecificOutput?.additionalContext ?? '';
  }

  describe('claude-md-reinject.sh (observable: additionalContext carries fixture CLAUDE.md)', () => {
    const OPT_IN = { OMCUSTOM_CLAUDEMD_REINJECT: '1' }; // the body is opt-in (#2133)

    it.skipIf(!hasJq)('control: fixture-root cwd, var unset -> fixture content', () => {
      // fixtureRoot is not a git repo, so the fallback resolves to pwd == fixtureRoot
      const r = runScript(CLAUDE_MD_REINJECT, { source: 'compact' }, fixtureRoot, null, OPT_IN);
      expect(r.exitCode).toBe(0);
      expect(additionalContext(r.stdout)).toContain(REINJECT_MARKER);
    });

    it.skipIf(!hasJq)(
      'subdirectory cwd, CLAUDE_PROJECT_DIR=<fixture root> -> fixture content',
      () => {
        const r = runScript(
          CLAUDE_MD_REINJECT,
          { source: 'compact' },
          fixtureSub,
          fixtureRoot,
          OPT_IN
        );
        expect(r.exitCode).toBe(0);
        expect(additionalContext(r.stdout)).toContain(REINJECT_MARKER);
      }
    );

    it.skipIf(!hasJq)('negative: var unset, non-git cwd -> falls back to cwd CLAUDE.md', () => {
      const r = runScript(CLAUDE_MD_REINJECT, { source: 'compact' }, plainCwd, null, OPT_IN);
      expect(r.exitCode).toBe(0);
      const ctx = additionalContext(r.stdout);
      expect(ctx).toContain(CWD_ONLY_MARKER);
      expect(ctx).not.toContain(REINJECT_MARKER);
      expect(r.stderr).not.toContain('No such file');
    });

    it.skipIf(!hasJq)('negative: var unset, non-git cwd without CLAUDE.md -> silent', () => {
      const r = runScript(CLAUDE_MD_REINJECT, { source: 'compact' }, plainEmptyCwd, null, OPT_IN);
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toBe('');
      expect(r.stderr).not.toContain('No such file');
    });
  });
});

// -------------------------------------------------------------------
// Case 5 (C-T2, #1770): session-autofix / omcustom-auto-update anchor to ROOT;
// session-env-check reads nothing of the project since v2.0.51
// -------------------------------------------------------------------

describe('hooks wiring: session-autofix / session-env-check / omcustom-auto-update honor CLAUDE_PROJECT_DIR (#1770 C-T2)', () => {
  const SESSION_AUTOFIX = join(REPO_ROOT, '.claude/hooks/scripts/session-autofix.sh');
  const SESSION_ENV_CHECK = join(REPO_ROOT, '.claude/hooks/scripts/session-env-check.sh');
  const OMCUSTOM_AUTO_UPDATE = join(REPO_ROOT, '.claude/hooks/scripts/omcustom-auto-update.sh');
  const TEMPLATE_AUTO_UPDATE = join(
    REPO_ROOT,
    'templates/.claude/hooks/scripts/omcustom-auto-update.sh'
  );

  const ROOT_LINE =
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell text matched verbatim, not a JS template
    'ROOT="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"';
  const GUARDED_CD = '{ [ -d "$ROOT" ] && cd "$ROOT"; } 2>/dev/null || true';

  let fixtureRoot = '';
  let fixtureSub = '';
  let fixtureHome = '';
  let plainCwd = ''; // non-git tmp dir with its own files (fallback-to-cwd negative cases)
  let lockedDir = ''; // mode-000 dir used as CLAUDE_PROJECT_DIR (guarded-cd case)
  let missingDir = ''; // path that does not exist

  const SESSION_START = { hook_event_name: 'SessionStart', source: 'startup' };

  /**
   * Like runScript, but in a session of its own, as Claude Code starts hooks: without a terminal to
   * ask on.
   */
  function runIsolated(
    scriptPath: string,
    cwd: string,
    projectDir: string | null,
    extraEnv: Record<string, string> = {}
  ): SpawnOutcome {
    const env: Record<string, string | undefined> = { ...inheritedEnvWithoutGit(), ...extraEnv };
    delete env.CLAUDE_PROJECT_DIR;
    if (projectDir !== null) {
      env.CLAUDE_PROJECT_DIR = projectDir;
    }
    const result = Bun.spawnSync({
      cmd: ['bash', scriptPath],
      cwd,
      env,
      stdin: new TextEncoder().encode(JSON.stringify(SESSION_START)),
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 15_000,
      detached: true,
    });
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.toString(),
      stderr: result.stderr.toString(),
    };
  }

  /** Isolated HOME, and stubs in front of the programs that would leave the sandbox. */
  const sandbox = (): Record<string, string> => ({
    HOME: fixtureHome,
    PATH: `${join(fixtureHome, 'bin')}:${process.env.PATH}`,
  });

  function writeAgent(root: string, name: string, skills: string[]): void {
    mkdirSync(join(root, '.claude', 'agents'), { recursive: true });
    writeFileSync(
      join(root, '.claude', 'agents', `${name}.md`),
      `---\nname: ${name}\nskills: [${skills.join(', ')}]\n---\n\nbody\n`
    );
  }

  beforeAll(() => {
    fixtureRoot = mkdtempSync(join(tmpdir(), 'omcustom-hooks-c-t2-root-'));
    fixtureSub = join(fixtureRoot, 'packages', 'deep');
    mkdirSync(fixtureSub, { recursive: true });
    fixtureHome = mkdtempSync(join(tmpdir(), 'omcustom-hooks-c-t2-home-'));
    plainCwd = mkdtempSync(join(tmpdir(), 'omcustom-hooks-c-t2-plain-'));
    lockedDir = mkdtempSync(join(tmpdir(), 'omcustom-hooks-c-t2-locked-'));
    missingDir = join(fixtureRoot, 'does-not-exist');

    // autofix fixture: one broken skill reference at the fixture root, two in the plain cwd
    writeAgent(fixtureRoot, 'a', ['ghost-skill']);
    writeAgent(plainCwd, 'b', ['ghost-one', 'ghost-two']);

    // auto-update fixture: installed 0.0.1 at the fixture root, 1.0.0 in the plain cwd; the cache in
    // the isolated HOME (written by updateNotice) says latest is 9.9.9
    writeFileSync(join(fixtureRoot, '.omcustomrc.json'), '{"version": "0.0.1"}\n');
    writeFileSync(join(plainCwd, '.omcustomrc.json'), '{"version": "1.0.0"}\n');
    mkdirSync(join(fixtureHome, 'bin'));
    for (const [name, body] of [
      ['npm', 'exit 1'],
      ['claude', 'echo "3.0.0 (Claude Code)"'],
    ] as const) {
      writeFileSync(join(fixtureHome, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    }

    chmodSync(lockedDir, 0o000);
  });

  afterAll(() => {
    // restore permissions before cleanup
    if (lockedDir) {
      chmodSync(lockedDir, 0o700);
    }
    for (const dir of [fixtureRoot, fixtureHome, plainCwd, lockedDir]) {
      if (dir) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  describe('session-autofix.sh (observable: broken-refs count + log location)', () => {
    it('control: fixture-root cwd, var unset -> fixture agent reported', () => {
      const r = runIsolated(SESSION_AUTOFIX, fixtureRoot, null);
      expect(r.exitCode).toBe(0);
      expect(r.stderr).toContain('1 broken skill reference');
    });

    it('subdirectory cwd, CLAUDE_PROJECT_DIR=<fixture root> -> fixture agent, log under ROOT', () => {
      const r = runIsolated(SESSION_AUTOFIX, fixtureSub, fixtureRoot);
      expect(r.exitCode).toBe(0);
      expect(r.stderr).toContain('1 broken skill reference');
      expect(existsSync(join(fixtureRoot, '.claude', 'outputs', 'session-fixes'))).toBe(true);
      expect(existsSync(join(fixtureSub, '.claude'))).toBe(false);
    });

    it('negative: var unset, non-git cwd -> falls back to cwd agents, no cd error', () => {
      const r = runIsolated(SESSION_AUTOFIX, plainCwd, null);
      expect(r.exitCode).toBe(0);
      expect(r.stderr).toContain('2 broken skill reference');
      expect(r.stderr).not.toContain('1 broken skill reference');
      expect(r.stderr).not.toContain('No such file');
    });

    it('guard: CLAUDE_PROJECT_DIR points at a missing dir -> exit 0, cwd fallback', () => {
      const r = runIsolated(SESSION_AUTOFIX, plainCwd, missingDir);
      expect(r.exitCode).toBe(0);
      expect(r.stderr).toContain('2 broken skill reference');
      expect(r.stderr).not.toContain('No such file');
    });

    it('guard: CLAUDE_PROJECT_DIR points at a mode-000 dir -> exit 0, no cd error leaked', () => {
      const r = runIsolated(SESSION_AUTOFIX, plainCwd, lockedDir);
      expect(r.exitCode).toBe(0);
      expect(r.stderr).not.toContain('Permission denied');
    });
  });

  // It no longer reads the project (the update check is omcustom-auto-update.sh's), so no folder may
  // change what it does, a broken one included.
  describe('session-env-check.sh (observable: the state file, and silence)', () => {
    it.each([
      ['fixture-root cwd, var unset', () => [fixtureRoot, null]],
      ['subdirectory cwd, CLAUDE_PROJECT_DIR=<fixture root>', () => [fixtureSub, fixtureRoot]],
      ['CLAUDE_PROJECT_DIR points at a missing dir', () => [plainCwd, missingDir]],
      ['CLAUDE_PROJECT_DIR points at a mode-000 dir', () => [plainCwd, lockedDir]],
    ] as Array<[string, () => [string, string | null]]>)('%s', (_label, where) => {
      const statusFile = join(STATE_DIR, `.claude-env-status-${process.pid}`);
      rmSync(statusFile, { force: true });
      expect(runIsolated(SESSION_ENV_CHECK, ...where(), sandbox())).toEqual({
        exitCode: 0,
        stdout: '',
        stderr: '',
      });
      expect(readFileSync(statusFile, 'utf-8')).toMatch(/^agent_teams=[a-z-]+\n$/);
    });
  });

  describe('omcustom-auto-update.sh (observable: the notice names the version installed in ROOT)', () => {
    /** The notice for the person; '' when the hook is silent. The latest version is always 9.9.9. */
    function updateNotice(cwd: string, projectDir: string | null): string {
      const cacheDir = join(fixtureHome, '.oh-my-customcode');
      rmSync(cacheDir, { recursive: true, force: true }); // also what it remembers having told
      mkdirSync(cacheDir);
      const cache = { version: '9.9.9', timestamp: Math.floor(Date.now() / 1000) };
      writeFileSync(join(cacheDir, 'self-update-cache.json'), JSON.stringify(cache));
      const env = { ...sandbox(), OMCUSTOM_SKIP_AUTO_UPDATE: '', CLAUDE_CODE_ENTRYPOINT: 'cli' };
      const r = runIsolated(OMCUSTOM_AUTO_UPDATE, cwd, projectDir, env);
      expect({ exitCode: r.exitCode, stderr: r.stderr }).toEqual({ exitCode: 0, stderr: '' });
      if (r.stdout === '') return '';
      return (JSON.parse(r.stdout) as { systemMessage: string }).systemMessage;
    }

    it.each([
      ['control: fixture-root cwd, var unset', () => [fixtureRoot, null], '0.0.1'],
      ['subdirectory cwd, var=<fixture root>', () => [fixtureSub, fixtureRoot], '0.0.1'],
      ['negative: var unset, non-git cwd -> cwd', () => [plainCwd, null], '1.0.0'],
      ['guard: var names a missing dir -> cwd', () => [plainCwd, missingDir], '1.0.0'],
    ] as Array<
      [string, () => [string, string | null], string]
    >)('%s', (_label, where, installed) => {
      const text = updateNotice(...where());
      expect(text).toContain('v9.9.9 is available');
      expect(text).toContain(`(this project has v${installed})`);
    });

    it('subdirectory cwd, var unset, non-git -> project file NOT found (documents the defect shape)', () => {
      expect(updateNotice(fixtureSub, null)).toBe('');
    });
  });

  describe('omcustom-auto-update.sh (static: network/prompt paths are not exercised)', () => {
    const skip = { OMCUSTOM_SKIP_AUTO_UPDATE: 'true' };

    for (const [label, path] of [
      ['root', OMCUSTOM_AUTO_UPDATE],
      ['templates', TEMPLATE_AUTO_UPDATE],
    ] as const) {
      it(`${label} copy: ROOT + guarded cd precede the first .omcustomrc.json read`, () => {
        const src = readFileSync(path, 'utf-8');
        const rootIdx = src.indexOf(ROOT_LINE);
        const cdIdx = src.indexOf(GUARDED_CD);
        const firstRead = src.indexOf('[ -f ".omcustomrc.json" ]');
        expect(rootIdx).toBeGreaterThan(-1);
        expect(cdIdx).toBeGreaterThan(rootIdx);
        expect(firstRead).toBeGreaterThan(cdIdx);
      });
    }

    it('templates copy is identical to the root copy', () => {
      expect(readFileSync(TEMPLATE_AUTO_UPDATE, 'utf-8')).toBe(
        readFileSync(OMCUSTOM_AUTO_UPDATE, 'utf-8')
      );
    });

    it('subdirectory cwd + var=<fixture root> + skip flag -> exit 0, nothing on stdout', () => {
      const r = runIsolated(OMCUSTOM_AUTO_UPDATE, fixtureSub, fixtureRoot, skip);
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toBe('');
      expect(r.stderr).not.toContain('No such file');
    });

    it('negative: var unset, non-git cwd + skip flag -> exit 0, no cd error', () => {
      const r = runIsolated(OMCUSTOM_AUTO_UPDATE, plainCwd, null, skip);
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toBe('');
      expect(r.stderr).not.toContain('No such file');
    });

    it('guard: missing dir and mode-000 dir as CLAUDE_PROJECT_DIR -> exit 0, nothing on stdout', () => {
      for (const dir of [missingDir, lockedDir]) {
        const r = runIsolated(OMCUSTOM_AUTO_UPDATE, plainCwd, dir, skip);
        expect(r.exitCode).toBe(0);
        expect(r.stdout).toBe('');
        expect(r.stderr).not.toContain('No such file');
        expect(r.stderr).not.toContain('Permission denied');
      }
    });
  });
});

describe('hooks wiring: no registered hook repeats its input (v2.0.52)', () => {
  // All commands run in a sandbox: own project, HOME, state, ledger and transcripts, and stubs for
  // everything that would reach the network or start another program.
  const TEXT = 'REPEATED-INPUT-0123456789 ';
  const STUBS =
    'claude npm npx hc curl wget codex gh omcustom bun node osascript terminal-notifier';
  let lab: string;
  let withJq: string;
  let withoutJq: string;

  interface Registered {
    event: string;
    matcher: string;
    command: string;
    label: string;
  }
  const settings = readJson(join(REPO_ROOT, 'templates/.claude/settings.json')) as {
    hooks: Record<string, Array<{ matcher?: string; hooks: Array<Record<string, string>> }>>;
  };
  const registered: Registered[] = Object.entries(settings.hooks).flatMap(([event, groups]) =>
    groups.flatMap((group) =>
      group.hooks
        .filter((hook) => hook.command)
        .map((hook) => ({
          event,
          matcher: group.matcher ?? '',
          command: hook.command ?? '',
          label: hook.command?.match(/scripts\/([\w-]+\.sh)/)?.[1] ?? 'inline command',
        }))
    )
  );

  beforeAll(() => {
    lab = realpathSync(mkdtempSync(join(tmpdir(), 'omcc-no-echo-')));
    for (const dir of ['home', 'state', 'transcripts', 'project', 'tmp']) {
      mkdirSync(join(lab, dir), { mode: 0o700 });
    }
    cpSync(join(REPO_ROOT, 'templates/.claude/hooks'), join(lab, 'project/.claude/hooks'), {
      recursive: true,
    });
    const stubs = join(lab, 'stubs');
    mkdirSync(stubs);
    for (const name of STUBS.split(' ')) {
      writeFileSync(join(stubs, name), '#!/bin/bash\nexit 1\n', { mode: 0o755 });
    }
    const bare = join(lab, 'bare');
    mkdirSync(bare);
    const tools =
      'bash sh env cat date head tail cut tr wc sort uniq sleep rm mktemp readlink grep cksum md5 md5sum shasum sha256sum mkdir mv cp find id getconf basename dirname sed awk ls ln stat touch perl python3 git uname';
    for (const name of tools.split(' ')) {
      const real = Bun.which(name);
      if (real) symlinkSync(real, join(bare, name));
    }
    withJq = `${stubs}:${process.env.PATH}`;
    withoutJq = `${stubs}:${bare}`;
  });
  afterAll(() => {
    rmSync(lab, { recursive: true, force: true });
  });

  /** A payload larger than the buffer of a pipe, with the text in every field a hook reads. */
  function payload({ event, matcher }: Registered): string {
    const tool = /^[A-Za-z]+/.exec(matcher)?.[0] ?? 'Bash';
    const long = TEXT.repeat(10_000);
    return JSON.stringify({
      hook_event_name: event,
      session_id: 'no-echo',
      source: 'startup',
      cwd: join(lab, 'project'),
      agent_type: 'general-purpose',
      tool_name: matcher.startsWith('mcp__') ? 'mcp__playwright__browser_snapshot' : tool,
      tool_input: { command: `true ${TEXT}`, file_path: join(lab, 'project/absent.md') },
      tool_response: { stdout: long, stderr: '', interrupted: false },
      extra: long,
    });
  }

  it('the list of registered commands is complete', () => {
    expect(registered.length).toBeGreaterThan(30);
  });

  /** A PATH with bash, cat, jq and `more`, nothing else. */
  function onlyTools(more: string[]): string {
    const path = mkdtempSync(join(lab, 'tools-'));
    for (const name of ['bash', 'cat', 'jq', ...more]) {
      symlinkSync(Bun.which(name) ?? name, join(path, name));
    }
    return path;
  }

  // The ways out before the input is used. Exit codes of the writer and of the hook.
  const OFF = { OMCUSTOM_HERDR_ORCHESTRATION: 'off', HC_TERMINAL_ID: 't1' };
  it.each([
    ['bash-cd-advisor.sh', 'switched off', { OMCUSTOM_CD_ADVISOR: 'off' }],
    ['context-pack-injector.sh delegation', 'switched off', { OMCUSTOM_CONTEXT_PACKS: 'off' }],
    ['herdr-idle-advisor.sh', 'switched off', OFF],
    ['herdr-finished-children-advisor.sh', 'switched off', OFF],
    ['herdr-idle-advisor.sh', 'without python3', { HC_TERMINAL_ID: 't1' }],
    ['herdr-finished-children-advisor.sh', 'without python3', { HC_TERMINAL_ID: 't1' }],
    ['herdr-finished-children-advisor.sh', 'broken input', { HC_TERMINAL_ID: 't1' }],
  ])('%s reads its input to the end: %s', (hook, reason, env) => {
    const path = onlyTools(reason === 'without python3' ? [] : ['python3']);
    const input = join(lab, 'early.json');
    writeFileSync(input, `${reason === 'broken input' ? '}' : ''}{"a":"${'x'.repeat(500_000)}"}`);
    const command = 'cat "$1" | /bin/bash $2; echo "${PIPESTATUS[*]}"';
    const child = Bun.spawnSync(
      ['/bin/bash', '-c', command, '-', input, `./.claude/hooks/scripts/${hook}`],
      {
        cwd: join(lab, 'project'),
        env: {
          PATH: path,
          HOME: join(lab, 'home'),
          OMCUSTOM_STATE_DIR: join(lab, 'state'),
          ...env,
        },
      }
    );
    expect(child.stdout.toString()).toBe('0 0\n');
  });

  for (const jq of ['with jq', 'without jq'] as const) {
    it.each(
      registered.map((hook, i) => [`${hook.event} #${i} ${hook.label}`, hook] as const)
    )(`${jq}: %s`, (_label, hook) => {
      const input = join(lab, 'input.json');
      writeFileSync(input, payload(hook));
      const writer = openSync(join(lab, 'writer'), 'w');
      const child = Bun.spawnSync(
        // The first exit code is that of the writer: not 0 when the hook left before the end.
        [
          '/bin/bash',
          '-c',
          'cat "$1" | /bin/sh -c "$2"; echo "${PIPESTATUS[0]}" >&3',
          '-',
          input,
          hook.command,
        ],
        {
          cwd: join(lab, 'project'),
          env: {
            PATH: jq === 'with jq' ? withJq : withoutJq,
            HOME: join(lab, 'home'),
            TMPDIR: join(lab, 'tmp'),
            LANG: 'en_US.UTF-8',
            CLAUDE_PROJECT_DIR: join(lab, 'project'),
            OMCUSTOM_STATE_DIR: join(lab, 'state'),
            OMCUSTOM_ERROR_LEDGER: join(lab, 'ledger.jsonl'),
            OMCUSTOM_TRANSCRIPT_BASE: join(lab, 'transcripts'),
            OMCUSTOM_AUDIT_LOG: '1',
          },
          stdio: ['ignore', 'pipe', 'pipe', writer],
        }
      );
      closeSync(writer);
      expect(child.stdout.toString()).not.toContain(TEXT);
      const wrote = readFileSync(join(lab, 'writer'), 'utf-8') === '0\n';
      expect(wrote).toBe(true);
    });
  }
});
