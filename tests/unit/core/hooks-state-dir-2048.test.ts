import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defined, envWithoutGit } from '../../helpers/git-env.js';

// #2048 (lane A): the per-user state directory. Every hook that keeps state carries the frozen
// `omcustom-state-dir` block, and `.claude/hooks/scripts/omcustom-state-dir.sh` (the model-side
// helper) carries the same block. This file pins:
//   1. block identity (sha256) in every carrier of both trees and in the helper, its placement
//      before the first state path, and that no `${OMCUSTOM_STATE_DIR:-/tmp}` default is left;
//   2. the resolver matrix through the helper and the sourced block: override, darwin
//      (`getconf` PATH shim), getconf failure, Linux branch (`OSTYPE=linux-gnu` + shims),
//      wrong mode (never chmod-ed), symlink, non-directory, another uid, unacceptable parent;
//   3. the refusal path: helper exit 1 + one stderr line, state_append silent rc 0, every carrier
//      exits without a crash, session-env-check's additionalContext notice;
//   4. the SessionStart(compact) task-state restore note in claude-md-reinject.sh;
//   5. the canonical model-side one-liner.
//
// Isolation: every case runs in its own mkdtemp sandbox and reaches the resolver either through
// OMCUSTOM_STATE_DIR (verbatim) or through a `getconf` shim that answers with a sandbox
// directory (OSTYPE=darwin*). The Linux branch always targets /tmp/omcustom-state-<uid>; those
// cases shim `mkdir`, `find` and `ls`, so nothing is created under /tmp. A second uid is not
// available to an unprivileged test, so "owned by another uid" is simulated with an `id` shim
// that reports uid+1 (the directory the block then inspects is ours, i.e. not owned by the uid it
// was told it runs as) — the same method as the #2021 helper-contract test.

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const TREES = [
  join(REPO_ROOT, '.claude/hooks/scripts'),
  join(REPO_ROOT, 'templates/.claude/hooks/scripts'),
] as const;
const STATUSLINES = [
  join(REPO_ROOT, '.claude/statusline.sh'),
  join(REPO_ROOT, 'templates/.claude/statusline.sh'),
] as const;
const HELPER = join(REPO_ROOT, 'templates/.claude/hooks/scripts/omcustom-state-dir.sh');
const SOURCE_HELPER = join(REPO_ROOT, '.claude/hooks/scripts/omcustom-state-dir.sh');
const SCRIPTS_DIR = TREES[1];

/** sha256 of the frozen block text (markers included, trailing newline). */
const FROZEN_SHA256 = '02b1f963f241a307dcccee0793ccefd523e4a739a257457fcfeb5018cd033a4e';
const BEGIN = '# BEGIN omcustom-state-dir (#2048)';
const END = '# END omcustom-state-dir';
const REFUSED_DIR = '/dev/null/omcustom-state-refused';

const UID = process.getuid?.() ?? -1;
const PID = process.pid;
const IS_ROOT = UID === 0;
/** Only ends a hang, so a busy machine may take its time; the test limit leaves room for two calls. */
const TIMEOUT_MS = 60_000;
setDefaultTimeout(120_000);

// -------------------------------------------------------------------
// Harness
// -------------------------------------------------------------------

interface Run {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

interface Sandbox {
  root: string;
  /** darwin base handed out by the getconf shim (mode 0700, ours). */
  base: string;
  bin: string;
  home: string;
  log: string;
}

let sb: Sandbox;

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), 'omcc-state-dir-2048-'));
  sb = {
    root,
    base: join(root, 'T'),
    bin: join(root, 'bin'),
    home: join(root, 'home'),
    log: join(root, 'shim.log'),
  };
  mkdirSync(sb.base, { mode: 0o700 });
  mkdirSync(sb.bin);
  mkdirSync(sb.home);
});

afterEach(() => {
  rmSync(sb.root, { recursive: true, force: true });
});

/** Inherited env without git, shell-startup, preload and every OMCUSTOM_* variable. */
function cleanEnv(): Record<string, string> {
  // GIT_* stripping is the shared helper tests/helpers/git-env.ts.
  return defined(
    envWithoutGit({
      alsoDrop: ['BASH_ENV', 'ENV', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'OSTYPE'],
      dropPrefixes: ['BASH_FUNC_', 'OMCUSTOM_', 'CLAUDE_', 'STATUSLINE_'],
    })
  );
}

/** Env for the darwin branch: the getconf shim answers `answer` (default: the sandbox base/). */
function darwinEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...cleanEnv(),
    HOME: sb.home,
    OSTYPE: 'darwin23',
    PATH: `${sb.bin}:${process.env.PATH ?? ''}`,
    GETCONF_OUT: `${sb.base}/`,
    GETCONF_RC: '0',
    SHIM_LOG: sb.log,
    ...extra,
  };
}

function spawnRun(argv: string[], env: Record<string, string>, input = '', cwd = sb.root): Run {
  const p = Bun.spawnSync(argv, {
    stdin: new TextEncoder().encode(input),
    stdout: 'pipe',
    stderr: 'pipe',
    env,
    cwd,
    timeout: TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  return {
    exitCode: p.exitCode,
    stdout: p.stdout.toString(),
    stderr: p.stderr.toString(),
    timedOut: p.exitedDueToTimeout === true || (p.signalCode ?? null) !== null,
  };
}

function writeShim(name: string, body: string): void {
  const path = join(sb.bin, name);
  writeFileSync(path, `#!/bin/sh\n[ "$1" != first-start ] || exit 0\n${body}\n`);
  chmodSync(path, 0o755);
  // macOS checks a new program at its first start. Here, without a limit, and not in the run under test
  Bun.spawnSync([path, 'first-start']);
}

/** getconf shim: logs its argv, prints $GETCONF_OUT, exits $GETCONF_RC. */
function installGetconf(): void {
  writeShim(
    'getconf',
    'printf "getconf %s\\n" "$*" >> "$SHIM_LOG"\nprintf "%s\\n" "$GETCONF_OUT"\nexit "$GETCONF_RC"'
  );
}

function runHelper(env: Record<string, string>): Run {
  return spawnRun(['bash', HELPER], env);
}

function shownDir(base = sb.base, uid = UID): string {
  return `${base}/omcustom-state-${uid}`;
}

function modeOf(path: string): number {
  return lstatSync(path).mode & 0o7777;
}

function expectAccepted(r: Run, dir: string): void {
  expect({
    timedOut: r.timedOut,
    exitCode: r.exitCode,
    stdout: r.stdout,
    stderr: r.stderr,
  }).toEqual({ timedOut: false, exitCode: 0, stdout: `${dir}\n`, stderr: '' });
}

function expectRefused(r: Run, path: string, reason: string): void {
  expect({
    timedOut: r.timedOut,
    exitCode: r.exitCode,
    stdout: r.stdout,
    stderr: r.stderr,
  }).toEqual({
    timedOut: false,
    exitCode: 1,
    stdout: '',
    stderr: `omcustom-state-dir: refused ${path}: ${reason}\n`,
  });
}

/** Text between the BEGIN and END markers (inclusive, trailing newline), or null. */
function extractBlock(source: string): string | null {
  const start = source.indexOf(`\n${BEGIN}\n`);
  if (start < 0) return null;
  const endAt = source.indexOf(`\n${END}\n`, start);
  if (endAt < 0) return null;
  return source.slice(start + 1, endAt + END.length + 2);
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Every *.sh in both trees plus both statusline copies. */
function allScripts(): string[] {
  const files: string[] = [];
  for (const dir of TREES) {
    for (const name of readdirSync(dir).filter((n) => n.endsWith('.sh'))) {
      files.push(join(dir, name));
    }
  }
  return [...files, ...STATUSLINES];
}

function carriers(): string[] {
  return allScripts().filter((file) => readFileSync(file, 'utf-8').includes(`\n${BEGIN}\n`));
}

/** A script that sources the block (and, optionally, the state-io block) under set -euo pipefail. */
function sourcedBlockScript(snippet: string, withStateIo = false): string {
  const source = readFileSync(join(SCRIPTS_DIR, 'agent-start-recorder.sh'), 'utf-8');
  const block = extractBlock(source) ?? '';
  let stateIo = '';
  if (withStateIo) {
    const a = source.indexOf('# BEGIN omcustom-state-io (#2021)\n');
    const b = source.indexOf('# END omcustom-state-io\n') + '# END omcustom-state-io\n'.length;
    stateIo = source.slice(a, b);
  }
  const file = join(sb.root, 'sourced.sh');
  writeFileSync(file, `set -euo pipefail\n${block}${stateIo}${snippet}\necho AFTER\n`);
  return file;
}

// -------------------------------------------------------------------
// 1. Block identity, placement, residue
// -------------------------------------------------------------------

describe('#2048 omcustom-state-dir block identity and placement', () => {
  it('every carrier (both trees, statusline, helper) holds exactly one block with the frozen sha', () => {
    const files = carriers();
    expect(files).toContain(HELPER);
    expect(files).toContain(SOURCE_HELPER);
    const report = files.map((file) => {
      const source = readFileSync(file, 'utf-8');
      const count = source
        .split('\n')
        .filter((l) => l.startsWith('# BEGIN omcustom-state-dir')).length;
      const block = extractBlock(source);
      return { file, count, sha: block === null ? null : sha256(block) };
    });
    for (const row of report) {
      expect(row).toEqual({ file: row.file, count: 1, sha: FROZEN_SHA256 });
    }
  });

  it('both trees carry the block in the same files and each pair is byte-identical', () => {
    const rel = (prefix: string) =>
      carriers()
        .filter((file) => file.startsWith(prefix))
        .map((file) => file.slice(prefix.length));
    const source = rel(`${REPO_ROOT}/.claude/`).sort();
    const mirror = rel(`${REPO_ROOT}/templates/.claude/`).sort();
    expect(mirror).toEqual(source);
    expect(source.length).toBeGreaterThanOrEqual(21);
    for (const name of source) {
      const a = readFileSync(join(REPO_ROOT, '.claude', name), 'utf-8');
      const b = readFileSync(join(REPO_ROOT, 'templates/.claude', name), 'utf-8');
      expect({ name, same: a === b }).toEqual({ name, same: true });
    }
  });

  it('every script that uses OMC_STATE_DIR carries the block, before any non-comment use', () => {
    for (const file of allScripts()) {
      const source = readFileSync(file, 'utf-8');
      const lines = source.split('\n');
      const uses = lines.filter((l) => !/^\s*#/.test(l) && l.includes('OMC_STATE_DIR'));
      if (uses.length === 0) continue;
      const begin = lines.indexOf(BEGIN);
      expect({ file, carries: begin >= 0 }).toEqual({ file, carries: true });
      const before = lines
        .slice(0, begin)
        .filter((l) => !/^\s*#/.test(l) && l.includes('OMC_STATE_DIR'));
      expect({ file, before }).toEqual({ file, before: [] });
    }
  });

  it('the block sits at top level: the text before it parses on its own (bash -n)', () => {
    for (const file of carriers()) {
      const source = readFileSync(file, 'utf-8');
      const prefix = join(sb.root, 'prefix.sh');
      writeFileSync(prefix, source.slice(0, source.indexOf(`\n${BEGIN}\n`) + 1));
      const p = Bun.spawnSync(['bash', '-n', prefix], { stderr: 'pipe' });
      expect({ file, exitCode: p.exitCode, stderr: p.stderr.toString() }).toEqual({
        file,
        exitCode: 0,
        stderr: '',
      });
    }
  });

  it('no /tmp state default is left in any hook script or statusline', () => {
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell expansion matched verbatim
    const oldDefault = '${OMCUSTOM_STATE_DIR:-/tmp}';
    const legacy = ['/tmp', '.claude-'].join('/');
    for (const file of allScripts()) {
      const source = readFileSync(file, 'utf-8');
      expect({ file, oldDefault: source.includes(oldDefault) }).toEqual({
        file,
        oldDefault: false,
      });
      expect({ file, legacy: source.includes(legacy) }).toEqual({ file, legacy: false });
      expect({
        file,
        m: /\/tmp\/(claude-tool-count|auto-dev-spend|statusline-pr)/.test(source),
      }).toEqual({
        file,
        m: false,
      });
    }
  });

  it('the helper and its mirror are identical and executable', () => {
    expect(readFileSync(HELPER, 'utf-8')).toBe(readFileSync(SOURCE_HELPER, 'utf-8'));
    for (const file of [HELPER, SOURCE_HELPER]) expect(modeOf(file) & 0o111).toBe(0o111);
  });
});

// -------------------------------------------------------------------
// 2. Resolver matrix (helper)
// -------------------------------------------------------------------

describe('#2048 resolver matrix: override and darwin', () => {
  it('a non-empty OMCUSTOM_STATE_DIR is printed verbatim and neither created nor checked', () => {
    installGetconf();
    const override = join(sb.root, 'not-created', 'x/');
    expectAccepted(runHelper(darwinEnv({ OMCUSTOM_STATE_DIR: override })), override);
    expect(existsSync(join(sb.root, 'not-created'))).toBe(false);
    expect(existsSync(sb.log)).toBe(false); // getconf never ran
  });

  it('an empty OMCUSTOM_STATE_DIR counts as unset (resolution runs)', () => {
    installGetconf();
    expectAccepted(runHelper(darwinEnv({ OMCUSTOM_STATE_DIR: '' })), shownDir());
  });

  it('darwin: base = getconf DARWIN_USER_TEMP_DIR minus its trailing slash; dir created 0700', () => {
    installGetconf();
    const r = runHelper(darwinEnv({ GETCONF_OUT: `${sb.base}//` }));
    expectAccepted(r, shownDir());
    expect(lstatSync(shownDir()).isDirectory()).toBe(true);
    expect(modeOf(shownDir())).toBe(0o700);
    expect(readFileSync(sb.log, 'utf-8')).toBe('getconf DARWIN_USER_TEMP_DIR\n');
    // Second run: the existing directory is accepted as it is.
    expectAccepted(runHelper(darwinEnv()), shownDir());
  });

  for (const [label, extra] of [
    ['getconf exits 1', { GETCONF_RC: '1', GETCONF_OUT: '' }],
    ['getconf prints nothing', { GETCONF_OUT: '' }],
    ['getconf prints a relative path', { GETCONF_OUT: 'relative/T/' }],
    ['getconf prints only "/"', { GETCONF_OUT: '/' }],
  ] as const) {
    it(`darwin refusal, never /tmp: ${label}`, () => {
      installGetconf();
      const tmpCandidate = `/tmp/omcustom-state-${UID}`;
      const existedBefore = existsSync(tmpCandidate);
      const r = runHelper(darwinEnv(extra));
      expect(r.exitCode).toBe(1);
      expect(r.stdout).toBe('');
      // No usable base, so no path: the path-free one-line form.
      expect(r.stderr).toBe(
        'omcustom-state-dir: refused: getconf DARWIN_USER_TEMP_DIR failed or printed no absolute path\n'
      );
      expect(existsSync(tmpCandidate)).toBe(existedBefore);
    });
  }

  it('without getconf on PATH (darwin) the helper refuses', () => {
    // PATH holds a single directory whose only command is an `id` wrapper.
    const onlyId = join(sb.root, 'only-id');
    mkdirSync(onlyId);
    writeFileSync(join(onlyId, 'id'), `#!/bin/sh\nexec ${Bun.which('id') ?? '/usr/bin/id'} "$@"\n`);
    chmodSync(join(onlyId, 'id'), 0o755);
    const r = spawnRun([Bun.which('bash') ?? '/bin/bash', HELPER], darwinEnv({ PATH: onlyId }));
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toBe(
      'omcustom-state-dir: refused: getconf DARWIN_USER_TEMP_DIR failed or printed no absolute path\n'
    );
  });
});

describe('#2048 resolver matrix: refusals of the candidate directory', () => {
  beforeEach(() => installGetconf());

  for (const mode of [0o755, 0o750, 0o701, 0o710, 0o707, 0o770, 0o600, 0o500]) {
    it.skipIf(IS_ROOT)(
      `existing own dir with mode ${mode.toString(8)} is refused and never chmod-ed`,
      () => {
        mkdirSync(shownDir());
        chmodSync(shownDir(), mode);
        expectRefused(
          runHelper(darwinEnv()),
          shownDir(),
          'has a mode other than owner-only (owner rwx missing or a group/other bit set)'
        );
        expect(modeOf(shownDir())).toBe(mode);
      }
    );
  }

  it('sticky (1700) on an own dir is tolerated', () => {
    mkdirSync(shownDir());
    chmodSync(shownDir(), 0o1700);
    // CI observation (run 49254090398): the GitHub-hosted macOS runner left 0700 after chmod 1700.
    // The sticky path is exercised wherever the filesystem keeps the bit; otherwise the resulting
    // own 0700 dir must still be accepted.
    expect([0o1700, 0o700]).toContain(modeOf(shownDir()));
    expectAccepted(runHelper(darwinEnv()), shownDir());
  });

  it('a symlink at the name is refused, even to an own 0700 dir; the target is untouched', () => {
    const target = join(sb.root, 'target');
    mkdirSync(target, { mode: 0o700 });
    symlinkSync(target, shownDir());
    expectRefused(runHelper(darwinEnv()), shownDir(), 'is a symbolic link');
    expect(lstatSync(shownDir()).isSymbolicLink()).toBe(true);
    expect(readdirSync(target)).toEqual([]);
  });

  it('a dangling symlink at the name is refused and nothing is created at its target', () => {
    const target = join(sb.root, 'dangling-target');
    symlinkSync(target, shownDir());
    expectRefused(runHelper(darwinEnv()), shownDir(), 'is a symbolic link');
    expect(existsSync(target)).toBe(false);
  });

  it('a regular file at the name is refused', () => {
    writeFileSync(shownDir(), 'x\n');
    expectRefused(runHelper(darwinEnv()), shownDir(), 'is not a directory');
    expect(readFileSync(shownDir(), 'utf-8')).toBe('x\n');
  });

  it('a dir not owned by the uid from `id -u` is refused (id shim reports uid+1)', () => {
    const other = UID + 1;
    writeShim('id', `[ "$1" = "-u" ] && { echo ${other}; exit 0; }\nexec /usr/bin/id "$@"`);
    const dir = shownDir(sb.base, other);
    mkdirSync(dir, { mode: 0o700 });
    expectRefused(runHelper(darwinEnv()), dir, `is not owned by uid ${other}`);
  });

  it('`id -u` failing is a refusal', () => {
    writeShim('id', 'exit 1');
    const r = runHelper(darwinEnv());
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toBe(
      `omcustom-state-dir: refused ${sb.base}/omcustom-state-: the uid is unavailable (id -u failed)\n`
    );
  });

  it('a parent not owned by this uid is refused before anything is created (/usr)', () => {
    const r = runHelper(darwinEnv({ GETCONF_OUT: '/usr/' }));
    expectRefused(
      r,
      `/usr/omcustom-state-${UID}`,
      `its parent is not owned by uid ${UID} (nor, off darwin, sticky and owned by root)`
    );
  });

  it('darwin refuses a sticky root-owned parent (only the own per-user T/ is acceptable)', () => {
    const r = runHelper(darwinEnv({ GETCONF_OUT: '/private/tmp/' }));
    if (!existsSync('/private/tmp')) return; // not macOS: nothing to prove here
    expectRefused(
      r,
      `/private/tmp/omcustom-state-${UID}`,
      `its parent is not owned by uid ${UID} (nor, off darwin, sticky and owned by root)`
    );
    expect(existsSync(`/private/tmp/omcustom-state-${UID}-never`)).toBe(false);
  });
});

describe('#2048 resolver matrix: Linux branch (OSTYPE=linux-gnu, shims; nothing under /tmp)', () => {
  /** Shims: mkdir logs and creates nothing; find answers per FIND_MODE; ls prints $LS_OUT. */
  function linuxEnv(extra: Record<string, string>): Record<string, string> {
    installGetconf();
    writeShim('mkdir', 'printf "mkdir %s\\n" "$*" >> "$SHIM_LOG"\nexit 1');
    writeShim(
      'find',
      [
        'printf "find %s\\n" "$*" >> "$SHIM_LOG"',
        'case "$*" in',
        '  *"-user 0"*) printf "%s\\n" "$1" ;;',
        '  *"-perm -0700"*) [ "$FIND_MODE" = accept ] && printf "%s\\n" "$1" ;;',
        'esac',
        'exit 0',
      ].join('\n')
    );
    writeShim(
      'ls',
      'printf "ls %s\\n" "$*" >> "$SHIM_LOG"\n[ -n "$LS_OUT" ] || exit 1\nprintf "%s\\n" "$LS_OUT"'
    );
    return darwinEnv({ OSTYPE: 'linux-gnu', FIND_MODE: 'accept', ...extra });
  }

  const candidate = `/tmp/omcustom-state-${UID}`;

  it('base is /tmp: mkdir -m 700 then one find lstat, ACL-free mode string accepted', () => {
    const r = runHelper(linuxEnv({ LS_OUT: `drwx------ 2 u g 64 Jan 1 00:00 ${candidate}` }));
    expectAccepted(r, candidate);
    const log = readFileSync(sb.log, 'utf-8');
    expect(log).not.toContain('getconf');
    expect(log).toContain(`mkdir -m 700 ${candidate}\n`);
    expect(log).toContain(
      `find ${candidate} -prune -type d -user ${UID} -perm -0700 ! -perm -0040 ! -perm -0020 ! -perm -0010 ! -perm -0004 ! -perm -0002 ! -perm -0001\n`
    );
    expect(log).toContain(`ls -ld ${candidate}\n`);
  });

  it('an extended ACL (`+` after the mode string) is refused', () => {
    const r = runHelper(linuxEnv({ LS_OUT: `drwx------+ 2 u g 64 Jan 1 00:00 ${candidate}` }));
    expectRefused(r, candidate, 'carries an extended ACL');
  });

  it('a SELinux context (`.`) is not an ACL', () => {
    const r = runHelper(linuxEnv({ LS_OUT: `drwx------. 2 u g 64 Jan 1 00:00 ${candidate}` }));
    expectAccepted(r, candidate);
  });

  it('`ls -ld` failing is a refusal (fail-closed)', () => {
    expectRefused(
      runHelper(linuxEnv({ LS_OUT: '' })),
      candidate,
      'its ACL state cannot be verified (ls -ld failed)'
    );
  });

  it('a failed lstat check is a refusal even when ls would pass', () => {
    const r = runHelper(linuxEnv({ FIND_MODE: 'reject', LS_OUT: 'drwx------ x' }));
    expect(r.exitCode).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toStartWith(`omcustom-state-dir: refused ${candidate}: `);
  });
});

// -------------------------------------------------------------------
// 3. Refusal path: sourced block, state_append, every carrier, session-env-check
// -------------------------------------------------------------------

describe('#2048 refusal path', () => {
  beforeEach(() => installGetconf());

  it('the sourced block sets the refused sentinel and state_append is silent with rc 0', () => {
    const file = sourcedBlockScript(
      'printf "%s|%s|%s\\n" "$OMC_STATE_DIR" "$_omc_state_refused" "$_omc_state_refused_reason"\n' +
        'state_append "$OMC_STATE_DIR/.claude-x-$PPID" line',
      true
    );
    const r = spawnRun(['bash', file], darwinEnv({ GETCONF_RC: '1', GETCONF_OUT: '' }));
    expect({ exitCode: r.exitCode, stderr: r.stderr, stdout: r.stdout }).toEqual({
      exitCode: 0,
      stderr: '',
      stdout: `${REFUSED_DIR}|1|getconf DARWIN_USER_TEMP_DIR failed or printed no absolute path\nAFTER\n`,
    });
  });

  it('accepted: the sourced block leaves _omc_state_refused=0 and an empty reason', () => {
    const file = sourcedBlockScript(
      'printf "%s|%s|%s\\n" "$OMC_STATE_DIR" "$_omc_state_refused" "$_omc_state_refused_reason"'
    );
    const r = spawnRun(['bash', file], darwinEnv());
    expect(r.stdout).toBe(`${shownDir()}|0|\nAFTER\n`);
  });

  it('every carrier hook exits without a crash or a missing-path error when the dir is refused', () => {
    const hooks = readdirSync(SCRIPTS_DIR)
      .filter((n) => n.endsWith('.sh') && n !== 'omcustom-state-dir.sh')
      .filter((n) => readFileSync(join(SCRIPTS_DIR, n), 'utf-8').includes(`\n${BEGIN}\n`));
    expect(hooks.length).toBeGreaterThanOrEqual(19);
    const input = JSON.stringify({
      tool_name: 'Bash',
      tool_input: { command: 'git status', file_path: join(sb.root, 'f.txt') },
      tool_response: { stdout: '' },
      session_id: 's1',
      hook_event_name: 'PostToolUse',
    });
    const bad = /No such file or directory|Not a directory|unbound variable|syntax error/;
    const report = hooks.map((name) => {
      const r = spawnRun(
        ['bash', join(SCRIPTS_DIR, name)],
        darwinEnv({ GETCONF_RC: '1', GETCONF_OUT: '', CLAUDE_PROJECT_DIR: sb.root }),
        input
      );
      return {
        name,
        timedOut: r.timedOut,
        crash: r.exitCode !== 0 && r.exitCode !== 2,
        bad: bad.test(r.stderr),
      };
    });
    for (const row of report) {
      expect(row).toEqual({ name: row.name, timedOut: false, crash: false, bad: false });
    }
    // Nothing was written anywhere in the sandbox base (the candidate was never created).
    expect(readdirSync(sb.base)).toEqual([]);
  });

  it('statusline still renders when the dir is refused', () => {
    const r = spawnRun(
      ['bash', STATUSLINES[1]],
      darwinEnv({ GETCONF_RC: '1', GETCONF_OUT: '', TERM: 'xterm-256color' }),
      JSON.stringify({ model: { display_name: 'm' }, workspace: { current_dir: sb.root } })
    );
    expect(r.exitCode).toBe(0);
    expect(r.stdout).not.toBe('');
  });

  function envCheck(extra: Record<string, string>): Run {
    // New enough, so there is no notice for the person.
    writeFileSync(join(sb.bin, 'claude'), '#!/bin/bash\necho 3.0.0\n', { mode: 0o755 });
    return spawnRun(
      ['bash', join(SCRIPTS_DIR, 'session-env-check.sh')],
      darwinEnv({ CLAUDE_PROJECT_DIR: sb.root, ...extra }),
      '{"hook_event_name":"SessionStart","source":"startup"}'
    );
  }

  it('session-env-check emits a SessionStart additionalContext notice on refusal', () => {
    const r = envCheck({ GETCONF_RC: '1', GETCONF_OUT: '' });
    expect(r.exitCode).toBe(0);
    const out = JSON.parse(r.stdout) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(out.hookSpecificOutput.hookEventName).toBe('SessionStart');
    const ctx = out.hookSpecificOutput.additionalContext;
    for (const part of [
      '[omcustom-state-dir] The per-user state directory was refused:',
      'getconf DARWIN_USER_TEMP_DIR failed or printed no absolute path',
      'the context budget gates (context-budget-advisor)',
      'the structured-dev-cycle stage gate (stage-blocker)',
      'state-backed advisories',
      'OMCUSTOM_STATE_DIR set to a directory you own with mode 0700',
    ]) {
      expect(ctx).toContain(part);
    }
    expect(ctx).toContain(
      'was refused: getconf DARWIN_USER_TEMP_DIR failed or printed no absolute path.\n'
    );
    expect(ctx).not.toContain('/omcustom-state-');
    expect(ctx).not.toContain('chmod 700');
    // stderr of a hook that exits 0 reaches nobody (v2.0.51).
    expect(r.stderr).toBe('');
  });

  it.skipIf(IS_ROOT)(
    'session-env-check prints the chmod fix for an own dir with the wrong mode',
    () => {
      mkdirSync(shownDir());
      chmodSync(shownDir(), 0o755);
      const r = envCheck({});
      const ctx = (JSON.parse(r.stdout) as { hookSpecificOutput: { additionalContext: string } })
        .hookSpecificOutput.additionalContext;
      expect(ctx).toContain(
        `Fix for this directory (it is yours, only its mode is wrong): chmod 700 ${shownDir()}`
      );
      expect(modeOf(shownDir())).toBe(0o755);
    }
  );

  it('session-env-check says nothing when the dir is accepted (negative control)', () => {
    const r = envCheck({});
    expect({ exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr }).toEqual({
      exitCode: 0,
      stdout: '',
      stderr: '',
    });
    expect(readFileSync(join(shownDir(), `.claude-env-status-${PID}`), 'utf-8')).toBe(
      'agent_teams=disabled\n'
    );
  });

  for (const [label, name] of [
    ['a plain path', 'state'],
    ['a path with a space, `$` and backticks', 'ov dir $x `y`'],
  ] as const) {
    it(`stage-blocker prints a runnable, %q-quoted fix on stderr for ${label}`, () => {
      const dir = join(sb.root, name);
      mkdirSync(dir, { mode: 0o700 });
      const stageFile = join(dir, `.claude-dev-stage-${PID}`);
      writeFileSync(stageFile, 'plan\n');
      const r = spawnRun(
        ['bash', join(SCRIPTS_DIR, 'stage-blocker.sh')],
        darwinEnv({ OMCUSTOM_STATE_DIR: dir }),
        JSON.stringify({ tool_name: 'Write', tool_input: { file_path: join(sb.root, 'x') } })
      );
      expect({ exitCode: r.exitCode, stdout: r.stdout }).toEqual({ exitCode: 2, stdout: '' });
      expect(r.stderr).toContain("BLOCKED: Write/Edit disabled in 'plan' stage.");
      const fix = /Use: (echo implement > .*) \(then retry\)\.\n$/.exec(r.stderr)?.[1] ?? '';
      expect(fix).toStartWith('echo implement > ');
      // The suggested command, run by a shell, writes exactly the resolved stage file.
      const ran = spawnRun(['bash', '-c', fix], darwinEnv());
      expect({ exitCode: ran.exitCode, stderr: ran.stderr }).toEqual({ exitCode: 0, stderr: '' });
      expect(readFileSync(stageFile, 'utf-8')).toBe('implement\n');
      expect(readdirSync(dir)).toEqual([`.claude-dev-stage-${PID}`]);
    });
  }
});

// -------------------------------------------------------------------
// 4. SessionStart(compact) task-state restore note (claude-md-reinject.sh)
// -------------------------------------------------------------------

describe('#2048 claude-md-reinject task-state restore note', () => {
  const REINJECT = join(SCRIPTS_DIR, 'claude-md-reinject.sh');
  const STATE_JSON = JSON.stringify({
    captured_at: '2026-12-14T00:00:00Z',
    pipeline: { name: 'auto-dev', step: 3 },
    autonomous_mode: true,
    dev_stage: 'implement',
  });

  function project(withClaudeMd: boolean): string {
    const dir = join(sb.root, withClaudeMd ? 'project' : 'project-without-claude-md');
    mkdirSync(dir, { recursive: true });
    if (withClaudeMd) writeFileSync(join(dir, 'CLAUDE.md'), '# Rules\n');
    return dir;
  }

  /** Runs the hook with the CLAUDE.md body opted in (#2133), unless `extra` says otherwise. */
  function reinject(extra: Record<string, string>, withClaudeMd = true): Run {
    return spawnRun(
      ['bash', REINJECT],
      darwinEnv({
        CLAUDE_PROJECT_DIR: project(withClaudeMd),
        OMCUSTOM_CLAUDEMD_REINJECT: '1',
        ...extra,
      }),
      '{"source":"compact"}'
    );
  }

  function contextOf(r: Run): string {
    return (JSON.parse(r.stdout) as { hookSpecificOutput: { additionalContext: string } })
      .hookSpecificOutput.additionalContext;
  }

  it('resolves the dir itself and appends the absolute path and a summary', () => {
    installGetconf();
    mkdirSync(shownDir(), { mode: 0o700 });
    const file = join(shownDir(), `.claude-task-state-${PID}.json`);
    writeFileSync(file, STATE_JSON);
    const r = reinject({});
    expect(r.exitCode).toBe(0);
    const ctx = contextOf(r);
    expect(ctx).toStartWith(
      '[claude-md-reinject] CLAUDE.md re-injection (source: compact)\n\n# Rules'
    );
    expect(ctx).toContain(`[task-state-restore] The PreCompact hook saved task state at ${file}.`);
    expect(ctx).toContain(
      'Saved summary: pipeline: {"name":"auto-dev","step":3}; dev stage: implement; autonomous mode: on'
    );
  });

  it('no task-state file: output is the CLAUDE.md re-injection only (negative control)', () => {
    const dir = join(sb.root, 'state');
    mkdirSync(dir, { mode: 0o700 });
    const ctx = contextOf(reinject({ OMCUSTOM_STATE_DIR: dir }));
    expect(ctx).toBe('[claude-md-reinject] CLAUDE.md re-injection (source: compact)\n\n# Rules');
  });

  it('quotes the path with %q in a runnable cat command (space, `$`, backticks) and stays valid JSON', () => {
    const dir = join(sb.root, 'st ate $x `y`');
    mkdirSync(dir, { mode: 0o700 });
    const file = join(dir, `.claude-task-state-${PID}.json`);
    writeFileSync(file, STATE_JSON);
    const r = reinject({ OMCUSTOM_STATE_DIR: dir });
    expect(r.exitCode).toBe(0);
    const ctx = contextOf(r); // JSON.parse throws on invalid JSON
    expect(ctx).toContain(`saved task state at ${file}.`);
    const cmd = /before continuing: (cat .*)\n/.exec(ctx)?.[1] ?? '';
    expect(cmd).toStartWith('cat ');
    expect(cmd).not.toBe(`cat ${file}`); // quoted, not the raw path
    const ran = spawnRun(['bash', '-c', cmd], darwinEnv());
    expect({ exitCode: ran.exitCode, stdout: ran.stdout, stderr: ran.stderr }).toEqual({
      exitCode: 0,
      stdout: STATE_JSON,
      stderr: '',
    });
  });

  it('a symlinked task-state file is ignored', () => {
    const dir = join(sb.root, 'state');
    mkdirSync(dir, { mode: 0o700 });
    const victim = join(sb.root, 'victim.json');
    writeFileSync(victim, STATE_JSON);
    symlinkSync(victim, join(dir, `.claude-task-state-${PID}.json`));
    expect(contextOf(reinject({ OMCUSTOM_STATE_DIR: dir }))).not.toContain('task-state-restore');
  });

  it('opt-out or a missing CLAUDE.md still emits the restore note alone', () => {
    const dir = join(sb.root, 'state');
    mkdirSync(dir, { mode: 0o700 });
    const file = join(dir, `.claude-task-state-${PID}.json`);
    writeFileSync(file, JSON.stringify({ dev_stage: 'plan\nx' }));
    for (const r of [
      reinject({ OMCUSTOM_STATE_DIR: dir, OMCUSTOM_CLAUDEMD_REINJECT: 'off' }),
      reinject({ OMCUSTOM_STATE_DIR: dir }, false),
    ]) {
      expect(r.exitCode).toBe(0);
      expect(contextOf(r)).toBe(
        `[task-state-restore] The PreCompact hook saved task state at ${file}. Read that file to restore the active pipeline, dev stage and autonomous mode before continuing: cat ${file}\nSaved summary: dev stage: plan?x`
      );
    }
  });

  it('refused dir: no note, and opt-out then stays silent', () => {
    installGetconf();
    const r = reinject({ GETCONF_RC: '1', GETCONF_OUT: '', OMCUSTOM_CLAUDEMD_REINJECT: 'off' });
    expect({ exitCode: r.exitCode, stdout: r.stdout }).toEqual({ exitCode: 0, stdout: '' });
  });
});

// -------------------------------------------------------------------
// 5. Canonical model-side one-liner
// -------------------------------------------------------------------

describe('#2048 canonical model-side one-liner', () => {
  const ONE_LINER =
    'd=$(bash "$(git rev-parse --show-toplevel)/.claude/hooks/scripts/omcustom-state-dir.sh") && printf \'%s\\n\' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$d/.claude-fsd-$PPID"';

  function runOneLiner(env: Record<string, string>): Run {
    return spawnRun(['bash', '-c', ONE_LINER], env, '', REPO_ROOT);
  }

  it('writes <dir>/.claude-fsd-<PPID> with a UTC timestamp (override)', () => {
    const dir = join(sb.root, 'state');
    mkdirSync(dir, { mode: 0o700 });
    const r = runOneLiner({ ...cleanEnv(), HOME: sb.home, OMCUSTOM_STATE_DIR: dir });
    expect({ exitCode: r.exitCode, stderr: r.stderr }).toEqual({ exitCode: 0, stderr: '' });
    expect(readFileSync(join(dir, `.claude-fsd-${PID}`), 'utf-8')).toMatch(
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ\n$/
    );
  });

  it('writes into the resolved per-user dir (darwin getconf shim)', () => {
    installGetconf();
    const r = runOneLiner(darwinEnv());
    expect(r.exitCode).toBe(0);
    expect(existsSync(join(shownDir(), `.claude-fsd-${PID}`))).toBe(true);
  });

  it('on refusal writes nothing and fails with the helper line', () => {
    installGetconf();
    const r = runOneLiner(darwinEnv({ GETCONF_RC: '1', GETCONF_OUT: '' }));
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toBe(
      'omcustom-state-dir: refused: getconf DARWIN_USER_TEMP_DIR failed or printed no absolute path\n'
    );
    expect(existsSync(`/.claude-fsd-${PID}`)).toBe(false);
    expect(readdirSync(sb.base)).toEqual([]);
  });
});
